import storage from "../storage.ts";
import { applyAiOperations } from "../aiPatchService.ts";
import { buildCustomMonsterChangeResources } from "../aiResponseHistoryService.ts";

type AnyRecord = Record<string, unknown>;

interface CustomMonsterAiFlowDeps {
	historyWriter: {
		saveFailed: (
			payload: AnyRecord,
			error: { message: string },
			status: number,
		) => Promise<unknown>;
		formatGeneratedContent: (content: unknown) => string;
		buildRequestSnapshot: (input: AnyRecord) => AnyRecord;
		cloneRetryPayload: (payload: unknown) => AnyRecord;
		addSavedOrEphemeral: (
			requestPayload: AnyRecord,
			responsePayload: AnyRecord,
		) => Promise<unknown>;
	};
	buildAiChangeSummary: (resources: unknown[]) => unknown;
}

class CustomMonsterAiFlow {
	historyWriter: CustomMonsterAiFlowDeps["historyWriter"];
	buildAiChangeSummary: (resources: unknown[]) => unknown;

	constructor({ historyWriter, buildAiChangeSummary }: CustomMonsterAiFlowDeps) {
		this.historyWriter = historyWriter;
		this.buildAiChangeSummary = buildAiChangeSummary;
	}

	async createDraft({
		payload,
		generatedContent,
		beforeCustomMonsters,
		modelName,
		responseLanguage,
		historyUserInstructions,
		customContextData,
		simplifiedNotesEnabled,
		globalBasePrompt,
		imagePromptBasePrompt,
		campaignBasePrompt,
	}: AnyRecord): Promise<{ status: number; body: AnyRecord }> {
		const payloadRecord = (payload || {}) as AnyRecord;
		const generatedRecord = (generatedContent || {}) as AnyRecord;
		const applied = (await applyAiOperations({
			payload: generatedContent,
			campaignSlug: "bestiary",
			sessionFile: null,
			entityScope: "custom-bestiary",
			simplifiedNotes: simplifiedNotesEnabled,
			permissions: {
				allowCharacters: false,
				allowNpcs: false,
				allowLocations: false,
				allowEncounters: false,
			},
		} as never)) as AnyRecord;
		const bestiaryChange = applied.customBestiaryChange as
			| AnyRecord
			| undefined;

		if (!bestiaryChange?.hasChanges) {
			const aiResponse = await this.historyWriter.saveFailed(
				payloadRecord,
				{ message: "AI did not return any valid creature." },
				400,
			);
			return {
				status: 400,
				body: {
					error: "AI did not return any valid creature.",
					generated: generatedContent,
					aiResponse,
				},
			};
		}

		const monsters = (bestiaryChange?.after || []) as AnyRecord[];
		const customBestiaryChangeResources = buildCustomMonsterChangeResources(
			beforeCustomMonsters as never,
			monsters as never,
		);
		const aiResponsePayload: AnyRecord = {
			text: this.historyWriter.formatGeneratedContent(generatedContent),
			path: { campaign: "bestiary" },
			type: "custom-monster",
			modelName,
			language: responseLanguage,
			userInstructions: historyUserInstructions,
			request: this.historyWriter.buildRequestSnapshot({
				type: payloadRecord.type,
				modelName,
				userInstructions: historyUserInstructions,
				path: { campaign: "bestiary" },
				attachedImages: payloadRecord.attachedImages,
				attachedFiles: payloadRecord.attachedFiles,
				parseAIResponse: true,
				shouldParseAIResponse: true,
				generateCharacters: false,
				generateNpcs: false,
				generateLocations: false,
				generateEncounters: false,
				generateCustomMonsters: false,
				entityScope: "custom-bestiary",
				contextConfig: null,
				contextData: customContextData,
				language: responseLanguage,
				globalBasePrompt,
				imagePromptBasePrompt,
				campaignBasePrompt,
			}),
			retryPayload: this.historyWriter.cloneRetryPayload(payload),
			changes: {
				resources: customBestiaryChangeResources,
				summary: this.buildAiChangeSummary(
					customBestiaryChangeResources as unknown[],
				),
			},
			applyState: "draft",
			appliedAt: null,
		};
		const aiResponse = await this.historyWriter.addSavedOrEphemeral(
			payloadRecord,
			aiResponsePayload,
		);
		await storage.writeCustomBestiaryMonsters(beforeCustomMonsters as never);
		return {
			status: 200,
			body: {
				generated: {
					...generatedRecord,
					monsters: applied.changedMonsters,
				},
				draft: true,
				aiResponse,
			},
		};
	}
}

export { CustomMonsterAiFlow };

import storage from "../storage.ts";
import { applyAiOperations } from "../aiPatchService.ts";
import { buildCustomMonsterChangeResources } from "../aiResponseHistoryService.ts";

type AnyRecord = Record<string, unknown>;

interface HistoryWriterPort {
	buildRequestSnapshot: (input: AnyRecord) => AnyRecord;
	addResponse: (input: AnyRecord) => Promise<unknown>;
	cloneRetryPayload: (payload: unknown) => AnyRecord;
	saveDraftParsed: (input: AnyRecord) => Promise<unknown>;
	saveParsed: (input: AnyRecord) => Promise<unknown>;
}

class CampaignAiFlow {
	historyWriter: HistoryWriterPort;

	constructor({ historyWriter }: { historyWriter: HistoryWriterPort }) {
		this.historyWriter = historyWriter;
	}

	async persistGeneratedContent({
		payload,
		generatedContent,
		session,
		path,
		type,
		modelName,
		responseLanguage,
		historyUserInstructions,
		sceneId,
		imageTarget,
		parseAIResponse,
		shouldParseAIResponse,
		characterGenerationEnabled,
		encounterCreatureEditingEnabled,
		npcGenerationEnabled,
		locationGenerationEnabled,
		encounterGenerationEnabled,
		customMonsterGenerationEnabled,
		entityTargetScope,
		contextConfig,
		contextData,
		simplifiedNotesEnabled,
		autoApplyAiChanges,
		globalBasePrompt,
		imagePromptBasePrompt,
		campaignBasePrompt,
	}: AnyRecord): Promise<{ status: number; body: AnyRecord }> {
		const payloadRecord = (payload || {}) as AnyRecord;
		const pathRecord = (path || {}) as AnyRecord;
		const requestSnapshot = this.historyWriter.buildRequestSnapshot({
			type,
			modelName,
			userInstructions: historyUserInstructions,
			path,
			sceneId,
			imageTarget,
			attachedImages: payloadRecord.attachedImages,
			attachedFiles: payloadRecord.attachedFiles,
			parseAIResponse,
			shouldParseAIResponse,
			generateCharacters: characterGenerationEnabled,
			editEncounterCreatures: encounterCreatureEditingEnabled,
			generateNpcs: npcGenerationEnabled,
			generateLocations: locationGenerationEnabled,
			generateEncounters: encounterGenerationEnabled,
			generateCustomMonsters: customMonsterGenerationEnabled,
			entityScope: entityTargetScope,
			contextConfig,
			contextData,
			language: responseLanguage,
			globalBasePrompt,
			imagePromptBasePrompt,
			campaignBasePrompt,
		});

		if (!shouldParseAIResponse) {
			const aiResponse = await this.historyWriter.addResponse({
				text: generatedContent,
				path,
				type,
				modelName,
				language: responseLanguage,
				userInstructions: historyUserInstructions,
				request: requestSnapshot,
				retryPayload: this.historyWriter.cloneRetryPayload(payload),
			});
			return {
				status: 200,
				body: { prompt: generatedContent, aiResponse },
			};
		}

		const targetCampaignSlug = String(pathRecord.campaign || "");
		const beforeApplyBundle = await storage.exportCampaignBundle(targetCampaignSlug);
		const applyArgs = {
			payload: generatedContent as AnyRecord | null | undefined,
			campaignSlug: String(pathRecord.campaign || ""),
			sessionFile: session ? (pathRecord.session as string | null) : null,
			encounterId: pathRecord.encounter,
			entityScope: String(entityTargetScope || ""),
			simplifiedNotes: Boolean(simplifiedNotesEnabled),
			permissions: {
				allowCharacters: characterGenerationEnabled,
				allowCustomMonsters: customMonsterGenerationEnabled,
				allowEncounterCreatureEditing:
					encounterCreatureEditingEnabled,
				allowNpcs: npcGenerationEnabled,
				allowLocations: locationGenerationEnabled,
				allowEncounters: encounterGenerationEnabled,
			},
		};

		if (!autoApplyAiChanges) {
			const { applied, previewBundle } = await storage.withCampaignPreview(
				targetCampaignSlug,
				async () => {
					const previewApplied = await applyAiOperations(applyArgs);
					const exported = await storage.exportCampaignBundle(targetCampaignSlug);
					return { applied: previewApplied, previewBundle: exported };
				},
			);
			const bestiaryChange = applied.customBestiaryChange as
				| AnyRecord
				| undefined;
			const extraChangeResources = bestiaryChange?.hasChanges
				? buildCustomMonsterChangeResources(
						bestiaryChange.before,
						bestiaryChange.after,
					)
				: [];
			const aiResponse = await this.historyWriter.saveDraftParsed({
				beforeApplyBundle,
				previewBundle,
				generatedContent,
				path,
				type,
				modelName,
				language: responseLanguage,
				userInstructions: historyUserInstructions,
				requestSnapshot,
				retryPayload: this.historyWriter.cloneRetryPayload(payload),
				extraChangeResources,
			});
			return {
				status: 200,
				body: {
					generated: generatedContent,
					draft: true,
					aiResponse,
				},
			};
		}

		const applied = await applyAiOperations(applyArgs);
		const bestiaryChange = applied.customBestiaryChange as
			| AnyRecord
			| undefined;
		const extraChangeResources = bestiaryChange?.hasChanges
			? buildCustomMonsterChangeResources(
					bestiaryChange.before,
					bestiaryChange.after,
				)
			: [];

		const aiResponse = await this.historyWriter.saveParsed({
			beforeApplyBundle,
			generatedContent,
			path,
			type,
			modelName,
			language: responseLanguage,
			userInstructions: historyUserInstructions,
			requestSnapshot,
			retryPayload: this.historyWriter.cloneRetryPayload(payload),
			extraChangeResources,
		});
		return {
			status: 200,
			body: {
				generated: generatedContent,
				updated: applied.updated,
				aiResponse,
			},
		};
	}
}

export { CampaignAiFlow };

import { coerceAiText as asText } from "../../../ai/textUtils.ts";

type AnyRecord = Record<string, unknown>;

function hasMissingMonsterId(monsters: AnyRecord[]): boolean {
	return monsters.some((monster) => !asText(monster?.id));
}

async function normalizeCustomBestiary({
	customBestiary,
	writeCustomBestiaryMonsters,
}: {
	customBestiary: AnyRecord;
	writeCustomBestiaryMonsters: (monsters: AnyRecord[]) => Promise<AnyRecord[]>;
}): Promise<AnyRecord> {
	if (
		!Array.isArray(customBestiary.monster) ||
		!hasMissingMonsterId(customBestiary.monster as AnyRecord[])
	) {
		return customBestiary;
	}

	const normalizedMonsters = await writeCustomBestiaryMonsters(
		customBestiary.monster as AnyRecord[],
	);
	return { ...customBestiary, monster: normalizedMonsters };
}

function getCustomMonsters(customBestiary: AnyRecord): AnyRecord[] {
	return Array.isArray(customBestiary.monster)
		? (customBestiary.monster as AnyRecord[])
		: [];
}

function projectMonsterContext(monster: AnyRecord): AnyRecord {
	return {
		id: monster.id,
		name: monster.name,
		source: monster.source,
		type: monster.type,
		cr: monster.cr,
	};
}

function createCustomContextData(beforeCustomMonsters: AnyRecord[]): AnyRecord {
	return {
		campaign: {},
		sessions: [],
		customBestiary: {
			monsters: beforeCustomMonsters.map(projectMonsterContext),
		},
	};
}

function isCustomMonsterTarget(value: unknown): value is AnyRecord {
	return Boolean(value) && typeof value === "object";
}

function findFullCustomMonsterTarget(
	monsters: AnyRecord[],
	customMonsterTarget: AnyRecord,
): AnyRecord | undefined {
	const bestiaryRef = customMonsterTarget.bestiaryRef as AnyRecord | undefined;
	const source = asText(bestiaryRef?.source || customMonsterTarget.source).toUpperCase();
	if (source && source !== "CUSTOM") return undefined;
	const targetId = asText(bestiaryRef?.id ?? customMonsterTarget.id);
	if (targetId) {
		const match = monsters.find((monster) => asText(monster.id) === targetId);
		if (match) return match;
	}
	const targetName = asText(
		bestiaryRef?.name || customMonsterTarget.name,
	).toLowerCase();
	return monsters.find((monster) => asText(monster.name).toLowerCase() === targetName);
}

function attachSelectedMonster({
	customContextData,
	beforeCustomMonsters,
	customMonsterTarget,
	customMonsterMode,
	encounterLocal,
}: {
	customContextData: AnyRecord;
	beforeCustomMonsters: AnyRecord[];
	customMonsterTarget: unknown;
	customMonsterMode: unknown;
	encounterLocal: boolean;
}): void {
	if (!isCustomMonsterTarget(customMonsterTarget)) {
		return;
	}

	const fullTarget =
		!encounterLocal &&
		findFullCustomMonsterTarget(beforeCustomMonsters, customMonsterTarget);
	const customBestiary = customContextData.customBestiary as AnyRecord;
	customBestiary.selectedMonster = fullTarget || customMonsterTarget;
	customBestiary.selectedMonsterMode =
		customMonsterMode === "create-based" ? "create-based" : "edit";
}

function shouldLoadCampaignContext(
	requestPath: { campaign?: string; session?: string } | undefined,
): boolean {
	return Boolean(
		requestPath?.campaign && requestPath.campaign !== "bestiary",
	);
}

async function readOptionalCampaign(
	readCampaign: (slug: string) => Promise<AnyRecord>,
	campaignId: string,
): Promise<AnyRecord | null> {
	return readCampaign(campaignId).catch(() => null);
}

async function readOptionalSession(
	readSession: (slug: string, fileName: string) => Promise<AnyRecord>,
	campaignId: string,
	sessionId: string | undefined,
): Promise<AnyRecord | null> {
	if (!sessionId) return null;
	return readSession(campaignId, sessionId).catch(() => null);
}

async function loadCampaignContext({
	requestPath,
	contextConfig,
	customContextData,
	readCampaign,
	readSession,
	appendCampaignContext,
}: {
	requestPath: { campaign?: string; session?: string };
	contextConfig: unknown;
	customContextData: AnyRecord;
	readCampaign: (slug: string) => Promise<AnyRecord>;
	readSession: (slug: string, fileName: string) => Promise<AnyRecord>;
	appendCampaignContext: (
		targetContext: AnyRecord,
		campaignSlug: string,
		campaign: AnyRecord | null,
		contextConfig: unknown,
	) => Promise<void>;
}) {
	if (!shouldLoadCampaignContext(requestPath)) {
		return { customCampaign: null, customSession: null };
	}

	const campaignSlug = requestPath.campaign!;
	const customCampaign = await readOptionalCampaign(readCampaign, campaignSlug);
	const customSession = await readOptionalSession(
		readSession,
		campaignSlug,
		requestPath.session,
	);
	await appendCampaignContext(
		customContextData,
		campaignSlug,
		customCampaign,
		contextConfig,
	);
	return { customCampaign, customSession };
}

async function loadGenerationContext({
	payload,
	preparedRequest,
	readCustomBestiary,
	writeCustomBestiaryMonsters,
	readCampaign,
	readSession,
	appendCampaignContext,
}: {
	payload: AnyRecord;
	preparedRequest: AnyRecord;
	readCustomBestiary: () => Promise<AnyRecord>;
	writeCustomBestiaryMonsters: (monsters: AnyRecord[]) => Promise<AnyRecord[]>;
	readCampaign: (slug: string) => Promise<AnyRecord>;
	readSession: (slug: string, fileName: string) => Promise<AnyRecord>;
	appendCampaignContext: (
		targetContext: AnyRecord,
		campaignSlug: string,
		campaign: AnyRecord | null,
		contextConfig: unknown,
	) => Promise<void>;
}) {
	const initialCustomBestiary = await readCustomBestiary();
	const customBestiary = await normalizeCustomBestiary({
		customBestiary: initialCustomBestiary,
		writeCustomBestiaryMonsters,
	});
	const beforeCustomMonsters = getCustomMonsters(customBestiary);
	// Keep the complete snapshot for draft validation, outside the model's input.
	const customContextData = createCustomContextData(
		isCustomMonsterTarget(payload.customMonsterTarget) ? [] : beforeCustomMonsters,
	);
	attachSelectedMonster({
		customContextData,
		beforeCustomMonsters,
		customMonsterTarget: payload.customMonsterTarget,
		customMonsterMode: payload.customMonsterMode,
		encounterLocal: payload.historyMode === "encounter",
	});
	const campaignContext = await loadCampaignContext({
		requestPath: preparedRequest.requestPath as {
			campaign?: string;
			session?: string;
		},
		contextConfig: payload.contextConfig,
		customContextData,
		readCampaign,
		readSession,
		appendCampaignContext,
	});

	return {
		beforeCustomMonsters,
		customContextData,
		...campaignContext,
	};
}

function createGenerationInput({
	payload,
	preparedRequest,
	context,
}: {
	payload: AnyRecord;
	preparedRequest: AnyRecord;
	context: {
		customContextData: AnyRecord;
		customSession: AnyRecord | null;
		customCampaign: AnyRecord | null;
	};
}): AnyRecord {
	const requestPath = preparedRequest.requestPath as
		| { encounter?: unknown }
		| undefined;
	return {
		type: "custom-monster",
		userInstructions: payload.userInstructions,
		modelName: payload.modelName,
		attachedImages: payload.attachedImages,
		attachedFiles: payload.attachedFiles,
		contextData: context.customContextData,
		generateCharacters: false,
		generateNpcs: false,
		generateLocations: false,
		generateEncounters: false,
		entityScope: "custom-bestiary",
		language: preparedRequest.responseLanguage,
		simplifiedNotes: preparedRequest.simplifiedNotesEnabled,
		globalBasePrompt: preparedRequest.globalBasePrompt,
		imagePromptBasePrompt: preparedRequest.imagePromptBasePrompt,
		campaignBasePrompt: preparedRequest.campaignBasePrompt,
		session: context.customSession,
		campaign: context.customCampaign,
		encounterId: requestPath?.encounter,
		parseAIResponse: true,
	};
}

async function createFailedResponse({
	payload,
	generatedContent,
	historyWriter,
}: {
	payload: AnyRecord;
	generatedContent: AnyRecord;
	historyWriter: {
		saveFailed(
			payload: AnyRecord,
			error: unknown,
			status: number,
		): Promise<unknown>;
	};
}) {
	const aiResponse = await historyWriter.saveFailed(
		payload,
		generatedContent,
		500,
	);
	return { status: 500, body: { ...generatedContent, aiResponse } };
}

function prepareGeneratedContent({
	generatedContent,
	customMonsterTarget,
	fillCurrentTargetIds,
	assertGeneratedContent,
}: {
	generatedContent: AnyRecord;
	customMonsterTarget: unknown;
	fillCurrentTargetIds: (content: AnyRecord, targets: AnyRecord) => void;
	assertGeneratedContent: (content: AnyRecord, options: AnyRecord) => void;
}): void {
	fillCurrentTargetIds(generatedContent, {
		path: { campaign: "bestiary" },
		sceneId: null,
		customMonsterTarget,
	});
	assertGeneratedContent(generatedContent, {
		type: "custom-monster",
		requireOperations: true,
	});
}

function createLocalDraftInput({
	payload,
	preparedRequest,
	historyUserInstructions,
	generatedContent,
	context,
}: {
	payload: AnyRecord;
	preparedRequest: AnyRecord;
	historyUserInstructions: unknown;
	generatedContent: AnyRecord;
	context: { customSession: AnyRecord | null; customContextData: AnyRecord };
}) {
	return {
		payload,
		generatedContent,
		customMonsterTarget: payload.customMonsterTarget,
		customSession: context.customSession,
		modelName: payload.modelName,
		responseLanguage: preparedRequest.responseLanguage,
		historyUserInstructions,
		customContextData: context.customContextData,
		globalBasePrompt: preparedRequest.globalBasePrompt,
		imagePromptBasePrompt: preparedRequest.imagePromptBasePrompt,
		campaignBasePrompt: preparedRequest.campaignBasePrompt,
	};
}

function createCustomBestiaryDraftInput({
	payload,
	preparedRequest,
	historyUserInstructions,
	generatedContent,
	context,
}: {
	payload: AnyRecord;
	preparedRequest: AnyRecord;
	historyUserInstructions: unknown;
	generatedContent: AnyRecord;
	context: { beforeCustomMonsters: AnyRecord[]; customContextData: AnyRecord };
}) {
	return {
		payload,
		generatedContent,
		beforeCustomMonsters: context.beforeCustomMonsters,
		modelName: payload.modelName,
		responseLanguage: preparedRequest.responseLanguage,
		historyUserInstructions,
		customContextData: context.customContextData,
		simplifiedNotesEnabled: preparedRequest.simplifiedNotesEnabled,
		globalBasePrompt: preparedRequest.globalBasePrompt,
		imagePromptBasePrompt: preparedRequest.imagePromptBasePrompt,
		campaignBasePrompt: preparedRequest.campaignBasePrompt,
	};
}

function createDraft({
	payload,
	preparedRequest,
	historyUserInstructions,
	generatedContent,
	context,
	encounterLocalFlow,
	customMonsterFlow,
}: {
	payload: AnyRecord;
	preparedRequest: AnyRecord;
	historyUserInstructions: unknown;
	generatedContent: AnyRecord;
	context: {
		beforeCustomMonsters: AnyRecord[];
		customContextData: AnyRecord;
		customSession: AnyRecord | null;
	};
	encounterLocalFlow: {
		isEnabled(payload?: AnyRecord): unknown;
		createDraft(input: AnyRecord): unknown;
	};
	customMonsterFlow: {
		createDraft(input: AnyRecord): unknown;
	};
}) {
	if (encounterLocalFlow.isEnabled(payload)) {
		return encounterLocalFlow.createDraft(
			createLocalDraftInput({
				payload,
				preparedRequest,
				historyUserInstructions,
				generatedContent,
				context,
			}),
		);
	}

	return customMonsterFlow.createDraft(
		createCustomBestiaryDraftInput({
			payload,
			preparedRequest,
			historyUserInstructions,
			generatedContent,
			context,
		}),
	);
}

async function executeGenerateCustomMonster({
	payload,
	preparedRequest,
	historyUserInstructions,
	dependencies,
}: {
	payload: AnyRecord;
	preparedRequest: AnyRecord;
	historyUserInstructions: unknown;
	dependencies: {
		readCustomBestiary: () => Promise<AnyRecord>;
		writeCustomBestiaryMonsters: (
			monsters: unknown,
		) => Promise<AnyRecord[]>;
		readCampaign: (slug: string) => Promise<AnyRecord>;
		readSession: (slug: string, fileName: string) => Promise<AnyRecord>;
		appendCampaignContext: (
			targetContext: AnyRecord,
			campaignSlug: string,
			campaign: AnyRecord | null | undefined,
			contextConfig: unknown,
		) => Promise<void>;
		generateContent: (input: AnyRecord) => Promise<AnyRecord>;
		historyWriter: {
			saveFailed(
				payload?: AnyRecord,
				error?: unknown,
				status?: number | null,
			): Promise<unknown>;
		};
		fillCurrentTargetIds: (content: AnyRecord, targets: AnyRecord) => void;
		assertGeneratedContent: (content: AnyRecord, options: AnyRecord) => unknown;
		encounterLocalFlow: {
			isEnabled(payload?: AnyRecord): unknown;
			createDraft(input: AnyRecord): unknown;
		};
		customMonsterFlow: {
			createDraft(input: AnyRecord): unknown;
		};
	};
}) {
	const context = await loadGenerationContext({
		payload,
		preparedRequest,
		readCustomBestiary: dependencies.readCustomBestiary,
		writeCustomBestiaryMonsters: dependencies.writeCustomBestiaryMonsters,
		readCampaign: dependencies.readCampaign,
		readSession: dependencies.readSession,
		appendCampaignContext: dependencies.appendCampaignContext,
	});
	const generatedContent = await dependencies.generateContent(
		createGenerationInput({ payload, preparedRequest, context }),
	);
	if (generatedContent?.error) {
		return createFailedResponse({
			payload,
			generatedContent,
			historyWriter: dependencies.historyWriter,
		});
	}

	prepareGeneratedContent({
		generatedContent,
		customMonsterTarget: payload.customMonsterTarget,
		fillCurrentTargetIds: dependencies.fillCurrentTargetIds,
		assertGeneratedContent: dependencies.assertGeneratedContent,
	});
	return createDraft({
		payload,
		preparedRequest,
		historyUserInstructions,
		generatedContent,
		context,
		encounterLocalFlow: dependencies.encounterLocalFlow,
		customMonsterFlow: dependencies.customMonsterFlow,
	});
}

export function createGenerateCustomMonster(
	dependencies: Parameters<typeof executeGenerateCustomMonster>[0]["dependencies"],
) {
	return function generateCustomMonster(request: {
		payload: AnyRecord;
		preparedRequest: AnyRecord;
		historyUserInstructions: unknown;
	}) {
		return executeGenerateCustomMonster({ ...request, dependencies });
	};
}

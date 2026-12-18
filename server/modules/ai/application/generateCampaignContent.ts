import { coerceAiText as asText } from "../../../ai/textUtils.ts";

type AnyRecord = Record<string, unknown>;

interface CampaignGenerationDeps {
	readCampaign: (slug: string) => Promise<AnyRecord>;
	readSession: (slug: string, fileName: string) => Promise<AnyRecord>;
	appendCampaignContext: (
		targetContext: AnyRecord,
		campaignSlug: string,
		campaign: AnyRecord | null | undefined,
		contextConfig: unknown,
	) => Promise<void>;
	filterSessionData: (data: AnyRecord) => AnyRecord;
	readCustomBestiary: () => Promise<AnyRecord>;
	generateContent: (input: AnyRecord) => Promise<AnyRecord>;
	fillCurrentTargetIds: (content: AnyRecord, targets: AnyRecord) => void;
	collectMentionCandidates: (
		generatedContent: AnyRecord,
		contextData: AnyRecord,
	) => string[];
	applyMentionsToGeneratedContent: (
		generatedContent: AnyRecord,
		mentionNames: string[],
	) => void;
	historyWriter: {
		saveFailed(
			payload?: AnyRecord,
			error?: unknown,
			status?: number | null,
		): Promise<unknown>;
	};
	assertGeneratedContent: (content: AnyRecord, options: AnyRecord) => unknown;
	campaignFlow: {
		persistGeneratedContent(input: AnyRecord): Promise<unknown>;
	};
}

interface CampaignRequestInput {
	payload: AnyRecord;
	preparedRequest: AnyRecord;
	historyUserInstructions: unknown;
}

function createMissingCampaignResponse() {
	return {
		status: 400 as const,
		body: { error: "path.campaign is required." },
	};
}

function hasCampaignPath(requestPath: AnyRecord | undefined): boolean {
	return Boolean(requestPath?.campaign);
}

async function readOptionalSession(
	readSession: (slug: string, fileName: string) => Promise<AnyRecord>,
	requestPath: AnyRecord,
): Promise<AnyRecord | null> {
	return readSession(
		String(requestPath.campaign),
		requestPath.session as string,
	).catch(() => null);
}

function createCampaignContextData(): AnyRecord {
	return { campaign: {}, sessions: [] };
}

function shouldAttachCurrentSession(
	entityTargetScope: unknown,
	session: AnyRecord | null,
): boolean {
	return Boolean(entityTargetScope === "mixed" && session);
}

function attachCurrentSessionContext(
	contextData: AnyRecord,
	requestPath: AnyRecord,
	session: AnyRecord | null,
	entityTargetScope: unknown,
	filterSessionData: (data: AnyRecord) => AnyRecord,
): void {
	if (!shouldAttachCurrentSession(entityTargetScope, session)) return;
	contextData.currentSession = {
		slug: requestPath.session,
		fileName: requestPath.session,
		name: session!.name,
		data: filterSessionData(session!.data as AnyRecord),
	};
}

function shouldReadCustomBestiary(
	requestPath: AnyRecord,
	encounterGenerationEnabled: unknown,
): boolean {
	return Boolean(requestPath?.encounter || encounterGenerationEnabled);
}

function getCustomBestiaryMonsters(customBestiary: AnyRecord): AnyRecord[] {
	return Array.isArray(customBestiary.monster)
		? (customBestiary.monster as AnyRecord[])
		: [];
}

function getCustomBestiaryMonsterNames(customBestiary: AnyRecord): string[] {
	return getCustomBestiaryMonsters(customBestiary)
		.map((monster) => asText(monster?.name))
		.filter(Boolean);
}

function attachCustomBestiaryContext(
	contextData: AnyRecord,
	monsterNames: string[],
): void {
	if (monsterNames.length > 0) {
		contextData.customBestiary = { monsterNames };
	}
}

async function appendCustomBestiaryContext(
	contextData: AnyRecord,
	requestPath: AnyRecord,
	encounterGenerationEnabled: unknown,
	readCustomBestiary: () => Promise<AnyRecord>,
): Promise<void> {
	if (!shouldReadCustomBestiary(requestPath, encounterGenerationEnabled)) {
		return;
	}
	const customBestiary = await readCustomBestiary();
	attachCustomBestiaryContext(
		contextData,
		getCustomBestiaryMonsterNames(customBestiary),
	);
}

async function loadCampaignGenerationContext(
	dependencies: CampaignGenerationDeps,
	request: CampaignRequestInput,
) {
	const { payload, preparedRequest } = request;
	const requestPath = preparedRequest.requestPath as AnyRecord;
	const { entityTargetScope, encounterGenerationEnabled } = preparedRequest;
	const campaignSlug = String(requestPath.campaign);
	const campaign = await dependencies.readCampaign(campaignSlug);
	const session = await readOptionalSession(
		dependencies.readSession,
		requestPath,
	);
	const contextData = createCampaignContextData();
	await dependencies.appendCampaignContext(
		contextData,
		campaignSlug,
		campaign,
		payload.contextConfig,
	);
	attachCurrentSessionContext(
		contextData,
		requestPath,
		session,
		entityTargetScope,
		dependencies.filterSessionData,
	);
	await appendCustomBestiaryContext(
		contextData,
		requestPath,
		encounterGenerationEnabled,
		dependencies.readCustomBestiary,
	);
	return { campaign, session, contextData };
}

function createGenerationInput(
	request: CampaignRequestInput,
	loaded: {
		campaign: AnyRecord;
		session: AnyRecord | null;
		contextData: AnyRecord;
	},
): AnyRecord {
	const { payload, preparedRequest } = request;
	const requestPath = preparedRequest.requestPath as AnyRecord;
	return {
		type: payload.type,
		session: loaded.session,
		campaign: loaded.campaign,
		userInstructions: payload.userInstructions,
		modelName: payload.modelName,
		encounterId: requestPath.encounter,
		sceneId: payload.sceneId,
		imageTarget: payload.imageTarget,
		attachedImages: payload.attachedImages,
		attachedFiles: payload.attachedFiles,
		parseAIResponse: preparedRequest.shouldParseAIResponse,
		contextData: loaded.contextData,
		generateCharacters: preparedRequest.characterGenerationEnabled,
		...(preparedRequest.encounterCreatureEditingEnabled
			? { editEncounterCreatures: true }
			: {}),
		generateNpcs: preparedRequest.npcGenerationEnabled,
		generateLocations: preparedRequest.locationGenerationEnabled,
		generateEncounters: preparedRequest.encounterGenerationEnabled,
		generateCustomMonsters: preparedRequest.customMonsterGenerationEnabled,
		entityScope: preparedRequest.entityTargetScope,
		language: preparedRequest.responseLanguage,
		simplifiedNotes: preparedRequest.simplifiedNotesEnabled,
		globalBasePrompt: preparedRequest.globalBasePrompt,
		imagePromptBasePrompt: preparedRequest.imagePromptBasePrompt,
		campaignBasePrompt: preparedRequest.campaignBasePrompt,
	};
}

function completeCurrentTargets(
	dependencies: CampaignGenerationDeps,
	request: CampaignRequestInput,
	generatedContent: AnyRecord,
): void {
	if (!request.preparedRequest.shouldParseAIResponse) return;
	dependencies.fillCurrentTargetIds(generatedContent, {
		path: request.preparedRequest.requestPath,
		sceneId: request.payload.sceneId,
		customMonsterTarget: null,
	});
}

function shouldApplyGeneratedMentions(
	shouldParseAIResponse: unknown,
	generatedContent: unknown,
): boolean {
	return Boolean(
		shouldParseAIResponse &&
			generatedContent &&
			typeof generatedContent === "object",
	);
}

function applyGeneratedMentions(
	dependencies: CampaignGenerationDeps,
	shouldParseAIResponse: unknown,
	generatedContent: AnyRecord,
	contextData: AnyRecord,
): void {
	if (!shouldApplyGeneratedMentions(shouldParseAIResponse, generatedContent)) {
		return;
	}
	const mentionNames = dependencies.collectMentionCandidates(
		generatedContent,
		contextData,
	);
	dependencies.applyMentionsToGeneratedContent(generatedContent, mentionNames);
}

function postProcessGeneratedContent(
	dependencies: CampaignGenerationDeps,
	request: CampaignRequestInput,
	loaded: { contextData: AnyRecord },
	generatedContent: AnyRecord,
): void {
	completeCurrentTargets(dependencies, request, generatedContent);
	applyGeneratedMentions(
		dependencies,
		request.preparedRequest.shouldParseAIResponse,
		generatedContent,
		loaded.contextData,
	);
}

async function getGeneratedFailureResult(
	dependencies: CampaignGenerationDeps,
	payload: AnyRecord,
	generatedContent: AnyRecord,
) {
	if (!generatedContent?.error) return null;
	const aiResponse = await dependencies.historyWriter.saveFailed(
		payload,
		generatedContent,
		500,
	);
	return { status: 500 as const, body: { ...generatedContent, aiResponse } };
}

function validateGeneratedContent(
	dependencies: CampaignGenerationDeps,
	request: CampaignRequestInput,
	generatedContent: AnyRecord,
): void {
	if (!request.preparedRequest.shouldParseAIResponse) return;
	dependencies.assertGeneratedContent(generatedContent, {
		type: request.payload.type,
		requireExplicitEntityScope:
			request.preparedRequest.entityTargetScope === "mixed",
	});
}

function createPersistenceInput(
	request: CampaignRequestInput,
	loaded: { session: AnyRecord | null; contextData: AnyRecord },
	generatedContent: AnyRecord,
): AnyRecord {
	const { payload, preparedRequest, historyUserInstructions } = request;
	return {
		payload,
		generatedContent,
		session: loaded.session,
		path: preparedRequest.requestPath,
		type: payload.type,
		modelName: payload.modelName,
		responseLanguage: preparedRequest.responseLanguage,
		historyUserInstructions,
		sceneId: payload.sceneId,
		imageTarget: payload.imageTarget,
		parseAIResponse: payload.parseAIResponse,
		shouldParseAIResponse: preparedRequest.shouldParseAIResponse,
		characterGenerationEnabled: preparedRequest.characterGenerationEnabled,
		...(preparedRequest.encounterCreatureEditingEnabled
			? { encounterCreatureEditingEnabled: true }
			: {}),
		npcGenerationEnabled: preparedRequest.npcGenerationEnabled,
		locationGenerationEnabled: preparedRequest.locationGenerationEnabled,
		encounterGenerationEnabled: preparedRequest.encounterGenerationEnabled,
		customMonsterGenerationEnabled:
			preparedRequest.customMonsterGenerationEnabled,
		entityTargetScope: preparedRequest.entityTargetScope,
		contextConfig: payload.contextConfig,
		contextData: loaded.contextData,
		simplifiedNotesEnabled: preparedRequest.simplifiedNotesEnabled,
		autoApplyAiChanges: preparedRequest.autoApplyAiChanges,
		globalBasePrompt: preparedRequest.globalBasePrompt,
		imagePromptBasePrompt: preparedRequest.imagePromptBasePrompt,
		campaignBasePrompt: preparedRequest.campaignBasePrompt,
	};
}

async function executeGenerateCampaignContent(
	dependencies: CampaignGenerationDeps,
	request: CampaignRequestInput,
) {
	if (
		!hasCampaignPath(
			request.preparedRequest.requestPath as AnyRecord | undefined,
		)
	) {
		return createMissingCampaignResponse();
	}
	const loaded = await loadCampaignGenerationContext(dependencies, request);
	const generatedContent = await dependencies.generateContent(
		createGenerationInput(request, loaded),
	);
	postProcessGeneratedContent(dependencies, request, loaded, generatedContent);
	const failure = await getGeneratedFailureResult(
		dependencies,
		request.payload,
		generatedContent,
	);
	if (failure) return failure;
	validateGeneratedContent(dependencies, request, generatedContent);
	return dependencies.campaignFlow.persistGeneratedContent(
		createPersistenceInput(request, loaded, generatedContent),
	);
}

export function createGenerateCampaignContent(
	dependencies: CampaignGenerationDeps,
) {
	return async function generateCampaignContent(
		request: CampaignRequestInput,
	) {
		return executeGenerateCampaignContent(dependencies, request);
	};
}

import { coerceAiText as asText } from "../../../ai/textUtils.ts";

type AnyRecord = Record<string, unknown>;

function readProperty(value: unknown, key: string): unknown {
	if (value === null || value === undefined) return undefined;
	return (value as AnyRecord)[key];
}

export function isBestiaryImagePromptRequestPayload(
	payload: AnyRecord = {},
): boolean {
	if (readProperty(payload, "type") !== "image") return false;
	const requestPath = readProperty(payload, "path");
	if (readProperty(requestPath, "campaign") === "bestiary") return true;
	const imageTarget = readProperty(payload, "imageTarget");
	return asText(readProperty(imageTarget, "type")) === "custom-monster";
}

function asRequestPath(requestPath: unknown): AnyRecord {
	if (requestPath && typeof requestPath === "object") {
		return requestPath as AnyRecord;
	}
	return {};
}

export function getGenerateRequestPath(payload: AnyRecord = {}): AnyRecord {
	const requestPath = readProperty(payload, "path");
	const campaign = readProperty(requestPath, "campaign");
	if (isBestiaryImagePromptRequestPayload(payload) && !campaign) {
		return { campaign: "bestiary", session: null, encounter: null };
	}
	return asRequestPath(requestPath);
}

function asSettingsRecord(settings: unknown): AnyRecord {
	if (settings === null || settings === undefined) return {};
	return Object(settings) as AnyRecord;
}

function getCampaignPrompt(
	settings: AnyRecord,
	promptMapKey: string,
	campaignSlug: unknown,
): string {
	const candidate = settings[promptMapKey];
	const prompts =
		candidate && typeof candidate === "object" ? (candidate as AnyRecord) : {};
	return asText(prompts[String(campaignSlug ?? "")]);
}

function getCampaignBasePrompt(
	settings: AnyRecord,
	campaignSlug: unknown,
): string {
	return getCampaignPrompt(settings, "campaignAiBasePrompts", campaignSlug);
}

function getCampaignImagePromptBasePrompt(
	settings: AnyRecord,
	campaignSlug: unknown,
): string {
	return getCampaignPrompt(
		settings,
		"campaignImagePromptBasePrompts",
		campaignSlug,
	);
}

function getResponseLanguage(payload: AnyRecord): string {
	return String(payload.language || "")
		.trim()
		.toLowerCase();
}

function getPreflightError(
	responseLanguage: string,
	apiKeyConfigured: boolean,
): { status: number; message: string } | null {
	if (!responseLanguage) {
		return { status: 400, message: "language is required." };
	}
	if (!apiKeyConfigured) {
		return { status: 500, message: "GEMINI_API_KEY is not configured." };
	}
	return null;
}

function isParsingRequested(payload: AnyRecord): boolean {
	if (payload.type === "image") return false;
	return Boolean(payload.parseAIResponse);
}

function encounterTargetAllowsParsing(
	requestPath: AnyRecord,
	requestedGeneration: boolean,
	requestedCreatureEditing: boolean,
): boolean {
	if (!readProperty(requestPath, "encounter")) return true;
	return requestedGeneration || requestedCreatureEditing;
}

function getSimplifiedNotesSetting(
	settings: AnyRecord,
	campaign: AnyRecord | null | undefined,
): boolean {
	if (
		campaign &&
		typeof campaign === "object" &&
		typeof campaign.simplifiedNotes === "boolean"
	) {
		return campaign.simplifiedNotes;
	}
	return Boolean(settings.simplifiedNotes);
}

async function readRequestCampaign(
	readCampaign: ((slug: string) => Promise<AnyRecord>) | undefined,
	requestPath: AnyRecord,
): Promise<AnyRecord | null> {
	if (typeof readCampaign !== "function") return null;
	const campaignSlug = requestPath?.campaign;
	if (!campaignSlug || campaignSlug === "bestiary") return null;
	return readCampaign(String(campaignSlug));
}

function enableWhenParsing(
	shouldParseAIResponse: boolean,
	requestedValue: unknown,
): boolean {
	if (!shouldParseAIResponse) return false;
	return Boolean(requestedValue);
}

function getParsingPolicy(payload: AnyRecord, requestPath: AnyRecord) {
	const requestedEncounterGeneration = Boolean(payload.generateEncounters);
	const requestedCreatureEditing = Boolean(payload.editEncounterCreatures);
	const shouldParseAIResponse =
		isParsingRequested(payload) &&
		encounterTargetAllowsParsing(
			requestPath,
			requestedEncounterGeneration,
			requestedCreatureEditing,
		);
	return {
		shouldParseAIResponse,
		encounterCreatureEditingEnabled: Boolean(
			shouldParseAIResponse &&
				readProperty(requestPath, "encounter") &&
				requestedCreatureEditing,
		),
		encounterGenerationEnabled: enableWhenParsing(
			shouldParseAIResponse,
			requestedEncounterGeneration,
		),
	};
}

function getParsedGenerationToggle(
	shouldParseAIResponse: boolean,
	value: unknown,
): boolean {
	if (!shouldParseAIResponse) return true;
	return value !== false;
}

function getGenerationPolicy(
	payload: AnyRecord,
	parsingPolicy: ReturnType<typeof getParsingPolicy>,
) {
	const { shouldParseAIResponse, encounterGenerationEnabled } = parsingPolicy;
	return {
		customMonsterGenerationEnabled:
			encounterGenerationEnabled && Boolean(payload.generateCustomMonsters),
		characterGenerationEnabled: getParsedGenerationToggle(
			shouldParseAIResponse,
			payload.generateCharacters,
		),
		npcGenerationEnabled: getParsedGenerationToggle(
			shouldParseAIResponse,
			payload.generateNpcs,
		),
		locationGenerationEnabled: getParsedGenerationToggle(
			shouldParseAIResponse,
			payload.generateLocations,
		),
	};
}

function getEntityTargetScope(
	shouldParseAIResponse: boolean,
	requestPath: AnyRecord,
): "campaign" | "mixed" {
	if (!shouldParseAIResponse) return "campaign";
	if (!readProperty(requestPath, "session")) return "campaign";
	if (readProperty(requestPath, "encounter")) return "campaign";
	return "mixed";
}

function hasImagePromptOverride(payload: AnyRecord): boolean {
	if (payload.type !== "image") return false;
	return Object.prototype.hasOwnProperty.call(
		payload,
		"imagePromptBasePromptOverride",
	);
}

function getImagePromptBasePrompt(
	payload: AnyRecord,
	settings: AnyRecord,
	requestPath: AnyRecord,
): string {
	if (hasImagePromptOverride(payload)) {
		return asText(payload.imagePromptBasePromptOverride);
	}
	return (
		getCampaignImagePromptBasePrompt(settings, requestPath?.campaign) ||
		asText(settings.imagePromptBasePrompt)
	);
}

function createPreparedResult({
	payload,
	requestPath,
	responseLanguage,
	settings,
	campaign,
	parsingPolicy,
}: {
	payload: AnyRecord;
	requestPath: AnyRecord;
	responseLanguage: string;
	settings: AnyRecord;
	campaign: AnyRecord | null;
	parsingPolicy: ReturnType<typeof getParsingPolicy>;
}) {
	return {
		error: null,
		requestPath,
		responseLanguage,
		isBestiaryImagePromptRequest: isBestiaryImagePromptRequestPayload(payload),
		...parsingPolicy,
		...getGenerationPolicy(payload, parsingPolicy),
		entityTargetScope: getEntityTargetScope(
			parsingPolicy.shouldParseAIResponse,
			requestPath,
		),
		simplifiedNotesEnabled: getSimplifiedNotesSetting(settings, campaign),
		autoApplyAiChanges: settings.autoApplyAiChanges !== false,
		globalBasePrompt: asText(settings.aiBasePrompt),
		imagePromptBasePrompt: getImagePromptBasePrompt(
			payload,
			settings,
			requestPath,
		),
		campaignBasePrompt: getCampaignBasePrompt(
			settings,
			requestPath?.campaign,
		),
	};
}

export async function prepareGenerateAiRequest({
	payload = {},
	apiKeyConfigured,
	readSettings,
	readCampaign,
}: {
	payload?: AnyRecord;
	apiKeyConfigured: boolean;
	readSettings: () => Promise<unknown>;
	readCampaign?: (slug: string) => Promise<AnyRecord>;
}) {
	const responseLanguage = getResponseLanguage(payload);
	const preflightError = getPreflightError(responseLanguage, apiKeyConfigured);
	if (preflightError) return { error: preflightError };

	const requestPath = getGenerateRequestPath(payload);
	const parsingPolicy = getParsingPolicy(payload, requestPath);
	const settings = asSettingsRecord(await readSettings());
	const campaign = await readRequestCampaign(readCampaign, requestPath);
	return createPreparedResult({
		payload,
		requestPath,
		responseLanguage,
		settings,
		campaign,
		parsingPolicy,
	});
}

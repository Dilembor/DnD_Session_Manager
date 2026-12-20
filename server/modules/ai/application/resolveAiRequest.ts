const SUPPORTED_REQUEST_TYPES = new Set([
	"campaign",
	"scene",
	"encounter",
	"character",
	"npc",
	"location",
	"custom-monster",
]);

const STRUCTURED_REQUEST_TYPES = new Set(SUPPORTED_REQUEST_TYPES);
const RESPONSE_LANGUAGE_ALIASES = new Map([
	["uk", "Ukrainian"],
	["ua", "Ukrainian"],
	["ukrainian", "Ukrainian"],
	["en", "English"],
	["english", "English"],
]);

export function normalizeResponseLanguage(language: unknown): {
	code: string;
	label: string;
} {
	const code = String(language || "").trim().toLowerCase();
	if (!code) throw new Error("language is required");
	return { code, label: RESPONSE_LANGUAGE_ALIASES.get(code) || code };
}

export function normalizeModelName(name: unknown): string {
	return String(name || "")
		.replace(/^models\//, "")
		.trim();
}

export function selectAiModel(
	availableModels: {
		models: Array<{ name: string }>;
		defaultModel?: string;
		source?: string;
		error?: string;
	},
	requestedName?: unknown,
): string {
	const requestedModel = normalizeModelName(requestedName);
	if (availableModels.source === "openai" || availableModels.source === "combined") {
		const selected = requestedModel || availableModels.defaultModel;
		if (selected && availableModels.models.some(item => item.name === selected)) return selected;
		throw new Error(availableModels.error || "Selected model unavailable. Refresh the model list.");
	}
	if (availableModels.source === "ollama") {
		const selected = requestedModel || availableModels.defaultModel;
		if (selected && availableModels.models.some((item) => item.name === selected)) return selected;
		throw new Error(availableModels.error || "Ollama model unavailable. Select an installed local model.");
	}
	if (
		requestedModel &&
		!availableModels.models.some((item) => item.name === requestedModel)
	) {
		throw new Error(
			"Selected Gemini model is unavailable. Refresh the model list and select another model.",
		);
	}
	const selected = requestedModel || availableModels.defaultModel;
	if (!selected) {
		throw new Error(
			availableModels.error ||
				"No Gemini models are available. Check the API key and try again.",
		);
	}
	return selected;
}

function isGenerationEnabled(value: unknown): boolean {
	return value !== false;
}

function resolveGenerationFlags({
	generateCharacters,
	generateNpcs,
	generateLocations,
	generateEncounters,
	generateCustomMonsters,
	editEncounterCreatures,
	encounterId,
}: {
	generateCharacters?: unknown;
	generateNpcs?: unknown;
	generateLocations?: unknown;
	generateEncounters?: unknown;
	generateCustomMonsters?: unknown;
	editEncounterCreatures?: unknown;
	encounterId?: unknown;
}) {
	const encounterGenerationEnabled = Boolean(generateEncounters);
	return {
		characterGenerationEnabled: isGenerationEnabled(generateCharacters),
		customMonsterGenerationEnabled:
			encounterGenerationEnabled && Boolean(generateCustomMonsters),
		encounterCreatureEditingEnabled: Boolean(
			encounterId && editEncounterCreatures,
		),
		encounterGenerationEnabled,
		locationGenerationEnabled: isGenerationEnabled(generateLocations),
		npcGenerationEnabled: isGenerationEnabled(generateNpcs),
	};
}

function canUseSessionEntityScope(
	session: unknown,
	encounterId: unknown,
	entityScope: unknown,
): boolean {
	return Boolean(session) && !encounterId && entityScope !== "campaign";
}

function resolveEntityTargetScope(
	session: unknown,
	encounterId: unknown,
	entityScope: unknown,
): "campaign" | "session" | "mixed" {
	if (!canUseSessionEntityScope(session, encounterId, entityScope)) {
		return "campaign";
	}
	return entityScope === "session" ? "session" : "mixed";
}

function canParseAiResponse(
	parseAIResponse: unknown,
	encounterId: unknown,
	encounterEnabled: boolean,
	creatureEditingEnabled: boolean,
): boolean {
	return (
		Boolean(parseAIResponse) &&
		(!encounterId || encounterEnabled || creatureEditingEnabled)
	);
}

function resolveEffectiveParsing(
	type: unknown,
	parseAIResponse: unknown,
	encounterId: unknown,
	encounterEnabled: boolean,
	creatureEditingEnabled: boolean,
): boolean {
	return (
		type === "custom-monster" ||
		canParseAiResponse(
			parseAIResponse,
			encounterId,
			encounterEnabled,
			creatureEditingEnabled,
		)
	);
}

function resolveRequestedType(
	type: unknown,
	encounterGenerationEnabled: boolean,
): unknown {
	return type === "encounter" && !encounterGenerationEnabled ? null : type;
}

function resolveRouteUseKey(encounterId: unknown, session: unknown): string {
	if (encounterId) return "encounter";
	if (session) return "scene";
	return "campaign";
}

function resolveParsedUseKey(
	requestedType: unknown,
	encounterId: unknown,
	session: unknown,
): string {
	return typeof requestedType === "string" &&
		SUPPORTED_REQUEST_TYPES.has(requestedType)
		? requestedType
		: resolveRouteUseKey(encounterId, session);
}

function resolveUseKey(
	requestedType: unknown,
	effectiveParseAIResponse: boolean,
	encounterId: unknown,
	session: unknown,
): string {
	if (requestedType === "image") return "image";
	return effectiveParseAIResponse
		? resolveParsedUseKey(requestedType, encounterId, session)
		: "prompt";
}

function usesStructuredJsonContract(
	effectiveParseAIResponse: boolean,
	useKey: string,
): boolean {
	return effectiveParseAIResponse && STRUCTURED_REQUEST_TYPES.has(useKey);
}

export function resolveAiRequest({
	type,
	session,
	encounterId,
	parseAIResponse,
	generateCharacters,
	generateNpcs,
	generateLocations,
	generateEncounters,
	generateCustomMonsters,
	editEncounterCreatures,
	entityScope,
	language,
	simplifiedNotes,
}: {
	type?: unknown;
	session?: unknown;
	encounterId?: unknown;
	parseAIResponse?: unknown;
	generateCharacters?: unknown;
	generateNpcs?: unknown;
	generateLocations?: unknown;
	generateEncounters?: unknown;
	generateCustomMonsters?: unknown;
	editEncounterCreatures?: unknown;
	entityScope?: unknown;
	language?: unknown;
	simplifiedNotes?: unknown;
}) {
	const responseLanguage = normalizeResponseLanguage(language);
	const simplifiedNotesEnabled = Boolean(simplifiedNotes);
	const generationFlags = resolveGenerationFlags({
		generateCharacters,
		generateNpcs,
		generateLocations,
		generateEncounters,
		generateCustomMonsters,
		editEncounterCreatures,
		encounterId,
	});
	const entityTargetScope = resolveEntityTargetScope(
		session,
		encounterId,
		entityScope,
	);
	const effectiveParseAIResponse = resolveEffectiveParsing(
		type,
		parseAIResponse,
		encounterId,
		generationFlags.encounterGenerationEnabled,
		generationFlags.encounterCreatureEditingEnabled,
	);
	const encounterCreatureEditingEnabled = Boolean(
		effectiveParseAIResponse &&
			generationFlags.encounterCreatureEditingEnabled,
	);
	const requestedType = resolveRequestedType(
		type,
		generationFlags.encounterGenerationEnabled,
	);
	const useKey = resolveUseKey(
		requestedType,
		effectiveParseAIResponse,
		encounterId,
		session,
	);
	return {
		characterGenerationEnabled: generationFlags.characterGenerationEnabled,
		customMonsterGenerationEnabled:
			generationFlags.customMonsterGenerationEnabled,
		encounterCreatureEditingEnabled,
		effectiveParseAIResponse,
		encounterGenerationEnabled: generationFlags.encounterGenerationEnabled,
		entityTargetScope,
		locationGenerationEnabled: generationFlags.locationGenerationEnabled,
		npcGenerationEnabled: generationFlags.npcGenerationEnabled,
		responseLanguage,
		simplifiedNotesEnabled,
		useKey,
		usesStructuredJsonContract: usesStructuredJsonContract(
			effectiveParseAIResponse,
			useKey,
		),
	};
}

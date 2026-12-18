import storage from "./storage.ts";
import { hydrateEncounterContext } from "./modules/ai/application/encounterBestiaryContext.ts";
import { buildPromptContext } from "./modules/ai/application/buildPromptContext.ts";
import { buildUserPrompt } from "./modules/ai/application/buildUserPrompt.ts";
import { buildSystemInstruction } from "./modules/ai/application/buildSystemInstruction.ts";
import {
	normalizeModelName,
	resolveAiRequest,
	selectAiModel,
} from "./modules/ai/application/resolveAiRequest.ts";
import {
	extractFirstJsonObject,
	parseAiResponseText,
	stripOuterJsonFence,
} from "./modules/ai/application/parseAiResponse.ts";
import { generateOllamaText, listOllamaModels } from "./modules/ai/infrastructure/ollamaGateway.ts";
import { geminiGateway } from "./modules/ai/infrastructure/geminiGateway.ts";
import {
	buildFileParts,
	buildImageParts,
	collectImageUrls,
	resolveLocalImageUrl,
} from "./modules/ai/infrastructure/attachmentParts.ts";

const GEMINI_MODELS_ENDPOINT =
	"https://generativelanguage.googleapis.com/v1beta/models";
const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;

interface ModelDescriptor {
	name: string;
	displayName: string;
	description: string;
	inputTokenLimit: unknown;
	outputTokenLimit: unknown;
}

interface AvailableModelsResult {
	models: ModelDescriptor[];
	imageModels: ModelDescriptor[];
	defaultModel: string;
	source: string;
	error?: string;
	geminiKeyMissing?: boolean;
}

let modelCache: {
	expiresAt: number;
	data: AvailableModelsResult | null;
} = {
	expiresAt: 0,
	data: null,
};

function clearModelCache(): void {
	modelCache = {
		expiresAt: 0,
		data: null,
	};
}

function pickDefaultModel(models: ModelDescriptor[]): string {
	return models[0]?.name || "";
}

function modelRank(name: string): number {
	if (/(?:^|-)pro(?:-|$)/i.test(name)) return 0;
	if (/(?:^|-)flash-lite(?:-|$)/i.test(name)) return 2;
	if (/(?:^|-)flash(?:-|$)/i.test(name)) return 1;
	return 3;
}

function isImageModel(model: Record<string, unknown>): boolean {
	return (
		/(?:image|nano[\s-]*banana)/i.test(
			`${String(model.name || "")} ${String(model.displayName || "")}`,
		) &&
		!/(?:preview|tts|omni|lyria)/i.test(
			`${String(model.name || "")} ${String(model.displayName || "")}`,
		)
	);
}

function toModelDescriptor(model: Record<string, unknown>): ModelDescriptor {
	const name = normalizeModelName(model.name);
	return {
		name,
		displayName: String(model.displayName || name),
		description: String(model.description || ""),
		inputTokenLimit: model.inputTokenLimit,
		outputTokenLimit: model.outputTokenLimit,
	};
}

async function listAvailableModels(options: {
	forceRefresh?: boolean;
	modelName?: unknown;
	catalog?: "all" | "gemini";
} = {}): Promise<AvailableModelsResult> {
	const requested = normalizeModelName(options.modelName);
	if (options.catalog === "gemini" || (requested && !requested.startsWith("ollama/"))) {
		return listGeminiModels(options);
	}
	const { ollamaModel, ollamaContext } = await storage.readSettings();
	const preferred = typeof ollamaModel === "string" ? ollamaModel : "";
	if (options.catalog === "all") {
		const [cloud, local] = await Promise.all([
			listGeminiModels(options),
			listOllamaModels("", ollamaContext),
		]);
		const localDefault = local.models.find((item) => item.name === preferred)?.name || local.defaultModel;
		return {
			models: [...cloud.models, ...local.models],
			imageModels: cloud.imageModels,
			defaultModel: preferred ? localDefault || preferred : cloud.defaultModel || localDefault,
			source: "combined",
			geminiKeyMissing: !process.env.GEMINI_API_KEY,
			error: local.error || cloud.error,
		};
	}
	if (requested || preferred) return listOllamaModels(requested || preferred, ollamaContext);
	return listGeminiModels(options);
}

async function listGeminiModels({
	forceRefresh = false,
}: { forceRefresh?: boolean } = {}): Promise<AvailableModelsResult> {
	const now = Date.now();
	if (!forceRefresh && modelCache.data && modelCache.expiresAt > now) {
		return modelCache.data;
	}

	if (!process.env.GEMINI_API_KEY) {
		const fallback: AvailableModelsResult = {
			models: [],
			imageModels: [],
			defaultModel: "",
			source: "fallback",
		};
		modelCache = { data: fallback, expiresAt: now + MODEL_CACHE_TTL_MS };
		return fallback;
	}

	try {
		let pageToken = "";
		const allModels: Record<string, unknown>[] = [];
		do {
			const params = new URLSearchParams({
				pageSize: "1000",
				key: process.env.GEMINI_API_KEY,
			});
			if (pageToken) params.set("pageToken", pageToken);
			const response = await fetch(`${GEMINI_MODELS_ENDPOINT}?${params}`, { signal: AbortSignal.timeout(6000) });
			if (!response.ok) {
				throw new Error(
					`Gemini models request failed: ${response.status}`,
				);
			}
			const payload = (await response.json()) as {
				models?: Record<string, unknown>[];
				nextPageToken?: string;
			};
			allModels.push(...(payload.models || []));
			pageToken = payload.nextPageToken || "";
		} while (pageToken);

		const supported = allModels
			.filter((model) => Array.isArray(model.supportedGenerationMethods))
			.filter((model) =>
				(model.supportedGenerationMethods as unknown[]).includes(
					"generateContent",
				),
			);
		const models = supported
			.filter(
				(model) =>
					!/(?:preview|tts|image|nano[\s-]*banana|omni|lyria)/i.test(
						`${String(model.name || "")} ${String(model.displayName || "")}`,
					),
			)
			.map(toModelDescriptor)
			.filter((model) => model.name);
		const ordered = Array.from(
			new Map(models.map((model) => [model.name, model])).values(),
		).sort(
			(a, b) =>
				modelRank(a.name) - modelRank(b.name) ||
				b.name.localeCompare(a.name, "en", { numeric: true }),
		);
		const imageModels = Array.from(
			new Map(
				supported
					.filter(isImageModel)
					.map(toModelDescriptor)
					.map((model) => [model.name, model]),
			).values(),
		).sort(
			(a, b) =>
				modelRank(a.name) - modelRank(b.name) ||
				b.name.localeCompare(a.name, "en", { numeric: true }),
		);

		const result: AvailableModelsResult = {
			models: ordered,
			imageModels,
			defaultModel: pickDefaultModel(ordered),
			source: "api",
		};
		modelCache = { data: result, expiresAt: now + MODEL_CACHE_TTL_MS };
		return result;
	} catch (error) {
		const fallback: AvailableModelsResult = {
			models: [],
			imageModels: [],
			defaultModel: "",
			source: "fallback",
			error: error instanceof Error ? error.message : String(error),
		};
		return fallback;
	}
}

async function generateContent({
	type,
	session,
	campaign,
	userInstructions,
	encounterId,
	sceneId,
	imageTarget,
	attachedImages,
	attachedFiles,
	parseAIResponse,
	contextData,
	generateCharacters,
	generateNpcs,
	generateLocations,
	generateEncounters,
	generateCustomMonsters,
	editEncounterCreatures,
	entityScope,
	modelName,
	language,
	simplifiedNotes,
	globalBasePrompt,
	imagePromptBasePrompt,
	campaignBasePrompt,
}: Record<string, unknown>): Promise<unknown> {
	const {
		characterGenerationEnabled,
		customMonsterGenerationEnabled,
		encounterCreatureEditingEnabled,
		effectiveParseAIResponse,
		encounterGenerationEnabled,
		entityTargetScope,
		locationGenerationEnabled,
		npcGenerationEnabled,
		responseLanguage,
		simplifiedNotesEnabled,
		useKey,
		usesStructuredJsonContract,
	} = resolveAiRequest({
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
	});

	const availableModels = await listAvailableModels({ modelName });
	const selectedModel = selectAiModel(availableModels, String(modelName || ""));
	const systemInstruction = buildSystemInstruction({
		useKey,
		responseLanguage,
		usesStructuredJsonContract,
		simplifiedNotesEnabled,
		effectiveParseAIResponse,
		npcGenerationEnabled,
		locationGenerationEnabled,
		encounterGenerationEnabled,
		customMonsterGenerationEnabled,
		encounterCreatureEditingEnabled,
		characterGenerationEnabled,
		entityTargetScope,
		globalBasePrompt: globalBasePrompt as string | undefined,
		campaignBasePrompt: campaignBasePrompt as string | undefined,
		imagePromptBasePrompt: imagePromptBasePrompt as string | undefined,
	});

	let cachedIndexPromise: Promise<Map<string, Record<string, unknown>>> | null = null;
	const loadBestiaryIndex = (): Promise<Map<string, Record<string, unknown>>> => {
		if (!cachedIndexPromise) cachedIndexPromise = storage.getBestiaryIndex();
		return cachedIndexPromise;
	};
	const resolvedSessionData = await hydrateEncounterContext(
		(session as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined,
		loadBestiaryIndex,
	);
	const ctxData = contextData as Record<string, unknown> | undefined;
	const currentSess = ctxData?.currentSession as Record<string, unknown> | undefined;
	const resolvedCurrentSessionData = currentSess?.data
		? await hydrateEncounterContext(
				currentSess.data as Record<string, unknown>,
				loadBestiaryIndex,
			)
		: currentSess?.data;
	const hydratedContextData =
		resolvedCurrentSessionData !== currentSess?.data
			? {
					...ctxData,
					currentSession: {
						...currentSess,
						data: resolvedCurrentSessionData,
					},
				}
			: ctxData;
	const sessObj = session as Record<string, unknown> | undefined;
	const contextJson = buildPromptContext({
		campaign: campaign as Record<string, unknown> | null | undefined,
		session: (resolvedSessionData === sessObj?.data
			? sessObj
			: { ...sessObj, data: resolvedSessionData }) as Record<string, unknown> | null | undefined,
		contextData: hydratedContextData,
		entityTargetScope,
		encounterId,
		simplifiedNotesEnabled,
		encounterCreatureEditingEnabled,
	});
	const userPrompt = buildUserPrompt({
		contextJson,
		useKey,
		imageTarget: imageTarget as { type?: unknown } | null | undefined,
		sceneId,
		entityTargetScope,
		encounterId,
		customMonsterGenerationEnabled,
		encounterGenerationEnabled,
		encounterCreatureEditingEnabled,
		userInstructions,
	});
	const imageParts = await buildImageParts(
		Array.isArray(attachedImages) ? attachedImages : [],
	);
	const fileParts = buildFileParts(
		Array.isArray(attachedFiles) ? attachedFiles : [],
	);
	const attachmentParts = [...imageParts, ...fileParts];
	const request = {
		modelName: selectedModel,
		systemInstruction,
		useJsonResponse: useKey !== "prompt" && useKey !== "image",
		userPrompt,
		attachmentParts,
	};
	const text = availableModels.source === "ollama"
		? await generateOllamaText({
			...request,
			contextLength: Number(availableModels.models.find((item) => item.name === selectedModel)?.inputTokenLimit),
		})
		: await geminiGateway.generateText(request);

	return parseAiResponseText({
		text,
		shouldParse: Boolean(effectiveParseAIResponse),
	});
}

const __test = {
	stripOuterJsonFence,
	extractFirstJsonObject,
	collectImageUrls,
	resolveLocalImageUrl,
	buildImageParts,
};

const aiService = {
	generateContent,
	listAvailableModels,
	clearModelCache,
	__test,
};

export {
	aiService,
	generateContent,
	listAvailableModels,
	clearModelCache,
	__test,
};
export default aiService;

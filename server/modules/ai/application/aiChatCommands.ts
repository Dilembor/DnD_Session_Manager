import {
	askAboutCreature, askAboutSource, createProposalCache, readCreatureChoice, resumeProposal, usesCreatureChoice,
} from "./bestiaryClarification.ts";
import { DEFAULT_OLLAMA_CONTEXT } from "../domain/ollamaContext.ts";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { SqliteStorage } from "../../../storage.ts";
import {
	stripMonsterOnlyTags,
	stripMonsterOnlyTagsFromOperations,
} from "../domain/creatureTextTags.ts";
interface AiChatRepository {
	list(campaignSlug: string): Promise<AnyRecord[]>;
	get(campaignSlug: string, chatId: unknown): Promise<AnyRecord | null>;
	create(campaignSlug: string, payload?: AnyRecord): Promise<AnyRecord>;
	update(campaignSlug: string, chatId: unknown, patch?: AnyRecord): Promise<AnyRecord>;
	appendTurn?(
		campaignSlug: string,
		chatId: unknown,
		options?: AnyRecord,
	): Promise<AnyRecord>;
	delete(campaignSlug: string, chatId: unknown): Promise<AnyRecord[]>;
	hasLegacyHistoryMigrated(campaignSlug: string): Promise<boolean>;
	markLegacyHistoryMigrated(
		campaignSlug: string,
		archiveChat?: AnyRecord | null,
	): Promise<AnyRecord[]>;
}
import {
	applyChatActionCard,
	prepareChatActionCards,
	summarizeResourceStats,
	undoChatActionCard,
} from "./chatActionExecutor.ts";
import {
	evaluateDiceExpressions,
	extractMentionedEntityNames,
	normalizeChatMentionsSyntax,
	parseChatCommands,
} from "./chatCommandParser.ts";
import {
	buildChatContextPreview,
	buildChatSystemInstruction,
	buildChatTurnPrompt,
	buildChatWorkspaceContext,
	compactChatHistoryIfNeeded,
	estimateChatHistoryTokens,
	estimateTokensFromText,
} from "./chatPromptBuilder.ts";
import { claimsWrite, describeLocalResult, runLocalChatTurn, type ChatReply } from "./localChatTurn.ts";
import { runChatToolTurn } from "./chatToolTurn.ts";
import { hydrateEncounterContext } from "./encounterBestiaryContext.ts";

interface HttpError extends Error {
	status?: number;
	code?: string;
}

type AnyRecord = Record<string, unknown>;

function createHttpError(
	message: string,
	status: number,
	code: string | null = null,
): HttpError {
	const error = new Error(message) as HttpError;
	error.status = status;
	if (code) error.code = code;
	return error;
}

function asText(value: unknown): string {
	return String(value ?? "").trim();
}

function isUkrainianLanguage(language: unknown): boolean {
	return String(language ?? "uk")
		.trim()
		.toLowerCase()
		.startsWith("uk");
}

function resolveRequestedModelName(
	availableModels: {
		models?: Array<{ name?: string; inputTokenLimit?: unknown }>;
		defaultModel?: string;
		source?: string;
		error?: string;
	} | null | undefined,
	requestedModel: unknown,
): string {
	const models = Array.isArray(availableModels?.models)
		? availableModels.models
		: [];
	const cleaned = asText(requestedModel).replace(/^models\//, "");
	if (cleaned && models.some((m) => m.name === cleaned)) {
		return cleaned;
	}
	if (availableModels?.source || (cleaned && models.length)) {
		const preferred = availableModels?.defaultModel;
		if (!cleaned && preferred && models.some(item => item.name === preferred)) return preferred;
		throw createHttpError(availableModels?.error || "Selected model unavailable. Refresh the model list.", 400, "NO_MODELS_AVAILABLE");
	}
	if (availableModels?.defaultModel) {
		return availableModels.defaultModel;
	}
	if (models[0]?.name) {
		return models[0].name;
	}
	if (cleaned) {
		return cleaned;
	}
	throw createHttpError(
		availableModels?.error ||
			"No Gemini models are available. Check your API key and try again.",
		400,
		"NO_MODELS_AVAILABLE",
	);
}

function resolveModelMaxTokens(
	availableModels: {
		models?: Array<{ name?: string; inputTokenLimit?: unknown; adapter?: string }>;
		defaultModel?: string;
	} | null | undefined,
	modelName: string,
): number {
	const models = Array.isArray(availableModels?.models)
		? availableModels.models
		: [];
	const match = models.find((m) => m.name === modelName) ??
		models.find((m) => m.name === availableModels?.defaultModel);
	const limit = Number(match?.inputTokenLimit);
	if (Number.isFinite(limit) && limit > 0) return limit;
	return match?.adapter && match.adapter !== "gemini" ? DEFAULT_OLLAMA_CONTEXT : 1000000;
}

function parseAssistantJsonOutput({
	rawText,
	extractFirstJsonObject,
	normalizeEscapedNewLines,
}: {
	rawText: string;
	extractFirstJsonObject: (text: unknown) => string;
	normalizeEscapedNewLines: (value: unknown) => unknown;
}): ChatReply {
	try {
		const jsonText = extractFirstJsonObject(rawText);
		const parsed = normalizeEscapedNewLines(JSON.parse(jsonText));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const rec = parsed as AnyRecord;
			const replyCandidate =
				rec.reply ?? rec.message ?? rec.response ?? rec.text;
			const reply =
				typeof replyCandidate === "string"
					? replyCandidate
					: String(rawText || "");
			return {
				chatTitle: typeof rec.chatTitle === "string" ? rec.chatTitle : "",
				reply,
				actions: Array.isArray(rec.actions) ? rec.actions : [],
				...(!Array.isArray(rec.actions) || typeof replyCandidate !== "string"
					? { formatError: "Return a JSON object with a reply string and an actions array." }
					: {}),
			};
		}
	} catch {
		// Fall through to plain markdown reply wrapper
	}
	return {
		chatTitle: "",
		reply: String(rawText || "").replace(/\\n/g, "\n").trim(),
		actions: [],
		formatError: "Invalid JSON. Return one JSON object containing reply and actions.",
	};
}

const STREAMING_ESCAPE_MAP: Record<string, string> = Object.freeze({
	n: "\n",
	r: "\r",
	t: "\t",
	'"': '"',
	"\\": "\\",
	"/": "/",
	b: "\b",
	f: "\f",
});

export function extractStreamingReplyPreview(rawText: unknown): {
	text: string;
	replyComplete: boolean;
} {
	const raw = String(rawText || "");
	const trimmedStart = raw.trimStart();
	if (!trimmedStart) {
		return { text: "", replyComplete: false };
	}
	if (!trimmedStart.startsWith("{") && !trimmedStart.startsWith("```")) {
		return {
			text: raw.replace(/\\n/g, "\n"),
			replyComplete: false,
		};
	}

	// Only the outer reply belongs in the chat. Skip quoted strings and nested tool data.
	let depth = 0;
	let replyStart = -1;
	const tokens = /"(?:\\.|[^"\\])*"(?:\s*:\s*)?|[{}[\]]/g;
	let token: RegExpExecArray | null;
	while ((token = tokens.exec(raw))) {
		const value = token[0];
		if (value === "{" || value === "[") depth++;
		else if (value === "}" || value === "]") depth--;
		else if (depth === 1 && value.startsWith('"reply"') && value.includes(":") && raw[tokens.lastIndex] === '"') {
			replyStart = tokens.lastIndex + 1;
			break;
		}
	}
	if (replyStart < 0) {
		return { text: "", replyComplete: false };
	}

	let out = "";
	let replyComplete = false;
	for (let i = replyStart; i < raw.length; i += 1) {
		const ch = raw[i];
		if (ch === '"') {
			replyComplete = true;
			break;
		}
		if (ch !== "\\") {
			out += ch;
			continue;
		}
		if (i + 1 >= raw.length) {
			break;
		}
		const esc = raw[i + 1];
		if (Object.prototype.hasOwnProperty.call(STREAMING_ESCAPE_MAP, esc)) {
			out += STREAMING_ESCAPE_MAP[esc];
			i += 1;
			continue;
		}
		if (esc === "u") {
			if (i + 5 >= raw.length) {
				break;
			}
			const hex = raw.slice(i + 2, i + 6);
			if (/^[0-9a-fA-F]{4}$/.test(hex)) {
				out += String.fromCharCode(parseInt(hex, 16));
				i += 5;
				continue;
			}
		}
		out += esc;
		i += 1;
	}

	return { text: out, replyComplete };
}

function deriveFallbackTitle(text: unknown, language: unknown = "uk"): string {
	const clean = String(text || "").replace(/\s+/g, " ").trim();
	if (!clean) {
		return isUkrainianLanguage(language) ? "Новий діалог" : "New chat";
	}
	return clean.length > 42 ? `${clean.slice(0, 42).trimEnd()}...` : clean;
}

function collectEntityNameFromRecord(data: unknown, names: string[]): void {
	if (!data || typeof data !== "object") return;
	const rec = data as AnyRecord;
	const combined = `${rec.firstName || ""} ${rec.lastName || ""}`.trim();
	const name = asText(rec.name || combined || rec.title);
	if (name) names.push(name);
}

function collectActionCreatedEntityNames(rawActions: unknown): string[] {
	const names: string[] = [];
	for (const action of Array.isArray(rawActions) ? rawActions : []) {
		const ops = (action as AnyRecord | null)?.operations;
		for (const op of Array.isArray(ops) ? ops : []) {
			const opRec = op as AnyRecord | null;
			const data = opRec?.data || opRec?.patch;
			if (!data || typeof data !== "object") continue;
			collectEntityNameFromRecord(data, names);
			const dataRec = data as AnyRecord;
			const nestedRoot =
				dataRec.data &&
				typeof dataRec.data === "object" &&
				!Array.isArray(dataRec.data)
					? (dataRec.data as AnyRecord)
					: dataRec;
			for (const listKey of ["characters", "npcs", "locations"]) {
				const list = nestedRoot[listKey];
				if (!Array.isArray(list)) continue;
				for (const item of list) {
					collectEntityNameFromRecord(item, names);
				}
			}
		}
	}
	return names;
}

function findActionCardLocation(messages: AnyRecord[], actionId: unknown) {
	const targetId = asText(actionId);
	for (let mIdx = 0; mIdx < messages.length; mIdx += 1) {
		const msg = messages[mIdx];
		const cards = Array.isArray(msg?.actionCards)
			? (msg.actionCards as AnyRecord[])
			: [];
		for (let cIdx = 0; cIdx < cards.length; cIdx += 1) {
			if (String(cards[cIdx]?.id ?? "") === targetId) {
				return { messageIndex: mIdx, cardIndex: cIdx, card: cards[cIdx] };
			}
		}
	}
	return null;
}

function replaceActionCardInMessages(
	messages: AnyRecord[],
	location: { messageIndex: number; cardIndex: number },
	nextCard: AnyRecord,
): AnyRecord[] {
	return messages.map((msg, mIdx) => {
		if (mIdx !== location.messageIndex) return msg;
		const cards = Array.isArray(msg.actionCards)
			? (msg.actionCards as AnyRecord[])
			: [];
		const nextCards = cards.map((c, cIdx) =>
			cIdx === location.cardIndex ? nextCard : c,
		);
		return { ...msg, actionCards: nextCards };
	});
}

async function projectSavedPlanCardStates(
	storage: Pick<SqliteStorage, "readAiResponses">,
	campaignSlug: string,
	chat: AnyRecord,
) {
	const chatMessages = Array.isArray(chat.messages)
		? (chat.messages as AnyRecord[])
		: [];
	const hasSavedPlans = chatMessages.some(({ actionCards }) =>
		Array.isArray(actionCards)
			? (actionCards as AnyRecord[]).some(
					(card) => card.chatPlanVersion === 1 && card.aiResponseId,
				)
			: false,
	);
	if (!hasSavedPlans) return chat;
	const entries = new Map(
		(await storage.readAiResponses(campaignSlug)).map((entry) => [
			entry.id,
			entry as AnyRecord,
		]),
	);
	const messages = chatMessages.map((message) => {
		const cards = Array.isArray(message.actionCards)
			? (message.actionCards as AnyRecord[])
			: [];
		if (!cards.length) return message;
		const actionCards = cards.map((origCard) => {
			let card = origCard;
			if (card.chatPlanVersion !== 1) return card;
			const entry = entries.get(String(card.aiResponseId || ""));
			if (!entry) return card;
			const changes = entry.changes as { resources?: AnyRecord[] } | undefined;
			if (changes?.resources?.length) {
				card = {
					...card,
					stats: summarizeResourceStats(changes.resources, entry.language),
				};
			}
			const retryPayload = entry.retryPayload as
				| { rejected?: unknown }
				| undefined;
			if (retryPayload?.rejected) {
				return { ...card, status: "rejected", appliedAt: null };
			}
			if (entry.applyState === "applied") {
				const entryPath = entry.path as { session?: unknown } | undefined;
				return {
					...card,
					status: "applied",
					appliedAt: Date.parse(String(entry.appliedAt || "")) || card.appliedAt,
					...(entryPath?.session
						? { targetSessionFileName: entryPath.session }
						: {}),
				};
			}
			return {
				...card,
				status: entry.applyState === "undone" ? "undone" : "pending",
				appliedAt: null,
			};
		});
		return { ...message, actionCards };
	});
	return { ...chat, messages };
}

function buildUserMessageAttachments(
	attachedImages: unknown,
	attachedFiles: unknown,
): AnyRecord[] {
	const items: AnyRecord[] = [];
	for (const img of Array.isArray(attachedImages)
		? attachedImages.slice(0, 4)
		: []) {
		if (!img || typeof img !== "object") continue;
		const rec = img as AnyRecord;
		items.push({
			name: rec.name || "image",
			mimeType: rec.mimeType || rec.type,
			sizeBytes: rec.sizeBytes || rec.size,
			url: rec.url,
		});
	}
	for (const file of Array.isArray(attachedFiles)
		? attachedFiles.slice(0, 4)
		: []) {
		if (!file || typeof file !== "object") continue;
		const rec = file as AnyRecord;
		items.push({
			name: rec.name || "file",
			mimeType: rec.mimeType || rec.type,
			sizeBytes: rec.sizeBytes || rec.size,
		});
	}
	return items;
}

export function createAiChatCommands({
	chatRepository,
	legacyMigration = null,
	storage,
	aiService,
	geminiGateway,
	gatewayFor,
	historyWriter,
	applyAiOperations,
	restoreAiResponseSnapshot,
	rejectSavedChatPlan,
	buildCustomMonsterChangeResources,
	buildRandomTableChangeResources,
	buildEncounterTemplateChangeResources,
	filterSessionDataForAiContext,
	fillCurrentTargetIds,
	applyMentionsToGeneratedContent,
	processGeneratedTextMentions,
	validateAiGeneratedContent,
	extractFirstJsonObject,
	normalizeEscapedNewLines,
	buildImageParts,
	buildFileParts,
	isApiKeyConfigured = () => Boolean(process.env.GEMINI_API_KEY),
	isTextProviderConfigured = isApiKeyConfigured,
}: {
	chatRepository: AiChatRepository;
	legacyMigration?: {
		ensureMigrated?: (campaignSlug: string) => Promise<unknown>;
	} | null;
	storage: SqliteStorage;
	aiService: {
		listAvailableModels?: (options: { modelName?: unknown; catalog?: "gemini" }) => Promise<{
			models?: unknown[];
			imageModels?: unknown[];
			defaultModel?: unknown;
			source?: unknown;
			error?: unknown;
		}>;
	} | null;
	geminiGateway: AnyRecord;
	gatewayFor?: (model: string) => AnyRecord;
	historyWriter: Parameters<typeof prepareChatActionCards>[0]["historyWriter"];
	applyAiOperations: Parameters<typeof prepareChatActionCards>[0]["applyAiOperations"];
	restoreAiResponseSnapshot: Parameters<
		typeof prepareChatActionCards
	>[0]["restoreAiResponseSnapshot"];
	rejectSavedChatPlan: (campaignSlug: string, id: unknown) => Promise<unknown>;
	buildCustomMonsterChangeResources: Parameters<
		typeof prepareChatActionCards
	>[0]["buildCustomMonsterChangeResources"];
	buildRandomTableChangeResources?: Parameters<
		typeof prepareChatActionCards
	>[0]["buildRandomTableChangeResources"];
	buildEncounterTemplateChangeResources?: Parameters<
		typeof prepareChatActionCards
	>[0]["buildEncounterTemplateChangeResources"];
	filterSessionDataForAiContext: (data: AnyRecord) => AnyRecord;
	fillCurrentTargetIds: Parameters<
		typeof prepareChatActionCards
	>[0]["fillCurrentTargetIds"];
	applyMentionsToGeneratedContent: Parameters<
		typeof prepareChatActionCards
	>[0]["applyMentionsToGeneratedContent"];
	processGeneratedTextMentions: (text: unknown, names: string[]) => unknown;
	validateAiGeneratedContent: Parameters<
		typeof prepareChatActionCards
	>[0]["validateAiGeneratedContent"];
	extractFirstJsonObject: (text: unknown) => string;
	normalizeEscapedNewLines: (value: unknown) => unknown;
	buildImageParts: (images: unknown[]) => Promise<unknown[]>;
	buildFileParts: (files: unknown[]) => unknown[];
	isApiKeyConfigured?: () => boolean;
	isTextProviderConfigured?: (model?: unknown) => boolean | Promise<boolean>;
}) {
	const proposals = createProposalCache();
	function textGateway(model: string) {
		return model && gatewayFor ? gatewayFor(model) : geminiGateway;
	}

	async function listChats({ campaignSlug }: { campaignSlug: string }) {
		if (legacyMigration && typeof legacyMigration.ensureMigrated === "function") {
			await legacyMigration.ensureMigrated(campaignSlug).catch(() => {});
		}
		return chatRepository.list(campaignSlug);
	}

	async function getChat({
		campaignSlug,
		chatId,
	}: {
		campaignSlug: string;
		chatId: string;
	}) {
		const chat = await chatRepository.get(campaignSlug, chatId);
		if (!chat) throw createHttpError("AI chat not found.", 404);
		return projectSavedPlanCardStates(
			storage,
			campaignSlug,
			chat as AnyRecord,
		) as Promise<typeof chat & AnyRecord>;
	}

	async function createChat({
		campaignSlug,
		payload = {},
	}: {
		campaignSlug: string;
		payload?: AnyRecord;
	}) {
		if (asText(payload.title)) {
			return chatRepository.create(campaignSlug, payload);
		}
		const settings = (await storage.readSettings?.().catch(() => ({}))) as AnyRecord;
		const responseLanguage = asText(payload.language || settings?.language || "uk");
		return chatRepository.create(campaignSlug, {
			...payload,
			title: isUkrainianLanguage(responseLanguage) ? "Новий діалог" : "New chat",
		});
	}

	async function updateChat({
		campaignSlug,
		chatId,
		payload = {},
	}: {
		campaignSlug: string;
		chatId: string;
		payload?: AnyRecord;
	}) {
		const allowedPatch: AnyRecord = {};
		for (const key of [
			"title",
			"model",
			"autoApply",
			"contextSettings",
			"anchor",
		]) {
			if (Object.prototype.hasOwnProperty.call(payload, key)) {
				allowedPatch[key] = payload[key];
			}
		}
		if (Object.prototype.hasOwnProperty.call(allowedPatch, "title")) {
			allowedPatch.isAutoTitled = true;
		}
		return chatRepository.update(campaignSlug, chatId, allowedPatch);
	}

	async function deleteChat({
		campaignSlug,
		chatId,
	}: {
		campaignSlug: string;
		chatId: string;
	}) {
		return chatRepository.delete(campaignSlug, chatId);
	}

	async function previewContext({
		campaignSlug,
		payload = {},
	}: {
		campaignSlug: string;
		payload?: AnyRecord;
	}) {
		const chatId = asText(payload.chatId);
		const chat =
			chatId && chatId !== "new"
				? ((await chatRepository
						.get(campaignSlug, chatId)
						.catch(() => null)) as AnyRecord | null)
				: null;
		const chatSettings = (chat?.contextSettings as AnyRecord | undefined) || {};
		const effectiveSettings = payload.contextSettings
			? { ...chatSettings, ...(payload.contextSettings as AnyRecord) }
			: chatSettings;
		const effectiveAnchor = (payload.anchor !== undefined
			? payload.anchor
			: chat?.anchor) as AnyRecord | undefined;
		const workspaceContext =
			payload.workspaceContext && typeof payload.workspaceContext === "object"
				? (payload.workspaceContext as AnyRecord)
				: {};
		const isPinnedAnchor = Boolean(effectiveAnchor?.pinned);
		const resolvedSessionFileName = isPinnedAnchor
			? asText(effectiveAnchor?.sessionFileName) ||
				asText(workspaceContext.sessionFileName)
			: asText(workspaceContext.sessionFileName);
		const resolvedEncounterId = isPinnedAnchor
			? effectiveAnchor?.encounterId ?? workspaceContext.encounterId ?? null
			: workspaceContext.encounterId ?? null;
		const resolvedSceneId = isPinnedAnchor
			? effectiveAnchor?.sceneId ?? workspaceContext.sceneId ?? null
			: workspaceContext.sceneId ?? null;

		const [settingsRaw, availableModels] = await Promise.all([
			storage.readSettings().catch(() => ({})),
			typeof aiService?.listAvailableModels === "function"
				? aiService.listAvailableModels({ modelName: payload.model || chat?.model }).catch(() => ({ models: [] }))
				: Promise.resolve({ models: [] }),
		]);
		const settings = settingsRaw as AnyRecord;
		const campaignAiBasePrompts = settings?.campaignAiBasePrompts as
			| AnyRecord
			| undefined;
		const responseLanguage = asText(
			payload.language || settings?.language || "uk",
		);
		const maxTokens = resolveModelMaxTokens(
			availableModels as AnyRecord,
			asText(payload.model || chat?.model),
		);

		return buildChatContextPreview(
			{ storage, filterSessionDataForAiContext },
			{
				campaignSlug,
				workspaceContext: {
					...workspaceContext,
					sessionFileName: resolvedSessionFileName,
					encounterId: resolvedEncounterId,
					sceneId: resolvedSceneId,
				},
				contextSettings: effectiveSettings,
				chat,
				responseLanguage,
				globalBasePrompt: asText(settings?.aiBasePrompt),
				campaignBasePrompt: asText(campaignAiBasePrompts?.[campaignSlug]),
				maxTokens,
			},
		);
	}

	async function compactContext({
		campaignSlug,
		chatId,
		payload = {},
	}: {
		campaignSlug: string;
		chatId: string;
		payload?: AnyRecord;
	}) {
		const chat = await getChat({ campaignSlug, chatId });
		const previousHistoryTokens = estimateChatHistoryTokens(chat);
		const settings = (await storage.readSettings().catch(() => ({}))) as AnyRecord;
		const responseLanguage = asText(
			payload.language || settings?.language || "uk",
		);

		let modelName = "";
		let contextLength: number | undefined;
		if (
			await isTextProviderConfigured(payload.model || chat.model) &&
			typeof aiService?.listAvailableModels === "function"
		) {
			const availableModels = await aiService
				.listAvailableModels({ modelName: payload.model || chat.model })
				.catch(() => ({ models: [] }));
			try {
				modelName = resolveRequestedModelName(
					availableModels as AnyRecord,
					payload.model || chat.model,
				);
				if (["ollama", "openai"].includes(String((availableModels as AnyRecord).source))) {
					contextLength = resolveModelMaxTokens(availableModels as AnyRecord, modelName);
				}
			} catch {
				modelName = "";
			}
		}

		const compaction = await compactChatHistoryIfNeeded(
			{
				geminiGateway: textGateway(modelName) as Parameters<
					typeof compactChatHistoryIfNeeded
				>[0]["geminiGateway"],
			},
			{
				chat,
				modelName,
				contextLength,
				responseLanguage,
				force: true,
				keepRecent: 0,
			},
		);

		if (!compaction.compacted) {
			return {
				chat,
				compacted: false,
				compactedCount: 0,
				previousHistoryTokens,
				nextHistoryTokens: previousHistoryTokens,
			};
		}

		const updatedChat = await chatRepository.update(campaignSlug, chat.id, {
			summary: compaction.summary,
			summarizedMessageCount: compaction.summarizedMessageCount,
		});
		const nextHistoryTokens = estimateChatHistoryTokens(
			updatedChat as AnyRecord,
		);
		return {
			chat: updatedChat,
			compacted: true,
			compactedCount: compaction.compactedCount,
			previousHistoryTokens,
			nextHistoryTokens,
		};
	}

	async function sendMessage({
		beforeRetry,
		beginCommit,
		campaignSlug,
		chatId,
		payload = {},
		onStreamEvent = null,
		signal = null,
	}: {
		campaignSlug: string;
		chatId: string;
		payload?: AnyRecord;
		beforeRetry?: () => Promise<void>;
		beginCommit?: () => Promise<boolean>;
		onStreamEvent?: ((event: AnyRecord) => void) | null;
		signal?: AbortSignal | null;
	}) {
		signal?.throwIfAborted();
		if (!(await isTextProviderConfigured(payload.model))) {
			if (payload.model && gatewayFor) {
				throw createHttpError("Selected model unavailable. Refresh the model list.", 400, "NO_MODELS_AVAILABLE");
			}
			throw createHttpError(
				"Gemini API key is required.",
				400,
				"API_KEY_MISSING",
			);
		}

		const rawContent = String(payload.content ?? "");
		const attachedImages = Array.isArray(payload.attachedImages)
			? payload.attachedImages.slice(0, 4)
			: [];
		const attachedFiles = Array.isArray(payload.attachedFiles)
			? payload.attachedFiles.slice(0, 4)
			: [];
		if (
			!rawContent.trim() &&
			attachedImages.length === 0 &&
			attachedFiles.length === 0
		) {
			throw createHttpError(
				"Message content or attachment is required.",
				400,
			);
		}

		let chat =
			chatId && chatId !== "new"
				? ((await chatRepository.get(campaignSlug, chatId)) as AnyRecord | null)
				: null;
		if (chatId && chatId !== "new" && !chat) {
			throw createHttpError("AI chat not found.", 404);
		}
		const isNewChat = !chat;
		if (
			isNewChat &&
			campaignSlug !== "bestiary" &&
			typeof storage.campaignExists === "function"
		) {
			const exists = await storage.campaignExists(campaignSlug);
			if (!exists) {
				throw createHttpError("Campaign not found.", 404);
			}
		}
		if (!chat) {
			chat = {
				id: "",
				campaignSlug,
				title: "",
				isAutoTitled: false,
				model: payload.model || "",
				autoApply: Boolean(payload.autoApply),
				contextSettings:
					payload.contextSettings && typeof payload.contextSettings === "object"
						? payload.contextSettings
						: {},
				anchor: payload.anchor ?? null,
				summary: "",
				summarizedMessageCount: 0,
				messages: [],
			};
		}

		let effectiveChat = chat;
		const effectiveMessages = Array.isArray(effectiveChat.messages)
			? (effectiveChat.messages as AnyRecord[])
			: [];
		const truncateFromMessageId = asText(payload.truncateFromMessageId);
		if (truncateFromMessageId) {
			const cutIndex = effectiveMessages.findIndex(
				(msg) => String(msg?.id ?? "") === truncateFromMessageId,
			);
			if (cutIndex === -1) {
				throw createHttpError(
					"Message to edit or regenerate was not found.",
					404,
				);
			}
			const baseMessages = effectiveMessages.slice(0, cutIndex);
			const prevSummarizedCount = Math.max(
				0,
				Number(chat.summarizedMessageCount) || 0,
			);
			const truncatedInsideSummary = cutIndex < prevSummarizedCount;
			effectiveChat = {
				...chat,
				messages: baseMessages,
				summary: truncatedInsideSummary ? "" : chat.summary,
				summarizedMessageCount: truncatedInsideSummary
					? 0
					: prevSummarizedCount,
			};
		}

		const effectiveContextSettings = (
			payload.contextSettings
				? {
						...((effectiveChat.contextSettings as AnyRecord) || {}),
						...(payload.contextSettings as AnyRecord),
					}
				: effectiveChat.contextSettings || {}
		) as AnyRecord;
		const effectiveAutoApply =
			typeof payload.autoApply === "boolean"
				? payload.autoApply
				: effectiveChat.autoApply;
		const effectiveAnchor = (payload.anchor !== undefined
			? payload.anchor
			: effectiveChat.anchor) as AnyRecord | undefined;

		const settings = (await storage.readSettings().catch(() => ({}))) as AnyRecord;
		const responseLanguage = asText(
			payload.language || settings?.language || "uk",
		);
		const availableModels = await aiService!.listAvailableModels!({ modelName: payload.model || effectiveChat.model });
		const selectedModel = resolveRequestedModelName(
			availableModels as AnyRecord,
			payload.model || effectiveChat.model,
		);
		const gateway = textGateway(selectedModel);
		const selectedDescriptor = availableModels.models?.find(item =>
			(item as { name?: string }).name === selectedModel) as { adapter?: string; capabilities?: { stream?: boolean } } | undefined;
		const streamEnabled = selectedDescriptor?.capabilities?.stream !== false;
		const externalText = ["ollama", "openai"].includes(String(selectedDescriptor?.adapter ?? availableModels.source));
		const maxTokens = resolveModelMaxTokens(
			availableModels as AnyRecord,
			selectedModel,
		);

		const { commands, cleanedText } = parseChatCommands(rawContent);
		const mentionedNames = extractMentionedEntityNames(rawContent);
		const diceRolls = commands.includes("dice")
			? evaluateDiceExpressions(rawContent)
			: [];

		const workspaceContext =
			payload.workspaceContext && typeof payload.workspaceContext === "object"
				? (payload.workspaceContext as AnyRecord)
				: {};
		const isPinnedAnchor = Boolean(effectiveAnchor?.pinned);
		const resolvedSessionFileName = isPinnedAnchor
			? asText(effectiveAnchor?.sessionFileName) ||
				asText(workspaceContext.sessionFileName)
			: asText(workspaceContext.sessionFileName);
		const resolvedEncounterId = isPinnedAnchor
			? effectiveAnchor?.encounterId ?? workspaceContext.encounterId ?? null
			: workspaceContext.encounterId ?? null;
		const resolvedSceneId = isPinnedAnchor
			? effectiveAnchor?.sceneId ?? workspaceContext.sceneId ?? null
			: workspaceContext.sceneId ?? null;

		const {
			campaign,
			contextPayload,
			randomTablesFull,
			encounterTemplatesFull,
			mentionCandidateNames,
			simplifiedNotes,
		} = await buildChatWorkspaceContext(
			{ storage, filterSessionDataForAiContext },
			{
				campaignSlug,
				workspaceContext: {
					...workspaceContext,
					sessionFileName: resolvedSessionFileName,
					encounterId: resolvedEncounterId,
					sceneId: resolvedSceneId,
				},
				contextSettings: effectiveContextSettings,
				mentionedNames,
				commands,
				responseLanguage,
			},
		);

		const chatMessagesAfterTruncate = Array.isArray(effectiveChat.messages)
			? (effectiveChat.messages as AnyRecord[])
			: [];
		const needsTitle =
			(!effectiveChat.isAutoTitled || chatMessagesAfterTruncate.length === 0) &&
			chatMessagesAfterTruncate.filter((msg) => msg.role === "user").length ===
				0;

		const compaction = await compactChatHistoryIfNeeded(
			{
				geminiGateway: gateway as Parameters<
					typeof compactChatHistoryIfNeeded
				>[0]["geminiGateway"],
			},
			{
				chat: effectiveChat, modelName: selectedModel, responseLanguage, signal,
				contextLength: externalText ? maxTokens : undefined,
			},
		);

		const campaignAiBasePrompts = settings?.campaignAiBasePrompts as
			| AnyRecord
			| undefined;
		const campaignImagePromptBasePrompts =
			settings?.campaignImagePromptBasePrompts as AnyRecord | undefined;
		const globalBasePrompt = asText(settings?.aiBasePrompt);
		const campaignBasePrompt = asText(campaignAiBasePrompts?.[campaignSlug]);
		const imageBasePrompt = asText(
			campaignImagePromptBasePrompts?.[campaignSlug] ||
				settings?.imagePromptBasePrompt,
		);
		const useTools = typeof gateway.generateChatToolTurn === "function";
		const workspaceMeta = contextPayload.workspace as AnyRecord;
		const systemInstruction = buildChatSystemInstruction({
			useTools,
			responseLanguage,
			responseTone: effectiveContextSettings.responseTone as string | undefined,
			rulesEdition: effectiveContextSettings.rulesEdition as string | undefined,
			commands,
			workspaceViewType: workspaceMeta.viewType,
			needsTitle,
			globalBasePrompt,
			campaignBasePrompt,
			imageBasePrompt,
			simplifiedNotes,
		});

		const normalizedUserText = normalizeChatMentionsSyntax(rawContent);
		const attachmentList = buildUserMessageAttachments(
			attachedImages,
			attachedFiles,
		);
		let cachedBestiaryIndexPromise: Promise<
			Map<string, Record<string, unknown>>
		> | null = null;
		const loadBestiaryIndex = async () => {
			if (typeof storage.getBestiaryIndex !== "function") return null;
			if (!cachedBestiaryIndexPromise) {
				cachedBestiaryIndexPromise = storage.getBestiaryIndex();
			}
			return cachedBestiaryIndexPromise;
		};
		const isUk = isUkrainianLanguage(responseLanguage);
		const lastReply = chatMessagesAfterTruncate.at(-1);
		const missing = lastReply?.role === "assistant" ? asText(lastReply.missingCreature) : "";
		const choice = missing ? readCreatureChoice(rawContent, await loadBestiaryIndex()) : undefined;
		const proposalKey = (chatId: unknown, messageId: unknown) => JSON.stringify([
			campaignSlug, chatId, messageId, resolvedSessionFileName, resolvedSceneId, resolvedEncounterId,
		]);
		const paused = choice && proposals.get(proposalKey(chat.id, lastReply?.id));
		const resumed = paused && choice?.kind === "existing" ? resumeProposal(paused, choice) : undefined;
		const directReply: ChatReply | undefined = choice?.kind === "ambiguous"
			? { chatTitle: "", reply: askAboutSource(choice, isUk), actions: [], missingCreature: missing, paused }
			: resumed ? { chatTitle: "", reply: "", actions: resumed } : undefined;
		if (missing) {
			contextPayload.creatureClarification = {
				missing, choice,
				onlyCreateMonster: Boolean(paused && choice?.kind === "create"),
				request: chatMessagesAfterTruncate.at(-2)?.content,
			};
		}
		const { userPrompt, tokenEstimate } = buildChatTurnPrompt({
			summary: compaction.summary,
			summarizedMessageCount: compaction.summarizedMessageCount,
			recentMessages: chatMessagesAfterTruncate,
			contextPayload,
			userMessage: rawContent,
			diceRolls,
			needsTitle: needsTitle && !useTools,
			attachments: attachmentList,
		});

		const imageParts =
			attachedImages.length > 0 ? await buildImageParts(attachedImages) : [];
		const fileParts =
			attachedFiles.length > 0 ? buildFileParts(attachedFiles) : [];
		const attachmentParts = [...imageParts, ...fileParts] as Parameters<
			typeof runChatToolTurn
		>[0]["attachmentParts"];

		onStreamEvent?.({ type: "status", phase: "thinking" });
		signal?.throwIfAborted();

		async function suggestBestiaryMonsters(monsterName: string) {
			const index = await loadBestiaryIndex();
			if (!index) return { suggestions: [] };
			const rawNeedle = String(monsterName || "")
				.trim()
				.toLowerCase();
			if (!rawNeedle) return { suggestions: [] };
			const cleanedNeedle = rawNeedle.replace(/\s+#?\d+$/, "").trim();
			const editionPref =
				effectiveContextSettings.rulesEdition === "5e" ? "MM" : "XMM";
			const tokens = cleanedNeedle
				.split(/\s+/)
				.filter((t) => t.length >= 2);
			const scored: Array<{
				score: number;
				name: string;
				source: string;
			}> = [];
			for (const monster of index.values()) {
				const name = String(monster?.name || "").trim();
				const source = String(monster?.source || "").trim().toUpperCase();
				if (!name || !source) continue;
				const lower = name.toLowerCase();
				let score = 0;
				if (lower === cleanedNeedle) score = 100;
				else if (lower.startsWith(cleanedNeedle)) score = 80;
				else if (lower.includes(cleanedNeedle)) score = 60;
				else if (
					tokens.length > 0 &&
					tokens.every((token) => lower.includes(token))
				) {
					score = 40;
				}
				if (score === 0) continue;
				if (source === "CUSTOM") score += 15;
				else if (source === editionPref) score += 10;
				scored.push({ score, name, source });
			}
			scored.sort(
				(a, b) =>
					b.score - a.score ||
					a.name.localeCompare(b.name) ||
					a.source.localeCompare(b.source),
			);
			const suggestions: Array<{ name: string; source: string }> = [];
			const seenPair = new Set<string>();
			for (const item of scored) {
				const pairKey = `${item.name.toLowerCase()}|${item.source}`;
				if (seenPair.has(pairKey)) continue;
				seenPair.add(pairKey);
				suggestions.push({ name: item.name, source: item.source });
				if (suggestions.length >= 4) break;
			}
			return { suggestions };
		}

		let toolReply: ChatReply | undefined;
		if (useTools && !directReply) {
			toolReply = await runChatToolTurn({
				gateway: gateway as unknown as Parameters<
					typeof runChatToolTurn
				>[0]["gateway"],
				modelName: selectedModel,
				systemInstruction,
				userPrompt,
				attachmentParts,
				workspace: {
					...contextPayload,
					...(Array.isArray(randomTablesFull) ? { randomTablesFull } : {}),
					...(Array.isArray(encounterTemplatesFull) ? { encounterTemplatesFull } : {}),
				},
				bestiaryOnly: campaignSlug === "bestiary",
				signal: signal ?? undefined,
				onStreamEvent: streamEnabled ? onStreamEvent ?? undefined : undefined,
				language: responseLanguage,
				rulesEdition: String(effectiveContextSettings.rulesEdition || "5.5e"),
				suggestBestiaryMonsters,
				async readSelectedSession(fileName) {
					if (effectiveContextSettings.includeCurrentScene === false) {
						return undefined;
					}
					const session = await storage.readSession(campaignSlug, fileName);
					const resolved = await hydrateEncounterContext(
						session.data,
						async () =>
							(await loadBestiaryIndex()) ||
							new Map<string, Record<string, unknown>>(),
					);
					const data = filterSessionDataForAiContext((resolved as AnyRecord) || {});
					if (Array.isArray(effectiveContextSettings.selectedSceneIds)) {
						const ids = new Set(
							effectiveContextSettings.selectedSceneIds.map(String),
						);
						const scenes = Array.isArray(data.scenes)
							? (data.scenes as AnyRecord[])
							: [];
						data.scenes = scenes.filter((scene) => ids.has(String(scene.id)));
					}
					return { fileName, name: session.name, data };
				},
				async resolveBestiaryMonster(
					monsterName,
					source = "",
					bestiaryId = "",
				) {
					const index = await loadBestiaryIndex();
					if (!index) return { status: "ok", sources: [] };
					const normalizedSource = String(source || "").trim().toUpperCase();
					const normalizedId = String(bestiaryId ?? "").trim();
					if (normalizedId) {
						if (normalizedSource && normalizedSource !== "CUSTOM") {
							return { status: "invalid_source", sources: [] };
						}
						for (const monster of index.values()) {
							if (
								monster?.source === "CUSTOM" &&
								monster.id != null &&
								String(monster.id) === normalizedId
							) {
								return { status: "ok", sources: ["CUSTOM"] };
							}
						}
						return { status: "not_found", sources: [] };
					}
					const normalizedName = String(monsterName || "").trim().toLowerCase();
					if (!normalizedName) return { status: "not_found", sources: [] };
					if (normalizedSource) {
						return index.has(`${normalizedName}|${normalizedSource}`)
							? { status: "ok", sources: [normalizedSource] }
							: { status: "not_found", sources: [] };
					}
					const prefix = `${normalizedName}|`;
					const sources: string[] = [];
					const seen = new Set<string>();
					for (const [key, monster] of index.entries()) {
						if (!key.startsWith(prefix)) continue;
						const entrySource = String(
							monster?.source || key.slice(prefix.length),
						).toUpperCase();
						if (entrySource && !seen.has(entrySource)) {
							seen.add(entrySource);
							sources.push(entrySource);
						}
					}
					if (sources.length === 0) return { status: "not_found", sources: [] };
					if (sources.length === 1) return { status: "ok", sources };
					return { status: "ambiguous", sources };
				},
			});
		}

		const isLocal = !useTools && externalText;
		const generate = async (userPrompt: string) => {
			if (isLocal) await beforeRetry?.();
			signal?.throwIfAborted();
			const request = {
				modelName: selectedModel, systemInstruction, useJsonResponse: true,
				...(isLocal ? { contextLength: maxTokens } : {}),
				userPrompt, attachmentParts, signal,
			};
			if (
				streamEnabled && typeof onStreamEvent === "function" &&
				typeof gateway.generateTextStream === "function"
			) {
				let lastEmittedText = "";
				let emittedPreparing = false;
				const generateTextStream = gateway.generateTextStream as (
					input: AnyRecord,
				) => Promise<string>;
				return generateTextStream({
					...request,
					onChunk: (_delta: string, fullText: string) => {
						// A local turn can require repair. Keep completed drafts and operation data private.
						if (isLocal && (!/^(?:\x60{3}(?:json)?\s*)?\{/.test(fullText.trimStart())
							|| /"actions"\s*:\s*\[\s*\{/.test(fullText))) return;
						const preview = extractStreamingReplyPreview(fullText);
						if (isLocal && (preview.replyComplete || claimsWrite(preview.text))) return;
						const cleanPreviewText = stripMonsterOnlyTags(
							preview.text,
							responseLanguage,
						);
						if (cleanPreviewText !== lastEmittedText) {
							lastEmittedText = cleanPreviewText;
							onStreamEvent({
								type: "delta",
								text: cleanPreviewText,
								replyComplete: preview.replyComplete,
							});
						}
						if (preview.replyComplete && !emittedPreparing) {
							emittedPreparing = true;
							onStreamEvent({ type: "status", phase: "preparing_actions" });
						}
					},
				});
			}
			const generateText = gateway.generateText as (input: AnyRecord) => Promise<string>;
			return generateText(request);
		};
		const parse = (rawText: string) => parseAssistantJsonOutput({
			rawText, extractFirstJsonObject, normalizeEscapedNewLines,
		});
		const prepare = async (parsed: ChatReply) => {
			if (paused && choice?.kind === "create" && parsed.actions.length) {
				parsed.actions = resumeProposal(paused, choice, parsed.actions) ?? parsed.actions;
			}
			parsed.reply = stripMonsterOnlyTags(parsed.reply, responseLanguage);
			parsed.chatTitle = stripMonsterOnlyTags(parsed.chatTitle, responseLanguage);
			if (!useTools) {
				parsed.actions = parsed.actions.map((action) => {
					if (!action || typeof action !== "object") return action;
					const clean: AnyRecord = { ...action };
					for (const key of ["title", "subtitle", "description"]) {
						if (typeof clean[key] === "string") {
							clean[key] = stripMonsterOnlyTags(clean[key], responseLanguage);
						}
					}
					if (Array.isArray(clean.operations)) {
						clean.operations = stripMonsterOnlyTagsFromOperations(clean.operations, responseLanguage);
					}
					return clean;
				});
			}
			signal?.throwIfAborted();

			if (parsed.actions.length > 0) {
				onStreamEvent?.({ type: "status", phase: "preparing_actions" });
			}

			const extraCreatedNames = collectActionCreatedEntityNames(parsed.actions);
			const allMentionCandidates = Array.from(
				new Set([...mentionCandidateNames, ...extraCreatedNames]),
			);

			signal?.throwIfAborted();

			const mismatch = choice && choice.kind !== "ambiguous" && parsed.actions.length > 0
				&& !usesCreatureChoice(parsed.actions, choice);
			const unchanged = await beginCommit?.() ?? true;
			const actionResult = await prepareChatActionCards(
				{
					storage,
					applyAiOperations,
					historyWriter,
					buildCustomMonsterChangeResources,
					buildRandomTableChangeResources,
					buildEncounterTemplateChangeResources,
					fillCurrentTargetIds,
					applyMentionsToGeneratedContent,
					validateAiGeneratedContent,
					restoreAiResponseSnapshot,
				},
				{
					rawActions: mismatch ? [] : parsed.actions,
					campaignSlug,
					sessionFileName: resolvedSessionFileName,
					encounterId: resolvedEncounterId,
					sceneId: resolvedSceneId,
					modelName: selectedModel,
					language: responseLanguage,
					simplifiedNotes,
					autoApply: unchanged && Boolean(effectiveAutoApply),
					mutationPermission: !unchanged ? "diff_only" : effectiveContextSettings.mutationPermission as
						| string
						| undefined,
					mentionCandidateNames: allMentionCandidates,
					signal: signal ?? undefined,
				},
			);
			if (mismatch) {
				parsed = {
					chatTitle: "", actions: [], missingCreature: missing,
					reply: isUk
						? "План не врахував ваш вибір. Змін не внесено. Яку істоту використати або створити?"
						: "The plan did not use your selection. No changes were made. Which creature should I use or create?",
				};
			} else if (actionResult.missingCreature && !actionResult.actionCards.length) {
				const question = await askAboutCreature(actionResult.missingCreature, isUk, suggestBestiaryMonsters);
				parsed = { ...question, paused: { actions: parsed.actions, missing: actionResult.missingCreature } };
				actionResult.warnings = [];
			}
			return { parsed, actionResult, allMentionCandidates };
		};
		const { parsed, actionResult, allMentionCandidates, diagnostics } = isLocal && !directReply
			? await runLocalChatTurn({ userPrompt, generate, parse, prepare, signal, isUk })
			: { ...await prepare(directReply ?? toolReply ?? parse(await generate(userPrompt))), diagnostics: [] };

		const normalizedReplySyntax = normalizeChatMentionsSyntax(parsed.reply);
		const processedBaseReply = String(
			allMentionCandidates.length > 0
				? processGeneratedTextMentions(
						normalizedReplySyntax,
						allMentionCandidates,
					)
				: normalizedReplySyntax,
		);
		const uniqueWarnings = Array.from(
			new Set(
				(Array.isArray(actionResult.warnings) ? actionResult.warnings : [])
					.map((item) => asText(item))
					.filter(Boolean),
			),
		);
		const warningHeading = isUkrainianLanguage(responseLanguage)
			? "Зміни не були підготовлені:"
			: "Changes could not be prepared:";
		const processedReply = uniqueWarnings.length && !actionResult.actionCards.length
			? "> ⚠️ **" + warningHeading + "** " + uniqueWarnings.join(" ")
			: (isLocal || paused) && actionResult.actionCards.length
				? describeLocalResult(actionResult.actionCards, isUk)
				: processedBaseReply;
		if ((directReply || isLocal || (useTools && toolReply?.actions.length)) && processedReply) {
			onStreamEvent?.({
				type: "delta",
				text: processedReply,
				replyComplete: true,
			});
		}

		const now = Date.now();
		const userMessage = {
			id: `user-${storage.createId()}`,
			role: "user" as const,
			content: normalizedUserText,
			timestamp: now,
			status: "done" as const,
			...(attachmentList.length > 0 ? { attachments: attachmentList } : {}),
		};
		const assistantMessage = {
			id: `assistant-${storage.createId()}`,
			role: "assistant" as const,
			content: processedReply,
			...(diagnostics.length ? { actionDiagnostics: diagnostics } : {}),
			...(parsed.missingCreature ? { missingCreature: parsed.missingCreature } : {}),
			timestamp: now + 1,
			status: "done" as const,
			...(actionResult.actionCards.length > 0
				? { actionCards: actionResult.actionCards }
				: {}),
		};

		const nextTitle = needsTitle
			? asText(parsed.chatTitle).slice(0, 80) ||
				deriveFallbackTitle(cleanedText || normalizedUserText, responseLanguage)
			: effectiveChat.title;
		const totalTokenEstimate =
			tokenEstimate +
			estimateTokensFromText(systemInstruction) +
			estimateTokensFromText(processedReply);

		if (
			actionResult.actionCards.length === 0 &&
			actionResult.appliedActionIds.length === 0
		) {
			signal?.throwIfAborted();
		}

		const turnPatch: AnyRecord = {
			title: nextTitle,
			isAutoTitled: needsTitle ? true : effectiveChat.isAutoTitled,
			model: selectedModel,
			autoApply: effectiveAutoApply,
			contextSettings: effectiveContextSettings,
			anchor: effectiveAnchor ?? {
				type: workspaceMeta.viewType,
				title:
					workspaceMeta.sessionName || campaign?.name || campaignSlug,
				...(resolvedSessionFileName
					? { sessionFileName: resolvedSessionFileName }
					: {}),
				...(resolvedEncounterId
					? { encounterId: String(resolvedEncounterId) }
					: {}),
				...(resolvedSceneId ? { sceneId: String(resolvedSceneId) } : {}),
				pinned: false,
			},
			summary: compaction.summary,
			summarizedMessageCount: compaction.summarizedMessageCount,
			tokenEstimate: totalTokenEstimate,
			maxTokens,
		};

		const updatedChat = isNewChat
			? await chatRepository.create(campaignSlug, {
					...turnPatch,
					messages: [userMessage, assistantMessage],
				})
			: typeof (chatRepository as { appendTurn?: unknown }).appendTurn === "function"
				? await (
						chatRepository as {
							appendTurn: (
								slug: string,
								id: string,
								options: AnyRecord,
							) => Promise<unknown>;
						}
					).appendTurn(campaignSlug, String(chat.id), {
						messagesToAppend: [userMessage, assistantMessage],
						...(truncateFromMessageId ? { truncateFromMessageId } : {}),
						patch: turnPatch,
					})
				: await chatRepository.update(campaignSlug, String(chat.id), {
						...turnPatch,
						messages: [...chatMessagesAfterTruncate, userMessage, assistantMessage],
					});

		if (parsed.paused) {
			proposals.save(proposalKey((updatedChat as AnyRecord).id, assistantMessage.id), parsed.paused);
		}
		return {
			chat: updatedChat,
			userMessage,
			assistantMessage,
			updated: actionResult.updated,
			appliedActionIds: actionResult.appliedActionIds,
			changedEntityTypes: actionResult.changedEntityTypes,
			tokenEstimate: totalTokenEstimate,
			maxTokens,
			diceRolls,
		};
	}

	async function generateImage({
		beginCommit,
		campaignSlug,
		chatId,
		payload = {},
	}: {
		campaignSlug: string;
		chatId: string;
		beginCommit?: () => Promise<boolean>;
		payload?: AnyRecord;
	}) {
		if (!isApiKeyConfigured()) {
			throw createHttpError(
				"Gemini API key is required.",
				400,
				"API_KEY_MISSING",
			);
		}

		const promptText = asText(payload.prompt);
		if (!promptText || promptText.length > 10000) {
			throw createHttpError(
				"Image prompt must contain 1–10000 characters.",
				400,
			);
		}

		const availableModels = (await aiService!.listAvailableModels!({ catalog: "gemini" })) as AnyRecord;
		const imageModels = Array.isArray(availableModels?.imageModels)
			? (availableModels.imageModels as AnyRecord[])
			: [];
		const requestedImageModel = asText(payload.modelName).replace(
			/^models\//,
			"",
		);
		const selectedImageModel = requestedImageModel
			? imageModels.find((m) => m.name === requestedImageModel)
			: imageModels[0];
		if (!selectedImageModel) {
			throw createHttpError("Select an available image model.", 400);
		}

		const settings = (await storage.readSettings?.().catch(() => ({}))) as AnyRecord;
		const responseLanguage = asText(
			payload.language || settings?.language || "uk",
		);

		let chat =
			chatId && chatId !== "new"
				? ((await chatRepository.get(campaignSlug, chatId)) as AnyRecord | null)
				: null;
		if (chatId && chatId !== "new" && !chat) {
			throw createHttpError("AI chat not found.", 404);
		}
		const isNewChat = !chat;
		if (
			isNewChat &&
			campaignSlug !== "bestiary" &&
			typeof storage.campaignExists === "function"
		) {
			const exists = await storage.campaignExists(campaignSlug);
			if (!exists) {
				throw createHttpError("Campaign not found.", 404);
			}
		}

		const attachedImages = Array.isArray(payload.attachedImages)
			? payload.attachedImages.slice(0, 4)
			: [];
		const attachmentParts =
			attachedImages.length > 0 ? await buildImageParts(attachedImages) : [];
		const generateImgFn = geminiGateway.generateImage as (
			input: AnyRecord,
		) => Promise<AnyRecord>;
		const result = await generateImgFn({
			modelName: selectedImageModel.name,
			prompt: promptText,
			attachmentParts,
		});

		await beginCommit?.();
		const imageBuffer = Buffer.from(String(result?.data || ""), "base64");
		if (!imageBuffer.length || imageBuffer.length > 20 * 1024 * 1024) {
			throw createHttpError("Generated image is empty or too large.", 500);
		}
		const extMap: Record<string, string> = {
			"image/png": "png",
			"image/jpeg": "jpg",
			"image/webp": "webp",
		};
		const extension = extMap[String(result?.mimeType || "")] || "png";
		const saveSlug =
			campaignSlug === "bestiary"
				? "general"
				: path.basename(String(campaignSlug || "general"));
		const fileName = `ai-${Date.now()}-${crypto.randomUUID()}.${extension}`;
		const category = "attachments";
		const directory = storage.campaignImagesDir(saveSlug, category);
		await storage.ensureDir(directory);
		await fs.writeFile(path.join(directory, fileName), imageBuffer, {
			flag: "wx",
		});
		const imageUrl = `/api/images/${encodeURIComponent(saveSlug)}/${category}/${encodeURIComponent(fileName)}`;

		const attachmentList = buildUserMessageAttachments(attachedImages, []);
		const displayPrompt =
			asText(payload.displayPrompt) ||
			(promptText.startsWith("@image") ? promptText : `@image ${promptText}`);
		const now = Date.now();
		const userMessage = {
			id: `user-${storage.createId()}`,
			role: "user",
			content: normalizeChatMentionsSyntax(displayPrompt),
			timestamp: now,
			status: "done",
			...(attachmentList.length > 0 ? { attachments: attachmentList } : {}),
		};
		const assistantMessage = {
			id: `assistant-${storage.createId()}`,
			role: "assistant",
			content: asText(result?.text) || promptText,
			imageUrl,
			timestamp: now + 1,
			status: "done",
		};

		const chatMessages = Array.isArray(chat?.messages)
			? (chat.messages as AnyRecord[])
			: [];
		const needsTitle =
			isNewChat ||
			((!chat?.isAutoTitled || chatMessages.length === 0) &&
				chatMessages.filter((msg) => msg.role === "user").length === 0);
		const nextTitle = needsTitle
			? deriveFallbackTitle(promptText, responseLanguage)
			: chat!.title;

		const updatedChat = isNewChat
			? await chatRepository.create(campaignSlug, {
					title: nextTitle,
					isAutoTitled: true,
					model: payload.chatModel || availableModels?.defaultModel || "",
					autoApply: payload.autoApply,
					contextSettings: payload.contextSettings,
					anchor: payload.anchor,
					messages: [userMessage, assistantMessage],
				})
			: await chatRepository.update(campaignSlug, String(chat!.id), {
					title: nextTitle,
					isAutoTitled: needsTitle ? true : chat!.isAutoTitled,
					messages: [...chatMessages, userMessage, assistantMessage],
				});

		return {
			chat: updatedChat,
			userMessage,
			assistantMessage,
			imageUrl,
			modelName: selectedImageModel.name,
		};
	}

	async function applyAction({
		campaignSlug,
		chatId,
		actionId,
		payload = {},
	}: {
		campaignSlug: string;
		chatId: string;
		actionId: string;
		payload?: AnyRecord;
	}) {
		const chat = await getChat({ campaignSlug, chatId });
		const chatMessages = Array.isArray(chat.messages)
			? (chat.messages as AnyRecord[])
			: [];
		const location = findActionCardLocation(chatMessages, actionId);
		if (!location) throw createHttpError("Action card not found.", 404);
		if (
			location.card.chatPlanVersion === 1 &&
			location.card.status === "rejected"
		) {
			throw createHttpError(
				"This AI plan was rejected.",
				409,
				"AI_PLAN_CONFLICT",
			);
		}
		if (
			location.card.status === "applied" &&
			location.card.chatPlanVersion !== 1
		) {
			return {
				chat,
				actionCard: location.card,
				updated: null,
				aiResponse: null,
				changedEntityTypes: [],
			};
		}

		const campaign =
			campaignSlug === "bestiary"
				? null
				: await storage.readCampaign(campaignSlug);
		const settings = (await storage.readSettings().catch(() => ({}))) as AnyRecord;
		const responseLanguage = asText(
			payload.language || settings?.language || "uk",
		);
		const workspaceContext =
			payload.workspaceContext && typeof payload.workspaceContext === "object"
				? (payload.workspaceContext as AnyRecord)
				: {};
		const chatAnchor = chat.anchor as AnyRecord | undefined;
		const sessionFileName = asText(
			location.card.targetSessionFileName ||
				workspaceContext.sessionFileName ||
				chatAnchor?.sessionFileName,
		);
		const encounterId =
			workspaceContext.encounterId ?? chatAnchor?.encounterId ?? null;
		const sceneId = workspaceContext.sceneId ?? chatAnchor?.sceneId ?? null;

		const result = await applyChatActionCard(
			{
				storage,
				applyAiOperations,
				historyWriter,
				buildCustomMonsterChangeResources,
				buildRandomTableChangeResources,
				buildEncounterTemplateChangeResources,
				validateAiGeneratedContent,
				restoreAiResponseSnapshot,
			},
			{
				actionCard: location.card,
				campaignSlug,
				sessionFileName,
				encounterId,
				sceneId,
				modelName: chat.model || "",
				language: responseLanguage,
				simplifiedNotes: Boolean(campaign?.simplifiedNotes),
				useDraftSnapshot: Boolean(payload.useDraftSnapshot),
			},
		);

		const nextMessages = replaceActionCardInMessages(
			chatMessages,
			location,
			result.actionCard,
		);
		const updatedChat = await chatRepository.update(
			campaignSlug,
			String(chat.id),
			{
				messages: nextMessages,
			},
		);

		return {
			chat: updatedChat,
			actionCard: result.actionCard,
			updated: result.updated,
			aiResponse: result.aiResponse,
			changedEntityTypes: result.changedEntityTypes,
		};
	}

	async function undoAction({
		campaignSlug,
		chatId,
		actionId,
	}: {
		campaignSlug: string;
		chatId: string;
		actionId: string;
	}) {
		const chat = await getChat({ campaignSlug, chatId });
		const chatMessages = Array.isArray(chat.messages)
			? (chat.messages as AnyRecord[])
			: [];
		const location = findActionCardLocation(chatMessages, actionId);
		if (!location) throw createHttpError("Action card not found.", 404);
		if (
			location.card.status !== "applied" &&
			!(
				location.card.chatPlanVersion === 1 &&
				location.card.status === "undone"
			)
		) {
			throw createHttpError("Action card is not currently applied.", 400);
		}

		const result = await undoChatActionCard(
			{ storage, restoreAiResponseSnapshot },
			{ actionCard: location.card, campaignSlug },
		);

		const nextMessages = replaceActionCardInMessages(
			chatMessages,
			location,
			result.actionCard,
		);
		const updatedChat = await chatRepository.update(
			campaignSlug,
			String(chat.id),
			{
				messages: nextMessages,
			},
		);

		return {
			chat: updatedChat,
			actionCard: result.actionCard,
			updated: result.updated,
			aiResponse: result.aiResponse,
			changedEntityTypes: result.changedEntityTypes,
		};
	}

	async function rejectAction({
		campaignSlug,
		chatId,
		actionId,
	}: {
		campaignSlug: string;
		chatId: string;
		actionId: string;
	}) {
		const chat = await getChat({ campaignSlug, chatId });
		const chatMessages = Array.isArray(chat.messages)
			? (chat.messages as AnyRecord[])
			: [];
		const location = findActionCardLocation(chatMessages, actionId);
		if (!location) throw createHttpError("Action card not found.", 404);
		if (location.card.status === "applied") {
			throw createHttpError(
				"Applied action card must be undone instead of rejected.",
				400,
			);
		}
		if (location.card.chatPlanVersion === 1 && location.card.aiResponseId) {
			await rejectSavedChatPlan(campaignSlug, location.card.aiResponseId);
		}

		const nextCard = {
			...location.card,
			status: "rejected",
		};
		const nextMessages = replaceActionCardInMessages(
			chatMessages,
			location,
			nextCard,
		);
		const updatedChat = await chatRepository.update(
			campaignSlug,
			String(chat.id),
			{
				messages: nextMessages,
			},
		);

		return {
			chat: updatedChat,
			actionCard: nextCard,
			updated: null,
			aiResponse: null,
			changedEntityTypes: [],
		};
	}

	return {
		listChats,
		getChat,
		createChat,
		updateChat,
		deleteChat,
		previewContext,
		compactContext,
		sendMessage,
		generateImage,
		applyAction,
		undoAction,
		rejectAction,
	};
}

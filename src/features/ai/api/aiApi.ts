import { request } from "../../../shared/api/index.ts";

export type AiHistoryId = string | number;

export interface AiModelDescriptor {
	category?: "local" | "cloud";
	adapter?: "gemini" | "ollama" | "openai";
	connectionName?: string;
	capabilities?: { vision?: boolean; json?: boolean; stream?: boolean; tools?: boolean };
	name: string;
	displayName: string;
	description?: string;
	inputTokenLimit?: number;
	outputTokenLimit?: number;
}

export interface AiModelListResult {
	models: AiModelDescriptor[];
	imageModels?: AiModelDescriptor[];
	defaultModel: string;
	source: string;
	error?: string;
	geminiKeyMissing?: boolean;
}

export interface AiHistoryResource extends Record<string, unknown> {
	id: string;
	name?: string;
	kind?: string;
	type?: string;
	before?: unknown;
	after?: unknown;
}

export interface AiChangeSummary {
	added: number;
	deleted: number;
	modified: number;
	total: number;
}

export interface AiHistoryChanges extends Record<string, unknown> {
	resources?: AiHistoryResource[];
	summary?: Partial<AiChangeSummary>;
}

export interface AiHistoryEntry extends Record<string, unknown> {
	id: AiHistoryId;
	campaign?: string;
	createdAt?: string;
	applyState?: "draft" | "applied" | "undone" | string;
	status?: "pending" | "completed" | "failed" | string;
	type?: string;
	modelName?: string;
	language?: string;
	retryPayload?: AiGenerationPayload;
	request?: {
		options?: Record<string, unknown>;
		[key: string]: unknown;
	};
	changes?: AiHistoryChanges;
	path?: {
		campaign?: string;
		session?: string;
		encounter?: AiHistoryId;
		[key: string]: unknown;
	};
}

export interface AiHistoryStats {
	bytes: number;
}

export interface AiHistoryRestorePayload {
	resourceIds?: string[];
}

export interface AiHistoryDraftPayload {
	resources: Array<Pick<AiHistoryResource, "id" | "after">>;
}

export interface AiHistoryRestoreResult extends Record<string, unknown> {
	response?: AiHistoryEntry;
	responses?: AiHistoryEntry[];
	updated?: Record<string, unknown>;
}

export type AiGenerationPayload = Record<string, unknown>;

export interface AiGenerationResult extends Record<string, unknown> {
	aiResponse?: AiHistoryEntry;
	draft?: boolean;
	error?: string;
	generated?: unknown;
	generatedContent?: unknown;
	prompt?: string;
	updated?: unknown;
}

export interface AiChatContextSettings {
	includeCurrentScene: boolean;
	includeCampaignCharacters?: boolean;
	includeCampaignNpc: boolean;
	includeCampaignLocations: boolean;
	includeRecentSessionHistory: boolean;
	includeCampaignNotes?: boolean;
	includeBestiary: boolean;
	selectedCharacterIds?: string[] | null;
	selectedNpcIds?: string[] | null;
	selectedLocationIds?: string[] | null;
	selectedSceneIds?: string[] | null;
	selectedSessionFileNames?: string[] | null;
	selectedCampaignNoteIds?: string[] | null;
	selectedBestiaryIds?: string[] | null;
	mutationPermission: "diff_only" | "direct_mutation";
	responseTone: "concise" | "narrative" | "rules_strict";
	rulesEdition?: "5.5e" | "5e";
}

export interface AiContextCatalogItem {
	id: string;
	name: string;
	meta?: string;
	tokenEstimate: number;
}

export interface AiChatContextPreview {
	systemTokens: number;
	campaignBaseTokens: number;
	currentSessionBaseTokens: number;
	historyTokens: number;
	hasActiveSession: boolean;
	activeSessionName: string;
	defaultRecentSessionCount: number;
	maxTokens: number;
	catalog: {
		characters: AiContextCatalogItem[];
		npcs: AiContextCatalogItem[];
		locations: AiContextCatalogItem[];
		scenes: AiContextCatalogItem[];
		sessions: AiContextCatalogItem[];
		campaignNotes: AiContextCatalogItem[];
		bestiary: AiContextCatalogItem[];
	};
	totals: {
		systemTokens: number;
		contextTokens: number;
		historyTokens: number;
		totalTokens: number;
	};
}

export interface AiChatContextPreviewPayload {
	chatId?: string;
	model?: string;
	language?: string;
	anchor?: AiChatAnchor | null;
	workspaceContext?: AiChatWorkspaceContext;
	contextSettings?: Partial<AiChatContextSettings>;
}

export interface AiChatCompactResult {
	chat: AiChatRecord;
	compacted: boolean;
	compactedCount: number;
	previousHistoryTokens: number;
	nextHistoryTokens: number;
}

export interface AiChatAnchor {
	type: "campaign" | "session" | "encounter" | "bestiary" | "general" | string;
	title: string;
	sessionFileName?: string;
	encounterId?: string;
	sceneId?: string;
	pinned?: boolean;
}

export interface AiChatWorkspaceContext {
	viewType?: "campaign" | "session" | "encounter" | "bestiary";
	campaignSlug: string;
	sessionFileName?: string | null;
	encounterId?: string | number | null;
	sceneId?: string | number | null;
	activeSection?: string;
}

export interface AiChatAttachmentRecord {
	id?: string;
	name: string;
	mimeType?: string;
	type?: string;
	sizeBytes?: number;
	size?: number;
	kind?: "image" | "file";
	data?: string;
	url?: string;
}

export interface AiChatActionCardStat {
	label: string;
	value: string;
	type?: "added" | "changed" | "info" | "neutral";
	kind?:
		| "character"
		| "npc"
		| "location"
		| "entity"
		| "monster"
		| "words"
		| "note"
		| "session"
		| "scene"
		| "session_npc"
		| "session_location"
		| "encounter";
	op?: "added" | "changed" | "removed";
	count?: number;
	delta?: number;
}

export interface AiChatActionCardRecord {
	id: string;
	type: "atomic" | "diff";
	title: string;
	subtitle?: string;
	description?: string;
	targetEntity?: string;
	targetType?:
		| "campaign"
		| "session"
		| "scene"
		| "npc"
		| "character"
		| "location"
		| "encounter"
		| "monster"
		| "note";
	stats?: AiChatActionCardStat[];
	status: "pending" | "applied" | "rejected" | "undone";
	diffSnippet?: {
		before?: string;
		after?: string;
	};
	diffResources?: AiHistoryResource[];
	operations?: unknown[];
	aiResponseId?: string | null;
	appliedAt?: number | null;
}

export interface AiChatMessageRecord {
	id: string;
	role: "user" | "assistant" | "system";
	content: string;
	timestamp: number;
	status?: "pending" | "streaming" | "done" | "error";
	actionCards?: AiChatActionCardRecord[];
	attachments?: AiChatAttachmentRecord[];
	imageUrl?: string;
	errorMessage?: string;
}

export interface AiChatSummary {
	id: string;
	campaignSlug: string;
	title: string;
	isAutoTitled: boolean;
	isLegacyArchive?: boolean;
	createdAt: number;
	updatedAt: number;
	model: string;
	autoApply: boolean;
	contextSettings: AiChatContextSettings;
	anchor: AiChatAnchor | null;
	messageCount: number;
	userMessageCount: number;
	tokenEstimate: number;
	maxTokens: number;
}

export interface AiChatRecord {
	id: string;
	campaignSlug: string;
	title: string;
	isAutoTitled: boolean;
	isLegacyArchive?: boolean;
	createdAt: number;
	updatedAt: number;
	model: string;
	autoApply: boolean;
	contextSettings: AiChatContextSettings;
	anchor: AiChatAnchor | null;
	summary: string;
	summarizedMessageCount: number;
	tokenEstimate: number;
	maxTokens: number;
	messages: AiChatMessageRecord[];
}

export interface SendAiChatMessagePayload {
	content: string;
	model?: string;
	autoApply?: boolean;
	contextSettings?: Partial<AiChatContextSettings>;
	anchor?: AiChatAnchor | null;
	workspaceContext?: AiChatWorkspaceContext;
	language?: string;
	attachedImages?: AiChatAttachmentRecord[];
	attachedFiles?: AiChatAttachmentRecord[];
	truncateFromMessageId?: string;
}

export interface GenerateAiChatImagePayload {
	prompt: string;
	displayPrompt?: string;
	modelName?: string;
	chatModel?: string;
	autoApply?: boolean;
	contextSettings?: Partial<AiChatContextSettings>;
	anchor?: AiChatAnchor | null;
	language?: string;
	attachedImages?: AiChatAttachmentRecord[];
}

export interface GenerateAiChatImageResult {
	chat: AiChatRecord;
	userMessage: AiChatMessageRecord;
	assistantMessage: AiChatMessageRecord;
	imageUrl: string;
	modelName: string;
}

export type AiChatStreamPhase = "thinking" | "streaming" | "preparing_actions";

export interface SendAiChatMessageResult {
	chat: AiChatRecord;
	userMessage: AiChatMessageRecord;
	assistantMessage: AiChatMessageRecord;
	updated?: unknown;
	appliedActionIds?: string[];
	changedEntityTypes?: string[];
	tokenEstimate: number;
	maxTokens: number;
	diceRolls?: Array<{
		expression: string;
		rolls: number[];
		modifier: number;
		total: number;
	}>;
}

export interface AiChatActionMutationResult {
	chat: AiChatRecord;
	actionCard: AiChatActionCardRecord;
	updated?: unknown;
	aiResponse?: AiHistoryEntry | null;
	changedEntityTypes?: string[];
}

const historyPath = (campaign: string, id?: AiHistoryId) =>
	`/ai/responses${id === undefined ? "" : `/${encodeURIComponent(String(id))}`}?campaign=${encodeURIComponent(campaign)}`;

const chatPath = (campaign: string, chatId?: string, suffix = "") =>
	`/ai/chats${chatId === undefined ? "" : `/${encodeURIComponent(String(chatId))}`}${suffix}?campaign=${encodeURIComponent(campaign)}`;

interface ChatJob {
	phase?: AiChatStreamPhase;
	id: string;
	scope: string;
	chatId: string;
	started: number;
	status: "queued" | "running" | "completed" | "cancelled" | "failed" | "interrupted";
	text: string;
	prompt: string;
	truncate?: string;
	error?: string;
	applied?: boolean;
	image: boolean;
}

function jobPath(scope: string, id?: string) {
	return "/ai/jobs" + (id ? "/" + encodeURIComponent(id) : "") + "?campaign=" + encodeURIComponent(scope);
}

export const aiApi = {
	watchJobs(scope: string, onJobs: (jobs: ChatJob[]) => void) {
		const jobs = new Map<string, ChatJob>();
		const source = new EventSource(jobPath(scope, "events"));
		let disposed = false;
		let fallback: number | undefined;
		async function poll() {
			try {
				const list = await request<ChatJob[]>(jobPath(scope), { cache: "no-store" });
				if (!disposed && source.readyState !== EventSource.OPEN && list) onJobs(list);
			} catch {
				// EventSource reconnects automatically after transient errors.
			} finally {
				if (!disposed && source.readyState !== EventSource.OPEN) fallback = window.setTimeout(poll, 2000);
			}
		}
		source.onerror = () => {
			if (fallback === undefined) fallback = window.setTimeout(poll, 500);
		};
		source.onmessage = event => {
			window.clearTimeout(fallback);
			fallback = undefined;
			const { initial, changes } = JSON.parse(event.data) as { initial?: ChatJob[]; changes?: ChatJob[] };
			if (initial) jobs.clear();
			for (const job of initial ?? changes ?? []) jobs.set(job.chatId, job);
			onJobs([...jobs.values()]);
		};
		return () => {
			disposed = true;
			window.clearTimeout(fallback);
			source.close();
		};
	},
	startJob: (scope: string, id: string, payload: Record<string, unknown>) =>
		request<ChatJob>(jobPath(scope, id), { method: "POST", body: JSON.stringify(payload) }),
	cancelJob: (scope: string, id: string) => request<{ cancelled: boolean }>(jobPath(scope, id), { method: "DELETE" }),
	listAiModels: (signal?: AbortSignal) => request<AiModelListResult>("/ai/models", { signal, cache: "no-store" }),
	listAiChats: (campaign: string) =>
		request<AiChatSummary[]>(chatPath(campaign)),
	getAiChat: (campaign: string, chatId: string) =>
		request<AiChatRecord>(chatPath(campaign, chatId)),
	createAiChat: (campaign: string, payload: Record<string, unknown> = {}) =>
		request<AiChatRecord>(chatPath(campaign), {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	updateAiChat: (
		campaign: string,
		chatId: string,
		patch: Record<string, unknown>,
	) =>
		request<AiChatRecord>(chatPath(campaign, chatId), {
			method: "PATCH",
			body: JSON.stringify(patch),
		}),
	deleteAiChat: (campaign: string, chatId: string) =>
		request<AiChatSummary[]>(chatPath(campaign, chatId), {
			method: "DELETE",
		}),
	previewAiChatContext: (
		campaign: string,
		payload: AiChatContextPreviewPayload = {},
	) =>
		request<AiChatContextPreview>(chatPath(campaign, undefined, "/context-preview"), {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	compactAiChatContext: (
		campaign: string,
		chatId: string,
		payload: { model?: string; language?: string } = {},
	) =>
		request<AiChatCompactResult>(chatPath(campaign, chatId, "/compact"), {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	sendAiChatMessage: (
		campaign: string,
		chatId: string,
		payload: SendAiChatMessagePayload,
		options: Omit<RequestInit, "method" | "body"> = {},
	) =>
		request<SendAiChatMessageResult>(
			chatPath(campaign, chatId, "/messages"),
			{
				method: "POST",
				body: JSON.stringify(payload),
				...options,
			},
		),
	generateAiChatImage: (
		campaign: string,
		chatId: string,
		payload: GenerateAiChatImagePayload,
	) =>
		request<GenerateAiChatImageResult>(
			chatPath(campaign, chatId, "/generate-image"),
			{
				method: "POST",
				body: JSON.stringify(payload),
			},
		),
	applyAiChatAction: (
		campaign: string,
		chatId: string,
		actionId: string,
		payload: Record<string, unknown> = {},
	) =>
		request<AiChatActionMutationResult>(
			chatPath(
				campaign,
				chatId,
				`/actions/${encodeURIComponent(String(actionId))}/apply`,
			),
			{
				method: "POST",
				body: JSON.stringify(payload),
			},
		),
	undoAiChatAction: (
		campaign: string,
		chatId: string,
		actionId: string,
	) =>
		request<AiChatActionMutationResult>(
			chatPath(
				campaign,
				chatId,
				`/actions/${encodeURIComponent(String(actionId))}/undo`,
			),
			{
				method: "POST",
				body: JSON.stringify({}),
			},
		),
	rejectAiChatAction: (
		campaign: string,
		chatId: string,
		actionId: string,
	) =>
		request<AiChatActionMutationResult>(
			chatPath(
				campaign,
				chatId,
				`/actions/${encodeURIComponent(String(actionId))}/reject`,
			),
			{
				method: "POST",
				body: JSON.stringify({}),
			},
		),
	generateImage: (payload: { campaign: string; historyCampaign?: string; modelName: string; prompt: string; attachedImages?: Record<string, unknown>[]; responseId?: AiHistoryId }) =>
		request<{ aiResponse: AiHistoryEntry; imageUrl: string }>("/ai/generate-image", { method: "POST", body: JSON.stringify(payload) }),
	saveGeminiApiKey: (apiKey: string) =>
		request<{ ok: true }>("/ai/api-key", {
			method: "POST",
			body: JSON.stringify({ apiKey }),
		}),
	listAiResponses: (campaign: string) =>
		request<AiHistoryEntry[]>(historyPath(campaign)),
	createAiResponse: (
		payload: AiGenerationPayload,
		options: Omit<RequestInit, "method" | "body"> = {},
	) =>
		request<AiHistoryEntry>("/ai/responses", {
			method: "POST",
			body: JSON.stringify(payload),
			...options,
		}),
	getAiResponsesStats: (campaign: string) =>
		request<AiHistoryStats>(
			`/ai/responses/stats?campaign=${encodeURIComponent(campaign)}`,
		),
	deleteAiResponse: (campaign: string, id: AiHistoryId) =>
		request<AiHistoryEntry[]>(historyPath(campaign, id), { method: "DELETE" }),
	updateAiResponse: (
		campaign: string,
		id: AiHistoryId,
		payload: AiHistoryDraftPayload,
	) =>
		request<AiHistoryEntry>(historyPath(campaign, id), {
			method: "PATCH",
			body: JSON.stringify(payload),
		}),
	applyAiResponse: (
		campaign: string,
		id: AiHistoryId,
		payload: AiHistoryRestorePayload = {},
	) =>
		request<AiHistoryRestoreResult>(
			`/ai/responses/${encodeURIComponent(String(id))}/apply?campaign=${encodeURIComponent(campaign)}`,
			{ method: "POST", body: JSON.stringify(payload) },
		),
	undoAiResponse: (
		campaign: string,
		id: AiHistoryId,
		payload: AiHistoryRestorePayload = {},
	) =>
		request<AiHistoryRestoreResult>(
			`/ai/responses/${encodeURIComponent(String(id))}/undo?campaign=${encodeURIComponent(campaign)}`,
			{ method: "POST", body: JSON.stringify(payload) },
		),
	clearAiResponses: (campaign: string) =>
		request<AiHistoryEntry[]>(historyPath(campaign), { method: "DELETE" }),
	generateAi: (
		payload: AiGenerationPayload,
		options: Omit<RequestInit, "method" | "body"> = {},
	) =>
		request<AiGenerationResult>("/ai/generate", {
			method: "POST",
			body: JSON.stringify(payload),
			...options,
		}),
};

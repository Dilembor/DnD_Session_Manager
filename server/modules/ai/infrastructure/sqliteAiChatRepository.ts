import path from "node:path";
import { createHttpError } from "../../../shared/types.ts";
import type { SqliteStorage } from "../../../storage.ts";

export const DEFAULT_CHAT_TITLE = "Новий діалог";
export const MAX_STORED_CHAT_MESSAGES = 200;
export const CHATS_FILE_NAME = "_aiChats.json";
export const BESTIARY_CHATS_FILE_NAME = "_aiChats-bestiary.json";
export const DEFAULT_MAX_TOKENS = 1000000;

const VALID_MUTATION_PERMISSIONS = new Set(["diff_only", "direct_mutation"]);
const VALID_RESPONSE_TONES = new Set(["concise", "narrative", "rules_strict"]);
const VALID_RULES_EDITIONS = new Set(["5.5e", "5e"]);
const VALID_ROLES = new Set(["user", "assistant", "system"]);
const VALID_ACTION_STATUSES = new Set([
	"pending",
	"applied",
	"rejected",
	"undone",
]);

export const DEFAULT_CHAT_CONTEXT_SETTINGS = Object.freeze({
	includeCurrentScene: true,
	includeCampaignCharacters: true,
	includeCampaignNpc: true,
	includeCampaignLocations: true,
	includeRecentSessionHistory: false,
	includeBestiary: false,
	selectedCharacterIds: null as string[] | null,
	selectedNpcIds: null as string[] | null,
	selectedLocationIds: null as string[] | null,
	selectedSceneIds: null as string[] | null,
	selectedSessionFileNames: null as string[] | null,
	selectedBestiaryIds: null as string[] | null,
	mutationPermission: "diff_only",
	responseTone: "narrative",
	rulesEdition: "5.5e",
});

type AnyRecord = Record<string, unknown>;

function resolveCampaignSlug(campaignSlug: unknown): string {
	const raw = String(campaignSlug || "").trim();
	if (!raw || raw === "." || raw === ".." || raw.includes("/") || raw.includes("\\")) {
		throw createHttpError("Valid campaign slug is required.", 400);
	}
	const base = path.basename(raw);
	if (!base || base === "." || base === "..") {
		throw createHttpError("Valid campaign slug is required.", 400);
	}
	return base;
}

function scopeForSlug(slug: string): string {
	return slug === "bestiary" ? "bestiary" : `campaign:${slug}`;
}

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function normalizeOptionalIdList(raw: unknown): string[] | null {
	if (!Array.isArray(raw)) return null;
	return Array.from(new Set(raw.map((item) => String(item ?? "").trim()).filter(Boolean)));
}

function normalizeTimestamp(value: unknown, fallback: number | null = Date.now()): number | null {
	const num = Number(value);
	return Number.isFinite(num) && num > 0 ? num : fallback;
}

function normalizeContextSettings(raw: unknown = {}) {
	const source = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as AnyRecord) : {};
	const mutationPermission =
		typeof source.mutationPermission === "string" &&
		VALID_MUTATION_PERMISSIONS.has(source.mutationPermission)
			? source.mutationPermission
			: DEFAULT_CHAT_CONTEXT_SETTINGS.mutationPermission;
	const responseTone =
		typeof source.responseTone === "string" && VALID_RESPONSE_TONES.has(source.responseTone)
			? source.responseTone
			: DEFAULT_CHAT_CONTEXT_SETTINGS.responseTone;
	const rulesEdition =
		typeof source.rulesEdition === "string" && VALID_RULES_EDITIONS.has(source.rulesEdition)
			? source.rulesEdition
			: DEFAULT_CHAT_CONTEXT_SETTINGS.rulesEdition;

	const includeCampaignNpc = normalizeBoolean(
		source.includeCampaignNpc,
		DEFAULT_CHAT_CONTEXT_SETTINGS.includeCampaignNpc,
	);
	const includeCampaignCharacters =
		source.includeCampaignCharacters === undefined
			? includeCampaignNpc
			: normalizeBoolean(
					source.includeCampaignCharacters,
					DEFAULT_CHAT_CONTEXT_SETTINGS.includeCampaignCharacters,
				);

	return {
		includeCurrentScene: normalizeBoolean(
			source.includeCurrentScene,
			DEFAULT_CHAT_CONTEXT_SETTINGS.includeCurrentScene,
		),
		includeCampaignCharacters,
		includeCampaignNpc,
		includeCampaignLocations: normalizeBoolean(
			source.includeCampaignLocations,
			DEFAULT_CHAT_CONTEXT_SETTINGS.includeCampaignLocations,
		),
		includeRecentSessionHistory: normalizeBoolean(
			source.includeRecentSessionHistory,
			DEFAULT_CHAT_CONTEXT_SETTINGS.includeRecentSessionHistory,
		),
		includeBestiary: normalizeBoolean(
			source.includeBestiary,
			DEFAULT_CHAT_CONTEXT_SETTINGS.includeBestiary,
		),
		selectedCharacterIds: normalizeOptionalIdList(source.selectedCharacterIds),
		selectedNpcIds: normalizeOptionalIdList(source.selectedNpcIds),
		selectedLocationIds: normalizeOptionalIdList(source.selectedLocationIds),
		selectedSceneIds: normalizeOptionalIdList(source.selectedSceneIds),
		selectedSessionFileNames: normalizeOptionalIdList(source.selectedSessionFileNames),
		selectedBestiaryIds: normalizeOptionalIdList(source.selectedBestiaryIds),
		mutationPermission,
		responseTone,
		rulesEdition,
	};
}

function normalizeAnchor(raw: unknown): AnyRecord | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const rec = raw as AnyRecord;
	const title = String(rec.title || "").trim();
	if (!title) return null;
	return {
		type: String(rec.type || "campaign").trim() || "campaign",
		title,
		...(rec.sessionFileName ? { sessionFileName: String(rec.sessionFileName) } : {}),
		...(rec.encounterId !== undefined && rec.encounterId !== null && rec.encounterId !== ""
			? { encounterId: String(rec.encounterId) }
			: {}),
		...(rec.sceneId !== undefined && rec.sceneId !== null && rec.sceneId !== ""
			? { sceneId: String(rec.sceneId) }
			: {}),
		pinned: Boolean(rec.pinned),
	};
}

function sanitizeAttachment(item: unknown, createId: () => string): AnyRecord | null {
	if (!item || typeof item !== "object" || Array.isArray(item)) return null;
	const rec = item as AnyRecord;
	const name = String(rec.name || "").trim();
	const url = String(rec.url || "").trim();
	if (!name && !url) return null;
	const mimeType = String(rec.mimeType || rec.type || "").trim();
	const sizeBytes = Number(rec.sizeBytes ?? rec.size ?? 0);
	return {
		id: String(rec.id || createId()),
		name: name || path.basename(url) || "attachment",
		...(mimeType ? { mimeType } : {}),
		...(Number.isFinite(sizeBytes) && sizeBytes > 0 ? { sizeBytes } : {}),
		...(url ? { url } : {}),
	};
}

function normalizeActionCard(card: unknown, createId: () => string): AnyRecord | null {
	if (!card || typeof card !== "object" || Array.isArray(card)) return null;
	const rec = card as AnyRecord;
	const status =
		typeof rec.status === "string" && VALID_ACTION_STATUSES.has(rec.status)
			? rec.status
			: "pending";
	const stats = Array.isArray(rec.stats)
		? rec.stats
				.filter((stat): stat is AnyRecord => Boolean(stat && typeof stat === "object"))
				.map((stat) => ({
					label: String(stat.label || "").trim(),
					value: String(stat.value || "").trim(),
					type: String(stat.type || "neutral").trim() || "neutral",
					...(Array.isArray(stat.items) ? { items: stat.items } : {}),
					...(stat.kind ? { kind: String(stat.kind).trim() } : {}),
					...(stat.op ? { op: String(stat.op).trim() } : {}),
					...(Number.isFinite(Number(stat.count)) ? { count: Number(stat.count) } : {}),
					...(Number.isFinite(Number(stat.delta)) ? { delta: Number(stat.delta) } : {}),
				}))
				.filter((stat) => Boolean(stat.value))
		: [];
	const diffSnippet =
		rec.diffSnippet && typeof rec.diffSnippet === "object" && !Array.isArray(rec.diffSnippet)
			? {
					before: String((rec.diffSnippet as AnyRecord).before ?? ""),
					after: String((rec.diffSnippet as AnyRecord).after ?? ""),
				}
			: undefined;

	return {
		id: String(rec.id || `act-${createId()}`),
		type: rec.type === "atomic" ? "atomic" : "diff",
		title: String(rec.title || "Дія асистента").trim(),
		...(rec.subtitle ? { subtitle: String(rec.subtitle).trim() } : {}),
		...(rec.description ? { description: String(rec.description).trim() } : {}),
		...(rec.targetEntity ? { targetEntity: String(rec.targetEntity).trim() } : {}),
		...(rec.targetType ? { targetType: String(rec.targetType).trim() } : {}),
		...(rec.targetSessionFileName
			? { targetSessionFileName: String(rec.targetSessionFileName).trim() }
			: {}),
		...(stats.length > 0 ? { stats } : {}),
		status,
		...(diffSnippet ? { diffSnippet } : {}),
		...(Array.isArray(rec.diffResources) && rec.diffResources.length > 0
			? { diffResources: rec.diffResources }
			: {}),
		...(Array.isArray(rec.operations) ? { operations: rec.operations } : {}),
		...(rec.chatPlanVersion === 1 ? { chatPlanVersion: 1 } : {}),
		...(rec.aiResponseId !== undefined && rec.aiResponseId !== null
			? { aiResponseId: String(rec.aiResponseId) }
			: {}),
		...(rec.appliedAt ? { appliedAt: normalizeTimestamp(rec.appliedAt, null) } : {}),
	};
}

function normalizeMessage(message: unknown, createId: () => string): AnyRecord | null {
	if (!message || typeof message !== "object" || Array.isArray(message)) return null;
	const rec = message as AnyRecord;
	const role = typeof rec.role === "string" && VALID_ROLES.has(rec.role) ? rec.role : "user";
	const attachments = Array.isArray(rec.attachments)
		? rec.attachments.map((item) => sanitizeAttachment(item, createId)).filter(Boolean)
		: [];
	const actionCards = Array.isArray(rec.actionCards)
		? rec.actionCards.map((card) => normalizeActionCard(card, createId)).filter(Boolean)
		: [];

	return {
		id: String(rec.id || `msg-${createId()}`),
		role,
		content: String(rec.content || ""),
		timestamp: normalizeTimestamp(rec.timestamp),
		status: String(rec.status || "done"),
		...(attachments.length > 0 ? { attachments } : {}),
		...(actionCards.length > 0 ? { actionCards } : {}),
		...(rec.imageUrl ? { imageUrl: String(rec.imageUrl).trim() } : {}),
		...(rec.errorMessage ? { errorMessage: String(rec.errorMessage) } : {}),
	};
}

function capChatMessages(messages: AnyRecord[], summarizedMessageCount: unknown) {
	const baseSummarized = Math.max(0, Math.floor(Number(summarizedMessageCount) || 0));
	if (messages.length <= MAX_STORED_CHAT_MESSAGES) {
		return {
			messages,
			summarizedMessageCount: Math.min(baseSummarized, messages.length),
		};
	}
	const trimmedCount = messages.length - MAX_STORED_CHAT_MESSAGES;
	const kept = messages.slice(trimmedCount);
	return {
		messages: kept,
		summarizedMessageCount: Math.max(0, Math.min(kept.length, baseSummarized - trimmedCount)),
	};
}

function normalizeChatRecord(raw: unknown, campaignSlug: string, createId: () => string) {
	const source = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as AnyRecord) : {};
	const now = Date.now();
	const createdAt = normalizeTimestamp(source.createdAt, now) ?? now;
	const updatedAt = normalizeTimestamp(source.updatedAt, createdAt) ?? createdAt;
	const normalizedMessages = (Array.isArray(source.messages) ? source.messages : [])
		.map((msg) => normalizeMessage(msg, createId))
		.filter((item): item is AnyRecord => Boolean(item));
	const capped = capChatMessages(normalizedMessages, source.summarizedMessageCount);
	const title = String(source.title || "").trim() || DEFAULT_CHAT_TITLE;
	const maxTokensNum = Number(source.maxTokens);
	const tokenEstimateNum = Number(source.tokenEstimate);

	return {
		id: String(source.id || `chat-${createId()}`),
		campaignSlug,
		title,
		isAutoTitled: Boolean(source.isAutoTitled),
		...(source.isLegacyArchive ? { isLegacyArchive: true } : {}),
		createdAt,
		updatedAt,
		model: String(source.model || "").trim(),
		autoApply: Boolean(source.autoApply),
		contextSettings: normalizeContextSettings(source.contextSettings),
		anchor: normalizeAnchor(source.anchor),
		summary: String(source.summary || ""),
		summarizedMessageCount: capped.summarizedMessageCount,
		tokenEstimate: Number.isFinite(tokenEstimateNum) && tokenEstimateNum >= 0
			? tokenEstimateNum
			: 0,
		maxTokens: Number.isFinite(maxTokensNum) && maxTokensNum > 0
			? maxTokensNum
			: DEFAULT_MAX_TOKENS,
		messages: capped.messages,
	};
}

type NormalizedChat = ReturnType<typeof normalizeChatRecord>;

function toChatSummary(chat: NormalizedChat) {
	const userMessageCount = chat.messages.filter((msg) => msg.role === "user").length;
	return {
		id: chat.id,
		campaignSlug: chat.campaignSlug,
		title: chat.title,
		isAutoTitled: chat.isAutoTitled,
		...(chat.isLegacyArchive ? { isLegacyArchive: true } : {}),
		createdAt: chat.createdAt,
		updatedAt: chat.updatedAt,
		model: chat.model,
		autoApply: chat.autoApply,
		contextSettings: chat.contextSettings,
		anchor: chat.anchor,
		messageCount: chat.messages.length,
		userMessageCount,
		tokenEstimate: chat.tokenEstimate,
		maxTokens: chat.maxTokens,
	};
}

function sortChatsByUpdatedAt(chats: NormalizedChat[]): NormalizedChat[] {
	return [...chats].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function createSqliteAiChatRepository({ storage }: { storage: SqliteStorage }) {
	async function assertCampaignExists(slug: string): Promise<void> {
		if (slug === "bestiary") return;
		const exists = await storage.campaignExists(slug);
		if (!exists) {
			throw createHttpError("Campaign not found.", 404);
		}
	}

	async function readAllNormalized(campaignSlug: unknown): Promise<{
		slug: string;
		scope: string;
		chats: NormalizedChat[];
		legacyHistoryMigrated: boolean;
	}> {
		const slug = resolveCampaignSlug(campaignSlug);
		const scope = scopeForSlug(slug);
		const db = storage.getDb();
		const rows = db.all<{ data_json: string }>(
			`SELECT data_json FROM ai_chats WHERE scope = ? ORDER BY updated_at DESC`,
			scope,
		);
		const metaRow = db.get<{ legacy_history_migrated: number }>(
			`SELECT legacy_history_migrated FROM ai_chats_meta WHERE scope = ?`,
			scope,
		);
		if (rows.length === 0 && !metaRow) {
			await assertCampaignExists(slug);
			return { slug, scope, chats: [], legacyHistoryMigrated: false };
		}
		const chats = sortChatsByUpdatedAt(
			rows.map((row) => normalizeChatRecord(JSON.parse(row.data_json), slug, storage.createId)),
		);
		return {
			slug,
			scope,
			chats,
			legacyHistoryMigrated: Boolean(metaRow?.legacy_history_migrated),
		};
	}

	function writeAll(
		scope: string,
		chats: NormalizedChat[],
		{ legacyHistoryMigrated = false }: { legacyHistoryMigrated?: boolean } = {},
	): void {
		const sorted = sortChatsByUpdatedAt(chats);
		const db = storage.getDb();
		db.transaction(() => {
			db.run(
				`INSERT OR REPLACE INTO ai_chats_meta (scope, legacy_history_migrated) VALUES (?, ?)`,
				scope,
				legacyHistoryMigrated ? 1 : 0,
			);
			db.run(`DELETE FROM ai_chats WHERE scope = ?`, scope);
			for (const chat of sorted) {
				db.run(
					`INSERT OR REPLACE INTO ai_chats (id, scope, updated_at, data_json) VALUES (?, ?, ?, ?)`,
					chat.id,
					scope,
					chat.updatedAt || 0,
					JSON.stringify(chat),
				);
			}
		});
	}

	async function list(campaignSlug: string) {
		const { chats } = await readAllNormalized(campaignSlug);
		return chats.map(toChatSummary);
	}

	async function get(campaignSlug: string, chatId: unknown) {
		const targetId = String(chatId || "").trim();
		if (!targetId) return null;
		const { chats } = await readAllNormalized(campaignSlug);
		return chats.find((chat) => chat.id === targetId) || null;
	}

	async function create(campaignSlug: string, input: AnyRecord = {}) {
		const { slug, scope, chats, legacyHistoryMigrated } = await readAllNormalized(campaignSlug);
		await assertCampaignExists(slug);
		const now = Date.now();
		const chat = normalizeChatRecord(
			{
				...input,
				id: input?.id || `chat-${storage.createId()}`,
				createdAt: input?.createdAt || now,
				updatedAt: input?.updatedAt || now,
			},
			slug,
			storage.createId,
		);
		const nextChats = sortChatsByUpdatedAt([
			chat,
			...chats.filter((existing) => existing.id !== chat.id),
		]);
		writeAll(scope, nextChats, { legacyHistoryMigrated });
		return chat;
	}

	async function update(campaignSlug: string, chatId: unknown, patch: AnyRecord = {}) {
		const targetId = String(chatId || "").trim();
		if (!targetId) throw createHttpError("Chat ID is required.", 400);
		const { slug, scope, chats, legacyHistoryMigrated } = await readAllNormalized(campaignSlug);
		const index = chats.findIndex((chat) => chat.id === targetId);
		if (index === -1) throw createHttpError("AI chat not found.", 404);
		const existing = chats[index];
		const merged = {
			...existing,
			...(patch && typeof patch === "object" ? patch : {}),
			id: existing.id,
			campaignSlug: slug,
			createdAt: existing.createdAt,
			updatedAt: Date.now(),
		};
		const normalized = normalizeChatRecord(merged, slug, storage.createId);
		const nextChats = [...chats];
		nextChats[index] = normalized;
		writeAll(scope, nextChats, { legacyHistoryMigrated });
		return normalized;
	}

	async function remove(campaignSlug: string, chatId: unknown) {
		const targetId = String(chatId || "").trim();
		if (!targetId) throw createHttpError("Chat ID is required.", 400);
		const { scope, chats, legacyHistoryMigrated } = await readAllNormalized(campaignSlug);
		const nextChats = chats.filter((chat) => chat.id !== targetId);
		if (nextChats.length === chats.length) {
			throw createHttpError("AI chat not found.", 404);
		}
		writeAll(scope, nextChats, { legacyHistoryMigrated });
		return sortChatsByUpdatedAt(nextChats).map(toChatSummary);
	}

	async function hasLegacyHistoryMigrated(campaignSlug: string): Promise<boolean> {
		const slug = resolveCampaignSlug(campaignSlug);
		const scope = scopeForSlug(slug);
		const metaRow = storage.getDb().get<{ legacy_history_migrated: number }>(
			`SELECT legacy_history_migrated FROM ai_chats_meta WHERE scope = ?`,
			scope,
		);
		return Boolean(metaRow?.legacy_history_migrated);
	}

	async function markLegacyHistoryMigrated(
		campaignSlug: string,
		archiveChat: AnyRecord | null = null,
	) {
		const { slug, scope, chats } = await readAllNormalized(campaignSlug);
		await assertCampaignExists(slug);
		let nextChats = chats;
		if (archiveChat && typeof archiveChat === "object") {
			const normalizedArchive = normalizeChatRecord(archiveChat, slug, storage.createId);
			nextChats = [
				normalizedArchive,
				...chats.filter((item) => item.id !== normalizedArchive.id),
			];
		}
		writeAll(scope, nextChats, { legacyHistoryMigrated: true });
		return sortChatsByUpdatedAt(nextChats);
	}

	return {
		list,
		get,
		create,
		update,
		delete: remove,
		hasLegacyHistoryMigrated,
		markLegacyHistoryMigrated,
	};
}

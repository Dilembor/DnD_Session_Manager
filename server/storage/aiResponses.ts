import path from "node:path";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import { hasOwn } from "./paths.ts";

type AiRecord = Record<string, unknown>;

const AI_CHANGE_KINDS = new Set([
	"campaign",
	"session",
	"entity",
	"custom-bestiary",
	"custom-monster",
	"random-table",
	"encounter-template",
]);
const AI_RESOURCE_APPLY_STATES = new Set(["applied", "undone"]);
const AI_RESPONSE_APPLY_STATES = new Set(["applied", "undone", "draft"]);

function isObjectLike(value: unknown): value is AiRecord {
	return Boolean(value && typeof value === "object");
}

function normalizeCampaignSlug(slug: unknown): string | null {
	const normalized = path.basename(String(slug || "").trim());
	return normalized || null;
}

function scopeKeyForSlug(slug: string): string {
	return slug === "bestiary" ? "bestiary" : `campaign:${slug}`;
}

function normalizeAiChangeResource(
	raw: unknown,
	createId: () => string,
): AiRecord | null {
	if (!isObjectLike(raw)) return null;
	const kind = typeof raw.kind === "string" && AI_CHANGE_KINDS.has(raw.kind) ? raw.kind : null;
	if (!kind) return null;
	const before = hasOwn(raw, "before") ? raw.before : null;
	const after = hasOwn(raw, "after") ? raw.after : null;
	if (before === null && after === null) return null;
	const resource: AiRecord = {
		id: String(raw.id || createId()),
		kind,
		campaign: raw.campaign || null,
		label: String(raw.label || raw.id || kind),
		before,
		after,
		applyState:
			typeof raw.applyState === "string" && AI_RESOURCE_APPLY_STATES.has(raw.applyState)
				? raw.applyState
				: null,
		appliedAt: raw.appliedAt || null,
	};
	if (kind === "session") {
		resource.fileName = raw.fileName || null;
	} else if (kind === "entity") {
		resource.type = raw.type || null;
		resource.slug = raw.slug || null;
	} else if (kind === "custom-monster" || kind === "random-table" || kind === "encounter-template") {
		const afterObj = isObjectLike(raw.after) ? raw.after : null;
		const beforeObj = isObjectLike(raw.before) ? raw.before : null;
		resource.name = raw.name || afterObj?.name || beforeObj?.name || null;
	}
	return resource;
}

function normalizeAiChanges(raw: unknown, createId: () => string): AiRecord {
	if (!isObjectLike(raw)) return { resources: [], summary: {} };
	const resources = Array.isArray(raw.resources)
		? raw.resources
				.map((item) => normalizeAiChangeResource(item, createId))
				.filter((item): item is AiRecord => Boolean(item))
		: [];
	return {
		resources,
		summary: isObjectLike(raw.summary) ? raw.summary : {},
	};
}

function normalizeAiResponseWithCreateId(
	raw: unknown,
	createId: () => string,
): AiRecord | null {
	if (!isObjectLike(raw)) return null;
	const text = typeof raw.text === "string" ? raw.text : "";
	const hasImage = typeof raw.imageUrl === "string" && Boolean(raw.imageUrl.trim());
	const isPending = raw.status === "pending" && !text.trim();
	if (!text.trim() && !isPending && !hasImage) return null;

	const rawRequest = isObjectLike(raw.request) ? raw.request : {};
	const userInstructions =
		typeof rawRequest.userInstructions === "string"
			? rawRequest.userInstructions
			: typeof raw.userInstructions === "string"
				? raw.userInstructions
				: "";

	const status =
		raw.status === "failed"
			? "failed"
			: isPending
				? "pending"
				: "completed";
	const rawPath = isObjectLike(raw.path) ? raw.path : null;
	const rawError = isObjectLike(raw.error) ? raw.error : null;

	return {
		id: String(raw.id || createId()),
		text,
		...(typeof raw.imageUrl === "string" && raw.imageUrl.startsWith("/api/images/")
			? { imageUrl: raw.imageUrl }
			: {}),
		status,
		path: rawPath
			? {
					campaign: rawPath.campaign || null,
					session: rawPath.session || null,
					encounter: rawPath.encounter || null,
				}
			: null,
		type: raw.type || null,
		modelName: raw.modelName || null,
		language: raw.language || null,
		userInstructions,
		request: {
			userInstructions,
			options: isObjectLike(rawRequest.options) ? rawRequest.options : {},
			optionsSummary:
				typeof rawRequest.optionsSummary === "string" ? rawRequest.optionsSummary : "",
			context: isObjectLike(rawRequest.context) ? rawRequest.context : {},
			contextSummary:
				typeof rawRequest.contextSummary === "string" ? rawRequest.contextSummary : "",
		},
		changes: normalizeAiChanges(raw.changes, createId),
		applyState:
			typeof raw.applyState === "string" && AI_RESPONSE_APPLY_STATES.has(raw.applyState)
				? raw.applyState
				: null,
		appliedAt: raw.appliedAt || null,
		error: rawError
			? {
					message: String(rawError.message || ""),
					status: rawError.status || null,
				}
			: null,
		retryPayload: isObjectLike(raw.retryPayload) ? raw.retryPayload : null,
		createdAt: raw.createdAt || new Date().toISOString(),
	};
}

function getRequestedAiResponseId(payload: unknown): string {
	if (!isObjectLike(payload)) return "";
	const retry = isObjectLike(payload.retryPayload) ? payload.retryPayload : null;
	const candidate = payload.responseId ?? payload.id ?? retry?.responseId ?? null;
	return typeof candidate === "string" || typeof candidate === "number"
		? String(candidate).trim()
		: "";
}

function stripInternalRetryResponseId(payload: unknown): AiRecord {
	if (!isObjectLike(payload)) return {};
	const hasResponseId = hasOwn(payload, "responseId");
	const retryPayload = payload.retryPayload;
	const hasRetryResponseId =
		isObjectLike(retryPayload) &&
		!Array.isArray(retryPayload) &&
		hasOwn(retryPayload, "responseId");
	if (!hasResponseId && !hasRetryResponseId) return payload;
	const next = { ...payload };
	if (hasResponseId) delete next.responseId;
	if (hasRetryResponseId && isObjectLike(retryPayload)) {
		const nextRetryPayload = { ...retryPayload };
		delete nextRetryPayload.responseId;
		next.retryPayload = nextRetryPayload;
	}
	return next;
}

export function normalizeSavedAiResponsesList(
	saved: unknown,
	createId: () => string,
): AiRecord[] {
	const list = Array.isArray(saved)
		? saved
		: isObjectLike(saved) && Array.isArray(saved.responses)
			? saved.responses
			: [];
	return list
		.map((item) => normalizeAiResponseWithCreateId(item, createId))
		.filter((item): item is AiRecord => Boolean(item))
		.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function createAiResponsesStorage(deps: {
	getDb: () => SqliteDatabase;
	getCreateId: () => () => string;
}) {
	const { getDb, getCreateId } = deps;

	function normalizeSavedAiResponses(saved: unknown): AiRecord[] {
		return normalizeSavedAiResponsesList(saved, getCreateId());
	}

	async function readAiResponses(campaignSlugValue: string): Promise<AiRecord[]> {
		const slug = normalizeCampaignSlug(campaignSlugValue);
		if (!slug) return [];
		const rows = getDb().all<{ data_json: string }>(
			`SELECT data_json FROM ai_responses WHERE scope = ? ORDER BY position ASC`,
			scopeKeyForSlug(slug),
		);
		try {
			const parsed = rows.map((row) => JSON.parse(row.data_json) as AiRecord);
			return parsed.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
		} catch {
			return [];
		}
	}

	async function getAiResponsesStorageStats(campaignSlugValue: string): Promise<{ bytes: number }> {
		const slug = normalizeCampaignSlug(campaignSlugValue);
		if (!slug) return { bytes: 0 };
		const responses = await readAiResponses(slug);
		if (responses.length === 0) return { bytes: 0 };
		return {
			bytes: Buffer.byteLength(JSON.stringify(responses, null, 2), "utf8"),
		};
	}

	async function writeAiResponses(
		campaignSlugValue: string,
		responses: unknown,
	): Promise<AiRecord[]> {
		const slug = normalizeCampaignSlug(campaignSlugValue);
		if (!slug) return [];
		const normalized = normalizeSavedAiResponses(responses);

		const scope = scopeKeyForSlug(slug);
		const db = getDb();
		await db.waitForIdle();
		db.transaction(() => {
			db.run(`DELETE FROM ai_responses WHERE scope = ?`, scope);
			normalized.forEach((entry, index) => {
				db.run(
					`INSERT OR REPLACE INTO ai_responses (id, scope, position, status, created_at, data_json)
					VALUES (?, ?, ?, ?, ?, ?)`,
					String(entry.id),
					scope,
					index,
					String(entry.status || "completed"),
					String(entry.createdAt || ""),
					JSON.stringify(entry),
				);
			});
		});
		return normalized;
	}

	async function getAiResponse(
		campaignSlugValue: string,
		id: string | number,
	): Promise<AiRecord | null> {
		const slug = normalizeCampaignSlug(campaignSlugValue);
		if (!slug) return null;
		const row = getDb().get<{ data_json: string }>(
			`SELECT data_json FROM ai_responses WHERE scope = ? AND id = ?`,
			scopeKeyForSlug(slug),
			String(id),
		);
		if (!row) return null;
		try {
			return JSON.parse(row.data_json) as AiRecord;
		} catch {
			return null;
		}
	}

	async function deleteAiResponse(
		campaignSlugValue: string,
		id: string | number,
	): Promise<AiRecord[]> {
		const slug = normalizeCampaignSlug(campaignSlugValue);
		if (!slug) return [];
		const scope = scopeKeyForSlug(slug);
		const db = getDb();
		await db.waitForIdle();
		db.run(`DELETE FROM ai_responses WHERE scope = ? AND id = ?`, scope, String(id));
		return readAiResponses(slug);
	}

	async function addAiResponse(payload: unknown): Promise<AiRecord> {
		const createId = getCreateId();
		const payloadPath = isObjectLike(payload) && isObjectLike(payload.path) ? payload.path : null;
		const campaignSlugValue = String(payloadPath?.campaign || "");
		const targetSlug = normalizeCampaignSlug(campaignSlugValue);
		const requestedId = getRequestedAiResponseId(payload);
		const sanitizedPayload = stripInternalRetryResponseId(payload);
		const db = getDb();
		await db.waitForIdle();

		return db.transaction(() => {
			let existingEntry: AiRecord | null = null;
			let existingPosition: number | null = null;
			let sourceEntry: AiRecord | null = null;
			let sourceScopeToDelete: string | null = null;

			if (targetSlug && requestedId) {
				const targetScope = scopeKeyForSlug(targetSlug);
				const targetRow = db.get<{ position: number; data_json: string }>(
					`SELECT position, data_json FROM ai_responses WHERE scope = ? AND id = ?`,
					targetScope,
					requestedId,
				);
				if (targetRow) {
					try {
						existingEntry = JSON.parse(targetRow.data_json) as AiRecord;
						existingPosition = targetRow.position;
					} catch {
						existingEntry = null;
					}
				}
				if (!existingEntry) {
					const retryPayload =
						isObjectLike(payload) && isObjectLike(payload.retryPayload)
							? payload.retryPayload
							: null;
					const retryPath = retryPayload && isObjectLike(retryPayload.path) ? retryPayload.path : null;
					const sourceCampaign = normalizeCampaignSlug(retryPath?.campaign);
					if (sourceCampaign && sourceCampaign !== targetSlug) {
						const sourceScope = scopeKeyForSlug(sourceCampaign);
						const sourceRow = db.get<{ data_json: string }>(
							`SELECT data_json FROM ai_responses WHERE scope = ? AND id = ?`,
							sourceScope,
							requestedId,
						);
						if (sourceRow) {
							try {
								sourceEntry = JSON.parse(sourceRow.data_json) as AiRecord;
								sourceScopeToDelete = sourceScope;
							} catch {
								sourceEntry = null;
							}
						}
					}
				}
			}

			const baseEntry = existingEntry || sourceEntry;
			const entry = normalizeAiResponseWithCreateId(
				{
					...(baseEntry || {}),
					...sanitizedPayload,
					id: baseEntry?.id || requestedId || createId(),
					createdAt: baseEntry?.createdAt || new Date().toISOString(),
				},
				createId,
			);
			if (!entry) {
				throw new Error("AI response text is required.");
			}

			if (targetSlug) {
				const targetScope = scopeKeyForSlug(targetSlug);
				const serialized = JSON.stringify(entry);
				const position =
					existingPosition !== null
						? existingPosition
						: (
								(
									db.get<{ min_pos: number | null }>(
										`SELECT MIN(position) AS min_pos FROM ai_responses WHERE scope = ?`,
										targetScope,
									)?.min_pos ?? 1
								) - 1
							);
				db.run(
					`INSERT OR REPLACE INTO ai_responses (id, scope, position, status, created_at, data_json)
					VALUES (?, ?, ?, ?, ?, ?)`,
					String(entry.id),
					targetScope,
					position,
					String(entry.status || "completed"),
					String(entry.createdAt || ""),
					serialized,
				);
				if (sourceScopeToDelete) {
					db.run(
						`DELETE FROM ai_responses WHERE scope = ? AND id = ?`,
						sourceScopeToDelete,
						String(entry.id),
					);
				}
			}

			return entry;
		});
	}

	async function updateAiResponse(
		campaignSlugValue: string,
		id: string | number,
		patch: AiRecord = {},
	): Promise<AiRecord | null> {
		const slug = normalizeCampaignSlug(campaignSlugValue);
		if (!slug) return null;
		const scope = scopeKeyForSlug(slug);
		const createId = getCreateId();
		const db = getDb();
		await db.waitForIdle();

		return db.transaction(() => {
			const row = db.get<{ data_json: string }>(
				`SELECT data_json FROM ai_responses WHERE scope = ? AND id = ?`,
				scope,
				String(id),
			);
			if (!row) return null;
			let entry: AiRecord;
			try {
				entry = JSON.parse(row.data_json) as AiRecord;
			} catch {
				return null;
			}
			const updatedEntry = normalizeAiResponseWithCreateId(
				{
					...entry,
					...patch,
					id: entry.id,
					createdAt: entry.createdAt,
				},
				createId,
			);
			if (!updatedEntry) return null;
			db.run(
				`UPDATE ai_responses SET status = ?, created_at = ?, data_json = ? WHERE scope = ? AND id = ?`,
				String(updatedEntry.status || "completed"),
				String(updatedEntry.createdAt || ""),
				JSON.stringify(updatedEntry),
				scope,
				String(entry.id),
			);
			return updatedEntry;
		});
	}

	async function clearAiResponses(campaignSlugValue: string): Promise<AiRecord[]> {
		await writeAiResponses(campaignSlugValue, []);
		return [];
	}

	return {
		normalizeSavedAiResponses,
		readAiResponses,
		getAiResponsesStorageStats,
		writeAiResponses,
		addAiResponse,
		getAiResponse,
		updateAiResponse,
		deleteAiResponse,
		clearAiResponses,
	};
}

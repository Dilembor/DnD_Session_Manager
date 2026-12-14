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
	} else if (kind === "custom-monster") {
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

export function createAiResponsesStorage(deps: {
	getDb: () => SqliteDatabase;
	getCreateId: () => () => string;
}) {
	const { getDb, getCreateId } = deps;

	function normalizeSavedAiResponses(saved: unknown): AiRecord[] {
		const createId = getCreateId();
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
		const responses = await readAiResponses(campaignSlugValue);
		return responses.find((entry) => entry.id === String(id)) || null;
	}

	async function deleteAiResponse(
		campaignSlugValue: string,
		id: string | number,
	): Promise<AiRecord[]> {
		const responses = await readAiResponses(campaignSlugValue);
		const next = responses.filter((entry) => entry.id !== String(id));
		await writeAiResponses(campaignSlugValue, next);
		return next;
	}

	async function addAiResponse(payload: unknown): Promise<AiRecord> {
		const createId = getCreateId();
		const payloadPath = isObjectLike(payload) && isObjectLike(payload.path) ? payload.path : null;
		const campaignSlugValue = String(payloadPath?.campaign || "");
		const requestedId = getRequestedAiResponseId(payload);
		const sanitizedPayload = stripInternalRetryResponseId(payload);
		const responses = await readAiResponses(campaignSlugValue);
		const existingEntry = requestedId
			? responses.find((item) => item.id === requestedId) || null
			: null;
		let sourceEntry: AiRecord | null = null;
		if (!existingEntry && requestedId) {
			const retryPayload =
				isObjectLike(payload) && isObjectLike(payload.retryPayload)
					? payload.retryPayload
					: null;
			const retryPath = retryPayload && isObjectLike(retryPayload.path) ? retryPayload.path : null;
			const sourceCampaign = normalizeCampaignSlug(retryPath?.campaign);
			if (sourceCampaign && sourceCampaign !== normalizeCampaignSlug(campaignSlugValue)) {
				sourceEntry = await getAiResponse(sourceCampaign, requestedId);
				if (sourceEntry) {
					await deleteAiResponse(sourceCampaign, requestedId);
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
		const remaining = existingEntry
			? responses.filter((item) => item.id !== entry.id)
			: responses;
		await writeAiResponses(campaignSlugValue, [entry, ...remaining]);
		return entry;
	}

	async function updateAiResponse(
		campaignSlugValue: string,
		id: string | number,
		patch: AiRecord = {},
	): Promise<AiRecord | null> {
		const createId = getCreateId();
		const responses = await readAiResponses(campaignSlugValue);
		let updatedEntry: AiRecord | null = null;
		const next = responses.map((entry) => {
			if (entry.id !== String(id)) return entry;
			updatedEntry = normalizeAiResponseWithCreateId(
				{
					...entry,
					...patch,
					id: entry.id,
					createdAt: entry.createdAt,
				},
				createId,
			);
			return updatedEntry || entry;
		});
		if (!updatedEntry) return null;
		await writeAiResponses(campaignSlugValue, next);
		return updatedEntry;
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

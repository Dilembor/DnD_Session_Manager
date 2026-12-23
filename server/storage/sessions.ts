import path from "node:path";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import { deleteFtsResource, upsertSessionFts } from "../db/searchIndex.ts";
import {
	createEnoentError,
	sanitizeName,
	sessionFileName,
	stripUpdatedAtFields,
	todayString,
} from "./paths.ts";

export interface SessionSummary {
	id: unknown;
	name: string;
	fileName: string;
	createdAt: unknown;
	order: number;
}

export function createSessionsStorage(deps: {
	getDb: () => SqliteDatabase;
	getCreateId: () => () => string;
}) {
	const { getDb, getCreateId } = deps;

	async function sessionExists(slug: string, fileName: string): Promise<boolean> {
		const row = getDb().get<{ ok: number }>(
			`SELECT 1 AS ok FROM sessions WHERE campaign_slug = ? AND file_name = ?`,
			path.basename(String(slug || "")),
			path.basename(String(fileName || "")),
		);
		return Boolean(row);
	}

	async function readSession(slug: string, fileName: string): Promise<Record<string, unknown>> {
		const safeSlug = path.basename(String(slug || ""));
		const safeFile = path.basename(String(fileName || ""));
		const row = getDb().get<{ data_json: string }>(
			`SELECT data_json FROM sessions WHERE campaign_slug = ? AND file_name = ?`,
			safeSlug,
			safeFile,
		);
		if (!row) {
			throw createEnoentError(`Session "${safeFile}" was not found in campaign "${safeSlug}".`);
		}
		return stripUpdatedAtFields(JSON.parse(row.data_json) as Record<string, unknown>);
	}

	async function writeSession(
		slug: string,
		fileName: string,
		session: Record<string, unknown>,
	): Promise<Record<string, unknown>> {
		const safeSlug = path.basename(String(slug || ""));
		const safeFile = path.basename(String(fileName || ""));
		const cleaned = stripUpdatedAtFields(session);
		const serialized = JSON.stringify(cleaned);
		const parsed = JSON.parse(serialized) as Record<string, unknown>;
		const id = parsed.id == null ? getCreateId()() : String(parsed.id);
		const name = String(parsed.name || safeFile);
		const sortOrder = Number.isFinite(Number(parsed.order)) ? Number(parsed.order) : 0;
		const createdAt = parsed.createdAt == null ? null : String(parsed.createdAt);

		const db = getDb();
		await db.waitForIdle();
		db.transaction(() => {
			db.run(
				`INSERT OR REPLACE INTO sessions (campaign_slug, file_name, id, name, sort_order, created_at, data_json)
				VALUES (?, ?, ?, ?, ?, ?, ?)`,
				safeSlug,
				safeFile,
				id,
				name,
				sortOrder,
				createdAt,
				serialized,
			);
			upsertSessionFts(db, safeSlug, safeFile, parsed);
		});
		return parsed;
	}

	async function deleteSession(slug: string, fileName: string): Promise<void> {
		const safeSlug = path.basename(String(slug || ""));
		const safeFile = path.basename(String(fileName || ""));
		const db = getDb();
		await db.waitForIdle();
		db.transaction(() => {
			db.run(
				`DELETE FROM sessions WHERE campaign_slug = ? AND file_name = ?`,
				safeSlug,
				safeFile,
			);
			deleteFtsResource(db, safeSlug, "session", safeFile);
		});
	}

	async function renameSession(
		slug: string,
		oldFileName: string,
		newFileName: string,
	): Promise<void> {
		const safeSlug = path.basename(String(slug || ""));
		const safeOld = path.basename(String(oldFileName || ""));
		const safeNew = path.basename(String(newFileName || ""));
		if (safeOld === safeNew) return;

		const db = getDb();
		await db.waitForIdle();
		db.transaction(() => {
			const row = db.get<{ data_json: string }>(
				`SELECT data_json FROM sessions WHERE campaign_slug = ? AND file_name = ?`,
				safeSlug,
				safeOld,
			);
			if (!row) {
				throw createEnoentError(`Session "${safeOld}" was not found.`);
			}
			db.run(
				`UPDATE sessions SET file_name = ? WHERE campaign_slug = ? AND file_name = ?`,
				safeNew,
				safeSlug,
				safeOld,
			);
			deleteFtsResource(db, safeSlug, "session", safeOld);
			upsertSessionFts(
				db,
				safeSlug,
				safeNew,
				JSON.parse(row.data_json) as Record<string, unknown>,
			);
		});
	}

	async function listSessions(slug: string): Promise<SessionSummary[]> {
		const safeSlug = path.basename(String(slug || ""));
		const result = getDb().all<{
			file_name: string; name: string; sort_order: number; created_at: string | null; id_json: string;
		}>(
			`SELECT file_name, name, sort_order, created_at, data_json -> 'id' AS id_json
			 FROM sessions WHERE campaign_slug = ? ORDER BY file_name ASC`,
			safeSlug,
		).map((row) => ({
			id: row.id_json == null ? undefined : JSON.parse(row.id_json),
			name: row.name,
			fileName: row.file_name,
			createdAt: row.created_at ?? undefined,
			order: row.sort_order,
		}));
		return result.sort(
			(a, b) =>
				(a.order || 0) - (b.order || 0) || a.name.localeCompare(b.name),
		);
	}

	function readSessionBundle(slug: string) {
		return getDb().all<{ file_name: string; data_json: string }>(
			"SELECT file_name, data_json FROM sessions WHERE campaign_slug = ? ORDER BY file_name ASC",
			path.basename(String(slug || "")),
		).map((row) => ({
			fileName: row.file_name,
			content: stripUpdatedAtFields(JSON.parse(row.data_json) as Record<string, unknown>),
		})).sort((a, b) =>
			(Number(a.content.order) || 0) - (Number(b.content.order) || 0) ||
			String(a.content.name || "").localeCompare(String(b.content.name || "")),
		);
	}

	async function ensureUniqueSessionFile(
		slug: string,
		desiredName: string,
		ignoreFileName: string | null = null,
	): Promise<string> {
		const stripped = String(desiredName || "").replace(/\.json$/i, "");
		const parsed = path.parse(sessionFileName(stripped));
		let fileName = `${parsed.name}${parsed.ext || ".json"}`;
		let counter = 2;
		while (true) {
			const taken = await sessionExists(slug, fileName);
			if (!taken || fileName === ignoreFileName) return fileName;
			fileName = `${parsed.name}-${counter}.json`;
			counter += 1;
		}
	}

	function makeDefaultSessionData(name: unknown): Record<string, unknown> {
		return {
			id: getCreateId()(),
			name: sanitizeName(name) || todayString(),
			order: 0,
			createdAt: new Date().toISOString(),
			data: {},
		};
	}

	return {
		sessionExists,
		readSession,
		writeSession,
		deleteSession,
		renameSession,
		listSessions,
		readSessionBundle,
		ensureUniqueSessionFile,
		makeDefaultSessionData,
	};
}

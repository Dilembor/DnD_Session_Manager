import fs from "node:fs/promises";
import path from "node:path";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import { deleteCampaignFts, reindexCampaignFts, upsertCampaignFts } from "../db/searchIndex.ts";
import {
	createEnoentError,
	ensureDir,
	exists as pathExists,
	renameWithRetry,
	stripUpdatedAtFields,
	type StoragePaths,
} from "./paths.ts";
import type { SessionSummary } from "./sessions.ts";

type CampaignRecord = Record<string, unknown>;

export function replaceImageSlugReferences<T>(
	value: T,
	oldSlug: string,
	newSlug: string,
): T {
	if (!value || !oldSlug || !newSlug || oldSlug === newSlug) return value;
	const oldSegment = `/api/images/${encodeURIComponent(oldSlug)}/`;
	const newSegment = `/api/images/${encodeURIComponent(newSlug)}/`;
	const serialized = JSON.stringify(value);
	if (!serialized.includes(oldSegment)) return value;
	return JSON.parse(serialized.split(oldSegment).join(newSegment)) as T;
}

async function campaignImageDirectoryHasFiles(directory: string): Promise<boolean> {
	const entries = await fs.readdir(directory, { withFileTypes: true });
	for (const entry of entries) {
		const fullPath = path.join(directory, entry.name);
		if (entry.isFile()) return true;
		if (entry.isDirectory() && (await campaignImageDirectoryHasFiles(fullPath))) {
			return true;
		}
	}
	return false;
}

export function createCampaignsStorage(deps: {
	getDb: () => SqliteDatabase;
	paths: StoragePaths;
	getCreateId: () => () => string;
	listSessions: (slug: string) => Promise<SessionSummary[]>;
	moveCampaignImagesToGeneral: (slug: string) => Promise<unknown[]>;
}) {
	const { getDb, paths, getCreateId, listSessions, moveCampaignImagesToGeneral } = deps;

	async function campaignExists(slug: string): Promise<boolean> {
		const safeSlug = path.basename(String(slug || ""));
		if (!safeSlug) return false;
		const row = getDb().get<{ ok: number }>(
			`SELECT 1 AS ok FROM campaigns WHERE slug = ?`,
			safeSlug,
		);
		return Boolean(row);
	}

	async function listCampaignSlugs(): Promise<string[]> {
		const rows = getDb().all<{ slug: string }>(`SELECT slug FROM campaigns ORDER BY slug ASC`);
		return rows.map((row) => row.slug);
	}

	async function listExportableCampaignSlugs(): Promise<string[]> {
		return listCampaignSlugs();
	}

	async function readCampaign(slug: string): Promise<CampaignRecord> {
		const safeSlug = path.basename(String(slug || ""));
		const row = getDb().get<{ data_json: string }>(
			`SELECT data_json FROM campaigns WHERE slug = ?`,
			safeSlug,
		);
		if (!row) {
			throw createEnoentError(`Campaign "${safeSlug}" was not found.`);
		}
		return stripUpdatedAtFields(JSON.parse(row.data_json) as CampaignRecord);
	}

	async function writeCampaign(slug: string, campaign: CampaignRecord): Promise<CampaignRecord> {
		const safeSlug = path.basename(String(slug || ""));
		const cleaned = stripUpdatedAtFields(campaign);
		const serialized = JSON.stringify(cleaned);
		const parsed = JSON.parse(serialized) as CampaignRecord;
		const id = parsed.id == null ? getCreateId()() : String(parsed.id);
		const name = String(parsed.name || safeSlug);
		const sortOrder = Number.isFinite(Number(parsed.order)) ? Number(parsed.order) : 0;
		const completed = parsed.completed ? 1 : 0;
		const completedAt = parsed.completedAt == null ? null : String(parsed.completedAt);
		const createdAt = parsed.createdAt == null ? null : String(parsed.createdAt);

		const db = getDb();
		db.transaction(() => {
			db.run(
				`INSERT INTO campaigns (slug, id, name, sort_order, completed, completed_at, created_at, data_json)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(slug) DO UPDATE SET
					id = excluded.id,
					name = excluded.name,
					sort_order = excluded.sort_order,
					completed = excluded.completed,
					completed_at = excluded.completed_at,
					created_at = excluded.created_at,
					data_json = excluded.data_json`,
				safeSlug,
				id,
				name,
				sortOrder,
				completed,
				completedAt,
				createdAt,
				serialized,
			);
			upsertCampaignFts(db, safeSlug, parsed);
		});
		return parsed;
	}

	async function listCampaignsDetailed(): Promise<CampaignRecord[]> {
		const slugs = await listCampaignSlugs();
		const campaignPromises = slugs.map(async (slug) => {
			try {
				const meta = await readCampaign(slug);
				const sessions = await listSessions(slug);
				return { ...meta, slug, sessionCount: sessions.length };
			} catch {
				return null;
			}
		});
		const result = (await Promise.all(campaignPromises)).filter(
			(item): item is CampaignRecord & { slug: string; sessionCount: number } => Boolean(item),
		);
		return result.sort(
			(a, b) =>
				(Number(a.order) || 0) - (Number(b.order) || 0) ||
				String(a.name || "").localeCompare(String(b.name || "")),
		);
	}

	async function findCampaignSlugById(campaignId: unknown): Promise<string | null> {
		if (!campaignId) return null;
		const row = getDb().get<{ slug: string }>(
			`SELECT slug FROM campaigns WHERE id = ? LIMIT 1`,
			String(campaignId),
		);
		return row ? row.slug : null;
	}

	async function ensureUniqueCampaignSlug(
		baseSlug: string,
		ignoreSlug: string | null = null,
	): Promise<string> {
		let slug = baseSlug;
		let counter = 2;
		while (true) {
			const imagesDir = path.join(paths.IMAGES_DIR, path.basename(slug));
			const taken = (await campaignExists(slug)) || (await pathExists(imagesDir));
			if (!taken || slug === ignoreSlug) return slug;
			slug = `${baseSlug}-${counter}`;
			counter += 1;
		}
	}

	async function campaignHasImages(slug: string): Promise<boolean> {
		const safeSlug = path.basename(String(slug || ""));
		if (!safeSlug) return false;
		const root = path.join(paths.IMAGES_DIR, safeSlug);
		if (!(await pathExists(root))) return false;
		return campaignImageDirectoryHasFiles(root);
	}

	async function deleteCampaignData(
		slug: string,
		options: { moveImagesToGeneral?: boolean } = {},
	): Promise<void> {
		if (!slug) return;
		const safeSlug = path.basename(String(slug));
		if (options.moveImagesToGeneral) {
			await moveCampaignImagesToGeneral(safeSlug);
		}
		const scope = `campaign:${safeSlug}`;
		const pendingScope = `campaign-${safeSlug}`;
		const db = getDb();
		db.transaction(() => {
			db.run(`DELETE FROM campaigns WHERE slug = ?`, safeSlug);
			db.run(`DELETE FROM ai_responses WHERE scope = ?`, scope);
			db.run(`DELETE FROM ai_chats WHERE scope = ?`, scope);
			db.run(`DELETE FROM ai_chats_meta WHERE scope = ?`, scope);
			db.run(`DELETE FROM ai_plan_journals WHERE campaign = ?`, safeSlug);
			db.run(`DELETE FROM history_journals WHERE scope = ?`, scope);
			db.run(`DELETE FROM history_pending WHERE scope = ? OR scope = ?`, scope, pendingScope);
			deleteCampaignFts(db, safeSlug);
		});
		if (!options.moveImagesToGeneral) {
			await fs.rm(path.join(paths.IMAGES_DIR, safeSlug), {
				recursive: true,
				force: true,
			});
		}
	}

	async function renameCampaignData(oldSlug: string, newSlug: string): Promise<void> {
		if (!oldSlug || !newSlug || oldSlug === newSlug) return;
		if (typeof oldSlug !== "string" || typeof newSlug !== "string") {
			throw new TypeError("Campaign slug must be a string.");
		}
		const safeOld = path.basename(oldSlug);
		const safeNew = path.basename(newSlug);
		if (!safeOld || !safeNew || safeOld === safeNew) return;

		const db = getDb();
		const existingBeforeRename = db.get<{ ok: number }>(
			`SELECT 1 AS ok FROM campaigns WHERE slug = ?`,
			safeOld,
		);
		if (!existingBeforeRename) {
			throw createEnoentError(`Campaign "${safeOld}" was not found.`);
		}
		const targetExists = db.get<{ ok: number }>(
			`SELECT 1 AS ok FROM campaigns WHERE slug = ?`,
			safeNew,
		);
		if (targetExists) {
			throw new Error("Campaign already exists.");
		}

		const oldImagesDir = path.join(paths.IMAGES_DIR, safeOld);
		const newImagesDir = path.join(paths.IMAGES_DIR, safeNew);
		let renamedImages = false;
		if (await pathExists(oldImagesDir)) {
			if (await pathExists(newImagesDir)) {
				throw new Error("Campaign images folder already exists.");
			}
			await renameWithRetry(oldImagesDir, newImagesDir);
			renamedImages = true;
		}

		const oldScope = `campaign:${safeOld}`;
		const newScope = `campaign:${safeNew}`;
		try {
			db.transaction(() => {
				const existing = db.get<{ data_json: string }>(
					`SELECT data_json FROM campaigns WHERE slug = ?`,
					safeOld,
				);
				if (!existing) {
					throw createEnoentError(`Campaign "${safeOld}" was not found.`);
				}

				// Update campaign slug (FK ON UPDATE CASCADE updates campaign_entities and sessions automatically)
				db.run(`UPDATE campaigns SET slug = ? WHERE slug = ?`, safeNew, safeOld);

				const updatedMeta = replaceImageSlugReferences(
					{ ...(JSON.parse(existing.data_json) as CampaignRecord), slug: safeNew },
					safeOld,
					safeNew,
				);
				db.run(
					`UPDATE campaigns SET data_json = ? WHERE slug = ?`,
					JSON.stringify(updatedMeta),
					safeNew,
				);

				// Update scope & campaign keys in AI & history tables
				db.run(`UPDATE ai_responses SET scope = ? WHERE scope = ?`, newScope, oldScope);
				db.run(`UPDATE ai_chats SET scope = ? WHERE scope = ?`, newScope, oldScope);
				db.run(`UPDATE ai_chats_meta SET scope = ? WHERE scope = ?`, newScope, oldScope);
				db.run(`UPDATE ai_plan_journals SET campaign = ? WHERE campaign = ?`, safeNew, safeOld);
				db.run(`UPDATE history_journals SET scope = ? WHERE scope = ?`, newScope, oldScope);
				db.run(
					`UPDATE history_pending SET scope = ? WHERE scope = ? OR scope = ?`,
					newScope,
					oldScope,
					`campaign-${safeOld}`,
				);

				// Rewrite image URL references across all campaigns, entities, sessions, AI responses, and AI chats
				for (const campRow of db.all<{ slug: string; data_json: string }>(
					`SELECT slug, data_json FROM campaigns`,
				)) {
					const parsed = JSON.parse(campRow.data_json) as CampaignRecord;
					const next = replaceImageSlugReferences(parsed, safeOld, safeNew);
					if (next !== parsed) {
						db.run(
							`UPDATE campaigns SET data_json = ? WHERE slug = ?`,
							JSON.stringify(next),
							campRow.slug,
						);
					}
				}
				for (const entRow of db.all<{
					campaign_slug: string;
					type: string;
					slug: string;
					data_json: string;
				}>(`SELECT campaign_slug, type, slug, data_json FROM campaign_entities`)) {
					const parsed = JSON.parse(entRow.data_json) as CampaignRecord;
					const next = replaceImageSlugReferences(parsed, safeOld, safeNew);
					if (next !== parsed) {
						db.run(
							`UPDATE campaign_entities SET data_json = ? WHERE campaign_slug = ? AND type = ? AND slug = ?`,
							JSON.stringify(next),
							entRow.campaign_slug,
							entRow.type,
							entRow.slug,
						);
					}
				}
				for (const sessRow of db.all<{
					campaign_slug: string;
					file_name: string;
					data_json: string;
				}>(`SELECT campaign_slug, file_name, data_json FROM sessions`)) {
					const parsed = JSON.parse(sessRow.data_json) as CampaignRecord;
					const next = replaceImageSlugReferences(parsed, safeOld, safeNew);
					if (next !== parsed) {
						db.run(
							`UPDATE sessions SET data_json = ? WHERE campaign_slug = ? AND file_name = ?`,
							JSON.stringify(next),
							sessRow.campaign_slug,
							sessRow.file_name,
						);
					}
				}
				for (const aiRow of db.all<{ scope: string; id: string; data_json: string }>(
					`SELECT scope, id, data_json FROM ai_responses`,
				)) {
					const parsed = JSON.parse(aiRow.data_json) as CampaignRecord;
					const next = replaceImageSlugReferences(parsed, safeOld, safeNew);
					if (next !== parsed) {
						db.run(
							`UPDATE ai_responses SET data_json = ? WHERE scope = ? AND id = ?`,
							JSON.stringify(next),
							aiRow.scope,
							aiRow.id,
						);
					}
				}
				for (const chatRow of db.all<{ scope: string; id: string; data_json: string }>(
					`SELECT scope, id, data_json FROM ai_chats`,
				)) {
					const parsed = JSON.parse(chatRow.data_json) as CampaignRecord;
					const next = replaceImageSlugReferences(parsed, safeOld, safeNew);
					if (next !== parsed) {
						db.run(
							`UPDATE ai_chats SET data_json = ? WHERE scope = ? AND id = ?`,
							JSON.stringify(next),
							chatRow.scope,
							chatRow.id,
						);
					}
				}

				deleteCampaignFts(db, safeOld);
				reindexCampaignFts(db, safeNew);
			});
		} catch (error) {
			if (renamedImages) {
				await renameWithRetry(newImagesDir, oldImagesDir).catch(() => {});
			}
			throw error;
		}
	}

	async function clearAllCampaignData(): Promise<void> {
		const db = getDb();
		db.transaction(() => {
			db.run(`DELETE FROM campaigns`);
			db.run(`DELETE FROM ai_responses WHERE scope LIKE 'campaign:%'`);
			db.run(`DELETE FROM ai_chats WHERE scope LIKE 'campaign:%'`);
			db.run(`DELETE FROM ai_chats_meta WHERE scope LIKE 'campaign:%'`);
			db.run(`DELETE FROM ai_plan_journals WHERE campaign != ?`, "bestiary");
			db.run(`DELETE FROM history_journals WHERE scope LIKE 'campaign:%'`);
			db.run(`DELETE FROM history_pending WHERE scope LIKE 'campaign:%' OR scope LIKE 'campaign-%'`);
			db.run(`DELETE FROM search_fts`);
		});
		await fs.rm(paths.IMAGES_DIR, { recursive: true, force: true });
		await ensureDir(paths.IMAGES_DIR);
	}

	return {
		campaignExists,
		listCampaignSlugs,
		listExportableCampaignSlugs,
		readCampaign,
		writeCampaign,
		listCampaignsDetailed,
		findCampaignSlugById,
		ensureUniqueCampaignSlug,
		campaignHasImages,
		deleteCampaignData,
		renameCampaignData,
		clearAllCampaignData,
		replaceImageSlugReferences,
	};
}

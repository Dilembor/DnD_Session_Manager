import fs from "node:fs/promises";
import path from "node:path";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import { deleteCampaignFts, reindexCampaignFts, upsertCampaignFts } from "../db/searchIndex.ts";
import {
	createEnoentError,
	ensureDir,
	exists as pathExists,
	renameWithRetry,
	RESERVED_CAMPAIGN_SLUGS,
	stripUpdatedAtFields,
	type StoragePaths,
} from "./paths.ts";
import type { SessionSummary } from "./sessions.ts";

type CampaignRecord = Record<string, unknown>;

function rewriteCampaignSlugInHistoryValue<T>(
	value: T,
	oldSlug: string,
	newSlug: string,
): T {
	if (!value || !oldSlug || !newSlug || oldSlug === newSlug) return value;
	if (Array.isArray(value)) {
		return value.map((item) =>
			rewriteCampaignSlugInHistoryValue(item, oldSlug, newSlug),
		) as T;
	}
	if (typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value as Record<string, unknown>).map(([key, entryValue]) => {
			if (key === "campaignSlug" && entryValue === oldSlug) {
				return [key, newSlug];
			}
			return [key, rewriteCampaignSlugInHistoryValue(entryValue, oldSlug, newSlug)];
		}),
	) as T;
}

function rewriteRenamedResourceId(
	resource: Record<string, unknown>,
	oldSlug: string,
	newSlug: string,
): Record<string, unknown> {
	const next: Record<string, unknown> = { ...resource };
	if (next.campaign === oldSlug) {
		next.campaign = newSlug;
	}
	if (next.kind === "campaign") {
		if (next.id === `campaign:${oldSlug}`) {
			next.id = `campaign:${newSlug}`;
		}
		for (const side of ["before", "after"] as const) {
			const val = next[side];
			if (val && typeof val === "object" && !Array.isArray(val)) {
				const rec = val as Record<string, unknown>;
				if (rec.slug === oldSlug) {
					next[side] = { ...rec, slug: newSlug };
				}
			}
		}
	} else if (next.kind === "session" && typeof next.id === "string") {
		const prefix = `session:${oldSlug}:`;
		if (next.id.startsWith(prefix)) {
			next.id = `session:${newSlug}:${next.id.slice(prefix.length)}`;
		}
	} else if (next.kind === "entity" && typeof next.id === "string") {
		const prefix = `entity:${oldSlug}:`;
		if (next.id.startsWith(prefix)) {
			next.id = `entity:${newSlug}:${next.id.slice(prefix.length)}`;
		}
	}
	return next;
}

function rewriteRenamedAiResponseRecord(
	parsed: CampaignRecord,
	oldSlug: string,
	newSlug: string,
): CampaignRecord {
	const withImages = replaceImageSlugReferences(parsed, oldSlug, newSlug);
	const next = { ...withImages };
	if (
		next.path &&
		typeof next.path === "object" &&
		!Array.isArray(next.path) &&
		(next.path as Record<string, unknown>).campaign === oldSlug
	) {
		next.path = {
			...(next.path as Record<string, unknown>),
			campaign: newSlug,
		};
	}
	if (next.retryPayload && typeof next.retryPayload === "object" && !Array.isArray(next.retryPayload)) {
		const retry = next.retryPayload as Record<string, unknown>;
		if (
			retry.path &&
			typeof retry.path === "object" &&
			!Array.isArray(retry.path) &&
			(retry.path as Record<string, unknown>).campaign === oldSlug
		) {
			next.retryPayload = {
				...retry,
				path: {
					...(retry.path as Record<string, unknown>),
					campaign: newSlug,
				},
			};
		}
	}
	if (next.changes && typeof next.changes === "object" && !Array.isArray(next.changes)) {
		const changes = next.changes as Record<string, unknown>;
		if (Array.isArray(changes.resources)) {
			next.changes = {
				...changes,
				resources: changes.resources.map((item) =>
					item && typeof item === "object" && !Array.isArray(item)
						? rewriteRenamedResourceId(item as Record<string, unknown>, oldSlug, newSlug)
						: item,
				),
			};
		}
	}
	return next;
}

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

function escapeRegexChars(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function replaceImageSlugMapReferences<T>(
	value: T,
	slugMap: ReadonlyMap<string, string>,
): T {
	if (!value || !slugMap || slugMap.size === 0) return value;
	const replacements = new Map<string, string>();
	for (const [oldSlug, newSlug] of slugMap.entries()) {
		if (!oldSlug || !newSlug || oldSlug === newSlug) continue;
		const newSegment = `/api/images/${encodeURIComponent(newSlug)}/`;
		replacements.set(`/api/images/${encodeURIComponent(oldSlug)}/`, newSegment);
		replacements.set(`/api/images/${oldSlug}/`, newSegment);
	}
	if (replacements.size === 0) return value;
	const serialized = JSON.stringify(value);
	const pattern = Array.from(replacements.keys())
		.sort((a, b) => b.length - a.length)
		.map(escapeRegexChars)
		.join("|");
	if (!pattern) return value;
	const regex = new RegExp(pattern, "g");
	const replaced = serialized.replace(regex, (match) => replacements.get(match) ?? match);
	if (replaced === serialized) return value;
	return JSON.parse(replaced) as T;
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
	listSessions?: (slug: string) => Promise<SessionSummary[]>;
	moveCampaignImagesToGeneral: (slug: string) => Promise<unknown[]>;
}) {
	const { getDb, paths, getCreateId, moveCampaignImagesToGeneral } = deps;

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
		await db.waitForIdle();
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
		const rows = getDb().all<{
			slug: string;
			data_json: string;
			session_count: number;
		}>(
			`SELECT c.slug, c.data_json, COUNT(s.file_name) AS session_count
			FROM campaigns c
			LEFT JOIN sessions s ON s.campaign_slug = c.slug
			GROUP BY c.slug`,
		);
		const result: Array<CampaignRecord & { slug: string; sessionCount: number }> = [];
		for (const row of rows) {
			try {
				const meta = stripUpdatedAtFields(JSON.parse(row.data_json) as CampaignRecord);
				result.push({
					...meta,
					slug: row.slug,
					sessionCount: Number(row.session_count) || 0,
				});
			} catch {
				// Ignore malformed row.
			}
		}
		return result.sort(
			(a, b) =>
				(Number(a.order) || 0) - (Number(b.order) || 0) ||
				String(a.name || "").localeCompare(String(b.name || "")),
		);
	}

	async function findCampaignSlugsById(campaignId: unknown): Promise<string[]> {
		if (
			campaignId === undefined ||
			campaignId === null ||
			String(campaignId).trim() === ""
		) {
			return [];
		}
		const rows = getDb().all<{ slug: string }>(
			`SELECT slug FROM campaigns WHERE id = ? ORDER BY slug ASC`,
			String(campaignId),
		);
		return rows.map((row) => row.slug);
	}

	async function findCampaignSlugById(campaignId: unknown): Promise<string | null> {
		const slugs = await findCampaignSlugsById(campaignId);
		return slugs.length > 0 ? slugs[0] : null;
	}

	async function ensureUniqueCampaignSlug(
		baseSlug: string,
		ignoreSlug: string | null = null,
	): Promise<string> {
		let slug = baseSlug;
		let counter = 2;
		while (true) {
			const imagesDir = path.join(paths.IMAGES_DIR, path.basename(slug));
			const reserved = RESERVED_CAMPAIGN_SLUGS.has(slug.toLowerCase()) && slug !== ignoreSlug;
			const taken = reserved || (await campaignExists(slug)) || (await pathExists(imagesDir));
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
		await db.waitForIdle();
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
		if (!options.moveImagesToGeneral && safeSlug.toLowerCase() !== "general") {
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
		await db.waitForIdle();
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

				// Migrate per-campaign prompt maps in settings
				const settingsRow = db.get<{ value_json: string }>(
					`SELECT value_json FROM settings WHERE key = ?`,
					"app",
				);
				if (settingsRow) {
					const settingsObj = JSON.parse(settingsRow.value_json) as CampaignRecord;
					let settingsChanged = false;
					for (const mapKey of ["campaignAiBasePrompts", "campaignImagePromptBasePrompts"] as const) {
						const promptMap = settingsObj[mapKey];
						if (promptMap && typeof promptMap === "object" && !Array.isArray(promptMap)) {
							const nextMap = { ...(promptMap as Record<string, unknown>) };
							if (Object.prototype.hasOwnProperty.call(nextMap, safeOld)) {
								nextMap[safeNew] = nextMap[safeOld];
								delete nextMap[safeOld];
								settingsObj[mapKey] = nextMap;
								settingsChanged = true;
							}
						}
					}
					if (settingsChanged) {
						db.run(
							`UPDATE settings SET value_json = ? WHERE key = ?`,
							JSON.stringify(settingsObj),
							"app",
						);
					}
				}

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

				// Update campaignSlug pointers inside migrated campaign history & pending journals
				const renamedJournalRow = db.get<{ data_json: string }>(
					`SELECT data_json FROM history_journals WHERE scope = ?`,
					newScope,
				);
				if (renamedJournalRow) {
					const parsedJournal = JSON.parse(renamedJournalRow.data_json) as CampaignRecord;
					const rewrittenJournal = rewriteCampaignSlugInHistoryValue(
						parsedJournal,
						safeOld,
						safeNew,
					);
					const serializedJournal = JSON.stringify(rewrittenJournal);
					if (serializedJournal !== renamedJournalRow.data_json) {
						db.run(
							`UPDATE history_journals SET data_json = ? WHERE scope = ?`,
							serializedJournal,
							newScope,
						);
					}
				}
				for (const pendingRow of db.all<{
					scope: string;
					transaction_id: string;
					key: string;
					data_json: string;
				}>(`SELECT scope, transaction_id, key, data_json FROM history_pending WHERE scope = ?`, newScope)) {
					const parsedPending = JSON.parse(pendingRow.data_json);
					const rewrittenPending = rewriteCampaignSlugInHistoryValue(
						parsedPending,
						safeOld,
						safeNew,
					);
					const serializedPending = JSON.stringify(rewrittenPending);
					if (serializedPending !== pendingRow.data_json) {
						db.run(
							`UPDATE history_pending SET data_json = ? WHERE scope = ? AND transaction_id = ? AND key = ?`,
							serializedPending,
							pendingRow.scope,
							pendingRow.transaction_id,
							pendingRow.key,
						);
					}
				}

				// Update campaign slug metadata inside AI plan journals
				for (const planRow of db.all<{ id: string; data_json: string }>(
					`SELECT id, data_json FROM ai_plan_journals WHERE campaign = ?`,
					safeNew,
				)) {
					const parsedPlan = JSON.parse(planRow.data_json) as CampaignRecord;
					const nextPlan: CampaignRecord = {
						...replaceImageSlugReferences(parsedPlan, safeOld, safeNew),
						campaign: safeNew,
						...(Array.isArray(parsedPlan.resources)
							? {
									resources: parsedPlan.resources.map((item) =>
										item && typeof item === "object" && !Array.isArray(item)
											? rewriteRenamedResourceId(
													replaceImageSlugReferences(
														item as Record<string, unknown>,
														safeOld,
														safeNew,
													),
													safeOld,
													safeNew,
												)
											: item,
									),
								}
							: {}),
					};
					db.run(
						`UPDATE ai_plan_journals SET data_json = ? WHERE id = ?`,
						JSON.stringify(nextPlan),
						planRow.id,
					);
				}

				// Rewrite image URL references across all campaigns, entities, sessions, AI responses, AI chats, and custom monsters
				const touchedCampaigns = new Set<string>([safeNew]);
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
						touchedCampaigns.add(campRow.slug);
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
						touchedCampaigns.add(entRow.campaign_slug);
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
						touchedCampaigns.add(sessRow.campaign_slug);
					}
				}
				for (const monsterRow of db.all<{ id: string; data_json: string }>(
					`SELECT id, data_json FROM custom_monsters`,
				)) {
					const parsed = JSON.parse(monsterRow.data_json) as CampaignRecord;
					const next = replaceImageSlugReferences(parsed, safeOld, safeNew);
					if (next !== parsed) {
						db.run(
							`UPDATE custom_monsters SET data_json = ? WHERE id = ?`,
							JSON.stringify(next),
							monsterRow.id,
						);
					}
				}
				for (const aiRow of db.all<{ scope: string; id: string; data_json: string }>(
					`SELECT scope, id, data_json FROM ai_responses`,
				)) {
					const parsed = JSON.parse(aiRow.data_json) as CampaignRecord;
					const next =
						aiRow.scope === newScope
							? rewriteRenamedAiResponseRecord(parsed, safeOld, safeNew)
							: replaceImageSlugReferences(parsed, safeOld, safeNew);
					const nextJson = JSON.stringify(next);
					if (nextJson !== aiRow.data_json) {
						db.run(
							`UPDATE ai_responses SET data_json = ? WHERE scope = ? AND id = ?`,
							nextJson,
							aiRow.scope,
							aiRow.id,
						);
					}
				}
				for (const chatRow of db.all<{ scope: string; id: string; data_json: string }>(
					`SELECT scope, id, data_json FROM ai_chats`,
				)) {
					const parsed = JSON.parse(chatRow.data_json) as CampaignRecord;
					let next = replaceImageSlugReferences(parsed, safeOld, safeNew);
					if (chatRow.scope === newScope && next.campaignSlug === safeOld) {
						next = { ...next, campaignSlug: safeNew };
					}
					const nextJson = JSON.stringify(next);
					if (nextJson !== chatRow.data_json) {
						db.run(
							`UPDATE ai_chats SET data_json = ? WHERE scope = ? AND id = ?`,
							nextJson,
							chatRow.scope,
							chatRow.id,
						);
					}
				}

				deleteCampaignFts(db, safeOld);
				for (const touched of touchedCampaigns) {
					reindexCampaignFts(db, touched);
				}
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
		await db.waitForIdle();
		db.transaction(() => {
			db.run(`DELETE FROM campaigns`);
			db.run(`DELETE FROM ai_responses WHERE scope LIKE 'campaign:%'`);
			db.run(`DELETE FROM ai_chats WHERE scope LIKE 'campaign:%'`);
			db.run(`DELETE FROM ai_chats_meta WHERE scope LIKE 'campaign:%'`);
			db.run(`DELETE FROM ai_plan_journals WHERE campaign != ?`, "bestiary");
			db.run(`DELETE FROM history_journals WHERE scope LIKE 'campaign:%'`);
			db.run(`DELETE FROM history_pending WHERE scope LIKE 'campaign:%' OR scope LIKE 'campaign-%'`);
			db.run(`DELETE FROM search_fts`);
			db.run(`DELETE FROM search_fts_docs`);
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
		findCampaignSlugsById,
		ensureUniqueCampaignSlug,
		campaignHasImages,
		deleteCampaignData,
		renameCampaignData,
		clearAllCampaignData,
		replaceImageSlugReferences,
	};
}

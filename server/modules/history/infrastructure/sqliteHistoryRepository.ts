import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { SqliteDatabase } from "../../../db/sqliteClient.ts";
import { deleteCampaignFts, reindexCampaignFts } from "../../../db/searchIndex.ts";
import { createHttpError } from "../../../shared/types.ts";
import type { SqliteStorage } from "../../../storage.ts";
import { normalizeHistory } from "../application/historyStack.ts";
import type { ResourceLocation } from "../application/resourcePatches.ts";
import {
	compareTreeEntries,
	fingerprintTreeEntries,
	TREE_ARCHIVE_VERSION,
	type TreeArchive,
	type TreeEntry,
	type TreeLocation,
} from "./campaignTreeCanonical.ts";

export const APPLICATION_HISTORY_FILE = "_applicationChangeHistory.json";
export const CAMPAIGN_HISTORY_FILE = "_changeHistory.json";
export const TOMBSTONE_DIRECTORY = "_history-tombstones";
export const PENDING_DIRECTORY = "_history-pending";

const TREE_RESOURCES = new Set([
	"campaign-directory",
	"campaign-images",
	"general-images",
]);

interface TreeReference {
	kind?: "pending-tree" | "tree-tombstone";
	scopeKey?: string;
	transactionId?: string;
	key?: string;
	location?: TreeLocation;
	exists?: boolean;
	fingerprint?: string | null;
	pendingReference?: {
		scopeKey: string;
		transactionId: string;
		key: string;
	};
}

function createConflict(message: string) {
	return createHttpError(message, 409);
}

function serializedFingerprint(serialized: string): string {
	return crypto.createHash("sha256").update(serialized).digest("hex");
}

function normalizeScopeKey(scopeKey: unknown): string {
	const raw = path.basename(String(scopeKey || "application"));
	if (raw.startsWith("campaign-")) {
		return `campaign:${raw.slice("campaign-".length)}`;
	}
	return raw;
}

export function createSqliteHistoryRepository(storage: SqliteStorage) {
	const applicationPath = () => path.join(storage.DATA_DIR, APPLICATION_HISTORY_FILE);
	const campaignPath = (slug: string) =>
		path.join(storage.campaignDir(slug), CAMPAIGN_HISTORY_FILE);

	function getDb(): SqliteDatabase {
		return storage.getDb();
	}

	function readJournal(scope: string) {
		const row = getDb().get<{ data_json: string }>(
			`SELECT data_json FROM history_journals WHERE scope = ?`,
			scope,
		);
		if (!row) return normalizeHistory(null);
		try {
			return normalizeHistory(JSON.parse(row.data_json));
		} catch {
			return normalizeHistory(null);
		}
	}

	function writeJournal(scope: string, history: unknown): void {
		const normalized = normalizeHistory(history);
		getDb().run(
			`INSERT OR REPLACE INTO history_journals (scope, version, revision, data_json) VALUES (?, ?, ?, ?)`,
			scope,
			Number(normalized.version) || 1,
			Number(normalized.revision) || 0,
			JSON.stringify(normalized),
		);
	}

	function normalizeTreeLocation(location: unknown): TreeLocation {
		const loc = (location || {}) as Record<string, unknown>;
		const resource = String(loc.resource || "");
		if (!TREE_RESOURCES.has(resource)) {
			throw createConflict("History tree resource type is unsupported.");
		}
		if (resource === "general-images") {
			return { resource: "general-images" };
		}
		const rawSlug = String(loc.campaignSlug || "");
		const campaignSlug = path.basename(rawSlug);
		if (!campaignSlug || campaignSlug !== rawSlug) {
			throw createConflict("History tree resource has an invalid campaign slug.");
		}
		return {
			resource: resource as "campaign-directory" | "campaign-images",
			campaignSlug,
		};
	}

	function imageTreeRootPath(location: TreeLocation): string {
		if (location.resource === "campaign-images") {
			return path.join(storage.IMAGES_DIR, String(location.campaignSlug || ""));
		}
		return path.join(storage.IMAGES_DIR, "general");
	}

	function readCampaignDbEntries(slug: string): TreeEntry[] | null {
		const db = getDb();
		const campRow = db.get<{ data_json: string }>(
			`SELECT data_json FROM campaigns WHERE slug = ?`,
			slug,
		);
		const entityRows = db.all<{ type: string; slug: string; data_json: string }>(
			`SELECT type, slug, data_json FROM campaign_entities WHERE campaign_slug = ? ORDER BY type ASC, slug ASC`,
			slug,
		);
		const sessionRows = db.all<{ file_name: string; data_json: string }>(
			`SELECT file_name, data_json FROM sessions WHERE campaign_slug = ? ORDER BY file_name ASC`,
			slug,
		);
		const scope = `campaign:${slug}`;
		const aiRows = db.all<{ data_json: string }>(
			`SELECT data_json FROM ai_responses WHERE scope = ? ORDER BY position ASC`,
			scope,
		);
		const chatRows = db.all<{ id: string; data_json: string }>(
			`SELECT id, data_json FROM ai_chats WHERE scope = ? ORDER BY id ASC`,
			scope,
		);
		const chatMeta = db.get<{ legacy_history_migrated: number }>(
			`SELECT legacy_history_migrated FROM ai_chats_meta WHERE scope = ?`,
			scope,
		);

		if (
			!campRow &&
			entityRows.length === 0 &&
			sessionRows.length === 0 &&
			aiRows.length === 0 &&
			chatRows.length === 0 &&
			!chatMeta
		) {
			return null;
		}

		const entries: TreeEntry[] = [{ path: "", type: "directory" }];
		const addJsonFile = (relPath: string, value: unknown) => {
			entries.push({
				path: relPath,
				type: "file",
				data: Buffer.from(JSON.stringify(value), "utf8").toString("base64"),
			});
		};

		if (campRow) {
			addJsonFile("_campaign.json", JSON.parse(campRow.data_json));
		}
		if (entityRows.length > 0) {
			const seenTypes = new Set<string>();
			for (const row of entityRows) {
				if (!seenTypes.has(row.type)) {
					seenTypes.add(row.type);
					entries.push({ path: row.type, type: "directory" });
				}
				entries.push({ path: `${row.type}/${row.slug}`, type: "directory" });
				addJsonFile(`${row.type}/${row.slug}/info.json`, JSON.parse(row.data_json));
			}
		}
		if (sessionRows.length > 0) {
			entries.push({ path: "sessions", type: "directory" });
			for (const row of sessionRows) {
				addJsonFile(`sessions/${row.file_name}`, JSON.parse(row.data_json));
			}
		}
		if (aiRows.length > 0) {
			addJsonFile(
				"_aiResponses.json",
				aiRows.map((row) => JSON.parse(row.data_json)),
			);
		}
		if (chatRows.length > 0 || chatMeta) {
			addJsonFile("_aiChats.json", {
				version: 2,
				legacyHistoryMigrated: Boolean(chatMeta?.legacy_history_migrated),
				chats: chatRows.map((row) => JSON.parse(row.data_json)),
			});
		}

		return entries.sort(compareTreeEntries);
	}

	async function readFsTreeEntries(rootPath: string): Promise<TreeEntry[] | null> {
		const entries: TreeEntry[] = [];

		async function visit(absolutePath: string, relativePath: string): Promise<boolean> {
			let stats;
			try {
				stats = await fs.lstat(absolutePath);
			} catch (error) {
				if (!relativePath && (error as NodeJS.ErrnoException).code === "ENOENT") return false;
				throw error;
			}

			if (stats.isDirectory()) {
				entries.push({ path: relativePath, type: "directory" });
				const names = await fs.readdir(absolutePath);
				names.sort();
				for (const name of names) {
					const childPath = relativePath ? `${relativePath}/${name}` : name;
					await visit(path.join(absolutePath, name), childPath);
				}
				return true;
			}

			if (stats.isFile()) {
				entries.push({
					path: relativePath,
					type: "file",
					data: (await fs.readFile(absolutePath)).toString("base64"),
				});
				return true;
			}

			if (stats.isSymbolicLink()) {
				entries.push({
					path: relativePath,
					type: "symlink",
					target: (await fs.readlink(absolutePath, { encoding: "buffer" })).toString("base64"),
				});
				return true;
			}

			throw createConflict(
				`History cannot snapshot unsupported filesystem entry: ${relativePath || "."}.`,
			);
		}

		const exists = await visit(rootPath, "");
		return exists ? entries.sort(compareTreeEntries) : null;
	}

	async function createTreeArchive(location: unknown): Promise<TreeArchive> {
		const normalizedLocation = normalizeTreeLocation(location);
		const entries =
			normalizedLocation.resource === "campaign-directory"
				? readCampaignDbEntries(String(normalizedLocation.campaignSlug || ""))
				: await readFsTreeEntries(imageTreeRootPath(normalizedLocation));

		if (!entries) {
			return {
				version: TREE_ARCHIVE_VERSION,
				location: normalizedLocation,
				exists: false,
				fingerprint: null,
				entries: [],
			};
		}
		return {
			version: TREE_ARCHIVE_VERSION,
			location: normalizedLocation,
			exists: true,
			fingerprint: fingerprintTreeEntries(entries),
			entries,
		};
	}

	function validateRelativeTreePath(relativePath: string): string[] {
		if (relativePath === "") return [];
		if (typeof relativePath !== "string" || relativePath.includes("\\")) {
			throw createConflict("History tree snapshot has an invalid path.");
		}
		const parts = relativePath.split("/");
		if (
			parts.some(
				(part) => !part || part === "." || part === ".." || path.basename(part) !== part,
			)
		) {
			throw createConflict("History tree snapshot has an invalid path.");
		}
		return parts;
	}

	function validateTreeArchive(
		rawValue: unknown,
		expectedReference: TreeReference | null = null,
	): TreeArchive {
		const value = rawValue as TreeArchive | null;
		if (!value || value.version !== TREE_ARCHIVE_VERSION) {
			throw createConflict("History tree snapshot has an unsupported version.");
		}
		const location = normalizeTreeLocation(value.location);
		if (!value.exists) {
			if (value.fingerprint !== null || value.entries?.length) {
				throw createConflict("History tree snapshot is corrupted.");
			}
			return {
				version: TREE_ARCHIVE_VERSION,
				location,
				exists: false,
				fingerprint: null,
				entries: [],
			};
		}
		if (!Array.isArray(value.entries) || !value.entries.length) {
			throw createConflict("History tree snapshot is corrupted.");
		}

		const seenPaths = new Set<string>();
		const entries: TreeEntry[] = value.entries.map((entry) => {
			if (!entry || !["directory", "file", "symlink"].includes(entry.type)) {
				throw createConflict("History tree snapshot has an invalid entry.");
			}
			validateRelativeTreePath(entry.path);
			if (seenPaths.has(entry.path)) {
				throw createConflict("History tree snapshot contains duplicate paths.");
			}
			seenPaths.add(entry.path);
			if (entry.type === "file") {
				if (typeof entry.data !== "string") {
					throw createConflict("History tree snapshot has invalid file data.");
				}
				return { path: entry.path, type: entry.type, data: entry.data };
			}
			if (entry.type === "symlink") {
				if (typeof entry.target !== "string") {
					throw createConflict("History tree snapshot has an invalid link target.");
				}
				return { path: entry.path, type: entry.type, target: entry.target };
			}
			return { path: entry.path, type: entry.type };
		});
		entries.sort(compareTreeEntries);
		if (!seenPaths.has("")) {
			throw createConflict("History tree snapshot has no root entry.");
		}
		const rootEntry = entries.find((entry) => entry.path === "")!;
		if (rootEntry.type !== "directory" && entries.length !== 1) {
			throw createConflict("History tree snapshot root cannot contain children.");
		}
		const fingerprint = fingerprintTreeEntries(entries);
		if (
			fingerprint !== value.fingerprint ||
			(expectedReference?.fingerprint && fingerprint !== expectedReference.fingerprint)
		) {
			throw createConflict("History tree snapshot is corrupted.");
		}
		return {
			version: TREE_ARCHIVE_VERSION,
			location,
			exists: true,
			fingerprint,
			entries,
		};
	}

	function pendingTreeReference(reference: TreeReference | undefined, key: unknown) {
		return {
			scopeKey: path.basename(String(reference?.scopeKey || "application")),
			transactionId: path.basename(String(reference?.transactionId || "unknown")),
			key: path.basename(String(key || "tree")),
		};
	}

	function readReferencedTreeArchive(reference: TreeReference | undefined): TreeArchive {
		if (!reference?.exists) {
			if (reference?.fingerprint !== null) {
				throw createConflict("History tree snapshot reference is corrupted.");
			}
			return {
				version: TREE_ARCHIVE_VERSION,
				location: normalizeTreeLocation(reference.location),
				exists: false,
				fingerprint: null,
				entries: [],
			};
		}

		let row: { data_json: string } | undefined;
		if (reference.kind === "pending-tree") {
			const pending = reference.pendingReference || reference;
			const scope = normalizeScopeKey(pending.scopeKey);
			const txId = path.basename(String(pending.transactionId || "unknown"));
			const key = path.basename(String(pending.key || "tree"));
			row = getDb().get<{ data_json: string }>(
				`SELECT data_json FROM history_pending WHERE scope = ? AND transaction_id = ? AND key = ?`,
				scope,
				txId,
				key,
			);
		} else if (reference.kind === "tree-tombstone") {
			const txId = path.basename(String(reference.transactionId || "unknown"));
			const key = path.basename(String(reference.key || "tree"));
			row = getDb().get<{ data_json: string }>(
				`SELECT data_json FROM history_tombstones WHERE transaction_id = ? AND key = ? AND kind = 'tree'`,
				txId,
				key,
			);
		} else {
			throw createConflict("History tree snapshot reference is invalid.");
		}

		if (!row) {
			throw createConflict("History tree snapshot is missing or corrupted.");
		}
		try {
			return validateTreeArchive(JSON.parse(row.data_json), reference);
		} catch (error) {
			if (error instanceof SyntaxError) {
				throw createConflict("History tree snapshot is missing or corrupted.");
			}
			throw error;
		}
	}

	function deleteCampaignDbState(slug: string): void {
		const db = getDb();
		const scope = `campaign:${slug}`;
		db.run(`DELETE FROM campaigns WHERE slug = ?`, slug);
		db.run(`DELETE FROM ai_responses WHERE scope = ?`, scope);
		db.run(`DELETE FROM ai_chats WHERE scope = ?`, scope);
		db.run(`DELETE FROM ai_chats_meta WHERE scope = ?`, scope);
		db.run(`DELETE FROM ai_plan_journals WHERE campaign = ?`, slug);
		db.run(`DELETE FROM history_pending WHERE scope = ? OR scope = ?`, scope, `campaign-${slug}`);
		deleteCampaignFts(db, slug);
	}

	function applyCampaignDbArchive(
		slug: string,
		archive: TreeArchive,
		campaignHistory: unknown = undefined,
	): void {
		const db = getDb();
		const scope = `campaign:${slug}`;

		db.transaction(() => {
			deleteCampaignDbState(slug);
			if (archive.exists) {
				const fileMap = new Map<string, unknown>();
				for (const entry of archive.entries) {
					if (entry.type !== "file") continue;
					const text = Buffer.from(entry.data || "", "base64").toString("utf8");
					fileMap.set(entry.path, JSON.parse(text));
				}

				const meta = fileMap.get("_campaign.json") as Record<string, unknown> | undefined;
				if (meta) {
					const id = meta.id == null ? storage.createId() : String(meta.id);
					const name = String(meta.name || slug);
					const sortOrder = Number.isFinite(Number(meta.order)) ? Number(meta.order) : 0;
					const completed = meta.completed ? 1 : 0;
					const completedAt = meta.completedAt == null ? null : String(meta.completedAt);
					const createdAt = meta.createdAt == null ? null : String(meta.createdAt);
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
						slug,
						id,
						name,
						sortOrder,
						completed,
						completedAt,
						createdAt,
						JSON.stringify({ ...meta, slug }),
					);
				}

				for (const [entryPath, value] of fileMap.entries()) {
					if (entryPath.startsWith("sessions/") && entryPath.endsWith(".json")) {
						const fileName = entryPath.slice("sessions/".length);
						const sess = value as Record<string, unknown>;
						const id = sess.id == null ? storage.createId() : String(sess.id);
						const name = String(sess.name || fileName);
						const sortOrder = Number.isFinite(Number(sess.order)) ? Number(sess.order) : 0;
						const createdAt = sess.createdAt == null ? null : String(sess.createdAt);
						db.run(
							`INSERT OR REPLACE INTO sessions (campaign_slug, file_name, id, name, sort_order, created_at, data_json)
							VALUES (?, ?, ?, ?, ?, ?, ?)`,
							slug,
							fileName,
							id,
							name,
							sortOrder,
							createdAt,
							JSON.stringify(sess),
						);
						continue;
					}
					const entityMatch = /^(characters|npc|locations)\/([^/]+)\/info\.json$/.exec(entryPath);
					if (entityMatch) {
						const [, type, entitySlug] = entityMatch;
						const ent = value as Record<string, unknown>;
						const id = ent.id == null ? storage.createId() : String(ent.id);
						const sortOrder = Number.isFinite(Number(ent.order)) ? Number(ent.order) : 0;
						const first = typeof ent.firstName === "string" ? ent.firstName : "";
						const last = typeof ent.lastName === "string" ? ent.lastName : "";
						const person = `${first} ${last}`.trim();
						const displayName = String(ent.name || person || ent.slug || entitySlug);
						db.run(
							`INSERT OR REPLACE INTO campaign_entities (campaign_slug, type, slug, id, sort_order, display_name, data_json)
							VALUES (?, ?, ?, ?, ?, ?, ?)`,
							slug,
							type,
							entitySlug,
							id,
							sortOrder,
							displayName,
							JSON.stringify({ ...ent, slug: entitySlug }),
						);
					}
				}

				const aiResponses = fileMap.get("_aiResponses.json");
				if (Array.isArray(aiResponses)) {
					aiResponses.forEach((rawEntry, index) => {
						const entry = rawEntry as Record<string, unknown>;
						db.run(
							`INSERT OR REPLACE INTO ai_responses (id, scope, position, status, created_at, data_json)
							VALUES (?, ?, ?, ?, ?, ?)`,
							String(entry.id || storage.createId()),
							scope,
							index,
							String(entry.status || "completed"),
							String(entry.createdAt || ""),
							JSON.stringify(entry),
						);
					});
				}

				const aiChats = fileMap.get("_aiChats.json") as
					| { legacyHistoryMigrated?: boolean; chats?: unknown[] }
					| undefined;
				if (aiChats) {
					db.run(
						`INSERT OR REPLACE INTO ai_chats_meta (scope, legacy_history_migrated) VALUES (?, ?)`,
						scope,
						aiChats.legacyHistoryMigrated ? 1 : 0,
					);
					for (const rawChat of aiChats.chats || []) {
						const chat = rawChat as Record<string, unknown>;
						db.run(
							`INSERT OR REPLACE INTO ai_chats (id, scope, updated_at, data_json)
							VALUES (?, ?, ?, ?)`,
							String(chat.id || `chat-${storage.createId()}`),
							scope,
							Number(chat.updatedAt) || 0,
							JSON.stringify(chat),
						);
					}
				}

				reindexCampaignFts(db, slug);
			}

			if (archive.exists && campaignHistory !== undefined) {
				writeJournal(scope, campaignHistory);
			} else if (!archive.exists) {
				db.run(`DELETE FROM history_journals WHERE scope = ?`, scope);
			}
		});
	}

	function restoreArtifactPaths(rootPath: string, restoreToken: unknown) {
		const token = crypto
			.createHash("sha256")
			.update(String(restoreToken || "history-restore"))
			.digest("hex")
			.slice(0, 20);
		const baseName = path.basename(rootPath);
		return {
			stagePath: path.join(path.dirname(rootPath), `.${baseName}.history-restore-${token}.stage`),
			backupPath: path.join(path.dirname(rootPath), `.${baseName}.history-restore-${token}.previous`),
		};
	}

	async function materializeTreeArchive(archive: TreeArchive, destinationPath: string) {
		await fs.rm(destinationPath, { recursive: true, force: true });
		if (!archive?.exists) return;
		const rootEntry = archive.entries.find((entry) => entry.path === "")!;
		if (rootEntry.type === "directory") {
			await fs.mkdir(destinationPath, { recursive: true });
		} else if (rootEntry.type === "file") {
			await storage.ensureDir(path.dirname(destinationPath));
			await fs.writeFile(destinationPath, Buffer.from(rootEntry.data || "", "base64"));
			return;
		} else {
			await storage.ensureDir(path.dirname(destinationPath));
			await fs.symlink(
				Buffer.from(rootEntry.target || "", "base64").toString("utf8"),
				destinationPath,
			);
			return;
		}

		for (const entry of archive.entries) {
			if (!entry.path) continue;
			const parts = validateRelativeTreePath(entry.path);
			const entryPath = path.join(destinationPath, ...parts);
			const resolvedEntry = path.resolve(entryPath);
			const resolvedRoot = path.resolve(destinationPath);
			if (!resolvedEntry.startsWith(`${resolvedRoot}${path.sep}`)) {
				throw createConflict("History tree snapshot path escaped its root.");
			}
			if (entry.type === "directory") {
				await fs.mkdir(entryPath, { recursive: true });
				continue;
			}
			await storage.ensureDir(path.dirname(entryPath));
			if (entry.type === "file") {
				await fs.writeFile(entryPath, Buffer.from(entry.data || "", "base64"));
			} else {
				await fs.symlink(
					Buffer.from(entry.target || "", "base64").toString("utf8"),
					entryPath,
				);
			}
		}
	}

	async function currentTreeMatches(location: TreeLocation, archive: TreeArchive) {
		const current = await createTreeArchive(location);
		return current.exists === archive.exists && current.fingerprint === archive.fingerprint;
	}

	async function replaceFsTree(
		location: TreeLocation,
		archive: TreeArchive,
		restoreToken: unknown,
	) {
		const normalizedLocation = normalizeTreeLocation(location);
		const rootPath = imageTreeRootPath(normalizedLocation);
		const { stagePath, backupPath } = restoreArtifactPaths(rootPath, restoreToken);

		if (await currentTreeMatches(normalizedLocation, archive)) {
			await fs.rm(stagePath, { recursive: true, force: true });
			await fs.rm(backupPath, { recursive: true, force: true });
			return { exists: archive.exists, fingerprint: archive.fingerprint };
		}

		await materializeTreeArchive(archive, stagePath);
		const rootExists = await storage.exists(rootPath);
		const backupExists = await storage.exists(backupPath);
		if (rootExists && backupExists) {
			throw createConflict("History restore has conflicting recovery state.");
		}
		if (rootExists) {
			await storage.renameWithRetry(rootPath, backupPath);
		}

		try {
			if (archive.exists) {
				await storage.renameWithRetry(stagePath, rootPath);
			}
			await fs.rm(backupPath, { recursive: true, force: true });
		} catch (error) {
			if (!(await storage.exists(rootPath)) && (await storage.exists(backupPath))) {
				await storage.renameWithRetry(backupPath, rootPath).catch(() => {});
			}
			throw error;
		} finally {
			await fs.rm(stagePath, { recursive: true, force: true }).catch(() => {});
		}

		const restored = await createTreeArchive(normalizedLocation);
		if (restored.exists !== archive.exists || restored.fingerprint !== archive.fingerprint) {
			throw createConflict("History tree restore did not reproduce its snapshot.");
		}
		return { exists: restored.exists, fingerprint: restored.fingerprint };
	}

	async function replaceFsLifecycleTree(
		expectedLocation: TreeLocation | null,
		targetLocation: TreeLocation | null,
		archive: TreeArchive,
		restoreToken: unknown,
	) {
		if (!expectedLocation) {
			return replaceFsTree(targetLocation!, archive, restoreToken);
		}
		if (!targetLocation) {
			return replaceFsTree(
				expectedLocation,
				{
					version: TREE_ARCHIVE_VERSION,
					location: normalizeTreeLocation(expectedLocation),
					exists: false,
					fingerprint: null,
					entries: [],
				},
				restoreToken,
			);
		}
		const expected = normalizeTreeLocation(expectedLocation);
		const target = normalizeTreeLocation(targetLocation);
		if (expected.resource !== target.resource) {
			throw createConflict("History cannot restore a lifecycle tree across kinds.");
		}
		const expectedRoot = imageTreeRootPath(expected);
		const targetRoot = imageTreeRootPath(target);
		if (expectedRoot === targetRoot) {
			return replaceFsTree(target, archive, restoreToken);
		}

		const { stagePath } = restoreArtifactPaths(targetRoot, restoreToken);
		const { backupPath } = restoreArtifactPaths(expectedRoot, restoreToken);
		const targetMatches = await currentTreeMatches(target, archive);
		const expectedExists = await storage.exists(expectedRoot);
		if (targetMatches && !expectedExists) {
			await fs.rm(stagePath, { recursive: true, force: true });
			await fs.rm(backupPath, { recursive: true, force: true });
			return { exists: archive.exists, fingerprint: archive.fingerprint };
		}
		if (targetMatches && expectedExists) {
			throw createConflict("History lifecycle restore found both source and target.");
		}
		if (await storage.exists(targetRoot)) {
			throw createConflict("History lifecycle restore target is occupied.");
		}

		await materializeTreeArchive(archive, stagePath);
		const backupExists = await storage.exists(backupPath);
		if (expectedExists && backupExists) {
			throw createConflict("History lifecycle restore has conflicting recovery state.");
		}
		if (expectedExists) {
			await storage.renameWithRetry(expectedRoot, backupPath);
		}
		try {
			if (archive.exists) {
				await storage.renameWithRetry(stagePath, targetRoot);
			}
			await fs.rm(backupPath, { recursive: true, force: true });
		} catch (error) {
			if (
				!(await storage.exists(expectedRoot)) &&
				(await storage.exists(backupPath)) &&
				!(await storage.exists(targetRoot))
			) {
				await storage.renameWithRetry(backupPath, expectedRoot).catch(() => {});
			}
			throw error;
		} finally {
			await fs.rm(stagePath, { recursive: true, force: true }).catch(() => {});
		}

		const restored = await createTreeArchive(target);
		if (restored.exists !== archive.exists || restored.fingerprint !== archive.fingerprint) {
			throw createConflict("History lifecycle restore did not reproduce its snapshot.");
		}
		return { exists: restored.exists, fingerprint: restored.fingerprint };
	}

	function verifyCampaignDbArchiveState(slug: string, archive: TreeArchive) {
		const entries = readCampaignDbEntries(slug);
		const restoredExists = entries !== null;
		const restoredFingerprint = entries ? fingerprintTreeEntries(entries) : null;
		if (restoredExists !== archive.exists || restoredFingerprint !== archive.fingerprint) {
			throw createConflict("History tree restore did not reproduce its snapshot.");
		}
		return { exists: restoredExists, fingerprint: restoredFingerprint };
	}

	async function replaceTree(
		location: TreeLocation,
		archive: TreeArchive,
		restoreToken: unknown,
		campaignHistory: unknown = undefined,
	) {
		const normalized = normalizeTreeLocation(location);
		if (normalized.resource !== "campaign-directory") {
			return replaceFsTree(normalized, archive, restoreToken);
		}
		const slug = String(normalized.campaignSlug || "");
		const db = getDb();
		await db.waitForIdle();
		return db.transaction(() => {
			applyCampaignDbArchive(slug, archive, campaignHistory);
			return verifyCampaignDbArchiveState(slug, archive);
		});
	}

	async function replaceLifecycleTree(
		expectedLocation: TreeLocation | null,
		targetLocation: TreeLocation | null,
		archive: TreeArchive,
		restoreToken: unknown,
		campaignHistory: unknown = undefined,
	) {
		const kind = (targetLocation || expectedLocation)?.resource;
		if (kind !== "campaign-directory") {
			return replaceFsLifecycleTree(expectedLocation, targetLocation, archive, restoreToken);
		}
		if (!expectedLocation) {
			return replaceTree(targetLocation!, archive, restoreToken, campaignHistory);
		}
		if (!targetLocation) {
			return replaceTree(
				expectedLocation,
				{
					version: TREE_ARCHIVE_VERSION,
					location: normalizeTreeLocation(expectedLocation),
					exists: false,
					fingerprint: null,
					entries: [],
				},
				restoreToken,
			);
		}
		const expected = normalizeTreeLocation(expectedLocation);
		const target = normalizeTreeLocation(targetLocation);
		if (expected.resource !== target.resource) {
			throw createConflict("History cannot restore a lifecycle tree across kinds.");
		}
		const expectedSlug = String(expected.campaignSlug || "");
		const targetSlug = String(target.campaignSlug || "");
		if (expectedSlug === targetSlug) {
			return replaceTree(target, archive, restoreToken, campaignHistory);
		}

		const targetMatches = await currentTreeMatches(target, archive);
		const expectedExists = readCampaignDbEntries(expectedSlug) !== null;
		if (targetMatches && !expectedExists) {
			if (archive.exists && campaignHistory !== undefined) {
				await getDb().waitForIdle();
				writeJournal(`campaign:${targetSlug}`, campaignHistory);
			}
			return { exists: archive.exists, fingerprint: archive.fingerprint };
		}
		if (targetMatches && expectedExists) {
			throw createConflict("History lifecycle restore found both source and target.");
		}
		if (readCampaignDbEntries(targetSlug) !== null) {
			throw createConflict("History lifecycle restore target is occupied.");
		}

		const preservedHistory =
			campaignHistory !== undefined
				? campaignHistory
				: expectedExists
					? readJournal(`campaign:${expectedSlug}`)
					: undefined;

		const db = getDb();
		await db.waitForIdle();
		return db.transaction(() => {
			if (expectedExists) {
				deleteCampaignDbState(expectedSlug);
				getDb().run(`DELETE FROM history_journals WHERE scope = ?`, `campaign:${expectedSlug}`);
			}
			applyCampaignDbArchive(targetSlug, archive, preservedHistory);
			const entries = readCampaignDbEntries(targetSlug);
			const restoredExists = entries !== null;
			const restoredFingerprint = entries ? fingerprintTreeEntries(entries) : null;
			if (restoredExists !== archive.exists || restoredFingerprint !== archive.fingerprint) {
				throw createConflict("History lifecycle restore did not reproduce its snapshot.");
			}
			return { exists: restoredExists, fingerprint: restoredFingerprint };
		});
	}

	async function listLifecycleRoots(): Promise<TreeLocation[]> {
		const locations: TreeLocation[] = [];
		const slugs = await storage.listCampaignSlugs();
		for (const slug of slugs.sort()) {
			locations.push({ resource: "campaign-directory", campaignSlug: slug });
		}
		let imageDirs: string[] = [];
		try {
			imageDirs = await fs.readdir(storage.IMAGES_DIR);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		for (const name of imageDirs.sort()) {
			if (/^\..+\.history-restore-[a-f0-9]+\.(stage|previous)$/.test(name)) continue;
			if (name === "general") {
				locations.push({ resource: "general-images" });
				continue;
			}
			const full = path.join(storage.IMAGES_DIR, name);
			const exists = await storage.exists(full);
			if (exists) {
				locations.push({ resource: "campaign-images", campaignSlug: name });
			}
		}
		return locations;
	}

	function safeEntityType(value: unknown): string {
		const type = String(value || "");
		if (!(storage.ENTITY_TYPES as readonly string[]).includes(type)) {
			throw createConflict("History resource has an invalid entity type.");
		}
		return type;
	}

	function validateCampaignSlug(location: ResourceLocation | null | undefined): string {
		const slug = path.basename(String(location?.campaignSlug || ""));
		if (!slug) {
			throw createConflict("History resource has no campaign slug.");
		}
		return slug;
	}

	function validateCustomMonsterId(location: ResourceLocation | null | undefined): string {
		const monsterId = String(location?.monsterId || "").trim();
		if (!monsterId) {
			throw createConflict("History resource has no custom monster ID.");
		}
		return monsterId;
	}

	async function readResource(location: ResourceLocation | null | undefined) {
		if (!location) return undefined;
		if (location.resource === "app-settings") {
			return storage.readSettings();
		}
		if (location.resource === "custom-monster") {
			const monsterId = validateCustomMonsterId(location);
			const monsters = await storage.readCustomBestiaryMonsters();
			return monsters.find((item) => String(item?.id ?? "") === monsterId);
		}
		const campaignSlug = validateCampaignSlug(location);
		if (location.resource === "campaign-meta") {
			if (!(await storage.campaignExists(campaignSlug))) return undefined;
			return storage.readCampaign(campaignSlug);
		}
		if (location.resource === "session") {
			const fileName = path.basename(String(location.fileName || ""));
			if (!(await storage.sessionExists(campaignSlug, fileName))) return undefined;
			return storage.readSession(campaignSlug, fileName);
		}
		if (location.resource === "entity") {
			const type = safeEntityType(location.entityType);
			const entitySlug = path.basename(String(location.entitySlug || ""));
			try {
				return await storage.readEntity(campaignSlug, type, entitySlug);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
				throw error;
			}
		}
		if (location.resource === "ai-history") {
			const rows = getDb().all<{ data_json: string }>(
				`SELECT data_json FROM ai_responses WHERE scope = ? ORDER BY position ASC`,
				`campaign:${campaignSlug}`,
			);
			if (rows.length === 0) return undefined;
			return rows.map((row) => JSON.parse(row.data_json));
		}
		throw createConflict("History resource type is unsupported.");
	}

	async function writeResource(location: ResourceLocation, value: unknown) {
		if (location.resource === "app-settings") {
			return storage.updateSettings(value as Record<string, unknown>);
		}
		if (location.resource === "custom-monster") {
			const monsterId = validateCustomMonsterId(location);
			const monsters = await storage.readCustomBestiaryMonsters();
			const nextRecord = {
				...(value && typeof value === "object" && !Array.isArray(value)
					? (value as Record<string, unknown>)
					: {}),
				id: monsterId,
			};
			const existingIndex = monsters.findIndex(
				(item) => String(item?.id ?? "") === monsterId,
			);
			const nextList =
				existingIndex >= 0
					? monsters.map((item, idx) => (idx === existingIndex ? nextRecord : item))
					: [...monsters, nextRecord];
			return storage.writeCustomBestiaryMonsters(nextList);
		}
		const campaignSlug = validateCampaignSlug(location);
		if (location.resource === "entity") {
			return storage.writeEntity(
				campaignSlug,
				safeEntityType(location.entityType),
				path.basename(String(location.entitySlug || "")),
				value as Record<string, unknown>,
			);
		}
		if (location.resource === "ai-history") {
			return storage.writeAiResponses(campaignSlug, value);
		}
		if (location.resource === "campaign-meta") {
			return storage.writeCampaign(campaignSlug, value as Record<string, unknown>);
		}
		if (location.resource === "session") {
			const fileName = path.basename(String(location.fileName || ""));
			return storage.writeSession(campaignSlug, fileName, value as Record<string, unknown>);
		}
		throw createConflict("History resource type is unsupported.");
	}

	async function removeResource(location: ResourceLocation | null | undefined) {
		if (!location) return;
		if (location.resource === "app-settings") {
			throw createConflict("Application settings cannot be removed.");
		}
		if (location.resource === "custom-monster") {
			const monsterId = validateCustomMonsterId(location);
			const monsters = await storage.readCustomBestiaryMonsters();
			const nextList = monsters.filter(
				(item) => String(item?.id ?? "") !== monsterId,
			);
			await storage.writeCustomBestiaryMonsters(nextList);
			return;
		}
		const campaignSlug = validateCampaignSlug(location);
		if (location.resource === "entity") {
			await storage.deleteEntity(
				campaignSlug,
				safeEntityType(location.entityType),
				path.basename(String(location.entitySlug || "")),
			);
			return;
		}
		if (location.resource === "session") {
			await storage.deleteSession(campaignSlug, path.basename(String(location.fileName || "")));
			return;
		}
		if (location.resource === "campaign-meta") {
			getDb().run(`DELETE FROM campaigns WHERE slug = ?`, campaignSlug);
			deleteCampaignFts(getDb(), campaignSlug);
			return;
		}
		if (location.resource === "ai-history") {
			await storage.clearAiResponses(campaignSlug);
			return;
		}
		throw createConflict("History resource type is unsupported.");
	}

	async function moveResource(source: ResourceLocation, target: ResourceLocation) {
		const sourceSlug = validateCampaignSlug(source);
		const targetSlug = validateCampaignSlug(target);
		if (source.resource !== target.resource) {
			throw createConflict("History cannot move a resource between kinds.");
		}
		if (source.resource === "entity") {
			const srcType = safeEntityType(source.entityType);
			const dstType = safeEntityType(target.entityType);
			const srcEntSlug = path.basename(String(source.entitySlug || ""));
			const dstEntSlug = path.basename(String(target.entitySlug || ""));
			if (sourceSlug === targetSlug && srcType === dstType && srcEntSlug === dstEntSlug) {
				return;
			}
			const existing = await storage.readEntity(sourceSlug, srcType, srcEntSlug);
			await storage.deleteEntity(sourceSlug, srcType, srcEntSlug);
			await storage.writeEntity(targetSlug, dstType, dstEntSlug, {
				...existing,
				slug: dstEntSlug,
			});
			return;
		}
		if (source.resource === "session") {
			const srcFile = path.basename(String(source.fileName || ""));
			const dstFile = path.basename(String(target.fileName || ""));
			if (sourceSlug === targetSlug && srcFile === dstFile) return;
			if (sourceSlug === targetSlug) {
				await storage.renameSession(sourceSlug, srcFile, dstFile);
				return;
			}
			const existing = await storage.readSession(sourceSlug, srcFile);
			await storage.deleteSession(sourceSlug, srcFile);
			await storage.writeSession(targetSlug, dstFile, existing);
			return;
		}
		throw createConflict("History resource location cannot be changed directly.");
	}

	return Object.freeze({
		applicationPath,
		campaignPath,
		readApplication: () => readJournal("application"),
		writeApplication: async (history: unknown) => {
			await getDb().waitForIdle();
			return writeJournal("application", history);
		},
		readCampaign: (slug: string) => readJournal(`campaign:${path.basename(String(slug || ""))}`),
		writeCampaign: async (slug: string, history: unknown) => {
			await getDb().waitForIdle();
			return writeJournal(`campaign:${path.basename(String(slug || ""))}`, history);
		},
		removeCampaign: async (slug: string) => {
			const safeSlug = path.basename(String(slug || ""));
			const db = getDb();
			await db.waitForIdle();
			db.transaction(() => {
				db.run(`DELETE FROM history_journals WHERE scope = ?`, `campaign:${safeSlug}`);
				db.run(
					`DELETE FROM history_pending WHERE scope = ? OR scope = ?`,
					`campaign:${safeSlug}`,
					`campaign-${safeSlug}`,
				);
			});
		},
		removeApplication: async () => {
			const db = getDb();
			await db.waitForIdle();
			db.transaction(() => {
				db.run(`DELETE FROM history_journals WHERE scope = ?`, "application");
				db.run(`DELETE FROM history_tombstones`);
				db.run(`DELETE FROM history_pending WHERE scope = ?`, "application");
			});
		},
		removeAllPending: async () => {
			const db = getDb();
			await db.waitForIdle();
			db.run(`DELETE FROM history_pending`);
		},
		writeTombstone: async (transactionId: string, key: string, value: unknown) => {
			const serialized = JSON.stringify(value);
			const fingerprint = serializedFingerprint(serialized);
			const db = getDb();
			await db.waitForIdle();
			db.run(
				`INSERT OR REPLACE INTO history_tombstones (transaction_id, key, kind, data_json) VALUES (?, ?, 'snapshot', ?)`,
				path.basename(String(transactionId || "unknown")),
				path.basename(String(key || "campaign")),
				serialized,
			);
			return fingerprint;
		},
		readTombstone: async (
			transactionId: string,
			key: string,
			expectedFingerprint?: string,
		) => {
			const row = getDb().get<{ data_json: string }>(
				`SELECT data_json FROM history_tombstones WHERE transaction_id = ? AND key = ? AND kind = 'snapshot'`,
				path.basename(String(transactionId || "unknown")),
				path.basename(String(key || "campaign")),
			);
			if (!row) {
				throw createConflict("History recovery snapshot is missing or corrupted.");
			}
			if (expectedFingerprint && serializedFingerprint(row.data_json) !== expectedFingerprint) {
				throw createConflict("History recovery snapshot is corrupted.");
			}
			return JSON.parse(row.data_json);
		},
		removeTombstones: async (transactionId: string) => {
			const db = getDb();
			await db.waitForIdle();
			db.run(
				`DELETE FROM history_tombstones WHERE transaction_id = ?`,
				path.basename(String(transactionId || "")),
			);
		},
		writePendingSnapshot: async (scopeKey: string, transactionId: string, value: unknown) => {
			const normalizedScope = normalizeScopeKey(scopeKey);
			const txId = path.basename(String(transactionId || "unknown"));
			const serialized = JSON.stringify(value);
			const fingerprint = serializedFingerprint(serialized);
			const db = getDb();
			await db.waitForIdle();
			db.run(
				`INSERT OR REPLACE INTO history_pending (scope, transaction_id, key, data_json) VALUES (?, ?, '', ?)`,
				normalizedScope,
				txId,
				serialized,
			);
			return {
				scopeKey: path.basename(String(scopeKey || "application")),
				transactionId: txId,
				fingerprint,
			};
		},
		readPendingSnapshot: async (reference: {
			scopeKey?: string;
			transactionId?: string;
			fingerprint?: string;
		}) => {
			const normalizedScope = normalizeScopeKey(reference?.scopeKey);
			const txId = path.basename(String(reference?.transactionId || "unknown"));
			const row = getDb().get<{ data_json: string }>(
				`SELECT data_json FROM history_pending WHERE scope = ? AND transaction_id = ? AND key = ''`,
				normalizedScope,
				txId,
			);
			if (!row) {
				throw createConflict("History recovery snapshot is missing or corrupted.");
			}
			if (
				reference?.fingerprint &&
				serializedFingerprint(row.data_json) !== reference.fingerprint
			) {
				throw createConflict("History recovery snapshot is corrupted.");
			}
			return JSON.parse(row.data_json);
		},
		removePendingSnapshot: async (reference: { scopeKey?: string; transactionId?: string }) => {
			const normalizedScope = normalizeScopeKey(reference?.scopeKey);
			const txId = path.basename(String(reference?.transactionId || "unknown"));
			const db = getDb();
			await db.waitForIdle();
			db.run(
				`DELETE FROM history_pending WHERE scope = ? AND transaction_id = ?`,
				normalizedScope,
				txId,
			);
		},
		listLifecycleRoots,
		readTreeState: async (location: TreeLocation) => {
			const archive = await createTreeArchive(location);
			return { exists: archive.exists, fingerprint: archive.fingerprint };
		},
		writePendingTree: async (
			reference: TreeReference,
			key: string,
			location: TreeLocation,
		) => {
			const pendingReference = pendingTreeReference(reference, key);
			const archive = await createTreeArchive(location);
			if (archive.exists) {
				const db = getDb();
				await db.waitForIdle();
				db.run(
					`INSERT OR REPLACE INTO history_pending (scope, transaction_id, key, data_json) VALUES (?, ?, ?, ?)`,
					normalizeScopeKey(pendingReference.scopeKey),
					pendingReference.transactionId,
					pendingReference.key,
					JSON.stringify(archive),
				);
			}
			return {
				kind: "pending-tree" as const,
				location: archive.location,
				exists: archive.exists,
				fingerprint: archive.fingerprint,
				pendingReference,
			};
		},
		promotePendingTree: async (
			reference: TreeReference,
			pendingTree: TreeReference,
			transactionId: string,
			key: string,
		) => {
			const expectedPending = pendingTreeReference(
				reference,
				pendingTree?.pendingReference?.key,
			);
			const actualPending = pendingTree?.pendingReference;
			if (
				!actualPending ||
				expectedPending.scopeKey !== actualPending.scopeKey ||
				expectedPending.transactionId !== actualPending.transactionId ||
				expectedPending.key !== actualPending.key
			) {
				throw createConflict("History pending tree reference does not match.");
			}
			const archive = readReferencedTreeArchive(pendingTree);
			const tombstoneReference = {
				kind: "tree-tombstone" as const,
				transactionId: path.basename(String(transactionId || "unknown")),
				key: path.basename(String(key || "tree")),
				location: archive.location,
				exists: archive.exists,
				fingerprint: archive.fingerprint,
			};
			if (archive.exists) {
				const db = getDb();
				await db.waitForIdle();
				db.run(
					`INSERT OR REPLACE INTO history_tombstones (transaction_id, key, kind, data_json) VALUES (?, ?, 'tree', ?)`,
					tombstoneReference.transactionId,
					tombstoneReference.key,
					JSON.stringify(archive),
				);
			}
			return tombstoneReference;
		},
		writeLiveTreeTombstone: async (
			transactionId: string,
			key: string,
			location: TreeLocation,
		) => {
			const archive = await createTreeArchive(location);
			const reference = {
				kind: "tree-tombstone" as const,
				transactionId: path.basename(String(transactionId || "unknown")),
				key: path.basename(String(key || "tree")),
				location: archive.location,
				exists: archive.exists,
				fingerprint: archive.fingerprint,
			};
			if (archive.exists) {
				const db = getDb();
				await db.waitForIdle();
				db.run(
					`INSERT OR REPLACE INTO history_tombstones (transaction_id, key, kind, data_json) VALUES (?, ?, 'tree', ?)`,
					reference.transactionId,
					reference.key,
					JSON.stringify(archive),
				);
			}
			return reference;
		},
		readCampaignTreePreview(reference: TreeReference) {
			const archive = readReferencedTreeArchive(reference);
			const file = archive.entries.find(entry => entry.path === "_campaign.json" && entry.type === "file");
			if (!file?.data) return null;
			const meta = JSON.parse(Buffer.from(file.data, "base64").toString("utf8"));
			const count = (prefix: string) => archive.entries.filter(entry =>
				entry.type === "file" && entry.path.startsWith(prefix)).length;
			return {
				name: meta.name || archive.location.campaignSlug,
				description: meta.description,
				sessions: count("sessions/"),
				characters: count("characters/"),
				NPCs: count("npc/"),
				locations: count("locations/"),
				notes: Array.isArray(meta.notes) ? meta.notes.length : 0,
			};
		},
		readTreeTombstone: async (reference: TreeReference) => {
			const archive = readReferencedTreeArchive(reference);
			return { exists: archive.exists, fingerprint: archive.fingerprint };
		},
		restoreTree: async (
			location: TreeLocation,
			targetReference: TreeReference | null,
			restoreToken: unknown,
		) => {
			const archive = targetReference
				? readReferencedTreeArchive(targetReference)
				: {
						version: TREE_ARCHIVE_VERSION,
						location: normalizeTreeLocation(location),
						exists: false,
						fingerprint: null,
						entries: [],
					};
			return replaceTree(location, archive, restoreToken);
		},
		restoreLifecycleTree: async (
			expectedLocation: TreeLocation | null,
			targetLocation: TreeLocation | null,
			targetReference: TreeReference | null,
			restoreToken: unknown,
			campaignHistory: unknown = undefined,
		) => {
			const archive = targetReference
				? readReferencedTreeArchive(targetReference)
				: {
						version: TREE_ARCHIVE_VERSION,
						location: normalizeTreeLocation(targetLocation || expectedLocation),
						exists: false,
						fingerprint: null,
						entries: [],
					};
			return replaceLifecycleTree(
				expectedLocation,
				targetLocation,
				archive,
				restoreToken,
				campaignHistory,
			);
		},
		readResource,
		writeResource,
		removeResource,
		moveResource,
		resourceExists: async (location: ResourceLocation | null | undefined) => {
			if (!location) return false;
			if (location.resource === "app-settings") {
				return true;
			}
			if (location.resource === "custom-monster") {
				const monsterId = validateCustomMonsterId(location);
				const row = getDb().get<{ ok: number }>(
					`SELECT 1 AS ok FROM custom_monsters WHERE id = ? LIMIT 1`,
					monsterId,
				);
				return Boolean(row);
			}
			const campaignSlug = validateCampaignSlug(location);
			if (location.resource === "campaign-meta") {
				return storage.campaignExists(campaignSlug);
			}
			if (location.resource === "session") {
				return storage.sessionExists(
					campaignSlug,
					path.basename(String(location.fileName || "")),
				);
			}
			if (location.resource === "entity") {
				const type = safeEntityType(location.entityType);
				const entitySlug = path.basename(String(location.entitySlug || ""));
				const row = getDb().get<{ ok: number }>(
					`SELECT 1 AS ok FROM campaign_entities WHERE campaign_slug = ? AND type = ? AND slug = ?`,
					campaignSlug,
					type,
					entitySlug,
				);
				return Boolean(row);
			}
			if (location.resource === "ai-history") {
				const row = getDb().get<{ ok: number }>(
					`SELECT 1 AS ok FROM ai_responses WHERE scope = ? LIMIT 1`,
					`campaign:${campaignSlug}`,
				);
				return Boolean(row);
			}
			return false;
		},
	});
}

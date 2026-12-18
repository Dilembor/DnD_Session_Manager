import crypto from "node:crypto";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { canonicalizeLegacyHistoryTreesInDb } from "../modules/history/infrastructure/campaignTreeCanonical.ts";
import { replaceImageSlugMapReferences, replaceImageSlugReferences } from "../storage/campaigns.ts";
import { RESERVED_CAMPAIGN_SLUGS } from "../storage/paths.ts";
import type { SqliteDatabase } from "./sqliteClient.ts";
import {
	upsertCampaignFts,
	upsertEntityFts,
	upsertSessionFts,
} from "./searchIndex.ts";

const gunzip = promisify(zlib.gunzip);

export const JSON_TO_SQLITE_MIGRATION_KEY = "json_to_sqlite_v1";

export interface MigrationSkippedFile {
	path: string;
	kind: string;
	error: string;
}

export interface MigrationCounts {
	campaigns: number;
	entities: number;
	sessions: number;
	customMonsters: number;
	favorites: number;
	settings: number;
	aiResponses: number;
	aiChats: number;
	aiPlanJournals: number;
	historyJournals: number;
	historyPending: number;
	historyTombstones: number;
}

export interface MigrationPendingImageMove {
	from: string;
	to: string;
}

export interface MigrationReceipt {
	version: number;
	migrated: boolean;
	reason?: string;
	stage?: "pending_backup" | "completed";
	appliedAt: string;
	backupDir?: string;
	pendingBackupEntries?: string[];
	pendingImageMoves?: MigrationPendingImageMove[];
	skippedFiles?: MigrationSkippedFile[];
	counts: MigrationCounts;
}

export interface MigrateLegacyJsonOptions {
	dataDir: string;
	db: SqliteDatabase;
	normalizeCustomBestiaryMonster?: (monster: Record<string, unknown>) => Record<string, unknown>;
	normalizeSettings?: (settings: Record<string, unknown>) => Record<string, unknown>;
	normalizeAiResponses?: (raw: unknown) => Record<string, unknown>[];
}

const ENTITY_TYPES = ["characters", "npc", "locations"] as const;
const LEGACY_ENTRIES = [
	"campaigns",
	"settings.json",
	"custom-bestiary.json",
	"favorites.json",
	"_aiResponses-bestiary.json",
	"_aiChats-bestiary.json",
	"_applicationChangeHistory.json",
	"_history-pending",
	"_history-tombstones",
	"_ai-plan-pending",
	"_schema.json",
] as const;

async function pathExists(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
	}
}

function stripUpdatedAtFields(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(stripUpdatedAtFields);
	}
	if (!value || typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(([key]) => key !== "updatedAt")
			.map(([key, entryValue]) => [key, stripUpdatedAtFields(entryValue)]),
	);
}

async function readJsonSafe(filePath: string): Promise<unknown> {
	const raw = await fs.readFile(filePath, "utf8");
	return stripUpdatedAtFields(JSON.parse(raw));
}

async function readRawJsonSafe(filePath: string): Promise<unknown> {
	const raw = await fs.readFile(filePath, "utf8");
	return JSON.parse(raw);
}

async function readJsonGzSafe(filePath: string): Promise<unknown> {
	const compressed = await fs.readFile(filePath);
	const raw = (await gunzip(compressed)).toString("utf8");
	return JSON.parse(raw);
}

async function renameWithRetry(oldPath: string, newPath: string, retries = 12, delay = 50): Promise<void> {
	for (let i = 0; i < retries; i++) {
		try {
			await fs.rename(oldPath, newPath);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException)?.code;
			if ((code === "EPERM" || code === "EBUSY" || code === "EACCES") && i < retries - 1) {
				await new Promise((resolve) => setTimeout(resolve, delay * (i + 1)));
				continue;
			}
			throw error;
		}
	}
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function computeDisplayName(entity: Record<string, unknown>, fallbackSlug: string): string {
	const first = typeof entity.firstName === "string" ? entity.firstName : "";
	const last = typeof entity.lastName === "string" ? entity.lastName : "";
	const person = `${first} ${last}`.trim();
	return String(entity.name || person || entity.slug || fallbackSlug || "");
}

function isRestoreArtifactName(name: string): boolean {
	return /^\..+\.history-restore-[a-f0-9]+\.(stage|previous)$/.test(name);
}

function recordSkipped(
	dataDir: string,
	fullPath: string,
	kind: string,
	error: unknown,
	out: MigrationSkippedFile[],
): void {
	const rel = path.relative(dataDir, fullPath).replace(/\\/g, "/") || path.basename(fullPath);
	const message = error instanceof Error ? error.message : String(error);
	out.push({ path: rel, kind, error: message });
}

async function isTraversableDirectory(
	dataDir: string,
	fullPath: string,
	entry: Dirent,
	kind: string,
	visitedRealPaths: Set<string>,
	skippedFiles: MigrationSkippedFile[],
): Promise<boolean> {
	try {
		let isDir = entry.isDirectory();
		if (!isDir) {
			if (!entry.isSymbolicLink()) return false;
			const stats = await fs.stat(fullPath);
			isDir = stats.isDirectory();
			if (!isDir) return false;
		}
		const real = await fs.realpath(fullPath);
		if (visitedRealPaths.has(real)) return false;
		visitedRealPaths.add(real);
		return true;
	} catch (error) {
		if (entry.isSymbolicLink()) {
			recordSkipped(dataDir, fullPath, kind, error, skippedFiles);
		}
		return false;
	}
}

interface CollectedLegacyData {
	campaigns: Array<{
		slug: string;
		meta: Record<string, unknown>;
		entities: Array<{ type: string; slug: string; data: Record<string, unknown> }>;
		sessions: Array<{ fileName: string; data: Record<string, unknown> }>;
		aiResponses: Record<string, unknown>[];
		aiChats: Record<string, unknown>[];
		legacyChatMigrated: boolean;
		changeHistory: Record<string, unknown> | null;
	}>;
	customMonsters: Record<string, unknown>[];
	favorites: Array<{ source: string; name: string }>;
	settings: Record<string, unknown> | null;
	bestiaryAiResponses: Record<string, unknown>[];
	bestiaryAiChats: Record<string, unknown>[];
	bestiaryLegacyChatMigrated: boolean;
	applicationHistory: Record<string, unknown> | null;
	aiPlanJournals: Array<{ id: string; campaign: string; data: Record<string, unknown> }>;
	historyPending: Array<{ scope: string; transactionId: string; key: string; data: unknown }>;
	historyTombstones: Array<{ transactionId: string; key: string; kind: string; data: unknown }>;
	presentEntries: string[];
	skippedFiles: MigrationSkippedFile[];
}

type CollectedCampaign = CollectedLegacyData["campaigns"][number];

function parseAiChatsDoc(raw: unknown): { chats: Record<string, unknown>[]; legacyHistoryMigrated: boolean } {
	if (Array.isArray(raw)) {
		return {
			chats: raw.filter((item): item is Record<string, unknown> => Boolean(asRecord(item))),
			legacyHistoryMigrated: false,
		};
	}
	const record = asRecord(raw);
	if (!record) return { chats: [], legacyHistoryMigrated: false };
	const chats = Array.isArray(record.chats)
		? record.chats.filter((item): item is Record<string, unknown> => Boolean(asRecord(item)))
		: [];
	return {
		chats,
		legacyHistoryMigrated: Boolean(record.legacyHistoryMigrated),
	};
}

function extractAiResponsesList(
	raw: unknown,
	normalizeAiResponses?: (raw: unknown) => Record<string, unknown>[],
): Record<string, unknown>[] {
	if (normalizeAiResponses) {
		return normalizeAiResponses(raw);
	}
	const list = Array.isArray(raw)
		? raw
		: (asRecord(raw)?.responses as unknown[] | undefined) || [];
	return list.filter((item): item is Record<string, unknown> => Boolean(asRecord(item)));
}

async function readPendingHistoryDir(
	dataDir: string,
	pendingRoot: string,
	out: Array<{ scope: string; transactionId: string; key: string; data: unknown }>,
	skippedFiles: MigrationSkippedFile[],
): Promise<void> {
	if (!(await pathExists(pendingRoot))) return;
	const scopeDirs = await fs.readdir(pendingRoot, { withFileTypes: true });
	for (const scopeEntry of scopeDirs) {
		if (!scopeEntry.isDirectory()) continue;
		const scopeDir = path.join(pendingRoot, scopeEntry.name);
		const scope =
			scopeEntry.name === "application"
				? "application"
				: scopeEntry.name.startsWith("campaign-")
					? `campaign:${scopeEntry.name.slice("campaign-".length)}`
					: scopeEntry.name;
		const entries = await fs.readdir(scopeDir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.isFile() && entry.name.endsWith(".json.gz")) {
				const transactionId = entry.name.slice(0, -".json.gz".length);
				const filePath = path.join(scopeDir, entry.name);
				try {
					const data = await readJsonGzSafe(filePath);
					out.push({ scope, transactionId, key: "", data });
				} catch (error) {
					recordSkipped(dataDir, filePath, "history-pending", error, skippedFiles);
				}
			} else if (entry.isDirectory() && entry.name.endsWith(".trees")) {
				const transactionId = entry.name.slice(0, -".trees".length);
				const treeDir = path.join(scopeDir, entry.name);
				const treeFiles = await fs.readdir(treeDir, { withFileTypes: true });
				for (const treeFile of treeFiles) {
					if (!treeFile.isFile() || !treeFile.name.endsWith(".tree.json.gz")) continue;
					const key = treeFile.name.slice(0, -".tree.json.gz".length);
					const filePath = path.join(treeDir, treeFile.name);
					try {
						const data = await readJsonGzSafe(filePath);
						out.push({ scope, transactionId, key, data });
					} catch (error) {
						recordSkipped(dataDir, filePath, "history-pending-tree", error, skippedFiles);
					}
				}
			}
		}
	}
}

async function readTombstonesDir(
	dataDir: string,
	tombstonesRoot: string,
	out: Array<{ transactionId: string; key: string; kind: string; data: unknown }>,
	skippedFiles: MigrationSkippedFile[],
): Promise<void> {
	if (!(await pathExists(tombstonesRoot))) return;
	const txDirs = await fs.readdir(tombstonesRoot, { withFileTypes: true });
	for (const txEntry of txDirs) {
		if (!txEntry.isDirectory()) continue;
		const transactionId = txEntry.name;
		const txDir = path.join(tombstonesRoot, transactionId);
		const files = await fs.readdir(txDir, { withFileTypes: true });
		for (const file of files) {
			if (!file.isFile()) continue;
			const filePath = path.join(txDir, file.name);
			if (file.name.endsWith(".tree.json.gz")) {
				const key = file.name.slice(0, -".tree.json.gz".length);
				try {
					const data = await readJsonGzSafe(filePath);
					out.push({ transactionId, key, kind: "tree", data });
				} catch (error) {
					recordSkipped(dataDir, filePath, "history-tombstone-tree", error, skippedFiles);
				}
			} else if (file.name.endsWith(".json.gz")) {
				const key = file.name.slice(0, -".json.gz".length);
				try {
					const data = await readJsonGzSafe(filePath);
					out.push({ transactionId, key, kind: "snapshot", data });
				} catch (error) {
					recordSkipped(dataDir, filePath, "history-tombstone", error, skippedFiles);
				}
			}
		}
	}
}

async function collectLegacyData(
	dataDir: string,
	options: MigrateLegacyJsonOptions,
): Promise<CollectedLegacyData> {
	const presentEntries: string[] = [];
	for (const name of LEGACY_ENTRIES) {
		if (await pathExists(path.join(dataDir, name))) {
			presentEntries.push(name);
		}
	}

	const collected: CollectedLegacyData = {
		campaigns: [],
		customMonsters: [],
		favorites: [],
		settings: null,
		bestiaryAiResponses: [],
		bestiaryAiChats: [],
		bestiaryLegacyChatMigrated: false,
		applicationHistory: null,
		aiPlanJournals: [],
		historyPending: [],
		historyTombstones: [],
		presentEntries,
		skippedFiles: [],
	};

	if (presentEntries.length === 0) {
		return collected;
	}

	// Settings
	const settingsPath = path.join(dataDir, "settings.json");
	if (await pathExists(settingsPath)) {
		try {
			const raw = asRecord(await readJsonSafe(settingsPath));
			if (raw) {
				collected.settings = options.normalizeSettings ? options.normalizeSettings(raw) : raw;
			}
		} catch (error) {
			recordSkipped(dataDir, settingsPath, "settings", error, collected.skippedFiles);
		}
	}

	// Custom Bestiary
	const bestiaryPath = path.join(dataDir, "custom-bestiary.json");
	if (await pathExists(bestiaryPath)) {
		try {
			const raw = await readJsonSafe(bestiaryPath);
			const rawList = Array.isArray(raw)
				? raw
				: (asRecord(raw)?.monster as unknown[] | undefined) ||
					(asRecord(raw)?.monsters as unknown[] | undefined) ||
					(asRecord(raw)?.results as unknown[] | undefined) ||
					[];
			const seenIds = new Set<string>();
			for (const item of rawList) {
				const record = asRecord(item);
				if (!record) continue;
				const normalized = options.normalizeCustomBestiaryMonster
					? options.normalizeCustomBestiaryMonster(record)
					: { ...record, source: "CUSTOM" };
				const name = String(normalized.name || "").trim();
				if (!name) continue;
				let id = String(normalized.id || crypto.randomUUID());
				if (seenIds.has(id)) id = crypto.randomUUID();
				seenIds.add(id);
				collected.customMonsters.push({ ...normalized, id, name, source: "CUSTOM" });
			}
		} catch (error) {
			recordSkipped(dataDir, bestiaryPath, "custom-bestiary", error, collected.skippedFiles);
		}
	}

	// Favorites
	const favoritesPath = path.join(dataDir, "favorites.json");
	if (await pathExists(favoritesPath)) {
		try {
			const raw = await readJsonSafe(favoritesPath);
			if (Array.isArray(raw)) {
				const seen = new Set<string>();
				for (const item of raw) {
					const rec = asRecord(item);
					if (!rec) continue;
					const source = String(rec.source || "").trim();
					const name = String(rec.name || "").trim();
					if (!source || !name) continue;
					const key = `${source}\u0000${name}`;
					if (seen.has(key)) continue;
					seen.add(key);
					collected.favorites.push({ source, name });
				}
			}
		} catch (error) {
			recordSkipped(dataDir, favoritesPath, "favorites", error, collected.skippedFiles);
		}
	}

	// Bestiary AI responses (canonical + legacy fallback)
	const rootBestiaryAiPath = path.join(dataDir, "_aiResponses-bestiary.json");
	const legacyBestiaryAiPath = path.join(dataDir, "campaigns", "bestiary", "_aiResponses.json");
	const chosenBestiaryAiPath = (await pathExists(rootBestiaryAiPath))
		? rootBestiaryAiPath
		: (await pathExists(legacyBestiaryAiPath))
			? legacyBestiaryAiPath
			: null;
	if (chosenBestiaryAiPath) {
		try {
			collected.bestiaryAiResponses = extractAiResponsesList(
				await readJsonSafe(chosenBestiaryAiPath),
				options.normalizeAiResponses,
			);
		} catch (error) {
			recordSkipped(
				dataDir,
				chosenBestiaryAiPath,
				"bestiary-ai-responses",
				error,
				collected.skippedFiles,
			);
		}
	}

	// Bestiary AI chats
	const bestiaryChatsPath = path.join(dataDir, "_aiChats-bestiary.json");
	if (await pathExists(bestiaryChatsPath)) {
		try {
			const parsed = parseAiChatsDoc(await readRawJsonSafe(bestiaryChatsPath));
			collected.bestiaryAiChats = parsed.chats;
			collected.bestiaryLegacyChatMigrated = parsed.legacyHistoryMigrated;
		} catch (error) {
			recordSkipped(
				dataDir,
				bestiaryChatsPath,
				"bestiary-ai-chats",
				error,
				collected.skippedFiles,
			);
		}
	}

	// Application change history
	const appHistoryPath = path.join(dataDir, "_applicationChangeHistory.json");
	if (await pathExists(appHistoryPath)) {
		try {
			const raw = asRecord(await readRawJsonSafe(appHistoryPath));
			if (raw) collected.applicationHistory = raw;
		} catch (error) {
			recordSkipped(
				dataDir,
				appHistoryPath,
				"application-history",
				error,
				collected.skippedFiles,
			);
		}
	}

	// AI plan pending journals
	const aiPlanPendingDir = path.join(dataDir, "_ai-plan-pending");
	if (await pathExists(aiPlanPendingDir)) {
		const entries = await fs.readdir(aiPlanPendingDir, { withFileTypes: true });
		for (const entry of entries) {
			if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
			const filePath = path.join(aiPlanPendingDir, entry.name);
			try {
				const raw = asRecord(await readRawJsonSafe(filePath));
				if (!raw) continue;
				const id = String(raw.id || decodeURIComponent(entry.name.slice(0, -".json".length)));
				const campaign = String(raw.campaign || "");
				collected.aiPlanJournals.push({ id, campaign, data: raw });
			} catch (error) {
				recordSkipped(dataDir, filePath, "ai-plan-journal", error, collected.skippedFiles);
			}
		}
	}

	await readPendingHistoryDir(
		dataDir,
		path.join(dataDir, "_history-pending"),
		collected.historyPending,
		collected.skippedFiles,
	);
	await readTombstonesDir(
		dataDir,
		path.join(dataDir, "_history-tombstones"),
		collected.historyTombstones,
		collected.skippedFiles,
	);

	// Campaigns
	const campaignsDir = path.join(dataDir, "campaigns");
	if (await pathExists(campaignsDir)) {
		const visitedCampaignRoots = new Set<string>();
		const campaignEntries = await fs.readdir(campaignsDir, { withFileTypes: true });
		for (const entry of campaignEntries) {
			if (isRestoreArtifactName(entry.name)) continue;
			const slug = entry.name;
			const campaignRoot = path.join(campaignsDir, slug);
			if (
				!(await isTraversableDirectory(
					dataDir,
					campaignRoot,
					entry,
					"campaign-directory",
					visitedCampaignRoots,
					collected.skippedFiles,
				))
			) {
				continue;
			}
			const metaPath = path.join(campaignRoot, "_campaign.json");
			if (!(await pathExists(metaPath))) continue;

			let meta: Record<string, unknown> | null = null;
			try {
				meta = asRecord(await readJsonSafe(metaPath));
			} catch (error) {
				recordSkipped(dataDir, metaPath, "campaign-meta", error, collected.skippedFiles);
				continue;
			}
			if (!meta) continue;

			const entities: Array<{ type: string; slug: string; data: Record<string, unknown> }> = [];
			for (const type of ENTITY_TYPES) {
				const typeDir = path.join(campaignRoot, type);
				if (!(await pathExists(typeDir))) continue;
				const visitedEntityDirs = new Set<string>();
				const entityEntries = await fs.readdir(typeDir, { withFileTypes: true });
				for (const entityEntry of entityEntries) {
					const entityDirPath = path.join(typeDir, entityEntry.name);
					if (
						!(await isTraversableDirectory(
							dataDir,
							entityDirPath,
							entityEntry,
							`entity-directory:${type}`,
							visitedEntityDirs,
							collected.skippedFiles,
						))
					) {
						continue;
					}
					const infoPath = path.join(entityDirPath, "info.json");
					if (!(await pathExists(infoPath))) continue;
					try {
						const entityData = asRecord(await readJsonSafe(infoPath));
						if (entityData) {
							entities.push({
								type,
								slug: entityEntry.name,
								data: { ...entityData, slug: entityEntry.name },
							});
						}
					} catch (error) {
						recordSkipped(dataDir, infoPath, `entity:${type}`, error, collected.skippedFiles);
					}
				}
			}

			const sessions: Array<{ fileName: string; data: Record<string, unknown> }> = [];
			const sessionsDir = path.join(campaignRoot, "sessions");
			if (await pathExists(sessionsDir)) {
				const sessionEntries = await fs.readdir(sessionsDir, { withFileTypes: true });
				for (const sessionEntry of sessionEntries) {
					if (!sessionEntry.isFile() || !sessionEntry.name.endsWith(".json")) continue;
					const sessionFilePath = path.join(sessionsDir, sessionEntry.name);
					try {
						const sessionData = asRecord(await readJsonSafe(sessionFilePath));
						if (sessionData) {
							sessions.push({
								fileName: sessionEntry.name,
								data: sessionData,
							});
						}
					} catch (error) {
						recordSkipped(dataDir, sessionFilePath, "session", error, collected.skippedFiles);
					}
				}
			}

			let aiResponses: Record<string, unknown>[] = [];
			const aiResponsesFile = path.join(campaignRoot, "_aiResponses.json");
			if (await pathExists(aiResponsesFile)) {
				try {
					aiResponses = extractAiResponsesList(
						await readJsonSafe(aiResponsesFile),
						options.normalizeAiResponses,
					);
				} catch (error) {
					recordSkipped(
						dataDir,
						aiResponsesFile,
						"campaign-ai-responses",
						error,
						collected.skippedFiles,
					);
					aiResponses = [];
				}
			}

			let aiChats: Record<string, unknown>[] = [];
			let legacyChatMigrated = false;
			const aiChatsFile = path.join(campaignRoot, "_aiChats.json");
			if (await pathExists(aiChatsFile)) {
				try {
					const parsed = parseAiChatsDoc(await readRawJsonSafe(aiChatsFile));
					aiChats = parsed.chats;
					legacyChatMigrated = parsed.legacyHistoryMigrated;
				} catch (error) {
					recordSkipped(
						dataDir,
						aiChatsFile,
						"campaign-ai-chats",
						error,
						collected.skippedFiles,
					);
					aiChats = [];
				}
			}

			let changeHistory: Record<string, unknown> | null = null;
			const changeHistoryFile = path.join(campaignRoot, "_changeHistory.json");
			if (await pathExists(changeHistoryFile)) {
				try {
					changeHistory = asRecord(await readRawJsonSafe(changeHistoryFile));
				} catch (error) {
					recordSkipped(
						dataDir,
						changeHistoryFile,
						"campaign-history",
						error,
						collected.skippedFiles,
					);
					changeHistory = null;
				}
			}

			collected.campaigns.push({
				slug,
				meta: { ...meta, slug },
				entities,
				sessions,
				aiResponses,
				aiChats,
				legacyChatMigrated,
				changeHistory,
			});
		}
	}

	return collected;
}

function emptyCounts(): MigrationCounts {
	return {
		campaigns: 0,
		entities: 0,
		sessions: 0,
		customMonsters: 0,
		favorites: 0,
		settings: 0,
		aiResponses: 0,
		aiChats: 0,
		aiPlanJournals: 0,
		historyJournals: 0,
		historyPending: 0,
		historyTombstones: 0,
	};
}

async function completePendingBackupMove(
	dataDir: string,
	db: SqliteDatabase,
	receipt: MigrationReceipt,
): Promise<MigrationReceipt> {
	const imageMoves = Array.isArray(receipt.pendingImageMoves) ? receipt.pendingImageMoves : [];
	for (const move of imageMoves) {
		const fromSlug = path.basename(String(move?.from || ""));
		const toSlug = path.basename(String(move?.to || ""));
		if (!fromSlug || !toSlug || fromSlug === toSlug) continue;
		const oldImgDir = path.join(dataDir, "images", fromSlug);
		const newImgDir = path.join(dataDir, "images", toSlug);
		if ((await pathExists(oldImgDir)) && !(await pathExists(newImgDir))) {
			await renameWithRetry(oldImgDir, newImgDir);
		}
	}
	const backupDir = receipt.backupDir;
	const entries = Array.isArray(receipt.pendingBackupEntries)
		? receipt.pendingBackupEntries
		: [];
	if (backupDir && entries.length > 0) {
		await fs.mkdir(backupDir, { recursive: true });
		for (const entryName of entries) {
			const sourcePath = path.join(dataDir, entryName);
			const destPath = path.join(backupDir, entryName);
			if (await pathExists(sourcePath)) {
				await renameWithRetry(sourcePath, destPath);
			}
		}
	}
	const completedReceipt: MigrationReceipt = {
		version: receipt.version,
		migrated: receipt.migrated,
		stage: "completed",
		appliedAt: receipt.appliedAt,
		...(backupDir ? { backupDir } : {}),
		...(receipt.skippedFiles?.length ? { skippedFiles: receipt.skippedFiles } : {}),
		counts: receipt.counts,
	};
	db.run(
		`INSERT OR REPLACE INTO schema_meta (key, value_json) VALUES (?, ?)`,
		JSON_TO_SQLITE_MIGRATION_KEY,
		JSON.stringify(completedReceipt),
	);
	return completedReceipt;
}

function rewriteMigratedReservedSlug(
	campaign: CollectedCampaign,
	oldSlug: string,
	newSlug: string,
): CollectedCampaign {
	const rw = <T>(val: T) => replaceImageSlugReferences(val, oldSlug, newSlug);
	return {
		slug: newSlug,
		meta: { ...rw(campaign.meta), slug: newSlug },
		entities: campaign.entities.map((ent) => ({
			...ent,
			data: rw(ent.data),
		})),
		sessions: campaign.sessions.map((sess) => ({
			...sess,
			data: rw(sess.data),
		})),
		aiResponses: campaign.aiResponses.map((entry) => {
			const withImages = rw(entry);
			const next = { ...withImages };
			if (next.path && typeof next.path === "object" && !Array.isArray(next.path)) {
				const p = next.path as Record<string, unknown>;
				if (p.campaign === oldSlug) next.path = { ...p, campaign: newSlug };
			}
			if (
				next.retryPayload &&
				typeof next.retryPayload === "object" &&
				!Array.isArray(next.retryPayload)
			) {
				const retry = next.retryPayload as Record<string, unknown>;
				if (retry.path && typeof retry.path === "object" && !Array.isArray(retry.path)) {
					const rp = retry.path as Record<string, unknown>;
					if (rp.campaign === oldSlug) {
						next.retryPayload = { ...retry, path: { ...rp, campaign: newSlug } };
					}
				}
			}
			if (next.changes && typeof next.changes === "object" && !Array.isArray(next.changes)) {
				const changes = next.changes as Record<string, unknown>;
				if (Array.isArray(changes.resources)) {
					next.changes = {
						...changes,
						resources: changes.resources.map((rawRes) => {
							if (!rawRes || typeof rawRes !== "object" || Array.isArray(rawRes)) {
								return rawRes;
							}
							const res = { ...(rawRes as Record<string, unknown>) };
							if (res.campaign === oldSlug) res.campaign = newSlug;
							if (res.id === `campaign:${oldSlug}`) res.id = `campaign:${newSlug}`;
							if (typeof res.id === "string") {
								if (res.id.startsWith(`session:${oldSlug}:`)) {
									res.id = `session:${newSlug}:${res.id.slice(`session:${oldSlug}:`.length)}`;
								} else if (res.id.startsWith(`entity:${oldSlug}:`)) {
									res.id = `entity:${newSlug}:${res.id.slice(`entity:${oldSlug}:`.length)}`;
								}
							}
							return res;
						}),
					};
				}
			}
			return next;
		}),
		aiChats: campaign.aiChats.map((chat) => {
			const withImages = rw(chat);
			return withImages.campaignSlug === oldSlug
				? { ...withImages, campaignSlug: newSlug }
				: withImages;
		}),
		legacyChatMigrated: campaign.legacyChatMigrated,
		changeHistory: campaign.changeHistory,
	};
}

async function relocateReservedBestiaryCampaigns(
	dataDir: string,
	collected: CollectedLegacyData,
): Promise<MigrationPendingImageMove[]> {
	const usedLower = new Set(collected.campaigns.map((c) => c.slug.toLowerCase()));
	const relocatedSlugMap = new Map<string, string>();
	const pendingImageMoves: MigrationPendingImageMove[] = [];
	for (let i = 0; i < collected.campaigns.length; i += 1) {
		const camp = collected.campaigns[i];
		if (camp.slug.toLowerCase() !== "bestiary") continue;
		const oldSlug = camp.slug;
		let counter = 2;
		let targetSlug = `bestiary-${counter}`;
		while (
			RESERVED_CAMPAIGN_SLUGS.has(targetSlug.toLowerCase()) ||
			usedLower.has(targetSlug.toLowerCase()) ||
			(await pathExists(path.join(dataDir, "images", targetSlug)))
		) {
			counter += 1;
			targetSlug = `bestiary-${counter}`;
		}
		usedLower.add(targetSlug.toLowerCase());
		relocatedSlugMap.set(oldSlug, targetSlug);
		collected.campaigns[i] = rewriteMigratedReservedSlug(camp, oldSlug, targetSlug);
		for (const journal of collected.aiPlanJournals) {
			if (journal.campaign === oldSlug) {
				journal.campaign = targetSlug;
			}
		}
		if (collected.settings) {
			for (const mapKey of ["campaignAiBasePrompts", "campaignImagePromptBasePrompts"] as const) {
				const rawMap = collected.settings[mapKey];
				if (rawMap && typeof rawMap === "object" && !Array.isArray(rawMap)) {
					const nextMap = { ...(rawMap as Record<string, unknown>) };
					if (Object.prototype.hasOwnProperty.call(nextMap, oldSlug)) {
						nextMap[targetSlug] = nextMap[oldSlug];
						delete nextMap[oldSlug];
						collected.settings[mapKey] = nextMap;
					}
				}
			}
		}
		const oldImgDir = path.join(dataDir, "images", oldSlug);
		if (await pathExists(oldImgDir)) {
			pendingImageMoves.push({ from: oldSlug, to: targetSlug });
		}
	}
	if (relocatedSlugMap.size > 0) {
		for (const camp of collected.campaigns) {
			camp.meta = replaceImageSlugMapReferences(camp.meta, relocatedSlugMap);
			for (const ent of camp.entities) {
				ent.data = replaceImageSlugMapReferences(ent.data, relocatedSlugMap);
			}
			for (const sess of camp.sessions) {
				sess.data = replaceImageSlugMapReferences(sess.data, relocatedSlugMap);
			}
			camp.aiResponses = replaceImageSlugMapReferences(camp.aiResponses, relocatedSlugMap);
			camp.aiChats = replaceImageSlugMapReferences(camp.aiChats, relocatedSlugMap);
		}
		collected.customMonsters = replaceImageSlugMapReferences(
			collected.customMonsters,
			relocatedSlugMap,
		);
		collected.bestiaryAiResponses = replaceImageSlugMapReferences(
			collected.bestiaryAiResponses,
			relocatedSlugMap,
		);
		collected.bestiaryAiChats = replaceImageSlugMapReferences(
			collected.bestiaryAiChats,
			relocatedSlugMap,
		);
		if (collected.settings) {
			collected.settings = replaceImageSlugMapReferences(
				collected.settings,
				relocatedSlugMap,
			);
		}
		for (const journal of collected.aiPlanJournals) {
			journal.data = replaceImageSlugMapReferences(journal.data, relocatedSlugMap);
		}
		if (collected.applicationHistory) {
			collected.applicationHistory = replaceImageSlugMapReferences(
				collected.applicationHistory,
				relocatedSlugMap,
			);
		}
	}
	return pendingImageMoves;
}

export async function migrateLegacyJsonToSqlite(
	options: MigrateLegacyJsonOptions,
): Promise<MigrationReceipt> {
	const { dataDir, db } = options;
	const existing = db.get<{ value_json: string }>(
		`SELECT value_json FROM schema_meta WHERE key = ?`,
		JSON_TO_SQLITE_MIGRATION_KEY,
	);
	if (existing) {
		const existingReceipt = JSON.parse(existing.value_json) as MigrationReceipt;
		if (existingReceipt.stage === "pending_backup") {
			return completePendingBackupMove(dataDir, db, existingReceipt);
		}
		return existingReceipt;
	}

	const collected = await collectLegacyData(dataDir, options);
	const pendingImageMoves = await relocateReservedBestiaryCampaigns(dataDir, collected);
	const appliedAt = new Date().toISOString();

	if (collected.presentEntries.length === 0) {
		const freshReceipt: MigrationReceipt = {
			version: 1,
			migrated: false,
			reason: "fresh_install",
			stage: "completed",
			appliedAt,
			counts: emptyCounts(),
		};
		db.run(
			`INSERT OR REPLACE INTO schema_meta (key, value_json) VALUES (?, ?)`,
			JSON_TO_SQLITE_MIGRATION_KEY,
			JSON.stringify(freshReceipt),
		);
		return freshReceipt;
	}

	const counts = emptyCounts();
	const backupStamp = appliedAt.replace(/[:.]/g, "-");
	const backupDir = path.join(dataDir, "_migration-backups", `json-to-sqlite-${backupStamp}`);
	const pendingReceipt: MigrationReceipt = {
		version: 1,
		migrated: true,
		stage: "pending_backup",
		appliedAt,
		backupDir,
		pendingBackupEntries: [...collected.presentEntries],
		...(pendingImageMoves.length > 0 ? { pendingImageMoves } : {}),
		...(collected.skippedFiles.length ? { skippedFiles: collected.skippedFiles } : {}),
		counts,
	};

	db.transaction(() => {
		if (collected.settings) {
			db.run(
				`INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)`,
				"app",
				JSON.stringify(collected.settings),
			);
			counts.settings = 1;
		}

		for (const monster of collected.customMonsters) {
			const id = String(monster.id);
			const name = String(monster.name);
			db.run(
				`INSERT OR REPLACE INTO custom_monsters (id, name, name_normalized, data_json) VALUES (?, ?, ?, ?)`,
				id,
				name,
				name.trim().toLowerCase(),
				JSON.stringify(monster),
			);
			counts.customMonsters += 1;
		}

		for (const fav of collected.favorites) {
			db.run(
				`INSERT OR IGNORE INTO favorites (source, name) VALUES (?, ?)`,
				fav.source,
				fav.name,
			);
			counts.favorites += 1;
		}

		const bestiaryResponseIds = new Set<string>();
		collected.bestiaryAiResponses.forEach((entry, index) => {
			let id = String(entry.id || crypto.randomUUID());
			if (bestiaryResponseIds.has(id)) id = crypto.randomUUID();
			bestiaryResponseIds.add(id);
			const normalizedEntry: Record<string, unknown> = { ...entry, id };
			db.run(
				`INSERT INTO ai_responses (id, scope, position, status, created_at, data_json) VALUES (?, ?, ?, ?, ?, ?)`,
				id,
				"bestiary",
				index,
				String(normalizedEntry.status || "completed"),
				String(normalizedEntry.createdAt || ""),
				JSON.stringify(normalizedEntry),
			);
			counts.aiResponses += 1;
		});

		if (collected.bestiaryAiChats.length > 0 || collected.bestiaryLegacyChatMigrated) {
			db.run(
				`INSERT OR REPLACE INTO ai_chats_meta (scope, legacy_history_migrated) VALUES (?, ?)`,
				"bestiary",
				collected.bestiaryLegacyChatMigrated ? 1 : 0,
			);
		}
		const bestiaryChatIds = new Set<string>();
		for (const chat of collected.bestiaryAiChats) {
			let id = String(chat.id || `chat-${crypto.randomUUID()}`);
			if (bestiaryChatIds.has(id)) id = `chat-${crypto.randomUUID()}`;
			bestiaryChatIds.add(id);
			const normalizedChat: Record<string, unknown> = { ...chat, id };
			const updatedAt = Number(normalizedChat.updatedAt) || Number(normalizedChat.createdAt) || 0;
			db.run(
				`INSERT INTO ai_chats (id, scope, updated_at, data_json) VALUES (?, ?, ?, ?)`,
				id,
				"bestiary",
				updatedAt,
				JSON.stringify(normalizedChat),
			);
			counts.aiChats += 1;
		}

		if (collected.applicationHistory) {
			const version = Number(collected.applicationHistory.version) || 1;
			const revision = Number(collected.applicationHistory.revision) || 0;
			db.run(
				`INSERT OR REPLACE INTO history_journals (scope, version, revision, data_json) VALUES (?, ?, ?, ?)`,
				"application",
				version,
				revision,
				JSON.stringify(collected.applicationHistory),
			);
			counts.historyJournals += 1;
		}

		for (const journal of collected.aiPlanJournals) {
			db.run(
				`INSERT OR REPLACE INTO ai_plan_journals (id, campaign, data_json) VALUES (?, ?, ?)`,
				journal.id,
				journal.campaign,
				JSON.stringify(journal.data),
			);
			counts.aiPlanJournals += 1;
		}

		for (const pending of collected.historyPending) {
			db.run(
				`INSERT OR REPLACE INTO history_pending (scope, transaction_id, key, data_json) VALUES (?, ?, ?, ?)`,
				pending.scope,
				pending.transactionId,
				pending.key,
				JSON.stringify(pending.data),
			);
			counts.historyPending += 1;
		}

		for (const tombstone of collected.historyTombstones) {
			db.run(
				`INSERT OR REPLACE INTO history_tombstones (transaction_id, key, kind, data_json) VALUES (?, ?, ?, ?)`,
				tombstone.transactionId,
				tombstone.key,
				tombstone.kind,
				JSON.stringify(tombstone.data),
			);
			counts.historyTombstones += 1;
		}

		for (const campaign of collected.campaigns) {
			const meta = campaign.meta;
			const id = meta.id == null ? crypto.randomUUID() : String(meta.id);
			const name = String(meta.name || campaign.slug);
			const sortOrder = Number.isFinite(Number(meta.order)) ? Number(meta.order) : 0;
			const completed = meta.completed ? 1 : 0;
			const completedAt = meta.completedAt == null ? null : String(meta.completedAt);
			const createdAt = meta.createdAt == null ? null : String(meta.createdAt);

			db.run(
				`INSERT OR REPLACE INTO campaigns (slug, id, name, sort_order, completed, completed_at, created_at, data_json)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				campaign.slug,
				id,
				name,
				sortOrder,
				completed,
				completedAt,
				createdAt,
				JSON.stringify(meta),
			);
			upsertCampaignFts(db, campaign.slug, meta);
			counts.campaigns += 1;

			for (const entity of campaign.entities) {
				const entityId = entity.data.id == null ? crypto.randomUUID() : String(entity.data.id);
				const entityOrder = Number.isFinite(Number(entity.data.order))
					? Number(entity.data.order)
					: 0;
				const displayName = computeDisplayName(entity.data, entity.slug);
				db.run(
					`INSERT OR REPLACE INTO campaign_entities (campaign_slug, type, slug, id, sort_order, display_name, data_json)
					VALUES (?, ?, ?, ?, ?, ?, ?)`,
					campaign.slug,
					entity.type,
					entity.slug,
					entityId,
					entityOrder,
					displayName,
					JSON.stringify(entity.data),
				);
				upsertEntityFts(db, campaign.slug, entity.type, entity.slug, entity.data);
				counts.entities += 1;
			}

			for (const session of campaign.sessions) {
				const sessionId = session.data.id == null ? crypto.randomUUID() : String(session.data.id);
				const sessionName = String(session.data.name || session.fileName);
				const sessionOrder = Number.isFinite(Number(session.data.order))
					? Number(session.data.order)
					: 0;
				const sessionCreatedAt =
					session.data.createdAt == null ? null : String(session.data.createdAt);
				db.run(
					`INSERT OR REPLACE INTO sessions (campaign_slug, file_name, id, name, sort_order, created_at, data_json)
					VALUES (?, ?, ?, ?, ?, ?, ?)`,
					campaign.slug,
					session.fileName,
					sessionId,
					sessionName,
					sessionOrder,
					sessionCreatedAt,
					JSON.stringify(session.data),
				);
				upsertSessionFts(db, campaign.slug, session.fileName, session.data);
				counts.sessions += 1;
			}

			const scope = `campaign:${campaign.slug}`;
			const campaignResponseIds = new Set<string>();
			campaign.aiResponses.forEach((entry, index) => {
				let entryId = String(entry.id || crypto.randomUUID());
				if (campaignResponseIds.has(entryId)) entryId = crypto.randomUUID();
				campaignResponseIds.add(entryId);
				const normalizedEntry: Record<string, unknown> = { ...entry, id: entryId };
				db.run(
					`INSERT INTO ai_responses (id, scope, position, status, created_at, data_json) VALUES (?, ?, ?, ?, ?, ?)`,
					entryId,
					scope,
					index,
					String(normalizedEntry.status || "completed"),
					String(normalizedEntry.createdAt || ""),
					JSON.stringify(normalizedEntry),
				);
				counts.aiResponses += 1;
			});

			if (campaign.aiChats.length > 0 || campaign.legacyChatMigrated) {
				db.run(
					`INSERT OR REPLACE INTO ai_chats_meta (scope, legacy_history_migrated) VALUES (?, ?)`,
					scope,
					campaign.legacyChatMigrated ? 1 : 0,
				);
			}
			const campaignChatIds = new Set<string>();
			for (const chat of campaign.aiChats) {
				let chatId = String(chat.id || `chat-${crypto.randomUUID()}`);
				if (campaignChatIds.has(chatId)) chatId = `chat-${crypto.randomUUID()}`;
				campaignChatIds.add(chatId);
				const normalizedChat: Record<string, unknown> = { ...chat, id: chatId };
				const updatedAt = Number(normalizedChat.updatedAt) || Number(normalizedChat.createdAt) || 0;
				db.run(
					`INSERT INTO ai_chats (id, scope, updated_at, data_json) VALUES (?, ?, ?, ?)`,
					chatId,
					scope,
					updatedAt,
					JSON.stringify(normalizedChat),
				);
				counts.aiChats += 1;
			}

			if (campaign.changeHistory) {
				const version = Number(campaign.changeHistory.version) || 1;
				const revision = Number(campaign.changeHistory.revision) || 0;
				db.run(
					`INSERT OR REPLACE INTO history_journals (scope, version, revision, data_json) VALUES (?, ?, ?, ?)`,
					scope,
					version,
					revision,
					JSON.stringify(campaign.changeHistory),
				);
				counts.historyJournals += 1;
			}
		}

		canonicalizeLegacyHistoryTreesInDb(db, {
			normalizeAiResponses: options.normalizeAiResponses,
		});

		// Verify counts inside transaction before committing
		const dbCampaigns = db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM campaigns`)?.count ?? 0;
		const dbEntities = db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM campaign_entities`)?.count ?? 0;
		const dbSessions = db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM sessions`)?.count ?? 0;
		const dbMonsters = db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM custom_monsters`)?.count ?? 0;
		if (
			dbCampaigns !== counts.campaigns ||
			dbEntities !== counts.entities ||
			dbSessions !== counts.sessions ||
			dbMonsters !== counts.customMonsters
		) {
			throw new Error("SQLite migration count verification failed.");
		}

		db.run(
			`INSERT OR REPLACE INTO schema_meta (key, value_json) VALUES (?, ?)`,
			JSON_TO_SQLITE_MIGRATION_KEY,
			JSON.stringify(pendingReceipt),
		);
	});

	if (collected.skippedFiles.length > 0) {
		console.warn(
			`[SQLite migration] Skipped ${collected.skippedFiles.length} unreadable legacy file(s):`,
			collected.skippedFiles.map((entry) => `${entry.path} (${entry.kind})`).join(", "),
		);
	}

	return completePendingBackupMove(dataDir, db, pendingReceipt);
}

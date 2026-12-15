import fs from "node:fs/promises";
import path from "node:path";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import { renameWithRetry } from "./paths.ts";

const IMAGE_TX_COMMIT_PREFIX = "image_tx_commit:";
const IMAGE_TX_FILE_RE = /^\.image-tx-(.+)\.json$/;
const ORPHAN_DATA_STAGE_RE = /^\.images-stage-/;
const ORPHAN_IMAGES_STAGE_RE = /^\.import-stage-/;

export interface ImageDirSwapInput {
	mustBeAbsent?: boolean;
	activeDir: string;
	backupDir: string;
	stageDir: string;
	hasReplacement: boolean;
}

export interface ImageDirSwapEntry {
	activeRel: string;
	backupRel: string;
	stageRel: string;
	hadExisting: boolean;
	hasReplacement: boolean;
}

export interface PendingImageTxRecord {
	version: 2;
	token: string;
	swaps: ImageDirSwapEntry[];
}

interface LegacyImageTxRecord {
	token?: unknown;
	activeDir?: unknown;
	backupDir?: unknown;
	stageDir?: unknown;
	hadExisting?: unknown;
}

// A permission or I/O error must never be interpreted as an absent backup.
async function pathExists(target: string): Promise<boolean> {
	try {
		await fs.lstat(target);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

function journalPath(dataDir: string, token: string): string {
	return path.join(dataDir, `.image-tx-${path.basename(token)}.json`);
}

function isContainedRelative(root: string, target: string): string | null {
	const resolvedRoot = path.resolve(root);
	const resolvedTarget = path.resolve(target);
	const rel = path.relative(resolvedRoot, resolvedTarget);
	if (!rel || rel === "." || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
		return null;
	}
	return rel.split(path.sep).join("/");
}

function toContainedRelativePath(dataDir: string, targetPath: string): string {
	const rel = isContainedRelative(dataDir, targetPath);
	if (!rel) {
		throw new Error(`Image transaction path escapes data directory: ${targetPath}`);
	}
	return rel;
}

function resolveContainedPath(dataDir: string, relOrLegacyPath: string): string | null {
	if (!relOrLegacyPath || typeof relOrLegacyPath !== "string") return null;
	const resolvedRoot = path.resolve(dataDir);
	const candidate = path.isAbsolute(relOrLegacyPath)
		? path.resolve(relOrLegacyPath)
		: path.resolve(resolvedRoot, relOrLegacyPath.split("/").join(path.sep));
	return isContainedRelative(resolvedRoot, candidate) ? candidate : null;
}

export function markImageTxCommittedInDb(db: SqliteDatabase, token: string): void {
	db.run(
		`INSERT OR REPLACE INTO schema_meta (key, value_json) VALUES (?, ?)`,
		`${IMAGE_TX_COMMIT_PREFIX}${token}`,
		JSON.stringify({ committedAt: new Date().toISOString() }),
	);
}

export async function beginMultiImageDirSwap(options: {
	dataDir: string;
	token: string;
	items: ImageDirSwapInput[];
}): Promise<PendingImageTxRecord> {
	const { dataDir, token, items } = options;
	const jPath = journalPath(dataDir, token);
	const swaps: ImageDirSwapEntry[] = [];
	const record: PendingImageTxRecord = { version: 2, token, swaps };

	try {
		for (const item of items) {
			const hadExisting = await pathExists(item.activeDir);
			if (hadExisting && item.mustBeAbsent) {
				throw Object.assign(new Error("Image directory appeared during import."), { status: 409 });
			}
			swaps.push({
				activeRel: toContainedRelativePath(dataDir, item.activeDir),
				backupRel: toContainedRelativePath(dataDir, item.backupDir),
				stageRel: toContainedRelativePath(dataDir, item.stageDir),
				hadExisting,
				hasReplacement: Boolean(item.hasReplacement),
			});
		}
		await fs.writeFile(jPath, JSON.stringify(record), "utf8");
	} catch (writeError) {
		for (const { stageDir } of items) {
			if (!isContainedRelative(dataDir, stageDir)) continue;
			await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
		}
		await fs.rm(jPath, { force: true }).catch(() => {});
		throw writeError;
	}

	try {
		for (let i = 0; i < swaps.length; i += 1) {
			const item = items[i];
			const swap = swaps[i];
			if (swap.hadExisting) {
				await renameWithRetry(item.activeDir, item.backupDir);
			}
			if (swap.hasReplacement && (await pathExists(item.stageDir))) {
				if (item.mustBeAbsent && (await pathExists(item.activeDir))) {
					throw Object.assign(new Error("Image directory appeared during import."), { status: 409 });
				}
				await renameWithRetry(item.stageDir, item.activeDir);
			}
		}
	} catch (swapError) {
		await rollbackImageDirSwap(dataDir, record).catch(() => {});
		throw swapError;
	}

	return record;
}

export async function beginImageDirSwap(options: {
	dataDir: string;
	token: string;
	activeDir: string;
	backupDir: string;
	stageDir: string;
	hasReplacement: boolean;
}): Promise<PendingImageTxRecord> {
	const { dataDir, token, activeDir, backupDir, stageDir, hasReplacement } = options;
	return beginMultiImageDirSwap({
		dataDir,
		token,
		items: [{ activeDir, backupDir, stageDir, hasReplacement }],
	});
}

export async function rollbackImageDirSwap(
	dataDir: string,
	record: PendingImageTxRecord,
): Promise<boolean> {
	let fullyRolledBack = true;
	const unusedStages: string[] = [];

	for (let i = record.swaps.length - 1; i >= 0; i -= 1) {
		const swap = record.swaps[i];
		const activeDir = resolveContainedPath(dataDir, swap.activeRel);
		const backupDir = resolveContainedPath(dataDir, swap.backupRel);
		const stageDir = resolveContainedPath(dataDir, swap.stageRel);
		if (!activeDir || !backupDir || !stageDir) {
			fullyRolledBack = false;
			continue;
		}

		const backupPresent = swap.hadExisting && (await pathExists(backupDir));
		let activeCleared = true;
		// An unconsumed stage belongs to a swap that never installed its files.
		const installed = !swap.hadExisting && swap.hasReplacement && !(await pathExists(stageDir));
		if ((backupPresent || installed) && (await pathExists(activeDir))) {
			try {
				await fs.rm(activeDir, { recursive: true, force: true });
			} catch {
				activeCleared = false;
				fullyRolledBack = false;
			}
		}
		if (backupPresent && activeCleared) {
			try {
				await renameWithRetry(backupDir, activeDir);
			} catch {
				fullyRolledBack = false;
			}
		}
		// Keep unconsumed stages as evidence until the rollback journal is retired.
		unusedStages.push(stageDir);
	}

	if (fullyRolledBack) {
		try {
			await fs.rm(journalPath(dataDir, record.token), { force: true });
			for (const stage of unusedStages) {
				await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
			}
		} catch {
			fullyRolledBack = false;
		}
	}
	return fullyRolledBack;
}

async function cleanupBackupAndJournal(
	dataDir: string,
	db: SqliteDatabase,
	record: PendingImageTxRecord,
): Promise<void> {
	let allDirsCleared = true;
	for (const swap of record.swaps) {
		const backupDir = resolveContainedPath(dataDir, swap.backupRel);
		const stageDir = resolveContainedPath(dataDir, swap.stageRel);
		if (backupDir && (await pathExists(backupDir))) {
			try {
				await fs.rm(backupDir, { recursive: true, force: true });
			} catch {
				allDirsCleared = false;
			}
		}
		if (stageDir && (await pathExists(stageDir))) {
			try {
				await fs.rm(stageDir, { recursive: true, force: true });
			} catch {
				allDirsCleared = false;
			}
		}
	}
	if (!allDirsCleared) return;

	await fs.rm(journalPath(dataDir, record.token), { force: true });
	await db.asyncTransaction(async () => {
		db.run(
			`DELETE FROM schema_meta WHERE key = ?`,
			`${IMAGE_TX_COMMIT_PREFIX}${record.token}`,
		);
	});
}

export async function finalizeImageDirSwap(
	dataDir: string,
	db: SqliteDatabase,
	record: PendingImageTxRecord,
): Promise<void> {
	// The commit is durable. Keep the marker until its journal is gone.
	await cleanupBackupAndJournal(dataDir, db, record).catch(() => {});
}

function parseJournalRecord(dataDir: string, rawJson: unknown): PendingImageTxRecord | null {
	if (!rawJson || typeof rawJson !== "object" || Array.isArray(rawJson)) return null;
	const rec = rawJson as Partial<PendingImageTxRecord> & LegacyImageTxRecord;
	if (!rec.token || typeof rec.token !== "string") return null;

	if (rec.version === 2 && Array.isArray(rec.swaps)) {
		const swaps: ImageDirSwapEntry[] = [];
		for (const item of rec.swaps) {
			if (!item || typeof item !== "object") return null;
			const activePath = resolveContainedPath(dataDir, String(item.activeRel || ""));
			const backupPath = resolveContainedPath(dataDir, String(item.backupRel || ""));
			const stagePath = resolveContainedPath(dataDir, String(item.stageRel || ""));
			if (!activePath || !backupPath || !stagePath) return null;
			swaps.push({
				activeRel: toContainedRelativePath(dataDir, activePath),
				backupRel: toContainedRelativePath(dataDir, backupPath),
				stageRel: toContainedRelativePath(dataDir, stagePath),
				hadExisting: Boolean(item.hadExisting),
				hasReplacement: item.hasReplacement !== false,
			});
		}
		return { version: 2, token: rec.token, swaps };
	}

	if (
		typeof rec.activeDir === "string" &&
		typeof rec.backupDir === "string" &&
		typeof rec.stageDir === "string"
	) {
		const activePath = resolveContainedPath(dataDir, rec.activeDir);
		const backupPath = resolveContainedPath(dataDir, rec.backupDir);
		const stagePath = resolveContainedPath(dataDir, rec.stageDir);
		if (!activePath || !backupPath || !stagePath) return null;
		return {
			version: 2,
			token: rec.token,
			swaps: [
				{
					activeRel: toContainedRelativePath(dataDir, activePath),
					backupRel: toContainedRelativePath(dataDir, backupPath),
					stageRel: toContainedRelativePath(dataDir, stagePath),
					hadExisting: Boolean(rec.hadExisting),
					hasReplacement: true,
				},
			],
		};
	}

	return null;
}

export async function recoverPendingImageTransactions(
	dataDir: string,
	db: SqliteDatabase,
): Promise<void> {
	let entries: string[] = [];
	try {
		entries = await fs.readdir(dataDir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
		throw error;
	}

	const pendingMarkers = new Set<string>();
	const referencedStageDirs = new Set<string>();
	for (const name of entries) {
		const match = IMAGE_TX_FILE_RE.exec(name);
		if (!match) continue;
		const fullPath = path.join(dataDir, name);

		let rawText: string;
		try {
			rawText = await fs.readFile(fullPath, "utf8");
		} catch (readError) {
			if ((readError as NodeJS.ErrnoException)?.code === "ENOENT") continue;
			throw readError;
		}

		let parsed: PendingImageTxRecord | null = null;
		try {
			parsed = parseJournalRecord(dataDir, JSON.parse(rawText));
		} catch {
			parsed = null;
		}

		if (!parsed) {
			await fs.rm(fullPath, { force: true }).catch(() => {});
			continue;
		}

		for (const swap of parsed.swaps) {
			const absStage = resolveContainedPath(dataDir, swap.stageRel);
			if (absStage) referencedStageDirs.add(path.resolve(absStage));
		}

		const committed = db.get<{ ok: number }>(
			`SELECT 1 AS ok FROM schema_meta WHERE key = ?`,
			`${IMAGE_TX_COMMIT_PREFIX}${parsed.token}`,
		);
		if (committed) {
			pendingMarkers.add(`${IMAGE_TX_COMMIT_PREFIX}${parsed.token}`);
			await finalizeImageDirSwap(dataDir, db, parsed);
		} else if (!(await rollbackImageDirSwap(dataDir, parsed))) {
			throw new Error(`Image rollback incomplete: ${name}. Retry recovery before writing.`);
		}
	}

	// A crash or a busy database can leave a marker after its journal was removed.
	const stale = db.all<{ key: string }>("SELECT key FROM schema_meta WHERE key GLOB ?", IMAGE_TX_COMMIT_PREFIX + "*")
		.filter(({ key }) => !pendingMarkers.has(key));
	if (stale.length) {
		await db.asyncTransaction(async () => {
			for (const { key } of stale) db.run("DELETE FROM schema_meta WHERE key = ?", key);
		});
	}

	for (const name of entries) {
		if (!ORPHAN_DATA_STAGE_RE.test(name)) continue;
		const fullPath = path.join(dataDir, name);
		if (referencedStageDirs.has(path.resolve(fullPath))) continue;
		await fs.rm(fullPath, { recursive: true, force: true }).catch(() => {});
	}

	const imagesDir = path.join(dataDir, "images");
	try {
		const imgEntries = await fs.readdir(imagesDir);
		for (const name of imgEntries) {
			if (!ORPHAN_IMAGES_STAGE_RE.test(name)) continue;
			const fullPath = path.join(imagesDir, name);
			if (referencedStageDirs.has(path.resolve(fullPath))) continue;
			await fs.rm(fullPath, { recursive: true, force: true }).catch(() => {});
		}
	} catch {
		// images directory may not exist yet on fresh install
	}
}

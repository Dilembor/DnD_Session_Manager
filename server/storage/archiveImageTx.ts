import fs from "node:fs/promises";
import path from "node:path";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import { exists as pathExists, renameWithRetry } from "./paths.ts";

const IMAGE_TX_COMMIT_PREFIX = "image_tx_commit:";
const IMAGE_TX_FILE_RE = /^\.image-tx-(.+)\.json$/;
const ORPHAN_STAGE_DIR_RE = /^\.images-stage-/;

export interface PendingImageTxRecord {
	token: string;
	activeDir: string;
	backupDir: string;
	stageDir: string;
	hadExisting: boolean;
}

function journalPath(dataDir: string, token: string): string {
	return path.join(dataDir, `.image-tx-${path.basename(token)}.json`);
}

export function markImageTxCommittedInDb(db: SqliteDatabase, token: string): void {
	db.run(
		`INSERT OR REPLACE INTO schema_meta (key, value_json) VALUES (?, ?)`,
		`${IMAGE_TX_COMMIT_PREFIX}${token}`,
		JSON.stringify({ committedAt: new Date().toISOString() }),
	);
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
	const hadExisting = await pathExists(activeDir);
	const record: PendingImageTxRecord = {
		token,
		activeDir,
		backupDir,
		stageDir,
		hadExisting,
	};
	const jPath = journalPath(dataDir, token);
	await fs.writeFile(jPath, JSON.stringify(record), "utf8");

	try {
		if (hadExisting) {
			await renameWithRetry(activeDir, backupDir);
		}
		if (hasReplacement && (await pathExists(stageDir))) {
			await renameWithRetry(stageDir, activeDir);
		}
	} catch (error) {
		await rollbackImageDirSwap(dataDir, record).catch(() => {});
		throw error;
	}
	return record;
}

export async function rollbackImageDirSwap(
	dataDir: string,
	record: PendingImageTxRecord,
): Promise<void> {
	const backupPresent = record.hadExisting && (await pathExists(record.backupDir));
	if ((backupPresent || !record.hadExisting) && (await pathExists(record.activeDir))) {
		await fs.rm(record.activeDir, { recursive: true, force: true }).catch(() => {});
	}
	if (backupPresent) {
		await renameWithRetry(record.backupDir, record.activeDir).catch(() => {});
	}
	if (await pathExists(record.stageDir)) {
		await fs.rm(record.stageDir, { recursive: true, force: true }).catch(() => {});
	}
	await fs.rm(journalPath(dataDir, record.token), { force: true }).catch(() => {});
}

async function cleanupBackupAndJournal(
	dataDir: string,
	db: SqliteDatabase,
	record: PendingImageTxRecord,
): Promise<void> {
	let backupCleared = true;
	if (await pathExists(record.backupDir)) {
		try {
			await fs.rm(record.backupDir, { recursive: true, force: true });
		} catch {
			backupCleared = false;
		}
	}
	if (await pathExists(record.stageDir)) {
		await fs.rm(record.stageDir, { recursive: true, force: true }).catch(() => {});
	}
	if (backupCleared) {
		await fs.rm(journalPath(dataDir, record.token), { force: true }).catch(() => {});
		db.run(
			`DELETE FROM schema_meta WHERE key = ?`,
			`${IMAGE_TX_COMMIT_PREFIX}${record.token}`,
		);
	}
}

export async function finalizeImageDirSwap(
	dataDir: string,
	db: SqliteDatabase,
	record: PendingImageTxRecord,
): Promise<void> {
	await cleanupBackupAndJournal(dataDir, db, record);
}

export async function recoverPendingImageTransactions(
	dataDir: string,
	db: SqliteDatabase,
): Promise<void> {
	let entries: string[] = [];
	try {
		entries = await fs.readdir(dataDir);
	} catch {
		return;
	}

	const referencedStageDirs = new Set<string>();
	for (const name of entries) {
		const match = IMAGE_TX_FILE_RE.exec(name);
		if (!match) continue;
		const fullPath = path.join(dataDir, name);
		let parsed: PendingImageTxRecord | null = null;
		try {
			const raw = await fs.readFile(fullPath, "utf8");
			const data = JSON.parse(raw) as Partial<PendingImageTxRecord>;
			if (data?.token && data.activeDir && data.backupDir && data.stageDir) {
				parsed = {
					token: String(data.token),
					activeDir: String(data.activeDir),
					backupDir: String(data.backupDir),
					stageDir: String(data.stageDir),
					hadExisting: Boolean(data.hadExisting),
				};
			}
		} catch {
			parsed = null;
		}
		if (!parsed) {
			await fs.rm(fullPath, { force: true }).catch(() => {});
			continue;
		}
		referencedStageDirs.add(path.resolve(parsed.stageDir));
		const committed = db.get<{ ok: number }>(
			`SELECT 1 AS ok FROM schema_meta WHERE key = ?`,
			`${IMAGE_TX_COMMIT_PREFIX}${parsed.token}`,
		);
		if (committed) {
			await cleanupBackupAndJournal(dataDir, db, parsed);
		} else {
			await rollbackImageDirSwap(dataDir, parsed);
		}
	}

	for (const name of entries) {
		if (!ORPHAN_STAGE_DIR_RE.test(name)) continue;
		const fullPath = path.join(dataDir, name);
		if (referencedStageDirs.has(path.resolve(fullPath))) continue;
		await fs.rm(fullPath, { recursive: true, force: true }).catch(() => {});
	}
}

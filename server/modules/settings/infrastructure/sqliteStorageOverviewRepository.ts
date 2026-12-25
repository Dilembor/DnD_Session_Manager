import fs from "node:fs/promises";
import path from "node:path";
import type { SqliteStorage } from "../../../storage.ts";

async function getDirectoryBytes(dirPath: string): Promise<number> {
	let entries;
	try {
		entries = await fs.readdir(dirPath, { withFileTypes: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
		throw error;
	}

	let total = 0;
	for (const entry of entries) {
		const entryPath = path.join(dirPath, entry.name);
		let stats;
		try {
			stats = await fs.lstat(entryPath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		if (stats.isDirectory()) {
			total += await getDirectoryBytes(entryPath);
		} else if (stats.isFile()) {
			total += stats.size;
		}
	}
	return total;
}

async function getFileBytes(filePath: string): Promise<number> {
	try {
		const stats = await fs.stat(filePath);
		return stats.isFile() ? stats.size : 0;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
		throw error;
	}
}

function utf8Bytes(value: string | null | undefined): number {
	return value ? Buffer.byteLength(value, "utf8") : 0;
}

export function createSqliteStorageOverviewRepository(storage: SqliteStorage) {
	function scopeForSlug(slug: string): string {
		return slug === "bestiary" ? "bestiary" : `campaign:${slug}`;
	}

	async function readAiHistoryMetric(slug: string): Promise<{ bytes: number; entryCount: number }> {
		const db = storage.getDb();
		const scope = scopeForSlug(slug);
		const responses = await storage.readAiResponses(slug);
		const responsesCount = Array.isArray(responses) ? responses.length : 0;
		const responseStats =
			responsesCount > 0
				? await storage.getAiResponsesStorageStats(slug)
				: { bytes: 0 };

		const chatRows = db.all<{ data_json: string }>(
			`SELECT data_json FROM ai_chats WHERE scope = ?`,
			scope,
		);
		let chatsBytes = 0;
		for (const row of chatRows) {
			chatsBytes += utf8Bytes(row.data_json);
		}
		const planRows = db.all<{ data_json: string }>(
			`SELECT data_json FROM ai_plan_journals WHERE campaign = ?`,
			slug,
		);
		let planBytes = 0;
		for (const row of planRows) {
			planBytes += utf8Bytes(row.data_json);
		}
		return {
			bytes: (Number(responseStats?.bytes) || 0) + chatsBytes + planBytes,
			entryCount: responsesCount + chatRows.length,
		};
	}

	function countHistoryJournalEntries(dataJson: string | null | undefined): number {
		if (!dataJson) return 0;
		try {
			const doc = JSON.parse(dataJson) as { past?: unknown[]; future?: unknown[] };
			const pastCount = Array.isArray(doc?.past) ? doc.past.length : 0;
			const futureCount = Array.isArray(doc?.future) ? doc.future.length : 0;
			return pastCount + futureCount;
		} catch {
			return 0;
		}
	}

	function readCampaignUndoRedoMetric(slug: string): { bytes: number; entryCount: number } {
		const db = storage.getDb();
		const scope = `campaign:${slug}`;
		const pendingScope = `campaign-${slug}`;
		const journalRow = db.get<{ data_json: string }>(
			`SELECT data_json FROM history_journals WHERE scope = ?`,
			scope,
		);
		const pendingRows = db.all<{ data_json: string }>(
			`SELECT data_json FROM history_pending WHERE scope = ? OR scope = ?`,
			scope,
			pendingScope,
		);
		const journalBytes = utf8Bytes(journalRow?.data_json);
		let pendingBytes = 0;
		for (const row of pendingRows) pendingBytes += utf8Bytes(row.data_json);
		return {
			bytes: journalBytes + pendingBytes,
			entryCount: countHistoryJournalEntries(journalRow?.data_json),
		};
	}

	function readApplicationUndoRedoMetric(): {
		bytes: number;
		tombstonesBytes: number;
		entryCount: number;
	} {
		const db = storage.getDb();
		const journalRow = db.get<{ data_json: string }>(
			`SELECT data_json FROM history_journals WHERE scope = ?`,
			"application",
		);
		const pendingRows = db.all<{ data_json: string }>(
			`SELECT data_json FROM history_pending WHERE scope = ?`,
			"application",
		);
		const tombstoneRows = db.all<{ data_json: string }>(
			`SELECT data_json FROM history_tombstones`,
		);
		const appFileBytes = utf8Bytes(journalRow?.data_json);
		let appPendingBytes = 0;
		for (const row of pendingRows) appPendingBytes += utf8Bytes(row.data_json);
		let tombstonesBytes = 0;
		for (const row of tombstoneRows) tombstonesBytes += utf8Bytes(row.data_json);
		return {
			bytes: appFileBytes + tombstonesBytes + appPendingBytes,
			tombstonesBytes,
			entryCount: countHistoryJournalEntries(journalRow?.data_json),
		};
	}

	async function readStorageOverview() {
		const db = storage.getDb();
		const slugs = await storage.listExportableCampaignSlugs();

		const campaignsWithOrder: Array<{
			slug: string;
			name: string;
			order: number;
			contentBytes: number;
			imagesBytes: number;
			aiHistory: { bytes: number; entryCount: number };
			undoRedo: { bytes: number; entryCount: number };
			totalBytes: number;
		}> = [];

		for (const slug of slugs) {
			const campRow = db.get<{ name: string; sort_order: number; data_json: string }>(
				`SELECT name, sort_order, data_json FROM campaigns WHERE slug = ?`,
				slug,
			);
			if (!campRow) continue;
			let contentBytes = utf8Bytes(campRow.data_json);
			for (const row of db.all<{ data_json: string }>(
				`SELECT data_json FROM campaign_entities WHERE campaign_slug = ?`,
				slug,
			)) {
				contentBytes += utf8Bytes(row.data_json);
			}
			for (const row of db.all<{ data_json: string }>(
				`SELECT data_json FROM sessions WHERE campaign_slug = ?`,
				slug,
			)) {
				contentBytes += utf8Bytes(row.data_json);
			}

			const imagesBytes = await getDirectoryBytes(path.join(storage.IMAGES_DIR, slug));
			const aiHistory = await readAiHistoryMetric(slug);
			const undoRedo = readCampaignUndoRedoMetric(slug);
			const rawOrder = Number(campRow.sort_order);
			campaignsWithOrder.push({
				slug,
				name: String(campRow.name || slug),
				order: Number.isFinite(rawOrder) ? rawOrder : 0,
				contentBytes,
				imagesBytes,
				aiHistory,
				undoRedo,
				totalBytes: contentBytes + imagesBytes + aiHistory.bytes + undoRedo.bytes,
			});
		}

		campaignsWithOrder.sort(
			(left, right) =>
				left.order - right.order || left.name.localeCompare(right.name),
		);

		const campaigns = campaignsWithOrder.map(
			({ order: _order, ...campaign }) => campaign,
		);

		const bestiaryAi = await readAiHistoryMetric("bestiary");
		const appUndoRedo = readApplicationUndoRedoMetric();
		const totalImagesBytes = await getDirectoryBytes(storage.IMAGES_DIR);
		const generalImagesBytes = await getDirectoryBytes(
			path.join(storage.IMAGES_DIR, "general"),
		);

		const migrationBackupsBytes = await getDirectoryBytes(
			path.join(storage.DATA_DIR, "_migration-backups"),
		);
		let appDataBytes = migrationBackupsBytes;
		for (const row of db.all<{ data_json: string }>(`SELECT data_json FROM custom_monsters`)) {
			appDataBytes += utf8Bytes(row.data_json);
		}
		for (const row of db.all<{ value_json: string }>(`SELECT value_json FROM settings`)) {
			appDataBytes += utf8Bytes(row.value_json);
		}
		for (const row of db.all<{ source: string; name: string }>(`SELECT source, name FROM favorites`)) {
			appDataBytes += utf8Bytes(row.source) + utf8Bytes(row.name);
		}
		for (const row of db.all<{ data_json: string }>(`SELECT data_json FROM encounter_templates`)) {
			appDataBytes += utf8Bytes(row.data_json);
		}
		for (const row of db.all<{ key: string; value_json: string }>(`SELECT key, value_json FROM schema_meta`)) {
			appDataBytes += utf8Bytes(row.key) + utf8Bytes(row.value_json);
		}
		const activePlanScopes = new Set(["bestiary", ...slugs]);
		for (const row of db.all<{ campaign: string; data_json: string }>(
			`SELECT campaign, data_json FROM ai_plan_journals`,
		)) {
			if (!activePlanScopes.has(row.campaign)) {
				appDataBytes += utf8Bytes(row.data_json);
			}
		}

		const databaseBytes =
			(await getFileBytes(storage.DB_PATH)) +
			(await getFileBytes(`${storage.DB_PATH}-wal`)) +
			(await getFileBytes(`${storage.DB_PATH}-shm`));

		let contentBytes = 0;
		let campaignsAiBytes = 0;
		let campaignsAiCount = 0;
		let campaignsUndoBytes = 0;
		let campaignsUndoCount = 0;
		for (const campaign of campaigns) {
			contentBytes += campaign.contentBytes;
			campaignsAiBytes += campaign.aiHistory.bytes;
			campaignsAiCount += campaign.aiHistory.entryCount;
			campaignsUndoBytes += campaign.undoRedo.bytes;
			campaignsUndoCount += campaign.undoRedo.entryCount;
		}

		const aiHistory = {
			bytes: campaignsAiBytes + bestiaryAi.bytes,
			entryCount: campaignsAiCount + bestiaryAi.entryCount,
			campaignsBytes: campaignsAiBytes,
			campaignsEntryCount: campaignsAiCount,
			bestiaryBytes: bestiaryAi.bytes,
			bestiaryEntryCount: bestiaryAi.entryCount,
		};
		const undoRedo = {
			bytes: appUndoRedo.bytes + campaignsUndoBytes,
			entryCount: appUndoRedo.entryCount + campaignsUndoCount,
			applicationBytes: appUndoRedo.bytes,
			applicationEntryCount: appUndoRedo.entryCount,
			tombstonesBytes: appUndoRedo.tombstonesBytes,
			campaignsBytes: campaignsUndoBytes,
			campaignsEntryCount: campaignsUndoCount,
		};

		const project = {
			contentBytes,
			imagesBytes: totalImagesBytes,
			generalImagesBytes,
			appDataBytes,
			databaseBytes,
			migrationBackupsBytes,
			aiHistory,
			undoRedo,
			totalBytes:
				contentBytes +
				totalImagesBytes +
				appDataBytes +
				aiHistory.bytes +
				undoRedo.bytes,
		};

		return { project, campaigns };
	}

	async function campaignExists(slug: string): Promise<boolean> {
		return storage.campaignExists(slug);
	}

	async function clearScopeChats(scope: string): Promise<void> {
		const db = storage.getDb();
		await db.waitForIdle();
		db.transaction(() => {
			db.run(`DELETE FROM ai_chats WHERE scope = ?`, scope);
			db.run(`DELETE FROM ai_chats_meta WHERE scope = ?`, scope);
		});
	}

	async function clearCampaignAiHistory(slug: string): Promise<void> {
		await storage.clearAiResponses(slug);
		await clearScopeChats(`campaign:${slug}`);
		const db = storage.getDb();
		await db.waitForIdle();
		db.run(`DELETE FROM ai_plan_journals WHERE campaign = ?`, slug);
	}

	async function clearBestiaryAiHistory(): Promise<void> {
		await storage.clearAiResponses("bestiary");
		await clearScopeChats("bestiary");
		const db = storage.getDb();
		await db.waitForIdle();
		db.run(`DELETE FROM ai_plan_journals WHERE campaign = ?`, "bestiary");
	}

	async function clearAllAiHistory(): Promise<void> {
		await clearBestiaryAiHistory();
		const slugs = await storage.listExportableCampaignSlugs();
		for (const slug of slugs) {
			await clearCampaignAiHistory(slug);
		}
	}

	return Object.freeze({
		readStorageOverview,
		campaignExists,
		clearCampaignAiHistory,
		clearBestiaryAiHistory,
		clearAllAiHistory,
	});
}

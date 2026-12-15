import crypto from "node:crypto";
import type { SqliteDatabase } from "../../../db/sqliteClient.ts";
import { normalizeSavedAiResponsesList } from "../../../storage/aiResponses.ts";
import { stripUpdatedAtFields } from "../../../storage/paths.ts";

export const TREE_ARCHIVE_VERSION = 1;

export interface TreeLocation {
	resource: "campaign-directory" | "campaign-images" | "general-images";
	campaignSlug?: string;
}

export interface TreeEntry {
	path: string;
	type: "directory" | "file" | "symlink";
	data?: string;
	target?: string;
}

export interface TreeArchive {
	version: number;
	location: TreeLocation;
	exists: boolean;
	fingerprint: string | null;
	entries: TreeEntry[];
}

export function compareTreeEntries(left: TreeEntry, right: TreeEntry): number {
	if (left.path < right.path) return -1;
	if (left.path > right.path) return 1;
	return 0;
}

function updateFingerprintPart(hash: crypto.Hash, value: string | Buffer): void {
	const buffer = Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8");
	hash.update(String(buffer.length));
	hash.update(":");
	hash.update(buffer);
	hash.update(";");
}

export function fingerprintTreeEntries(entries: TreeEntry[]): string {
	const hash = crypto.createHash("sha256");
	updateFingerprintPart(hash, `history-tree-v${TREE_ARCHIVE_VERSION}`);
	for (const entry of entries) {
		updateFingerprintPart(hash, entry.type);
		updateFingerprintPart(hash, entry.path);
		if (entry.type === "file") {
			updateFingerprintPart(hash, Buffer.from(entry.data || "", "base64"));
		} else if (entry.type === "symlink") {
			updateFingerprintPart(hash, Buffer.from(entry.target || "", "base64"));
		}
	}
	return hash.digest("hex");
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function encodeJsonFileEntry(relPath: string, value: unknown): TreeEntry {
	return {
		path: relPath,
		type: "file",
		data: Buffer.from(JSON.stringify(value), "utf8").toString("base64"),
	};
}

function parseJsonEntry(entry: TreeEntry): unknown {
	const text = Buffer.from(entry.data || "", "base64").toString("utf8");
	return JSON.parse(text);
}

export function canonicalizeCampaignTreeArchive(
	rawArchive: unknown,
	options: {
		normalizeAiResponses?: (raw: unknown) => Record<string, unknown>[];
	} = {},
): {
	archive: TreeArchive;
	oldFingerprint: string | null;
	newFingerprint: string | null;
	changed: boolean;
} | null {
	const record = asRecord(rawArchive);
	if (!record || record.version !== TREE_ARCHIVE_VERSION) return null;
	const location = asRecord(record.location);
	if (!location || location.resource !== "campaign-directory") return null;
	if (!record.exists) return null;
	const slug = typeof location.campaignSlug === "string" ? location.campaignSlug : "";
	if (!slug || !Array.isArray(record.entries) || typeof record.fingerprint !== "string") {
		return null;
	}

	const rawEntries = record.entries as TreeEntry[];
	const sortedRaw = [...rawEntries].sort(compareTreeEntries);
	if (fingerprintTreeEntries(sortedRaw) !== record.fingerprint) {
		return null;
	}

	let meta: Record<string, unknown> | null = null;
	const entities: Array<{ type: string; slug: string; data: Record<string, unknown> }> = [];
	const sessions: Array<{ fileName: string; data: Record<string, unknown> }> = [];
	let aiResponses: Record<string, unknown>[] = [];
	let aiChats: Record<string, unknown>[] = [];
	let legacyHistoryMigrated = false;
	let hasChatDoc = false;

	const normalizeResponses =
		options.normalizeAiResponses ||
		((raw: unknown) => normalizeSavedAiResponsesList(raw, () => crypto.randomUUID()));

	try {
		for (const entry of sortedRaw) {
			if (!entry || entry.type !== "file") continue;
			if (entry.path === "_campaign.json") {
				const parsed = asRecord(stripUpdatedAtFields(parseJsonEntry(entry)));
				if (parsed) {
					meta = { ...parsed, slug };
				}
				continue;
			}
			const entityMatch = /^(characters|npc|locations)\/([^/]+)\/info\.json$/.exec(entry.path);
			if (entityMatch) {
				const [, type, entitySlug] = entityMatch;
				const parsed = asRecord(stripUpdatedAtFields(parseJsonEntry(entry)));
				if (parsed) {
					entities.push({
						type,
						slug: entitySlug,
						data: { ...parsed, slug: entitySlug },
					});
				}
				continue;
			}
			if (entry.path.startsWith("sessions/") && entry.path.endsWith(".json")) {
				const fileName = entry.path.slice("sessions/".length);
				if (!fileName.includes("/")) {
					const parsed = asRecord(stripUpdatedAtFields(parseJsonEntry(entry)));
					if (parsed) {
						sessions.push({ fileName, data: parsed });
					}
				}
				continue;
			}
			if (entry.path === "_aiResponses.json") {
				const parsed = stripUpdatedAtFields(parseJsonEntry(entry));
				aiResponses = normalizeResponses(parsed);
				continue;
			}
			if (entry.path === "_aiChats.json") {
				const rawDoc = parseJsonEntry(entry);
				const seenChatIds = new Set<string>();
				let list: Record<string, unknown>[] = [];
				if (Array.isArray(rawDoc)) {
					list = rawDoc.filter((item): item is Record<string, unknown> => Boolean(asRecord(item)));
				} else {
					const docObj = asRecord(rawDoc);
					if (docObj) {
						legacyHistoryMigrated = Boolean(docObj.legacyHistoryMigrated);
						list = Array.isArray(docObj.chats)
							? docObj.chats.filter((item): item is Record<string, unknown> =>
									Boolean(asRecord(item)),
								)
							: [];
					}
				}
				aiChats = list
					.map((chat) => {
						let chatId = String(chat.id || `chat-${crypto.randomUUID()}`);
						if (seenChatIds.has(chatId)) chatId = `chat-${crypto.randomUUID()}`;
						seenChatIds.add(chatId);
						return { ...chat, id: chatId };
					})
					.sort((left, right) => {
						const lId = String(left.id);
						const rId = String(right.id);
						return lId < rId ? -1 : lId > rId ? 1 : 0;
					});
				hasChatDoc = aiChats.length > 0 || legacyHistoryMigrated;
			}
		}
	} catch {
		return null;
	}

	if (
		!meta &&
		entities.length === 0 &&
		sessions.length === 0 &&
		aiResponses.length === 0 &&
		!hasChatDoc
	) {
		return null;
	}

	const entries: TreeEntry[] = [{ path: "", type: "directory" }];
	if (meta) {
		entries.push(encodeJsonFileEntry("_campaign.json", meta));
	}
	if (entities.length > 0) {
		const seenTypes = new Set<string>();
		entities.sort((left, right) =>
			left.type !== right.type
				? left.type < right.type
					? -1
					: 1
				: left.slug < right.slug
					? -1
					: left.slug > right.slug
						? 1
						: 0,
		);
		for (const entity of entities) {
			if (!seenTypes.has(entity.type)) {
				seenTypes.add(entity.type);
				entries.push({ path: entity.type, type: "directory" });
			}
			entries.push({ path: `${entity.type}/${entity.slug}`, type: "directory" });
			entries.push(encodeJsonFileEntry(`${entity.type}/${entity.slug}/info.json`, entity.data));
		}
	}
	if (sessions.length > 0) {
		entries.push({ path: "sessions", type: "directory" });
		sessions.sort((left, right) =>
			left.fileName < right.fileName ? -1 : left.fileName > right.fileName ? 1 : 0,
		);
		for (const session of sessions) {
			entries.push(encodeJsonFileEntry(`sessions/${session.fileName}`, session.data));
		}
	}
	if (aiResponses.length > 0) {
		entries.push(encodeJsonFileEntry("_aiResponses.json", aiResponses));
	}
	if (hasChatDoc) {
		entries.push(
			encodeJsonFileEntry("_aiChats.json", {
				version: 2,
				legacyHistoryMigrated,
				chats: aiChats,
			}),
		);
	}

	entries.sort(compareTreeEntries);
	const newFingerprint = fingerprintTreeEntries(entries);
	const canonicalArchive: TreeArchive = {
		version: TREE_ARCHIVE_VERSION,
		location: { resource: "campaign-directory", campaignSlug: slug },
		exists: true,
		fingerprint: newFingerprint,
		entries,
	};

	return {
		archive: canonicalArchive,
		oldFingerprint: record.fingerprint,
		newFingerprint,
		changed: newFingerprint !== record.fingerprint,
	};
}

function replaceFingerprintsInValue(
	value: unknown,
	fingerprintMap: Map<string, string>,
): { value: unknown; changed: boolean } {
	if (Array.isArray(value)) {
		let anyChanged = false;
		const next = value.map((item) => {
			const res = replaceFingerprintsInValue(item, fingerprintMap);
			if (res.changed) anyChanged = true;
			return res.value;
		});
		return { value: anyChanged ? next : value, changed: anyChanged };
	}
	if (!value || typeof value !== "object") {
		return { value, changed: false };
	}
	let anyChanged = false;
	const entries = Object.entries(value as Record<string, unknown>).map(([key, entryVal]) => {
		if (key === "fingerprint" && typeof entryVal === "string" && fingerprintMap.has(entryVal)) {
			const replacement = fingerprintMap.get(entryVal)!;
			if (replacement !== entryVal) {
				anyChanged = true;
				return [key, replacement] as const;
			}
		}
		const nested = replaceFingerprintsInValue(entryVal, fingerprintMap);
		if (nested.changed) anyChanged = true;
		return [key, nested.value] as const;
	});
	return {
		value: anyChanged ? Object.fromEntries(entries) : value,
		changed: anyChanged,
	};
}

export function canonicalizeLegacyHistoryTreesInDb(
	db: SqliteDatabase,
	options: {
		normalizeAiResponses?: (raw: unknown) => Record<string, unknown>[];
	} = {},
): number {
	const fingerprintMap = new Map<string, string>();
	let updatedTrees = 0;

	const treeTombstones = db.all<{
		transaction_id: string;
		key: string;
		data_json: string;
	}>(`SELECT transaction_id, key, data_json FROM history_tombstones WHERE kind = 'tree'`);

	for (const row of treeTombstones) {
		try {
			const parsed = JSON.parse(row.data_json);
			const result = canonicalizeCampaignTreeArchive(parsed, options);
			if (!result || !result.changed || !result.oldFingerprint || !result.newFingerprint) {
				continue;
			}
			fingerprintMap.set(result.oldFingerprint, result.newFingerprint);
			db.run(
				`UPDATE history_tombstones SET data_json = ? WHERE transaction_id = ? AND key = ? AND kind = 'tree'`,
				JSON.stringify(result.archive),
				row.transaction_id,
				row.key,
			);
			updatedTrees += 1;
		} catch {
			// Skip unparseable tree tombstone.
		}
	}

	const pendingTrees = db.all<{
		scope: string;
		transaction_id: string;
		key: string;
		data_json: string;
	}>(`SELECT scope, transaction_id, key, data_json FROM history_pending WHERE key != ''`);

	for (const row of pendingTrees) {
		try {
			const parsed = JSON.parse(row.data_json);
			const result = canonicalizeCampaignTreeArchive(parsed, options);
			if (!result || !result.changed || !result.oldFingerprint || !result.newFingerprint) {
				continue;
			}
			fingerprintMap.set(result.oldFingerprint, result.newFingerprint);
			db.run(
				`UPDATE history_pending SET data_json = ? WHERE scope = ? AND transaction_id = ? AND key = ?`,
				JSON.stringify(result.archive),
				row.scope,
				row.transaction_id,
				row.key,
			);
			updatedTrees += 1;
		} catch {
			// Skip unparseable pending tree.
		}
	}

	if (fingerprintMap.size > 0) {
		const appJournal = db.get<{ data_json: string }>(
			`SELECT data_json FROM history_journals WHERE scope = 'application'`,
		);
		if (appJournal) {
			try {
				const parsed = JSON.parse(appJournal.data_json);
				const updated = replaceFingerprintsInValue(parsed, fingerprintMap);
				if (updated.changed) {
					db.run(
						`UPDATE history_journals SET data_json = ? WHERE scope = 'application'`,
						JSON.stringify(updated.value),
					);
				}
			} catch {
				// Ignore malformed application journal.
			}
		}

		const appPendingRows = db.all<{
			scope: string;
			transaction_id: string;
			key: string;
			data_json: string;
		}>(`SELECT scope, transaction_id, key, data_json FROM history_pending WHERE key = ''`);
		for (const row of appPendingRows) {
			try {
				const parsed = JSON.parse(row.data_json);
				const updated = replaceFingerprintsInValue(parsed, fingerprintMap);
				if (updated.changed) {
					db.run(
						`UPDATE history_pending SET data_json = ? WHERE scope = ? AND transaction_id = ? AND key = ?`,
						JSON.stringify(updated.value),
						row.scope,
						row.transaction_id,
						row.key,
					);
				}
			} catch {
				// Ignore malformed pending entry.
			}
		}
	}

	return updatedTrees;
}

import fs from "node:fs";
import path from "node:path";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import type { StoragePaths } from "./paths.ts";

export type BuiltInRandomTableKey = "player-questions" | "random-encounters";

export interface StoredRandomTable {
	id: string;
	name: string;
	items: string[];
	sortOrder: number;
	builtInKey: BuiltInRandomTableKey | null;
	createdAt?: string;
}

export interface RandomTableRecord extends StoredRandomTable {
	isBuiltIn: boolean;
	isCustomized: boolean;
}

export const MAX_RANDOM_TABLE_ITEMS = 500;
export const MAX_RANDOM_TABLE_ITEM_LENGTH = 2000;
export const MAX_RANDOM_TABLE_NAME_LENGTH = 120;
const SEEDED_META_KEY = "random_tables_seeded";

interface BuiltInTableDescriptor {
	id: string;
	builtInKey: BuiltInRandomTableKey;
	sortOrder: number;
	file: string;
	names: Record<"uk" | "en", string>;
}

const BUILT_IN_TABLES: readonly BuiltInTableDescriptor[] = Object.freeze([
	{
		id: "builtin-player-questions",
		builtInKey: "player-questions",
		sortOrder: 0,
		file: "questions.json",
		names: {
			uk: "Питання до гравців",
			en: "Player questions",
		},
	},
	{
		id: "builtin-random-encounters",
		builtInKey: "random-encounters",
		sortOrder: 1,
		file: "random-encounters.json",
		names: {
			uk: "Рандомні енкаунтери",
			en: "Random encounters",
		},
	},
]);

const BUILT_IN_BY_ID = new Map(BUILT_IN_TABLES.map((entry) => [entry.id, entry]));
const BUILT_IN_BY_KEY = new Map(BUILT_IN_TABLES.map((entry) => [entry.builtInKey, entry]));

export function normalizeBuiltInKey(value: unknown): BuiltInRandomTableKey | null {
	if (value === "player-questions" || value === "random-encounters") return value;
	return null;
}

export function findBuiltInDescriptor(idOrKey: unknown): BuiltInTableDescriptor | null {
	const value = String(idOrKey || "").trim();
	return BUILT_IN_BY_ID.get(value) || BUILT_IN_BY_KEY.get(value as BuiltInRandomTableKey) || null;
}

function normalizeLanguageKey(language?: unknown): "uk" | "en" {
	return String(language || "uk").trim().toLowerCase().startsWith("en") ? "en" : "uk";
}

export function normalizeRandomTableName(value: unknown): string {
	return String(value ?? "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, MAX_RANDOM_TABLE_NAME_LENGTH);
}

export function normalizeRandomTableItems(items: unknown): string[] {
	if (!Array.isArray(items)) return [];
	const normalized: string[] = [];
	for (const entry of items) {
		const text = String(entry ?? "").trim().slice(0, MAX_RANDOM_TABLE_ITEM_LENGTH);
		if (!text) continue;
		normalized.push(text);
		if (normalized.length >= MAX_RANDOM_TABLE_ITEMS) break;
	}
	return normalized;
}

function resolveLocalizedCatalog(
	catalog: unknown,
	language?: unknown,
): string[] {
	if (Array.isArray(catalog)) return normalizeRandomTableItems(catalog);
	if (!catalog || typeof catalog !== "object") return [];
	const rec = catalog as Record<string, unknown>;
	const langKey = normalizeLanguageKey(language);
	const raw =
		(Array.isArray(rec[langKey]) && rec[langKey].length > 0 ? rec[langKey] : null) ||
		(Array.isArray(rec.en) && rec.en.length > 0 ? rec.en : null) ||
		(Array.isArray(rec.uk) && rec.uk.length > 0 ? rec.uk : null) ||
		Object.values(rec).find((val) => Array.isArray(val) && val.length > 0) ||
		[];
	return normalizeRandomTableItems(raw);
}

function parseRow(row: {
	id: string;
	name: string;
	sort_order: number;
	built_in_key: string | null;
	data_json: string;
}): StoredRandomTable {
	let parsed: Record<string, unknown> = {};
	try {
		const candidate = JSON.parse(row.data_json);
		if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
			parsed = candidate as Record<string, unknown>;
		}
	} catch {
		parsed = {};
	}
	const builtInKey = normalizeBuiltInKey(row.built_in_key ?? parsed.builtInKey);
	return {
		id: String(row.id),
		name: normalizeRandomTableName(row.name || parsed.name),
		items: normalizeRandomTableItems(parsed.items),
		sortOrder: Number.isFinite(Number(row.sort_order)) ? Number(row.sort_order) : 0,
		builtInKey,
		...(typeof parsed.createdAt === "string" && parsed.createdAt
			? { createdAt: parsed.createdAt }
			: {}),
	};
}

export function normalizeStoredRandomTableInput(
	raw: unknown,
	fallbackId: () => string,
	fallbackOrder = 0,
): StoredRandomTable | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const rec = raw as Record<string, unknown>;
	const descriptor = findBuiltInDescriptor(rec.builtInKey ?? rec.id);
	const id = String(rec.id || descriptor?.id || fallbackId()).trim();
	if (!id) return null;
	const name = normalizeRandomTableName(rec.name);
	if (!name) return null;
	const sortOrder = Number.isFinite(Number(rec.sortOrder))
		? Math.trunc(Number(rec.sortOrder))
		: descriptor?.sortOrder ?? fallbackOrder;
	return {
		id,
		name,
		items: normalizeRandomTableItems(rec.items),
		sortOrder,
		builtInKey: descriptor?.builtInKey ?? null,
		...(typeof rec.createdAt === "string" && rec.createdAt
			? { createdAt: rec.createdAt }
			: {}),
	};
}

export interface RandomTablesStorageDeps {
	getDb: () => SqliteDatabase;
	paths: StoragePaths;
	getCreateId: () => () => string;
}

export function createRandomTablesStorage(deps: RandomTablesStorageDeps) {
	const { getDb, paths, getCreateId } = deps;
	const catalogCache = new Map<string, unknown>();

	function loadBuiltInCatalogSync(descriptor: BuiltInTableDescriptor): unknown {
		if (catalogCache.has(descriptor.file)) {
			return catalogCache.get(descriptor.file);
		}
		const filePath = path.join(paths.ROOT_DIR, "database", descriptor.file);
		try {
			const raw = fs.readFileSync(filePath, "utf8");
			const parsed = JSON.parse(raw) as unknown;
			catalogCache.set(descriptor.file, parsed);
			return parsed;
		} catch {
			return { uk: [], en: [] };
		}
	}

	function resolveSeedLanguage(language?: string): "uk" | "en" {
		if (language) return normalizeLanguageKey(language);
		const appSettings = getDb().get<{ value_json: string }>(
			`SELECT value_json FROM settings WHERE key = ?`,
			"app",
		);
		if (appSettings?.value_json) {
			try {
				const parsed = JSON.parse(appSettings.value_json) as { language?: unknown };
				if (typeof parsed?.language === "string" && parsed.language.trim()) {
					return normalizeLanguageKey(parsed.language);
				}
			} catch {
				// Fallback to Ukrainian default
			}
		}
		return "uk";
	}

	function ensureSeeded(language?: string): void {
		const db = getDb();
		const marker = db.get<{ value_json: string }>(
			`SELECT value_json FROM schema_meta WHERE key = ?`,
			SEEDED_META_KEY,
		);
		if (marker) return;

		const langKey = resolveSeedLanguage(language);
		db.transaction(() => {
			const existingMarker = db.get<{ value_json: string }>(
				`SELECT value_json FROM schema_meta WHERE key = ?`,
				SEEDED_META_KEY,
			);
			if (existingMarker) return;
			for (const descriptor of BUILT_IN_TABLES) {
				const existing = db.get<{ id: string }>(
					`SELECT id FROM random_tables WHERE id = ? OR built_in_key = ?`,
					descriptor.id,
					descriptor.builtInKey,
				);
				if (existing) continue;
				const catalog = loadBuiltInCatalogSync(descriptor);
				const items = resolveLocalizedCatalog(catalog, langKey);
				const dataJson = JSON.stringify({ items });
				db.run(
					`INSERT INTO random_tables (id, name, sort_order, built_in_key, data_json)
					 VALUES (?, ?, ?, ?, ?)`,
					descriptor.id,
					descriptor.names[langKey],
					descriptor.sortOrder,
					descriptor.builtInKey,
					dataJson,
				);
			}
			db.run(
				`INSERT OR REPLACE INTO schema_meta (key, value_json) VALUES (?, ?)`,
				SEEDED_META_KEY,
				"true",
			);
		});
	}

	async function readStoredRandomTables(language?: string): Promise<StoredRandomTable[]> {
		ensureSeeded(language);
		const rows = getDb().all<{
			id: string;
			name: string;
			sort_order: number;
			built_in_key: string | null;
			data_json: string;
		}>(
			`SELECT id, name, sort_order, built_in_key, data_json
			 FROM random_tables
			 ORDER BY sort_order ASC, rowid ASC`,
		);
		return rows.map(parseRow);
	}

	async function writeStoredRandomTables(
		tables: StoredRandomTable[],
	): Promise<StoredRandomTable[]> {
		const db = getDb();
		const createId = getCreateId();
		const normalized: StoredRandomTable[] = [];
		const seenIds = new Set<string>();
		for (const [index, raw] of (Array.isArray(tables) ? tables : []).entries()) {
			const item = normalizeStoredRandomTableInput(raw, createId, index);
			if (!item) continue;
			if (seenIds.has(item.id)) continue;
			seenIds.add(item.id);
			normalized.push(item);
		}
		db.transaction(() => {
			db.run(`DELETE FROM random_tables`);
			for (const table of normalized) {
				const dataJson = JSON.stringify({
					items: table.items,
					...(table.createdAt ? { createdAt: table.createdAt } : {}),
				});
				db.run(
					`INSERT INTO random_tables (id, name, sort_order, built_in_key, data_json)
					 VALUES (?, ?, ?, ?, ?)`,
					table.id,
					table.name,
					table.sortOrder,
					table.builtInKey,
					dataJson,
				);
			}
			db.run(
				`INSERT OR REPLACE INTO schema_meta (key, value_json) VALUES (?, ?)`,
				SEEDED_META_KEY,
				"true",
			);
		});
		return readStoredRandomTables();
	}

	async function upsertRandomTable(table: StoredRandomTable): Promise<StoredRandomTable> {
		ensureSeeded();
		const db = getDb();
		const createId = getCreateId();
		const normalized = normalizeStoredRandomTableInput(table, createId, table.sortOrder);
		if (!normalized) {
			throw Object.assign(new Error("Invalid random table data."), { status: 400 });
		}
		const dataJson = JSON.stringify({
			items: normalized.items,
			...(normalized.createdAt ? { createdAt: normalized.createdAt } : {}),
		});
		db.run(
			`INSERT OR REPLACE INTO random_tables (id, name, sort_order, built_in_key, data_json)
			 VALUES (?, ?, ?, ?, ?)`,
			normalized.id,
			normalized.name,
			normalized.sortOrder,
			normalized.builtInKey,
			dataJson,
		);
		return normalized;
	}

	async function deleteRandomTableRow(id: string): Promise<boolean> {
		ensureSeeded();
		const tableId = String(id || "").trim();
		if (!tableId) return false;
		const existing = getDb().get<{ id: string }>(
			`SELECT id FROM random_tables WHERE id = ?`,
			tableId,
		);
		if (!existing) return false;
		getDb().run(`DELETE FROM random_tables WHERE id = ?`, tableId);
		return true;
	}

	async function listRandomTables(language?: string): Promise<RandomTableRecord[]> {
		const stored = await readStoredRandomTables(language);
		return stored.map((row) => ({
			...row,
			isBuiltIn: false,
			isCustomized: false,
		}));
	}

	async function getRandomTable(
		id: string,
		language?: string,
	): Promise<RandomTableRecord | null> {
		const target = String(id || "").trim();
		if (!target) return null;
		const tables = await listRandomTables(language);
		return tables.find((table) => table.id === target) || null;
	}

	return {
		readStoredRandomTables,
		writeStoredRandomTables,
		listRandomTables,
		getRandomTable,
		upsertRandomTable,
		deleteRandomTableRow,
	};
}

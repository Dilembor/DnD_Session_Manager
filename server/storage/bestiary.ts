import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import {
	CUSTOM_BESTIARY_SOURCE,
	exists as pathExists,
	hasOwn,
	readJson as defaultReadJson,
	type StoragePaths,
} from "./paths.ts";

const require = createRequire(import.meta.url);
const {
	calculateDiceFormulaAverage,
	stripMentionBrackets,
} = require("../../shared/bestiaryUtils.cjs") as {
	calculateDiceFormulaAverage: (formula: unknown) => number | null;
	stripMentionBrackets: <T>(value: T) => T;
};

type MonsterRecord = Record<string, unknown>;

function normalizeCustomBestiaryStringEntry(entry: string): MonsterRecord | null {
	const text = entry.trim();
	return text ? { name: "", entries: [text] } : null;
}

function getCustomBestiaryEntryContent(entry: MonsterRecord): unknown {
	return entry.text || entry.description || entry.content;
}

function getCustomBestiaryEntryEntries(entry: MonsterRecord): unknown[] {
	if (Array.isArray(entry.entries)) return entry.entries;
	if (!getCustomBestiaryEntryContent(entry)) return [];
	return [String(getCustomBestiaryEntryContent(entry))];
}

function normalizeCustomBestiaryEntry(entry: unknown): MonsterRecord | null {
	if (typeof entry === "string") {
		return normalizeCustomBestiaryStringEntry(entry);
	}
	if (!entry || typeof entry !== "object") return null;
	const record = entry as MonsterRecord;
	return {
		...record,
		name: String(record.name || record.title || "").trim(),
		entries: getCustomBestiaryEntryEntries(record),
	};
}

function normalizeCustomBestiaryEntryList(value: unknown): MonsterRecord[] {
	return (Array.isArray(value) ? value : [])
		.map(normalizeCustomBestiaryEntry)
		.filter((entry): entry is MonsterRecord => Boolean(entry) && (entry!.entries as unknown[]).length > 0);
}

function normalizeStoredCustomBestiaryHpAverage(value: unknown): number {
	const parsed = Number.parseInt(String(value), 10);
	return Number.isFinite(parsed) ? Math.max(1, parsed) : 1;
}

function normalizeCustomBestiaryHp(monster: MonsterRecord): void {
	const hp = monster.hp;
	if (!hp || typeof hp !== "object" || Array.isArray(hp)) return;
	const nextHp: MonsterRecord = { ...(hp as MonsterRecord) };
	monster.hp = nextHp;
	const average = calculateDiceFormulaAverage(nextHp.formula);
	if (average !== null) {
		nextHp.average = average;
		return;
	}
	if (hasOwn(nextHp, "average")) {
		nextHp.average = normalizeStoredCustomBestiaryHpAverage(nextHp.average);
	}
}

export function createNormalizeCustomBestiaryMonster(getCreateId: () => () => string) {
	return function normalizeCustomBestiaryMonster(monster: MonsterRecord): MonsterRecord {
		const createId = getCreateId();
		const next = stripMentionBrackets({
			...monster,
			id: String(monster.id || createId()),
			name: String(monster.name || monster.title || "").trim(),
			source: CUSTOM_BESTIARY_SOURCE,
		}) as MonsterRecord;
		normalizeCustomBestiaryHp(next);
		if (next.spellcasting && !Array.isArray(next.spellcasting)) {
			next.spellcasting = [next.spellcasting];
		}
		for (const key of ["trait", "action", "bonus", "reaction", "legendary"]) {
			if (next[key] === undefined) continue;
			const entries = normalizeCustomBestiaryEntryList(next[key]);
			if (entries.length > 0) {
				next[key] = entries;
			} else {
				delete next[key];
			}
		}
		return next;
	};
}

function addMonstersToBestiaryIndex(
	index: Map<string, MonsterRecord>,
	monsters: MonsterRecord[],
	fallbackSource = "",
): void {
	for (const monster of monsters) {
		if (!monster?.name) continue;
		const monsterSource = String(monster.source || fallbackSource).toUpperCase();
		const key = `${String(monster.name).trim().toLowerCase()}|${monsterSource}`;
		index.set(key, { ...monster, source: monsterSource });
	}
}

function getBestiaryMonsters(data: unknown): MonsterRecord[] {
	if (Array.isArray(data)) return data as MonsterRecord[];
	if (!data || typeof data !== "object") return [];
	const record = data as Record<string, unknown>;
	return ((record.monster || record.monsters || record.results || []) as MonsterRecord[]);
}

export function createBestiaryStorage(deps: {
	getDb: () => SqliteDatabase;
	paths: StoragePaths;
	getCreateId: () => () => string;
	getReadJson?: () => (filePath: string) => Promise<unknown>;
	getExists?: () => (filePath: string) => Promise<boolean>;
}) {
	const { getDb, paths, getCreateId } = deps;
	const readJsonFn = () => (deps.getReadJson ? deps.getReadJson() : defaultReadJson);
	const existsFn = () => (deps.getExists ? deps.getExists() : pathExists);
	const normalizeCustomBestiaryMonster = createNormalizeCustomBestiaryMonster(getCreateId);

	async function readCustomBestiaryMonsters(): Promise<MonsterRecord[]> {
		const db = getDb();
		const rows = db.all<{ data_json: string }>(
			`SELECT data_json FROM custom_monsters`,
		);
		const monsters: MonsterRecord[] = rows.map((row) => ({
			...(JSON.parse(row.data_json) as MonsterRecord),
			source: CUSTOM_BESTIARY_SOURCE,
		}));
		monsters.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
		return monsters;
	}

	async function readCustomBestiary(): Promise<MonsterRecord> {
		const monster = await readCustomBestiaryMonsters();
		if (monster.length === 0) {
			return { monster: [] };
		}
		return {
			_meta: {
				sources: [
					{
						json: CUSTOM_BESTIARY_SOURCE,
						abbreviation: CUSTOM_BESTIARY_SOURCE,
						full: "Custom",
					},
				],
			},
			monster,
		};
	}

	async function writeCustomBestiaryMonsters(monsters: unknown): Promise<MonsterRecord[]> {
		const createId = getCreateId();
		const seenIds = new Set<string>();
		const normalized = (Array.isArray(monsters) ? monsters : [])
			.filter((monster): monster is MonsterRecord => Boolean(monster) && typeof monster === "object")
			.map((monster) => {
				const normalizedMonster = normalizeCustomBestiaryMonster(monster);
				if (seenIds.has(String(normalizedMonster.id))) {
					normalizedMonster.id = createId();
				}
				seenIds.add(String(normalizedMonster.id));
				return normalizedMonster;
			})
			.filter((monster) => Boolean(monster.name))
			.sort((a, b) => String(a.name).localeCompare(String(b.name)));

		const db = getDb();
		await db.waitForIdle();
		db.transaction(() => {
			db.run(`DELETE FROM custom_monsters`);
			for (const monster of normalized) {
				const name = String(monster.name);
				db.run(
					`INSERT INTO custom_monsters (id, name, name_normalized, data_json) VALUES (?, ?, ?, ?)`,
					String(monster.id),
					name,
					name.trim().toLowerCase(),
					JSON.stringify(monster),
				);
			}
		});
		return normalized;
	}

	async function readFavorites(): Promise<Array<{ source: string; name: string }>> {
		const rows = getDb().all<{ source: string; name: string }>(
			`SELECT source, name FROM favorites ORDER BY rowid ASC`,
		);
		return rows.map((row) => ({ source: row.source, name: row.name }));
	}

	async function writeFavorites(favorites: unknown): Promise<void> {
		const list = Array.isArray(favorites) ? favorites : [];
		const db = getDb();
		await db.waitForIdle();
		db.transaction(() => {
			db.run(`DELETE FROM favorites`);
			for (const item of list) {
				if (!item || typeof item !== "object") continue;
				const rec = item as Record<string, unknown>;
				const source = String(rec.source || "");
				const name = String(rec.name || "");
				if (!source && !name) continue;
				db.run(
					`INSERT OR IGNORE INTO favorites (source, name) VALUES (?, ?)`,
					source,
					name,
				);
			}
		});
	}

	async function getBestiaryIndex(): Promise<Map<string, MonsterRecord>> {
		const customMonsters = await readCustomBestiaryMonsters();
		const exists = existsFn();
		const readJson = readJsonFn();
		const index = new Map<string, MonsterRecord>();
		if (!(await exists(paths.BESTIARY_DIR))) {
			addMonstersToBestiaryIndex(index, customMonsters, CUSTOM_BESTIARY_SOURCE);
			return index;
		}
		const allPath = path.join(paths.BESTIARY_DIR, "all.json");
		if (await exists(allPath)) {
			const data = await readJson(allPath);
			addMonstersToBestiaryIndex(index, getBestiaryMonsters(data));
			addMonstersToBestiaryIndex(index, customMonsters, CUSTOM_BESTIARY_SOURCE);
			return index;
		}
		const entries = await fs.readdir(paths.BESTIARY_DIR, { withFileTypes: true });
		for (const entry of entries) {
			if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
			if (["all.json", "index.json", "legendarygroups.json"].includes(entry.name)) continue;
			const data = await readJson(path.join(paths.BESTIARY_DIR, entry.name));
			const metaSources = (data as { _meta?: { sources?: Array<{ json?: string }> } })?._meta?.sources;
			const fallback = path.parse(entry.name).name.replace(/^bestiary-/i, "");
			const source = String(metaSources?.[0]?.json || fallback).toUpperCase();
			addMonstersToBestiaryIndex(index, getBestiaryMonsters(data), source);
		}
		addMonstersToBestiaryIndex(index, customMonsters, CUSTOM_BESTIARY_SOURCE);
		return index;
	}

	return {
		normalizeCustomBestiaryMonster,
		readCustomBestiary,
		readCustomBestiaryMonsters,
		writeCustomBestiaryMonsters,
		readFavorites,
		writeFavorites,
		getBestiaryIndex,
	};
}

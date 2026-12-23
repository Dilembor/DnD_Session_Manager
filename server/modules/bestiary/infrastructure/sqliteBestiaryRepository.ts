import fs from "node:fs/promises";
import path from "node:path";
import {
	createBestiaryRepositoryPort,
	type BestiaryRepository,
	type FavoriteMonsterRef,
	type MonsterRecord,
} from "../application/ports/bestiaryRepository.ts";
import type { SqliteStorage } from "../../../storage.ts";

function extractMonsters(data: unknown): MonsterRecord[] {
	if (Array.isArray(data)) return data as MonsterRecord[];
	if (!data || typeof data !== "object") return [];
	const record = data as Record<string, unknown>;
	return (record.monster || record.monsters || record.results || []) as MonsterRecord[];
}

export function createSqliteBestiaryRepository(
	storage: SqliteStorage,
): Readonly<BestiaryRepository> {
	return createBestiaryRepositoryPort({
		transaction: (work) => storage.getDb().asyncTransaction(work),
		getIndex: () => storage.getBestiaryIndex() as Promise<Map<string, MonsterRecord>>,
		readCustomMonsters: () =>
			storage.readCustomBestiaryMonsters() as Promise<MonsterRecord[]>,
		writeCustomMonsters: (monsters: MonsterRecord[]) =>
			storage.writeCustomBestiaryMonsters(monsters),
		readFavorites: () =>
			storage.readFavorites() as Promise<FavoriteMonsterRef[]>,
		writeFavorites: (favorites: FavoriteMonsterRef[]) =>
			storage.writeFavorites(favorites),
		readAllMonsters: async () => {
			const filePath = path.join(storage.BESTIARY_DIR, "all.json");
			if (!(await storage.exists(filePath))) return { exists: false, monsters: [] };
			return {
				exists: true,
				monsters: extractMonsters(await storage.readJson(filePath)),
			};
		},
		listSourceFiles: async () => {
			if (!(await storage.exists(storage.BESTIARY_DIR))) return [];
			const entries = await fs.readdir(storage.BESTIARY_DIR, {
				withFileTypes: true,
			});
			return entries
				.filter((entry) => {
					const name = entry.name.toLowerCase();
					return (
						entry.isFile() &&
						name.endsWith(".json") &&
						!["all.json", "legendarygroups.json", "index.json"].includes(name)
					);
				})
				.map((entry) =>
					path.parse(entry.name).name.replace(/^bestiary-/i, ""),
				);
		},
		readLegendaryGroups: async () => {
			const filePath = path.join(storage.BESTIARY_DIR, "legendarygroups.json");
			if (!(await storage.exists(filePath))) return [];
			const doc = (await storage.readJson(filePath)) as Record<string, unknown>;
			return (doc.legendaryGroup || []) as Record<string, unknown>[];
		},
		readSourceMonsters: async (source: string) => {
			const safeSource = path.basename(String(source || ""));
			const candidates = [
				path.join(storage.BESTIARY_DIR, `${safeSource}.json`),
				path.join(storage.BESTIARY_DIR, `bestiary-${safeSource}.json`),
			];
			for (const filePath of candidates) {
				if (!(await storage.exists(filePath))) continue;
				return {
					fileSource: path.parse(filePath).name.replace(/^bestiary-/i, ""),
					monsters: extractMonsters(await storage.readJson(filePath)),
				};
			}
			return null;
		},
	});
}

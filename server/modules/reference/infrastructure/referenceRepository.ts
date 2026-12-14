import path from "node:path";
import {
	createReferenceRepositoryPort,
	type ReferenceRecord,
	type ReferenceRepository,
} from "../application/ports/referenceRepository.ts";
import type { SqliteStorage } from "../../../storage.ts";

export function getSpellRecords(data: unknown): ReferenceRecord[] {
	if (Array.isArray(data)) return data as ReferenceRecord[];
	if (!data || typeof data !== "object") return [];
	const rec = data as Record<string, unknown>;
	return (rec.spell || rec.spells || rec.results || []) as ReferenceRecord[];
}

export function createReferenceRepository(
	storage: SqliteStorage,
): Readonly<ReferenceRepository> {
	const databaseDir = path.join(import.meta.dirname, "..", "..", "..", "..", "database");
	return createReferenceRepositoryPort({
		readSpellAggregate: async () => {
			const filePath = path.join(storage.SPELLS_DIR, "all.json");
			if (!(await storage.exists(filePath))) return { exists: false, spells: [] };
			return {
				exists: true,
				spells: getSpellRecords(await storage.readJson(filePath)),
			};
		},
		readSpellIndex: async () => {
			const filePath = path.join(storage.SPELLS_DIR, "index.json");
			return (await storage.exists(filePath))
				? ((await storage.readJson(filePath)) as Record<string, string>)
				: null;
		},
		readSpellFile: async (fileName: string) => {
			const safeName = path.basename(String(fileName || ""));
			const filePath = path.join(storage.SPELLS_DIR, safeName);
			if (!(await storage.exists(filePath))) return [];
			return getSpellRecords(await storage.readJson(filePath));
		},
		readReferenceFile: async (fileName: string) => {
			const safeName = path.basename(String(fileName || ""));
			const filePath = path.join(databaseDir, safeName);
			return (await storage.exists(filePath)) ? storage.readJson(filePath) : null;
		},
	});
}

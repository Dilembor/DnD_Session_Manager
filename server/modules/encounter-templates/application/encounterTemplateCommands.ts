import type { SqliteStorage } from "../../../storage.ts";
import { importBoard, type Board } from "../../../../shared/encounterBoard.ts";

type AnyRecord = Record<string, unknown>;

function createHttpError(message: string, status: number): Error & { status: number } {
	return Object.assign(new Error(message), { status });
}

function isPlainRecord(value: unknown): value is AnyRecord {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function validateTags(value: unknown): string[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
		throw createHttpError("Encounter template tags must be an array of strings.", 400);
	}
	return value;
}

function validateMonsters(value: unknown): AnyRecord[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || value.some((item) => !isPlainRecord(item))) {
		throw createHttpError("Encounter template monsters must be an array of objects.", 400);
	}
	return value;
}

function validateBoard(value: unknown): AnyRecord | null | undefined {
	if (value === undefined || value === null) return value;
	if (!isPlainRecord(value)) {
		throw createHttpError("Encounter template dmBoard must be an object.", 400);
	}
	return value;
}

export function createEncounterTemplateCommands(storage: SqliteStorage) {
	return {
		async list() {
			return storage.listEncounterTemplates();
		},

		async get(id: string) {
			const template = await storage.readEncounterTemplate(id);
			if (!template) {
				throw createHttpError("Encounter template not found.", 404);
			}
			return template;
		},

		async create(payload: unknown) {
			if (!isPlainRecord(payload)) {
				throw createHttpError("Invalid encounter template payload.", 400);
			}
			const name = typeof payload.name === "string" ? payload.name.trim() : "";
			if (!name) {
				throw createHttpError("Encounter template name is required.", 400);
			}
			const description =
				payload.description === undefined
					? ""
					: typeof payload.description === "string"
						? payload.description
						: (() => {
								throw createHttpError("Encounter template description must be a string.", 400);
							})();
			const tags = validateTags(payload.tags) ?? [];
			const monsters = validateMonsters(payload.monsters) ?? [];
			const dmBoard = validateBoard(payload.dmBoard);
			const next: AnyRecord = {
				name,
				description,
				tags,
				monsters,
			};
			if (dmBoard && isPlainRecord(dmBoard)) {
				next.dmBoard = dmBoard;
			}
			return storage.createEncounterTemplate(next);
		},

		async update(id: string, patch: unknown) {
			if (!isPlainRecord(patch)) {
				throw createHttpError("Invalid encounter template payload.", 400);
			}
			const nextPatch: AnyRecord = {};
			if (Object.hasOwn(patch, "name")) {
				const name = typeof patch.name === "string" ? patch.name.trim() : "";
				if (!name) {
					throw createHttpError("Encounter template name is required.", 400);
				}
				nextPatch.name = name;
			}
			if (Object.hasOwn(patch, "description")) {
				if (typeof patch.description !== "string") {
					throw createHttpError("Encounter template description must be a string.", 400);
				}
				nextPatch.description = patch.description;
			}
			if (Object.hasOwn(patch, "tags")) {
				nextPatch.tags = validateTags(patch.tags);
			}
			if (Object.hasOwn(patch, "monsters")) {
				nextPatch.monsters = validateMonsters(patch.monsters);
			}
			if (Object.hasOwn(patch, "dmBoard")) {
				nextPatch.dmBoard = validateBoard(patch.dmBoard);
			}
			return storage.updateEncounterTemplate(id, nextPatch);
		},

		async duplicate(id: string, customName?: unknown) {
			const existing = await storage.readEncounterTemplate(id);
			if (!existing) {
				throw createHttpError("Encounter template not found.", 404);
			}
			const idMap = new Map<string, string>();
			const monsters = existing.monsters.map((monster) => {
				const newInstanceId = `inst-${storage.createId()}`;
				if (monster.instanceId != null) {
					idMap.set(String(monster.instanceId), newInstanceId);
				}
				return {
					...JSON.parse(JSON.stringify(monster)),
					instanceId: newInstanceId,
				} as AnyRecord;
			});
			let dmBoard: AnyRecord | undefined;
			if (existing.dmBoard && isPlainRecord(existing.dmBoard)) {
				try {
					dmBoard = importBoard(
						JSON.parse(JSON.stringify(existing.dmBoard)) as Board,
						idMap,
						"Invalid encounter board.",
					) as unknown as AnyRecord;
				} catch {
					dmBoard = JSON.parse(JSON.stringify(existing.dmBoard)) as AnyRecord;
				}
			}
			const name =
				typeof customName === "string" && customName.trim()
					? customName.trim()
					: `${existing.name} (copy)`;
			return storage.createEncounterTemplate({
				name,
				description: existing.description,
				tags: [...existing.tags],
				monsters,
				...(dmBoard ? { dmBoard } : {}),
			});
		},

		async remove(id: string) {
			await storage.deleteEncounterTemplate(id);
		},

		async reorder(orders: unknown) {
			if (!isPlainRecord(orders)) {
				throw createHttpError("Orders must be an object mapping IDs to numbers.", 400);
			}
			const normalized: Record<string, number> = {};
			for (const [key, value] of Object.entries(orders)) {
				const num = Number(value);
				if (!Number.isFinite(num)) {
					throw createHttpError("Order values must be finite numbers.", 400);
				}
				normalized[key] = num;
			}
			return storage.reorderEncounterTemplates(normalized);
		},
	};
}

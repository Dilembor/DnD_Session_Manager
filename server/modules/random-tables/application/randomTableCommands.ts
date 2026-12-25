import type { SqliteStorage } from "../../../storage.ts";
import {
	normalizeRandomTableItems,
	normalizeRandomTableName,
	type RandomTableRecord,
	type StoredRandomTable,
} from "../../../storage/randomTables.ts";

interface HttpError extends Error {
	status?: number;
}

function createHttpError(message: string, status: number): HttpError {
	return Object.assign(new Error(message), { status });
}

export interface CreateRandomTableInput {
	name: string;
	items?: string[];
}

export interface UpdateRandomTableInput {
	name?: string;
	items?: string[];
}

export function createRandomTableCommands(
	storage: Pick<
		SqliteStorage,
		| "createId"
		| "listRandomTables"
		| "getRandomTable"
		| "upsertRandomTable"
		| "deleteRandomTableRow"
		| "writeStoredRandomTables"
	>,
) {
	async function list(language?: string): Promise<{ tables: RandomTableRecord[] }> {
		const tables = await storage.listRandomTables(language);
		return { tables };
	}

	async function create(
		input: CreateRandomTableInput,
		language?: string,
	): Promise<{ table: RandomTableRecord; tables: RandomTableRecord[] }> {
		const name = normalizeRandomTableName(input?.name);
		if (!name) {
			throw createHttpError("Table name is required.", 400);
		}
		const items = normalizeRandomTableItems(input?.items ?? []);
		const existing = await storage.listRandomTables(language);
		const maxOrder = existing.reduce(
			(max, table) => (table.sortOrder > max ? table.sortOrder : max),
			-1,
		);
		const newTable: StoredRandomTable = {
			id: storage.createId(),
			name,
			items,
			sortOrder: maxOrder + 1,
			builtInKey: null,
			createdAt: new Date().toISOString(),
		};
		await storage.upsertRandomTable(newTable);
		const tables = await storage.listRandomTables(language);
		const table =
			tables.find((entry) => entry.id === newTable.id) ?? {
				...newTable,
				isBuiltIn: false,
				isCustomized: false,
			};
		return { table, tables };
	}

	async function update(
		id: string,
		patch: UpdateRandomTableInput,
		language?: string,
	): Promise<{ table: RandomTableRecord; tables: RandomTableRecord[] }> {
		const tableId = String(id || "").trim();
		const existing = await storage.getRandomTable(tableId, language);
		if (!existing) {
			throw createHttpError("Random table not found.", 404);
		}
		let nextName = existing.name;
		if (patch.name !== undefined) {
			const trimmed = normalizeRandomTableName(patch.name);
			if (!trimmed) {
				throw createHttpError("Table name is required.", 400);
			}
			nextName = trimmed;
		}
		const nextItems =
			patch.items !== undefined ? normalizeRandomTableItems(patch.items) : existing.items;
		await storage.upsertRandomTable({
			id: existing.id,
			name: nextName,
			items: nextItems,
			sortOrder: existing.sortOrder,
			builtInKey: existing.builtInKey,
			...(existing.createdAt ? { createdAt: existing.createdAt } : {}),
		});
		const tables = await storage.listRandomTables(language);
		const table = tables.find((entry) => entry.id === existing.id) ?? {
			...existing,
			name: nextName,
			items: nextItems,
		};
		return { table, tables };
	}

	async function remove(
		id: string,
		language?: string,
	): Promise<{ deleted: true; id: string; tables: RandomTableRecord[] }> {
		const tableId = String(id || "").trim();
		const existing = await storage.getRandomTable(tableId, language);
		if (!existing) {
			throw createHttpError("Random table not found.", 404);
		}
		await storage.deleteRandomTableRow(existing.id);
		const tables = await storage.listRandomTables(language);
		return {
			deleted: true,
			id: existing.id,
			tables,
		};
	}

	async function reorder(
		ids: string[],
		language?: string,
	): Promise<{ tables: RandomTableRecord[] }> {
		const existing = await storage.listRandomTables(language);
		const byId = new Map(existing.map((table) => [table.id, table]));
		const orderedIds: string[] = [];
		const seen = new Set<string>();
		for (const rawId of ids) {
			const id = String(rawId || "").trim();
			if (!id || seen.has(id) || !byId.has(id)) continue;
			seen.add(id);
			orderedIds.push(id);
		}
		for (const table of existing) {
			if (!seen.has(table.id)) orderedIds.push(table.id);
		}
		for (const [index, id] of orderedIds.entries()) {
			const table = byId.get(id)!;
			if (table.sortOrder === index) continue;
			await storage.upsertRandomTable({
				id: table.id,
				name: table.name,
				items: table.items,
				sortOrder: index,
				builtInKey: table.builtInKey,
				...(table.createdAt ? { createdAt: table.createdAt } : {}),
			});
		}
		const tables = await storage.listRandomTables(language);
		return { tables };
	}

	async function replaceAll(
		tables: StoredRandomTable[],
		language?: string,
	): Promise<{ tables: RandomTableRecord[] }> {
		await storage.writeStoredRandomTables(
			tables.map((table, index) => ({
				id: table.id,
				name: table.name,
				items: table.items,
				sortOrder: Number.isFinite(Number(table.sortOrder))
					? Number(table.sortOrder)
					: index,
				builtInKey: table.builtInKey ?? null,
				...(table.createdAt ? { createdAt: table.createdAt } : {}),
			})),
		);
		return { tables: await storage.listRandomTables(language) };
	}

	return {
		list,
		create,
		update,
		remove,
		reorder,
		replaceAll,
	};
}

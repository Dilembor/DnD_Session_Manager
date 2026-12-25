import { request } from "../../../shared/api/index.js";
import type { RandomTableRecord } from "../model.ts";

function buildLangQuery(language?: string): string {
	const value = String(language || "").trim();
	return value ? `?lang=${encodeURIComponent(value)}` : "";
}

export const randomTablesApi = {
	async listTables(language?: string): Promise<RandomTableRecord[]> {
		const res = await request<{ tables?: RandomTableRecord[] }>(
			`/random-tables${buildLangQuery(language)}`,
		);
		return Array.isArray(res?.tables) ? res.tables : [];
	},

	async createTable(
		payload: { name: string; items: string[] },
		language?: string,
	): Promise<{ table: RandomTableRecord | null; tables: RandomTableRecord[] }> {
		const res = await request<{
			table?: RandomTableRecord;
			tables?: RandomTableRecord[];
		}>(`/random-tables${buildLangQuery(language)}`, {
			method: "POST",
			body: JSON.stringify(payload),
		});
		return {
			table: res?.table ?? null,
			tables: Array.isArray(res?.tables) ? res.tables : [],
		};
	},

	async updateTable(
		id: string,
		patch: { name?: string; items?: string[] },
		language?: string,
	): Promise<{ table: RandomTableRecord | null; tables: RandomTableRecord[] }> {
		const res = await request<{
			table?: RandomTableRecord;
			tables?: RandomTableRecord[];
		}>(`/random-tables/${encodeURIComponent(id)}${buildLangQuery(language)}`, {
			method: "PATCH",
			body: JSON.stringify(patch),
		});
		return {
			table: res?.table ?? null,
			tables: Array.isArray(res?.tables) ? res.tables : [],
		};
	},

	async deleteTable(
		id: string,
		language?: string,
	): Promise<{ tables: RandomTableRecord[] }> {
		const res = await request<{ tables?: RandomTableRecord[] }>(
			`/random-tables/${encodeURIComponent(id)}${buildLangQuery(language)}`,
			{ method: "DELETE" },
		);
		return {
			tables: Array.isArray(res?.tables) ? res.tables : [],
		};
	},

	async replaceAllTables(
		tables: RandomTableRecord[],
		language?: string,
	): Promise<{ tables: RandomTableRecord[] }> {
		const res = await request<{ tables?: RandomTableRecord[] }>(
			`/random-tables/snapshot${buildLangQuery(language)}`,
			{
				method: "PUT",
				body: JSON.stringify({ tables }),
			},
		);
		return {
			tables: Array.isArray(res?.tables) ? res.tables : [],
		};
	},

	async reorderTables(
		ids: string[],
		language?: string,
	): Promise<RandomTableRecord[]> {
		const res = await request<{ tables?: RandomTableRecord[] }>(
			`/random-tables/reorder${buildLangQuery(language)}`,
			{
				method: "PUT",
				body: JSON.stringify({ ids }),
			},
		);
		return Array.isArray(res?.tables) ? res.tables : [];
	},
};

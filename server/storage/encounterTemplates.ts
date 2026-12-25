import type { SqliteDatabase } from "../db/sqliteClient.ts";
import { compactBestiaryParticipant } from "../../shared/encounterBestiary.mjs";

type AnyRecord = Record<string, unknown>;

export interface EncounterTemplateRecord extends AnyRecord {
	id: string;
	name: string;
	description: string;
	tags: string[];
	order: number;
	createdAt: string;
	updatedAt: string;
	monsters: AnyRecord[];
	dmBoard?: AnyRecord;
}

function isPlainRecord(value: unknown): value is AnyRecord {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function createNotFoundError(message: string): Error & { status: number } {
	return Object.assign(new Error(message), { status: 404 });
}

export function normalizeTemplateTagsList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const result: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string") continue;
		const trimmed = entry.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(trimmed);
	}
	return result;
}

export function createNormalizeEncounterTemplate(getCreateId: () => () => string) {
	return function normalizeEncounterTemplate(
		raw: AnyRecord,
		fallbackOrder = 0,
	): EncounterTemplateRecord {
		const createId = getCreateId();
		const nowIso = new Date().toISOString();
		const rawId = typeof raw.id === "string" || typeof raw.id === "number"
			? String(raw.id).trim()
			: "";
		const id = rawId || createId();
		const rawName = typeof raw.name === "string" ? raw.name.trim() : "";
		const name = rawName || "Untitled encounter";
		const description = typeof raw.description === "string" ? raw.description : "";
		const tags = normalizeTemplateTagsList(raw.tags);
		const parsedOrder = Number(raw.order);
		const order = Number.isFinite(parsedOrder) ? parsedOrder : fallbackOrder;
		const createdAt =
			typeof raw.createdAt === "string" && raw.createdAt.trim()
				? raw.createdAt
				: nowIso;
		const updatedAt =
			typeof raw.updatedAt === "string" && raw.updatedAt.trim()
				? raw.updatedAt
				: createdAt;
		const rawMonsters = Array.isArray(raw.monsters) ? raw.monsters : [];
		const monsters: AnyRecord[] = rawMonsters
			.filter(isPlainRecord)
			.map((monster) => {
				const rawInstanceId =
					typeof monster.instanceId === "string" || typeof monster.instanceId === "number"
						? String(monster.instanceId).trim()
						: "";
				const withInstance: AnyRecord = rawInstanceId
					? { ...monster, instanceId: rawInstanceId }
					: { ...monster, instanceId: `inst-${createId()}` };
				return compactBestiaryParticipant(withInstance);
			});
		const dmBoard = isPlainRecord(raw.dmBoard)
			? (JSON.parse(JSON.stringify(raw.dmBoard)) as AnyRecord)
			: undefined;

		const record: EncounterTemplateRecord = {
			id,
			name,
			description,
			tags,
			order,
			createdAt,
			updatedAt,
			monsters,
		};
		if (dmBoard !== undefined) {
			record.dmBoard = dmBoard;
		}
		return record;
	};
}

export function createEncounterTemplatesStorage(deps: {
	getDb: () => SqliteDatabase;
	getCreateId: () => () => string;
}) {
	const { getDb, getCreateId } = deps;
	const normalizeEncounterTemplate = createNormalizeEncounterTemplate(getCreateId);

	async function listEncounterTemplates(): Promise<EncounterTemplateRecord[]> {
		const rows = getDb().all<{ data_json: string; sort_order: number }>(
			`SELECT data_json, sort_order FROM encounter_templates ORDER BY sort_order ASC, name COLLATE NOCASE ASC`,
		);
		return rows.map((row, index) => {
			const parsed = JSON.parse(row.data_json) as AnyRecord;
			return normalizeEncounterTemplate(
				{ ...parsed, order: row.sort_order },
				index,
			);
		});
	}

	async function readEncounterTemplate(
		id: string,
	): Promise<EncounterTemplateRecord | null> {
		const safeId = String(id || "").trim();
		if (!safeId) return null;
		const row = getDb().get<{ data_json: string; sort_order: number }>(
			`SELECT data_json, sort_order FROM encounter_templates WHERE id = ?`,
			safeId,
		);
		if (!row) return null;
		const parsed = JSON.parse(row.data_json) as AnyRecord;
		return normalizeEncounterTemplate({ ...parsed, order: row.sort_order }, 0);
	}

	async function createEncounterTemplate(
		payload: AnyRecord,
		options?: { preserveUpdatedAt?: boolean },
	): Promise<EncounterTemplateRecord> {
		const db = getDb();
		await db.waitForIdle();
		const createId = getCreateId();
		const nowIso = new Date().toISOString();
		return db.transaction(() => {
			const maxRow = db.get<{ max_order: number | null }>(
				`SELECT MAX(sort_order) AS max_order FROM encounter_templates`,
			);
			const nextOrder =
				typeof maxRow?.max_order === "number" && Number.isFinite(maxRow.max_order)
					? maxRow.max_order + 1
					: 0;
			let id =
				typeof payload.id === "string" || typeof payload.id === "number"
					? String(payload.id).trim()
					: "";
			if (id) {
				const existing = db.get<{ ok: number }>(
					`SELECT 1 AS ok FROM encounter_templates WHERE id = ?`,
					id,
				);
				if (existing) id = createId();
			} else {
				id = createId();
			}
			const record = normalizeEncounterTemplate(
				{
					...payload,
					id,
					order:
						payload.order !== undefined && Number.isFinite(Number(payload.order))
							? Number(payload.order)
							: nextOrder,
					createdAt:
						typeof payload.createdAt === "string" && payload.createdAt.trim()
							? payload.createdAt
							: nowIso,
					updatedAt:
						options?.preserveUpdatedAt &&
						typeof payload.updatedAt === "string" &&
						payload.updatedAt.trim()
							? payload.updatedAt
							: nowIso,
				},
				nextOrder,
			);
			db.run(
				`INSERT INTO encounter_templates (id, name, sort_order, created_at, updated_at, data_json)
				VALUES (?, ?, ?, ?, ?, ?)`,
				record.id,
				record.name,
				record.order,
				record.createdAt,
				record.updatedAt,
				JSON.stringify(record),
			);
			return record;
		});
	}

	async function updateEncounterTemplate(
		id: string,
		patch: AnyRecord,
		options?: { preserveUpdatedAt?: boolean },
	): Promise<EncounterTemplateRecord> {
		const safeId = String(id || "").trim();
		const db = getDb();
		await db.waitForIdle();
		return db.transaction(() => {
			const row = db.get<{ data_json: string; sort_order: number }>(
				`SELECT data_json, sort_order FROM encounter_templates WHERE id = ?`,
				safeId,
			);
			if (!row) {
				throw createNotFoundError("Encounter template not found.");
			}
			const existing = JSON.parse(row.data_json) as AnyRecord;
			const merged: AnyRecord = {
				...existing,
				...patch,
				id: safeId,
				createdAt: existing.createdAt,
				updatedAt:
					options?.preserveUpdatedAt &&
					typeof patch.updatedAt === "string" &&
					patch.updatedAt.trim()
						? patch.updatedAt
						: new Date().toISOString(),
				order:
					patch.order !== undefined && Number.isFinite(Number(patch.order))
						? Number(patch.order)
						: row.sort_order,
			};
			if (Object.hasOwn(patch, "dmBoard") && patch.dmBoard === null) {
				delete merged.dmBoard;
			}
			const record = normalizeEncounterTemplate(merged, row.sort_order);
			db.run(
				`UPDATE encounter_templates
				SET name = ?, sort_order = ?, updated_at = ?, data_json = ?
				WHERE id = ?`,
				record.name,
				record.order,
				record.updatedAt,
				JSON.stringify(record),
				safeId,
			);
			return record;
		});
	}

	async function deleteEncounterTemplate(id: string): Promise<void> {
		const safeId = String(id || "").trim();
		const db = getDb();
		await db.waitForIdle();
		const result = db.run(`DELETE FROM encounter_templates WHERE id = ?`, safeId);
		if (result.changes === 0) {
			throw createNotFoundError("Encounter template not found.");
		}
	}

	async function reorderEncounterTemplates(
		orders: Record<string, number>,
	): Promise<EncounterTemplateRecord[]> {
		const db = getDb();
		await db.waitForIdle();
		db.transaction(() => {
			for (const [templateId, orderValue] of Object.entries(orders)) {
				const numericOrder = Number(orderValue);
				if (!Number.isFinite(numericOrder)) continue;
				const row = db.get<{ data_json: string }>(
					`SELECT data_json FROM encounter_templates WHERE id = ?`,
					templateId,
				);
				if (!row) continue;
				const parsed = JSON.parse(row.data_json) as AnyRecord;
				const next = { ...parsed, order: numericOrder };
				db.run(
					`UPDATE encounter_templates SET sort_order = ?, data_json = ? WHERE id = ?`,
					numericOrder,
					JSON.stringify(next),
					templateId,
				);
			}
		});
		return listEncounterTemplates();
	}

	return {
		normalizeEncounterTemplate,
		listEncounterTemplates,
		readEncounterTemplate,
		createEncounterTemplate,
		updateEncounterTemplate,
		deleteEncounterTemplate,
		reorderEncounterTemplates,
	};
}

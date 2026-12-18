import path from "node:path";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import {
	deleteFtsResource,
	upsertCampaignFts,
	upsertEntityFts,
	upsertSessionFts,
} from "../db/searchIndex.ts";
import {
	normalizeMentionName,
	replaceMentionsInValue,
} from "../modules/campaign/infrastructure/campaignMentionReferences.ts";
import { createEnoentError, ENTITY_TYPES, stripUpdatedAtFields } from "./paths.ts";

type EntityRecord = Record<string, unknown>;

function getEntityListOrder(entity: EntityRecord): number {
	return Number.isFinite(Number(entity.order)) ? Number(entity.order) : 0;
}

function getEntityListPersonName(entity: EntityRecord): string {
	return `${entity.firstName || ""} ${entity.lastName || ""}`.trim();
}

function getEntityListName(entity: EntityRecord): string {
	return String(
		entity.name || getEntityListPersonName(entity) || entity.slug || "",
	);
}

function compareEntityListItems(a: EntityRecord, b: EntityRecord): number {
	const aOrder = getEntityListOrder(a);
	const bOrder = getEntityListOrder(b);
	if (aOrder !== bOrder) return aOrder - bOrder;
	return getEntityListName(a).localeCompare(getEntityListName(b));
}

function computeDisplayName(entity: EntityRecord, fallbackSlug: string): string {
	return String(entity.name || getEntityListPersonName(entity) || entity.slug || fallbackSlug || "");
}

export function createEntitiesStorage(deps: {
	getDb: () => SqliteDatabase;
	getCreateId: () => () => string;
}) {
	const { getDb, getCreateId } = deps;

	async function listEntities(campaignSlug: string, type: string): Promise<EntityRecord[]> {
		const safeCampaign = path.basename(String(campaignSlug || ""));
		const rows = getDb().all<{ slug: string; data_json: string }>(
			`SELECT slug, data_json FROM campaign_entities WHERE campaign_slug = ? AND type = ? ORDER BY rowid ASC`,
			safeCampaign,
			type,
		);
		const result = rows.map((row) => {
			const parsed = stripUpdatedAtFields(JSON.parse(row.data_json) as unknown);
			const spread: EntityRecord =
				parsed && typeof parsed === "object"
					? (parsed as EntityRecord)
					: typeof parsed === "string"
						? (Object.assign({}, parsed) as unknown as EntityRecord)
						: ({} as EntityRecord);
			return { ...spread, slug: row.slug };
		});
		return result.sort(compareEntityListItems);
	}

	async function readEntity(
		campaignSlug: string,
		type: string,
		entitySlug: string,
	): Promise<EntityRecord> {
		const safeCampaign = path.basename(String(campaignSlug || ""));
		const safeSlug = path.basename(String(entitySlug || ""));
		const row = getDb().get<{ data_json: string }>(
			`SELECT data_json FROM campaign_entities WHERE campaign_slug = ? AND type = ? AND slug = ?`,
			safeCampaign,
			type,
			safeSlug,
		);
		if (!row) {
			throw createEnoentError(`Entity "${safeSlug}" (${type}) was not found.`);
		}
		return stripUpdatedAtFields(JSON.parse(row.data_json) as EntityRecord);
	}

	async function writeEntity(
		campaignSlug: string,
		type: string,
		entitySlug: string,
		data: EntityRecord,
	): Promise<EntityRecord & { slug: string }> {
		const safeCampaign = path.basename(String(campaignSlug || ""));
		const safeSlug = path.basename(String(entitySlug || ""));
		const cleaned = stripUpdatedAtFields(data);
		const payload: EntityRecord & { slug: string } = {
			...cleaned,
			slug: safeSlug,
		};
		const serialized = JSON.stringify(payload);
		const parsed = JSON.parse(serialized) as EntityRecord & { slug: string };
		const id = parsed.id == null ? getCreateId()() : String(parsed.id);
		const sortOrder = getEntityListOrder(parsed);
		const displayName = computeDisplayName(parsed, safeSlug);

		const db = getDb();
		await db.waitForIdle();
		db.transaction(() => {
			db.run(
				`INSERT OR REPLACE INTO campaign_entities (campaign_slug, type, slug, id, sort_order, display_name, data_json)
				VALUES (?, ?, ?, ?, ?, ?, ?)`,
				safeCampaign,
				type,
				safeSlug,
				id,
				sortOrder,
				displayName,
				serialized,
			);
			upsertEntityFts(db, safeCampaign, type, safeSlug, parsed);
		});
		return parsed;
	}

	async function deleteEntity(
		campaignSlug: string,
		type: string,
		entitySlug: string,
	): Promise<void> {
		const safeCampaign = path.basename(String(campaignSlug || ""));
		const safeSlug = path.basename(String(entitySlug || ""));
		const db = getDb();
		await db.waitForIdle();
		db.transaction(() => {
			db.run(
				`DELETE FROM campaign_entities WHERE campaign_slug = ? AND type = ? AND slug = ?`,
				safeCampaign,
				type,
				safeSlug,
			);
			deleteFtsResource(db, safeCampaign, `entity:${type}`, safeSlug);
		});
	}

	async function ensureUniqueEntitySlug(
		campaignSlugValue: string,
		type: string,
		baseSlug: string,
	): Promise<string> {
		const safeCampaign = path.basename(String(campaignSlugValue || ""));
		const normalizedBase =
			path.basename(String(baseSlug || "")) || `${type}-${Date.now()}`;
		let slug = normalizedBase;
		let counter = 2;
		const db = getDb();
		while (true) {
			const row = db.get<{ ok: number }>(
				`SELECT 1 AS ok FROM campaign_entities WHERE campaign_slug = ? AND type = ? AND slug = ?`,
				safeCampaign,
				type,
				slug,
			);
			if (!row) return slug;
			slug = `${normalizedBase}-${counter}`;
			counter += 1;
		}
	}

	async function moveEntity(
		campaignSlug: string,
		sourceType: string,
		entitySlug: string,
		targetType: string,
	): Promise<EntityRecord> {
		if (sourceType === targetType) {
			return readEntity(campaignSlug, sourceType, entitySlug);
		}
		if (
			!(ENTITY_TYPES as readonly string[]).includes(sourceType) ||
			!(ENTITY_TYPES as readonly string[]).includes(targetType)
		) {
			throw new Error("Invalid entity type");
		}
		const safeCampaign = path.basename(String(campaignSlug || ""));
		const safeSlug = path.basename(String(entitySlug || ""));

		const db = getDb();
		await db.waitForIdle();
		return db.transaction(() => {
			const row = db.get<{ data_json: string }>(
				`SELECT data_json FROM campaign_entities WHERE campaign_slug = ? AND type = ? AND slug = ?`,
				safeCampaign,
				sourceType,
				safeSlug,
			);
			if (!row) {
				throw createEnoentError(`Entity "${safeSlug}" (${sourceType}) was not found.`);
			}
			const current = stripUpdatedAtFields(JSON.parse(row.data_json) as EntityRecord);
			const normalizedBase = path.basename(String(safeSlug || "")) || `${targetType}-${Date.now()}`;
			let targetSlug = normalizedBase;
			let counter = 2;
			while (
				db.get<{ ok: number }>(
					`SELECT 1 AS ok FROM campaign_entities WHERE campaign_slug = ? AND type = ? AND slug = ?`,
					safeCampaign,
					targetType,
					targetSlug,
				)
			) {
				targetSlug = `${normalizedBase}-${counter}`;
				counter += 1;
			}

			const payload: EntityRecord & { slug: string } = {
				...current,
				slug: targetSlug,
			};
			const serialized = JSON.stringify(payload);
			const id = payload.id == null ? getCreateId()() : String(payload.id);
			const sortOrder = getEntityListOrder(payload);
			const displayName = computeDisplayName(payload, targetSlug);

			db.run(
				`DELETE FROM campaign_entities WHERE campaign_slug = ? AND type = ? AND slug = ?`,
				safeCampaign,
				sourceType,
				safeSlug,
			);
			deleteFtsResource(db, safeCampaign, `entity:${sourceType}`, safeSlug);

			db.run(
				`INSERT OR REPLACE INTO campaign_entities (campaign_slug, type, slug, id, sort_order, display_name, data_json)
				VALUES (?, ?, ?, ?, ?, ?, ?)`,
				safeCampaign,
				targetType,
				targetSlug,
				id,
				sortOrder,
				displayName,
				serialized,
			);
			upsertEntityFts(db, safeCampaign, targetType, targetSlug, payload);
			return payload;
		});
	}

	async function updateCampaignMentionReferences(
		campaignSlug: string,
		oldName: string,
		newName: string,
	): Promise<void> {
		if (!normalizeMentionName(oldName)) return;
		if (!String(newName || "").trim()) return;
		if (normalizeMentionName(oldName) === normalizeMentionName(newName)) return;

		const safeCampaign = path.basename(String(campaignSlug || ""));
		const db = getDb();
		await db.waitForIdle();
		db.transaction(() => {
			const metaRow = db.get<{ data_json: string }>(
				`SELECT data_json FROM campaigns WHERE slug = ?`,
				safeCampaign,
			);
			if (metaRow) {
				const meta = JSON.parse(metaRow.data_json) as EntityRecord;
				const nextMeta = replaceMentionsInValue(meta, oldName, newName);
				const nextSerialized = JSON.stringify(nextMeta);
				if (nextSerialized !== JSON.stringify(meta)) {
					db.run(
						`UPDATE campaigns SET data_json = ? WHERE slug = ?`,
						nextSerialized,
						safeCampaign,
					);
					upsertCampaignFts(db, safeCampaign, nextMeta);
				}
			}

			for (const type of ENTITY_TYPES) {
				const entityRows = db.all<{ slug: string; data_json: string }>(
					`SELECT slug, data_json FROM campaign_entities WHERE campaign_slug = ? AND type = ?`,
					safeCampaign,
					type,
				);
				for (const row of entityRows) {
					const entity = { ...(JSON.parse(row.data_json) as EntityRecord), slug: row.slug };
					const nextEntity = replaceMentionsInValue(entity, oldName, newName);
					const nextSerialized = JSON.stringify(nextEntity);
					if (nextSerialized !== JSON.stringify(entity)) {
						db.run(
							`UPDATE campaign_entities SET data_json = ? WHERE campaign_slug = ? AND type = ? AND slug = ?`,
							nextSerialized,
							safeCampaign,
							type,
							row.slug,
						);
						upsertEntityFts(db, safeCampaign, type, row.slug, nextEntity);
					}
				}
			}

			const sessionRows = db.all<{ file_name: string; data_json: string }>(
				`SELECT file_name, data_json FROM sessions WHERE campaign_slug = ?`,
				safeCampaign,
			);
			for (const row of sessionRows) {
				const session = JSON.parse(row.data_json) as EntityRecord;
				const nextSession = replaceMentionsInValue(session, oldName, newName);
				const nextSerialized = JSON.stringify(nextSession);
				if (nextSerialized !== JSON.stringify(session)) {
					db.run(
						`UPDATE sessions SET data_json = ? WHERE campaign_slug = ? AND file_name = ?`,
						nextSerialized,
						safeCampaign,
						row.file_name,
					);
					upsertSessionFts(db, safeCampaign, row.file_name, nextSession);
				}
			}
		});
	}

	return {
		listEntities,
		readEntity,
		writeEntity,
		deleteEntity,
		ensureUniqueEntitySlug,
		moveEntity,
		updateCampaignMentionReferences,
	};
}

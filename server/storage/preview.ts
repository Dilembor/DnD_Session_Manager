import { AsyncLocalStorage } from "node:async_hooks";
import { initializeSchema } from "../db/schema.ts";
import { reindexCampaignFts } from "../db/searchIndex.ts";
import { openSqliteDatabase, type SqliteDatabase } from "../db/sqliteClient.ts";

interface PreviewContext {
	db: SqliteDatabase;
}

const previewStorage = new AsyncLocalStorage<PreviewContext>();

export function getPreviewOrDefaultDb(getDefaultDb: () => SqliteDatabase): SqliteDatabase {
	return previewStorage.getStore()?.db ?? getDefaultDb();
}

function copyCampaignIntoPreview(
	sourceDb: SqliteDatabase,
	previewDb: SqliteDatabase,
	slug: string,
): void {
	const campaignRow = sourceDb.get<{
		slug: string;
		id: string;
		name: string;
		sort_order: number;
		completed: number;
		completed_at: string | null;
		created_at: string | null;
		data_json: string;
	}>(`SELECT slug, id, name, sort_order, completed, completed_at, created_at, data_json FROM campaigns WHERE slug = ?`, slug);

	if (!campaignRow) return;

	previewDb.run(
		`INSERT INTO campaigns (slug, id, name, sort_order, completed, completed_at, created_at, data_json)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		campaignRow.slug,
		campaignRow.id,
		campaignRow.name,
		campaignRow.sort_order,
		campaignRow.completed,
		campaignRow.completed_at,
		campaignRow.created_at,
		campaignRow.data_json,
	);

	const entities = sourceDb.all<{
		campaign_slug: string;
		type: string;
		slug: string;
		id: string;
		sort_order: number;
		display_name: string;
		data_json: string;
	}>(
		`SELECT campaign_slug, type, slug, id, sort_order, display_name, data_json FROM campaign_entities WHERE campaign_slug = ?`,
		slug,
	);
	for (const row of entities) {
		previewDb.run(
			`INSERT INTO campaign_entities (campaign_slug, type, slug, id, sort_order, display_name, data_json)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			row.campaign_slug,
			row.type,
			row.slug,
			row.id,
			row.sort_order,
			row.display_name,
			row.data_json,
		);
	}

	const sessions = sourceDb.all<{
		campaign_slug: string;
		file_name: string;
		id: string;
		name: string;
		sort_order: number;
		created_at: string | null;
		data_json: string;
	}>(
		`SELECT campaign_slug, file_name, id, name, sort_order, created_at, data_json FROM sessions WHERE campaign_slug = ?`,
		slug,
	);
	for (const row of sessions) {
		previewDb.run(
			`INSERT INTO sessions (campaign_slug, file_name, id, name, sort_order, created_at, data_json)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			row.campaign_slug,
			row.file_name,
			row.id,
			row.name,
			row.sort_order,
			row.created_at,
			row.data_json,
		);
	}

	const scope = `campaign:${slug}`;
	const aiRows = sourceDb.all<{
		id: string;
		scope: string;
		position: number;
		status: string;
		created_at: string;
		data_json: string;
	}>(
		`SELECT id, scope, position, status, created_at, data_json FROM ai_responses WHERE scope = ?`,
		scope,
	);
	for (const row of aiRows) {
		previewDb.run(
			`INSERT INTO ai_responses (id, scope, position, status, created_at, data_json)
			VALUES (?, ?, ?, ?, ?, ?)`,
			row.id,
			row.scope,
			row.position,
			row.status,
			row.created_at,
			row.data_json,
		);
	}

	reindexCampaignFts(previewDb, slug);
}

export async function withCampaignPreview<T>(
	getDefaultDb: () => SqliteDatabase,
	slug: string,
	action: () => Promise<T>,
): Promise<T> {
	const sourceDb = getPreviewOrDefaultDb(getDefaultDb);
	const previewDb = openSqliteDatabase(":memory:");
	try {
		initializeSchema(previewDb);
		previewDb.transaction(() => {
			for (const monster of sourceDb.all<{
				id: string;
				name: string;
				name_normalized: string;
				data_json: string;
			}>(`SELECT id, name, name_normalized, data_json FROM custom_monsters`)) {
				previewDb.run(
					`INSERT INTO custom_monsters (id, name, name_normalized, data_json) VALUES (?, ?, ?, ?)`,
					monster.id,
					monster.name,
					monster.name_normalized,
					monster.data_json,
				);
			}
			for (const fav of sourceDb.all<{ source: string; name: string }>(
				`SELECT source, name FROM favorites`,
			)) {
				previewDb.run(
					`INSERT INTO favorites (source, name) VALUES (?, ?)`,
					fav.source,
					fav.name,
				);
			}
			for (const table of sourceDb.all<{
				id: string;
				name: string;
				sort_order: number;
				built_in_key: string | null;
				data_json: string;
			}>(
				`SELECT id, name, sort_order, built_in_key, data_json FROM random_tables`,
			)) {
				previewDb.run(
					`INSERT INTO random_tables (id, name, sort_order, built_in_key, data_json) VALUES (?, ?, ?, ?, ?)`,
					table.id,
					table.name,
					table.sort_order,
					table.built_in_key,
					table.data_json,
				);
			}
			for (const tpl of sourceDb.all<{
				id: string;
				name: string;
				sort_order: number;
				created_at: string;
				updated_at: string;
				data_json: string;
			}>(
				`SELECT id, name, sort_order, created_at, updated_at, data_json FROM encounter_templates`,
			)) {
				previewDb.run(
					`INSERT INTO encounter_templates (id, name, sort_order, created_at, updated_at, data_json) VALUES (?, ?, ?, ?, ?, ?)`,
					tpl.id,
					tpl.name,
					tpl.sort_order,
					tpl.created_at,
					tpl.updated_at,
					tpl.data_json,
				);
			}
			const seededMeta = sourceDb.get<{ key: string; value_json: string }>(
				`SELECT key, value_json FROM schema_meta WHERE key = ?`,
				"random_tables_seeded",
			);
			if (seededMeta) {
				previewDb.run(
					`INSERT OR REPLACE INTO schema_meta (key, value_json) VALUES (?, ?)`,
					seededMeta.key,
					seededMeta.value_json,
				);
			}
			for (const setting of sourceDb.all<{ key: string; value_json: string }>(
				`SELECT key, value_json FROM settings`,
			)) {
				previewDb.run(
					`INSERT INTO settings (key, value_json) VALUES (?, ?)`,
					setting.key,
					setting.value_json,
				);
			}
			if (slug !== "bestiary") {
				copyCampaignIntoPreview(sourceDb, previewDb, slug);
			}
		});
		return await previewStorage.run({ db: previewDb }, action);
	} finally {
		previewDb.close();
	}
}

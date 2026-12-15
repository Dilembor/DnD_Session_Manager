import type { SqliteDatabase } from "./sqliteClient.ts";

export const SQLITE_SCHEMA_VERSION = 2;

function getTableSql(db: SqliteDatabase, tableName: string): string {
	const row = db.get<{ sql: string | null }>(
		`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`,
		tableName,
	);
	return String(row?.sql || "");
}

function upgradeLegacySchema(db: SqliteDatabase): void {
	const aiResponsesSql = getTableSql(db, "ai_responses");
	if (/id\s+TEXT\s+PRIMARY\s+KEY/i.test(aiResponsesSql)) {
		db.transaction(() => {
			db.exec(`
				CREATE TABLE ai_responses_v2 (
					id TEXT NOT NULL,
					scope TEXT NOT NULL,
					position INTEGER NOT NULL DEFAULT 0,
					status TEXT NOT NULL,
					created_at TEXT NOT NULL,
					data_json TEXT NOT NULL,
					PRIMARY KEY (scope, id)
				);
				INSERT INTO ai_responses_v2 (id, scope, position, status, created_at, data_json)
				SELECT id, scope, position, status, created_at, data_json FROM ai_responses;
				DROP TABLE ai_responses;
				ALTER TABLE ai_responses_v2 RENAME TO ai_responses;
				CREATE INDEX IF NOT EXISTS idx_ai_responses_scope
					ON ai_responses(scope, position);
			`);
		});
	}

	const aiChatsSql = getTableSql(db, "ai_chats");
	if (/id\s+TEXT\s+PRIMARY\s+KEY/i.test(aiChatsSql)) {
		db.transaction(() => {
			db.exec(`
				CREATE TABLE ai_chats_v2 (
					id TEXT NOT NULL,
					scope TEXT NOT NULL,
					updated_at INTEGER NOT NULL DEFAULT 0,
					data_json TEXT NOT NULL,
					PRIMARY KEY (scope, id)
				);
				INSERT INTO ai_chats_v2 (id, scope, updated_at, data_json)
				SELECT id, scope, updated_at, data_json FROM ai_chats;
				DROP TABLE ai_chats;
				ALTER TABLE ai_chats_v2 RENAME TO ai_chats;
				CREATE INDEX IF NOT EXISTS idx_ai_chats_scope
					ON ai_chats(scope, updated_at DESC);
			`);
		});
	}

	const customMonstersSql = getTableSql(db, "custom_monsters");
	if (/name_normalized\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(customMonstersSql)) {
		db.transaction(() => {
			db.exec(`
				CREATE TABLE custom_monsters_v2 (
					id TEXT PRIMARY KEY,
					name TEXT NOT NULL,
					name_normalized TEXT NOT NULL,
					data_json TEXT NOT NULL
				);
				INSERT INTO custom_monsters_v2 (id, name, name_normalized, data_json)
				SELECT id, name, name_normalized, data_json FROM custom_monsters;
				DROP TABLE custom_monsters;
				ALTER TABLE custom_monsters_v2 RENAME TO custom_monsters;
				CREATE INDEX IF NOT EXISTS idx_custom_monsters_name
					ON custom_monsters(name_normalized);
			`);
		});
	}
}

export function initializeSchema(db: SqliteDatabase): void {
	db.exec(`
		CREATE TABLE IF NOT EXISTS schema_meta (
			key TEXT PRIMARY KEY,
			value_json TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS campaigns (
			slug TEXT PRIMARY KEY,
			id TEXT NOT NULL,
			name TEXT NOT NULL,
			sort_order INTEGER NOT NULL DEFAULT 0,
			completed INTEGER NOT NULL DEFAULT 0,
			completed_at TEXT,
			created_at TEXT,
			data_json TEXT NOT NULL
		);

		CREATE INDEX IF NOT EXISTS idx_campaigns_id ON campaigns(id);

		CREATE TABLE IF NOT EXISTS campaign_entities (
			campaign_slug TEXT NOT NULL REFERENCES campaigns(slug) ON DELETE CASCADE ON UPDATE CASCADE,
			type TEXT NOT NULL,
			slug TEXT NOT NULL,
			id TEXT NOT NULL,
			sort_order INTEGER NOT NULL DEFAULT 0,
			display_name TEXT NOT NULL,
			data_json TEXT NOT NULL,
			PRIMARY KEY (campaign_slug, type, slug)
		);

		CREATE INDEX IF NOT EXISTS idx_campaign_entities_order
			ON campaign_entities(campaign_slug, type, sort_order);

		CREATE TABLE IF NOT EXISTS sessions (
			campaign_slug TEXT NOT NULL REFERENCES campaigns(slug) ON DELETE CASCADE ON UPDATE CASCADE,
			file_name TEXT NOT NULL,
			id TEXT NOT NULL,
			name TEXT NOT NULL,
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at TEXT,
			data_json TEXT NOT NULL,
			PRIMARY KEY (campaign_slug, file_name)
		);

		CREATE INDEX IF NOT EXISTS idx_sessions_order
			ON sessions(campaign_slug, sort_order);

		CREATE TABLE IF NOT EXISTS custom_monsters (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			name_normalized TEXT NOT NULL,
			data_json TEXT NOT NULL
		);

		CREATE INDEX IF NOT EXISTS idx_custom_monsters_name
			ON custom_monsters(name_normalized);

		CREATE TABLE IF NOT EXISTS favorites (
			source TEXT NOT NULL,
			name TEXT NOT NULL,
			PRIMARY KEY (source, name)
		);

		CREATE TABLE IF NOT EXISTS settings (
			key TEXT PRIMARY KEY,
			value_json TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS ai_responses (
			id TEXT NOT NULL,
			scope TEXT NOT NULL,
			position INTEGER NOT NULL DEFAULT 0,
			status TEXT NOT NULL,
			created_at TEXT NOT NULL,
			data_json TEXT NOT NULL,
			PRIMARY KEY (scope, id)
		);

		CREATE INDEX IF NOT EXISTS idx_ai_responses_scope
			ON ai_responses(scope, position);

		CREATE TABLE IF NOT EXISTS ai_chats (
			id TEXT NOT NULL,
			scope TEXT NOT NULL,
			updated_at INTEGER NOT NULL DEFAULT 0,
			data_json TEXT NOT NULL,
			PRIMARY KEY (scope, id)
		);

		CREATE INDEX IF NOT EXISTS idx_ai_chats_scope
			ON ai_chats(scope, updated_at DESC);

		CREATE TABLE IF NOT EXISTS ai_chats_meta (
			scope TEXT PRIMARY KEY,
			legacy_history_migrated INTEGER NOT NULL DEFAULT 0
		);

		CREATE TABLE IF NOT EXISTS ai_plan_journals (
			id TEXT PRIMARY KEY,
			campaign TEXT NOT NULL,
			data_json TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS history_journals (
			scope TEXT PRIMARY KEY,
			version INTEGER NOT NULL DEFAULT 1,
			revision INTEGER NOT NULL DEFAULT 0,
			data_json TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS history_pending (
			scope TEXT NOT NULL,
			transaction_id TEXT NOT NULL,
			key TEXT NOT NULL DEFAULT '',
			data_json TEXT NOT NULL,
			PRIMARY KEY (scope, transaction_id, key)
		);

		CREATE TABLE IF NOT EXISTS history_tombstones (
			transaction_id TEXT NOT NULL,
			key TEXT NOT NULL,
			kind TEXT NOT NULL DEFAULT 'snapshot',
			data_json TEXT NOT NULL,
			PRIMARY KEY (transaction_id, key, kind)
		);

		CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
			campaign_slug UNINDEXED,
			resource_type UNINDEXED,
			resource_key UNINDEXED,
			title,
			body
		);
	`);

	upgradeLegacySchema(db);

	db.run(
		`INSERT OR REPLACE INTO schema_meta (key, value_json) VALUES (?, ?)`,
		"schema_version",
		JSON.stringify(SQLITE_SCHEMA_VERSION),
	);
}

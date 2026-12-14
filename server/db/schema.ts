import type { SqliteDatabase } from "./sqliteClient.ts";

export const SQLITE_SCHEMA_VERSION = 1;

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
			name_normalized TEXT NOT NULL UNIQUE,
			data_json TEXT NOT NULL
		);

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
			id TEXT PRIMARY KEY,
			scope TEXT NOT NULL,
			position INTEGER NOT NULL DEFAULT 0,
			status TEXT NOT NULL,
			created_at TEXT NOT NULL,
			data_json TEXT NOT NULL
		);

		CREATE INDEX IF NOT EXISTS idx_ai_responses_scope
			ON ai_responses(scope, position);

		CREATE TABLE IF NOT EXISTS ai_chats (
			id TEXT PRIMARY KEY,
			scope TEXT NOT NULL,
			updated_at INTEGER NOT NULL DEFAULT 0,
			data_json TEXT NOT NULL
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

	db.run(
		`INSERT OR IGNORE INTO schema_meta (key, value_json) VALUES (?, ?)`,
		"schema_version",
		JSON.stringify(SQLITE_SCHEMA_VERSION),
	);
}

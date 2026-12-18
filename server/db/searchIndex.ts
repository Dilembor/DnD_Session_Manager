import type { SqliteDatabase } from "./sqliteClient.ts";

export interface FtsSearchHit {
	campaignSlug: string;
	resourceType: string;
	resourceKey: string;
	title: string;
	snippet: string;
	rank: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function pushText(parts: string[], value: unknown): void {
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed) parts.push(trimmed);
		return;
	}
	if (typeof value === "number" || typeof value === "boolean") {
		parts.push(String(value));
	}
}

function collectNoteTexts(parts: string[], notes: unknown): void {
	if (!Array.isArray(notes)) return;
	for (const item of notes) {
		const note = asRecord(item);
		if (!note) continue;
		pushText(parts, note.title);
		pushText(parts, note.text);
	}
}

function collectEntityTextParts(entity: Record<string, unknown>): { title: string; body: string } {
	const first = typeof entity.firstName === "string" ? entity.firstName.trim() : "";
	const last = typeof entity.lastName === "string" ? entity.lastName.trim() : "";
	const combined = `${first} ${last}`.trim();
	const title =
		combined ||
		(typeof entity.name === "string" ? entity.name.trim() : "") ||
		(typeof entity.title === "string" ? entity.title.trim() : "") ||
		(typeof entity.slug === "string" ? entity.slug.trim() : "");

	const parts: string[] = [];
	pushText(parts, entity.race);
	pushText(parts, entity.class);
	pushText(parts, entity.description);
	pushText(parts, entity.motivation);
	pushText(parts, entity.trait);
	pushText(parts, entity.appearance);
	pushText(parts, entity.personality);
	pushText(parts, entity.backstory);
	pushText(parts, entity.secrets);
	collectNoteTexts(parts, entity.notes);
	return { title, body: parts.join("\n") };
}

function collectCampaignTextParts(meta: Record<string, unknown>): { title: string; body: string } {
	const title = typeof meta.name === "string" ? meta.name.trim() : "";
	const parts: string[] = [];
	pushText(parts, meta.description);
	collectNoteTexts(parts, meta.notes);
	return { title, body: parts.join("\n") };
}

function collectSessionTextParts(session: Record<string, unknown>): { title: string; body: string } {
	const title = typeof session.name === "string" ? session.name.trim() : "";
	const parts: string[] = [];
	const data = asRecord(session.data);
	if (data) {
		pushText(parts, data.result_text);
		collectNoteTexts(parts, data.notes);
		if (Array.isArray(data.scenes)) {
			for (const rawScene of data.scenes) {
				const scene = asRecord(rawScene);
				if (!scene) continue;
				const texts = asRecord(scene.texts);
				if (texts) {
					pushText(parts, texts.summary);
					pushText(parts, texts.goal);
					pushText(parts, texts.stakes);
					pushText(parts, texts.location);
				}
				collectNoteTexts(parts, scene.notes);
				if (Array.isArray(scene.npcs)) {
					for (const rawNpc of scene.npcs) {
						const npc = asRecord(rawNpc);
						if (!npc) continue;
						pushText(parts, npc.name);
						pushText(parts, npc.description);
					}
				}
			}
		}
		for (const inlineKey of ["npcs", "locations"] as const) {
			const items = data[inlineKey];
			if (!Array.isArray(items)) continue;
			for (const rawItem of items) {
				const item = asRecord(rawItem);
				if (!item) continue;
				const extracted = collectEntityTextParts(item);
				pushText(parts, extracted.title);
				pushText(parts, extracted.body);
			}
		}
		if (Array.isArray(data.encounters)) {
			for (const rawEncounter of data.encounters) {
				const encounter = asRecord(rawEncounter);
				if (!encounter) continue;
				pushText(parts, encounter.name);
				if (Array.isArray(encounter.monsters)) {
					for (const rawMonster of encounter.monsters) {
						const monster = asRecord(rawMonster);
						if (!monster) continue;
						pushText(parts, monster.name);
						pushText(parts, monster.nameOverride);
					}
				}
			}
		}
	}
	return { title, body: parts.join("\n") };
}

function replaceFtsRow(
	db: SqliteDatabase,
	campaignSlug: string,
	resourceType: string,
	resourceKey: string,
	title: string,
	body: string,
): void {
	const existing = db.get<{ id: number }>(
		`SELECT id FROM search_fts_docs WHERE campaign_slug = ? AND resource_type = ? AND resource_key = ?`,
		campaignSlug,
		resourceType,
		resourceKey,
	);
	let rowId: number | bigint;
	if (existing) {
		rowId = existing.id;
		db.run(`DELETE FROM search_fts WHERE rowid = ?`, rowId);
	} else {
		const inserted = db.run(
			`INSERT INTO search_fts_docs (campaign_slug, resource_type, resource_key) VALUES (?, ?, ?)`,
			campaignSlug,
			resourceType,
			resourceKey,
		);
		rowId = inserted.lastInsertRowid;
	}
	db.run(
		`INSERT INTO search_fts (rowid, campaign_slug, resource_type, resource_key, title, body) VALUES (?, ?, ?, ?, ?, ?)`,
		rowId,
		campaignSlug,
		resourceType,
		resourceKey,
		title,
		body,
	);
}

export function upsertCampaignFts(
	db: SqliteDatabase,
	campaignSlug: string,
	meta: Record<string, unknown>,
): void {
	const { title, body } = collectCampaignTextParts(meta);
	replaceFtsRow(db, campaignSlug, "campaign", campaignSlug, title, body);
}

export function upsertEntityFts(
	db: SqliteDatabase,
	campaignSlug: string,
	type: string,
	entitySlug: string,
	entity: Record<string, unknown>,
): void {
	const { title, body } = collectEntityTextParts(entity);
	replaceFtsRow(db, campaignSlug, `entity:${type}`, entitySlug, title, body);
}

export function upsertSessionFts(
	db: SqliteDatabase,
	campaignSlug: string,
	fileName: string,
	session: Record<string, unknown>,
): void {
	const { title, body } = collectSessionTextParts(session);
	replaceFtsRow(db, campaignSlug, "session", fileName, title, body);
}

export function deleteFtsResource(
	db: SqliteDatabase,
	campaignSlug: string,
	resourceType: string,
	resourceKey: string,
): void {
	const existing = db.get<{ id: number }>(
		`SELECT id FROM search_fts_docs WHERE campaign_slug = ? AND resource_type = ? AND resource_key = ?`,
		campaignSlug,
		resourceType,
		resourceKey,
	);
	if (existing) {
		db.run(`DELETE FROM search_fts WHERE rowid = ?`, existing.id);
		db.run(`DELETE FROM search_fts_docs WHERE id = ?`, existing.id);
		return;
	}
	db.run(
		`DELETE FROM search_fts WHERE campaign_slug = ? AND resource_type = ? AND resource_key = ?`,
		campaignSlug,
		resourceType,
		resourceKey,
	);
}

export function deleteCampaignFts(db: SqliteDatabase, campaignSlug: string): void {
	const rows = db.all<{ id: number }>(
		`SELECT id FROM search_fts_docs WHERE campaign_slug = ?`,
		campaignSlug,
	);
	for (const row of rows) {
		db.run(`DELETE FROM search_fts WHERE rowid = ?`, row.id);
	}
	db.run(`DELETE FROM search_fts_docs WHERE campaign_slug = ?`, campaignSlug);
	if (rows.length === 0) {
		db.run(`DELETE FROM search_fts WHERE campaign_slug = ?`, campaignSlug);
	}
}

export function rebuildAllFtsIndex(db: SqliteDatabase): void {
	db.transaction(() => {
		db.exec(`DELETE FROM search_fts; DELETE FROM search_fts_docs;`);
		for (const row of db.all<{ slug: string; data_json: string }>(
			`SELECT slug, data_json FROM campaigns`,
		)) {
			upsertCampaignFts(
				db,
				row.slug,
				JSON.parse(row.data_json) as Record<string, unknown>,
			);
		}
		for (const row of db.all<{
			campaign_slug: string;
			type: string;
			slug: string;
			data_json: string;
		}>(`SELECT campaign_slug, type, slug, data_json FROM campaign_entities`)) {
			upsertEntityFts(
				db,
				row.campaign_slug,
				row.type,
				row.slug,
				JSON.parse(row.data_json) as Record<string, unknown>,
			);
		}
		for (const row of db.all<{
			campaign_slug: string;
			file_name: string;
			data_json: string;
		}>(`SELECT campaign_slug, file_name, data_json FROM sessions`)) {
			upsertSessionFts(
				db,
				row.campaign_slug,
				row.file_name,
				JSON.parse(row.data_json) as Record<string, unknown>,
			);
		}
	});
}

export function reindexCampaignFts(db: SqliteDatabase, campaignSlug: string): void {
	db.transaction(() => {
		deleteCampaignFts(db, campaignSlug);
		const campaignRow = db.get<{ data_json: string }>(
			`SELECT data_json FROM campaigns WHERE slug = ?`,
			campaignSlug,
		);
		if (!campaignRow) return;
		upsertCampaignFts(
			db,
			campaignSlug,
			JSON.parse(campaignRow.data_json) as Record<string, unknown>,
		);

		const entityRows = db.all<{ type: string; slug: string; data_json: string }>(
			`SELECT type, slug, data_json FROM campaign_entities WHERE campaign_slug = ?`,
			campaignSlug,
		);
		for (const row of entityRows) {
			upsertEntityFts(
				db,
				campaignSlug,
				row.type,
				row.slug,
				JSON.parse(row.data_json) as Record<string, unknown>,
			);
		}

		const sessionRows = db.all<{ file_name: string; data_json: string }>(
			`SELECT file_name, data_json FROM sessions WHERE campaign_slug = ?`,
			campaignSlug,
		);
		for (const row of sessionRows) {
			upsertSessionFts(
				db,
				campaignSlug,
				row.file_name,
				JSON.parse(row.data_json) as Record<string, unknown>,
			);
		}
	});
}

function buildFtsMatchQuery(rawQuery: string): string {
	const tokens = String(rawQuery || "")
		.trim()
		.split(/\s+/)
		.map((token) => token.replace(/"/g, "\"\"").trim())
		.filter(Boolean);
	if (tokens.length === 0) return "";
	return tokens.map((token) => `"${token}"*`).join(" AND ");
}

export function searchCampaignFts(
	db: SqliteDatabase,
	campaignSlug: string,
	query: string,
	limit = 50,
): FtsSearchHit[] {
	const matchExpr = buildFtsMatchQuery(query);
	if (!matchExpr) return [];
	const safeLimit = Math.max(1, Math.min(500, Math.trunc(limit)));
	const rows = db.all<{
		campaign_slug: string;
		resource_type: string;
		resource_key: string;
		title: string;
		snippet: string;
		rank: number;
	}>(
		`SELECT
			campaign_slug,
			resource_type,
			resource_key,
			title,
			snippet(search_fts, -1, '', '', '...', 24) AS snippet,
			bm25(search_fts) AS rank
		FROM search_fts
		WHERE campaign_slug = ? AND search_fts MATCH ?
		ORDER BY rank
		LIMIT ?`,
		campaignSlug,
		matchExpr,
		safeLimit,
	);
	return rows.map((row) => ({
		campaignSlug: row.campaign_slug,
		resourceType: row.resource_type,
		resourceKey: row.resource_key,
		title: row.title,
		snippet: row.snippet,
		rank: row.rank,
	}));
}

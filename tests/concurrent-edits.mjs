import { createHistoryService } from "../server/modules/history/application/historyService.ts";
import assert from "node:assert/strict";
import { createSessionCommands } from "../server/modules/session/application/sessionCommands.ts";
import { createSqliteSessionRepository } from "../server/modules/session/infrastructure/sqliteSessionRepository.ts";
import { createBestiaryCommands } from "../server/modules/bestiary/application/bestiaryCommands.ts";
import { createSqliteBestiaryRepository } from "../server/modules/bestiary/infrastructure/sqliteBestiaryRepository.ts";
import { __test as tracking } from "../server/modules/history/http/historyTrackingMiddleware.ts";
import { __test as realtime } from "../server/realtime.ts";
import { getSessionSyncAction } from "../src/pages/session/model/sessionPagePresentation.ts";

export async function testConcurrentEdits(storage) {
	const sessions = createSessionCommands(createSqliteSessionRepository(storage));
	const campaignSlug = "місто";
	await storage.writeCampaign(campaignSlug, { id: "sync-test", name: "Місто" });
	const note = { id: 0, text: "Початок" };
	const created = await sessions.create({
		campaignSlug, payload: { name: "Ніч 1", data: { notes: [note], scenes: [] } },
	});
	const key = { campaignSlug, fileName: created.fileName };
	const first = await sessions.get(key);
	const second = await sessions.get(key);
	first.data.scenes.push({ id: 1 });
	second.data.notes[0].text = "Друга версія";
	await sessions.update({ ...key, patch: first });
	await assert.rejects(sessions.update({ ...key, patch: second }), { status: 409 });
	const change = { ...key, noteId: "0", expected: note, updates: { text: "Правка графа" } };
	const saved = await sessions.updateNote(change);
	assert.equal(saved.data.notes[0].text, "Правка графа");
	assert.deepEqual(saved.data.scenes, [{ id: 1 }]);
	await assert.rejects(sessions.updateNote(change), { status: 409 });
	assert.equal("_revision" in await storage.readSession(campaignSlug, key.fileName), false);
	const service = createHistoryService(storage);
	await storage.writeCampaign("other", { id: "other", name: "Друга" });
	const chat = await service.beginCampaign(campaignSlug, "ai.apply");
	let timer;
	try {
		const other = await Promise.race([
			service.beginCampaign("other", "session.patch"),
			new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error("Unrelated campaign blocked by chat")), 3000);
			}),
		]);
		await service.finishCampaign(other);
	} finally {
		clearTimeout(timer);
		await service.finishCampaign(chat);
	}
	const bestiary = createBestiaryCommands(createSqliteBestiaryRepository(storage));
	const before = await storage.readCustomBestiaryMonsters();
	await Promise.all(["Синій вовк", "Зелений вовк"].map(name => bestiary.createCustom({ name })));
	await assert.rejects(bestiary.replaceCustom({ monsters: [], expected: before }), { status: 409 });
	await assert.rejects(bestiary.createCustom({ name: " СИНІЙ ВОВК " }), { status: 409 });
	assert.equal((await storage.readCustomBestiaryMonsters()).length, before.length + 2);
	for (const slug of ["important", "archives", "history", "reorder"]) {
		const path = `/api/campaigns/${slug}/sessions/imported.json`;
		assert.deepEqual(tracking.getTrackingTarget({ path, method: "PATCH" }), { kind: "campaign", slug });
	}
	const event = realtime.describeChange({
		method: "PATCH",
		originalUrl: `/api/campaigns/${encodeURIComponent(campaignSlug)}/sessions/${encodeURIComponent(key.fileName)}`,
	});
	assert.equal(getSessionSyncAction(event, campaignSlug, key.fileName, false), "reload");
	assert.equal(getSessionSyncAction(event, campaignSlug, key.fileName, true), "ignore");
}

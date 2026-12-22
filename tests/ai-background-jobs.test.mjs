import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { createChatJobs } from "../server/modules/ai/application/chatJobs.ts";

function fixture() {
	const db = new DatabaseSync(":memory:");
	const store = {
		getDb: () => ({
			run: (sql, ...args) => db.prepare(sql).run(...args),
			all: sql => db.prepare(sql).all(),
		}),
		exportCampaignBundle: async () => ({ meta: { name: "original" } }),
	};
	const gates = new Map();
	const events = [];
	const history = {
		async beginCampaign() {
			events.push("begin");
			return { before: { meta: { name: "edited" } } };
		},
		async finishCampaign(_, failed) { events.push(failed ? "failed" : "finish"); },
	};
	const commands = {
		getChat: async () => ({ updatedAt: 1 }),
		async sendMessage({ chatId, signal, beginCommit, onStreamEvent }) {
			onStreamEvent({ type: "delta", text: chatId });
			await new Promise((resolve, reject) => {
				gates.set(chatId, resolve);
				signal.addEventListener("abort", () => reject(signal.reason));
			});
			events.push(await beginCommit());
			return {};
		},
	};
	const manager = () => createChatJobs(commands, history, store);
	return { manager, jobs: manager(), gates, events, db };
}

test("different chats run concurrently and only commit holds campaign history", async () => {
	const { jobs, gates, events, db } = fixture();
	const first = jobs.start("world", "a", {});
	const second = jobs.start("world", "b", {});
	assert.throws(() => jobs.start("world", "a", {}), { status: 409 });
	await tick();
	assert.deepEqual(jobs.list("world").map(job => job.text), ["a", "b"]);
	assert.deepEqual(events, []);
	assert.equal(jobs.cancel("another", first.id).cancelled, false);
	jobs.cancel("world", first.id);
	gates.get("b")();
	await tick();
	assert.equal(first.status, "cancelled");
	assert.equal(second.status, "completed");
	assert.deepEqual(events, ["begin", false, "finish"]);
	assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_pending_jobs").get().n, 0);
	db.close();
});

test("local jobs queue, cancel independently and restart detects unfinished work", async () => {
	const { jobs, manager, db } = fixture();
	const payload = { model: "ollama/test" };
	jobs.start("world", "a", payload);
	const queued = jobs.start("world", "b", payload);
	assert.equal(queued.status, "queued");
	jobs.cancel("world", queued.id);
	assert.equal(queued.status, "cancelled");
	assert.deepEqual(manager().list("world").map(job => job.status), ["interrupted"]);
	db.close();
});

test("a waiting local chat starts when the previous generation finishes", async () => {
	const { jobs, gates, db } = fixture();
	const model = "ollama/test";
	const a = jobs.start("world", "first", { model });
	const b = jobs.start("other", "second", { model });
	await tick();
	assert.equal(b.status, "queued");
	gates.get("first")();
	await tick();
	assert.equal(a.status, "completed");
	assert.equal(b.status, "running");
	assert.equal(b.text, "second");
	gates.get("second")();
	await tick();
	assert.equal(b.status, "completed");
	db.close();
});

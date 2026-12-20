import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openSqliteDatabase } from "../server/db/sqliteClient.ts";
import { initializeSchema } from "../server/db/schema.ts";
import { createLibrary, modelDirectory } from "../server/modules/ai/infrastructure/modelLibrary.ts";
import { createDownloadQueue } from "../server/modules/ai/application/downloadQueue.ts";
import { groupWeights, repositoryId, downloadWeight } from "../server/modules/ai/infrastructure/huggingFace.ts";
import { importOllamaFile } from "../server/modules/ai/infrastructure/ollamaImport.ts";
import { connectionRepository } from "../server/modules/ai/infrastructure/connectionRepository.ts";

async function until(check) {
	for (let i = 0; i < 500; i++) {
		if (check()) return;
		await delay(10);
	}
	assert.fail("Queue never reached expected state");
}

export async function testModelLibrary(root) {
	const input = Buffer.from("GGUFтестові дані");
	const sha = createHash("sha256").update(input).digest("hex");
	const part = { path: "model-Q4_K_M.gguf", size: input.length, expected: sha };
	const [set] = groupWeights([part, { ...part, path: "mmproj-f16.gguf" }, { ...part, path: "../unsafe.gguf" }]);
	assert.equal(set.quantization, "Q4_K_M");
	const shards = [2, 1].map(n => ({ ...part, path: "weights/model-0000" + n + "-of-00002.gguf" }));
	assert.equal(groupWeights(shards)[0].complete, true);
	assert.equal(groupWeights(shards.slice(1))[0].complete, false);
	assert.equal(repositoryId("https://huggingface.co/org/model"), "org/model");
	assert.throws(() => repositoryId("https://example.com/org/model"));
	const directory = path.join(root, "Моделі ШІ");
	const database = path.join(root, "library.sqlite");
	const repo = "org/model";
	const rev = "a".repeat(40);
	const describe = async () => ({ id: repo, sets: [set] });
	let db = openSqliteDatabase(database);
	const original = globalThis.fetch;
	const oldToken = process.env.HF_TOKEN;
	try {
		process.env.HF_TOKEN = "test-token";
		const headers = [];
		globalThis.fetch = async (_url, init) => {
			headers.push(init.headers.get("Authorization"));
			return headers.length === 1 ? new Response(null, { status: 302, headers: { location: "https://cdn-lfs.hf.co/sample" } }) : new Response(input);
		};
		await downloadWeight(repo, rev, part, 0, new AbortController().signal);
		assert.deepEqual(headers, ["Bearer test-token", null]);
		globalThis.fetch = async () => new Response(null, { status: 302, headers: { location: "https://example.org/sample" } });
		await assert.rejects(downloadWeight(repo, rev, part, 0, new AbortController().signal), /redirect/);
		globalThis.fetch = original;
		initializeSchema(db);
		const registry = connectionRepository(db);
		registry.seed("ollama/demo:latest");
		registry.seed("ollama/demo:latest");
		assert.deepEqual(registry.list().map(item => item.id), ["gemini", "ollama"]);
		assert.equal(registry.lookup("ollama/demo:latest").remoteId, "demo:latest");
		registry.remove("ollama");
		registry.save({ id: "example", name: "Власний сервер", category: "local", type: "openai", enabled: true, baseUrl: "http://localhost:1234/v1" });
		registry.register("example", "model/v1/test", true);
		const [model] = registry.models("example");
		registry.setOptions(model.id, { context: 32100, vision: false });
		const linked = path.join(root, "linked-data");
		await fs.mkdir(path.join(root, "store"), { recursive: true });
		await fs.symlink(path.resolve(root, "store"), linked, "junction");
		const local = await fs.realpath(root);
		assert.equal(modelDirectory(root), path.join(local, "ai", "models"));
		assert.equal(modelDirectory(linked), path.join(local, "ai-models"));
		assert.ok((await createLibrary(db, modelDirectory(linked)).snapshot()).folders[0].free > 0);
		let lib = createLibrary(db, directory);
		const partial = async () => new Response(input.subarray(0, 7));
		let queue = createDownloadQueue(lib, partial, describe);
		const { id } = await queue.enqueue(repo, rev, set.name, directory);
		await until(() => queue.status()[0]?.state === "failed");
		assert.equal(lib.list().length, 0);
		await assert.rejects(queue.enqueue(repo, rev, set.name, directory), /already/);
		db.close();
		db = openSqliteDatabase(database);
		initializeSchema(db);
		const reopened = connectionRepository(db);
		reopened.seed("ollama/demo:latest");
		assert.equal(reopened.owner("ollama/demo:latest"), undefined);
		assert.equal(reopened.owner(model.id).name, "Власний сервер");
		assert.equal(reopened.reconcile("example", ["model/v1/test"])[0].id, model.id);
		assert.deepEqual(reopened.lookup(model.id).options, { context: 32100, vision: false });
		lib = createLibrary(db, directory);
		let from;
		queue = createDownloadQueue(lib, async (_repo, _rev, _part, offset) => {
			from = offset;
			return new Response(input.subarray(offset), { status: 206, headers: {
				"Content-Range": "bytes 7-" + (input.length - 1) + "/" + input.length,
			} });
		}, describe);
		queue.restore();
		await queue.control(id, "resume");
		await until(() => !queue.status().length);
		assert.equal(from, 7);
		const entry = lib.get(id);
		assert.equal(entry.hashes[0], sha);
		assert.equal(await lib.valid(entry), true);
		await lib.link(id, model.id, "manual");
		db.close();
		db = openSqliteDatabase(database);
		initializeSchema(db);
		lib = createLibrary(db, directory);
		assert.equal((await lib.snapshot()).files[0].links[0].modelId, model.id);
		connectionRepository(db).remove("example");
		assert.deepEqual((await lib.snapshot()).files[0].links, []);
		const calls = [];
		globalThis.fetch = async (url, options) => {
			calls.push(options.method || "GET");
			if (url.endsWith("/tags")) return Response.json({ models: [] });
			if (options.method === "HEAD") return new Response(null, { status: 404 });
			if (url.endsWith("/blobs/sha256:" + sha)) {
				assert.equal(options.headers["Content-Length"], String(input.length));
				assert.equal(options.duplex, "half");
				assert.deepEqual(Buffer.from(await new Response(options.body).arrayBuffer()), input);
				return new Response(null, { status: 201 });
			}
			assert.deepEqual(JSON.parse(options.body).files, { [part.path]: "sha256:" + sha });
			return Response.json({ status: "success" });
		};
		assert.equal(await importOllamaFile(entry, "http://local/api", "test", new AbortController().signal), "test:latest");
		assert.deepEqual(calls, ["GET", "HEAD", "POST", "GET", "POST"]);
		globalThis.fetch = async () => Response.json({ models: [{ name: "test:latest" }] });
		await assert.rejects(importOllamaFile(entry, "http://local/api", "test", new AbortController().signal), /already/);
		globalThis.fetch = original;
		await lib.remove(id, true);
		assert.equal(lib.list().length, 0);
		const huge = { ...set, size: Number.MAX_SAFE_INTEGER };
		await assert.rejects(createDownloadQueue(lib, partial, async () => ({ sets: [huge] }))
			.enqueue(repo, rev, set.name, directory), /disk space/);
		let interrupted = true;
		queue = createDownloadQueue(lib, async () => new Response(interrupted ? input.subarray(0, 6) : input), describe);
		const second = await queue.enqueue(repo, rev, set.name, directory);
		await until(() => queue.status()[0]?.state === "failed");
		interrupted = false;
		await queue.control(second.id, "resume");
		await until(() => !queue.status().length);
		assert.equal(lib.get(second.id).hashes[0], sha);
		await lib.remove(second.id, true);
		queue = createDownloadQueue(lib, async () => new Response(Buffer.alloc(input.length, 1)), describe);
		const bad = await queue.enqueue(repo, rev, set.name, directory);
		await until(() => queue.status()[0]?.state === "failed");
		assert.equal(lib.list().length, 0);
		await queue.control(bad.id, "cancel");
		assert.equal(lib.jobs().length, 0);
		const changed = Buffer.from(input);
		changed[changed.length - 1] ^= 1;
		queue = createDownloadQueue(lib, async () => new Response(changed), describe);
		const wrong = await queue.enqueue(repo, rev, set.name, directory);
		await until(() => queue.status()[0]?.state === "failed");
		assert.match(queue.status()[0].error, /Checksum/);
		await queue.control(wrong.id, "cancel");
		let started = false;
		queue = createDownloadQueue(lib, async (_repo, _rev, _part, _offset, signal) => new Response(new ReadableStream({
			start(controller) {
				started = true;
				signal.addEventListener("abort", () => controller.error(signal.reason));
				controller.enqueue(input.subarray(0, 7));
			},
		})), describe);
		const paused = await queue.enqueue(repo, rev, set.name, directory);
		await until(() => started && queue.status()[0].bytes === 7);
		await queue.control(paused.id, "pause");
		assert.equal(lib.jobs()[0].state, "paused");
		queue = createDownloadQueue(lib, async () => new Response(input), describe);
		queue.restore();
		assert.equal(queue.status()[0].state, "paused");
		await queue.control(paused.id, "cancel");
		assert.deepEqual(await fs.readdir(directory), []);
		const external = path.join(directory, "Книга пригод.gguf");
		await fs.writeFile(external, input);
		assert.equal((await lib.scan(directory)).count, 1);
		assert.equal((await lib.scan(directory)).count, 0);
		const externalId = lib.list()[0].id;
		await assert.rejects(lib.remove(externalId, true), /managed/);
		const moved = path.join(directory, "Новий файл.gguf");
		await fs.rename(external, moved);
		assert.equal((await lib.snapshot()).files[0].available, false);
		await lib.scan(moved, externalId);
		assert.equal((await lib.snapshot()).files[0].available, true);
		await lib.remove(externalId, false);
		assert.deepEqual(await fs.readFile(moved), input);
	} finally {
		globalThis.fetch = original;
		if (oldToken === undefined) delete process.env.HF_TOKEN;
		else process.env.HF_TOKEN = oldToken;
		db.close();
	}
}

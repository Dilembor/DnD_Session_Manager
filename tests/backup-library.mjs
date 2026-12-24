import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createBackupLibrary,
	previewArchive,
} from "../server/modules/backups/infrastructure/backupLibrary.ts";
import { createDownload } from "../server/modules/backups/application/backupCommands.ts";
const root = await mkdtemp(join(tmpdir(), "prm-library-"));
try {
	let clock = Date.now(),
		offline = false;
	const archive = (name) =>
		createDownload({ scope: "all", campaigns: [{ bundle: { meta: { id: "one", name } } }] }, "test.gz");
	const remote = new Map();
	const cloud = {
		async account() {
			return "user";
		},
		async list() {
			return [...remote.values()];
		},
		async upload(name, bytes, owner, source) {
			if (offline) throw Error("Offline");
			assert.equal(owner, "user");
			remote.set(name, { name, id: name, size: bytes.length, source, bytes });
		},
		async remove(id) {
			remote.delete(id);
		},
		async read(id) {
			return remote.get(id).bytes;
		},
	};
	const open = () =>
		createBackupLibrary(
			root,
			async () => archive("Кампанія"),
			cloud,
			() => clock,
		);
	const lib = open();
	await lib.tick();
	assert.equal((await lib.status()).rows.length, 0);
	await lib.create();
	await lib.safety();
	const config = { enabled: true, hours: 1, keep: 2, mirror: true };
	await lib.configure(config);
	offline = true;
	await Promise.all([lib.tick(), lib.tick()]);
	assert.equal((await lib.status()).rows.length, 3);
	assert.equal((await lib.status()).failure, "Offline");
	offline = false;
	await lib.tick();
	assert.equal(remote.size, 1);
	const foreign = "automatic-" + clock + "-11111111-1111-1111-1111-111111111111.prma.gz";
	remote.set(foreign, { id: foreign, name: foreign, size: 10, source: "another-device" });
	for (let i = 0; i < 3; i++) {
		clock += 3600000;
		await open().tick();
	}
	const { rows } = await lib.status();
	assert.deepEqual(rows.map((r) => r.kind).sort(), ["automatic", "automatic", "manual", "safety"]);
	assert.equal(remote.size, 3);
	assert(remote.has(foreign));
	const bytes = (await lib.read(rows[0].id, false)).bytes;
	assert.deepEqual((await lib.read(rows[0].id, true)).bytes, bytes);
	assert.deepEqual(previewArchive(bytes, archive("Новий запис").buffer).updated, ["Кампанія"]);
	assert.notEqual(previewArchive(bytes, bytes).token, previewArchive(bytes, archive("Змінено").buffer).token);
	await assert.rejects(lib.remove("../schedule.json", false));
	await assert.rejects(lib.configure({ ...config, keep: 0 }));
	await lib.remove(rows[0].id, true);
	assert(!remote.has(rows[0].id));
	await lib.tick();
	assert(remote.has(rows[0].id));
	await lib.configure({ ...config, enabled: false });
	clock += 3600000;
	await lib.tick();
	assert.deepEqual((await lib.status()).rows, rows);
	console.log("PASS backup schedule, rotation, offline retry, preview and device isolation");
} finally {
	await rm(root, { recursive: true, force: true });
}

const fs = require("fs"),
	assert = require("node:assert/strict");
const testRoot = process.env.LOCALAPPDATA = fs.mkdtempSync(require("path").join(require("os").tmpdir(), "sync-test-"));
const home = process.env.LOCALAPPDATA + "/DnDSessionManager/DriveSQLite/";
fs.mkdirSync(home, { recursive: true });
fs.writeFileSync(home + "account.json", JSON.stringify({ auto: true, id: "test", refresh_token: "test" }));
const d = require("../server/modules/drive/driveSync.ts"),
	files = new Map();
const library = (...ids) => ({
	scope: "all",
	campaigns: ids.map((id) => ({
		bundle: { meta: { id, base64: "ordinary text" } },
		images: [{ relativePath: "picture", base64: "aGk=" }],
	})),
	applicationData: {},
});
let local = library("A", "B"),
	db = { DB_PATH: "A.sqlite" };
d.configure(
	{
		exportSyncPayload: () => structuredClone(local),
		exportAllArchive: () => ({ buffer: Buffer.from("test") }),
		importArchive: ({ payload }) => {
			local = payload;
		},
	},
	{ run: (_, cb) => cb() },
	db,
);
global.fetch = async (url, o = {}) => {
	if (url.includes("oauth2")) return Response.json({ access_token: "test", expires_in: 3600 });
	const u = new URL(url),
		q = u.searchParams.get("q"),
		id = u.pathname.split("/").pop();
	if (q) {
		const name = q.includes("mimeType") ? "folder" : q.split("name='")[1].split("'")[0];
		return Response.json({
			files: files.has(name.replaceAll(".", "_")) ? [{ id: name.replaceAll(".", "_") }] : [],
		});
	}
	if (o.method === "POST") {
		if (typeof o.body === "string") {
			files.set("folder", 1);
			return Response.json({ id: "folder" });
		}
		const buf = Buffer.from(await o.body.arrayBuffer()),
			sep = Buffer.from("\r\n\r\n"),
			i = buf.indexOf(sep, buf.indexOf(sep) + 4) + 4,
			n = buf.toString("utf8", 0, i).match(/"name":"([^"]+)"/)[1];
		files.set(n.replaceAll(".", "_"), buf.subarray(i, buf.lastIndexOf(Buffer.from("\r\n--"))));
		return Response.json({ id: n.replaceAll(".", "_") });
	}
	if (o.method === "PATCH") files.set(id, o.body);
	assert(files.has(id), id);
	return new Response(files.get(id), { headers: { etag: "test" } });
};
async function status() {
	let s;
	await d.router.stack
		.find((x) => x.route?.path === "/status")
		.route.stack[0].handle({}, { json: (r) => (s = r) });
	return s;
}
async function sync(options = {}, mode = "manual") {
	await d.start(mode, options);
	const s = await status();
	console.log(mode, s.message, s.history.length);
	return s;
}
(async () => {
	assert.equal((await sync()).failed, false);
	d.markDirty();
	assert.equal((await status()).dirty, false);
	local = library("A", "B", "real-change");
	d.markDirty();
	assert.equal((await status()).dirty, true);
	local = library("A", "B");
	d.markDirty();
	assert.equal((await status()).dirty, false);
	const exit = await sync({}, "exit");
	assert.equal(exit.lastExit.result, "Up to date");
	db.DB_PATH = "B.sqlite";
	local = library();
	await sync({}, "startup");
	assert.deepEqual(local, library("A", "B"));
	local = library("A");
	let s = await sync({}, "exit");
	assert(!s.review);
	assert.equal(s.stats.upload.campaigns, 1);
	assert.equal(s.history.length, 1);
	local = library("A", "C");
	await sync();
	local = library("A", "C", "D");
	s = await sync();
	assert.equal(s.history.length, 2);
	const restore = s.history[1].digest;
	s = await sync({ direction: "restore", restore });
	assert(s.review);
	s = await sync({ direction: "restore", restore, confirm: s.review.token });
	assert(!s.failed);
	assert.deepEqual(local, library("A"));
	local = library();
	await sync();
	assert.deepEqual(local, library("A"));
	local = library("Z");
	s = await sync({ direction: "drive" });
	assert(s.review);
	local = library("Y");
	assert((await sync({ direction: "drive", confirm: s.review.token })).failed);
	assert.deepEqual(local, library("Y"));
	// Exercise the same archive and SQLite adapters as the running server.
	const { createSqliteStorage } = require("../server/storage.ts");
	const { createBackupCommands } = require("../server/modules/backups/application/backupCommands.ts");
	const {
		createSqliteBackupRepository,
	} = require("../server/modules/backups/infrastructure/sqliteBackupRepository.ts");
	const { syncImageReader } = require("../server/storage/archives.ts");
	files.clear();
	files.set("folder", 1);
	const storage = createSqliteStorage({ dataDir: process.env.LOCALAPPDATA + "/library" });
	try {
		await storage.initializeStorage();
		const commands = createBackupCommands(createSqliteBackupRepository(storage));
		d.configure(commands, syncImageReader, storage);
		await storage.writeCampaign("demo", { id: "demo", slug: "demo", name: "Пригода" });
		const saved = {
			id: "session",
			name: "Сесія",
			data: { encounters: [{ id: "e", name: "Бій", monsters: [], dmBoard: { round: 3 } }] },
		};
		await storage.writeSession("demo", "test.json", saved);
		const picture = storage.IMAGES_DIR + "/demo/map.png";
		fs.mkdirSync(require("path").dirname(picture), { recursive: true });
		fs.writeFileSync(picture, "original");
		let result = await sync();
		assert(!result.failed, result.message);
		assert(files.has("backup-sqlite_prma_gz"));
		await storage.writeSession("demo", "test.json", { ...saved, name: "Зміни" });
		fs.writeFileSync(picture, "modified");
		result = await sync({ direction: "drive" });
		assert(result.review, result.message);
		result = await sync({ direction: "drive", confirm: result.review.token });
		assert(!result.failed, result.message);
		const restored = await storage.readSession("demo", "test.json");
		assert.equal(restored.name, saved.name);
		assert.equal(restored.data.encounters[0].dmBoard.round, 3);
		assert.equal(fs.readFileSync(picture, "utf8"), "original");
	} finally {
		storage.close();
	}
	const toggle = async (mode, enabled) => {
		await d.router.stack
			.find((x) => x.route?.path === "/auto")
			.route.stack[0].handle({ body: { mode, enabled } }, { json: () => {} });
		return status();
	};
	const offAtExit = await toggle("exit", false);
	assert.equal(offAtExit.exit, false);
	assert.equal(offAtExit.startup, true);
	const manualOnly = await toggle("startup", false);
	assert.equal(manualOnly.startup, false);
	assert.equal(manualOnly.exit, false);
	const exitOnly = await toggle("exit", true);
	assert.equal(exitOnly.exit, true);
	assert.equal(exitOnly.startup, false);
	// The full backup channel stays independent from the sync index.
	const bytes = Buffer.from("Кампанія");
	const fileName = "automatic-1798062898351-11111111-1111-1111-1111-111111111111.prma.gz";
	let trashed = false;
	global.fetch = async (url, options = {}) => {
		const u = new URL(url);
		if (u.hostname === "oauth2.googleapis.com")
			return Response.json({ access_token: "test", expires_in: 3600 });
		if (options.method === "POST") {
			assert.equal(u.searchParams.get("uploadType"), "multipart");
			const body = await options.body.text();
			assert(body.includes(fileName) && body.includes("Кампанія") && body.includes('"prmArchive":"v1"'));
			return Response.json({ id: "backup" });
		}
		if (u.searchParams.has("q")) {
			assert.match(u.searchParams.get("q"), /prmArchive/);
			return Response.json({
				files: trashed
					? []
					: [
							{
								id: "backup",
								name: fileName,
								size: String(bytes.length),
								appProperties: { source: "device" },
							},
						],
			});
		}
		assert(u.pathname.endsWith("/backup"));
		if (options.method === "PATCH") {
			trashed = JSON.parse(options.body).trashed;
			return Response.json({});
		}
		assert.equal(u.searchParams.get("alt"), "media");
		return new Response(bytes);
	};
	await d.cloudBackups.upload(fileName, bytes, "test", "device");
	const [copy] = await d.cloudBackups.list();
	assert.equal(copy.source, "device");
	assert.equal(copy.size, bytes.length);
	assert.deepEqual(await d.cloudBackups.read(copy.id), bytes);
	await d.cloudBackups.remove(copy.id);
	assert.deepEqual(await d.cloudBackups.list(), []);
	console.log("PASS");
})().catch((e) => {
	console.error(e);
	process.exitCode = 1;
}).finally(() => fs.rmSync(testRoot, { recursive: true, force: true, maxRetries: 3 }));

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
		bundle: { meta: { id } },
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
const revisions = new Map(),
	idx = "sync-sqlite_json";
let seq = 0,
	locks = 0,
	stale = false;
const publish = () => revisions.set("v" + ++seq, files.get(idx));
global.fetch = async (url, o = {}) => {
	if (url.includes("oauth2")) return Response.json({ access_token: "test", expires_in: 3600 });
	const u = new URL(url),
		q = u.searchParams.get("q"),
		id = u.pathname.split("/").pop();
	if (q?.endsWith("in parents"))
		return Response.json({ files: Array.from(files, ([id, b]) => ({ id, size: b.length })) });
	if (id === "revisions")
		return Response.json({
			revisions: Array.from(revisions, ([id, b]) => ({
				id,
				size: b.length,
				modifiedTime: new Date(1000 * Number(id.slice(1))).toISOString(),
			})),
		});
	if (u.pathname.includes("/revisions/")) {
		if (o.method === "DELETE") {
			assert.notEqual(id, "v" + seq);
			revisions.delete(id);
			return new Response("ok");
		}
		return new Response(revisions.get(id));
	}
	if (id === idx && o.method === "DELETE") {
		assert.equal(o.headers["If-Match"], "test");
		files.delete(idx);
		revisions.clear();
		return new Response("ok");
	}
	if (id === idx && u.pathname.includes("/v2/") && u.searchParams.has("fields")) {
		locks++;
		return Response.json({ etag: "test", version: String(seq), headRevisionId: stale ? "other" : "v" + seq });
	}
	if (id === idx && u.searchParams.has("fields"))
		return Response.json({
			version: String(seq),
			headRevisionId: "v" + seq,
			name: "sync-sqlite.json",
			parents: ["folder"],
			mimeType: "application/octet-stream",
		});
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
		if (n === "sync-sqlite.json") publish();
		return Response.json({ id: n.replaceAll(".", "_") });
	}
	if (o.method === "PUT") {
		assert.equal(o.headers["If-Match"], "test");
		assert(u.pathname.includes("/v2/"));
	}
	if (o.method === "PATCH" || o.method === "PUT") {
		files.set(id, o.body);
		if (id === idx) publish();
	}
	assert(files.has(id), id);
	return new Response(files.get(id));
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

async function versions(body = {}) {
	let result;
	await d.router.stack
		.find((x) => x.route?.path === "/versions")
		.route.stack[0].handle(
			{ body },
			{
				json: (r) => (result = r),
				status: () => ({
					type() { return this; },
					send: (m) => {
						throw Error(m);
					},
				}),
			},
		);
	return result;
}
(async () => {
	await sync();
	for (const name of ["C", "D", "E"]) {
		local = library("A", "B", "C");
		local.campaigns[2].bundle.meta.name = name;
		await sync();
	}
	let report = await versions();
	assert.equal(report.rows.length, 4);
	assert(!report.partial);
	assert(report.bytes > report.extra);
	const options = { direction: "download", restore: "v1" };
	const s = await sync(options);
	assert(s.review);
	await sync({ ...options, confirm: s.review.token });
	assert.deepEqual(local, library("A", "B"));
	assert.equal(seq, 4);
	await sync({}, "exit");
	assert.equal(seq, 4);
	await sync();
	assert.deepEqual(
		local,
		Object.assign(library("A", "B", "C"), {
			campaigns: [
				...library("A", "B").campaigns,
				{ ...library("C").campaigns[0], bundle: { meta: { id: "C", name: "E" } } },
			],
		}),
	);
	const locksBeforeDelete = locks;
	assert.equal(locksBeforeDelete, 3, "Each existing index update needs a conditional write token");
	await assert.rejects(versions({ remove: ["v4"], nonce: report.nonce }));
	await versions({ remove: ["v1"], nonce: report.nonce });
	assert(!revisions.has("v1"));
	assert.equal(locks, locksBeforeDelete, "Removing an older revision must not rewrite the index");
	report = await versions();
	assert.equal(report.rows.length, 3);
	stale = true;
	await assert.rejects(
		versions({ remove: ["v4"], nonce: report.nonce, phrase: "DELETE CURRENT", replacement: "v2" }),
		/Drive changed/,
	);
	assert(revisions.has("v4"));
	stale = false;
	report = await versions();
	await versions({ remove: ["v4"], nonce: report.nonce, phrase: "DELETE CURRENT", replacement: "v2" });
	assert(!revisions.has("v4"));
	assert.equal(JSON.parse(files.get(idx)).digest, JSON.parse(revisions.get("v2")).digest);
	report = await versions();
	const wipe = { nonce: report.nonce, remove: report.rows.map((r) => r.id) };
	await assert.rejects(versions(wipe));
	assert(files.has(idx));
	await versions({ ...wipe, phrase: "DELETE ALL" });
	assert(!files.has(idx));
	assert(files.has("backup-sqlite_prma_gz"));
	const startSeq = seq;
	for (let i = 0; i < 10; i++) {
		local.campaigns[0].bundle.meta.name = "Edit " + i;
		const result = await sync(i === 0 ? { direction: "local" } : {});
		if (result.review) await sync({ direction: "local", confirm: result.review.token });
		assert(revisions.size <= 7);
	}
	assert.equal(seq, startSeq + 10);
	const saved = seq;
	await sync({}, "startup");
	await sync({}, "exit");
	await sync();
	assert.equal(seq, saved);
	assert.deepEqual(
		[...revisions.keys()],
		Array.from({ length: 7 }, (_, i) => "v" + (saved - 6 + i)),
	);
	assert.equal((await versions()).rows.length, 7);
	console.log("PASS versions");
})().catch((e) => {
	console.error(e);
	process.exitCode = 1;
}).finally(() => fs.rmSync(testRoot, { recursive: true, force: true, maxRetries: 3 }));

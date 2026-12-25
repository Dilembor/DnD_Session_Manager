import {
	archiveImages,
	hash,
	inventory,
	compare,
	summary,
	parallel,
	mergeLibrary,
} from "./libraryData.ts";
import { renameWithRetry } from "../../storage/paths.ts";
import { createAccountProtection } from "./accountProtection.ts";
import { playSyncSound } from "./syncSound.ts";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { homedir } from "node:os";
import express, { type RequestHandler } from "express";
import * as delta from "./driveDelta.ts";
import * as historyApi from "./driveHistory.ts";
import type { DriveClient, Lifecycle, Mode, SyncOptions } from "./types.ts";
import type { SqliteStorage } from "../../storage.ts";
import type { syncImageReader } from "../../storage/archives.ts";
import type { createBackupCommands } from "../backups/application/backupCommands.ts";

type Commands = ReturnType<typeof createBackupCommands>;
type Report = Awaited<ReturnType<typeof historyApi.scan>> & {
	localImages?: number;
	localCampaigns?: number;
};
type Credentials = {
	client_id: string;
	client_secret: string;
	refresh_token: string;
	id: string;
	library?: string;
	auto?: boolean;
	startup?: boolean;
	exit?: boolean;
};
type VersionRequest = {
	remove?: string[];
	phrase?: string;
	replacement?: string;
	nonce?: string;
};
let storage: SqliteStorage;
let reader: typeof syncImageReader;
let token: { key: string; value: string; until: number } | null = null;
let deadline: AbortSignal | undefined;
const timeout = (ms: number) =>
	deadline ? AbortSignal.any([deadline, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
let backups: Commands;
let safetyCopy: ((bytes: Buffer) => Promise<unknown>) | undefined;
let hooks: Lifecycle;
function configure(
	commands: Commands,
	imageReader: typeof syncImageReader,
	sqlite: SqliteStorage,
	safety?: typeof safetyCopy,
	lifecycle: Lifecycle = {},
) {
	hooks = lifecycle;
	safetyCopy = safety;
	storage = sqlite;
	reader = imageReader;
	backups = commands;
}
const router = express.Router();
const home = path.join(
	process.env.LOCALAPPDATA || homedir(),
	"DnDSessionManager",
	"DriveSQLite",
);
const port = Number(process.env.PORT || 5000);
const origin = "http://localhost:" + port;
const hosts = ["localhost", "127.0.0.1", "[::1]"];
const origins = new Set(
	hosts.flatMap((host) => [port, 3000].map((p) => "http://" + host + ":" + p)),
);
const redirect_uri = origin + "/api/drive/callback";
function library() {
	return hash(path.resolve(storage.DB_PATH));
}
function key(account: Credentials) {
	return hash(account.id + "|" + library());
}
let review:
	| (SyncOptions & { reason: string; stats: unknown; fingerprint: string; token: string })
	| null = null;
let versions: unknown[] | null = null;
let catalogue: { index: string; account: string; report: Report; nonce: string } | null = null;

const accountProtection = createAccountProtection();
async function load(name: string) {
	try {
		const raw = await fs.readFile(path.join(home, name), "utf8");
		return JSON.parse(name === "account.json" ? await accountProtection.decode(raw) : raw);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return {};
	}
}
async function atomicWrite(file: string, bytes: string | Buffer) {
	const temp = file + "." + crypto.randomUUID() + ".tmp";
	try {
		await fs.writeFile(temp, bytes, { mode: 0o600, flag: "wx" });
		await renameWithRetry(temp, file);
	} finally {
		await fs.rm(temp, { force: true });
	}
}
async function save(name: string, value: unknown) {
	await fs.mkdir(home, { recursive: true, mode: 0o700 });
	const file = path.join(home, name);
	const json = JSON.stringify(value);
	await atomicWrite(file, name === "account.json" ? await accountProtection.encode(json) : json);
}
let dirty = false,
	failed = false,
	exitError = "";
let localRevision = 0,
	verifiedRevision = 0,
	checking: Promise<void> | null = null;
async function verifyLocal(account: Credentials, baseline?: string) {
	if (!account.id || running || verifiedRevision === localRevision) return;
	if (!checking) {
		const revision = localRevision;
		checking = (async () => {
			const saved = baseline ? null : await load(key(account) + ".json");
			const expected = baseline || saved?.localDigest || saved?.digest;
			const actual = (await snapshot(false)).digest;
			if (!running && revision === localRevision) {
				dirty = actual !== expected;
				verifiedRevision = revision;
			}
		})().finally(() => {
			checking = null;
		});
	}
	await checking;
}
let pending: {
	state: string;
	code_verifier: string;
	expires: number;
	returnOrigin?: string;
	client_id: string;
	client_secret: string;
} | null = null;
let running: Promise<unknown> | null = null;
let message = "",
	conflict = "",
	changed = false;
async function exchange(params: Record<string, string>) {
	const response = await fetch("https://oauth2.googleapis.com/token", {
		method: "POST",
		body: new URLSearchParams(params),
		signal: timeout(15000),
	});
	if (!response.ok)
		throw Error("Google authorization expired or rejected. Reconnect Google Drive.");
	return response.json() as Promise<{
		access_token: string;
		expires_in: number;
		refresh_token?: string;
	}>;
}
const api = "https://www.googleapis.com/drive/v3/files";
function driveClient(bearer: string): DriveClient {
	return async (url, options = {}) => {
		const response = await fetch(url, {
			...options,
			signal: timeout(90000),
			headers: { ...options.headers, Authorization: "Bearer " + bearer },
		});
		if (response.status === 401) token = null;
		if (response.status === 412)
			throw Error("Drive changed during the operation. Refresh versions.");
		if (!response.ok) {
			const detail = await response.json().catch(() => null);
			throw Error(
				"Google Drive HTTP " +
					response.status +
					": " +
					((detail as { error?: { message?: string } })?.error?.message ||
						"Retry or reconnect."),
			);
		}
		return response;
	};
}
router.use((req, res, next) => {
	res.set("Cache-Control", "no-store");
	if (
		!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") ||
		!hosts.some((host) => req.headers.host === host + ":" + req.socket.localPort) ||
		(req.path !== "/callback" &&
			(req.method !== "POST" ||
				!origins.has(req.headers.origin ?? "") ||
				req.get("X-DnD") !== "1"))
	)
		return res.sendStatus(403);
	next();
});
function route(
	method: "post" | "get",
	name: string,
	fn: (req: express.Request, res: express.Response) => Promise<void>,
) {
	router[method]("/" + name, async (req, res) => {
		try {
			await fn(req, res);
		} catch (error) {
			res
				.status(400)
				.type("text/plain")
				.send(
					name === "callback"
						? "Sign-in failed. Return to Sync data and try again."
						: (error as Error).message,
				);
		}
	});
}
route("post", "login", async (req, res) => {
	const { client_id, client_secret } = req.body;
	if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(client_id) || !client_secret)
		throw Error("Enter Web client credentials.");
	const state = crypto.randomBytes(32).toString("hex");
	const code_verifier = crypto.randomBytes(48).toString("base64url");
	pending = {
		returnOrigin: req.headers.origin,
		state,
		code_verifier,
		client_id,
		client_secret,
		expires: Date.now() + 600000,
	};
	res.json({
		url:
			"https://accounts.google.com/o/oauth2/v2/auth?" +
			new URLSearchParams({
				client_id,
				redirect_uri,
				state,
				response_type: "code",
				access_type: "offline",
				prompt: "consent select_account",
				scope: "https://www.googleapis.com/auth/drive.file",
				code_challenge_method: "S256",
				code_challenge: crypto.createHash("sha256").update(code_verifier).digest("base64url"),
			}),
	});
});
route("get", "callback", async (req, res) => {
	if (
		!pending ||
		pending.state !== req.query.state ||
		Date.now() > pending.expires ||
		typeof req.query.code !== "string" ||
		running
	)
		throw Error("Sign-in cancelled or expired. Return to Sync data.");
	const { client_id, client_secret, code_verifier, returnOrigin } = pending;
	pending = null;
	const tokens = await exchange({
		client_id,
		client_secret,
		code_verifier,
		redirect_uri,
		code: req.query.code,
		grant_type: "authorization_code",
	});
	if (!tokens.refresh_token) throw Error("Offline access was not granted.");
	const drive = driveClient(tokens.access_token);
	const { user } = (await (
		await drive(
			"https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,permissionId)",
		)
	).json()) as { user: { permissionId: string; emailAddress: string } };
	await save("account.json", {
		client_id,
		client_secret,
		refresh_token: tokens.refresh_token,
		email: user.emailAddress,
		id: user.permissionId,
		auto: false,
		library: library(),
	});
	catalogue = review = versions = null;
	dirty = failed = false;
	exitError = "";
	message = "Connected. Select Sync now to compare files.";
	conflict = "";
	res.redirect(returnOrigin + "/?drive=connected");
});
route("post", "disconnect", async (req, res) => {
	if (running || scanning) throw Error("Sync in progress.");
	pending = null;
	token = null;
	await save("account.json", {});
	catalogue = review = versions = null;
	dirty = failed = false;
	message = conflict = exitError = "";
	res.json({});
});
route("post", "status", async (req, res) => {
	const account = await load("account.json");
	const { email, folder } = account;

	const {
		last,
		stats,
		history = [],
		baseline,
		mode,
		cleanupWarning,
	} = account.id ? await load(key(account) + ".status.json") : {};
	await verifyLocal(account, baseline);
	const lastExit = account.id ? await load(key(account) + ".last-exit.json") : {};
	res.json({
		redirectUri: redirect_uri,
		mode,
		lastExit,
		cleanupWarning,
		checking: verifiedRevision !== localRevision && !!account.id,
		email,
		startup: automatic(account, "startup"),
		exit: automatic(account, "exit"),
		last,
		folder,
		stats,
		history: versions || history,
		review,
		message,
		conflict,
		dirty,
		failed,
		exitError,
		busy: !!running,
	});
});
route("post", "auto", async (req, res) => {
	const account = await load("account.json");
	if (!account.id || running) throw Error("Connect first or wait for sync.");
	const { mode, enabled } = req.body;
	if (!["startup", "exit"].includes(mode) || typeof enabled !== "boolean")
		throw Error("Invalid sync schedule");
	await save("account.json", {
		...account,
		library: library(),
		startup: automatic(account, "startup"),
		exit: automatic(account, "exit"),
		auto: false,
		[mode]: enabled,
	});
	res.json({});
});
// Sync a consistent logical snapshot, never the live SQLite database or WAL.
let cache: Record<string, string> | undefined;
async function snapshot(writeCache = true) {
	cache ??= await load(library() + ".images.json");
	const images = new Map<string, () => Promise<Buffer>>(),
		next: Record<string, string> = {};
	async function image(file: string) {
		const stat = await fs.stat(file, { bigint: true });
		const key = hash(
			file + "|" + stat.ino + "|" + stat.size + "|" + stat.mtimeNs + "|" + stat.ctimeNs,
		);
		const digest = cache?.[key] || hash(await fs.readFile(file));
		next[key] = digest;
		images.set(digest, async () => fs.readFile(file));
		return "sync:" + digest;
	}
	const payload = await reader.run(image, () => backups.exportSyncPayload());
	Reflect.deleteProperty(payload, "exportedAt");
	for (const entry of archiveImages(payload)) {
		const value = entry.base64;
		if (typeof value !== "string") throw Error("Invalid archive image.");
		if (value.startsWith("sync:") && images.has(value.slice(5)))
			entry.base64 = { imageDigest: value.slice(5) };
		else {
			const bytes = Buffer.from(value, "base64");
			const digest = hash(bytes);
			images.set(digest, async () => bytes);
			entry.base64 = { imageDigest: digest };
		}
	}
	const json = JSON.stringify(payload);
	if (writeCache && JSON.stringify(next) !== JSON.stringify(cache))
		await save(library() + ".images.json", next);
	cache = next;
	return { json, images, digest: hash(json) };
}
// Only overwrite a single existing SQLite record when all other fields match.
async function singleRecord(before: string, target: string) {
	if (!storage) return;
	const after = JSON.parse(target);
	const here = JSON.parse(before);
	let write;
	for (const [i, campaign] of here.campaigns.entries()) {
		const bundle = campaign.bundle;
		const next = after.campaigns[i]?.bundle;
		if (!bundle?.meta?.id || next?.meta?.id !== bundle.meta.id) return;
		const groups = [
			["sessions", bundle.sessions, next.sessions],
			...Object.keys(bundle.entities || {}).map((k) => [
				k,
				bundle.entities[k],
				next.entities?.[k],
			]),
		];
		for (const [type, rows, updates] of groups) {
			if (!Array.isArray(rows) || rows.length !== updates?.length) return;
			for (let j = 0; j < rows.length; j++) {
				const a = rows[j],
					b = updates[j];
				if (JSON.stringify(a) === JSON.stringify(b)) continue;
				if (write || !a || !b) return;
				const slugs = await storage.findCampaignSlugsById(bundle.meta.id);
				if (slugs.length !== 1) return;
				if (type === "sessions") {
					if (
						!a.fileName ||
						a.fileName !== b.fileName ||
						!b.content ||
						typeof b.content !== "object" ||
						a.content?.id !== b.content.id
					)
						return;
					write = async () => {
						await storage.writeSession(slugs[0], a.fileName, b.content);
						return slugs[0];
					};
				} else {
					if (!a.slug || a.slug !== b.slug || a.id !== b.id) return;
					write = async () => {
						await storage.writeEntity(slugs[0], type, a.slug, b);
						return slugs[0];
					};
				}
				rows[j] = b;
			}
		}
	}
	if (JSON.stringify(here) === target) return write;
}

async function authorizedClient(account: Credentials) {
	const { client_id, client_secret, refresh_token } = account;
	if (!token || token.key !== refresh_token || token.until <= Date.now()) {
		const result = await exchange({
			client_id,
			client_secret,
			refresh_token,
			grant_type: "refresh_token",
		});
		token = {
			key: refresh_token,
			value: result.access_token,
			until: Date.now() + 1000 * (result.expires_in - 90),
		};
	}
	return driveClient(token.value);
}
async function listVersions(body: VersionRequest) {
	const account = await load("account.json");
	if (!account.id) throw Error("Sign in first.");
	const drive = await authorizedClient(account);
	async function find(q: string) {
		const query = new URLSearchParams({
			q: "trashed=false and " + q,
			fields: "files(id)",
			pageSize: "2",
		});
		const { files } = (await (await drive(api + "?" + query)).json()) as {
			files: { id: string }[];
		};
		if (files.length !== 1)
			throw Error(files.length ? "Duplicate Drive libraries." : "No shared library found.");
		return files[0].id;
	}
	const folder = await find(
		"mimeType='application/vnd.google-apps.folder' and appProperties has { key='dndSync' and value='v1' }",
	);
	const index = await find("'" + folder + "' in parents and name='sync-sqlite.json'");
	const response = await drive(api + "/" + index + "?alt=media");
	const head = (await response.json()) as delta.Head;
	if (!body.remove) {
		const report: Report = await historyApi.scan(
			drive,
			index,
			folder,
			head,
			parallel,
			summary,
			inventory,
			compare,
		);
		const local = await snapshot();
		const matching = report.rows.find((row) => row.digest === local.digest);
		if (matching) matching.onPC = true;
		report.localImages = local.images.size;
		report.localCampaigns = JSON.parse(local.json).campaigns.length;
		catalogue = { index, account: account.id, report, nonce: crypto.randomUUID() };
		return { ...report, nonce: catalogue.nonce };
	}
	if (
		!catalogue ||
		catalogue.account !== account.id ||
		catalogue.index !== index ||
		catalogue.nonce !== body.nonce ||
		!Array.isArray(body.remove)
	)
		throw Error("Refresh versions first.");
	const ids = [...new Set(body.remove)];
	const { rows, headId } = catalogue.report;
	const selected = ids
		.map((id) => rows.find((r) => r.id === id))
		.filter((r) => r !== undefined);
	if (!ids.length || selected.length !== ids.length) throw Error("Invalid selection.");
	const all = ids.length === rows.length;
	const replace = ids.includes(headId);
	const meta = await historyApi.metadata(drive, index);
	if (meta.headRevisionId !== headId)
		throw Error("The current Drive version changed. Refresh versions.");
	if (
		meta.trashed ||
		!meta.parents?.includes(folder) ||
		meta.name !== "sync-sqlite.json" ||
		meta.mimeType?.startsWith("application/vnd.google-apps.")
	)
		throw Error("The sync index was moved, renamed or trashed. Check the Drive folder.");
	if (all) {
		if (body.phrase !== "DELETE ALL" || catalogue.report.partial)
			throw Error("Full deletion requires a complete scan and DELETE ALL.");
		const lock = await historyApi.indexLock(drive, index, meta, response.headers.get("etag"));
		catalogue = null;
		await drive("https://www.googleapis.com/drive/" + lock.version + "/files/" + index, {
			method: "DELETE",
			headers: { "If-Match": lock.etag },
		});
		versions = [];
		conflict = "pending";
		message =
			"Drive version history removed. Local data kept. Use Upload to Drive to start again.";
		await save(key(account) + ".hold.json", { reason: message });
		await save(key(account) + ".status.json", {});
		return { cleared: true };
	}
	let next: delta.Head = head;
	if (replace) {
		const row = rows.find((r) => r.id === body.replacement && !ids.includes(r.id) && !r.error);
		if (!row || body.phrase !== "DELETE CURRENT")
			throw Error("Choose an unchecked version to make current.");
		const replacement = row.saved
			? head.history?.find((h) => "saved-" + h.digest === row.id)
			: await historyApi.revision(drive, index, row.id);
		if (!replacement || replacement.digest !== row.digest) throw Error("Replacement changed.");
		next = replacement;
		const checked = await delta.resolve(next, {}, async (id) =>
			Buffer.from(await (await drive(api + "/" + id + "?alt=media")).arrayBuffer()),
		);
		if (hash(checked.json) !== row.digest || !inventory(checked.json).size)
			throw Error("Choose a valid non-empty replacement.");
	}
	const keep = (head.history || []).filter(
		(h) => h.digest !== next.digest && !selected.some((r) => r.digest === h.digest),
	);
	const revisions = selected.filter((r) => !r.saved).map((r) => r.id);
	catalogue = null;
	let active = headId;
	if (replace || keep.length !== (head.history || []).length) {
		const data = { ...next, history: keep };
		const lock = await historyApi.indexLock(drive, index, meta, response.headers.get("etag"));
		await drive(
			"https://www.googleapis.com/upload/drive/" +
				lock.version +
				"/files/" +
				index +
				"?uploadType=media",
			{
				method: lock.method,
				body: JSON.stringify(data),
				headers: {
					"If-Match": lock.etag,
					"Content-Type": meta.mimeType || "application/octet-stream",
				},
			},
		);
		active = (await historyApi.metadata(drive, index)).headRevisionId;
		if (
			active === headId ||
			((await (await drive(api + "/" + index + "?alt=media")).json()) as delta.Head).digest !==
				next.digest
		)
			throw Error("Drive changed. Refresh versions.");
	}
	if (replace) {
		message = "Current Drive version replaced. Download latest to update this computer.";
		conflict = "pending";
		await save(key(account) + ".hold.json", { reason: message });
	}
	await historyApi.remove(drive, index, revisions, active);
	return {};
}
let scanning: ReturnType<typeof listVersions> | null = null;
route("post", "versions", async (req, res) => {
	if (running || review) throw Error("Finish the current action first.");
	if (!req.body.remove) {
		if (!scanning)
			scanning = listVersions({}).finally(() => {
				scanning = null;
			});
		res.json(await scanning);
		return;
	}
	if (scanning) throw Error("Wait for the version list.");
	const job = listVersions(req.body);
	running = job.catch(() => {});
	try {
		res.json(await job);
	} finally {
		running = null;
	}
});
const uploadApi = "https://www.googleapis.com/upload/drive/v3/files";
async function uploadFile(
	drive: DriveClient,
	properties: object,
	bytes: Buffer,
): Promise<string> {
	const boundary = crypto.randomUUID();
	const metadata = JSON.stringify(properties);
	const body = new Blob([
		"--" + boundary + "\r\nContent-Type: application/json\r\n\r\n",
		metadata,
		"\r\n--" + boundary + "\r\nContent-Type: application/octet-stream\r\n\r\n",
		new Uint8Array(bytes),
		"\r\n--" + boundary + "--\r\n",
	]);
	return (
		(await (
			await drive(uploadApi + "?uploadType=multipart", {
				method: "POST",
				body,
				headers: { "Content-Type": "multipart/related; boundary=" + boundary },
			})
		).json()) as { id: string }
	).id;
}
async function backupClient(owner: string) {
	const account = await load("account.json");
	if (!account.id || account.id !== owner) throw Error("Reconnect the backup account");
	return authorizedClient(account);
}
const cloudBackups = {
	async account() {
		return (await load("account.json")).id;
	},
	async upload(name: string, bytes: Buffer, owner: string, source: string) {
		const drive = await backupClient(owner);
		const result = await uploadFile(
			drive,
			{ name, appProperties: { prmArchive: "v1", source } },
			bytes,
		);
		if (!result) throw Error("Backup upload failed");
	},
	async list() {
		const owner = await this.account(),
			drive = await backupClient(owner);
		const items = [];
		let pageToken;
		do {
			const query = new URLSearchParams({
				q: "trashed=false and appProperties has { key='prmArchive' and value='v1' }",
				fields: "nextPageToken,files(id,name,size,appProperties)",
				pageSize: "100",
			});
			if (pageToken) query.set("pageToken", pageToken);
			const page = (await (await drive(api + "?" + query)).json()) as {
				nextPageToken?: string;
				files: {
					id: string;
					name: string;
					size: string;
					appProperties?: { source?: string };
				}[];
			};
			for (const f of page.files || [])
				items.push({
					id: f.id,
					name: f.name,
					size: Number(f.size),
					source: f.appProperties?.source,
				});
			pageToken = page.nextPageToken;
		} while (pageToken);
		return items;
	},
	async read(id: string) {
		const drive = await backupClient(await this.account());
		return Buffer.from(
			await (await drive(api + "/" + encodeURIComponent(id) + "?alt=media")).arrayBuffer(),
		);
	},
	async remove(id: string) {
		const drive = await backupClient(await this.account());
		await drive(api + "/" + encodeURIComponent(id), {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ trashed: true }),
		});
	},
};
function automatic(account: Credentials, mode: "startup" | "exit") {
	return (
		(!account.library || account.library === library()) &&
		(account[mode] ?? account.auto) === true
	);
}
async function sync(mode: Mode, options: SyncOptions = {}) {
	const { direction = "sync", restore, confirm } = options;
	const manual = mode === "manual";
	if (!manual && (conflict || review)) return;
	if (!["sync", "local", "drive", "restore", "download"].includes(direction))
		throw Error("Invalid action.");
	if (["restore", "download"].includes(direction) && !restore)
		throw Error("Choose a version.");
	const choice = direction === "sync" ? undefined : direction;
	const account = await load("account.json");
	if (!account.id) {
		if (manual) throw Error("Sign in first.");
		return;
	}
	if (mode !== "manual" && !automatic(account, mode)) {
		verifiedRevision = -1;
		return;
	}
	failed = false;
	conflict = "";
	if (mode === "manual") exitError = "";
	const drive = await authorizedClient(account);
	const previous = await load(key(account) + ".json");
	async function find(q: string) {
		const query = new URLSearchParams({
			q: "trashed=false and " + q,
			fields: "files(id,name)",
			pageSize: "2",
		});
		const { files } = (await (await drive(api + "?" + query)).json()) as {
			files: { id: string }[];
		};
		if (files.length > 1)
			throw Error("Multiple matching Drive files. Check duplicates in Drive.");
		return files[0]?.id;
	}
	const folderQuery =
		"mimeType='application/vnd.google-apps.folder' and appProperties has { key='dndSync' and value='v1' }";
	// Resolve the cached folder, its children and local data concurrently.
	const cached = /^[\w-]+$/.test(account.folder || "") ? account.folder : null;
	const children = (id: string) =>
		Promise.all(
			["sync-sqlite.json", "backup-sqlite.prma.gz"].map((name) =>
				find("'" + id + "' in parents and name='" + name + "'"),
			),
		);
	const snapshotRevision = localRevision;
	const [folderId, known, local] = await Promise.all([
		find(folderQuery),
		cached && children(cached),
		snapshot(),
	]);
	let folder = folderId;

	if (
		!folder &&
		(previous.index || account.folder || direction !== "sync" || !inventory(local.json).size)
	)
		throw Error("Drive folder missing. Check your account and Drive trash before syncing.");
	if (!folder) {
		folder = (
			(await (
				await drive(api, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						name: "DnD Session Manager",
						mimeType: "application/vnd.google-apps.folder",
						appProperties: { dndSync: "v1" },
					}),
				})
			).json()) as { id: string }
		).id;
	}
	const inside = "'" + folder + "' in parents and ";

	async function put(
		name: string,
		bytes: Buffer,
		id?: string,
		lock?: Awaited<ReturnType<typeof historyApi.indexLock>>,
	) {
		if (id) {
			const endpoint = lock?.version === "v2" ? uploadApi.replace("/v3/", "/v2/") : uploadApi;
			await drive(endpoint + "/" + id + "?uploadType=media", {
				method: lock?.method ?? "PATCH",
				body: bytes,
				headers: {
					"Content-Type": "application/octet-stream",
					...(lock ? { "If-Match": lock.etag } : {}),
				},
			});
			return id;
		}
		return uploadFile(drive, { name, parents: [folder] }, bytes);
	}
	const indexQuery = inside + "name='sync-sqlite.json'";
	const [indexId, backupId] = folder === cached ? known : await children(folder);
	let index = indexId;
	const replaced = Boolean(index && previous.index && previous.index !== index);
	const response = index && (await drive(api + "/" + index + "?alt=media"));
	const head: delta.Head = response ? ((await response.json()) as delta.Head) : {};
	const remote = await delta.resolve(head, previous, async (id) =>
		Buffer.from(await (await drive(api + "/" + id + "?alt=media")).arrayBuffer()),
	);
	const payloadInfo = JSON.parse(local.json);
	const app = payloadInfo.applicationData || {};
	const empty =
		!payloadInfo.campaigns.length &&
		!local.images.size &&
		!app.customBestiary?.length &&
		!app.favorites?.length &&
		!app.encounterTemplates?.length;
	const fingerprint = hash(
		JSON.stringify([
			account.id,
			folder,
			index,
			backupId,
			local.digest,
			remote.digest,
			head.block,
			direction,
			restore,
		]),
	);
	const confirmed =
		manual && confirm && confirm === review?.token && review.fingerprint === fingerprint;
	review = null;
	if (confirm && !confirmed) throw Error("Files changed. Review again.");
	const history = (head.history || []).slice(0, 2);
	const visible = (list: (delta.Head & { campaigns?: number; imagesCount?: number })[]) =>
		list.map(({ digest, at, campaigns, imagesCount }) => ({
			digest,
			at,
			campaigns,
			images: imagesCount,
		}));
	versions = visible(history);

	function pause(reason: string, stats: unknown) {
		review = { reason, stats, direction, restore, fingerprint, token: crypto.randomUUID() };
		conflict = fingerprint;
		throw Error(reason);
	}
	if (index && hash(remote.json) !== remote.digest) throw Error("Invalid Drive snapshot.");
	const localChanged = local.digest !== (previous.localDigest || previous.digest);
	const driveChanged = replaced || remote.digest !== previous.digest;
	let target = local.json,
		source = remote;
	const here = inventory(local.json),
		there = inventory(remote.json);
	const blank = empty && !here.size;
	if (!index && (backupId || previous.index) && direction !== "local")
		throw Error(
			"Missing Drive index. Check Drive trash or restore your archive before uploading.",
		);
	if (!index && direction !== "local" && direction !== "sync")
		throw Error("No Drive library found.");
	if (!index && blank) throw Error("No data to sync.");
	const historic = direction === "download";
	if (direction === "restore" || historic) {
		let selected = history.find(
			(v) => v.digest === restore || "saved-" + v.digest === restore,
		);
		if (!restore || !index) throw Error("Choose a version.");
		if (!selected) selected = await historyApi.revision(drive, index, restore);
		if (!selected) throw Error("Version unavailable. Refresh history.");
		source = await delta.resolve(selected, {}, async (id) =>
			Buffer.from(await (await drive(api + "/" + id + "?alt=media")).arrayBuffer()),
		);
		if (!source.json || hash(source.json) !== selected.digest) throw Error("Invalid version.");
		target = source.json;
	} else if (direction === "drive") target = remote.json;
	else if (direction === "local") {
		if (blank && index) throw Error("An empty library cannot replace Drive.");
	} else if (index && local.digest !== remote.digest) {
		if (previous.inspection && localChanged && !blank) {
			conflict = fingerprint;
			throw Error(
				"This historical copy was edited. Choose Download latest or Upload to Drive.",
			);
		}
		if (blank || !localChanged) target = remote.json;
		else if (
			!previous.index ||
			replaced ||
			(driveChanged && (!previous.json || previous.localDigest !== previous.digest))
		) {
			conflict = fingerprint;
			throw Error("No shared baseline. Review and choose Download or Upload.");
		} else if (driveChanged) {
			conflict = fingerprint;
			target = mergeLibrary(previous.json, local.json, remote.json);
		}
	}
	conflict = "";
	const digest = hash(target);
	const pull =
		target !== local.json &&
		(choice !== undefined || localChanged || driveChanged || previous.inspection || blank);
	const push = !historic && digest !== remote.digest;
	const desired = inventory(target);
	if (!desired.size && there.size && push)
		throw Error("An empty library cannot replace Drive.");
	const stats = {
		download: compare(here, desired),
		upload: compare(there, historic ? there : desired),
	};
	if (choice && !confirmed) {
		const counts = summary(target);
		pause(
			"Confirm replacement: " + counts.campaigns + " campaigns, " + counts.images + " images",
			stats,
		);
	}
	const payload = JSON.parse(target);
	const references = new Map<Record<string, unknown>, string>();
	for (const entry of archiveImages(payload)) {
		const value = entry.base64;
		if (typeof value === "string") continue;
		if (
			!value ||
			typeof value !== "object" ||
			!("imageDigest" in value) ||
			typeof value.imageDigest !== "string" ||
			!/^[a-f0-9]{64}$/.test(value.imageDigest)
		)
			throw Error("Invalid Drive image reference.");
		references.set(entry, value.imageDigest);
	}
	const needed = new Set(references.values());
	async function verifyIndex() {
		const [id, latest] = await Promise.all([
			find(indexQuery),
			index && drive(api + "/" + index + "?alt=media").then((res) => res.json()),
		]);
		if (id !== index || (index && JSON.stringify(latest) !== JSON.stringify(head)))
			throw Error("Drive changed. Retry.");
	}
	const write = pull && !choice && !confirmed && (await singleRecord(local.json, target));
	if (write) {
		await verifyIndex();
		if ((await snapshot()).digest !== local.digest)
			throw Error("Local changes pending. Retry.");
		const slug = await storage.withArchiveLock(write);
		if (typeof slug === "string") await hooks.clearCampaign?.(slug);
		changed = true;
	} else if (pull) {
		if (hash(source.json) !== source.digest) throw Error("Invalid Drive snapshot.");
		const images = new Map<string, string>();
		await parallel(needed, async (digest) => {
			const id = source.images[digest];
			if (!local.images.has(digest) && (typeof id !== "string" || !/^[\w-]+$/.test(id)))
				throw Error("Invalid file ID.");
			let bytes = await local.images.get(digest)?.();
			if (!bytes)
				bytes = Buffer.from(await (await drive(api + "/" + id + "?alt=media")).arrayBuffer());
			if (hash(bytes) !== digest) throw Error("Image checksum failed.");
			images.set(digest, bytes.toString("base64"));
		});
		for (const [entry, digest] of references) {
			if (!images.has(digest)) throw Error("Missing Drive image.");
			entry.base64 = images.get(digest);
		}
		if (
			payload.scope !== "all" ||
			!Array.isArray(payload.campaigns) ||
			!payload.applicationData
		)
			throw Error("Invalid backup.");
		await verifyIndex();
		await saveLocalBackup((await backups.exportAllArchive()).buffer);
		if ((await snapshot()).digest !== local.digest)
			throw Error("Local changes pending. Retry.");
		await backups.importArchive({ payload, mode: "all", strategy: "wipe_and_replace" });
		changed = true;
	}
	if (changed) hooks.notify?.();
	if (historic && digest !== remote.digest) {
		const note =
			"Previous version downloaded locally. Sync now returns to latest. Upload to Drive publishes this copy. Automatic sync paused.";
		const baseline = {
			index,
			digest: remote.digest,
			json: remote.json,
			images: remote.images,
			block: remote.block,
			localDigest: (await snapshot()).digest,
			inspection: true,
		};
		await save(key(account) + ".hold.json", { reason: note });
		await save(key(account) + ".json", baseline);
		await save(key(account) + ".status.json", { last: Date.now(), stats, history: versions });
		dirty = false;
		conflict = "preview";
		message = note;
		return;
	}
	let current = head;
	let images = remote.images || {};
	if (push) {
		images = {};
		await parallel(needed, async (key) => {
			const name = key + ".image";
			let id = source.images?.[key] || (await find(inside + "name='" + name + "'"));
			if (!id) {
				const bytes = await local.images.get(key)?.();
				if (!bytes || hash(bytes) !== key) throw Error("Image changed. Retry.");
				id = await put(name, bytes);
			}
			images[key] = id;
		});
		current = await delta.publish(remote, target, images, (bytes) =>
			put(hash(bytes) + ".delta.gz", bytes),
		);
		current.at = Date.now();
		current.history = history;
		if (index) {
			const prior = {
				format: head.format,
				block: head.block,
				digest: head.digest,
				depth: head.depth,
				at: head.at,
				campaigns: JSON.parse(remote.json).campaigns.length,
				imagesCount: summary(remote.json).images,
			};
			if (!prior.block)
				Object.assign(
					prior,
					await delta.publish({}, remote.json, remote.images, (bytes) =>
						put(hash(bytes) + ".delta.gz", bytes),
					),
				);
			current.history = [
				prior,
				...history.filter((v) => v.digest !== digest && v.digest !== prior.digest),
			].slice(0, 2);
		}
		const mediaTag = response?.headers.get("etag");
		const lock =
			index &&
			(await historyApi.indexLock(
				drive,
				index,
				mediaTag ? null : await historyApi.metadata(drive, index),
				mediaTag,
			));
		await Promise.all([
			verifyIndex(),
			find(folderQuery).then((id) => {
				if (id !== folder) throw Error("Drive folder changed. Retry.");
			}),
		]);
		index = await put("sync-sqlite.json", Buffer.from(JSON.stringify(current)), index, lock);
	}
	const state = {
		index,
		digest,
		json: target,
		block: current.block,
		images,
		localDigest: pull ? (await snapshot()).digest : local.digest,
	};
	if (
		previous.inspection ||
		push ||
		pull ||
		previous.index !== index ||
		previous.block !== current.block ||
		previous.digest !== digest
	)
		await save(key(account) + ".json", state);
	// Refresh recovery archives at checkpoints, never for ordinary word edits.
	if (!backupId || (push && (!indexId || (remote.depth ?? 0) >= 64))) {
		const archive = await backups.exportAllArchive();
		await put("backup-sqlite.prma.gz", archive.buffer, backupId);
	}
	versions = visible(current.history || []);
	const statusFile = key(account) + ".status.json";
	const lastStatus = await load(statusFile);
	let cleanupWarning = "";
	if (push || lastStatus.cleanupWarning || !lastStatus.limitChecked || driveChanged) {
		try {
			await historyApi.trim(drive, index, folder, current);
		} catch (error) {
			cleanupWarning = "History cleanup pending. " + (error as Error).message;
		}
	}
	await save(statusFile, {
		last: Date.now(),
		mode,
		baseline: state.localDigest,
		stats,
		history: versions,
		limitChecked: true,
		cleanupWarning,
	});
	await save("account.json", { ...account, folder });
	verifiedRevision = snapshotRevision;
	dirty = false;
	exitError = "";
	if (push) catalogue = null;
	message =
		!push && !pull && direction === "drive"
			? "Already identical to latest. Select an earlier version below."
			: direction === "restore"
				? "Version restored"
				: push && pull
					? "Merged changes"
					: pull
						? "Downloaded library"
						: push
							? "Uploaded library"
							: "Up to date";
	try {
		const appSettings = await storage?.readSettings?.();
		const syncSoundEnabled = appSettings?.syncSoundEnabled !== false;
		playSyncSound(syncSoundEnabled);
	} catch (error) {
		console.warn("Sync sound unavailable:", error);
	}
	return true;
}
async function saveLocalBackup(bytes: Buffer) {
	if (safetyCopy) return safetyCopy(bytes);
	await fs.mkdir(home, { recursive: true, mode: 0o700 });
	const file = path.join(home, library() + ".before-sync.prma.gz");
	await atomicWrite(file, bytes);
}
async function run(mode: Mode, choice?: SyncOptions) {
	try {
		if (mode === "startup") {
			exitError = (await load(library() + ".exit.json")).error || "";
			if (exitError) await save(library() + ".exit.json", {});
		}
		deadline = mode === "startup" ? AbortSignal.timeout(12000) : undefined;
		if (mode !== "manual" && (await load("account.json")).id) {
			const account = await load("account.json");
			const hold = await load(key(account) + ".hold.json");
			if (hold.reason) {
				conflict = "pending";
				failed = true;
				message = hold.reason;
				if (mode === "exit")
					await save(key(account) + ".last-exit.json", {
						at: Date.now(),
						result: "Paused for review",
					});
				return;
			}
		}
		const outcome = await sync(mode, choice);
		if (mode === "exit") {
			const account = await load("account.json");
			if (account.id)
				await save(key(account) + ".last-exit.json", {
					at: Date.now(),
					result: outcome
						? message
						: automatic(account, "exit")
							? "Paused for review"
							: "Auto sync off",
				});
		}
		if (mode === "manual" && !failed && !conflict) {
			const account = await load("account.json");
			if (account.id) await save(key(account) + ".hold.json", {});
		}
	} catch (error) {
		failed = true;
		message =
			error instanceof Error && error.name === "TimeoutError"
				? "Drive took too long. Local data is available. Retry Sync now."
				: (error as Error).message;
		if (conflict || review || choice?.confirm) {
			const account = await load("account.json");
			if (account.id) await save(key(account) + ".hold.json", { reason: message });
		}
		if (mode === "exit") {
			const account = await load("account.json");
			if (account.id)
				await save(key(account) + ".last-exit.json", {
					at: Date.now(),
					result: message,
				}).catch(() => {});
			await save(library() + ".exit.json", { error: message }).catch((err) =>
				console.error(err.message),
			);
		}
	} finally {
		deadline = undefined;
	}
}
async function start(mode: Mode, choice?: SyncOptions): Promise<void> {
	if (scanning)
		return scanning.then(
			() => start(mode, choice),
			() => start(mode, choice),
		);
	if (running) return running.then(() => start(mode, choice));
	changed = false;
	const execute = () => run(mode, choice);
	running = (hooks.exclusive ? hooks.exclusive(execute) : execute()).finally(() => {
		running = null;
	});
	await running;
}
// Hold library requests until a possible SQLite replacement has finished.
const waitForSync: RequestHandler = async (req, res, next) => {
	if (req.path === "/health") return next();
	while (running) await running;
	if (!res.destroyed) next();
};
function markDirty() {
	localRevision++;
}
route("post", "cancel", async (req, res) => {
	if (running) throw Error("Wait for sync to finish.");
	review = null;
	conflict = "pending";
	message = "Cancelled. Automatic sync paused until a successful manual sync.";
	const account = await load("account.json");
	if (account.id) await save(key(account) + ".hold.json", { reason: message });
	res.json({});
});
route("post", "sync", async (req, res) => {
	if (!req.body.manual || running) throw Error("Wait for sync to finish.");
	await start("manual", req.body);
	res.json({ changed });
});
export { cloudBackups, configure, router, start, markDirty, waitForSync };

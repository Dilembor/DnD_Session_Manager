import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { parseArchivePayload } from "../application/backupCommands.ts";

type CopyKind = "manual" | "automatic" | "safety";
type Policy = { enabled: boolean; hours: number; keep: number; mirror: boolean };
interface Cloud {
	account(): Promise<string | undefined>;
	upload(name: string, bytes: Buffer, owner: string, source: string): Promise<void>;
	list(): Promise<{ name: string; size: number; id: string; source?: string }[]>;
	remove(id: string): Promise<void>;
	read(id: string): Promise<Buffer>;
}
const defaults: Policy = { enabled: false, hours: 24, keep: 7, mirror: false };
const pattern = /^(manual|automatic|safety)-(\d{13})-[a-f0-9-]{36}\.prma\.gz$/;
function invalid(message: string): never {
	throw Object.assign(new Error(message), { status: 400 });
}
function policy(input: Policy) {
	if (
		!input ||
		typeof input.enabled !== "boolean" ||
		typeof input.mirror !== "boolean" ||
		![1, 24, 168].includes(input.hours) ||
		!Number.isInteger(input.keep) ||
		input.keep < 1 ||
		input.keep > 30
	)
		invalid("Invalid backup schedule");
	return {
		enabled: input.enabled,
		hours: input.hours,
		keep: input.keep,
		mirror: input.mirror,
	};
}
export function createBackupLibrary(
	dir: string,
	exportArchive: () => Promise<{ buffer: Buffer }>,
	cloud: Cloud,
	now = Date.now,
) {
	const stateFile = path.join(dir, "schedule.json");
	let queue = Promise.resolve();
	let failure = "";
	function serial<T>(fn: () => Promise<T>) {
		const operation = queue.then(fn);
		queue = operation.then(
			() => {},
			() => {},
		);
		return operation;
	}
	async function atomic(file: string, data: Buffer | string) {
		await fs.mkdir(dir, { recursive: true, mode: 0o700 });
		const temp = file + "." + randomUUID() + ".tmp";
		try {
			await fs.writeFile(temp, data, { mode: 0o600, flag: "wx" });
			await fs.rename(temp, file);
		} finally {
			await fs.rm(temp, { force: true });
		}
	}
	async function settings() {
		try {
			const s = JSON.parse(await fs.readFile(stateFile, "utf8"));
			return {
				...policy(s),
				owner: String(s.owner || ""),
				source: String(s.source || ""),
				mirrored: String(s.mirrored || ""),
			};
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code === "ENOENT")
				return { ...defaults, owner: "", source: "", mirrored: "" };
			throw e;
		}
	}
	async function local() {
		const files = await fs
			.readdir(dir, { withFileTypes: true })
			.catch((e: NodeJS.ErrnoException) => {
				if (e.code === "ENOENT") return [];
				throw e;
			});
		return Promise.all(
			files
				.filter((f) => f.isFile() && pattern.test(f.name))
				.map(async (f) => ({
					id: f.name,
					name: f.name,
					size: (await fs.stat(path.join(dir, f.name))).size,
				})),
		);
	}
	async function rows(remote = false) {
		const entries = remote ? await cloud.list() : await local();
		return entries
			.flatMap((entry) => {
				const match = pattern.exec(entry.name);
				return match ? [{ ...entry, remote, kind: match[1], at: Number(match[2]) }] : [];
			})
			.sort((a, b) => b.at - a.at);
	}
	async function locate(id: string, remote: boolean) {
		const item = (await rows(remote)).find((row) => row.id === id);
		if (!item) invalid("Backup not found");
		return item;
	}
	async function read(id: string, remote: boolean) {
		const item = await locate(id, remote);
		return {
			name: item.name,
			bytes: remote ? await cloud.read(item.id) : await fs.readFile(path.join(dir, item.name)),
		};
	}
	async function capture(kind: CopyKind, bytes?: Buffer) {
		const data = bytes ?? (await exportArchive()).buffer;
		const name = kind + "-" + now() + "-" + randomUUID() + ".prma.gz";
		await atomic(path.join(dir, name), data);
		return { name, data };
	}
	async function tick() {
		return serial(async () => {
			const config = await settings();
			if (!config.enabled) return;
			let automatic = (await rows()).filter((r) => r.kind === "automatic");
			if (!automatic.length || now() - automatic[0].at >= config.hours * 3600000) {
				await capture("automatic");
				automatic = (await rows()).filter((r) => r.kind === "automatic");
			}
			for (const old of automatic.slice(config.keep))
				await fs.unlink(path.join(dir, old.name));
			if (config.mirror && config.mirrored !== automatic[0].name) {
				if (!config.owner || config.owner !== (await cloud.account()))
					invalid("Reconnect the backup account");
				const copies = (await rows(true)).filter(
					(r) => r.kind === "automatic" && "source" in r && r.source === config.source,
				);
				const latest = automatic[0];
				if (!copies.some((row) => row.name === latest.name)) {
					await cloud.upload(
						latest.name,
						await fs.readFile(path.join(dir, latest.name)),
						config.owner,
						config.source,
					);
				}
				for (const old of copies
					.filter((row) => row.name !== latest.name)
					.slice(config.keep - 1))
					await cloud.remove(old.id);
				await atomic(stateFile, JSON.stringify({ ...config, mirrored: latest.name }));
			}
			failure = "";
		}).catch((e: Error) => {
			failure = e.message;
		});
	}
	let running = false;
	async function poll() {
		if (running) return;
		running = true;
		try {
			await tick();
		} finally {
			running = false;
		}
	}
	return {
		tick,
		start() {
			void poll();
			return setInterval(() => void poll(), 60000).unref();
		},
		status: () =>
			serial(async () => ({
				schedule: policy(await settings()),
				rows: await rows(),
				failure,
			})),
		cloud: () => rows(true),
		configure: (input: Policy) =>
			serial(async () => {
				const config = policy(input);
				const previous = await settings();
				const owner = config.enabled && config.mirror ? await cloud.account() : previous.owner;
				if (config.enabled && config.mirror && !owner) invalid("Connect Google Drive first");
				await atomic(
					stateFile,
					JSON.stringify({
						...config,
						owner,
						source: previous.source || randomUUID(),
						mirrored:
							owner === previous.owner && previous.keep === config.keep
								? previous.mirrored
								: "",
					}),
				);
				failure = "";
			}),
		create: () => serial(() => capture("manual")),
		safety: (bytes?: Buffer) => serial(() => capture("safety", bytes)),
		remove: (id: string, remote: boolean) =>
			serial(async () => {
				const item = await locate(id, remote);
				if (remote) {
					await cloud.remove(item.id);
					const config = await settings();
					if (config.mirrored === item.name) {
						await atomic(stateFile, JSON.stringify({ ...config, mirrored: "" }));
					}
				} else await fs.unlink(path.join(dir, item.name));
			}),
		read,
	};
}
export function previewArchive(bytes: Buffer, current: Buffer) {
	const describe = (data: Buffer) => {
		const archive = parseArchivePayload(data);
		const entries = Array.isArray(archive) ? archive : (archive.campaigns ?? [archive]);
		if (!Array.isArray(entries)) invalid("Invalid archive file.");
		const items = new Map<string, { name: string; content: string }>();
		for (const entry of entries) {
			const bundle = entry?.bundle ?? entry;
			if (!bundle?.meta) invalid("Invalid archive file.");
			items.set(String(bundle.meta.id ?? bundle.meta.slug ?? bundle.meta.name), {
				name: String(bundle.meta.name || bundle.meta.slug),
				content: createHash("sha256").update(JSON.stringify(entry)).digest("hex"),
			});
		}
		return {
			items,
			app: createHash("sha256")
				.update(JSON.stringify(archive.applicationData ?? null))
				.digest("hex"),
		};
	};
	const a = describe(current),
		b = describe(bytes);
	return {
		added: [...b.items].filter(([id]) => !a.items.has(id)).map(([, x]) => x.name),
		removed: [...a.items].filter(([id]) => !b.items.has(id)).map(([, x]) => x.name),
		updated: [...b.items]
			.filter(([id, x]) => a.items.has(id) && a.items.get(id)?.content !== x.content)
			.map(([, x]) => x.name),
		application: a.app !== b.app,
		token: createHash("sha256")
			.update(bytes)
			.update(JSON.stringify([...a.items]))
			.update(a.app ?? "")
			.digest("hex"),
	};
}

import { gzipSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";

type Op = [string[], unknown, number?, number?];
type ImageMap = Record<string, string>;
export interface Head {
	format?: number;
	digest?: string;
	block?: string;
	depth?: number;
	json?: string;
	images?: ImageMap;
	at?: number;
	history?: Head[];
}
type Block =
	| { json: string; images: ImageMap }
	| {
			parent: string;
			base: string;
			ops: Op[];
			added: ImageMap;
			removed: string[];
	  };
const MAX_BLOCK_BYTES = 128 * 1024 * 1024;
const hash = (data: string) => createHash("sha256").update(data).digest("hex");

// Patches are applied only to the exact version they were computed against.
function diff(a: unknown, b: unknown, path: string[] = [], out: Op[] = []): Op[] {
	if (a === b) return out;
	if (typeof a === "string" && typeof b === "string") {
		let start = 0,
			end = 0;
		const n = Math.min(a.length, b.length);
		while (start < n && a[start] === b[start]) start++;
		while (end < n - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;
		out.push([path, b.slice(start, b.length - end), start, end]);
	} else if (
		a &&
		b &&
		typeof a === "object" &&
		typeof b === "object" &&
		Array.isArray(a) === Array.isArray(b) &&
		JSON.stringify(Object.keys(a)) === JSON.stringify(Object.keys(b))
	) {
		for (const k of Object.keys(b))
			diff(
				(a as Record<string, unknown>)[k],
				(b as Record<string, unknown>)[k],
				path.concat(k),
				out,
			);
	} else out.push([path, b]);
	return out;
}
function apply(json: string, ops: Op[]) {
	const root = { data: JSON.parse(json) };
	for (const [path, value, start, end] of ops) {
		let obj: Record<string, unknown> = root,
			key = "data";
		for (const part of path) {
			obj = obj[key] as Record<string, unknown>;
			if (
				typeof part !== "string" ||
				!obj ||
				typeof obj !== "object" ||
				!Object.hasOwn(obj, part)
			)
				throw Error("Invalid Drive change path.");
			key = part;
		}
		const old = obj[key];
		if (
			start !== undefined &&
			(typeof old !== "string" || typeof value !== "string" || end === undefined)
		)
			throw Error("Invalid Drive string patch.");
		obj[key] =
			start === undefined
				? value
				: String(old).slice(0, start) +
					value +
					String(old).slice(String(old).length - (end ?? 0));
	}
	return JSON.stringify(root.data);
}
function pack(value: Block) {
	const bytes = Buffer.from(JSON.stringify(value));
	if (bytes.length > MAX_BLOCK_BYTES) throw Error("Drive block exceeds 128 MiB.");
	return gzipSync(bytes, { level: 2 });
}
async function publish(
	remote: Head,
	json: string,
	images: ImageMap,
	upload: (bytes: Buffer) => Promise<string>,
): Promise<Head> {
	const digest = hash(json);
	let block: Block = { json, images },
		depth = 0;
	if (remote.json && (remote.depth || 0) < 64) {
		const ops = diff(JSON.parse(remote.json), JSON.parse(json));
		if (apply(remote.json, ops) !== json) throw Error("Invalid local patch.");
		const parent =
			remote.block || (await upload(pack({ json: remote.json, images: remote.images || {} })));
		const added = Object.fromEntries(
			Object.entries(images).filter(([k, v]) => remote.images?.[k] !== v),
		);
		block = {
			parent,
			base: remote.digest ?? hash(remote.json),
			ops,
			added,
			removed: Object.keys(remote.images || {}).filter((k) => !Object.hasOwn(images, k)),
		};
		depth = (remote.depth || 0) + 1;
	}
	return { format: 4, digest, depth, block: await upload(pack(block)) };
}
async function resolve(
	head: Head,
	cache: Head,
	download: (id: string) => Promise<Buffer>,
): Promise<Head & { json: string; images: ImageMap }> {
	if (!head.format) return { ...head, json: head.json ?? "", images: head.images ?? {} };
	if (head.format !== 4 || !head.block) throw Error("Unsupported Drive version.");
	const stack = [];
	let id: string = head.block,
		digest = head.digest,
		json,
		images;
	for (;;) {
		if (typeof id !== "string" || !/^[\w-]+$/.test(id) || stack.length > 64)
			throw Error("Invalid Drive history.");
		if (
			cache.block === id &&
			cache.digest === digest &&
			cache.images &&
			cache.json &&
			hash(cache.json) === digest
		) {
			json = cache.json;
			images = { ...cache.images };
			break;
		}
		const item: Block = JSON.parse(
			gunzipSync(await download(id), { maxOutputLength: MAX_BLOCK_BYTES }).toString("utf8"),
		);
		if ("json" in item) {
			if (hash(item.json) !== digest) throw Error("Invalid Drive checkpoint.");
			json = item.json;
			images = item.images ?? {};
			break;
		}
		stack.push({ item, digest });
		id = item.parent;
		digest = item.base;
	}
	for (const { item, digest } of stack.reverse()) {
		json = apply(json, item.ops);
		if (hash(json) !== digest) throw Error("Invalid Drive patch.");
		for (const key of item.removed) delete images[key];
		images = { ...images, ...item.added };
	}
	return { ...head, json, images };
}
export { publish, resolve };

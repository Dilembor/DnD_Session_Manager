import * as delta from "./driveDelta.ts";
import { createHash } from "node:crypto";
import type { DriveClient, Inventory, Parallel } from "./types.ts";
interface FileMeta {
	id: string;
	modifiedTime: string;
	size: number;
	headRevisionId: string;
	version: string;
	etag?: string;
	name: string;
	trashed?: boolean;
	parents?: string[];
	mimeType?: string;
}
interface Row {
	id: string;
	at?: number;
	indexBytes: number;
	latest?: boolean;
	saved?: boolean;
	error?: string;
	bytes?: number;
	digest?: string;
	records?: Inventory;
	diff?: unknown;
	onPC?: boolean;
}
const hash = (data: string) => createHash("sha256").update(data).digest("hex");
const api = "https://www.googleapis.com/drive/v3/files";
function valid(id: string) {
	if (typeof id !== "string" || !/^[\w-]+$/.test(id)) throw Error("Invalid Drive identifier.");
	return id;
}
async function pages(
	drive: DriveClient,
	url: string,
	field: "files" | "revisions",
	options: Record<string, string>,
) {
	const query = new URLSearchParams({ ...options, pageSize: "1000" });
	const all: FileMeta[] = [];
	for (;;) {
		const page = (await (await drive(url + "?" + query)).json()) as {
			nextPageToken?: string;
			files?: FileMeta[];
			revisions?: FileMeta[];
		};
		all.push(...(page[field] || []));
		if (!page.nextPageToken) return all;
		query.set("pageToken", page.nextPageToken);
	}
}
async function metadata(drive: DriveClient, id: string): Promise<FileMeta> {
	return (
		await drive(
			api + "/" + valid(id) + "?fields=headRevisionId,version,parents,trashed,name,mimeType",
		)
	).json() as Promise<FileMeta>;
}
// Drive v3 media responses can omit ETag. Never substitute a revision ID
// for a conditional-write token. Use the same API version for read and write.
async function indexLock(
	drive: DriveClient,
	index: string,
	meta: FileMeta | null,
	mediaTag: string | null | undefined,
) {
	if (mediaTag) return { etag: mediaTag, version: "v3", method: "PATCH" };
	const file = (await (
		await drive(
			"https://www.googleapis.com/drive/v2/files/" +
				valid(index) +
				"?fields=etag,headRevisionId,version",
		)
	).json()) as FileMeta;
	if (!file.etag)
		throw Error("Google Drive did not provide a write lock. The index was not changed.");
	if (
		!meta?.version ||
		file.version !== meta.version ||
		file.headRevisionId !== meta.headRevisionId
	)
		throw Error("Drive changed while preparing the update. Refresh versions.");
	return { etag: file.etag, version: "v2", method: "PUT" };
}
async function revision(drive: DriveClient, index: string, id: string): Promise<delta.Head> {
	return (
		await drive(api + "/" + valid(index) + "/revisions/" + valid(id) + "?alt=media")
	).json() as Promise<delta.Head>;
}
async function scan(
	drive: DriveClient,
	index: string,
	folder: string,
	head: delta.Head,
	parallel: Parallel,
	summary: (json: string) => unknown,
	inventory: (json: string) => Inventory,
	compare: (a: Inventory, b: Inventory) => unknown,
) {
	const url = api + "/" + valid(index);
	const [meta, revisions, files] = await Promise.all([
		metadata(drive, index),
		pages(drive, url + "/revisions", "revisions", {
			fields: "nextPageToken,revisions(id,modifiedTime,size)",
		}),
		pages(drive, api, "files", {
			q: "trashed=false and '" + valid(folder) + "' in parents",
			fields: "nextPageToken,files(id,size)",
		}),
	]);
	if (!meta.headRevisionId || !revisions.some((r) => r.id === meta.headRevisionId))
		throw Error("Cannot identify latest revision. Refresh again.");
	const sizes = new Map(files.map((f) => [f.id, Number(f.size)]));
	const chunks = new Map<string, Promise<Buffer>>(),
		used = new Set<string>(),
		latest = new Set<string>();
	const rows: Row[] = revisions.map((r) => ({
		id: r.id,
		at: Date.parse(r.modifiedTime),
		latest: r.id === meta.headRevisionId,
		indexBytes: Number(r.size) || 0,
	}));
	async function inspect(row: Row, h: delta.Head) {
		const refs = new Set<string>();
		const source = await delta.resolve(h, {}, (id) => {
			refs.add(id);
			if (!chunks.has(id))
				chunks.set(
					id,
					drive(api + "/" + valid(id) + "?alt=media")
						.then((r) => r.arrayBuffer())
						.then((b) => Buffer.from(b)),
				);
			return chunks.get(id)!;
		});
		if (!source.json || hash(source.json) !== source.digest) throw Error("Invalid snapshot");
		for (const id of Object.values(source.images || {})) refs.add(id);
		const info = summary(source.json);
		const missing = [...refs].filter((id) => !Number.isFinite(sizes.get(id)));
		Object.assign(row, info, {
			digest: h.digest,
			bytes: row.indexBytes,
			records: inventory(source.json),
		});
		for (const id of refs) {
			row.bytes = (row.bytes ?? 0) + (sizes.get(id) || 0);
			(row.latest ? latest : used).add(id);
		}
		if (missing.length) row.error = "Missing files: " + missing.length;
	}
	await parallel(rows, async (row) => {
		try {
			await inspect(row, await revision(drive, index, row.id));
		} catch (e) {
			row.error = (e as Error).message;
		}
	});
	if (
		(await metadata(drive, index)).headRevisionId !== meta.headRevisionId ||
		rows.find((r) => r.latest)?.digest !== head.digest
	)
		throw Error("Drive changed. Refresh versions.");
	for (const h of head.history || []) {
		if (rows.some((r) => r.digest === h.digest)) continue;
		const row: Row = { id: "saved-" + h.digest, at: h.at, indexBytes: 0, saved: true };
		try {
			await inspect(row, h);
		} catch (e) {
			row.error = (e as Error).message;
		}
		rows.push(row);
	}
	rows.sort((a, b) => Number(!!b.latest) - Number(!!a.latest) || (b.at || 0) - (a.at || 0));
	for (const [i, row] of rows.entries()) {
		if (row.records && rows[i + 1]?.records)
			row.diff = compare(rows[i + 1].records!, row.records);
		delete row.records;
	}
	const indexes = rows.reduce((n, r) => n + (r.latest ? 0 : r.indexBytes), 0);
	let bytes = indexes,
		extra = indexes;
	for (const id of used) {
		bytes += sizes.get(id) || 0;
		if (!latest.has(id)) extra += sizes.get(id) || 0;
	}
	return {
		rows,
		bytes,
		extra,
		partial: rows.some((r) => r.error),
		headId: meta.headRevisionId,
	};
}
async function remove(drive: DriveClient, index: string, ids: string[], headId: string) {
	const meta = await metadata(drive, index);
	if (!meta.headRevisionId || meta.headRevisionId !== headId || ids.includes(headId))
		throw Error("Latest version protected. Refresh history.");
	for (const id of ids)
		await drive(api + "/" + valid(index) + "/revisions/" + valid(id), { method: "DELETE" });
}
// Prune only older revisions of the verified index. Delta blocks and images
// may still be referenced by the newest revision and must never be pruned here.
const LIMIT = 7;
async function trim(drive: DriveClient, index: string, folder: string, expected: delta.Head) {
	const url = api + "/" + valid(index);
	const [meta, list] = await Promise.all([
		metadata(drive, index),
		pages(drive, url + "/revisions", "revisions", {
			fields: "nextPageToken,revisions(id,modifiedTime)",
		}),
	]);
	if (list.length <= LIMIT) return;
	if (
		!meta.headRevisionId ||
		meta.name !== "sync-sqlite.json" ||
		meta.trashed ||
		!meta.parents?.includes(folder) ||
		!list.some((r) => r.id === meta.headRevisionId) ||
		list.some((r) => !Number.isFinite(Date.parse(r.modifiedTime))) ||
		new Set(list.map((r) => r.id)).size !== list.length
	)
		throw Error("Could not verify Drive revision list.");
	const active = await revision(drive, index, meta.headRevisionId);
	if (active.digest !== expected.digest || active.block !== expected.block)
		throw Error("Drive changed during cleanup.");
	const old = list
		.filter((r) => r.id !== meta.headRevisionId)
		.sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime))
		.slice(LIMIT - 1)
		.reverse();
	await remove(
		drive,
		index,
		old.map((r) => r.id),
		meta.headRevisionId,
	);
}
export { scan, revision, remove, metadata, indexLock, trim };

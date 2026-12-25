import crypto from "node:crypto";
import type { Inventory } from "./types.ts";

export function archiveImages(data: unknown): Record<string, unknown>[] {
	if (!data || typeof data !== "object") return [];
	const { campaigns, applicationData } = data as Record<string, unknown>;
	const images: Record<string, unknown>[] = [];
	for (const group of [...(Array.isArray(campaigns) ? campaigns : []), applicationData]) {
		if (!Array.isArray(group?.images)) continue;
		for (const entry of group.images)
			if (entry && typeof entry === "object" && typeof entry.relativePath === "string")
				images.push(entry);
	}
	return images;
}
export const hash = (bytes: string | Buffer) =>
	crypto.createHash("sha256").update(bytes).digest("hex");
export function inventory(json?: string): Inventory {
	const rows: Inventory = new Map();
	const data = JSON.parse(json || '{"campaigns":[]}');
	function add(group: string, list: unknown = []) {
		if (Array.isArray(list))
			list.forEach((v, i) => {
				const name = group + "/" + (v?.relativePath || v?.id || v?.fileName || v?.slug || i);
				rows.set(name, hash(JSON.stringify(v)));
			});
	}
	for (const [i, c] of data.campaigns.entries()) {
		const b = c.bundle,
			id = b.meta?.id || i;
		rows.set("campaign/" + id, hash(JSON.stringify(b.meta || {})));
		add("image/" + id, c.images);
		add("session/" + id, b.sessions);
		add("chat/" + id, c.aiChats);
		for (const [type, list] of Object.entries(b.entities || {})) add(type + "/" + id, list);
	}
	for (const [type, list] of Object.entries(data.applicationData || {}))
		add(type === "images" ? "image/app" : type, list);
	return rows;
}
export function compare(from: Inventory, to: Inventory) {
	let records = 0,
		images = 0,
		deleted = 0,
		removedImages = 0,
		campaigns = 0;
	for (const [k, v] of to)
		if (from.get(k) !== v) {
			if (k.startsWith("image/")) images++;
			else records++;
		}
	for (const k of from.keys())
		if (!to.has(k)) {
			deleted++;
			if (k.startsWith("image/")) removedImages++;
			if (k.startsWith("campaign/")) campaigns++;
		}
	return { records, images, deleted, removedImages, campaigns };
}
export function summary(json: string) {
	const rows = inventory(json);
	return {
		campaigns: JSON.parse(json).campaigns.length,
		images: [...rows.keys()].filter((k) => k.startsWith("image/")).length,
	};
}
export async function parallel<T>(items: Iterable<T>, fn: (item: T) => Promise<void>) {
	const queue = [...items];
	const results = await Promise.allSettled(
		Array.from({ length: Math.min(4, queue.length) }, async () => {
			while (queue.length) await fn(queue.shift()!);
		}),
	);
	for (const result of results) if (result.status === "rejected") throw result.reason;
}

// Match archive images by their full path. Missing entries represent deletions.
export function mergeLibrary(base: string, local: string, remote: string) {
	const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
	function merge(old: unknown, here: unknown, there: unknown, field: string): unknown {
		if (same(here, there) || same(old, there)) return here;
		if (same(old, here)) return there;
		const values = [old, here, there];
		if (values.every(Array.isArray) && ["campaigns", "images", "encounterTemplates"].includes(field)) {
			const key = (item: { id?: string; relativePath?: string; bundle?: { meta?: { id?: string } } }) =>
				field === "images"
					? item.relativePath
					: field === "encounterTemplates"
						? item.id
						: item.bundle?.meta?.id;
			const maps = values.map((list) => new Map(list.map((item) => [key(item), item])));
			if (maps.every((map, i) => !map.has(undefined) && map.size === values[i].length)) {
				const keys = new Set(maps.flatMap((map) => [...map.keys()]));
				return [...keys]
					.map((id) => merge(maps[0].get(id), maps[1].get(id), maps[2].get(id), String(id)))
					.filter((item) => item !== undefined);
			}
		}
		if (values.every((item) => item && typeof item === "object" && !Array.isArray(item))) {
			const keys = new Set(values.flatMap((item) => Object.keys(item as object)));
			return Object.fromEntries(
				[...keys]
					.map((key) => [
						key,
						merge(
							(old as Record<string, unknown>)[key],
							(here as Record<string, unknown>)[key],
							(there as Record<string, unknown>)[key],
							key,
						),
					])
					.filter(([, value]) => value !== undefined),
			);
		}
		throw Error(
			"Conflicting changes to " + field + ". Select the version to keep for conflicts.",
		);
	}
	return JSON.stringify(
		merge(JSON.parse(base), JSON.parse(local), JSON.parse(remote), "library"),
	);
}

import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { createReadStream, realpathSync } from "node:fs";
import type { SqliteDatabase } from "../../../db/sqliteClient.ts";
import { groupWeights, libraryError, safeWeightPath, type Weight, type WeightSet } from "./huggingFace.ts";

export interface LibraryFile extends WeightSet {
	id: string;
	directory: string;
	managed: boolean;
	repo?: string;
	revision?: string;
	hashes: string[];
}

export interface DownloadJob {
	file: LibraryFile;
	state: "queued" | "downloading" | "paused" | "failed" | "verifying";
	bytes: number;
	speed: number;
	error?: string;
}

export function weightPath(directory: string, weight: Weight) {
	if (!safeWeightPath(weight.path)) libraryError("Invalid GGUF file path.");
	return path.join(directory, weight.path);
}

export async function fileHash(filename: string, signal?: AbortSignal) {
	const hash = createHash("sha256");
	let signature = "";
	for await (const chunk of createReadStream(filename, { signal })) {
		if (!signature) signature = chunk.toString("ascii", 0, 4);
		hash.update(chunk);
	}
	if (signature !== "GGUF") libraryError("Invalid GGUF file.");
	return hash.digest("hex");
}

async function canonical(input: string) {
	if (!path.isAbsolute(input) || /^[/\\]{2}/.test(input)) libraryError("Enter an absolute local path.");
	const real = await fs.realpath(input);
	if (real === path.parse(real).root || /^[/\\]{2}/.test(real)) libraryError("Choose a local subdirectory.");
	return real;
}

function resolveDestination(folder: string): string {
	try { return realpathSync.native(folder); }
	catch (error) {
		const parent = path.dirname(folder);
		if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === folder) throw error;
		return path.join(resolveDestination(parent), path.basename(folder));
	}
}

export function modelDirectory(dataDir: string) {
	const data = path.resolve(dataDir);
	const parent = realpathSync.native(path.dirname(data));
	const linked = path.relative(path.join(parent, path.basename(data)), resolveDestination(data));
	return resolveDestination(linked ? path.join(parent, "ai-models") : path.join(data, "ai", "models"));
}

async function destinationSpace(folder: string): Promise<number> {
	try { return await availableBytes(folder); }
	catch (error) {
		const parent = path.dirname(folder);
		if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === folder) throw error;
		return destinationSpace(parent);
	}
}

export async function availableBytes(directory: string) {
	const stat = await fs.statfs(directory);
	return stat.bavail * stat.bsize;
}

export function createLibrary(db: SqliteDatabase, root: string) {
	function list() {
		return db.all<{manifest: string}>("SELECT manifest FROM ai_model_files ORDER BY rowid DESC")
			.map(row => JSON.parse(row.manifest) as LibraryFile);
	}
	function get(id: string) {
		const file = list().find(item => item.id === id);
		if (!file) libraryError("File not found.", 404);
		return file;
	}
	function directories() {
		return [root, ...db.all<{path: string}>("SELECT path FROM ai_model_directories WHERE path<>?", root).map(row => row.path)];
	}
	async function directory(input: string) {
		if (!directories().includes(input)) libraryError("Unknown model directory.");
		if (input === root) await fs.mkdir(root, { recursive: true });
		const real = await canonical(input);
		if (path.relative(input, real)) libraryError("Model directory has changed.");
		return real;
	}
	async function valid(file: LibraryFile) {
		if (!file.complete) return false;
		for (const weight of file.files) {
			const filename = weightPath(file.directory, weight);
			try {
				const stat = await fs.lstat(filename);
				if (!stat.isFile() || stat.size !== weight.size || path.relative(filename, await fs.realpath(filename))) return false;
			} catch { return false; }
		}
		return true;
	}
	async function publish(file: LibraryFile) {
		await db.waitForIdle();
		db.run("INSERT INTO ai_model_files(id,location,manifest) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET location=excluded.location,manifest=excluded.manifest",
			file.id, weightPath(file.directory, file.files[0]), JSON.stringify(file));
	}
	async function scan(input: string, relocate?: string) {
		const target = input === root ? await directory(root) : await canonical(input);
		const isDir = (await fs.stat(target)).isDirectory();
		if (isDir && relocate) libraryError("Choose the first GGUF file.");
		const old = relocate ? get(relocate) : null;
		const known = list();
		const seen = new Set(known.flatMap(item => item.files.map(weight => weightPath(item.directory, weight))));
		let count = 0;
		async function visit(folder: string, single?: string) {
			const entries = await fs.readdir(folder, { withFileTypes: true });
			const weights: Weight[] = [];
			for (const entry of entries) {
				if (entry.isSymbolicLink()) continue;
				const name = path.join(folder, entry.name);
				if (!single && entry.isDirectory() && !entry.name.startsWith(".")) await visit(name);
				if (!entry.isFile() || !safeWeightPath(entry.name)) continue;
				weights.push({ path: entry.name, size: (await fs.stat(name)).size });
			}
			for (const group of groupWeights(weights)) {
				if (single && !group.files.some(file => file.path === single)) continue;
				if (!group.complete || group.files.some(file => seen.has(weightPath(folder, file)))) continue;
				const hashes = [];
				for (const file of group.files) hashes.push(await fileHash(weightPath(folder, file)));
				if (old && hashes.join() !== old.hashes.join()) libraryError("The selected file does not match the original.");
				await publish({ ...group, hashes, directory: folder, managed: false, id: old?.id || randomUUID() });
				count++;
			}
		}
		if (isDir) {
			await db.waitForIdle();
			db.run("INSERT OR IGNORE INTO ai_model_directories(path) VALUES(?)", target);
			await visit(target);
		} else {
			if (!safeWeightPath(path.basename(target))) libraryError("Choose a GGUF file.");
			await visit(path.dirname(target), path.basename(target));
			if (!count && !seen.has(target)) libraryError("Incomplete or unsupported GGUF file.");
		}
		return { count };
	}
	async function remove(id: string, erase: boolean) {
		const entry = get(id);
		if (erase) {
			if (!entry.managed || path.basename(entry.directory) !== id || !await valid(entry)) libraryError("Only intact managed downloads can be deleted.");
			await directory(path.dirname(entry.directory));
			for (const [index, weight] of entry.files.entries()) {
				if (await fileHash(weightPath(entry.directory, weight)) !== entry.hashes[index]) {
					libraryError("The selected file does not match the original.");
				}
			}
			for (const weight of entry.files) await fs.unlink(weightPath(entry.directory, weight));
			await fs.rmdir(entry.directory).catch(() => undefined);
		}
		await db.waitForIdle();
		db.run("DELETE FROM ai_model_files WHERE id=?", id);
	}
	async function snapshot() {
		const files = await Promise.all(list().map(async file => ({
			...file, available: await valid(file), location: weightPath(file.directory, file.files[0]),
			links: db.all("SELECT model_id AS modelId, method, linked_at AS linkedAt FROM ai_model_links WHERE file_id=?", file.id),
		})));
		const folders = await Promise.all(directories().map(async folder => ({
			path: folder, free: await (folder === root ? destinationSpace(folder) : availableBytes(folder)).catch(() => null),
		})));
		return { files, folders };
	}
	function jobs() {
		return db.all<{job: string}>("SELECT job FROM ai_model_downloads ORDER BY rowid").map(row => JSON.parse(row.job) as DownloadJob);
	}
	async function saveJob(job: DownloadJob) {
		await db.waitForIdle();
		db.run("INSERT OR REPLACE INTO ai_model_downloads(id,job) VALUES(?,?)", job.file.id, JSON.stringify(job));
	}
	async function forgetJob(id: string) {
		await db.waitForIdle();
		db.run("DELETE FROM ai_model_downloads WHERE id=?", id);
	}
	async function link(id: string, modelId: string, method: "manual" | "ollama") {
		await db.waitForIdle();
		db.run("INSERT OR REPLACE INTO ai_model_links(file_id,model_id,method,linked_at) VALUES(?,?,?,?)", id, modelId, method, new Date().toISOString());
	}
	return { directory, get, list, valid, publish, scan, remove, snapshot, jobs, saveJob, forgetJob, link };
}

export type Library = ReturnType<typeof createLibrary>;

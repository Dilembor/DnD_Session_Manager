import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { describeHub, downloadWeight, libraryError, type Weight } from "../infrastructure/huggingFace.ts";
import { availableBytes, fileHash, weightPath, type DownloadJob, type Library } from "../infrastructure/modelLibrary.ts";

function temporary(job: DownloadJob) {
	return path.join(path.dirname(job.file.directory), "." + job.file.id + ".part");
}

async function safeFolder(folder: string) {
	await fs.mkdir(folder, { recursive: true });
	if (path.relative(folder, await fs.realpath(folder))) libraryError("Model directory has changed.");
}

async function offset(filename: string) {
	const stat = await fs.lstat(filename).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
		return null;
	});
	if (stat && (!stat.isFile() || stat.nlink !== 1)) libraryError("Invalid GGUF file path.");
	return stat?.size || 0;
}

export function createDownloadQueue(library: Library, load = downloadWeight, describe = describeHub) {
	const tasks = new Map<string, DownloadJob>();
	let active: { id: string; controller: AbortController; done: Promise<void> } | null = null;
	const status = () => Array.from(tasks.values());
	const rootFor = (job: DownloadJob) => library.directory(path.dirname(job.file.directory));

	async function transfer(job: DownloadJob, weight: Weight, signal: AbortSignal) {
		const filename = weightPath(temporary(job), weight);
		await safeFolder(path.dirname(filename));
		let start = await offset(filename);
		if (start > weight.size) libraryError("Invalid partial file size.");
		const { repo, revision } = job.file;
		if (!repo || !revision) libraryError("Invalid repository revision.");
		if (start !== weight.size) {
			const response = await load(repo, revision, weight, start, signal);
			if (response.status === 200) start = 0;
			else if (response.status !== 206 || response.headers.get("content-range") !==
				"bytes " + start + "-" + (weight.size - 1) + "/" + weight.size) {
				await response.body?.cancel();
				libraryError("Invalid download range.");
			}
			if (!response.body) libraryError("Empty download.");
			if (await availableBytes(path.dirname(filename)) < weight.size - start) libraryError("Not enough disk space.");
			const handle = await fs.open(filename, start ? "a" : "w");
			let written = start;
			let sample = written;
			let time = Date.now();
			job.bytes += start;
			try {
				for await (const chunk of response.body) {
					signal.throwIfAborted();
					if (written + chunk.length > weight.size) libraryError("Invalid download size.");
					await handle.writeFile(chunk);
					written += chunk.length;
					job.bytes += chunk.length;
					const elapsed = Date.now() - time;
					if (elapsed >= 1000) {
						job.speed = Math.round((written - sample) * 1000 / elapsed);
						sample = written;
						time = Date.now();
						await library.saveJob(job);
					}
				}
			} finally { await handle.close(); }
			if (written !== weight.size) libraryError("Incomplete download.");
		} else job.bytes += start;
		job.state = "verifying";
		const digest = await fileHash(filename, signal).catch(async error => {
			if (!signal.aborted && error instanceof Error && error.message === "Invalid GGUF file.") await fs.unlink(filename);
			throw error;
		});
		if (weight.expected && weight.expected !== digest) {
			await fs.unlink(filename);
			libraryError("Checksum mismatch. Retry the download.");
		}
		job.file.hashes.push(digest);
		job.state = "downloading";
	}

	async function run(job: DownloadJob, signal: AbortSignal) {
		const { file } = job;
		try {
			job.bytes = 0;
			job.state = "downloading";
			file.hashes = [];
			await rootFor(job);
			// Recover the small window between the atomic rename and SQLite publication.
			if (await library.valid(file)) {
				for (const weight of file.files) {
					const hash = await fileHash(weightPath(file.directory, weight), signal);
					if (weight.expected && hash !== weight.expected) libraryError("Checksum mismatch. Retry the download.");
					file.hashes.push(hash);
				}
			} else {
				await safeFolder(temporary(job));
				for (const weight of file.files) {
					signal.throwIfAborted();
					await transfer(job, weight, signal);
				}
				signal.throwIfAborted();
				await fs.rename(temporary(job), file.directory);
			}
			await library.publish(file);
			await library.forgetJob(file.id);
			tasks.delete(file.id);
		} catch (error) {
			job.state = signal.aborted ? "paused" : "failed";
			job.speed = 0;
			job.error = signal.aborted ? undefined : error instanceof Error && "status" in error
				? error.message : "Download failed. Check the network and disk space.";
			await library.saveJob(job);
		}
	}
	function pump() {
		if (active) return;
		const job = status().find(item => item.state === "queued");
		if (!job) return;
		const controller = new AbortController();
		const done = run(job, controller.signal).finally(() => {
			active = null;
			pump();
		});
		active = { id: job.file.id, controller, done };
	}
	function restore() {
		for (const job of library.jobs()) {
			if (job.state !== "failed" && job.state !== "paused") job.state = "queued";
			job.speed = 0;
			tasks.set(job.file.id, job);
		}
		pump();
	}
	async function enqueue(repo: string, revision: string, name: string, folder: string) {
		const directory = await library.directory(folder);
		const info = await describe(repo, AbortSignal.timeout(20000), revision);
		const group = info.sets.find(item => item.name === name);
		if (!group?.complete || !revision) libraryError("Incomplete or unsupported GGUF file.");
		if (await availableBytes(directory) < group.size) libraryError("Not enough disk space.");
		const id = randomUUID();
		const duplicates = [...library.list(), ...status().map(job => job.file)];
		if (duplicates.some(file => file.repo === info.id && file.revision === revision && file.name === name)) {
			libraryError("This file is already in the library or queue.");
		}
		const job: DownloadJob = {
			state: "queued", bytes: 0, speed: 0,
			file: { ...group, id, directory: path.join(directory, id), managed: true, repo: info.id, revision, hashes: [] },
		};
		tasks.set(id, job);
		try { await library.saveJob(job); }
		catch (error) { tasks.delete(id); throw error; }
		pump();
		return { id };
	}
	async function control(id: string, action: string) {
		const job = tasks.get(id);
		if (!job) libraryError("Download not found.", 404);
		if (action === "resume") {
			if (job.state !== "paused" && job.state !== "failed") return;
			job.state = "queued";
			job.error = undefined;
			await library.saveJob(job);
			pump();
			return;
		}
		if (action !== "cancel" && action !== "pause") libraryError("Unknown download action.");
		if (active?.id === id) {
			active.controller.abort();
			await active.done;
			if (!tasks.has(id)) return;
		}
		job.state = "paused";
		await library.saveJob(job);
		if (action === "pause") return;
		await rootFor(job);
		const folder = temporary(job);
		// Remove only known task files, never recursively delete a user-supplied directory.
		for (const weight of job.file.files) {
			const filename = weightPath(folder, weight);
			if (await fs.realpath(filename).catch(() => "") === filename) await fs.unlink(filename);
			let parent = path.dirname(filename);
			while (parent !== folder) {
				await fs.rmdir(parent).catch(() => undefined);
				parent = path.dirname(parent);
			}
		}
		await fs.rmdir(folder).catch(() => undefined);
		await library.forgetJob(id);
		tasks.delete(id);
	}
	return { enqueue, restore, control, status };
}

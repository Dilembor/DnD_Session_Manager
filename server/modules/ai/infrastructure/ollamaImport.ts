import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";
import { isOllamaPullName } from "./ollamaGateway.ts";
import { fileHash, weightPath, type LibraryFile } from "./modelLibrary.ts";
import { libraryError } from "./huggingFace.ts";

export async function importOllamaFile(file: LibraryFile, endpoint: string, tag: string, signal: AbortSignal) {
	if (!isOllamaPullName(tag)) libraryError("Enter a local Ollama model name and optional tag.");
	const name = tag.includes(":") ? tag : tag + ":latest";
	const files: Record<string, string> = {};
	async function ensureFree() {
		const response = await fetch(endpoint + "/tags", { signal, redirect: "error" });
		if (!response.ok) libraryError("Ollama is unavailable.");
		const data = await response.json() as { models: { name: string }[] };
		if (data.models.some(item => [tag, name].includes(item.name))) libraryError("Choose a new Ollama tag. This name is already in use.");
	}
	await ensureFree();
	for (const [i, part] of file.files.entries()) {
		const filename = weightPath(file.directory, part);
		const hash = await fileHash(filename, signal);
		if (hash !== file.hashes[i]) libraryError("The selected file does not match the original.");
		const digest = "sha256:" + hash;
		const url = endpoint + "/blobs/" + digest;
		const found = await fetch(url, { method: "HEAD", signal, redirect: "error" });
		if (found.status === 404) {
			// File-backed Blob sizes can wrap at 4 GiB on Windows.
			const stream = createReadStream(filename, { signal, highWaterMark: 1024 * 1024 });
			try {
				const request: RequestInit & { duplex: "half" } = {
					method: "POST", signal, redirect: "error", duplex: "half",
					headers: { "Content-Type": "application/octet-stream", "Content-Length": String(part.size) },
					body: Readable.toWeb(stream, { strategy: { highWaterMark: 1 } }) as ReadableStream<Uint8Array>,
				};
				const upload = await fetch(url, request);
				await upload.body?.cancel();
				if (!upload.ok) libraryError("Ollama file transfer failed.");
			} finally { stream.destroy(); }
		} else if (!found.ok) libraryError("Ollama file transfer failed.");
		files[path.basename(filename)] = digest;
	}
	await ensureFree();
	const response = await fetch(endpoint + "/create", {
		method: "POST", signal, redirect: "error", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ model: name, files, stream: false }),
	});
	if (!response.ok || (await response.json() as { status?: string }).status !== "success") {
		libraryError("Ollama could not import this GGUF file.");
	}
	return name;
}

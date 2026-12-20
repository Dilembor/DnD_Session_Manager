const hub = "https://huggingface.co";
const api = hub + "/api/models";

export interface Weight {
	path: string;
	size: number;
	expected?: string;
}

export interface WeightSet {
	name: string;
	files: Weight[];
	size: number;
	quantization: string;
	complete: boolean;
}

export function libraryError(message: string, status = 400): never {
	throw Object.assign(new Error(message), { status });
}

export function repositoryId(value: string) {
	const id = value.trim().replace(/^https:\/\/huggingface\.co\//i, "").replace(/\/$/, "");
	if (!/^[a-z0-9_][a-z0-9_.-]{0,95}\/[a-z0-9_][a-z0-9_.-]{0,95}$/i.test(id) || id.includes("..")) {
		libraryError("Enter a Hugging Face repository ID or URL.");
	}
	return id;
}

export function safeWeightPath(name: string) {
	return /\.gguf$/i.test(name) && name.split("/").every(part =>
		part.length > 0 && part.length <= 240 && !/[\\:*?"<>|\p{Cc}]/u.test(part)
		&& !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part));
}

export function groupWeights(weights: Weight[]): WeightSet[] {
	const split = /-(\d{5})-of-(\d{5})\.gguf$/i;
	const groups = new Map<string, Weight[]>();
	for (const file of weights) {
		if (!safeWeightPath(file.path) || /(?:^|[/._-])(?:mmproj|imatrix|adapter|projector)(?:[._-]|$)/i.test(file.path)) continue;
		const key = file.path.replace(split, "-*-of-$2.gguf");
		const files = groups.get(key) || [];
		files.push(file);
		groups.set(key, files);
	}
	return Array.from(groups, ([name, files]) => {
		files.sort((a, b) => a.path.localeCompare(b.path));
		const count = Number(files[0].path.match(split)?.[2] ?? 1);
		const complete = files.length === count && files.every((item, i) =>
			Number(item.path.match(split)?.[1] ?? 1) === i + 1 && Number.isSafeInteger(item.size) && item.size > 0);
		const quantization = name.match(/(?:^|[./_-])((?:[IT]?Q\d+(?:_[A-Z0-9]+)*|BF16|FP?16|F32))(?=[./_-]|$)/i)?.[1].toUpperCase() || "";
		return { name, files, complete, quantization, size: files.reduce((sum, item) => sum + item.size, 0) };
	});
}

async function hubFetch(url: string, signal: AbortSignal, offset = 0) {
	const headers = new Headers();
	if (process.env.HF_TOKEN) headers.set("Authorization", "Bearer " + process.env.HF_TOKEN);
	if (offset) headers.set("Range", "bytes=" + offset + "-");
	for (let n = 0; n < 6; n++) {
		const response = await fetch(url, { headers, signal, redirect: "manual" });
		if (response.ok) return response;
		await response.body?.cancel();
		const location = response.headers.get("location");
		if (response.status >= 300 && response.status < 400 && location) {
			const next = new URL(location, url);
			if (next.protocol !== "https:" || !/(^|\.)(huggingface\.co|hf\.co)$/.test(next.hostname) ||
				next.username || next.password || next.port) libraryError("Unexpected download redirect.");
			if (next.origin !== hub) headers.delete("Authorization");
			url = next.href;
			continue;
		}
		if (response.status === 429) libraryError("Hub request limit reached. Try again later.", 429);
		if ([401, 403].includes(response.status)) libraryError("Access restricted. Check HF_TOKEN and repository permissions.", 403);
		if (response.status === 404) libraryError("Repository or file not found.", 404);
		libraryError("Hugging Face is unavailable.", 502);
	}
	return libraryError("Unexpected download redirect.");
}

export async function searchHub(query: string, cursor: string, signal: AbortSignal) {
	const params = new URLSearchParams({ filter: "gguf", limit: "12", search: query.trim().slice(0, 160) });
	if (cursor) params.set("cursor", cursor.slice(0, 4096));
	const response = await hubFetch(api + "?" + params, signal);
	const next = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
	const rows = await response.json() as {id: string; downloads: number}[];
	return {
		items: rows.map(({id, downloads}) => ({ id, downloads })),
		cursor: next ? new URL(next).searchParams.get("cursor") : null,
	};
}

async function cardSummary(id: string, revision: string, signal: AbortSignal) {
	const response = await hubFetch(hub + "/" + id + "/raw/" + revision + "/README.md", signal);
	if (!response.body) return "";
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let source = "";
	try {
		while (source.length < 32768) {
			const { value, done } = await reader.read();
			if (done) break;
			source += decoder.decode(value, { stream: true });
		}
	} finally { await reader.cancel(); }
	// Model cards are untrusted. Extract a short paragraph for rendering as plain text.
	const text = source.replace(/\r/g, "").replace(/^---\n[\s\S]*?\n---\n/, "")
		.replace(/!\[[^\]]*\]\([^)]+\)/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/<[^>]+>/g, "").replace(/\*\*/g, "");
	return text.split(/\n+/).map(line => line.trim()).find(line =>
		line.length > 40 && !/^[#|!`>]/.test(line))?.slice(0, 480) || "";
}

export async function describeHub(value: string, signal: AbortSignal, revision?: string) {
	const id = repositoryId(value);
	if (revision && !/^[a-f0-9]{40}$/i.test(revision)) libraryError("Invalid repository revision.");
	const response = await hubFetch(api + "/" + id + (revision ? "/revision/" + revision : "") + "?blobs=true", signal);
	const info = await response.json() as {
		sha: string; author?: string; pipeline_tag?: string; cardData?: {license?: string; description?: string};
		gguf?: {architecture?: string; context_length?: number};
		siblings: { rfilename: string; size: number; lfs?: { sha256?: string } }[];
	};
	if (!/^[a-f0-9]{40}$/i.test(info.sha) || (revision && revision !== info.sha)) libraryError("Invalid repository revision.");
	return {
		id, revision: info.sha, author: info.author || id.split("/")[0],
		license: String(info.cardData?.license || ""),
		description: String(info.cardData?.description ||
			(!revision && await cardSummary(id, info.sha, signal).catch(() => "")) || info.pipeline_tag || ""),
		architecture: info.gguf?.architecture, context: info.gguf?.context_length,
		sets: groupWeights(info.siblings.map(file => ({ path: file.rfilename, size: file.size, expected: file.lfs?.sha256 }))),
	};
}

export function downloadWeight(repo: string, revision: string, file: Weight, offset: number, signal: AbortSignal) {
	const path = file.path.split("/").map(encodeURIComponent).join("/");
	return hubFetch(hub + "/" + repositoryId(repo) + "/resolve/" + revision + "/" + path, signal, offset);
}

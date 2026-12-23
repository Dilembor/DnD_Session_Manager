import { request } from "../../../shared/api/index.ts";

export interface WeightSet {
	name: string;
	size: number;
	quantization: string;
	complete: boolean;
	files: { path: string; size: number; expected?: string }[];
}
export interface HubInfo {
	id: string;
	revision: string;
	author: string;
	license: string;
	description: string;
	architecture?: string;
	context?: number;
	sets: WeightSet[];
}
export interface LibraryEntry extends WeightSet {
	id: string;
	location: string;
	managed: boolean;
	available: boolean;
	repo?: string;
	revision?: string;
	hashes: string[];
	links: { modelId: string; method: string; linkedAt: string }[];
}
export interface LibraryState {
	folders: { path: string; free: number | null }[];
	files: LibraryEntry[];
	jobs: {
		file: WeightSet & { id: string; repo: string };
		bytes: number;
		speed: number;
		state: "paused" | "queued" | "failed" | "verifying" | "downloading";
		error?: string;
	}[];
}
export interface SearchPage {
	items: { id: string; downloads: number }[];
	cursor: string | null;
}

async function get<T>(path: string, signal?: AbortSignal) {
	const data = await request<T>("/ai/library" + path, { signal, cache: "no-store" });
	if (!data) throw new Error("Invalid response");
	return data;
}

function update(path: string, body: object, method = "POST") {
	return request("/ai/library" + path, { method, body: JSON.stringify(body) });
}

export const libraryApi = {
	read: () => get<LibraryState>(""),
	search: (q: string, cursor: string, signal: AbortSignal) =>
		get<SearchPage>("/search?" + new URLSearchParams({ q, cursor }), signal),
	info: (id: string, signal: AbortSignal) => get<HubInfo>("/repository?" + new URLSearchParams({ id }), signal),
	download: (info: HubInfo, name: string, folder: string) =>
		update("/downloads", { repo: info.id, revision: info.revision, name, folder }),
	control: (id: string, action: string) => update("/downloads/" + id, { action }),
	scan: (path: string, id?: string) => update("/scan", { path, id }),
	remove: (id: string, erase: boolean) => update("/files/" + id, { erase }, "DELETE"),
	link: (id: string, modelId: string) => update("/files/" + id + "/link", { modelId }),
	transfer: (id: string, connectionId: string, tag: string) => update("/files/" + id + "/ollama", { connectionId, tag }),
};

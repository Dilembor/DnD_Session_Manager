import { request } from "../../../shared/api/index.ts";

export interface ModelOptions {
	label?: string;
	context?: number;
	vision?: boolean;
	json?: boolean;
	stream?: boolean;
}

export interface StoredModel {
	id: string;
	remoteId: string;
	manual: boolean;
	options: ModelOptions;
}

export interface Connection {
	id: string;
	name: string;
	type: "gemini" | "ollama" | "openai";
	category: "local" | "cloud";
	baseUrl: string;
	enabled: boolean;
	keyed: boolean;
	models: StoredModel[];
}

export interface ListedModel {
	name: string;
	displayName: string;
	connectionId: string;
	connectionName: string;
	remoteId: string;
	adapter: Connection["type"];
	category: Connection["category"];
	inputTokenLimit?: number;
	capabilities?: { vision?: boolean; json?: boolean; stream?: boolean; tools?: boolean };
	size?: number;
	maxContext?: number;
}

interface Catalog {
	models: ListedModel[];
	defaultModel: string;
	error?: string;
	connections?: { id: string; error?: string }[];
}

async function call<T>(path: string, method = "GET", body?: unknown) {
	const result = await request<T>("/ai/connections" + path, {
		method, cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (!result) throw new Error("Invalid response");
	return result;
}

const pathFor = (id: string) => "/models/" + encodeURIComponent(id);
export const connectionsApi = {
	list: () => call<Connection[]>(""),
	saveGeminiKey: (apiKey: string) => request("/ai/api-key", { method: "POST", body: JSON.stringify({ apiKey }) }),
	catalog: () => request<Catalog>("/ai/models", { cache: "no-store" }),
	check: (id: string) => call<Catalog>("/" + encodeURIComponent(id) + "/models"),
	save: (connection: Connection, key?: string) => {
		const { id, name, type, category, enabled, baseUrl } = connection;
		return call<{ id: string }>("", "POST", { id, name, type, category, enabled, baseUrl, key });
	},
	remove: (id: string) => call("/" + encodeURIComponent(id), "DELETE"),
	addModel: (connectionId: string, remoteId: string) =>
		call<StoredModel>("/models", "POST", { connectionId, remoteId }),
	forget: (id: string) => call(pathFor(id), "DELETE"),
	saveOptions: (id: string, options: ModelOptions) => call(pathFor(id), "PATCH", options),
	test: (id: string) => call(pathFor(id) + "/test", "POST"),
};

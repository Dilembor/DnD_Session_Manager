import storage from "../../../storage.ts";
import { connectionRepository, type Connection } from "./connectionRepository.ts";
import { generateOllamaText, listOllamaModels } from "./ollamaGateway.ts";
import { createOpenAiGateway } from "./openAiGateway.ts";
import { geminiGateway, type GeminiTextStreamRequest } from "./geminiGateway.ts";

interface Descriptor {
	name: string;
	displayName: string;
	description: string;
	inputTokenLimit: unknown;
	outputTokenLimit: unknown;
	maxContext?: number;
	vision?: boolean;
}

interface Catalog {
	models: Descriptor[];
	imageModels: Descriptor[];
	defaultModel: string;
	source: string;
	error?: string;
	geminiKeyMissing?: boolean;
	connections?: { id: string; error?: string }[];
}

export async function registry() {
	const db = storage.getDb();
	const settings = await storage.readSettings();
	await db.waitForIdle();
	const repo = connectionRepository(db);
	repo.seed(settings.ollamaModel);
	return { repo, settings };
}

export async function configured(model?: unknown) {
	const { repo, settings } = await registry();
	const name = String(model || settings.ollamaModel || "").trim().replace(/^models\//, "");
	const connections = name ? [repo.owner(name)] : repo.list();
	return connections.some(item => item?.enabled && (item.type !== "gemini" || process.env.GEMINI_API_KEY));
}

export function gatewayFor(name: string) {
	const repo = connectionRepository(storage.getDb());
	const provider = repo.owner(name);
	if (!provider?.enabled) throw new Error("Selected AI connection is unavailable.");
	if (provider.type === "gemini") return geminiGateway;
	const model = repo.lookup(name);
	if (!model) throw new Error("Selected AI model is unavailable.");
	const { options, remoteId } = model;
	const { id, type, baseUrl } = provider;
	async function generateText(input: GeminiTextStreamRequest & { contextLength?: number }) {
		if (options.vision === false && input.attachmentParts?.some(part => part.inlineData)) {
			throw new Error("Selected model does not support images.");
		}
		const request = {
			...input,
			modelName: remoteId,
			useJsonResponse: input.useJsonResponse && options.json !== false,
			onChunk: options.stream === false ? undefined : input.onChunk,
		};
		const current = repo.owner(name);
		if (!current?.enabled || current.id !== id || current.baseUrl !== baseUrl) throw new Error("Selected AI connection is unavailable.");
		if (type === "ollama") {
			return generateOllamaText({ ...request, modelName: "ollama/" + remoteId }, baseUrl);
		}
		return createOpenAiGateway(baseUrl, repo.key(id)).generateText(request);
	}
	return { generateText, generateTextStream: generateText };
}

const geminiCatalogs = new WeakMap<Catalog, { signature: string; catalog: Catalog }>();

export async function discover(
	options: { forceRefresh?: boolean; modelName?: unknown; catalog?: "all" | "gemini"; connectionId?: string },
	listGemini: (options: { forceRefresh?: boolean }) => Promise<Catalog>,
): Promise<Catalog> {
	const { repo, settings } = await registry();
	const preferred = String(settings.ollamaModel || "");
	const requested = String(options.modelName || "").trim().replace(/^models\//, "");
	const chosen = requested || preferred;
	const all = options.catalog === "all";
	const defaultCloud = !chosen && repo.list().some(item => item.type === "gemini" && item.enabled)
		&& (process.env.GEMINI_API_KEY || !repo.list().some(item => item.enabled && item.id !== "gemini" && item.id !== "ollama"));
	const id = options.connectionId ?? (options.catalog === "gemini" || defaultCloud ? "gemini" : chosen ? repo.owner(chosen)?.id : undefined);
	const enabled = repo.list().filter(item => item.enabled && (all || (!id && !chosen) || item.id === id));
	async function read(connection: Connection): Promise<Catalog> {
		const empty = { models: [], imageModels: [], defaultModel: "", source: connection.type };
		let result: Catalog = empty;
		if (connection.type === "gemini") result = await listGemini(options);
		if (connection.type === "ollama") {
			result = await listOllamaModels("", connection.id === "ollama" ? settings.ollamaContext : undefined, connection.baseUrl);
		}
		if (connection.type === "openai") {
			try {
				const names = await createOpenAiGateway(connection.baseUrl, repo.key(connection.id)).listModels();
				result = { ...empty, models: names.map(name => ({
					name, displayName: name, description: connection.name, inputTokenLimit: undefined, outputTokenLimit: undefined,
				})) };
			} catch (error) {
				result = { ...empty, error: error instanceof Error && error.message.startsWith("AI provider HTTP ")
					? error.message : "Cannot load model list. Check the address or add a model manually." };
			}
		}
		await storage.getDb().waitForIdle();
		const current = repo.list().find(item => item.id === connection.id);
		if (!current?.enabled || current.baseUrl !== connection.baseUrl) return empty;
		const found = new Map(result.models.map(item => [connection.type === "ollama" ? item.displayName : item.name, item]));
		const records = repo.reconcile(connection.id, [...found.keys()]);
		const byRemote = new Map(records.map(row => [row.remoteId, row]));
		const ids = new Set([...found.keys(), ...records.filter(row => row.manual).map(row => row.remoteId)]);
		const models = [...ids].map(remoteId => {
			const row = byRemote.get(remoteId)!;
			const item = found.get(remoteId);
			const max = Number(item?.maxContext);
			const limit = row.options.context ? Math.min(row.options.context, max || Infinity) : item?.inputTokenLimit;
			return {
				...item, name: row.id, remoteId, connectionId: connection.id, connectionName: current.name,
				category: current.category, adapter: current.type, manual: row.manual,
				displayName: row.options.label || item?.displayName || remoteId,
				description: item?.description || current.name, inputTokenLimit: limit,
				outputTokenLimit: item?.outputTokenLimit,
				capabilities: {
					text: true, tools: current.type === "gemini",
					vision: row.options.vision ?? item?.vision,
					stream: row.options.stream ?? (current.type === "openai" ? undefined : true),
					json: row.options.json ?? (current.type === "openai" ? undefined : true),
				},
			};
		});
		const catalog = { ...result, models, defaultModel: models[0]?.name || "" };
		if (connection.type === "gemini") {
			const signature = JSON.stringify([current.name, records]);
			const cached = geminiCatalogs.get(result);
			if (cached?.signature === signature) return cached.catalog;
			geminiCatalogs.set(result, { signature, catalog });
		}
		return catalog;
	}
	const results = await Promise.all(enabled.map(async item => {
		try { return await read(item); }
		catch {
			return { models: [], imageModels: [], defaultModel: "", source: item.type, error: "Failed to load AI models." };
		}
	}));
	if (!all && enabled.length === 1 && enabled[0].type === "gemini") return results[0];
	const models = results.flatMap(item => item.models);
	const unavailable = chosen && !all && !options.catalog && !options.connectionId && !models.some(item => item.name === chosen);
	return {
		models, imageModels: results.flatMap(item => item.imageModels),
		source: !all && results.length === 1 ? results[0].source : "combined",
		defaultModel: (options.catalog === "gemini" || options.connectionId ? "" : chosen) || models[0]?.name || "",
		geminiKeyMissing: !process.env.GEMINI_API_KEY,
		connections: enabled.map((item, index) => ({ id: item.id, error: results[index].error })),
		error: results.find(item => item.error)?.error || (unavailable ? "Selected model unavailable. Refresh the model list." : undefined),
	};
}

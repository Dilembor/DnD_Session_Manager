import { randomUUID } from "node:crypto";
import { registry } from "../infrastructure/providerRegistry.ts";
import type { Connection, ModelOptions } from "../infrastructure/connectionRepository.ts";
import { createOpenAiGateway } from "../infrastructure/openAiGateway.ts";
import { getOllamaMemory } from "../infrastructure/ollamaGateway.ts";

function invalid(message = "Invalid connection settings."): never {
	throw Object.assign(new Error(message), { status: 400 });
}

function text(value: unknown, length: number) {
	if (typeof value !== "string" || !value.trim() || value.length > length || /[\r\n\0]/.test(value)) invalid();
	return value.trim();
}

function address(value: unknown) {
	const input = text(value, 1024);
	try {
		const url = new URL(input);
		if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
			url.search || url.hash || ["169.254.169.254", "0.0.0.0", "[::]"].includes(url.hostname)) invalid();
		return url.href.replace(/\/+$/, "");
	} catch {
		return invalid("Enter an HTTP or HTTPS API address without credentials or query parameters.");
	}
}

export async function saveConnection(body: Record<string, unknown>) {
	const { repo } = await registry();
	const prior = body.id ? repo.list().find(item => item.id === body.id) : undefined;
	if (body.id && !prior) invalid();
	const type = prior?.type || body.type;
	if (type !== "openai" && type !== "ollama" && !(type === "gemini" && prior)) invalid();
	if (body.category !== "local" && body.category !== "cloud") invalid();
	if (typeof body.enabled !== "boolean") invalid();
	const connection: Connection = {
		id: prior?.id || randomUUID(),
		type, name: text(body.name, 100), enabled: body.enabled,
		category: type === "gemini" ? "cloud" : body.category,
		baseUrl: type === "gemini" ? "" : address(body.baseUrl),
	};
	// A stored credential may never follow a server address change.
	let secret = prior?.baseUrl === connection.baseUrl ? undefined : "";
	if (type === "openai" && body.key !== undefined) secret = body.key === "" ? "" : text(body.key, 4096);
	repo.save(connection, secret);
	return { id: connection.id };
}

export async function deleteConnection(id: string) {
	const { repo } = await registry();
	if (id === "gemini") invalid("Disable Gemini to keep its environment configuration.");
	repo.remove(id);
}

export async function addManualModel(body: Record<string, unknown>) {
	const { repo } = await registry();
	const connection = repo.list().find(item => item.id === body.connectionId && item.type === "openai");
	if (!connection?.enabled) invalid();
	const name = text(body.remoteId, 512);
	repo.register(connection.id, name, true);
	return repo.models(connection.id).find(item => item.remoteId === name);
}

export async function setModelOptions(id: string, body: Record<string, unknown>) {
	const { repo } = await registry();
	if (!repo.lookup(id)) invalid();
	const options: ModelOptions = {};
	if (body.label) options.label = text(body.label, 160);
	if (body.context !== undefined) {
		if (typeof body.context !== "number" || !Number.isInteger(body.context) || body.context < 512 || body.context > 4000000) invalid();
		options.context = body.context;
	}
	for (const key of ["vision", "json", "stream"] as const) {
		if (body[key] === undefined) continue;
		if (typeof body[key] !== "boolean") invalid();
		options[key] = body[key];
	}
	repo.setOptions(id, options);
}

export async function checkModel(id: string) {
	const { repo } = await registry();
	const connection = repo.owner(id);
	const model = repo.lookup(id);
	if (!model || !connection?.enabled || connection.type !== "openai") invalid();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 45000);
	try {
		const reply = await createOpenAiGateway(connection.baseUrl, repo.key(connection.id)).generateText({
			modelName: model.remoteId, userPrompt: "Reply only with OK.", signal: controller.signal,
		});
		return { ok: Boolean(reply) };
	} catch {
		return invalid("Test generation failed. Check the model ID and connection.");
	} finally {
		clearTimeout(timer);
	}
}

export async function ollamaAddress(id: unknown) {
	const { repo } = await registry();
	const connection = repo.list().find(item => item.id === id && item.type === "ollama" && item.enabled);
	if (!connection) invalid("Ollama is unavailable.");
	return connection.baseUrl;
}

export async function modelMemory(id: unknown) {
	const { repo } = await registry();
	const model = repo.lookup(text(id, 1024));
	if (!model) invalid();
	return getOllamaMemory("ollama/" + model.remoteId, await ollamaAddress(model.connectionId));
}

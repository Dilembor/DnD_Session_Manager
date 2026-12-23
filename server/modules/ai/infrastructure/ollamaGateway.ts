import { DEFAULT_OLLAMA_CONTEXT, MAX_OLLAMA_CONTEXT, kvBytesPerToken, normalizeOllamaContext } from "../domain/ollamaContext.ts";
import type { GeminiTextStreamRequest } from "./geminiGateway.ts";

export const defaultOllamaEndpoint = "http://127.0.0.1:11434/api";

interface LocalModel {
	name: string;
	size?: number;
	details?: { context_length?: number };
	remote_model?: string;
	remote_host?: string;
	capabilities?: string[];
}

export async function listOllamaModels(preferred = "", context?: unknown, endpoint = defaultOllamaEndpoint) {
	const requested = normalizeOllamaContext(context);
	const source = "ollama";
	const imageModels: never[] = [];
	try {
		const response = await fetch(`${endpoint}/tags`, {
			signal: AbortSignal.timeout(4000),
			redirect: "error",
		});
		if (!response.ok) throw new Error(response.statusText);
		const data = await response.json() as { models: LocalModel[] };
		const models = data.models
			.filter((model) => model.name && !model.remote_model && !model.remote_host &&
				!/(?:-|:)cloud$/i.test(model.name) &&
				(!model.capabilities || model.capabilities.includes("completion")))
			.map(({ name, size, details, capabilities }) => ({
				vision: capabilities?.includes("vision"),
				size,
				maxContext: Math.min(details?.context_length || MAX_OLLAMA_CONTEXT, MAX_OLLAMA_CONTEXT),
				name: `ollama/${name}`,
				displayName: name,
				description: "Ollama",
				inputTokenLimit: Math.min(requested, details?.context_length || requested),
				outputTokenLimit: undefined,
			}));
		const defaultModel = preferred || models[0]?.name || "";
		return {
			source, imageModels, models, defaultModel,
			...(!models.some((model) => model.name === defaultModel)
				? { error: preferred ? "Ollama model unavailable. Select an installed local model." : "No local models found. Install a model in Ollama and refresh." }
				: {}),
		};
	} catch {
		return {
			source, imageModels, models: [], defaultModel: preferred,
			error: "Cannot connect to Ollama. Start Ollama and refresh the model list.",
		};
	}
}

export async function getOllamaMemory(model: string, endpoint = defaultOllamaEndpoint) {
	const name = model.slice("ollama/".length);
	const read = async <T>(path: string, body?: string): Promise<T> => {
		const response = await fetch(`${endpoint}/${path}`, {
			signal: AbortSignal.timeout(4000),
			redirect: "error",
			...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body } : {}),
		});
		if (!response.ok) throw new Error(response.statusText);
		return response.json() as Promise<T>;
	};
	const [details, running] = await Promise.all([
		read<{ model_info: Record<string, unknown> }>("show", JSON.stringify({ model: name })).catch(() => null),
		read<{ models: { name: string; context_length?: number; size: number; size_vram: number }[] }>("ps").catch(() => null),
	]);
	const active = running?.models?.find((entry) => entry.name === name);
	return {
		cacheBytesPerToken: kvBytesPerToken(details?.model_info || {}),
		active: active ? {
			context: active.context_length,
			vram: active.size_vram,
			ram: Math.max(0, active.size - active.size_vram),
		} : null,
	};
}

export async function generateOllamaText({
	modelName, systemInstruction, userPrompt, useJsonResponse,
	attachmentParts = [], onChunk, signal, contextLength = DEFAULT_OLLAMA_CONTEXT,
}: GeminiTextStreamRequest & { contextLength?: number }, endpoint = defaultOllamaEndpoint): Promise<string> {
	const text = [userPrompt];
	const images: string[] = [];
	for (const part of attachmentParts) {
		if (part.text) text.push(part.text);
		else if (part.inlineData?.mimeType.startsWith("image/")) images.push(part.inlineData.data);
		else throw new Error("Ollama only supports text and image attachments.");
	}
	const response = await fetch(`${endpoint}/chat`, {
		method: "POST",
		redirect: "error",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			model: modelName.slice("ollama/".length),
			messages: [
				...(systemInstruction ? [{ role: "system", content: systemInstruction }] : []),
				{ role: "user", content: text.join("\n\n"), ...(images.length ? { images } : {}) },
			],
			...(useJsonResponse ? { format: "json" } : {}),
			think: false,
			stream: Boolean(onChunk),
			options: { num_ctx: contextLength },
		}),
		signal,
	});
	let result = "";
	let complete = false;
	await readOllamaResponse(response, (chunk) => {
		if (chunk.done_reason === "length") throw new Error("Ollama response exceeded the context limit.");
		const delta = chunk.message?.content;
		if (delta) {
			result += delta;
			onChunk?.(delta, result);
		}
		complete = chunk.done === true;
	});
	if (!complete || !result.trim()) throw new Error("Incomplete Ollama response.");
	return result;
}

interface OllamaChunk {
	message?: { content?: string };
	done?: boolean;
	done_reason?: string;
	status?: string;
	completed?: number;
	total?: number;
}

async function readOllamaResponse(response: Response, onChunk: (chunk: OllamaChunk) => void) {
	if (!response.ok || !response.body) {
		const failure = await response.json().catch(() => null) as { error?: string } | null;
		throw new Error(`Ollama: ${failure?.error || response.statusText}`);
	}

	function consume(line: string) {
		if (!line.trim()) return;
		const chunk = JSON.parse(line);
		if (chunk.error) throw new Error(`Ollama: ${chunk.error}`);
		onChunk(chunk);
	}
	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			const lines = (buffer + value).split("\n");
			buffer = lines.pop() || "";
			for (const line of lines) consume(line);
		}
		consume(buffer);
	} finally {
		await reader.cancel().catch(() => {});
	}
}

export function isOllamaPullName(name: unknown): name is string {
	return typeof name === "string" && name.length <= 200 &&
		/^(?:[a-z0-9][a-z0-9_-]*\/)?[a-z0-9][a-z0-9._-]*(?::[a-z0-9][a-z0-9._-]*)?$/i.test(name) &&
		!/(?:-|:)cloud$/i.test(name);
}

export async function pullOllamaModel(
	model: string,
	signal: AbortSignal,
	report: (progress: { completed?: number; total?: number }) => void,
	endpoint = defaultOllamaEndpoint,
) {
	const response = await fetch(`${endpoint}/pull`, {
		method: "POST",
		redirect: "error",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ model, stream: true }),
		signal,
	});
	let success = false;
	await readOllamaResponse(response, ({ status, completed, total }) => {
		if (status === "success") success = true;
		else report({ completed, total });
	});
	if (!success) throw new Error("Incomplete Ollama download.");
}

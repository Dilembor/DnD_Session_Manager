import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { GeminiTextStreamRequest } from "./geminiGateway.ts";

interface Completion {
	error?: unknown;
	choices?: {
		finish_reason?: string | null;
		message?: { content?: unknown };
		delta?: { content?: unknown };
	}[];
}

function readChoice(packet: Completion) {
	if (packet.error) throw new Error("AI provider reported a generation error.");
	const choice = packet.choices?.[0];
	if (choice?.finish_reason && choice.finish_reason !== "stop") {
		throw new Error("AI provider stopped before completing the answer.");
	}
	return choice;
}

async function readEvents(response: Response, onChunk: NonNullable<GeminiTextStreamRequest["onChunk"]>) {
	if (!response.body) throw new Error("Missing AI response stream.");
	const input = Readable.from(response.body);
	const lines = createInterface({ input, crlfDelay: Infinity });
	let result = "";
	let finished = false;
	let data: string[] = [];
	try {
		for await (const line of lines) {
			if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
			if (line || !data.length) continue;
			const payload = data.join("\n");
			data = [];
			if (payload.trim() === "[DONE]") return result;
			const choice = readChoice(JSON.parse(payload));
			const delta = choice?.delta?.content;
			if (typeof delta === "string" && delta) {
				result += delta;
				onChunk(delta, result);
			}
			if (choice?.finish_reason === "stop") finished = true;
		}
		if (!finished || data.length) throw new Error("Incomplete AI response stream.");
		return result;
	} finally {
		lines.close();
		input.destroy();
	}
}

function userContent({ userPrompt, attachmentParts = [] }: GeminiTextStreamRequest) {
	const text = [userPrompt];
	const images = [];
	for (const part of attachmentParts) {
		if (typeof part.text === "string") text.push(part.text);
		else if (part.inlineData?.mimeType.startsWith("image/")) {
			const { mimeType, data } = part.inlineData;
			images.push({ type: "image_url", image_url: { url: "data:" + mimeType + ";base64," + data } });
		} else throw new Error("Only text and image attachments are supported.");
	}
	const prompt = text.join("\n\n");
	return images.length ? [{ type: "text", text: prompt }, ...images] : prompt;
}

export function createOpenAiGateway(baseUrl: string, apiKey = "", transport = fetch) {
	const url = new URL(baseUrl);
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
		throw new Error("Invalid AI provider address.");
	}
	const base = url.href.replace(/\/+$/, "");
	async function request(path: string, signal?: AbortSignal, body?: Record<string, unknown>): Promise<Response> {
		const timeout = AbortSignal.timeout(body ? 300000 : 8000);
		const response = await transport(base + path, {
			method: body ? "POST" : "GET",
			headers: {
				...(apiKey ? { Authorization: "Bearer " + apiKey } : {}),
				...(body ? { "Content-Type": "application/json" } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
			redirect: "error",
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
		});
		if (!response.ok) {
			if (response.status === 400 || response.status === 422) {
				const failure = await response.json().catch(() => null) as { error?: string | { message?: unknown } } | null;
				const message = typeof failure?.error === "string" ? failure.error : String(failure?.error?.message || "");
				if (/context (length|window|size)|context_length_exceeded|too many tokens/i.test(message)) {
					throw new Error("The request exceeds the server context window. Increase it on the server or reduce the selected context.");
				}
				// LM Studio explicitly rejects json_object before inference. Retry once on the same endpoint.
				const format = body?.response_format as { type?: string } | undefined;
				if (format?.type === "json_object" && /response_format/i.test(message) && /json_schema/i.test(message)) {
					signal?.throwIfAborted();
					return request(path, signal, {
						...body,
						response_format: {
							type: "json_schema",
							json_schema: { name: "result", schema: { type: "object", additionalProperties: true } },
						},
					});
				}
				if (/response_format|json_object/i.test(message)) {
					throw new Error("The server rejected JSON mode. Disable it in model settings.");
				}
			} else await response.body?.cancel();
			throw new Error("AI provider HTTP " + response.status);
		}
		return response;
	}

	async function listModels(signal?: AbortSignal) {
		const response = await request("/models", signal);
		const { data } = await response.json() as { data?: { id?: unknown; type?: string }[] };
		if (!Array.isArray(data)) throw new Error("Invalid AI model list.");
		// LM Studio also lists embedding models on /v1/models without a type field.
		const ids = new Set<string>();
		for (const row of data) {
			if (typeof row?.id !== "string" || !row.id.trim()) continue;
			if (/^(embedding|embeddings|reranker)$/i.test(row.type || "")) continue;
			if (!row.type && /(?:^|[/._-])(?:embed(?:dings?)?|reranker)(?:$|[._:-])/i.test(row.id)) continue;
			ids.add(row.id);
		}
		return [...ids];
	}

	async function generateText(input: GeminiTextStreamRequest) {
		const { modelName, systemInstruction, useJsonResponse, signal, onChunk } = input;
		const response = await request("/chat/completions", signal, {
			model: modelName,
			messages: [
				...(systemInstruction ? [{ role: "system", content: systemInstruction }] : []),
				{ role: "user", content: userContent(input) },
			],
			stream: Boolean(onChunk),
			...(useJsonResponse ? { response_format: { type: "json_object" } } : {}),
		});
		const result = onChunk && !response.headers.get("content-type")?.includes("application/json")
			? await readEvents(response, onChunk)
			: readChoice(await response.json() as Completion)?.message?.content;
		if (typeof result !== "string" || !result.trim()) throw new Error("Empty AI response.");
		if (onChunk && response.headers.get("content-type")?.includes("application/json")) onChunk(result, result);
		return result;
	}

	return { listModels, generateText, generateTextStream: generateText };
}

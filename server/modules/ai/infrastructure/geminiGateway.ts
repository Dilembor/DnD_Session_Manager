import {
	GoogleGenerativeAI,
	type Content,
	type FunctionDeclaration,
	type Part,
} from "@google/generative-ai";

export interface GeminiTextRequest {
	modelName: string;
	systemInstruction?: string;
	useJsonResponse?: boolean;
	userPrompt: string;
	attachmentParts?: Part[];
}

export interface GeminiTextStreamRequest extends GeminiTextRequest {
	onChunk?: (delta: string, fullText: string) => void;
	signal?: AbortSignal;
}

export interface GeminiImageRequest {
	modelName: string;
	prompt: string;
	attachmentParts?: Part[];
}

export interface GeminiToolTurnRequest {
	modelName: string;
	systemInstruction?: string;
	declarations: FunctionDeclaration[];
	contents: Content[];
	signal?: AbortSignal;
	stream?: boolean;
	onText?: (text: string) => void;
}

export function createGeminiGateway({
	createClient = (apiKey: string) => new GoogleGenerativeAI(apiKey),
	getApiKey = () => process.env.GEMINI_API_KEY || "",
}: {
	createClient?: (apiKey: string) => GoogleGenerativeAI;
	getApiKey?: () => string;
} = {}) {
	let client: GoogleGenerativeAI | null = null;
	let clientApiKey: string | null = null;

	function getClient(): GoogleGenerativeAI {
		const apiKey = getApiKey();
		if (!client || clientApiKey !== apiKey) {
			client = createClient(apiKey);
			clientApiKey = apiKey;
		}
		return client;
	}

	async function generateText({
		modelName,
		systemInstruction,
		useJsonResponse,
		userPrompt,
		attachmentParts = [],
	}: GeminiTextRequest): Promise<string> {
		const model = getClient().getGenerativeModel({
			model: modelName,
			...(useJsonResponse
				? { generationConfig: { responseMimeType: "application/json" } }
				: {}),
			systemInstruction,
		});
		const requestParts: string | Part[] =
			attachmentParts.length > 0
				? [{ text: userPrompt }, ...attachmentParts]
				: userPrompt;
		const result = await model.generateContent(requestParts);
		const response = await result.response;
		return response.text();
	}

	async function generateTextStream({
		modelName,
		systemInstruction,
		useJsonResponse,
		userPrompt,
		attachmentParts = [],
		onChunk,
		signal,
	}: GeminiTextStreamRequest): Promise<string> {
		if (signal?.aborted) {
			const abortErr = new Error("Aborted");
			abortErr.name = "AbortError";
			throw abortErr;
		}
		const model = getClient().getGenerativeModel({
			model: modelName,
			...(useJsonResponse
				? { generationConfig: { responseMimeType: "application/json" } }
				: {}),
			systemInstruction,
		});
		const requestParts: string | Part[] =
			attachmentParts.length > 0
				? [{ text: userPrompt }, ...attachmentParts]
				: userPrompt;
		const streamResult = await model.generateContentStream(requestParts);
		// Always observe the SDK's parallel response promise so stream parse/abort failures cannot crash Node with UnhandledPromiseRejection.
		const responsePromise = streamResult?.response;
		if (typeof responsePromise?.catch === "function") {
			responsePromise.catch(() => null);
		}
		let fullText = "";
		try {
			for await (const chunk of streamResult.stream) {
				if (signal?.aborted) {
					const abortErr = new Error("Aborted");
					abortErr.name = "AbortError";
					throw abortErr;
				}
				const delta = typeof chunk?.text === "function" ? chunk.text() : "";
				if (delta) {
					fullText += delta;
					onChunk?.(delta, fullText);
				}
			}
		} catch (streamError) {
			if (
				(streamError as Error)?.name === "AbortError" ||
				signal?.aborted
			) {
				throw streamError;
			}
			if (
				/Failed to parse stream|Error parsing JSON response/i.test(
					String((streamError as Error)?.message || ""),
				)
			) {
				const fallbackText = await generateText({
					modelName,
					systemInstruction,
					useJsonResponse,
					userPrompt,
					attachmentParts,
				});
				if (fallbackText) {
					onChunk?.(fallbackText, fallbackText);
				}
				return fallbackText;
			}
			throw streamError;
		}
		if (!fullText && responsePromise) {
			const response = await responsePromise;
			fullText = response.text();
		}
		return fullText;
	}

	async function generateImage({
		modelName,
		prompt,
		attachmentParts = [],
	}: GeminiImageRequest): Promise<{ data: string; mimeType: string; text: string }> {
		const model = getClient().getGenerativeModel({ model: modelName });
		const result = await model.generateContent([{ text: prompt }, ...attachmentParts]);
		const response = await result.response;
		const parts = response.candidates?.[0]?.content?.parts || [];
		const image = parts.find(
			(part) =>
				part.inlineData?.data &&
				/^image\/(?:png|jpeg|webp)$/.test(part.inlineData.mimeType || ""),
		)?.inlineData;
		if (!image) throw new Error("Gemini did not return an image.");
		return {
			data: image.data,
			mimeType: image.mimeType,
			text: parts
				.map((part) => part.text || "")
				.filter(Boolean)
				.join("\n"),
		};
	}

	async function generateChatToolTurn({
		modelName,
		systemInstruction,
		declarations,
		contents,
		signal,
		stream = false,
		onText,
	}: GeminiToolTurnRequest): Promise<Content> {
		signal?.throwIfAborted();
		const model = getClient().getGenerativeModel({
			model: modelName,
			systemInstruction,
			tools: [{ functionDeclarations: declarations }],
		});
		const parts: Part[] = [];
		let visible = "";
		let hasTool = false;
		let response;
		if (stream) {
			try {
				const streamResult = await model.generateContentStream(
					{ contents },
					{ signal },
				);
				if (typeof streamResult?.response?.catch === "function") {
					void streamResult.response.catch(() => {});
				}
				for await (const chunk of streamResult.stream) {
					signal?.throwIfAborted();
					// Retain provider metadata, including signatures on function calls.
					const incoming = chunk.candidates?.[0]?.content?.parts || [];
					parts.push(...incoming);
					if (incoming.some(part => part.functionCall)) hasTool = true;
					const delta = incoming.filter(part => !(part as { thought?: boolean }).thought)
						.map(part => part.text || "").join("");
					if (!hasTool && delta) {
						visible += delta;
						onText?.(visible);
					}
				}
				response = await streamResult.response;
			} catch (streamError) {
				if (
					(streamError as Error)?.name === "AbortError" ||
					signal?.aborted
				) {
					throw streamError;
				}
				if (
					!/Failed to parse stream|Error parsing JSON response/i.test(
						String((streamError as Error)?.message || ""),
					)
				) {
					throw streamError;
				}
				parts.length = 0;
				const fallbackResult = await model.generateContent(
					{ contents },
					{ signal },
				);
				response = fallbackResult.response;
			}
		} else {
			const singleResult = await model.generateContent(
				{ contents },
				{ signal },
			);
			response = singleResult.response;
		}
		signal?.throwIfAborted();
		let candidate = response.candidates?.[0];
		if (
			String(candidate?.finishReason || "") === "MALFORMED_FUNCTION_CALL" &&
			!signal?.aborted
		) {
			parts.length = 0;
			const retryResult = await model.generateContent(
				{ contents },
				{ signal },
			);
			signal?.throwIfAborted();
			candidate = retryResult.response.candidates?.[0];
		}
		if (
			!candidate?.content ||
			(candidate.finishReason && candidate.finishReason !== "STOP")
		) {
			throw new Error("Gemini did not finish the tool turn.");
		}
		return parts.length ? { ...candidate.content, parts } : candidate.content;
	}

	return {
		generateText,
		generateTextStream,
		generateImage,
		generateChatToolTurn,
	};
}

export type GeminiGateway = ReturnType<typeof createGeminiGateway>;

export const geminiGateway = createGeminiGateway();

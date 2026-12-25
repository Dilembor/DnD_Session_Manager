import { connectionRepository } from "../infrastructure/connectionRepository.ts";
import { createChatJobs } from "../application/chatJobs.ts";
import { historyService } from "../../history/runtime.ts";
import crypto from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { aiService } from "../../../aiService.ts";
import { AiHistoryWriter, asText } from "../../../ai/AiHistoryWriter.ts";
import { buildAiChangeSummary } from "../../../ai/aiChangeSummary.ts";
import { CampaignAiFlow } from "../../../ai/CampaignAiFlow.ts";
import { CustomMonsterAiFlow } from "../../../ai/CustomMonsterAiFlow.ts";
import { EncounterLocalMonsterAiFlow } from "../../../ai/EncounterLocalMonsterAiFlow.ts";
import { applyAiOperations } from "../../../aiPatchService.ts";
import {
	buildCustomMonsterChangeResources,
	buildEncounterTemplateChangeResources,
	buildRandomTableChangeResources,
	rejectSavedChatPlan,
	restoreAiResponseSnapshot,
} from "../../../aiResponseHistoryService.ts";
import storage from "../../../storage.ts";
import { createAiChatCommands } from "../application/aiChatCommands.ts";
import { createAiHistoryCommands } from "../application/aiHistoryCommands.ts";
import {
	createAppendConfiguredCampaignContext,
	filterSessionDataForAiContext,
} from "../application/campaignContext.ts";
import { fillCurrentTargetIds } from "../application/fillCurrentTargetIds.ts";
import { createGenerateAiRequest } from "../application/generateAiRequest.ts";
import { createGenerateBestiaryImagePrompt } from "../application/generateBestiaryImagePrompt.ts";
import { createGenerateCampaignContent } from "../application/generateCampaignContent.ts";
import { createGenerateCustomMonster } from "../application/generateCustomMonster.ts";
import {
	applyMentionsToGeneratedContent,
	collectMentionCandidates,
	processGeneratedTextMentions,
} from "../application/mentionProcessing.ts";
import {
	extractFirstJsonObject,
	normalizeEscapedNewLines,
} from "../application/parseAiResponse.ts";
import {
	getGenerateRequestPath,
	isBestiaryImagePromptRequestPayload,
	prepareGenerateAiRequest,
} from "../application/prepareGenerateAiRequest.ts";
import { createSaveGeminiApiKey } from "../application/saveGeminiApiKey.ts";
import {
	assertAiGeneratedContentContract,
	validateAiGeneratedContent,
} from "../domain/aiPayloadSchemas.ts";
import {
	buildFileParts,
	buildImageParts,
} from "../infrastructure/attachmentParts.ts";
import { createEnvApiKeyStore } from "../infrastructure/envApiKeyStore.ts";
import { configured as isTextProviderConfigured, gatewayFor } from "../infrastructure/providerRegistry.ts";
import { geminiGateway } from "../infrastructure/geminiGateway.ts";
import { createLegacyAiHistoryChatMigration } from "../infrastructure/legacyAiHistoryChatMigration.ts";
import { createSqliteAiChatRepository } from "../infrastructure/sqliteAiChatRepository.ts";
import { createSqliteAiHistoryRepository } from "../infrastructure/sqliteAiHistoryRepository.ts";

import connectionRouter, { requireLocalManager } from "./connectionRouter.ts";
import libraryRouter from "./libraryRouter.ts";

interface HttpError extends Error {
	status?: number;
	code?: string;
	details?: unknown[];
}

const router = express.Router();
router.use("/connections", connectionRouter);
router.use("/library", libraryRouter);
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const ENV_PATH = path.join(currentDir, "..", "..", "..", "..", ".env");
const envApiKeyStore = createEnvApiKeyStore({
	filePath: ENV_PATH,
	fileSystem: fs,
	environment: process.env,
});
const aiHistoryWriter = new AiHistoryWriter();
const aiHistoryRepository = createSqliteAiHistoryRepository(storage);
const aiHistoryCommands = createAiHistoryCommands({
	repository: aiHistoryRepository,
	restoreSnapshot: restoreAiResponseSnapshot,
	buildChangeSummary: buildAiChangeSummary,
});
const aiChatRepository = createSqliteAiChatRepository({ storage });
const legacyAiHistoryChatMigration = createLegacyAiHistoryChatMigration({
	storage,
	chatRepository: aiChatRepository,
});

const aiChatCommands = createAiChatCommands({
	chatRepository: aiChatRepository,
	legacyMigration: legacyAiHistoryChatMigration,
	storage,
	aiService,
	geminiGateway,
	gatewayFor,
	historyWriter: aiHistoryWriter,
	applyAiOperations,
	restoreAiResponseSnapshot,
	rejectSavedChatPlan,
	buildCustomMonsterChangeResources,
	buildRandomTableChangeResources,
	buildEncounterTemplateChangeResources,
	filterSessionDataForAiContext,
	fillCurrentTargetIds,
	applyMentionsToGeneratedContent,
	processGeneratedTextMentions,
	validateAiGeneratedContent,
	extractFirstJsonObject,
	normalizeEscapedNewLines,
	buildImageParts,
	buildFileParts,
	isTextProviderConfigured,
});
const encounterLocalMonsterAiFlow = new EncounterLocalMonsterAiFlow({
	historyWriter: aiHistoryWriter,
	buildAiChangeSummary,
});
const customMonsterAiFlow = new CustomMonsterAiFlow({
	historyWriter: aiHistoryWriter,
	buildAiChangeSummary,
});
const campaignAiFlow = new CampaignAiFlow({
	historyWriter: aiHistoryWriter,
});
const appendConfiguredCampaignContext = createAppendConfiguredCampaignContext({
	listEntities: (campaignSlug, type) => storage.listEntities(campaignSlug, type),
	readSession: (campaignSlug, sessionSlug) =>
		storage.readSession(campaignSlug, sessionSlug),
});
const generateBestiaryImagePrompt = createGenerateBestiaryImagePrompt({
	generateContent: (request) =>
		aiService.generateContent(request) as Promise<Record<string, unknown>>,
	addAiResponse: (entry) => aiHistoryRepository.add(entry),
	historyWriter: aiHistoryWriter,
});
const generateCustomMonster = createGenerateCustomMonster({
	readCustomBestiary: () => storage.readCustomBestiary(),
	writeCustomBestiaryMonsters: (monsters) =>
		storage.writeCustomBestiaryMonsters(monsters),
	readCampaign: (slug) => storage.readCampaign(slug),
	readSession: (campaignSlug, sessionSlug) =>
		storage.readSession(campaignSlug, sessionSlug),
	appendCampaignContext: (...args: Parameters<typeof appendConfiguredCampaignContext>) =>
		appendConfiguredCampaignContext(...args),
	generateContent: (request) =>
		aiService.generateContent(request) as Promise<Record<string, unknown>>,
	fillCurrentTargetIds,
	assertGeneratedContent: assertAiGeneratedContentContract,
	historyWriter: aiHistoryWriter,
	encounterLocalFlow: encounterLocalMonsterAiFlow,
	customMonsterFlow: customMonsterAiFlow,
});
const generateCampaignContent = createGenerateCampaignContent({
	readCampaign: (slug) => storage.readCampaign(slug),
	readSession: (campaignSlug, sessionSlug) =>
		storage.readSession(campaignSlug, sessionSlug),
	readCustomBestiary: () => storage.readCustomBestiary(),
	appendCampaignContext: (...args: Parameters<typeof appendConfiguredCampaignContext>) =>
		appendConfiguredCampaignContext(...args),
	filterSessionData: filterSessionDataForAiContext,
	generateContent: (request) =>
		aiService.generateContent(request) as Promise<Record<string, unknown>>,
	fillCurrentTargetIds,
	collectMentionCandidates,
	applyMentionsToGeneratedContent,
	assertGeneratedContent: assertAiGeneratedContentContract,
	historyWriter: aiHistoryWriter,
	campaignFlow: campaignAiFlow,
});
const generateAiRequest = createGenerateAiRequest({
	prepareRequest: (input) =>
		prepareGenerateAiRequest({
			...input,
			readCampaign: (slug) => storage.readCampaign(slug),
		}),
	generateCustomMonster,
	generateBestiaryImagePrompt,
	generateCampaignContent,
	historyWriter: aiHistoryWriter,
	isApiKeyConfigured: isTextProviderConfigured,
	readSettings: () => storage.readSettings(),
});
const saveGeminiApiKey = createSaveGeminiApiKey({
	apiKeyStore: envApiKeyStore,
	clearModelCache: () => aiService.clearModelCache(),
});

function getAiHistoryCampaignSlug(req: Request): string {
	return String(req.query?.campaign || req.body?.campaign || "").trim();
}

async function handleAiHistoryRequest(
	req: Request,
	res: Response,
	next: NextFunction,
	handler: (campaignSlug: string) => Promise<unknown>,
): Promise<void> {
	try {
		const campaignSlug = getAiHistoryCampaignSlug(req);
		if (!campaignSlug) {
			res.status(400).json({ error: "campaign is required." });
			return;
		}
		res.json(await handler(campaignSlug));
	} catch (error) {
		const httpError = error as HttpError;
		if (httpError?.status) {
			res.status(httpError.status).json({ error: httpError.message });
			return;
		}
		next(error);
	}
}

router.get("/models", async (_req, res, next) => {
	try {
		const result = await aiService.listAvailableModels({ catalog: "all" });
		res.json(result);
	} catch (error) {
		next(error);
	}
});

router.post("/generate-image", async (req, res, next) => {
	const sendImageFailure = async (
		status: number,
		errorOrMessage: unknown,
	): Promise<boolean> => {
		const err = errorOrMessage as HttpError | undefined;
		const message =
			typeof errorOrMessage === "string"
				? errorOrMessage
				: err?.message || "Image generation failed.";
		if (req.body?.responseId) {
			const historySlug = path.basename(
				String(req.body?.historyCampaign || req.body?.campaign || "").trim(),
			);
			const aiResponse = await aiHistoryWriter
				.saveFailed(
					{
						responseId: req.body.responseId,
						type: "generated-image",
						modelName: req.body?.modelName,
						userInstructions: String(req.body?.prompt || "").trim(),
						path: historySlug ? { campaign: historySlug } : {},
						attachedImages: req.body?.attachedImages,
					},
					typeof errorOrMessage === "string"
						? { message: errorOrMessage }
						: errorOrMessage,
					status,
				)
				.catch(() => null);
			if (aiResponse) {
				res.status(status).json({ error: message, aiResponse });
				return true;
			}
		}
		if (typeof errorOrMessage === "string") {
			res.status(status).json({ error: message });
			return true;
		}
		return false;
	};

	try {
		const {
			campaign,
			historyCampaign,
			modelName,
			prompt,
			attachedImages,
			responseId,
		} = req.body || {};
		const text = String(prompt || "").trim();
		if (!text || text.length > 10000) {
			await sendImageFailure(
				400,
				"Image prompt must contain 1–10000 characters.",
			);
			return;
		}
		if (!process.env.GEMINI_API_KEY) {
			await sendImageFailure(400, "Gemini API key is required.");
			return;
		}
		const available = await aiService.listAvailableModels({ catalog: "gemini" });
		const model = available.imageModels?.find((item) => item.name === modelName);
		if (!model) {
			await sendImageFailure(400, "Select an available image model.");
			return;
		}
		const slug = path.basename(String(campaign || "").trim());
		if (!slug || slug === ".") {
			await sendImageFailure(400, "Campaign is required.");
			return;
		}
		const historySlug = path.basename(String(historyCampaign || slug).trim());
		if (!historySlug || historySlug === "." || historySlug === "..") {
			await sendImageFailure(400, "Invalid AI history scope.");
			return;
		}
		const attachmentParts = await buildImageParts(
			Array.isArray(attachedImages) ? attachedImages : [],
		);
		const result = await geminiGateway.generateImage({
			modelName: model.name,
			prompt: text,
			attachmentParts,
		});
		const imageBuffer = Buffer.from(result.data, "base64");
		if (!imageBuffer.length || imageBuffer.length > 20 * 1024 * 1024) {
			throw new Error("Generated image is empty or too large.");
		}
		const extension =
			(
				{
					"image/png": "png",
					"image/jpeg": "jpg",
					"image/webp": "webp",
				} as Record<string, string>
			)[result.mimeType] || "png";
		const fileName = `ai-${Date.now()}-${crypto.randomUUID()}.${extension}`;
		const category = "attachments";
		const imageUrl = `/api/images/${encodeURIComponent(slug)}/${category}/${encodeURIComponent(fileName)}`;
		const aiResponse = await storage.withArchiveLock(async () => {
			const directory = storage.campaignImagesDir(slug, category);
			await storage.ensureDir(directory);
			await fs.writeFile(path.join(directory, fileName), imageBuffer, {
				flag: "wx",
			});
			return aiHistoryRepository.add({
				responseId,
				text: result.text || text,
				imageUrl,
				path: { campaign: historySlug },
				type: "generated-image",
				modelName: model.name,
				userInstructions: text,
			});
		});
		res.json({ aiResponse, imageUrl });
	} catch (error) {
		const httpError = error as HttpError;
		const handled = await sendImageFailure(httpError?.status || 500, error);
		if (handled) return;
		next(error);
	}
});

router.post("/responses", async (req, res, next) => {
	try {
		const payload = req.body && typeof req.body === "object" ? req.body : {};
		const campaignSlug =
			getAiHistoryCampaignSlug(req) || asText(payload.path?.campaign);
		const nextPayload = campaignSlug
			? {
					...payload,
					path: {
						...(payload.path && typeof payload.path === "object"
							? payload.path
							: {}),
						campaign: campaignSlug,
					},
				}
			: payload;
		const aiResponse = await aiHistoryWriter.savePending(nextPayload);
		if (!aiResponse) {
			res.status(400).json({ error: "campaign is required." });
			return;
		}
		res.status(201).json(aiResponse);
	} catch (error) {
		const httpError = error as HttpError;
		if (httpError?.status) {
			res.status(httpError.status).json({ error: httpError.message });
			return;
		}
		next(error);
	}
});

router.get("/responses", (req, res, next) =>
	handleAiHistoryRequest(req, res, next, (campaignSlug) =>
		aiHistoryRepository.list(campaignSlug),
	),
);

router.get("/responses/stats", (req, res, next) =>
	handleAiHistoryRequest(req, res, next, (campaignSlug) =>
		aiHistoryRepository.stats(campaignSlug),
	),
);

router.delete("/responses/:id", (req, res, next) =>
	handleAiHistoryRequest(req, res, next, (campaignSlug) =>
		aiHistoryRepository.delete(campaignSlug, req.params.id as string),
	),
);

router.delete("/responses", (req, res, next) =>
	handleAiHistoryRequest(req, res, next, (campaignSlug) =>
		aiHistoryRepository.clear(campaignSlug),
	),
);

router.patch("/responses/:id", (req, res, next) =>
	handleAiHistoryRequest(req, res, next, (campaignSlug) =>
		aiHistoryCommands.patchDraft({
			campaignSlug,
			id: req.params.id as string,
			resources: req.body?.resources,
		}),
	),
);

router.post("/responses/:id/apply", (req, res, next) =>
	handleAiHistoryRequest(req, res, next, (campaignSlug) =>
		aiHistoryCommands.apply({
			campaignSlug,
			id: req.params.id as string,
			resourceIds: req.body?.resourceIds,
		}),
	),
);

router.post("/responses/:id/undo", (req, res, next) =>
	handleAiHistoryRequest(req, res, next, (campaignSlug) =>
		aiHistoryCommands.undo({
			campaignSlug,
			id: req.params.id as string,
			resourceIds: req.body?.resourceIds,
		}),
	),
);

async function handleAiChatRequest(
	req: Request,
	res: Response,
	next: NextFunction,
	handler: (campaignSlug: string) => Promise<unknown>,
	successStatus = 200,
): Promise<void> {
	try {
		const campaignSlug = getAiHistoryCampaignSlug(req);
		if (!campaignSlug) {
			res.status(400).json({ error: "campaign is required." });
			return;
		}
		const result = await handler(campaignSlug);
		res.status(successStatus).json(result);
	} catch (error) {
		const httpError = error as HttpError;
		if (httpError?.status) {
			res.status(httpError.status).json({
				error: httpError.message,
				...(httpError.code ? { code: httpError.code } : {}),
				...(httpError.details ? { details: httpError.details } : {}),
			});
			return;
		}
		next(error);
	}
}

const jobs = createChatJobs(aiChatCommands, historyService, storage,
	model => connectionRepository(storage.getDb()).owner(model)?.category === "local");
router.get("/jobs/events", (req, res) => {
	const scope = getAiHistoryCampaignSlug(req);
	if (!scope) return res.status(400).json({ error: "campaign is required." });
	const initial = jobs.list(scope);
	res.set({
		"Content-Type": "text/event-stream; charset=utf-8",
		"Cache-Control": "no-cache, no-transform",
		"X-Accel-Buffering": "no",
	});
	res.write(`data: ${JSON.stringify({ initial })}\n\n`);
	// Coalesce rapid token updates and retain only the latest snapshot per chat under backpressure.
	const pending = new Map<string, (typeof initial)[number]>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	function flush() {
		timer = undefined;
		if (!pending.size || res.destroyed || res.writableNeedDrain) return;
		res.write(`data: ${JSON.stringify({ changes: [...pending.values()] })}\n\n`);
		pending.clear();
	}
	const unsubscribe = jobs.subscribe(scope, job => {
		pending.set(job.chatId, job);
		if (!timer) timer = setTimeout(flush, 35);
	});
	const heartbeat = setInterval(() => {
		if (!res.writableNeedDrain) res.write(": keepalive\n\n");
	}, 15000);
	res.on("drain", flush);
	res.once("close", () => {
		unsubscribe();
		clearTimeout(timer);
		clearInterval(heartbeat);
		res.off("drain", flush);
	});
});
router.get("/jobs", (req, res, next) =>
	handleAiChatRequest(req, res, next, async scope => jobs.list(scope)),
);
router.post("/jobs/:chatId", (req, res, next) =>
	handleAiChatRequest(req, res, next, async scope =>
		jobs.start(scope, String(req.params.chatId), req.body), 202),
);
router.delete("/jobs/:id", (req, res, next) =>
	handleAiChatRequest(req, res, next, async scope => jobs.cancel(scope, String(req.params.id))),
);
router.use("/chats/:chatId", (req, res, next) => {
	if (req.method !== "GET" && jobs.busy(getAiHistoryCampaignSlug(req), String(req.params.chatId))) {
		res.status(409).json({ error: "Chat is busy." });
		return;
	}
	next();
});

router.get("/chats", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.listChats({ campaignSlug }),
	),
);

router.post("/chats", (req, res, next) =>
	handleAiChatRequest(
		req,
		res,
		next,
		(campaignSlug) =>
			aiChatCommands.createChat({
				campaignSlug,
				payload: req.body && typeof req.body === "object" ? req.body : {},
			}),
		201,
	),
);

router.post("/chats/context-preview", (req, res, next) => {
	res.locals.readOnly = true;
	return handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.previewContext({
			campaignSlug,
			payload: req.body && typeof req.body === "object" ? req.body : {},
		}),
	);
});

router.get("/chats/:chatId", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.getChat({
			campaignSlug,
			chatId: req.params.chatId as string,
		}),
	),
);

router.patch("/chats/:chatId", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.updateChat({
			campaignSlug,
			chatId: req.params.chatId as string,
			payload: req.body && typeof req.body === "object" ? req.body : {},
		}),
	),
);

router.delete("/chats/:chatId", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.deleteChat({
			campaignSlug,
			chatId: req.params.chatId as string,
		}),
	),
);

router.post("/chats/:chatId/compact", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.compactContext({
			campaignSlug,
			chatId: req.params.chatId as string,
			payload: req.body && typeof req.body === "object" ? req.body : {},
		}),
	),
);

router.post("/chats/:chatId/messages", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.sendMessage({
			campaignSlug,
			chatId: req.params.chatId as string,
			payload: req.body && typeof req.body === "object" ? req.body : {},
		}),
	),
);

router.post("/chats/:chatId/generate-image", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.generateImage({
			campaignSlug,
			chatId: req.params.chatId as string,
			payload: req.body && typeof req.body === "object" ? req.body : {},
		}),
	),
);

router.post("/chats/:chatId/messages/stream", async (req, res) => {
	if (res.destroyed || res.writableEnded || res.socket?.destroyed) {
		return;
	}
	const campaignSlug = getAiHistoryCampaignSlug(req);
	if (!campaignSlug) {
		res.status(400).json({ error: "campaign is required." });
		return;
	}

	res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
	res.setHeader("Cache-Control", "no-cache, no-transform");
	res.setHeader("Connection", "keep-alive");
	res.setHeader("X-Accel-Buffering", "no");
	res.flushHeaders?.();

	const abortController = new AbortController();
	const handleClose = () => {
		if (!res.writableEnded) {
			abortController.abort();
		}
	};
	res.on("close", handleClose);
	if (res.destroyed || res.writableEnded || res.socket?.destroyed) {
		abortController.abort();
		res.off("close", handleClose);
		return;
	}

	const writeEvent = (eventName: string, data: unknown) => {
		if (res.writableEnded || abortController.signal.aborted) return;
		res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
	};

	try {
		const result = await aiChatCommands.sendMessage({
			campaignSlug,
			chatId: req.params.chatId as string,
			payload: req.body && typeof req.body === "object" ? req.body : {},
			onStreamEvent: (ev: Record<string, unknown>) =>
				writeEvent(String(ev.type || ""), ev),
			signal: abortController.signal,
		});
		writeEvent("done", result);
		if (!res.writableEnded) {
			res.end();
		}
	} catch (error) {
		const httpError = error as HttpError;
		if (!abortController.signal.aborted && !res.writableEnded) {
			writeEvent("error", {
				error: httpError?.message || "AI request failed.",
				...(httpError?.code ? { code: httpError.code } : {}),
				status: httpError?.status || 500,
			});
			res.end();
		}
	} finally {
		res.off("close", handleClose);
	}
});

router.post("/chats/:chatId/actions/:actionId/apply", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.applyAction({
			campaignSlug,
			chatId: req.params.chatId as string,
			actionId: req.params.actionId as string,
			payload: req.body && typeof req.body === "object" ? req.body : {},
		}),
	),
);

router.post("/chats/:chatId/actions/:actionId/undo", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.undoAction({
			campaignSlug,
			chatId: req.params.chatId as string,
			actionId: req.params.actionId as string,
		}),
	),
);

router.post("/chats/:chatId/actions/:actionId/reject", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.rejectAction({
			campaignSlug,
			chatId: req.params.chatId as string,
			actionId: req.params.actionId as string,
		}),
	),
);

router.post("/api-key", requireLocalManager, async (req, res, next) => {
	try {
		const result = await saveGeminiApiKey(req.body?.apiKey);
		res.status(result.status).json(result.body);
	} catch (error) {
		next(error);
	}
});

router.post("/generate", async (req, res, next) => {
	let requestBody = req.body;
	try {
		if (
			requestBody &&
			typeof requestBody === "object" &&
			!Array.isArray(requestBody) &&
			!requestBody.responseId
		) {
			const pendingEntry = (await aiHistoryWriter
				.savePending(requestBody)
				.catch(() => null)) as { id?: unknown } | null;
			if (pendingEntry?.id) {
				requestBody = { ...requestBody, responseId: pendingEntry.id };
			}
		}
		const result = (await generateAiRequest(requestBody)) as {
			status: number;
			body: Record<string, unknown>;
		};
		if (
			result.status >= 400 &&
			requestBody?.responseId &&
			!result.body?.aiResponse
		) {
			const aiResponse = await aiHistoryWriter
				.saveFailed(
					requestBody,
					{ message: result.body?.error },
					result.status,
				)
				.catch(() => null);
			if (aiResponse) {
				res.status(result.status).json({ ...result.body, aiResponse });
				return;
			}
		}
		res.status(result.status).json(result.body);
	} catch (error) {
		const httpError = error as HttpError;
		if (requestBody?.responseId) {
			const status = httpError?.status || 500;
			const aiResponse = await aiHistoryWriter
				.saveFailed(requestBody, error, status)
				.catch(() => null);
			if (aiResponse) {
				res.status(status).json({
					error: httpError?.message || "AI request failed.",
					aiResponse,
				});
				return;
			}
		}
		next(error);
	}
});

Object.defineProperty(router, "__test", {
	value: {
		asText,
		fillCurrentTargetIds,
		getGenerateRequestPath,
		isBestiaryImagePromptRequestPayload,
		processGeneratedTextMentions,
	},
});

export default router;

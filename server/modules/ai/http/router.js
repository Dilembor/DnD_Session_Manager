const express = require("express");
const fs = require("fs/promises");
const path = require("path");
const router = express.Router();
const storage = require("../../../storage.ts").default;
const { aiService } = require("../../../aiService.ts");
const { AiHistoryWriter, asText } = require("../../../ai/AiHistoryWriter.ts");
const {
	EncounterLocalMonsterAiFlow,
} = require("../../../ai/EncounterLocalMonsterAiFlow.ts");
const { CustomMonsterAiFlow } = require("../../../ai/CustomMonsterAiFlow.ts");
const { CampaignAiFlow } = require("../../../ai/CampaignAiFlow.ts");
const {
	assertAiGeneratedContentContract,
	validateAiGeneratedContent,
} = require("../domain/aiPayloadSchemas.ts");
const {
	buildCustomMonsterChangeResources,
	restoreAiResponseSnapshot,
	rejectSavedChatPlan,
} = require("../../../aiResponseHistoryService.ts");
const { applyAiOperations } = require("../../../aiPatchService.ts");
const {
	buildAiChangeSummary,
} = require("../../../ai/aiChangeSummary.ts");
const {
	getGenerateRequestPath,
	isBestiaryImagePromptRequestPayload,
	prepareGenerateAiRequest,
} = require("../application/prepareGenerateAiRequest.ts");
const {
	createGenerateBestiaryImagePrompt,
} = require("../application/generateBestiaryImagePrompt.ts");
const {
	createGenerateCustomMonster,
} = require("../application/generateCustomMonster.ts");
const {
	createGenerateCampaignContent,
} = require("../application/generateCampaignContent.ts");
const {
	applyMentionsToGeneratedContent,
	collectMentionCandidates,
	processGeneratedTextMentions,
} = require("../application/mentionProcessing.ts");
const {
	fillCurrentTargetIds,
} = require("../application/fillCurrentTargetIds.ts");
const {
	createAppendConfiguredCampaignContext,
	filterSessionDataForAiContext,
} = require("../application/campaignContext.ts");
const {
	createSqliteAiHistoryRepository,
} = require("../infrastructure/sqliteAiHistoryRepository.ts");
const {
	createAiHistoryCommands,
} = require("../application/aiHistoryCommands.ts");
const {
	createGenerateAiRequest,
} = require("../application/generateAiRequest.ts");
const {
	createSaveGeminiApiKey,
} = require("../application/saveGeminiApiKey.ts");
const {
	createEnvApiKeyStore,
} = require("../infrastructure/envApiKeyStore.ts");
const { geminiGateway } = require("../infrastructure/geminiGateway.ts");
const {
	buildFileParts,
	buildImageParts,
} = require("../infrastructure/attachmentParts.ts");
const {
	createSqliteAiChatRepository,
} = require("../infrastructure/sqliteAiChatRepository.ts");
const {
	createLegacyAiHistoryChatMigration,
} = require("../infrastructure/legacyAiHistoryChatMigration.ts");
const {
	createAiChatCommands,
} = require("../application/aiChatCommands.ts");
const {
	extractFirstJsonObject,
	normalizeEscapedNewLines,
} = require("../application/parseAiResponse.ts");

const ENV_PATH = path.join(__dirname, "..", "..", "..", "..", ".env");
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
	historyWriter: aiHistoryWriter,
	applyAiOperations,
	restoreAiResponseSnapshot,
	rejectSavedChatPlan,
	buildCustomMonsterChangeResources,
	filterSessionDataForAiContext,
	fillCurrentTargetIds,
	applyMentionsToGeneratedContent,
	processGeneratedTextMentions,
	validateAiGeneratedContent,
	extractFirstJsonObject,
	normalizeEscapedNewLines,
	buildImageParts,
	buildFileParts,
	isApiKeyConfigured: () => Boolean(process.env.GEMINI_API_KEY),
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
const appendConfiguredCampaignContext =
	createAppendConfiguredCampaignContext({
		listEntities: (campaignSlug, type) =>
			storage.listEntities(campaignSlug, type),
		readSession: (campaignSlug, sessionSlug) =>
			storage.readSession(campaignSlug, sessionSlug),
	});
const generateBestiaryImagePrompt = createGenerateBestiaryImagePrompt({
	generateContent: (request) => aiService.generateContent(request),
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
	appendCampaignContext: (...args) => appendConfiguredCampaignContext(...args),
	generateContent: (request) => aiService.generateContent(request),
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
	appendCampaignContext: (...args) => appendConfiguredCampaignContext(...args),
	filterSessionData: filterSessionDataForAiContext,
	generateContent: (request) => aiService.generateContent(request),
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
	isApiKeyConfigured: () => Boolean(process.env.GEMINI_API_KEY),
	readSettings: () => storage.readSettings(),
});
const saveGeminiApiKey = createSaveGeminiApiKey({
	apiKeyStore: envApiKeyStore,
	clearModelCache: () => aiService.clearModelCache(),
});




function getAiHistoryCampaignSlug(req) {
	return String(req.query?.campaign || req.body?.campaign || "").trim();
}


async function handleAiHistoryRequest(req, res, next, handler) {
	try {
		const campaignSlug = getAiHistoryCampaignSlug(req);
		if (!campaignSlug) {
			return res.status(400).json({ error: "campaign is required." });
		}
		return res.json(await handler(campaignSlug));
	} catch (error) {
		if (error.status) {
			return res.status(error.status).json({ error: error.message });
		}
		next(error);
	}
}

router.get("/models", async (_req, res, next) => {
	try {
		const result = await aiService.listAvailableModels();
		res.json(result);
	} catch (error) {
		next(error);
	}
});

router.post("/generate-image", async (req, res, next) => {
	const sendImageFailure = async (status, errorOrMessage) => {
		const message =
			typeof errorOrMessage === "string"
				? errorOrMessage
				: errorOrMessage?.message || "Image generation failed.";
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
				return res.status(status).json({ error: message, aiResponse });
			}
		}
		if (typeof errorOrMessage === "string") {
			return res.status(status).json({ error: message });
		}
		return null;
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
			return sendImageFailure(
				400,
				"Image prompt must contain 1–10000 characters.",
			);
		}
		if (!process.env.GEMINI_API_KEY) {
			return sendImageFailure(400, "Gemini API key is required.");
		}
		const available = await aiService.listAvailableModels();
		const model = available.imageModels?.find((item) => item.name === modelName);
		if (!model) {
			return sendImageFailure(400, "Select an available image model.");
		}
		const slug = path.basename(String(campaign || "").trim());
		if (!slug || slug === ".") {
			return sendImageFailure(400, "Campaign is required.");
		}
		const historySlug = path.basename(String(historyCampaign || slug).trim());
		if (!historySlug || historySlug === "." || historySlug === "..") {
			return sendImageFailure(400, "Invalid AI history scope.");
		}
		const attachmentParts = await buildImageParts(Array.isArray(attachedImages) ? attachedImages : []);
		const result = await geminiGateway.generateImage({ modelName: model.name, prompt: text, attachmentParts });
		const imageBuffer = Buffer.from(result.data, "base64");
		if (!imageBuffer.length || imageBuffer.length > 20 * 1024 * 1024) throw new Error("Generated image is empty or too large.");
		const extension = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[result.mimeType];
		const fileName = `ai-${Date.now()}-${require("crypto").randomUUID()}.${extension}`;
		const category = "attachments";
		const directory = storage.campaignImagesDir(slug, category);
		await storage.ensureDir(directory);
		await fs.writeFile(path.join(directory, fileName), imageBuffer, { flag: "wx" });
		const imageUrl = `/api/images/${encodeURIComponent(slug)}/${category}/${encodeURIComponent(fileName)}`;
		const aiResponse = await aiHistoryRepository.add({ responseId, text: result.text || text, imageUrl, path: { campaign: historySlug }, type: "generated-image", modelName: model.name, userInstructions: text });
		res.json({ aiResponse, imageUrl });
	} catch (error) {
		const handled = await sendImageFailure(error?.status || 500, error);
		if (handled) return handled;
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
			return res.status(400).json({ error: "campaign is required." });
		}
		return res.status(201).json(aiResponse);
	} catch (error) {
		if (error.status) {
			return res.status(error.status).json({ error: error.message });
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
		aiHistoryRepository.delete(campaignSlug, req.params.id),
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
			id: req.params.id,
			resources: req.body?.resources,
		}),
	),
);

router.post("/responses/:id/apply", (req, res, next) =>
	handleAiHistoryRequest(req, res, next, (campaignSlug) =>
		aiHistoryCommands.apply({
			campaignSlug,
			id: req.params.id,
			resourceIds: req.body?.resourceIds,
		}),
	),
);

router.post("/responses/:id/undo", (req, res, next) =>
	handleAiHistoryRequest(req, res, next, (campaignSlug) =>
		aiHistoryCommands.undo({
			campaignSlug,
			id: req.params.id,
			resourceIds: req.body?.resourceIds,
		}),
	),
);

async function handleAiChatRequest(req, res, next, handler, successStatus = 200) {
	try {
		const campaignSlug = getAiHistoryCampaignSlug(req);
		if (!campaignSlug) {
			return res.status(400).json({ error: "campaign is required." });
		}
		const result = await handler(campaignSlug);
		return res.status(successStatus).json(result);
	} catch (error) {
		if (error?.status) {
			return res.status(error.status).json({
				error: error.message,
				...(error.code ? { code: error.code } : {}),
				...(error.details ? { details: error.details } : {}),
			});
		}
		next(error);
	}
}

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

router.post("/chats/context-preview", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.previewContext({
			campaignSlug,
			payload: req.body && typeof req.body === "object" ? req.body : {},
		}),
	),
);

router.get("/chats/:chatId", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.getChat({
			campaignSlug,
			chatId: req.params.chatId,
		}),
	),
);

router.patch("/chats/:chatId", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.updateChat({
			campaignSlug,
			chatId: req.params.chatId,
			payload: req.body && typeof req.body === "object" ? req.body : {},
		}),
	),
);

router.delete("/chats/:chatId", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.deleteChat({
			campaignSlug,
			chatId: req.params.chatId,
		}),
	),
);

router.post("/chats/:chatId/compact", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.compactContext({
			campaignSlug,
			chatId: req.params.chatId,
			payload: req.body && typeof req.body === "object" ? req.body : {},
		}),
	),
);

router.post("/chats/:chatId/messages", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.sendMessage({
			campaignSlug,
			chatId: req.params.chatId,
			payload: req.body && typeof req.body === "object" ? req.body : {},
		}),
	),
);

router.post("/chats/:chatId/generate-image", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.generateImage({
			campaignSlug,
			chatId: req.params.chatId,
			payload: req.body && typeof req.body === "object" ? req.body : {},
		}),
	),
);

router.post("/chats/:chatId/messages/stream", async (req, res) => {
	const campaignSlug = getAiHistoryCampaignSlug(req);
	if (!campaignSlug) {
		return res.status(400).json({ error: "campaign is required." });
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

	const writeEvent = (eventName, data) => {
		if (res.writableEnded || abortController.signal.aborted) return;
		res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
	};

	try {
		const result = await aiChatCommands.sendMessage({
			campaignSlug,
			chatId: req.params.chatId,
			payload: req.body && typeof req.body === "object" ? req.body : {},
			onStreamEvent: (ev) => writeEvent(ev.type, ev),
			signal: abortController.signal,
		});
		writeEvent("done", result);
		if (!res.writableEnded) {
			res.end();
		}
	} catch (error) {
		if (!abortController.signal.aborted && !res.writableEnded) {
			writeEvent("error", {
				error: error?.message || "AI request failed.",
				...(error?.code ? { code: error.code } : {}),
				status: error?.status || 500,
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
			chatId: req.params.chatId,
			actionId: req.params.actionId,
			payload: req.body && typeof req.body === "object" ? req.body : {},
		}),
	),
);

router.post("/chats/:chatId/actions/:actionId/undo", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.undoAction({
			campaignSlug,
			chatId: req.params.chatId,
			actionId: req.params.actionId,
		}),
	),
);

router.post("/chats/:chatId/actions/:actionId/reject", (req, res, next) =>
	handleAiChatRequest(req, res, next, (campaignSlug) =>
		aiChatCommands.rejectAction({
			campaignSlug,
			chatId: req.params.chatId,
			actionId: req.params.actionId,
		}),
	),
);

router.post("/api-key", async (req, res, next) => {
	try {
		const result = await saveGeminiApiKey(req.body?.apiKey);
		return res.status(result.status).json(result.body);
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
			const pendingEntry = await aiHistoryWriter
				.savePending(requestBody)
				.catch(() => null);
			if (pendingEntry?.id) {
				requestBody = { ...requestBody, responseId: pendingEntry.id };
			}
		}
		const result = await generateAiRequest(requestBody);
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
				return res
					.status(result.status)
					.json({ ...result.body, aiResponse });
			}
		}
		return res.status(result.status).json(result.body);
	} catch (error) {
		if (requestBody?.responseId) {
			const status = error?.status || 500;
			const aiResponse = await aiHistoryWriter
				.saveFailed(requestBody, error, status)
				.catch(() => null);
			if (aiResponse) {
				return res.status(status).json({
					error: error?.message || "AI request failed.",
					aiResponse,
				});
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

module.exports = router;

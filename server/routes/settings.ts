import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getOllamaMemory, isOllamaPullName, listOllamaModels, pullOllamaModel } from "../modules/ai/infrastructure/ollamaGateway.ts";
import storage from "../storage.ts";
import { createSettingsCommands } from "../modules/settings/application/settingsCommands.ts";
import { createSqliteSettingsRepository } from "../modules/settings/infrastructure/sqliteSettingsRepository.ts";
import { createStorageOverviewCommands } from "../modules/settings/application/storageOverviewCommands.ts";
import { createSqliteStorageOverviewRepository } from "../modules/settings/infrastructure/sqliteStorageOverviewRepository.ts";
import { createDatabaseUpdateCommands } from "../modules/settings/application/databaseUpdateCommands.ts";
import {
	createDatabaseFingerprintReader,
	createScriptDatabaseUpdateRunner,
} from "../modules/settings/infrastructure/scriptDatabaseUpdateRunner.ts";

const router = express.Router();
const settingsCommands = createSettingsCommands(
	createSqliteSettingsRepository(storage),
);
const storageOverviewCommands = createStorageOverviewCommands(
	createSqliteStorageOverviewRepository(storage),
);
const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const databaseUpdateCommands = createDatabaseUpdateCommands({
	runStep: createScriptDatabaseUpdateRunner({ rootDir }),
	readDatabaseFingerprint: createDatabaseFingerprintReader(rootDir),
});

router.get("/", async (_req, res, next) => {
	try {
		res.json(await settingsCommands.get());
	} catch (error) {
		next(error);
	}
});

router.patch("/", async (req, res, next) => {
	try {
		res.json(await settingsCommands.update({ patch: req.body }));
	} catch (error) {
		next(error);
	}
});

router.get("/ollama-models", async (_req, res) => {
	res.json(await listOllamaModels());
});

router.get("/ollama-memory", async (req, res, next) => {
	try {
		const catalog = await listOllamaModels();
		const model = catalog.models.find((item) => item.name === req.query.model);
		if (!model) {
			res.status(404).json({ error: "Ollama model unavailable." });
			return;
		}
		res.json(await getOllamaMemory(model.name));
	} catch (error) {
		next(error);
	}
});

router.post("/ollama-models", async (req, res) => {
	const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "");
	if (!local || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.get("origin") || "") ||
		req.get("sec-fetch-site") !== "same-origin") {
		res.status(403).json({ error: "Open PRM on localhost to download models." });
		return;
	}
	const model = req.body?.model;
	if (!isOllamaPullName(model)) {
		res.status(400).json({ error: "Enter a local Ollama model name and optional tag." });
		return;
	}
	const controller = new AbortController();
	res.on("close", () => controller.abort());
	res.type("application/x-ndjson");
	try {
		await pullOllamaModel(model, controller.signal, (progress) => {
			res.write(JSON.stringify(progress) + "\n");
		});
		res.end(JSON.stringify({ done: true }) + "\n");
	} catch (error) {
		if (!controller.signal.aborted) {
			res.end(JSON.stringify({
				error: error instanceof Error && error.message.startsWith("Ollama:")
					? error.message : "Ollama download failed. Check the model name and connection.",
			}) + "\n");
		}
	}
});

router.get("/storage", async (_req, res, next) => {
	try {
		res.json(await storageOverviewCommands.getOverview());
	} catch (error) {
		next(error);
	}
});

router.delete("/storage/ai-history", async (req, res, next) => {
	try {
		res.json(
			await storageOverviewCommands.clearAiHistory({
				scope: req.query?.scope ?? req.body?.scope,
				campaignSlug:
					req.query?.campaign ??
					req.body?.campaignSlug ??
					req.body?.campaign,
			}),
		);
	} catch (error) {
		next(error);
	}
});

router.get("/database/update/status", (_req, res) => {
	res.json(databaseUpdateCommands.getState());
});

router.post("/database/update", (_req, res) => {
	const result = databaseUpdateCommands.start();
	res.status(result.alreadyRunning ? 200 : 202).json(result);
});

router.get("/database/update/stream", (req, res) => {
	res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
	res.setHeader("Cache-Control", "no-cache, no-transform");
	res.setHeader("Connection", "keep-alive");
	res.setHeader("X-Accel-Buffering", "no");
	res.flushHeaders?.();

	const writeState = (snapshot: unknown) => {
		if (res.writableEnded) return;
		res.write(`event: state\ndata: ${JSON.stringify(snapshot)}\n\n`);
	};

	writeState(databaseUpdateCommands.getState());
	const unsubscribe = databaseUpdateCommands.subscribe(writeState);
	const keepaliveTimer = setInterval(() => {
		if (!res.writableEnded) {
			res.write(": keepalive\n\n");
		}
	}, 15000);

	const cleanup = () => {
		clearInterval(keepaliveTimer);
		unsubscribe();
	};
	res.on("close", cleanup);
	req.on("close", cleanup);
});

export default router;

import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
	runStep: createScriptDatabaseUpdateRunner({ rootDir }) as never,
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
				scope: (req.query?.scope ?? req.body?.scope) as never,
				campaignSlug: (req.query?.campaign ??
					req.body?.campaignSlug ??
					req.body?.campaign) as never,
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

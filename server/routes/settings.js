const express = require("express");
const path = require("path");
const storage = require("../storage.ts").default;
const {
	createSettingsCommands,
} = require("../modules/settings/application/settingsCommands.ts");
const {
	createSqliteSettingsRepository,
} = require("../modules/settings/infrastructure/sqliteSettingsRepository.ts");
const {
	createStorageOverviewCommands,
} = require("../modules/settings/application/storageOverviewCommands.ts");
const {
	createSqliteStorageOverviewRepository,
} = require("../modules/settings/infrastructure/sqliteStorageOverviewRepository.ts");
const {
	createDatabaseUpdateCommands,
} = require("../modules/settings/application/databaseUpdateCommands.ts");
const {
	createDatabaseFingerprintReader,
	createScriptDatabaseUpdateRunner,
} = require("../modules/settings/infrastructure/scriptDatabaseUpdateRunner.ts");

const router = express.Router();
const settingsCommands = createSettingsCommands(
	createSqliteSettingsRepository(storage),
);
const storageOverviewCommands = createStorageOverviewCommands(
	createSqliteStorageOverviewRepository(storage),
);
const rootDir = path.join(__dirname, "..", "..");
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

	const writeState = (snapshot) => {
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

module.exports = router;

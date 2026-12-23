import "./loadEnv.ts";
import { syncImageReader } from "./storage/archives.ts";
import { createRequire } from "node:module";
import { createBackupCommands } from "./modules/backups/application/backupCommands.ts";
import { createSqliteBackupRepository } from "./modules/backups/infrastructure/sqliteBackupRepository.ts";
import express, { type NextFunction, type Request, type Response } from "express";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { recoverPendingChatPlans } from "./aiResponseHistoryService.ts";
import { historyTrackingMiddleware } from "./modules/history/http/historyTrackingMiddleware.ts";
import { realtimeMiddleware, setupRealtime } from "./realtime.ts";
import aiRouter from "./routes/ai.ts";
import assetsRouter from "./routes/assets.ts";
import backupsRouter from "./routes/backups.ts";
import bestiaryRouter from "./routes/bestiary.ts";
import campaignsRouter from "./routes/campaigns.ts";
import historyRouter from "./routes/history.ts";
import imagesRouter from "./routes/images.ts";
import sessionsRouter from "./routes/sessions.ts";
import settingsRouter from "./routes/settings.ts";
import spellsRouter from "./routes/spells.ts";
import storage from "./storage.ts";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

interface HttpError extends Error {
	status?: number;
	code?: string;
	details?: unknown[];
}

const app = express();
const PORT = Number(process.env.PORT || 5000);
const DIST_DIR = path.join(currentDir, "..", "dist");

app.use(express.json({ limit: "64mb" }));
app.use(express.urlencoded({ extended: true }));
const drive = createRequire(import.meta.url)("./driveSync.js");
drive.configure(createBackupCommands(createSqliteBackupRepository(storage)), syncImageReader, storage);
app.get("/api/dnd-ready", (_req,res) => { res.json({engine:"sqlite-sync-4"}); });
app.use("/api/drive", drive.router);
app.use("/api", drive.waitForSync);
app.use(realtimeMiddleware);
// Acquire before history tracking so the before/after snapshots see the same image tree.
function guardArchiveMutation(_req: Request, res: Response, next: NextFunction): void {
	void storage.withArchiveLock(async () => {
		if (res.destroyed || res.writableEnded) return;
		await new Promise<void>((resolve) => {
			const release = () => {
				res.off("finish", release);
				res.off("close", release);
				resolve();
			};
			res.once("finish", release);
			res.once("close", release);
			next();
		});
	}).catch(next);
}

app.post([
	"/api/campaigns",
	"/api/campaigns/reorder",
	"/api/campaigns/:slug/images/*",
	"/api/images/move",
	"/api/images/delete",
	"/api/history/undo",
	"/api/history/redo",
], guardArchiveMutation);
app.patch(["/api/campaigns/:slug", "/api/campaigns/:slug/images/*"], guardArchiveMutation);
app.delete("/api/campaigns/:slug", guardArchiveMutation);
app.use(historyTrackingMiddleware);

app.get("/api/health", async (_req, res) => {
	res.json({ ok: true });
});

app.use(assetsRouter);
app.use("/api", historyRouter);
app.use("/api", backupsRouter);
app.use("/api/settings", settingsRouter);
app.use("/api", imagesRouter);
app.use("/api/campaigns", campaignsRouter);
app.use(
	"/api/campaigns/:slug/sessions",
	(req: Request, _res: Response, next: NextFunction) => {
		req.campaignSlug = req.params.slug as string;
		next();
	},
	sessionsRouter,
);
app.use("/api/bestiary", bestiaryRouter);
app.use("/api/spells", spellsRouter);
app.use("/api/ai", aiRouter);

app.use(express.static(DIST_DIR));

app.get("*", async (req, res, next) => {
	if (req.path.startsWith("/api/")) return next();

	try {
		await fs.access(path.join(DIST_DIR, "index.html"));
		res.sendFile(path.join(DIST_DIR, "index.html"));
	} catch {
		next();
	}
});

app.use((err: HttpError, _req: Request, res: Response, _next: NextFunction) => {
	let status = err.status || 500;
	let message = err.message || "Internal server error.";
	if (err.code === "ENOENT") {
		status = 404;
		message = "Resource not found (file or folder is missing).";
	} else if (err.code === "EACCES") {
		status = 403;
		message = "Access denied. Check permissions for the data folder.";
	}
	const payload: {
		error: string;
		status: number;
		code?: string;
		details?: unknown[];
	} = {
		error: message,
		status,
		code: err.code,
	};
	if (Array.isArray(err.details) && err.details.length > 0) {
		payload.details = err.details;
	}
	res.status(status).json(payload);
});

storage
	.initializeStorage()
	.then(() => storage.ensureDir(storage.IMAGES_DIR))
	.then(() =>
		recoverPendingChatPlans((error) => console.error(error.message)),
	)
	.then(() => {
		const server = http.createServer(app);
		setupRealtime(server, drive);
		server.listen(PORT, "0.0.0.0", () => {
			if (PORT === 5000) void drive.start("startup");
			const networkInterfaces = os.networkInterfaces();
			let localIp = "localhost";

			for (const name of Object.keys(networkInterfaces)) {
				for (const iface of networkInterfaces[name] || []) {
					if (iface.family === "IPv4" && !iface.internal) {
						localIp = iface.address;
						break;
					}
				}
			}
			console.log(
				`Server running on http://localhost:${PORT} and http://${localIp}:${PORT}`,
			);
		});
	})
	.catch((error: unknown) => {
		console.error("Failed to initialize storage:", error);
		process.exit(1);
	});

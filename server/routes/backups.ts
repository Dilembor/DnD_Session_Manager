import { libraryGate } from "../modules/backups/libraryGate.ts";
import { backupCommands, backupLibrary, reviewBackup } from "../modules/backups/runtime.ts";
import express, { type Request, type Response, type Router } from "express";
import multer from "multer";
import storage from "../storage.ts";
import { historyService } from "../modules/history/runtime.ts";
import {
	normalizeImportStrategy,
	parseArchivePayload,
	parseList,
} from "../modules/backups/application/backupCommands.ts";
import {
	validateCampaignArchiveEnvelope,
	validateCampaignBundleCollection,
	validatePartialArchiveBundle,
} from "../modules/backups/http/archiveRequestSchemas.ts";
import {
	assertValidRequest,
	createRequestValidationError,
	validateBody,
	validationIssue,
} from "../http/requestValidation.ts";

const archiveUpload = multer({
	storage: multer.memoryStorage(),
	limits: { fileSize: 200 * 1024 * 1024 },
});

interface BackupsRouterOptions {
	historyService?: typeof historyService;
}

function createBackupsRouter({
	historyService: activeHistoryService = historyService,
}: BackupsRouterOptions = {}): Router {
	const router = express.Router();

	function asciiFallbackFilename(filename: string): string {
		return (
			String(filename || "download")
				.normalize("NFKD")
				.replace(/[\u0300-\u036f]/g, "")
				.replace(/[^\x20-\x7E]/g, "-")
				.replace(/[\\"]/g, "-")
				.replace(/\s+/g, " ")
				.replace(/-+/g, "-")
				.trim() || "download"
		);
	}

	function attachmentDisposition(filename: string): string {
		const encoded = encodeURIComponent(String(filename || "download")).replace(
			/['()*]/g,
			(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
		);
		return `attachment; filename="${asciiFallbackFilename(filename)}"; filename*=UTF-8''${encoded}`;
	}

	function sendDownload(
		res: Response,
		download: { contentType: string; filename: string; buffer: Buffer },
	): void {
		res.setHeader("Content-Type", download.contentType);
		res.setHeader("Content-Disposition", attachmentDisposition(download.filename));
		res.send(download.buffer);
	}

	function readUploadedArchivePayload(req: Request): Record<string, unknown> {
		if (!req.file?.buffer) {
			throw createRequestValidationError(
				[validationIssue("archive", "Archive file was not provided.", "required")],
				"Invalid archive file.",
			);
		}

		try {
			return parseArchivePayload(req.file.buffer) as Record<string, unknown>;
		} catch {
			throw createRequestValidationError(
				[
					validationIssue(
						"archive",
						"Archive must contain valid JSON or gzip-compressed JSON.",
						"invalid_archive",
					),
				],
				"Invalid archive file.",
			);
		}
	}

	function campaignBundlesFromImportPayload(payload: unknown): Record<string, unknown>[] {
		if (Array.isArray(payload)) {
			return payload as Record<string, unknown>[];
		}
		const record = payload as Record<string, unknown> | null | undefined;
		if (Array.isArray(record?.campaigns)) {
			return record.campaigns as Record<string, unknown>[];
		}
		const bundle = record?.bundle as Record<string, unknown> | undefined;
		return record?.meta || bundle?.meta ? [record as Record<string, unknown>] : [];
	}

	async function findReplacedCampaignSlugs(payload: unknown, strategy: string): Promise<string[]> {
		if (strategy === "wipe_and_replace") {
			return storage.listExportableCampaignSlugs();
		}
		if (strategy !== "replace_by_id") return [];

		const slugs: string[] = [];
		for (const entry of campaignBundlesFromImportPayload(payload)) {
			const bundle = (entry?.bundle || entry) as Record<string, unknown>;
			const meta = bundle?.meta as Record<string, unknown> | undefined;
			const campaignId = meta?.id;
			if (campaignId == null) continue;
			const slug = await storage.findCampaignSlugById(campaignId as string | number);
			if (slug) slugs.push(slug);
		}
		return [...new Set(slugs)];
	}

	async function clearHistoryForSlugs(affectedCampaigns: string[]): Promise<void> {
		await activeHistoryService.clearApplicationHistory();
		for (const slug of affectedCampaigns) {
			await activeHistoryService.clearCampaignHistory(slug);
		}
	}

	router.use("/backup-library", (req, res, next) => {
		res.set("Cache-Control", "no-store");
		if (
			!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "") ||
			req.get("X-PRM-Backup") !== "1" ||
			!["localhost", "127.0.0.1", "[::1]"].includes(req.hostname)
		)
			return res.sendStatus(403);
		next();
	});
	router.post("/backup-library/:action", archiveUpload.single("archive"), async (req, res, next) => {
		try {
			const { action } = req.params;
			res.locals.readOnly = action !== "restore";
			const { id, remote, token } = req.body ?? {};
			const cloud = remote === true;
			if (action === "cloud") {
				res.json(await backupLibrary.cloud());
				return;
			}
			if (action === "configure") {
				await backupLibrary.configure(req.body);
				await backupLibrary.tick();
			} else if (action === "create") {
				await backupLibrary.create();
			} else if (action === "remove") {
				await backupLibrary.remove(id, cloud);
			} else if (action === "download") {
				const file = await backupLibrary.read(id, cloud);
				sendDownload(res, { buffer: file.bytes, filename: file.name, contentType: "application/gzip" });
				return;
			} else if (action === "preview" || action === "restore") {
				const bytes = req.file?.buffer ?? (await backupLibrary.read(id, cloud)).bytes;
				const payload = assertValidRequest<Record<string, unknown>>(
					parseArchivePayload(bytes),
					validateCampaignArchiveEnvelope,
					"archive",
				);
				const review = async () => {
					const result = await reviewBackup(
						bytes,
						payload,
						action === "preview" ? undefined : (token ?? null),
					);
					if ("affected" in result) await clearHistoryForSlugs(result.affected);
					return result;
				};
				const result = action === "restore" ? await libraryGate.exclusive(review) : await review();
				if (!("affected" in result)) {
					res.json(result);
					return;
				}
				res.json({ ok: true });
				return;
			} else if (action !== "status") {
				res.sendStatus(404);
				return;
			}
			res.json(await backupLibrary.status());
		} catch (error) {
			next(error);
		}
	});
	router.get("/export-all", async (_req, res, next) => {
		try {
			res.json(await backupCommands.exportAll());
		} catch (error) {
			next(error);
		}
	});

	router.get("/export-all/archive", async (_req, res, next) => {
		try {
			sendDownload(res, await backupCommands.exportAllArchive());
		} catch (error) {
			next(error);
		}
	});

	router.get("/campaigns/:slug/export/archive", async (req, res, next) => {
		try {
			sendDownload(
				res,
				await backupCommands.exportCampaignArchive({
					slug: req.params.slug,
				}),
			);
		} catch (error) {
			next(error);
		}
	});

	router.get("/campaigns/:slug/export/partial-archive", async (req, res, next) => {
		try {
			sendDownload(
				res,
				await backupCommands.exportPartialArchive({
					slug: req.params.slug,
					sections: req.query.sections,
				}),
			);
		} catch (error) {
			next(error);
		}
	});

	router.post(
		"/campaigns/:slug/import/partial-archive",
		archiveUpload.single("archive"),
		async (req, res, next) => {
			try {
				const parsed = readUploadedArchivePayload(req);
				const archiveBundle = Array.isArray(parsed?.campaigns)
					? (parsed.campaigns[0] as Record<string, unknown>)
					: parsed;
				const selectedSections = parseList(req.body?.sections);
				const validatedArchive = assertValidRequest<Record<string, unknown>>(
					selectedSections.length > 0
						? {
								...archiveBundle,
								sections: selectedSections,
							}
						: archiveBundle,
					validatePartialArchiveBundle,
					"archive",
				);
				const result = await backupCommands.importPartialArchive({
					slug: req.params.slug as string,
					payload: validatedArchive,
				});
				await clearHistoryForSlugs([req.params.slug as string]);
				res.status(201).json(result);
			} catch (error) {
				next(error);
			}
		},
	);

	router.post("/import-all", validateBody(validateCampaignBundleCollection), async (req, res, next) => {
		try {
			const strategy = normalizeImportStrategy(req.query.strategy);
			const result = await libraryGate.exclusive(async () => {
				const affectedCampaigns = await findReplacedCampaignSlugs(req.validatedBody, strategy);
				if (strategy === "wipe_and_replace") await backupLibrary.safety();
				const result = await backupCommands.importAll({
					payload: req.validatedBody,
					strategy,
				});
				await clearHistoryForSlugs(affectedCampaigns);
				return result;
			});
			res.status(201).json(result);
		} catch (error) {
			next(error);
		}
	});

	router.post("/import-archive", archiveUpload.single("archive"), async (req, res, next) => {
		try {
			const payload = assertValidRequest<Record<string, unknown>>(
				readUploadedArchivePayload(req),
				validateCampaignArchiveEnvelope,
				"archive",
			);
			const mode = req.query.mode === "campaign" ? "campaign" : "all";
			const strategy = mode === "all" ? normalizeImportStrategy(req.query.strategy) : "append";
			const result = await libraryGate.exclusive(async () => {
				const affectedCampaigns = await findReplacedCampaignSlugs(payload, strategy);
				if (strategy === "wipe_and_replace") await backupLibrary.safety();
				const result = await backupCommands.importArchive({
					payload,
					mode,
					strategy,
				});
				await clearHistoryForSlugs(affectedCampaigns);
				return result;
			});
			res.status(201).json(result);
		} catch (error) {
			next(error);
		}
	});

	return router;
}

const defaultRouter = createBackupsRouter();

export { createBackupsRouter };
export default defaultRouter;

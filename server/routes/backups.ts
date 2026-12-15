import express, { type Request, type Response, type Router } from "express";
import multer from "multer";
import storage from "../storage.ts";
import { historyService } from "../modules/history/runtime.ts";
import {
	createBackupCommands,
	normalizeImportStrategy,
	parseArchivePayload,
	parseList,
} from "../modules/backups/application/backupCommands.ts";
import { createSqliteBackupRepository } from "../modules/backups/infrastructure/sqliteBackupRepository.ts";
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

const backupCommands = createBackupCommands(
	createSqliteBackupRepository(storage),
);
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
		const encoded = encodeURIComponent(
			String(filename || "download"),
		).replace(
			/['()*]/g,
			(character) =>
				`%${character.charCodeAt(0).toString(16).toUpperCase()}`,
		);
		return `attachment; filename="${asciiFallbackFilename(filename)}"; filename*=UTF-8''${encoded}`;
	}

	function sendDownload(
		res: Response,
		download: { contentType: string; filename: string; buffer: Buffer },
	): void {
		res.setHeader("Content-Type", download.contentType);
		res.setHeader(
			"Content-Disposition",
			attachmentDisposition(download.filename),
		);
		res.send(download.buffer);
	}

	function readUploadedArchivePayload(req: Request): Record<string, unknown> {
		if (!req.file?.buffer) {
			throw createRequestValidationError(
				[
					validationIssue(
						"archive",
						"Archive file was not provided.",
						"required",
					),
				],
				"Invalid archive file.",
			);
		}

		try {
			return parseArchivePayload(req.file.buffer) as Record<
				string,
				unknown
			>;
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

	function campaignBundlesFromImportPayload(
		payload: unknown,
	): Record<string, unknown>[] {
		if (Array.isArray(payload)) {
			return payload as Record<string, unknown>[];
		}
		const record = payload as Record<string, unknown> | null | undefined;
		if (Array.isArray(record?.campaigns)) {
			return record.campaigns as Record<string, unknown>[];
		}
		const bundle = record?.bundle as Record<string, unknown> | undefined;
		return record?.meta || bundle?.meta
			? [record as Record<string, unknown>]
			: [];
	}

	async function findReplacedCampaignSlugs(
		payload: unknown,
		strategy: string,
	): Promise<string[]> {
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
			const slug = await storage.findCampaignSlugById(
				campaignId as string | number,
			);
			if (slug) slugs.push(slug);
		}
		return [...new Set(slugs)];
	}

	async function resetImportedChangeHistory(
		payload: unknown,
		strategy: string,
	): Promise<void> {
		const affectedCampaigns = await findReplacedCampaignSlugs(
			payload,
			strategy,
		);
		await activeHistoryService.clearApplicationHistory();
		for (const slug of affectedCampaigns) {
			await activeHistoryService.clearCampaignHistory(slug);
		}
	}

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

	router.get(
		"/campaigns/:slug/export/partial-archive",
		async (req, res, next) => {
			try {
				sendDownload(
					res,
					await backupCommands.exportPartialArchive({
						slug: req.params.slug,
						sections: req.query.sections as never,
					}),
				);
			} catch (error) {
				next(error);
			}
		},
	);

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
				const validatedArchive = assertValidRequest(
					selectedSections.length > 0
						? {
								...archiveBundle,
								sections: selectedSections,
							}
						: archiveBundle,
					validatePartialArchiveBundle as never,
					"archive",
				);
				await activeHistoryService.clearApplicationHistory();
				await activeHistoryService.clearCampaignHistory(
					req.params.slug as string,
				);
				const result = await backupCommands.importPartialArchive({
					slug: req.params.slug as string,
					payload: validatedArchive as never,
				});
				res.status(201).json(result);
			} catch (error) {
				next(error);
			}
		},
	);

	router.post(
		"/import-all",
		validateBody(validateCampaignBundleCollection),
		async (req, res, next) => {
			try {
				const strategy = normalizeImportStrategy(
					req.query.strategy as never,
				);
				await resetImportedChangeHistory(req.validatedBody, strategy);
				const result = await backupCommands.importAll({
					payload: req.validatedBody as never,
					strategy,
				});
				res.status(201).json(result);
			} catch (error) {
				next(error);
			}
		},
	);

	router.post(
		"/import-archive",
		archiveUpload.single("archive"),
		async (req, res, next) => {
			try {
				const payload = assertValidRequest(
					readUploadedArchivePayload(req),
					validateCampaignArchiveEnvelope as never,
					"archive",
				);
				const mode = req.query.mode === "campaign" ? "campaign" : "all";
				const strategy =
					mode === "all"
						? normalizeImportStrategy(req.query.strategy as never)
						: "append";
				await resetImportedChangeHistory(payload, strategy);
				const result = await backupCommands.importArchive({
					payload: payload as never,
					mode,
					strategy,
				});
				res.status(201).json(result);
			} catch (error) {
				next(error);
			}
		},
	);

	return router;
}

const defaultRouter = createBackupsRouter();

export { createBackupsRouter };
export default defaultRouter;

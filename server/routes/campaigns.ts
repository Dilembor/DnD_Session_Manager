import express, { type NextFunction, type Request, type Response } from "express";
import storage from "../storage.ts";
import { historyService } from "../modules/history/runtime.ts";
import {
	CAMPAIGN_ENTITY_TYPES,
	createCampaignEntityCommands,
} from "../modules/campaign/application/campaignEntityCommands.ts";
import { createSqliteCampaignEntityRepository } from "../modules/campaign/infrastructure/sqliteCampaignEntityRepository.ts";
import { createCampaignCommands } from "../modules/campaign/application/campaignCommands.ts";
import { createSqliteCampaignRepository } from "../modules/campaign/infrastructure/sqliteCampaignRepository.ts";
import { createTransferCampaignEntity } from "../modules/campaign/application/transferCampaignEntity.ts";
import { createSqliteEntityTransferRepository } from "../modules/campaign/infrastructure/sqliteEntityTransferRepository.ts";
import {
	validateCampaignCreate,
	validateCampaignPatch,
	validateEntityMove,
	validateReorderRequest,
} from "../modules/campaign/http/campaignRequestSchemas.ts";
import { validateBody } from "../http/requestValidation.ts";
import { validateHistoryRestoreRequest } from "../modules/history/http/historyRequestSchemas.ts";

const router = express.Router();
const campaignEntityRepository = createSqliteCampaignEntityRepository(storage);
const campaignEntityCommands = createCampaignEntityCommands(
	campaignEntityRepository,
);
const campaignCommands = createCampaignCommands(
	createSqliteCampaignRepository(storage),
);
const transferCampaignEntity = createTransferCampaignEntity(
	createSqliteEntityTransferRepository(storage),
);
const validateEntityMoveBody = validateBody(validateEntityMove);

router.post("/:slug/entities/:type/transfer", async (req, res, next) => {
	try {
		res.json(
			await transferCampaignEntity({
				campaignSlug: req.params.slug,
				type: req.params.type,
				source: req.body?.source,
				target: req.body?.target,
			}),
		);
	} catch (error) {
		next(error);
	}
});

function validateEntityMoveRequest(
	req: Request,
	_res: Response,
	next: NextFunction,
): void {
	if (
		(CAMPAIGN_ENTITY_TYPES as readonly string[]).includes(
			req.params.type as string,
		)
	) {
		validateEntityMoveBody(req, _res, next);
		return;
	}
	const error = new Error("Unknown entity type.") as Error & {
		status?: number;
	};
	error.status = 400;
	next(error);
}

router.get("/", async (_req, res, next) => {
	try {
		res.json(await campaignCommands.list());
	} catch (error) {
		next(error);
	}
});

router.get("/:slug/history/journal", async (req, res, next) => {
	try {
		const id = typeof req.query.entry === "string" ? req.query.entry : undefined;
		res.json(await historyService.getCampaignJournal(req.params.slug, id));
	} catch (error) {
		next(error);
	}
});

router.get("/:slug/history", async (req, res, next) => {
	try {
		res.json(await historyService.getCampaignStatus(req.params.slug));
	} catch (error) {
		next(error);
	}
});

router.post(
	"/:slug/history/undo",
	validateBody(validateHistoryRestoreRequest),
	async (req, res, next) => {
		try {
			const body = req.validatedBody as { expectedRevision?: number };
			res.json(
				await historyService.applyCampaignHistory(
					req.params.slug as string,
					"undo",
					body.expectedRevision,
				),
			);
		} catch (error) {
			next(error);
		}
	},
);

router.post(
	"/:slug/history/redo",
	validateBody(validateHistoryRestoreRequest),
	async (req, res, next) => {
		try {
			const body = req.validatedBody as { expectedRevision?: number };
			res.json(
				await historyService.applyCampaignHistory(
					req.params.slug as string,
					"redo",
					body.expectedRevision,
				),
			);
		} catch (error) {
			next(error);
		}
	},
);

router.delete("/:slug/history", async (req, res, next) => {
	try {
		await historyService.clearCampaignHistory(req.params.slug);
		res.json({
			cleared: true,
			campaignSlug: req.params.slug,
			history: await historyService.getCampaignStatus(req.params.slug),
		});
	} catch (error) {
		next(error);
	}
});

router.post(
	"/",
	validateBody(validateCampaignCreate),
	async (req, res, next) => {
		try {
			res.status(201).json(
				await campaignCommands.create({
					payload: req.validatedBody as Record<string, unknown>,
				}),
			);
		} catch (error) {
			next(error);
		}
	},
);

router.patch(
	"/:slug",
	validateBody(validateCampaignPatch),
	async (req, res, next) => {
		try {
			res.json(
				await campaignCommands.update({
					slug: req.params.slug as string,
					patch: req.validatedBody as Record<string, unknown>,
				}),
			);
		} catch (error) {
			next(error);
		}
	},
);

router.delete("/:slug", async (req, res, next) => {
	try {
		await campaignCommands.remove({
			slug: req.params.slug,
			moveImagesToGeneral: Boolean(req.body?.moveImagesToGeneral),
		});
		res.status(204).send();
	} catch (error) {
		next(error);
	}
});

router.get("/:slug/has-images", async (req, res, next) => {
	try {
		res.json(
			await campaignCommands.getImageStatus({ slug: req.params.slug }),
		);
	} catch (error) {
		next(error);
	}
});

router.get("/:slug/export", async (req, res, next) => {
	try {
		res.json(
			await storage.withArchiveLock(() =>
				campaignCommands.export({ slug: req.params.slug }),
			),
		);
	} catch (error) {
		next(error);
	}
});

router.get("/:slug/entities/:type", async (req, res, next) => {
	try {
		res.json(
			await campaignEntityCommands.list({
				campaignSlug: req.params.slug,
				type: req.params.type,
			}),
		);
	} catch (error) {
		next(error);
	}
});

router.post("/:slug/entities/:type", async (req, res, next) => {
	try {
		res.status(201).json(
			await campaignEntityCommands.create({
				campaignSlug: req.params.slug,
				type: req.params.type,
				payload: req.body,
			}),
		);
	} catch (error) {
		next(error);
	}
});

router.put("/:slug/entities/:type", async (req, res, next) => {
	try {
		const { slug: campaignSlug, type } = req.params;
		res.json(
			await campaignEntityCommands.replaceAll({
				campaignSlug: campaignSlug as string,
				type: type as string,
				entities: req.body?.entities,
			}),
		);
	} catch (error) {
		next(error);
	}
});

router.patch("/:slug/entities/:type/:entitySlug", async (req, res, next) => {
	try {
		res.json(
			await campaignEntityCommands.update({
				campaignSlug: req.params.slug,
				type: req.params.type,
				entitySlug: req.params.entitySlug,
				payload: req.body,
			}),
		);
	} catch (error) {
		next(error);
	}
});

router.delete("/:slug/entities/:type/:entitySlug", async (req, res, next) => {
	try {
		await campaignEntityCommands.delete({
			campaignSlug: req.params.slug,
			type: req.params.type,
			entitySlug: req.params.entitySlug,
		});
		res.status(204).send();
	} catch (error) {
		next(error);
	}
});

router.post(
	"/:slug/entities/:type/:entitySlug/move",
	validateEntityMoveRequest,
	async (req, res, next) => {
		try {
			const { slug: campaignSlug, type, entitySlug } = req.params;
			const { targetType } = req.validatedBody as { targetType: string };
			res.json(
				await campaignEntityCommands.moveBetweenCharacterTypes({
					campaignSlug: campaignSlug as string,
					type: type as string,
					entitySlug: entitySlug as string,
					targetType,
				}),
			);
		} catch (error) {
			next(error);
		}
	},
);

router.post(
	"/reorder",
	validateBody(validateReorderRequest),
	async (req, res, next) => {
		try {
			const body = req.validatedBody as { orders: Record<string, number> };
			res.json(
				await campaignCommands.reorder({
					orders: body.orders,
				}),
			);
		} catch (error) {
			next(error);
		}
	},
);

export default router;

import express from "express";
import storage from "../storage.ts";
import { createCampaignEntityScopeCommands } from "../modules/campaign/application/campaignEntityScopeCommands.ts";
import { createSqliteCampaignEntityScopeRepository } from "../modules/campaign/infrastructure/sqliteCampaignEntityScopeRepository.ts";
import { createSceneEncounterCommand } from "../modules/session/application/createSceneEncounter.ts";
import { createUpdateEncounterCommand } from "../modules/session/application/updateEncounter.ts";
import { createAddEncounterMonsterCommand } from "../modules/session/application/addEncounterMonster.ts";
import { createSessionCommands } from "../modules/session/application/sessionCommands.ts";
import { createSqliteSessionRepository } from "../modules/session/infrastructure/sqliteSessionRepository.ts";
import {
	validateSessionMutation,
	validateSessionReorder,
} from "../modules/session/http/sessionRequestSchemas.ts";
import { validateBody } from "../http/requestValidation.ts";

const router = express.Router();
const entityScopeCommands = createCampaignEntityScopeCommands(
	createSqliteCampaignEntityScopeRepository(storage),
);
const sessionRepository = createSqliteSessionRepository(storage);
const createSceneEncounter = createSceneEncounterCommand(sessionRepository, (slug) => storage.listEntities(slug, "characters"));
const updateEncounter = createUpdateEncounterCommand(sessionRepository);
const addEncounterMonster = createAddEncounterMonsterCommand(sessionRepository);
const sessionCommands = createSessionCommands(sessionRepository);

router.get("/", async (req, res, next) => {
	try {
		res.json(
			await sessionCommands.list({ campaignSlug: req.campaignSlug! }),
		);
	} catch (error) {
		next(error);
	}
});

router.post(
	"/",
	validateBody(validateSessionMutation),
	async (req, res, next) => {
		try {
			res.status(201).json(
				await sessionCommands.create({
					campaignSlug: req.campaignSlug!,
					payload: req.validatedBody as Record<string, unknown>,
				}),
			);
		} catch (error) {
			next(error);
		}
	},
);

router.post(
	"/:fileName/entities/:type/:entityId/move-scope",
	async (req, res, next) => {
		try {
			const result = await entityScopeCommands.move({
				campaignSlug: req.campaignSlug!,
				fileName: req.params.fileName,
				type: req.params.type,
				entityId: req.params.entityId,
				entitySlug: req.body?.entitySlug,
				targetScope: req.body?.targetScope,
			});
			res.json(result);
		} catch (error) {
			next(error);
		}
	},
);

router.post(
	"/:fileName/scenes/:sceneId/encounters",
	async (req, res, next) => {
		try {
			const result = await createSceneEncounter({
				campaignSlug: req.campaignSlug!,
				fileName: req.params.fileName,
				sceneId: req.params.sceneId,
				name: req.body?.name,
			});
			res.status(result.created ? 201 : 200).json(result);
		} catch (error) {
			next(error);
		}
	},
);

router.patch("/:fileName/notes/:noteId", async (req, res, next) => {
	try {
		res.json(await sessionCommands.updateNote({
			campaignSlug: req.campaignSlug!,
			fileName: req.params.fileName,
			noteId: req.params.noteId,
			sceneId: req.body?.sceneId == null ? undefined : String(req.body.sceneId),
			expected: req.body?.expected,
			updates: req.body?.updates,
		}));
	} catch (error) {
		next(error);
	}
});

router.patch("/:fileName/encounters/:encounterId", async (req, res, next) => {
	try {
		res.json(
			await updateEncounter({
				campaignSlug: req.campaignSlug!,
				fileName: req.params.fileName,
				encounterId: req.params.encounterId,
				patch: req.body,
			}),
		);
	} catch (error) {
		next(error);
	}
});

router.post(
	"/:fileName/encounters/:encounterId/monsters",
	async (req, res, next) => {
		try {
			res.status(201).json(
				await addEncounterMonster({
					campaignSlug: req.campaignSlug!,
					fileName: req.params.fileName,
					encounterId: req.params.encounterId,
					monster: req.body?.monster,
				}),
			);
		} catch (error) {
			next(error);
		}
	},
);

router.get("/:fileName", async (req, res, next) => {
	try {
		res.json(
			await sessionCommands.get({
				campaignSlug: req.campaignSlug!,
				fileName: req.params.fileName,
			}),
		);
	} catch (error) {
		next(error);
	}
});

router.patch(
	"/:fileName",
	validateBody(validateSessionMutation),
	async (req, res, next) => {
		try {
			res.json(
				await sessionCommands.update({
					campaignSlug: req.campaignSlug!,
					fileName: req.params.fileName,
					patch: req.validatedBody as Record<string, unknown>,
				}),
			);
		} catch (error) {
			next(error);
		}
	},
);

router.delete("/:fileName", async (req, res, next) => {
	try {
		await sessionCommands.remove({
			campaignSlug: req.campaignSlug!,
			fileName: req.params.fileName,
		});
		res.status(204).send();
	} catch (error) {
		next(error);
	}
});

router.post(
	"/reorder",
	validateBody(validateSessionReorder),
	async (req, res, next) => {
		try {
			const body = req.validatedBody as { orders: Record<string, number> };
			res.json(
				await sessionCommands.reorder({
					campaignSlug: req.campaignSlug!,
					orders: body.orders,
				}),
			);
		} catch (error) {
			next(error);
		}
	},
);

export default router;

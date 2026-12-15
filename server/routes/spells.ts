import express from "express";
import storage from "../storage.ts";
import { createReferenceCommands } from "../modules/reference/application/referenceCommands.ts";
import { createReferenceRepository } from "../modules/reference/infrastructure/referenceRepository.ts";

const router = express.Router();
const referenceCommands = createReferenceCommands(
	createReferenceRepository(storage),
);

router.get("/search", async (req, res, next) => {
	try {
		res.json(
			await referenceCommands.searchSpells(
				req.query as Record<string, unknown>,
			),
		);
	} catch (error) {
		next(error);
	}
});

router.get("/sources", async (_req, res, next) => {
	try {
		res.json(await referenceCommands.listSpellSources());
	} catch (error) {
		next(error);
	}
});

router.get("/conditions", async (_req, res, next) => {
	try {
		res.json(await referenceCommands.listConditions());
	} catch (error) {
		next(error);
	}
});

router.get("/diseases", async (_req, res, next) => {
	try {
		res.json(await referenceCommands.listDiseases());
	} catch (error) {
		next(error);
	}
});

router.get("/variantrules", async (_req, res, next) => {
	try {
		res.json(await referenceCommands.listVariantRules());
	} catch (error) {
		next(error);
	}
});

router.get("/skills", async (_req, res, next) => {
	try {
		res.json(await referenceCommands.listSkills());
	} catch (error) {
		next(error);
	}
});

router.get("/senses", async (_req, res, next) => {
	try {
		res.json(await referenceCommands.listSenses());
	} catch (error) {
		next(error);
	}
});

router.get("/parser-actions", async (_req, res, next) => {
	try {
		res.json(await referenceCommands.listParserActions());
	} catch (error) {
		next(error);
	}
});

router.get("/:source", async (req, res, next) => {
	try {
		res.json(
			await referenceCommands.getSpellSource({ source: req.params.source }),
		);
	} catch (error) {
		next(error);
	}
});

export default router;

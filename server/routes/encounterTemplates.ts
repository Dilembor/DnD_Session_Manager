import express from "express";
import storage from "../storage.ts";
import { createEncounterTemplateCommands } from "../modules/encounter-templates/application/encounterTemplateCommands.ts";

const router = express.Router();
const commands = createEncounterTemplateCommands(storage);

router.get("/", async (_req, res, next) => {
	try {
		res.json(await commands.list());
	} catch (error) {
		next(error);
	}
});

router.post("/", async (req, res, next) => {
	try {
		res.status(201).json(await commands.create(req.body));
	} catch (error) {
		next(error);
	}
});

router.post("/reorder", async (req, res, next) => {
	try {
		res.json(await commands.reorder(req.body?.orders));
	} catch (error) {
		next(error);
	}
});

router.get("/:id", async (req, res, next) => {
	try {
		res.json(await commands.get(req.params.id));
	} catch (error) {
		next(error);
	}
});

router.patch("/:id", async (req, res, next) => {
	try {
		res.json(await commands.update(req.params.id, req.body));
	} catch (error) {
		next(error);
	}
});

router.post("/:id/duplicate", async (req, res, next) => {
	try {
		res.status(201).json(await commands.duplicate(req.params.id, req.body?.name));
	} catch (error) {
		next(error);
	}
});

router.delete("/:id", async (req, res, next) => {
	try {
		await commands.remove(req.params.id);
		res.status(204).send();
	} catch (error) {
		next(error);
	}
});

export default router;

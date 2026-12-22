import express, { type Response } from "express";
import storage from "../storage.ts";
import {
	CUSTOM_SOURCE,
	buildReplacementCustomMonster,
	createBestiaryCommands,
	normalizeSource,
} from "../modules/bestiary/application/bestiaryCommands.ts";
import { createSqliteBestiaryRepository } from "../modules/bestiary/infrastructure/sqliteBestiaryRepository.ts";

const router = express.Router();
const bestiaryCommands = createBestiaryCommands(
	createSqliteBestiaryRepository(storage),
);

function disableResponseCache(res: Response): void {
	res.set(
		"Cache-Control",
		"no-store, no-cache, must-revalidate, proxy-revalidate",
	);
	res.set("Pragma", "no-cache");
	res.set("Expires", "0");
	res.set("Surrogate-Control", "no-store");
}

router.get("/search", async (req, res, next) => {
	try {
		res.json(
			await bestiaryCommands.search(req.query as Record<string, unknown>),
		);
	} catch (error) {
		next(error);
	}
});

router.post("/resolve-references", async (req, res, next) => {
	res.locals.readOnly = true;
	try {
		res.json(await bestiaryCommands.resolveReferences(req.body || {}));
	} catch (error) {
		next(error);
	}
});

router.get("/favorites", async (_req, res, next) => {
	try {
		res.json(await bestiaryCommands.listFavorites());
	} catch (error) {
		next(error);
	}
});

router.post("/favorites/toggle", async (req, res, next) => {
	try {
		res.json(await bestiaryCommands.toggleFavorite(req.body || {}));
	} catch (error) {
		next(error);
	}
});

router.patch("/custom/:name", async (req, res, next) => {
	try {
		disableResponseCache(res);
		res.json(
			await bestiaryCommands.updateCustom({
				identifier: req.params.name,
				payload: req.body,
			}),
		);
	} catch (error) {
		next(error);
	}
});

router.post("/custom", async (req, res, next) => {
	try {
		disableResponseCache(res);
		res.status(201).json(await bestiaryCommands.createCustom(req.body?.monster));
	} catch (error) {
		next(error);
	}
});

router.put("/custom", async (req, res, next) => {
	try {
		disableResponseCache(res);
		const monsters: unknown = req.body?.monsters;
		if (!Array.isArray(req.body?.expected) || !Array.isArray(monsters) || monsters.some((entry) =>
			!entry || typeof entry.name !== "string" || !entry.name.trim()
		)) {
			res.status(400).json({ error: "Expected an array of named monsters." });
			return;
		}
		res.json(
			await bestiaryCommands.replaceCustom({ monsters, expected: req.body.expected }),
		);
	} catch (error) {
		next(error);
	}
});

router.delete("/custom/:name", async (req, res, next) => {
	try {
		disableResponseCache(res);
		res.json(
			await bestiaryCommands.deleteCustom({ identifier: req.params.name }),
		);
	} catch (error) {
		next(error);
	}
});

router.get("/sources", async (_req, res, next) => {
	try {
		res.json(await bestiaryCommands.listSources());
	} catch (error) {
		next(error);
	}
});

router.get("/legendarygroups", async (_req, res, next) => {
	try {
		res.json(await bestiaryCommands.listLegendaryGroups());
	} catch (error) {
		next(error);
	}
});

router.get("/:source", async (req, res, next) => {
	try {
		if (normalizeSource(req.params.source) === CUSTOM_SOURCE) {
			disableResponseCache(res);
		}
		res.json(await bestiaryCommands.getSource({ source: req.params.source }));
	} catch (error) {
		next(error);
	}
});

Object.defineProperty(router, "__test", {
	value: {
		buildReplacementCustomMonster,
	},
});

export default router;

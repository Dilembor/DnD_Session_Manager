import express from "express";
import { historyService } from "../modules/history/runtime.ts";
import { validateBody } from "../http/requestValidation.ts";
import { validateHistoryRestoreRequest } from "../modules/history/http/historyRequestSchemas.ts";

const router = express.Router();

router.get("/history/journal", async (req, res, next) => {
	try {
		const id = typeof req.query.entry === "string" ? req.query.entry : undefined;
		res.json(await historyService.getApplicationJournal(id));
	} catch (error) {
		next(error);
	}
});

router.get("/history", async (_req, res, next) => {
	try {
		res.json(await historyService.getApplicationStatus());
	} catch (error) {
		next(error);
	}
});

router.post(
	"/history/undo",
	validateBody(validateHistoryRestoreRequest),
	async (req, res, next) => {
		try {
			const body = req.validatedBody as { expectedRevision?: number };
			res.json(
				await historyService.applyApplicationHistory(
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
	"/history/redo",
	validateBody(validateHistoryRestoreRequest),
	async (req, res, next) => {
		try {
			const body = req.validatedBody as { expectedRevision?: number };
			res.json(
				await historyService.applyApplicationHistory(
					"redo",
					body.expectedRevision,
				),
			);
		} catch (error) {
			next(error);
		}
	},
);

router.delete("/history", async (req, res, next) => {
	try {
		const scope = String(req.query?.scope || "application").trim();
		if (scope !== "application" && scope !== "all") {
			res.status(400).json({ error: "Invalid history cleanup scope." });
			return;
		}
		if (scope === "all") {
			await historyService.clearAllHistory();
		} else {
			await historyService.clearApplicationHistory();
		}
		res.json({
			cleared: true,
			scope,
			history: await historyService.getApplicationStatus(),
		});
	} catch (error) {
		next(error);
	}
});

export default router;

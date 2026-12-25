import express from "express";
import { validateBody } from "../http/requestValidation.ts";
import {
	createRandomTableCommands,
	type CreateRandomTableInput,
	type UpdateRandomTableInput,
} from "../modules/random-tables/application/randomTableCommands.ts";
import {
	validateRandomTableCreate,
	validateRandomTableReorder,
	validateRandomTableReplaceAll,
	validateRandomTableUpdate,
} from "../modules/random-tables/http/randomTableRequestSchemas.ts";
import storage from "../storage.ts";
import type { StoredRandomTable } from "../storage/randomTables.ts";

const router = express.Router();
const commands = createRandomTableCommands(storage);

function readLangParam(query: express.Request["query"]): string | undefined {
	const raw = query?.lang;
	return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

router.get("/", async (req, res, next) => {
	try {
		res.json(await commands.list(readLangParam(req.query)));
	} catch (error) {
		next(error);
	}
});

router.post(
	"/",
	validateBody(validateRandomTableCreate),
	async (req, res, next) => {
		try {
			const payload = req.validatedBody as unknown as CreateRandomTableInput;
			res.status(201).json(await commands.create(payload, readLangParam(req.query)));
		} catch (error) {
			next(error);
		}
	},
);

router.put(
	"/reorder",
	validateBody(validateRandomTableReorder),
	async (req, res, next) => {
		try {
			const payload = req.validatedBody as { ids: string[] };
			res.json(await commands.reorder(payload.ids, readLangParam(req.query)));
		} catch (error) {
			next(error);
		}
	},
);

router.put(
	"/snapshot",
	validateBody(validateRandomTableReplaceAll),
	async (req, res, next) => {
		try {
			const payload = req.validatedBody as { tables: StoredRandomTable[] };
			res.json(await commands.replaceAll(payload.tables, readLangParam(req.query)));
		} catch (error) {
			next(error);
		}
	},
);

router.patch(
	"/:id",
	validateBody(validateRandomTableUpdate),
	async (req, res, next) => {
		try {
			const payload = req.validatedBody as unknown as UpdateRandomTableInput;
			res.json(
				await commands.update(
					String(req.params.id),
					payload,
					readLangParam(req.query),
				),
			);
		} catch (error) {
			next(error);
		}
	},
);

router.delete("/:id", async (req, res, next) => {
	try {
		res.json(
			await commands.remove(String(req.params.id), readLangParam(req.query)),
		);
	} catch (error) {
		next(error);
	}
});

export default router;

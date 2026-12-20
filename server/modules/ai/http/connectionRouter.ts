import express, { type NextFunction, type Request, type Response } from "express";
import { listAvailableModels } from "../../../aiService.ts";
import { registry } from "../infrastructure/providerRegistry.ts";
import {
	addManualModel, checkModel, deleteConnection, saveConnection, setModelOptions,
} from "../application/connectionCommands.ts";

export function requireLocalManager(req: Request, res: Response, next: NextFunction) {
	const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "");
	const origin = req.get("origin") || (req.method === "GET" && req.get("referer")) || "";
	const local = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(origin);
	if (!loopback || !local || req.get("sec-fetch-site") !== "same-origin") {
		res.status(403).json({ error: "Open PRM on localhost to manage AI connections and files." });
		return;
	}
	res.set("Cache-Control", "no-store");
	next();
}

export function handleManager(action: (req: Request, res: Response) => Promise<void>) {
	return (req: Request, res: Response, next: NextFunction) => { void action(req, res).catch(next); };
}

const router = express.Router();
router.use(requireLocalManager);
router.get("/", handleManager(async (_req, res) => {
	const { repo } = await registry();
	res.json(repo.list().map(item => ({
		...item, keyed: item.type === "gemini" ? Boolean(process.env.GEMINI_API_KEY) : item.keyed,
		models: repo.models(item.id),
	})));
}));
router.post("/", handleManager(async (req, res) => {
	res.json(await saveConnection(req.body ?? {}));
}));
router.delete("/:id", handleManager(async (req, res) => {
	await deleteConnection(String(req.params.id));
	res.json({ ok: true });
}));
router.get("/:id/models", handleManager(async (req, res) => {
	res.json(await listAvailableModels({ connectionId: String(req.params.id), forceRefresh: true }));
}));
router.post("/models", handleManager(async (req, res) => {
	res.json(await addManualModel(req.body ?? {}));
}));
router.patch("/models/:id", handleManager(async (req, res) => {
	await setModelOptions(String(req.params.id), req.body ?? {});
	res.json({ ok: true });
}));
router.delete("/models/:id", handleManager(async (req, res) => {
	const { repo } = await registry();
	repo.forget(String(req.params.id));
	res.json({ ok: true });
}));
router.post("/models/:id/test", handleManager(async (req, res) => {
	res.json(await checkModel(String(req.params.id)));
}));

export default router;

import express, { type Response } from "express";
import { describeHub, libraryError, searchHub } from "../infrastructure/huggingFace.ts";
import { modelLibrary } from "../application/modelLibraryCommands.ts";
import { handleManager, requireLocalManager } from "./connectionRouter.ts";

function input(value: unknown) {
	if (typeof value !== "string" || value.length > 4096 || !value.trim()) libraryError("Invalid model library request.");
	return value.trim();
}

function requestSignal(res: Response, timeout = 20000) {
	const controller = new AbortController();
	res.once("close", () => controller.abort());
	return AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]);
}

const router = express.Router();
router.use(requireLocalManager);
router.get("/search", handleManager(async (req, res) => {
	res.json(await searchHub(String(req.query.q || ""), String(req.query.cursor || ""), requestSignal(res)));
}));
router.get("/repository", handleManager(async (req, res) => {
	res.json(await describeHub(input(req.query.id), requestSignal(res)));
}));
router.get("/", handleManager(async (_req, res) => {
	const { library, queue } = modelLibrary();
	res.json({ ...await library.snapshot(), jobs: queue.status() });
}));
router.post("/scan", handleManager(async (req, res) => {
	res.json(await modelLibrary().library.scan(input(req.body?.path), req.body?.id ? input(req.body.id) : undefined));
}));
router.post("/downloads", handleManager(async (req, res) => {
	const data = req.body ?? {};
	res.json(await modelLibrary().queue.enqueue(input(data.repo), input(data.revision), input(data.name), input(data.folder)));
}));
router.post("/downloads/:id", handleManager(async (req, res) => {
	await modelLibrary().queue.control(input(req.params.id), input(req.body?.action));
	res.json({ ok: true });
}));
router.delete("/files/:id", handleManager(async (req, res) => {
	await modelLibrary().library.remove(input(req.params.id), req.body?.erase === true);
	res.json({ ok: true });
}));
router.post("/files/:id/link", handleManager(async (req, res) => {
	await modelLibrary().link(input(req.params.id), input(req.body?.modelId));
	res.json({ ok: true });
}));
router.post("/files/:id/ollama", handleManager(async (req, res) => {
	await modelLibrary().transfer(input(req.params.id), input(req.body?.connectionId), input(req.body?.tag), requestSignal(res, 3600000));
	res.json({ ok: true });
}));
export default router;

import type { NextFunction, Request, Response } from "express";
import type { HistoryBeginContext } from "../application/historyService.ts";
import { historyService } from "../runtime.ts";

interface HttpError extends Error {
	status?: number;
}

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function decodePathPart(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function campaignSlugFromPath(pathname: string): string | null {
	const match = pathname.match(/^\/api\/campaigns\/([^/]+)/);
	if (!match) return null;
	const slug = decodePathPart(match[1]);
	return slug === "reorder" ? null : slug;
}

function campaignSlugFromAiRequest(req: Request): string | null {
	const body = req.body as Record<string, unknown> | undefined;
	const bodyPath = body?.path as Record<string, unknown> | undefined;
	const requestPath = body?.requestPath as Record<string, unknown> | undefined;
	const slug =
		req.query?.campaign ||
		bodyPath?.campaign ||
		requestPath?.campaign ||
		body?.campaignSlug ||
		body?.campaign;
	if (!slug || slug === "bestiary") return null;
	return String(slug);
}

function isHistoryPath(pathname: string): boolean {
	return (
		pathname === "/api/history" ||
		pathname.includes("/history/") ||
		pathname.endsWith("/history")
	);
}

function isApplicationMutation(req: Request, pathname: string): boolean {
	if (
		req.method === "POST" &&
		/^\/api\/campaigns\/[^/]+\/entities\/[^/]+\/transfer$/.test(pathname)
	) {
		return true;
	}
	if (pathname === "/api/campaigns" && req.method === "POST") return true;
	if (pathname === "/api/campaigns/reorder" && req.method === "POST") {
		return true;
	}
	if (/^\/api\/campaigns\/[^/]+$/.test(pathname)) {
		if (req.method === "DELETE") return true;
		const body = req.body as Record<string, unknown> | undefined;
		if (req.method === "PATCH" && body?.name) return true;
	}
	return false;
}

function getOperation(req: Request, pathname: string): string {
	if (isApplicationMutation(req, pathname)) {
		if (pathname.endsWith("/transfer")) return "entity.transfer";
		if (pathname === "/api/campaigns") return "campaign.create";
		if (pathname.endsWith("/reorder")) return "campaign.reorder";
		if (req.method === "DELETE") return "campaign.delete";
		return "campaign.rename";
	}
	if (pathname.startsWith("/api/ai/")) {
		if (pathname.endsWith("/undo")) return "ai.undo";
		return "ai.apply";
	}
	if (pathname.endsWith("/monsters")) return "encounter.participant.add";
	if (pathname.includes("/encounters")) {
		return `encounter.${req.method.toLowerCase()}`;
	}
	if (pathname.includes("/sessions/reorder")) return "session.reorder";
	if (pathname.includes("/sessions")) {
		return `session.${req.method.toLowerCase()}`;
	}
	if (pathname.includes("/entities/")) {
		const body = req.body as Record<string, unknown> | undefined;
		if (body?._updateMentionReferences) return "entity.rename-global";
		if (pathname.endsWith("/reorder")) return "entity.reorder";
		if (pathname.endsWith("/move") || pathname.endsWith("/move-scope")) {
			return "entity.move";
		}
		return `entity.${req.method.toLowerCase()}`;
	}
	return `campaign.${req.method.toLowerCase()}`;
}

function getOperationParams(
	req: Request,
	pathname: string,
): Record<string, unknown> {
	const body = req.body as Record<string, unknown> | undefined;
	const personName = [body?.firstName, body?.lastName]
		.filter(
			(value) =>
				value !== null && value !== undefined && String(value).trim(),
		)
		.map((value) => String(value).trim())
		.join(" ");
	return {
		method: req.method,
		path: pathname,
		campaignSlug: campaignSlugFromPath(pathname),
		moveImagesToGeneral: Boolean(body?.moveImagesToGeneral),
		oldName: body?._mentionOldName,
		newName: body?.name || personName,
	};
}

type TrackingTarget =
	| { kind: "application" }
	| { kind: "campaign"; slug: string }
	| null;

function getTrackingTarget(req: Request): TrackingTarget {
	if (!MUTATION_METHODS.has(req.method)) return null;
	const pathname = req.path;
	if (isHistoryPath(pathname)) return null;
	if (pathname.includes("/import") || pathname.includes("/archive")) return null;
	if (pathname === "/api/ai/chats/context-preview") return null;
	if (/^\/api\/campaigns\/[^/]+\/images(?:\/|$)/.test(pathname)) return null;
	if (isApplicationMutation(req, pathname)) return { kind: "application" };
	const pathSlug = campaignSlugFromPath(pathname);
	if (pathSlug) return { kind: "campaign", slug: pathSlug };
	if (pathname.startsWith("/api/ai/")) {
		const aiSlug = campaignSlugFromAiRequest(req);
		if (aiSlug) return { kind: "campaign", slug: aiSlug };
	}
	return null;
}

type EndCallback = () => void;
type OriginalEnd = (
	chunk?: unknown,
	encoding?: BufferEncoding | EndCallback,
	callback?: EndCallback,
) => Response;

function finishTrackingContext(
	context: HistoryBeginContext,
	failed: boolean,
): Promise<unknown> {
	return context.kind === "application"
		? historyService.finishApplication(context, failed)
		: historyService.finishCampaign(context, failed);
}

function attachResponseTracking(
	res: Response,
	context: HistoryBeginContext,
	originalEnd: OriginalEnd,
): void {
	let finishing = false;
	const handleClose = () => {
		if (finishing || res.writableEnded) return;
		finishing = true;
		void finishTrackingContext(context, true).catch((error: unknown) => {
			console.error("Failed to clean up aborted change history", error);
		});
	};
	res.on?.("close", handleClose);
	res.end = function trackedEnd(
		chunk?: unknown,
		encoding?: BufferEncoding | EndCallback,
		callback?: EndCallback,
	): Response {
		if (finishing) return res;
		finishing = true;
		res.off?.("close", handleClose);
		const failed = res.statusCode >= 400;
		void finishTrackingContext(context, failed).then(
			() => originalEnd(chunk, encoding, callback),
			(error: unknown) => {
				console.error("Failed to persist change history", error);
				const httpError = error as HttpError;
				if (!res.headersSent) {
					res.statusCode = httpError.status || 500;
					res.removeHeader("Content-Length");
					res.setHeader("Content-Type", "application/json; charset=utf-8");
					originalEnd(
						JSON.stringify({
							error: httpError.message || "Failed to persist change history.",
							status: res.statusCode,
						}),
						undefined,
						callback,
					);
					return;
				}
				originalEnd(chunk, encoding, callback);
			},
		);
		return res;
	} as Response["end"];
}

export async function historyTrackingMiddleware(
	req: Request,
	res: Response,
	next: NextFunction,
): Promise<void> {
	const target = getTrackingTarget(req);
	if (!target) {
		next();
		return;
	}
	let abortedWhileQueued = Boolean(
		res.destroyed || res.writableEnded || res.socket?.destroyed,
	);
	if (abortedWhileQueued) {
		return;
	}
	const onEarlyClose = () => {
		if (!res.writableEnded) {
			abortedWhileQueued = true;
		}
	};
	res.on?.("close", onEarlyClose);
	try {
		const operation = getOperation(req, req.path);
		const params = getOperationParams(req, req.path);
		const context =
			target.kind === "application"
				? await historyService.beginApplication(operation, params)
				: await historyService.beginCampaign(target.slug, operation, params);
		res.off?.("close", onEarlyClose);
		if (
			abortedWhileQueued ||
			res.destroyed ||
			res.writableEnded ||
			res.socket?.destroyed
		) {
			await finishTrackingContext(context, true).catch((error: unknown) => {
				console.error("Failed to clean up queued aborted request", error);
			});
			return;
		}
		const originalEnd = res.end.bind(res) as OriginalEnd;
		attachResponseTracking(res, context, originalEnd);
		next();
	} catch (error) {
		res.off?.("close", onEarlyClose);
		next(error);
	}
}

export const __test = { getOperation, getTrackingTarget };

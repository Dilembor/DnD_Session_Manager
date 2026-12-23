import { lang } from "../../../shared/lib/index.js";
import type {
	DatabaseUpdateJobStatus,
	DatabaseUpdateLogEntry,
	DatabaseUpdateState,
	DatabaseUpdateStepId,
	DatabaseUpdateStepProgress,
	DatabaseUpdateStepState,
	DatabaseUpdateStepStatus,
} from "../api/settingsApi.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function clampPercent(value: unknown): number {
	const numeric = Number(value);
	if (!Number.isFinite(numeric)) return 0;
	return Math.min(100, Math.max(0, Math.round(numeric)));
}

function normalizeJobStatus(value: unknown): DatabaseUpdateJobStatus {
	if (
		value === "idle" ||
		value === "running" ||
		value === "completed" ||
		value === "failed"
	) {
		return value;
	}
	return "idle";
}

function normalizeStepId(value: unknown): DatabaseUpdateStepId | null {
	if (value === "database:update" || value === "database:download-tokens") {
		return value;
	}
	return null;
}

function normalizeStepStatus(value: unknown): DatabaseUpdateStepStatus {
	if (
		value === "pending" ||
		value === "running" ||
		value === "completed" ||
		value === "failed" ||
		value === "skipped"
	) {
		return value;
	}
	return "pending";
}

function toOptionalCount(value: unknown): number | undefined {
	const numeric = Number(value);
	return Number.isFinite(numeric) && numeric >= 0
		? Math.trunc(numeric)
		: undefined;
}

function normalizeStepProgress(
	value: unknown,
): DatabaseUpdateStepProgress | null {
	if (!isRecord(value) || typeof value.phase !== "string" || !value.phase) {
		return null;
	}
	return {
		phase: value.phase,
		completed: toOptionalCount(value.completed),
		total: toOptionalCount(value.total),
		existing: toOptionalCount(value.existing),
		downloaded: toOptionalCount(value.downloaded),
		missing: toOptionalCount(value.missing),
		skipped: toOptionalCount(value.skipped),
	};
}

function normalizeLogEntry(
	value: unknown,
	fallbackStepId: DatabaseUpdateStepId,
	index: number,
): DatabaseUpdateLogEntry | null {
	if (!isRecord(value) || typeof value.text !== "string") return null;
	return {
		id:
			typeof value.id === "number" && Number.isFinite(value.id)
				? value.id
				: index + 1,
		stepId: normalizeStepId(value.stepId) ?? fallbackStepId,
		stream: value.stream === "stderr" ? "stderr" : "stdout",
		text: value.text,
		timestamp: typeof value.timestamp === "string" ? value.timestamp : "",
	};
}

function normalizeStepState(value: unknown): DatabaseUpdateStepState | null {
	if (!isRecord(value)) return null;
	const id = normalizeStepId(value.id);
	if (!id) return null;
	const highlights = Array.isArray(value.highlights)
		? value.highlights.filter((item): item is string => typeof item === "string")
		: [];
	const logs = Array.isArray(value.logs)
		? value.logs
				.map((entry, index) => normalizeLogEntry(entry, id, index))
				.filter((entry): entry is DatabaseUpdateLogEntry => Boolean(entry))
		: [];
	const truncatedLogsCount = Number(value.truncatedLogsCount);
	return {
		id,
		status: normalizeStepStatus(value.status),
		percent: clampPercent(value.percent),
		startedAt: typeof value.startedAt === "string" ? value.startedAt : null,
		finishedAt: typeof value.finishedAt === "string" ? value.finishedAt : null,
		exitCode:
			typeof value.exitCode === "number" && Number.isFinite(value.exitCode)
				? value.exitCode
				: null,
		summary: typeof value.summary === "string" ? value.summary : null,
		highlights,
		error: typeof value.error === "string" ? value.error : null,
		progress: normalizeStepProgress(value.progress),
		logs,
		truncatedLogsCount:
			Number.isFinite(truncatedLogsCount) && truncatedLogsCount > 0
				? Math.trunc(truncatedLogsCount)
				: 0,
	};
}

export function normalizeDatabaseUpdateState(
	value: unknown,
): DatabaseUpdateState | null {
	if (!isRecord(value)) return null;
	const runId = Number(value.runId);
	const steps = Array.isArray(value.steps)
		? value.steps
				.map(normalizeStepState)
				.filter((step): step is DatabaseUpdateStepState => Boolean(step))
		: [];
	return {
		runId: Number.isFinite(runId) && runId >= 0 ? Math.trunc(runId) : 0,
		status: normalizeJobStatus(value.status),
		changed: value.changed === true,
		percent: clampPercent(value.percent),
		currentStepId: normalizeStepId(value.currentStepId),
		startedAt: typeof value.startedAt === "string" ? value.startedAt : null,
		finishedAt: typeof value.finishedAt === "string" ? value.finishedAt : null,
		error: typeof value.error === "string" ? value.error : null,
		steps,
	};
}

export async function clearApplicationCaches(options?: {
	cachesApi?: CacheStorage | null;
	serviceWorker?: ServiceWorkerContainer | null;
}): Promise<{ deletedCacheNames: string[]; notifiedServiceWorker: boolean }> {
	const cachesApi =
		options?.cachesApi !== undefined
			? options.cachesApi
			: typeof window !== "undefined" && "caches" in window
				? window.caches
				: null;
	const serviceWorker =
		options?.serviceWorker !== undefined
			? options.serviceWorker
			: typeof navigator !== "undefined" && "serviceWorker" in navigator
				? navigator.serviceWorker
				: null;

	const deletedCacheNames: string[] = [];
	if (cachesApi) {
		try {
			const keys = await cachesApi.keys();
			await Promise.all(
				keys.filter((name) => name.startsWith("prm-api-cache-")).map(async (cacheName) => {
					const deleted = await cachesApi.delete(cacheName);
					if (deleted !== false) {
						deletedCacheNames.push(cacheName);
					}
				}),
			);
		} catch {
			// Ignore cache storage errors.
		}
	}

	let notifiedServiceWorker = false;
	if (serviceWorker) {
		try {
			const controller = serviceWorker.controller;
			if (controller && typeof controller.postMessage === "function") {
				controller.postMessage({ type: "CLEAR_CACHES" });
				notifiedServiceWorker = true;
			}
			if (typeof serviceWorker.getRegistration === "function") {
				const registration = await serviceWorker.getRegistration();
				const activeWorker = registration?.active;
				if (
					activeWorker &&
					activeWorker !== controller &&
					typeof activeWorker.postMessage === "function"
				) {
					activeWorker.postMessage({ type: "CLEAR_CACHES" });
					notifiedServiceWorker = true;
				}
			}
		} catch {
			// Ignore service worker messaging errors.
		}
	}

	return { deletedCacheNames, notifiedServiceWorker };
}

export function formatDatabaseUpdateStepPhase(
	step: DatabaseUpdateStepState,
): string | null {
	const progress = step.progress;
	if (!progress) return null;
	const completed = progress.completed ?? 0;
	const total = progress.total ?? 0;
	switch (progress.phase) {
		case "listing":
			return lang.t("Fetching file list from GitHub...");
		case "downloading-reference":
		case "downloading":
			return lang.t("Downloading files: {completed} / {total}", {
				completed,
				total,
			});
		case "applying":
			return lang.t("Writing downloaded JSON files...");
		case "bestiary-ready":
		case "reference":
			return lang.t(
				"Updating conditions, rules, skills, senses, and sources...",
			);
		case "tokens-init":
			return lang.t("Scanning Bestiary monsters and token list...");
		case "tokens":
			return lang.t(
				"Checking tokens: {completed} / {total} (downloaded: {downloaded}, missing: {missing})",
				{
					completed,
					total,
					downloaded: progress.downloaded ?? 0,
					missing: progress.missing ?? 0,
				},
			);
		case "materialize":
			return lang.t("Materializing Bestiary copies...");
		case "bundle-bestiary":
		case "bundle":
			return lang.t("Building database bundles...");
		case "complete":
			return lang.t("Completed");
		default:
			return null;
	}
}

type DatabaseResultRow = {
	label: string;
	count?: number;
	isNew?: boolean;
};

export function formatDatabaseResult(line: string): DatabaseResultRow[] {
	const files = /^Downloaded: (\d+) bestiary JSON files, (\d+) spell JSON files,/.exec(line);
	if (files) return [
		{ label: lang.t("Bestiary files downloaded"), count: Number(files[1]) },
		{ label: lang.t("Spell files downloaded"), count: Number(files[2]) },
	];

	const copies = /^Done: materialized (\d+) monsters in (\d+) files\.$/.exec(line);
	if (copies) return [
		{ label: lang.t("Monster copies resolved"), count: Number(copies[1]) },
		{ label: lang.t("Files with copies"), count: Number(copies[2]) },
	];

	const bundle = /^Done: bundled (\d+) (monsters|spells)\.$/.exec(line);
	if (bundle) return [{
		label: bundle[2] === "monsters" ? lang.t("Bundled monsters") : lang.t("Bundled spells"),
		count: Number(bundle[1]),
	}];

	const deleted = /^Done: deleted (\d+) merged source files\.$/.exec(line);
	if (deleted) return [
		{ label: lang.t("Merged files deleted"), count: Number(deleted[1]) },
	];

	const update = /^Done: 5etools data updated\. Wrote (\d+) sources\. New monsters: (\d+)\.$/.exec(line);
	const tokens = /^Done: checked (\d+) monsters; existing tokens: (\d+); downloaded: (\d+); missing remotely or failed: (\d+); skipped: (\d+)\.$/.exec(line);

	const rows: DatabaseResultRow[] = [];
	if (update) {
		const count = Number(update[2]);
		rows.push(
			{ label: lang.t("Sources written"), count: Number(update[1]) },
			{ label: lang.t("New monsters"), count, isNew: count > 0 },
		);
		return rows;
	}
	if (!tokens) return [{ label: line }];
	rows.push({ label: lang.t("Monsters checked"), count: Number(tokens[1]) });
	const [existing, downloaded, missing, skipped] = tokens.slice(-4).map(Number);
	return [
		...rows,
		{ label: lang.t("Existing tokens"), count: existing },
		{ label: lang.t("Tokens downloaded"), count: downloaded, isNew: downloaded > 0 },
		{ label: lang.t("Tokens unavailable or failed"), count: missing },
		{ label: lang.t("Skipped"), count: skipped },
	];
}

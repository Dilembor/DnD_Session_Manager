import type { HttpError } from "../../../shared/types.ts";

export const AI_HISTORY_CLEAR_SCOPES = Object.freeze([
	"all",
	"bestiary",
	"campaign",
] as const);

export interface StorageOverviewRepository {
	readStorageOverview: () => Promise<Record<string, unknown>>;
	campaignExists: (slug: string) => Promise<boolean>;
	clearCampaignAiHistory: (slug: string) => Promise<unknown>;
	clearBestiaryAiHistory: () => Promise<unknown>;
	clearAllAiHistory: () => Promise<unknown>;
}

function createHttpError(message: string, status: number): HttpError {
	const error: HttpError = new Error(message);
	error.status = status;
	return error;
}

export function createStorageOverviewCommands(repository: StorageOverviewRepository) {
	return {
		getOverview() {
			return repository.readStorageOverview();
		},
		async clearAiHistory({
			scope,
			campaignSlug,
		}: { scope?: unknown; campaignSlug?: unknown } = {}) {
			const normalizedScope = String(scope || "").trim();
			if (!(AI_HISTORY_CLEAR_SCOPES as readonly string[]).includes(normalizedScope)) {
				throw createHttpError("Invalid AI history cleanup scope.", 400);
			}

			let normalizedSlug: string | null = null;
			if (normalizedScope === "campaign") {
				normalizedSlug = String(campaignSlug || "").trim();
				if (!normalizedSlug || normalizedSlug === "bestiary") {
					throw createHttpError("Campaign is required.", 400);
				}
				if (!(await repository.campaignExists(normalizedSlug))) {
					throw createHttpError("Campaign not found.", 404);
				}
				await repository.clearCampaignAiHistory(normalizedSlug);
			} else if (normalizedScope === "bestiary") {
				await repository.clearBestiaryAiHistory();
			} else {
				await repository.clearAllAiHistory();
			}

			return {
				cleared: true,
				scope: normalizedScope,
				campaignSlug: normalizedSlug,
				storage: await repository.readStorageOverview(),
			};
		},
	};
}

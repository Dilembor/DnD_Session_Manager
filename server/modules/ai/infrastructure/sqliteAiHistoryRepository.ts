import {
	createAiHistoryRepositoryPort,
	type AiHistoryEntry,
	type AiHistoryId,
	type AiHistoryPatch,
	type AiHistoryRepository,
} from "../application/ports/aiHistoryRepository.ts";
import type { SqliteStorage } from "../../../storage.ts";

export function createSqliteAiHistoryRepository(
	storage: SqliteStorage,
): Readonly<AiHistoryRepository> {
	return createAiHistoryRepositoryPort({
		list: (campaignSlug: string) =>
			storage.readAiResponses(campaignSlug) as Promise<AiHistoryEntry[]>,
		stats: (campaignSlug: string) => storage.getAiResponsesStorageStats(campaignSlug),
		get: (campaignSlug: string, id: AiHistoryId) =>
			storage.getAiResponse(campaignSlug, id) as Promise<AiHistoryEntry | null>,
		add: (entry: AiHistoryEntry) =>
			storage.addAiResponse(entry) as Promise<AiHistoryEntry>,
		update: (campaignSlug: string, id: AiHistoryId, patch: AiHistoryPatch) =>
			storage.updateAiResponse(campaignSlug, id, patch) as Promise<AiHistoryEntry>,
		delete: (campaignSlug: string, id: AiHistoryId) =>
			storage.deleteAiResponse(campaignSlug, id),
		clear: (campaignSlug: string) => storage.clearAiResponses(campaignSlug),
	});
}

export type AiHistoryId = string | number;

export interface AiHistoryEntry extends Record<string, unknown> {
	id: AiHistoryId;
	campaign?: string;
}

export type AiHistoryPatch = Record<string, unknown>;
export type AiHistoryStats = Record<string, unknown>;

export interface AiHistoryRepository {
	list(campaignSlug: string): Promise<AiHistoryEntry[]>;
	stats(campaignSlug: string): Promise<AiHistoryStats>;
	get(campaignSlug: string, id: AiHistoryId): Promise<AiHistoryEntry | null>;
	add(entry: Record<string, unknown>): Promise<AiHistoryEntry>;
	update(
		campaignSlug: string,
		id: AiHistoryId,
		patch: AiHistoryPatch,
	): Promise<AiHistoryEntry>;
	delete(campaignSlug: string, id: AiHistoryId): Promise<unknown>;
	clear(campaignSlug: string): Promise<unknown>;
}

export const AI_HISTORY_REPOSITORY_METHODS: readonly (keyof AiHistoryRepository)[] = Object.freeze([
	"list",
	"stats",
	"get",
	"add",
	"update",
	"delete",
	"clear",
]);

export function createAiHistoryRepositoryPort(
	implementation: AiHistoryRepository = {} as AiHistoryRepository,
): Readonly<AiHistoryRepository> {
	for (const method of AI_HISTORY_REPOSITORY_METHODS) {
		if (typeof implementation[method] !== "function") {
			throw new TypeError(`AI history repository requires ${method}().`);
		}
	}
	return Object.freeze(
		Object.fromEntries(
			AI_HISTORY_REPOSITORY_METHODS.map((method) => [
				method,
				(implementation[method] as (...args: unknown[]) => unknown).bind(implementation),
			]),
		),
	) as Readonly<AiHistoryRepository>;
}

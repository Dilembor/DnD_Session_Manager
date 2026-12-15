import type {
	AiHistoryEntry,
	AiHistoryRepository,
} from "./ports/aiHistoryRepository.ts";

type AiResponseRecord = AiHistoryEntry;

interface ConflictError extends Error {
	status?: number;
	code?: string;
}

function hasAlignedArrays(before: unknown, after: unknown): before is unknown[] {
	if (!Array.isArray(before)) return false;
	return Array.isArray(after);
}

function hasObjectOperands(before: unknown, after: unknown): boolean {
	if (!before) return false;
	if (!after) return false;
	if (typeof before !== "object") return false;
	return typeof after === "object";
}

function hasAlignedNonArrayObjects(
	before: unknown,
	after: unknown,
): before is Record<string, unknown> {
	if (!hasObjectOperands(before, after)) return false;
	if (Array.isArray(before)) return false;
	return !Array.isArray(after);
}

function preserveArrayIds(before: unknown[], after: unknown[]): unknown[] {
	return after.map((item, index) => preserveExistingIds(before[index], item));
}

function preserveObjectIds(
	before: Record<string, unknown>,
	after: Record<string, unknown>,
): Record<string, unknown> {
	const next: Record<string, unknown> = { ...after };
	if (Object.prototype.hasOwnProperty.call(before, "id")) next.id = before.id;
	for (const key of Object.keys(next)) {
		next[key] = preserveExistingIds(before[key], next[key]);
	}
	return next;
}

export function preserveExistingIds(before: unknown, after: unknown): unknown {
	if (hasAlignedArrays(before, after)) {
		return preserveArrayIds(before, after as unknown[]);
	}
	if (hasAlignedNonArrayObjects(before, after)) {
		return preserveObjectIds(before, after as Record<string, unknown>);
	}
	return after;
}

function assertDraftEntry(entry: AiResponseRecord): void {
	const retryPayload = entry?.retryPayload as
		| { chatPlanVersion?: unknown }
		| undefined;
	if (retryPayload?.chatPlanVersion === 1) {
		const error = new Error(
			"Change a typed AI plan by preparing a new proposal in the chat.",
		) as ConflictError;
		error.status = 409;
		error.code = "AI_PLAN_CONFLICT";
		throw error;
	}
	if (entry?.applyState !== "draft") {
		const error = new Error(
			"Only draft AI responses can be edited.",
		) as ConflictError;
		error.status = 400;
		throw error;
	}
}

function assertSubmittedResources(
	rawResources: unknown,
): asserts rawResources is unknown[] {
	if (!Array.isArray(rawResources)) {
		const error = new Error("resources must be an array.") as ConflictError;
		error.status = 400;
		throw error;
	}
}

function isSubmittedResource(
	resource: unknown,
): resource is Record<string, unknown> {
	return Boolean(resource && typeof resource === "object");
}

function projectSubmittedResource(
	resource: Record<string, unknown>,
): [string, unknown] {
	return [String(resource.id || ""), resource.after ?? null];
}

function createSubmittedAfterMap(
	rawResources: unknown[],
): Map<string, unknown> {
	return new Map(
		rawResources.filter(isSubmittedResource).map(projectSubmittedResource),
	);
}

function patchStoredResource(
	resource: Record<string, unknown>,
	afterById: Map<string, unknown>,
): Record<string, unknown> {
	const id = resource.id as string;
	if (!afterById.has(id)) return resource;
	return {
		...resource,
		after: preserveExistingIds(resource.before, afterById.get(id)),
	};
}

function patchStoredResources(
	entry: AiResponseRecord,
	afterById: Map<string, unknown>,
): Record<string, unknown>[] {
	const changes = entry.changes as
		| { resources?: Array<Record<string, unknown>> }
		| undefined;
	return (changes?.resources || []).map((resource) =>
		patchStoredResource(resource, afterById),
	);
}

function assembleDraftChanges(
	entry: AiResponseRecord,
	resources: Record<string, unknown>[],
	buildChangeSummary: (resources: Record<string, unknown>[]) => unknown,
): Record<string, unknown> {
	return {
		...((entry.changes as Record<string, unknown>) || {}),
		resources,
		summary: buildChangeSummary(resources),
	};
}

export function patchDraftAiChanges(
	entry: AiResponseRecord,
	rawResources: unknown,
	buildChangeSummary: (resources: Record<string, unknown>[]) => unknown,
): Record<string, unknown> {
	assertDraftEntry(entry);
	assertSubmittedResources(rawResources);
	const afterById = createSubmittedAfterMap(rawResources);
	const resources = patchStoredResources(entry, afterById);
	return assembleDraftChanges(entry, resources, buildChangeSummary);
}

export function createAiHistoryCommands({
	repository,
	restoreSnapshot,
	buildChangeSummary,
}: {
	repository: AiHistoryRepository;
	restoreSnapshot: (
		entry: Record<string, unknown>,
		targetState: "before" | "after",
		options?: { resourceIds?: unknown; expectedCampaignSlug?: string },
	) => Promise<unknown>;
	buildChangeSummary: (resources?: unknown) => unknown;
}) {
	async function requireEntry(
		campaignSlug: string,
		id: string,
	): Promise<AiResponseRecord> {
		const entry = await repository.get(campaignSlug, id);
		if (!entry) {
			const error = new Error("AI response not found.") as ConflictError;
			error.status = 404;
			throw error;
		}
		return entry;
	}

	return {
		async patchDraft({
			campaignSlug,
			id,
			resources,
		}: {
			campaignSlug: string;
			id: string;
			resources: unknown;
		}) {
			const entry = await requireEntry(campaignSlug, id);
			const changes = patchDraftAiChanges(
				entry,
				resources,
				buildChangeSummary,
			);
			return repository.update(campaignSlug, String(entry.id), { changes });
		},
		async apply({
			campaignSlug,
			id,
			resourceIds,
		}: {
			campaignSlug: string;
			id: string;
			resourceIds?: unknown;
		}) {
			const entry = await requireEntry(campaignSlug, id);
			return restoreSnapshot(entry, "after", {
				resourceIds,
				expectedCampaignSlug: campaignSlug,
			});
		},
		async undo({
			campaignSlug,
			id,
			resourceIds,
		}: {
			campaignSlug: string;
			id: string;
			resourceIds?: unknown;
		}) {
			const entry = await requireEntry(campaignSlug, id);
			return restoreSnapshot(entry, "before", {
				resourceIds,
				expectedCampaignSlug: campaignSlug,
			});
		},
	};
}

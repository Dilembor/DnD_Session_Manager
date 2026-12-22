import crypto from "node:crypto";
import type { SqliteStorage } from "../../../storage.ts";
import {
	createSqliteHistoryRepository,
} from "../infrastructure/sqliteHistoryRepository.ts";
import {
	beginHistoryTransaction,
	clearPendingHistoryTransaction,
	commitHistoryTransaction,
	createHistoryTransition,
	getHistoryStatus,
	markHistoryRestoreActive,
	markHistoryRestoreChange,
	prepareHistoryRestore,
	transactionSummary,
	valuesEqual,
	type HistoryDocument,
	type HistoryPendingState,
	type HistoryTransactionRecord,
} from "./historyStack.ts";
import {
	applyJsonPatches,
	buildCampaignResourceChanges,
	createResourceChange,
	historyValueHash,
	locationKey,
	validateJsonPatches,
	type JsonPatch,
	type PatchPathSegment,
	type PatchSide,
	type ResourceChange,
	type ResourceLocation,
} from "./resourcePatches.ts";

interface HttpError extends Error {
	status?: number;
}

type TreeResourceName =
	| "campaign-directory"
	| "campaign-images"
	| "general-images";

interface TreeLocation {
	resource: TreeResourceName;
	campaignSlug?: string;
}

interface TreeState {
	kind?: "pending-tree" | "tree-tombstone";
	scopeKey?: string;
	transactionId?: string;
	key?: string;
	location: TreeLocation;
	exists: boolean;
	fingerprint: string | null;
	pendingReference?: {
		scopeKey: string;
		transactionId: string;
		key: string;
	};
}

interface TombstoneRef {
	transactionId: string;
	key: string;
}

interface LifecycleSnapshotSide {
	slug: string;
	fingerprint: string | null;
	snapshotFingerprint: string;
	historyFingerprint: string;
	tombstone: TombstoneRef;
	tree: TreeState;
}

interface LifecycleChange extends Record<string, unknown> {
	id: string;
	kind: "campaign-lifecycle";
	before: LifecycleSnapshotSide | null;
	after: LifecycleSnapshotSide | null;
}

interface FilesystemTreeSide {
	fingerprint: string | null;
	tombstone: TreeState;
}

interface FilesystemTreeChange extends Record<string, unknown> {
	kind: "filesystem-tree";
	resource: TreeResourceName;
	stableId: string;
	location: TreeLocation;
	before: FilesystemTreeSide | null;
	after: FilesystemTreeSide | null;
}

type HistoryChange = ResourceChange | LifecycleChange | FilesystemTreeChange;

interface CampaignBundleSnapshot {
	meta: Record<string, unknown>;
	sessions: Array<{ fileName?: unknown; content?: unknown }>;
	entities: Record<string, unknown>;
	aiResponses?: unknown;
}

interface ApplicationCampaignSnapshot {
	slug: string;
	archive: { bundle: CampaignBundleSnapshot };
	history: HistoryDocument | null;
}

interface PendingLifecycle {
	rootsBefore: TreeLocation[];
	sourceSlug: string | null;
	trees: TreeState[];
}

interface PendingSnapshotRef {
	scopeKey?: string;
	transactionId?: string;
	fingerprint?: string;
}

interface ApplicationExtrasSnapshot {
	settings: Record<string, unknown>;
	customMonsters: Record<string, unknown>[];
}

interface PendingContextState extends HistoryPendingState {
	scope: "campaign" | "application";
	snapshot: PendingSnapshotRef;
	params?: Record<string, unknown>;
	captureMode?: "full" | "metadata";
	lifecycle?: PendingLifecycle | null;
	appExtrasBefore?: ApplicationExtrasSnapshot | null;
	before?: unknown;
}

export interface BeginCampaignContext {
	kind: "campaign";
	slug: string;
	before: CampaignBundleSnapshot | null;
	pending: PendingContextState;
	release: () => void;
}

export interface BeginApplicationContext {
	kind: "application";
	before: ApplicationCampaignSnapshot[];
	beforeExtras?: ApplicationExtrasSnapshot | null;
	captureMode: "full" | "metadata";
	pending: PendingContextState;
	release: () => void;
}

export type HistoryBeginContext =
	| BeginCampaignContext
	| BeginApplicationContext;

function createMutationQueue() {
	// Application changes span all campaigns. Reserve their place before
	// waiting so later campaign requests cannot overtake them.
	let application = Promise.resolve();
	const campaigns = new Map<string, Promise<void>>();
	return async function acquire(slug?: string) {
		let release!: () => void;
		const turn = new Promise<void>((resolve) => {
			release = resolve;
		});
		if (slug === undefined) {
			const previous = Promise.all([application, ...campaigns.values()]);
			application = turn;
			await previous;
			return release;
		}
		const previous = campaigns.get(slug);
		campaigns.set(slug, turn);
		await Promise.all([application, previous]);
		return () => {
			if (campaigns.get(slug) === turn) campaigns.delete(slug);
			release();
		};
	};
}

function clone<T>(value: T): T {
	return (
		value === undefined ? undefined : JSON.parse(JSON.stringify(value))
	) as T;
}

function isLifecycleRestoreArtifactSlug(slug: unknown): boolean {
	return /^\..+\.history-restore-[a-f0-9]+\.(stage|previous)$/.test(
		String(slug || ""),
	);
}

function collectAmbiguousCampaignIds(
	...snapshotLists: Array<ApplicationCampaignSnapshot[] | null | undefined>
): Set<string> {
	const ambiguous = new Set<string>();
	for (const list of snapshotLists) {
		const seen = new Set<string>();
		for (const item of list || []) {
			const id = item?.archive?.bundle?.meta?.id;
			if (id === null || id === undefined) continue;
			const token = String(id);
			if (seen.has(token)) ambiguous.add(token);
			else seen.add(token);
		}
	}
	return ambiguous;
}

function campaignIdentity(
	snapshot: ApplicationCampaignSnapshot | null | undefined,
	ambiguousIds: ReadonlySet<string> = new Set(),
): string {
	const meta = snapshot?.archive?.bundle?.meta;
	if (meta?.id == null) return `slug:${snapshot?.slug}`;
	const token = String(meta.id);
	return ambiguousIds.has(token) ? `slug:${snapshot?.slug}` : `id:${token}`;
}

function indexApplicationSnapshot(
	snapshot: ApplicationCampaignSnapshot[] | null | undefined,
	ambiguousIds: ReadonlySet<string> = new Set(),
): Map<string, ApplicationCampaignSnapshot> {
	return new Map(
		(snapshot || []).map((item) => [campaignIdentity(item, ambiguousIds), item]),
	);
}

function indexApplicationSnapshotBySlug(
	snapshot: ApplicationCampaignSnapshot[] | null | undefined,
): Map<string, ApplicationCampaignSnapshot> {
	return new Map((snapshot || []).map((item) => [String(item.slug), item]));
}

function treeLocation(
	resource: TreeResourceName,
	campaignSlug: string | null = null,
): TreeLocation {
	return campaignSlug
		? { resource, campaignSlug: String(campaignSlug) }
		: { resource };
}

function treeLocationKey(
	location: TreeLocation | null | undefined,
): string {
	return `${location?.resource || "tree"}:${location?.campaignSlug || ""}`;
}

function treeStatesEqual(
	left: { exists?: boolean; fingerprint?: string | null } | null | undefined,
	right: { exists?: boolean; fingerprint?: string | null } | null | undefined,
): boolean {
	return (
		Boolean(left?.exists) === Boolean(right?.exists) &&
		(!left?.exists || left.fingerprint === right?.fingerprint)
	);
}

function missingTreeState(location: TreeLocation): TreeState {
	return { location: clone(location), exists: false, fingerprint: null };
}

function transactionIds(
	history: HistoryDocument | null | undefined,
): Set<string> {
	return new Set(
		[...(history?.past || []), ...(history?.future || [])]
			.map((entry) => entry?.id)
			.filter((id): id is string => Boolean(id)),
	);
}

function addPatchAffectedIds(
	change: ResourceChange,
	encounters: Set<string>,
): void {
	for (const patch of change.patches || []) {
		for (const [index, segment] of (patch.path || []).entries()) {
			if (
				segment &&
				typeof segment === "object" &&
				"by" in segment &&
				segment.by === "id" &&
				patch.path[index - 1] === "encounters"
			) {
				encounters.add(String(segment.value));
			}
		}
	}
}

function affectedFromChanges(changes: HistoryChange[]) {
	const campaigns = new Set<string>();
	const sessions = new Set<string>();
	const entities = new Set<string>();
	const encounters = new Set<string>();
	for (const change of changes) {
		if (change.kind === "campaign-lifecycle") {
			if (change.before?.slug) campaigns.add(String(change.before.slug));
			if (change.after?.slug) campaigns.add(String(change.after.slug));
			continue;
		}
		if (change.kind === "filesystem-tree") {
			if (change.location?.campaignSlug) {
				campaigns.add(String(change.location.campaignSlug));
			}
			continue;
		}
		for (const location of [change.beforeLocation, change.afterLocation]) {
			if (location?.campaignSlug) campaigns.add(String(location.campaignSlug));
		}
		if (change.resource === "session") sessions.add(String(change.stableId));
		if (change.resource === "entity") entities.add(String(change.stableId));
		addPatchAffectedIds(change, encounters);
	}
	return {
		campaigns: [...campaigns],
		sessions: [...sessions],
		entities: [...entities],
		encounters: [...encounters],
	};
}

function restoredCampaignSlug(
	transaction: HistoryTransactionRecord | null | undefined,
	targetSide: PatchSide,
): string | null {
	const changes = (transaction?.changes || []) as HistoryChange[];
	const lifecycle = changes.find(
		(change): change is LifecycleChange =>
			change.kind === "campaign-lifecycle" &&
			change.before?.slug !== change.after?.slug,
	);
	return lifecycle ? lifecycle[targetSide]?.slug || null : null;
}

function selectorForCollection(
	path: PatchPathSegment[] | undefined,
	collection: string,
): unknown {
	for (let index = 1; index < (path || []).length; index += 1) {
		const segment = path![index];
		if (
			path![index - 1] === collection &&
			segment &&
			typeof segment === "object" &&
			!Array.isArray(segment) &&
			segment.value !== null &&
			segment.value !== undefined
		) {
			return clone(segment.value);
		}
	}
	return null;
}

function selectorIndexForCollection(
	path: PatchPathSegment[] | undefined,
	collection: string,
): number {
	for (let index = (path || []).length - 1; index >= 1; index -= 1) {
		const segment = path![index];
		if (
			path![index - 1] === collection &&
			segment &&
			typeof segment === "object" &&
			!Array.isArray(segment)
		) {
			return index;
		}
	}
	return -1;
}

const SEMANTIC_COLLECTIONS = [
	"characters",
	"npcs",
	"locations",
	"scenes",
	"encounters",
	"notes",
	"monsters",
] as const;

function deepestSemanticSelector(
	patch: JsonPatch | null | undefined,
): { collection: string; index: number } | null {
	let selected: { collection: string; index: number } | null = null;
	for (const collection of SEMANTIC_COLLECTIONS) {
		const index = selectorIndexForCollection(patch?.path, collection);
		if (index >= 0 && (!selected || index > selected.index)) {
			selected = { collection, index };
		}
	}
	return selected;
}

function selectorElementExists(
	patch: JsonPatch | null | undefined,
	targetSide: PatchSide,
	collection: string,
	resourceExists: boolean,
): boolean {
	if (!resourceExists) return false;
	const index = selectorIndexForCollection(patch?.path, collection);
	if (index < 0) return true;
	if (patch?.kind !== "value" || index < (patch.path || []).length - 1) {
		return true;
	}
	return Boolean(patch[targetSide]?.exists);
}

function patchElementExists(
	patch: JsonPatch | null | undefined,
	targetSide: PatchSide,
	resourceExists: boolean,
): boolean {
	const semantic = deepestSemanticSelector(patch);
	return semantic
		? selectorElementExists(
				patch,
				targetSide,
				semantic.collection,
				resourceExists,
			)
		: resourceExists;
}

function patchFocusScore(
	patch: JsonPatch | null | undefined,
	operation: string | undefined,
	targetSide: PatchSide,
	resourceExists: boolean,
): number {
	const path = patch?.path || [];
	let score = path.length;
	if (selectorForCollection(path, "notes") !== null) score += 20;
	if (selectorForCollection(path, "scenes") !== null) score += 25;
	if (selectorForCollection(path, "characters") !== null) score += 30;
	if (selectorForCollection(path, "npcs") !== null) score += 30;
	if (selectorForCollection(path, "locations") !== null) score += 30;
	if (selectorForCollection(path, "encounters") !== null) score += 35;
	if (selectorForCollection(path, "monsters") !== null) score += 40;
	if (String(operation).startsWith("encounter.") && path.includes("encounters")) {
		score += 60;
	}
	if (patchElementExists(patch, targetSide, resourceExists)) score += 10;
	return score;
}

function preferredPatch(
	change: ResourceChange,
	operation: string | undefined,
	targetSide: PatchSide,
): JsonPatch | null {
	const resourceExists = Boolean(
		targetSide === "before" ? change.beforeLocation : change.afterLocation,
	);
	return (
		[...(change.patches || [])].sort(
			(left, right) =>
				patchFocusScore(right, operation, targetSide, resourceExists) -
				patchFocusScore(left, operation, targetSide, resourceExists),
		)[0] || null
	);
}

function sessionEntityType(
	path: PatchPathSegment[],
): "characters" | "npc" | "locations" | null {
	if (selectorForCollection(path, "characters") !== null) return "characters";
	if (selectorForCollection(path, "npcs") !== null) return "npc";
	if (selectorForCollection(path, "locations") !== null) return "locations";
	return null;
}

function sessionEntityCollection(
	entityType: string | null,
): "characters" | "npcs" | "locations" | null {
	if (entityType === "characters") return "characters";
	if (entityType === "npc") return "npcs";
	return entityType === "locations" ? "locations" : null;
}

function isSessionReorderTransaction(
	transaction: HistoryTransactionRecord,
): boolean {
	return (
		transaction?.operation === "session.reorder" ||
		/\/sessions\/reorder$/.test(String(transaction?.params?.path || ""))
	);
}

function historyCaretValueRevision(value: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193) >>> 0;
	}
	return `${value.length}:${hash.toString(16).padStart(8, "0")}`;
}

function restoredTextCaretOffset(
	patch: JsonPatch | null | undefined,
	targetSide: PatchSide,
): number | null {
	if (patch?.kind !== "value") return null;
	const target = patch[targetSide];
	const source = patch[targetSide === "before" ? "after" : "before"];
	if (!target?.exists || typeof target.value !== "string") return null;
	if (!source?.exists || typeof source.value !== "string") {
		return target.value.length;
	}
	const targetValue = target.value;
	const sourceValue = source.value;
	let prefix = 0;
	while (
		prefix < targetValue.length &&
		prefix < sourceValue.length &&
		targetValue[prefix] === sourceValue[prefix]
	) {
		prefix += 1;
	}
	let suffix = 0;
	while (
		suffix < targetValue.length - prefix &&
		suffix < sourceValue.length - prefix &&
		targetValue[targetValue.length - suffix - 1] ===
			sourceValue[sourceValue.length - suffix - 1]
	) {
		suffix += 1;
	}
	return targetValue.length - suffix;
}

function restoredTextCaretValueRevision(
	patch: JsonPatch | null | undefined,
	targetSide: PatchSide,
): string | null {
	if (patch?.kind !== "value") return null;
	const target = patch[targetSide];
	if (!target?.exists || typeof target.value !== "string") return null;
	return historyCaretValueRevision(target.value);
}

function changeFocusScore(
	change: HistoryChange,
	operation: string | undefined,
	targetSide: PatchSide,
): number {
	if (change.kind === "campaign-lifecycle") {
		return ["campaign.create", "campaign.delete", "campaign.rename"].includes(
			String(operation || ""),
		)
			? 2000
			: 80;
	}
	if (change.kind !== "json-resource") return 0;
	if (change.resource === "app-settings" || change.resource === "custom-monster") {
		return 5;
	}
	const patch = preferredPatch(change, operation, targetSide);
	const path = patch?.path || [];
	const resourceExists = Boolean(
		targetSide === "before" ? change.beforeLocation : change.afterLocation,
	);
	const elementExists = patchElementExists(patch, targetSide, resourceExists);
	const existenceScore = elementExists ? 500 : 0;
	const embeddedEntityType =
		change.resource === "session" ? sessionEntityType(path) : null;
	if (
		String(operation).startsWith("entity.") &&
		(change.resource === "entity" || embeddedEntityType)
	) {
		return 1000 + existenceScore + (change.resource === "entity" ? 10 : 0);
	}
	if (
		String(operation).startsWith("encounter.") &&
		change.resource === "session" &&
		path.includes("encounters")
	) {
		return 1000 + existenceScore;
	}
	if (String(operation).startsWith("session.") && change.resource === "session") {
		return 1000 + existenceScore;
	}
	if (
		String(operation).startsWith("campaign.") &&
		change.resource === "campaign-meta"
	) {
		return 1000 + existenceScore;
	}
	if (path.includes("encounters")) return 120 + existenceScore;
	if (change.resource === "entity") return 110 + existenceScore;
	if (embeddedEntityType) return 105 + existenceScore;
	if (change.resource === "session") return 100 + existenceScore;
	if (change.resource === "campaign-meta") return 90 + existenceScore;
	return 10 + existenceScore;
}

function fieldFromPatch(patch: JsonPatch | null | undefined): string | null {
	for (let index = (patch?.path || []).length - 1; index >= 0; index -= 1) {
		const segment = patch!.path[index];
		if (typeof segment === "string") return segment;
	}
	return null;
}

// Derive list labels from the journal itself, including deleted resources.
function journalSummary(transaction: HistoryTransactionRecord) {
	const summary = transactionSummary(transaction);
	const operation = transaction.operation || "";
	const resource = operation.startsWith("entity.") ? "entity"
		: operation.startsWith("campaign.") ? "campaign-meta"
		: /^(session|encounter)\./.test(operation) ? "session" : null;
	if (!resource || operation.endsWith(".reorder")) return summary;
	const changes = (transaction.changes || []) as HistoryChange[];
	const resources = changes.filter((item): item is ResourceChange =>
		item.kind === "json-resource" && item.resource !== "ai-history");
	const change = resources.find(item => item.resource === resource)
		?? (resources.length === 1 ? resources[0] : undefined);
	if (!change) return summary;
	const location = change.afterLocation || change.beforeLocation;
	const patch = preferredPatch(change, operation, change.afterLocation ? "after" : "before");
	const root = change.patches.find(item => item.kind === "value" && !item.path.length);
	const snapshot = root?.kind === "value" ? root.after.value ?? root.before.value : undefined;
	const record = snapshot && typeof snapshot === "object" ? snapshot as Record<string, unknown> : {};
	const person = [record.firstName, record.lastName].filter(Boolean).join(" ").trim();
	const name = person || record.name || record.title || transaction.params?.newName || transaction.params?.oldName;
	const fallback = location?.fileName?.replace(/\.json$/i, "") || location?.entitySlug?.replace(/[-_]+/g, " ");
	const section = deepestSemanticSelector(patch)?.collection;
	return {
		...summary,
		targetName: typeof name === "string" && name.trim() ? name.trim() : fallback,
		section,
		field: fieldFromPatch(patch),
	};
}

function historyFocusTarget(
	transaction: HistoryTransactionRecord | null | undefined,
	targetSide: PatchSide,
) {
	if (!transaction) return null;
	const changes = (transaction.changes || []) as HistoryChange[];
	if (transaction.operation === "campaign.reorder") {
		const first = changes.find(
			(change): change is ResourceChange =>
				change.kind === "json-resource" && change.resource === "campaign-meta",
		);
		const location =
			(targetSide === "before"
				? first?.beforeLocation
				: first?.afterLocation) ||
			first?.beforeLocation ||
			first?.afterLocation;
		return {
			resource: "campaign-list",
			campaignSlug: location?.campaignSlug || null,
			resourceId: clone(first?.stableId ?? null),
			resourceExists: true,
			preserveRoute: true,
			exists: true,
		};
	}
	if (isSessionReorderTransaction(transaction)) {
		const first = changes.find(
			(change): change is ResourceChange =>
				change.kind === "json-resource" && change.resource === "session",
		);
		const location =
			(targetSide === "before"
				? first?.beforeLocation
				: first?.afterLocation) ||
			first?.beforeLocation ||
			first?.afterLocation;
		return {
			resource: "campaign-sessions",
			campaignSlug: location?.campaignSlug || null,
			resourceId: clone(first?.stableId ?? null),
			resourceExists: true,
			exists: true,
		};
	}
	const change = [...changes].sort(
		(left, right) =>
			changeFocusScore(right, transaction.operation, targetSide) -
			changeFocusScore(left, transaction.operation, targetSide),
	)[0];
	if (!change) return null;
	if (change.kind === "campaign-lifecycle") {
		const target = change[targetSide];
		const fallback = change[targetSide === "before" ? "after" : "before"];
		return {
			resource: target ? "campaign" : "campaign-list",
			campaignSlug: target?.slug || fallback?.slug || null,
			resourceId: change.id,
			resourceExists: Boolean(target),
			exists: Boolean(target),
		};
	}
	if (change.kind !== "json-resource") return null;
	const targetLocation =
		targetSide === "before" ? change.beforeLocation : change.afterLocation;
	const fallbackLocation =
		targetSide === "before" ? change.afterLocation : change.beforeLocation;
	const location: Partial<ResourceLocation> =
		targetLocation || fallbackLocation || {};
	const patch = preferredPatch(change, transaction.operation, targetSide);
	const path = patch?.path || [];
	const encounterId = selectorForCollection(path, "encounters");
	const sceneId = selectorForCollection(path, "scenes");
	const noteId = selectorForCollection(path, "notes");
	const participantInstanceId = selectorForCollection(path, "monsters");
	const embeddedEntityType =
		change.resource === "session" ? sessionEntityType(path) : null;
	const embeddedEntityCollection = sessionEntityCollection(embeddedEntityType);
	const embeddedEntityId = embeddedEntityCollection
		? selectorForCollection(path, embeddedEntityCollection)
		: null;
	const resourceExists = Boolean(targetLocation);
	if (change.resource === "session" && !resourceExists) {
		return {
			resource: "campaign-sessions",
			campaignSlug: location.campaignSlug || null,
			resourceId: clone(change.stableId),
			resourceExists: false,
			field: "sessions",
			exists: false,
		};
	}
	const elementExists = patchElementExists(patch, targetSide, resourceExists);
	const encounterExists =
		encounterId === null
			? null
			: selectorElementExists(patch, targetSide, "encounters", resourceExists);
	const sceneExists =
		sceneId === null
			? null
			: selectorElementExists(patch, targetSide, "scenes", resourceExists);
	const noteExists =
		noteId === null
			? null
			: selectorElementExists(patch, targetSide, "notes", resourceExists);
	const participantExists =
		participantInstanceId === null
			? null
			: selectorElementExists(patch, targetSide, "monsters", resourceExists);
	const embeddedEntityExists =
		embeddedEntityId === null || !embeddedEntityCollection
			? null
			: selectorElementExists(
					patch,
					targetSide,
					embeddedEntityCollection,
					resourceExists,
				);
	let resource = change.resource;
	if (encounterId !== null) resource = "encounter";
	else if (embeddedEntityType) resource = "session-entity";
	else if (sceneId !== null) resource = "scene";
	else if (noteId !== null) resource = "note";
	else if (change.resource === "campaign-meta") resource = "campaign";
	return {
		resource,
		campaignSlug: location.campaignSlug || null,
		resourceId: clone(change.stableId),
		sessionId: change.resource === "session" ? clone(change.stableId) : null,
		sessionFileName: location.fileName || null,
		entityId:
			change.resource === "entity"
				? clone(change.stableId)
				: clone(embeddedEntityId),
		entityType: location.entityType || embeddedEntityType || null,
		entitySlug: location.entitySlug || null,
		encounterId,
		sceneId,
		noteId,
		participantInstanceId,
		field: fieldFromPatch(patch),
		resourceExists,
		encounterExists,
		sceneExists,
		noteExists,
		participantExists,
		entityExists: embeddedEntityExists,
		caretOffset: restoredTextCaretOffset(patch, targetSide),
		caretValueRevision: restoredTextCaretValueRevision(patch, targetSide),
		exists: elementExists,
	};
}

export function createHistoryService(storage: SqliteStorage) {
	const repository = createSqliteHistoryRepository(storage);
	const acquire = createMutationQueue();
	let recovery: Promise<HistoryDocument> | undefined;
	function checkApplicationHistory() {
		recovery ??= recoverApplicationPending().finally(() => {
			recovery = undefined;
		});
		return recovery;
	}

	async function captureCampaign(
		slug: string,
		includeAiResponses = false,
	): Promise<CampaignBundleSnapshot | null> {
		if (!(await storage.campaignExists(slug))) return null;
		const bundle = (await storage.exportCampaignBundle(
			slug, includeAiResponses,
		)) as unknown as CampaignBundleSnapshot;
		const result: CampaignBundleSnapshot = {
			meta: bundle.meta,
			sessions: bundle.sessions,
			entities: bundle.entities,
		};
		if (includeAiResponses) result.aiResponses = bundle.aiResponses;
		return result;
	}

	async function captureApplication(
		mode: "full" | "metadata" = "full",
	): Promise<ApplicationCampaignSnapshot[]> {
		const slugs = (await storage.listExportableCampaignSlugs()).filter(
			(slug) => !isLifecycleRestoreArtifactSlug(slug),
		);
		const result: ApplicationCampaignSnapshot[] = [];
		for (const slug of slugs) {
			await recoverCampaignPending(slug);
			if (mode === "metadata") {
				result.push({
					slug,
					archive: {
						bundle: {
							meta: clone(await storage.readCampaign(slug)),
							sessions: [],
							entities: { characters: [], npc: [], locations: [] },
							aiResponses: [],
						},
					},
					history: null,
				});
			} else {
				result.push({
					slug,
					archive: {
						bundle: (await storage.exportCampaignBundle(
							slug,
						)) as unknown as CampaignBundleSnapshot,
					},
					history: await repository.readCampaign(slug),
				});
			}
		}
		return result;
	}

	async function captureApplicationExtras(): Promise<ApplicationExtrasSnapshot> {
		const [settings, customMonsters] = await Promise.all([
			storage.readSettings(),
			storage.readCustomBestiaryMonsters(),
		]);
		return {
			settings: clone(settings),
			customMonsters: clone(Array.isArray(customMonsters) ? customMonsters : []),
		};
	}

	function buildApplicationExtrasChanges(
		beforeExtras: ApplicationExtrasSnapshot | null | undefined,
		afterExtras: ApplicationExtrasSnapshot | null | undefined,
	): ResourceChange[] {
		if (!beforeExtras || !afterExtras) return [];
		const changes: ResourceChange[] = [];
		const settingsChange = createResourceChange(
			"app-settings",
			{
				location: { resource: "app-settings" },
				value: beforeExtras.settings,
			},
			{
				location: { resource: "app-settings" },
				value: afterExtras.settings,
			},
			null,
		);
		if (settingsChange) changes.push(settingsChange);

		const indexMonsters = (list: Record<string, unknown>[]) => {
			const map = new Map<string, Record<string, unknown>>();
			for (const monster of list) {
				const id = monster?.id == null ? "" : String(monster.id).trim();
				if (id) map.set(id, monster);
			}
			return map;
		};
		const beforeMonsters = indexMonsters(beforeExtras.customMonsters || []);
		const afterMonsters = indexMonsters(afterExtras.customMonsters || []);
		const monsterIds = new Set([...beforeMonsters.keys(), ...afterMonsters.keys()]);
		for (const monsterId of monsterIds) {
			const prev = beforeMonsters.get(monsterId);
			const next = afterMonsters.get(monsterId);
			const monsterChange = createResourceChange(
				"custom-monster",
				prev
					? {
							location: { resource: "custom-monster", monsterId },
							value: prev,
						}
					: null,
				next
					? {
							location: { resource: "custom-monster", monsterId },
							value: next,
						}
					: null,
				null,
			);
			if (monsterChange) changes.push(monsterChange);
		}
		return changes;
	}

	function rebaseRenamedCampaignHistory(
		history: HistoryDocument | null,
		nextBundle: CampaignBundleSnapshot,
		oldSlug: string,
		newSlug: string,
	): HistoryDocument | null {
		if (!history) return null;
		const currentResources = new Map<string, unknown>();
		if (nextBundle.meta) {
			currentResources.set(
				locationKey({ resource: "campaign-meta", campaignSlug: newSlug }),
				clone(nextBundle.meta),
			);
		}
		for (const session of Array.isArray(nextBundle.sessions) ? nextBundle.sessions : []) {
			const fileName = String(session?.fileName || "");
			if (!fileName) continue;
			currentResources.set(
				locationKey({ resource: "session", campaignSlug: newSlug, fileName }),
				clone(session?.content),
			);
		}
		for (const entityType of ["characters", "npc", "locations"]) {
			const list = nextBundle.entities?.[entityType];
			for (const entity of Array.isArray(list) ? list : []) {
				const record = entity as Record<string, unknown> | null | undefined;
				const entitySlug = String(record?.slug || "");
				if (!entitySlug) continue;
				currentResources.set(
					locationKey({
						resource: "entity",
						campaignSlug: newSlug,
						entityType,
						entitySlug,
					}),
					clone(entity),
				);
			}
		}
		if (nextBundle.aiResponses !== undefined) {
			currentResources.set(
				locationKey({ resource: "ai-history", campaignSlug: newSlug }),
				clone(nextBundle.aiResponses),
			);
		}

		const rewriteLoc = (loc: ResourceLocation | null | undefined): ResourceLocation | null => {
			if (!loc) return null;
			return loc.campaignSlug === oldSlug
				? { ...clone(loc), campaignSlug: newSlug }
				: clone(loc);
		};

		const rebaseStack = (
			entries: HistoryTransactionRecord[],
			direction: "past" | "future",
		): HistoryTransactionRecord[] => {
			const expectedSide: PatchSide = direction === "past" ? "after" : "before";
			const targetSide: PatchSide = direction === "past" ? "before" : "after";
			const state = new Map<string, unknown>();
			for (const [k, v] of currentResources.entries()) {
				state.set(k, clone(v));
			}
			const result: HistoryTransactionRecord[] = [];
			for (const tx of entries) {
				const txState = new Map<string, unknown>();
				for (const [k, v] of state.entries()) {
					txState.set(k, clone(v));
				}
				const txChanges = Array.isArray(tx.changes)
					? (tx.changes as HistoryChange[])
					: [];
				const rebasedChanges: ResourceChange[] = [];
				let valid = true;
				for (const change of txChanges) {
					if (change.kind !== "json-resource") {
						valid = false;
						break;
					}
					const beforeLocation = rewriteLoc(change.beforeLocation);
					const afterLocation = rewriteLoc(change.afterLocation);
					const patches = storage.replaceImageSlugReferences(
						clone(change.patches || []),
						oldSlug,
						newSlug,
					) as JsonPatch[];
					const expectedLoc =
						expectedSide === "after" ? afterLocation : beforeLocation;
					const targetLoc =
						targetSide === "before" ? beforeLocation : afterLocation;
					const expectedKey = expectedLoc ? locationKey(expectedLoc) : null;
					const exists = expectedKey !== null && txState.has(expectedKey);
					const currentVal = exists ? txState.get(expectedKey) : undefined;
					if (!validateJsonPatches(currentVal, patches, expectedSide)) {
						valid = false;
						break;
					}
					let targetVal: unknown;
					try {
						targetVal = applyJsonPatches(currentVal, patches, targetSide);
					} catch {
						valid = false;
						break;
					}
					const expectedHash = historyValueHash(currentVal, exists);
					const targetHash = historyValueHash(targetVal, Boolean(targetLoc));
					const nextChange: ResourceChange = {
						...clone(change),
						beforeLocation,
						afterLocation,
						patches,
						beforeHash:
							expectedSide === "before" ? expectedHash : targetHash,
						afterHash:
							expectedSide === "after" ? expectedHash : targetHash,
					};
					rebasedChanges.push(nextChange);
					if (expectedKey !== null) {
						txState.delete(expectedKey);
					}
					if (targetLoc) {
						txState.set(locationKey(targetLoc), targetVal);
					}
				}
				if (!valid) break;
				const nextParams = clone(tx.params || {}) as Record<string, unknown>;
				if (nextParams.campaignSlug === oldSlug) nextParams.campaignSlug = newSlug;
				if (nextParams.slug === oldSlug) nextParams.slug = newSlug;
				result.push({
					...clone(tx),
					params: nextParams,
					changes: rebasedChanges,
					affected: affectedFromChanges(rebasedChanges),
				});
				state.clear();
				for (const [k, v] of txState.entries()) {
					state.set(k, v);
				}
			}
			return result;
		};

		const rebased = clone(history);
		return {
			...rebased,
			past: rebaseStack(rebased.past || [], "past"),
			future: rebaseStack(rebased.future || [], "future"),
			pending: null,
			restoring: null,
		};
	}

	async function createPending(
		scope: "campaign" | "application",
		scopeKey: string,
		operation: string,
		params: Record<string, unknown> | undefined,
		before: unknown,
		extra: Partial<PendingContextState> = {},
	): Promise<PendingContextState> {
		const id = crypto.randomUUID();
		const snapshot = await repository.writePendingSnapshot(scopeKey, id, before);
		return {
			id,
			scope,
			operation,
			params: clone(params || {}) as Record<string, unknown>,
			startedAt: new Date().toISOString(),
			snapshot,
			...clone(extra),
		};
	}

	function createTransaction(
		pending: PendingContextState,
		changes: HistoryChange[],
		status: string,
	): HistoryTransactionRecord {
		return {
			id: pending.id,
			createdAt: new Date().toISOString(),
			operation: pending.operation,
			params: clone(pending.params || {}) as Record<string, unknown>,
			status,
			changes: clone(changes),
			affected: affectedFromChanges(changes),
		};
	}

	async function readPendingBefore(pending: PendingContextState): Promise<unknown> {
		if (pending?.snapshot) {
			return repository.readPendingSnapshot(pending.snapshot);
		}
		if (pending && Object.prototype.hasOwnProperty.call(pending, "before")) {
			return clone(pending.before);
		}
		const error = new Error("History recovery snapshot is missing.") as HttpError;
		error.status = 409;
		throw error;
	}

	async function removePendingSnapshot(
		pending: PendingContextState | undefined,
	): Promise<void> {
		if (pending?.snapshot) {
			await repository.removePendingSnapshot(pending.snapshot);
		}
	}

	function applicationSourceSlug(
		operation: string | undefined,
		params: Record<string, unknown> | undefined,
	): string | null {
		if (!operation || !["campaign.delete", "campaign.rename"].includes(operation)) {
			return null;
		}
		const slug = params?.campaignSlug || params?.oldSlug || params?.slug;
		return slug ? String(slug) : null;
	}

	async function capturePendingLifecycleTrees(
		pending: PendingContextState,
	): Promise<PendingLifecycle | null> {
		if (pending.captureMode === "metadata") return null;
		const rootsBefore = (await repository.listLifecycleRoots()) as TreeLocation[];
		const sourceSlug = applicationSourceSlug(pending.operation, pending.params);
		const locations: TreeLocation[] = [];
		if (sourceSlug) {
			locations.push(
				treeLocation("campaign-directory", sourceSlug),
				treeLocation("campaign-images", sourceSlug),
			);
		}
		if (
			pending.operation === "campaign.delete" &&
			pending.params?.moveImagesToGeneral
		) {
			locations.push(treeLocation("general-images"));
		}
		const trees: TreeState[] = [];
		for (const [index, location] of locations.entries()) {
			trees.push(
				(await repository.writePendingTree(
					pending.snapshot,
					`${index}-${location.resource}-${location.campaignSlug || "general"}`,
					location,
				)) as TreeState,
			);
		}
		return { rootsBefore, sourceSlug, trees };
	}

	function pendingTreeForLocation(
		pending: PendingContextState | null | undefined,
		location: TreeLocation,
	): TreeState | null {
		return (
			pending?.lifecycle?.trees?.find(
				(tree) => treeLocationKey(tree.location) === treeLocationKey(location),
			) || null
		);
	}

	function rootWasPresent(
		pending: PendingContextState | null | undefined,
		location: TreeLocation,
	): boolean {
		return Boolean(
			pending?.lifecycle?.rootsBefore?.some(
				(root) => treeLocationKey(root) === treeLocationKey(location),
			),
		);
	}

	function pendingTreeState(
		pending: PendingContextState | null | undefined,
		location: TreeLocation,
	): TreeState {
		const tree = pendingTreeForLocation(pending, location);
		if (tree) return tree;
		if (!rootWasPresent(pending, location)) return missingTreeState(location);
		const error = new Error(
			"Exact history snapshot is unavailable for a changed path.",
		) as HttpError;
		error.status = 409;
		throw error;
	}

	async function currentTreeState(location: TreeLocation): Promise<TreeState> {
		const state = await repository.readTreeState(location);
		return {
			location: clone(location),
			exists: state.exists,
			fingerprint: state.fingerprint,
		};
	}

	async function materializeTreeSide(
		transactionId: string,
		key: string,
		state: TreeState | null | undefined,
		pending: PendingContextState,
	): Promise<FilesystemTreeSide | null> {
		if (!state?.exists) return null;
		const tombstone = (
			state.kind === "pending-tree"
				? await repository.promotePendingTree(
						pending.snapshot,
						state as Parameters<typeof repository.promotePendingTree>[1],
						transactionId,
						key,
					)
				: await repository.writeLiveTreeTombstone(
						transactionId,
						key,
						state.location,
					)
		) as TreeState;
		if (tombstone.fingerprint !== state.fingerprint) {
			const error = new Error(
				"History source changed while its snapshot was captured.",
			) as HttpError;
			error.status = 409;
			throw error;
		}
		return { fingerprint: state.fingerprint, tombstone };
	}

	async function writeLifecycleSnapshot(
		transactionId: string,
		key: string,
		snapshot: ApplicationCampaignSnapshot | null,
		state: TreeState | null,
		pending: PendingContextState,
	): Promise<LifecycleSnapshotSide | null> {
		if (!snapshot) return null;
		const snapshotFingerprint = await repository.writeTombstone(
			transactionId,
			key,
			snapshot,
		);
		const exact = await materializeTreeSide(
			transactionId,
			`${key}-directory`,
			state,
			pending,
		);
		if (!exact) {
			const error = new Error(
				"Campaign lifecycle snapshot directory is missing.",
			) as HttpError;
			error.status = 409;
			throw error;
		}
		return {
			slug: snapshot.slug,
			fingerprint: exact.fingerprint,
			snapshotFingerprint,
			historyFingerprint: historyValueHash(snapshot.history),
			tombstone: { transactionId, key },
			tree: exact.tombstone,
		};
	}

	async function buildFilesystemTreeChange(
		transactionId: string,
		index: number,
		location: TreeLocation,
		beforeState: TreeState,
		afterState: TreeState,
		pending: PendingContextState,
	): Promise<FilesystemTreeChange | null> {
		if (treeStatesEqual(beforeState, afterState)) return null;
		const key = `${index}-${location.resource}-${location.campaignSlug || "general"}`;
		return {
			kind: "filesystem-tree",
			resource: location.resource,
			stableId: location.campaignSlug || location.resource,
			location: clone(location),
			before: await materializeTreeSide(
				transactionId,
				`${key}-before`,
				beforeState,
				pending,
			),
			after: await materializeTreeSide(
				transactionId,
				`${key}-after`,
				afterState,
				pending,
			),
		};
	}

	async function buildApplicationChanges(
		transactionId: string,
		before: ApplicationCampaignSnapshot[],
		after: ApplicationCampaignSnapshot[],
		pending: PendingContextState,
		beforeExtras?: ApplicationExtrasSnapshot | null,
		afterExtras?: ApplicationExtrasSnapshot | null,
	): Promise<HistoryChange[]> {
		const ambiguousIds = collectAmbiguousCampaignIds(before, after);
		const beforeIndex = indexApplicationSnapshot(before, ambiguousIds);
		const afterIndex = indexApplicationSnapshot(after, ambiguousIds);
		const keys = new Set([...beforeIndex.keys(), ...afterIndex.keys()]);
		const changes: HistoryChange[] = [];
		const coveredCampaignRoots = new Set<string>();
		const lifecycleSlugs = new Set<string>();
		let lifecycleIndex = 0;
		for (const key of keys) {
			const previous = beforeIndex.get(key) || null;
			const next = afterIndex.get(key) || null;
			if (!previous || !next || previous.slug !== next.slug) {
				let nextForSnapshot = next;
				if (previous && next && previous.slug !== next.slug && next.history) {
					const rebasedHistory = rebaseRenamedCampaignHistory(
						next.history,
						next.archive.bundle,
						previous.slug,
						next.slug,
					);
					if (rebasedHistory) {
						await repository.writeCampaign(next.slug, rebasedHistory);
						nextForSnapshot = { ...next, history: rebasedHistory };
					}
				}
				const beforeKey = `${lifecycleIndex}-before-${String(previous?.slug || "campaign")}`;
				const afterKey = `${lifecycleIndex}-after-${String(next?.slug || "campaign")}`;
				const beforeLocation = previous
					? treeLocation("campaign-directory", previous.slug)
					: null;
				const afterLocation = next
					? treeLocation("campaign-directory", next.slug)
					: null;
				if (previous?.slug) {
					coveredCampaignRoots.add(String(previous.slug));
					lifecycleSlugs.add(String(previous.slug));
				}
				if (next?.slug) {
					coveredCampaignRoots.add(String(next.slug));
					lifecycleSlugs.add(String(next.slug));
				}
				changes.push({
					id: key,
					kind: "campaign-lifecycle",
					before: await writeLifecycleSnapshot(
						transactionId,
						beforeKey,
						previous,
						previous && beforeLocation
							? pendingTreeState(pending, beforeLocation)
							: null,
						pending,
					),
					after: await writeLifecycleSnapshot(
						transactionId,
						afterKey,
						nextForSnapshot,
						next && afterLocation
							? await currentTreeState(afterLocation)
							: null,
						pending,
					),
				});
				lifecycleIndex += 1;
				continue;
			}
			const sourceSlug = pending?.lifecycle?.sourceSlug;
			if (sourceSlug && String(previous.slug) === String(sourceSlug)) {
				const location = treeLocation("campaign-directory", sourceSlug);
				const beforeState = pendingTreeState(pending, location);
				const afterState = await currentTreeState(location);
				const treeChange = await buildFilesystemTreeChange(
					transactionId,
					changes.length,
					location,
					beforeState,
					afterState,
					pending,
				);
				if (treeChange) {
					changes.push(treeChange);
					coveredCampaignRoots.add(String(sourceSlug));
					continue;
				}
			}
			changes.push(
				...buildCampaignResourceChanges(
					previous.archive.bundle,
					next.archive.bundle,
					previous.slug,
					next.slug,
					{ includeAiResponses: true },
				),
			);
		}
		if (!pending?.lifecycle) return changes;

		const rootsAfter = (await repository.listLifecycleRoots()) as TreeLocation[];
		const beforeRootKeys = new Set(
			(pending?.lifecycle?.rootsBefore || []).map(treeLocationKey),
		);
		const afterRootKeys = new Set(rootsAfter.map(treeLocationKey));
		const changedRootKeys = new Set(
			[...beforeRootKeys, ...afterRootKeys].filter(
				(key) => beforeRootKeys.has(key) !== afterRootKeys.has(key),
			),
		);
		const sourceSlug = pending?.lifecycle?.sourceSlug;
		if (sourceSlug) {
			changedRootKeys.add(
				treeLocationKey(treeLocation("campaign-directory", sourceSlug)),
			);
			changedRootKeys.add(
				treeLocationKey(treeLocation("campaign-images", sourceSlug)),
			);
		}
		for (const slug of lifecycleSlugs) {
			changedRootKeys.add(
				treeLocationKey(treeLocation("campaign-images", slug)),
			);
		}
		if (
			pending?.operation === "campaign.delete" &&
			pending.params?.moveImagesToGeneral
		) {
			changedRootKeys.add(treeLocationKey(treeLocation("general-images")));
		}

		const locations = new Map<string, TreeLocation>();
		for (const location of [
			...(pending?.lifecycle?.rootsBefore || []),
			...rootsAfter,
		]) {
			locations.set(treeLocationKey(location), location);
		}
		if (sourceSlug) {
			for (const resource of [
				"campaign-directory",
				"campaign-images",
			] as const) {
				const location = treeLocation(resource, sourceSlug);
				locations.set(treeLocationKey(location), location);
			}
		}
		for (const slug of lifecycleSlugs) {
			const location = treeLocation("campaign-images", slug);
			locations.set(treeLocationKey(location), location);
		}
		locations.set(
			treeLocationKey(treeLocation("general-images")),
			treeLocation("general-images"),
		);

		for (const key of changedRootKeys) {
			const location = locations.get(key);
			if (!location) continue;
			if (
				location.resource === "campaign-directory" &&
				coveredCampaignRoots.has(String(location.campaignSlug))
			) {
				continue;
			}
			const beforeState = pendingTreeState(pending, location);
			const afterState = await currentTreeState(location);
			const treeChange = await buildFilesystemTreeChange(
				transactionId,
				changes.length,
				location,
				beforeState,
				afterState,
				pending,
			);
			if (treeChange) changes.push(treeChange);
		}
		changes.push(...buildApplicationExtrasChanges(beforeExtras, afterExtras));
		return changes;
	}

	async function purgeUnreachableTombstones(
		previousHistory: HistoryDocument,
		nextHistory: HistoryDocument,
	): Promise<void> {
		const retained = transactionIds(nextHistory);
		for (const id of transactionIds(previousHistory)) {
			if (!retained.has(id)) await repository.removeTombstones(id);
		}
	}

	async function beginCampaign(
		slug: string,
		operation: string,
		params?: Record<string, unknown>,
	): Promise<BeginCampaignContext> {
		const release = await acquire(slug);
		let pending: PendingContextState | undefined;
		try {
			if ((await checkApplicationHistory()).restoring) {
				throw historyConflict(
					"Finish the application history restoration before editing a campaign.",
				);
			}
			const history = await recoverCampaignPending(slug);
			const before = await captureCampaign(slug);
			pending = await createPending(
				"campaign",
				`campaign-${slug}`,
				operation,
				params,
				before,
			);
			await repository.writeCampaign(
				slug,
				beginHistoryTransaction(history, pending),
			);
			return { kind: "campaign", slug, before, pending, release };
		} catch (error) {
			await removePendingSnapshot(pending).catch(() => {});
			release();
			throw error;
		}
	}

	async function beginApplication(
		operation: string,
		params?: Record<string, unknown>,
	): Promise<BeginApplicationContext> {
		const release = await acquire();
		let pending: PendingContextState | undefined;
		try {
			const history = await recoverApplicationPending();
			if (history.restoring) {
				throw historyConflict(
					"Finish the pending application history restoration first.",
				);
			}
			for (const slug of await storage.listExportableCampaignSlugs()) {
				if ((await recoverCampaignPending(slug)).restoring) {
					throw historyConflict(
						"Finish the pending campaign history restoration first.",
					);
				}
			}
			const captureMode =
				operation === "campaign.reorder" ? "metadata" : "full";
			const before = await captureApplication(captureMode);
			const beforeExtras =
				captureMode === "full" ? await captureApplicationExtras() : null;
			pending = await createPending(
				"application",
				"application",
				operation,
				params,
				before,
				{ captureMode, appExtrasBefore: beforeExtras },
			);
			pending.lifecycle = await capturePendingLifecycleTrees(pending);
			await repository.writeApplication(
				beginHistoryTransaction(history, pending),
			);
			return {
				kind: "application",
				before,
				beforeExtras,
				captureMode,
				pending,
				release,
			};
		} catch (error) {
			await removePendingSnapshot(pending).catch(() => {});
			release();
			throw error;
		}
	}

	async function finishCampaign(
		context: BeginCampaignContext,
		failed = false,
	): Promise<void> {
		try {
			const after = await captureCampaign(context.slug);
			const changes = buildCampaignResourceChanges(
				context.before,
				after,
				context.slug,
			);
			let history = await repository.readCampaign(context.slug);
			history =
				changes.length === 0
					? clearPendingHistoryTransaction(history)
					: commitHistoryTransaction(
							history,
							createTransaction(
								context.pending,
								changes,
								failed ? "partial" : "committed",
							),
						);
			await repository.writeCampaign(context.slug, history);
			await removePendingSnapshot(context.pending).catch(() => {});
		} finally {
			context.release();
		}
	}

	async function finishApplication(
		context: BeginApplicationContext,
		failed = false,
	): Promise<void> {
		try {
			const after = await captureApplication(context.captureMode);
			const afterExtras =
				context.captureMode === "full"
					? await captureApplicationExtras()
					: null;
			let history = await repository.readApplication();
			const previousHistory = history;
			const changes = await buildApplicationChanges(
				context.pending.id,
				context.before,
				after,
				context.pending,
				context.beforeExtras ?? context.pending.appExtrasBefore ?? null,
				afterExtras,
			);
			history =
				changes.length === 0
					? clearPendingHistoryTransaction(history)
					: commitHistoryTransaction(
							history,
							createTransaction(
								context.pending,
								changes,
								failed ? "partial" : "committed",
							),
						);
			await repository.writeApplication(history);
			await removePendingSnapshot(context.pending).catch(() => {});
			await purgeUnreachableTombstones(previousHistory, history);
		} finally {
			context.release();
		}
	}

	async function recoverCampaignPending(slug: string): Promise<HistoryDocument> {
		let history = await repository.readCampaign(slug);
		if (!history.pending) return history;
		const pending = history.pending as unknown as PendingContextState;
		const before = (await readPendingBefore(
			pending,
		)) as CampaignBundleSnapshot | null;
		const after = await captureCampaign(slug);
		const changes = buildCampaignResourceChanges(before, after, slug);
		history =
			changes.length === 0
				? clearPendingHistoryTransaction(history)
				: commitHistoryTransaction(
						history,
						createTransaction(pending, changes, "interrupted"),
					);
		await repository.writeCampaign(slug, history);
		await removePendingSnapshot(pending).catch(() => {});
		return history;
	}

	async function recoverApplicationPending(): Promise<HistoryDocument> {
		let history = await repository.readApplication();
		if (!history.pending) return history;
		const pending = history.pending as unknown as PendingContextState;
		const before = (await readPendingBefore(
			pending,
		)) as ApplicationCampaignSnapshot[];
		const after = await captureApplication(pending.captureMode || "full");
		const beforeExtras = pending.appExtrasBefore ?? null;
		const afterExtras =
			beforeExtras && (pending.captureMode || "full") === "full"
				? await captureApplicationExtras()
				: null;
		const changes = await buildApplicationChanges(
			pending.id,
			before,
			after,
			pending,
			beforeExtras,
			afterExtras,
		);
		history =
			changes.length === 0
				? clearPendingHistoryTransaction(history)
				: commitHistoryTransaction(
						history,
						createTransaction(pending, changes, "interrupted"),
					);
		await repository.writeApplication(history);
		await removePendingSnapshot(pending).catch(() => {});
		return history;
	}

	function historyConflict(message: string): HttpError {
		const error = new Error(message) as HttpError;
		error.status = 409;
		return error;
	}

	function locationsEqual(
		left: ResourceLocation | null,
		right: ResourceLocation | null,
	): boolean {
		return valuesEqual(left, right);
	}

	async function validateResourceChange(
		change: ResourceChange,
		expectedSide: PatchSide,
		targetSide: PatchSide,
	) {
		const expectedLocation =
			expectedSide === "before" ? change.beforeLocation : change.afterLocation;
		const targetLocation =
			targetSide === "before" ? change.beforeLocation : change.afterLocation;
		const readLocation = expectedLocation || targetLocation;
		const current = readLocation
			? await repository.readResource(readLocation)
			: undefined;
		const exists = current !== undefined;
		const expectedHash =
			expectedSide === "before" ? change.beforeHash : change.afterHash;
		if (
			change.resource !== "app-settings" &&
			historyValueHash(current, exists) !== expectedHash
		) {
			throw historyConflict("Resource changed after this history entry.");
		}
		if (!validateJsonPatches(current, change.patches || [], expectedSide)) {
			throw historyConflict("Resource no longer matches this history entry.");
		}
		const currentId =
			current && typeof current === "object"
				? (current as Record<string, unknown>).id
				: undefined;
		if (
			expectedLocation &&
			currentId !== null &&
			currentId !== undefined &&
			String(currentId) !== String(change.stableId)
		) {
			throw historyConflict("History resource identity has changed.");
		}
		if (
			targetLocation &&
			!locationsEqual(expectedLocation, targetLocation) &&
			(await repository.resourceExists(targetLocation))
		) {
			throw historyConflict("History resource destination already exists.");
		}
		return { change, current, expectedLocation, targetLocation, targetSide };
	}

	async function validateActiveMovedResourceChange(
		change: ResourceChange,
		expectedSide: PatchSide,
		targetSide: PatchSide,
	) {
		const sourceLocation =
			expectedSide === "before" ? change.beforeLocation : change.afterLocation;
		const targetLocation =
			targetSide === "before" ? change.beforeLocation : change.afterLocation;
		if (
			!sourceLocation ||
			!targetLocation ||
			locationsEqual(sourceLocation, targetLocation) ||
			(await repository.resourceExists(sourceLocation))
		) {
			throw historyConflict("Active history resource cannot be resumed.");
		}
		const current = await repository.readResource(targetLocation);
		const exists = current !== undefined;
		const expectedHash =
			expectedSide === "before" ? change.beforeHash : change.afterHash;
		if (
			historyValueHash(current, exists) !== expectedHash ||
			!validateJsonPatches(current, change.patches || [], expectedSide)
		) {
			throw historyConflict("Active history resource is in an unknown state.");
		}
		const currentId =
			current && typeof current === "object"
				? (current as Record<string, unknown>).id
				: undefined;
		if (
			currentId !== null &&
			currentId !== undefined &&
			String(currentId) !== String(change.stableId)
		) {
			throw historyConflict("History resource identity has changed.");
		}
		return {
			change,
			current,
			expectedLocation: targetLocation,
			targetLocation,
			targetSide,
		};
	}

	async function applyValidatedResourceChange(state: {
		change: ResourceChange;
		current: unknown;
		expectedLocation: ResourceLocation | null;
		targetLocation: ResourceLocation | null;
		targetSide: PatchSide;
	}): Promise<void> {
		const { change, current, expectedLocation, targetLocation, targetSide } =
			state;
		const targetExists = Boolean(targetLocation);
		const targetValue = applyJsonPatches(
			current,
			change.patches || [],
			targetSide,
		);
		const targetHash =
			targetSide === "before" ? change.beforeHash : change.afterHash;
		if (
			change.resource !== "app-settings" &&
			historyValueHash(targetValue, targetExists) !== targetHash
		) {
			throw historyConflict(
				"History patch does not produce the expected resource.",
			);
		}
		if (!targetLocation) {
			if (expectedLocation) await repository.removeResource(expectedLocation);
			return;
		}
		if (!expectedLocation) {
			await repository.writeResource(targetLocation, targetValue);
			return;
		}
		if (!locationsEqual(expectedLocation, targetLocation)) {
			await repository.moveResource(expectedLocation, targetLocation);
		}
		await repository.writeResource(targetLocation, targetValue);
	}

	async function validateLifecycleChange(
		change: LifecycleChange,
		expectedSide: PatchSide,
		targetSide: PatchSide,
		snapshots: {
			byIdentity: Map<string, ApplicationCampaignSnapshot>;
			bySlug: Map<string, ApplicationCampaignSnapshot>;
			ambiguousIds?: ReadonlySet<string>;
		},
	) {
		const expected = change[expectedSide];
		const target = change[targetSide];
		if (
			change.id.startsWith("id:") &&
			snapshots.ambiguousIds?.has(change.id.slice("id:".length))
		) {
			throw historyConflict(
				"Multiple campaigns share this ID; cannot safely restore campaign lifecycle.",
			);
		}
		const actual = change.id.startsWith("slug:")
			? snapshots.bySlug.get(change.id.slice("slug:".length)) || null
			: snapshots.byIdentity.get(change.id) || null;
		if (expected === null && actual !== null) {
			throw historyConflict("Application data changed after this history entry.");
		}
		if (expected !== null) {
			if (!actual || String(actual.slug) !== String(expected.slug)) {
				throw historyConflict(
					"Application data changed after this history entry.",
				);
			}
			const currentState = await repository.readTreeState(
				treeLocation("campaign-directory", expected.slug),
			);
			if (
				!currentState.exists ||
				currentState.fingerprint !== expected.fingerprint
			) {
				throw historyConflict("Campaign files changed after this history entry.");
			}
			if (
				historyValueHash(await repository.readCampaign(expected.slug)) !==
				expected.historyFingerprint
			) {
				throw historyConflict("Campaign has newer local history.");
			}
		}
		if (target?.slug && target.slug !== expected?.slug) {
			const collision = snapshots.bySlug.get(String(target.slug));
			const collisionState = await repository.readTreeState(
				treeLocation("campaign-directory", target.slug),
			);
			if ((collision && collision !== actual) || collisionState.exists) {
				throw historyConflict("Campaign destination already exists.");
			}
		}
		const expectedSnapshot = expected
			? ((await repository.readTombstone(
					expected.tombstone.transactionId,
					expected.tombstone.key,
					expected.snapshotFingerprint,
				)) as ApplicationCampaignSnapshot)
			: null;
		const expectedTree = expected
			? await repository.readTreeTombstone(
					expected.tree as Parameters<typeof repository.readTreeTombstone>[0],
				)
			: null;
		const targetSnapshot = target
			? ((await repository.readTombstone(
					target.tombstone.transactionId,
					target.tombstone.key,
					target.snapshotFingerprint,
				)) as ApplicationCampaignSnapshot)
			: null;
		const targetTree = target
			? await repository.readTreeTombstone(
					target.tree as Parameters<typeof repository.readTreeTombstone>[0],
				)
			: null;
		return {
			change,
			expected,
			target,
			expectedSnapshot,
			expectedTree,
			targetSnapshot,
			targetTree,
		};
	}

	async function validateActiveLifecycleChange(
		change: LifecycleChange,
		expectedSide: PatchSide,
		targetSide: PatchSide,
	) {
		const expected = change[expectedSide];
		const target = change[targetSide];
		const sourceLocation = expected
			? treeLocation("campaign-directory", expected.slug)
			: null;
		const targetLocation = target
			? treeLocation("campaign-directory", target.slug)
			: null;
		const sourceState = sourceLocation
			? await repository.readTreeState(sourceLocation)
			: { exists: false, fingerprint: null };
		const targetState = targetLocation
			? await repository.readTreeState(targetLocation)
			: { exists: false, fingerprint: null };
		if (sourceLocation && sourceState.exists) {
			throw historyConflict(
				"Active campaign restoration source is not recoverable.",
			);
		}
		if (
			targetLocation &&
			targetState.exists &&
			target &&
			targetState.fingerprint !== target.fingerprint
		) {
			throw historyConflict("Active campaign restoration target has changed.");
		}
		if (
			targetLocation &&
			targetState.exists &&
			target &&
			historyValueHash(await repository.readCampaign(target.slug)) !==
				target.historyFingerprint
		) {
			throw historyConflict(
				"Active campaign restoration has newer local history.",
			);
		}
		const expectedSnapshot = expected
			? ((await repository.readTombstone(
					expected.tombstone.transactionId,
					expected.tombstone.key,
					expected.snapshotFingerprint,
				)) as ApplicationCampaignSnapshot)
			: null;
		const expectedTree = expected
			? await repository.readTreeTombstone(
					expected.tree as Parameters<typeof repository.readTreeTombstone>[0],
				)
			: null;
		const targetSnapshot = target
			? ((await repository.readTombstone(
					target.tombstone.transactionId,
					target.tombstone.key,
					target.snapshotFingerprint,
				)) as ApplicationCampaignSnapshot)
			: null;
		const targetTree = target
			? await repository.readTreeTombstone(
					target.tree as Parameters<typeof repository.readTreeTombstone>[0],
				)
			: null;
		return {
			change,
			expected,
			target,
			expectedSnapshot,
			expectedTree,
			targetSnapshot,
			targetTree,
		};
	}

	async function applyValidatedLifecycleChange(
		state: Awaited<ReturnType<typeof validateLifecycleChange>>,
		restoreToken: string,
	): Promise<void> {
		const { expected, target } = state;
		await repository.restoreLifecycleTree(
			expected ? treeLocation("campaign-directory", expected.slug) : null,
			target ? treeLocation("campaign-directory", target.slug) : null,
			(target?.tree || null) as Parameters<
				typeof repository.restoreLifecycleTree
			>[2],
			restoreToken,
			target ? state.targetSnapshot?.history || undefined : undefined,
		);
	}

	async function validateFilesystemTreeChange(
		change: FilesystemTreeChange,
		expectedSide: PatchSide,
		targetSide: PatchSide,
	) {
		const expected = change[expectedSide];
		const target = change[targetSide];
		const current = await repository.readTreeState(change.location);
		if (
			Boolean(current.exists) !== Boolean(expected) ||
			(expected && current.fingerprint !== expected.fingerprint)
		) {
			throw historyConflict(
				"Filesystem resource changed after this history entry.",
			);
		}
		const expectedTree = expected
			? await repository.readTreeTombstone(
					expected.tombstone as Parameters<
						typeof repository.readTreeTombstone
					>[0],
				)
			: null;
		const targetTree = target
			? await repository.readTreeTombstone(
					target.tombstone as Parameters<
						typeof repository.readTreeTombstone
					>[0],
				)
			: null;
		return { change, expected, target, expectedTree, targetTree };
	}

	async function validateActiveFilesystemTreeChange(
		change: FilesystemTreeChange,
		targetSide: PatchSide,
	) {
		const target = change[targetSide];
		const current = await repository.readTreeState(change.location);
		if (current.exists) {
			throw historyConflict("Active filesystem restoration target has changed.");
		}
		const expected = change[targetSide === "before" ? "after" : "before"];
		const expectedTree = expected
			? await repository.readTreeTombstone(
					expected.tombstone as Parameters<
						typeof repository.readTreeTombstone
					>[0],
				)
			: null;
		const targetTree = target
			? await repository.readTreeTombstone(
					target.tombstone as Parameters<
						typeof repository.readTreeTombstone
					>[0],
				)
			: null;
		return { change, expected, target, expectedTree, targetTree };
	}

	async function applyValidatedFilesystemTreeChange(
		state: Awaited<ReturnType<typeof validateFilesystemTreeChange>>,
		restoreToken: string,
	): Promise<void> {
		await repository.restoreTree(
			state.change.location,
			(state.target?.tombstone || null) as Parameters<
				typeof repository.restoreTree
			>[1],
			restoreToken,
		);
	}

	async function applyCampaignHistory(
		slug: string,
		direction: "undo" | "redo",
		expectedRevision?: number,
	) {
		const release = await acquire(slug);
		try {
			const history = await recoverCampaignPending(slug);
			const prepared = prepareHistoryRestore(history, direction, expectedRevision);
			if (!prepared.transaction) {
				return {
					history: getHistoryStatus(history),
					transaction: null,
					focus: null,
				};
			}
			const expectedSide: PatchSide = direction === "undo" ? "after" : "before";
			const targetSide: PatchSide = direction === "undo" ? "before" : "after";
			const retrying = Boolean(history.restoring);
			let progressHistory = prepared.history;
			const completed = new Set(progressHistory.restoring?.completed || []);
			const validated = new Map<
				number,
				Awaited<ReturnType<typeof validateResourceChange>>
			>();
			const changes = (prepared.transaction.changes || []) as HistoryChange[];
			for (const [index, change] of changes.entries()) {
				if (change.kind !== "json-resource") {
					throw historyConflict("Unsupported campaign history entry.");
				}
				if (completed.has(index)) {
					await validateResourceChange(change, targetSide, expectedSide);
					continue;
				}
				try {
					validated.set(
						index,
						await validateResourceChange(change, expectedSide, targetSide),
					);
				} catch (error) {
					const httpError = error as HttpError;
					if (!retrying || httpError.status !== 409) throw error;
					try {
						await validateResourceChange(change, targetSide, expectedSide);
						completed.add(index);
						progressHistory = markHistoryRestoreChange(progressHistory, index);
					} catch {
						if (history.restoring?.active !== index) throw error;
						validated.set(
							index,
							await validateActiveMovedResourceChange(
								change,
								expectedSide,
								targetSide,
							),
						);
					}
				}
			}
			await repository.writeCampaign(slug, progressHistory);
			for (const [index, state] of validated) {
				if (completed.has(index)) continue;
				progressHistory = markHistoryRestoreActive(progressHistory, index);
				await repository.writeCampaign(slug, progressHistory);
				await applyValidatedResourceChange(state);
				progressHistory = markHistoryRestoreChange(progressHistory, index);
				await repository.writeCampaign(slug, progressHistory);
			}
			const transition = createHistoryTransition(
				progressHistory,
				direction,
				expectedRevision,
			);
			await repository.writeCampaign(slug, transition.history);
			return {
				history: getHistoryStatus(transition.history),
				transaction: transactionSummary(prepared.transaction),
				currentSlug: slug,
				focus: historyFocusTarget(prepared.transaction, targetSide),
			};
		} finally {
			release();
		}
	}

	async function applyApplicationHistory(
		direction: "undo" | "redo",
		expectedRevision?: number,
	) {
		const release = await acquire();
		try {
			const history = await recoverApplicationPending();
			const prepared = prepareHistoryRestore(history, direction, expectedRevision);
			if (!prepared.transaction) {
				return {
					history: getHistoryStatus(history),
					transaction: null,
					focus: null,
				};
			}
			const expectedSide: PatchSide = direction === "undo" ? "after" : "before";
			const targetSide: PatchSide = direction === "undo" ? "before" : "after";
			const retrying = Boolean(history.restoring);
			let progressHistory = prepared.history;
			const completed = new Set(progressHistory.restoring?.completed || []);
			const changes = (prepared.transaction.changes || []) as HistoryChange[];
			const needsLifecycleSnapshot = changes.some(
				(change) => change.kind === "campaign-lifecycle",
			);
			const current = needsLifecycleSnapshot
				? await captureApplication("metadata")
				: [];
			const ambiguousIds = collectAmbiguousCampaignIds(current);
			const snapshots = {
				byIdentity: indexApplicationSnapshot(current, ambiguousIds),
				bySlug: indexApplicationSnapshotBySlug(current),
				ambiguousIds,
			};
			type ValidatedItem =
				| {
						kind: "lifecycle";
						state: Awaited<ReturnType<typeof validateLifecycleChange>>;
				  }
				| {
						kind: "resource";
						state: Awaited<ReturnType<typeof validateResourceChange>>;
				  }
				| {
						kind: "tree";
						state: Awaited<ReturnType<typeof validateFilesystemTreeChange>>;
				  };
			const validated = new Map<number, ValidatedItem>();
			for (const [index, change] of changes.entries()) {
				const validate = async (
					sourceSide: PatchSide,
					destinationSide: PatchSide,
				): Promise<ValidatedItem> => {
					if (change.kind === "campaign-lifecycle") {
						return {
							kind: "lifecycle",
							state: await validateLifecycleChange(
								change,
								sourceSide,
								destinationSide,
								snapshots,
							),
						};
					}
					if (change.kind === "json-resource") {
						return {
							kind: "resource",
							state: await validateResourceChange(
								change,
								sourceSide,
								destinationSide,
							),
						};
					}
					if (change.kind === "filesystem-tree") {
						return {
							kind: "tree",
							state: await validateFilesystemTreeChange(
								change,
								sourceSide,
								destinationSide,
							),
						};
					}
					throw historyConflict("Unsupported application history entry.");
				};
				if (completed.has(index)) {
					await validate(targetSide, expectedSide);
					continue;
				}
				try {
					validated.set(index, await validate(expectedSide, targetSide));
				} catch (error) {
					const httpError = error as HttpError;
					if (!retrying || httpError.status !== 409) throw error;
					try {
						await validate(targetSide, expectedSide);
						completed.add(index);
						progressHistory = markHistoryRestoreChange(progressHistory, index);
					} catch {
						if (history.restoring?.active !== index) throw error;
						if (change.kind === "campaign-lifecycle") {
							validated.set(index, {
								kind: "lifecycle",
								state: await validateActiveLifecycleChange(
									change,
									expectedSide,
									targetSide,
								),
							});
						} else if (change.kind === "filesystem-tree") {
							validated.set(index, {
								kind: "tree",
								state: await validateActiveFilesystemTreeChange(
									change,
									targetSide,
								),
							});
						} else if (change.kind === "json-resource") {
							validated.set(index, {
								kind: "resource",
								state: await validateActiveMovedResourceChange(
									change,
									expectedSide,
									targetSide,
								),
							});
						} else {
							throw error;
						}
					}
				}
			}
			await repository.writeApplication(progressHistory);
			for (const [index, item] of validated) {
				if (completed.has(index)) continue;
				progressHistory = markHistoryRestoreActive(progressHistory, index);
				await repository.writeApplication(progressHistory);
				const restoreToken = `${prepared.transaction.id}-${direction}-${index}`;
				if (item.kind === "lifecycle") {
					await applyValidatedLifecycleChange(item.state, restoreToken);
				} else if (item.kind === "tree") {
					await applyValidatedFilesystemTreeChange(item.state, restoreToken);
				} else {
					await applyValidatedResourceChange(item.state);
				}
				progressHistory = markHistoryRestoreChange(progressHistory, index);
				await repository.writeApplication(progressHistory);
			}
			const transition = createHistoryTransition(
				progressHistory,
				direction,
				expectedRevision,
			);
			await repository.writeApplication(transition.history);
			await purgeUnreachableTombstones(
				progressHistory,
				transition.history,
			).catch(() => {});
			return {
				history: getHistoryStatus(transition.history),
				transaction: transactionSummary(prepared.transaction),
				currentSlug: restoredCampaignSlug(prepared.transaction, targetSide),
				focus: historyFocusTarget(prepared.transaction, targetSide),
			};
		} finally {
			release();
		}
	}

	// Application entries can outlive the campaign and its independent undo stack.
	// Read their immutable snapshots and patches without replaying current campaign data.
	async function getApplicationJournal(entryId?: string) {
		const release = await acquire();
		try {
			const history = await recoverApplicationPending();
			if (!entryId) return {
				past: history.past.map(journalSummary),
				future: history.future.map(journalSummary),
			};
			const entry = [...history.past, ...history.future].find(item => item.id === entryId);
			if (!entry || history.restoring) {
				throw historyConflict("Change history has been updated. Reload and try again.");
			}
			const resources: Array<Record<string, unknown>> = [];
			const preview = (tree?: TreeState) => tree?.exists
				? repository.readCampaignTreePreview(tree as Parameters<typeof repository.readCampaignTreePreview>[0])
				: null;
			for (const change of (entry.changes || []) as HistoryChange[]) {
				const id = entryId + ":" + resources.length;
				if (change.kind !== "json-resource") {
					if (change.kind === "filesystem-tree" && change.resource !== "campaign-directory") continue;
					const before = preview(change.kind === "campaign-lifecycle" ? change.before?.tree : change.before?.tombstone);
					const after = preview(change.kind === "campaign-lifecycle" ? change.after?.tree : change.after?.tombstone);
					if (before || after) resources.push({ id, kind: "campaign", label: after?.name || before?.name, before, after });
					continue;
				}
				const location = change.afterLocation || change.beforeLocation;
				const campaign = location?.campaignSlug;
				if (!campaign || change.resource === "ai-history") continue;
				const label = [campaign.replace(/[-_]+/g, " "), location?.fileName?.replace(/\.json$/i, "")].filter(Boolean).join(" · ");
				for (const patch of change.patches) {
					if (patch.kind === "array-order") continue;
					const type = location?.entityType || sessionEntityType(patch.path);
					const side = (key: PatchSide) => {
						if (patch.kind === "array-splice") {
							const items = patch[key].items;
							return items.length === 1 ? items[0] : items.length ? items : null;
						}
						if (!patch[key].exists) return null;
						const value = patch[key].value;
						return patch.path.length === 1 && typeof patch.path[0] === "string"
							? { [patch.path[0]]: value } : value;
					};
					resources.push({
						id: entryId + ":" + resources.length, campaign, label,
						kind: type ? "entity" : "campaign", type, contextLabel: label,
						before: side("before"), after: side("after"),
					});
				}
			}
			return { resources };
		} finally {
			release();
		}
	}

	async function getCampaignJournal(slug: string, entryId?: string) {
		const release = await acquire(slug);
		try {
			const history = await recoverCampaignPending(slug);
			if (!entryId) return {
				past: history.past.map(journalSummary),
				future: history.future.map(journalSummary),
			};
			const past = history.past.some(entry => entry.id === entryId);
			const stack = past ? history.past : history.future;
			const index = stack.findIndex(entry => entry.id === entryId);
			if (index < 0 || history.restoring) {
				throw historyConflict("Change history has been updated. Reload and try again.");
			}
			// Replay only the requested stack, keeping all intermediate writes in memory.
			const state = new Map<string, unknown>();
			const resources = [];
			for (const entry of stack.slice(0, index + 1)) {
				for (const change of (entry.changes || []) as HistoryChange[]) {
					if (change.kind !== "json-resource" || change.resource === "ai-history") continue;
					const source = past ? change.afterLocation : change.beforeLocation;
					const destination = past ? change.beforeLocation : change.afterLocation;
					const key = source && locationKey(source);
					const current = source && key
						? state.has(key) ? state.get(key) : await repository.readResource(source)
						: undefined;
					if (historyValueHash(current, current !== undefined) !== (past ? change.afterHash : change.beforeHash)) {
						throw historyConflict("Resource changed after this history entry.");
					}
					const next = applyJsonPatches(current, change.patches, past ? "before" : "after");
					if (key) state.set(key, undefined);
					if (destination) state.set(locationKey(destination), next);
					if (entry.id !== entryId) continue;
					const location = change.afterLocation || change.beforeLocation;
					resources.push({
						id: entryId + ":" + resources.length,
						kind: change.resource === "campaign-meta" ? "campaign" : change.resource,
						type: location?.entityType,
						label: location?.entitySlug || location?.fileName || slug,
						campaign: slug,
						before: (past ? next : current) ?? null,
						after: (past ? current : next) ?? null,
					});
				}
			}
			return { resources };
		} finally {
			release();
		}
	}

	async function getCampaignStatus(slug: string) {
		const release = await acquire(slug);
		try {
			return getHistoryStatus(await recoverCampaignPending(slug));
		} finally {
			release();
		}
	}

	async function getApplicationStatus() {
		const release = await acquire();
		try {
			return getHistoryStatus(await recoverApplicationPending());
		} finally {
			release();
		}
	}

	async function clearCampaignHistory(slug: string) {
		const release = await acquire(slug);
		try {
			await repository.removeCampaign(slug);
		} finally {
			release();
		}
	}

	async function clearApplicationHistory() {
		const release = await acquire();
		try {
			await repository.removeApplication();
		} finally {
			release();
		}
	}

	async function clearAllHistory() {
		const release = await acquire();
		try {
			await repository.removeApplication();
			const slugs = (await storage.listExportableCampaignSlugs()).filter(
				(slug) => !isLifecycleRestoreArtifactSlug(slug),
			);
			for (const slug of slugs) {
				await repository.removeCampaign(slug);
			}
			await repository.removeAllPending();
		} finally {
			release();
		}
	}

	return Object.freeze({
		applyApplicationHistory,
		applyCampaignHistory,
		beginApplication,
		beginCampaign,
		finishApplication,
		finishCampaign,
		clearAllHistory,
		clearApplicationHistory,
		clearCampaignHistory,
		getApplicationJournal,
		getApplicationStatus,
		getCampaignJournal,
		getCampaignStatus,
	});
}

export type HistoryService = ReturnType<typeof createHistoryService>;

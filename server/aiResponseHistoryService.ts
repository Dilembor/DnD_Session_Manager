import path from "node:path";
import storage from "./storage.ts";
import { stripUpdatedAtFields } from "./storage/paths.ts";
import { createChatPlanJournal } from "./modules/ai/infrastructure/chatPlanJournal.ts";
import { formatGeneratedContentForHistory } from "./aiHistoryService.ts";
import { buildAiChangeSummary } from "./ai/aiChangeSummary.ts";

type JsonRecord = Record<string, unknown>;

export interface AiChangeResource {
	id: string;
	kind: string;
	campaign?: string;
	fileName?: string;
	type?: string;
	slug?: string;
	name?: string;
	label: string;
	before: unknown;
	after: unknown;
	ids?: string[];
	names?: string[];
	applyState?: string;
	appliedAt?: string | null;
	[key: string]: unknown;
}

interface CampaignBundleSession {
	fileName: string;
	content: JsonRecord;
}

interface CampaignBundle {
	meta?: JsonRecord | null;
	sessions?: CampaignBundleSession[];
	entities?: Record<string, JsonRecord[]>;
}

interface AiResponsePath {
	campaign?: string;
	session?: string;
	encounter?: unknown;
}

interface AiResponseEntry extends JsonRecord {
	id: string | number;
	path?: AiResponsePath;
	applyState?: string;
	retryPayload?: JsonRecord | null;
	changes?: {
		resources?: AiChangeResource[];
		summary?: unknown;
	};
}

interface StatusError extends Error {
	status?: number;
	code?: string;
}

function cloneSnapshotValue<T>(value: T): T | null {
	if (value === undefined) return null;
	return JSON.parse(JSON.stringify(value)) as T;
}

function snapshotValueChanged(before: unknown, after: unknown): boolean {
	return JSON.stringify(before ?? null) !== JSON.stringify(after ?? null);
}

function getEntityResourceLabel(
	campaignSlug: string,
	type: string,
	slug: string,
): string {
	return `${campaignSlug}/${type}/${slug}/info.json`;
}

function getCustomMonsterId(monster: JsonRecord | null | undefined): string {
	return String(monster?.id || "").trim();
}

function getCustomMonsterNameKey(
	monster: JsonRecord | null | undefined,
): string {
	return String(monster?.name || "")
		.trim()
		.toLowerCase();
}

function getCustomMonsterLabel(
	monster: JsonRecord | null | undefined,
	fallbackName = "",
): string {
	return String(monster?.name || fallbackName || "custom-monster").trim();
}

function isCustomMonsterRecord(monster: unknown): monster is JsonRecord {
	return Boolean(monster && typeof monster === "object");
}

function getCustomMonsterRecordList(monsters: unknown): JsonRecord[] {
	return (Array.isArray(monsters) ? monsters : []).filter(
		isCustomMonsterRecord,
	);
}

function createCustomMonsterIndex(
	monsters: JsonRecord[],
	getKey: (monster: JsonRecord) => string,
): Map<string, JsonRecord> {
	return new Map(
		monsters
			.filter((monster) => getKey(monster))
			.map((monster) => [getKey(monster), monster]),
	);
}

function createUnmatchedCustomMonsterNameIndex(
	monsters: JsonRecord[],
	matched: Set<JsonRecord>,
): Map<string, JsonRecord> {
	return new Map(
		monsters
			.filter(
				(monster) =>
					!matched.has(monster) && getCustomMonsterNameKey(monster),
			)
			.map((monster) => [getCustomMonsterNameKey(monster), monster]),
	);
}

function getOrderedCustomMonsterKeys(
	beforeIndex: Map<string, JsonRecord>,
	afterIndex: Map<string, JsonRecord>,
): Set<string> {
	return new Set([...beforeIndex.keys(), ...afterIndex.keys()]);
}

function getIndexedCustomMonster(
	index: Map<string, JsonRecord>,
	key: string,
): JsonRecord | null {
	return index.get(key) || null;
}

function addMatchedCustomMonster(
	matched: Set<JsonRecord>,
	monster: JsonRecord | null,
): void {
	if (monster) matched.add(monster);
}

function getCustomMonsterChangeId(
	before: JsonRecord | null,
	after: JsonRecord | null,
	fallbackKey: string,
): string {
	return (
		getCustomMonsterId(after) ||
		getCustomMonsterId(before) ||
		getCustomMonsterNameKey(after || before) ||
		fallbackKey
	);
}

function createCustomMonsterChangeResource(
	before: JsonRecord | null,
	after: JsonRecord | null,
	fallbackKey: string,
): AiChangeResource {
	const monsterId = getCustomMonsterChangeId(before, after, fallbackKey);
	const name = getCustomMonsterLabel(after || before, fallbackKey);
	return {
		id: `custom-monster:${monsterId}`,
		kind: "custom-monster",
		campaign: "bestiary",
		name,
		label: `data/custom-bestiary.json / ${name}`,
		before: cloneSnapshotValue(before),
		after: cloneSnapshotValue(after),
	};
}

function pushCustomMonsterChangeResource(
	resources: AiChangeResource[],
	before: JsonRecord | null,
	after: JsonRecord | null,
	fallbackKey: string,
): void {
	if (!snapshotValueChanged(before, after)) return;
	resources.push(
		createCustomMonsterChangeResource(before, after, fallbackKey),
	);
}

function collectIdMatchedCustomMonsterChanges({
	beforeIndex,
	afterIndex,
	matchedBefore,
	matchedAfter,
	resources,
}: {
	beforeIndex: Map<string, JsonRecord>;
	afterIndex: Map<string, JsonRecord>;
	matchedBefore: Set<JsonRecord>;
	matchedAfter: Set<JsonRecord>;
	resources: AiChangeResource[];
}): void {
	for (const key of getOrderedCustomMonsterKeys(beforeIndex, afterIndex)) {
		const before = getIndexedCustomMonster(beforeIndex, key);
		const after = getIndexedCustomMonster(afterIndex, key);
		addMatchedCustomMonster(matchedBefore, before);
		addMatchedCustomMonster(matchedAfter, after);
		pushCustomMonsterChangeResource(resources, before, after, key);
	}
}

function collectNameMatchedCustomMonsterChanges(
	beforeIndex: Map<string, JsonRecord>,
	afterIndex: Map<string, JsonRecord>,
	resources: AiChangeResource[],
): void {
	for (const key of getOrderedCustomMonsterKeys(beforeIndex, afterIndex)) {
		pushCustomMonsterChangeResource(
			resources,
			getIndexedCustomMonster(beforeIndex, key),
			getIndexedCustomMonster(afterIndex, key),
			key,
		);
	}
}

function getCustomMonsterResourceSortKey(resource: AiChangeResource): string {
	return String(resource.label || resource.id || "");
}

function compareCustomMonsterResources(
	first: AiChangeResource,
	second: AiChangeResource,
): number {
	return getCustomMonsterResourceSortKey(first).localeCompare(
		getCustomMonsterResourceSortKey(second),
	);
}

function buildCustomMonsterChangeResources(
	beforeMonsters: unknown = [],
	afterMonsters: unknown = [],
): AiChangeResource[] {
	const beforeList = getCustomMonsterRecordList(beforeMonsters);
	const afterList = getCustomMonsterRecordList(afterMonsters);
	const beforeById = createCustomMonsterIndex(beforeList, getCustomMonsterId);
	const afterById = createCustomMonsterIndex(afterList, getCustomMonsterId);
	const matchedBefore = new Set<JsonRecord>();
	const matchedAfter = new Set<JsonRecord>();
	const resources: AiChangeResource[] = [];
	collectIdMatchedCustomMonsterChanges({
		beforeIndex: beforeById,
		afterIndex: afterById,
		matchedBefore,
		matchedAfter,
		resources,
	});
	const beforeByName = createUnmatchedCustomMonsterNameIndex(
		beforeList,
		matchedBefore,
	);
	const afterByName = createUnmatchedCustomMonsterNameIndex(
		afterList,
		matchedAfter,
	);
	collectNameMatchedCustomMonsterChanges(beforeByName, afterByName, resources);
	resources.sort(compareCustomMonsterResources);
	return resources;
}

function getRandomTableRecordId(table: unknown): string {
	if (!table || typeof table !== "object") return "";
	return String((table as JsonRecord).id || "").trim();
}

function buildRandomTableChangeResources(
	beforeTables: unknown = [],
	afterTables: unknown = [],
): AiChangeResource[] {
	const beforeList = (Array.isArray(beforeTables) ? beforeTables : []).filter(
		(item): item is JsonRecord => Boolean(item && typeof item === "object"),
	);
	const afterList = (Array.isArray(afterTables) ? afterTables : []).filter(
		(item): item is JsonRecord => Boolean(item && typeof item === "object"),
	);
	const beforeById = new Map<string, JsonRecord>();
	for (const table of beforeList) {
		const id = getRandomTableRecordId(table);
		if (id) beforeById.set(id, table);
	}
	const afterById = new Map<string, JsonRecord>();
	for (const table of afterList) {
		const id = getRandomTableRecordId(table);
		if (id) afterById.set(id, table);
	}
	const allIds = new Set([...beforeById.keys(), ...afterById.keys()]);
	const resources: AiChangeResource[] = [];
	for (const id of allIds) {
		const before = beforeById.get(id) ?? null;
		const after = afterById.get(id) ?? null;
		if (!snapshotValueChanged(before, after)) continue;
		const name = String(after?.name || before?.name || id).trim();
		resources.push({
			id: `random-table:${id}`,
			kind: "random-table",
			name,
			label: name,
			before: cloneSnapshotValue(before),
			after: cloneSnapshotValue(after),
		});
	}
	resources.sort((a, b) => String(a.label).localeCompare(String(b.label)));
	return resources;
}

function getEncounterTemplateRecordId(template: unknown): string {
	if (!template || typeof template !== "object") return "";
	return String((template as JsonRecord).id || "").trim();
}

function buildEncounterTemplateChangeResources(
	beforeTemplates: unknown = [],
	afterTemplates: unknown = [],
): AiChangeResource[] {
	const beforeList = (Array.isArray(beforeTemplates) ? beforeTemplates : []).filter(
		(item): item is JsonRecord => Boolean(item && typeof item === "object"),
	);
	const afterList = (Array.isArray(afterTemplates) ? afterTemplates : []).filter(
		(item): item is JsonRecord => Boolean(item && typeof item === "object"),
	);
	const beforeById = new Map<string, JsonRecord>();
	for (const template of beforeList) {
		const id = getEncounterTemplateRecordId(template);
		if (id) beforeById.set(id, template);
	}
	const afterById = new Map<string, JsonRecord>();
	for (const template of afterList) {
		const id = getEncounterTemplateRecordId(template);
		if (id) afterById.set(id, template);
	}
	const allIds = new Set([...beforeById.keys(), ...afterById.keys()]);
	const resources: AiChangeResource[] = [];
	for (const id of allIds) {
		const before = beforeById.get(id) ?? null;
		const after = afterById.get(id) ?? null;
		if (!snapshotValueChanged(before, after)) continue;
		const name = String(after?.name || before?.name || id).trim();
		resources.push({
			id: `encounter-template:${id}`,
			kind: "encounter-template",
			name,
			label: name,
			before: cloneSnapshotValue(before),
			after: cloneSnapshotValue(after),
		});
	}
	resources.sort((a, b) => String(a.label).localeCompare(String(b.label)));
	return resources;
}

function pushAiChange(
	resources: AiChangeResource[],
	resource: AiChangeResource,
): void {
	if (!snapshotValueChanged(resource.before, resource.after)) return;
	resources.push({
		...resource,
		before: cloneSnapshotValue(resource.before),
		after: cloneSnapshotValue(resource.after),
	});
}

function createEmptyAiChangeSet(): {
	resources: AiChangeResource[];
	summary: unknown;
} {
	const resources: AiChangeResource[] = [];
	return { resources, summary: buildAiChangeSummary(resources) };
}

function createCampaignChangeResource(
	beforeBundle: CampaignBundle,
	afterBundle: CampaignBundle,
	campaignSlug: string,
): AiChangeResource {
	return {
		id: `campaign:${campaignSlug}`,
		kind: "campaign",
		campaign: campaignSlug,
		label: `${campaignSlug}/_campaign.json`,
		before: beforeBundle.meta ?? null,
		after: afterBundle.meta ?? null,
	};
}

function createResourceIndex<TItem, TValue>(
	items: TItem[],
	getKey: (item: TItem) => string,
	getValue: (item: TItem) => TValue,
): Map<string, TValue> {
	return new Map(items.map((item) => [getKey(item), getValue(item)]));
}

function createSessionIndex(bundle: CampaignBundle): Map<string, JsonRecord> {
	return createResourceIndex(
		bundle.sessions || [],
		(session) => session.fileName,
		(session) => session.content,
	);
}

function createEntityIndex(
	bundle: CampaignBundle,
	type: string,
): Map<string, JsonRecord> {
	return createResourceIndex(
		bundle.entities?.[type] || [],
		(entity) => String(entity.slug || ""),
		(entity) => entity,
	);
}

function getCombinedResourceKeys<TValue>(
	beforeIndex: Map<string, TValue>,
	afterIndex: Map<string, TValue>,
): Set<string> {
	return new Set([...beforeIndex.keys(), ...afterIndex.keys()]);
}

function getIndexedSnapshot<TValue>(
	index: Map<string, TValue>,
	key: string,
): TValue | null {
	return index.has(key) ? (index.get(key) ?? null) : null;
}

function appendIndexedChanges<TValue>({
	resources,
	beforeIndex,
	afterIndex,
	createResource,
}: {
	resources: AiChangeResource[];
	beforeIndex: Map<string, TValue>;
	afterIndex: Map<string, TValue>;
	createResource: (
		key: string,
		before: TValue | null,
		after: TValue | null,
	) => AiChangeResource;
}): void {
	for (const key of getCombinedResourceKeys(beforeIndex, afterIndex)) {
		pushAiChange(
			resources,
			createResource(
				key,
				getIndexedSnapshot(beforeIndex, key),
				getIndexedSnapshot(afterIndex, key),
			),
		);
	}
}

function createSessionChangeResource(
	fileName: string,
	before: JsonRecord | null,
	after: JsonRecord | null,
	campaignSlug: string,
): AiChangeResource {
	return {
		id: `session:${fileName}`,
		kind: "session",
		campaign: campaignSlug,
		fileName,
		label: `${campaignSlug}/sessions/${fileName}`,
		before,
		after,
	};
}

function appendSessionChanges(
	resources: AiChangeResource[],
	beforeBundle: CampaignBundle,
	afterBundle: CampaignBundle,
	campaignSlug: string,
): void {
	appendIndexedChanges({
		resources,
		beforeIndex: createSessionIndex(beforeBundle),
		afterIndex: createSessionIndex(afterBundle),
		createResource: (fileName, before, after) =>
			createSessionChangeResource(fileName, before, after, campaignSlug),
	});
}

function createEntityChangeResource(
	type: string,
	slug: string,
	before: JsonRecord | null,
	after: JsonRecord | null,
	campaignSlug: string,
): AiChangeResource {
	return {
		id: `entity:${type}:${slug}`,
		kind: "entity",
		campaign: campaignSlug,
		type,
		slug,
		label: getEntityResourceLabel(campaignSlug, type, slug),
		before,
		after,
	};
}

function appendEntityTypeChanges({
	resources,
	beforeBundle,
	afterBundle,
	campaignSlug,
	type,
}: {
	resources: AiChangeResource[];
	beforeBundle: CampaignBundle;
	afterBundle: CampaignBundle;
	campaignSlug: string;
	type: string;
}): void {
	appendIndexedChanges({
		resources,
		beforeIndex: createEntityIndex(beforeBundle, type),
		afterIndex: createEntityIndex(afterBundle, type),
		createResource: (slug, before, after) =>
			createEntityChangeResource(type, slug, before, after, campaignSlug),
	});
}

function appendEntityChanges(
	resources: AiChangeResource[],
	beforeBundle: CampaignBundle,
	afterBundle: CampaignBundle,
	campaignSlug: string,
): void {
	for (const type of storage.ENTITY_TYPES) {
		appendEntityTypeChanges({
			resources,
			beforeBundle,
			afterBundle,
			campaignSlug,
			type,
		});
	}
}

function sortAiChangeResources(resources: AiChangeResource[]): void {
	resources.sort((a, b) => a.label.localeCompare(b.label));
}

function createAiChangeSet(resources: AiChangeResource[]): {
	resources: AiChangeResource[];
	summary: unknown;
} {
	sortAiChangeResources(resources);
	return {
		resources,
		summary: buildAiChangeSummary(resources),
	};
}

function buildAiChangeSet(
	beforeBundle: CampaignBundle | null | undefined,
	afterBundle: CampaignBundle | null | undefined,
	campaignSlug: string,
): { resources: AiChangeResource[]; summary: unknown } {
	if (!beforeBundle || !afterBundle) return createEmptyAiChangeSet();

	const resources: AiChangeResource[] = [];
	pushAiChange(
		resources,
		createCampaignChangeResource(beforeBundle, afterBundle, campaignSlug),
	);
	appendSessionChanges(resources, beforeBundle, afterBundle, campaignSlug);
	appendEntityChanges(resources, beforeBundle, afterBundle, campaignSlug);
	return createAiChangeSet(resources);
}

async function buildParsedAiChanges(
	beforeApplyBundle: CampaignBundle | null | undefined,
	responsePath: AiResponsePath,
	extraChangeResources: AiChangeResource[] = [],
	previewBundle?: CampaignBundle,
): Promise<{ resources: AiChangeResource[]; summary: unknown }> {
	const campaignSlug = String(responsePath?.campaign || "");
	const afterApplyBundle =
		previewBundle ??
		(responsePath?.campaign === "bestiary"
			? beforeApplyBundle
			: ((await storage.exportCampaignBundle(
					campaignSlug,
				)) as unknown as CampaignBundle));
	const changes = buildAiChangeSet(
		beforeApplyBundle,
		afterApplyBundle,
		campaignSlug,
	);
	if (Array.isArray(extraChangeResources) && extraChangeResources.length > 0) {
		changes.resources.push(...extraChangeResources);
		changes.resources.sort((a, b) =>
			String(a.label || a.id || "").localeCompare(
				String(b.label || b.id || ""),
			),
		);
		changes.summary = buildAiChangeSummary(changes.resources);
	}
	return changes;
}

function buildParsedAiResponsePayload({
	generatedContent,
	path: responsePath,
	type,
	modelName,
	language,
	userInstructions,
	requestSnapshot,
	retryPayload,
	changes,
	applyState,
	appliedAt,
}: {
	generatedContent: unknown;
	path: AiResponsePath;
	type: unknown;
	modelName: unknown;
	language: unknown;
	userInstructions: unknown;
	requestSnapshot: unknown;
	retryPayload: unknown;
	changes: unknown;
	applyState: string;
	appliedAt: string | null;
}): JsonRecord {
	return {
		text: formatGeneratedContentForHistory(generatedContent),
		path: responsePath,
		type,
		modelName,
		language,
		userInstructions,
		request: requestSnapshot,
		retryPayload,
		changes,
		applyState,
		appliedAt,
	};
}

async function saveParsedAiResponse({
	beforeApplyBundle,
	generatedContent,
	path: responsePath,
	type,
	modelName,
	language,
	userInstructions,
	requestSnapshot,
	retryPayload = null,
	extraChangeResources = [],
}: {
	beforeApplyBundle?: CampaignBundle | Record<string, unknown>;
	generatedContent?: unknown;
	path?: AiResponsePath | Record<string, unknown>;
	type?: unknown;
	modelName?: unknown;
	language?: unknown;
	userInstructions?: unknown;
	requestSnapshot?: unknown;
	retryPayload?: unknown;
	extraChangeResources?: AiChangeResource[];
	[key: string]: unknown;
}): Promise<unknown> {
	const changes = await buildParsedAiChanges(
		beforeApplyBundle as CampaignBundle | undefined,
		(responsePath || {}) as AiResponsePath,
		extraChangeResources,
	);
	return storage.addAiResponse(
		buildParsedAiResponsePayload({
			generatedContent,
			path: (responsePath || {}) as AiResponsePath,
			type,
			modelName,
			language,
			userInstructions,
			requestSnapshot,
			retryPayload,
			changes,
			applyState: "applied",
			appliedAt: new Date().toISOString(),
		}),
	);
}

async function saveDraftParsedAiResponse({
	beforeApplyBundle,
	previewBundle,
	generatedContent,
	path: responsePath,
	type,
	modelName,
	language,
	userInstructions,
	requestSnapshot,
	retryPayload = null,
	extraChangeResources = [],
}: {
	beforeApplyBundle?: CampaignBundle | Record<string, unknown>;
	previewBundle?: CampaignBundle | Record<string, unknown>;
	generatedContent?: unknown;
	path?: AiResponsePath | Record<string, unknown>;
	type?: unknown;
	modelName?: unknown;
	language?: unknown;
	userInstructions?: unknown;
	requestSnapshot?: unknown;
	retryPayload?: unknown;
	extraChangeResources?: AiChangeResource[];
	[key: string]: unknown;
}): Promise<unknown> {
	const changes = await buildParsedAiChanges(
		beforeApplyBundle as CampaignBundle | undefined,
		(responsePath || {}) as AiResponsePath,
		extraChangeResources,
		previewBundle as CampaignBundle | undefined,
	);

	const response = await storage.addAiResponse(
		buildParsedAiResponsePayload({
			generatedContent,
			path: (responsePath || {}) as AiResponsePath,
			type,
			modelName,
			language,
			userInstructions,
			requestSnapshot,
			retryPayload,
			changes,
			applyState: "draft",
			appliedAt: null,
		}),
	);

	if (previewBundle === undefined) {
		for (const resource of changes.resources) {
			await writeAiResourceSnapshot(resource, resource.before ?? null);
		}
	}

	return response;
}

function normalizeSnapshotIdentityPart(value: unknown): string {
	return String(value || "").trim();
}

function normalizeSnapshotNameKey(value: unknown): string {
	return normalizeSnapshotIdentityPart(value).toLowerCase();
}

function getCustomMonsterResourceId(resource: AiChangeResource): string {
	const resourceId = String(resource.id || "");
	return resourceId.startsWith("custom-monster:")
		? resourceId.slice("custom-monster:".length)
		: "";
}

function compactSnapshotIdentityParts(
	values: unknown[],
	normalize: (value: unknown) => string,
): string[] {
	return values.map(normalize).filter(Boolean);
}

function getCustomMonsterSnapshotTargetIds(
	resource: AiChangeResource,
	snapshotValue?: JsonRecord | null,
): string[] {
	return compactSnapshotIdentityParts(
		[
			(resource.before as JsonRecord | null | undefined)?.id,
			(resource.after as JsonRecord | null | undefined)?.id,
			snapshotValue?.id,
			getCustomMonsterResourceId(resource),
		],
		normalizeSnapshotIdentityPart,
	);
}

function getCustomMonsterSnapshotTargetNames(
	resource: AiChangeResource,
	snapshotValue?: JsonRecord | null,
): string[] {
	return compactSnapshotIdentityParts(
		[
			resource.name,
			(resource.before as JsonRecord | null | undefined)?.name,
			(resource.after as JsonRecord | null | undefined)?.name,
			snapshotValue?.name,
		],
		normalizeSnapshotNameKey,
	);
}

function isCustomMonsterSnapshotTarget(
	monster: JsonRecord | null | undefined,
	targetIds: string[],
	targetNames: string[],
): boolean {
	return (
		targetIds.includes(normalizeSnapshotIdentityPart(monster?.id)) ||
		targetNames.includes(normalizeSnapshotNameKey(monster?.name))
	);
}

function projectCustomMonsterSnapshot(
	current: JsonRecord[],
	resource: AiChangeResource,
	snapshotValue: JsonRecord | null,
): JsonRecord[] {
	const targetIds = getCustomMonsterSnapshotTargetIds(resource, snapshotValue);
	const targetNames = getCustomMonsterSnapshotTargetNames(
		resource,
		snapshotValue,
	);
	const next = current.filter(
		(monster) =>
			!isCustomMonsterSnapshotTarget(monster, targetIds, targetNames),
	);
	if (snapshotValue !== null) next.push(snapshotValue);
	return next;
}

async function restoreCustomBestiarySnapshot({
	snapshotValue,
}: {
	snapshotValue: unknown;
}): Promise<void> {
	await storage.writeCustomBestiaryMonsters(
		Array.isArray(snapshotValue) ? (snapshotValue as JsonRecord[]) : [],
	);
}

async function restoreCustomMonsterSnapshot({
	resource,
	snapshotValue,
}: {
	resource: AiChangeResource;
	snapshotValue: unknown;
}): Promise<void> {
	const current = await storage.readCustomBestiaryMonsters();
	const next = projectCustomMonsterSnapshot(
		current,
		resource,
		(snapshotValue ?? null) as JsonRecord | null,
	);
	await storage.writeCustomBestiaryMonsters(next);
}

function getRandomTableSnapshotId(resource: AiChangeResource, snapshotValue: unknown): string {
	const resourceId = String(resource.id || "");
	if (resourceId.startsWith("random-table:")) {
		return resourceId.slice("random-table:".length).trim();
	}
	if (snapshotValue && typeof snapshotValue === "object") {
		return String((snapshotValue as JsonRecord).id || "").trim();
	}
	return resourceId.trim();
}

async function restoreRandomTableSnapshot({
	resource,
	snapshotValue,
}: {
	resource: AiChangeResource;
	snapshotValue: unknown;
}): Promise<void> {
	const tableId = getRandomTableSnapshotId(resource, snapshotValue);
	if (!tableId) return;
	if (snapshotValue === null || snapshotValue === undefined) {
		await storage.deleteRandomTableRow(tableId);
		return;
	}
	if (typeof snapshotValue !== "object") return;
	const rec = { ...(snapshotValue as JsonRecord) };
	delete rec._isBuiltInDefault;
	delete rec.isBuiltIn;
	delete rec.isCustomized;
	await storage.upsertRandomTable({
		id: tableId,
		name: String(rec.name || tableId),
		items: Array.isArray(rec.items) ? rec.items.map(String) : [],
		sortOrder: Number.isFinite(Number(rec.sortOrder)) ? Number(rec.sortOrder) : 0,
		builtInKey:
			rec.builtInKey === "player-questions" || rec.builtInKey === "random-encounters"
				? rec.builtInKey
				: null,
		...(typeof rec.createdAt === "string" && rec.createdAt
			? { createdAt: rec.createdAt }
			: {}),
	});
}

function getEncounterTemplateSnapshotId(
	resource: AiChangeResource,
	snapshotValue: unknown,
): string {
	const resourceId = String(resource.id || "");
	if (resourceId.startsWith("encounter-template:")) {
		return resourceId.slice("encounter-template:".length).trim();
	}
	if (snapshotValue && typeof snapshotValue === "object") {
		return String((snapshotValue as JsonRecord).id || "").trim();
	}
	return resourceId.trim();
}

async function restoreEncounterTemplateSnapshot({
	resource,
	snapshotValue,
}: {
	resource: AiChangeResource;
	snapshotValue: unknown;
}): Promise<void> {
	const templateId = getEncounterTemplateSnapshotId(resource, snapshotValue);
	if (!templateId) return;
	if (snapshotValue === null || snapshotValue === undefined) {
		const existing = await storage.readEncounterTemplate(templateId);
		if (existing) {
			await storage.deleteEncounterTemplate(templateId);
		}
		return;
	}
	if (typeof snapshotValue !== "object") return;
	const rec = { ...(snapshotValue as JsonRecord), id: templateId };
	const existing = await storage.readEncounterTemplate(templateId);
	if (existing) {
		await storage.updateEncounterTemplate(templateId, rec, { preserveUpdatedAt: true });
	} else {
		await storage.createEncounterTemplate(rec, { preserveUpdatedAt: true });
	}
}

function requireSnapshotCampaign(resource: AiChangeResource): string {
	if (resource.campaign) return resource.campaign;
	throw new Error("AI response change has no campaign target.");
}

function isPlainJsonRecord(value: unknown): value is JsonRecord {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function canonicalAiJsonValue(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map((item) => canonicalAiJsonValue(item));
	}
	if (isPlainJsonRecord(value)) {
		const sorted: JsonRecord = {};
		for (const key of Object.keys(value).sort()) {
			if (value[key] !== undefined) {
				sorted[key] = canonicalAiJsonValue(value[key]);
			}
		}
		return sorted;
	}
	return value;
}

function aiJsonValuesEqual(
	leftObj: JsonRecord,
	rightObj: JsonRecord,
	key: string,
): boolean {
	const leftHas =
		Object.prototype.hasOwnProperty.call(leftObj, key) &&
		leftObj[key] !== undefined;
	const rightHas =
		Object.prototype.hasOwnProperty.call(rightObj, key) &&
		rightObj[key] !== undefined;
	if (leftHas !== rightHas) return false;
	if (!leftHas) return true;
	return (
		JSON.stringify(canonicalAiJsonValue(leftObj[key])) ===
		JSON.stringify(canonicalAiJsonValue(rightObj[key]))
	);
}

function cloneJsonValue(value: unknown): unknown {
	return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function assertSnapshotIdentityMatches(
	kindLabel: string,
	existing: JsonRecord | null | undefined,
	expectedId: unknown,
): void {
	if (
		existing &&
		existing.id !== undefined &&
		existing.id !== null &&
		expectedId !== undefined &&
		expectedId !== null &&
		String(existing.id) !== String(expectedId)
	) {
		throw Object.assign(
			new Error(`Target ${kindLabel} identity does not match this AI snapshot.`),
			{ status: 409 },
		);
	}
}

function resolveSnapshotExpectedId(
	resource: AiChangeResource,
	snapshotValue: unknown,
): unknown {
	const snap =
		snapshotValue && typeof snapshotValue === "object" && !Array.isArray(snapshotValue)
			? (snapshotValue as JsonRecord)
			: null;
	return (
		snap?.id ??
		(resource.before as JsonRecord | null | undefined)?.id ??
		(resource.after as JsonRecord | null | undefined)?.id
	);
}

function mergePlainObjectThreeWay(
	existing: JsonRecord,
	sourceSide: JsonRecord,
	targetSide: JsonRecord,
	options: {
		skipTopKeys?: ReadonlySet<string>;
		pathPrefix?: string;
		kindLabel?: string;
	} = {},
): JsonRecord {
	const { skipTopKeys, pathPrefix = "", kindLabel = "Campaign" } = options;
	const merged: JsonRecord = { ...existing };
	const keys = new Set([
		...Object.keys(sourceSide),
		...Object.keys(targetSide),
	]);
	for (const key of keys) {
		if (!pathPrefix && skipTopKeys?.has(key)) continue;
		if (aiJsonValuesEqual(sourceSide, targetSide, key)) {
			continue;
		}
		const sourceHas =
			Object.prototype.hasOwnProperty.call(sourceSide, key) &&
			sourceSide[key] !== undefined;
		const targetHas =
			Object.prototype.hasOwnProperty.call(targetSide, key) &&
			targetSide[key] !== undefined;
		const existingHas =
			Object.prototype.hasOwnProperty.call(existing, key) &&
			existing[key] !== undefined;
		const sourceVal = sourceHas ? sourceSide[key] : undefined;
		const targetVal = targetHas ? targetSide[key] : undefined;
		const existingVal = existingHas ? existing[key] : undefined;

		if (
			isPlainJsonRecord(existingVal) &&
			isPlainJsonRecord(sourceVal) &&
			isPlainJsonRecord(targetVal)
		) {
			merged[key] = mergePlainObjectThreeWay(existingVal, sourceVal, targetVal, {
				pathPrefix: pathPrefix ? `${pathPrefix}.${key}` : key,
				kindLabel,
			});
			continue;
		}

		const matchesSource = aiJsonValuesEqual(existing, sourceSide, key);
		const matchesTarget = aiJsonValuesEqual(existing, targetSide, key);
		if (!matchesSource && !matchesTarget) {
			const fieldPath = pathPrefix ? `${pathPrefix}.${key}` : key;
			throw Object.assign(
				new Error(
					`${kindLabel} field "${fieldPath}" changed after this AI snapshot was created.`,
				),
				{ status: 409 },
			);
		}
		if (targetHas) {
			merged[key] = cloneJsonValue(targetVal);
		} else {
			delete merged[key];
		}
	}
	return merged;
}

function computeThreeWayMerge(
	resource: AiChangeResource,
	existing: JsonRecord,
	snapshotKey: "before" | "after",
	options: {
		kindLabel: string;
		skipTopKeys?: ReadonlySet<string>;
		forcedSlug?: string;
	},
): JsonRecord | null {
	if (!isPlainJsonRecord(resource.before) || !isPlainJsonRecord(resource.after)) {
		return null;
	}
	const sourceSide = (
		snapshotKey === "before" ? resource.after : resource.before
	) as JsonRecord;
	const targetSide = (
		snapshotKey === "before" ? resource.before : resource.after
	) as JsonRecord;
	const merged = mergePlainObjectThreeWay(existing, sourceSide, targetSide, {
		skipTopKeys: options.skipTopKeys,
		kindLabel: options.kindLabel,
	});
	if (
		options.forcedSlug &&
		(Object.prototype.hasOwnProperty.call(existing, "slug") ||
			Object.prototype.hasOwnProperty.call(targetSide, "slug"))
	) {
		merged.slug = options.forcedSlug;
	}
	return merged;
}

async function restoreCampaignSnapshot({
	resource,
	campaignSlug,
	snapshotValue,
	snapshotKey,
}: {
	resource: AiChangeResource;
	campaignSlug: string;
	snapshotValue: unknown;
	snapshotKey?: "before" | "after";
}): Promise<void> {
	if (snapshotValue === null) {
		throw new Error("Campaign deletion cannot be restored from AI history.");
	}
	if (!snapshotValue || typeof snapshotValue !== "object" || Array.isArray(snapshotValue)) {
		await storage.writeCampaign(campaignSlug, snapshotValue as JsonRecord);
		return;
	}
	const snapshot = snapshotValue as JsonRecord;
	const existing = await storage.readCampaign(campaignSlug).catch(missingSnapshotTarget);
	const expectedId = resolveSnapshotExpectedId(resource, snapshotValue);
	assertSnapshotIdentityMatches("campaign", existing, expectedId);
	if (existing && isPlainJsonRecord(existing) && snapshotKey) {
		const merged = computeThreeWayMerge(resource, existing, snapshotKey, {
			kindLabel: "Campaign",
			skipTopKeys: new Set(["slug"]),
			forcedSlug: campaignSlug,
		});
		if (merged) {
			await storage.writeCampaign(campaignSlug, merged);
			return;
		}
	}
	let preserveExistingName = false;
	if (existing?.name) {
		const beforeName = (resource.before as JsonRecord | null | undefined)?.name;
		const afterName = (resource.after as JsonRecord | null | undefined)?.name;
		preserveExistingName = beforeName === afterName;
	}
	const hasSlug = Object.prototype.hasOwnProperty.call(snapshot, "slug");
	await storage.writeCampaign(campaignSlug, {
		...snapshot,
		...(hasSlug ? { slug: campaignSlug } : {}),
		...(preserveExistingName ? { name: existing!.name } : {}),
	});
}

function missingSnapshotTarget(error: unknown): null {
	if ((error as StatusError)?.code === "ENOENT") return null;
	throw error;
}

// Validate both during preflight and under the write transaction. A missing
// source is a creation only when the saved plan explicitly describes one.
function resolveResourceSnapshot(
	resource: AiChangeResource,
	existing: JsonRecord | null,
	target: unknown,
	snapshotKey: "before" | "after" | undefined,
	slug?: string,
): JsonRecord | null {
	const kindLabel = slug ? "Entity" : "Session";
	assertSnapshotIdentityMatches(resource.kind, existing, resolveSnapshotExpectedId(resource, target));
	if (target !== null && !isPlainJsonRecord(target)) {
		throw createRestoreSelectionError(`Invalid ${resource.kind} snapshot.`);
	}
	// Chat plan recovery checks the exact source separately in its journal.
	if (!snapshotKey) return target;

	const source = snapshotKey === "after" ? resource.before : resource.after;
	if (existing && isPlainJsonRecord(source) && isPlainJsonRecord(target)) {
		return computeThreeWayMerge(resource, existing, snapshotKey, {
			kindLabel,
			...(slug ? { skipTopKeys: new Set(["slug"]), forcedSlug: slug } : {}),
		});
	}
	if (!existing) {
		if (source == null || target === null) return target;
		throw Object.assign(new Error(`${kindLabel} was moved or deleted after this AI snapshot.`), {
			status: 409,
		});
	}

	// A deletion (including undo of a creation) would discard every field.
	// Replaying a creation is safe only if it already has the requested value.
	const expected = target === null ? source : target;
	if (isPlainJsonRecord(expected)) {
		const normalized = stripUpdatedAtFields(slug ? { ...expected, slug } : expected);
		const cleanExisting = stripUpdatedAtFields(existing);
		if (JSON.stringify(canonicalAiJsonValue(cleanExisting)) === JSON.stringify(canonicalAiJsonValue(normalized))) {
			return target === null ? null : existing;
		}
	}
	throw Object.assign(new Error(`${kindLabel} changed after this AI snapshot was created.`), {
		status: 409,
	});
}

function getSnapshotSessionFileName(resource: AiChangeResource): string {
	const fileName = path.basename(String(resource.fileName || ""));
	if (fileName) return fileName;
	throw new Error("AI response change has no session target.");
}

async function restoreSessionSnapshot({
	resource,
	campaignSlug,
	snapshotValue,
	snapshotKey,
}: {
	resource: AiChangeResource;
	campaignSlug: string;
	snapshotValue: unknown;
	snapshotKey?: "before" | "after";
}): Promise<void> {
	const fileName = getSnapshotSessionFileName(resource);
	const existing = await storage.readSession(campaignSlug, fileName).catch(missingSnapshotTarget);
	const value = resolveResourceSnapshot(resource, existing, snapshotValue, snapshotKey);
	if (value === null) {
		await storage.deleteSession(campaignSlug, fileName);
	} else {
		await storage.writeSession(campaignSlug, fileName, value);
	}
}

function getSnapshotEntityTarget(resource: AiChangeResource): {
	type: string;
	slug: string;
} {
	const type = String(resource.type || "");
	const slug = path.basename(String(resource.slug || ""));
	if (
		(storage.ENTITY_TYPES as readonly string[]).includes(type) &&
		slug
	) {
		return { type, slug };
	}
	throw new Error("AI response change has invalid entity target.");
}

async function restoreEntitySnapshot({
	resource,
	campaignSlug,
	snapshotValue,
	snapshotKey,
}: {
	resource: AiChangeResource;
	campaignSlug: string;
	snapshotValue: unknown;
	snapshotKey?: "before" | "after";
}): Promise<void> {
	const { type, slug } = getSnapshotEntityTarget(resource);
	const existing = await storage.readEntity(campaignSlug, type, slug).catch(missingSnapshotTarget);
	const value = resolveResourceSnapshot(resource, existing, snapshotValue, snapshotKey, slug);
	if (value === null) {
		await storage.deleteEntity(campaignSlug, type, slug);
	} else {
		await storage.writeEntity(campaignSlug, type, slug, { ...value, slug });
	}
}

type CampaignFreeSnapshotCommand = (args: {
	resource: AiChangeResource;
	snapshotValue: unknown;
}) => Promise<void>;

type CampaignSnapshotCommand = (args: {
	resource: AiChangeResource;
	campaignSlug: string;
	snapshotValue: unknown;
	snapshotKey?: "before" | "after";
}) => Promise<void>;

const CAMPAIGN_FREE_SNAPSHOT_COMMANDS = new Map<
	string,
	CampaignFreeSnapshotCommand
>([
	["custom-bestiary", restoreCustomBestiarySnapshot],
	["custom-monster", restoreCustomMonsterSnapshot],
	["random-table", restoreRandomTableSnapshot],
	["encounter-template", restoreEncounterTemplateSnapshot],
]);

const CAMPAIGN_SNAPSHOT_COMMANDS = new Map<string, CampaignSnapshotCommand>([
	["campaign", restoreCampaignSnapshot],
	["session", restoreSessionSnapshot],
	["entity", restoreEntitySnapshot],
]);

function getCampaignSnapshotCommand(kind: string): CampaignSnapshotCommand {
	const command = CAMPAIGN_SNAPSHOT_COMMANDS.get(kind);
	if (command) return command;
	throw new Error("AI response change has unknown target type.");
}

async function writeAiResourceSnapshot(
	resource: AiChangeResource,
	snapshotValue: unknown,
	snapshotKey?: "before" | "after",
): Promise<void> {
	const campaignFreeCommand = CAMPAIGN_FREE_SNAPSHOT_COMMANDS.get(
		resource.kind,
	);
	if (campaignFreeCommand) {
		await campaignFreeCommand({ resource, snapshotValue });
		return;
	}
	const campaignSlug = requireSnapshotCampaign(resource);
	const command = getCampaignSnapshotCommand(resource.kind);
	await command({ resource, campaignSlug, snapshotValue, snapshotKey });
}

function comparePlanMonsters(
	first: JsonRecord | null | undefined,
	second: JsonRecord | null | undefined,
): number {
	const firstKey = `${normalizeSnapshotIdentityPart(first?.id)}\0${normalizeSnapshotNameKey(first?.name)}`;
	const secondKey = `${normalizeSnapshotIdentityPart(second?.id)}\0${normalizeSnapshotNameKey(second?.name)}`;
	return firstKey.localeCompare(secondKey);
}

function buildPlanJournalResources(
	resources: AiChangeResource[],
): AiChangeResource[] {
	const customMonsterResources: AiChangeResource[] = [];
	const otherResources: AiChangeResource[] = [];
	for (const resource of resources) {
		if (resource?.kind === "custom-monster") customMonsterResources.push(resource);
		else otherResources.push(resource);
	}
	if (customMonsterResources.length === 0) return resources;
	const ids = Array.from(
		new Set(
			customMonsterResources.flatMap((resource) =>
				getCustomMonsterSnapshotTargetIds(resource),
			),
		),
	);
	const names = Array.from(
		new Set(
			customMonsterResources.flatMap((resource) =>
				getCustomMonsterSnapshotTargetNames(resource),
			),
		),
	);
	return [
		...otherResources,
		{
			id: "custom-monsters:batch",
			kind: "custom-monster-batch",
			label:
				customMonsterResources.length === 1
					? customMonsterResources[0].label
					: "data/custom-bestiary.json",
			ids,
			names,
			before: customMonsterResources
				.map((resource) => resource.before as JsonRecord | null)
				.filter((item): item is JsonRecord => Boolean(item))
				.sort(comparePlanMonsters),
			after: customMonsterResources
				.map((resource) => resource.after as JsonRecord | null)
				.filter((item): item is JsonRecord => Boolean(item))
				.sort(comparePlanMonsters),
		},
	];
}

async function readPlanResource(resource: AiChangeResource): Promise<unknown> {
	if (resource.kind === "custom-bestiary") {
		return storage.readCustomBestiaryMonsters();
	}
	if (resource.kind === "custom-monster-batch") {
		const idSet = new Set(resource.ids || []);
		const nameSet = new Set(resource.names || []);
		const monsters = await storage.readCustomBestiaryMonsters();
		return monsters
			.filter(
				(monster) =>
					idSet.has(normalizeSnapshotIdentityPart(monster?.id)) ||
					nameSet.has(normalizeSnapshotNameKey(monster?.name)),
			)
			.sort(comparePlanMonsters);
	}
	if (resource.kind === "custom-monster") {
		const ids = getCustomMonsterSnapshotTargetIds(resource);
		const names = getCustomMonsterSnapshotTargetNames(resource);
		const monsters = await storage.readCustomBestiaryMonsters();
		return (
			monsters.find((monster) =>
				isCustomMonsterSnapshotTarget(monster, ids, names),
			) ?? null
		);
	}
	if (resource.kind === "random-table") {
		const tableId = getRandomTableSnapshotId(resource, null);
		if (!tableId) return null;
		const stored = await storage.readStoredRandomTables();
		return stored.find((entry) => entry.id === tableId) ?? null;
	}
	if (resource.kind === "encounter-template") {
		const templateId = getEncounterTemplateSnapshotId(resource, null);
		if (!templateId) return null;
		return (await storage.readEncounterTemplate(templateId)) ?? null;
	}
	const campaign = requireSnapshotCampaign(resource);
	switch (resource.kind) {
		case "campaign":
			return (await storage.campaignExists(campaign))
				? storage.readCampaign(campaign)
				: null;
		case "session": {
			const fileName = getSnapshotSessionFileName(resource);
			return (await storage.sessionExists(campaign, fileName))
				? storage.readSession(campaign, fileName)
				: null;
		}
		case "entity": {
			const { type, slug } = getSnapshotEntityTarget(resource);
			try {
				const entity = await storage.readEntity(campaign, type, slug);
				return { ...entity, slug };
			} catch (error) {
				if ((error as StatusError)?.code === "ENOENT") return null;
				throw error;
			}
		}
		default:
			throw new Error("Unknown AI plan resource type.");
	}
}

async function writePlanResource(
	resource: AiChangeResource,
	snapshotValue: unknown,
): Promise<void> {
	if (resource.kind === "custom-monster-batch") {
		const idSet = new Set(resource.ids || []);
		const current = await storage.readCustomBestiaryMonsters();
		const next = current.filter(
			(monster) => !idSet.has(normalizeSnapshotIdentityPart(monster?.id)),
		);
		if (Array.isArray(snapshotValue)) {
			next.push(...(snapshotValue as JsonRecord[]));
		}
		await storage.writeCustomBestiaryMonsters(next);
		return;
	}
	await writeAiResourceSnapshot(resource, snapshotValue);
}

const chatPlanJournal = createChatPlanJournal<AiChangeResource>({
	root: path.join(storage.DATA_DIR, "_ai-plan-pending"),
	storage,
	readResource: readPlanResource,
	writeResource: writePlanResource,
	async isCommitted({ id, campaign, destination }) {
		const entry = (await storage.getAiResponse(
			campaign,
			id,
		)) as AiResponseEntry | null;
		return entry?.applyState === getAiRestoreState(destination);
	},
});

function recoverPendingChatPlans(
	onConflict?: (error: StatusError) => void,
): Promise<unknown> {
	return chatPlanJournal.recoverAll((error) => {
		onConflict?.(error);
	});
}

function rejectSavedChatPlan(
	campaignSlug: string,
	responseId: unknown,
): Promise<unknown> {
	return chatPlanJournal.afterRecovery(String(responseId), async () => {
		const entry = (await storage.getAiResponse(
			campaignSlug,
			String(responseId),
		)) as AiResponseEntry | null;
		if (entry?.applyState === "applied") {
			throw createRestoreSelectionError(
				"Applied action card must be undone instead of rejected.",
			);
		}
		if (
			entry?.retryPayload?.chatPlanVersion === 1 &&
			!entry.retryPayload.rejected
		) {
			await storage.updateAiResponse(campaignSlug, String(entry.id), {
				retryPayload: { ...entry.retryPayload, rejected: true },
			});
		}
	});
}

function getUpdatedObjectTargetPath(entry: AiResponseEntry | null | undefined): AiResponsePath {
	return entry?.path || {};
}

function isBestiaryUpdatedObjectTarget(targetPath: AiResponsePath): boolean {
	return targetPath.campaign === "bestiary";
}

async function readUpdatedBestiaryObject(
	entry?: AiResponseEntry | null,
): Promise<{
	monsters?: JsonRecord[];
	randomTables?: unknown[];
	encounterTemplates?: unknown[];
}> {
	const resources = Array.isArray(entry?.changes?.resources)
		? entry.changes.resources
		: [];
	const hasRandomTable = resources.some((r) => r?.kind === "random-table");
	const hasEncounterTemplate = resources.some(
		(r) => r?.kind === "encounter-template",
	);
	const hasCustomMonster = resources.some(
		(r) => r?.kind === "custom-monster" || r?.kind === "custom-bestiary",
	);
	if (hasRandomTable || hasEncounterTemplate) {
		const result: {
			monsters?: JsonRecord[];
			randomTables?: unknown[];
			encounterTemplates?: unknown[];
		} = {};
		if (hasCustomMonster) {
			result.monsters = await storage.readCustomBestiaryMonsters();
		}
		if (hasRandomTable) {
			result.randomTables = await storage.listRandomTables();
		}
		if (hasEncounterTemplate) {
			result.encounterTemplates = await storage.listEncounterTemplates();
		}
		return result;
	}
	return { monsters: await storage.readCustomBestiaryMonsters() };
}

async function readExistingUpdatedSession(targetPath: AiResponsePath): Promise<{
	found: boolean;
	value: (JsonRecord & { fileName: string }) | null;
}> {
	const campaign = String(targetPath.campaign || "");
	const sessionFile = String(targetPath.session || "");
	if (!(await storage.sessionExists(campaign, sessionFile))) {
		return { found: false, value: null };
	}
	const session = await storage.readSession(campaign, sessionFile);
	return {
		found: true,
		value: { ...session, fileName: sessionFile },
	};
}

async function readUpdatedCampaignObject(
	targetPath: AiResponsePath,
): Promise<JsonRecord | null> {
	const campaign = String(targetPath.campaign || "");
	if (await storage.campaignExists(campaign)) {
		return storage.readCampaign(campaign);
	}
	return null;
}

async function readUpdatedSessionOrCampaignObject(
	targetPath: AiResponsePath,
): Promise<unknown> {
	if (!targetPath.session) {
		return readUpdatedCampaignObject(targetPath);
	}
	const sessionResult = await readExistingUpdatedSession(targetPath);
	return sessionResult.found
		? sessionResult.value
		: readUpdatedCampaignObject(targetPath);
}

async function readUpdatedObjectForAiResponse(
	entry: AiResponseEntry | null | undefined,
): Promise<unknown> {
	const targetPath = getUpdatedObjectTargetPath(entry);
	if (!targetPath.campaign) return null;
	if (isBestiaryUpdatedObjectTarget(targetPath)) {
		return readUpdatedBestiaryObject(entry);
	}
	return readUpdatedSessionOrCampaignObject(targetPath);
}

function createRestoreSelectionError(message: string): StatusError {
	const error = new Error(message) as StatusError;
	error.status = 400;
	return error;
}

function getAiRestoreResources(entry: AiResponseEntry): AiChangeResource[] {
	const resources = entry?.changes?.resources || [];
	if (!resources.length) {
		throw createRestoreSelectionError(
			"This AI response has no saved changes.",
		);
	}
	return resources;
}

function getSelectedAiResourceIds(options: {
	resourceIds?: unknown[];
}): Set<string> | null {
	return Array.isArray(options.resourceIds)
		? new Set(options.resourceIds.map((id) => String(id || "")).filter(Boolean))
		: null;
}

function selectAiRestoreResources(
	resources: AiChangeResource[],
	resourceIds: Set<string> | null,
): AiChangeResource[] {
	const selectedResources = resourceIds
		? resources.filter((resource) => resourceIds.has(resource.id))
		: resources;
	if (!selectedResources.length) {
		throw createRestoreSelectionError(
			"Selected AI response changes were not found.",
		);
	}
	return selectedResources;
}

async function writeSelectedAiResourceSnapshots(
	selectedResources: AiChangeResource[],
	snapshotKey: "before" | "after",
): Promise<void> {
	for (const resource of selectedResources) {
		await writeAiResourceSnapshot(
			resource,
			resource[snapshotKey] ?? null,
			snapshotKey,
		);
	}
}

function getAiRestoreState(snapshotKey: "before" | "after"): string {
	return snapshotKey === "after" ? "applied" : "undone";
}

function projectSelectedAiRestoreResource(
	resource: AiChangeResource,
	resourceIds: Set<string>,
	applyState: string,
	appliedAt: string,
): AiChangeResource {
	if (!resourceIds.has(resource.id)) return resource;
	return {
		...resource,
		applyState,
		appliedAt,
	};
}

function projectSelectedAiRestoreResources(
	resources: AiChangeResource[],
	resourceIds: Set<string>,
	applyState: string,
	appliedAt: string,
): AiChangeResource[] {
	return resources.map((resource) =>
		projectSelectedAiRestoreResource(
			resource,
			resourceIds,
			applyState,
			appliedAt,
		),
	);
}

function areAllAiResourcesInState(
	resources: AiChangeResource[],
	applyState: string,
): boolean {
	return resources.every((resource) => resource.applyState === applyState);
}

function getPartialAiRestoreState(
	allApplied: boolean,
	allUndone: boolean,
): string {
	if (allApplied) return "applied";
	return allUndone ? "undone" : "draft";
}

function createPartialAiRestorePatch({
	entry,
	resources,
	resourceIds,
	snapshotKey,
	appliedAt,
}: {
	entry: AiResponseEntry;
	resources: AiChangeResource[];
	resourceIds: Set<string>;
	snapshotKey: "before" | "after";
	appliedAt: string;
}): JsonRecord {
	const applyState = getAiRestoreState(snapshotKey);
	const nextResources = projectSelectedAiRestoreResources(
		resources,
		resourceIds,
		applyState,
		appliedAt,
	);
	const allApplied = areAllAiResourcesInState(nextResources, "applied");
	const allUndone = areAllAiResourcesInState(nextResources, "undone");
	return {
		changes: {
			...(entry.changes || {}),
			resources: nextResources,
			summary: buildAiChangeSummary(nextResources),
		},
		applyState: getPartialAiRestoreState(allApplied, allUndone),
		appliedAt: allApplied || allUndone ? appliedAt : null,
	};
}

function projectFullyAppliedAiResource(
	resource: AiChangeResource,
	appliedAt: string,
): AiChangeResource {
	return {
		...resource,
		applyState: "applied",
		appliedAt,
	};
}

function createFullyAppliedAiChanges(
	entry: AiResponseEntry,
	resources: AiChangeResource[],
	appliedAt: string,
): JsonRecord {
	return {
		...(entry.changes || {}),
		resources: resources.map((resource) =>
			projectFullyAppliedAiResource(resource, appliedAt),
		),
		summary: buildAiChangeSummary(resources),
	};
}

function createFullAiRestorePatch({
	entry,
	resources,
	snapshotKey,
	appliedAt,
}: {
	entry: AiResponseEntry;
	resources: AiChangeResource[];
	snapshotKey: "before" | "after";
	appliedAt: string;
}): JsonRecord {
	const isApplied = snapshotKey === "after";
	return {
		changes: isApplied
			? createFullyAppliedAiChanges(entry, resources, appliedAt)
			: entry.changes,
		applyState: isApplied ? "applied" : "undone",
		appliedAt,
	};
}

function createAiRestorePatch({
	entry,
	resources,
	resourceIds,
	snapshotKey,
	appliedAt,
}: {
	entry: AiResponseEntry;
	resources: AiChangeResource[];
	resourceIds: Set<string> | null;
	snapshotKey: "before" | "after";
	appliedAt: string;
}): JsonRecord {
	return resourceIds
		? createPartialAiRestorePatch({
				entry,
				resources,
				resourceIds,
				snapshotKey,
				appliedAt,
			})
		: createFullAiRestorePatch({
				entry,
				resources,
				snapshotKey,
				appliedAt,
			});
}

async function persistAiRestoreResult(
	entry: AiResponseEntry,
	campaignSlug: string,
	patch: JsonRecord,
): Promise<{
	response: unknown;
	responses: unknown;
	updated: unknown;
}> {
	const response = (await storage.updateAiResponse(
		campaignSlug,
		String(entry.id),
		patch,
	)) as AiResponseEntry | null;
	const responses = await storage.readAiResponses(campaignSlug);
	const updated = await readUpdatedObjectForAiResponse(response || entry);
	return {
		response,
		responses,
		updated,
	};
}

async function assertTargetCampaignMatchesResources(
	entry: AiResponseEntry,
	selectedResources: AiChangeResource[],
	snapshotKey: "before" | "after",
	expectedCampaignSlug?: string,
): Promise<void> {
	const entryCampaign = String(entry?.path?.campaign || "");
	if (
		expectedCampaignSlug &&
		expectedCampaignSlug !== "bestiary" &&
		entryCampaign &&
		entryCampaign !== expectedCampaignSlug
	) {
		throw Object.assign(
			new Error("AI response belongs to a different campaign."),
			{ status: 409 },
		);
	}
	for (const resource of selectedResources) {
		if (resource.kind === "session") {
			const targetSlug = resource.campaign ? String(resource.campaign) : entryCampaign;
			const fileName = resource.fileName ? path.basename(String(resource.fileName)) : "";
			if (!targetSlug || !fileName) continue;
			const existing = await storage.readSession(targetSlug, fileName).catch(missingSnapshotTarget);
			resolveResourceSnapshot(resource, existing, resource[snapshotKey] ?? null, snapshotKey);
			continue;
		}
		if (resource.kind === "entity") {
			const targetSlug = resource.campaign ? String(resource.campaign) : entryCampaign;
			const type = String(resource.type || "");
			const entitySlug = path.basename(String(resource.slug || ""));
			if (
				!targetSlug ||
				!(storage.ENTITY_TYPES as readonly string[]).includes(type) ||
				!entitySlug
			) {
				continue;
			}
			const existing = await storage.readEntity(targetSlug, type, entitySlug).catch(missingSnapshotTarget);
			resolveResourceSnapshot(resource, existing, resource[snapshotKey] ?? null, snapshotKey, entitySlug);
			continue;
		}
		if (resource.kind !== "campaign") continue;
		const targetSlug = resource.campaign ? String(resource.campaign) : entryCampaign;
		if (!targetSlug) continue;
		const existing = await storage.readCampaign(targetSlug).catch(missingSnapshotTarget);
		if (!existing) {
			if (expectedCampaignSlug) {
				const source = snapshotKey === "after" ? resource.before : resource.after;
				if (source != null) {
					throw Object.assign(new Error("Campaign was moved or deleted after this AI snapshot."), {
						status: 409,
					});
				}
			}
			continue;
		}
		if (existing.id !== undefined && existing.id !== null) {
			assertSnapshotIdentityMatches(
				"campaign",
				existing,
				resolveSnapshotExpectedId(resource, resource[snapshotKey] ?? null),
			);
		}
		if (
			isPlainJsonRecord(existing) &&
			isPlainJsonRecord(resource.before) &&
			isPlainJsonRecord(resource.after)
		) {
			computeThreeWayMerge(resource, existing, snapshotKey, {
				kindLabel: "Campaign",
				skipTopKeys: new Set(["slug"]),
				forcedSlug: targetSlug,
			});
		}
	}
}

async function readValidatedChatPlanEntry(
	campaignSlug: string,
	responseId: string | number,
	snapshotKey: "before" | "after",
): Promise<{ entry: AiResponseEntry; alreadyInTargetState: boolean }> {
	const current = (await storage.getAiResponse(
		campaignSlug,
		responseId,
	)) as AiResponseEntry | null;
	if (!current) {
		throw createRestoreSelectionError(
			"AI plan history entry no longer exists.",
		);
	}
	if (current.retryPayload?.rejected) {
		throw Object.assign(new Error("This AI plan was rejected."), {
			status: 409,
			code: "AI_PLAN_CONFLICT",
		});
	}
	if (snapshotKey === "before" && current.applyState === "draft") {
		throw createRestoreSelectionError(
			"Apply the AI plan before undoing it.",
		);
	}
	return {
		entry: current,
		alreadyInTargetState: current.applyState === getAiRestoreState(snapshotKey),
	};
}

async function restoreAiResponseSnapshot(
	rawEntry: JsonRecord,
	snapshotKey: "before" | "after",
	options: { resourceIds?: unknown; expectedCampaignSlug?: string } = {},
): Promise<{ response: JsonRecord | null; responses: JsonRecord[]; updated: unknown }> {
	const entry = rawEntry as AiResponseEntry;
	const resources = getAiRestoreResources(entry);
	const resourceIds = getSelectedAiResourceIds({
		resourceIds: Array.isArray(options.resourceIds) ? options.resourceIds : undefined,
	});
	const selectedResources = selectAiRestoreResources(resources, resourceIds);
	const campaignSlug = String(entry?.path?.campaign || "");
	const commit = () =>
		persistAiRestoreResult(
			entry,
			campaignSlug,
			createAiRestorePatch({
				entry,
				resources,
				resourceIds,
				snapshotKey,
				appliedAt: new Date().toISOString(),
			}),
		);
	if (entry?.retryPayload?.chatPlanVersion === 1) {
		if (resourceIds) {
			throw createRestoreSelectionError(
				"This AI plan must be applied or undone as a group.",
			);
		}
		if (
			options.expectedCampaignSlug &&
			options.expectedCampaignSlug !== "bestiary" &&
			campaignSlug &&
			campaignSlug !== options.expectedCampaignSlug
		) {
			throw Object.assign(
				new Error("AI response belongs to a different campaign."),
				{ status: 409 },
			);
		}
		const initial = await readValidatedChatPlanEntry(campaignSlug, String(entry.id), snapshotKey);
		if (initial.alreadyInTargetState) {
			return {
				response: initial.entry,
				responses: await storage.readAiResponses(campaignSlug),
				updated: await readUpdatedObjectForAiResponse(initial.entry),
			};
		}
		await assertTargetCampaignMatchesResources(
			entry,
			selectedResources,
			snapshotKey,
			options.expectedCampaignSlug,
		);
		return (await chatPlanJournal.execute({
			id: String(entry.id),
			campaign: campaignSlug,
			destination: snapshotKey,
			resources: buildPlanJournalResources(selectedResources),
			async prepare() {
				const latest = await readValidatedChatPlanEntry(campaignSlug, String(entry.id), snapshotKey);
				if (!latest.alreadyInTargetState) return null;
				return {
					response: latest.entry,
					responses: await storage.readAiResponses(campaignSlug),
					updated: await readUpdatedObjectForAiResponse(latest.entry),
				};
			},
			commit,
		})) as { response: JsonRecord | null; responses: JsonRecord[]; updated: unknown };
	}
	await assertTargetCampaignMatchesResources(
		entry,
		selectedResources,
		snapshotKey,
		options.expectedCampaignSlug,
	);
	const executeRestore = async () => {
		await writeSelectedAiResourceSnapshots(selectedResources, snapshotKey);
		return commit();
	};
	const db = typeof storage.getDb === "function" ? storage.getDb() : null;
	if (db && typeof db.asyncTransaction === "function") {
		return (await db.asyncTransaction(executeRestore)) as {
			response: JsonRecord | null;
			responses: JsonRecord[];
			updated: unknown;
		};
	}
	return (await executeRestore()) as {
		response: JsonRecord | null;
		responses: JsonRecord[];
		updated: unknown;
	};
}

export {
	buildCustomMonsterChangeResources,
	buildEncounterTemplateChangeResources,
	buildRandomTableChangeResources,
	restoreAiResponseSnapshot,
	saveParsedAiResponse,
	saveDraftParsedAiResponse,
	recoverPendingChatPlans,
	rejectSavedChatPlan,
};

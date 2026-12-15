import {
	getCharacterDisplayName,
	getLocationDisplayName,
} from "../../../ai/entityDisplayUtils.ts";
import { coerceAiText as asText } from "../../../ai/textUtils.ts";

type AnyRecord = Record<string, unknown>;

function getContextEntityIdentity(
	entity: AnyRecord,
	getDisplayName: (entity: AnyRecord) => string,
): unknown {
	const slug = entity.slug;
	if (slug) return slug;
	const id = entity.id;
	if (id) return id;
	return getDisplayName(entity);
}

function getCharacterContextKey(entity: AnyRecord = {}): string {
	return asText(getContextEntityIdentity(entity, getCharacterDisplayName));
}

function getLocationContextKey(entity: AnyRecord = {}): string {
	return asText(getContextEntityIdentity(entity, getLocationDisplayName));
}

function isContextListIncluded(contextConfig: unknown): boolean {
	if (!contextConfig) return false;
	if (contextConfig === true) return true;
	if (typeof contextConfig === "object") {
		return (contextConfig as { included?: unknown }).included !== false;
	}
	return Boolean(contextConfig);
}

function isAiIgnored(value: unknown = {}): boolean {
	if (!value || typeof value !== "object") return false;
	return Boolean((value as AnyRecord)._aiIgnored);
}

function isVisibleAiContextValue(value: unknown): boolean {
	return !isAiIgnored(value);
}

function filterVisibleAiContextValues<T>(values: T[]): T[] {
	return values.filter(isVisibleAiContextValue);
}

function isContextItemEntryIncluded([, included]: [string, unknown]): boolean {
	return included !== false;
}

function getContextItemEntryKey([key]: [string, unknown]): string {
	return key;
}

function getSelectedContextItemKeys(items: Record<string, unknown>): string[] {
	return Object.entries(items)
		.filter(isContextItemEntryIncluded)
		.map(getContextItemEntryKey);
}

function hasContextItemEntries(items: Record<string, unknown>): boolean {
	return Object.keys(items).length > 0;
}

function isEntityContextExplicitlyExcluded(entityConfig: AnyRecord): boolean {
	return entityConfig.included === false;
}

function getEntityContextItems(entityConfig: AnyRecord): Record<string, unknown> {
	return (entityConfig.items as Record<string, unknown>) || {};
}

function isEntitySelectedForContext(
	entity: AnyRecord,
	selected: Set<string>,
	getKey: (entity: AnyRecord) => string,
): boolean {
	return selected.has(getKey(entity));
}

function filterVisibleEntitiesBySelectedKeys(
	visibleEntities: AnyRecord[],
	selectedKeys: string[],
	getKey: (entity: AnyRecord) => string,
): AnyRecord[] {
	const selected = new Set(selectedKeys);
	return visibleEntities.filter((entity) =>
		isEntitySelectedForContext(entity, selected, getKey),
	);
}

function filterEntitiesByContext(
	entities: AnyRecord[] = [],
	entityConfig: unknown,
	getKey: (entity: AnyRecord) => string,
): AnyRecord[] {
	const visibleEntities = filterVisibleAiContextValues(entities);
	if (!entityConfig) return [];
	if (entityConfig === true) return visibleEntities;
	const configRecord = entityConfig as AnyRecord;
	if (isEntityContextExplicitlyExcluded(configRecord)) return [];
	const items = getEntityContextItems(configRecord);
	const selectedKeys = getSelectedContextItemKeys(items);
	if (!hasContextItemEntries(items)) return visibleEntities;
	return filterVisibleEntitiesBySelectedKeys(
		visibleEntities,
		selectedKeys,
		getKey,
	);
}

function filterNotesForAiContext(notes: unknown = []): unknown[] {
	const normalizedNotes = Array.isArray(notes) ? notes : [];
	return filterVisibleAiContextValues(normalizedNotes);
}

function getAiContextCollection(data: AnyRecord, property: string): unknown[] {
	return Array.isArray(data[property]) ? (data[property] as unknown[]) : [];
}

function filterEntityCollectionForAiContext(
	data: AnyRecord,
	property: string,
): unknown[] {
	return filterVisibleAiContextValues(getAiContextCollection(data, property));
}

function projectSceneForAiContext(scene: unknown): AnyRecord {
	const record = scene as AnyRecord;
	return {
		...record,
		notes: filterNotesForAiContext(record.notes),
	};
}

function projectScenesForAiContext(data: AnyRecord): AnyRecord[] {
	return getAiContextCollection(data, "scenes").map(projectSceneForAiContext);
}

export function filterSessionDataForAiContext(data: AnyRecord = {}): AnyRecord {
	return {
		...data,
		notes: filterNotesForAiContext(data.notes),
		npcs: filterEntityCollectionForAiContext(data, "npcs"),
		locations: filterEntityCollectionForAiContext(data, "locations"),
		scenes: projectScenesForAiContext(data),
	};
}

function filterLocationsByContext(
	locations: AnyRecord[] = [],
	locationConfig: unknown,
): AnyRecord[] {
	return filterEntitiesByContext(
		locations,
		locationConfig,
		getLocationContextKey,
	);
}

function appendCampaignNotes(
	targetContext: { campaign: AnyRecord },
	campaign: AnyRecord,
	contextConfig: AnyRecord,
): void {
	if (!contextConfig.campaignNotes) return;
	targetContext.campaign.notes = filterNotesForAiContext(campaign.notes);
}

function shouldAppendCampaignCharacters(contextConfig: AnyRecord): boolean {
	return isContextListIncluded(contextConfig.campaignCharacters);
}

async function appendCampaignCharacters({
	targetContext,
	campaignSlug,
	contextConfig,
	listEntities,
}: {
	targetContext: { campaign: AnyRecord };
	campaignSlug: string;
	contextConfig: AnyRecord;
	listEntities: (campaignSlug: string, type: string) => Promise<AnyRecord[]>;
}): Promise<void> {
	const characters = await listEntities(campaignSlug, "characters");
	targetContext.campaign.characters = filterEntitiesByContext(
		characters,
		contextConfig.campaignCharacters,
		getCharacterContextKey,
	);
}

async function appendConfiguredCampaignCharacters(options: {
	targetContext: { campaign: AnyRecord };
	campaignSlug: string;
	contextConfig: AnyRecord;
	listEntities: (campaignSlug: string, type: string) => Promise<AnyRecord[]>;
}): Promise<void> {
	if (!shouldAppendCampaignCharacters(options.contextConfig)) return;
	await appendCampaignCharacters(options);
}

function shouldAppendCampaignNpcs(contextConfig: AnyRecord): boolean {
	return (
		isContextListIncluded(contextConfig.campaignNpcs) ||
		(contextConfig.campaignNpcs === undefined &&
			isContextListIncluded(contextConfig.campaignCharacters))
	);
}

function getCampaignNpcContextConfig(contextConfig: AnyRecord): unknown {
	return contextConfig.campaignNpcs === undefined
		? true
		: contextConfig.campaignNpcs;
}

async function appendCampaignNpcs({
	targetContext,
	campaignSlug,
	contextConfig,
	listEntities,
}: {
	targetContext: { campaign: AnyRecord };
	campaignSlug: string;
	contextConfig: AnyRecord;
	listEntities: (campaignSlug: string, type: string) => Promise<AnyRecord[]>;
}): Promise<void> {
	const npcs = await listEntities(campaignSlug, "npc");
	targetContext.campaign.npcs = filterEntitiesByContext(
		npcs,
		getCampaignNpcContextConfig(contextConfig),
		getCharacterContextKey,
	);
}

async function appendConfiguredCampaignNpcs(options: {
	targetContext: { campaign: AnyRecord };
	campaignSlug: string;
	contextConfig: AnyRecord;
	listEntities: (campaignSlug: string, type: string) => Promise<AnyRecord[]>;
}): Promise<void> {
	if (!shouldAppendCampaignNpcs(options.contextConfig)) return;
	await appendCampaignNpcs(options);
}

function shouldAppendCampaignLocations(contextConfig: AnyRecord): boolean {
	return isContextListIncluded(contextConfig.campaignLocations);
}

async function appendCampaignLocations({
	targetContext,
	campaignSlug,
	contextConfig,
	listEntities,
}: {
	targetContext: { campaign: AnyRecord };
	campaignSlug: string;
	contextConfig: AnyRecord;
	listEntities: (campaignSlug: string, type: string) => Promise<AnyRecord[]>;
}): Promise<void> {
	const locations = await listEntities(campaignSlug, "locations");
	targetContext.campaign.locations = filterLocationsByContext(
		locations,
		contextConfig.campaignLocations,
	);
}

async function appendConfiguredCampaignLocations(options: {
	targetContext: { campaign: AnyRecord };
	campaignSlug: string;
	contextConfig: AnyRecord;
	listEntities: (campaignSlug: string, type: string) => Promise<AnyRecord[]>;
}): Promise<void> {
	if (!shouldAppendCampaignLocations(options.contextConfig)) return;
	await appendCampaignLocations(options);
}

function hasConfiguredSessions(contextConfig: AnyRecord): boolean {
	return Boolean(contextConfig.sessions);
}

function getConfiguredSessionEntries(
	contextConfig: AnyRecord,
): Array<[string, AnyRecord]> {
	return Object.entries(
		contextConfig.sessions as Record<string, AnyRecord>,
	);
}

function isConfiguredSessionIncluded(sessionConfig: AnyRecord): boolean {
	return Boolean(sessionConfig.included);
}

function createConfiguredSessionContext(
	slug: string,
	sessionConfig: AnyRecord,
	sessionData: AnyRecord,
): AnyRecord {
	return {
		slug,
		fileName: slug,
		name: sessionData.name,
		conf: sessionConfig,
		data: filterSessionDataForAiContext(
			(sessionData.data as AnyRecord) || {},
		),
	};
}

async function appendConfiguredSessions({
	targetContext,
	campaignSlug,
	contextConfig,
	readSession,
}: {
	targetContext: { sessions: AnyRecord[] };
	campaignSlug: string;
	contextConfig: AnyRecord;
	readSession: (campaignSlug: string, fileName: string) => Promise<AnyRecord>;
}): Promise<void> {
	for (const [slug, sessionConfig] of getConfiguredSessionEntries(
		contextConfig,
	)) {
		if (!isConfiguredSessionIncluded(sessionConfig)) continue;
		const sessionData = await readSession(campaignSlug, slug);
		targetContext.sessions.push(
			createConfiguredSessionContext(slug, sessionConfig, sessionData),
		);
	}
}

async function appendConfiguredContextSessions(options: {
	targetContext: { sessions: AnyRecord[] };
	campaignSlug: string;
	contextConfig: AnyRecord;
	readSession: (campaignSlug: string, fileName: string) => Promise<AnyRecord>;
}): Promise<void> {
	if (!hasConfiguredSessions(options.contextConfig)) return;
	await appendConfiguredSessions(options);
}

function canAppendConfiguredCampaignContext(
	targetContext: unknown,
	campaign: unknown,
	contextConfig: unknown,
): boolean {
	return Boolean(targetContext && campaign && contextConfig);
}

export function createAppendConfiguredCampaignContext({
	listEntities,
	readSession,
}: {
	listEntities: (campaignSlug: string, type: string) => Promise<AnyRecord[]>;
	readSession: (campaignSlug: string, fileName: string) => Promise<AnyRecord>;
}) {
	return async function appendConfiguredCampaignContext(
		targetContext: AnyRecord,
		campaignSlug: string,
		campaign: AnyRecord | null | undefined,
		contextConfig: unknown,
	): Promise<void> {
		if (
			!canAppendConfiguredCampaignContext(
				targetContext,
				campaign,
				contextConfig,
			)
		) {
			return;
		}
		const typedTarget = targetContext as {
			campaign: AnyRecord;
			sessions: AnyRecord[];
		};
		const options = {
			targetContext: typedTarget,
			campaignSlug,
			contextConfig: contextConfig as AnyRecord,
			listEntities,
			readSession,
		};
		appendCampaignNotes(typedTarget, campaign!, options.contextConfig);
		await appendConfiguredCampaignCharacters(options);
		await appendConfiguredCampaignNpcs(options);
		await appendConfiguredCampaignLocations(options);
		await appendConfiguredContextSessions(options);
	};
}

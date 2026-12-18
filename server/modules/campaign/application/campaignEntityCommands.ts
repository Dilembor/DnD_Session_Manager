import type {
	CampaignEntityId,
	CampaignEntityRecord,
	CampaignEntityRepository,
	CampaignEntityType,
} from "./ports/campaignEntityRepository.ts";

interface HttpError extends Error {
	status?: number;
}

export const CAMPAIGN_ENTITY_TYPES: readonly CampaignEntityType[] =
	Object.freeze(["characters", "npc", "locations"]);

const CHARACTER_TYPE_MOVE_TARGETS: Readonly<Record<string, string>> =
	Object.freeze({
		characters: "npc",
		npc: "characters",
	});

function assertEntityType(type: CampaignEntityType): void {
	if (CAMPAIGN_ENTITY_TYPES.includes(type)) return;
	const error = new Error("Unknown entity type.") as HttpError;
	error.status = 400;
	throw error;
}

function isLocationEntityType(type: CampaignEntityType): boolean {
	return type === "locations";
}

function getOptionalEntityProperty(
	entity: CampaignEntityRecord | null | undefined,
	property: string,
): unknown {
	return entity?.[property];
}

function getFirstTruthyOptionalEntityProperty(
	entity: CampaignEntityRecord | null | undefined,
	firstProperty: string,
	secondProperty: string,
): unknown {
	const firstValue = getOptionalEntityProperty(entity, firstProperty);
	if (firstValue) return firstValue;
	return getOptionalEntityProperty(entity, secondProperty);
}

function normalizeEntityDisplayValue(value: unknown): string {
	return String(value || "").trim();
}

function getLocationEntityDisplayName(
	entity: CampaignEntityRecord | null | undefined,
): string {
	return normalizeEntityDisplayValue(
		getFirstTruthyOptionalEntityProperty(entity, "name", "title"),
	);
}

function getPersonEntityNamePart(
	entity: CampaignEntityRecord | null | undefined,
	property: string,
): unknown {
	return getOptionalEntityProperty(entity, property) || "";
}

function getPersonEntityDisplayName(
	entity: CampaignEntityRecord | null | undefined,
): string {
	const fullName =
		`${getPersonEntityNamePart(entity, "firstName")} ${getPersonEntityNamePart(
			entity,
			"lastName",
		)}`.trim();
	if (fullName) return fullName;
	return getLocationEntityDisplayName(entity);
}

export function getEntityDisplayName(
	entity: CampaignEntityRecord | null | undefined,
	type: CampaignEntityType,
): string {
	return isLocationEntityType(type)
		? getLocationEntityDisplayName(entity)
		: getPersonEntityDisplayName(entity);
}

function getTruthyPayloadProperty(
	payload: Record<string, unknown>,
	property: string,
	fallbackValue: unknown,
): unknown {
	return payload[property] || fallbackValue;
}

function getFirstTruthyPayloadProperty(
	payload: Record<string, unknown>,
	firstProperty: string,
	secondProperty: string,
): unknown {
	const firstValue = payload[firstProperty];
	if (firstValue) return firstValue;
	return payload[secondProperty];
}

function getCreateEntityNameCandidate(
	type: CampaignEntityType,
	payload: Record<string, unknown>,
): unknown {
	if (isLocationEntityType(type)) return payload.name;
	return getFirstTruthyPayloadProperty(payload, "firstName", "name");
}

function assertEntityName(name: string): void {
	if (name) return;
	const error = new Error("Name is required.") as HttpError;
	error.status = 400;
	throw error;
}

function getPersonEntityLevel(payload: Record<string, unknown>): unknown {
	if (payload.level === "") return "";
	return payload.level || 1;
}

function createLocationEntityData(
	payload: Record<string, unknown>,
	name: string,
	createId: () => CampaignEntityId,
): CampaignEntityRecord {
	return {
		description: "",
		notes: [],
		imageUrl: null,
		collapsed: false,
		isNotesCollapsed: false,
		...payload,
		id: createId(),
		name: String(getTruthyPayloadProperty(payload, "name", name)),
	};
}

function createPersonEntityData(
	payload: Record<string, unknown>,
	name: string,
	createId: () => CampaignEntityId,
): CampaignEntityRecord {
	return {
		firstName: String(getTruthyPayloadProperty(payload, "firstName", name)),
		lastName: String(getTruthyPayloadProperty(payload, "lastName", "")),
		race: getTruthyPayloadProperty(payload, "race", ""),
		class: getTruthyPayloadProperty(payload, "class", ""),
		level: getPersonEntityLevel(payload),
		motivation: getTruthyPayloadProperty(payload, "motivation", ""),
		description: getTruthyPayloadProperty(payload, "description", ""),
		trait: getTruthyPayloadProperty(payload, "trait", ""),
		notes: [],
		...payload,
		id: createId(),
	};
}

function createEntityData(
	type: CampaignEntityType,
	payload: Record<string, unknown>,
	name: string,
	createId: () => CampaignEntityId,
): CampaignEntityRecord {
	return isLocationEntityType(type)
		? createLocationEntityData(payload, name, createId)
		: createPersonEntityData(payload, name, createId);
}

function getReplacementEntities(entities: unknown): CampaignEntityRecord[] {
	return Array.isArray(entities) ? (entities as CampaignEntityRecord[]) : [];
}

function getReplacementSlugCandidate(entity: CampaignEntityRecord): unknown {
	const explicitSlug = getOptionalEntityProperty(entity, "slug");
	if (explicitSlug) return explicitSlug;
	const name = getOptionalEntityProperty(entity, "name");
	if (name) return name;
	return getOptionalEntityProperty(entity, "firstName");
}

function getReplacementSlug(
	repository: CampaignEntityRepository,
	entity: CampaignEntityRecord,
): string {
	return repository.toSlug(getReplacementSlugCandidate(entity) as string);
}

function createTargetSlugSet(
	repository: CampaignEntityRepository,
	requested: CampaignEntityRecord[],
): Set<string> {
	const slugs = requested.map((entity) =>
		getReplacementSlug(repository, entity),
	);
	return new Set(slugs.filter(Boolean));
}

async function deleteStaleEntities({
	repository,
	campaignSlug,
	type,
	current,
	targetSlugs,
}: {
	repository: CampaignEntityRepository;
	campaignSlug: string;
	type: CampaignEntityType;
	current: CampaignEntityRecord[];
	targetSlugs: Set<string>;
}): Promise<void> {
	for (const entity of current) {
		if (entity.slug && !targetSlugs.has(entity.slug)) {
			await repository.delete(campaignSlug, type, entity.slug);
		}
	}
}

async function writeReplacementEntities({
	repository,
	campaignSlug,
	type,
	requested,
}: {
	repository: CampaignEntityRepository;
	campaignSlug: string;
	type: CampaignEntityType;
	requested: CampaignEntityRecord[];
}): Promise<void> {
	for (const [order, entity] of requested.entries()) {
		const slug = getReplacementSlug(repository, entity);
		if (!slug) continue;
		await repository.write(campaignSlug, type, slug, {
			...entity,
			order,
		});
	}
}

function assertCharacterTypeMove(
	type: CampaignEntityType,
	targetType: CampaignEntityType,
): void {
	if (CHARACTER_TYPE_MOVE_TARGETS[type] === targetType) return;
	const error = new Error(
		"Entity can only be moved between characters and NPC.",
	) as HttpError;
	error.status = 400;
	throw error;
}

export function createCampaignEntityCommands(
	repository: CampaignEntityRepository,
) {
	return {
		async list({
			campaignSlug,
			type,
		}: {
			campaignSlug: string;
			type: CampaignEntityType;
		}) {
			assertEntityType(type);
			return repository.list(campaignSlug, type);
		},
		async create({
			campaignSlug,
			type,
			payload = {},
		}: {
			campaignSlug: string;
			type: CampaignEntityType;
			payload?: Record<string, unknown>;
		}) {
			assertEntityType(type);
			const name = repository.sanitizeName(
				getCreateEntityNameCandidate(type, payload),
			);
			assertEntityName(name);
			const entitySlug = await repository.ensureUniqueSlug(
				campaignSlug,
				type,
				repository.toSlug(name),
			);
			return repository.write(
				campaignSlug,
				type,
				entitySlug,
				createEntityData(type, payload, name, repository.createId),
			);
		},
		async update({
			campaignSlug,
			type,
			entitySlug,
			payload = {},
		}: {
			campaignSlug: string;
			type: CampaignEntityType;
			entitySlug: string;
			payload?: Record<string, unknown>;
		}) {
			assertEntityType(type);
			const {
				_updateMentionReferences: updateMentionReferences,
				_mentionOldName: mentionOldName,
				...patch
			} = payload;
			const current = await repository.read(campaignSlug, type, entitySlug);
			const oldDisplayName =
				String(mentionOldName || "").trim() || getEntityDisplayName(current, type);
			const saved = await repository.write(campaignSlug, type, entitySlug, {
				...current,
				...patch,
				id: current.id,
				slug: current.slug,
			});
			if (updateMentionReferences) {
				await repository.updateMentionReferences(
					campaignSlug,
					oldDisplayName,
					getEntityDisplayName(saved, type),
				);
			}
			return repository.read(campaignSlug, type, saved.slug);
		},
		async delete({
			campaignSlug,
			type,
			entitySlug,
		}: {
			campaignSlug: string;
			type: CampaignEntityType;
			entitySlug: string;
		}) {
			assertEntityType(type);
			await repository.delete(campaignSlug, type, entitySlug);
		},
		async replaceAll({
			campaignSlug,
			type,
			entities = [],
		}: {
			campaignSlug: string;
			type: CampaignEntityType;
			entities?: unknown;
		}) {
			assertEntityType(type);
			const requested = getReplacementEntities(entities);
			const current = await repository.list(campaignSlug, type);
			const targetSlugs = createTargetSlugSet(repository, requested);
			await deleteStaleEntities({
				repository,
				campaignSlug,
				type,
				current,
				targetSlugs,
			});
			await writeReplacementEntities({
				repository,
				campaignSlug,
				type,
				requested,
			});
			return repository.list(campaignSlug, type);
		},
		async moveBetweenCharacterTypes({
			campaignSlug,
			type,
			entitySlug,
			targetType,
		}: {
			campaignSlug: string;
			type: CampaignEntityType;
			entitySlug: string;
			targetType: CampaignEntityType;
		}) {
			assertEntityType(type);
			assertEntityType(targetType);
			assertCharacterTypeMove(type, targetType);
			return repository.move(campaignSlug, type, entitySlug, targetType);
		},
	};
}

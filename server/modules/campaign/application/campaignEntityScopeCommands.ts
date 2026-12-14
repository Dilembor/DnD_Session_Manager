import type {
	CampaignEntityRecord,
	CampaignEntityType,
} from "./ports/campaignEntityRepository.ts";
import type { CampaignEntityScopeRepository } from "./ports/campaignEntityScopeRepository.ts";
import type { SessionRecord } from "../../session/application/ports/sessionRepository.ts";

interface HttpError extends Error {
	status?: number;
}

export interface CampaignEntityScopeMoveInput {
	campaignSlug: string;
	fileName: string;
	type: CampaignEntityType;
	targetScope: string;
	entitySlug?: string;
	entityId?: unknown;
}

export const SCOPE_TYPES: readonly CampaignEntityType[] = Object.freeze([
	"npc",
	"locations",
]);

function fail(message: string, status: number): never {
	const error = new Error(message) as HttpError;
	error.status = status;
	throw error;
}

function assertScopeType(type: CampaignEntityType): void {
	if (!SCOPE_TYPES.includes(type)) {
		fail("Only NPC and location entities can change scope.", 400);
	}
}

export function entityKey(type: CampaignEntityType): "locations" | "npcs" {
	return type === "locations" ? "locations" : "npcs";
}

function idsEqual(left: unknown, right: unknown): boolean {
	return String(left ?? "") === String(right ?? "");
}

function displayName(
	type: CampaignEntityType,
	entity: Record<string, unknown> = {},
): unknown {
	if (type === "locations") return entity.name || entity.title || "";
	return (
		`${entity.firstName || ""} ${entity.lastName || ""}`.trim() ||
		entity.name ||
		entity.title ||
		""
	);
}

function cleanEntity(
	entity: Record<string, unknown> = {},
): CampaignEntityRecord {
	return Object.fromEntries(
		Object.entries(entity).filter(([key]) => !key.startsWith("_")),
	) as CampaignEntityRecord;
}

function getSessionEntities(
	session: SessionRecord,
	key: "locations" | "npcs",
): CampaignEntityRecord[] {
	const data = session.data as Record<string, unknown> | undefined;
	const list = data?.[key];
	return Array.isArray(list) ? (list as CampaignEntityRecord[]) : [];
}

export function createCampaignEntityScopeCommands(
	repository: CampaignEntityScopeRepository,
) {
	async function moveToSession({
		campaignSlug,
		fileName,
		type,
		entitySlug,
	}: CampaignEntityScopeMoveInput) {
		if (!entitySlug) fail("Campaign entity slug is required.", 400);
		const [session, storedEntity] = await Promise.all([
			repository.readSession(campaignSlug, fileName),
			repository.readEntity(campaignSlug, type, entitySlug),
		]);
		const entity = cleanEntity(storedEntity);
		const key = entityKey(type);
		const current = getSessionEntities(session, key);
		const sessionData =
			session.data && typeof session.data === "object"
				? (session.data as Record<string, unknown>)
				: undefined;
		const nextSession: SessionRecord = {
			...session,
			data: {
				...sessionData,
				[key]: [
					...current.filter(
						(item) =>
							!idsEqual(item.id, entity.id) && item.slug !== entity.slug,
					),
					entity,
				],
			},
		};
		await repository.writeSession(campaignSlug, fileName, nextSession);
		try {
			await repository.deleteEntity(campaignSlug, type, entitySlug);
		} catch (error) {
			await repository
				.writeSession(campaignSlug, fileName, session)
				.catch(() => {});
			throw error;
		}
		return { entity, session: { ...nextSession, fileName } };
	}

	async function moveToCampaign({
		campaignSlug,
		fileName,
		type,
		entityId,
	}: CampaignEntityScopeMoveInput) {
		const session = await repository.readSession(campaignSlug, fileName);
		const key = entityKey(type);
		const current = getSessionEntities(session, key);
		const entity = current.find((item) => idsEqual(item.id, entityId));
		if (!entity) fail("Session entity not found.", 404);
		const name = repository.sanitizeName(displayName(type, entity));
		if (!name) fail("Name is required.", 400);
		const slug = await repository.ensureUniqueSlug(
			campaignSlug,
			type,
			repository.toSlug(name),
		);
		const savedEntity = await repository.writeEntity(
			campaignSlug,
			type,
			slug,
			{ ...cleanEntity(entity), id: entity.id },
		);
		const sessionData =
			session.data && typeof session.data === "object"
				? (session.data as Record<string, unknown>)
				: undefined;
		const nextSession: SessionRecord = {
			...session,
			data: {
				...sessionData,
				[key]: current.filter((item) => !idsEqual(item.id, entityId)),
			},
		};
		try {
			await repository.writeSession(campaignSlug, fileName, nextSession);
		} catch (error) {
			await repository
				.deleteEntity(campaignSlug, type, slug)
				.catch(() => {});
			throw error;
		}
		return { entity: savedEntity, session: { ...nextSession, fileName } };
	}

	return {
		async move(input: CampaignEntityScopeMoveInput) {
			assertScopeType(input.type);
			if (input.targetScope === "session") return moveToSession(input);
			if (input.targetScope === "campaign") return moveToCampaign(input);
			return fail("Invalid target scope.", 400);
		},
	};
}

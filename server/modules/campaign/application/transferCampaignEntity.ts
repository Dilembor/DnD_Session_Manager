import type {
	CampaignEntityRecord,
	CampaignEntityType,
} from "./ports/campaignEntityRepository.ts";
import type { SessionRecord } from "../../session/application/ports/sessionRepository.ts";
import { SCOPE_TYPES, entityKey } from "./campaignEntityScopeCommands.ts";

interface HttpError extends Error {
	status?: number;
	rollbackError?: unknown;
}

export interface TransferEndpointInput {
	campaignSlug?: unknown;
	scope?: unknown;
	fileName?: unknown;
	entitySlug?: unknown;
	entityId?: unknown;
}

export interface NormalizedTransferEndpoint {
	campaignSlug: string;
	scope: "campaign" | "session";
	fileName: string | null;
}

export interface EntityTransferRepository {
	readCampaign(slug: string): Promise<unknown>;
	readEntity(
		campaignSlug: string,
		type: CampaignEntityType,
		entitySlug: string,
	): Promise<CampaignEntityRecord>;
	listEntities(
		campaignSlug: string,
		type: CampaignEntityType,
	): Promise<CampaignEntityRecord[]>;
	writeEntity(
		campaignSlug: string,
		type: CampaignEntityType,
		entitySlug: string,
		data: CampaignEntityRecord,
	): Promise<CampaignEntityRecord>;
	deleteEntity(
		campaignSlug: string,
		type: CampaignEntityType,
		entitySlug: string,
	): Promise<unknown>;
	readSession(campaignSlug: string, fileName: string): Promise<SessionRecord>;
	writeSession(
		campaignSlug: string,
		fileName: string,
		session: SessionRecord,
	): Promise<unknown>;
	sanitizeName(name: unknown): string;
	toSlug(name: string): string;
	ensureUniqueSlug(
		campaignSlug: string,
		type: CampaignEntityType,
		baseSlug: string,
	): Promise<string>;
}

export interface TransferCampaignEntityInput {
	campaignSlug: string;
	type: CampaignEntityType;
	source: TransferEndpointInput;
	target: TransferEndpointInput;
}

function fail(message: string, status = 400): never {
	const error = new Error(message) as HttpError;
	error.status = status;
	throw error;
}

function requireSegment(value: unknown, label: string): string {
	if (
		typeof value !== "string" ||
		!value.trim() ||
		value === "." ||
		value === ".." ||
		/[\\/\0]/.test(value)
	) {
		fail(`${label} is invalid.`);
	}
	return value;
}

function normalizeEndpoint(
	endpoint: unknown,
	defaultCampaign: string,
): NormalizedTransferEndpoint {
	if (!endpoint || typeof endpoint !== "object" || Array.isArray(endpoint)) {
		fail("Invalid entity scope.");
	}
	const candidate = endpoint as TransferEndpointInput;
	const campaignSlug = requireSegment(
		candidate.campaignSlug || defaultCampaign,
		"Campaign",
	);
	if (candidate.scope !== "campaign" && candidate.scope !== "session") {
		fail("Invalid entity scope.");
	}
	return {
		campaignSlug,
		scope: candidate.scope,
		fileName:
			candidate.scope === "session"
				? requireSegment(candidate.fileName, "Session")
				: null,
	};
}

function getEntityName(
	type: CampaignEntityType,
	entity: CampaignEntityRecord,
): unknown {
	if (type === "locations") return entity.name || entity.title || "";
	return (
		`${entity.firstName || ""} ${entity.lastName || ""}`.trim() ||
		entity.name ||
		entity.title ||
		""
	);
}

function getSessionItems(
	session: SessionRecord,
	key: "locations" | "npcs",
): CampaignEntityRecord[] {
	const data = session.data as Record<string, unknown> | undefined;
	const items = data?.[key];
	return Array.isArray(items) ? (items as CampaignEntityRecord[]) : [];
}

function updateSession(
	session: SessionRecord,
	key: "locations" | "npcs",
	items: CampaignEntityRecord[],
): SessionRecord {
	const sessionData =
		session.data && typeof session.data === "object"
			? (session.data as Record<string, unknown>)
			: undefined;
	return { ...session, data: { ...sessionData, [key]: items } };
}

export function createTransferCampaignEntity(
	repository: EntityTransferRepository,
) {
	return async function transferCampaignEntity({
		campaignSlug,
		type,
		source,
		target,
	}: TransferCampaignEntityInput) {
		if (!SCOPE_TYPES.includes(type)) {
			fail("Only NPC and location entities can change scope.");
		}
		const from = normalizeEndpoint(source, campaignSlug);
		const to = normalizeEndpoint(target, campaignSlug);
		if (from.campaignSlug !== campaignSlug) {
			fail("Source campaign does not match request.");
		}
		if (
			from.campaignSlug.toLowerCase() === to.campaignSlug.toLowerCase() &&
			from.scope === to.scope &&
			String(from.fileName || "").toLowerCase() ===
				String(to.fileName || "").toLowerCase()
		) {
			fail("Source and destination are the same.");
		}
		await repository.readCampaign(from.campaignSlug);
		if (to.campaignSlug !== from.campaignSlug) {
			await repository.readCampaign(to.campaignSlug);
		}
		const key = entityKey(type);
		let sourceSession: SessionRecord | undefined;
		let sourceSlug: string | undefined;
		let entity: CampaignEntityRecord | undefined;
		if (from.scope === "campaign") {
			sourceSlug = requireSegment(source.entitySlug, "Entity");
			entity = await repository.readEntity(
				from.campaignSlug,
				type,
				sourceSlug,
			);
		} else {
			if (
				source.entityId === undefined ||
				source.entityId === null ||
				source.entityId === ""
			) {
				fail("Entity ID is required.");
			}
			sourceSession = await repository.readSession(
				from.campaignSlug,
				from.fileName as string,
			);
			const items = getSessionItems(sourceSession, key);
			entity = items.find(
				(item) => String(item.id) === String(source.entityId),
			);
			if (!entity) fail("Session entity not found.", 404);
		}
		if (
			!entity ||
			typeof entity !== "object" ||
			entity.id === undefined ||
			entity.id === null
		) {
			fail("Entity has no ID.");
		}
		const cleaned = Object.fromEntries(
			Object.entries(entity).filter(([name]) => !name.startsWith("_")),
		) as CampaignEntityRecord;
		let targetSession: SessionRecord | undefined;
		let targetSlug: string | undefined;
		let savedEntity: CampaignEntityRecord = cleaned;
		if (to.scope === "campaign") {
			const entities = await repository.listEntities(to.campaignSlug, type);
			if (
				entities.some((item) => String(item.id) === String(entity.id))
			) {
				fail("Destination already contains this entity ID.", 409);
			}
			const name = repository.sanitizeName(getEntityName(type, entity));
			if (!name) fail("Name is required.");
			targetSlug = await repository.ensureUniqueSlug(
				to.campaignSlug,
				type,
				repository.toSlug(name),
			);
			try {
				savedEntity = await repository.writeEntity(
					to.campaignSlug,
					type,
					targetSlug,
					cleaned,
				);
			} catch (error) {
				await repository
					.deleteEntity(to.campaignSlug, type, targetSlug)
					.catch(() => {});
				throw error;
			}
		} else {
			targetSession = await repository.readSession(
				to.campaignSlug,
				to.fileName as string,
			);
			const items = getSessionItems(targetSession, key);
			if (items.some((item) => String(item.id) === String(entity.id))) {
				fail("Destination already contains this entity ID.", 409);
			}
			try {
				await repository.writeSession(
					to.campaignSlug,
					to.fileName as string,
					updateSession(targetSession, key, [...items, cleaned]),
				);
			} catch (error) {
				await repository
					.writeSession(
						to.campaignSlug,
						to.fileName as string,
						targetSession,
					)
					.catch(() => {});
				throw error;
			}
		}
		let updatedSourceSession: SessionRecord | null = null;
		try {
			if (from.scope === "campaign") {
				await repository.deleteEntity(
					from.campaignSlug,
					type,
					sourceSlug as string,
				);
			} else {
				const items = getSessionItems(sourceSession as SessionRecord, key);
				updatedSourceSession = updateSession(
					sourceSession as SessionRecord,
					key,
					items.filter((item) => String(item.id) !== String(entity.id)),
				);
				await repository.writeSession(
					from.campaignSlug,
					from.fileName as string,
					updatedSourceSession,
				);
			}
		} catch (error) {
			const rollbackCarrier = error as HttpError;
			try {
				if (from.scope === "campaign") {
					await repository.writeEntity(
						from.campaignSlug,
						type,
						sourceSlug as string,
						entity,
					);
				} else {
					await repository.writeSession(
						from.campaignSlug,
						from.fileName as string,
						sourceSession as SessionRecord,
					);
				}
				if (to.scope === "campaign") {
					await repository.deleteEntity(
						to.campaignSlug,
						type,
						targetSlug as string,
					);
				} else {
					await repository.writeSession(
						to.campaignSlug,
						to.fileName as string,
						targetSession as SessionRecord,
					);
				}
			} catch (rollbackError) {
				rollbackCarrier.rollbackError = rollbackError;
			}
			throw error;
		}
		return {
			entity: savedEntity,
			source: from,
			target: to,
			sourceSession: updatedSourceSession
				? { ...updatedSourceSession, fileName: from.fileName }
				: null,
		};
	};
}

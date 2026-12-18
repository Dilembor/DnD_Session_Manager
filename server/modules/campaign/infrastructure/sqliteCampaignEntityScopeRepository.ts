import type {
	CampaignEntityRecord,
	CampaignEntityType,
} from "../application/ports/campaignEntityRepository.ts";
import {
	createCampaignEntityScopeRepositoryPort,
	type CampaignEntityScopeRepository,
} from "../application/ports/campaignEntityScopeRepository.ts";
import type { SessionRecord } from "../../session/application/ports/sessionRepository.ts";
import type { SqliteStorage } from "../../../storage.ts";

export function createSqliteCampaignEntityScopeRepository(
	storage: SqliteStorage,
): Readonly<CampaignEntityScopeRepository> {
	return createCampaignEntityScopeRepositoryPort({
		readEntity: (campaignSlug: string, type: CampaignEntityType, entitySlug: string) =>
			storage.readEntity(campaignSlug, type, entitySlug) as Promise<CampaignEntityRecord>,
		writeEntity: (
			campaignSlug: string,
			type: CampaignEntityType,
			entitySlug: string,
			entity: CampaignEntityRecord,
		) =>
			storage.writeEntity(campaignSlug, type, entitySlug, entity) as Promise<CampaignEntityRecord>,
		deleteEntity: (campaignSlug: string, type: CampaignEntityType, entitySlug: string) =>
			storage.deleteEntity(campaignSlug, type, entitySlug),
		readSession: (campaignSlug: string, fileName: string) =>
			storage.readSession(campaignSlug, fileName) as Promise<SessionRecord>,
		writeSession: async (campaignSlug: string, fileName: string, session: SessionRecord) => {
			await storage.writeSession(campaignSlug, fileName, session);
			return { ...session, fileName };
		},
		sanitizeName: (name: unknown) => storage.sanitizeName(name),
		toSlug: (name: string) => storage.campaignSlug(name),
		ensureUniqueSlug: (
			campaignSlug: string,
			type: CampaignEntityType,
			baseSlug: string,
		) => storage.ensureUniqueEntitySlug(campaignSlug, type, baseSlug),
	});
}

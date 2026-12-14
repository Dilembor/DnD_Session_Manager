import {
	createCampaignEntityRepositoryPort,
	type CampaignEntityRecord,
	type CampaignEntityRepository,
	type CampaignEntityType,
} from "../application/ports/campaignEntityRepository.ts";
import type { SqliteStorage } from "../../../storage.ts";

export function createSqliteCampaignEntityRepository(
	storage: SqliteStorage,
): Readonly<CampaignEntityRepository> {
	return createCampaignEntityRepositoryPort({
		list: (campaignSlug: string, type: CampaignEntityType) =>
			storage.listEntities(campaignSlug, type) as Promise<CampaignEntityRecord[]>,
		read: (campaignSlug: string, type: CampaignEntityType, entitySlug: string) =>
			storage.readEntity(campaignSlug, type, entitySlug) as Promise<CampaignEntityRecord>,
		write: (
			campaignSlug: string,
			type: CampaignEntityType,
			entitySlug: string,
			data: CampaignEntityRecord,
		) =>
			storage.writeEntity(campaignSlug, type, entitySlug, data) as Promise<
				CampaignEntityRecord & { slug: string }
			>,
		delete: (campaignSlug: string, type: CampaignEntityType, entitySlug: string) =>
			storage.deleteEntity(campaignSlug, type, entitySlug),
		createId: () => storage.createId(),
		sanitizeName: (name: unknown) => storage.sanitizeName(name),
		toSlug: (name: string) => storage.campaignSlug(name),
		ensureUniqueSlug: (
			campaignSlug: string,
			type: CampaignEntityType,
			baseSlug: string,
		) => storage.ensureUniqueEntitySlug(campaignSlug, type, baseSlug),
		updateMentionReferences: (campaignSlug: string, oldName: string, newName: string) =>
			storage.updateCampaignMentionReferences(campaignSlug, oldName, newName),
		move: (
			campaignSlug: string,
			type: CampaignEntityType,
			entitySlug: string,
			targetType: CampaignEntityType,
		) =>
			storage.moveEntity(
				campaignSlug,
				type,
				entitySlug,
				targetType,
			) as Promise<CampaignEntityRecord>,
	});
}

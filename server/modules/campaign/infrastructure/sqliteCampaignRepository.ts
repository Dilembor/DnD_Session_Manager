import {
	createCampaignRepositoryPort,
	type CampaignRecord,
	type CampaignRepository,
} from "../application/ports/campaignRepository.ts";
import type { SqliteStorage } from "../../../storage.ts";

export function createSqliteCampaignRepository(
	storage: SqliteStorage,
): Readonly<CampaignRepository> {
	return createCampaignRepositoryPort({
		metaExists: (slug: string) => storage.campaignExists(slug),
		dataExists: (slug: string) => storage.campaignExists(slug),
		list: () => storage.listCampaignsDetailed() as Promise<CampaignRecord[]>,
		read: (slug: string) => storage.readCampaign(slug) as Promise<CampaignRecord>,
		write: async (slug: string, campaign: CampaignRecord) =>
			(await storage.writeCampaign(slug, campaign)) as CampaignRecord,
		initialize: async (_slug: string) => undefined,
		rename: (oldSlug: string, newSlug: string) =>
			storage.renameCampaignData(oldSlug, newSlug),
		remove: (slug: string, options?: { moveImagesToGeneral?: boolean }) =>
			storage.deleteCampaignData(slug, options),
		hasImages: (slug: string) => storage.campaignHasImages(slug),
		exportBundle: (slug: string) => storage.exportCampaignBundle(slug),
		sanitizeName: (name: unknown) => storage.sanitizeName(name),
		toSlug: (name: string) => storage.campaignSlug(name),
		ensureUniqueSlug: (baseSlug: string, currentSlug?: string) =>
			storage.ensureUniqueCampaignSlug(baseSlug, currentSlug),
		createId: () => storage.createId(),
		replaceImageSlugReferences: (
			campaign: CampaignRecord,
			oldSlug: string,
			newSlug: string,
		) => storage.replaceImageSlugReferences(campaign, oldSlug, newSlug),
		normalizeSourceList: (sources: unknown) => storage.normalizeSourceList(sources),
	});
}

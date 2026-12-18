import type { SqliteStorage } from "../../../storage.ts";

export function createSqliteEntityTransferRepository(storage: SqliteStorage) {
	return {
		readCampaign: (slug: string) => storage.readCampaign(slug),
		readEntity: (campaignSlug: string, type: string, entitySlug: string) =>
			storage.readEntity(campaignSlug, type, entitySlug),
		listEntities: (campaignSlug: string, type: string) =>
			storage.listEntities(campaignSlug, type),
		writeEntity: (
			campaignSlug: string,
			type: string,
			entitySlug: string,
			data: Record<string, unknown>,
		) => storage.writeEntity(campaignSlug, type, entitySlug, data),
		deleteEntity: (campaignSlug: string, type: string, entitySlug: string) =>
			storage.deleteEntity(campaignSlug, type, entitySlug),
		readSession: (campaignSlug: string, fileName: string) =>
			storage.readSession(campaignSlug, fileName),
		writeSession: (slug: string, fileName: string, session: Record<string, unknown>) =>
			storage.writeSession(slug, fileName, session),
		sanitizeName: (name: unknown) => storage.sanitizeName(name),
		toSlug: (name: string) => storage.campaignSlug(name),
		ensureUniqueSlug: (campaignSlug: string, type: string, baseSlug: string) =>
			storage.ensureUniqueEntitySlug(campaignSlug, type, baseSlug),
	};
}

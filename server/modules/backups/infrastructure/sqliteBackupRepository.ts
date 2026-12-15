import {
	createBackupRepositoryPort,
	type BackupBundle,
	type BackupImportStrategy,
	type BackupRepository,
} from "../application/ports/backupRepository.ts";
import type { SqliteStorage } from "../../../storage.ts";

export function createSqliteBackupRepository(
	storage: SqliteStorage,
): Readonly<BackupRepository> {
	return createBackupRepositoryPort({
		listCampaignSlugs: () => storage.listExportableCampaignSlugs(),
		exportCampaignBundle: (slug: string) => storage.exportCampaignBundle(slug),
		exportCampaignArchiveBundle: (slug: string) =>
			storage.exportCampaignArchiveBundle(slug),
		exportApplicationDataArchiveBundle: (campaignSlugs?: string[]) =>
			storage.exportApplicationDataArchiveBundle(campaignSlugs),
		exportCampaignPartialArchiveBundle: (slug: string, sections: string[]) =>
			storage.exportCampaignPartialArchiveBundle(slug, sections),
		importCampaignPartialArchiveBundle: (targetSlug: string, bundle: BackupBundle) =>
			storage.importCampaignPartialArchiveBundle(targetSlug, bundle),
		clearAllCampaignData: () => storage.clearAllCampaignData(),
		findCampaignSlugById: (id: string | number) => storage.findCampaignSlugById(id),
		importCampaignBundle: (
			bundle: BackupBundle,
			options?: { forcedSlug?: string; replaceExisting?: boolean },
		) => storage.importCampaignBundle(bundle, options),
		importCampaignArchiveBundleWithStrategy: (
			bundle: BackupBundle,
			strategy: BackupImportStrategy,
		) => storage.importCampaignArchiveBundleWithStrategy(bundle, strategy),
		importApplicationDataArchiveBundle: (bundle: BackupBundle) =>
			storage.importApplicationDataArchiveBundle(bundle),
	});
}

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
		withArchiveSnapshot: storage.withArchiveLock,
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
		findCampaignSlugsById: async (id: string | number) => {
			const primary = await storage.findCampaignSlugById(id);
			const all =
				typeof storage.findCampaignSlugsById === "function"
					? await storage.findCampaignSlugsById(id)
					: [];
			if (all.length > 0) return all;
			return primary ? [primary] : [];
		},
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
		replaceAllFromArchive: (input: {
			entries: unknown[];
			applicationData?: Record<string, unknown> | null;
			preserveImages?: boolean;
		}) => storage.replaceAllFromArchive(input),
		importArchiveBatchWithStrategy: (input: {
			entries: Record<string, unknown>[];
			applicationData?: Record<string, unknown> | null;
			strategy?: "append" | "replace_by_id";
		}) => storage.importArchiveBatchWithStrategy(input),
	});
}

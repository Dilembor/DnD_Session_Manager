export type BackupBundle = Record<string, unknown>;
export type BackupImportStrategy = "append" | "replace_by_id" | "wipe_and_replace";

export interface BackupRepository {
	listCampaignSlugs(): Promise<string[]>;
	exportCampaignBundle(slug: string): Promise<BackupBundle>;
	exportCampaignArchiveBundle(slug: string): Promise<BackupBundle>;
	exportApplicationDataArchiveBundle(campaignSlugs?: string[]): Promise<BackupBundle>;
	exportCampaignPartialArchiveBundle(slug: string, sections: string[]): Promise<BackupBundle>;
	importCampaignPartialArchiveBundle(
		targetSlug: string,
		bundle: BackupBundle,
	): Promise<unknown>;
	clearAllCampaignData(): Promise<void>;
	findCampaignSlugById(id: string | number): Promise<string | null>;
	importCampaignBundle(
		bundle: BackupBundle,
		options?: { forcedSlug?: string; replaceExisting?: boolean },
	): Promise<unknown>;
	importCampaignArchiveBundleWithStrategy(
		bundle: BackupBundle,
		strategy: BackupImportStrategy,
	): Promise<unknown>;
	importApplicationDataArchiveBundle(bundle: BackupBundle): Promise<unknown>;
}

const REQUIRED_METHODS: readonly (keyof BackupRepository)[] = Object.freeze([
	"listCampaignSlugs",
	"exportCampaignBundle",
	"exportCampaignArchiveBundle",
	"exportApplicationDataArchiveBundle",
	"exportCampaignPartialArchiveBundle",
	"importCampaignPartialArchiveBundle",
	"clearAllCampaignData",
	"findCampaignSlugById",
	"importCampaignBundle",
	"importCampaignArchiveBundleWithStrategy",
	"importApplicationDataArchiveBundle",
]);

export function createBackupRepositoryPort(
	implementation: BackupRepository = {} as BackupRepository,
): Readonly<BackupRepository> {
	for (const method of REQUIRED_METHODS) {
		if (typeof implementation[method] !== "function") {
			throw new TypeError(`Backup repository requires ${method}().`);
		}
	}
	return Object.freeze(
		Object.fromEntries(
			REQUIRED_METHODS.map((method) => [
				method,
				(implementation[method] as (...args: unknown[]) => unknown).bind(implementation),
			]),
		),
	) as Readonly<BackupRepository>;
}

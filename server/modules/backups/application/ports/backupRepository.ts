export type BackupBundle = Record<string, unknown>;
export type BackupImportStrategy = "append" | "replace_by_id" | "wipe_and_replace";

export interface BackupRepository {
	withArchiveSnapshot?<T>(operation: () => Promise<T>): Promise<T>;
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
	findCampaignSlugsById?(id: string | number): Promise<string[]>;
	replaceAllFromArchive?(input: {
		entries: unknown[];
		applicationData?: Record<string, unknown> | null;
		preserveImages?: boolean;
	}): Promise<unknown>;
	importArchiveBatchWithStrategy?(input: {
		entries: Record<string, unknown>[];
		applicationData?: Record<string, unknown> | null;
		strategy?: "append" | "replace_by_id";
	}): Promise<{ imported: number }>;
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

const OPTIONAL_METHODS: readonly (keyof BackupRepository)[] = Object.freeze([
	"withArchiveSnapshot",
	"findCampaignSlugsById",
	"replaceAllFromArchive",
	"importArchiveBatchWithStrategy",
]);

export function createBackupRepositoryPort(
	implementation: BackupRepository = {} as BackupRepository,
): Readonly<BackupRepository> {
	for (const method of REQUIRED_METHODS) {
		if (typeof implementation[method] !== "function") {
			throw new TypeError(`Backup repository requires ${method}().`);
		}
	}
	const entries: Array<[keyof BackupRepository, unknown]> = REQUIRED_METHODS.map((method) => [
		method,
		(implementation[method] as (...args: unknown[]) => unknown).bind(implementation),
	]);
	for (const method of OPTIONAL_METHODS) {
		if (typeof implementation[method] === "function") {
			entries.push([
				method,
				(implementation[method] as (...args: unknown[]) => unknown).bind(implementation),
			]);
		}
	}
	return Object.freeze(Object.fromEntries(entries)) as Readonly<BackupRepository>;
}

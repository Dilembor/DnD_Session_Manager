import path from "node:path";
import { migrateLegacyJsonToSqlite, type MigrationReceipt } from "./db/migrateFromJson.ts";
import { initializeSchema } from "./db/schema.ts";
import { searchCampaignFts, type FtsSearchHit } from "./db/searchIndex.ts";
import { openSqliteDatabase, type SqliteDatabase } from "./db/sqliteClient.ts";
import { createAiResponsesStorage } from "./storage/aiResponses.ts";
import { recoverPendingImageTransactions } from "./storage/archiveImageTx.ts";
import { createArchivesStorage } from "./storage/archives.ts";
import { createBestiaryStorage } from "./storage/bestiary.ts";
import { createCampaignsStorage, replaceImageSlugReferences } from "./storage/campaigns.ts";
import { createEntitiesStorage } from "./storage/entities.ts";
import {
	createEncounterTemplatesStorage,
	type EncounterTemplateRecord,
} from "./storage/encounterTemplates.ts";
import { createImagesStorage } from "./storage/images.ts";
import {
	campaignSlug,
	createId,
	createStoragePaths,
	CUSTOM_BESTIARY_SOURCE,
	ensureDir,
	ENTITY_TYPES,
	exists,
	readJson,
	renameWithRetry,
	ROOT_DIR,
	sanitizeName,
	sessionFileName,
	writeJson,
} from "./storage/paths.ts";
import { getPreviewOrDefaultDb, withCampaignPreview } from "./storage/preview.ts";
import {
	createSettingsStorage,
	normalizeSettings,
	normalizeSourceList,
} from "./storage/settings.ts";
import {
	createRandomTablesStorage,
	type RandomTableRecord,
	type StoredRandomTable,
} from "./storage/randomTables.ts";
import { createSessionsStorage } from "./storage/sessions.ts";

export interface SqliteStorageOptions {
	dataDir?: string;
	rootDir?: string;
	dbPath?: string;
}

export function createSqliteStorage(options: SqliteStorageOptions = {}) {
	const paths = createStoragePaths(options);
	let defaultDb: SqliteDatabase | null = null;
	let initializedPromise: Promise<MigrationReceipt | null> | null = null;

	function getDefaultDb(): SqliteDatabase {
		if (!defaultDb || !defaultDb.isOpen()) {
			defaultDb = openSqliteDatabase(paths.DB_PATH);
			initializeSchema(defaultDb);
		}
		return defaultDb;
	}

	function getDb(): SqliteDatabase {
		return getPreviewOrDefaultDb(getDefaultDb);
	}

	const storageRef: Record<string, unknown> = {};

	const settingsStorage = createSettingsStorage(getDb);
	const randomTablesStorage = createRandomTablesStorage({
		getDb,
		paths,
		getCreateId: () => storageRef.createId as () => string,
	});
	const bestiaryStorage = createBestiaryStorage({
		getDb,
		paths,
		getCreateId: () => storageRef.createId as () => string,
		getReadJson: () => storageRef.readJson as (filePath: string) => Promise<unknown>,
		getExists: () => storageRef.exists as (filePath: string) => Promise<boolean>,
	});
	const sessionsStorage = createSessionsStorage({
		getDb,
		getCreateId: () => storageRef.createId as () => string,
	});
	const entitiesStorage = createEntitiesStorage({
		getDb,
		getCreateId: () => storageRef.createId as () => string,
	});
	const encounterTemplatesStorage = createEncounterTemplatesStorage({
		getDb,
		getCreateId: () => storageRef.createId as () => string,
	});
	const imagesStorage = createImagesStorage({ getDb, paths });
	const campaignsStorage = createCampaignsStorage({
		getDb,
		paths,
		getCreateId: () => storageRef.createId as () => string,
		listSessions: (...args) => sessionsStorage.listSessions(...args),
		moveCampaignImagesToGeneral: (...args) =>
			imagesStorage.moveCampaignImagesToGeneral(...args),
	});
	const aiResponsesStorage = createAiResponsesStorage({
		getDb,
		getCreateId: () => storageRef.createId as () => string,
	});
	const archivesStorage = createArchivesStorage({
		getDb,
		paths,
		getCreateId: () => storageRef.createId as () => string,
		readCampaign: (...args) =>
			(storageRef.readCampaign as typeof campaignsStorage.readCampaign)(...args),
		writeCampaign: (...args) =>
			(storageRef.writeCampaign as typeof campaignsStorage.writeCampaign)(...args),
		campaignExists: (...args) =>
			(storageRef.campaignExists as typeof campaignsStorage.campaignExists)(...args),
		deleteCampaignData: (...args) =>
			(storageRef.deleteCampaignData as typeof campaignsStorage.deleteCampaignData)(...args),
		ensureUniqueCampaignSlug: (...args) =>
			(storageRef.ensureUniqueCampaignSlug as typeof campaignsStorage.ensureUniqueCampaignSlug)(
				...args,
			),
		findCampaignSlugById: (...args) =>
			(storageRef.findCampaignSlugById as typeof campaignsStorage.findCampaignSlugById)(...args),
		findCampaignSlugsById: (...args) =>
			(storageRef.findCampaignSlugsById as typeof campaignsStorage.findCampaignSlugsById)(
				...args,
			),
		normalizeCustomBestiaryMonster: bestiaryStorage.normalizeCustomBestiaryMonster,
		readSessionBundle: sessionsStorage.readSessionBundle,
		listSessions: (...args) =>
			(storageRef.listSessions as typeof sessionsStorage.listSessions)(...args),
		readSession: (...args) =>
			(storageRef.readSession as typeof sessionsStorage.readSession)(...args),
		writeSession: (...args) =>
			(storageRef.writeSession as typeof sessionsStorage.writeSession)(...args),
		ensureUniqueSessionFile: (...args) =>
			(storageRef.ensureUniqueSessionFile as typeof sessionsStorage.ensureUniqueSessionFile)(
				...args,
			),
		listEntities: (...args) =>
			(storageRef.listEntities as typeof entitiesStorage.listEntities)(...args),
		writeEntity: (...args) =>
			(storageRef.writeEntity as typeof entitiesStorage.writeEntity)(...args),
		ensureUniqueEntitySlug: (...args) =>
			(storageRef.ensureUniqueEntitySlug as typeof entitiesStorage.ensureUniqueEntitySlug)(
				...args,
			),
		readAiResponses: (...args) =>
			(storageRef.readAiResponses as typeof aiResponsesStorage.readAiResponses)(...args),
		readSettings: () =>
			(storageRef.readSettings as typeof settingsStorage.readSettings)(),
		readCustomBestiary: (...args) =>
			(storageRef.readCustomBestiary as typeof bestiaryStorage.readCustomBestiary)(...args),
		readFavorites: (...args) =>
			(storageRef.readFavorites as typeof bestiaryStorage.readFavorites)(...args),
		listEncounterTemplates: () => encounterTemplatesStorage.listEncounterTemplates(),
		normalizeEncounterTemplate: encounterTemplatesStorage.normalizeEncounterTemplate,
		readStoredRandomTables: () =>
			(storageRef.readStoredRandomTables as typeof randomTablesStorage.readStoredRandomTables)(),
	});

	async function repairReservedBestiaryCampaigns(db: SqliteDatabase): Promise<void> {
		const rows = db.all<{ slug: string }>(
			`SELECT slug FROM campaigns WHERE LOWER(slug) = 'bestiary'`,
		);
		for (const row of rows) {
			const targetSlug = await campaignsStorage.ensureUniqueCampaignSlug(row.slug);
			await campaignsStorage.renameCampaignData(row.slug, targetSlug);
		}
	}

	async function initializeStorage(): Promise<MigrationReceipt | null> {
		if (initializedPromise) return initializedPromise;
		initializedPromise = (async () => {
			try {
				const db = getDefaultDb();
				await recoverPendingImageTransactions(paths.DATA_DIR, db);
				const receipt = await migrateLegacyJsonToSqlite({
					dataDir: paths.DATA_DIR,
					db,
					normalizeCustomBestiaryMonster: bestiaryStorage.normalizeCustomBestiaryMonster,
					normalizeSettings,
					normalizeAiResponses: aiResponsesStorage.normalizeSavedAiResponses,
				});
				await repairReservedBestiaryCampaigns(db);
				await ensureDir(paths.IMAGES_DIR);
				return receipt;
			} catch (error) {
				initializedPromise = null;
				throw error;
			}
		})();
		return initializedPromise;
	}

	function close(): void {
		initializedPromise = null;
		if (defaultDb) {
			defaultDb.close();
			defaultDb = null;
		}
	}

	function searchCampaignContent(
		slug: string,
		query: string,
		limit = 50,
	): FtsSearchHit[] {
		return searchCampaignFts(getDb(), path.basename(String(slug || "")), query, limit);
	}

	Object.assign(storageRef, {
		DATA_DIR: paths.DATA_DIR,
		CAMPAIGNS_DIR: paths.CAMPAIGNS_DIR,
		BESTIARY_DIR: paths.BESTIARY_DIR,
		CUSTOM_BESTIARY_SOURCE,
		SPELLS_DIR: paths.SPELLS_DIR,
		IMAGES_DIR: paths.IMAGES_DIR,
		DB_PATH: paths.DB_PATH,
		ENTITY_TYPES,
		getDb,
		initializeStorage,
		close,
		searchCampaignContent,
		createId,
		sanitizeName,
		campaignSlug,
		sessionFileName,
		campaignDir: paths.campaignDir,
		withCampaignPreview: <T>(slug: string, action: () => Promise<T>) =>
			withCampaignPreview(getDefaultDb, slug, action),
		campaignAiResponsesPath: paths.campaignAiResponsesPath,
		aiResponsesPath: paths.aiResponsesPath,
		campaignImagesDir: paths.campaignImagesDir,
		campaignMetaPath: paths.campaignMetaPath,
		sessionPath: paths.sessionPath,
		ensureDir,
		exists,
		readJson,
		writeJson,
		renameWithRetry,
		listEntities: entitiesStorage.listEntities,
		readEntity: entitiesStorage.readEntity,
		writeEntity: entitiesStorage.writeEntity,
		deleteEntity: entitiesStorage.deleteEntity,
		updateCampaignMentionReferences: entitiesStorage.updateCampaignMentionReferences,
		moveEntity: entitiesStorage.moveEntity,
		readFavorites: bestiaryStorage.readFavorites,
		writeFavorites: bestiaryStorage.writeFavorites,
		readAiResponses: aiResponsesStorage.readAiResponses,
		getAiResponsesStorageStats: aiResponsesStorage.getAiResponsesStorageStats,
		writeAiResponses: aiResponsesStorage.writeAiResponses,
		addAiResponse: aiResponsesStorage.addAiResponse,
		getAiResponse: aiResponsesStorage.getAiResponse,
		updateAiResponse: aiResponsesStorage.updateAiResponse,
		deleteAiResponse: aiResponsesStorage.deleteAiResponse,
		clearAiResponses: aiResponsesStorage.clearAiResponses,
		readSettings: settingsStorage.readSettings,
		updateSettings: settingsStorage.updateSettings,
		readStoredRandomTables: randomTablesStorage.readStoredRandomTables,
		writeStoredRandomTables: randomTablesStorage.writeStoredRandomTables,
		listRandomTables: randomTablesStorage.listRandomTables,
		getRandomTable: randomTablesStorage.getRandomTable,
		upsertRandomTable: randomTablesStorage.upsertRandomTable,
		deleteRandomTableRow: randomTablesStorage.deleteRandomTableRow,
		campaignExists: campaignsStorage.campaignExists,
		listCampaignSlugs: campaignsStorage.listCampaignSlugs,
		listExportableCampaignSlugs: campaignsStorage.listExportableCampaignSlugs,
		readCampaign: campaignsStorage.readCampaign,
		writeCampaign: campaignsStorage.writeCampaign,
		sessionExists: sessionsStorage.sessionExists,
		readSession: sessionsStorage.readSession,
		writeSession: sessionsStorage.writeSession,
		deleteSession: sessionsStorage.deleteSession,
		renameSession: sessionsStorage.renameSession,
		listSessions: sessionsStorage.listSessions,
		listCampaignsDetailed: campaignsStorage.listCampaignsDetailed,
		withArchiveLock: archivesStorage.withArchiveLock,
		exportCampaignBundle: archivesStorage.exportCampaignBundle,
		exportCampaignArchiveBundle: archivesStorage.exportCampaignArchiveBundle,
		exportApplicationDataArchiveBundle: archivesStorage.exportApplicationDataArchiveBundle,
		exportCampaignPartialArchiveBundle: archivesStorage.exportCampaignPartialArchiveBundle,
		importCampaignBundle: archivesStorage.importCampaignBundle,
		importCampaignArchiveBundleWithStrategy: archivesStorage.importCampaignArchiveBundleWithStrategy,
		importArchiveBatchWithStrategy: archivesStorage.importArchiveBatchWithStrategy,
		importApplicationDataArchiveBundle: archivesStorage.importApplicationDataArchiveBundle,
		importCampaignPartialArchiveBundle: archivesStorage.importCampaignPartialArchiveBundle,
		replaceAllFromArchive: archivesStorage.replaceAllFromArchive,
		findCampaignSlugById: campaignsStorage.findCampaignSlugById,
		findCampaignSlugsById: campaignsStorage.findCampaignSlugsById,
		campaignHasImages: campaignsStorage.campaignHasImages,
		deleteCampaignData: campaignsStorage.deleteCampaignData,
		renameCampaignData: campaignsStorage.renameCampaignData,
		replaceImageSlugReferences,
		clearAllCampaignData: campaignsStorage.clearAllCampaignData,
		ensureUniqueCampaignSlug: campaignsStorage.ensureUniqueCampaignSlug,
		ensureUniqueSessionFile: sessionsStorage.ensureUniqueSessionFile,
		ensureUniqueEntitySlug: entitiesStorage.ensureUniqueEntitySlug,
		makeDefaultSessionData: sessionsStorage.makeDefaultSessionData,
		getBestiaryIndex: bestiaryStorage.getBestiaryIndex,
		readCustomBestiary: bestiaryStorage.readCustomBestiary,
		readCustomBestiaryMonsters: bestiaryStorage.readCustomBestiaryMonsters,
		normalizeCustomBestiaryMonster: bestiaryStorage.normalizeCustomBestiaryMonster,
		normalizeSourceList,
		writeCustomBestiaryMonsters: bestiaryStorage.writeCustomBestiaryMonsters,
		normalizeEncounterTemplate: encounterTemplatesStorage.normalizeEncounterTemplate,
		listEncounterTemplates: encounterTemplatesStorage.listEncounterTemplates,
		readEncounterTemplate: encounterTemplatesStorage.readEncounterTemplate,
		createEncounterTemplate: encounterTemplatesStorage.createEncounterTemplate,
		updateEncounterTemplate: encounterTemplatesStorage.updateEncounterTemplate,
		deleteEncounterTemplate: encounterTemplatesStorage.deleteEncounterTemplate,
		reorderEncounterTemplates: encounterTemplatesStorage.reorderEncounterTemplates,
		listImages: imagesStorage.listImages,
		listBestiaryTokenAssets: imagesStorage.listBestiaryTokenAssets,
		searchImageGalleryAssets: imagesStorage.searchImageGalleryAssets,
		getImageGalleryStorageStats: imagesStorage.getImageGalleryStorageStats,
		listSubcategories: imagesStorage.listSubcategories,
		moveImages: imagesStorage.moveImages,
		renameSubcategory: imagesStorage.renameSubcategory,
		renameImage: imagesStorage.renameImage,
		deleteImages: imagesStorage.deleteImages,
	});

	return storageRef as SqliteStorage;
}

export type SqliteStorage = {
	DATA_DIR: string;
	CAMPAIGNS_DIR: string;
	BESTIARY_DIR: string;
	CUSTOM_BESTIARY_SOURCE: string;
	SPELLS_DIR: string;
	IMAGES_DIR: string;
	DB_PATH: string;
	ENTITY_TYPES: readonly ["characters", "npc", "locations"];
	getDb: () => SqliteDatabase;
	initializeStorage: () => Promise<MigrationReceipt | null>;
	close: () => void;
	searchCampaignContent: (slug: string, query: string, limit?: number) => FtsSearchHit[];
	createId: () => string;
	sanitizeName: (name: unknown) => string;
	campaignSlug: (name: unknown) => string;
	sessionFileName: (name: unknown) => string;
	campaignDir: (slug: string) => string;
	withCampaignPreview: <T>(slug: string, action: () => Promise<T>) => Promise<T>;
	campaignAiResponsesPath: (slug: string) => string;
	aiResponsesPath: (slug: string) => string;
	campaignImagesDir: (slug: string, category: string, subcategory?: string) => string;
	campaignMetaPath: (slug: string) => string;
	sessionPath: (slug: string, fileName: string) => string;
	ensureDir: typeof ensureDir;
	exists: typeof exists;
	readJson: typeof readJson;
	writeJson: typeof writeJson;
	renameWithRetry: typeof renameWithRetry;
	listEntities: (campaignSlug: string, type: string) => Promise<Record<string, unknown>[]>;
	readEntity: (campaignSlug: string, type: string, entitySlug: string) => Promise<Record<string, unknown>>;
	writeEntity: (
		campaignSlug: string,
		type: string,
		entitySlug: string,
		data: Record<string, unknown>,
	) => Promise<Record<string, unknown> & { slug: string }>;
	deleteEntity: (campaignSlug: string, type: string, entitySlug: string) => Promise<void>;
	updateCampaignMentionReferences: (
		campaignSlug: string,
		oldName: string,
		newName: string,
	) => Promise<void>;
	moveEntity: (
		campaignSlug: string,
		sourceType: string,
		entitySlug: string,
		targetType: string,
	) => Promise<Record<string, unknown>>;
	readFavorites: () => Promise<Array<{ source: string; name: string }>>;
	writeFavorites: (favorites: unknown) => Promise<void>;
	readAiResponses: (slug: string) => Promise<Record<string, unknown>[]>;
	getAiResponsesStorageStats: (slug: string) => Promise<{ bytes: number }>;
	writeAiResponses: (slug: string, responses: unknown) => Promise<Record<string, unknown>[]>;
	addAiResponse: (payload: unknown) => Promise<Record<string, unknown>>;
	getAiResponse: (slug: string, id: string | number) => Promise<Record<string, unknown> | null>;
	updateAiResponse: (
		slug: string,
		id: string | number,
		patch?: Record<string, unknown>,
	) => Promise<Record<string, unknown> | null>;
	deleteAiResponse: (slug: string, id: string | number) => Promise<Record<string, unknown>[]>;
	clearAiResponses: (slug: string) => Promise<Record<string, unknown>[]>;
	readSettings: () => Promise<Record<string, unknown>>;
	updateSettings: (patch?: Record<string, unknown>) => Promise<Record<string, unknown>>;
	readStoredRandomTables: () => Promise<StoredRandomTable[]>;
	writeStoredRandomTables: (tables: StoredRandomTable[]) => Promise<StoredRandomTable[]>;
	listRandomTables: (language?: string) => Promise<RandomTableRecord[]>;
	getRandomTable: (id: string, language?: string) => Promise<RandomTableRecord | null>;
	upsertRandomTable: (table: StoredRandomTable) => Promise<StoredRandomTable>;
	deleteRandomTableRow: (id: string) => Promise<boolean>;
	campaignExists: (slug: string) => Promise<boolean>;
	listCampaignSlugs: () => Promise<string[]>;
	listExportableCampaignSlugs: () => Promise<string[]>;
	readCampaign: (slug: string) => Promise<Record<string, unknown>>;
	writeCampaign: (slug: string, campaign: Record<string, unknown>) => Promise<Record<string, unknown>>;
	sessionExists: (slug: string, fileName: string) => Promise<boolean>;
	readSession: (slug: string, fileName: string) => Promise<Record<string, unknown>>;
	writeSession: (
		slug: string,
		fileName: string,
		session: Record<string, unknown>,
	) => Promise<Record<string, unknown>>;
	deleteSession: (slug: string, fileName: string) => Promise<void>;
	renameSession: (slug: string, oldFileName: string, newFileName: string) => Promise<void>;
	listSessions: (slug: string) => Promise<Array<{
		id: unknown;
		name: string;
		fileName: string;
		createdAt: unknown;
		order: number;
	}>>;
	listCampaignsDetailed: () => Promise<Record<string, unknown>[]>;
	withArchiveLock: <T>(operation: () => Promise<T>) => Promise<T>;
	exportCampaignBundle: (slug: string, includeAiResponses?: boolean) => Promise<Record<string, unknown>>;
	exportCampaignArchiveBundle: (slug: string) => Promise<Record<string, unknown>>;
	exportApplicationDataArchiveBundle: (campaignSlugs?: string[]) => Promise<Record<string, unknown>>;
	exportCampaignPartialArchiveBundle: (
		slug: string,
		sections?: unknown,
	) => Promise<Record<string, unknown>>;
	importCampaignBundle: (
		bundle: Record<string, unknown> | null | undefined,
		rawOptions?: Record<string, unknown> | null,
	) => Promise<Record<string, unknown>>;
	importCampaignArchiveBundleWithStrategy: (
		archiveBundle: Record<string, unknown>,
		strategy?: string,
	) => Promise<Record<string, unknown>>;
	importArchiveBatchWithStrategy: (payload: {
		entries: Record<string, unknown>[];
		applicationData?: Record<string, unknown> | null;
		strategy?: "append" | "replace_by_id";
	}) => Promise<{ imported: number }>;
	importApplicationDataArchiveBundle: (applicationData: Record<string, unknown>) => Promise<void>;
	importCampaignPartialArchiveBundle: (
		targetSlug: string,
		archiveBundle: Record<string, unknown>,
	) => Promise<Record<string, unknown>>;
	replaceAllFromArchive: (payload: {
		entries: unknown[];
		applicationData?: Record<string, unknown> | null;
		preserveImages?: boolean;
	}) => Promise<Record<string, unknown>[]>;
	findCampaignSlugById: (id: unknown) => Promise<string | null>;
	findCampaignSlugsById: (id: unknown) => Promise<string[]>;
	campaignHasImages: (slug: string) => Promise<boolean>;
	deleteCampaignData: (slug: string, options?: { moveImagesToGeneral?: boolean }) => Promise<void>;
	renameCampaignData: (oldSlug: string, newSlug: string) => Promise<void>;
	replaceImageSlugReferences: typeof replaceImageSlugReferences;
	clearAllCampaignData: () => Promise<void>;
	ensureUniqueCampaignSlug: (baseSlug: string, ignoreSlug?: string | null) => Promise<string>;
	ensureUniqueSessionFile: (
		slug: string,
		desiredName: string,
		ignoreFileName?: string | null,
	) => Promise<string>;
	ensureUniqueEntitySlug: (campaignSlug: string, type: string, baseSlug: string) => Promise<string>;
	makeDefaultSessionData: (name: unknown) => Record<string, unknown>;
	getBestiaryIndex: () => Promise<Map<string, Record<string, unknown>>>;
	readCustomBestiary: () => Promise<Record<string, unknown>>;
	readCustomBestiaryMonsters: () => Promise<Record<string, unknown>[]>;
	normalizeCustomBestiaryMonster: (monster: Record<string, unknown>) => Record<string, unknown>;
	normalizeSourceList: typeof normalizeSourceList;
	writeCustomBestiaryMonsters: (monsters: unknown) => Promise<Record<string, unknown>[]>;
	normalizeEncounterTemplate: (raw: Record<string, unknown>, fallbackOrder?: number) => EncounterTemplateRecord;
	listEncounterTemplates: () => Promise<EncounterTemplateRecord[]>;
	readEncounterTemplate: (id: string) => Promise<EncounterTemplateRecord | null>;
	createEncounterTemplate: (payload: Record<string, unknown>, options?: { preserveUpdatedAt?: boolean }) => Promise<EncounterTemplateRecord>;
	updateEncounterTemplate: (id: string, patch: Record<string, unknown>, options?: { preserveUpdatedAt?: boolean }) => Promise<EncounterTemplateRecord>;
	deleteEncounterTemplate: (id: string) => Promise<void>;
	reorderEncounterTemplates: (orders: Record<string, number>) => Promise<EncounterTemplateRecord[]>;
	listImages: (slug: string, category: string, subcategory?: string) => Promise<Record<string, unknown>[]>;
	listBestiaryTokenAssets: (query?: Record<string, unknown>) => Promise<{
		subcategories: string[];
		images: Record<string, unknown>[];
	}>;
	searchImageGalleryAssets: (query?: Record<string, unknown>) => Promise<{ images: Record<string, unknown>[] }>;
	getImageGalleryStorageStats: (query?: Record<string, unknown>) => Promise<Record<string, unknown>>;
	listSubcategories: (
		slug: string,
		category: string,
		subcategory?: string,
		options?: { includeMeta?: boolean },
	) => Promise<unknown[]>;
	moveImages: (
		items: string[],
		src: { slug: string; category: string; subcategory?: string },
		dest: { slug: string; category: string; subcategory?: string },
	) => Promise<Array<{ oldUrl: string; newUrl: string }>>;
	renameSubcategory: (slug: string, category: string, oldName: string, newName: string) => Promise<void>;
	renameImage: (
		slug: string,
		category: string,
		subcategory: string | undefined,
		oldName: string,
		newName: string,
	) => Promise<{ oldUrl: string; newUrl: string }>;
	deleteImages: (
		items: string[],
		src: { slug: string; category: string; subcategory?: string },
		options?: { extractFolderContents?: boolean },
	) => Promise<void>;
};

const defaultDataDir = process.env.PRM_DATA_DIR || path.join(ROOT_DIR, "data");
export const storage: SqliteStorage = createSqliteStorage({
	dataDir: defaultDataDir,
	rootDir: ROOT_DIR,
});

export default storage;

import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs/promises";
import path from "node:path";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import { deleteCampaignFts, upsertCampaignFts, upsertEntityFts, upsertSessionFts } from "../db/searchIndex.ts";
import { createCampaignArchiveImageRestorer, type ArchiveImageEntry } from "../modules/backups/infrastructure/archiveImageRestoration.ts";
import { normalizeSavedAiResponsesList } from "./aiResponses.ts";
import {
	campaignSlug,
	ENTITY_TYPES,
	exists as pathExists,
	RESERVED_CAMPAIGN_SLUGS,
	sanitizeName,
	sessionFileName,
	stripUpdatedAtFields,
	todayString,
	type StoragePaths,
} from "./paths.ts";
import {
	beginMultiImageDirSwap,
	finalizeImageDirSwap,
	markImageTxCommittedInDb,
	recoverPendingImageTransactions,
	rollbackImageDirSwap,
	type ImageDirSwapInput,
	type PendingImageTxRecord,
} from "./archiveImageTx.ts";
import { replaceImageSlugMapReferences, replaceImageSlugReferences } from "./campaigns.ts";
import { normalizeStoredRandomTableInput } from "./randomTables.ts";
import { normalizeSettings } from "./settings.ts";
import type { SessionSummary } from "./sessions.ts";

type AnyRecord = Record<string, unknown>;

export const syncImageReader = new AsyncLocalStorage<(file: string) => Promise<string>>();

const CAMPAIGN_SLUG_FIELDS = new Set(["slug", "campaign"]);
const IMPORTED_ENTITY_DOT_SEGMENTS = new Set([".", ".."]);
const PARTIAL_ARCHIVE_SECTION_ORDER = Object.freeze([
	"sessions",
	"npc",
	"locations",
	"aiHistory",
	"images",
] as const);

function replaceCampaignSlugFields<T>(value: T, oldSlug: string, newSlug: string): T {
	if (!value || !oldSlug || !newSlug || oldSlug === newSlug) return value;
	if (Array.isArray(value)) {
		return value.map((item) => replaceCampaignSlugFields(item, oldSlug, newSlug)) as T;
	}
	if (typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value as AnyRecord).map(([key, entryValue]) => {
			if (CAMPAIGN_SLUG_FIELDS.has(key) && entryValue === oldSlug) {
				return [key, newSlug];
			}
			return [key, replaceCampaignSlugFields(entryValue, oldSlug, newSlug)];
		}),
	) as T;
}

function isPlainRecord(value: unknown): value is AnyRecord {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function rewriteImportedResourceId(
	resourceId: unknown,
	sourceSlug: string,
	slug: string,
): unknown {
	if (typeof resourceId !== "string" || sourceSlug === slug) return resourceId;
	if (resourceId === `campaign:${sourceSlug}`) return `campaign:${slug}`;
	if (resourceId.startsWith(`session:${sourceSlug}:`)) {
		return `session:${slug}:${resourceId.slice(`session:${sourceSlug}:`.length)}`;
	}
	if (resourceId.startsWith(`entity:${sourceSlug}:`)) {
		return `entity:${slug}:${resourceId.slice(`entity:${sourceSlug}:`.length)}`;
	}
	return resourceId;
}

function assertValidArchiveImages(images: unknown): void {
	if (images === undefined) return;
	if (!Array.isArray(images)) {
		const error = new Error("Invalid archive images list.") as Error & { status?: number };
		error.status = 400;
		throw error;
	}
	for (const entry of images) {
		if (!isPlainRecord(entry)) {
			const error = new Error("Invalid archive image entry.") as Error & { status?: number };
			error.status = 400;
			throw error;
		}
		if (entry.relativePath !== undefined && typeof entry.relativePath !== "string") {
			const error = new Error("Invalid archive image path.") as Error & { status?: number };
			error.status = 400;
			throw error;
		}
		if (entry.base64 !== undefined && typeof entry.base64 !== "string") {
			const error = new Error("Invalid archive image payload.") as Error & { status?: number };
			error.status = 400;
			throw error;
		}
	}
}

function applyArchiveSlugRefs<T>(
	value: T,
	sourceSlug: string,
	slug: string,
	slugMap?: ReadonlyMap<string, string>,
): T {
	if (slugMap && slugMap.size > 0) {
		const effectiveMap =
			sourceSlug && slug && sourceSlug !== slug && !slugMap.has(sourceSlug)
				? new Map([...slugMap, [sourceSlug, slug]])
				: slugMap;
		return replaceImageSlugMapReferences(value, effectiveMap);
	}
	return replaceImageSlugReferences(value, sourceSlug, slug);
}

function resolveImportedSessionFile(
	rawFile: unknown,
	sessionId: unknown,
	sessionFileMap?: ReadonlyMap<string, string>,
	sessionIdToFileMap?: ReadonlyMap<string, string>,
): string | null {
	if (
		sessionId !== undefined &&
		sessionId !== null &&
		String(sessionId).trim() !== "" &&
		sessionIdToFileMap?.has(String(sessionId))
	) {
		return sessionIdToFileMap.get(String(sessionId)) || null;
	}
	if (typeof rawFile === "string" && rawFile.trim() && sessionFileMap) {
		const trimmed = rawFile.trim();
		return sessionFileMap.get(path.basename(trimmed)) || sessionFileMap.get(trimmed) || null;
	}
	return null;
}

function remapAiChangeSessionFields(
	res: AnyRecord,
	slug: string,
	sourceSlug: string,
	sessionFileMap?: ReadonlyMap<string, string>,
	sessionIdToFileMap?: ReadonlyMap<string, string>,
): AnyRecord {
	const afterRec = isPlainRecord(res.after) ? res.after : null;
	const beforeRec = isPlainRecord(res.before) ? res.before : null;
	const resSessionId = afterRec?.id ?? beforeRec?.id;
	const mappedFile = resolveImportedSessionFile(
		res.fileName,
		resSessionId,
		sessionFileMap,
		sessionIdToFileMap,
	);
	let nextId = rewriteImportedResourceId(res.id, sourceSlug, slug);
	const nextFileName = mappedFile || res.fileName;
	if (mappedFile && res.kind === "session") {
		nextId = `session:${slug}:${mappedFile}`;
	}
	return {
		...res,
		id: nextId,
		...(nextFileName !== undefined ? { fileName: nextFileName } : {}),
	};
}

function remapCampaignIdSnapshot(
	snapshot: unknown,
	sourceCampaignId: unknown,
	targetCampaignId: unknown,
): unknown {
	if (!isPlainRecord(snapshot)) return snapshot;
	if (
		sourceCampaignId === undefined ||
		sourceCampaignId === null ||
		targetCampaignId === undefined ||
		targetCampaignId === null ||
		String(snapshot.id) !== String(sourceCampaignId)
	) {
		return snapshot;
	}
	return { ...snapshot, id: targetCampaignId };
}

function normalizeImportedAiResponse(
	entry: AnyRecord,
	sourceSlug: string,
	slug: string,
	options: {
		slugMap?: ReadonlyMap<string, string>;
		sourceCampaignId?: unknown;
		targetCampaignId?: unknown;
		sessionFileMap?: ReadonlyMap<string, string>;
		sessionIdToFileMap?: ReadonlyMap<string, string>;
	} = {},
): AnyRecord {
	if (!isPlainRecord(entry)) {
		const error = new Error("AI response entry must be an object.") as Error & { status?: number };
		error.status = 400;
		throw error;
	}
	const rawEntryChanges = entry.changes;
	if (rawEntryChanges !== undefined && rawEntryChanges !== null) {
		if (!isPlainRecord(rawEntryChanges)) {
			const error = new Error("AI response changes must be an object.") as Error & { status?: number };
			error.status = 400;
			throw error;
		}
		if (rawEntryChanges.resources !== undefined) {
			if (!Array.isArray(rawEntryChanges.resources)) {
				const error = new Error("AI response change resources must be an array.") as Error & {
					status?: number;
				};
				error.status = 400;
				throw error;
			}
			for (const item of rawEntryChanges.resources) {
				if (!isPlainRecord(item)) {
					const error = new Error("AI response change resource must be an object.") as Error & {
						status?: number;
					};
					error.status = 400;
					throw error;
				}
			}
		}
	}
	const {
		slugMap,
		sourceCampaignId,
		targetCampaignId,
		sessionFileMap,
		sessionIdToFileMap,
	} = options;
	const withImageRefs = applyArchiveSlugRefs(entry, sourceSlug, slug, slugMap);
	const response = replaceCampaignSlugFields(withImageRefs, sourceSlug, slug);
	const origPathSession =
		response?.path && typeof response.path === "object"
			? (response.path as AnyRecord).session
			: undefined;
	const mappedPathSession = resolveImportedSessionFile(
		origPathSession,
		undefined,
		sessionFileMap,
		sessionIdToFileMap,
	);
	const responsePath =
		response?.path && typeof response.path === "object"
			? {
					...(response.path as AnyRecord),
					campaign: slug,
					...(mappedPathSession ? { session: mappedPathSession } : {}),
				}
			: { campaign: slug, session: null, encounter: null };
	let retryPayload = response.retryPayload;
	if (isPlainRecord(retryPayload)) {
		const nextRetry: AnyRecord = { ...retryPayload };
		if (isPlainRecord(nextRetry.path) && nextRetry.path.session !== undefined) {
			const mappedRetrySess = resolveImportedSessionFile(
				nextRetry.path.session,
				undefined,
				sessionFileMap,
				sessionIdToFileMap,
			);
			if (mappedRetrySess) {
				nextRetry.path = { ...nextRetry.path, session: mappedRetrySess };
			}
		}
		if (nextRetry.sessionFileName !== undefined) {
			const mappedRetryFile = resolveImportedSessionFile(
				nextRetry.sessionFileName,
				undefined,
				sessionFileMap,
				sessionIdToFileMap,
			);
			if (mappedRetryFile) nextRetry.sessionFileName = mappedRetryFile;
		}
		retryPayload = nextRetry;
	}
	const rawChanges = (response?.changes as AnyRecord | undefined) || {};
	const rawResources = Array.isArray(rawChanges.resources) ? rawChanges.resources : [];
	const shouldRemapCampId =
		sourceCampaignId !== undefined &&
		sourceCampaignId !== null &&
		targetCampaignId !== undefined &&
		targetCampaignId !== null &&
		String(sourceCampaignId) !== String(targetCampaignId);
	const resources = rawResources.map((resource) => {
		const res = resource as AnyRecord;
		const remappedSession = remapAiChangeSessionFields(
			res,
			slug,
			sourceSlug,
			sessionFileMap,
			sessionIdToFileMap,
		);
		const remapped: AnyRecord = {
			...remappedSession,
			campaign: slug,
			label:
				typeof res.label === "string"
					? res.label.replace(sourceSlug, slug)
					: res.label,
		};
		if (shouldRemapCampId && res.kind === "campaign") {
			remapped.before = remapCampaignIdSnapshot(res.before, sourceCampaignId, targetCampaignId);
			remapped.after = remapCampaignIdSnapshot(res.after, sourceCampaignId, targetCampaignId);
		}
		return remapped;
	});
	return {
		...response,
		retryPayload,
		path: responsePath,
		changes: { ...rawChanges, resources },
	};
}

function remapImportedChatActionCards(
	chat: AnyRecord,
	responseIdMap: Map<string, string>,
	options: {
		slug?: string;
		sourceSlug?: string;
		sessionFileMap?: ReadonlyMap<string, string>;
		sessionIdToFileMap?: ReadonlyMap<string, string>;
	} = {},
): AnyRecord {
	if (!Array.isArray(chat.messages)) return chat;
	const { slug, sourceSlug, sessionFileMap, sessionIdToFileMap } = options;
	return {
		...chat,
		messages: chat.messages.map((rawMsg) => {
			if (!isPlainRecord(rawMsg) || !Array.isArray(rawMsg.actionCards)) return rawMsg;
			return {
				...rawMsg,
				actionCards: rawMsg.actionCards.map((rawCard) => {
					if (!isPlainRecord(rawCard)) return rawCard;
					const card: AnyRecord = { ...rawCard };
					if (card.aiResponseId != null) {
						const mappedId = responseIdMap.get(String(card.aiResponseId));
						if (mappedId) {
							card.aiResponseId = mappedId;
						} else {
							delete card.aiResponseId;
						}
					}
					if (card.targetSessionFileName !== undefined) {
						const mappedTarget = resolveImportedSessionFile(
							card.targetSessionFileName,
							undefined,
							sessionFileMap,
							sessionIdToFileMap,
						);
						if (mappedTarget) card.targetSessionFileName = mappedTarget;
					}
					if (Array.isArray(card.diffResources) && slug && sourceSlug) {
						card.diffResources = card.diffResources.map((rawRes) => {
							if (!isPlainRecord(rawRes)) return rawRes;
							return {
								...remapAiChangeSessionFields(
									rawRes,
									slug,
									sourceSlug,
									sessionFileMap,
									sessionIdToFileMap,
								),
								campaign: slug,
							};
						});
					}
					return card;
				}),
			};
		}),
	};
}

function normalizePartialArchiveSections(sections: unknown = []): string[] {
	const allowed = new Set(["sessions", "npc", "locations", "images", "aiHistory"]);
	const list = Array.isArray(sections) ? sections : String(sections).split(",");
	const selected = list
		.map((section) => String(section || "").trim())
		.filter((section) => allowed.has(section));
	return [...new Set(selected)];
}

function importedSessionFileName(session: AnyRecord): string {
	const rawFileName = String(session?.fileName || "").trim();
	if (rawFileName) {
		const parsed = path.parse(path.basename(rawFileName));
		const name = sanitizeName(parsed.name);
		if (name) return `${name}.json`;
	}
	const content = session?.content as AnyRecord | undefined;
	return sessionFileName(content?.name || todayString());
}

function importedEntitySlug(type: string, entity: AnyRecord): string {
	const rawSlug = entity == null ? "" : String(entity.slug || "").trim();
	const base = rawSlug ? path.basename(rawSlug) : "";
	const pathSlug = base && !IMPORTED_ENTITY_DOT_SEGMENTS.has(base) ? base : null;
	if (pathSlug) return pathSlug;
	const fallback = entity?.firstName || entity?.name || type;
	return campaignSlug(fallback);
}

export interface ArchivesStorageDeps {
	getDb: () => SqliteDatabase;
	paths: StoragePaths;
	getCreateId: () => () => string;
	readCampaign: (slug: string) => Promise<AnyRecord>;
	writeCampaign: (slug: string, campaign: AnyRecord) => Promise<AnyRecord>;
	campaignExists: (slug: string) => Promise<boolean>;
	deleteCampaignData: (slug: string, options?: { moveImagesToGeneral?: boolean }) => Promise<void>;
	ensureUniqueCampaignSlug: (baseSlug: string, ignoreSlug?: string | null) => Promise<string>;
	findCampaignSlugById: (id: unknown) => Promise<string | null>;
	findCampaignSlugsById?: (id: unknown) => Promise<string[]>;
	normalizeCustomBestiaryMonster?: (monster: AnyRecord) => AnyRecord;
	readSessionBundle: (slug: string) => Array<{ fileName: string; content: AnyRecord }>;
	listSessions: (slug: string) => Promise<SessionSummary[]>;
	readSession: (slug: string, fileName: string) => Promise<AnyRecord>;
	writeSession: (slug: string, fileName: string, session: AnyRecord) => Promise<AnyRecord>;
	ensureUniqueSessionFile: (
		slug: string,
		desiredName: string,
		ignoreFileName?: string | null,
	) => Promise<string>;
	listEntities: (campaignSlug: string, type: string) => Promise<AnyRecord[]>;
	writeEntity: (
		campaignSlug: string,
		type: string,
		entitySlug: string,
		data: AnyRecord,
	) => Promise<AnyRecord & { slug: string }>;
	ensureUniqueEntitySlug: (campaignSlug: string, type: string, baseSlug: string) => Promise<string>;
	readAiResponses: (slug: string) => Promise<AnyRecord[]>;
	readSettings: () => Promise<AnyRecord>;
	readCustomBestiary: () => Promise<AnyRecord>;
	readFavorites: () => Promise<Array<{ source: string; name: string }>>;
	readStoredRandomTables?: () => Promise<unknown[]>;
	listEncounterTemplates?: () => Promise<AnyRecord[]>;
	normalizeEncounterTemplate?: (raw: AnyRecord, fallbackOrder?: number) => AnyRecord;
}

export function createArchivesStorage(deps: ArchivesStorageDeps) {
	const {
		getDb,
		paths,
		getCreateId,
		readCampaign,
		campaignExists,
		ensureUniqueCampaignSlug,
		findCampaignSlugById,
		findCampaignSlugsById,
		normalizeCustomBestiaryMonster,
		readSessionBundle,
		listSessions,
		readSession,
		listEntities,
		readAiResponses,
		readSettings,
		readCustomBestiary,
		readFavorites,
		readStoredRandomTables,
		listEncounterTemplates,
		normalizeEncounterTemplate,
	} = deps;

	const restoreCampaignImagesFromArchive = createCampaignArchiveImageRestorer({
		imagesDir: paths.IMAGES_DIR,
		ensureDir: async (dirPath) => {
			await fs.mkdir(dirPath, { recursive: true });
		},
		writeFile: (targetPath, buffer) => fs.writeFile(targetPath, buffer),
	});

	let recoveryRequired = false;
	let archiveQueue: Promise<void> = Promise.resolve();

	async function withArchiveLock<T>(operation: () => Promise<T>): Promise<T> {
		const prev = archiveQueue;
		let release!: () => void;
		archiveQueue = new Promise<void>((resolve) => {
			release = resolve;
		});
		await prev;
		try {
			if (recoveryRequired) {
				await recoverPendingImageTransactions(paths.DATA_DIR, getDb());
				recoveryRequired = false;
			}
			return await operation();
		} finally {
			release();
		}
	}

	async function executeWithStagedImageSwaps(
		db: SqliteDatabase,
		swaps: ImageDirSwapInput[],
		token: string,
		onCommit: () => void,
	): Promise<void> {
		await db.waitForIdle();
		recoveryRequired = swaps.length > 0;
		const tx: PendingImageTxRecord | null =
			swaps.length > 0
				? await beginMultiImageDirSwap({
						dataDir: paths.DATA_DIR,
						token,
						items: swaps,
					})
				: null;
		try {
			await db.waitForIdle();
			db.transaction(() => {
				onCommit();
				if (tx) markImageTxCommittedInDb(db, token);
			});
		} catch (error) {
			if (tx) {
				recoveryRequired = !(await rollbackImageDirSwap(paths.DATA_DIR, tx).catch(() => false));
			}
			throw error;
		}
		recoveryRequired = false;
		if (tx) {
			await finalizeImageDirSwap(paths.DATA_DIR, db, tx);
		}
	}

	interface ImageJob {
		slug: string;
		mode: "create" | "replace" | "overlay";
		images: ArchiveImageEntry[];
		rootFile?: boolean;
	}

	function addSharedImages(
		jobs: Map<string, ImageJob>,
		images: ArchiveImageEntry[],
		slugMap: ReadonlyMap<string, string>,
	): void {
		const localCampaigns = new Set(getDb().all<{ slug: string }>("SELECT slug FROM campaigns")
			.map(({ slug }) => slug.toLowerCase()));
		for (const image of images) {
			if (!image.base64 || !image.relativePath) continue;
			const rel = path.posix.normalize(image.relativePath.replace(/\\/g, "/").replace(/^\/+/, ""));
			const [prefix, ...parts] = rel.split("/");
			const nestedRel = parts.filter(Boolean).join("/");
			if (!prefix || prefix.startsWith(".") || prefix.includes(":")) continue;
			const slug = slugMap.get(prefix) ?? prefix;
			const rootFile = parts.length === 0;
			if (!rootFile && !nestedRel) continue;
			const key = slug.toLowerCase();
			if (!jobs.has(key) && localCampaigns.has(key) && key !== "general") {
				throw Object.assign(new Error("Shared images conflict with a local campaign."), { status: 409 });
			}
			const job: ImageJob = jobs.get(key) ?? { slug, mode: "overlay", images: [], rootFile };
			if (Boolean(job.rootFile) !== rootFile) {
				throw Object.assign(new Error("Conflicting archive image paths."), { status: 409 });
			}
			job.images.push({ ...image, relativePath: parts.join("/") });
			jobs.set(key, job);
		}
	}

	async function stageImageJobs(jobs: Iterable<ImageJob>, token: string): Promise<ImageDirSwapInput[]> {
		const swaps: ImageDirSwapInput[] = [];
		try {
			for (const { slug, mode, images, rootFile } of jobs) {
				if (!slug || path.basename(slug) !== slug || slug === "." || slug === "..") {
					throw new Error("Invalid image destination.");
				}
				if (!images.length && mode !== "replace") continue;
				const key = `${slug}-${token}-${swaps.length}`;
				const activeDir = path.join(paths.IMAGES_DIR, slug);
				const stageDir = path.join(paths.IMAGES_DIR, `.import-stage-${key}`);
				swaps.push({
					activeDir,
					backupDir: path.join(paths.IMAGES_DIR, `.import-prev-${key}`),
					stageDir,
					hasReplacement: images.length > 0,
					mustBeAbsent: mode === "create",
				});
				if (!images.length) continue;
				if (mode === "overlay") {
					const existing = await fs.lstat(activeDir).catch((error: NodeJS.ErrnoException) => {
						if (error.code === "ENOENT") return null;
						throw error;
					});
					if (existing && !(rootFile ? existing.isFile() : existing.isDirectory())) {
						throw Object.assign(new Error("Conflicting image destination."), { status: 409 });
					}
					if (existing && !rootFile) {
						await fs.cp(activeDir, stageDir, {
							recursive: true,
							filter: async (source) => {
								if ((await fs.lstat(source)).isSymbolicLink()) {
									throw new Error("Cannot merge images through symbolic links.");
								}
								return true;
							},
						});
					}
				}
				if (rootFile) {
					await fs.writeFile(stageDir, Buffer.from(images[images.length - 1].base64!, "base64"));
				} else {
					await restoreCampaignImagesFromArchive(path.basename(stageDir), images);
				}
			}
			return swaps;
		} catch (error) {
			for (const { stageDir } of swaps) {
				await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
			}
			throw error;
		}
	}

	async function listCampaignImagesForArchive(
		slug: string,
		excludedRootDirectories: string[] = [],
	): Promise<Array<{ relativePath: string; base64: string }>> {
		const root = path.join(paths.IMAGES_DIR, path.basename(String(slug || "")));
		if (!(await pathExists(root))) return [];
		const files: Array<{ relativePath: string; base64: string }> = [];
		const excluded = new Set(excludedRootDirectories.map(String));

		async function walk(dir: string, isRoot = false): Promise<void> {
			const entries = await fs.readdir(dir, { withFileTypes: true });
			for (const entry of entries) {
				const fullPath = path.join(dir, entry.name);
				if (entry.isDirectory()) {
					if (isRoot && (excluded.has(entry.name) || entry.name.startsWith("."))) continue;
					await walk(fullPath);
					continue;
				}
				if (!entry.isFile()) continue;
				const relPath = path.relative(root, fullPath).split(path.sep).join("/");
				const reader = syncImageReader.getStore();
				files.push({
					relativePath: relPath,
					base64: reader ? await reader(fullPath) : (await fs.readFile(fullPath)).toString("base64"),
				});
			}
		}

		await walk(root, true);
		return files;
	}

	async function exportCampaignBundle(slug: string, includeAiResponses = true): Promise<AnyRecord> {
		const meta = await readCampaign(slug);
		const sessions = readSessionBundle(slug);
		const entities = Object.fromEntries(
			await Promise.all(
				ENTITY_TYPES.map(async (type) => [type, await listEntities(slug, type)]),
			),
		);
		const aiResponses = includeAiResponses ? await readAiResponses(slug) : [];
		return { meta, sessions, entities, aiResponses };
	}

	async function exportCampaignArchiveBundle(slug: string): Promise<AnyRecord> {
		const { chats, legacyHistoryMigrated } = readScopeAiChats(`campaign:${path.basename(String(slug || ""))}`);
		return {
			bundle: await exportCampaignBundle(slug),
			images: await listCampaignImagesForArchive(slug),
			aiChats: chats,
			aiChatsMeta: { legacyHistoryMigrated },
		};
	}

	async function exportApplicationDataArchiveBundle(campaignSlugs: string[] = []): Promise<AnyRecord> {
		const [settings, customBestiary, favorites, bestiaryAiResponses, images, randomTables, encounterTemplates] =
			await Promise.all([
				readSettings(),
				readCustomBestiary(),
				readFavorites(),
				readAiResponses("bestiary"),
				listCampaignImagesForArchive("", campaignSlugs),
				readStoredRandomTables ? readStoredRandomTables() : Promise.resolve([]),
				listEncounterTemplates ? listEncounterTemplates() : Promise.resolve([]),
			]);
		const bestiaryChatsDoc = readScopeAiChats("bestiary");
		return {
			settings,
			customBestiary,
			favorites,
			randomTables,
			encounterTemplates,
			bestiaryAiResponses,
			bestiaryAiChats: bestiaryChatsDoc.chats,
			bestiaryAiChatsMeta: {
				legacyHistoryMigrated: bestiaryChatsDoc.legacyHistoryMigrated,
			},
			images,
		};
	}

	function readScopeAiChats(scope: string): {
		chats: AnyRecord[];
		legacyHistoryMigrated: boolean;
	} {
		const db = getDb();
		const rows = db.all<{ data_json: string }>(
			`SELECT data_json FROM ai_chats WHERE scope = ? ORDER BY updated_at DESC`,
			scope,
		);
		const metaRow = db.get<{ legacy_history_migrated: number }>(
			`SELECT legacy_history_migrated FROM ai_chats_meta WHERE scope = ?`,
			scope,
		);
		return {
			chats: rows.map((row) => JSON.parse(row.data_json) as AnyRecord),
			legacyHistoryMigrated: Boolean(metaRow?.legacy_history_migrated),
		};
	}

	function readCampaignAiChats(slug: string): {
		chats: AnyRecord[];
		legacyHistoryMigrated: boolean;
	} {
		return readScopeAiChats(`campaign:${path.basename(String(slug || ""))}`);
	}

	async function exportCampaignPartialArchiveBundle(
		slug: string,
		sections: unknown = [],
	): Promise<AnyRecord> {
		const selected = normalizePartialArchiveSections(sections);
		const meta = await readCampaign(slug);
		const bundle: AnyRecord = {
			meta,
			sessions: [],
			entities: {},
			aiResponses: [],
		};

		if (selected.includes("sessions")) {
			const sessionFiles = await listSessions(slug);
			bundle.sessions = await Promise.all(
				sessionFiles.map(async (session) => ({
					fileName: session.fileName,
					content: await readSession(slug, session.fileName),
				})),
			);
		}
		const entities = bundle.entities as AnyRecord;
		if (selected.includes("npc")) {
			entities.npc = await listEntities(slug, "npc");
		}
		if (selected.includes("locations")) {
			entities.locations = await listEntities(slug, "locations");
		}
		if (selected.includes("aiHistory")) {
			bundle.aiResponses = await readAiResponses(slug);
			const { chats } = readCampaignAiChats(slug);
			if (chats.length > 0) {
				bundle.aiChats = chats;
			}
		}

		return {
			version: 2,
			scope: "campaign-partial",
			sourceSlug: slug,
			sourceName: meta.name,
			sections: selected,
			bundle,
			images: selected.includes("images")
				? await listCampaignImagesForArchive(slug)
				: [],
		};
	}

	interface PreparedCampaignWrite {
		slug: string;
		serializedMeta: string;
		parsedMeta: AnyRecord;
		serializedSessions: Array<{ fileName: string; json: string; parsed: AnyRecord }>;
		serializedEntities: Array<{ type: string; entitySlug: string; json: string; parsed: AnyRecord }>;
		preparedAiResponses: AnyRecord[];
		hasChatsSection: boolean;
		legacyChatMigrated: boolean;
		preparedChats: AnyRecord[];
	}

	async function resolveCampaignImportId(params: {
		rawId: unknown;
		replaceExisting: boolean;
		skipExistingCheck: boolean;
		usedCampaignIds: Set<string> | null;
		createId: () => string;
	}): Promise<unknown> {
		const { rawId, replaceExisting, skipExistingCheck, usedCampaignIds, createId } = params;
		let nextId = rawId;
		const hasIncomingId =
			nextId !== undefined && nextId !== null && String(nextId).trim() !== "";
		if (!replaceExisting) {
			const idTaken =
				!hasIncomingId ||
				(!skipExistingCheck && (await findCampaignSlugById(nextId)) !== null) ||
				Boolean(usedCampaignIds?.has(String(nextId)));
			if (idTaken) {
				nextId = createId();
			}
		} else if (!hasIncomingId) {
			nextId = createId();
		}
		if (usedCampaignIds && nextId !== undefined && nextId !== null && String(nextId).trim() !== "") {
			usedCampaignIds.add(String(nextId));
		}
		return nextId;
	}

	async function prepareCampaignSessionsForWrite(params: {
		sessions: AnyRecord[];
		slug: string;
		sourceSlug: string;
		slugMap?: ReadonlyMap<string, string>;
		skipExistingLookup: boolean;
	}): Promise<Array<{ fileName: string; json: string; parsed: AnyRecord }>> {
		const { sessions, slug, sourceSlug, slugMap, skipExistingLookup } = params;
		const usedSessionFiles = new Set<string>(
			skipExistingLookup ? [] : (await listSessions(slug)).map((item) => item.fileName),
		);
		const serializedSessions: Array<{ fileName: string; json: string; parsed: AnyRecord }> = [];
		for (const session of sessions) {
			const desiredName = session.fileName
				? String(session.fileName)
				: `${sanitizeName((session.content as AnyRecord | undefined)?.name) || todayString()}.json`;
			const stripped = desiredName.replace(/\.json$/i, "");
			const parsedName = path.parse(sessionFileName(stripped));
			let fileName = `${parsedName.name}${parsedName.ext || ".json"}`;
			let counter = 2;
			while (usedSessionFiles.has(fileName)) {
				fileName = `${parsedName.name}-${counter}.json`;
				counter += 1;
			}
			usedSessionFiles.add(fileName);
			const content = applyArchiveSlugRefs(
				(session.content as AnyRecord) || {},
				sourceSlug,
				slug,
				slugMap,
			);
			const json = JSON.stringify(stripUpdatedAtFields(content));
			serializedSessions.push({ fileName, json, parsed: JSON.parse(json) as AnyRecord });
		}
		return serializedSessions;
	}

	async function prepareCampaignEntitiesForWrite(params: {
		entities: AnyRecord;
		slug: string;
		sourceSlug: string;
		slugMap?: ReadonlyMap<string, string>;
		skipExistingLookup: boolean;
	}): Promise<Array<{ type: string; entitySlug: string; json: string; parsed: AnyRecord }>> {
		const { entities, slug, sourceSlug, slugMap, skipExistingLookup } = params;
		const serializedEntities: Array<{
			type: string;
			entitySlug: string;
			json: string;
			parsed: AnyRecord;
		}> = [];
		for (const type of ENTITY_TYPES) {
			const list = Array.isArray(entities[type]) ? (entities[type] as AnyRecord[]) : [];
			const existingSlugs = new Set<string>(
				skipExistingLookup
					? []
					: (await listEntities(slug, type))
							.map((item) => String(item.slug || ""))
							.filter(Boolean),
			);
			for (const entity of list) {
				const desiredSlug = entity.slug
					? String(entity.slug)
					: campaignSlug(entity.firstName || entity.name || type);
				const base = path.basename(String(desiredSlug || "entity"));
				let entitySlug = base;
				let counter = 2;
				while (existingSlugs.has(entitySlug)) {
					entitySlug = `${base}-${counter}`;
					counter += 1;
				}
				existingSlugs.add(entitySlug);
				const normalized = applyArchiveSlugRefs(entity, sourceSlug, slug, slugMap);
				const json = JSON.stringify(stripUpdatedAtFields({ ...normalized, slug: entitySlug }));
				serializedEntities.push({
					type,
					entitySlug,
					json,
					parsed: JSON.parse(json) as AnyRecord,
				});
			}
		}
		return serializedEntities;
	}

	function prepareCampaignAiDataForWrite(params: {
		bundle: AnyRecord;
		slug: string;
		sourceSlug: string;
		slugMap?: ReadonlyMap<string, string>;
		sourceCampaignId: unknown;
		targetCampaignId: unknown;
		keepOriginalIds: boolean;
		createId: () => string;
	}): {
		preparedAiResponses: AnyRecord[];
		hasChatsSection: boolean;
		legacyChatMigrated: boolean;
		preparedChats: AnyRecord[];
	} {
		const {
			bundle,
			slug,
			sourceSlug,
			slugMap,
			sourceCampaignId,
			targetCampaignId,
			keepOriginalIds,
			createId,
		} = params;
		const aiResponses = Array.isArray(bundle.aiResponses)
			? (bundle.aiResponses as AnyRecord[])
			: [];
		const responseIdMap = new Map<string, string>();
		const seenResponseIds = new Set<string>();
		const preparedAiResponses: AnyRecord[] = [];
		for (const entry of aiResponses) {
			const normalized = normalizeImportedAiResponse(entry, sourceSlug, slug, {
				slugMap,
				sourceCampaignId,
				targetCampaignId,
			});
			const oldId = entry?.id != null ? String(entry.id) : "";
			let newRespId =
				keepOriginalIds && oldId && !seenResponseIds.has(oldId)
					? oldId
					: oldId && !keepOriginalIds
						? createId()
						: oldId || createId();
			if (seenResponseIds.has(newRespId)) {
				newRespId = createId();
			}
			seenResponseIds.add(newRespId);
			if (oldId) responseIdMap.set(oldId, newRespId);
			preparedAiResponses.push({ ...normalized, id: newRespId });
		}

		const rawChatsInput = bundle.aiChats;
		const rawChats = Array.isArray(rawChatsInput)
			? (rawChatsInput as AnyRecord[])
			: isPlainRecord(rawChatsInput) && Array.isArray(rawChatsInput.chats)
				? (rawChatsInput.chats as AnyRecord[])
				: [];
		const chatsMetaInput = bundle.aiChatsMeta;
		const hasChatsSection =
			bundle.aiChats !== undefined || bundle.aiChatsMeta !== undefined;
		const legacyChatMigrated = Boolean(
			(isPlainRecord(chatsMetaInput) && chatsMetaInput.legacyHistoryMigrated) ||
				(isPlainRecord(rawChatsInput) && rawChatsInput.legacyHistoryMigrated),
		);
		const seenChatIds = new Set<string>();
		const preparedChats: AnyRecord[] = [];
		for (const rawChat of rawChats) {
			if (!isPlainRecord(rawChat)) continue;
			const withRefs = applyArchiveSlugRefs(rawChat, sourceSlug, slug, slugMap);
			const remapped =
				keepOriginalIds && responseIdMap.size === 0
					? withRefs
					: remapImportedChatActionCards(withRefs, responseIdMap, {
							slug,
							sourceSlug,
						});
			let chatId = String(remapped.id || "").trim() || `chat-${createId()}`;
			if (seenChatIds.has(chatId)) chatId = `chat-${createId()}`;
			seenChatIds.add(chatId);
			preparedChats.push({
				...remapped,
				id: chatId,
				campaignSlug: slug,
			});
		}

		return {
			preparedAiResponses,
			hasChatsSection,
			legacyChatMigrated,
			preparedChats,
		};
	}

	async function prepareCampaignBundleForWrite(
		bundle: AnyRecord,
		options: {
			forcedSlug?: string | null;
			replaceExisting?: boolean;
			skipExistingCheck?: boolean;
			usedCampaignIds?: Set<string>;
			slugMap?: ReadonlyMap<string, string>;
			preserveResponseIds?: boolean;
		} = {},
	): Promise<PreparedCampaignWrite> {
		const meta = bundle && (bundle.meta as AnyRecord | undefined);
		if (!meta || !meta.name) throw new Error("Invalid bundle format.");
		const sessions = Array.isArray(bundle.sessions) ? (bundle.sessions as AnyRecord[]) : [];
		const entities =
			bundle.entities && typeof bundle.entities === "object"
				? (bundle.entities as AnyRecord)
				: {};
		const sourceSlug = String(meta.slug || campaignSlug(meta.name));
		const forcedSlug = options.forcedSlug ? path.basename(String(options.forcedSlug)) : null;
		const slug = forcedSlug || (await ensureUniqueCampaignSlug(campaignSlug(meta.name)));
		const replaceExisting = Boolean(forcedSlug && options.replaceExisting);
		const skipExistingCheck = Boolean(options.skipExistingCheck);
		const createId = getCreateId();
		const slugMap = options.slugMap;

		const nextId = await resolveCampaignImportId({
			rawId: meta.id,
			replaceExisting,
			skipExistingCheck,
			usedCampaignIds: options.usedCampaignIds instanceof Set ? options.usedCampaignIds : null,
			createId,
		});
		const newMeta: AnyRecord = {
			...applyArchiveSlugRefs(meta, sourceSlug, slug, slugMap),
			id: nextId,
			slug,
			createdAt: meta.createdAt || new Date().toISOString(),
		};

		const skipExistingLookup = replaceExisting || skipExistingCheck;
		const serializedSessions = await prepareCampaignSessionsForWrite({
			sessions,
			slug,
			sourceSlug,
			slugMap,
			skipExistingLookup,
		});
		const serializedEntities = await prepareCampaignEntitiesForWrite({
			entities,
			slug,
			sourceSlug,
			slugMap,
			skipExistingLookup,
		});
		const aiData = prepareCampaignAiDataForWrite({
			bundle,
			slug,
			sourceSlug,
			slugMap,
			sourceCampaignId: meta.id,
			targetCampaignId: nextId,
			keepOriginalIds: replaceExisting || Boolean(options.preserveResponseIds),
			createId,
		});

		const serializedMeta = JSON.stringify(stripUpdatedAtFields(newMeta));
		const parsedMeta = JSON.parse(serializedMeta) as AnyRecord;
		return {
			slug,
			serializedMeta,
			parsedMeta,
			serializedSessions,
			serializedEntities,
			...aiData,
		};
	}

	function upsertSessionRecordToDb(
		db: SqliteDatabase,
		slug: string,
		fileName: string,
		parsed: AnyRecord,
		json: string,
		createId: () => string,
	): void {
		const sessId = parsed.id == null ? createId() : String(parsed.id);
		const sessName = String(parsed.name || fileName);
		const sessOrder = Number.isFinite(Number(parsed.order)) ? Number(parsed.order) : 0;
		const sessCreatedAt = parsed.createdAt == null ? null : String(parsed.createdAt);
		db.run(
			`INSERT OR REPLACE INTO sessions (campaign_slug, file_name, id, name, sort_order, created_at, data_json)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			slug,
			fileName,
			sessId,
			sessName,
			sessOrder,
			sessCreatedAt,
			json,
		);
		upsertSessionFts(db, slug, fileName, parsed);
	}

	function upsertEntityRecordToDb(
		db: SqliteDatabase,
		slug: string,
		type: string,
		entitySlug: string,
		parsed: AnyRecord,
		json: string,
		createId: () => string,
	): void {
		const entId = parsed.id == null ? createId() : String(parsed.id);
		const entOrder = Number.isFinite(Number(parsed.order)) ? Number(parsed.order) : 0;
		const first = typeof parsed.firstName === "string" ? parsed.firstName : "";
		const last = typeof parsed.lastName === "string" ? parsed.lastName : "";
		const person = `${first} ${last}`.trim();
		const displayName = String(parsed.name || person || entitySlug || "");
		db.run(
			`INSERT OR REPLACE INTO campaign_entities (campaign_slug, type, slug, id, sort_order, display_name, data_json)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			slug,
			type,
			entitySlug,
			entId,
			entOrder,
			displayName,
			json,
		);
		upsertEntityFts(db, slug, type, entitySlug, parsed);
	}

	function upsertAiChatsBatchToDb(
		db: SqliteDatabase,
		scope: string,
		legacyMigrated: boolean,
		chats: AnyRecord[],
	): void {
		db.run(
			`INSERT OR REPLACE INTO ai_chats_meta (scope, legacy_history_migrated) VALUES (?, ?)`,
			scope,
			legacyMigrated ? 1 : 0,
		);
		for (const chat of chats) {
			const updatedAt = Number(chat.updatedAt) || Number(chat.createdAt) || 0;
			db.run(
				`INSERT OR REPLACE INTO ai_chats (id, scope, updated_at, data_json) VALUES (?, ?, ?, ?)`,
				String(chat.id),
				scope,
				updatedAt,
				JSON.stringify(chat),
			);
		}
	}

	function writePreparedCampaignToDb(
		db: SqliteDatabase,
		prepared: PreparedCampaignWrite,
		options: { replaceExisting?: boolean; matchId?: boolean } = {},
	): void {
		const createId = getCreateId();
		const { slug, serializedMeta, parsedMeta } = prepared;
		const scope = `campaign:${slug}`;
		const current = db.get<{ id: string }>("SELECT id FROM campaigns WHERE slug = ?", slug);
		if (
			(!options.replaceExisting && current) ||
			(options.matchId && current?.id !== String(parsedMeta.id))
		) {
			throw Object.assign(new Error("Campaign changed during import."), { status: 409 });
		}
		if (options.replaceExisting && current) {
			db.run(`DELETE FROM campaigns WHERE slug = ?`, slug);
			db.run(`DELETE FROM ai_responses WHERE scope = ?`, scope);
			db.run(`DELETE FROM ai_chats WHERE scope = ?`, scope);
			db.run(`DELETE FROM ai_chats_meta WHERE scope = ?`, scope);
			db.run(`DELETE FROM ai_plan_journals WHERE campaign = ?`, slug);
			db.run(`DELETE FROM history_journals WHERE scope = ?`, scope);
			db.run(
				`DELETE FROM history_pending WHERE scope = ? OR scope = ?`,
				scope,
				`campaign-${slug}`,
			);
			deleteCampaignFts(db, slug);
		}

		const campId = parsedMeta.id == null ? createId() : String(parsedMeta.id);
		const campName = String(parsedMeta.name || slug);
		const campOrder = Number.isFinite(Number(parsedMeta.order)) ? Number(parsedMeta.order) : 0;
		const campCompleted = parsedMeta.completed ? 1 : 0;
		const campCompletedAt = parsedMeta.completedAt == null ? null : String(parsedMeta.completedAt);
		const campCreatedAt = parsedMeta.createdAt == null ? null : String(parsedMeta.createdAt);
		db.run(
			`INSERT INTO campaigns (slug, id, name, sort_order, completed, completed_at, created_at, data_json)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			slug,
			campId,
			campName,
			campOrder,
			campCompleted,
			campCompletedAt,
			campCreatedAt,
			serializedMeta,
		);
		upsertCampaignFts(db, slug, parsedMeta);

		for (const sess of prepared.serializedSessions) {
			upsertSessionRecordToDb(db, slug, sess.fileName, sess.parsed, sess.json, createId);
		}
		for (const ent of prepared.serializedEntities) {
			upsertEntityRecordToDb(
				db,
				slug,
				ent.type,
				ent.entitySlug,
				ent.parsed,
				ent.json,
				createId,
			);
		}

		if (prepared.preparedAiResponses.length > 0) {
			const normalizedResponses = normalizeSavedAiResponsesList(
				prepared.preparedAiResponses,
				createId,
			);
			db.run(`DELETE FROM ai_responses WHERE scope = ?`, scope);
			normalizedResponses.forEach((entry, index) => {
				db.run(
					`INSERT OR REPLACE INTO ai_responses (id, scope, position, status, created_at, data_json)
					VALUES (?, ?, ?, ?, ?, ?)`,
					String(entry.id),
					scope,
					index,
					String(entry.status || "completed"),
					String(entry.createdAt || ""),
					JSON.stringify(entry),
				);
			});
		}

		if (prepared.hasChatsSection || prepared.preparedChats.length > 0) {
			upsertAiChatsBatchToDb(db, scope, prepared.legacyChatMigrated, prepared.preparedChats);
		}
	}

	async function importCampaignBundleInternal(
		bundle: AnyRecord | null | undefined,
		rawOptions: AnyRecord | null = {},
	): Promise<AnyRecord> {
		const options: AnyRecord =
			rawOptions === null || rawOptions === undefined ? {} : Object(rawOptions);
		const mergedBundle: AnyRecord = {
			...(bundle || {}),
			...(options.aiChats !== undefined ? { aiChats: options.aiChats } : {}),
			...(options.aiChatsMeta !== undefined ? { aiChatsMeta: options.aiChatsMeta } : {}),
		};
		const forcedSlug = options.forcedSlug ? path.basename(String(options.forcedSlug)) : null;
		const replaceExisting = Boolean(forcedSlug && options.replaceExisting);
		const preserveImagesDir = Boolean(options.preserveImagesDir);
		const imageTxToken =
			typeof options.imageTxToken === "string" && options.imageTxToken
				? options.imageTxToken
				: null;
		const prepared = await prepareCampaignBundleForWrite(mergedBundle, {
			forcedSlug,
			replaceExisting,
			usedCampaignIds: options.usedCampaignIds as Set<string> | undefined,
		});

		const db = getDb();
		await db.waitForIdle();
		db.transaction(() => {
			writePreparedCampaignToDb(db, prepared, { replaceExisting });
			if (imageTxToken) {
				markImageTxCommittedInDb(db, imageTxToken);
			}
		});

		if (replaceExisting && !preserveImagesDir && prepared.slug.toLowerCase() !== "general") {
			await fs.rm(path.join(paths.IMAGES_DIR, prepared.slug), {
				recursive: true,
				force: true,
			});
		}

		return prepared.parsedMeta;
	}

	async function importCampaignBundle(
		bundle: AnyRecord | null | undefined,
		rawOptions: AnyRecord | null = {},
	): Promise<AnyRecord> {
		return withArchiveLock(() => importCampaignBundleInternal(bundle, rawOptions));
	}

	async function getMatchingSlugsById(campaignId: unknown): Promise<string[]> {
		if (typeof findCampaignSlugsById === "function") {
			return findCampaignSlugsById(campaignId);
		}
		const single = await findCampaignSlugById(campaignId);
		return single ? [single] : [];
	}

	async function importCampaignArchiveBundleWithStrategy(
		archiveBundle: AnyRecord,
		strategy = "append",
	): Promise<AnyRecord> {
		return withArchiveLock(async () => {
			const [campaign] = await importBatch([archiveBundle], null, strategy === "replace_by_id");
			return campaign;
		});
	}

	function importPartialSessionsSection(params: {
		db: SqliteDatabase;
		target: string;
		sourceSlug: string;
		list: AnyRecord[];
		createId: () => string;
	}): { count: number; sessionFileMap: Map<string, string>; sessionIdToFileMap: Map<string, string> } {
		const { db, target, sourceSlug, list, createId } = params;
		const sessionFileMap = new Map<string, string>();
		const sessionIdToFileMap = new Map<string, string>();
		const existingRows = db.all<{ file_name: string; id: string }>(
			`SELECT file_name, id FROM sessions WHERE campaign_slug = ?`,
			target,
		);
		const existingById = new Map<string, string>();
		const occupiedFiles = new Set<string>();
		for (const row of existingRows) {
			occupiedFiles.add(row.file_name);
			if (row.id != null && !existingById.has(String(row.id))) {
				existingById.set(String(row.id), row.file_name);
			}
		}

		const assignedFiles: Array<string | null> = list.map(() => null);
		const reservedFiles = new Set<string>();
		list.forEach((session, idx) => {
			const incomingId = (session?.content as AnyRecord | undefined)?.id;
			if (incomingId == null) return;
			const existingFile = existingById.get(String(incomingId));
			if (existingFile && !reservedFiles.has(existingFile)) {
				assignedFiles[idx] = existingFile;
				reservedFiles.add(existingFile);
			}
		});
		list.forEach((session, idx) => {
			if (assignedFiles[idx]) return;
			const baseFile = importedSessionFileName(session);
			const parsed = path.parse(baseFile);
			let candidate = baseFile;
			let counter = 2;
			while (reservedFiles.has(candidate) || occupiedFiles.has(candidate)) {
				candidate = `${parsed.name}-${counter}${parsed.ext || ".json"}`;
				counter += 1;
			}
			assignedFiles[idx] = candidate;
			reservedFiles.add(candidate);
			occupiedFiles.add(candidate);
		});

		let count = 0;
		list.forEach((session, idx) => {
			const fileName = assignedFiles[idx] as string;
			const rawOrig = String(session?.fileName || "").trim();
			const origFileName = rawOrig ? path.basename(rawOrig) : importedSessionFileName(session);
			if (origFileName) sessionFileMap.set(origFileName, fileName);
			const normalizedContent = stripUpdatedAtFields(
				replaceImageSlugReferences((session.content as AnyRecord) || {}, sourceSlug, target),
			);
			const serialized = JSON.stringify(normalizedContent);
			const parsed = JSON.parse(serialized) as AnyRecord;
			if (parsed.id != null) {
				sessionIdToFileMap.set(String(parsed.id), fileName);
			}
			upsertSessionRecordToDb(db, target, fileName, parsed, serialized, createId);
			count += 1;
		});

		return { count, sessionFileMap, sessionIdToFileMap };
	}

	function importPartialEntitiesSection(params: {
		db: SqliteDatabase;
		target: string;
		sourceSlug: string;
		section: "npc" | "locations";
		list: AnyRecord[];
		createId: () => string;
	}): number {
		const { db, target, sourceSlug, section, list, createId } = params;
		let count = 0;
		for (const entity of list) {
			const entitySlug = importedEntitySlug(section, entity);
			const normalizedEntity = stripUpdatedAtFields({
				...replaceImageSlugReferences(entity, sourceSlug, target),
				slug: entitySlug,
			});
			const serialized = JSON.stringify(normalizedEntity);
			const parsed = JSON.parse(serialized) as AnyRecord;
			upsertEntityRecordToDb(db, target, section, entitySlug, parsed, serialized, createId);
			count += 1;
		}
		return count;
	}

	function importPartialAiHistorySection(params: {
		db: SqliteDatabase;
		target: string;
		sourceSlug: string;
		bundle: AnyRecord;
		sessionFileMap: ReadonlyMap<string, string>;
		sessionIdToFileMap: ReadonlyMap<string, string>;
		createId: () => string;
	}): number {
		const { db, target, sourceSlug, bundle, sessionFileMap, sessionIdToFileMap, createId } =
			params;
		const scope = `campaign:${target}`;
		const existingRows = db.all<{ position: number; data_json: string }>(
			`SELECT position, data_json FROM ai_responses WHERE scope = ? ORDER BY position ASC`,
			scope,
		);
		let minPosition = existingRows.reduce((min, row) => Math.min(min, row.position), 0);
		const rawIncoming = Array.isArray(bundle.aiResponses)
			? bundle.aiResponses.filter((item): item is AnyRecord => isPlainRecord(item))
			: [];
		const responseIdMap = new Map<string, string>();
		const incomingWithIds = rawIncoming.map((entry) => {
			const normalized = normalizeImportedAiResponse(entry, sourceSlug, target, {
				sessionFileMap,
				sessionIdToFileMap,
			});
			const oldId = entry?.id != null ? String(entry.id) : "";
			const newId = createId();
			if (oldId) responseIdMap.set(oldId, newId);
			return { ...normalized, id: newId };
		});
		const incoming = normalizeSavedAiResponsesList(incomingWithIds, createId);
		for (const entry of incoming) {
			minPosition -= 1;
			db.run(
				`INSERT INTO ai_responses (id, scope, position, status, created_at, data_json) VALUES (?, ?, ?, ?, ?, ?)`,
				String(entry.id),
				scope,
				minPosition,
				String(entry.status || "completed"),
				String(entry.createdAt || ""),
				JSON.stringify(entry),
			);
		}

		const rawChats = Array.isArray(bundle.aiChats)
			? (bundle.aiChats as AnyRecord[])
			: bundle.aiChats &&
				typeof bundle.aiChats === "object" &&
				Array.isArray((bundle.aiChats as AnyRecord).chats)
				? ((bundle.aiChats as AnyRecord).chats as AnyRecord[])
				: [];
		let importedChatsCount = 0;
		if (rawChats.length > 0) {
			const existingDoc = readCampaignAiChats(target);
			const existingIds = new Set(
				existingDoc.chats.map((c) => String(c?.id || "").trim()).filter(Boolean),
			);
			const chatsToInsert: AnyRecord[] = [];
			for (const chat of rawChats) {
				if (!isPlainRecord(chat)) continue;
				const withRefs = replaceImageSlugReferences(chat, sourceSlug, target);
				const normalized = remapImportedChatActionCards(withRefs, responseIdMap, {
					slug: target,
					sourceSlug,
					sessionFileMap,
					sessionIdToFileMap,
				});
				const rawId = String(normalized.id || "").trim();
				const id = !rawId || existingIds.has(rawId) ? `chat-${createId()}` : rawId;
				existingIds.add(id);
				chatsToInsert.push({ ...normalized, id, campaignSlug: target });
				importedChatsCount += 1;
			}
			upsertAiChatsBatchToDb(db, scope, existingDoc.legacyHistoryMigrated, chatsToInsert);
		}
		return incoming.length + importedChatsCount;
	}

	async function importCampaignPartialArchiveBundle(
		targetSlug: string,
		archiveBundle: AnyRecord,
	): Promise<AnyRecord> {
		return withArchiveLock(async () => {
			const target = path.basename(String(targetSlug || ""));
			if (!target || !(await campaignExists(target))) {
				throw new Error("Campaign for import was not found.");
			}
			const sections = normalizePartialArchiveSections(archiveBundle?.sections || []);
			const bundle = (archiveBundle?.bundle as AnyRecord) || {};
			const sourceSlug = String(
				(bundle.meta as AnyRecord | undefined)?.slug || archiveBundle?.sourceSlug || target,
			);
			const imported: Record<string, number> = {
				sessions: 0,
				npc: 0,
				locations: 0,
				images: 0,
				aiHistory: 0,
			};
			const createId = getCreateId();

			const db = getDb();
			if (sections.includes("aiHistory")) {
				const rawIncoming = Array.isArray(bundle.aiResponses)
					? bundle.aiResponses.filter((item): item is AnyRecord => isPlainRecord(item))
					: [];
				for (const entry of rawIncoming) {
					normalizeImportedAiResponse(entry, sourceSlug, target);
				}
			}
			const partialImages = sections.includes("images")
				? Array.isArray(archiveBundle?.images)
					? (archiveBundle.images as ArchiveImageEntry[])
					: []
				: [];
			if (sections.includes("images")) {
				assertValidArchiveImages(archiveBundle?.images);
			}

			const partialToken = createId();
			const swaps = await stageImageJobs([
				{ slug: target, mode: "overlay", images: partialImages },
			], partialToken);

			await executeWithStagedImageSwaps(db, swaps, partialToken, () => {
				let sessionFileMap = new Map<string, string>();
				let sessionIdToFileMap = new Map<string, string>();
				for (const section of PARTIAL_ARCHIVE_SECTION_ORDER) {
					if (!sections.includes(section)) continue;
					if (section === "sessions") {
						const list = Array.isArray(bundle.sessions) ? (bundle.sessions as AnyRecord[]) : [];
						const sessRes = importPartialSessionsSection({
							db,
							target,
							sourceSlug,
							list,
							createId,
						});
						imported.sessions = sessRes.count;
						sessionFileMap = sessRes.sessionFileMap;
						sessionIdToFileMap = sessRes.sessionIdToFileMap;
					} else if (section === "npc" || section === "locations") {
						const entitiesMap = (bundle.entities as AnyRecord | undefined) || {};
						const list = Array.isArray(entitiesMap[section])
							? (entitiesMap[section] as AnyRecord[])
							: [];
						imported[section] = importPartialEntitiesSection({
							db,
							target,
							sourceSlug,
							section,
							list,
							createId,
						});
					} else if (section === "aiHistory") {
						imported.aiHistory = importPartialAiHistorySection({
							db,
							target,
							sourceSlug,
							bundle,
							sessionFileMap,
							sessionIdToFileMap,
							createId,
						});
					} else if (section === "images") {
						imported.images = partialImages.length;
					}
				}
			});

			return {
				ok: true,
				imported,
				sections,
			};
		});
	}

	interface NormalizedFullEntry {
		bundle: AnyRecord;
		meta: AnyRecord;
		images: ArchiveImageEntry[];
	}

	interface PreparedAppDataWrite {
		settings: AnyRecord | null;
		monsters: AnyRecord[] | null;
		favorites: Array<{ source: string; name: string }> | null;
		randomTables: Array<{
			id: string;
			name: string;
			items: string[];
			sortOrder: number;
			builtInKey: string | null;
			createdAt?: string;
		}> | null;
		encounterTemplates: AnyRecord[] | null;
		bestiaryResponses: AnyRecord[] | null;
		bestiaryChats: {
			hasSection: boolean;
			migratedFlag: number;
			chats: AnyRecord[];
		} | null;
	}

	function normalizeFullArchiveEntries(
		entries: unknown[],
		applicationData: AnyRecord | null,
	): NormalizedFullEntry[] {
		const list = Array.isArray(entries) ? entries : [];
		const normalizedEntries = list.map((rawEntry) => {
			if (!isPlainRecord(rawEntry)) throw new Error("Invalid bundle format.");
			const bundle = isPlainRecord(rawEntry.bundle) ? rawEntry.bundle : rawEntry;
			const meta = isPlainRecord(bundle.meta) ? bundle.meta : null;
			if (!meta || !meta.name) throw new Error("Invalid bundle format.");
			assertValidArchiveImages(rawEntry.images);
			const aiChats = rawEntry.aiChats ?? bundle.aiChats;
			const aiChatsMeta = rawEntry.aiChatsMeta ?? bundle.aiChatsMeta;
			return {
				bundle: {
					...bundle,
					...(aiChats !== undefined ? { aiChats } : {}),
					...(aiChatsMeta !== undefined ? { aiChatsMeta } : {}),
				},
				meta,
				images: Array.isArray(rawEntry.images) ? (rawEntry.images as ArchiveImageEntry[]) : [],
			};
		});
		if (applicationData && isPlainRecord(applicationData)) {
			assertValidArchiveImages(applicationData.images);
		}
		return normalizedEntries;
	}

	function extractSafeMetaSlug(meta: AnyRecord): string {
		const raw = typeof meta.slug === "string" ? meta.slug.trim() : "";
		if (!raw || raw === "." || raw === ".." || raw.includes("/") || raw.includes("\\")) {
			return "";
		}
		return path.basename(raw);
	}

	function allocateUniqueSlugFromSet(baseName: string, reservedSlugs: Set<string>): string {
		const rawBase = path.basename(String(baseName || "").trim()) || campaignSlug(baseName);
		const safeBase = sanitizeName(rawBase) || "campaign";
		let candidate = safeBase;
		let counter = 2;
		while (
			!candidate ||
			RESERVED_CAMPAIGN_SLUGS.has(candidate.toLowerCase()) ||
			reservedSlugs.has(candidate.toLowerCase())
		) {
			candidate = `${safeBase}-${counter}`;
			counter += 1;
		}
		reservedSlugs.add(candidate.toLowerCase());
		return candidate;
	}

	function allocateFullArchiveSlugs(normalizedEntries: NormalizedFullEntry[]): {
		targetSlugs: string[];
		globalSlugMap: Map<string, string>;
		entrySlugMaps: Array<Map<string, string>>;
	} {
		const allocatedSlugs = new Set<string>();
		const targetSlugs: string[] = new Array(normalizedEntries.length).fill("");
		// Pass A: reserve valid non-reserved original meta.slug entries first
		for (let i = 0; i < normalizedEntries.length; i += 1) {
			const safeMetaSlug = extractSafeMetaSlug(normalizedEntries[i].meta);
			const normalizedKey = safeMetaSlug.toLowerCase();
			if (
				safeMetaSlug &&
				!RESERVED_CAMPAIGN_SLUGS.has(normalizedKey) &&
				!allocatedSlugs.has(normalizedKey)
			) {
				allocatedSlugs.add(normalizedKey);
				targetSlugs[i] = safeMetaSlug;
			}
		}

		// Pass B: assign unique non-reserved slugs to remaining entries
		for (let i = 0; i < normalizedEntries.length; i += 1) {
			if (targetSlugs[i]) continue;
			const { meta } = normalizedEntries[i];
			const preferredBase = extractSafeMetaSlug(meta) || campaignSlug(meta.name);
			targetSlugs[i] = allocateUniqueSlugFromSet(preferredBase, allocatedSlugs);
		}

		return buildArchiveSlugMaps(normalizedEntries, targetSlugs);
	}

	function buildArchiveSlugMaps(normalizedEntries: NormalizedFullEntry[], targetSlugs: string[]) {
		const sourceSlugs = normalizedEntries.map(({ meta }) =>
			String(meta.slug || campaignSlug(meta.name)),
		);
		const sourceSlugCounts = new Map<string, number>();
		for (const src of sourceSlugs) {
			if (!src) continue;
			sourceSlugCounts.set(src, (sourceSlugCounts.get(src) || 0) + 1);
		}

		// Only unambiguous source slugs (appearing once) participate in global cross-campaign rewrites.
		const globalSlugMap = new Map<string, string>();
		for (let i = 0; i < normalizedEntries.length; i += 1) {
			const src = sourceSlugs[i];
			const target = targetSlugs[i];
			if (src && sourceSlugCounts.get(src) === 1 && src !== target) {
				globalSlugMap.set(src, target);
			}
		}

		const entrySlugMaps = normalizedEntries.map((_, i) => {
			const map = new Map<string, string>(globalSlugMap);
			const src = sourceSlugs[i];
			const target = targetSlugs[i];
			if (src && src !== target) {
				map.set(src, target);
			} else if (src) {
				map.delete(src);
			}
			return map;
		});

		return { targetSlugs, globalSlugMap, entrySlugMaps };
	}

	function prepareApplicationDataForReplace(
		applicationData: AnyRecord | null,
		slugMap: ReadonlyMap<string, string>,
	): PreparedAppDataWrite {
		const createId = getCreateId();
		const result: PreparedAppDataWrite = {
			settings: null,
			monsters: null,
			favorites: null,
			randomTables: null,
			encounterTemplates: null,
			bestiaryResponses: null,
			bestiaryChats: null,
		};
		if (!applicationData || !isPlainRecord(applicationData)) return result;

		if (applicationData.settings !== undefined) {
			const rawSettings = isPlainRecord(applicationData.settings)
				? { ...applicationData.settings }
				: {};
			for (const mapKey of ["campaignAiBasePrompts", "campaignImagePromptBasePrompts"] as const) {
				const rawMap = rawSettings[mapKey];
				if (isPlainRecord(rawMap)) {
					const nextMap: AnyRecord = {};
					for (const [k, v] of Object.entries(rawMap)) {
						nextMap[slugMap.get(k) || k] = v;
					}
					rawSettings[mapKey] = nextMap;
				}
			}
			result.settings = normalizeSettings(
				replaceImageSlugMapReferences(rawSettings, slugMap),
			);
		}
		if (applicationData.customBestiary !== undefined) {
			const cb = applicationData.customBestiary as AnyRecord;
			const rawList = Array.isArray(cb)
				? cb
				: Array.isArray(cb?.monster)
					? cb.monster
					: Array.isArray(cb?.monsters)
						? cb.monsters
						: [];
			const remappedMonsters = replaceImageSlugMapReferences(rawList, slugMap);
			const seenMonsterIds = new Set<string>();
			result.monsters = (Array.isArray(remappedMonsters) ? remappedMonsters : [])
				.filter((m): m is AnyRecord => isPlainRecord(m))
				.map((m) => {
					const norm = normalizeCustomBestiaryMonster
						? normalizeCustomBestiaryMonster(m)
						: { ...m, id: String(m.id || createId()), name: String(m.name || "").trim() };
					if (seenMonsterIds.has(String(norm.id))) {
						norm.id = createId();
					}
					seenMonsterIds.add(String(norm.id));
					return norm;
				})
				.filter((m) => Boolean(m.name))
				.sort((a, b) => String(a.name).localeCompare(String(b.name)));
		}
		if (applicationData.favorites !== undefined) {
			const favList = Array.isArray(applicationData.favorites) ? applicationData.favorites : [];
			result.favorites = favList
				.filter((item): item is AnyRecord => isPlainRecord(item))
				.map((item) => ({
					source: String(item.source || ""),
					name: String(item.name || ""),
				}))
				.filter((item) => Boolean(item.source || item.name));
		}
		if (applicationData.encounterTemplates !== undefined) {
			const rawTemplates = Array.isArray(applicationData.encounterTemplates)
				? applicationData.encounterTemplates
				: [];
			const remappedTemplates = replaceImageSlugMapReferences(rawTemplates, slugMap);
			const seenTemplateIds = new Set<string>();
			result.encounterTemplates = (Array.isArray(remappedTemplates) ? remappedTemplates : [])
				.filter((t): t is AnyRecord => isPlainRecord(t))
				.map((t, index) => {
					const norm = normalizeEncounterTemplate
						? normalizeEncounterTemplate(t, index)
						: {
								...t,
								id: String(t.id || createId()).trim() || createId(),
								name: String(t.name || "").trim() || "Untitled encounter",
								description: typeof t.description === "string" ? t.description : "",
								tags: Array.isArray(t.tags)
									? t.tags.filter((tag): tag is string => typeof tag === "string" && Boolean(tag.trim()))
									: [],
								order: Number.isFinite(Number(t.order)) ? Number(t.order) : index,
								createdAt: typeof t.createdAt === "string" && t.createdAt ? t.createdAt : new Date().toISOString(),
								updatedAt: typeof t.updatedAt === "string" && t.updatedAt ? t.updatedAt : new Date().toISOString(),
								monsters: Array.isArray(t.monsters) ? t.monsters : [],
							};
					if (seenTemplateIds.has(String(norm.id))) {
						norm.id = createId();
					}
					seenTemplateIds.add(String(norm.id));
					return norm;
				})
				.sort(
					(a, b) =>
						Number(a.order) - Number(b.order) ||
						String(a.name).localeCompare(String(b.name)),
				);
		}
		if (Array.isArray(applicationData.randomTables)) {
			const seenTableIds = new Set<string>();
			const normalizedTables: NonNullable<PreparedAppDataWrite["randomTables"]> = [];
			for (const [index, rawTable] of applicationData.randomTables.entries()) {
				const normalized = normalizeStoredRandomTableInput(rawTable, createId, index);
				if (!normalized) continue;
				if (seenTableIds.has(normalized.id)) continue;
				seenTableIds.add(normalized.id);
				normalizedTables.push(normalized);
			}
			result.randomTables = normalizedTables;
		}
		if (applicationData.bestiaryAiResponses !== undefined) {
			const remappedResp = replaceImageSlugMapReferences(
				applicationData.bestiaryAiResponses,
				slugMap,
			);
			result.bestiaryResponses = normalizeSavedAiResponsesList(remappedResp, createId);
		}
		if (
			applicationData.bestiaryAiChats !== undefined ||
			applicationData.bestiaryAiChatsMeta !== undefined
		) {
			const rawChats = Array.isArray(applicationData.bestiaryAiChats)
				? replaceImageSlugMapReferences(applicationData.bestiaryAiChats, slugMap)
				: [];
			const metaRec = isPlainRecord(applicationData.bestiaryAiChatsMeta)
				? applicationData.bestiaryAiChatsMeta
				: null;
			const migratedFlag = metaRec?.legacyHistoryMigrated ? 1 : 0;
			const seenChatIds = new Set<string>();
			const chats: AnyRecord[] = [];
			for (const item of rawChats) {
				if (!isPlainRecord(item)) continue;
				let chatId = String(item.id || "").trim() || `chat-${createId()}`;
				if (seenChatIds.has(chatId)) chatId = `chat-${createId()}`;
				seenChatIds.add(chatId);
				chats.push({ ...item, id: chatId, campaignSlug: "bestiary" });
			}
			result.bestiaryChats = { hasSection: true, migratedFlag, chats };
		}
		return result;
	}

	async function stageFullArchiveImages(
		stageImagesDir: string,
		normalizedEntries: NormalizedFullEntry[],
		targetSlugs: string[],
		applicationData: AnyRecord | null,
		slugMap: ReadonlyMap<string, string>,
		preserveImages: boolean,
	): Promise<void> {
		const stageRestorer = createCampaignArchiveImageRestorer({
			imagesDir: stageImagesDir,
			ensureDir: async (dirPath) => {
				await fs.mkdir(dirPath, { recursive: true });
			},
			writeFile: (targetPath, buffer) => fs.writeFile(targetPath, buffer),
		});
		try {
			await fs.mkdir(stageImagesDir, { recursive: true });
			if (!preserveImages) return;
			for (let i = 0; i < normalizedEntries.length; i += 1) {
				const imgs = normalizedEntries[i].images;
				if (imgs.length > 0) {
					await stageRestorer(targetSlugs[i], imgs);
				}
			}
			if (applicationData && Array.isArray(applicationData.images)) {
				const mappedAppImages = (applicationData.images as ArchiveImageEntry[]).map((img) => {
					const rel = String(img?.relativePath || "").replace(/\\/g, "/").replace(/^\/+/, "");
					const slashIdx = rel.indexOf("/");
					if (slashIdx > 0) {
						const prefix = rel.slice(0, slashIdx);
						const mappedPrefix = slugMap.get(prefix);
						if (mappedPrefix) {
							return { ...img, relativePath: `${mappedPrefix}/${rel.slice(slashIdx + 1)}` };
						}
					}
					return img;
				});
				await stageRestorer("", mappedAppImages);
			}
		} catch (stageError) {
			await fs.rm(stageImagesDir, { recursive: true, force: true }).catch(() => {});
			throw stageError;
		}
	}

	function writePreparedAppDataToDb(
		db: SqliteDatabase,
		appData: PreparedAppDataWrite,
		{
			replaceRandomTables = false,
			encounterTemplateMode = "replace",
		}: {
			replaceRandomTables?: boolean;
			encounterTemplateMode?: "replace" | "replace_by_id" | "append";
		} = {},
	): void {
		if (appData.settings !== null) {
			db.run(
				`INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)`,
				"app",
				JSON.stringify(appData.settings),
			);
		}
		if (appData.monsters !== null) {
			db.run(`DELETE FROM custom_monsters`);
			for (const monster of appData.monsters) {
				const name = String(monster.name);
				db.run(
					`INSERT INTO custom_monsters (id, name, name_normalized, data_json) VALUES (?, ?, ?, ?)`,
					String(monster.id),
					name,
					name.trim().toLowerCase(),
					JSON.stringify(monster),
				);
			}
		}
		if (appData.favorites !== null) {
			db.run(`DELETE FROM favorites`);
			for (const fav of appData.favorites) {
				db.run(
					`INSERT OR IGNORE INTO favorites (source, name) VALUES (?, ?)`,
					fav.source,
					fav.name,
				);
			}
		}
		if (appData.randomTables !== null) {
			if (replaceRandomTables) {
				db.run(`DELETE FROM random_tables`);
			}
			for (const table of appData.randomTables) {
				const dataJson = JSON.stringify({
					items: table.items,
					...(table.createdAt ? { createdAt: table.createdAt } : {}),
				});
				db.run(
					`INSERT OR REPLACE INTO random_tables (id, name, sort_order, built_in_key, data_json)
					 VALUES (?, ?, ?, ?, ?)`,
					table.id,
					table.name,
					table.sortOrder,
					table.builtInKey,
					dataJson,
				);
			}
			if (replaceRandomTables) {
				db.run(
					`INSERT OR REPLACE INTO schema_meta (key, value_json) VALUES (?, ?)`,
					"random_tables_seeded",
					"true",
				);
			}
		}
		if (appData.encounterTemplates !== null) {
			if (encounterTemplateMode === "replace") {
				db.run(`DELETE FROM encounter_templates`);
				for (const template of appData.encounterTemplates) {
					db.run(
						`INSERT INTO encounter_templates (id, name, sort_order, created_at, updated_at, data_json)
						VALUES (?, ?, ?, ?, ?, ?)`,
						String(template.id),
						String(template.name),
						Number.isFinite(Number(template.order)) ? Number(template.order) : 0,
						template.createdAt ? String(template.createdAt) : null,
						template.updatedAt ? String(template.updatedAt) : null,
						JSON.stringify(template),
					);
				}
			} else if (encounterTemplateMode === "replace_by_id") {
				for (const template of appData.encounterTemplates) {
					db.run(
						`INSERT OR REPLACE INTO encounter_templates (id, name, sort_order, created_at, updated_at, data_json)
						VALUES (?, ?, ?, ?, ?, ?)`,
						String(template.id),
						String(template.name),
						Number.isFinite(Number(template.order)) ? Number(template.order) : 0,
						template.createdAt ? String(template.createdAt) : null,
						template.updatedAt ? String(template.updatedAt) : null,
						JSON.stringify(template),
					);
				}
			} else {
				const createId = getCreateId();
				const existingIds = new Set(
					db.all<{ id: string }>(`SELECT id FROM encounter_templates`).map((row) => row.id),
				);
				const maxRow = db.get<{ max_order: number | null }>(
					`SELECT MAX(sort_order) AS max_order FROM encounter_templates`,
				);
				let nextOrder =
					typeof maxRow?.max_order === "number" && Number.isFinite(maxRow.max_order)
						? maxRow.max_order + 1
						: 0;
				for (const template of appData.encounterTemplates) {
					let nextId = String(template.id);
					if (existingIds.has(nextId)) {
						nextId = createId();
					}
					existingIds.add(nextId);
					const record: AnyRecord = { ...template, id: nextId, order: nextOrder };
					db.run(
						`INSERT INTO encounter_templates (id, name, sort_order, created_at, updated_at, data_json)
						VALUES (?, ?, ?, ?, ?, ?)`,
						nextId,
						String(record.name),
						nextOrder,
						record.createdAt ? String(record.createdAt) : null,
						record.updatedAt ? String(record.updatedAt) : null,
						JSON.stringify(record),
					);
					nextOrder += 1;
				}
			}
		}
		if (appData.bestiaryResponses !== null) {
			db.run(`DELETE FROM ai_responses WHERE scope = ?`, "bestiary");
			appData.bestiaryResponses.forEach((entry, index) => {
				db.run(
					`INSERT OR REPLACE INTO ai_responses (id, scope, position, status, created_at, data_json)
					VALUES (?, ?, ?, ?, ?, ?)`,
					String(entry.id),
					"bestiary",
					index,
					String(entry.status || "completed"),
					String(entry.createdAt || ""),
					JSON.stringify(entry),
				);
			});
		}
		if (appData.bestiaryChats?.hasSection) {
			db.run(`DELETE FROM ai_chats WHERE scope = ?`, "bestiary");
			upsertAiChatsBatchToDb(
				db,
				"bestiary",
				Boolean(appData.bestiaryChats.migratedFlag),
				appData.bestiaryChats.chats,
			);
		}
	}

	function writeFullArchiveToDb(
		db: SqliteDatabase,
		preparedCampaigns: PreparedCampaignWrite[],
		appData: PreparedAppDataWrite,
	): void {
		db.run(`DELETE FROM campaigns`);
		db.run(`DELETE FROM ai_responses WHERE scope LIKE 'campaign:%'`);
		db.run(`DELETE FROM ai_chats WHERE scope LIKE 'campaign:%'`);
		db.run(`DELETE FROM ai_chats_meta WHERE scope LIKE 'campaign:%'`);
		db.run(`DELETE FROM ai_plan_journals WHERE campaign != ?`, "bestiary");
		db.run(`DELETE FROM history_journals WHERE scope = 'application' OR scope LIKE 'campaign:%'`);
		db.run(
			`DELETE FROM history_pending WHERE scope = 'application' OR scope LIKE 'campaign:%' OR scope LIKE 'campaign-%'`,
		);
		db.run(`DELETE FROM search_fts`);
		db.run(`DELETE FROM search_fts_docs`);
		db.run(`DELETE FROM encounter_templates`);

		for (const prepared of preparedCampaigns) {
			writePreparedCampaignToDb(db, prepared, { replaceExisting: false });
		}
		writePreparedAppDataToDb(db, appData, {
			replaceRandomTables: true,
			encounterTemplateMode: "replace",
		});
	}

	async function replaceAllFromArchive({
		entries,
		applicationData = null,
		preserveImages = true,
	}: {
		entries: unknown[];
		applicationData?: AnyRecord | null;
		preserveImages?: boolean;
	}): Promise<AnyRecord[]> {
		return withArchiveLock(async () => {
			const normalizedEntries = normalizeFullArchiveEntries(entries, applicationData);
			const { targetSlugs, globalSlugMap, entrySlugMaps } =
				allocateFullArchiveSlugs(normalizedEntries);

			const usedIds = new Set<string>();
			const preparedCampaigns: PreparedCampaignWrite[] = [];
			for (let i = 0; i < normalizedEntries.length; i += 1) {
				preparedCampaigns.push(
					await prepareCampaignBundleForWrite(normalizedEntries[i].bundle, {
						forcedSlug: targetSlugs[i],
						replaceExisting: false,
						skipExistingCheck: true,
						usedCampaignIds: usedIds,
						slugMap: entrySlugMaps[i],
						preserveResponseIds: true,
					}),
				);
			}
			const preparedAppData = prepareApplicationDataForReplace(applicationData, globalSlugMap);

			const token = getCreateId()();
			const stageImagesDir = path.join(paths.DATA_DIR, `.images-stage-${token}`);
			const backupImagesDir = path.join(paths.DATA_DIR, `.images-backup-${token}`);
			await stageFullArchiveImages(
				stageImagesDir,
				normalizedEntries,
				targetSlugs,
				applicationData,
				globalSlugMap,
				preserveImages,
			);

			const db = getDb();
			await executeWithStagedImageSwaps(
				db,
				[
					{
						activeDir: paths.IMAGES_DIR,
						backupDir: backupImagesDir,
						stageDir: stageImagesDir,
						hasReplacement: true,
					},
				],
				token,
				() => {
					writeFullArchiveToDb(db, preparedCampaigns, preparedAppData);
				},
			);
			return preparedCampaigns.map((c) => c.parsedMeta);
		});
	}

	async function planBatchTargets(entries: NormalizedFullEntry[], replaceById: boolean) {
		const occupied = new Set(getDb().all<{ slug: string }>("SELECT slug FROM campaigns")
			.map(({ slug }) => slug.toLowerCase()));
		await fs.mkdir(paths.IMAGES_DIR, { recursive: true });
		for (const name of await fs.readdir(paths.IMAGES_DIR)) occupied.add(name.toLowerCase());
		const seenIds = new Set<string>();
		const targets: Array<{ slug: string; replaceExisting: boolean }> = [];
		for (const { meta } of entries) {
			const id = String(meta.id ?? "");
			let match: string | undefined;
			if (replaceById && id.trim() && !seenIds.has(id)) {
				seenIds.add(id);
				const matches = await getMatchingSlugsById(meta.id);
				if (matches.length > 1) {
					throw Object.assign(new Error("Multiple campaigns share this ID; cannot safely replace by ID."), {
						status: 409,
					});
				}
				match = matches[0];
			}
			targets.push({
				slug: match || allocateUniqueSlugFromSet(campaignSlug(meta.name), occupied),
				replaceExisting: Boolean(match),
			});
		}
		return targets;
	}

	async function importBatch(
		entries: AnyRecord[],
		applicationData: AnyRecord | null,
		replaceById: boolean,
	): Promise<AnyRecord[]> {
		const normalized = normalizeFullArchiveEntries(entries, applicationData);
		const targets = await planBatchTargets(normalized, replaceById);
		const { globalSlugMap, entrySlugMaps } = buildArchiveSlugMaps(
			normalized, targets.map(({ slug }) => slug),
		);
		const usedCampaignIds = new Set<string>();
		const prepared: PreparedCampaignWrite[] = [];
		const jobs = new Map<string, ImageJob>();
		for (const [i, { bundle, images }] of normalized.entries()) {
			const { slug, replaceExisting } = targets[i];
			prepared.push(await prepareCampaignBundleForWrite(bundle, {
				forcedSlug: slug,
				replaceExisting,
				usedCampaignIds,
				slugMap: entrySlugMaps[i],
			}));
			const key = slug.toLowerCase();
			if (jobs.has(key)) {
				throw Object.assign(new Error("Campaign image directories overlap."), { status: 409 });
			}
			jobs.set(key, {
				slug,
				mode: key === "general" ? "overlay" : replaceExisting ? "replace" : "create",
				images: [...images],
			});
		}
		const app = prepareApplicationDataForReplace(applicationData, globalSlugMap);
		if (Array.isArray(applicationData?.images)) {
			addSharedImages(jobs, applicationData.images as ArchiveImageEntry[], globalSlugMap);
		}

		const token = getCreateId()();
		const db = getDb();
		const swaps = await stageImageJobs(jobs.values(), token);
		await executeWithStagedImageSwaps(db, swaps, token, () => {
			for (const [i, campaign] of prepared.entries()) {
				const { replaceExisting } = targets[i];
				writePreparedCampaignToDb(db, campaign, { replaceExisting, matchId: replaceExisting });
			}
			writePreparedAppDataToDb(db, app, {
				encounterTemplateMode: replaceById ? "replace_by_id" : "append",
			});
		});
		return prepared.map((campaign) => campaign.parsedMeta);
	}

	async function importArchiveBatchWithStrategy({
		entries,
		applicationData = null,
		strategy = "append",
	}: {
		entries: AnyRecord[];
		applicationData?: AnyRecord | null;
		strategy?: "append" | "replace_by_id";
	}): Promise<{ imported: number }> {
		return withArchiveLock(async () => {
			const imported = await importBatch(entries, applicationData, strategy === "replace_by_id");
			return { imported: imported.length };
		});
	}

	return {
		withArchiveLock,
		exportCampaignBundle,
		exportCampaignArchiveBundle,
		exportApplicationDataArchiveBundle,
		exportCampaignPartialArchiveBundle,
		importCampaignBundle,
		importCampaignArchiveBundleWithStrategy,
		importArchiveBatchWithStrategy,
		importApplicationDataArchiveBundle: (applicationData: AnyRecord) =>
			withArchiveLock(async () => {
				await importBatch([], applicationData, false);
			}),
		importCampaignPartialArchiveBundle,
		replaceAllFromArchive,
	};
}

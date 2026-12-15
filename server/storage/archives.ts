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
	renameWithRetry,
	RESERVED_CAMPAIGN_SLUGS,
	sanitizeName,
	sessionFileName,
	stripUpdatedAtFields,
	todayString,
	type StoragePaths,
} from "./paths.ts";
import { replaceImageSlugMapReferences, replaceImageSlugReferences } from "./campaigns.ts";
import { normalizeSettings } from "./settings.ts";
import type { SessionSummary } from "./sessions.ts";

type AnyRecord = Record<string, unknown>;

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
	let current = replaceImageSlugReferences(value, sourceSlug, slug);
	if (slugMap && slugMap.size > 0) {
		current = replaceImageSlugMapReferences(current, slugMap);
	}
	return current;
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
	const { slugMap, sourceCampaignId, targetCampaignId } = options;
	const withImageRefs = applyArchiveSlugRefs(entry, sourceSlug, slug, slugMap);
	const response = replaceCampaignSlugFields(withImageRefs, sourceSlug, slug);
	const responsePath =
		response?.path && typeof response.path === "object"
			? { ...(response.path as AnyRecord), campaign: slug }
			: { campaign: slug, session: null, encounter: null };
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
		const remapped: AnyRecord = {
			...res,
			id: rewriteImportedResourceId(res.id, sourceSlug, slug),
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
		path: responsePath,
		changes: { ...rawChanges, resources },
	};
}

function remapImportedChatActionCards(
	chat: AnyRecord,
	responseIdMap: Map<string, string>,
): AnyRecord {
	if (!Array.isArray(chat.messages)) return chat;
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
	writeAiResponses: (slug: string, responses: unknown) => Promise<AnyRecord[]>;
	readSettings: () => Promise<AnyRecord>;
	readCustomBestiary: () => Promise<AnyRecord>;
	writeCustomBestiaryMonsters: (monsters: unknown) => Promise<AnyRecord[]>;
	readFavorites: () => Promise<Array<{ source: string; name: string }>>;
	writeFavorites: (favorites: unknown) => Promise<void>;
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
		listSessions,
		readSession,
		listEntities,
		readAiResponses,
		writeAiResponses,
		readSettings,
		readCustomBestiary,
		writeCustomBestiaryMonsters,
		readFavorites,
		writeFavorites,
	} = deps;

	const restoreCampaignImagesFromArchive = createCampaignArchiveImageRestorer({
		imagesDir: paths.IMAGES_DIR,
		ensureDir: async (dirPath) => {
			await fs.mkdir(dirPath, { recursive: true });
		},
		writeFile: (targetPath, buffer) => fs.writeFile(targetPath, buffer),
	});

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
				const buf = await fs.readFile(fullPath);
				files.push({
					relativePath: relPath,
					base64: buf.toString("base64"),
				});
			}
		}

		await walk(root, true);
		return files;
	}

	async function exportCampaignBundle(slug: string): Promise<AnyRecord> {
		const meta = await readCampaign(slug);
		const sessionFiles = await listSessions(slug);
		const sessions = await Promise.all(
			sessionFiles.map(async (s) => ({
				fileName: s.fileName,
				content: await readSession(slug, s.fileName),
			})),
		);
		const entities = Object.fromEntries(
			await Promise.all(
				ENTITY_TYPES.map(async (type) => [type, await listEntities(slug, type)]),
			),
		);
		const aiResponses = await readAiResponses(slug);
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
		const [settings, customBestiary, favorites, bestiaryAiResponses, images] =
			await Promise.all([
				readSettings(),
				readCustomBestiary(),
				readFavorites(),
				readAiResponses("bestiary"),
				listCampaignImagesForArchive("", campaignSlugs),
			]);
		const bestiaryChatsDoc = readScopeAiChats("bestiary");
		return {
			settings,
			customBestiary,
			favorites,
			bestiaryAiResponses,
			bestiaryAiChats: bestiaryChatsDoc.chats,
			bestiaryAiChatsMeta: {
				legacyHistoryMigrated: bestiaryChatsDoc.legacyHistoryMigrated,
			},
			images,
		};
	}

	async function importApplicationDataArchiveBundle(applicationData: AnyRecord): Promise<void> {
		if (!applicationData || typeof applicationData !== "object") return;
		assertValidArchiveImages(applicationData.images);
		const db = getDb();
		await db.waitForIdle();
		const createId = getCreateId();
		db.transaction(() => {
			if (applicationData.settings !== undefined) {
				const normalized = normalizeSettings(applicationData.settings as AnyRecord);
				db.run(
					`INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)`,
					"app",
					JSON.stringify(normalized),
				);
			}
			if (
				applicationData.bestiaryAiChats !== undefined ||
				applicationData.bestiaryAiChatsMeta !== undefined
			) {
				const rawChats = Array.isArray(applicationData.bestiaryAiChats)
					? applicationData.bestiaryAiChats
					: [];
				const metaRec = isPlainRecord(applicationData.bestiaryAiChatsMeta)
					? applicationData.bestiaryAiChatsMeta
					: null;
				const migratedFlag = metaRec?.legacyHistoryMigrated ? 1 : 0;
				db.run(
					`INSERT OR REPLACE INTO ai_chats_meta (scope, legacy_history_migrated) VALUES (?, ?)`,
					"bestiary",
					migratedFlag,
				);
				db.run(`DELETE FROM ai_chats WHERE scope = ?`, "bestiary");
				const seenIds = new Set<string>();
				for (const item of rawChats) {
					if (!isPlainRecord(item)) continue;
					let chatId = String(item.id || "").trim() || `chat-${createId()}`;
					if (seenIds.has(chatId)) chatId = `chat-${createId()}`;
					seenIds.add(chatId);
					const savedChat: AnyRecord = { ...item, id: chatId, campaignSlug: "bestiary" };
					const updatedAt = Number(savedChat.updatedAt) || Number(savedChat.createdAt) || 0;
					db.run(
						`INSERT OR REPLACE INTO ai_chats (id, scope, updated_at, data_json) VALUES (?, ?, ?, ?)`,
						chatId,
						"bestiary",
						updatedAt,
						JSON.stringify(savedChat),
					);
				}
			}
		});
		if (applicationData.customBestiary !== undefined) {
			const cb = applicationData.customBestiary as AnyRecord;
			const list = Array.isArray(cb)
				? cb
				: Array.isArray(cb?.monster)
					? cb.monster
					: Array.isArray(cb?.monsters)
						? cb.monsters
						: [];
			await writeCustomBestiaryMonsters(list);
		}
		if (applicationData.favorites !== undefined) {
			await writeFavorites(applicationData.favorites);
		}
		if (applicationData.bestiaryAiResponses !== undefined) {
			await writeAiResponses("bestiary", applicationData.bestiaryAiResponses);
		}
		if (applicationData.images !== undefined) {
			await restoreCampaignImagesFromArchive(
				"",
				applicationData.images as ArchiveImageEntry[],
			);
		}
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

	async function prepareCampaignBundleForWrite(
		bundle: AnyRecord,
		options: {
			forcedSlug?: string | null;
			replaceExisting?: boolean;
			skipExistingCheck?: boolean;
			usedCampaignIds?: Set<string>;
			slugMap?: ReadonlyMap<string, string>;
		} = {},
	): Promise<PreparedCampaignWrite> {
		const meta = bundle && (bundle.meta as AnyRecord | undefined);
		if (!meta || !meta.name) throw new Error("Invalid bundle format.");
		const sessions = Array.isArray(bundle.sessions) ? (bundle.sessions as AnyRecord[]) : [];
		const entities =
			bundle.entities && typeof bundle.entities === "object"
				? (bundle.entities as AnyRecord)
				: {};
		const aiResponses = Array.isArray(bundle.aiResponses)
			? (bundle.aiResponses as AnyRecord[])
			: [];
		const sourceSlug = String(meta.slug || campaignSlug(meta.name));
		const forcedSlug = options.forcedSlug ? path.basename(String(options.forcedSlug)) : null;
		const slug = forcedSlug || (await ensureUniqueCampaignSlug(campaignSlug(meta.name)));
		const replaceExisting = Boolean(forcedSlug && options.replaceExisting);
		const skipExistingCheck = Boolean(options.skipExistingCheck);
		const createId = getCreateId();
		const slugMap = options.slugMap;

		let nextId = meta.id;
		const usedIds = options.usedCampaignIds instanceof Set ? options.usedCampaignIds : null;
		if (!replaceExisting) {
			const hasIncomingId =
				nextId !== undefined && nextId !== null && String(nextId).trim() !== "";
			const idTaken =
				!hasIncomingId ||
				(!skipExistingCheck && (await findCampaignSlugById(nextId)) !== null) ||
				Boolean(usedIds?.has(String(nextId)));
			if (idTaken) {
				nextId = createId();
			}
		}
		if (usedIds && nextId !== undefined && nextId !== null && String(nextId).trim() !== "") {
			usedIds.add(String(nextId));
		}

		const newMeta: AnyRecord = {
			...applyArchiveSlugRefs(meta, sourceSlug, slug, slugMap),
			...(nextId !== undefined ? { id: nextId } : {}),
			slug,
			createdAt: meta.createdAt || new Date().toISOString(),
		};

		const usedSessionFiles = new Set<string>(
			replaceExisting || skipExistingCheck
				? []
				: (await listSessions(slug)).map((item) => item.fileName),
		);
		const preparedSessions: Array<{ fileName: string; content: AnyRecord }> = [];
		for (const session of sessions) {
			const desiredName = session.fileName
				? String(session.fileName)
				: `${sanitizeName((session.content as AnyRecord | undefined)?.name) || todayString()}.json`;
			const stripped = desiredName.replace(/\.json$/i, "");
			const parsed = path.parse(sessionFileName(stripped));
			let fileName = `${parsed.name}${parsed.ext || ".json"}`;
			let counter = 2;
			while (usedSessionFiles.has(fileName)) {
				fileName = `${parsed.name}-${counter}.json`;
				counter += 1;
			}
			usedSessionFiles.add(fileName);
			const content = applyArchiveSlugRefs(
				(session.content as AnyRecord) || {},
				sourceSlug,
				slug,
				slugMap,
			);
			preparedSessions.push({ fileName, content });
		}

		const preparedEntities: Array<{ type: string; entitySlug: string; data: AnyRecord }> = [];
		for (const type of ENTITY_TYPES) {
			const list = Array.isArray(entities[type]) ? (entities[type] as AnyRecord[]) : [];
			const existingSlugs = new Set<string>(
				replaceExisting || skipExistingCheck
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
				preparedEntities.push({
					type,
					entitySlug,
					data: {
						...normalized,
						slug: entitySlug,
					},
				});
			}
		}

		const responseIdMap = new Map<string, string>();
		const preparedAiResponses: AnyRecord[] = [];
		for (const entry of aiResponses) {
			const normalized = normalizeImportedAiResponse(entry, sourceSlug, slug, {
				slugMap,
				sourceCampaignId: meta.id,
				targetCampaignId: nextId,
			});
			const oldId = entry?.id != null ? String(entry.id) : "";
			const newRespId = !replaceExisting && oldId ? createId() : oldId || createId();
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
			const remapped = replaceExisting
				? withRefs
				: remapImportedChatActionCards(withRefs, responseIdMap);
			let chatId = String(remapped.id || "").trim() || `chat-${createId()}`;
			if (seenChatIds.has(chatId)) chatId = `chat-${createId()}`;
			seenChatIds.add(chatId);
			preparedChats.push({
				...remapped,
				id: chatId,
				campaignSlug: slug,
			});
		}

		const serializedMeta = JSON.stringify(stripUpdatedAtFields(newMeta));
		const parsedMeta = JSON.parse(serializedMeta) as AnyRecord;
		const serializedSessions = preparedSessions.map((item) => {
			const cleaned = stripUpdatedAtFields(item.content);
			const json = JSON.stringify(cleaned);
			return {
				fileName: item.fileName,
				json,
				parsed: JSON.parse(json) as AnyRecord,
			};
		});
		const serializedEntities = preparedEntities.map((item) => {
			const cleaned = stripUpdatedAtFields({ ...item.data, slug: item.entitySlug });
			const json = JSON.stringify(cleaned);
			return {
				type: item.type,
				entitySlug: item.entitySlug,
				json,
				parsed: JSON.parse(json) as AnyRecord,
			};
		});

		return {
			slug,
			serializedMeta,
			parsedMeta,
			serializedSessions,
			serializedEntities,
			preparedAiResponses,
			hasChatsSection,
			legacyChatMigrated,
			preparedChats,
		};
	}

	function writePreparedCampaignToDb(
		db: SqliteDatabase,
		prepared: PreparedCampaignWrite,
		options: { replaceExisting?: boolean } = {},
	): void {
		const createId = getCreateId();
		const { slug, serializedMeta, parsedMeta } = prepared;
		const scope = `campaign:${slug}`;
		if (
			options.replaceExisting &&
			db.get(`SELECT 1 AS ok FROM campaigns WHERE slug = ?`, slug)
		) {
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
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(slug) DO UPDATE SET
				id = excluded.id,
				name = excluded.name,
				sort_order = excluded.sort_order,
				completed = excluded.completed,
				completed_at = excluded.completed_at,
				created_at = excluded.created_at,
				data_json = excluded.data_json`,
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
			const sessId = sess.parsed.id == null ? createId() : String(sess.parsed.id);
			const sessName = String(sess.parsed.name || sess.fileName);
			const sessOrder = Number.isFinite(Number(sess.parsed.order))
				? Number(sess.parsed.order)
				: 0;
			const sessCreatedAt =
				sess.parsed.createdAt == null ? null : String(sess.parsed.createdAt);
			db.run(
				`INSERT OR REPLACE INTO sessions (campaign_slug, file_name, id, name, sort_order, created_at, data_json)
				VALUES (?, ?, ?, ?, ?, ?, ?)`,
				slug,
				sess.fileName,
				sessId,
				sessName,
				sessOrder,
				sessCreatedAt,
				sess.json,
			);
			upsertSessionFts(db, slug, sess.fileName, sess.parsed);
		}

		for (const ent of prepared.serializedEntities) {
			const entId = ent.parsed.id == null ? createId() : String(ent.parsed.id);
			const entOrder = Number.isFinite(Number(ent.parsed.order)) ? Number(ent.parsed.order) : 0;
			const first = typeof ent.parsed.firstName === "string" ? ent.parsed.firstName : "";
			const last = typeof ent.parsed.lastName === "string" ? ent.parsed.lastName : "";
			const person = `${first} ${last}`.trim();
			const displayName = String(ent.parsed.name || person || ent.entitySlug || "");
			db.run(
				`INSERT OR REPLACE INTO campaign_entities (campaign_slug, type, slug, id, sort_order, display_name, data_json)
				VALUES (?, ?, ?, ?, ?, ?, ?)`,
				slug,
				ent.type,
				ent.entitySlug,
				entId,
				entOrder,
				displayName,
				ent.json,
			);
			upsertEntityFts(db, slug, ent.type, ent.entitySlug, ent.parsed);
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
			db.run(
				`INSERT OR REPLACE INTO ai_chats_meta (scope, legacy_history_migrated) VALUES (?, ?)`,
				scope,
				prepared.legacyChatMigrated ? 1 : 0,
			);
			for (const chat of prepared.preparedChats) {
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
	}

	async function importCampaignBundle(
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
		const prepared = await prepareCampaignBundleForWrite(mergedBundle, {
			forcedSlug,
			replaceExisting,
			usedCampaignIds: options.usedCampaignIds as Set<string> | undefined,
		});

		const db = getDb();
		await db.waitForIdle();
		db.transaction(() => {
			writePreparedCampaignToDb(db, prepared, { replaceExisting });
		});

		if (replaceExisting && !preserveImagesDir && prepared.slug.toLowerCase() !== "general") {
			await fs.rm(path.join(paths.IMAGES_DIR, prepared.slug), {
				recursive: true,
				force: true,
			});
		}

		return prepared.parsedMeta;
	}

	async function stageReplacedCampaignImages(
		slug: string,
		images: ArchiveImageEntry[],
	): Promise<{
		stageRoot: string;
		swap: () => Promise<void>;
		rollback: () => Promise<void>;
		finalize: () => Promise<void>;
		cleanup: () => Promise<void>;
	}> {
		assertValidArchiveImages(images);
		const safeSlug = path.basename(String(slug || "campaign"));
		const stageRoot = path.join(paths.IMAGES_DIR, `.import-stage-${safeSlug}-${getCreateId()()}`);
		const backupDir = path.join(paths.IMAGES_DIR, `.import-prev-${safeSlug}-${getCreateId()()}`);
		const targetDir = path.join(paths.IMAGES_DIR, safeSlug);
		let hadExisting = false;
		let swappedTarget = false;
		if (images.length > 0) {
			try {
				await restoreCampaignImagesFromArchive(path.basename(stageRoot), images);
			} catch (error) {
				await fs.rm(stageRoot, { recursive: true, force: true }).catch(() => {});
				throw error;
			}
		}
		return {
			stageRoot,
			async swap() {
				if (safeSlug.toLowerCase() === "general") return;
				if (await pathExists(targetDir)) {
					await renameWithRetry(targetDir, backupDir);
					hadExisting = true;
				}
				try {
					if (images.length > 0 && (await pathExists(stageRoot))) {
						await renameWithRetry(stageRoot, targetDir);
						swappedTarget = true;
					}
				} catch (swapError) {
					if (hadExisting && !(await pathExists(targetDir)) && (await pathExists(backupDir))) {
						await renameWithRetry(backupDir, targetDir).catch(() => {});
						hadExisting = false;
					}
					throw swapError;
				}
			},
			async rollback() {
				if (safeSlug.toLowerCase() === "general") return;
				if (swappedTarget && (await pathExists(targetDir))) {
					await fs.rm(targetDir, { recursive: true, force: true }).catch(() => {});
					swappedTarget = false;
				}
				if (hadExisting && !(await pathExists(targetDir)) && (await pathExists(backupDir))) {
					await renameWithRetry(backupDir, targetDir).catch(() => {});
					hadExisting = false;
				}
			},
			async finalize() {
				if (hadExisting && (await pathExists(backupDir))) {
					await fs.rm(backupDir, { recursive: true, force: true });
					hadExisting = false;
				}
			},
			async cleanup() {
				await fs.rm(stageRoot, { recursive: true, force: true }).catch(() => {});
				if (hadExisting && (await pathExists(targetDir)) && (await pathExists(backupDir))) {
					await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
				}
			},
		};
	}

	async function importCampaignArchiveBundle(archiveBundle: AnyRecord): Promise<AnyRecord> {
		assertValidArchiveImages(archiveBundle?.images);
		const bundle = (archiveBundle.bundle as AnyRecord) || archiveBundle;
		const importedMeta = await importCampaignBundle(bundle, {
			aiChats: archiveBundle.aiChats ?? bundle?.aiChats,
			aiChatsMeta: archiveBundle.aiChatsMeta ?? bundle?.aiChatsMeta,
		});
		await restoreCampaignImagesFromArchive(
			String(importedMeta.slug),
			(archiveBundle.images as ArchiveImageEntry[]) || [],
		);
		return importedMeta;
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
		assertValidArchiveImages(archiveBundle?.images);
		if (strategy === "replace_by_id") {
			const bundle = (archiveBundle.bundle as AnyRecord) || archiveBundle;
			const campaignId = (bundle?.meta as AnyRecord | undefined)?.id;
			const matches = await getMatchingSlugsById(campaignId);
			if (matches.length > 1) {
				const error = new Error(
					"Multiple campaigns share this ID; cannot safely replace by ID.",
				) as Error & { status?: number };
				error.status = 409;
				throw error;
			}
			const existingSlug = matches[0] || null;
			if (existingSlug) {
				const images = (archiveBundle.images as ArchiveImageEntry[]) || [];
				// Pre-validate campaign bundle before touching images on disk
				const preparedBundle: AnyRecord = {
					...(bundle || {}),
					...(archiveBundle.aiChats !== undefined ? { aiChats: archiveBundle.aiChats } : {}),
					...(archiveBundle.aiChatsMeta !== undefined
						? { aiChatsMeta: archiveBundle.aiChatsMeta }
						: {}),
				};
				await prepareCampaignBundleForWrite(preparedBundle, {
					forcedSlug: existingSlug,
					replaceExisting: true,
				});
				const staged = await stageReplacedCampaignImages(existingSlug, images);
				try {
					await staged.swap();
					const importedMeta = await importCampaignBundle(bundle, {
						forcedSlug: existingSlug,
						replaceExisting: true,
						preserveImagesDir: true,
						aiChats: archiveBundle.aiChats ?? bundle?.aiChats,
						aiChatsMeta: archiveBundle.aiChatsMeta ?? bundle?.aiChatsMeta,
					});
					await staged.finalize();
					return importedMeta;
				} catch (error) {
					await staged.rollback().catch(() => {});
					throw error;
				} finally {
					await staged.cleanup();
				}
			}
		}
		return importCampaignArchiveBundle(archiveBundle);
	}

	async function importCampaignPartialArchiveBundle(
		targetSlug: string,
		archiveBundle: AnyRecord,
	): Promise<AnyRecord> {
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
		if (sections.includes("images")) {
			assertValidArchiveImages(archiveBundle?.images);
		}

		await db.waitForIdle();
		db.transaction(() => {
			for (const section of PARTIAL_ARCHIVE_SECTION_ORDER) {
				if (!sections.includes(section)) continue;
				if (section === "sessions") {
					const list = Array.isArray(bundle.sessions) ? (bundle.sessions as AnyRecord[]) : [];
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

					list.forEach((session, idx) => {
						const fileName = assignedFiles[idx] as string;
						const normalizedContent = stripUpdatedAtFields(
							replaceImageSlugReferences(
								(session.content as AnyRecord) || {},
								sourceSlug,
								target,
							),
						);
						const serialized = JSON.stringify(normalizedContent);
						const parsed = JSON.parse(serialized) as AnyRecord;
						const sessId = parsed.id == null ? createId() : String(parsed.id);
						const sessName = String(parsed.name || fileName);
						const sessOrder = Number.isFinite(Number(parsed.order)) ? Number(parsed.order) : 0;
						const sessCreatedAt = parsed.createdAt == null ? null : String(parsed.createdAt);
						db.run(
							`INSERT OR REPLACE INTO sessions (campaign_slug, file_name, id, name, sort_order, created_at, data_json)
							VALUES (?, ?, ?, ?, ?, ?, ?)`,
							target,
							fileName,
							sessId,
							sessName,
							sessOrder,
							sessCreatedAt,
							serialized,
						);
						upsertSessionFts(db, target, fileName, parsed);
						imported.sessions += 1;
					});
				} else if (section === "npc" || section === "locations") {
					const entitiesMap = (bundle.entities as AnyRecord | undefined) || {};
					const list = Array.isArray(entitiesMap[section])
						? (entitiesMap[section] as AnyRecord[])
						: [];
					for (const entity of list) {
						const entitySlug = importedEntitySlug(section, entity);
						const normalizedEntity = stripUpdatedAtFields({
							...replaceImageSlugReferences(entity, sourceSlug, target),
							slug: entitySlug,
						});
						const serialized = JSON.stringify(normalizedEntity);
						const parsed = JSON.parse(serialized) as AnyRecord;
						const entId = parsed.id == null ? createId() : String(parsed.id);
						const entOrder = Number.isFinite(Number(parsed.order)) ? Number(parsed.order) : 0;
						const first = typeof parsed.firstName === "string" ? parsed.firstName : "";
						const last = typeof parsed.lastName === "string" ? parsed.lastName : "";
						const person = `${first} ${last}`.trim();
						const displayName = String(parsed.name || person || entitySlug || "");
						db.run(
							`INSERT OR REPLACE INTO campaign_entities (campaign_slug, type, slug, id, sort_order, display_name, data_json)
							VALUES (?, ?, ?, ?, ?, ?, ?)`,
							target,
							section,
							entitySlug,
							entId,
							entOrder,
							displayName,
							serialized,
						);
						upsertEntityFts(db, target, section, entitySlug, parsed);
						imported[section] += 1;
					}
				} else if (section === "aiHistory") {
					const scope = `campaign:${target}`;
					const existingRows = db.all<{ position: number; data_json: string }>(
						`SELECT position, data_json FROM ai_responses WHERE scope = ? ORDER BY position ASC`,
						scope,
					);
					let minPosition = existingRows.reduce(
						(min, row) => Math.min(min, row.position),
						0,
					);
					const rawIncoming = Array.isArray(bundle.aiResponses)
						? bundle.aiResponses.filter((item): item is AnyRecord => isPlainRecord(item))
						: [];
					const responseIdMap = new Map<string, string>();
					const incomingWithIds = rawIncoming.map((entry) => {
						const normalized = normalizeImportedAiResponse(entry, sourceSlug, target);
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
						for (const chat of rawChats) {
							if (!chat || typeof chat !== "object" || Array.isArray(chat)) continue;
							const withRefs = replaceImageSlugReferences(chat, sourceSlug, target);
							const normalized = remapImportedChatActionCards(withRefs, responseIdMap);
							const rawId = String(normalized.id || "").trim();
							const id = !rawId || existingIds.has(rawId) ? `chat-${createId()}` : rawId;
							existingIds.add(id);
							const savedChat: AnyRecord = { ...normalized, id, campaignSlug: target };
							const updatedAt = Number(savedChat.updatedAt) || Number(savedChat.createdAt) || 0;
							db.run(
								`INSERT OR REPLACE INTO ai_chats (id, scope, updated_at, data_json) VALUES (?, ?, ?, ?)`,
								id,
								scope,
								updatedAt,
								JSON.stringify(savedChat),
							);
							importedChatsCount += 1;
						}
					}
					imported.aiHistory = incoming.length + importedChatsCount;
				}
			}
		});

		if (sections.includes("images")) {
			const images = Array.isArray(archiveBundle?.images)
				? (archiveBundle.images as ArchiveImageEntry[])
				: [];
			await restoreCampaignImagesFromArchive(target, images);
			imported.images = images.length;
		}

		return {
			ok: true,
			imported,
			sections,
		};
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
		const list = Array.isArray(entries) ? entries : [];
		const createId = getCreateId();

		// Pre-validate every archive entry and applicationData before staging or touching DB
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

		// Pass 1: allocate slugs preferring valid original meta.slug and build global slugMap
		const allocatedSlugs = new Set<string>();
		const slugMap = new Map<string, string>();
		const targetSlugs: string[] = normalizedEntries.map(({ meta }) => {
			const rawMetaSlug = typeof meta.slug === "string" ? meta.slug.trim() : "";
			const safeMetaSlug =
				rawMetaSlug &&
				rawMetaSlug !== "." &&
				rawMetaSlug !== ".." &&
				!rawMetaSlug.includes("/") &&
				!rawMetaSlug.includes("\\")
					? path.basename(rawMetaSlug)
					: "";
			const preferredBase = safeMetaSlug || campaignSlug(meta.name);
			let target = preferredBase;
			let counter = 2;
			while (
				!target ||
				RESERVED_CAMPAIGN_SLUGS.has(target.toLowerCase()) ||
				allocatedSlugs.has(target)
			) {
				target = `${preferredBase}-${counter}`;
				counter += 1;
			}
			allocatedSlugs.add(target);
			const sourceSlug = String(meta.slug || campaignSlug(meta.name));
			if (sourceSlug && sourceSlug !== target && !slugMap.has(sourceSlug)) {
				slugMap.set(sourceSlug, target);
			}
			return target;
		});

		// Pass 2: prepare all campaign rows + applicationData applying full cross-campaign slugMap
		const usedIds = new Set<string>();
		const preparedCampaigns: PreparedCampaignWrite[] = [];
		for (let i = 0; i < normalizedEntries.length; i += 1) {
			preparedCampaigns.push(
				await prepareCampaignBundleForWrite(normalizedEntries[i].bundle, {
					forcedSlug: targetSlugs[i],
					replaceExisting: true,
					skipExistingCheck: true,
					usedCampaignIds: usedIds,
					slugMap,
				}),
			);
		}

		let preparedSettings: AnyRecord | null = null;
		let preparedBestiaryMonsters: AnyRecord[] | null = null;
		let preparedFavorites: Array<{ source: string; name: string }> | null = null;
		let preparedBestiaryResponses: AnyRecord[] | null = null;
		let preparedBestiaryChats: {
			hasSection: boolean;
			migratedFlag: number;
			chats: AnyRecord[];
		} | null = null;
		if (applicationData && isPlainRecord(applicationData)) {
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
				preparedSettings = normalizeSettings(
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
				preparedBestiaryMonsters = (Array.isArray(remappedMonsters) ? remappedMonsters : [])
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
				preparedFavorites = favList
					.filter((item): item is AnyRecord => isPlainRecord(item))
					.map((item) => ({
						source: String(item.source || ""),
						name: String(item.name || ""),
					}))
					.filter((item) => Boolean(item.source || item.name));
			}
			if (applicationData.bestiaryAiResponses !== undefined) {
				const remappedResp = replaceImageSlugMapReferences(
					applicationData.bestiaryAiResponses,
					slugMap,
				);
				preparedBestiaryResponses = normalizeSavedAiResponsesList(remappedResp, createId);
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
				preparedBestiaryChats = { hasSection: true, migratedFlag, chats };
			}
		}

		// Pass 3: Stage ALL images on disk before touching IMAGES_DIR or DB
		const token = createId();
		const stageImagesDir = path.join(paths.DATA_DIR, `.images-stage-${token}`);
		const backupImagesDir = path.join(paths.DATA_DIR, `.images-backup-${token}`);
		const stageRestorer = createCampaignArchiveImageRestorer({
			imagesDir: stageImagesDir,
			ensureDir: async (dirPath) => {
				await fs.mkdir(dirPath, { recursive: true });
			},
			writeFile: (targetPath, buffer) => fs.writeFile(targetPath, buffer),
		});

		try {
			await fs.mkdir(stageImagesDir, { recursive: true });
			if (preserveImages) {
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
			}
		} catch (stageError) {
			await fs.rm(stageImagesDir, { recursive: true, force: true }).catch(() => {});
			throw stageError;
		}

		const db = getDb();
		await db.waitForIdle();

		// Pass 4: Swap image dirs keeping backup, then apply full atomic SQLite transaction
		let hadExistingImages = false;
		if (await pathExists(paths.IMAGES_DIR)) {
			await renameWithRetry(paths.IMAGES_DIR, backupImagesDir);
			hadExistingImages = true;
		}
		try {
			await renameWithRetry(stageImagesDir, paths.IMAGES_DIR);
		} catch (swapError) {
			if (hadExistingImages && !(await pathExists(paths.IMAGES_DIR)) && (await pathExists(backupImagesDir))) {
				await renameWithRetry(backupImagesDir, paths.IMAGES_DIR).catch(() => {});
			}
			await fs.rm(stageImagesDir, { recursive: true, force: true }).catch(() => {});
			throw swapError;
		}

		try {
			db.transaction(() => {
				db.run(`DELETE FROM campaigns`);
				db.run(`DELETE FROM ai_responses WHERE scope LIKE 'campaign:%'`);
				db.run(`DELETE FROM ai_chats WHERE scope LIKE 'campaign:%'`);
				db.run(`DELETE FROM ai_chats_meta WHERE scope LIKE 'campaign:%'`);
				db.run(`DELETE FROM ai_plan_journals WHERE campaign != ?`, "bestiary");
				db.run(`DELETE FROM history_journals WHERE scope LIKE 'campaign:%'`);
				db.run(
					`DELETE FROM history_pending WHERE scope LIKE 'campaign:%' OR scope LIKE 'campaign-%'`,
				);
				db.run(`DELETE FROM search_fts`);
				db.run(`DELETE FROM search_fts_docs`);

				for (const prepared of preparedCampaigns) {
					writePreparedCampaignToDb(db, prepared, { replaceExisting: false });
				}

				if (preparedSettings !== null) {
					db.run(
						`INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)`,
						"app",
						JSON.stringify(preparedSettings),
					);
				}
				if (preparedBestiaryMonsters !== null) {
					db.run(`DELETE FROM custom_monsters`);
					for (const monster of preparedBestiaryMonsters) {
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
				if (preparedFavorites !== null) {
					db.run(`DELETE FROM favorites`);
					for (const fav of preparedFavorites) {
						db.run(
							`INSERT OR IGNORE INTO favorites (source, name) VALUES (?, ?)`,
							fav.source,
							fav.name,
						);
					}
				}
				if (preparedBestiaryResponses !== null) {
					db.run(`DELETE FROM ai_responses WHERE scope = ?`, "bestiary");
					preparedBestiaryResponses.forEach((entry, index) => {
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
				if (preparedBestiaryChats?.hasSection) {
					db.run(
						`INSERT OR REPLACE INTO ai_chats_meta (scope, legacy_history_migrated) VALUES (?, ?)`,
						"bestiary",
						preparedBestiaryChats.migratedFlag,
					);
					db.run(`DELETE FROM ai_chats WHERE scope = ?`, "bestiary");
					for (const chat of preparedBestiaryChats.chats) {
						const updatedAt = Number(chat.updatedAt) || Number(chat.createdAt) || 0;
						db.run(
							`INSERT OR REPLACE INTO ai_chats (id, scope, updated_at, data_json) VALUES (?, ?, ?, ?)`,
							String(chat.id),
							"bestiary",
							updatedAt,
							JSON.stringify(chat),
						);
					}
				}
			});
			if (hadExistingImages && (await pathExists(backupImagesDir))) {
				await fs.rm(backupImagesDir, { recursive: true, force: true });
			}
			return preparedCampaigns.map((c) => c.parsedMeta);
		} catch (dbError) {
			await fs.rm(paths.IMAGES_DIR, { recursive: true, force: true }).catch(() => {});
			if (hadExistingImages && (await pathExists(backupImagesDir))) {
				await renameWithRetry(backupImagesDir, paths.IMAGES_DIR).catch(() => {});
			} else {
				await fs.mkdir(paths.IMAGES_DIR, { recursive: true }).catch(() => {});
			}
			throw dbError;
		}
	}

	return {
		exportCampaignBundle,
		exportCampaignArchiveBundle,
		exportApplicationDataArchiveBundle,
		exportCampaignPartialArchiveBundle,
		importCampaignBundle,
		importCampaignArchiveBundleWithStrategy,
		importApplicationDataArchiveBundle,
		importCampaignPartialArchiveBundle,
		replaceAllFromArchive,
	};
}

import fs from "node:fs/promises";
import path from "node:path";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import { createCampaignArchiveImageRestorer, type ArchiveImageEntry } from "../modules/backups/infrastructure/archiveImageRestoration.ts";
import {
	campaignSlug,
	ENTITY_TYPES,
	exists as pathExists,
	sanitizeName,
	sessionFileName,
	todayString,
	type StoragePaths,
} from "./paths.ts";
import { replaceImageSlugReferences } from "./campaigns.ts";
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

function normalizeImportedAiResponse(
	entry: AnyRecord,
	sourceSlug: string,
	slug: string,
): AnyRecord {
	const withImageRefs = replaceImageSlugReferences(entry, sourceSlug, slug);
	const response = replaceCampaignSlugFields(withImageRefs, sourceSlug, slug);
	const responsePath =
		response?.path && typeof response.path === "object"
			? { ...(response.path as AnyRecord), campaign: slug }
			: { campaign: slug, session: null, encounter: null };
	const rawChanges = (response?.changes as AnyRecord | undefined) || {};
	const rawResources = Array.isArray(rawChanges.resources) ? rawChanges.resources : [];
	const resources = rawResources.map((resource) => {
		const res = resource as AnyRecord;
		return {
			...res,
			campaign: slug,
			label:
				typeof res.label === "string"
					? res.label.replace(sourceSlug, slug)
					: res.label,
		};
	});
	return {
		...response,
		path: responsePath,
		changes: { ...rawChanges, resources },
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
		writeCampaign,
		campaignExists,
		deleteCampaignData,
		ensureUniqueCampaignSlug,
		findCampaignSlugById,
		listSessions,
		readSession,
		writeSession,
		ensureUniqueSessionFile,
		listEntities,
		writeEntity,
		ensureUniqueEntitySlug,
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
					if (isRoot && excluded.has(entry.name)) continue;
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
		return {
			bundle: await exportCampaignBundle(slug),
			images: await listCampaignImagesForArchive(slug),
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
		return { settings, customBestiary, favorites, bestiaryAiResponses, images };
	}

	async function importApplicationDataArchiveBundle(applicationData: AnyRecord): Promise<void> {
		if (!applicationData || typeof applicationData !== "object") return;
		const db = getDb();
		db.transaction(() => {
			if (applicationData.settings !== undefined) {
				const normalized = normalizeSettings(applicationData.settings as AnyRecord);
				db.run(
					`INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)`,
					"app",
					JSON.stringify(normalized),
				);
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

	function readCampaignAiChats(slug: string): {
		chats: AnyRecord[];
		legacyHistoryMigrated: boolean;
	} {
		const scope = `campaign:${path.basename(String(slug || ""))}`;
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

	async function importCampaignBundle(
		bundle: AnyRecord | null | undefined,
		rawOptions: AnyRecord | null = {},
	): Promise<AnyRecord> {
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
		const options: AnyRecord =
			rawOptions === null || rawOptions === undefined ? {} : Object(rawOptions);
		const sourceSlug = String(meta.slug || campaignSlug(meta.name));
		const forcedSlug = options.forcedSlug ? path.basename(String(options.forcedSlug)) : null;
		const slug = forcedSlug || (await ensureUniqueCampaignSlug(campaignSlug(meta.name)));
		const replaceExisting = Boolean(forcedSlug && options.replaceExisting);

		if (replaceExisting && (await campaignExists(slug))) {
			await deleteCampaignData(slug);
		}

		const newMeta: AnyRecord = {
			...replaceImageSlugReferences(meta, sourceSlug, slug),
			slug,
			createdAt: meta.createdAt || new Date().toISOString(),
		};

		const db = getDb();
		let returnedMeta: AnyRecord = newMeta;
		await db.asyncTransaction(async () => {
			returnedMeta = await writeCampaign(slug, newMeta);
			for (const session of sessions) {
				const desiredName = session.fileName
					? String(session.fileName)
					: `${sanitizeName((session.content as AnyRecord | undefined)?.name) || todayString()}.json`;
				const fileName = await ensureUniqueSessionFile(slug, desiredName);
				const content = replaceImageSlugReferences(
					(session.content as AnyRecord) || {},
					sourceSlug,
					slug,
				);
				await writeSession(slug, fileName, content);
			}
			for (const type of ENTITY_TYPES) {
				const list = Array.isArray(entities[type]) ? (entities[type] as AnyRecord[]) : [];
				for (const entity of list) {
					const desiredSlug = entity.slug
						? String(entity.slug)
						: campaignSlug(entity.firstName || entity.name || type);
					const entitySlug = await ensureUniqueEntitySlug(slug, type, desiredSlug);
					const normalized = replaceImageSlugReferences(entity, sourceSlug, slug);
					await writeEntity(slug, type, entitySlug, {
						...normalized,
						slug: entitySlug,
					});
				}
			}
			if (aiResponses.length > 0) {
				const normalizedResponses = aiResponses.map((entry) =>
					normalizeImportedAiResponse(entry, sourceSlug, slug),
				);
				await writeAiResponses(slug, normalizedResponses);
			}
		});
		return returnedMeta;
	}

	async function importCampaignArchiveBundle(archiveBundle: AnyRecord): Promise<AnyRecord> {
		const importedMeta = await importCampaignBundle(
			(archiveBundle.bundle as AnyRecord) || archiveBundle,
		);
		await restoreCampaignImagesFromArchive(
			String(importedMeta.slug),
			(archiveBundle.images as ArchiveImageEntry[]) || [],
		);
		return importedMeta;
	}

	async function importCampaignArchiveBundleWithStrategy(
		archiveBundle: AnyRecord,
		strategy = "append",
	): Promise<AnyRecord> {
		if (strategy === "replace_by_id") {
			const bundle = (archiveBundle.bundle as AnyRecord) || archiveBundle;
			const campaignId = (bundle?.meta as AnyRecord | undefined)?.id;
			const existingSlug = await findCampaignSlugById(campaignId);
			if (existingSlug) {
				const importedMeta = await importCampaignBundle(bundle, {
					forcedSlug: existingSlug,
					replaceExisting: true,
				});
				await restoreCampaignImagesFromArchive(
					String(importedMeta.slug),
					(archiveBundle.images as ArchiveImageEntry[]) || [],
				);
				return importedMeta;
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
		await db.asyncTransaction(async () => {
			for (const section of PARTIAL_ARCHIVE_SECTION_ORDER) {
				if (!sections.includes(section)) continue;
				if (section === "sessions") {
					const list = Array.isArray(bundle.sessions) ? (bundle.sessions as AnyRecord[]) : [];
					for (const session of list) {
						const incomingId = (session?.content as AnyRecord | undefined)?.id;
						let fileName: string | null = null;
						if (incomingId != null) {
							const existingSessions = await listSessions(target);
							const existing = existingSessions.find(
								(item) => item.id != null && String(item.id) === String(incomingId),
							);
							if (existing?.fileName) fileName = existing.fileName;
						}
						fileName = fileName || importedSessionFileName(session);
						const normalizedContent = replaceImageSlugReferences(
							(session.content as AnyRecord) || {},
							sourceSlug,
							target,
						);
						await writeSession(target, fileName, normalizedContent);
						imported.sessions += 1;
					}
				} else if (section === "npc" || section === "locations") {
					const entitiesMap = (bundle.entities as AnyRecord | undefined) || {};
					const list = Array.isArray(entitiesMap[section])
						? (entitiesMap[section] as AnyRecord[])
						: [];
					for (const entity of list) {
						const entitySlug = importedEntitySlug(section, entity);
						const normalizedEntity = replaceImageSlugReferences(entity, sourceSlug, target);
						await writeEntity(target, section, entitySlug, {
							...normalizedEntity,
							slug: entitySlug,
						});
						imported[section] += 1;
					}
				} else if (section === "aiHistory") {
					const existing = await readAiResponses(target);
					const rawIncoming = Array.isArray(bundle.aiResponses)
						? (bundle.aiResponses as AnyRecord[])
						: [];
					const incoming = rawIncoming.map((entry) => ({
						...normalizeImportedAiResponse(entry, sourceSlug, target),
						id: createId(),
					}));
					if (incoming.length > 0) {
						await writeAiResponses(target, [...existing, ...incoming]);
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
						const scope = `campaign:${target}`;
						for (const chat of rawChats) {
							if (!chat || typeof chat !== "object" || Array.isArray(chat)) continue;
							const normalized = replaceImageSlugReferences(chat, sourceSlug, target);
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

	return {
		exportCampaignBundle,
		exportCampaignArchiveBundle,
		exportApplicationDataArchiveBundle,
		exportCampaignPartialArchiveBundle,
		importCampaignBundle,
		importCampaignArchiveBundleWithStrategy,
		importApplicationDataArchiveBundle,
		importCampaignPartialArchiveBundle,
	};
}

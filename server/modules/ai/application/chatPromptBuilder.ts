import { plainNoteText } from "../../../../shared/notePreview.ts";
import { createHash } from "node:crypto";
import type { SqliteStorage } from "../../../storage.ts";
import {
	creatureTextInstruction,
	nonCreatureTextInstruction,
} from "../domain/creatureTextTags.ts";
import { hydrateEncounterContext } from "./encounterBestiaryContext.ts";
import { normalizeBoardState, type Board } from "../../../../shared/encounterBoard.ts";

export const MAX_RECENT_CHAT_MESSAGES = 12;
export const SUMMARY_TRIGGER_UNSUMMARIZED = 14;
export const SUMMARY_KEEP_RECENT = 10;
const CHARS_PER_TOKEN = 3.6;

type AnyRecord = Record<string, unknown>;

const TONE_GUIDANCE: Record<string, string> = Object.freeze({
	concise:
		"Be brief, tactical, and direct. Favor bullet points and concrete stats.",
	narrative:
		"Use evocative, atmospheric tabletop RPG storytelling balanced with clear mechanics.",
	rules_strict:
		"Prioritize exact D&D 5e/5.5e (2024) mechanics, DCs, action economy, and official terminology.",
});

const ENTITY_MENTION_INSTRUCTION = `Campaign and session entity links in replies and generated content, including note text in tool arguments:
- Copy the exact display name from the workspace into square brackets. For people, use the full first and last name when both are present. Preserve spelling and capitalization. If the target is ambiguous, ask which entity the user means.
- Use [Name] when the sentence uses the exact name. For an inflected or shortened form use [Name]{display label}. Put the entire visible phrase inside the braces immediately after ]. Inflect only the label. Keep prepositions and punctuation outside the link.
- Examples for entities named Шакал, Кайдел Кіборг and Сонна Ковальня:
  На варті стояв [Шакал].
  Поговорили з [Кайдел Кіборг]{Кайделом} біля [Сонна Ковальня]{Сонної Ковальні}.
  [Кайдел Кіборг]{Кайдел} покликав [Шакал]{Шакала}.
- Never use a pipe inside an entity link, even if earlier messages or notes use one. Repair [Кайдел Кіборг|Кайделом] as [Кайдел Кіборг]{Кайделом} and [Шакал|Шакал] as [Шакал]. Avoid [Кайделом], [Шакал]а and Markdown [label](name). Pipes in D&D stat-block tags apply only inside monster stat-block cards and never inside campaign/session content or chat replies.
- When asked to fix links, preserve all unrelated wording and line breaks. Check every mention in every edited note before submitting.`;

const COMMAND_INSTRUCTIONS: Record<string, string> = Object.freeze({
	session:
		'@session: Create ONE brand-new session via { "op": "create", "entity": "session", "clientId": "session-1", "data": { "name": "..." } } as the FIRST operation in "operations[]" (never append to an existing session!), and in the SAME action card populate it with session-scoped NPCs ("scope": "session"), session-scoped locations ("scope": "session"), optional campaign characters ("entity": "character", "scope": "campaign"), encounters ("scope": "session" with "clientId"), linked scenes ("scope": "session" with "texts" and "encounterClientId"), and session notes ("appendNote" on "session").',
	scene:
		"@scene: Focus on sensory details, secrets/clues, skill checks (DCs), NPC presence, and actionable scene updates or notes.",
	npc: "@npc: Focus on memorable personality traits, motivation, secrets, appearance, and D&D role/race/class/level.",
	encounter:
		'@encounter: Balance encounter difficulty against the party levels/count in WORKSPACE CONTEXT. Use exact official English 5e bestiary names or exact customBestiary names in monsters[] (one array element per creature instance). Every newly created encounter MUST set "clientId" and MUST be paired in the SAME action\'s "operations" array with a "scene" create or update operation referencing it via "encounterClientId". You may also configure dmBoard (phases, tiles, trackers, grid size) for complex/boss/tactical encounters; always prefer keeping/placing the "tracker" (participants) tile in the first column (x: 0, y: 0, w: 1, h: rows).',
	bestiary:
		'@bestiary: Create/update custom 5.5e (2024) monsters using full 5eTools JSON structure (`name`, `source: "CUSTOM"`, `size: ["M"]`, `type`, `alignment: ["N"]`, `ac: [{ "ac": 13, "from": ["natural armor"] }]`, `hp: { "average": 45, "formula": "6d8 + 18" }`, `speed: { "walk": 30 }`, `str`, `dex`, `con`, `int`, `wis`, `cha`, `save`, `skill`, `senses`, `languages`, `cr`, `spellcasting`, `trait`, `action`, `bonus`, `reaction`, `legendary` with `{@atk mw}`, `{@hit N}`, `{@damage ...}`, `{@dc N}`, `{@actSave ...}`, `{@spell ...}` tags). Keep targetType: "monster" and omit "scope".',
	location:
		"@location: Describe vivid landmarks, sensory atmosphere, inhabitants, factions, hazards, secrets, and tabletop hooks.",
	table:
		"@table: Create, edit, or delete global random tables (such as d100 encounters, rumors, trinkets, or player questions). Each entry in entries[] is prefixed with its exact 1-based number (e.g. '66. ...'). ALWAYS locate numbered entries by their explicit number prefix — NEVER count array positions manually. Omit leading numbering like '1. ' from new items[] text. For partial edits to an existing table, prefer patch.appendItems, patch.updateItems, or patch.removeIndices; use patch.items to replace the full list.",
	notes:
		"@notes: Structure raw notes into scannable Markdown bullets, quests, clues, or session recaps without losing facts.",
	rules:
		"@rules: Explain D&D 5e/5.5e rules clearly with edge cases and examples. Return actions: [] unless the user explicitly asks to save a note.",
	dice: "@dice: Use the provided SERVER DICE ROLL RESULTS verbatim. Do not invent different numbers. Explain outcomes in context and return actions: [] unless saving notes was requested.",
	image:
		'@image: Craft ONE vivid, ready-to-use English image-generation prompt (suitable for Imagen / Gemini Image / Midjourney) based on the referenced [Entity], scene, creature, or user request. Include subject details, pose/composition, environment, lighting, mood, and any IMAGE BASE STYLE PROMPT if provided. Present the prompt cleanly inside a fenced text block or concise paragraph in reply, and return "actions": [].',
});

const TOOL_COMMAND_INSTRUCTIONS: Record<string, string> = Object.freeze({
	session:
		"@session: Propose a new session and use its result reference for related NPCs, locations, scenes, fights and notes.",
	encounter:
		"@encounter: Balance the fight against the party levels and use exact Bestiary names with one entry per participant. For session fights, link a new encounter to a scene in the same plan. For reusable Encounter Catalog / DM Screen templates (campaign-agnostic, no player characters, no scene link), use create_encounter_template, update_encounter_template, or delete_encounter_template (and read_workspace section 'encounterTemplates'). For complex/boss/tactical encounters you may also set data.board (or use the encounter board/phase/tile/tracker tools for session encounters) to add environmental/boss phases, a tactical notes tile, and custom trackers — always prefer keeping the 'tracker' (participants) tile in the first column (x: 0, y: 0, w: 1, h: rows).",
	bestiary:
		"@bestiary: Use the structured monster tools. Follow the creature text tag rules.",
	table:
		"@table: Use create_random_table, update_random_table, or delete_random_table (and read_workspace section 'randomTables' to inspect full numbered lists). Each entry in entries[] is prefixed with its exact 1-based number (e.g. '66. ...'). ALWAYS match requested numbers by that explicit prefix — NEVER count array positions manually. Omit leading numbers like '1. ' from new items[] or updateItems[].text. Prefer patch.appendItems, patch.updateItems, or patch.removeIndices for partial edits to existing tables.",
	rules:
		"@rules: Explain the requested D&D rules with examples and relevant edge cases. Use a write tool if the user asks to save a note.",
	dice: "@dice: Explain the provided server dice results in context and retain the rolled values exactly. Use a write tool if the user asks to save a note.",
	image:
		"@image: Write one ready-to-use English image prompt with subject, composition, environment, lighting and mood. Include the supplied image style where applicable.",
});

function isUkrainianLanguage(language: unknown): boolean {
	return String(language ?? "uk")
		.trim()
		.toLowerCase()
		.startsWith("uk");
}

export function estimateTokensFromText(text: unknown): number {
	const len = String(text || "").length;
	return len > 0 ? Math.ceil(len / CHARS_PER_TOKEN) : 0;
}

function resolveEntityDisplayName(entity: AnyRecord = {}): string {
	const first = String(entity.firstName || "").trim();
	const last = String(entity.lastName || "").trim();
	const combined = `${first} ${last}`.trim();
	return String(entity.name || combined || entity.title || "").trim();
}

function collectEntityMatchKeys(entity: AnyRecord = {}): string[] {
	const keys: string[] = [];
	const display = resolveEntityDisplayName(entity);
	if (display) keys.push(display.toLowerCase());
	if (entity.firstName) keys.push(String(entity.firstName).trim().toLowerCase());
	if (entity.name) keys.push(String(entity.name).trim().toLowerCase());
	if (entity.title) keys.push(String(entity.title).trim().toLowerCase());
	if (entity.slug) keys.push(String(entity.slug).trim().toLowerCase());
	return keys;
}

function stripIgnoredNotesFromEntity<T>(entity: T): T {
	if (!entity || typeof entity !== "object") return entity;
	const rec = entity as AnyRecord;
	if (!Array.isArray(rec.notes)) return entity;
	return {
		...rec,
		notes: rec.notes.filter((note) => !(note as AnyRecord | null)?._aiIgnored),
	} as unknown as T;
}

function compactMonsterForContext(monster: AnyRecord = {}): AnyRecord {
	return {
		id: monster.id,
		name: monster.name,
		size: monster.size,
		type: monster.type,
		cr: monster.cr,
		ac: monster.ac,
		hp: monster.hp,
	};
}

function getEntitySelectionKey(entity: AnyRecord = {}): string {
	return String(
		entity?.id ?? entity?.slug ?? resolveEntityDisplayName(entity),
	).trim();
}

function getSceneSelectionKey(scene: AnyRecord = {}): string {
	return String(scene?.id ?? scene?.name ?? scene?.title ?? "").trim();
}

function getMonsterSelectionKey(monster: AnyRecord = {}): string {
	return String(monster?.id ?? monster?.name ?? "").trim();
}

function visibleCampaignNotes(notes: unknown) {
	if (!Array.isArray(notes)) return [];
	return notes.filter(note => note && !note._aiIgnored).map((note: AnyRecord) => {
		const id = String(note.id ?? "").trim()
			|| "legacy-" + createHash("sha256").update(JSON.stringify(note)).digest("hex");
		return { id, note };
	});
}

function filterByOptionalIds<T extends AnyRecord>(
	items: unknown,
	selectedIds: unknown,
	getKey: (item: T) => string,
): T[] {
	const list = Array.isArray(items) ? (items as T[]) : [];
	if (!Array.isArray(selectedIds)) return list;
	const allowed = new Set(
		selectedIds.map((id) => String(id ?? "").trim()).filter(Boolean),
	);
	return list.filter((item) => allowed.has(getKey(item)));
}

function resolveMentionedEntities({
	mentionedNames,
	characters,
	npcs,
	locations,
	session,
	customMonsters,
}: {
	mentionedNames?: unknown[];
	characters: AnyRecord[];
	npcs: AnyRecord[];
	locations: AnyRecord[];
	session?: AnyRecord | null;
	customMonsters: AnyRecord[];
}): Array<{
	id: unknown;
	slug?: unknown;
	name: string;
	scope: string;
	entityType: string;
	source?: string;
	data: AnyRecord;
}> {
	if (!Array.isArray(mentionedNames) || mentionedNames.length === 0) return [];
	const wanted = new Set(
		mentionedNames
			.map((n) => String(n || "").trim().toLowerCase())
			.filter(Boolean),
	);
	const results: Array<{
		id: unknown;
		slug?: unknown;
		name: string;
		scope: string;
		entityType: string;
		source?: string;
		data: AnyRecord;
	}> = [];
	const seenKeys = new Set<string>();

	const tryCollect = (items: unknown, entityType: string, scope: string) => {
		for (const item of Array.isArray(items) ? (items as AnyRecord[]) : []) {
			if (!item || typeof item !== "object") continue;
			const keys = collectEntityMatchKeys(item);
			if (!keys.some((k) => wanted.has(k))) continue;
			const name = resolveEntityDisplayName(item);
			const uniqueKey = `${scope}:${entityType}:${item.id ?? item.slug ?? name}`;
			if (seenKeys.has(uniqueKey)) continue;
			seenKeys.add(uniqueKey);
			results.push({
				id: item.id,
				slug: item.slug,
				name,
				scope,
				entityType,
				data: stripIgnoredNotesFromEntity(item),
			});
		}
	};

	tryCollect(characters, "character", "campaign");
	tryCollect(npcs, "npc", "campaign");
	tryCollect(locations, "location", "campaign");
	const sessionData = session?.data as AnyRecord | undefined;
	if (sessionData) {
		tryCollect(sessionData.npcs, "npc", "session");
		tryCollect(sessionData.locations, "location", "session");
		tryCollect(sessionData.scenes, "scene", "session");
		tryCollect(sessionData.encounters, "encounter", "session");
	}
	tryCollect(customMonsters, "monster", "bestiary");

	return results;
}

function findBestiaryIndexMonster(
	bestiaryIndex: unknown,
	rawName: unknown,
): AnyRecord | null {
	if (!(bestiaryIndex instanceof Map)) return null;
	const normalized = String(rawName || "").trim().toLowerCase();
	if (!normalized) return null;
	for (const source of ["CUSTOM", "XMM", "MM"]) {
		const direct = bestiaryIndex.get(`${normalized}|${source}`) as
			| AnyRecord
			| undefined;
		if (direct) return direct;
	}
	const prefix = `${normalized}|`;
	for (const [key, monster] of bestiaryIndex.entries() as IterableIterator<
		[string, AnyRecord]
	>) {
		if (
			key.startsWith(prefix) ||
			String(monster?.name || "")
				.trim()
				.toLowerCase() === normalized
		) {
			return monster;
		}
	}
	return null;
}

function compactEncounterForContext(encounter: AnyRecord): AnyRecord {
	const monsters = Array.isArray(encounter.monsters) ? (encounter.monsters as AnyRecord[]) : [];
	const board = normalizeBoardState(encounter.dmBoard as Partial<Board> | undefined, monsters);
	return {
		...encounter,
		dmBoard: {
			cols: board.cols,
			rows: board.rows,
			custom: board.custom,
			dc: board.dc,
			manualDC: Boolean(board.manualDC),
			round: board.round,
			active: board.active,
			locked: board.locked,
			single: board.single,
			sidebar: board.sidebar,
			phases: board.phases,
			tiles: board.tiles.map((t) => ({
				id: t.id,
				kind: t.kind,
				name: t.name,
				x: t.x,
				y: t.y,
				w: t.w,
				h: t.h,
				...(t.kind === "notes"
					? {
							...(t.title !== undefined ? { title: t.title } : {}),
							...(t.text !== undefined ? { text: t.text } : {}),
						}
					: {}),
			})),
			hidden: board.hidden,
			ac: board.ac,
			resources: board.resources,
			...(board.hiddenResources && Object.keys(board.hiddenResources).length > 0
				? { hiddenResources: board.hiddenResources }
				: {}),
		},
	};
}

export async function buildChatWorkspaceContext(
	{
		storage,
		filterSessionDataForAiContext,
	}: {
		storage: Pick<
			SqliteStorage,
			| "readCampaign"
			| "listEntities"
			| "readSession"
			| "readCustomBestiary"
			| "listSessions"
			| "getBestiaryIndex"
		> & Partial<Pick<SqliteStorage, "listRandomTables" | "listEncounterTemplates">>;
		filterSessionDataForAiContext: (data: AnyRecord) => AnyRecord;
	},
	{
		campaignSlug,
		workspaceContext = {},
		contextSettings = {},
		mentionedNames = [],
		commands = [],
		responseLanguage = "uk",
	}: {
		campaignSlug: string;
		workspaceContext?: AnyRecord;
		contextSettings?: AnyRecord;
		mentionedNames?: unknown[];
		commands?: string[];
		responseLanguage?: unknown;
	},
) {
	const isBestiaryScope = campaignSlug === "bestiary";
	const campaign = isBestiaryScope
		? null
		: await storage.readCampaign(campaignSlug);
	const sessionFileName =
		!isBestiaryScope && workspaceContext.sessionFileName
			? String(workspaceContext.sessionFileName).trim()
			: "";
	const encounterId =
		!isBestiaryScope &&
		workspaceContext.encounterId !== undefined &&
		workspaceContext.encounterId !== null &&
		workspaceContext.encounterId !== ""
			? String(workspaceContext.encounterId)
			: "";
	const sceneId =
		!isBestiaryScope &&
		workspaceContext.sceneId !== undefined &&
		workspaceContext.sceneId !== null &&
		workspaceContext.sceneId !== ""
			? String(workspaceContext.sceneId)
			: "";

	const [
		characters,
		npcs,
		locations,
		session,
		customBestiaryRaw,
		allSessions,
		randomTablesList,
		encounterTemplatesList,
	] = await Promise.all([
		isBestiaryScope
			? Promise.resolve([])
			: storage.listEntities(campaignSlug, "characters").catch(() => []),
		isBestiaryScope
			? Promise.resolve([])
			: storage.listEntities(campaignSlug, "npc").catch(() => []),
		isBestiaryScope
			? Promise.resolve([])
			: storage.listEntities(campaignSlug, "locations").catch(() => []),
		sessionFileName
			? storage.readSession(campaignSlug, sessionFileName).catch(() => null)
			: Promise.resolve(null),
		storage.readCustomBestiary().catch(() => ({ monster: [] })),
		!isBestiaryScope &&
		(!sessionFileName || contextSettings.includeRecentSessionHistory) &&
		typeof storage.listSessions === "function"
			? storage.listSessions(campaignSlug).catch(() => [])
			: Promise.resolve([]),
		typeof storage.listRandomTables === "function"
			? storage.listRandomTables(String(responseLanguage || "uk")).catch(() => [])
			: Promise.resolve([]),
		typeof storage.listEncounterTemplates === "function"
			? storage.listEncounterTemplates().catch(() => [])
			: Promise.resolve([]),
	]);

	const visibleCharacters = characters
		.filter((c) => !c?._aiIgnored)
		.map(stripIgnoredNotesFromEntity);
	const visibleNpcs = npcs
		.filter((n) => !n?._aiIgnored)
		.map(stripIgnoredNotesFromEntity);
	const visibleLocations = locations
		.filter((l) => !l?._aiIgnored)
		.map(stripIgnoredNotesFromEntity);
	const customMonsters = Array.isArray(customBestiaryRaw?.monster)
		? (customBestiaryRaw.monster as AnyRecord[])
		: [];

	const currentSessionData = (await hydrateEncounterContext(
		session?.data as AnyRecord | undefined,
		() => storage.getBestiaryIndex(),
	)) as AnyRecord | undefined;
	const filteredSessionData = currentSessionData
		? filterSessionDataForAiContext(currentSessionData)
		: null;
	const scenes = Array.isArray(filteredSessionData?.scenes)
		? (filteredSessionData.scenes as AnyRecord[])
		: [];
	const encounters = Array.isArray(filteredSessionData?.encounters)
		? (filteredSessionData.encounters as AnyRecord[])
		: [];
	const currentScene = sceneId
		? scenes.find((s) => String(s?.id ?? "") === sceneId) || null
		: null;
	const currentEncounter = encounterId
		? encounters.find((e) => String(e?.id ?? "") === encounterId) || null
		: null;

	const viewType = isBestiaryScope
		? "bestiary"
		: encounterId
			? "encounter"
			: workspaceContext.viewType || (session ? "session" : "campaign");

	const availableSessions =
		!isBestiaryScope &&
		!session &&
		Array.isArray(allSessions) &&
		allSessions.length > 0
			? allSessions.map((s) => ({
					fileName: s.fileName,
					name: s.name || s.fileName,
				}))
			: [];

	const isUk = isUkrainianLanguage(responseLanguage);
	const campaignData: AnyRecord | undefined = isBestiaryScope
		? undefined
		: {
				name: (campaign?.name as string | undefined) || campaignSlug,
				description: (campaign?.description as string | undefined) || "",
				notes: contextSettings.includeCampaignNotes === false ? [] : filterByOptionalIds<{ id: string; note: AnyRecord }>(
					visibleCampaignNotes(campaign?.notes),
					contextSettings.selectedCampaignNoteIds,
					item => item.id,
				).map(item => item.note),
			};
	const contextPayload: AnyRecord = {
		workspace: {
			viewType,
			campaignSlug,
			campaignName: isBestiaryScope
				? isUk
					? "Бестіарій"
					: "Bestiary"
				: campaign?.name || campaignSlug,
			...(sessionFileName
				? { sessionFileName, sessionName: session?.name || sessionFileName }
				: {}),
			...(availableSessions.length > 0 ? { availableSessions } : {}),
			...(currentEncounter
				? { encounterId, encounterName: currentEncounter.name || "" }
				: encounterId
					? { encounterId }
					: {}),
			...(currentScene
				? { sceneId, sceneTitle: currentScene.name || currentScene.title || "" }
				: sceneId
					? { sceneId }
					: {}),
			...(workspaceContext.activeSection
				? { activeSection: String(workspaceContext.activeSection) }
				: {}),
		},
		...(campaignData ? { campaign: campaignData } : {}),
	};

	const hasExplicitCharactersSetting =
		contextSettings.includeCampaignCharacters !== undefined;
	const includeCharacters =
		!isBestiaryScope &&
		(hasExplicitCharactersSetting
			? contextSettings.includeCampaignCharacters !== false
			: contextSettings.includeCampaignNpc !== false ||
				viewType === "encounter" ||
				commands.includes("encounter"));

	if (!isBestiaryScope && campaignData) {
		if (includeCharacters) {
			campaignData.characters = filterByOptionalIds(
				visibleCharacters,
				contextSettings.selectedCharacterIds,
				getEntitySelectionKey,
			);
		}
		if (contextSettings.includeCampaignNpc !== false) {
			campaignData.npcs = filterByOptionalIds(
				visibleNpcs,
				contextSettings.selectedNpcIds,
				getEntitySelectionKey,
			);
		}
		if (contextSettings.includeCampaignLocations !== false) {
			campaignData.locations = filterByOptionalIds(
				visibleLocations,
				contextSettings.selectedLocationIds,
				getEntitySelectionKey,
			);
		}
	}

	if (
		session &&
		filteredSessionData &&
		contextSettings.includeCurrentScene !== false
	) {
		const compactedEncounters = encounters.map((enc) =>
			enc && typeof enc === "object" && enc.dmBoard
				? compactEncounterForContext(enc)
				: enc,
		);
		const sessionDataForPrompt = {
			...filteredSessionData,
			...(encounters.length > 0 ? { encounters: compactedEncounters } : {}),
			...(Array.isArray(contextSettings.selectedSceneIds)
				? {
						scenes: filterByOptionalIds(
							scenes,
							contextSettings.selectedSceneIds,
							getSceneSelectionKey,
						),
					}
				: {}),
		};
		contextPayload.currentSession = {
			id: session.id,
			fileName: sessionFileName,
			name: session.name,
			data: sessionDataForPrompt,
		};
	} else if (session && (currentScene || currentEncounter)) {
		contextPayload.currentSessionSummary = {
			fileName: sessionFileName,
			name: session.name,
		};
	}

	if (currentScene) {
		contextPayload.currentScene = currentScene;
	}
	if (currentEncounter) {
		contextPayload.currentEncounter = compactEncounterForContext(currentEncounter);
	}

	if (contextSettings.includeRecentSessionHistory) {
		const sessionList = Array.isArray(allSessions) ? allSessions : [];
		const otherSessions = sessionList.filter(
			(s) => s.fileName !== sessionFileName,
		);
		let recentMeta: AnyRecord[];
		if (Array.isArray(contextSettings.selectedSessionFileNames)) {
			const allowedSessions = new Set(
				contextSettings.selectedSessionFileNames
					.map((f) => String(f ?? "").trim())
					.filter(Boolean),
			);
			recentMeta = otherSessions
				.filter((s) => allowedSessions.has(String(s.fileName || "").trim()))
				.reverse()
				.slice(0, 12);
		} else {
			recentMeta = otherSessions.slice(-3).reverse();
		}
		const recentSessions: AnyRecord[] = [];
		for (const meta of recentMeta) {
			const fileName = String(meta.fileName || "");
			const loaded = await storage
				.readSession(campaignSlug, fileName)
				.catch(() => null);
			if (!loaded) continue;
			const clean = filterSessionDataForAiContext(
				(loaded.data as AnyRecord) || {},
			);
			const cleanScenes = (Array.isArray(clean.scenes)
				? clean.scenes
				: []) as AnyRecord[];
			recentSessions.push({
				fileName,
				name: loaded.name,
				notes: clean.notes,
				sceneTitles: cleanScenes
					.map((sc) => sc.name || sc.title || "")
					.filter(Boolean),
			});
		}
		if (recentSessions.length > 0) {
			contextPayload.recentSessions = recentSessions;
		}
	}

	// Named creatures are already supplied in full through mentionedEntities.
	const focusedBestiary =
		(commands.includes("bestiary") || viewType === "bestiary") &&
		mentionedNames.length > 0 &&
		!commands.includes("encounter") &&
		!Array.isArray(contextSettings.selectedBestiaryIds);
	if (!focusedBestiary && (
		contextSettings.includeBestiary ||
		commands.includes("encounter") ||
		commands.includes("bestiary") ||
		viewType === "encounter" ||
		viewType === "bestiary"
	)) {
		const hasExplicitBestiary = Array.isArray(
			contextSettings.selectedBestiaryIds,
		);
		const filteredCustomMonsters = hasExplicitBestiary
			? filterByOptionalIds(
					customMonsters,
					contextSettings.selectedBestiaryIds,
					getMonsterSelectionKey,
				)
			: customMonsters;
		contextPayload.customBestiary = {
			monsterNames: filteredCustomMonsters.map((m) => m?.name).filter(Boolean),
			monsterRefs: filteredCustomMonsters
				.filter((m) => m?.name)
				.map((m) => ({ id: m.id, name: m.name, source: "CUSTOM" })),
			...(commands.includes("bestiary") || contextSettings.includeBestiary
				? {
						monsters: (hasExplicitBestiary
							? filteredCustomMonsters
							: filteredCustomMonsters.slice(0, 25)
						).map(compactMonsterForContext),
					}
				: {}),
		};
	}

	const formattedRandomTablesFull = Array.isArray(randomTablesList)
		? randomTablesList.map((table) => ({
				id: table.id,
				name: table.name,
				itemCount: table.items.length,
				entries: table.items.map((text, index) => `${index + 1}. ${text}`),
			}))
		: [];
	if (formattedRandomTablesFull.length > 0) {
		const includeFullTables =
			commands.includes("table") || viewType === "random-tables";
		contextPayload.randomTables = formattedRandomTablesFull.map((table) => ({
			id: table.id,
			name: table.name,
			itemCount: table.itemCount,
			...(includeFullTables ? { entries: table.entries } : {}),
		}));
	}

	const activeEncounterTemplateId = workspaceContext.encounterTemplateId
		? String(workspaceContext.encounterTemplateId).trim()
		: "";
	const formattedEncounterTemplatesFull = Array.isArray(encounterTemplatesList)
		? encounterTemplatesList.map((tpl) => {
				const monsters = Array.isArray(tpl.monsters) ? tpl.monsters : [];
				const board = tpl.dmBoard as AnyRecord | undefined;
				return {
					id: tpl.id,
					name: tpl.name,
					description: tpl.description || "",
					tags: Array.isArray(tpl.tags) ? tpl.tags : [],
					monsterCount: monsters.length,
					monsters: monsters.map((m) => ({
						instanceId: m.instanceId,
						name: m.name,
						monsterName: m.originalBestiaryName || m.name,
						source: m.source,
						hp:
							m.currentHp ??
							m.hit_points ??
							(m.hp && typeof m.hp === "object" && !Array.isArray(m.hp)
								? (m.hp as AnyRecord).average
								: undefined),
						ac:
							m.armor_class ??
							(Array.isArray(m.ac) && m.ac[0] && typeof m.ac[0] === "object" && !Array.isArray(m.ac[0])
								? (m.ac[0] as AnyRecord).ac
								: m.ac),
					})),
					...(board
						? {
								dmBoard: {
									cols: board.cols,
									rows: board.rows,
									custom: board.custom,
									dc: board.dc,
									phases: Array.isArray(board.phases) ? board.phases : [],
									tiles: Array.isArray(board.tiles)
										? (board.tiles as AnyRecord[]).map((tile) => ({
												id: tile.id,
												kind: tile.kind,
												name: tile.name,
												title: tile.title,
												text: tile.text,
												x: tile.x,
												y: tile.y,
												w: tile.w,
												h: tile.h,
											}))
										: [],
								},
							}
						: {}),
				};
			})
		: [];
	if (formattedEncounterTemplatesFull.length > 0) {
		const includeFullTemplates =
			commands.includes("encounter") || viewType === "encounter-catalog";
		contextPayload.encounterTemplates = formattedEncounterTemplatesFull.map((tpl) => ({
			id: tpl.id,
			name: tpl.name,
			description: tpl.description,
			tags: tpl.tags,
			monsterCount: tpl.monsterCount,
			...(includeFullTemplates || (activeEncounterTemplateId && tpl.id === activeEncounterTemplateId)
				? {
						monsters: tpl.monsters,
						...(tpl.dmBoard ? { dmBoard: tpl.dmBoard } : {}),
					}
				: {}),
		}));
	}
	if (activeEncounterTemplateId) {
		const activeTpl = formattedEncounterTemplatesFull.find(
			(tpl) => tpl.id === activeEncounterTemplateId,
		);
		if (activeTpl) {
			contextPayload.activeEncounterTemplate = activeTpl;
		}
	}

	const mentionedSession =
		session && currentSessionData !== session.data
			? { ...session, data: currentSessionData }
			: session;
	const targetName = String(workspaceContext.monsterName || "").trim().toLowerCase();
	const targetSource = String(workspaceContext.monsterSource || "").trim().toUpperCase();
	const isTarget = (name: unknown) => Boolean(targetSource && targetName) &&
		String(name || "").trim().toLowerCase() === targetName;
	const mentionedEntities = resolveMentionedEntities({
		mentionedNames: mentionedNames.filter((name) => !isTarget(name)),
		characters,
		npcs,
		locations,
		session: mentionedSession,
		customMonsters,
	});
	if (targetSource === "CUSTOM" && mentionedNames.some(isTarget)) {
		const target = customMonsters.find((monster) => isTarget(monster.name));
		if (target) {
			mentionedEntities.push({
				id: target.id, name: String(target.name), scope: "bestiary",
				entityType: "monster", source: targetSource, data: stripIgnoredNotesFromEntity(target),
			});
		}
	}
	const matchedKeys = new Set<string>();
	for (const entry of mentionedEntities) {
		for (const key of collectEntityMatchKeys(entry?.data)) {
			matchedKeys.add(key);
		}
		if (entry?.name) matchedKeys.add(String(entry.name).trim().toLowerCase());
	}
	const unmatchedMentionNames = (
		Array.isArray(mentionedNames) ? mentionedNames : []
	)
		.map((name) => String(name || "").trim())
		.filter((name) => name && !matchedKeys.has(name.toLowerCase()));
	if (
		unmatchedMentionNames.length > 0 &&
		typeof storage.getBestiaryIndex === "function"
	) {
		const bestiaryIndex = await storage.getBestiaryIndex().catch(() => null);
		const seenBestiary = new Set<string>();
		for (const name of unmatchedMentionNames) {
			const monster = isTarget(name)
				? bestiaryIndex?.get(`${targetName}|${targetSource}`)
				: findBestiaryIndexMonster(bestiaryIndex, name);
			if (!monster?.name) continue;
			const uniqueKey = `${String(monster.name).trim().toLowerCase()}|${String(monster.source || "").toUpperCase()}`;
			if (seenBestiary.has(uniqueKey)) continue;
			seenBestiary.add(uniqueKey);
			mentionedEntities.push({
				id: monster.id || uniqueKey,
				name: String(monster.name),
				scope: "bestiary",
				entityType: "monster",
				source: String(monster.source || ""),
				data: monster,
			});
		}
	}
	if (mentionedEntities.length > 0) {
		contextPayload.mentionedEntities = mentionedEntities;
	}

	const sessionNpcs = ((session?.data as AnyRecord | undefined)?.npcs ||
		[]) as AnyRecord[];
	const sessionLocations = ((session?.data as AnyRecord | undefined)?.locations ||
		[]) as AnyRecord[];
	const mentionCandidateNames = Array.from(
		new Set(
			[
				...visibleCharacters.map(resolveEntityDisplayName),
				...visibleNpcs.map(resolveEntityDisplayName),
				...visibleLocations.map(resolveEntityDisplayName),
				...sessionNpcs.map(resolveEntityDisplayName),
				...sessionLocations.map(resolveEntityDisplayName),
				...mentionedEntities.map((m) => m.name),
			].filter(Boolean),
		),
	);

	return {
		campaign,
		session,
		contextPayload,
		randomTablesFull: formattedRandomTablesFull,
		encounterTemplatesFull: formattedEncounterTemplatesFull,
		mentionCandidateNames,
		simplifiedNotes: Boolean(campaign?.simplifiedNotes),
	};
}

export function buildChatSystemInstruction({
	useTools = false,
	responseLanguage = "uk",
	responseTone = "narrative",
	rulesEdition = "5.5e",
	commands = [],
	workspaceViewType = "campaign",
	needsTitle = false,
	globalBasePrompt = "",
	campaignBasePrompt = "",
	imageBasePrompt = "",
	simplifiedNotes = false,
}: {
	useTools?: boolean;
	responseLanguage?: unknown;
	responseTone?: string;
	rulesEdition?: string;
	commands?: string[];
	workspaceViewType?: unknown;
	needsTitle?: boolean;
	globalBasePrompt?: string;
	campaignBasePrompt?: string;
	imageBasePrompt?: string;
	simplifiedNotes?: boolean;
}): string {
	const langLabel = String(responseLanguage).toLowerCase().startsWith("en")
		? "English"
		: "Ukrainian";
	const normalizedEdition = rulesEdition === "5e" ? "5e" : "5.5e";
	const editionLabel =
		normalizedEdition === "5e"
			? "D&D 5e (2014 Classic Rules)"
			: "D&D 5.5e (2024 Revised Rules)";
	const toneText =
		responseTone === "rules_strict"
			? `Prioritize exact ${editionLabel} mechanics, DCs, action economy, and official terminology.`
			: TONE_GUIDANCE[responseTone] || TONE_GUIDANCE.narrative;
	const commandHints = commands
		.map(
			(cmd) =>
				(useTools && TOOL_COMMAND_INSTRUCTIONS[cmd]) ||
				COMMAND_INSTRUCTIONS[cmd],
		)
		.filter(Boolean);

	const parts = [
		`You are an expert Dungeons & Dragons AI Assistant integrated inside the PRM Campaign Manager. Primary ruleset: ${editionLabel}.`,
		nonCreatureTextInstruction,
		creatureTextInstruction,
		ENTITY_MENTION_INSTRUCTION,
		"Never substitute or invent a missing Bestiary creature without the user's choice. When creatureClarification.onlyCreateMonster is true, ONLY create one complete custom stat block for the missing creature. The server will link it to the pending encounter. Otherwise, if answering a creatureClarification, rebuild the original request with the chosen Bestiary name and source or explicitly requested custom creature (create it before referencing it with source CUSTOM). Nothing was applied yet. If unclear, ask without changes. Respect cancellation or a change of topic.",
		`CRITICAL: Always write your natural-language "reply", action "title", "subtitle", "description", and any new game content in ${langLabel}. Keep official English monster names in English. Use 5eTools inline tags (in English) ONLY inside monster/encounter-creature stat-block fields — never in chat replies, notes, scenes, characters, NPCs, or locations.`,
		`Tone guidance: ${toneText}`,
		`Current workspace view: "${String(workspaceViewType)}".${simplifiedNotes ? " Note: simplified notes mode is enabled (omit redundant note titles unless essential)." : ""}`,
		globalBasePrompt ? `Global DM Instructions: ${globalBasePrompt}` : "",
		campaignBasePrompt ? `Campaign DM Instructions: ${campaignBasePrompt}` : "",
		commands.includes("image") && imageBasePrompt
			? `Image style base prompt to incorporate: ${imageBasePrompt}`
			: "",
		useTools
			? [
					"Use the declared tools for workspace reads and changes. Whenever the user asks to create, edit, update, rewrite, translate, move, add/edit notes, or delete campaign/session/scene/encounter/encounter-template/monster/random-table data, ALWAYS invoke the appropriate write tools in this turn — never merely describe edits in Markdown prose without calling write tools. Group all dependent commands in the same turn, in dependency order. Use a unique clientId for a new record and targetClientId for a later command that targets it.",
					'For multiple new sessions give each a unique clientId, and specify sessionClientId on every session-specific creation, session note, update_session or scope move. Create custom monsters before using their exact name and source CUSTOM in fights. For a new session, create it with a clientId and use that as sessionClientId on its scenes, NPCs and encounters. For a linked fight, create the scene first with a clientId, then create the encounter with its own clientId and set data.sceneClientId to the scene reference. For an existing scene use data.sceneId. For an NPC combatant provide npcClientId or npcId, monsterName for the exact Bestiary stat block, and source if applicable.',
					`Primary ruleset source preference: use source "${normalizedEdition === "5e" ? "MM" : "XMM"}" for core monsters when available (fallback "${normalizedEdition === "5e" ? "XMM" : "MM"}" if only in that book), and "CUSTOM" for custom monsters. Identical creatures added to an encounter are automatically numbered (#1, #2, ...); repeat the participant entry (or set count) with the exact Bestiary monsterName and never invent numbered suffixes in monsterName.`,
					'Use exact IDs as strings (and omit unknown optional fields instead of passing null or empty strings). Notes on campaigns, sessions, scenes, characters, NPCs, and locations use appendNote_*, updateNote_*, and deleteNote_* (update_campaign edits description only). Call read_workspace or search_notes if needed IDs or note IDs are not visible in the current context.',
					'New encounters automatically include all campaign player characters. Do not add them to monsters[] or duplicate them. Preserve existing player participants when editing encounters. For reusable Encounter Catalog / DM Screen templates (global, campaign-agnostic, no player characters, no scene link), use create_encounter_template, update_encounter_template, or delete_encounter_template — pass name, optional description/tags, monsters (with exact Bestiary names/source/count), and optional board (cols, rows, groupInitiative, dc, phases, tiles, trackers). When editing an active catalog encounter template (activeEncounterTemplate in WORKSPACE CONTEXT), update that template with update_encounter_template. Call read_workspace section "encounterTemplates" to inspect full catalog templates. For NPCs and locations, set campaign or session scope explicitly. When adding, replacing, or refreshing a creature in create_encounter, update_encounter, create_encounter_template, or update_encounter_template, include exact source (e.g. XMM, MM, CUSTOM) whenever a name exists in multiple sources; for CUSTOM monsters you may also pass bestiaryId from customBestiary.monsterRefs with source "CUSTOM". Existing encounter creatures use their instance IDs in update_encounter_creature. In update_encounter_creature, send ONLY stats: { name } for a rename-only request (to keep the Bestiary link), never return unchanged fields, and do NOT propose stat changes when bestiaryMissing is true. In update_encounter or update_encounter_template, keep instanceId ONLY for unchanged participants you want to retain as-is; OMIT instanceId when adding a participant, replacing a participant with another creature, or refreshing a participant\'s stat block from the Bestiary (keeping instanceId preserves the participant\'s combat state and local edits).',
					"ENCOUNTER DM BOARD & LIVE COMBAT CONTROL:\n- Use configure_encounter_board (grid cols 1-12, rows 1-6, groupInitiative, dc, useAverageDc, round, activePhaseId, locked, viewMode, sidebar), manage_encounter_phase (add/update/delete custom phases; NEVER modify/delete system phase IDs 'p1', 'dm', 'p2'), manage_encounter_tile (add/update/remove tiles of kind tracker|live|notes|bestiary|spells|conditions|diseases|skills|senses|variantrules|npc|characters|locations|image; reference tiles are hydrated server-side from exact names/IDs/entityClientIds — never pass raw JSON data), manage_encounter_tracker (add/update/adjust/remove participant resource trackers with Manual|Phase|Round|Recharge|DM resets), and update_encounter_combat_state (round, currentTurnId, activePhaseId + advancePhase, and participant currentHp/hpDelta, initiative, conditions/addConditions/removeConditions, acOverride for BOTH monsters and PCs).\n- Always prefer keeping or placing the 'tracker' (participants) tile in the first column (x: 0, y: 0, w: 1, h: rows) unless the user explicitly asks to move or remove it.\n- Only modify an existing encounter's dmBoard when requested. When creating a complex/boss/tactical encounter, you may proactively include data.board (or chain board/phase/tile/tracker tools) with environmental/boss phases, a tactical notes tile, and custom resource trackers.\n- Use update_encounter_combat_state for HP/damage/healing, initiative, conditions, AC overrides, and turn/round/phase progression; use update_encounter_creature ONLY for permanent stat-block edits or translations.",
					"To target an existing session from campaign view, select it with select_plan_session before proposing the changes.",
					"Non-monster write tools reject monster-only 5eTools inline tags and require plain localized prose without brace-at tags.",
					"Once tools are finished, respond in Markdown. Describe proposed changes as proposals. The application creates and renders the action cards and their status — never write action-card status lines in your reply.",
				].join("\n")
			: [
					`OUTPUT FORMAT — Return ONE raw JSON object only (no Markdown fences around the outer JSON). Always output JSON keys in this exact order: ${needsTitle ? '"chatTitle", then ' : ""}"reply", then "actions":
{
  ${needsTitle ? '"chatTitle": "3-6 word summary title in ' + langLabel + '",\n  ' : ""}"reply": "Helpful Markdown response for the DM. Reference existing campaign/session entities using [Exact Name].",
  "actions": [
    {
      "kind": "atomic | diff",
      "title": "Short action card title",
      "subtitle": "Optional category label",
      "description": "What this action changes, referencing entities with [Exact Name]",
      "targetEntity": "Human-readable name of target scene, NPC, location, session, encounter, or monster",
      "targetType": "campaign | session | scene | npc | character | location | encounter | monster | note",
      "operations": [ /* one or more PRM v2 patch operations */ ]
    }
  ]
}`,
					`WHEN TO EMIT ACTIONS vs EMPTY ARRAY:
- For pure questions, brainstorming, @rules lookups, or @dice rolls where the user did not ask to modify campaign data, return "actions": [].
- Whenever the user asks to create, edit, move, balance, add notes, or update workspace entities/scenes/encounters/monsters, populate "actions" with executable PRM v2 operations AND summarize them clearly in "reply".
- Use "kind": "atomic" for single-step structural/quick actions (e.g., moveScope between campaign and session, adding an existing monster to an encounter, quick appendNote).
- Use "kind": "diff" for multi-field content generation or rewriting (e.g., creating/rewriting a scene, NPC, location, monster, or full encounter).`,
					`SUPPORTED PRM V2 OPERATIONS (used inside each action's "operations" array):
- create: { "op": "create", "entity": "session|npc|location|character|scene|encounter|monster", "scope": "campaign|session", "clientId": "optional-temp-id", "data": { ...fields... } }
- update: { "op": "update", "entity": "campaign|session|npc|location|character|scene|encounter|encounter-creature|monster", "scope": "campaign|session", "id": "EXACT_EXISTING_ID", "patch": { ...changedFieldsOnly... } }
- delete: { "op": "delete", "entity": "npc|location|character|scene|encounter|monster", "scope": "campaign|session", "id": "EXACT_EXISTING_ID" }
- appendNote: { "op": "appendNote", "entity": "campaign|session|scene|npc|location|character", "scope": "campaign|session", "id": "EXACT_OWNER_ID_OR_OMIT_FOR_CAMPAIGN_OR_SESSION", "targetClientId": "if_created_in_same_action", "note": { "title": "...", "text": "Markdown text..." } }
- updateNote: { "op": "updateNote", "entity": "campaign|session|scene|npc|location|character", "scope": "campaign|session", "id": "EXACT_OWNER_ID", "noteId": "EXACT_NOTE_ID", "patch": { "title": "...", "text": "..." } }
- deleteNote: { "op": "deleteNote", "entity": "campaign|session|scene|npc|location|character", "scope": "campaign|session", "id": "EXACT_OWNER_ID", "noteId": "EXACT_NOTE_ID" }
- update: { "op": "update", "entity": "encounter-board|encounter-phase|encounter-tile|encounter-tracker|encounter-combat-state", "encounterId": "EXACT_ENCOUNTER_ID_OR_OMIT_FOR_CURRENT", "encounterClientId": "if_created_in_same_action", "patch": { ...fields... } }
- moveScope: { "op": "moveScope", "entity": "npc|location", "id": "EXACT_ENTITY_ID", "from": "campaign|session", "to": "session|campaign" }

RULES FOR OPERATIONS:
- To fill or populate an EXISTING session, keep that session. Add content using create scene, create encounter and appendNote on session. Never put scenes, notes or encounters into update session (only name and result_text are supported).
- If currentSession.data.scenes or encounters is empty, create new entries for requested content. Never update a missing scene or encounter. A session ID identifies only the session. For a new linked scene create the encounter and use its clientId as data.encounterClientId on the new scene in the same plan.
- Describe proposals in the reply. The server reports whether they were applied. If the target is unclear, ask for clarification with actions: [].
1. NEVER invent existing IDs. Always use the exact "id" (or "slug"/"name" if id absent) found in WORKSPACE CONTEXT or mentionedEntities.
2. When a current session is active, always specify "scope": "campaign" or "scope": "session" on npc/location operations. Scenes ALWAYS use "scope": "session" (never "scope": "campaign") and "data": { "texts": { "summary": "...", "goal": "...", "stakes": "...", "location": "..." } } with non-empty fields in ${langLabel}.
3. For NEW sessions (whenever the DM asks to create/plan a new session, adventure session, or @session): ALWAYS emit { "op": "create", "entity": "session", "clientId": "session-1", "data": { "name": "..." } } (omit "scope") as the FIRST operation in "operations[]" (NEVER append into an existing session!), and in the SAME action's "operations[]" populate it immediately after with any requested session notes ({ "op": "appendNote", "entity": "session", "note": { "title": "...", "text": "..." } }), session NPCs ({ "op": "create", "entity": "npc", "scope": "session", "data": { "firstName": "...", ... } }), session locations ({ "op": "create", "entity": "location", "scope": "session", "data": { "name": "...", ... } }), player characters ({ "op": "create", "entity": "character", "scope": "campaign", "data": { "firstName": "...", ... } }), custom monsters ("entity": "monster"), encounters ("scope": "session" with "clientId"), and linked scenes ("scope": "session" with "texts" and "encounterClientId").
4. For NEW encounters: every "create" "encounter" operation MUST use "scope": "session", MUST define a unique "clientId" (e.g. "encounter-1"), MUST omit final "id" and all participant "instanceId" fields (server assigned), MUST list each creature instance as its own item in "monsters": [{ "monsterName": "Official English Name or Custom Monster Name", "source": "XMM|MM|CUSTOM", "name": "Optional label" }] (include "bestiaryId" for CUSTOM monsters from customBestiary.monsterRefs when known; do NOT use count/quantity), and MUST be paired inside the SAME action's "operations" array with either:
   - { "op": "update", "entity": "scene", "scope": "session", "id": "EXACT_EXISTING_SCENE_ID", "patch": { "encounterClientId": "encounter-1" } } (only if the existing scene does not already have an "encounterId"), OR
   - { "op": "create", "entity": "scene", "scope": "session", "clientId": "scene-1", "data": { "texts": { "summary": "...", "goal": "...", "stakes": "...", "location": "..." }, "encounterClientId": "encounter-1" } }.
   Optionally include a tactical combat-mechanics note on that scene via appendNote ("targetClientId": "scene-1" or existing scene "id") in the same action card.
5. For EXISTING ENCOUNTER UPDATES — choose the right operation(s) for what the DM asked:
   a) Editing or translating ONE OR ALL existing creature cards in the encounter (translating traits/actions/descriptions/senses/names, buffing/nerfing stats, changing HP/AC/speed/resistances/immunities/vulnerabilities/conditionImmune/spellcasting/abilities):
      - ALWAYS emit one { "op": "update", "entity": "encounter-creature", "id": "EXACT_INSTANCE_ID", "patch": { ...changed stat-block fields only... } } per creature (omit "scope"). For translating or editing multiple creatures, emit multiple "encounter-creature" operations in the same action's "operations[]" array — NEVER use entity "encounter" with full stat blocks inside "patch.monsters" for stat edits or translations!
      - CRITICAL: "id" MUST be the creature's exact "instanceId" from currentEncounter.monsters (NOT its base "id"!).
      - Editable fields: name, size, type, alignment, ac, hp, speed, str, dex, con, int, wis, cha, cr, save, skill, senses, languages, resist, immune, vulnerable, conditionImmune, spellcasting, trait, action, bonus, reaction, legendary.
      - Creature edits are encounter-local: NEVER use entity "monster" to edit an encounter creature, NEVER modify player-character participants (participantType === "character"), NEVER put stat-block fields (trait, action, ac, hp, senses, etc.) inside entity "encounter" patch.monsters, and NEVER return unchanged fields in "patch". For a rename, send only "name". If bestiaryMissing is true, do not propose stat changes for that participant. For array fields (trait, action, bonus, reaction, legendary, etc.), return the complete updated array.
   b) Changing encounter title or creature composition (adding/removing creatures, swapping a creature for another monster, renaming the encounter):
      - Use { "op": "update", "entity": "encounter", "scope": "session", "id": "EXACT_ENCOUNTER_ID", "patch": { "name": "...", "monsters": [...] } }.
      - For every existing creature that stays unchanged in the encounter, preserve its exact "instanceId" ({ "instanceId": "inst-...", "monsterName": "Original Bestiary Name", "source": "XMM|MM|CUSTOM", "name": "Current display name" }) so its ID, HP, and local stat-block edits are preserved; omit "instanceId" for newly added creatures AND whenever replacing a creature with another monster or refreshing its stat block from the Bestiary (supplying "source", and "bestiaryId" for CUSTOM when known).
   c) Combined requests (e.g., add a new enemy AND buff/translate an existing creature):
      - Put the entity "encounter" update first (preserving existing "instanceId" values), followed by entity "encounter-creature" updates in the same action's "operations" array.
   d) Encounter DM board & live combat state (always prefer keeping/placing the "tracker" participants tile in column 0: x: 0, y: 0, w: 1, h: rows; only edit existing dmBoard when asked, or proactively propose phases/tactical notes/trackers for complex/boss fights):
      - "encounter-board": patch { cols? (1-12), rows? (1-6), groupInitiative?, dc?, useAverageDc?, round?, activePhaseId?, locked?, viewMode? ("grid"|"single"), sidebar? }.
      - "encounter-phase": patch { action: "add"|"update"|"delete", phaseId?, name?, description?, start? (>=1), every? (>=0), position? (>=1), disabled? }. Never modify/delete system phase IDs "p1", "dm", "p2".
      - "encounter-tile": patch { action: "add"|"update"|"remove", tileId?, kind? (tracker|live|notes|bestiary|spells|conditions|diseases|skills|senses|variantrules|npc|characters|locations|image), x?, y?, w?, h?, title?, text?, monsterName?, source?, bestiaryId?, referenceName?, entityId?, entityClientId?, entityName?, entityScope?, participantId?, imageUrl? }. Server hydrates reference tiles automatically.
      - "encounter-tracker": patch { action: "add"|"update"|"adjust"|"remove", participantId?, participantName?, trackerName, newName?, max?, left?, delta?, reset? (Manual|Phase|Round|Recharge|DM), phaseId?, threshold? (1-6) }.
      - "encounter-combat-state": patch { round?, currentTurnId?, activePhaseId?, advancePhase?, participants?: [{ participantId, currentHp?, hpDelta?, initiative?, clearInitiative?, conditions?, addConditions?, removeConditions?, acOverride?, clearAcOverride? }] }. Works for both monsters and PCs.
6. Omit "scope" for "session", "monster" (custom bestiary), and "encounter-creature" operations.
7. For "monster" creation, populate full 5eTools JSON inside "data" (name, source: "CUSTOM", size: ["M"], type, alignment, ac: [{ "ac": 13, "from": ["natural armor"] }], hp: { "average": 45, "formula": "6d8 + 18" }, speed: { "walk": 30 }, str, dex, con, int, wis, cha, save, skill, senses, languages, cr, trait, action, bonus, reaction, legendary, spellcasting). If creating a new custom creature based on an official or referenced creature in "mentionedEntities", emit { "op": "create", "entity": "monster", "data": { ...adapted full 5eTools JSON with "source": "CUSTOM"... } } without modifying the original official creature. For updating an existing custom monster in the global Bestiary, use { "op": "update", "entity": "monster", "id": "EXACT_MONSTER_ID", "patch": { ...changedFieldsOnly... } } — never duplicate unchanged fields.
8. Do not split dependent operations across separate cards (e.g. creating a session and its NPCs/locations/scenes/encounters, creating an encounter and linking a scene with "encounterClientId", updating an encounter and editing its creatures, or creating an NPC and appending/moving it via "targetClientId") — keep all dependent ops inside one action card.`,
					workspaceViewType === "encounter"
						? `ENCOUNTER VIEW REMINDER: Stat-block edits or translations for existing creatures in currentEncounter.monsters MUST use { "op": "update", "entity": "encounter-creature", "id": "<exact instanceId>", "patch": { ...changed fields only... } } (one op per creature). Use { "op": "update", "entity": "encounter" } only when adding/removing creatures or renaming the encounter (keeping exact "instanceId" on remaining creatures).`
						: "",
				]
					.filter(Boolean)
					.join("\n\n"),
	];

	if (commandHints.length > 0) {
		parts.push(`ACTIVE SLASH/AT COMMANDS:\n${commandHints.join("\n")}`);
	}

	return parts.filter(Boolean).join("\n\n");
}

function summarizeActionCardForPrompt(card: AnyRecord): string {
	return `${card.title} (${card.status})${card.targetEntity ? ` -> ${card.targetEntity}` : ""}`;
}

function formatRecentMessage(msg: AnyRecord): string {
	const roleLabel = msg.role === "assistant" ? "ASSISTANT" : "USER";
	const lines = [`${roleLabel}: ${String(msg.content || "").trim()}`];
	if (Array.isArray(msg.actionCards) && msg.actionCards.length > 0) {
		const cards = (msg.actionCards as AnyRecord[])
			.map(summarizeActionCardForPrompt)
			.join("; ");
		lines.push(`  (System note — UI action cards: ${cards})`);
	}
	return lines.join("\n");
}

export function buildChatTurnPrompt({
	summary = "",
	summarizedMessageCount = 0,
	recentMessages = [],
	contextPayload = {},
	userMessage = "",
	diceRolls = [],
	needsTitle = false,
	attachments = [],
}: {
	summary?: string;
	summarizedMessageCount?: number;
	recentMessages?: AnyRecord[];
	contextPayload?: AnyRecord;
	userMessage?: unknown;
	diceRolls?: Array<{
		expression: string;
		rolls: number[];
		modifier?: number;
		total: number;
	}>;
	needsTitle?: boolean;
	attachments?: Array<{ mimeType?: unknown; sizeBytes?: unknown }>;
}) {
	const sections = [
		`WORKSPACE CONTEXT:\n${JSON.stringify(contextPayload, null, 2)}`,
	];

	if (summary) {
		sections.push(`CONVERSATION SUMMARY SO FAR:\n${summary}`);
	}

	const startIdx =
		Number.isFinite(Number(summarizedMessageCount)) &&
		Number(summarizedMessageCount) > 0
			? Math.min(recentMessages.length, Number(summarizedMessageCount))
			: 0;
	const sliced = recentMessages.slice(startIdx).slice(-MAX_RECENT_CHAT_MESSAGES);
	if (sliced.length > 0) {
		sections.push(
			`RECENT CONVERSATION:\n${sliced.map(formatRecentMessage).join("\n\n")}`,
		);
	}

	if (Array.isArray(diceRolls) && diceRolls.length > 0) {
		const diceText = diceRolls
			.map(
				(r) =>
					`${r.expression}: rolls=[${r.rolls.join(", ")}]${r.modifier ? ` modifier=${r.modifier >= 0 ? `+${r.modifier}` : r.modifier}` : ""} => TOTAL=${r.total}`,
			)
			.join("\n");
		sections.push(
			`SERVER DICE ROLL RESULTS (already rolled fairly — report these exact numbers):\n${diceText}`,
		);
	}

	sections.push(`CURRENT USER MESSAGE:\n${userMessage}`);

	if (needsTitle) {
		sections.push(
			'TITLE REQUIREMENT: Because this is the first message in this chat, provide a concise 3-6 word "chatTitle" in the JSON output.',
		);
	}

	const userPrompt = sections.join("\n\n---\n\n");
	const attachmentTokens = (Array.isArray(attachments) ? attachments : []).reduce(
		(acc, att) => {
			const isImg = String(att?.mimeType || "").startsWith("image/");
			return (
				acc +
				(isImg
					? 260
					: Math.min(4000, Math.ceil((Number(att?.sizeBytes) || 1024) / 4)))
			);
		},
		0,
	);

	return {
		userPrompt,
		tokenEstimate: estimateTokensFromText(userPrompt) + attachmentTokens,
	};
}

function buildFallbackDigest(
	previousSummary: unknown,
	messagesToCompact: AnyRecord[],
): string {
	const lines = previousSummary ? [String(previousSummary)] : [];
	for (const msg of messagesToCompact.slice(-6)) {
		const snippet = String(msg.content || "")
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, 140);
		if (snippet) {
			lines.push(`${msg.role === "assistant" ? "AI" : "DM"}: ${snippet}`);
		}
	}
	return lines.join("\n").slice(-2000);
}

export function estimateChatHistoryTokens(chat: AnyRecord | null | undefined): number {
	if (!chat || typeof chat !== "object") return 0;
	const historyParts: string[] = [];
	if (chat.summary) {
		historyParts.push(`CONVERSATION SUMMARY SO FAR:\n${chat.summary}`);
	}
	const allMessages = Array.isArray(chat.messages)
		? (chat.messages as AnyRecord[])
		: [];
	const currentSummarized = Math.max(
		0,
		Number(chat.summarizedMessageCount) || 0,
	);
	const startIdx = Math.min(allMessages.length, currentSummarized);
	const sliced = allMessages.slice(startIdx).slice(-MAX_RECENT_CHAT_MESSAGES);
	if (sliced.length > 0) {
		historyParts.push(
			`RECENT CONVERSATION:\n${sliced.map(formatRecentMessage).join("\n\n")}`,
		);
	}
	return historyParts.length > 0
		? estimateTokensFromText(historyParts.join("\n\n---\n\n"))
		: 0;
}

export async function compactChatHistoryIfNeeded(
	{
		geminiGateway,
	}: {
		geminiGateway?: {
			generateText?: (input: {
				modelName: string;
				signal?: AbortSignal;
				contextLength?: number;
				systemInstruction?: string;
				useJsonResponse?: boolean;
				userPrompt: string;
			}) => Promise<string>;
		} | null;
	},
	{
		chat,
		signal,
		modelName,
		contextLength,
		responseLanguage = "uk",
		force = false,
		keepRecent = SUMMARY_KEEP_RECENT,
	}: {
		chat?: AnyRecord | null;
		signal?: AbortSignal | null;
		modelName?: string;
		contextLength?: number;
		responseLanguage?: unknown;
		force?: boolean;
		keepRecent?: number;
	},
) {
	const messages = Array.isArray(chat?.messages)
		? (chat.messages as AnyRecord[])
		: [];
	const currentSummarized = Math.max(
		0,
		Number(chat?.summarizedMessageCount) || 0,
	);
	const unsummarizedCount = messages.length - currentSummarized;
	const effectiveKeepRecent = Math.max(0, Number(keepRecent) || 0);

	if (
		!force &&
		(unsummarizedCount < SUMMARY_TRIGGER_UNSUMMARIZED ||
			messages.length <= effectiveKeepRecent)
	) {
		return {
			summary: String(chat?.summary || ""),
			summarizedMessageCount: currentSummarized,
			compacted: false,
			compactedCount: 0,
		};
	}

	const nextSummarizedCount = messages.length - effectiveKeepRecent;
	if (nextSummarizedCount <= currentSummarized) {
		return {
			summary: String(chat?.summary || ""),
			summarizedMessageCount: currentSummarized,
			compacted: false,
			compactedCount: 0,
		};
	}

	const sliceToCompact = messages.slice(currentSummarized, nextSummarizedCount);
	const compactedCount = sliceToCompact.length;
	const targetLang = String(responseLanguage).toLowerCase().startsWith("en")
		? "English"
		: "Ukrainian";

	if (!modelName || typeof geminiGateway?.generateText !== "function") {
		return {
			summary: buildFallbackDigest(chat?.summary, sliceToCompact),
			summarizedMessageCount: nextSummarizedCount,
			compacted: true,
			compactedCount,
		};
	}

	try {
		signal?.throwIfAborted();
		const summaryText = await geminiGateway.generateText({
			...(signal ? { signal } : {}),
			...(contextLength ? { contextLength } : {}),
			modelName,
			systemInstruction: `Summarize this D&D campaign assistant conversation concisely in ${targetLang}. Preserve key narrative decisions, created/modified entities, exact IDs/names, and active quest/scene facts.`,
			useJsonResponse: false,
			userPrompt: [
				chat?.summary ? `Previous summary:\n${chat.summary}` : "",
				`New turns to fold in:\n${sliceToCompact.map(formatRecentMessage).join("\n")}`,
			]
				.filter(Boolean)
				.join("\n\n"),
		});
		const cleaned = String(summaryText || "").trim();
		return {
			summary: cleaned || buildFallbackDigest(chat?.summary, sliceToCompact),
			summarizedMessageCount: nextSummarizedCount,
			compacted: true,
			compactedCount,
		};
	} catch {
		signal?.throwIfAborted();
		return {
			summary: buildFallbackDigest(chat?.summary, sliceToCompact),
			summarizedMessageCount: nextSummarizedCount,
			compacted: true,
			compactedCount,
		};
	}
}

export async function buildChatContextPreview(
	{
		storage,
		filterSessionDataForAiContext,
	}: {
		storage: Pick<
			SqliteStorage,
			| "readCampaign"
			| "listEntities"
			| "readSession"
			| "listSessions"
			| "readCustomBestiary"
			| "getBestiaryIndex"
		>;
		filterSessionDataForAiContext: (data: AnyRecord) => AnyRecord;
	},
	{
		campaignSlug,
		workspaceContext = {},
		contextSettings = {},
		chat = null,
		responseLanguage = "uk",
		globalBasePrompt = "",
		campaignBasePrompt = "",
		maxTokens = 1000000,
	}: {
		campaignSlug: string;
		workspaceContext?: AnyRecord;
		contextSettings?: AnyRecord;
		chat?: AnyRecord | null;
		responseLanguage?: unknown;
		globalBasePrompt?: string;
		campaignBasePrompt?: string;
		maxTokens?: number;
	},
) {
	const isBestiaryScope = campaignSlug === "bestiary";
	const campaign = isBestiaryScope
		? null
		: await storage.readCampaign(campaignSlug).catch(() => null);
	const sessionFileName =
		!isBestiaryScope && workspaceContext.sessionFileName
			? String(workspaceContext.sessionFileName).trim()
			: "";
	const encounterId =
		!isBestiaryScope &&
		workspaceContext.encounterId !== undefined &&
		workspaceContext.encounterId !== null &&
		workspaceContext.encounterId !== ""
			? String(workspaceContext.encounterId)
			: "";
	const sceneId =
		!isBestiaryScope &&
		workspaceContext.sceneId !== undefined &&
		workspaceContext.sceneId !== null &&
		workspaceContext.sceneId !== ""
			? String(workspaceContext.sceneId)
			: "";

	const [
		characters,
		npcs,
		locations,
		session,
		allSessions,
		customBestiaryRaw,
	] = await Promise.all([
		isBestiaryScope
			? Promise.resolve([])
			: storage.listEntities(campaignSlug, "characters").catch(() => []),
		isBestiaryScope
			? Promise.resolve([])
			: storage.listEntities(campaignSlug, "npc").catch(() => []),
		isBestiaryScope
			? Promise.resolve([])
			: storage.listEntities(campaignSlug, "locations").catch(() => []),
		sessionFileName
			? storage.readSession(campaignSlug, sessionFileName).catch(() => null)
			: Promise.resolve(null),
		isBestiaryScope
			? Promise.resolve([])
			: storage.listSessions(campaignSlug).catch(() => []),
		storage.readCustomBestiary().catch(() => ({ monster: [] })),
	]);

	const visibleCharacters = characters
		.filter((c) => !c?._aiIgnored)
		.map(stripIgnoredNotesFromEntity);
	const visibleNpcs = npcs
		.filter((n) => !n?._aiIgnored)
		.map(stripIgnoredNotesFromEntity);
	const visibleLocations = locations
		.filter((l) => !l?._aiIgnored)
		.map(stripIgnoredNotesFromEntity);
	const customMonsters = Array.isArray(customBestiaryRaw?.monster)
		? (customBestiaryRaw.monster as AnyRecord[])
		: [];
	const currentSessionData = (await hydrateEncounterContext(
		session?.data as AnyRecord | undefined,
		() => storage.getBestiaryIndex(),
	)) as AnyRecord | undefined;
	const filteredSessionData = currentSessionData
		? filterSessionDataForAiContext(currentSessionData)
		: null;
	const scenes = Array.isArray(filteredSessionData?.scenes)
		? (filteredSessionData.scenes as AnyRecord[])
		: [];
	const encounters = Array.isArray(filteredSessionData?.encounters)
		? (filteredSessionData.encounters as AnyRecord[])
		: [];
	const currentScene = sceneId
		? scenes.find((s) => String(s?.id ?? "") === sceneId) || null
		: null;
	const currentEncounter = encounterId
		? encounters.find((e) => String(e?.id ?? "") === encounterId) || null
		: null;

	const viewType = isBestiaryScope
		? "bestiary"
		: encounterId
			? "encounter"
			: workspaceContext.viewType || (session ? "session" : "campaign");

	const otherMeta = (Array.isArray(allSessions) ? allSessions : [])
		.filter((s) => s?.fileName && s.fileName !== sessionFileName)
		.slice()
		.reverse()
		.slice(0, 20);
	const isUk = isUkrainianLanguage(responseLanguage);
	const loadedOtherSessions = await Promise.all(
		otherMeta.map(async (meta) => {
			const fileName = String(meta.fileName || "");
			const loaded = await storage
				.readSession(campaignSlug, fileName)
				.catch(() => null);
			if (!loaded) return null;
			const clean = filterSessionDataForAiContext(
				(loaded.data as AnyRecord) || {},
			);
			const cleanScenes = (Array.isArray(clean.scenes)
				? clean.scenes
				: []) as AnyRecord[];
			const sceneTitles = cleanScenes
				.map((sc) => sc.name || sc.title || "")
				.filter(Boolean);
			const summaryObj = {
				fileName,
				name: loaded.name,
				notes: clean.notes,
				sceneTitles,
			};
			const sceneCountMeta =
				sceneTitles.length > 0
					? isUk
						? `${sceneTitles.length} сцен`
						: `${sceneTitles.length} ${sceneTitles.length === 1 ? "scene" : "scenes"}`
					: "";
			return {
				id: fileName,
				name: String(loaded.name || meta.name || fileName),
				meta: sceneCountMeta,
				tokenEstimate: estimateTokensFromText(JSON.stringify(summaryObj)),
			};
		}),
	);

	type CatalogItem = {
		id: string;
		name: string;
		meta: string;
		tokenEstimate: number;
	};
	const catalog: {
		campaignNotes: CatalogItem[];
		characters: CatalogItem[];
		npcs: CatalogItem[];
		locations: CatalogItem[];
		scenes: CatalogItem[];
		sessions: CatalogItem[];
		bestiary: CatalogItem[];
	} = {
		campaignNotes: visibleCampaignNotes(campaign?.notes).map(({ id, note }, index) => ({
			id,
			name: plainNoteText(note.title) || plainNoteText(note.text, 80)
				|| (isUk ? "Нотатка " : "Note ") + (index + 1),
			meta: "",
			tokenEstimate: estimateTokensFromText(JSON.stringify(note)),
		})),
		characters: visibleCharacters.map((c) => {
			const levelText = c?.level
				? isUk
					? `Рів. ${c.level}`
					: `Lv. ${c.level}`
				: "";
			return {
				id: getEntitySelectionKey(c),
				name: resolveEntityDisplayName(c) || getEntitySelectionKey(c),
				meta: [c?.class || c?.role, levelText].filter(Boolean).join(" · "),
				tokenEstimate: estimateTokensFromText(JSON.stringify(c)),
			};
		}),
		npcs: visibleNpcs.map((n) => ({
			id: getEntitySelectionKey(n),
			name: resolveEntityDisplayName(n) || getEntitySelectionKey(n),
			meta: [n?.role || n?.class, n?.race].filter(Boolean).join(" · "),
			tokenEstimate: estimateTokensFromText(JSON.stringify(n)),
		})),
		locations: visibleLocations.map((l) => ({
			id: getEntitySelectionKey(l),
			name: resolveEntityDisplayName(l) || getEntitySelectionKey(l),
			meta: String(l?.type || l?.region || "").trim(),
			tokenEstimate: estimateTokensFromText(JSON.stringify(l)),
		})),
		scenes: scenes.map((sc) => {
			const noteCount = Array.isArray(sc?.notes) ? sc.notes.length : 0;
			const noteMeta =
				noteCount > 0
					? isUk
						? `${noteCount} нот.`
						: `${noteCount} ${noteCount === 1 ? "note" : "notes"}`
					: "";
			return {
				id: getSceneSelectionKey(sc),
				name: String(sc?.name || sc?.title || getSceneSelectionKey(sc)),
				meta: noteMeta,
				tokenEstimate: estimateTokensFromText(JSON.stringify(sc)),
			};
		}),
		sessions: loadedOtherSessions.filter(
			(item): item is CatalogItem => Boolean(item),
		),
		bestiary: customMonsters.map((m) => {
			const crValue = m?.cr as { cr?: unknown } | unknown;
			const crText =
				typeof crValue === "object" && crValue !== null
					? (crValue as { cr?: unknown }).cr
					: crValue;
			return {
				id: getMonsterSelectionKey(m),
				name: String(m?.name || getMonsterSelectionKey(m)),
				meta:
					crText !== undefined && crText !== null && crText !== ""
						? `CR ${crText}`
						: "CUSTOM",
				tokenEstimate: estimateTokensFromText(
					JSON.stringify(compactMonsterForContext(m)),
				),
			};
		}),
	};

	const baseWorkspacePayload = {
		workspace: {
			viewType,
			campaignSlug,
			campaignName: isBestiaryScope
				? isUk
					? "Бестіарій"
					: "Bestiary"
				: campaign?.name || campaignSlug,
			...(sessionFileName
				? { sessionFileName, sessionName: session?.name || sessionFileName }
				: {}),
			...(currentEncounter
				? { encounterId, encounterName: currentEncounter.name || "" }
				: encounterId
					? { encounterId }
					: {}),
			...(currentScene
				? { sceneId, sceneTitle: currentScene.name || currentScene.title || "" }
				: sceneId
					? { sceneId }
					: {}),
		},
		...(isBestiaryScope
			? {}
			: {
					campaign: {
						name: campaign?.name || campaignSlug,
						description: campaign?.description || "",
						notes: [],
					},
				}),
	};
	const campaignBaseTokens = estimateTokensFromText(
		`WORKSPACE CONTEXT:\n${JSON.stringify(baseWorkspacePayload, null, 2)}`,
	);

	const currentSessionBaseTokens = filteredSessionData
		? estimateTokensFromText(
				JSON.stringify({
					fileName: sessionFileName,
					name: session?.name,
					data: { ...filteredSessionData, scenes: [] },
				}),
			)
		: 0;

	const chatMessages = Array.isArray(chat?.messages)
		? (chat.messages as AnyRecord[])
		: [];
	const needsTitle =
		!chat?.isAutoTitled &&
		chatMessages.filter((msg) => msg.role === "user").length === 0;
	const systemInstruction = buildChatSystemInstruction({
		responseLanguage,
		responseTone: (contextSettings.responseTone as string) || "narrative",
		rulesEdition: (contextSettings.rulesEdition as string) || "5.5e",
		commands: [],
		workspaceViewType: viewType,
		needsTitle,
		globalBasePrompt,
		campaignBasePrompt,
		simplifiedNotes: Boolean(campaign?.simplifiedNotes),
	});
	const systemTokens = estimateTokensFromText(systemInstruction);

	const historyTokens = estimateChatHistoryTokens(chat);

	const sumSelected = (
		items: CatalogItem[],
		enabled: boolean,
		selectedIds: unknown,
		limitDefault: number | null = null,
	): number => {
		if (!enabled || items.length === 0) return 0;
		if (Array.isArray(selectedIds)) {
			const set = new Set(
				selectedIds.map((id) => String(id ?? "").trim()).filter(Boolean),
			);
			return items.reduce(
				(acc, item) => (set.has(item.id) ? acc + item.tokenEstimate : acc),
				0,
			);
		}
		const list = limitDefault ? items.slice(0, limitDefault) : items;
		return list.reduce((acc, item) => acc + item.tokenEstimate, 0);
	};

	const includeCharacters =
		contextSettings.includeCampaignCharacters !== undefined
			? contextSettings.includeCampaignCharacters !== false
			: contextSettings.includeCampaignNpc !== false ||
				viewType === "encounter";

	const contextTokens =
		campaignBaseTokens +
		sumSelected(catalog.campaignNotes, contextSettings.includeCampaignNotes !== false, contextSettings.selectedCampaignNoteIds) +
		(filteredSessionData && contextSettings.includeCurrentScene !== false
			? currentSessionBaseTokens +
				sumSelected(catalog.scenes, true, contextSettings.selectedSceneIds)
			: 0) +
		sumSelected(
			catalog.characters,
			includeCharacters,
			contextSettings.selectedCharacterIds,
		) +
		sumSelected(
			catalog.npcs,
			contextSettings.includeCampaignNpc !== false,
			contextSettings.selectedNpcIds,
		) +
		sumSelected(
			catalog.locations,
			contextSettings.includeCampaignLocations !== false,
			contextSettings.selectedLocationIds,
		) +
		sumSelected(
			catalog.sessions,
			Boolean(contextSettings.includeRecentSessionHistory),
			contextSettings.selectedSessionFileNames,
			3,
		) +
		sumSelected(
			catalog.bestiary,
			Boolean(contextSettings.includeBestiary || isBestiaryScope),
			contextSettings.selectedBestiaryIds,
			25,
		);

	return {
		systemTokens,
		campaignBaseTokens,
		currentSessionBaseTokens,
		historyTokens,
		hasActiveSession: Boolean(session && filteredSessionData),
		activeSessionName: String(session?.name || sessionFileName || ""),
		defaultRecentSessionCount: 3,
		maxTokens,
		catalog,
		totals: {
			systemTokens,
			contextTokens,
			historyTokens,
			totalTokens: systemTokens + contextTokens + historyTokens,
		},
	};
}

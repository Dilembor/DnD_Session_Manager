import { encounterPlayers } from "./modules/session/application/encounterPlayers.ts";
import { MissingBestiaryCreature } from "./modules/ai/domain/missingBestiaryCreature.ts";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import storage from "./storage.ts";
import { createSessionCommands } from "./modules/session/application/sessionCommands.ts";
import {
	normalizeRandomTableItems,
	normalizeRandomTableName,
	type RandomTableRecord,
	type StoredRandomTable,
} from "./storage/randomTables.ts";
import { createSqliteSessionRepository } from "./modules/session/infrastructure/sqliteSessionRepository.ts";
import { createReferenceCommands } from "./modules/reference/application/referenceCommands.ts";
import { createReferenceRepository } from "./modules/reference/infrastructure/referenceRepository.ts";
import {
	activate as activateBoardPhase,
	BoardValidationError,
	configureBoard,
	mutateTile,
	mutateTracker,
	normalizeBoardState,
	species as getBoardMonsterSpecies,
	upsertPhase,
	type Board,
	type BoardSettingsPatch,
	type PhaseMutationInput,
	type ResourceReset,
	type TileKind,
	type TileMutationInput,
	type TrackerMutationInput,
} from "../shared/encounterBoard.ts";
import { normalizeCustomMonster } from "./aiCustomMonsterService.ts";
import {
	coerceAiText as asText,
	sanitizeAiName as sanitizeEntityName,
} from "./ai/textUtils.ts";
import {
	getCharacterDisplayName,
	getLocationDisplayName,
} from "./ai/entityDisplayUtils.ts";

const require = createRequire(import.meta.url);
const {
	compactBestiaryParticipant,
	createBestiaryRef,
	hydrateBestiaryParticipant,
	localizeBestiaryParticipant,
	mergeEncounterStatPatch,
	resolveBestiaryRefs,
	setLinkedParticipantName,
} = require("../shared/encounterBestiary.mjs") as {
	compactBestiaryParticipant: (participant: AnyRecord) => AnyRecord;
	createBestiaryRef: (monster: AnyRecord) => AnyRecord;
	hydrateBestiaryParticipant: (
		participant: AnyRecord,
		source: AnyRecord,
	) => AnyRecord;
	localizeBestiaryParticipant: (participant: AnyRecord) => AnyRecord;
	mergeEncounterStatPatch: (
		base: AnyRecord,
		patch: AnyRecord,
		normalized: AnyRecord,
	) => AnyRecord;
	resolveBestiaryRefs: (
		participants: AnyRecord[],
		index: Map<string, AnyRecord>,
	) => AnyRecord[];
	setLinkedParticipantName: (participant: AnyRecord, name: unknown) => AnyRecord;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRecord = Record<string, any>;

function makeId(): string {
	return storage.createId();
}

function invalidAiPlan(message: string): Error & { status: number; code: string } {
	return Object.assign(new Error(message), { status: 422, code: "AI_PLAN_INVALID" });
}

const TYPED_BESTIARY_SOURCE = Symbol("typed Bestiary source");
const RESOLVED_NOTE_SCOPE = Symbol("resolved note scope");
const typedSessionRepository = createSqliteSessionRepository(storage);
const typedSessionCommands = createSessionCommands(typedSessionRepository);

function hasOwn(value: unknown, key: string): boolean {
	return Boolean(
		value &&
		typeof value === "object" &&
		Object.prototype.hasOwnProperty.call(value, key),
	);
}

function firstOwnedValue(value: unknown, keys: readonly string[]): unknown {
	for (const key of keys) {
		if (hasOwn(value, key)) return (value as AnyRecord)[key];
	}
	return undefined;
}

function asNormalizationRecord(value: unknown): AnyRecord {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as AnyRecord)
		: {};
}

function getExplicitNameParts(raw: AnyRecord): {
	firstName: string;
	lastName: string;
} {
	return {
		firstName: sanitizeEntityName(raw.firstName || raw.first_name),
		lastName: sanitizeEntityName(raw.lastName || raw.last_name),
	};
}

function hasExplicitNamePart(parts: {
	firstName: string;
	lastName: string;
}): boolean {
	return Boolean(parts.firstName || parts.lastName);
}

function getFullNameParts(raw: AnyRecord): string[] {
	const fullName = sanitizeEntityName(raw.name || raw.fullName || raw.title);
	return fullName ? fullName.split(/\s+/).filter(Boolean) : [];
}

function projectFullNameParts(parts: string[]): {
	firstName: string;
	lastName: string;
} {
	return {
		firstName: parts[0] || "",
		lastName: parts.slice(1).join(" "),
	};
}

function parseNameParts(raw: unknown = {}): {
	firstName: string;
	lastName: string;
} {
	const source = asNormalizationRecord(raw);
	const explicit = getExplicitNameParts(source);
	return hasExplicitNamePart(explicit)
		? explicit
		: projectFullNameParts(getFullNameParts(source));
}

function isEmptyLevelString(value: unknown): boolean {
	return typeof value === "string" && value.trim() === "";
}

function parseLevelNumber(value: unknown): number {
	return Number.parseInt(String(value ?? "1"), 10);
}

function clampLevel(parsed: number): number {
	return Number.isFinite(parsed) ? Math.min(20, Math.max(1, parsed)) : 1;
}

function normalizeLevel(rawLevel: unknown): string | number {
	return isEmptyLevelString(rawLevel) ? "" : clampLevel(parseLevelNumber(rawLevel));
}

function buildStringNote(note: string): AnyRecord {
	return {
		id: makeId(),
		title: "",
		text: note.trim(),
		collapsed: false,
	};
}

function isNoteRecord(note: unknown): note is AnyRecord {
	return Boolean(note && typeof note === "object" && !Array.isArray(note));
}

function getNormalizedNoteTitle(note: AnyRecord, simplifiedNotes: boolean): string {
	return simplifiedNotes ? "" : asText(note.title || note.name);
}

function getNormalizedNoteText(note: AnyRecord): string {
	return String(note.text ?? note.description ?? note.content ?? "");
}

function normalizeNoteImages(images: unknown): string[] {
	if (!Array.isArray(images)) return [];
	return images.map((url) => asText(url)).filter(Boolean);
}

function buildObjectNote(note: AnyRecord, simplifiedNotes: boolean): AnyRecord {
	const images = normalizeNoteImages(note.images);
	const next: AnyRecord = {
		id: note.id || makeId(),
		title: getNormalizedNoteTitle(note, simplifiedNotes),
		text: getNormalizedNoteText(note),
		collapsed: Boolean(note.collapsed),
	};
	if (images.length > 0) next.images = images;
	return next;
}

function normalizeNote(
	note: unknown,
	options: { simplifiedNotes?: boolean } = {},
): AnyRecord | null {
	if (typeof note === "string") return buildStringNote(note);
	if (!isNoteRecord(note)) return null;
	return buildObjectNote(note, Boolean(options?.simplifiedNotes));
}

function normalizeNotes(
	notes: unknown,
	{
		keepAtLeastOne = false,
		simplifiedNotes = false,
	}: { keepAtLeastOne?: boolean; simplifiedNotes?: boolean } = {},
): AnyRecord[] {
	const list = Array.isArray(notes) ? notes : [];
	const normalized = list
		.map((note) => normalizeNote(note, { simplifiedNotes }))
		.filter(
			(note): note is AnyRecord =>
				Boolean(
					note &&
						(String(note.title || "").trim() ||
							String(note.text || "").trim() ||
							normalizeNoteImages(note.images).length > 0),
				),
		);
	if (keepAtLeastOne && normalized.length === 0) {
		normalized.push({ id: makeId(), title: "", text: "", collapsed: false });
	}
	return normalized;
}

function noteSignature(note: unknown = {}): string {
	if (typeof note === "string") {
		return JSON.stringify({ title: "", text: note });
	}
	const rec = (note || {}) as AnyRecord;
	return JSON.stringify({
		title: asText(rec.title),
		text: asText(rec.text),
	});
}

function isAiIgnored(value: AnyRecord = {}): boolean {
	return Boolean(value?._aiIgnored);
}

function normalizeNotesPreservingExisting(
	notes: unknown,
	existingNotes: AnyRecord[] = [],
	{
		keepAtLeastOne = false,
		simplifiedNotes = false,
	}: { keepAtLeastOne?: boolean; simplifiedNotes?: boolean } = {},
): AnyRecord[] {
	const normalized = normalizeNotes(notes, { keepAtLeastOne, simplifiedNotes });
	const existingById = new Map<string, AnyRecord>(
		(existingNotes || [])
			.map((note): [string, AnyRecord] => [asText(note?.id), note])
			.filter(([id]) => Boolean(id)),
	);
	const existingByContent = new Map<string, AnyRecord>(
		(existingNotes || [])
			.map((note): [string, AnyRecord] => [noteSignature(note), note])
			.filter(([signature]) => signature !== noteSignature()),
	);

	return normalized.map((note) => {
		const existing =
			existingById.get(asText(note.id)) ||
			existingByContent.get(noteSignature(note));
		if (!existing) return note;
		const images = normalizeNoteImages(note.images);
		const existingImages = normalizeNoteImages(existing.images);
		const mergedImages = images.length > 0 ? images : existingImages;
		const next: AnyRecord = {
			...note,
			id: existing.id,
			collapsed: Boolean(existing.collapsed),
		};
		if (mergedImages.length > 0) next.images = mergedImages;
		return next;
	});
}

function asNoteCollection(value: unknown): AnyRecord[] {
	return Array.isArray(value) ? (value as AnyRecord[]) : [];
}

function getNoteId(note: AnyRecord | null | undefined): string {
	return asText(note?.id);
}

function collectIgnoredNoteEntries(
	notes: AnyRecord[],
): Array<{ note: AnyRecord; originalIndex: number }> {
	return notes.flatMap((note, originalIndex) =>
		isAiIgnored(note) ? [{ note, originalIndex }] : [],
	);
}

function getIgnoredNoteIds(
	entries: Array<{ note: AnyRecord; originalIndex: number }>,
): Set<string> {
	return new Set(entries.map(({ note }) => getNoteId(note)).filter(Boolean));
}

function removeIgnoredIdCollisions(
	notes: AnyRecord[],
	ignoredIds: Set<string>,
): AnyRecord[] {
	return asNoteCollection(notes).filter((note) => {
		const id = getNoteId(note);
		return !id || !ignoredIds.has(id);
	});
}

function indexNotesById(notes: AnyRecord[]): Map<string, number> {
	return new Map(
		notes
			.map((note, index): [string, number] => [getNoteId(note), index])
			.filter(([id]) => Boolean(id)),
	);
}

function findPreviousVisibleId(notes: AnyRecord[], originalIndex: number): string {
	for (let index = originalIndex - 1; index >= 0; index -= 1) {
		const note = notes[index];
		const id = getNoteId(note);
		if (!isAiIgnored(note) && id) return id;
	}
	return "";
}

function findNextVisibleId(notes: AnyRecord[], originalIndex: number): string {
	for (let index = originalIndex + 1; index < notes.length; index += 1) {
		const note = notes[index];
		const id = getNoteId(note);
		if (!isAiIgnored(note) && id) return id;
	}
	return "";
}

function getIgnoredNoteInsertionIndex(
	entry: { note: AnyRecord; originalIndex: number },
	existingNotes: AnyRecord[],
	visibleIndexById: Map<string, number>,
	visibleCount: number,
): number {
	const previousIndex = visibleIndexById.get(
		findPreviousVisibleId(existingNotes, entry.originalIndex),
	);
	if (previousIndex !== undefined) return previousIndex + 1;

	const nextIndex = visibleIndexById.get(
		findNextVisibleId(existingNotes, entry.originalIndex),
	);
	return nextIndex ?? Math.min(entry.originalIndex, visibleCount);
}

function planIgnoredNoteInsertions(
	entries: Array<{ note: AnyRecord; originalIndex: number }>,
	existingNotes: AnyRecord[],
	visibleNotes: AnyRecord[],
): AnyRecord[][] {
	const buckets: AnyRecord[][] = Array.from(
		{ length: visibleNotes.length + 1 },
		() => [],
	);
	const visibleIndexById = indexNotesById(visibleNotes);
	for (const entry of entries) {
		const index = getIgnoredNoteInsertionIndex(
			entry,
			existingNotes,
			visibleIndexById,
			visibleNotes.length,
		);
		buckets[index].push(entry.note);
	}
	return buckets;
}

function materializeNoteInsertions(
	visibleNotes: AnyRecord[],
	buckets: AnyRecord[][],
): AnyRecord[] {
	return visibleNotes
		.flatMap((note, index) => [...buckets[index], note])
		.concat(buckets[visibleNotes.length]);
}

function mergeAiIgnoredNotes(
	existingNotes: AnyRecord[] = [],
	visibleNotes: AnyRecord[] = [],
): AnyRecord[] {
	const existing = asNoteCollection(existingNotes);
	const ignoredEntries = collectIgnoredNoteEntries(existing);
	if (ignoredEntries.length === 0) return visibleNotes;

	const visible = removeIgnoredIdCollisions(
		visibleNotes,
		getIgnoredNoteIds(ignoredEntries),
	);
	const insertions = planIgnoredNoteInsertions(
		ignoredEntries,
		existing,
		visible,
	);
	return materializeNoteInsertions(visible, insertions);
}

const CHARACTER_NAME_KEYS = Object.freeze([
	"name",
	"fullName",
	"title",
	"firstName",
	"first_name",
	"lastName",
	"last_name",
]);

const CHARACTER_FIELD_ALIASES = Object.freeze({
	race: Object.freeze(["race", "species"]),
	class: Object.freeze(["class", "role"]),
	motivation: Object.freeze(["motivation", "goal"]),
	description: Object.freeze(["description", "bio", "backstory"]),
	trait: Object.freeze(["trait", "personality", "quirk"]),
});

function hasCharacterNameInput(raw: AnyRecord): boolean {
	return CHARACTER_NAME_KEYS.some((key) => hasOwn(raw, key));
}

function getExistingEntityNotes(existing: AnyRecord | null | undefined): AnyRecord[] {
	return Array.isArray(existing?.notes) ? (existing.notes as AnyRecord[]) : [];
}

function getEntityNotesSource(raw: AnyRecord, existingNotes: AnyRecord[]): unknown {
	return Array.isArray(raw.notes) ? raw.notes : existingNotes;
}

function normalizeEntityNotes(
	raw: AnyRecord,
	existing: AnyRecord,
	simplifiedNotes: boolean,
): AnyRecord[] {
	const existingNotes = getExistingEntityNotes(existing);
	const notes = normalizeNotesPreservingExisting(
		getEntityNotesSource(raw, existingNotes),
		existingNotes,
		{ keepAtLeastOne: true, simplifiedNotes },
	);
	return mergeAiIgnoredNotes(existingNotes, notes);
}

function getCharacterNamePart(
	hasNameInput: boolean,
	parsedValue: string,
	existingValue: unknown,
): string {
	return hasNameInput ? parsedValue : String(existingValue || "");
}

function getCharacterFieldValue(
	raw: AnyRecord,
	aliases: readonly string[],
	existingValue: unknown,
): string {
	const rawValue = firstOwnedValue(raw, aliases);
	return rawValue !== undefined ? asText(rawValue) : String(existingValue || "");
}

function getCharacterLevel(raw: AnyRecord, existing: AnyRecord): string | number {
	return normalizeLevel(hasOwn(raw, "level") ? raw.level : existing?.level);
}

function getEntityBooleanState(
	raw: AnyRecord,
	existing: AnyRecord,
	key: string,
): boolean {
	return Boolean(existing?.[key] ?? raw[key] ?? false);
}

function getEntityImageUrl(raw: AnyRecord, existing: AnyRecord): unknown {
	return existing?.imageUrl ?? raw.imageUrl ?? null;
}

function getExistingEntity(existing: AnyRecord | null | undefined): AnyRecord {
	return existing || {};
}

function getEntityId(existing: AnyRecord): string {
	return String(existing.id || makeId());
}

function normalizeCharacter(
	raw: AnyRecord,
	existing: AnyRecord | null = null,
	{ simplifiedNotes = false }: { simplifiedNotes?: boolean } = {},
): AnyRecord {
	const previous = getExistingEntity(existing);
	const nameParts = parseNameParts(raw);
	const hasNameInput = hasCharacterNameInput(raw);
	return {
		id: getEntityId(previous),
		firstName: getCharacterNamePart(
			hasNameInput,
			nameParts.firstName,
			previous.firstName,
		),
		lastName: getCharacterNamePart(
			hasNameInput,
			nameParts.lastName,
			previous.lastName,
		),
		race: getCharacterFieldValue(
			raw,
			CHARACTER_FIELD_ALIASES.race,
			previous.race,
		),
		class: getCharacterFieldValue(
			raw,
			CHARACTER_FIELD_ALIASES.class,
			previous.class,
		),
		level: getCharacterLevel(raw, previous),
		motivation: getCharacterFieldValue(
			raw,
			CHARACTER_FIELD_ALIASES.motivation,
			previous.motivation,
		),
		description: getCharacterFieldValue(
			raw,
			CHARACTER_FIELD_ALIASES.description,
			previous.description,
		),
		trait: getCharacterFieldValue(
			raw,
			CHARACTER_FIELD_ALIASES.trait,
			previous.trait,
		),
		notes: normalizeEntityNotes(raw, previous, simplifiedNotes),
		collapsed: getEntityBooleanState(raw, previous, "collapsed"),
		isNotesCollapsed: getEntityBooleanState(
			raw,
			previous,
			"isNotesCollapsed",
		),
		imageUrl: getEntityImageUrl(raw, previous),
	};
}

const LOCATION_NAME_ALIASES = Object.freeze(["name", "title"]);
const LOCATION_DESCRIPTION_ALIASES = Object.freeze([
	"description",
	"summary",
	"text",
]);

function getLocationName(raw: AnyRecord, existing: AnyRecord): string {
	const rawName = firstOwnedValue(raw, LOCATION_NAME_ALIASES);
	if (rawName === undefined) return String(existing.name || "");
	return sanitizeEntityName(rawName);
}

function getLocationDescription(raw: AnyRecord, existing: AnyRecord): string {
	const rawDescription = firstOwnedValue(raw, LOCATION_DESCRIPTION_ALIASES);
	if (rawDescription === undefined) return String(existing.description || "");
	return asText(rawDescription);
}

function normalizeLocation(
	raw: AnyRecord,
	existing: AnyRecord | null = null,
	{ simplifiedNotes = false }: { simplifiedNotes?: boolean } = {},
): AnyRecord {
	const previous = getExistingEntity(existing);
	return {
		id: getEntityId(previous),
		name: getLocationName(raw, previous),
		description: getLocationDescription(raw, previous),
		notes: normalizeEntityNotes(raw, previous, simplifiedNotes),
		collapsed: getEntityBooleanState(raw, previous, "collapsed"),
		isNotesCollapsed: getEntityBooleanState(
			raw,
			previous,
			"isNotesCollapsed",
		),
		imageUrl: getEntityImageUrl(raw, previous),
	};
}

const SCENE_TEXT_FIELDS = Object.freeze([
	"summary",
	"goal",
	"stakes",
	"location",
]);

function getSceneTextSource(rawScene: AnyRecord): AnyRecord {
	if (rawScene.texts && typeof rawScene.texts === "object") {
		return rawScene.texts as AnyRecord;
	}
	return rawScene;
}

function getSceneTextValue(
	source: AnyRecord,
	existingTexts: AnyRecord,
	field: string,
): string {
	if (hasOwn(source, field)) return asText(source[field]);
	return String(existingTexts?.[field] || "");
}

function normalizeSceneTexts(
	rawScene: AnyRecord = {},
	existingTexts: AnyRecord = {},
): AnyRecord {
	const source = getSceneTextSource(rawScene);
	return {
		summary: getSceneTextValue(source, existingTexts, "summary"),
		goal: getSceneTextValue(source, existingTexts, "goal"),
		stakes: getSceneTextValue(source, existingTexts, "stakes"),
		location: getSceneTextValue(source, existingTexts, "location"),
	};
}

function getSceneContentList(value: unknown): AnyRecord[] {
	return Array.isArray(value) ? (value as AnyRecord[]) : [];
}

function hasSceneTextContent(scene: AnyRecord): boolean {
	const texts = (scene.texts || {}) as AnyRecord;
	return SCENE_TEXT_FIELDS.some((field) => Boolean(asText(texts?.[field])));
}

function hasAliasedSceneItemContent(
	item: AnyRecord,
	primaryField: string,
	secondaryField: string,
): boolean {
	return Boolean(asText(item?.[primaryField] || item?.[secondaryField]));
}

function hasSceneNoteContent(note: AnyRecord): boolean {
	return hasAliasedSceneItemContent(note, "title", "text");
}

function hasSceneNpcContent(npc: AnyRecord): boolean {
	return hasAliasedSceneItemContent(npc, "name", "description");
}

function hasSceneCollectionContent(
	value: unknown,
	predicate: (item: AnyRecord) => boolean,
): boolean {
	return getSceneContentList(value).some(predicate);
}

function hasSceneResourceContent(scene: AnyRecord): boolean {
	return Boolean(asText(scene.encounterId) || asText(scene.imageUrl));
}

function hasSceneContent(scene: AnyRecord = {}): boolean {
	return [
		hasSceneTextContent(scene),
		hasSceneCollectionContent(scene.notes, hasSceneNoteContent),
		hasSceneCollectionContent(scene.npcs, hasSceneNpcContent),
		hasSceneResourceContent(scene),
	].some(Boolean);
}

function createSceneNpc(name: string, description = ""): AnyRecord | null {
	if (!name) return null;
	return { name, description };
}

function normalizeSceneNpcString(npc: string): AnyRecord | null {
	return createSceneNpc(asText(npc));
}

function normalizeSceneNpcObject(npc: AnyRecord): AnyRecord | null {
	const name = asText(npc.name || npc.firstName);
	const description = asText(npc.description || npc.trait || "");
	return createSceneNpc(name, description);
}

function normalizeSceneNpc(npc: unknown): AnyRecord | null {
	if (typeof npc === "string") return normalizeSceneNpcString(npc);
	if (!npc || typeof npc !== "object") return null;
	return normalizeSceneNpcObject(npc as AnyRecord);
}

function normalizeSceneNpcs(npcs: unknown): AnyRecord[] {
	return getSceneContentList(npcs)
		.map(normalizeSceneNpc)
		.filter((item): item is AnyRecord => Boolean(item));
}

function getDirectSceneEncounterId(raw: AnyRecord | null | undefined): string {
	return asText(raw?.encounterId);
}

function getMappedSceneEncounterId(
	raw: AnyRecord | null | undefined,
	clientIdMap: Map<string, AnyRecord>,
): unknown {
	const clientId = asText(raw?.encounterClientId);
	if (!clientId) return null;
	const mapped = clientIdMap.get(clientId);
	return mapped?.entity === "encounter" ? mapped.id : null;
}

function resolveEncounterId(
	raw: AnyRecord | null | undefined,
	clientIdMap: Map<string, AnyRecord>,
	existingEncounterId: unknown = "",
): unknown {
	const direct = getDirectSceneEncounterId(raw);
	if (direct) return direct;
	const mapped = getMappedSceneEncounterId(raw, clientIdMap);
	return mapped !== null ? mapped : existingEncounterId || "";
}

function normalizeSceneNotes(
	scene: AnyRecord,
	existing: AnyRecord,
	simplifiedNotes: boolean,
): AnyRecord[] {
	const existingNotes = getSceneContentList(existing.notes);
	if (!Array.isArray(scene.notes)) return existingNotes;
	const notes = normalizeNotesPreservingExisting(scene.notes, existingNotes, {
		simplifiedNotes,
	});
	return mergeAiIgnoredNotes(existingNotes, notes);
}

function normalizeSceneParticipants(
	scene: AnyRecord,
	existing: AnyRecord,
): AnyRecord[] {
	if (!Array.isArray(scene.npcs)) return getSceneContentList(existing.npcs);
	return normalizeSceneNpcs(scene.npcs);
}

function getSceneBooleanState(existing: AnyRecord, key: string): boolean {
	return Boolean(existing[key]);
}

function normalizeScene(
	scene: AnyRecord,
	existing: AnyRecord | null,
	clientIdMap: Map<string, AnyRecord>,
	{ simplifiedNotes = false }: { simplifiedNotes?: boolean } = {},
): AnyRecord {
	const previous = getExistingEntity(existing);
	return {
		id: getEntityId(previous),
		texts: normalizeSceneTexts(scene, (previous.texts as AnyRecord) || {}),
		notes: normalizeSceneNotes(scene, previous, simplifiedNotes),
		isNotesCollapsed: getSceneBooleanState(previous, "isNotesCollapsed"),
		npcs: normalizeSceneParticipants(scene, previous),
		collapsed: getSceneBooleanState(previous, "collapsed"),
		encounterId: resolveEncounterId(
			scene,
			clientIdMap,
			previous.encounterId,
		),
		imageUrl: getEntityImageUrl(scene, previous),
	};
}

function getMonsterLookupName(monster: AnyRecord | null | undefined): string {
	return asText(monster?.monsterName || monster?.name);
}

function findBestiaryMonstersByName(
	bestiaryIndex: Map<string, AnyRecord>,
	monsterName: string,
): AnyRecord[] {
	const searchPrefix = `${monsterName.toLowerCase()}|`;
	const matches: AnyRecord[] = [];
	for (const [key, monster] of bestiaryIndex.entries()) {
		if (key.startsWith(searchPrefix)) matches.push(monster);
	}
	return matches;
}

function findBestiaryMonsterByName(
	bestiaryIndex: Map<string, AnyRecord>,
	monsterName: string,
): AnyRecord | null {
	return findBestiaryMonstersByName(bestiaryIndex, monsterName)[0] || null;
}

function findBestiaryMonsterById(
	bestiaryIndex: Map<string, AnyRecord>,
	bestiaryId: unknown,
): AnyRecord | null {
	const targetId = String(bestiaryId ?? "").trim();
	if (!targetId) return null;
	for (const monster of bestiaryIndex.values()) {
		if (
			monster?.source === "CUSTOM" &&
			monster.id != null &&
			String(monster.id) === targetId
		) {
			return monster;
		}
	}
	return null;
}

function getMonsterInstanceId(
	monster: AnyRecord | null | undefined,
	resolved: AnyRecord | null,
): string {
	return asText(monster?.id) || asText(resolved?.id) || makeId();
}

function getMonsterDisplayName(
	monster: AnyRecord | null | undefined,
	resolved: AnyRecord | null,
	fallbackName: string,
): string {
	if (asText(monster?.name)) return asText(monster?.name);
	return resolved ? String(resolved.name || "") : fallbackName;
}

function getOriginalBestiaryName(
	resolved: AnyRecord | null,
	fallbackName: string,
): string {
	return resolved ? String(resolved.name || "") : fallbackName;
}

function getMonsterSource(
	monster: AnyRecord | null | undefined,
	resolved: AnyRecord | null,
): string {
	if (resolved) return String(resolved.source || "Unknown");
	return asText(monster?.source) || "Unknown";
}

function projectMonsterIdentity(
	monster: AnyRecord,
	resolved: AnyRecord | null,
	monsterName: string,
): AnyRecord {
	return {
		...resolved,
		id: getMonsterInstanceId(monster, resolved),
		instanceId: `inst-${randomUUID()}`,
		name: getMonsterDisplayName(monster, resolved, monsterName),
		originalBestiaryName: getOriginalBestiaryName(resolved, monsterName),
		source: getMonsterSource(monster, resolved),
	};
}

function getOfficialMonsterHp(monster: AnyRecord): unknown {
	if (monster.hp && typeof monster.hp === "object") {
		return (monster.hp as AnyRecord).average || 0;
	}
	return monster.hit_points || 0;
}

function getFirstArmorClass(monster: AnyRecord): unknown {
	if (!Array.isArray(monster.ac)) return null;
	return monster.ac[0] || null;
}

function getArmorClassValue(entry: unknown): unknown {
	if (typeof entry !== "object" || entry === null) return entry;
	return (entry as AnyRecord).ac || 0;
}

function getOfficialMonsterArmorClass(monster: AnyRecord): unknown {
	const firstArmorClass = getFirstArmorClass(monster);
	if (!firstArmorClass) return monster.armor_class || 0;
	return getArmorClassValue(firstArmorClass);
}

function projectMonsterCombatStats(resolved: AnyRecord | null): AnyRecord {
	if (!resolved) {
		return { currentHp: 0, hit_points: 0, armor_class: 0 };
	}
	const hitPoints = getOfficialMonsterHp(resolved);
	return {
		currentHp: hitPoints,
		hit_points: hitPoints,
		armor_class: getOfficialMonsterArmorClass(resolved),
	};
}

function buildMonsterInstance(
	monster: AnyRecord,
	bestiaryIndex: Map<string, AnyRecord>,
): AnyRecord | null {
	const monsterName = getMonsterLookupName(monster);
	const hasBestiaryId =
		monster?.bestiaryId !== undefined && asText(monster.bestiaryId) !== "";
	if (!monsterName && !hasBestiaryId) return null;
	let resolved: AnyRecord | null = null;
	if ((monster as Record<symbol, unknown>)[TYPED_BESTIARY_SOURCE]) {
		resolved = hasBestiaryId
			? findBestiaryMonsterById(bestiaryIndex, monster.bestiaryId)
			: bestiaryIndex.get(
					`${monsterName.toLowerCase()}|${String(monster.source).toUpperCase()}`,
				) || null;
	} else if (hasBestiaryId) {
		resolved = findBestiaryMonsterById(bestiaryIndex, monster.bestiaryId);
	} else if (asText(monster.source)) {
		resolved =
			bestiaryIndex.get(
				`${monsterName.toLowerCase()}|${asText(monster.source).toUpperCase()}`,
			) || findBestiaryMonsterByName(bestiaryIndex, monsterName);
	} else {
		resolved = findBestiaryMonsterByName(bestiaryIndex, monsterName);
	}
	if ((monster as Record<symbol, unknown>)[TYPED_BESTIARY_SOURCE] && !resolved) {
		throw new MissingBestiaryCreature(monsterName, asText(monster.source), asText(monster.bestiaryId));
	}
	const participant: AnyRecord = {
		...projectMonsterIdentity(
			monster,
			resolved,
			monsterName || String(resolved?.name || ""),
		),
		...projectMonsterCombatStats(resolved),
		...((monster as Record<symbol, unknown>)[TYPED_BESTIARY_SOURCE] &&
		monster.npcId !== undefined
			? { npcId: monster.npcId }
			: {}),
	};
	const bestiaryRef = resolved && createBestiaryRef(resolved);
	if (!bestiaryRef) return participant;
	const explicitName = asText(monster?.name);
	const linked =
		resolved && explicitName && explicitName !== resolved.name
			? { ...participant, bestiaryRef, nameOverride: explicitName }
			: { ...participant, bestiaryRef };
	return compactBestiaryParticipant(linked);
}

function parseIndexedMonsterName(rawName: unknown): {
	baseName: string;
	baseKey: string;
	existingNum: number | null;
} | null {
	const name = asText(rawName);
	if (!name) return null;
	const match = /\s+#(\d+)$/.exec(name);
	const baseName = match ? name.slice(0, match.index).trim() : name;
	if (!baseName) return null;
	return {
		baseName,
		baseKey: baseName.toLowerCase(),
		existingNum: match ? Number(match[1]) : null,
	};
}

function autoNumberDuplicateEncounterMonsters(monsters: AnyRecord[]): AnyRecord[] {
	if (!Array.isArray(monsters) || monsters.length < 2) return monsters;
	const countsByBaseKey = new Map<string, number>();
	const usedNumbersByBaseKey = new Map<string, Set<number>>();
	const parsedEntries = monsters.map((monster) => {
		if (!monster || typeof monster !== "object" || monster.participantType === "character") {
			return null;
		}
		const parsed = parseIndexedMonsterName(monster.name);
		if (!parsed) return null;
		countsByBaseKey.set(parsed.baseKey, (countsByBaseKey.get(parsed.baseKey) || 0) + 1);
		if (parsed.existingNum !== null) {
			let used = usedNumbersByBaseKey.get(parsed.baseKey);
			if (!used) {
				used = new Set<number>();
				usedNumbersByBaseKey.set(parsed.baseKey, used);
			}
			used.add(parsed.existingNum);
		}
		return parsed;
	});

	const claimedNumbersByBaseKey = new Map<string, Set<number>>();
	return monsters.map((monster, index) => {
		const parsed = parsedEntries[index];
		if (!parsed || (countsByBaseKey.get(parsed.baseKey) || 0) < 2) {
			return monster;
		}
		let claimed = claimedNumbersByBaseKey.get(parsed.baseKey);
		if (!claimed) {
			claimed = new Set<number>();
			claimedNumbersByBaseKey.set(parsed.baseKey, claimed);
		}
		if (parsed.existingNum !== null && !claimed.has(parsed.existingNum)) {
			claimed.add(parsed.existingNum);
			return monster;
		}
		const used = usedNumbersByBaseKey.get(parsed.baseKey) || new Set<number>();
		let nextNum = 1;
		while (used.has(nextNum) || claimed.has(nextNum)) {
			nextNum += 1;
		}
		used.add(nextNum);
		usedNumbersByBaseKey.set(parsed.baseKey, used);
		claimed.add(nextNum);
		const nextName = `${parsed.baseName} #${nextNum}`;
		return monster.bestiaryRef
			? compactBestiaryParticipant(setLinkedParticipantName(monster, nextName))
			: { ...monster, name: nextName };
	});
}

function normalizeEncounterFromAi(
	rawEncounter: AnyRecord,
	bestiaryIndex: Map<string, AnyRecord>,
	fallbackName: string,
): { name: string; monsters: AnyRecord[] } {
	const monsters = (
		Array.isArray(rawEncounter?.monsters)
			? (rawEncounter.monsters as AnyRecord[])
			: []
	)
		.map((monster) => buildMonsterInstance(monster, bestiaryIndex))
		.filter((item): item is AnyRecord => Boolean(item));

	return {
		name: asText(rawEncounter?.name) || fallbackName,
		monsters: autoNumberDuplicateEncounterMonsters(monsters),
	};
}

function entityNameKey(raw: unknown): string {
	const nameParts = parseNameParts(raw || {});
	return `${nameParts.firstName.toLowerCase()} ${nameParts.lastName.toLowerCase()}`.trim();
}

function locationNameKey(raw: AnyRecord = {}): string {
	return sanitizeEntityName(raw.name || raw.title)
		.toLowerCase()
		.trim();
}

function entityTypeFromOperation(entity: unknown): string {
	const value = asText(entity).toLowerCase();
	if (["character", "characters", "pc", "player-character"].includes(value)) {
		return "characters";
	}
	if (["npc", "npcs"].includes(value)) return "npc";
	if (["location", "locations", "faction", "factions"].includes(value)) {
		return "locations";
	}
	return "";
}

function entityKindFromStorageType(type: string): string {
	if (type === "characters") return "character";
	if (type === "npc") return "npc";
	if (type === "locations") return "location";
	return type;
}

function getEntityNameKey(type: string, entity: AnyRecord): string {
	return type === "locations" ? locationNameKey(entity) : entityNameKey(entity);
}

function getEntityDisplayName(type: string, entity: AnyRecord): string {
	return type === "locations"
		? getLocationDisplayName(entity)
		: getCharacterDisplayName(entity);
}

function mapClientIdToEntity(
	clientIdMap: Map<string, AnyRecord>,
	operation: AnyRecord,
	type: string,
	scope: string,
	entity: AnyRecord | null | undefined,
): void {
	if (!operation.clientId || !entity) return;
	clientIdMap.set(asText(operation.clientId), {
		entity: entityKindFromStorageType(type),
		scope,
		id: entity.id,
		slug: entity.slug,
		name: getEntityDisplayName(type, entity),
	});
}

function asEntityRecord(value: unknown): AnyRecord {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as AnyRecord)
		: {};
}

function firstIdentityValue(...values: unknown[]): unknown {
	for (const value of values) {
		if (asText(value)) return value;
	}
	return undefined;
}

function firstIdentityText(...values: unknown[]): string {
	return asText(firstIdentityValue(...values));
}

function normalizeEntityIdentity(
	identity: unknown,
	type: string,
): { id: string; slug: string; nameKey: string } {
	const source = asEntityRecord(identity);
	const name = firstIdentityText(source.name, source.targetName);
	return {
		id: firstIdentityText(source.id, source.targetId),
		slug: asText(source.slug),
		nameKey: name
			? getEntityNameKey(type, { name, fullName: name })
			: "",
	};
}

function findIdentityValue(
	items: AnyRecord[],
	expected: string,
	readValue: (item: AnyRecord) => string,
): AnyRecord | null {
	if (!expected) return null;
	return items.find((item) => readValue(item) === expected) || null;
}

function findByIdentity(
	items: AnyRecord[] = [],
	identity: unknown,
	type: string,
): AnyRecord | null {
	const list = Array.isArray(items) ? items : [];
	const normalized = normalizeEntityIdentity(identity, type);
	const exact =
		findIdentityValue(list, normalized.id, (item) => asText(item?.id)) ||
		findIdentityValue(list, normalized.slug, (item) => asText(item?.slug)) ||
		findIdentityValue(list, normalized.nameKey, (item) =>
			getEntityNameKey(type, item),
		);
	if (exact) return exact;
	if (!normalized.id) return null;
	const loweredId = normalized.id.toLowerCase();
	const ciSlugMatch = findIdentityValue(
		list,
		loweredId,
		(item) => asText(item?.slug).toLowerCase(),
	);
	if (ciSlugMatch) return ciSlugMatch;
	const idAsNameKey = getEntityNameKey(type, {
		name: normalized.id,
		fullName: normalized.id,
	});
	if (!idAsNameKey) return null;
	const uniqueNameMatches = list.filter(
		(item) => getEntityNameKey(type, item) === idAsNameKey,
	);
	return uniqueNameMatches.length === 1 ? uniqueNameMatches[0] : null;
}

function getOperationTargetIdentity(
	operation: unknown = {},
	clientIdMap: Map<string, AnyRecord> | null = null,
): { id: unknown; slug: unknown; name: unknown } {
	const source = asEntityRecord(operation);
	const ownerClientId = firstIdentityText(
		source.targetClientId,
		source.ownerClientId,
	);
	const mapped =
		ownerClientId && typeof clientIdMap?.get === "function"
			? clientIdMap.get(ownerClientId)
			: null;
	return {
		id: firstIdentityValue(mapped?.id, source.id, source.targetId),
		slug: source.slug,
		name: firstIdentityValue(source.name, source.targetName),
	};
}

function normalizeEntityPayload(
	type: string,
	raw: AnyRecord,
	existing: AnyRecord | null,
	options: AnyRecord,
): AnyRecord {
	return type === "locations"
		? normalizeLocation(raw, existing, options)
		: normalizeCharacter(raw, existing, options);
}

function mergeEntityPatch(existing: unknown, patch: unknown = {}): AnyRecord {
	const current = asEntityRecord(existing);
	const changes = asEntityRecord(patch);
	return {
		...current,
		...changes,
		id: firstIdentityValue(current.id, changes.id),
		slug: firstIdentityValue(current.slug, changes.slug),
		imageUrl: current.imageUrl ?? changes.imageUrl ?? null,
	};
}

async function readCampaignEntityList(
	campaignSlug: string,
	type: string,
): Promise<AnyRecord[]> {
	return storage.listEntities(campaignSlug, type);
}

function getLocationEntityBaseName(payload: AnyRecord): unknown {
	return payload.name || "locations";
}

function getCharacterEntityBaseName(payload: AnyRecord, type: string): unknown {
	return payload.firstName || payload.name || type;
}

function getCampaignEntityBaseName(type: string, payload: AnyRecord): unknown {
	return type === "locations"
		? getLocationEntityBaseName(payload)
		: getCharacterEntityBaseName(payload, type);
}

function getCampaignEntitySuppliedSlug(
	payload: AnyRecord,
	existing: AnyRecord | null,
): unknown {
	if (existing?.slug) return existing.slug;
	return payload.slug;
}

async function allocateCampaignEntitySlug(
	campaignSlug: string,
	type: string,
	payload: AnyRecord,
): Promise<string> {
	const baseName = String(getCampaignEntityBaseName(type, payload));
	const baseSlug = storage.campaignSlug(baseName);
	return storage.ensureUniqueEntitySlug(campaignSlug, type, baseSlug);
}

async function resolveCampaignEntitySlug(
	campaignSlug: string,
	type: string,
	payload: AnyRecord,
	existing: AnyRecord | null,
): Promise<unknown> {
	const supplied = getCampaignEntitySuppliedSlug(payload, existing);
	return supplied || allocateCampaignEntitySlug(campaignSlug, type, payload);
}

function buildCampaignEntityWritePayload(
	payload: AnyRecord,
	entitySlug: unknown,
): AnyRecord {
	return {
		...payload,
		slug: entitySlug,
	};
}

async function writeCampaignEntity(
	campaignSlug: string,
	type: string,
	payload: AnyRecord,
	existing: AnyRecord | null = null,
): Promise<AnyRecord> {
	const entitySlug = await resolveCampaignEntitySlug(
		campaignSlug,
		type,
		payload,
		existing,
	);
	const persisted = buildCampaignEntityWritePayload(payload, entitySlug);
	return storage.writeEntity(
		campaignSlug,
		type,
		entitySlug as string,
		persisted,
	);
}

function buildDuplicateIdentity(
	type: string,
	rawData: AnyRecord,
): { slug: unknown; name: string } {
	return {
		slug: rawData.slug,
		name: getEntityDisplayName(type, rawData),
	};
}

function asExistingEntityRecord(value: unknown): AnyRecord | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as AnyRecord)
		: null;
}

function buildNewEntityNormalizationSource(
	source: AnyRecord,
	current: AnyRecord,
): AnyRecord {
	return {
		...source,
		id: firstIdentityValue(current.id, source.id) ?? makeId(),
	};
}

function projectNewEntityVersion(
	current: AnyRecord,
	source: AnyRecord,
	normalized: AnyRecord,
): AnyRecord {
	return {
		...current,
		...normalized,
		id: firstIdentityValue(current.id, normalized.id),
		slug: firstIdentityValue(current.slug, normalized.slug, source.slug),
		imageUrl: normalized.imageUrl ?? current.imageUrl ?? null,
	};
}

function mergeNewEntityVersion(
	type: string,
	rawData: unknown,
	existing: unknown,
	options: AnyRecord,
): AnyRecord {
	const source = asEntityRecord(rawData);
	const current = asEntityRecord(existing);
	const normalized = normalizeEntityPayload(
		type,
		buildNewEntityNormalizationSource(source, current),
		asExistingEntityRecord(existing),
		options,
	);
	return projectNewEntityVersion(current, source, normalized);
}

function buildSessionEntityFromPayload(
	type: string,
	payload: AnyRecord,
): AnyRecord {
	return {
		...payload,
		slug:
			payload.slug ||
			storage.campaignSlug(
				String(
					type === "locations"
						? payload.name || "locations"
						: getCharacterDisplayName(payload) || type,
				),
			),
	};
}

function replaceSessionEntity(
	sessionData: AnyRecord,
	type: string,
	existing: AnyRecord,
	replacement: AnyRecord,
): AnyRecord {
	const list = getSessionEntityList(sessionData, type);
	const index = list.indexOf(existing);
	if (index >= 0) {
		list[index] = replacement;
	} else {
		list.push(replacement);
	}
	return replacement;
}

function removeSessionEntity(
	sessionData: AnyRecord,
	type: string,
	existing: AnyRecord,
): void {
	const list = getSessionEntityList(sessionData, type);
	setSessionEntityList(
		sessionData,
		type,
		list.filter((item) => item !== existing),
	);
}

function getSessionEntityList(sessionData: AnyRecord, type: string): AnyRecord[] {
	sessionData.data = sessionData.data || {};
	const key = type === "locations" ? "locations" : "npcs";
	if (!Array.isArray(sessionData.data[key])) sessionData.data[key] = [];
	return sessionData.data[key] as AnyRecord[];
}

function setSessionEntityList(
	sessionData: AnyRecord,
	type: string,
	list: AnyRecord[],
): void {
	sessionData.data = sessionData.data || {};
	const key = type === "locations" ? "locations" : "npcs";
	sessionData.data[key] = list;
}

function getSessionScenes(sessionData: AnyRecord): AnyRecord[] {
	sessionData.data = sessionData.data || {};
	if (!Array.isArray(sessionData.data.scenes)) sessionData.data.scenes = [];
	return sessionData.data.scenes as AnyRecord[];
}

function getSessionEncounters(sessionData: AnyRecord): AnyRecord[] {
	sessionData.data = sessionData.data || {};
	if (!Array.isArray(sessionData.data.encounters)) {
		sessionData.data.encounters = [];
	}
	return sessionData.data.encounters as AnyRecord[];
}

function getNoteList(target: AnyRecord): AnyRecord[] {
	if (!Array.isArray(target.notes)) target.notes = [];
	return target.notes as AnyRecord[];
}

function appendNote(
	target: AnyRecord,
	note: unknown,
	options: AnyRecord,
): AnyRecord | null {
	const normalized = normalizeNote(note, options);
	if (!normalized) return null;
	const notes = getNoteList(target);
	let index = notes.length;
	while (options?.typedPlan && index > 0) {
		const last = notes[index - 1];
		if (
			!last ||
			typeof last !== "object" ||
			last._aiIgnored ||
			asText(last.title) ||
			asText(last.text) ||
			normalizeNoteImages(last.images).length > 0
		) {
			break;
		}
		index -= 1;
	}
	notes.splice(index, 0, normalized);
	return normalized;
}

function updateNote(
	target: AnyRecord,
	noteId: unknown,
	patch: AnyRecord = {},
	options: AnyRecord = {},
): AnyRecord | null {
	const notes = getNoteList(target);
	const targetKey = asText(noteId);
	let index = notes.findIndex((note) => asText(note?.id) === targetKey);
	if (index < 0 && targetKey) {
		const needle = targetKey.toLowerCase();
		const titleMatches: number[] = [];
		notes.forEach((note, idx) => {
			if (!note?._aiIgnored && asText(note?.title).toLowerCase() === needle) {
				titleMatches.push(idx);
			}
		});
		if (titleMatches.length === 1) index = titleMatches[0];
	}
	if (index < 0) return null;
	if (options?.typedPlan) {
		notes[index] = {
			...notes[index],
			...(hasOwn(patch, "title") ? { title: asText(patch.title) } : {}),
			...(hasOwn(patch, "text") ? { text: String(patch.text) } : {}),
		};
		return notes[index];
	}
	const normalized = normalizeNote(
		{ ...notes[index], ...patch, id: notes[index].id },
		options,
	);
	if (!normalized) return null;
	notes[index] = { ...notes[index], ...normalized, id: notes[index].id };
	return notes[index];
}

function deleteNote(target: AnyRecord, noteId: unknown): AnyRecord | null {
	const notes = getNoteList(target);
	const targetKey = asText(noteId);
	let index = notes.findIndex((note) => asText(note?.id) === targetKey);
	if (index < 0 && targetKey) {
		const needle = targetKey.toLowerCase();
		const titleMatches: number[] = [];
		notes.forEach((note, idx) => {
			if (!note?._aiIgnored && asText(note?.title).toLowerCase() === needle) {
				titleMatches.push(idx);
			}
		});
		if (titleMatches.length === 1) index = titleMatches[0];
	}
	if (index < 0) return null;
	const [deleted] = notes.splice(index, 1);
	return deleted;
}

const ENTITY_SCOPES = new Set(["campaign", "session"]);

function normalizeEntityScope(value: unknown): string {
	const scope = asText(value).toLowerCase();
	return ENTITY_SCOPES.has(scope) ? scope : "";
}

function getMappedOperationEntity(
	operation: AnyRecord,
	clientIdMap: Map<string, AnyRecord> | null,
): AnyRecord | null {
	const source = asEntityRecord(operation);
	const ownerClientId = firstIdentityText(
		source.targetClientId,
		source.ownerClientId,
	);
	return ownerClientId && typeof clientIdMap?.get === "function"
		? clientIdMap.get(ownerClientId) || null
		: null;
}

function operationScope(
	operation: AnyRecord,
	defaultScope: string,
	clientIdMap: Map<string, AnyRecord> | null = null,
): string {
	const source = asEntityRecord(operation);
	const explicitScope = normalizeEntityScope(source.scope);
	const mappedScope = normalizeEntityScope(
		getMappedOperationEntity(source, clientIdMap)?.scope,
	);
	return (
		explicitScope ||
		mappedScope ||
		normalizeEntityScope(defaultScope) ||
		"campaign"
	);
}

function isOperationAllowed(type: string, permissions: AnyRecord): boolean {
	if (type === "characters") return permissions.allowCharacters !== false;
	if (type === "npc") return permissions.allowNpcs !== false;
	if (type === "locations") return permissions.allowLocations !== false;
	return true;
}

const OPERATION_DATA_KEYS = Object.freeze(["data", "value", "patch"]);
const OPERATION_PATCH_KEYS = Object.freeze(["patch", "data"]);
const SCENE_LINK_OPERATION_NAMES = new Set(["create", "update"]);
const SCENE_OPERATION_ENTITIES = new Set(["scene", "scenes"]);

function getObjectOperationPayload(
	operation: AnyRecord,
	key: string,
): AnyRecord | null {
	const payload = operation?.[key];
	return payload && typeof payload === "object" ? (payload as AnyRecord) : null;
}

function firstObjectOperationPayload(
	operation: AnyRecord,
	keys: readonly string[],
): AnyRecord {
	for (const key of keys) {
		const payload = getObjectOperationPayload(operation, key);
		if (payload) return payload;
	}
	return {};
}

function operationData(operation: AnyRecord): AnyRecord {
	return firstObjectOperationPayload(operation, OPERATION_DATA_KEYS);
}

function operationPatch(operation: AnyRecord): AnyRecord {
	return firstObjectOperationPayload(operation, OPERATION_PATCH_KEYS);
}

function isSceneEncounterLinkOperation(operation: AnyRecord): boolean {
	if (!operation || typeof operation !== "object") return false;
	const operationName = asText(operation.op).toLowerCase();
	const entity = asText(operation.entity).toLowerCase();
	return (
		SCENE_LINK_OPERATION_NAMES.has(operationName) &&
		SCENE_OPERATION_ENTITIES.has(entity)
	);
}

function getSceneEncounterClientId(operation: AnyRecord): string {
	const data = operationData(operation);
	const patch = operationPatch(operation);
	return asText(data.encounterClientId || patch.encounterClientId);
}

function collectSceneEncounterClientIds(
	operations: AnyRecord[] = [],
): Set<string> {
	const ids = new Set<string>();
	for (const operation of operations) {
		if (!isSceneEncounterLinkOperation(operation)) continue;
		const encounterClientId = getSceneEncounterClientId(operation);
		if (encounterClientId) ids.add(encounterClientId);
	}
	return ids;
}

function queuePendingSceneEncounterLink(
	state: AnyRecord,
	scene: AnyRecord,
	raw: AnyRecord,
): void {
	const encounterClientId = asText(raw?.encounterClientId);
	if (!encounterClientId || !scene?.id) return;
	(state.pendingSceneEncounterLinks as AnyRecord[]).push({
		sceneId: asText(scene.id),
		encounterClientId,
	});
}

function hasPendingSceneEncounterLinks(state: AnyRecord): boolean {
	return Boolean(
		state.sessionData &&
			(state.pendingSceneEncounterLinks as AnyRecord[]).length > 0,
	);
}

function getMappedEncounter(
	clientIdMap: Map<string, AnyRecord>,
	encounterClientId: string,
): AnyRecord | null {
	const mapped = clientIdMap.get(encounterClientId);
	return mapped?.entity === "encounter" && mapped.id ? mapped : null;
}

function addUnresolvedSceneEncounterWarning(
	warnings: string[],
	encounterClientId: string,
): void {
	warnings.push(
		`Scene encounterClientId "${encounterClientId}" could not be resolved to a created encounter.`,
	);
}

function findPendingLinkScene(
	scenes: AnyRecord[],
	sceneId: string,
): AnyRecord | null {
	return scenes.find((scene) => asText(scene.id) === sceneId) || null;
}

function applySceneEncounterLink(scene: AnyRecord, encounterId: unknown): boolean {
	if (scene.encounterId === encounterId) return false;
	scene.encounterId = encounterId;
	return true;
}

function resolvePendingSceneEncounterLink(
	state: AnyRecord,
	scenes: AnyRecord[],
	link: AnyRecord,
): boolean {
	const mapped = getMappedEncounter(
		state.clientIdMap as Map<string, AnyRecord>,
		String(link.encounterClientId),
	);
	if (!mapped) {
		addUnresolvedSceneEncounterWarning(
			state.warnings as string[],
			String(link.encounterClientId),
		);
		return false;
	}
	const scene = findPendingLinkScene(scenes, String(link.sceneId));
	return scene ? applySceneEncounterLink(scene, mapped.id) : false;
}

function resolvePendingSceneEncounterLinks(state: AnyRecord): boolean {
	if (!hasPendingSceneEncounterLinks(state)) return false;
	const scenes = getSessionScenes(state.sessionData as AnyRecord);
	let changed = false;
	for (const link of state.pendingSceneEncounterLinks as AnyRecord[]) {
		changed = resolvePendingSceneEncounterLink(state, scenes, link) || changed;
	}
	return changed;
}

function removeCreatedUnlinkedEncounters(state: AnyRecord): boolean {
	const { sessionData, createdEncounterIds, warnings } = state as {
		sessionData: AnyRecord | null;
		createdEncounterIds: Set<string>;
		warnings: string[];
	};
	if (!sessionData || createdEncounterIds.size === 0) return false;
	const scenes = getSessionScenes(sessionData);
	const linkedEncounterIds = new Set(
		scenes.map((scene) => asText(scene.encounterId)).filter(Boolean),
	);
	const encounters = getSessionEncounters(sessionData);
	const nextEncounters = encounters.filter((encounter) => {
		const id = asText(encounter.id);
		return !createdEncounterIds.has(id) || linkedEncounterIds.has(id);
	});
	if (nextEncounters.length === encounters.length) return false;
	const removedCount = encounters.length - nextEncounters.length;
	(sessionData.data as AnyRecord).encounters = nextEncounters;
	warnings.push(
		`Removed ${removedCount} newly created encounter${
			removedCount === 1 ? "" : "s"
		} without a final scene link.`,
	);
	return true;
}

function canApplyCampaignEntityOperation(
	state: AnyRecord,
	operation: AnyRecord,
	type: string,
): boolean {
	if (isOperationAllowed(type, state.permissions as AnyRecord)) return true;
	(state.warnings as string[]).push(
		`Skipped ${operation.op} for disabled ${type}.`,
	);
	return false;
}

async function getCampaignEntityOperationContext(
	state: AnyRecord,
	operation: AnyRecord,
	type: string,
	options: AnyRecord,
): Promise<AnyRecord> {
	const existingList = await readCampaignEntityList(
		String(state.campaignSlug),
		type,
	);
	return {
		state,
		operation,
		type,
		options,
		existingList,
		existing: findByIdentity(
			existingList,
			getOperationTargetIdentity(
				operation,
				state.clientIdMap as Map<string, AnyRecord>,
			),
			type,
		),
	};
}

function isValidEntityPayload(type: string, payload: AnyRecord): boolean {
	if (type === "locations") return Boolean(payload.name);
	return Boolean(payload.firstName || payload.lastName);
}

function createCampaignEntityRawData(operation: AnyRecord): AnyRecord {
	return { ...operationData(operation), id: makeId() };
}

function findCampaignCreateDuplicate(
	context: AnyRecord,
	rawData: AnyRecord,
): AnyRecord | null {
	return findByIdentity(
		context.existingList as AnyRecord[],
		buildDuplicateIdentity(String(context.type), rawData),
		String(context.type),
	);
}

function findDuplicateInSessionEntityList(
	context: AnyRecord,
	rawData: AnyRecord,
): AnyRecord | null {
	const state = context.state as AnyRecord;
	const sessionList = state.sessionData
		? getSessionEntityList(state.sessionData as AnyRecord, String(context.type))
		: [];
	return findByIdentity(
		sessionList,
		buildDuplicateIdentity(String(context.type), rawData),
		String(context.type),
	);
}

function mapCampaignEntityClientId(context: AnyRecord, saved: AnyRecord): void {
	const state = context.state as AnyRecord;
	mapClientIdToEntity(
		state.clientIdMap as Map<string, AnyRecord>,
		context.operation as AnyRecord,
		String(context.type),
		"campaign",
		saved,
	);
}

function addCampaignEntityCreateWarning(
	context: AnyRecord,
	action: string,
	saved: AnyRecord,
): void {
	const state = context.state as AnyRecord;
	(state.warnings as string[]).push(
		`${action} ${context.type} with new AI version for "${getEntityDisplayName(
			String(context.type),
			saved,
		)}".`,
	);
}

async function replaceDuplicateCampaignEntity(
	context: AnyRecord,
	rawData: AnyRecord,
	duplicate: AnyRecord,
): Promise<AnyRecord | null> {
	const state = context.state as AnyRecord;
	const type = String(context.type);
	const payload = mergeNewEntityVersion(
		type,
		rawData,
		duplicate,
		context.options as AnyRecord,
	);
	if (!isValidEntityPayload(type, payload)) return null;
	const saved = await writeCampaignEntity(
		String(state.campaignSlug),
		type,
		payload,
		duplicate,
	);
	mapCampaignEntityClientId(context, saved);
	addCampaignEntityCreateWarning(
		context,
		"Replaced duplicate campaign",
		saved,
	);
	return { type, scope: "campaign", saved };
}

async function promoteDuplicateSessionEntity(
	context: AnyRecord,
	rawData: AnyRecord,
	duplicate: AnyRecord,
): Promise<AnyRecord | null> {
	const state = context.state as AnyRecord;
	const type = String(context.type);
	const payload = mergeNewEntityVersion(
		type,
		rawData,
		duplicate,
		context.options as AnyRecord,
	);
	if (!isValidEntityPayload(type, payload)) return null;
	const saved = await writeCampaignEntity(
		String(state.campaignSlug),
		type,
		payload,
	);
	removeSessionEntity(state.sessionData as AnyRecord, type, duplicate);
	mapCampaignEntityClientId(context, saved);
	addCampaignEntityCreateWarning(
		context,
		"Moved duplicate session",
		saved,
	);
	return {
		type,
		scope: "campaign",
		saved,
		sessionChanged: true,
	};
}

async function createNewCampaignEntity(
	context: AnyRecord,
	rawData: AnyRecord,
): Promise<AnyRecord | null> {
	const state = context.state as AnyRecord;
	const type = String(context.type);
	const normalized = normalizeEntityPayload(
		type,
		rawData,
		null,
		context.options as AnyRecord,
	);
	if (!isValidEntityPayload(type, normalized)) return null;
	const saved = await writeCampaignEntity(
		String(state.campaignSlug),
		type,
		normalized,
	);
	mapCampaignEntityClientId(context, saved);
	return { type, scope: "campaign", saved };
}

async function applyCampaignEntityCreate(
	context: AnyRecord,
): Promise<AnyRecord | null> {
	const rawData = createCampaignEntityRawData(context.operation as AnyRecord);
	const campaignDuplicate = findCampaignCreateDuplicate(context, rawData);
	if (campaignDuplicate) {
		return replaceDuplicateCampaignEntity(
			context,
			rawData,
			campaignDuplicate,
		);
	}
	const sessionDuplicate = findDuplicateInSessionEntityList(context, rawData);
	if (sessionDuplicate) {
		return promoteDuplicateSessionEntity(context, rawData, sessionDuplicate);
	}
	return createNewCampaignEntity(context, rawData);
}

async function applyCampaignEntityDelete(
	context: AnyRecord,
): Promise<AnyRecord | null> {
	const existing = context.existing as AnyRecord | null;
	if (!existing) return null;
	const state = context.state as AnyRecord;
	const type = String(context.type);
	await storage.deleteEntity(
		String(state.campaignSlug),
		type,
		String(existing.slug),
	);
	return {
		type,
		scope: "campaign",
		deleted: existing,
	};
}

function buildCampaignEntityUpdatePayload(context: AnyRecord): AnyRecord {
	const state = context.state as AnyRecord;
	if (state.typedPlan) return buildTypedEntityUpdate(context);
	const existing = context.existing as AnyRecord;
	const type = String(context.type);
	const raw = mergeEntityPatch(
		existing,
		operationPatch(context.operation as AnyRecord),
	);
	const normalized = normalizeEntityPayload(
		type,
		raw,
		existing,
		context.options as AnyRecord,
	);
	return {
		...existing,
		...normalized,
		id: existing.id,
		slug: existing.slug,
		imageUrl: existing.imageUrl ?? normalized.imageUrl ?? null,
	};
}

function buildTypedEntityUpdate(context: AnyRecord): AnyRecord {
	const { existing, type, operation, options } = context as {
		existing: AnyRecord;
		type: string;
		operation: AnyRecord;
		options: AnyRecord;
	};
	const patch = operationPatch(operation);
	const normalized = normalizeEntityPayload(type, patch, existing, options);
	const next: AnyRecord = { ...existing };
	for (const field of Object.keys(patch)) {
		if (type !== "locations" && ["firstName", "lastName"].includes(field)) {
			next[field] = sanitizeEntityName(patch[field]);
		} else if (type !== "locations" && field === "name") {
			Object.assign(next, parseNameParts(patch));
		} else if (hasOwn(normalized, field) && field !== "id") {
			next[field] = normalized[field];
		}
	}
	return next;
}

async function updateCampaignEntityMentionReferences(
	context: AnyRecord,
	oldDisplayName: string,
	saved: AnyRecord,
): Promise<void> {
	const state = context.state as AnyRecord;
	const type = String(context.type);
	const newDisplayName = getEntityDisplayName(type, saved);
	if (!oldDisplayName || !newDisplayName || oldDisplayName === newDisplayName) {
		return;
	}
	await storage.updateCampaignMentionReferences(
		String(state.campaignSlug),
		oldDisplayName,
		newDisplayName,
	);
}

async function applyCampaignEntityUpdate(
	context: AnyRecord,
): Promise<AnyRecord | null> {
	const existing = context.existing as AnyRecord | null;
	if (!existing) return null;
	const state = context.state as AnyRecord;
	const type = String(context.type);
	const oldDisplayName = getEntityDisplayName(type, existing);
	const saved = await writeCampaignEntity(
		String(state.campaignSlug),
		type,
		buildCampaignEntityUpdatePayload(context),
		existing,
	);
	await updateCampaignEntityMentionReferences(context, oldDisplayName, saved);
	return { type, scope: "campaign", saved };
}

const CAMPAIGN_ENTITY_OPERATION_HANDLERS = new Map<
	string,
	(context: AnyRecord) => Promise<AnyRecord | null>
>([
	["create", applyCampaignEntityCreate],
	["update", applyCampaignEntityUpdate],
	["delete", applyCampaignEntityDelete],
]);

async function applyCampaignEntityOperation(
	state: AnyRecord,
	operation: AnyRecord,
	type: string,
	options: AnyRecord,
): Promise<AnyRecord | null> {
	if (!canApplyCampaignEntityOperation(state, operation, type)) return null;
	const context = await getCampaignEntityOperationContext(
		state,
		operation,
		type,
		options,
	);
	const handler = CAMPAIGN_ENTITY_OPERATION_HANDLERS.get(
		asText(operation.op).toLowerCase(),
	);
	return handler ? handler(context) : null;
}

function canApplySessionEntityOperation(
	state: AnyRecord,
	operation: AnyRecord,
	type: string,
): boolean {
	if (!state.sessionData) {
		(state.warnings as string[]).push(
			`Skipped session ${operation.op}; no session target.`,
		);
		return false;
	}
	if (!isOperationAllowed(type, state.permissions as AnyRecord)) {
		(state.warnings as string[]).push(
			`Skipped ${operation.op} for disabled ${type}.`,
		);
		return false;
	}
	return true;
}

function getSessionEntityOperationContext(
	state: AnyRecord,
	operation: AnyRecord,
	type: string,
	options: AnyRecord,
): AnyRecord {
	const list = getSessionEntityList(state.sessionData as AnyRecord, type);
	return {
		state,
		operation,
		type,
		options,
		list,
		existing: findByIdentity(
			list,
			getOperationTargetIdentity(
				operation,
				state.clientIdMap as Map<string, AnyRecord>,
			),
			type,
		),
	};
}

function createSessionEntityRawData(operation: AnyRecord): AnyRecord {
	return {
		...operationData(operation),
		id: makeId(),
	};
}

function buildSessionEntityVersion(
	context: AnyRecord,
	rawData: AnyRecord,
	existing: AnyRecord,
): AnyRecord | null {
	const type = String(context.type);
	const payload = mergeNewEntityVersion(
		type,
		rawData,
		existing,
		context.options as AnyRecord,
	);
	return isValidEntityPayload(type, payload) ? payload : null;
}

function mapSessionEntityClientId(context: AnyRecord, saved: AnyRecord): void {
	const state = context.state as AnyRecord;
	mapClientIdToEntity(
		state.clientIdMap as Map<string, AnyRecord>,
		context.operation as AnyRecord,
		String(context.type),
		"session",
		saved,
	);
}

function addSessionEntityCreateWarning(
	context: AnyRecord,
	prefix: string,
	saved: AnyRecord,
	scopePhrase = "",
): void {
	const state = context.state as AnyRecord;
	(state.warnings as string[]).push(
		`${prefix} ${context.type}${scopePhrase} with new AI version for "${getEntityDisplayName(
			String(context.type),
			saved,
		)}".`,
	);
}

function findSessionCreateDuplicate(
	context: AnyRecord,
	rawData: AnyRecord,
): AnyRecord | null {
	return findByIdentity(
		context.list as AnyRecord[],
		buildDuplicateIdentity(String(context.type), rawData),
		String(context.type),
	);
}

async function readCampaignEntitiesForSessionCreate(
	context: AnyRecord,
): Promise<AnyRecord[]> {
	const state = context.state as AnyRecord;
	if (!state.campaignSlug) return [];
	return storage
		.listEntities(String(state.campaignSlug), String(context.type))
		.catch(() => []);
}

async function findCampaignCreateDuplicateForSession(
	context: AnyRecord,
	rawData: AnyRecord,
): Promise<AnyRecord | null> {
	const campaignEntities = await readCampaignEntitiesForSessionCreate(context);
	return findByIdentity(
		campaignEntities,
		buildDuplicateIdentity(String(context.type), rawData),
		String(context.type),
	);
}

function replaceDuplicateSessionEntity(
	context: AnyRecord,
	rawData: AnyRecord,
	duplicate: AnyRecord,
): AnyRecord | null {
	const payload = buildSessionEntityVersion(context, rawData, duplicate);
	if (!payload) return null;
	const state = context.state as AnyRecord;
	const type = String(context.type);
	const saved = replaceSessionEntity(
		state.sessionData as AnyRecord,
		type,
		duplicate,
		buildSessionEntityFromPayload(type, payload),
	);
	mapSessionEntityClientId(context, saved);
	addSessionEntityCreateWarning(
		context,
		"Replaced duplicate session",
		saved,
	);
	return { type, scope: "session", saved };
}

async function appendSessionEntityAndDeleteCampaignDuplicate(
	context: AnyRecord,
	saved: AnyRecord,
	duplicate: AnyRecord,
): Promise<void> {
	const list = context.list as AnyRecord[];
	const state = context.state as AnyRecord;
	list.push(saved);
	try {
		await storage.deleteEntity(
			String(state.campaignSlug),
			String(context.type),
			String(duplicate.slug),
		);
	} catch (error) {
		const index = list.indexOf(saved);
		if (index >= 0) list.splice(index, 1);
		throw error;
	}
}

async function moveDuplicateCampaignEntityToSession(
	context: AnyRecord,
	rawData: AnyRecord,
	duplicate: AnyRecord,
): Promise<AnyRecord | null> {
	const payload = buildSessionEntityVersion(context, rawData, duplicate);
	if (!payload) return null;
	const saved = buildSessionEntityFromPayload(String(context.type), payload);
	await appendSessionEntityAndDeleteCampaignDuplicate(context, saved, duplicate);
	mapSessionEntityClientId(context, saved);
	addSessionEntityCreateWarning(
		context,
		"Moved duplicate campaign",
		saved,
		" to session",
	);
	return { type: context.type, scope: "session", saved };
}

function createNewSessionEntity(
	context: AnyRecord,
	rawData: AnyRecord,
): AnyRecord | null {
	const type = String(context.type);
	const normalized = normalizeEntityPayload(
		type,
		rawData,
		null,
		context.options as AnyRecord,
	);
	if (!isValidEntityPayload(type, normalized)) return null;
	const saved = buildSessionEntityFromPayload(type, normalized);
	(context.list as AnyRecord[]).push(saved);
	mapSessionEntityClientId(context, saved);
	return { type, scope: "session", saved };
}

async function applySessionEntityCreate(
	context: AnyRecord,
): Promise<AnyRecord | null> {
	const rawData = createSessionEntityRawData(context.operation as AnyRecord);
	const sessionDuplicate = findSessionCreateDuplicate(context, rawData);
	if (sessionDuplicate) {
		return replaceDuplicateSessionEntity(context, rawData, sessionDuplicate);
	}
	const campaignDuplicate = await findCampaignCreateDuplicateForSession(
		context,
		rawData,
	);
	return campaignDuplicate
		? moveDuplicateCampaignEntityToSession(
				context,
				rawData,
				campaignDuplicate,
			)
		: createNewSessionEntity(context, rawData);
}

function applySessionEntityDelete(context: AnyRecord): AnyRecord | null {
	const existing = context.existing as AnyRecord | null;
	if (!existing) return null;
	const state = context.state as AnyRecord;
	const type = String(context.type);
	setSessionEntityList(
		state.sessionData as AnyRecord,
		type,
		(context.list as AnyRecord[]).filter((item) => item !== existing),
	);
	return {
		type,
		scope: "session",
		deleted: existing,
	};
}

function buildSessionEntityUpdate(context: AnyRecord): AnyRecord {
	const existing = context.existing as AnyRecord;
	const type = String(context.type);
	const raw = mergeEntityPatch(
		existing,
		operationPatch(context.operation as AnyRecord),
	);
	const normalized = normalizeEntityPayload(
		type,
		raw,
		existing,
		context.options as AnyRecord,
	);
	return {
		...existing,
		...normalized,
		id: existing.id,
		slug: existing.slug,
		imageUrl: existing.imageUrl ?? normalized.imageUrl ?? null,
	};
}

function applySessionEntityUpdate(context: AnyRecord): AnyRecord | null {
	const existing = context.existing as AnyRecord | null;
	if (!existing) return null;
	const state = context.state as AnyRecord;
	const saved = state.typedPlan
		? buildTypedEntityUpdate(context)
		: buildSessionEntityUpdate(context);
	const list = context.list as AnyRecord[];
	const index = list.indexOf(existing);
	list[index] = saved;
	return { type: context.type, scope: "session", saved };
}

const SESSION_ENTITY_OPERATION_HANDLERS = new Map<
	string,
	(context: AnyRecord) => Promise<AnyRecord | null> | AnyRecord | null
>([
	["create", applySessionEntityCreate],
	["update", applySessionEntityUpdate],
	["delete", applySessionEntityDelete],
]);

async function applySessionEntityOperation(
	state: AnyRecord,
	operation: AnyRecord,
	type: string,
	options: AnyRecord,
): Promise<AnyRecord | null> {
	if (!canApplySessionEntityOperation(state, operation, type)) return null;
	const context = getSessionEntityOperationContext(
		state,
		operation,
		type,
		options,
	);
	const handler = SESSION_ENTITY_OPERATION_HANDLERS.get(
		asText(operation.op).toLowerCase(),
	);
	return handler ? handler(context) : null;
}

function hasMoveScopeSession(state: AnyRecord): boolean {
	if (!state.sessionData) {
		(state.warnings as string[]).push("Skipped moveScope; no session target.");
		return false;
	}
	return true;
}

function readMoveScopes(operation: AnyRecord): { from: string; to: string } {
	return {
		from: asText(operation.from || operation.scope).toLowerCase(),
		to: asText(operation.to || operation.targetScope).toLowerCase(),
	};
}

function hasValidMoveScopes(
	state: AnyRecord,
	scopes: { from: string; to: string },
): boolean {
	if (!ENTITY_SCOPES.has(scopes.from) || !ENTITY_SCOPES.has(scopes.to)) {
		(state.warnings as string[]).push("Skipped moveScope with invalid scope.");
		return false;
	}
	return true;
}

function getMoveScopeContext(
	state: AnyRecord,
	operation: AnyRecord,
	type: string,
	options: AnyRecord,
): AnyRecord | null {
	if (!hasMoveScopeSession(state)) return null;
	const scopes = readMoveScopes(operation);
	if (!hasValidMoveScopes(state, scopes) || scopes.from === scopes.to) {
		return null;
	}
	return { state, operation, type, options, ...scopes };
}

function getMoveScopeTarget(
	context: AnyRecord,
	items: AnyRecord[],
): AnyRecord | null {
	const state = context.state as AnyRecord;
	return findByIdentity(
		items,
		getOperationTargetIdentity(
			context.operation,
			state.clientIdMap as Map<string, AnyRecord>,
		),
		String(context.type),
	);
}

function findMoveScopeDuplicate(
	context: AnyRecord,
	items: AnyRecord[],
	source: AnyRecord,
): AnyRecord | null {
	const type = String(context.type);
	return findByIdentity(
		items,
		buildDuplicateIdentity(type, source),
		type,
	);
}

function buildMoveScopePayload(
	context: AnyRecord,
	source: AnyRecord,
	duplicate: AnyRecord | null,
): AnyRecord {
	return mergeNewEntityVersion(
		String(context.type),
		source,
		duplicate || source,
		context.options as AnyRecord,
	);
}

function registerScopeMoveRollback(
	state: AnyRecord,
	rollback: () => Promise<void>,
): void {
	(state.scopeMoveRollbacks as Array<() => Promise<void>>).push(rollback);
}

function restoreSessionEntityAtIndex(
	context: AnyRecord,
	entity: AnyRecord,
	index: number,
): void {
	const state = context.state as AnyRecord;
	const type = String(context.type);
	registerScopeMoveRollback(state, async () => {
		const list = getSessionEntityList(state.sessionData as AnyRecord, type);
		if (list.includes(entity)) return;
		list.splice(Math.min(index, list.length), 0, entity);
	});
}

function rollbackCampaignEntityWrite(
	context: AnyRecord,
	duplicate: AnyRecord | null,
	saved: AnyRecord,
): void {
	const state = context.state as AnyRecord;
	const type = String(context.type);
	registerScopeMoveRollback(state, async () => {
		if (!duplicate) {
			await storage.deleteEntity(
				String(state.campaignSlug),
				type,
				String(saved.slug),
			);
			return;
		}
		await storage.writeEntity(
			String(state.campaignSlug),
			type,
			String(duplicate.slug),
			{ ...duplicate, slug: duplicate.slug },
		);
	});
}

function addMoveScopeDuplicateWarning(
	context: AnyRecord,
	scope: string,
	saved: AnyRecord,
): void {
	const state = context.state as AnyRecord;
	const type = String(context.type);
	(state.warnings as string[]).push(
		`Replaced duplicate ${scope} ${type} during moveScope with "${getEntityDisplayName(
			type,
			saved,
		)}".`,
	);
}

async function moveSessionEntityToCampaign(
	context: AnyRecord,
): Promise<AnyRecord | null> {
	const state = context.state as AnyRecord;
	const type = String(context.type);
	const sessionList = getSessionEntityList(state.sessionData as AnyRecord, type);
	const existing = getMoveScopeTarget(context, sessionList);
	if (!existing) return null;
	const campaignEntities = await storage.listEntities(
		String(state.campaignSlug),
		type,
	);
	const duplicate = findMoveScopeDuplicate(
		context,
		campaignEntities,
		existing,
	);
	const saved = await writeCampaignEntity(
		String(state.campaignSlug),
		type,
		buildMoveScopePayload(context, existing, duplicate),
		duplicate,
	);
	rollbackCampaignEntityWrite(context, duplicate, saved);
	restoreSessionEntityAtIndex(context, existing, sessionList.indexOf(existing));
	removeSessionEntity(state.sessionData as AnyRecord, type, existing);
	if (duplicate) {
		addMoveScopeDuplicateWarning(context, "campaign", saved);
	}
	return {
		type,
		moved: true,
		from: context.from,
		to: context.to,
		saved,
	};
}

function applyCampaignToSessionMutation(
	context: AnyRecord,
	payload: AnyRecord,
	duplicate: AnyRecord | null,
): { saved: AnyRecord; rollback: () => void } {
	const state = context.state as AnyRecord;
	const type = String(context.type);
	const list = getSessionEntityList(state.sessionData as AnyRecord, type);
	const saved = buildSessionEntityFromPayload(type, payload);
	if (!duplicate) {
		list.push(saved);
		return {
			saved,
			rollback: () => {
				const index = list.indexOf(saved);
				if (index >= 0) list.splice(index, 1);
			},
		};
	}
	const index = list.indexOf(duplicate);
	list[index] = saved;
	return {
		saved,
		rollback: () => {
			list[index] = duplicate;
		},
	};
}

function restoreDeletedCampaignEntity(
	context: AnyRecord,
	existing: AnyRecord,
): void {
	const state = context.state as AnyRecord;
	const type = String(context.type);
	registerScopeMoveRollback(state, async () => {
		await storage.writeEntity(
			String(state.campaignSlug),
			type,
			String(existing.slug),
			{ ...existing, slug: existing.slug },
		);
	});
}

async function moveCampaignEntityToSession(
	context: AnyRecord,
): Promise<AnyRecord | null> {
	const state = context.state as AnyRecord;
	const type = String(context.type);
	const campaignEntities = await storage.listEntities(
		String(state.campaignSlug),
		type,
	);
	const existing = getMoveScopeTarget(context, campaignEntities);
	if (!existing) return null;
	const sessionList = getSessionEntityList(state.sessionData as AnyRecord, type);
	const duplicate = findMoveScopeDuplicate(context, sessionList, existing);
	const mutation = applyCampaignToSessionMutation(
		context,
		buildMoveScopePayload(context, existing, duplicate),
		duplicate,
	);
	try {
		await storage.deleteEntity(
			String(state.campaignSlug),
			type,
			String(existing.slug),
		);
	} catch (error) {
		mutation.rollback();
		throw error;
	}
	restoreDeletedCampaignEntity(context, existing);
	registerScopeMoveRollback(state, async () => mutation.rollback());
	if (duplicate) {
		addMoveScopeDuplicateWarning(context, "session", mutation.saved);
	}
	return {
		type,
		moved: true,
		from: context.from,
		to: context.to,
		saved: mutation.saved,
	};
}

const MOVE_SCOPE_HANDLERS = new Map<
	string,
	(context: AnyRecord) => Promise<AnyRecord | null>
>([
	["session:campaign", moveSessionEntityToCampaign],
	["campaign:session", moveCampaignEntityToSession],
]);

async function applyMoveScopeOperation(
	state: AnyRecord,
	operation: AnyRecord,
	type: string,
	options: AnyRecord,
): Promise<AnyRecord | null> {
	const context = getMoveScopeContext(state, operation, type, options);
	if (!context) return null;
	const handler = MOVE_SCOPE_HANDLERS.get(`${context.from}:${context.to}`);
	return handler ? handler(context) : null;
}

const SCOPED_ENTITY_OPERATION_HANDLERS = new Map<
	string,
	(
		state: AnyRecord,
		operation: AnyRecord,
		type: string,
		options: AnyRecord,
	) => Promise<AnyRecord | null>
>([
	["campaign", applyCampaignEntityOperation],
	["session", applySessionEntityOperation],
]);

function isMoveScopeOperation(operation: AnyRecord): boolean {
	return asText(operation?.op).toLowerCase() === "movescope";
}

function getDefaultEntityOperationScope(state: AnyRecord, type: string): string {
	return type === "characters" ? "campaign" : String(state.defaultEntityScope);
}

function getScopedEntityOperationHandler(
	type: string,
	scope: string,
):
	| ((
			state: AnyRecord,
			operation: AnyRecord,
			type: string,
			options: AnyRecord,
	  ) => Promise<AnyRecord | null>)
	| undefined {
	const route = scope === "session" && type !== "characters"
		? "session"
		: "campaign";
	return SCOPED_ENTITY_OPERATION_HANDLERS.get(route);
}

function createEntityOperationRoute(
	state: AnyRecord,
	operation: AnyRecord,
): {
	type: string;
	handler: (
		state: AnyRecord,
		operation: AnyRecord,
		type: string,
		options: AnyRecord,
	) => Promise<AnyRecord | null>;
} | null {
	const type = entityTypeFromOperation(operation.entity);
	if (!type) return null;
	if (isMoveScopeOperation(operation)) {
		return { type, handler: applyMoveScopeOperation };
	}
	const defaultScope = getDefaultEntityOperationScope(state, type);
	const scope = operationScope(
		operation,
		defaultScope,
		state.clientIdMap as Map<string, AnyRecord>,
	);
	const handler = getScopedEntityOperationHandler(type, scope);
	return handler ? { type, handler } : null;
}

async function applyEntityOperation(
	state: AnyRecord,
	operation: AnyRecord,
	options: AnyRecord,
): Promise<AnyRecord | null> {
	const route = createEntityOperationRoute(state, operation);
	if (!route) return null;
	const primaryResult = await route.handler(state, operation, route.type, options);
	if (primaryResult) return primaryResult;
	if (isMoveScopeOperation(operation) || route.type === "characters") {
		return null;
	}
	const opName = asText(operation?.op).toLowerCase();
	if (opName !== "update" && opName !== "delete") {
		return null;
	}
	const defaultScope = getDefaultEntityOperationScope(state, route.type);
	const primaryScope = operationScope(
		operation,
		defaultScope,
		state.clientIdMap as Map<string, AnyRecord>,
	);
	const alternateScope =
		primaryScope === "session" && state.campaignSlug && state.campaignSlug !== "bestiary"
			? "campaign"
			: primaryScope === "campaign" && state.sessionData
				? "session"
				: "";
	if (!alternateScope) return null;
	const alternateHandler = getScopedEntityOperationHandler(route.type, alternateScope);
	return alternateHandler
		? alternateHandler(state, operation, route.type, options)
		: null;
}

function findScene(
	sessionData: AnyRecord,
	operation: AnyRecord,
	clientIdMap: Map<string, AnyRecord> | null = null,
): AnyRecord | null {
	const scenes = getSessionScenes(sessionData);
	const identity = getOperationTargetIdentity(operation, clientIdMap);
	const id = asText(identity.id);
	const exact = scenes.find((scene) => asText(scene.id) === id);
	if (exact) return exact;
	const nameNeedle = asText(identity.name || id).toLowerCase();
	if (!nameNeedle) return null;
	const titleMatches = scenes.filter(
		(scene) =>
			asText(scene?.name).toLowerCase() === nameNeedle ||
			asText(scene?.texts?.summary).toLowerCase() === nameNeedle,
	);
	return titleMatches.length === 1 ? titleMatches[0] : null;
}

function getSceneOperationContext(
	state: AnyRecord,
	operation: AnyRecord,
	options: AnyRecord,
): AnyRecord {
	const sessionData = state.sessionData as AnyRecord;
	return {
		state,
		operation,
		options,
		sessionData,
		scenes: getSessionScenes(sessionData),
	};
}

function applySceneDelete(context: AnyRecord): AnyRecord | null {
	const { state, operation, sessionData, scenes } = context as {
		state: AnyRecord;
		operation: AnyRecord;
		sessionData: AnyRecord;
		scenes: AnyRecord[];
	};
	const existing = findScene(
		sessionData,
		operation,
		state.clientIdMap as Map<string, AnyRecord>,
	);
	if (!existing) return null;
	(sessionData.data as AnyRecord).scenes = scenes.filter(
		(scene) => scene !== existing,
	);
	return { type: "scene", deleted: existing };
}

function sanitizeSceneCreateData(
	data: AnyRecord,
	permissions: AnyRecord,
): AnyRecord {
	return permissions.allowEncounters === false
		? { ...data, encounterId: "", encounterClientId: "" }
		: data;
}

function registerSceneClientId(
	clientIdMap: Map<string, AnyRecord>,
	operation: AnyRecord,
	scene: AnyRecord,
): void {
	if (!operation.clientId) return;
	clientIdMap.set(asText(operation.clientId), {
		entity: "scene",
		scope: "session",
		id: scene.id,
	});
}

function applySceneCreate(context: AnyRecord): AnyRecord | null {
	const { state, operation, options, scenes } = context as {
		state: AnyRecord;
		operation: AnyRecord;
		options: AnyRecord;
		scenes: AnyRecord[];
	};
	const safeData = sanitizeSceneCreateData(
		operationData(operation),
		state.permissions as AnyRecord,
	);
	if (state.typedPlan) validateTypedSceneEncounter(state, safeData);
	const saved = normalizeScene(
		safeData,
		null,
		state.clientIdMap as Map<string, AnyRecord>,
		options,
	);
	if (!hasSceneContent(saved)) {
		state.warnings.push("Skipped empty scene create.");
		return null;
	}
	scenes.push(saved);
	queuePendingSceneEncounterLink(state, saved, safeData);
	registerSceneClientId(state.clientIdMap, operation, saved);
	return { type: "scene", saved };
}

function getScenePatchTexts(patch: AnyRecord): AnyRecord {
	return patch.texts && typeof patch.texts === "object"
		? (patch.texts as AnyRecord)
		: {};
}

function buildSceneUpdateData(
	existing: AnyRecord,
	patch: AnyRecord,
): AnyRecord {
	return {
		...existing,
		...patch,
		texts: {
			...((existing.texts as AnyRecord) || {}),
			...getScenePatchTexts(patch),
		},
		id: existing.id,
		imageUrl: existing.imageUrl ?? patch.imageUrl ?? null,
	};
}

function sanitizeSceneUpdateData(
	raw: AnyRecord,
	existing: AnyRecord,
	permissions: AnyRecord,
): AnyRecord {
	return permissions.allowEncounters === false
		? { ...raw, encounterId: existing.encounterId || "" }
		: raw;
}

function replaceScene(
	scenes: AnyRecord[],
	existing: AnyRecord,
	saved: AnyRecord,
): void {
	const index = scenes.indexOf(existing);
	scenes[index] = saved;
}

function validateTypedSceneEncounter(state: AnyRecord, data: AnyRecord): void {
	const id = asText(data.encounterId);
	if (
		id &&
		!findEncounterById(
			getSessionEncounters(state.sessionData as AnyRecord),
			id,
		)
	) {
		throw invalidAiPlan("The encounter does not belong to the selected session.");
	}
}

function projectTypedSceneUpdate(
	existing: AnyRecord,
	patch: AnyRecord,
	normalized: AnyRecord,
): AnyRecord {
	const next: AnyRecord = { ...existing };
	if (patch.texts) {
		const textsObj = patch.texts as AnyRecord;
		const normTexts = normalized.texts as AnyRecord;
		const texts: Array<[string, unknown]> = Object.keys(textsObj).map(
			(field) => [field, normTexts[field]],
		);
		next.texts = {
			...((existing.texts as AnyRecord) || {}),
			...Object.fromEntries(texts),
		};
	}
	for (const field of ["notes", "npcs"]) {
		if (hasOwn(patch, field)) next[field] = normalized[field];
	}
	if (hasOwn(patch, "encounterId") || hasOwn(patch, "encounterClientId")) {
		next.encounterId = normalized.encounterId;
	}
	return next;
}

function applySceneUpdate(context: AnyRecord): AnyRecord | null {
	const { state, operation, options, sessionData, scenes } = context as {
		state: AnyRecord;
		operation: AnyRecord;
		options: AnyRecord;
		sessionData: AnyRecord;
		scenes: AnyRecord[];
	};
	const patch = operationPatch(operation);
	if (state.typedPlan) validateTypedSceneEncounter(state, patch);
	const existing = findScene(
		sessionData,
		operation,
		state.clientIdMap as Map<string, AnyRecord>,
	);
	if (!existing) return null;
	const raw = buildSceneUpdateData(existing, patch);
	const safeRaw = sanitizeSceneUpdateData(
		raw,
		existing,
		state.permissions as AnyRecord,
	);
	const normalized = normalizeScene(
		safeRaw,
		existing,
		state.clientIdMap as Map<string, AnyRecord>,
		options,
	);
	const saved = state.typedPlan
		? projectTypedSceneUpdate(existing, patch, normalized)
		: normalized;
	replaceScene(scenes, existing, saved);
	queuePendingSceneEncounterLink(state, saved, safeRaw);
	return { type: "scene", saved };
}

const SCENE_OPERATION_HANDLERS = new Map<
	string,
	(context: AnyRecord) => AnyRecord | null
>([
	["create", applySceneCreate],
	["update", applySceneUpdate],
	["delete", applySceneDelete],
]);

function applySceneOperation(
	state: AnyRecord,
	operation: AnyRecord,
	options: AnyRecord,
): AnyRecord | null {
	if (!state.sessionData) {
		(state.warnings as string[]).push(
			`Skipped scene ${operation.op}; no session target.`,
		);
		return null;
	}
	const operationName = asText(operation.op).toLowerCase();
	const handler = SCENE_OPERATION_HANDLERS.get(operationName);
	return handler
		? handler(getSceneOperationContext(state, operation, options))
		: null;
}

function canApplyEncounterOperation(
	state: AnyRecord,
	operation: AnyRecord,
): boolean {
	if (!state.sessionData) {
		(state.warnings as string[]).push(
			`Skipped encounter ${operation.op}; no session target.`,
		);
		return false;
	}
	if ((state.permissions as AnyRecord).allowEncounters === false) {
		(state.warnings as string[]).push(
			`Skipped encounter ${operation.op}; encounter generation disabled.`,
		);
		return false;
	}
	return true;
}

function getEncounterOperationTargetId(
	state: AnyRecord,
	operation: AnyRecord,
): string {
	if (state.typedPlan && operation.targetClientId) {
		return asText(
			(state.clientIdMap as Map<string, AnyRecord>).get(
				String(operation.targetClientId),
			)?.id,
		);
	}
	return asText(operation.id || operation.targetId || state.encounterId);
}

function findEncounterById(
	encounters: AnyRecord[],
	id: string,
): AnyRecord | null {
	if (!id) return null;
	const exact = encounters.find((encounter) => asText(encounter.id) === id);
	if (exact) return exact;
	const needle = id.toLowerCase();
	const nameMatches = encounters.filter(
		(encounter) => asText(encounter?.name).toLowerCase() === needle,
	);
	return nameMatches.length === 1 ? nameMatches[0] : null;
}

async function prepareEncounterOperationContext(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<AnyRecord> {
	const encounters = getSessionEncounters(state.sessionData as AnyRecord);
	const targetId = getEncounterOperationTargetId(state, operation);
	const campaignNpcs =
		state.campaignSlug && state.campaignSlug !== "bestiary"
			? await storage.listEntities(String(state.campaignSlug), "npc").catch(() => [])
			: [];
	return {
		state,
		operation,
		sessionData: state.sessionData,
		encounters,
		campaignNpcs,
		existing: findEncounterById(encounters, targetId),
		bestiaryIndex: await storage.getBestiaryIndex(),
	};
}

function applyEncounterDelete(context: AnyRecord): AnyRecord | null {
	if (!context.existing) return null;
	const sessionData = context.sessionData as AnyRecord;
	(sessionData.data as AnyRecord).encounters = (
		context.encounters as AnyRecord[]
	).filter((encounter) => encounter !== context.existing);
	return { type: "encounter", deleted: context.existing };
}

function getEncounterCreateRequest(context: AnyRecord): {
	clientId: string;
	data: AnyRecord;
	fallbackName: string;
} | null {
	const { state, operation, encounters } = context as {
		state: AnyRecord;
		operation: AnyRecord;
		encounters: AnyRecord[];
	};
	const clientId = asText(operation.clientId);
	const data = operationData(operation);
	if (state.typedPlan && (data.sceneId || data.sceneClientId)) {
		const scene = findScene(
			state.sessionData as AnyRecord,
			{
				id: data.sceneId,
				targetClientId: data.sceneClientId,
			},
			state.clientIdMap as Map<string, AnyRecord>,
		);
		if (!scene) {
			throw invalidAiPlan("The scene does not belong to the selected session.");
		}
		if (asText(scene.encounterId)) {
			throw invalidAiPlan("The scene already has a linked encounter.");
		}
	}
	const fallbackName = `Encounter ${encounters.length + 1}`;
	const name = asText(data.name) || fallbackName;
	if (!clientId) {
		(state.warnings as string[]).push(
			`Skipped encounter create "${name}"; new encounters must use clientId and be linked from a scene with encounterClientId.`,
		);
		return null;
	}
	if (!(state.linkedEncounterClientIds as Set<string>).has(clientId)) {
		(state.warnings as string[]).push(
			`Skipped encounter create "${name}" without matching scene encounterClientId "${clientId}".`,
		);
		return null;
	}
	return { clientId, data, fallbackName };
}

function registerCreatedEncounter(
	state: AnyRecord,
	clientId: string,
	encounter: AnyRecord,
): void {
	(state.createdEncounterIds as Set<unknown>).add(encounter.id);
	(state.clientIdMap as Map<string, AnyRecord>).set(clientId, {
		entity: "encounter",
		scope: "session",
		id: encounter.id,
	});
}

function resolveTypedEncounterParticipants(
	context: AnyRecord,
	input: unknown,
	previous: AnyRecord[] = [],
): unknown {
	if (!Array.isArray(input)) return input;
	const { state, bestiaryIndex } = context as {
		state: AnyRecord;
		bestiaryIndex: Map<string, AnyRecord>;
	};
	const seenInstanceIds = new Set<string>();
	return (input as AnyRecord[]).map((entry) => {
		if (entry.instanceId !== undefined) {
			const matched = previous.find(
				(participant) =>
					asText(participant.instanceId) === asText(entry.instanceId),
			);
			if (!matched) {
				throw invalidAiPlan(
					"The participant instance does not belong to this encounter.",
				);
			}
			const key = asText(matched.instanceId);
			if (seenInstanceIds.has(key)) {
				throw invalidAiPlan(
					"Duplicate participant instanceId in encounter update.",
				);
			}
			seenInstanceIds.add(key);
			if (entry.npcClientId !== undefined) {
				throw invalidAiPlan(
					"Existing encounter participants cannot rebind npcClientId.",
				);
			}
			if (
				entry.npcId !== undefined &&
				asText(entry.npcId) !== asText(matched.npcId)
			) {
				throw invalidAiPlan(
					"Existing encounter participants cannot change npcId.",
				);
			}
			return entry;
		}
		const name = asText(entry.monsterName || entry.name);
		let bestiaryEntry: AnyRecord | null = null;
		if (entry.bestiaryId !== undefined) {
			if (
				entry.source &&
				String(entry.source).trim().toUpperCase() !== "CUSTOM"
			) {
				throw invalidAiPlan("bestiaryId can only be used with source CUSTOM.");
			}
			bestiaryEntry = findBestiaryMonsterById(bestiaryIndex, entry.bestiaryId);
			if (!bestiaryEntry) {
				throw new MissingBestiaryCreature(name, "CUSTOM", asText(entry.bestiaryId));
			}
		} else if (entry.source) {
			bestiaryEntry =
				bestiaryIndex.get(
					`${name.toLowerCase()}|${String(entry.source).trim().toUpperCase()}`,
				) || null;
			if (!bestiaryEntry) {
				throw new MissingBestiaryCreature(name, asText(entry.source));
			}
		} else {
			const matches = findBestiaryMonstersByName(bestiaryIndex, name);
			if (matches.length === 0) {
				throw new MissingBestiaryCreature(name, asText(entry.source));
			}
			if (matches.length > 1) {
				throw invalidAiPlan(
					`Ambiguous Bestiary monster "${name}": multiple sources exist (${matches.map((m) => m.source).join(", ")}). Specify source (or bestiaryId for a CUSTOM monster).`,
				);
			}
			bestiaryEntry = matches[0];
		}
		const customBestiaryMeta =
			bestiaryEntry.source === "CUSTOM" && bestiaryEntry.id != null
				? { bestiaryId: bestiaryEntry.id }
				: {};
		if (entry.npcClientId === undefined && entry.npcId === undefined) {
			return {
				...entry,
				...customBestiaryMeta,
				source: bestiaryEntry.source,
				monsterName: bestiaryEntry.name,
				[TYPED_BESTIARY_SOURCE]: true,
			};
		}
		const id =
			entry.npcClientId === undefined
				? entry.npcId
				: (state.clientIdMap as Map<string, AnyRecord>).get(
						String(entry.npcClientId),
					)?.id;
		const npcs = (state.sessionData as AnyRecord)?.data?.npcs as
			| AnyRecord[]
			| undefined;
		const campaignNpcs = context.campaignNpcs as AnyRecord[] | undefined;
		const npc =
			id === undefined
				? null
				: findByIdentity(npcs, { id }, "npc") ||
					findByIdentity(campaignNpcs, { id }, "npc");
		if (!npc) {
			throw invalidAiPlan(
				"The encounter NPC does not belong to this session.",
			);
		}
		return {
			...entry,
			...customBestiaryMeta,
			source: bestiaryEntry.source,
			monsterName: bestiaryEntry.name,
			npcId: npc.id,
			name: entry.name || getCharacterDisplayName(npc),
			[TYPED_BESTIARY_SOURCE]: true,
		};
	});
}

async function applyEncounterCreate(context: AnyRecord): Promise<AnyRecord | null> {
	const request = getEncounterCreateRequest(context);
	if (!request) return null;
	const state = context.state as AnyRecord;
	const normalized = normalizeEncounterFromAi(
		state.typedPlan
			? {
					...request.data,
					monsters: resolveTypedEncounterParticipants(
						context,
						request.data.monsters,
					),
				}
			: request.data,
		context.bestiaryIndex as Map<string, AnyRecord>,
		request.fallbackName,
	);
	const saved: AnyRecord = {
		id: makeId(),
		name: normalized.name,
		monsters: [...normalized.monsters, ...encounterPlayers(await storage.listEntities(String(state.campaignSlug), "characters"))],
	};
	if (request.data.board && typeof request.data.board === "object" && !Array.isArray(request.data.board)) {
		saved.dmBoard = await buildInitialEncounterBoard(
			state,
			saved,
			request.data.board as AnyRecord,
			context.bestiaryIndex as Map<string, AnyRecord>,
		);
	}
	(context.encounters as AnyRecord[]).push(saved);
	registerCreatedEncounter(state, request.clientId, saved);
	return { type: "encounter", saved };
}

function isMonsterEntryObject(value: unknown): value is AnyRecord {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

type MonsterMatchPredicate = (entry: AnyRecord, existing: AnyRecord) => boolean;

function getMonsterMatchingPredicates(): MonsterMatchPredicate[] {
	return [
		(entry, existing) => {
			const reqInstanceId = asText(entry.instanceId);
			return Boolean(
				reqInstanceId && asText(existing.instanceId) === reqInstanceId,
			);
		},
		(entry, existing) => {
			const reqId = asText(entry.id);
			return Boolean(reqId && asText(existing.id) === reqId);
		},
		(entry, existing) => {
			if (existing.participantType === "character") return false;
			const lookupName = getMonsterLookupName(entry).toLowerCase();
			if (!lookupName) return false;
			const existingBaseName = asText(
				existing.bestiaryRef?.name ||
					existing.originalBestiaryName ||
					existing.name,
			).toLowerCase();
			const existingDisplayName = asText(existing.name).toLowerCase();
			const reqDisplayName = asText(entry.name).toLowerCase();
			if (asText(entry.monsterName)) {
				if (existingBaseName !== lookupName) return false;
				return !reqDisplayName || existingDisplayName === reqDisplayName;
			}
			return (
				existingDisplayName === lookupName || existingBaseName === lookupName
			);
		},
		(entry, existing) => {
			if (existing.participantType === "character") return false;
			const lookupName = getMonsterLookupName(entry).toLowerCase();
			if (!lookupName) return false;
			const existingBaseName = asText(
				existing.bestiaryRef?.name || existing.originalBestiaryName,
			).toLowerCase();
			return Boolean(existingBaseName && existingBaseName === lookupName);
		},
	];
}

const ENCOUNTER_COMPOSITION_META_KEYS = new Set([
	"bestiaryId",
	"bestiaryRef",
	"bestiaryMissing",
	"nameOverride",
	"initiative",
	"encounterConditions",
	"npcClientId",
	"npcId",
	"id",
	"instanceId",
	"monsterName",
	"name",
	"source",
	"originalBestiaryName",
	"participantType",
	"_localOverride",
	"currentHp",
	"hit_points",
	"armor_class",
	"imageUrl",
	"count",
	"quantity",
]);

function extractEncounterMonsterStatPatch(entry: unknown): AnyRecord | null {
	if (!isMonsterEntryObject(entry)) return null;
	const patch: AnyRecord = {};
	let hasStatFields = false;
	for (const key of Object.keys(entry)) {
		if (ENCOUNTER_COMPOSITION_META_KEYS.has(key)) continue;
		patch[key] = entry[key];
		hasStatFields = true;
	}
	if (!hasStatFields) return null;
	const nextName = asText(entry.name);
	if (nextName) patch.name = nextName;
	return patch;
}

function reconcileEncounterMonsters(
	requestedMonsters: AnyRecord[],
	existingMonsters: unknown,
	bestiaryIndex: Map<string, AnyRecord>,
	{
		allowEncounterCreatureEditing = false,
		requireInstanceId = false,
	}: { allowEncounterCreatureEditing?: boolean; requireInstanceId?: boolean } = {},
): AnyRecord[] {
	const existingList = Array.isArray(existingMonsters)
		? (existingMonsters as AnyRecord[])
		: [];
	const usedExistingIndices = new Set<number>();
	const matchedByRequestIndex: Array<AnyRecord | null> = new Array(
		requestedMonsters.length,
	).fill(null);

	const predicates = getMonsterMatchingPredicates();
	for (const predicate of requireInstanceId
		? predicates.slice(0, 1)
		: predicates) {
		for (let reqIndex = 0; reqIndex < requestedMonsters.length; reqIndex += 1) {
			if (matchedByRequestIndex[reqIndex]) continue;
			const entry = requestedMonsters[reqIndex];
			if (!isMonsterEntryObject(entry)) continue;
			for (let exIndex = 0; exIndex < existingList.length; exIndex += 1) {
				if (usedExistingIndices.has(exIndex)) continue;
				const candidate = existingList[exIndex];
				if (!isMonsterEntryObject(candidate)) continue;
				if (predicate(entry, candidate)) {
					usedExistingIndices.add(exIndex);
					matchedByRequestIndex[reqIndex] = candidate;
					break;
				}
			}
		}
	}

	return requestedMonsters
		.map((entry, reqIndex) => {
			const matched = matchedByRequestIndex[reqIndex];
			if (matched) {
				const nextName = asText(entry?.name);
				if (
					allowEncounterCreatureEditing &&
					matched.participantType !== "character"
				) {
					const statPatch = extractEncounterMonsterStatPatch(entry);
					if (statPatch) {
						const edited = buildEditedEncounterCreature(
							matched,
							statPatch,
							bestiaryIndex,
						);
						if (edited) return edited;
					}
				}
				if (
					matched.bestiaryRef &&
					nextName &&
					nextName !== asText(matched.name)
				) {
					return setLinkedParticipantName(matched, nextName);
				}
				return {
					...matched,
					...(nextName ? { name: nextName } : {}),
				};
			}
			return buildMonsterInstance(entry, bestiaryIndex);
		})
		.filter((item): item is AnyRecord => Boolean(item));
}

function applyEncounterUpdate(context: AnyRecord): AnyRecord | null {
	const existing = context.existing as AnyRecord | null;
	if (!existing) return null;
	const state = context.state as AnyRecord;
	const patch = operationPatch(context.operation as AnyRecord);
	const fallbackName = String(existing.name || "Encounter");
	const nextName = hasOwn(patch, "name")
		? asText(patch.name) || fallbackName
		: fallbackName;
	existing.name = nextName;
	if (Array.isArray(patch.monsters)) {
		existing.monsters = autoNumberDuplicateEncounterMonsters(
			reconcileEncounterMonsters(
				(state.typedPlan
					? resolveTypedEncounterParticipants(
							context,
							patch.monsters,
							(existing.monsters as AnyRecord[]) || [],
						)
					: patch.monsters) as AnyRecord[],
				existing.monsters,
				context.bestiaryIndex as Map<string, AnyRecord>,
				{
					allowEncounterCreatureEditing:
						(state.permissions as AnyRecord)
							.allowEncounterCreatureEditing !== false,
					requireInstanceId: Boolean(state.typedPlan),
				},
			),
		);
	}
	return { type: "encounter", saved: existing };
}

const ENCOUNTER_OPERATION_HANDLERS = new Map<
	string,
	(context: AnyRecord) => AnyRecord | null | Promise<AnyRecord | null>
>([
	["create", applyEncounterCreate],
	["update", applyEncounterUpdate],
	["delete", applyEncounterDelete],
]);

async function applyEncounterOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<AnyRecord | null> {
	if (!canApplyEncounterOperation(state, operation)) return null;
	const context = await prepareEncounterOperationContext(state, operation);
	const operationName = asText(operation.op).toLowerCase();
	const handler = ENCOUNTER_OPERATION_HANDLERS.get(operationName);
	return handler ? handler(context) : null;
}

const ENCOUNTER_CREATURE_PROTECTED_FIELDS = Object.freeze([
	"bestiaryId",
	"bestiaryRef",
	"bestiaryMissing",
	"nameOverride",
	"initiative",
	"encounterConditions",
	"npcId",
	"id",
	"instanceId",
	"source",
	"originalBestiaryName",
	"participantType",
	"_localOverride",
	"currentHp",
	"imageUrl",
]);

function resolveEncounterForCreature(
	state: AnyRecord,
	operation: AnyRecord,
): AnyRecord | null {
	const encounters = getSessionEncounters(state.sessionData as AnyRecord);
	const explicitId = asText(
		(state.typedPlan && operation.encounterId) || state.encounterId,
	);
	if (explicitId) {
		return findEncounterById(encounters, explicitId);
	}
	const targetId = getEncounterCreatureTargetId(operation);
	if (!targetId) return null;
	const byInstance = encounters.filter((encounter) => {
		const monsters = Array.isArray(encounter?.monsters)
			? (encounter.monsters as AnyRecord[])
			: [];
		return monsters.some((monster) =>
			isEncounterCreatureTarget(monster, targetId),
		);
	});
	if (byInstance.length === 1) return byInstance[0];
	if (byInstance.length > 1) return null;

	const needle = targetId.toLowerCase();
	const byName = encounters.filter((encounter) => {
		const monsters = Array.isArray(encounter?.monsters)
			? (encounter.monsters as AnyRecord[])
			: [];
		return monsters.some(
			(monster) =>
				monster?.participantType !== "character" &&
				asText(monster?.name).toLowerCase() === needle,
		);
	});
	return byName.length === 1 ? byName[0] : null;
}

function canApplyEncounterCreatureOperation(
	state: AnyRecord,
	operation: AnyRecord,
): boolean {
	if (!state.sessionData) {
		(state.warnings as string[]).push(
			`Skipped encounter creature ${operation.op}; no session target.`,
		);
		return false;
	}
	if ((state.permissions as AnyRecord).allowEncounterCreatureEditing !== true) {
		(state.warnings as string[]).push(
			`Skipped encounter creature ${operation.op}; creature editing disabled.`,
		);
		return false;
	}
	const hasExplicitEncounter = Boolean(
		asText((state.typedPlan && operation.encounterId) || state.encounterId),
	);
	if (!hasExplicitEncounter && !resolveEncounterForCreature(state, operation)) {
		(state.warnings as string[]).push(
			`Skipped encounter creature ${operation.op}; no encounter target.`,
		);
		return false;
	}
	return true;
}

function getEncounterCreatureTargetId(operation: AnyRecord): string {
	return firstIdentityText(
		operation.id,
		operation.targetId,
		operation.instanceId,
	);
}

function isEncounterCreatureTarget(
	monster: AnyRecord,
	targetId: string,
): boolean {
	return (
		monster?.participantType !== "character" &&
		asText(monster?.instanceId) === targetId
	);
}

function isEncounterCreatureIdFallbackTarget(
	monster: AnyRecord,
	targetId: string,
): boolean {
	return (
		monster?.participantType !== "character" &&
		asText(monster?.id) === targetId
	);
}

function getEncounterCreaturePatch(operation: AnyRecord): AnyRecord {
	const patch = { ...operationPatch(operation) };
	for (const key of ENCOUNTER_CREATURE_PROTECTED_FIELDS) delete patch[key];
	return patch;
}

function parseEncounterCreatureHpAverage(monster: AnyRecord): number {
	if (!monster.hp || typeof monster.hp !== "object") return NaN;
	return Number.parseInt(String((monster.hp as AnyRecord).average), 10);
}

function getEncounterCreatureMaxHp(
	monster: AnyRecord = {},
	fallback: unknown = 0,
): number {
	const values = [
		parseEncounterCreatureHpAverage(monster),
		Number.parseInt(String(monster.hit_points), 10),
		Number.parseInt(String(fallback), 10),
	];
	const result = values.find(Number.isFinite);
	return result === undefined ? 0 : result;
}

function getEncounterCreatureCurrentHp(
	monster: AnyRecord,
	nextMaxHp: number,
): number {
	const currentHp = Number.parseInt(String(monster.currentHp), 10);
	return Number.isFinite(currentHp)
		? Math.min(currentHp, nextMaxHp || currentHp)
		: nextMaxHp;
}

function buildEditedEncounterCreature(
	monster: AnyRecord,
	patch: AnyRecord,
	bestiaryIndex: Map<string, AnyRecord>,
): AnyRecord | null {
	const linked = monster.bestiaryRef as AnyRecord | undefined;
	if (linked) {
		if (Object.keys(patch).every((key) => key === "name")) {
			const nextName = asText(patch.name);
			return nextName ? setLinkedParticipantName(monster, nextName) : monster;
		}
		const [source] = resolveBestiaryRefs([linked], bestiaryIndex);
		if (!source) {
			throw new MissingBestiaryCreature(asText(linked.name), asText(linked.source));
		}
		monster = hydrateBestiaryParticipant(
			monster,
			source,
		);
		const normalizedSource = normalizeCustomMonster(monster);
		const normalizedPreview = normalizeCustomMonster({
			...monster,
			...patch,
			id: monster.id,
			name: patch.name || monster.name,
		});
		const onlyNameOrNoop = Object.keys(patch).every(
			(key) =>
				key === "name" ||
				JSON.stringify(patch[key]) === JSON.stringify(monster[key]) ||
				(normalizedSource &&
					normalizedPreview &&
					hasOwn(normalizedSource, key) &&
					hasOwn(normalizedPreview, key) &&
					JSON.stringify(normalizedPreview[key]) ===
						JSON.stringify(normalizedSource[key])),
		);
		if (onlyNameOrNoop) {
			const updated =
				hasOwn(patch, "name") && asText(patch.name)
					? setLinkedParticipantName(monster, patch.name)
					: monster;
			return compactBestiaryParticipant(updated);
		}
		monster = localizeBestiaryParticipant(monster);
	}
	const normalized = normalizeCustomMonster({
		...monster,
		...patch,
		id: monster.id,
		name: patch.name || monster.name,
	});
	if (!normalized) return null;
	const nextMaxHp =
		linked && !hasOwn(patch, "hp")
			? getEncounterCreatureMaxHp(
					{ hit_points: patch.hit_points },
					monster.hit_points,
				)
			: getEncounterCreatureMaxHp(normalized, monster.hit_points);
	const editedMonster: AnyRecord = {
		...(linked
			? mergeEncounterStatPatch(monster, patch, normalized)
			: normalized),
		instanceId: monster.instanceId,
		source: monster.source,
		originalBestiaryName:
			monster.originalBestiaryName ||
			normalized.originalBestiaryName ||
			normalized.name,
		_localOverride: true,
		currentHp: getEncounterCreatureCurrentHp(monster, nextMaxHp),
		hit_points: nextMaxHp,
	};
	for (const key of ["id", "participantType", "imageUrl", "npcId"]) {
		if (hasOwn(monster, key)) editedMonster[key] = monster[key];
	}
	if (linked && hasOwn(patch, "ac")) {
		editedMonster.armor_class = getOfficialMonsterArmorClass(editedMonster);
	}
	return editedMonster;
}

function replaceEncounterCreatureTargets(
	monsters: AnyRecord[],
	targetId: string,
	patch: AnyRecord,
	requireInstanceId: boolean,
	bestiaryIndex: Map<string, AnyRecord>,
): { nextMonsters: AnyRecord[]; saved: AnyRecord | null } {
	const hasInstanceMatch = monsters.some((monster) =>
		isEncounterCreatureTarget(monster, targetId),
	);
	let isMatch: (monster: AnyRecord, targetId: string) => boolean =
		requireInstanceId || hasInstanceMatch
			? isEncounterCreatureTarget
			: isEncounterCreatureIdFallbackTarget;
	if (!hasInstanceMatch && targetId) {
		const hasFallbackIdMatch =
			!requireInstanceId &&
			monsters.some((monster) => isEncounterCreatureIdFallbackTarget(monster, targetId));
		if (!hasFallbackIdMatch) {
			const needle = targetId.toLowerCase();
			const nameMatches = monsters.filter(
				(monster) =>
					monster?.participantType !== "character" &&
					asText(monster?.name).toLowerCase() === needle,
			);
			if (nameMatches.length === 1) {
				const matchedRef = nameMatches[0];
				isMatch = (monster) => monster === matchedRef;
			}
		}
	}
	let saved: AnyRecord | null = null;
	const nextMonsters = monsters.map((monster) => {
		if (!isMatch(monster, targetId)) return monster;
		const nextMonster = buildEditedEncounterCreature(
			monster,
			patch,
			bestiaryIndex,
		);
		if (!nextMonster) return monster;
		saved ||= nextMonster;
		return nextMonster;
	});
	return { nextMonsters, saved };
}

async function applyEncounterCreatureUpdate(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<AnyRecord | null> {
	const encounter = resolveEncounterForCreature(state, operation);
	const targetId = getEncounterCreatureTargetId(operation);
	const patch = getEncounterCreaturePatch(operation);
	if (!encounter || !targetId || Object.keys(patch).length === 0) return null;
	const monsters = Array.isArray(encounter.monsters)
		? (encounter.monsters as AnyRecord[])
		: [];
	const bestiaryIndex =
		monsters.some((monster) => monster?.bestiaryRef) &&
		Object.keys(patch).some((key) => key !== "name")
			? await storage.getBestiaryIndex()
			: new Map<string, AnyRecord>();
	const replacement = replaceEncounterCreatureTargets(
		monsters,
		targetId,
		patch,
		Boolean(state.typedPlan),
		bestiaryIndex,
	);
	if (!replacement.saved) return null;
	encounter.monsters = replacement.nextMonsters;
	return { type: "encounter-creature", saved: replacement.saved };
}

function applyEncounterCreatureOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<AnyRecord | null> | null {
	if (!canApplyEncounterCreatureOperation(state, operation)) return null;
	return asText(operation.op).toLowerCase() === "update"
		? applyEncounterCreatureUpdate(state, operation)
		: null;
}

async function ensureCampaignEntityCache(
	state: AnyRecord,
	type: string,
): Promise<AnyRecord[]> {
	const cache = state.campaignEntityCache as Map<string, AnyRecord[]>;
	if (!cache.has(type)) {
		cache.set(
			type,
			await storage.listEntities(String(state.campaignSlug), type),
		);
	}
	return cache.get(type) || [];
}

function getNoteTargetScope(
	state: AnyRecord,
	operation: AnyRecord,
	type: string,
): string {
	if (!type) return "";
	return operationScope(
		operation,
		type === "characters" ? "campaign" : String(state.defaultEntityScope),
		state.clientIdMap as Map<string, AnyRecord>,
	);
}

async function prepareNoteTargetContext(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<{
	entity: string;
	type: string;
	scope: string;
	identity: { id: unknown; slug: unknown; name: unknown };
}> {
	const entity = asText(operation.entity).toLowerCase();
	const type = entityTypeFromOperation(entity);
	if (type) await ensureCampaignEntityCache(state, type);
	return {
		entity,
		type,
		scope: getNoteTargetScope(state, operation, type),
		identity: getOperationTargetIdentity(
			operation,
			state.clientIdMap as Map<string, AnyRecord>,
		),
	};
}

const DIRECT_NOTE_TARGET_READERS = new Map<
	string,
	(state: AnyRecord, operation: AnyRecord) => AnyRecord | null
>([
	["campaign", (state) => (state.campaignMeta as AnyRecord) || null],
	[
		"session",
		(state) =>
			((state.sessionData as AnyRecord | null)?.data as AnyRecord) || null,
	],
	[
		"scene",
		(state, operation) =>
			state.sessionData
				? findScene(
						state.sessionData as AnyRecord,
						operation,
						state.clientIdMap as Map<string, AnyRecord>,
					)
				: null,
	],
]);

function getSessionEntityNoteTarget(
	state: AnyRecord,
	context: AnyRecord,
): AnyRecord | null {
	if (!state.sessionData) return null;
	const list = getSessionEntityList(
		state.sessionData as AnyRecord,
		String(context.type),
	);
	return findByIdentity(list, context.identity, String(context.type));
}

function getCampaignEntityNoteTarget(
	state: AnyRecord,
	context: AnyRecord,
): AnyRecord | null {
	const cached =
		(state.campaignEntityCache as Map<string, AnyRecord[]>).get(
			String(context.type),
		) || [];
	return findByIdentity(cached, context.identity, String(context.type));
}

function resolveNoteTarget(
	state: AnyRecord,
	operation: AnyRecord,
	context: AnyRecord,
): AnyRecord | null {
	const directReader = DIRECT_NOTE_TARGET_READERS.get(String(context.entity));
	if (directReader) return directReader(state, operation);
	if (!context.type) return null;
	if (context.scope === "session" && context.type !== "characters") {
		return getSessionEntityNoteTarget(state, context);
	}
	return getCampaignEntityNoteTarget(state, context);
}

const NOTE_MUTATION_HANDLERS = new Map<
	string,
	(
		target: AnyRecord,
		operation: AnyRecord,
		options: AnyRecord,
	) => AnyRecord | null
>([
	[
		"appendnote",
		(target, operation, options) =>
			appendNote(
				target,
				operation.note || operationData(operation),
				options,
			),
	],
	[
		"updatenote",
		(target, operation, options) =>
			updateNote(
				target,
				operation.noteId || operation.id,
				(operation.patch ||
					operation.note ||
					operationData(operation)) as AnyRecord,
				options,
			),
	],
	[
		"deletenote",
		(target, operation) =>
			deleteNote(target, operation.noteId || operation.id),
	],
]);

function applyNoteMutation(
	target: AnyRecord,
	operation: AnyRecord,
	options: AnyRecord,
): AnyRecord | null {
	const operationName = asText(operation.op).toLowerCase();
	const handler = NOTE_MUTATION_HANDLERS.get(operationName);
	return handler ? handler(target, operation, options) : null;
}

function replaceCachedCampaignEntity(
	state: AnyRecord,
	context: AnyRecord,
	target: AnyRecord,
	saved: AnyRecord,
): void {
	const cached =
		(state.campaignEntityCache as Map<string, AnyRecord[]>).get(
			String(context.type),
		) || [];
	const index = cached.findIndex((item) => item === target);
	if (index >= 0) cached[index] = saved;
}

async function persistCampaignEntityNote(
	state: AnyRecord,
	context: AnyRecord,
	target: AnyRecord,
	result: AnyRecord | null,
): Promise<void> {
	if (!result || !context.type || context.scope === "session") return;
	const saved = await writeCampaignEntity(
		String(state.campaignSlug),
		String(context.type),
		target,
		target,
	);
	replaceCachedCampaignEntity(state, context, target, saved);
}

async function applyNoteOperation(
	state: AnyRecord,
	operation: AnyRecord,
	options: AnyRecord,
): Promise<AnyRecord | null> {
	const context = await prepareNoteTargetContext(state, operation);
	let target = resolveNoteTarget(state, operation, context);
	if (!target && context.type && context.type !== "characters") {
		if (context.scope === "campaign" && state.sessionData) {
			const sessionTarget = getSessionEntityNoteTarget(state, context);
			if (sessionTarget) {
				target = sessionTarget;
				context.scope = "session";
			}
		} else if (
			context.scope === "session" &&
			state.campaignSlug &&
			state.campaignSlug !== "bestiary"
		) {
			const campaignTarget = getCampaignEntityNoteTarget(state, context);
			if (campaignTarget) {
				target = campaignTarget;
				context.scope = "campaign";
			}
		}
	}
	if (!target) return null;
	const result = applyNoteMutation(target, operation, options);
	if (!result) return null;
	await persistCampaignEntityNote(state, context, target, result);
	(result as Record<symbol, unknown>)[RESOLVED_NOTE_SCOPE] = context.scope;
	return result;
}

function applyCampaignOperation(
	state: AnyRecord,
	operation: AnyRecord,
): AnyRecord | null {
	const op = asText(operation.op).toLowerCase();
	if (op !== "update") return null;
	const patch = operationPatch(operation);
	if (hasOwn(patch, "description")) {
		(state.campaignMeta as AnyRecord).description = asText(patch.description);
		return { type: "campaign", saved: state.campaignMeta };
	}
	return null;
}

function buildCreatedSessionNotes(
	rawNotes: unknown,
	options: AnyRecord,
): AnyRecord[] {
	if (!Array.isArray(rawNotes)) return [];
	const notes: AnyRecord[] = [];
	for (const rawNote of rawNotes) {
		const note = normalizeNote(rawNote, options);
		if (note) notes.push(note);
	}
	return notes;
}

function buildCreatedSessionContent(
	data: AnyRecord,
	options: AnyRecord,
): AnyRecord {
	return {
		notes: buildCreatedSessionNotes(data.notes, options),
		scenes: [],
		npcs: [],
		locations: [],
		encounters: [],
		...(hasOwn(data, "result_text")
			? { result_text: String(data.result_text ?? "") }
			: {}),
	};
}

function registerCreatedSession(
	state: AnyRecord,
	operation: AnyRecord,
	fileName: string,
	session: AnyRecord,
): AnyRecord {
	state.sessionFile = fileName;
	state.sessionData = session;
	state.createdSessionFile = fileName;
	state.defaultEntityScope = "session";
	if (operation.clientId) {
		(state.clientIdMap as Map<string, AnyRecord>).set(
			asText(operation.clientId),
			{
				entity: "session",
				scope: "session",
				id: session.id,
				fileName,
			},
		);
	}
	return { type: "session", fileName, saved: session };
}

async function applySessionCreate(
	state: AnyRecord,
	operation: AnyRecord,
	options: AnyRecord,
): Promise<AnyRecord | null> {
	if (!state.campaignSlug || state.campaignSlug === "bestiary") {
		(state.warnings as string[]).push(
			"Skipped session create; no campaign target.",
		);
		return null;
	}
	if (state.typedPlan) {
		const data = operationData(operation);
		const created = (await typedSessionCommands.create({
			campaignSlug: String(state.campaignSlug),
			payload: {
				name: data.name as string | undefined,
				data: buildCreatedSessionContent(data, options),
			},
		})) as AnyRecord;
		const { fileName, ...session } = created;
		return registerCreatedSession(state, operation, String(fileName), session);
	}
	const existingSessions = await storage
		.listSessions(String(state.campaignSlug))
		.catch(() => []);
	const maxOrder = existingSessions.reduce(
		(max, item) => Math.max(max, Number(item?.order) || 0),
		-1,
	);
	const data = operationData(operation);
	const name =
		storage.sanitizeName(String(data.name || data.title || "")) ||
		new Date().toISOString().slice(0, 10);
	const session: AnyRecord = storage.makeDefaultSessionData(name);
	session.order = maxOrder + 1;
	session.data = buildCreatedSessionContent(data, options);
	const fileName = await storage.ensureUniqueSessionFile(
		String(state.campaignSlug),
		String(session.name),
	);
	return registerCreatedSession(state, operation, fileName, session);
}

function applySessionUpdate(
	state: AnyRecord,
	operation: AnyRecord,
): AnyRecord | null {
	const sessionData = state.sessionData as AnyRecord | null;
	if (!sessionData) {
		(state.warnings as string[]).push(
			`Skipped session ${operation.op}; no session target.`,
		);
		return null;
	}
	const patch = operationPatch(operation);
	let changed = false;
	if (hasOwn(patch, "name")) {
		const nextName = storage.sanitizeName(String(patch.name || ""));
		if (nextName && nextName !== sessionData.name) {
			sessionData.name = nextName;
			changed = true;
		}
	}
	if (hasOwn(patch, "result_text")) {
		sessionData.data = sessionData.data || {};
		const data = sessionData.data as AnyRecord;
		const nextResultText = String(patch.result_text ?? "");
		if (nextResultText !== data.result_text) {
			data.result_text = nextResultText;
			changed = true;
		}
	}
	return changed ? { type: "session", saved: sessionData } : null;
}

async function applyTypedSessionUpdate(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<AnyRecord | null> {
	const sessionData = state.sessionData as AnyRecord | null;
	if (!sessionData) return null;
	const patch = operationPatch(operation);
	if (!hasOwn(patch, "name")) return applySessionUpdate(state, operation);
	const name = storage.sanitizeName(String(patch.name || ""));
	if (!name) throw invalidAiPlan("A session name is required.");
	if (name === sessionData.name) return applySessionUpdate(state, operation);
	const data: AnyRecord = { ...(sessionData.data as AnyRecord) };
	if (hasOwn(patch, "result_text")) data.result_text = patch.result_text;
	const updated = (await typedSessionCommands.update({
		campaignSlug: String(state.campaignSlug),
		fileName: String(state.sessionFile),
		patch: { name, data },
	})) as AnyRecord;
	const { fileName, ...session } = updated;
	state.sessionFile = fileName;
	state.sessionData = session;
	state.renamedSessionFile = fileName;
	if (state.createdSessionFile) state.createdSessionFile = fileName;
	return { type: "session", saved: session };
}

function hasMonstersWithoutIds(monsters: AnyRecord[]): boolean {
	return monsters.some((monster) => !asText(monster?.id));
}

async function readMaterializedCustomMonsters(): Promise<AnyRecord[]> {
	const monsters = await storage.readCustomBestiaryMonsters();
	return hasMonstersWithoutIds(monsters)
		? storage.writeCustomBestiaryMonsters(monsters)
		: monsters;
}

function getMonsterOperationIdentity(operation: AnyRecord): {
	id: string;
	name: string;
} {
	return {
		id: asText(operation.id || operation.targetId),
		name: asText(operation.name || operation.targetName || operation.id),
	};
}

function findMonsterIndexById(monsters: AnyRecord[], id: string): number {
	if (!id) return -1;
	return monsters.findIndex((monster) => asText(monster.id) === id);
}

function findMonsterIndexByName(monsters: AnyRecord[], name: string): number {
	if (!name) return -1;
	const normalizedName = name.toLowerCase();
	return monsters.findIndex(
		(monster) => asText(monster.name).toLowerCase() === normalizedName,
	);
}

function findMonsterOperationIndex(
	monsters: AnyRecord[],
	operation: AnyRecord,
): number {
	const identity = getMonsterOperationIdentity(operation);
	const idIndex = findMonsterIndexById(monsters, identity.id);
	return idIndex >= 0
		? idIndex
		: findMonsterIndexByName(monsters, identity.name);
}

function markChangedMonster(state: AnyRecord, monster: AnyRecord): void {
	(state.changedMonsters as AnyRecord[]).push(monster);
	state.hasChanges = true;
}

function resolveMonsterMutationIndex(
	state: AnyRecord,
	operation: AnyRecord,
): number {
	const monsters = state.monsters as AnyRecord[];
	if (!state.typedPlan) return findMonsterOperationIndex(monsters, operation);
	const targetId = asText(operation.id);
	const index = findMonsterIndexById(monsters, targetId);
	if (index >= 0) return index;
	if (targetId) {
		const needle = targetId.toLowerCase();
		const nameMatches: number[] = [];
		monsters.forEach((monster, idx) => {
			if (asText(monster?.name).toLowerCase() === needle) {
				nameMatches.push(idx);
			}
		});
		if (nameMatches.length === 1) return nameMatches[0];
	}
	throw invalidAiPlan("The custom monster ID was not found.");
}

function applyMonsterDelete(state: AnyRecord, operation: AnyRecord): void {
	const index = resolveMonsterMutationIndex(state, operation);
	if (index < 0) return;
	(state.monsters as AnyRecord[]).splice(index, 1);
	state.hasChanges = true;
}

function getMonsterNameKey(monster: AnyRecord | null | undefined): string {
	return asText(monster?.name).toLowerCase();
}

function applyMonsterCreate(state: AnyRecord, operation: AnyRecord): void {
	const data = { ...operationData(operation) };
	delete data.id;
	const normalized = normalizeCustomMonster(data);
	if (!normalized) {
		if (state.typedPlan) {
			throw invalidAiPlan("A valid custom monster name is required.");
		}
		return;
	}
	const nameKey = getMonsterNameKey(normalized);
	const monsters = state.monsters as AnyRecord[];
	if (state.typedPlan && findMonsterIndexByName(monsters, nameKey) !== -1) {
		throw invalidAiPlan("A custom monster with this name already exists.");
	}
	state.monsters = monsters.filter(
		(monster) => getMonsterNameKey(monster) !== nameKey,
	);
	(state.monsters as AnyRecord[]).push(normalized);
	markChangedMonster(state, normalized);
}

function applyMonsterUpdate(state: AnyRecord, operation: AnyRecord): void {
	const index = resolveMonsterMutationIndex(state, operation);
	if (index < 0) return;
	const monsters = state.monsters as AnyRecord[];
	const existing = monsters[index];
	const patch = operationPatch(operation);
	if (state.typedPlan && hasOwn(patch, "name") && !asText(patch.name)) {
		throw invalidAiPlan("A valid custom monster name is required.");
	}
	const normalized = normalizeCustomMonster({
		...existing,
		...patch,
		id: existing.id,
		name: patch.name || existing.name,
	});
	if (!normalized) {
		if (state.typedPlan) {
			throw invalidAiPlan("A valid custom monster name is required.");
		}
		return;
	}
	if (
		state.typedPlan &&
		monsters.some(
			(monster, position) =>
				position !== index &&
				getMonsterNameKey(monster) === getMonsterNameKey(normalized),
		)
	) {
		throw invalidAiPlan("A custom monster with this name already exists.");
	}
	monsters[index] = normalized;
	markChangedMonster(state, normalized);
}

const MONSTER_OPERATION_HANDLERS = new Map<
	string,
	(state: AnyRecord, operation: AnyRecord) => void
>([
	["create", applyMonsterCreate],
	["update", applyMonsterUpdate],
	["delete", applyMonsterDelete],
]);

function applyMonsterOperation(state: AnyRecord, operation: AnyRecord): void {
	if (!isMonsterOperation(operation)) return;
	const operationName = asText(operation.op).toLowerCase();
	MONSTER_OPERATION_HANDLERS.get(operationName)?.(state, operation);
}

async function applyMonsterOperations(
	operations: AnyRecord[],
	typedPlan: boolean,
): Promise<AnyRecord> {
	const before = await readMaterializedCustomMonsters();
	const state: AnyRecord = {
		monsters: [...before],
		changedMonsters: [],
		hasChanges: false,
		typedPlan,
	};
	for (const operation of operations) applyMonsterOperation(state, operation);
	const after = await storage.writeCustomBestiaryMonsters(
		state.monsters as AnyRecord[],
	);
	return {
		before,
		after,
		changedMonsters: state.changedMonsters,
		hasChanges: state.hasChanges,
	};
}

const MONSTER_OPERATION_ENTITIES = new Set([
	"monster",
	"custom-monster",
	"custommonster",
]);
const RANDOM_TABLE_OPERATION_ENTITIES = new Set([
	"random-table",
	"randomtable",
	"random-tables",
]);

const ENCOUNTER_TEMPLATE_OPERATION_ENTITIES = new Set([
	"encounter-template",
	"encountertemplate",
	"encounter-templates",
]);
const NOTE_OPERATION_NAMES = new Set([
	"appendnote",
	"updatenote",
	"deletenote",
]);

function getAiOperations(payload: AnyRecord | null | undefined): AnyRecord[] {
	return Array.isArray(payload?.operations)
		? (payload.operations as AnyRecord[])
		: [];
}

function isMonsterOperation(operation: AnyRecord): boolean {
	return MONSTER_OPERATION_ENTITIES.has(
		asText(operation?.entity).toLowerCase(),
	);
}

function isRandomTableOperation(operation: AnyRecord): boolean {
	return RANDOM_TABLE_OPERATION_ENTITIES.has(
		asText(operation?.entity).toLowerCase(),
	);
}

function isEncounterTemplateOperation(operation: AnyRecord): boolean {
	return ENCOUNTER_TEMPLATE_OPERATION_ENTITIES.has(
		asText(operation?.entity).toLowerCase(),
	);
}

function normalizeTemplateTags(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const result: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string") continue;
		const trimmed = entry.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(trimmed);
	}
	return result;
}

function cloneTemplateSnapshot(record: AnyRecord): AnyRecord {
	return JSON.parse(JSON.stringify(record)) as AnyRecord;
}

async function applyEncounterTemplateOperations(
	operations: AnyRecord[],
	state: AnyRecord,
	typedPlan: boolean,
): Promise<AnyRecord> {
	const existingList = await storage.listEncounterTemplates();
	const workingById = new Map<string, AnyRecord>(
		existingList.map((tpl) => [tpl.id, cloneTemplateSnapshot(tpl)]),
	);
	const beforeSnapshots = new Map<string, AnyRecord | null>();
	const afterSnapshots = new Map<string, AnyRecord | null>();
	const clientIdToTemplateId = new Map<string, string>();
	const warnings: string[] = [];
	const changedTemplates: AnyRecord[] = [];
	let bestiaryIndex: Map<string, AnyRecord> | null = null;
	let hasChanges = false;

	const ensureBestiaryIndex = async () => {
		if (!bestiaryIndex) {
			bestiaryIndex = await storage.getBestiaryIndex();
		}
		return bestiaryIndex;
	};

	const recordBefore = (id: string, current: AnyRecord | null) => {
		if (!beforeSnapshots.has(id)) {
			beforeSnapshots.set(id, current ? cloneTemplateSnapshot(current) : null);
		}
	};

	const findTargetTemplate = (op: AnyRecord): AnyRecord | null => {
		const targetClientId = asText(op.targetClientId);
		if (targetClientId) {
			const resolvedId = clientIdToTemplateId.get(targetClientId);
			return resolvedId ? workingById.get(resolvedId) ?? null : null;
		}
		const targetId = asText(op.id);
		if (targetId) {
			return workingById.get(targetId) ?? null;
		}
		if (!typedPlan) {
			const targetName = asText(op.name).toLowerCase();
			if (targetName) {
				for (const tpl of workingById.values()) {
					if (asText(tpl.name).toLowerCase() === targetName) return tpl;
				}
			}
		}
		return null;
	};

	for (const op of operations) {
		const opName = asText(op.op).toLowerCase();
		if (opName === "create") {
			const data = (op.data && typeof op.data === "object"
				? op.data
				: op.value && typeof op.value === "object"
					? op.value
					: {}) as AnyRecord;
			const name = asText(data.name);
			if (!name) {
				if (typedPlan) throw invalidAiPlan("Encounter template name is required.");
				warnings.push("Skipped creating encounter template without a name.");
				continue;
			}
			const index = await ensureBestiaryIndex();
			const context = { state, bestiaryIndex: index, campaignNpcs: [] };
			const normalized = normalizeEncounterFromAi(
				typedPlan
					? {
							...data,
							monsters: resolveTypedEncounterParticipants(
								context,
								data.monsters,
							),
						}
					: data,
				index,
				name,
			);
			const draft: AnyRecord = {
				name: normalized.name,
				description: typeof data.description === "string" ? data.description.trim() : "",
				tags: normalizeTemplateTags(data.tags),
				monsters: normalized.monsters,
			};
			if (data.board && typeof data.board === "object" && !Array.isArray(data.board)) {
				try {
					draft.dmBoard = await buildInitialEncounterBoard(
						state,
						draft,
						data.board as AnyRecord,
						index,
					);
				} catch (error) {
					if (error instanceof BoardValidationError) throw invalidAiPlan(error.message);
					throw error;
				}
			}
			const created = await storage.createEncounterTemplate(draft);
			recordBefore(created.id, null);
			workingById.set(created.id, cloneTemplateSnapshot(created));
			afterSnapshots.set(created.id, cloneTemplateSnapshot(created));
			const clientId = asText(op.clientId);
			if (clientId) clientIdToTemplateId.set(clientId, created.id);
			changedTemplates.push(created);
			hasChanges = true;
			continue;
		}

		if (opName === "update") {
			const target = findTargetTemplate(op);
			if (!target) {
				if (typedPlan) throw invalidAiPlan("Target encounter template was not found.");
				warnings.push("Skipped updating missing encounter template.");
				continue;
			}
			const patch = (op.patch && typeof op.patch === "object"
				? op.patch
				: op.data && typeof op.data === "object"
					? op.data
					: {}) as AnyRecord;
			const nextPatch: AnyRecord = {};
			if (hasOwn(patch, "name")) {
				const trimmed = asText(patch.name);
				if (!trimmed) {
					if (typedPlan) throw invalidAiPlan("Encounter template name cannot be empty.");
					warnings.push(`Skipped invalid rename for template "${String(target.name || "")}".`);
					continue;
				}
				nextPatch.name = trimmed;
			}
			if (hasOwn(patch, "description")) {
				nextPatch.description = typeof patch.description === "string" ? patch.description.trim() : "";
			}
			if (hasOwn(patch, "tags")) {
				nextPatch.tags = normalizeTemplateTags(patch.tags);
			}
			let workingMonsters = Array.isArray(target.monsters)
				? (target.monsters as AnyRecord[])
				: [];
			if (Array.isArray(patch.monsters)) {
				const index = await ensureBestiaryIndex();
				const context = { state, bestiaryIndex: index, campaignNpcs: [] };
				workingMonsters = autoNumberDuplicateEncounterMonsters(
					reconcileEncounterMonsters(
						(typedPlan
							? resolveTypedEncounterParticipants(
									context,
									patch.monsters,
									workingMonsters,
								)
							: patch.monsters) as AnyRecord[],
						workingMonsters,
						index,
						{
							allowEncounterCreatureEditing: true,
							requireInstanceId: typedPlan,
						},
					),
				);
				nextPatch.monsters = workingMonsters;
			}
			if (patch.board && typeof patch.board === "object" && !Array.isArray(patch.board)) {
				const index = await ensureBestiaryIndex();
				const draftEncounter: AnyRecord = {
					...target,
					...nextPatch,
					monsters: workingMonsters,
				};
				try {
					nextPatch.dmBoard = await applyBoardInitPatch(
						state,
						draftEncounter,
						getOrInitBoard(draftEncounter),
						patch.board as AnyRecord,
						index,
					);
				} catch (error) {
					if (error instanceof BoardValidationError) throw invalidAiPlan(error.message);
					throw error;
				}
			}
			const updated = await storage.updateEncounterTemplate(String(target.id), nextPatch);
			recordBefore(updated.id, target);
			workingById.set(updated.id, cloneTemplateSnapshot(updated));
			afterSnapshots.set(updated.id, cloneTemplateSnapshot(updated));
			changedTemplates.push(updated);
			hasChanges = true;
			continue;
		}

		if (opName === "delete") {
			const target = findTargetTemplate(op);
			if (!target) {
				if (typedPlan) throw invalidAiPlan("Target encounter template was not found.");
				warnings.push("Skipped deleting missing encounter template.");
				continue;
			}
			const targetId = String(target.id);
			recordBefore(targetId, target);
			await storage.deleteEncounterTemplate(targetId);
			workingById.delete(targetId);
			afterSnapshots.set(targetId, null);
			changedTemplates.push({ ...target, deleted: true });
			hasChanges = true;
		}
	}

	const before: AnyRecord[] = [];
	const after: AnyRecord[] = [];
	for (const [id, beforeVal] of beforeSnapshots.entries()) {
		if (beforeVal) before.push(beforeVal);
		const afterVal = afterSnapshots.get(id);
		if (afterVal) after.push(afterVal);
	}

	return {
		hasChanges,
		before,
		after,
		changedTemplates,
		warnings,
		templates: Array.from(workingById.values()).sort(
			(a, b) => (Number(a.order) || 0) - (Number(b.order) || 0),
		),
	};
}

function toStoredTableSnapshot(table: RandomTableRecord | StoredRandomTable): AnyRecord {
	return {
		id: table.id,
		name: table.name,
		items: [...table.items],
		sortOrder: table.sortOrder,
		builtInKey: table.builtInKey,
		...(table.createdAt ? { createdAt: table.createdAt } : {}),
	};
}

function stripMatchingIndexPrefix(text: string, index: number): string {
	const prefixRe = new RegExp(`^${index}[.)]\\s+`);
	return text.replace(prefixRe, "").trim();
}

function applyRandomTablePatchItems(
	currentItems: string[],
	patch: AnyRecord,
): string[] {
	let items = Array.isArray(patch.items)
		? normalizeRandomTableItems(patch.items)
		: [...currentItems];
	if (Array.isArray(patch.removeIndices) && patch.removeIndices.length > 0) {
		const removeSet = new Set(
			patch.removeIndices
				.map((val) => Number(val))
				.filter((num) => Number.isInteger(num) && num >= 1 && num <= items.length)
				.map((num) => num - 1),
		);
		items = items.filter((_, idx) => !removeSet.has(idx));
	}
	if (Array.isArray(patch.updateItems)) {
		for (const rawEntry of patch.updateItems) {
			if (!rawEntry || typeof rawEntry !== "object") continue;
			const entry = rawEntry as AnyRecord;
			const index = Number(entry.index);
			const rawText = String(entry.text ?? "").trim();
			const text = Number.isInteger(index) ? stripMatchingIndexPrefix(rawText, index) : rawText;
			if (Number.isInteger(index) && index >= 1 && index <= items.length && text) {
				items[index - 1] = text;
			}
		}
	}
	if (Array.isArray(patch.appendItems)) {
		const extras = normalizeRandomTableItems(patch.appendItems);
		items.push(...extras);
	}
	return normalizeRandomTableItems(items);
}

async function applyRandomTableOperations(
	operations: AnyRecord[],
	typedPlan: boolean,
	language: unknown,
): Promise<AnyRecord> {
	const merged = await storage.listRandomTables(
		typeof language === "string" ? language : undefined,
	);
	const stored = await storage.readStoredRandomTables();
	const storedById = new Map<string, StoredRandomTable>(
		stored.map((table) => [table.id, { ...table, items: [...table.items] }]),
	);
	const workingById = new Map<string, RandomTableRecord>(
		merged.map((table) => [table.id, { ...table, items: [...table.items] }]),
	);
	const beforeSnapshots = new Map<string, AnyRecord | null>();
	const afterSnapshots = new Map<string, AnyRecord | null>();
	const clientIdToTableId = new Map<string, string>();
	const warnings: string[] = [];
	const changedTables: AnyRecord[] = [];
	let hasChanges = false;

	const recordBefore = (id: string, current: RandomTableRecord | null) => {
		if (!beforeSnapshots.has(id)) {
			beforeSnapshots.set(id, current ? toStoredTableSnapshot(current) : null);
		}
	};

	const findTargetTable = (op: AnyRecord): RandomTableRecord | null => {
		const targetClientId = asText(op.targetClientId);
		if (targetClientId) {
			const resolvedId = clientIdToTableId.get(targetClientId);
			return resolvedId ? workingById.get(resolvedId) ?? null : null;
		}
		const targetId = asText(op.id);
		if (targetId) {
			return workingById.get(targetId) ?? null;
		}
		if (!typedPlan) {
			const targetName = asText(op.name).toLowerCase();
			if (targetName) {
				for (const table of workingById.values()) {
					if (table.name.trim().toLowerCase() === targetName) return table;
				}
			}
		}
		return null;
	};

	for (const op of operations) {
		const opName = asText(op.op).toLowerCase();
		if (opName === "create") {
			const data = (op.data && typeof op.data === "object"
				? op.data
				: op.value && typeof op.value === "object"
					? op.value
					: {}) as AnyRecord;
			const name = normalizeRandomTableName(data.name);
			const items = normalizeRandomTableItems(data.items);
			if (!name) {
				if (typedPlan) throw invalidAiPlan("Random table name is required.");
				warnings.push("Skipped creating random table without a name.");
				continue;
			}
			const maxOrder = Array.from(workingById.values()).reduce(
				(max, table) => (table.sortOrder > max ? table.sortOrder : max),
				1,
			);
			const newId = storage.createId();
			const created: StoredRandomTable = {
				id: newId,
				name,
				items,
				sortOrder: maxOrder + 1,
				builtInKey: null,
				createdAt: new Date().toISOString(),
			};
			recordBefore(newId, null);
			storedById.set(newId, created);
			workingById.set(newId, { ...created, isBuiltIn: false, isCustomized: false });
			afterSnapshots.set(newId, toStoredTableSnapshot(created));
			const clientId = asText(op.clientId);
			if (clientId) clientIdToTableId.set(clientId, newId);
			changedTables.push(created);
			hasChanges = true;
			continue;
		}

		if (opName === "update") {
			const target = findTargetTable(op);
			if (!target) {
				if (typedPlan) throw invalidAiPlan("Target random table was not found.");
				warnings.push("Skipped updating missing random table.");
				continue;
			}
			const patch = (op.patch && typeof op.patch === "object"
				? op.patch
				: op.data && typeof op.data === "object"
					? op.data
					: {}) as AnyRecord;
			let nextName = target.name;
			if (patch.name !== undefined) {
				const trimmed = normalizeRandomTableName(patch.name);
				if (!trimmed) {
					if (typedPlan) throw invalidAiPlan("Random table name cannot be empty.");
					warnings.push(`Skipped invalid rename for table "${target.name}".`);
					continue;
				}
				nextName = trimmed;
			}
			const nextItems = applyRandomTablePatchItems(target.items, patch);
			recordBefore(target.id, target);
			const nextStored: StoredRandomTable = {
				id: target.id,
				name: nextName,
				items: nextItems,
				sortOrder: target.sortOrder,
				builtInKey: target.builtInKey,
				...(target.createdAt ? { createdAt: target.createdAt } : {}),
			};
			storedById.set(target.id, nextStored);
			const nextWorking: RandomTableRecord = {
				...nextStored,
				isBuiltIn: target.isBuiltIn,
				isCustomized: target.isBuiltIn ? true : target.isCustomized,
			};
			workingById.set(target.id, nextWorking);
			afterSnapshots.set(target.id, toStoredTableSnapshot(nextStored));
			changedTables.push(nextWorking);
			hasChanges = true;
			continue;
		}

		if (opName === "delete") {
			const target = findTargetTable(op);
			if (!target) {
				if (typedPlan) throw invalidAiPlan("Target random table was not found.");
				warnings.push("Skipped deleting missing random table.");
				continue;
			}
			recordBefore(target.id, target);
			storedById.delete(target.id);
			workingById.delete(target.id);
			afterSnapshots.set(target.id, null);
			changedTables.push({ ...target, deleted: true });
			hasChanges = true;
		}
	}

	if (hasChanges) {
		await storage.writeStoredRandomTables(Array.from(storedById.values()));
	}

	const before: AnyRecord[] = [];
	const after: AnyRecord[] = [];
	for (const [id, beforeVal] of beforeSnapshots.entries()) {
		if (beforeVal) before.push(beforeVal);
		const afterVal = afterSnapshots.get(id);
		if (afterVal) after.push(afterVal);
	}

	return {
		hasChanges,
		before,
		after,
		changedTables,
		warnings,
		tables: Array.from(workingById.values()).sort((a, b) => a.sortOrder - b.sortOrder),
	};
}

function getAllowedMonsterOperations(
	state: AnyRecord,
	operations: AnyRecord[],
): AnyRecord[] {
	const monsterOperations = operations.filter(isMonsterOperation);
	if ((state.permissions as AnyRecord).allowCustomMonsters !== false) {
		return monsterOperations;
	}
	for (const operation of monsterOperations) {
		(state.warnings as string[]).push(
			`Skipped ${operation.op} for disabled custom monsters.`,
		);
	}
	return [];
}

function getDefaultEntityScope(
	sessionFile: string | null | undefined,
	entityScope: string,
): string {
	return sessionFile && entityScope !== "campaign" ? "session" : "campaign";
}

async function loadAiOperationTargets(
	campaignSlug: string,
	sessionFile: string | null | undefined,
): Promise<{
	campaignMeta: AnyRecord | null;
	sessionData: AnyRecord | null;
}> {
	const campaignMeta =
		campaignSlug && campaignSlug !== "bestiary"
			? await storage.readCampaign(campaignSlug)
			: null;
	const sessionData =
		campaignSlug && sessionFile
			? await storage.readSession(campaignSlug, sessionFile).catch(() => null)
			: null;
	return { campaignMeta, sessionData };
}

function createAiOperationState({
	operations,
	campaignSlug,
	sessionFile,
	entityScope,
	encounterId,
	permissions,
	campaignMeta,
	sessionData,
	sharedClientIdMap,
}: {
	operations: AnyRecord[];
	campaignSlug: string;
	sessionFile: string | null | undefined;
	entityScope: string;
	encounterId: unknown;
	permissions: AnyRecord;
	campaignMeta: AnyRecord | null;
	sessionData: AnyRecord | null;
	sharedClientIdMap?: Map<string, AnyRecord>;
}): AnyRecord {
	return {
		campaignSlug,
		sessionFile: asText(sessionFile) || null,
		createdSessionFile: null,
		sessionData,
		campaignMeta,
		clientIdMap: sharedClientIdMap || new Map<string, AnyRecord>(),
		defaultEntityScope: getDefaultEntityScope(sessionFile, entityScope),
		encounterId,
		permissions,
		warnings: [] as string[],
		campaignEntityCache: new Map<string, AnyRecord[]>(),
		linkedEncounterClientIds: collectSceneEncounterClientIds(operations),
		pendingSceneEncounterLinks: [] as AnyRecord[],
		createdEncounterIds: new Set<unknown>(),
		scopeMoveRollbacks: [] as Array<() => Promise<void>>,
	};
}

interface OperationOutcome {
	applied: boolean;
	campaignChanged: boolean;
	sessionChanged: boolean;
}

function operationOutcome(
	applied: unknown,
	campaignChanged = false,
	sessionChanged = false,
): OperationOutcome {
	const didApply = Boolean(applied);
	return {
		applied: didApply,
		campaignChanged: didApply && campaignChanged,
		sessionChanged: didApply && sessionChanged,
	};
}

function getNoteOperationScope(
	state: AnyRecord,
	operation: AnyRecord,
	entity: string,
): string {
	const type = entityTypeFromOperation(entity);
	return getNoteTargetScope(state, operation, type);
}

function isSessionNoteTarget(entity: string, scope: string): boolean {
	return (
		entity === "session" ||
		SCENE_OPERATION_ENTITIES.has(entity) ||
		scope === "session"
	);
}

function getNoteOperationOutcome(
	state: AnyRecord,
	operation: AnyRecord,
	result: AnyRecord | null,
): OperationOutcome {
	if (!result) return operationOutcome(false);
	const entity = asText(operation.entity).toLowerCase();
	const resolvedScope = (result as Record<symbol, unknown>)[RESOLVED_NOTE_SCOPE];
	const scope =
		typeof resolvedScope === "string" && resolvedScope
			? resolvedScope
			: getNoteOperationScope(state, operation, entity);
	return operationOutcome(
		true,
		entity === "campaign",
		isSessionNoteTarget(entity, scope),
	);
}

async function dispatchNoteOperation(
	state: AnyRecord,
	operation: AnyRecord,
	options: AnyRecord,
): Promise<OperationOutcome> {
	const result = await applyNoteOperation(state, operation, options);
	return getNoteOperationOutcome(state, operation, result);
}

function dispatchCampaignOperation(
	state: AnyRecord,
	operation: AnyRecord,
): OperationOutcome {
	return operationOutcome(applyCampaignOperation(state, operation), true, false);
}

async function dispatchSessionOperation(
	state: AnyRecord,
	operation: AnyRecord,
	options: AnyRecord,
): Promise<OperationOutcome> {
	const op = asText(operation.op).toLowerCase();
	const result =
		op === "create"
			? await applySessionCreate(state, operation, options)
			: op === "update"
				? await (state.typedPlan
						? applyTypedSessionUpdate(state, operation)
						: applySessionUpdate(state, operation))
				: null;
	return operationOutcome(result, false, true);
}

function dispatchSceneOperation(
	state: AnyRecord,
	operation: AnyRecord,
	options: AnyRecord,
): OperationOutcome {
	return operationOutcome(
		applySceneOperation(state, operation, options),
		false,
		true,
	);
}

async function dispatchEncounterOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<OperationOutcome> {
	const result = await applyEncounterOperation(state, operation);
	return operationOutcome(result, false, true);
}

async function dispatchEncounterCreatureOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<OperationOutcome> {
	return operationOutcome(
		await applyEncounterCreatureOperation(state, operation),
		false,
		true,
	);
}

async function dispatchEntityOperation(
	state: AnyRecord,
	operation: AnyRecord,
	options: AnyRecord,
): Promise<OperationOutcome> {
	const result = await applyEntityOperation(state, operation, options);
	const sessionChanged = Boolean(
		result &&
			(result.scope === "session" || result.moved || result.sessionChanged),
	);
	return operationOutcome(result, false, sessionChanged);
}

type OperationDispatcher = (
	state: AnyRecord,
	operation: AnyRecord,
	options: AnyRecord,
) => Promise<OperationOutcome> | OperationOutcome;

const encounterReferenceCommands = createReferenceCommands(
	createReferenceRepository(storage),
);

function getParticipantKey(participant: AnyRecord): string {
	return asText(participant.instanceId ?? participant.id);
}

function findEncounterParticipant(
	encounter: AnyRecord,
	participantId?: unknown,
	participantName?: unknown,
): { participant: AnyRecord; id: string } | null {
	const monsters = Array.isArray(encounter.monsters)
		? (encounter.monsters as AnyRecord[])
		: [];
	const reqId = asText(participantId);
	if (reqId) {
		const match = monsters.find(
			(m) => asText(m?.instanceId) === reqId || asText(m?.id) === reqId,
		);
		if (match) return { participant: match, id: getParticipantKey(match) };
	}
	const reqName = asText(participantName).toLowerCase();
	if (reqName) {
		const matches = monsters.filter(
			(m) => asText(m?.name).toLowerCase() === reqName,
		);
		if (matches.length === 1) {
			return { participant: matches[0], id: getParticipantKey(matches[0]) };
		}
	}
	return null;
}

function resolveEncounterForBoardOperation(
	state: AnyRecord,
	operation: AnyRecord,
): AnyRecord | null {
	if ((state.permissions as AnyRecord).allowEncounters === false)
		throw invalidAiPlan("Encounter changes are disabled.");
	if (asText(operation.op).toLowerCase() !== "update")
		throw invalidAiPlan("Encounter board operations require update.");
	if (!state.sessionData) return null;
	const encounters = getSessionEncounters(state.sessionData as AnyRecord);
	const encClientId = asText(operation.encounterClientId);
	if (encClientId) {
		const mapped = (state.clientIdMap as Map<string, AnyRecord>).get(encClientId);
		if (mapped?.entity === "encounter" && mapped.id !== undefined) {
			const found = findEncounterById(encounters, mapped.id);
			if (found) return found;
		}
		throw invalidAiPlan("Unknown encounterClientId: " + encClientId);
	}
	const explicitId = firstIdentityText(
		operation.encounterId,
		operation.id,
		state.encounterId,
	);
	if (explicitId) {
		return findEncounterById(encounters, explicitId);
	}
	return encounters.length === 1 ? encounters[0] : null;
}

async function resolveEntityForTile(
	state: AnyRecord,
	kind: "npc" | "characters" | "locations",
	raw: AnyRecord,
): Promise<{ name: string; data: AnyRecord }> {
	const storageType = kind;
	const clientId = asText(raw.entityClientId);
	if (clientId) {
		const mapped = (state.clientIdMap as Map<string, AnyRecord>).get(clientId);
		if (mapped?.id !== undefined) {
			const sessionList =
				storageType === "characters"
					? []
					: ((state.sessionData as AnyRecord)?.data?.[
							storageType === "npc" ? "npcs" : "locations"
						] as AnyRecord[] | undefined);
			const fromSession = Array.isArray(sessionList)
				? sessionList.find((item) => asText(item?.id) === asText(mapped.id))
				: null;
			if (fromSession) {
				const name = getEntityDisplayName(storageType, fromSession) || asText(mapped.name) || kind;
				return { name, data: JSON.parse(JSON.stringify(fromSession)) as AnyRecord };
			}
			const campaignEntities = await storage
				.listEntities(String(state.campaignSlug), storageType)
				.catch(() => []);
			const fromCampaign = campaignEntities.find(
				(item) => asText(item?.id) === asText(mapped.id) || asText(item?.slug) === asText(mapped.id),
			);
			if (fromCampaign) {
				const name = getEntityDisplayName(storageType, fromCampaign) || asText(mapped.name) || kind;
				return { name, data: JSON.parse(JSON.stringify(fromCampaign)) as AnyRecord };
			}
		}
		throw invalidAiPlan(`Tile entity reference "${clientId}" was not found in this plan.`);
	}

	const reqId = asText(raw.entityId);
	const reqName = asText(raw.entityName).toLowerCase();
	const scope = asText(raw.entityScope).toLowerCase();

	const matchesEntity = (item: AnyRecord): boolean => {
		if (reqId && (asText(item?.id) === reqId || asText(item?.slug) === reqId)) return true;
		if (reqName) {
			const display = getEntityDisplayName(storageType, item).toLowerCase();
			const rawName = asText(item?.name).toLowerCase();
			return display === reqName || rawName === reqName;
		}
		return false;
	};

	const trySession = storageType !== "characters" && scope !== "campaign";
	const tryCampaign = scope !== "session";
	if (trySession) {
		const sessionList = (state.sessionData as AnyRecord)?.data?.[
			storageType === "npc" ? "npcs" : "locations"
		] as AnyRecord[] | undefined;
		const match = Array.isArray(sessionList) ? sessionList.find(matchesEntity) : undefined;
		if (match) {
			return {
				name: getEntityDisplayName(storageType, match) || kind,
				data: JSON.parse(JSON.stringify(match)) as AnyRecord,
			};
		}
	}
	if (tryCampaign) {
		const campaignEntities = await storage
			.listEntities(String(state.campaignSlug), storageType)
			.catch(() => []);
		const match = campaignEntities.find(matchesEntity);
		if (match) {
			return {
				name: getEntityDisplayName(storageType, match) || kind,
				data: JSON.parse(JSON.stringify(match)) as AnyRecord,
			};
		}
	}
	throw invalidAiPlan(
		`Could not find ${kind} entity "${reqId || asText(raw.entityName)}" for board tile.`,
	);
}

async function resolveReferenceForTile(
	kind: string,
	referenceName: string,
	source?: string,
): Promise<{ name: string; data: AnyRecord }> {
	const needle = referenceName.trim().toLowerCase();
	if (kind === "spells") {
		const results = (await encounterReferenceCommands.searchSpells({
			name: referenceName,
		})) as AnyRecord[];
		const exact = results.filter(
			(item) => asText(item?.name).toLowerCase() === needle,
		);
		const sourceUpper = asText(source).toUpperCase();
		const bySource = sourceUpper
			? exact.find((item) => asText(item?.source).toUpperCase() === sourceUpper)
			: exact.find((item) => asText(item?.source).toUpperCase() === "XPHB") || exact[0];
		const match = bySource || results[0];
		if (!match) {
			throw invalidAiPlan(`Spell "${referenceName}" was not found for board tile.`);
		}
		return {
			name: asText(match.name) || referenceName,
			data: JSON.parse(JSON.stringify(match)) as AnyRecord,
		};
	}

	const listLoaders: Record<string, () => Promise<AnyRecord[]>> = {
		conditions: () => encounterReferenceCommands.listConditions() as Promise<AnyRecord[]>,
		diseases: () => encounterReferenceCommands.listDiseases() as Promise<AnyRecord[]>,
		skills: () => encounterReferenceCommands.listSkills() as Promise<AnyRecord[]>,
		senses: () => encounterReferenceCommands.listSenses() as Promise<AnyRecord[]>,
		variantrules: () => encounterReferenceCommands.listVariantRules() as Promise<AnyRecord[]>,
	};
	const loader = listLoaders[kind];
	if (!loader) {
		throw invalidAiPlan(`Unsupported reference tile kind "${kind}".`);
	}
	const list = await loader();
	const exact = list.find((item) => asText(item?.name).toLowerCase() === needle);
	const fallback = exact || list.find((item) => asText(item?.name).toLowerCase().includes(needle));
	if (!fallback) {
		throw invalidAiPlan(`${kind} reference "${referenceName}" was not found for board tile.`);
	}
	return {
		name: asText(fallback.name) || referenceName,
		data: JSON.parse(JSON.stringify(fallback)) as AnyRecord,
	};
}

async function hydrateEncounterTileInput(
	state: AnyRecord,
	encounter: AnyRecord,
	raw: AnyRecord,
	bestiaryIndex: Map<string, AnyRecord>,
): Promise<TileMutationInput> {
	const action = asText(raw.action || "add") as "add" | "update" | "remove";
	const base: TileMutationInput = {
		action,
		...(raw.tileId !== undefined ? { tileId: asText(raw.tileId) } : {}),
		...(raw.x !== undefined ? { x: Number(raw.x) } : {}),
		...(raw.y !== undefined ? { y: Number(raw.y) } : {}),
		...(raw.w !== undefined ? { w: Number(raw.w) } : {}),
		...(raw.h !== undefined ? { h: Number(raw.h) } : {}),
	};
	if (action === "remove") return base;

	const kind = raw.kind !== undefined ? (asText(raw.kind) as TileKind) : undefined;
	if (kind) base.kind = kind;

	if (kind === "tracker") {
		base.name = "Participants";
	} else if (kind === "notes") {
		if (raw.title !== undefined) base.title = String(raw.title);
		if (raw.text !== undefined) base.text = String(raw.text);
		base.name = asText(raw.title) || asText(raw.name) || "Notes";
	} else if (kind === "live") {
		const found = findEncounterParticipant(encounter, raw.participantId, raw.monsterName);
		if (!found) {
			throw invalidAiPlan(
				`Participant "${asText(raw.participantId || raw.monsterName)}" not found for live tile.`,
			);
		}
		if (found.participant.participantType === "character")
			throw invalidAiPlan("Use a character panel for a player character.");
		base.name = getBoardMonsterSpecies(found.participant);
	} else if (kind === "bestiary") {
		const name = asText(raw.monsterName);
		const source = asText(raw.source).toUpperCase();
		let entry: AnyRecord | null = null;
		if (raw.bestiaryId !== undefined) {
			entry = findBestiaryMonsterById(bestiaryIndex, raw.bestiaryId);
			if (!entry) throw new MissingBestiaryCreature(name, "CUSTOM", asText(raw.bestiaryId));
		} else if (source) {
			entry = bestiaryIndex.get(`${name.toLowerCase()}|${source}`) || null;
			if (!entry) throw new MissingBestiaryCreature(name, source);
		} else {
			const matches = findBestiaryMonstersByName(bestiaryIndex, name);
			if (matches.length === 0) throw new MissingBestiaryCreature(name, "");
			if (matches.length > 1) {
				throw invalidAiPlan(
					`Ambiguous Bestiary monster "${name}": specify source (${matches.map((m) => m.source).join(", ")}).`,
				);
			}
			entry = matches[0];
		}
		base.name = asText(entry.name) || name;
		base.data = JSON.parse(JSON.stringify(entry)) as AnyRecord;
	} else if (
		kind === "spells" ||
		kind === "conditions" ||
		kind === "diseases" ||
		kind === "skills" ||
		kind === "senses" ||
		kind === "variantrules"
	) {
		const resolved = await resolveReferenceForTile(kind, asText(raw.referenceName), asText(raw.source));
		base.name = resolved.name;
		base.data = resolved.data;
	} else if (kind === "npc" || kind === "characters" || kind === "locations") {
		const resolved = await resolveEntityForTile(state, kind, raw);
		base.name = resolved.name;
		base.data = resolved.data;
	} else if (kind === "image") {
		const url = asText(raw.imageUrl);
		if (!url) throw invalidAiPlan("imageUrl is required for an 'image' tile.");
		base.name = asText(raw.title) || "Image";
		base.data = { url };
	} else if (action === "update") {
		if (raw.title !== undefined) base.title = String(raw.title);
		if (raw.text !== undefined) base.text = String(raw.text);
	}
	return base;
}

async function applyBoardInitPatch(
	state: AnyRecord,
	encounter: AnyRecord,
	initialBoard: Board,
	rawBoard: AnyRecord,
	bestiaryIndex: Map<string, AnyRecord>,
): Promise<Board> {
	let board = initialBoard;
	const settings: BoardSettingsPatch = {};
	if (rawBoard.cols !== undefined) settings.cols = Number(rawBoard.cols);
	if (rawBoard.rows !== undefined) settings.rows = Number(rawBoard.rows);
	if (rawBoard.groupInitiative !== undefined) settings.groupInitiative = Boolean(rawBoard.groupInitiative);
	if (rawBoard.dc !== undefined) settings.dc = Number(rawBoard.dc);
	if (Object.keys(settings).length > 0) {
		board = configureBoard(board, settings);
	}
	if (Array.isArray(rawBoard.phases)) {
		for (const rawPhase of rawBoard.phases as AnyRecord[]) {
			if (!rawPhase || typeof rawPhase !== "object") continue;
			board = upsertPhase(board, {
				action: "add",
				...(rawPhase.phaseId !== undefined ? { phaseId: asText(rawPhase.phaseId) } : {}),
				name: asText(rawPhase.name),
				...(rawPhase.description !== undefined ? { description: String(rawPhase.description) } : {}),
				...(rawPhase.start !== undefined ? { start: Number(rawPhase.start) } : {}),
				...(rawPhase.every !== undefined ? { every: Number(rawPhase.every) } : {}),
				...(rawPhase.position !== undefined ? { position: Number(rawPhase.position) } : {}),
				...(rawPhase.disabled !== undefined ? { disabled: Boolean(rawPhase.disabled) } : {}),
			});
		}
	}
	if (Array.isArray(rawBoard.tiles)) {
		for (const rawTile of rawBoard.tiles as AnyRecord[]) {
			if (!rawTile || typeof rawTile !== "object") continue;
			const input = await hydrateEncounterTileInput(
				state,
				encounter,
				{ ...rawTile, action: "add" },
				bestiaryIndex,
			);
			board = mutateTile(board, input);
		}
	}
	if (Array.isArray(rawBoard.trackers)) {
		for (const rawTracker of rawBoard.trackers as AnyRecord[]) {
			if (!rawTracker || typeof rawTracker !== "object") continue;
			const found = findEncounterParticipant(
				encounter,
				rawTracker.participantId,
				rawTracker.participantName,
			);
			if (!found) {
				throw invalidAiPlan(
					`Participant "${asText(rawTracker.participantId || rawTracker.participantName)}" not found for tracker "${asText(rawTracker.trackerName)}".`,
				);
			}
			board = mutateTracker(board, boardParticipant(found.participant, bestiaryIndex), found.id, {
				action: "add",
				trackerName: asText(rawTracker.trackerName),
				max: Number(rawTracker.max),
				...(rawTracker.left !== undefined ? { left: Number(rawTracker.left) } : {}),
				...(rawTracker.reset !== undefined ? { reset: asText(rawTracker.reset) as ResourceReset } : {}),
				...(rawTracker.phaseId !== undefined ? { phaseId: asText(rawTracker.phaseId) } : {}),
				...(rawTracker.threshold !== undefined ? { threshold: Number(rawTracker.threshold) } : {}),
			});
		}
	}
	return board;
}

async function buildInitialEncounterBoard(
	state: AnyRecord,
	encounter: AnyRecord,
	rawBoard: AnyRecord,
	bestiaryIndex: Map<string, AnyRecord>,
): Promise<Board> {
	const board = normalizeBoardState(
		undefined,
		Array.isArray(encounter.monsters) ? (encounter.monsters as AnyRecord[]) : [],
	);
	return applyBoardInitPatch(state, encounter, board, rawBoard, bestiaryIndex);
}

function getOrInitBoard(encounter: AnyRecord): Board {
	return normalizeBoardState(
		encounter.dmBoard as Partial<Board> | undefined,
		Array.isArray(encounter.monsters) ? (encounter.monsters as AnyRecord[]) : [],
	);
}

async function applyEncounterBoardOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<AnyRecord | null> {
	const encounter = resolveEncounterForBoardOperation(state, operation);
	if (!encounter) {
		(state.warnings as string[]).push("Skipped encounter-board update; no encounter target.");
		return null;
	}
	const patch = operationPatch(operation);
	const nextBoard = configureBoard(getOrInitBoard(encounter), patch as BoardSettingsPatch);
	encounter.dmBoard = nextBoard;
	if (patch.round !== undefined) encounter.round = nextBoard.round;
	return { type: "encounter", saved: encounter };
}

async function applyEncounterPhaseOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<AnyRecord | null> {
	const encounter = resolveEncounterForBoardOperation(state, operation);
	if (!encounter) {
		(state.warnings as string[]).push("Skipped encounter-phase update; no encounter target.");
		return null;
	}
	const patch = operationPatch(operation);
	encounter.dmBoard = upsertPhase(
		getOrInitBoard(encounter),
		patch as unknown as PhaseMutationInput,
	);
	return { type: "encounter", saved: encounter };
}

async function applyEncounterTileOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<AnyRecord | null> {
	const encounter = resolveEncounterForBoardOperation(state, operation);
	if (!encounter) {
		(state.warnings as string[]).push("Skipped encounter-tile update; no encounter target.");
		return null;
	}
	const patch = operationPatch(operation);
	const bestiaryIndex =
		asText(patch.kind) === "bestiary"
			? await storage.getBestiaryIndex()
			: new Map<string, AnyRecord>();
	const input = await hydrateEncounterTileInput(state, encounter, patch, bestiaryIndex);
	encounter.dmBoard = mutateTile(getOrInitBoard(encounter), input);
	return { type: "encounter", saved: encounter };
}

function boardParticipant(participant: AnyRecord, index: Map<string, AnyRecord>): AnyRecord {
	const linked = participant.bestiaryRef as AnyRecord | undefined;
	if (!linked || participant._localOverride) return participant;
	const [source] = resolveBestiaryRefs([linked], index);
	if (!source) throw new MissingBestiaryCreature(asText(linked.name), asText(linked.source));
	return hydrateBestiaryParticipant(participant, source);
}

async function applyEncounterTrackerOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<AnyRecord | null> {
	const encounter = resolveEncounterForBoardOperation(state, operation);
	if (!encounter) {
		(state.warnings as string[]).push("Skipped encounter-tracker update; no encounter target.");
		return null;
	}
	const patch = operationPatch(operation);
	const found = findEncounterParticipant(encounter, patch.participantId, patch.participantName);
	if (!found) {
		throw invalidAiPlan(
			`Participant "${asText(patch.participantId || patch.participantName)}" not found in encounter "${asText(encounter.name)}".`,
		);
	}
	encounter.dmBoard = mutateTracker(
		getOrInitBoard(encounter),
		found.participant.bestiaryRef ? boardParticipant(found.participant, await storage.getBestiaryIndex()) : found.participant,
		found.id,
		patch as unknown as TrackerMutationInput,
	);
	return { type: "encounter", saved: encounter };
}

async function applyEncounterCombatStateOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<AnyRecord | null> {
	const encounter = resolveEncounterForBoardOperation(state, operation);
	if (!encounter) {
		(state.warnings as string[]).push("Skipped encounter-combat-state update; no encounter target.");
		return null;
	}
	const patch = operationPatch(operation);
	let board = getOrInitBoard(encounter);
	const previousRound = board.round;
	let boardDirty = Boolean(encounter.dmBoard);

	if (patch.round !== undefined) {
		const round = Number(patch.round);
		if (!Number.isInteger(round) || round < 1) {
			throw invalidAiPlan("Combat round must be an integer >= 1.");
		}
		encounter.round = round;
		board = { ...board, round };
		boardDirty = true;
	}
	if (patch.currentTurnId !== undefined) {
		const found = findEncounterParticipant(encounter, patch.currentTurnId);
		if (!found) {
			throw invalidAiPlan(
				`Turn participant "${asText(patch.currentTurnId)}" not found in encounter "${asText(encounter.name)}".`,
			);
		}
		encounter.currentTurnId = found.id;
	}
	if (patch.activePhaseId !== undefined) {
		const phaseId = asText(patch.activePhaseId);
		if (!board.phases.some((p) => p.id === phaseId)) {
			throw invalidAiPlan(`Phase "${phaseId}" does not exist on this board.`);
		}
		board = patch.advancePhase
			? activateBoardPhase({ ...board, round: previousRound }, phaseId, board.round, true)
			: { ...board, active: phaseId };
		boardDirty = true;
	}
	if (Array.isArray(patch.participants) && patch.participants.length > 0) {
		const monsters = Array.isArray(encounter.monsters)
			? (encounter.monsters as AnyRecord[])
			: [];
		const nextMonsters = monsters.map((m) => ({ ...m }));
		let index: Map<string, AnyRecord> | undefined;
		for (const item of patch.participants as AnyRecord[]) {
			if (!item || typeof item !== "object") continue;
			const reqId = asText(item.participantId);
			const idx = nextMonsters.findIndex(
				(m) => asText(m.instanceId) === reqId || asText(m.id) === reqId,
			);
			if (idx < 0) {
				throw invalidAiPlan(
					`Participant "${reqId}" not found in encounter "${asText(encounter.name)}".`,
				);
			}
			const target = nextMonsters[idx];
			const stats = target.bestiaryRef && (item.currentHp !== undefined || item.hpDelta !== undefined)
				? boardParticipant(target, index ??= await storage.getBestiaryIndex())
				: target;
			const maxHp = getEncounterCreatureMaxHp(stats, stats.hit_points);
			if (item.currentHp !== undefined) {
				const rawHp = Number(item.currentHp);
				target.currentHp = maxHp > 0 ? Math.max(0, Math.min(maxHp, rawHp)) : Math.max(0, rawHp);
			} else if (item.hpDelta !== undefined) {
				const current = getEncounterCreatureCurrentHp(target, maxHp);
				const nextHp = current + Number(item.hpDelta);
				target.currentHp = maxHp > 0 ? Math.max(0, Math.min(maxHp, nextHp)) : Math.max(0, nextHp);
			}
			if (item.clearInitiative) {
				target.initiative = null;
			} else if (item.initiative !== undefined) {
				target.initiative = Number(item.initiative);
			}
			const currentConditions = Array.isArray(target.encounterConditions)
				? (target.encounterConditions as string[]).map((c) => String(c))
				: [];
			if (Array.isArray(item.conditions)) {
				target.encounterConditions = Array.from(
					new Set((item.conditions as unknown[]).map((c) => asText(c)).filter(Boolean)),
				);
			} else {
				let nextConditions = [...currentConditions];
				if (Array.isArray(item.addConditions)) {
					for (const cond of item.addConditions as unknown[]) {
						const label = asText(cond);
						if (label && !nextConditions.some((c) => c.toLowerCase() === label.toLowerCase())) {
							nextConditions.push(label);
						}
					}
				}
				if (Array.isArray(item.removeConditions)) {
					const removeSet = new Set(
						(item.removeConditions as unknown[]).map((c) => asText(c).toLowerCase()).filter(Boolean),
					);
					nextConditions = nextConditions.filter((c) => !removeSet.has(c.toLowerCase()));
				}
				if (Array.isArray(item.addConditions) || Array.isArray(item.removeConditions)) {
					target.encounterConditions = nextConditions;
				}
			}
			const key = getParticipantKey(target);
			if (item.clearAcOverride) {
				const nextAc = { ...board.ac };
				delete nextAc[key];
				board = { ...board, ac: nextAc };
				boardDirty = true;
			} else if (item.acOverride !== undefined) {
				board = { ...board, ac: { ...board.ac, [key]: Math.max(0, Number(item.acOverride)) } };
				boardDirty = true;
			}
		}
		encounter.monsters = nextMonsters;
	}
	if (boardDirty) {
		encounter.dmBoard = board;
	}
	return { type: "encounter", saved: encounter };
}

async function dispatchEncounterBoardOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<OperationOutcome> {
	return operationOutcome(await applyEncounterBoardOperation(state, operation), false, true);
}

async function dispatchEncounterPhaseOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<OperationOutcome> {
	return operationOutcome(await applyEncounterPhaseOperation(state, operation), false, true);
}

async function dispatchEncounterTileOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<OperationOutcome> {
	return operationOutcome(await applyEncounterTileOperation(state, operation), false, true);
}

async function dispatchEncounterTrackerOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<OperationOutcome> {
	return operationOutcome(await applyEncounterTrackerOperation(state, operation), false, true);
}

async function dispatchEncounterCombatStateOperation(
	state: AnyRecord,
	operation: AnyRecord,
): Promise<OperationOutcome> {
	return operationOutcome(
		await applyEncounterCombatStateOperation(state, operation),
		false,
		true,
	);
}

const ENTITY_OPERATION_DISPATCHERS = new Map<string, OperationDispatcher>([
	["campaign", dispatchCampaignOperation],
	["session", dispatchSessionOperation],
	["sessions", dispatchSessionOperation],
	["scene", dispatchSceneOperation],
	["scenes", dispatchSceneOperation],
	["encounter", dispatchEncounterOperation],
	["encounters", dispatchEncounterOperation],
	["encounter-creature", dispatchEncounterCreatureOperation],
	["encounter-board", dispatchEncounterBoardOperation],
	["encounter-phase", dispatchEncounterPhaseOperation],
	["encounter-tile", dispatchEncounterTileOperation],
	["encounter-tracker", dispatchEncounterTrackerOperation],
	["encounter-combat-state", dispatchEncounterCombatStateOperation],
]);

function isDispatchableAiOperation(operation: AnyRecord): boolean {
	if (!operation || typeof operation !== "object") return false;
	return (
		!isMonsterOperation(operation) &&
		!isRandomTableOperation(operation) &&
		!isEncounterTemplateOperation(operation)
	);
}

function getEntityOperationDispatcher(
	entity: string,
): OperationDispatcher | null {
	const dispatcher = ENTITY_OPERATION_DISPATCHERS.get(entity);
	if (dispatcher) return dispatcher;
	return entityTypeFromOperation(entity) ? dispatchEntityOperation : null;
}

function getAiOperationDispatcher(
	operation: AnyRecord,
): OperationDispatcher | null {
	if (!isDispatchableAiOperation(operation)) return null;
	const op = asText(operation.op).toLowerCase();
	if (NOTE_OPERATION_NAMES.has(op)) return dispatchNoteOperation;
	const entity = asText(operation.entity).toLowerCase();
	return getEntityOperationDispatcher(entity);
}

async function dispatchAiOperation(
	state: AnyRecord,
	operation: AnyRecord,
	options: AnyRecord,
): Promise<OperationOutcome> {
	const dispatcher = getAiOperationDispatcher(operation);
	try {
		return dispatcher ? await dispatcher(state, operation, options) : operationOutcome(false);
	} catch (error) {
		if (error instanceof BoardValidationError) throw invalidAiPlan(error.message);
		throw error;
	}
}

interface AiOperationChanges {
	hasAppliedChanges: boolean;
	campaignMetaChanged: boolean;
	sessionDataChanged: boolean;
}

function mergeOperationOutcome(
	changes: AiOperationChanges,
	outcome: OperationOutcome,
): void {
	changes.hasAppliedChanges ||= outcome.applied;
	changes.campaignMetaChanged ||= outcome.campaignChanged;
	changes.sessionDataChanged ||= outcome.sessionChanged;
}

function applyPendingEncounterLinks(state: AnyRecord): OperationOutcome {
	const linksResolved = resolvePendingSceneEncounterLinks(state);
	const encountersRemoved = removeCreatedUnlinkedEncounters(state);
	return operationOutcome(
		linksResolved || encountersRemoved,
		false,
		linksResolved || encountersRemoved,
	);
}

async function persistChangedCampaignMeta(
	state: AnyRecord,
	changes: AiOperationChanges,
): Promise<void> {
	if (changes.campaignMetaChanged && state.campaignMeta) {
		await storage.writeCampaign(
			String(state.campaignSlug),
			state.campaignMeta as AnyRecord,
		);
	}
}

async function persistChangedSession(
	state: AnyRecord,
	changes: AiOperationChanges,
	sessionFile: string | null | undefined,
): Promise<AnyRecord | null> {
	const effectiveFile = asText(state.sessionFile || sessionFile);
	if (changes.sessionDataChanged && state.sessionData && effectiveFile) {
		const sessionData = state.sessionData as AnyRecord;
		if (state.typedPlan) {
			return typedSessionRepository.write(
				String(state.campaignSlug),
				effectiveFile,
				sessionData as Parameters<typeof typedSessionRepository.write>[2],
			);
		}
		await storage.writeSession(
			String(state.campaignSlug),
			effectiveFile,
			sessionData,
		);
		return { ...sessionData, fileName: effectiveFile };
	}
	return null;
}

function getChangedCampaignResource(
	state: AnyRecord,
	changes: AiOperationChanges,
): AnyRecord | null {
	return changes.hasAppliedChanges && state.campaignMeta
		? (state.campaignMeta as AnyRecord)
		: null;
}

async function persistAiOperationChanges(
	state: AnyRecord,
	changes: AiOperationChanges,
	sessionFile: string | null | undefined,
): Promise<AnyRecord | null> {
	await persistChangedCampaignMeta(state, changes);
	const sessionResource = await persistChangedSession(
		state,
		changes,
		sessionFile,
	);
	return sessionResource || getChangedCampaignResource(state, changes);
}

async function rollbackPendingScopeMoves(state: AnyRecord): Promise<void> {
	const rollbacks = (state.scopeMoveRollbacks as Array<() => Promise<void>>)
		.splice(0)
		.reverse();
	for (const rollback of rollbacks) {
		await rollback().catch(() => {});
	}
}

function clearPendingScopeMoveRollbacks(state: AnyRecord): void {
	(state.scopeMoveRollbacks as Array<() => Promise<void>>).length = 0;
}

async function applyAndPersistRegularOperations(
	state: AnyRecord,
	operations: AnyRecord[],
	options: AnyRecord,
	changes: AiOperationChanges,
	sessionFile: string | null | undefined,
): Promise<AnyRecord | null> {
	try {
		for (const operation of operations) {
			const outcome = await dispatchAiOperation(state, operation, options);
			if (
				state.typedPlan &&
				!outcome.applied &&
				!isMonsterOperation(operation) &&
				!isRandomTableOperation(operation) &&
				!isEncounterTemplateOperation(operation)
			) {
				throw invalidAiPlan(
					`Could not apply ${operation.op} to ${operation.entity}.`,
				);
			}
			mergeOperationOutcome(changes, outcome);
		}
		mergeOperationOutcome(changes, applyPendingEncounterLinks(state));
		const persisted = await persistAiOperationChanges(
			state,
			changes,
			sessionFile,
		);
		clearPendingScopeMoveRollbacks(state);
		return persisted;
	} catch (error) {
		await rollbackPendingScopeMoves(state);
		throw error;
	}
}

function getUpdatedAiResource(
	updated: AnyRecord | null,
	customBestiaryChange: AnyRecord | null,
	randomTablesChange: AnyRecord | null,
	encounterTemplatesChange: AnyRecord | null,
	campaignMeta: AnyRecord | null,
): AnyRecord | null {
	if (updated) return updated;
	if (
		!campaignMeta &&
		(customBestiaryChange?.hasChanges ||
			randomTablesChange?.hasChanges ||
			encounterTemplatesChange?.hasChanges)
	) {
		const result: AnyRecord = {};
		if (customBestiaryChange?.hasChanges) {
			result.monsters = customBestiaryChange.after;
		}
		if (randomTablesChange?.hasChanges) {
			result.randomTables = randomTablesChange.tables;
		}
		if (encounterTemplatesChange?.hasChanges) {
			result.encounterTemplates = encounterTemplatesChange.templates;
		}
		return result;
	}
	return null;
}

async function applyAiOperations({
	payload,
	campaignSlug,
	sessionFile,
	encounterId,
	entityScope,
	simplifiedNotes = false,
	permissions = {},
	typedPlan = false,
	sharedClientIdMap,
}: {
	payload?: AnyRecord | null;
	campaignSlug?: string;
	sessionFile?: string | null;
	encounterId?: unknown;
	entityScope?: string;
	simplifiedNotes?: boolean;
	permissions?: AnyRecord;
	typedPlan?: boolean;
	sharedClientIdMap?: Map<string, AnyRecord>;
	[key: string]: unknown;
}): Promise<AnyRecord> {
	const safeSlug = String(campaignSlug || "");
	const operations = getAiOperations(payload);
	const targets = await loadAiOperationTargets(safeSlug, sessionFile);
	const state = createAiOperationState({
		operations,
		campaignSlug: safeSlug,
		sessionFile,
		entityScope: String(entityScope || ""),
		encounterId,
		permissions,
		sharedClientIdMap,
		...targets,
	});
	state.typedPlan = typedPlan;
	const normalizerOptions: AnyRecord = {
		simplifiedNotes,
		...(state.typedPlan ? { typedPlan: true } : {}),
	};
	const changes: AiOperationChanges = {
		hasAppliedChanges: false,
		campaignMetaChanged: false,
		sessionDataChanged: false,
	};
	const monsterOperations = getAllowedMonsterOperations(state, operations);
	const randomTableOperations = operations.filter(isRandomTableOperation);
	const encounterTemplateOperations = operations.filter(
		isEncounterTemplateOperation,
	);
	let customBestiaryChange: AnyRecord | null = null;
	let randomTablesChange: AnyRecord | null = null;
	let encounterTemplatesChange: AnyRecord | null = null;

	if (monsterOperations.length > 0) {
		customBestiaryChange = await applyMonsterOperations(
			monsterOperations,
			Boolean(state.typedPlan),
		);
	}
	if (randomTableOperations.length > 0) {
		randomTablesChange = await applyRandomTableOperations(
			randomTableOperations,
			Boolean(state.typedPlan),
			payload?.language,
		);
		if (Array.isArray(randomTablesChange.warnings)) {
			(state.warnings as string[]).push(...(randomTablesChange.warnings as string[]));
		}
	}
	if (encounterTemplateOperations.length > 0) {
		encounterTemplatesChange = await applyEncounterTemplateOperations(
			encounterTemplateOperations,
			state,
			Boolean(state.typedPlan),
		);
		if (Array.isArray(encounterTemplatesChange.warnings)) {
			(state.warnings as string[]).push(
				...(encounterTemplatesChange.warnings as string[]),
			);
		}
	}

	const persistedResource = await applyAndPersistRegularOperations(
		state,
		operations,
		normalizerOptions,
		changes,
		sessionFile,
	);
	const updated = getUpdatedAiResource(
		persistedResource,
		customBestiaryChange,
		randomTablesChange,
		encounterTemplatesChange,
		state.campaignMeta as AnyRecord | null,
	);

	return {
		updated,
		warnings: state.warnings,
		customBestiaryChange,
		randomTablesChange,
		encounterTemplatesChange,
		changedMonsters: customBestiaryChange?.changedMonsters || [],
		createdSessionFile: state.createdSessionFile || null,
		...(state.renamedSessionFile
			? { renamedSessionFile: state.renamedSessionFile }
			: {}),
	};
}

export {
	applyAiOperations,
	mergeAiIgnoredNotes,
};

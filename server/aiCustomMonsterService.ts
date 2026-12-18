import { createRequire } from "node:module";
import storage from "./storage.ts";
import {
	coerceAiText as asText,
	sanitizeAiName as sanitizeMonsterName,
} from "./ai/textUtils.ts";

const require = createRequire(import.meta.url);
const { stripMentionBrackets } = require("../shared/bestiaryUtils.cjs") as {
	stripMentionBrackets: <T>(value: T) => T;
};

type JsonRecord = Record<string, unknown>;

interface MonsterEntryRecord extends JsonRecord {
	name: string;
	entries: unknown[];
}

interface MonsterAcEntry extends JsonRecord {
	ac: number;
}

interface MonsterHpRecord extends JsonRecord {
	average?: number;
	formula?: string;
}

export interface NormalizedCustomMonster extends JsonRecord {
	id: string;
	name: string;
	source: string;
	size: string[];
	type: JsonRecord | string;
	alignment: string[];
	ac: MonsterAcEntry[];
	hp: MonsterHpRecord;
	speed: JsonRecord | { walk: number };
	str: number;
	dex: number;
	con: number;
	int: number;
	wis: number;
	cha: number;
	cr: JsonRecord | string;
	imageUrl?: string;
	originalBestiaryName?: string;
}

function hasOwn(value: unknown, key: string): boolean {
	return Boolean(
		value &&
		typeof value === "object" &&
		Object.prototype.hasOwnProperty.call(value, key),
	);
}

function normalizeMonsterSize(value: unknown): string[] {
	const sizeMap: Record<string, string> = {
		tiny: "T",
		small: "S",
		medium: "M",
		large: "L",
		huge: "H",
		gargantuan: "G",
	};
	const values = Array.isArray(value) ? value : [value || "M"];
	const normalized = values
		.map((item) => {
			const text = asText(item);
			if (!text) return "";
			const upper = text.toUpperCase();
			return ["T", "S", "M", "L", "H", "G"].includes(upper)
				? upper
				: sizeMap[text.toLowerCase()] || "M";
		})
		.filter(Boolean);
	return normalized.length > 0 ? normalized : ["M"];
}

function normalizeMonsterNumber(value: unknown, fallback: number): number {
	const parsed = Number.parseInt(String(value ?? fallback), 10);
	return Number.isFinite(parsed) ? parsed : fallback;
}

function isMonsterObjectValue(value: unknown): value is JsonRecord {
	return Boolean(value && typeof value === "object");
}

function isMonsterRecordValue(value: unknown): value is JsonRecord {
	return isMonsterObjectValue(value) && !Array.isArray(value);
}

function isEmptyMonsterStringListValue(value: unknown): boolean {
	return value === undefined || value === null || value === "";
}

function getMonsterStringListSource(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [value];
}

function normalizeMonsterStringArray(value: unknown): string[] {
	if (isEmptyMonsterStringListValue(value)) return [];
	return getMonsterStringListSource(value)
		.map((item) => asText(item))
		.filter(Boolean);
}

function normalizeMonsterCr(value: unknown): JsonRecord | string {
	if (isMonsterRecordValue(value)) return value;
	return asText(value) || "1";
}

function normalizeMonsterTypedObject(value: unknown): JsonRecord | string {
	if (isMonsterRecordValue(value)) return value;
	const text = asText(value).toLowerCase();
	return text || "monstrosity";
}

function normalizeMonsterAcEntry(entry: unknown): MonsterAcEntry {
	if (isMonsterObjectValue(entry)) {
		return {
			...entry,
			ac: normalizeMonsterNumber(entry.ac, 10),
		};
	}
	return { ac: normalizeMonsterNumber(entry, 10) };
}

function normalizeMonsterAcArray(value: unknown[]): MonsterAcEntry[] {
	return value
		.map(normalizeMonsterAcEntry)
		.filter((entry) => Number.isFinite(entry.ac));
}

function normalizeMonsterAc(value: unknown): MonsterAcEntry[] {
	if (Array.isArray(value) && value.length > 0) {
		return normalizeMonsterAcArray(value);
	}
	if (isMonsterObjectValue(value)) {
		return [{ ...value, ac: normalizeMonsterNumber(value.ac, 10) }];
	}
	return [{ ac: normalizeMonsterNumber(value, 10) }];
}

function normalizeMonsterHpRecord(value: JsonRecord): MonsterHpRecord {
	const next: MonsterHpRecord = { ...value };
	if (hasOwn(next, "average")) {
		next.average = normalizeMonsterNumber(next.average, 1);
	}
	return next;
}

function normalizeMonsterHp(value: unknown): MonsterHpRecord {
	if (isMonsterRecordValue(value)) return normalizeMonsterHpRecord(value);
	return {
		average: normalizeMonsterNumber(value, 1),
		formula: "",
	};
}

function normalizeMonsterSpeed(
	value: unknown,
): JsonRecord | { walk: number } {
	if (isMonsterRecordValue(value)) return value;
	const walk = normalizeMonsterNumber(value, 30);
	return { walk };
}

function normalizeMonsterStringEntry(entry: string): MonsterEntryRecord | null {
	const text = entry.trim();
	return text ? { name: "", entries: [text] } : null;
}

function getMonsterEntryContent(entry: JsonRecord): unknown {
	return entry.text || entry.description || entry.content;
}

function normalizeMonsterEntryValues(entry: JsonRecord): unknown[] {
	if (Array.isArray(entry.entries)) return entry.entries;
	const content = getMonsterEntryContent(entry);
	return content ? [String(content)] : [];
}

function normalizeMonsterObjectEntry(entry: JsonRecord): MonsterEntryRecord {
	const name = asText(entry.name || entry.title);
	return {
		...entry,
		name,
		entries: normalizeMonsterEntryValues(entry),
	};
}

function normalizeMonsterEntry(entry: unknown): MonsterEntryRecord | null {
	if (typeof entry === "string") return normalizeMonsterStringEntry(entry);
	return isMonsterObjectValue(entry) ? normalizeMonsterObjectEntry(entry) : null;
}

function normalizeMonsterEntries(value: unknown): MonsterEntryRecord[] {
	return (Array.isArray(value) ? value : [])
		.map(normalizeMonsterEntry)
		.filter((entry): entry is MonsterEntryRecord =>
			Boolean(entry && entry.entries.length > 0),
		);
}

function copyMonsterObjectField(
	target: NormalizedCustomMonster,
	raw: JsonRecord,
	key: string,
): void {
	if (raw[key] && typeof raw[key] === "object") {
		target[key] = raw[key];
	}
}

const CUSTOM_MONSTER_OBJECT_FIELDS = Object.freeze([
	"save",
	"skill",
	"spellcasting",
	"legendaryGroup",
	"traitTags",
	"actionTags",
	"languageTags",
	"senseTags",
	"damageTags",
	"miscTags",
]);
const CUSTOM_MONSTER_STRING_LIST_FIELDS = Object.freeze([
	"senses",
	"languages",
	"resist",
	"immune",
	"vulnerable",
	"conditionImmune",
	"environment",
]);
const CUSTOM_MONSTER_ENTRY_FIELDS = Object.freeze([
	"trait",
	"action",
	"bonus",
	"reaction",
	"legendary",
	"mythic",
]);
const CUSTOM_MONSTER_NUMERIC_FIELDS = Object.freeze([
	"passive",
	"legendaryActions",
]);

function isCustomMonsterInput(raw: unknown): raw is JsonRecord {
	return Boolean(raw && typeof raw === "object");
}

function getCustomMonsterName(raw: JsonRecord): string {
	return sanitizeMonsterName(raw.name || raw.title);
}

function getCustomMonsterId(raw: JsonRecord): string {
	return asText(raw.id) || storage.createId();
}

function getCustomMonsterSource(): string {
	return storage.CUSTOM_BESTIARY_SOURCE || "CUSTOM";
}

function getCanonicalMonsterValue(canonical: unknown, alias: unknown): unknown {
	return canonical ?? alias;
}

function normalizeMonsterAlignment(raw: JsonRecord): string[] {
	const firstPass = normalizeMonsterStringArray(raw.alignment);
	return firstPass.length > 0
		? normalizeMonsterStringArray(raw.alignment)
		: ["N"];
}

function createCustomMonsterBase(
	raw: JsonRecord,
	name: string,
): NormalizedCustomMonster {
	return {
		id: getCustomMonsterId(raw),
		name,
		source: getCustomMonsterSource(),
		size: normalizeMonsterSize(raw.size),
		type: normalizeMonsterTypedObject(raw.type),
		alignment: normalizeMonsterAlignment(raw),
		ac: normalizeMonsterAc(
			getCanonicalMonsterValue(raw.ac, raw.armor_class),
		),
		hp: normalizeMonsterHp(
			getCanonicalMonsterValue(raw.hp, raw.hit_points),
		),
		speed: normalizeMonsterSpeed(raw.speed),
		str: normalizeMonsterNumber(
			getCanonicalMonsterValue(raw.str, raw.strength),
			10,
		),
		dex: normalizeMonsterNumber(
			getCanonicalMonsterValue(raw.dex, raw.dexterity),
			10,
		),
		con: normalizeMonsterNumber(
			getCanonicalMonsterValue(raw.con, raw.constitution),
			10,
		),
		int: normalizeMonsterNumber(
			getCanonicalMonsterValue(raw.int, raw.intelligence),
			10,
		),
		wis: normalizeMonsterNumber(
			getCanonicalMonsterValue(raw.wis, raw.wisdom),
			10,
		),
		cha: normalizeMonsterNumber(
			getCanonicalMonsterValue(raw.cha, raw.charisma),
			10,
		),
		cr: normalizeMonsterCr(
			getCanonicalMonsterValue(raw.cr, raw.challenge_rating),
		),
	};
}

function projectCustomMonsterIdentity(
	monster: NormalizedCustomMonster,
	raw: JsonRecord,
): void {
	const imageUrl = asText(raw.imageUrl);
	if (imageUrl) monster.imageUrl = imageUrl;
	const originalBestiaryName = sanitizeMonsterName(raw.originalBestiaryName);
	if (originalBestiaryName) monster.originalBestiaryName = originalBestiaryName;
}

function projectCustomMonsterObjectFields(
	monster: NormalizedCustomMonster,
	raw: JsonRecord,
): void {
	for (const key of CUSTOM_MONSTER_OBJECT_FIELDS) {
		copyMonsterObjectField(monster, raw, key);
	}
}

function projectCustomMonsterStringLists(
	monster: NormalizedCustomMonster,
	raw: JsonRecord,
): void {
	for (const key of CUSTOM_MONSTER_STRING_LIST_FIELDS) {
		const values = normalizeMonsterStringArray(raw[key]);
		if (values.length > 0) monster[key] = values;
	}
}

function projectCustomMonsterEntries(
	monster: NormalizedCustomMonster,
	raw: JsonRecord,
): void {
	for (const key of CUSTOM_MONSTER_ENTRY_FIELDS) {
		const entries = normalizeMonsterEntries(raw[key]);
		if (entries.length > 0) monster[key] = entries;
	}
}

function projectCustomMonsterNumericFields(
	monster: NormalizedCustomMonster,
	raw: JsonRecord,
): void {
	for (const key of CUSTOM_MONSTER_NUMERIC_FIELDS) {
		if (
			!hasOwn(raw, key) ||
			raw[key] === undefined ||
			raw[key] === null ||
			raw[key] === ""
		) {
			continue;
		}
		const parsed = normalizeMonsterNumber(raw[key], NaN);
		if (Number.isFinite(parsed)) monster[key] = parsed;
	}
}

const CUSTOM_MONSTER_PROJECTORS = Object.freeze([
	projectCustomMonsterIdentity,
	projectCustomMonsterObjectFields,
	projectCustomMonsterStringLists,
	projectCustomMonsterEntries,
	projectCustomMonsterNumericFields,
]);

export function normalizeCustomMonster(
	raw: unknown,
): NormalizedCustomMonster | null {
	if (!isCustomMonsterInput(raw)) return null;
	const name = getCustomMonsterName(raw);
	if (!name) return null;
	const monster = createCustomMonsterBase(raw, name);
	for (const project of CUSTOM_MONSTER_PROJECTORS) project(monster, raw);

	return stripMentionBrackets(monster);
}

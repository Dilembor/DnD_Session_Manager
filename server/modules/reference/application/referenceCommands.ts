import type { HttpError } from "../../../shared/types.ts";
import { sortByNameQuery } from "../../search/application/searchResults.ts";
import type {
	ReferenceRecord,
	ReferenceRepository,
} from "./ports/referenceRepository.ts";

type SpellRecord = ReferenceRecord;

const SOURCE_PRIORITIES = new Map<string, number>([
	["XPHB", 3],
	["XDMG", 3],
	["PHB", 2],
	["DMG", 2],
]);
const PARSER_ACTION_INTERACTIONS = new Set(["direct", "form", "reference"]);

export function getSourcePriority(source: unknown): number {
	return SOURCE_PRIORITIES.get(String(source || "").toUpperCase()) || 1;
}

export function pickPreferredRecord<T extends ReferenceRecord>(
	current: T | undefined,
	candidate: T,
): T {
	if (!current) return candidate;
	return getSourcePriority(candidate.source) > getSourcePriority(current.source)
		? candidate
		: current;
}

function getReferenceItems(items: unknown): ReferenceRecord[] {
	return Array.isArray(items) ? (items as ReferenceRecord[]) : [];
}

function getReferenceName(item: ReferenceRecord | null | undefined): string {
	return String(item?.name || "").trim();
}

function getExtraReferenceFields(
	item: ReferenceRecord,
	extraFields?: (item: ReferenceRecord) => ReferenceRecord,
): ReferenceRecord {
	return extraFields ? extraFields(item) : {};
}

function getTruthyReferenceField<T>(item: ReferenceRecord | null | undefined, key: string, fallback: T): unknown {
	return item?.[key] || fallback;
}

function projectNamedReferenceRecord(
	item: ReferenceRecord,
	name: string,
	kind: string,
	extraFields?: (item: ReferenceRecord) => ReferenceRecord,
): ReferenceRecord & { name: string } {
	const sources = Array.isArray(item?.sources) ? item.sources : undefined;
	const versions = Array.isArray(item?.versions) ? item.versions : undefined;
	return {
		name,
		kind: getTruthyReferenceField(item, "kind", kind),
		source: getTruthyReferenceField(item, "source", null),
		...(sources ? { sources } : {}),
		...(versions ? { versions } : {}),
		page: getTruthyReferenceField(item, "page", null),
		...getExtraReferenceFields(item, extraFields),
		entries: getTruthyReferenceField(item, "entries", []),
	};
}

function addNamedReferenceRecord(
	byName: Map<string, ReferenceRecord & { name: string }>,
	item: ReferenceRecord,
	kind: string,
	extraFields?: (item: ReferenceRecord) => ReferenceRecord,
): void {
	const name = getReferenceName(item);
	if (!name) return;
	const candidate = projectNamedReferenceRecord(item, name, kind, extraFields);
	const key = name.toLowerCase();
	byName.set(key, pickPreferredRecord(byName.get(key), candidate));
}

function compareReferenceNames(
	left: { name: string },
	right: { name: string },
): number {
	return left.name.localeCompare(right.name);
}

export function normalizeNamedReferenceRecords(
	items: unknown,
	kind: string,
	extraFields?: (item: ReferenceRecord) => ReferenceRecord,
): ReferenceRecord[] {
	const byName = new Map<string, ReferenceRecord & { name: string }>();
	for (const item of getReferenceItems(items)) {
		addNamedReferenceRecord(byName, item, kind, extraFields);
	}
	return Array.from(byName.values()).sort(compareReferenceNames);
}

interface SpellSearchCriteria {
	nameQuery: string;
	level: unknown;
	schoolQuery: string;
}

function matchesSpellName(spell: SpellRecord, nameQuery: string): boolean {
	return nameQuery ? Boolean(String(spell.name || "").toLowerCase().includes(nameQuery)) : true;
}

function matchesSpellLevel(spell: SpellRecord, level: unknown): boolean {
	return level !== undefined ? String(spell.level) === String(level) : true;
}

function matchesSpellSchool(spell: SpellRecord, schoolQuery: string): boolean {
	return schoolQuery ? String(spell.school || "").toLowerCase() === schoolQuery : true;
}

function matchesSpellSearch(spell: SpellRecord, criteria: SpellSearchCriteria): boolean {
	if (
		[
			matchesSpellName(spell, criteria.nameQuery),
			matchesSpellLevel(spell, criteria.level),
			matchesSpellSchool(spell, criteria.schoolQuery),
		].every(Boolean)
	) {
		return true;
	}
	if (Array.isArray(spell.versions)) {
		return (spell.versions as SpellRecord[]).some((v) =>
			[
				matchesSpellName(spell, criteria.nameQuery),
				matchesSpellLevel(v, criteria.level),
				matchesSpellSchool(v, criteria.schoolQuery),
			].every(Boolean),
		);
	}
	return false;
}

function createSpellSearchCriteria(
	name: unknown,
	level: unknown,
	school: unknown,
): SpellSearchCriteria {
	return {
		nameQuery: String(name).toLowerCase(),
		level,
		schoolQuery: String(school).toLowerCase(),
	};
}

async function readIndexedSpellEntry(
	repository: ReferenceRepository,
	[source, fileName]: [string, string],
): Promise<SpellRecord[]> {
	const spells = await repository.readSpellFile(fileName);
	return spells.map((spell) => ({ ...spell, source }));
}

async function readIndexedSpells(repository: ReferenceRepository): Promise<SpellRecord[]> {
	const index = await repository.readSpellIndex();
	if (!index) return [];
	const lists = await Promise.all(
		Object.entries(index).map((entry) => readIndexedSpellEntry(repository, entry)),
	);
	return lists.flat();
}

async function getSearchableSpells(
	repository: ReferenceRepository,
	aggregate: { exists: boolean; spells: SpellRecord[] },
): Promise<SpellRecord[]> {
	return aggregate.exists ? aggregate.spells : readIndexedSpells(repository);
}

async function searchSpells(
	repository: ReferenceRepository,
	{ name = "", level, school = "" }: { name?: unknown; level?: unknown; school?: unknown },
): Promise<SpellRecord[]> {
	const criteria = createSpellSearchCriteria(name, level, school);
	const aggregate = await repository.readSpellAggregate();
	const spells = await getSearchableSpells(repository, aggregate);
	const results = spells.filter((spell) => matchesSpellSearch(spell, criteria));
	sortByNameQuery(results, criteria.nameQuery);
	return results;
}

function projectAggregateSpellSources(spells: SpellRecord[]): string[] {
	const sources = new Set<string>();
	for (const spell of spells) {
		if (typeof spell.source === "string" && spell.source) sources.add(spell.source);
		if (Array.isArray(spell.sources)) {
			for (const s of spell.sources) {
				if (typeof s === "string" && s) sources.add(s);
			}
		}
		if (Array.isArray(spell.versions)) {
			for (const v of spell.versions as SpellRecord[]) {
				if (typeof v?.source === "string" && v.source) sources.add(v.source);
			}
		}
	}
	return [...sources].sort((left, right) => left.localeCompare(right));
}

async function listSpellSources(repository: ReferenceRepository): Promise<string[]> {
	const aggregate = await repository.readSpellAggregate();
	if (aggregate.exists) return projectAggregateSpellSources(aggregate.spells);
	return Object.keys((await repository.readSpellIndex()) || {});
}

async function readNamedReferences(
	repository: ReferenceRepository,
	fileName: string,
	listKey: string,
	kind: string,
	extraFields?: (item: ReferenceRecord) => ReferenceRecord,
): Promise<ReferenceRecord[]> {
	const data = (await repository.readReferenceFile(fileName)) as ReferenceRecord | null;
	return normalizeNamedReferenceRecords(data?.[listKey], kind, extraFields);
}

function isParserActionRecord(item: unknown): boolean {
	if (!item || typeof item !== "object" || Array.isArray(item)) return false;
	const rec = item as ReferenceRecord;
	return Boolean(
		typeof rec.type === "string" &&
			rec.type.trim() &&
			typeof rec.interaction === "string" &&
			PARSER_ACTION_INTERACTIONS.has(rec.interaction) &&
			typeof rec.template === "string" &&
			rec.template.trim() &&
			typeof rec.description === "string" &&
			rec.description.trim(),
	);
}

async function listParserActions(repository: ReferenceRepository): Promise<unknown[]> {
	const data = (await repository.readReferenceFile("parser-actions.json")) as ReferenceRecord | null;
	const actions = Array.isArray(data?.actions) ? data.actions : [];
	return actions.filter(isParserActionRecord);
}

function getReferenceCollection(data: ReferenceRecord | null, key: string): ReferenceRecord[] {
	return (data?.[key] as ReferenceRecord[]) || [];
}

function tagReferenceKind(items: ReferenceRecord[], kind: string): ReferenceRecord[] {
	return items.map((item) => ({ ...item, kind }));
}

function getConditionReferenceItems(data: ReferenceRecord | null): ReferenceRecord[] {
	return [
		...tagReferenceKind(getReferenceCollection(data, "condition"), "condition"),
		...tagReferenceKind(getReferenceCollection(data, "status"), "status"),
	];
}

async function listConditions(repository: ReferenceRepository): Promise<ReferenceRecord[]> {
	const data = (await repository.readReferenceFile("conditions.json")) as ReferenceRecord | null;
	return normalizeNamedReferenceRecords(getConditionReferenceItems(data), "condition");
}

async function readDiseaseReferenceData(
	repository: ReferenceRepository,
): Promise<ReferenceRecord | null> {
	const diseases = (await repository.readReferenceFile("diseases.json")) as ReferenceRecord | null;
	return diseases || ((await repository.readReferenceFile("conditions.json")) as ReferenceRecord | null);
}

function projectDiseaseFields(item: ReferenceRecord): ReferenceRecord {
	return { type: item?.type || null };
}

async function listDiseases(repository: ReferenceRepository): Promise<ReferenceRecord[]> {
	const data = await readDiseaseReferenceData(repository);
	return normalizeNamedReferenceRecords(data?.disease, "disease", projectDiseaseFields);
}

function projectVariantRuleFields(item: ReferenceRecord): ReferenceRecord {
	return { ruleType: item?.ruleType || null };
}

function projectSkillFields(item: ReferenceRecord): ReferenceRecord {
	return { ability: item?.ability || null };
}

function matchesSpellSource(spell: SpellRecord, normalizedSource: string): boolean {
	if (String(spell.source || "").toUpperCase() === normalizedSource) return true;
	if (Array.isArray(spell.sources)) {
		return spell.sources.some((s: unknown) => String(s || "").toUpperCase() === normalizedSource);
	}
	if (Array.isArray(spell.versions)) {
		return (spell.versions as SpellRecord[]).some(
			(v) => String(v?.source || "").toUpperCase() === normalizedSource,
		);
	}
	return false;
}

function getPrimarySpellRecord(spell: SpellRecord): SpellRecord {
	const copy = { ...spell };
	delete copy.versions;
	delete copy.sources;
	return copy;
}

function getAggregateSpellSource(spells: SpellRecord[], source: unknown): SpellRecord[] {
	const sourceText = String(source);
	if (sourceText.toLowerCase() === "all") return spells;
	const normalizedSource = sourceText.toUpperCase();
	const results: SpellRecord[] = [];
	for (const spell of spells) {
		if (String(spell.source || "").toUpperCase() === normalizedSource) {
			results.push(spell);
			continue;
		}
		if (Array.isArray(spell.versions)) {
			const versions = spell.versions as SpellRecord[];
			const versionIndex = versions.findIndex(
				(v) => String(v?.source || "").toUpperCase() === normalizedSource,
			);
			if (versionIndex >= 0) {
				const version = versions[versionIndex];
				const primary = getPrimarySpellRecord(spell);
				const otherVersions = [
					...(primary.source ? [primary] : []),
					...versions.filter((_, idx) => idx !== versionIndex),
				];
				results.push({
					...(spell.name !== undefined && version.name === undefined
						? { name: spell.name }
						: {}),
					...version,
					source: version.source || spell.source,
					...(otherVersions.length > 0 ? { versions: otherVersions } : {}),
				});
				continue;
			}
		}
		if (matchesSpellSource(spell, normalizedSource)) {
			results.push(spell);
		}
	}
	return results;
}

function createSourceNotFoundError(): HttpError {
	const error: HttpError = new Error("Source not found.");
	error.status = 404;
	return error;
}

async function readIndexedSpellSource(
	repository: ReferenceRepository,
	source: string,
): Promise<SpellRecord[]> {
	const index = (await repository.readSpellIndex()) || {};
	const fileName = index[source];
	if (!fileName) throw createSourceNotFoundError();
	const spells = await repository.readSpellFile(fileName);
	return spells.map((spell) => ({ ...spell, source }));
}

async function getSpellSource(
	repository: ReferenceRepository,
	{ source }: { source: string },
): Promise<SpellRecord[]> {
	const aggregate = await repository.readSpellAggregate();
	return aggregate.exists
		? getAggregateSpellSource(aggregate.spells, source)
		: readIndexedSpellSource(repository, source);
}

export function createReferenceCommands(repository: ReferenceRepository) {
	return {
		searchSpells: (query: { name?: unknown; level?: unknown; school?: unknown }) =>
			searchSpells(repository, query),
		listSpellSources: () => listSpellSources(repository),
		listConditions: () => listConditions(repository),
		listDiseases: () => listDiseases(repository),
		listVariantRules: () =>
			readNamedReferences(
				repository,
				"variantrules.json",
				"variantrule",
				"variantrule",
				projectVariantRuleFields,
			),
		listSkills: () =>
			readNamedReferences(repository, "skills.json", "skill", "skill", projectSkillFields),
		listSenses: () => readNamedReferences(repository, "senses.json", "sense", "sense"),
		listParserActions: () => listParserActions(repository),
		getSpellSource: (query: { source: string }) => getSpellSource(repository, query),
	};
}

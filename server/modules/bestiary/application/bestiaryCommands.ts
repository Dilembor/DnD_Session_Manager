import { isDeepStrictEqual } from "node:util";
import { createRequire } from "node:module";
import type { HttpError } from "../../../shared/types.ts";
import { sortByNameQuery } from "../../search/application/searchResults.ts";
import type {
	BestiaryRepository,
	FavoriteMonsterRef as BestiaryFavorite,
	MonsterRecord as BestiaryMonster,
} from "./ports/bestiaryRepository.ts";

type BestiaryRef = {
	id?: string | number;
	name: string;
	source: string;
};
type LegendaryGroup = Record<string, unknown>;

const require = createRequire(import.meta.url);
const { applyArrayMod, clone, normalizeCustomMonsterHpAverage, toArray } = require(
	"../../../../shared/bestiaryUtils.cjs",
) as {
	applyArrayMod: (
		target: Record<string, unknown>,
		property: string,
		mod: Record<string, unknown>,
	) => void;
	clone: <T>(value: T) => T;
	normalizeCustomMonsterHpAverage: (monster: Record<string, unknown>) => Record<string, unknown>;
	toArray: <T>(value: T | T[]) => T[];
};

export const CUSTOM_SOURCE = "CUSTOM";
const LEGENDARY_ARRAY_MODES = Object.freeze([
	"appendArr",
	"prependArr",
	"appendIfNotExistsArr",
	"insertArr",
	"replaceArr",
	"removeArr",
]);

export const normalizeSource = (source: unknown): string =>
	String(source || "")
		.trim()
		.toUpperCase();

const monsterNameKey = (monster: Record<string, unknown> | null | undefined): string =>
	String(monster?.name || "")
		.trim()
		.toLowerCase();

const monsterId = (monster: Record<string, unknown> | null | undefined): string =>
	String(monster?.id || "").trim();

export function findCustomMonsterIndex(
	monsters: BestiaryMonster[],
	identifier: unknown,
): number {
	const target = String(identifier || "").trim();
	if (!target) return -1;
	const idIndex = monsters.findIndex((monster) => monsterId(monster) === target);
	if (idIndex >= 0) return idIndex;
	const key = target.toLowerCase();
	return monsters.findIndex((monster) => monsterNameKey(monster) === key);
}

function fail(message: string, status: number): never {
	const error: HttpError = new Error(message);
	error.status = status;
	throw error;
}

function normalizeReplacementMonsterName(monster: BestiaryMonster): string {
	return String(monster.name || "").trim();
}

function getReplacementMonsterImage(previousMonster: BestiaryMonster | undefined): unknown {
	return previousMonster?.imageUrl || null;
}

function applyReplacementMonsterImageFallback(
	nextMonster: BestiaryMonster,
	previousMonster: BestiaryMonster | undefined,
): void {
	if (Object.prototype.hasOwnProperty.call(nextMonster, "imageUrl")) return;
	nextMonster.imageUrl = getReplacementMonsterImage(previousMonster);
}

export function buildReplacementCustomMonster(
	previousMonster: BestiaryMonster | undefined,
	rawMonster: unknown,
): BestiaryMonster {
	const nextMonster = clone(rawMonster) as BestiaryMonster;
	nextMonster.name = normalizeReplacementMonsterName(nextMonster);
	nextMonster.source = CUSTOM_SOURCE;
	applyReplacementMonsterImageFallback(nextMonster, previousMonster);
	return nextMonster;
}

function groupKey(name: unknown, source: unknown): string {
	return `${String(name || "").trim().toLowerCase()}|${normalizeSource(source)}`;
}

function isLegendaryArrayMod(mod: { mode?: unknown }): boolean {
	return LEGENDARY_ARRAY_MODES.includes(mod.mode as string);
}

function applyLegendarySetProp(
	target: LegendaryGroup,
	mod: { prop: string; value: unknown },
): void {
	target[mod.prop] = clone(mod.value);
}

function applyLegendaryObjectMod(
	target: LegendaryGroup,
	property: string,
	mod: Record<string, unknown>,
): void {
	if (isLegendaryArrayMod(mod)) {
		applyArrayMod(target, property, mod);
		return;
	}
	if (mod.mode === "setProp") {
		applyLegendarySetProp(target, mod as { prop: string; value: unknown });
	}
}

function applyLegendaryPropertyMod(
	target: LegendaryGroup,
	property: string,
	mod: unknown,
): void {
	if (mod === "remove") {
		delete target[property];
		return;
	}
	if (!mod || typeof mod !== "object") return;
	applyLegendaryObjectMod(target, property, mod as Record<string, unknown>);
}

function applyLegendaryPropertyMods(
	target: LegendaryGroup,
	[property, rawMods]: [string, unknown],
): void {
	for (const mod of toArray(rawMods)) {
		applyLegendaryPropertyMod(target, property, mod);
	}
}

function applyLegendaryGroupMods(target: LegendaryGroup, mods: unknown): void {
	if (!mods || typeof mods !== "object") return;
	for (const entry of Object.entries(mods)) {
		applyLegendaryPropertyMods(target, entry);
	}
}

function requireAcyclicLegendaryGroup(currentKey: string, stack: string[]): void {
	if (!stack.includes(currentKey)) return;
	throw new Error(
		`Circular legendary group _copy chain: ${[...stack, currentKey].join(" -> ")}`,
	);
}

function isDirectLegendaryGroup(group: LegendaryGroup): boolean {
	return !group._copy;
}

function cloneDirectLegendaryGroup(group: LegendaryGroup, source: string): LegendaryGroup {
	return { ...(clone(group) as LegendaryGroup), source: group.source || source };
}

function getLegendaryCopySource(group: LegendaryGroup): string {
	const copy = group._copy as { source?: unknown };
	return normalizeSource(copy.source || group.source);
}

function createMissingLegendaryGroupError(group: LegendaryGroup, source: string): Error {
	const copy = group._copy as { name?: unknown };
	return new Error(
		`Base legendary group not found for ${group.name} (${source}): ${copy.name}`,
	);
}

function requireLegendaryGroupBase(
	group: LegendaryGroup,
	source: string,
	index: Map<string, LegendaryGroup>,
): LegendaryGroup {
	const copy = group._copy as { name?: unknown };
	const base = index.get(groupKey(copy.name, source));
	if (!base) throw createMissingLegendaryGroupError(group, source);
	return base;
}

function isLegendaryCopyMetadataKey(key: string): boolean {
	return key === "_copy" || key === "_mod";
}

function overlayLegendaryGroup(resolved: LegendaryGroup, group: LegendaryGroup): void {
	for (const [key, value] of Object.entries(group)) {
		if (isLegendaryCopyMetadataKey(key)) continue;
		resolved[key] = clone(value);
	}
}

function finalizeCopiedLegendaryGroup(
	resolved: LegendaryGroup,
	group: LegendaryGroup,
): LegendaryGroup {
	overlayLegendaryGroup(resolved, group);
	const copy = group._copy as { _mod?: unknown };
	applyLegendaryGroupMods(resolved, copy._mod);
	delete resolved._copy;
	delete resolved._mod;
	return resolved;
}

function resolveLegendaryGroup(
	group: LegendaryGroup,
	index: Map<string, LegendaryGroup>,
	stack: string[] = [],
): LegendaryGroup {
	const source = normalizeSource(group.source);
	const currentKey = groupKey(group.name, source);
	requireAcyclicLegendaryGroup(currentKey, stack);
	if (isDirectLegendaryGroup(group)) {
		return cloneDirectLegendaryGroup(group, source);
	}
	const copySource = getLegendaryCopySource(group);
	const base = requireLegendaryGroupBase(group, copySource, index);
	const resolved = resolveLegendaryGroup(base, index, [...stack, currentKey]);
	return finalizeCopiedLegendaryGroup(resolved, group);
}

export function resolveLegendaryGroups(groups: LegendaryGroup[]): LegendaryGroup[] {
	const index = new Map<string, LegendaryGroup>();
	for (const group of groups) {
		if (group?.name) index.set(groupKey(group.name, group.source), group);
	}
	return groups.map((group) => resolveLegendaryGroup(group, index));
}

function hasReplacementCustomMonster(payload: Record<string, unknown>): boolean {
	return Boolean(payload.monster && typeof payload.monster === "object");
}

function requireReplacementMonsterName(monster: BestiaryMonster): void {
	if (!monster.name) fail("Creature name is required.", 400);
}

function matchesOtherCustomMonsterName(
	monster: BestiaryMonster,
	monsterIndex: number,
	targetIndex: number,
	nameKey: string,
): boolean {
	if (monsterIndex === targetIndex) return false;
	return monsterNameKey(monster) === nameKey;
}

function requireUniqueCustomMonsterName(
	monsters: BestiaryMonster[],
	targetIndex: number,
	nameKey: string,
): void {
	const duplicate = monsters.some((monster, monsterIndex) =>
		matchesOtherCustomMonsterName(monster, monsterIndex, targetIndex, nameKey),
	);
	if (duplicate) fail("Custom creature with this name already exists.", 409);
}

function renameCustomFavorite(
	favorite: BestiaryFavorite,
	previousNameKey: string,
	nextName: string,
): BestiaryFavorite {
	if (monsterNameKey(favorite) !== previousNameKey) return favorite;
	if (normalizeSource(favorite.source) !== CUSTOM_SOURCE) return favorite;
	return { ...favorite, name: nextName, source: CUSTOM_SOURCE };
}

async function persistCustomMonsterRename(
	repository: BestiaryRepository,
	previousNameKey: string,
	nextNameKey: string,
	nextName: string,
): Promise<void> {
	if (nextNameKey === previousNameKey) return;
	const favorites = await repository.readFavorites();
	await repository.writeFavorites(
		favorites.map((favorite) =>
			renameCustomFavorite(favorite, previousNameKey, nextName),
		),
	);
}

function selectPersistedReplacement(
	updated: BestiaryMonster[],
	nextNameKey: string,
	fallback: BestiaryMonster,
): BestiaryMonster {
	return (
		updated.find((monster) => monsterNameKey(monster) === nextNameKey) || fallback
	);
}

async function replaceCustomMonster({
	repository,
	monsters,
	index,
	previous,
	previousNameKey,
	rawMonster,
}: {
	repository: BestiaryRepository;
	monsters: BestiaryMonster[];
	index: number;
	previous: BestiaryMonster;
	previousNameKey: string;
	rawMonster: unknown;
}): Promise<BestiaryMonster> {
	const next = buildReplacementCustomMonster(previous, rawMonster);
	if (previous.id != null) next.id = previous.id;
	requireReplacementMonsterName(next);
	const nextNameKey = monsterNameKey(next);
	requireUniqueCustomMonsterName(monsters, index, nextNameKey);
	monsters[index] = normalizeCustomMonsterHpAverage(next) as BestiaryMonster;
	const updated = (await repository.writeCustomMonsters(monsters)) as BestiaryMonster[];
	await persistCustomMonsterRename(
		repository,
		previousNameKey,
		nextNameKey,
		String(next.name),
	);
	return selectPersistedReplacement(updated, nextNameKey, next);
}

function normalizeCustomImageUrl(payload: Record<string, unknown>): string | null {
	return payload.imageUrl === null ? null : String(payload.imageUrl || "").trim();
}

function matchesPersistedImageMonster(
	monster: BestiaryMonster,
	previousId: string,
	previousNameKey: string,
): boolean {
	if (previousId && monsterId(monster) === previousId) return true;
	return monsterNameKey(monster) === previousNameKey;
}

function selectPersistedImageMonster(
	updated: BestiaryMonster[],
	previousId: string,
	previousNameKey: string,
	fallback: BestiaryMonster,
): BestiaryMonster {
	return (
		updated.find((monster) =>
			matchesPersistedImageMonster(monster, previousId, previousNameKey),
		) || fallback
	);
}

async function updateCustomMonsterImage({
	repository,
	monsters,
	index,
	previous,
	previousId,
	previousNameKey,
	payload,
}: {
	repository: BestiaryRepository;
	monsters: BestiaryMonster[];
	index: number;
	previous: BestiaryMonster;
	previousId: string;
	previousNameKey: string;
	payload: Record<string, unknown>;
}): Promise<BestiaryMonster> {
	const imageUrl = normalizeCustomImageUrl(payload);
	monsters[index] = { ...previous, imageUrl: imageUrl || null };
	const updated = (await repository.writeCustomMonsters(monsters)) as BestiaryMonster[];
	return selectPersistedImageMonster(
		updated,
		previousId,
		previousNameKey,
		monsters[index],
	);
}

function projectAllSourceMonster(monster: BestiaryMonster): BestiaryMonster {
	return {
		...monster,
		source: normalizeSource(monster.source),
	};
}

async function readAllSourceMonsters(repository: BestiaryRepository): Promise<BestiaryMonster[]> {
	const all = await repository.readAllMonsters();
	return all.monsters.map(projectAllSourceMonster);
}

function projectDirectSourceMonster(
	monster: BestiaryMonster,
	sourceData: { fileSource?: string },
): BestiaryMonster {
	return {
		...monster,
		source: normalizeSource(monster.source || sourceData.fileSource),
	};
}

function projectDirectSourceMonsters(sourceData: {
	monsters: BestiaryMonster[];
	fileSource?: string;
}): BestiaryMonster[] {
	return sourceData.monsters.map((monster) =>
		projectDirectSourceMonster(monster, sourceData),
	);
}

function matchesNormalizedMonsterSource(
	monster: BestiaryMonster,
	normalizedSource: string,
): boolean {
	return normalizeSource(monster.source) === normalizedSource;
}

function projectFallbackSourceMonster(monster: BestiaryMonster): BestiaryMonster {
	return {
		...monster,
		source: normalizeSource(monster.source),
	};
}

function projectFallbackSourceMonsters(
	monsters: BestiaryMonster[],
	normalizedSource: string,
): BestiaryMonster[] {
	return monsters
		.filter((monster) => matchesNormalizedMonsterSource(monster, normalizedSource))
		.map(projectFallbackSourceMonster);
}

async function readNamedSourceMonsters(
	repository: BestiaryRepository,
	source: string,
	normalizedSource: string,
): Promise<BestiaryMonster[]> {
	const sourceData = await repository.readSourceMonsters(source);
	if (sourceData) return projectDirectSourceMonsters(sourceData);
	const all = await repository.readAllMonsters();
	if (!all.exists) fail("Source not found.", 404);
	return projectFallbackSourceMonsters(all.monsters, normalizedSource);
}

function isAllBestiarySource(source: unknown): boolean {
	return String(source).toLowerCase() === "all";
}

function matchesBestiarySearchName(monster: BestiaryMonster, nameQuery: string): boolean {
	if (!nameQuery) return true;
	return Boolean(String(monster.name || "").toLowerCase().includes(nameQuery));
}

function matchesBestiarySearchType(monster: BestiaryMonster, typeQuery: string): boolean {
	if (!typeQuery) return true;
	return JSON.stringify(monster.type || "").toLowerCase().includes(typeQuery);
}

function matchesBestiarySearch(
	monster: BestiaryMonster,
	nameQuery: string,
	typeQuery: string,
): boolean {
	const matchesName = matchesBestiarySearchName(monster, nameQuery);
	const matchesType = matchesBestiarySearchType(monster, typeQuery);
	return matchesName && matchesType;
}

function appendBestiarySearchResults(
	results: BestiaryMonster[],
	index: Map<string, BestiaryMonster>,
	nameQuery: string,
	typeQuery: string,
): void {
	for (const monster of index.values()) {
		if (matchesBestiarySearch(monster, nameQuery, typeQuery)) {
			results.push(monster);
		}
	}
}

export function createBestiaryCommands(repository: BestiaryRepository) {
	function mutate<T>(work: () => Promise<T>): Promise<T> {
		return repository.transaction ? repository.transaction(work) : work();
	}

	async function requireCustomTarget(
		identifier: unknown,
	): Promise<{ monsters: BestiaryMonster[]; index: number }> {
		if (!String(identifier || "").trim()) {
			fail("Creature name is required.", 400);
		}
		const monsters = await repository.readCustomMonsters();
		const index = findCustomMonsterIndex(monsters, identifier);
		if (index < 0) fail("Custom creature not found.", 404);
		return { monsters, index };
	}

	async function listCustom(): Promise<BestiaryMonster[]> {
		return (await repository.readCustomMonsters()).map((monster) => ({
			...monster,
			source: CUSTOM_SOURCE,
		}));
	}

	return {
		async resolveReferences({ refs }: { refs: unknown }) {
			if (
				!Array.isArray(refs) ||
				refs.some(
					(ref) =>
						!ref ||
						typeof (ref as BestiaryRef).source !== "string" ||
						typeof (ref as BestiaryRef).name !== "string" ||
						((ref as BestiaryRef).id != null &&
							typeof (ref as BestiaryRef).id !== "string" &&
							typeof (ref as BestiaryRef).id !== "number"),
				)
			) {
				fail("Invalid bestiary references.", 400);
			}
			if (!refs.length) return [];
			const { resolveBestiaryRefs } = await import(
				"../../../../shared/encounterBestiary.mjs"
			);
			return resolveBestiaryRefs(refs as BestiaryRef[], await repository.getIndex());
		},

		async listSources(): Promise<string[]> {
			const all = await repository.readAllMonsters();
			const sources = all.exists
				? all.monsters.map((monster) => monster.source).filter((s): s is string => Boolean(s))
				: await repository.listSourceFiles();
			return [...new Set([...sources, CUSTOM_SOURCE])].sort((left, right) =>
				left.localeCompare(right),
			);
		},

		async listLegendaryGroups(): Promise<LegendaryGroup[]> {
			return resolveLegendaryGroups(await repository.readLegendaryGroups());
		},

		async getSource({ source }: { source: string }): Promise<BestiaryMonster[]> {
			const normalizedSource = normalizeSource(source);
			if (isAllBestiarySource(source)) return readAllSourceMonsters(repository);
			if (normalizedSource === CUSTOM_SOURCE) return listCustom();
			return readNamedSourceMonsters(repository, source, normalizedSource);
		},

		listCustom,

		async search({
			name = "",
			type = "",
		}: { name?: unknown; type?: unknown }): Promise<BestiaryMonster[]> {
			const nameQuery = String(name).toLowerCase();
			const typeQuery = String(type).toLowerCase();
			const results: BestiaryMonster[] = [];
			appendBestiarySearchResults(
				results,
				await repository.getIndex(),
				nameQuery,
				typeQuery,
			);
			sortByNameQuery(results, nameQuery);
			return results;
		},

		async listFavorites(): Promise<BestiaryFavorite[]> {
			return (await repository.readFavorites()).map((favorite) => ({
				...favorite,
				source: normalizeSource(favorite.source),
			}));
		},

		async toggleFavorite({
			name,
			source,
		}: {
			name: string;
			source: string;
		}): Promise<BestiaryFavorite[]> {
			return mutate(async () => {
				const normalizedSource = normalizeSource(source);
				const favorites = await repository.readFavorites();
				const index = favorites.findIndex(
					(favorite) =>
						favorite.name === name &&
						normalizeSource(favorite.source) === normalizedSource,
				);
				if (index >= 0) favorites.splice(index, 1);
				else favorites.push({ name, source: normalizedSource });
				await repository.writeFavorites(favorites);
				return favorites;
			});
		},

		async updateCustom({
			identifier,
			payload = {},
		}: {
			identifier: unknown;
			payload?: Record<string, unknown>;
		}): Promise<BestiaryMonster> {
			return mutate(async () => {
				const { monsters, index } = await requireCustomTarget(identifier);
				const previous = monsters[index];
				const previousNameKey = monsterNameKey(previous);
				const previousId = monsterId(previous);
				if (hasReplacementCustomMonster(payload)) {
					return replaceCustomMonster({
						repository,
						monsters,
						index,
						previous,
						previousNameKey,
						rawMonster: payload.monster,
					});
				}
				return updateCustomMonsterImage({
					repository,
					monsters,
					index,
					previous,
					previousId,
					previousNameKey,
					payload,
				});
			});
		},

		async createCustom(monster: BestiaryMonster): Promise<BestiaryMonster> {
			if (typeof monster?.name !== "string" || !monster.name.trim()) fail("Creature name is required.", 400);
			return repository.transaction(async () => {
				const current = await repository.readCustomMonsters();
				const key = monsterNameKey(monster);
				if (current.some((row) => monsterNameKey(row) === key)) {
					fail("Custom creature with this name already exists.", 409);
				}
				const { id: _id, ...fields } = monster;
				const saved = await repository.writeCustomMonsters([...current, { ...fields, source: CUSTOM_SOURCE }]) as BestiaryMonster[];
				const created = saved.find((row) => monsterNameKey(row) === key);
				if (!created) fail("Monster creation returned no result.", 400);
				return created;
			});
		},

		async replaceCustom({ monsters, expected }: { monsters: unknown[]; expected: BestiaryMonster[] }): Promise<BestiaryMonster[]> {
			if (!Array.isArray(monsters) || !Array.isArray(expected) ||
				expected.some((row) =>
					!row || typeof row !== "object" || Array.isArray(row) ||
					!("name" in row) || typeof row.name !== "string" || !row.name.trim()
				)) {
				fail("Expected a bestiary snapshot.", 400);
			}
			return repository.transaction(async () => {
				const current = await repository.readCustomMonsters();
				const byId = (a: BestiaryMonster, b: BestiaryMonster) => String(a.id).localeCompare(String(b.id));
				if (!isDeepStrictEqual([...current].sort(byId), [...expected].sort(byId))) {
					fail("The bestiary changed elsewhere. Reload before replacing creatures.", 409);
				}
				const normalized = monsters
					.filter((monster): monster is BestiaryMonster => Boolean(monster) && typeof monster === "object")
					.map((monster) => ({
						...monster,
						name: String(monster.name || "").trim(),
						source: CUSTOM_SOURCE,
					}))
					.filter((monster) => Boolean(monster.name));
				return repository.writeCustomMonsters(normalized) as Promise<BestiaryMonster[]>;
			});
		},

		async deleteCustom({ identifier }: { identifier: unknown }): Promise<BestiaryMonster[]> {
			return mutate(async () => {
				const { monsters, index } = await requireCustomTarget(identifier);
				const nameKey = monsterNameKey(monsters[index]);
				const updated = (await repository.writeCustomMonsters(
					monsters.filter((_monster, monsterIndex) => monsterIndex !== index),
				)) as BestiaryMonster[];
				const favorites = await repository.readFavorites();
				const nextFavorites = favorites.filter(
					(favorite) =>
						!(
							monsterNameKey(favorite) === nameKey &&
							normalizeSource(favorite.source) === CUSTOM_SOURCE
						),
				);
				if (nextFavorites.length !== favorites.length) {
					await repository.writeFavorites(nextFavorites);
				}
				return updated;
			});
		},
	};
}

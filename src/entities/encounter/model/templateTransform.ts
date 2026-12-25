import {
	compactBestiaryParticipant,
	setLinkedParticipantName,
} from "../../../../shared/encounterBestiary.mjs";
import {
	importBoard,
	species,
	type Board,
	type BoardMonsterLike,
} from "../../../../shared/encounterBoard.ts";
import {
	ensureEncounterMonsterId,
	isEncounterCharacterParticipant,
	type EncounterMonster,
} from "./participants.ts";
import type {
	EncounterTemplateCreatePayload,
	EncounterTemplateMonster,
	EncounterTemplateRecord,
} from "../api/encounterTemplateApi.ts";

export interface EncounterLike extends Record<string, unknown> {
	id?: string | number;
	name: string;
	monsters: EncounterMonster[];
	dmBoard?: Record<string, unknown>;
	currentTurnId?: string | number | null;
	round?: number;
}

export interface ApplyTemplateOptions {
	mode: "replace" | "hydrate";
	updateName?: boolean;
	preservePlayers?: boolean;
	now?: () => number;
	random?: () => number;
}

export interface BuildTemplateOptions {
	name: string;
	description?: string;
	tags?: string[];
	excludePlayers?: boolean;
	resetCombatState?: boolean;
}

export interface TemplateMonsterSummary {
	total: number;
	groups: Array<{ name: string; count: number }>;
}

export function normalizeTemplateTags(input: string | readonly string[]): string[] {
	const rawList = Array.isArray(input)
		? input
		: String(input || "").split(",");
	const seen = new Set<string>();
	const tags: string[] = [];
	for (const entry of rawList) {
		if (typeof entry !== "string") continue;
		const trimmed = entry.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		tags.push(trimmed);
	}
	return tags;
}

function getBaseMonsterName(monster: EncounterMonster): string {
	const refName = monster.bestiaryRef?.name;
	if (typeof refName === "string" && refName.trim()) {
		return refName.trim();
	}
	const original = typeof monster.originalBestiaryName === "string"
		? monster.originalBestiaryName.trim()
		: "";
	if (original) return original;
	return String(monster.name || "Monster")
		.trim()
		.replace(/\s+#\d+$/, "") || "Monster";
}

export function summarizeTemplateMonsters(
	monsters: readonly EncounterTemplateMonster[] = [],
): TemplateMonsterSummary {
	const counts = new Map<string, { name: string; count: number }>();
	let total = 0;
	for (const monster of monsters) {
		if (!monster || typeof monster !== "object") continue;
		if (isEncounterCharacterParticipant(monster)) continue;
		total += 1;
		const baseName = getBaseMonsterName(monster);
		const key = baseName.toLowerCase();
		const existing = counts.get(key);
		if (existing) {
			existing.count += 1;
		} else {
			counts.set(key, { name: baseName, count: 1 });
		}
	}
	return {
		total,
		groups: [...counts.values()],
	};
}

function cloneJson<T>(value: T): T {
	if (value === undefined || value === null) return value;
	return JSON.parse(JSON.stringify(value)) as T;
}

function safeImportBoard(
	rawBoard: Record<string, unknown> | undefined,
	idMap: Map<string, string>,
): Board | undefined {
	if (!rawBoard || typeof rawBoard !== "object") return undefined;
	try {
		return importBoard(cloneJson(rawBoard) as unknown as Board, idMap, "Invalid encounter board");
	} catch {
		return undefined;
	}
}

export function applyEncounterTemplateToEncounter<T extends EncounterLike>(
	currentEncounter: T,
	template: Pick<EncounterTemplateRecord, "name" | "monsters" | "dmBoard">,
	options: ApplyTemplateOptions,
): T {
	const {
		mode,
		updateName = false,
		preservePlayers = true,
		now = Date.now,
		random = Math.random,
	} = options;

	const rawTemplateMonsters = Array.isArray(template.monsters) ? template.monsters : [];
	const filteredTemplateMonsters = preservePlayers
		? rawTemplateMonsters.filter((m) => !isEncounterCharacterParticipant(m))
		: rawTemplateMonsters;

	const idMap = new Map<string, string>();
	const timestamp = now();
	const freshMonsters: EncounterMonster[] = filteredTemplateMonsters.map((monster, index) => {
		const nextInstanceId = `inst-${timestamp}-${index}-${Math.floor(random() * 10000)}`;
		if (monster.instanceId != null && String(monster.instanceId) !== "") {
			idMap.set(String(monster.instanceId), nextInstanceId);
		}
		return ensureEncounterMonsterId({
			...cloneJson(monster),
			instanceId: nextInstanceId,
		});
	});

	const trimmedTemplateName = String(template.name || "").trim();
	const nextName = updateName && trimmedTemplateName
		? trimmedTemplateName
		: currentEncounter.name;

	if (mode === "replace") {
		const existingPlayers = preservePlayers
			? (currentEncounter.monsters || []).filter(isEncounterCharacterParticipant)
			: [];
		const next: T = {
			...currentEncounter,
			name: nextName,
			monsters: [...existingPlayers, ...freshMonsters],
			currentTurnId: null,
			round: 1,
		};
		delete next.dmBoard;
		const importedBoard = safeImportBoard(template.dmBoard, idMap);
		if (importedBoard) {
			next.dmBoard = importedBoard as unknown as Record<string, unknown>;
		}
		return next;
	}

	// Hydrate / additive mode: preserve existing participants, combat state, and board layout.
	const updatedMonsters: EncounterMonster[] = [...(currentEncounter.monsters || [])];
	for (const monster of freshMonsters) {
		if (isEncounterCharacterParticipant(monster)) {
			updatedMonsters.push(monster);
			continue;
		}
		const baseName = getBaseMonsterName(monster);
		const lowerBase = baseName.toLowerCase();
		const matching = updatedMonsters
			.map((item, idx) => ({ item, idx }))
			.filter(
				({ item }) =>
					!isEncounterCharacterParticipant(item) &&
					getBaseMonsterName(item).toLowerCase() === lowerBase,
			);
		if (matching.length === 0) {
			updatedMonsters.push(monster);
			continue;
		}
		if (matching.length === 1) {
			const first = matching[0];
			const firstName = String(first.item.name || "").trim();
			const hasCustomOverride =
				Boolean(first.item.nameOverride) ||
				(Boolean(firstName) && firstName.toLowerCase() !== lowerBase && !/#\d+$/.test(firstName));
			if (!hasCustomOverride && !/#\d+$/.test(firstName)) {
				updatedMonsters[first.idx] = setLinkedParticipantName(first.item, `${baseName} #1`);
			}
		}
		let maxNum = matching.length;
		for (const { item } of matching) {
			const match = String(item.name || "").match(/#(\d+)$/);
			if (match) {
				const num = Number.parseInt(match[1], 10);
				if (num > maxNum) maxNum = num;
			}
		}
		const incomingName = String(monster.name || "").trim();
		const incomingHasCustomOverride =
			Boolean(monster.nameOverride) &&
			String(monster.nameOverride).replace(/\s+#\d+$/, "").toLowerCase() !== lowerBase;
		const numbered = incomingHasCustomOverride
			? monster
			: setLinkedParticipantName(
					monster,
					`${incomingName.replace(/\s+#\d+$/, "") || baseName} #${maxNum + 1}`,
				);
		updatedMonsters.push(numbered);
	}

	const next: T = {
		...currentEncounter,
		name: nextName,
		monsters: updatedMonsters,
	};

	const importedBoard = safeImportBoard(template.dmBoard, idMap);
	if (!currentEncounter.dmBoard && importedBoard) {
		next.dmBoard = importedBoard as unknown as Record<string, unknown>;
	} else if (currentEncounter.dmBoard && typeof currentEncounter.dmBoard === "object") {
		const currentBoard = cloneJson(currentEncounter.dmBoard) as unknown as Partial<Board>;
		const addedSpecies = new Set(
			freshMonsters
				.filter((m) => !isEncounterCharacterParticipant(m))
				.map((m) => species(m as BoardMonsterLike)),
		);
		const mergedAc = {
			...(currentBoard.ac && typeof currentBoard.ac === "object" ? currentBoard.ac : {}),
			...(importedBoard?.ac || {}),
		};
		const mergedResources = {
			...(currentBoard.resources && typeof currentBoard.resources === "object"
				? currentBoard.resources
				: {}),
			...(importedBoard?.resources || {}),
		};
		const mergedHiddenResources = {
			...(currentBoard.hiddenResources && typeof currentBoard.hiddenResources === "object"
				? currentBoard.hiddenResources
				: {}),
			...(importedBoard?.hiddenResources || {}),
		};
		const nextHidden = Array.isArray(currentBoard.hidden)
			? currentBoard.hidden.filter((name) => !addedSpecies.has(name.toLowerCase()) && !addedSpecies.has(name))
			: [];
		next.dmBoard = {
			...currentBoard,
			ac: mergedAc,
			resources: mergedResources,
			hiddenResources: mergedHiddenResources,
			hidden: nextHidden,
		};
	}

	return next;
}

export function buildEncounterTemplateFromEncounter(
	encounter: EncounterLike,
	options: BuildTemplateOptions,
): EncounterTemplateCreatePayload {
	const {
		name,
		description = "",
		tags = [],
		excludePlayers = true,
		resetCombatState = true,
	} = options;

	const rawMonsters = Array.isArray(encounter.monsters) ? encounter.monsters : [];
	const filtered = excludePlayers
		? rawMonsters.filter((m) => !isEncounterCharacterParticipant(m))
		: rawMonsters;

	const monsters: EncounterTemplateMonster[] = filtered.map((monster) => {
		const cloned = cloneJson(monster) as EncounterTemplateMonster;
		if (resetCombatState) {
			const maxHp = Number(cloned.hit_points);
			if (Number.isFinite(maxHp) && maxHp >= 0) {
				cloned.currentHp = maxHp;
			}
			delete cloned.initiative;
			delete cloned.encounterConditions;
		}
		return compactBestiaryParticipant(cloned);
	});

	let dmBoard: Record<string, unknown> | undefined;
	if (encounter.dmBoard && typeof encounter.dmBoard === "object") {
		const clonedBoard = cloneJson(encounter.dmBoard) as Record<string, unknown>;
		if (resetCombatState) {
			clonedBoard.active = "p1";
			clonedBoard.round = 1;
			if (clonedBoard.resources && typeof clonedBoard.resources === "object") {
				const rawResources = clonedBoard.resources as Record<string, unknown>;
				const resetResources: Record<string, unknown> = {};
				for (const [key, list] of Object.entries(rawResources)) {
					if (!Array.isArray(list)) continue;
					resetResources[key] = list.map((res) => {
						if (!res || typeof res !== "object") return res;
						const record = res as Record<string, unknown>;
						const max = Number(record.max);
						return {
							...record,
							...(Number.isFinite(max) && max > 0 ? { left: max } : {}),
						};
					});
				}
				clonedBoard.resources = resetResources;
			}
		}
		dmBoard = clonedBoard;
	}

	const payload: EncounterTemplateCreatePayload = {
		name: name.trim(),
		description,
		tags: normalizeTemplateTags(tags),
		monsters,
	};
	if (dmBoard) {
		payload.dmBoard = dmBoard;
	}
	return payload;
}

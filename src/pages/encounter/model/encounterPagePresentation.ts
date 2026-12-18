import {
	bestiaryRefKey,
	createBestiaryRef,
	hasStatBlockChanges,
	hydrateBestiaryParticipant,
	localizeBestiaryParticipant,
	setLinkedParticipantName,
} from "../../../../shared/encounterBestiary.mjs";
import type {
	CampaignEntityRecord,
	CampaignRecord,
	CharacterData,
} from "../../../entities/campaign/index.js";
import { MonsterStatBlockModel } from "../../../entities/bestiary/index.js";
import {
	createEncounterCharacterParticipant,
	ensureEncounterMonsterId,
	isEncounterCharacterParticipant,
} from "../../../entities/encounter/index.js";
import type { EncounterEditorState } from "../../../features/encounter-editor/index.js";
import {
	addSourceMonsterImageToDraft,
	getFirstChangedMonster,
	type AiGenerationResult,
	type AiHistoryEntry,
	type AiHistoryRestoreResult,
} from "../../../features/ai/index.js";
import { getFirstGeneratedMonster } from "../../../features/ai-edit-monster/model.js";
import type {
	EncounterSyncEvent,
	EncounterUpdateOptions,
	EncounterViewModel,
	EncounterViewParticipant,
	EncounterViewSession,
	EncounterViewState,
	MonsterAiUpdateOptions,
} from "./contracts.ts";

export type EncounterNavigationAction = "close-bestiary" | "back" | "none";
export type EncounterHistoryAction = "undo" | "redo" | "none";

export interface EncounterKeyboardInput {
	key: string;
	code: string;
	shiftKey: boolean;
	isEditableTarget: boolean;
	isHistoryShortcut: boolean;
	shouldUseAppHistory: boolean;
	showBestiary: boolean;
}

export interface EncounterEditableTarget {
	tagName?: unknown;
	isContentEditable?: unknown;
}

export type EncounterLoadPlan =
	| { kind: "retry"; retries: number }
	| { kind: "not-found" }
	| {
			kind: "loaded";
			encounter: EncounterViewState;
			selectedInstance: EncounterViewParticipant | null;
	  };

export type EncounterMonsterDropPlan =
	| { kind: "none" }
	| {
			kind: "persist";
			encounter: EncounterViewState;
	  };

export type EncounterUpdatePlan =
	| { kind: "none" }
	| {
			kind: "update";
			encounter: EncounterViewState;
			persist: boolean;
			saveDebounceMs: number;
			preferredId: string | null;
	  };

export interface EncounterMonsterRowStats {
	ac: string | number;
	maxHp: string | number;
}

export interface EncounterDiceResultInput {
	result?: { total?: unknown } | null;
	context?: {
		kind?: string;
		campaignSlug?: string;
		sessionId?: string;
		encounterId?: string;
		instanceId?: string;
	} | null;
	campaignSlug: string;
	sessionId: string;
	encounterId: string;
	encounter: EncounterViewState | null;
}

export interface EncounterDiceHpUpdate {
	encounter: EncounterViewState;
	preferredId: string;
}

export interface EncounterDiceProcessingInput extends EncounterDiceResultInput {
	resultId?: string | number;
	processedResultId?: string | number | null;
}

export interface EncounterDiceProcessingEffects {
	onProcessed: (resultId: string | number) => void;
	onUpdate: (update: EncounterDiceHpUpdate) => void;
}

export type EncounterAiDraftMode = "local" | "global";
export type EncounterAiRestoreMode = "apply" | "undo";

export interface EncounterAiResultEffects {
	onDraftMode: (mode: EncounterAiDraftMode) => void;
	onDraftEntry: (entry: AiHistoryEntry | null) => void;
	onMonsterUpdate: (instanceId: string, monster: EncounterViewParticipant) => void;
}

export interface EncounterAiRestoreEffects {
	onEntry: (entry: AiHistoryEntry) => void;
	onLocalUpdate: (session: EncounterViewSession) => void;
	onMonsterUpdate: (instanceId: string, monster: EncounterViewParticipant) => void;
}

export interface EncounterAiRestoreLifecycle {
	request(): Promise<AiHistoryRestoreResult | null>;
	onResult(result: AiHistoryRestoreResult | null): void;
	onError(error: unknown): void;
	onComplete(): void;
}

export type EncounterParticipantSelectionPlan =
	| { kind: "open-character"; character: EncounterViewParticipant }
	| {
			kind: "select";
			participant: EncounterViewParticipant;
			focusInstanceId: string | null;
	  };

export interface EncounterParticipantSelectionEffects {
	onOpenCharacter(character: EncounterViewParticipant): void;
	onSelect(participant: EncounterViewParticipant): void;
	onFocus(instanceId: string): void;
}

export interface EncounterNavigationEffects {
	onHandled(): void;
	onCloseBestiary(): void;
	onBack(): void;
}

export interface EncounterHistoryEffects {
	onHandled(): void;
	onUndo(): void;
	onRedo(): void;
}

export interface EncounterAddCharacterPlan {
	encounter: EncounterViewState;
	participant: EncounterViewParticipant;
	preferredId: string | null;
	displayName: string;
}

export interface EncounterRenamePlan {
	encounter: EncounterViewState;
}

export interface EncounterGridProjection {
	monsters: EncounterViewParticipant[];
	representativeByInstanceId: Map<string, string>;
}

export type EncounterDisplayMode = "grid" | "single";

export interface EncounterPlayerCreationLifecycle {
	request(): Promise<CampaignEntityRecord | null>;
	onRefresh(): void;
	onAdd(character: CampaignEntityRecord): void;
	onReset(): void;
	onError(error: unknown): void;
	onComplete(): void;
}

export function getEncounterRenderContext(
	view: EncounterViewModel,
	campaign: CampaignRecord | null,
	sessionId: string | null,
) {
	if (!view.encounter || !campaign || !sessionId) return null;
	return { encounter: view.encounter, campaign, sessionId };
}

export function getEncounterSelectedGridId(
	selected: EncounterViewParticipant | null,
	representatives: Map<string, string>,
): string | null {
	if (!selected) return null;
	const instanceId = String(selected.instanceId || selected.id || "");
	return representatives.get(instanceId) || instanceId;
}

export function getEncounterLayout(
	displayMode: EncounterDisplayMode,
	gridColumns: number,
	monsterCount: number,
) {
	return {
		displayMode: monsterCount === 1 ? "single" as const : displayMode,
		gridColumns: Math.max(1, Math.min(gridColumns, monsterCount || 1)),
	};
}

export function applyEncounterGeneratedMonsterResult(
	data: AiGenerationResult | null,
	sourceMonster: EncounterViewParticipant,
	draftMode: EncounterAiDraftMode,
	targetInstanceId: string | null,
	effects: EncounterAiResultEffects,
): void {
	const draftEntry = getEncounterGeneratedDraftEntry(data);
	if (draftEntry) {
		applyEncounterGeneratedDraft(draftEntry, sourceMonster, draftMode, effects);
		return;
	}
	applyEncounterGeneratedUpdate(data?.updated, targetInstanceId, effects);
}

function getEncounterGeneratedDraftEntry(
	data: AiGenerationResult | null,
): AiHistoryEntry | null {
	if (!data?.draft) return null;
	return data.aiResponse || null;
}

function applyEncounterGeneratedDraft(
	entry: AiHistoryEntry,
	sourceMonster: EncounterViewParticipant,
	draftMode: EncounterAiDraftMode,
	effects: EncounterAiResultEffects,
): void {
	effects.onDraftMode(draftMode);
	effects.onDraftEntry(addSourceMonsterImageToDraft(entry, sourceMonster) || null);
}

function applyEncounterGeneratedUpdate(
	updated: unknown,
	targetInstanceId: string | null,
	effects: EncounterAiResultEffects,
): void {
	if (!targetInstanceId) return;
	const monster = getFirstGeneratedMonster(updated);
	if (monster) {
		effects.onMonsterUpdate(targetInstanceId, monster as EncounterViewParticipant);
	}
}

export function applyEncounterMonsterRestoreResult(
	result: AiHistoryRestoreResult | null,
	fallbackEntry: AiHistoryEntry,
	draftMode: EncounterAiDraftMode,
	mode: EncounterAiRestoreMode,
	resourceIds: string[] | undefined,
	targetInstanceId: string | null,
	effects: EncounterAiRestoreEffects,
): void {
	const entry = result?.response || fallbackEntry;
	effects.onEntry(entry);
	if (draftMode === "local") {
		applyEncounterLocalRestore(result, effects);
		return;
	}
	applyEncounterGlobalRestore(entry, mode, resourceIds, targetInstanceId, effects);
}

function applyEncounterLocalRestore(
	result: AiHistoryRestoreResult | null,
	effects: EncounterAiRestoreEffects,
): void {
	if (result?.updated) effects.onLocalUpdate(result.updated as EncounterViewSession);
}

function applyEncounterGlobalRestore(
	entry: AiHistoryEntry,
	mode: EncounterAiRestoreMode,
	resourceIds: string[] | undefined,
	targetInstanceId: string | null,
	effects: EncounterAiRestoreEffects,
): void {
	if (mode === "undo" || !targetInstanceId) return;
	const monster = getFirstChangedMonster(entry, resourceIds);
	if (monster) {
		effects.onMonsterUpdate(targetInstanceId, monster as EncounterViewParticipant);
	}
}

export async function executeEncounterAiRestoreRequest(
	lifecycle: EncounterAiRestoreLifecycle,
): Promise<void> {
	try {
		lifecycle.onResult(await lifecycle.request());
	} catch (error) {
		lifecycle.onError(error);
	} finally {
		lifecycle.onComplete();
	}
}

export async function executeEncounterPlayerCreation(
	lifecycle: EncounterPlayerCreationLifecycle,
): Promise<void> {
	try {
		const character = await lifecycle.request();
		lifecycle.onRefresh();
		lifecycle.onAdd(requireCreatedEncounterCharacter(character));
		lifecycle.onReset();
	} catch (error) {
		lifecycle.onError(error);
	} finally {
		lifecycle.onComplete();
	}
}

function requireCreatedEncounterCharacter(
	character: CampaignEntityRecord | null,
): CampaignEntityRecord {
	if (!character) throw new Error("Entity creation returned no result");
	return character;
}

export function isCustomBestiarySource(source: unknown): boolean {
	return String(source || "").toUpperCase() === "CUSTOM";
}

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasCustomLocalDisplayName(monster: EncounterViewParticipant): boolean {
	if (!monster.bestiaryRef || !monster.nameOverride) return false;
	const override = String(monster.nameOverride).trim();
	const baseName = getBaseMonsterName(monster);
	if (!override || !baseName) return false;
	if (override.toLowerCase() === baseName.toLowerCase()) return false;
	return !new RegExp(`^${escapeRegex(baseName)}\\s+#\\d+$`, "i").test(override);
}

export function getEncounterGridMonsterKey(
	monster: EncounterViewParticipant,
): string {
	if (monster._localOverride || monster.bestiaryMissing) {
		return getLocalMonsterKey(monster);
	}
	const baseKey = getOfficialMonsterGridKey(monster);
	return hasCustomLocalDisplayName(monster)
		? `${baseKey}|${normalizeKeyPart(monster.nameOverride)}`
		: baseKey;
}

function getOfficialMonsterGridKey(monster: EncounterViewParticipant): string {
	const baseName = normalizeKeyPart(getPreferredGridMonsterName(monster));
	if (!baseName) return String(monster.instanceId || "");
	return `${baseName}|${normalizeKeyPart(monster.source)}`;
}

function getPreferredGridMonsterName(monster: EncounterViewParticipant): unknown {
	return monster.originalBestiaryName || monster.bestiaryRef?.name || monster.name;
}

export function getEncounterGridProjection(
	participants: readonly EncounterViewParticipant[],
): EncounterGridProjection {
	const projection: EncounterGridProjection = {
		monsters: [],
		representativeByInstanceId: new Map(),
	};
	const representativeByKey = new Map<string, string>();
	participants
		.filter((participant) => !isEncounterCharacterParticipant(participant))
		.forEach((monster) => addEncounterGridMonster(monster, projection, representativeByKey));
	return projection;
}

function addEncounterGridMonster(
	monster: EncounterViewParticipant,
	projection: EncounterGridProjection,
	representativeByKey: Map<string, string>,
): void {
	const key = getEncounterGridMonsterKey(monster);
	const instanceId = getEncounterParticipantId(monster);
	const representativeId = representativeByKey.get(key) || instanceId;
	if (!representativeByKey.has(key)) {
		representativeByKey.set(key, representativeId);
		projection.monsters.push(monster);
	}
	projection.representativeByInstanceId.set(instanceId, representativeId);
}

function getEncounterParticipantId(participant: EncounterViewParticipant): string {
	return String(participant.instanceId || participant.id || "");
}

export function getAvailableEncounterCharacters(
	participants: readonly EncounterViewParticipant[],
	characters: readonly CampaignEntityRecord[],
): CampaignEntityRecord[] {
	const addedIds = new Set(
		participants
			.filter(isEncounterCharacterParticipant)
			.map((entry) => String(entry.originalCharacterId || entry.id || "")),
	);
	return characters.filter((character) => isCharacterAvailable(character, addedIds));
}

function isCharacterAvailable(
	character: CampaignEntityRecord,
	addedIds: ReadonlySet<string>,
): boolean {
	const id = String(character.id || "");
	return !id || !addedIds.has(id);
}

export function getEncounterParticipantSelectionPlan(
	participant: EncounterViewParticipant,
	selectedInstanceId: string | undefined,
	displayMode: "grid" | "single",
): EncounterParticipantSelectionPlan {
	if (isEncounterCharacterParticipant(participant)) {
		return getCharacterSelectionPlan(participant, selectedInstanceId);
	}
	return {
		kind: "select",
		participant,
		focusInstanceId: displayMode === "grid"
			? getEncounterParticipantId(participant)
			: null,
	};
}

function getCharacterSelectionPlan(
	character: EncounterViewParticipant,
	selectedInstanceId: string | undefined,
): EncounterParticipantSelectionPlan {
	return selectedInstanceId === character.instanceId
		? { kind: "open-character", character }
		: { kind: "select", participant: character, focusInstanceId: null };
}

export function executeEncounterParticipantSelection(
	plan: EncounterParticipantSelectionPlan,
	effects: EncounterParticipantSelectionEffects,
): void {
	if (plan.kind === "open-character") {
		effects.onOpenCharacter(plan.character);
		return;
	}
	effects.onSelect(plan.participant);
	if (plan.focusInstanceId) effects.onFocus(plan.focusInstanceId);
}

export function getEncounterAddCharacterPlan(
	encounter: EncounterViewState | null,
	character: CampaignEntityRecord,
): EncounterAddCharacterPlan | null {
	if (!encounter) return null;
	const participant = createEncounterCharacterParticipant(character) as EncounterViewParticipant;
	return {
		encounter: { ...encounter, monsters: [...encounter.monsters, participant] },
		participant,
		preferredId: participant.instanceId || null,
		displayName: String(participant.name || ""),
	};
}

export function getEncounterRenamePlan(
	encounter: EncounterViewState | null,
	name: unknown,
): EncounterRenamePlan | null {
	if (!encounter) return null;
	if (!isEncounterRenameValue(name, encounter.name)) return null;
	return { encounter: { ...encounter, name } };
}

function isEncounterRenameValue(name: unknown, currentName: string): name is string {
	return typeof name === "string" && Boolean(name) && name !== currentName;
}

function getLocalMonsterKey(monster: EncounterViewParticipant): string {
	return `local:${monster.instanceId || monster.id || monster.name || ""}`;
}

function normalizeKeyPart(value: unknown): string {
	return String(value || "").trim().toLowerCase();
}

export function createEmptyEncounterCharacterDraft(now = Date.now()): CharacterData {
	return {
		id: `new-character-${now}`,
		firstName: "",
		lastName: "",
		race: "",
		class: "",
		level: 1,
		motivation: "",
		description: "",
		trait: "",
		notes: [{ id: now + 1, title: "", text: "", collapsed: false }],
		collapsed: false,
		isNotesCollapsed: false,
	};
}

export function resolveEncounterHpInputValue(
	inputValue: unknown,
	previousHp: unknown,
): number {
	const text = String(inputValue ?? "").trim();
	const previousValue = parseInteger(previousHp);
	const relativeMatch = text.match(/^([+-])\s*(\d+)$/);
	if (!relativeMatch) return Math.max(0, parseInteger(text));
	return applyRelativeHp(previousValue, relativeMatch[1], relativeMatch[2]);
}

function applyRelativeHp(previous: number, operator: string, value: string): number {
	const delta = parseInteger(value);
	return Math.max(0, operator === "-" ? previous - delta : previous + delta);
}

function parseInteger(value: unknown): number {
	return Number.parseInt(String(value ?? ""), 10) || 0;
}

export function getEncounterMonsterRowStats(
	monster: EncounterViewParticipant,
): EncounterMonsterRowStats {
	const modelInput: Record<string, unknown> = { ...monster };
	const model = new MonsterStatBlockModel(modelInput);
	return {
		ac: String(getFirstEncounterStat([model.ac.val, monster.armor_class], "-")),
		maxHp: Number(getFirstEncounterStat([monster.hit_points, model.hp.val], 0)) || 0,
	};
}

function getFirstEncounterStat(
	values: readonly unknown[],
	fallback: unknown,
): unknown {
	return values.find(isEncounterStatDefined) ?? fallback;
}

function isEncounterStatDefined(value: unknown): boolean {
	return value !== null && value !== undefined;
}

const ENCOUNTER_BACK_KEYS = new Set(["Backspace", "Escape"]);

export function getEncounterNavigationAction(
	input: EncounterKeyboardInput,
): EncounterNavigationAction {
	if (shouldCloseEncounterBestiary(input)) return "close-bestiary";
	if (input.isEditableTarget) return "none";
	return ENCOUNTER_BACK_KEYS.has(input.key) ? "back" : "none";
}

export function executeEncounterNavigationAction(
	action: EncounterNavigationAction,
	effects: EncounterNavigationEffects,
): void {
	if (action === "none") return;
	effects.onHandled();
	if (action === "close-bestiary") effects.onCloseBestiary();
	if (action === "back") effects.onBack();
}

function shouldCloseEncounterBestiary(input: EncounterKeyboardInput): boolean {
	return input.key === "Escape" && input.showBestiary;
}

export function isEncounterEditableTarget(
	target: EncounterEditableTarget | null | undefined,
): boolean {
	return isEncounterTextInputTarget(target) || Boolean(target?.isContentEditable);
}

function isEncounterTextInputTarget(
	target: EncounterEditableTarget | null | undefined,
): boolean {
	return ["INPUT", "TEXTAREA"].includes(getEncounterTargetTagName(target));
}

function getEncounterTargetTagName(
	target: EncounterEditableTarget | null | undefined,
): string {
	return String(target?.tagName || "");
}

interface EncounterHistoryKeyPolicy {
	plain: EncounterHistoryAction;
	shift: EncounterHistoryAction;
}

const ENCOUNTER_HISTORY_KEY_POLICIES: Record<string, EncounterHistoryKeyPolicy> = {
	KeyZ: { plain: "undo", shift: "redo" },
	KeyY: { plain: "redo", shift: "redo" },
};

export function getEncounterHistoryAction(
	input: EncounterKeyboardInput,
): EncounterHistoryAction {
	if (!canUseEncounterHistory(input)) return "none";
	const policy = ENCOUNTER_HISTORY_KEY_POLICIES[input.code];
	if (!policy) return "none";
	return input.shiftKey ? policy.shift : policy.plain;
}

export function executeEncounterHistoryAction(
	action: EncounterHistoryAction,
	effects: EncounterHistoryEffects,
): void {
	if (action === "none") return;
	effects.onHandled();
	if (action === "undo") effects.onUndo();
	if (action === "redo") effects.onRedo();
}

function canUseEncounterHistory(input: EncounterKeyboardInput): boolean {
	return input.isHistoryShortcut &&
		(!input.isEditableTarget || input.shouldUseAppHistory);
}

export function shouldReloadEncounterFromSync(
	event: EncounterSyncEvent | null | undefined,
	campaignSlug: string,
	sessionId: string,
	hasPendingSave: boolean,
): boolean {
	if (!canProcessEncounterSync(event, hasPendingSave)) return false;
	if (!matchesEncounterSyncScope(event, campaignSlug, sessionId)) return false;
	return isEncounterSyncResource(event?.resource);
}

function canProcessEncounterSync(
	event: EncounterSyncEvent | null | undefined,
	hasPendingSave: boolean,
): event is EncounterSyncEvent {
	return Boolean(event?.version) && !hasPendingSave;
}

function isEncounterSyncResource(resource: unknown): boolean {
	return ["sessions", "ai", "import", "history"].includes(
		String(resource || ""),
	);
}

function matchesEncounterSyncScope(
	event: EncounterSyncEvent,
	campaignSlug: string,
	sessionId: string,
): boolean {
	if (event.campaignSlug && event.campaignSlug !== campaignSlug) return false;
	if (!event.sessionFileName) return true;
	return String(event.sessionFileName) === String(sessionId);
}

export function getEncounterSessionEncounters(value: unknown): EncounterViewState[] {
	return getEncounterList(getEncounterSessionData(value));
}

function getEncounterSessionData(value: unknown): EncounterViewSession["data"] | null {
	return value && typeof value === "object"
		? (value as EncounterViewSession).data
		: null;
}

function getEncounterList(
	data: EncounterViewSession["data"] | null,
): EncounterViewState[] {
	return Array.isArray(data?.encounters) ? data.encounters : [];
}

export function getEncounterLoadPlan(
	session: unknown,
	encounterId: string | number,
	retries: number,
): EncounterLoadPlan {
	const encounter = findEncounterById(
		getEncounterSessionEncounters(session),
		encounterId,
	);
	return encounter
		? getLoadedEncounterPlan(encounter)
		: getMissingEncounterPlan(retries);
}

function getLoadedEncounterPlan(
	encounter: EncounterViewState,
): EncounterLoadPlan {
	return {
		kind: "loaded",
		encounter,
		selectedInstance: encounter.monsters[0] || null,
	};
}

function getMissingEncounterPlan(
	retries: number,
): EncounterLoadPlan {
	return retries > 0
		? { kind: "retry", retries: retries - 1 }
		: { kind: "not-found" };
}

function findEncounterById(
	encounters: readonly EncounterViewState[],
	encounterId: string | number,
): EncounterViewState | null {
	return encounters.find(
		(encounter) => String(encounter.id ?? "") === String(encounterId),
	) || null;
}

export interface EncounterLoadPlanEffects {
	onRetry: (retries: number) => void;
	onNotFound: () => void;
	onLoaded: (
		encounter: EncounterViewState,
		selectedInstance: EncounterViewParticipant | null,
	) => void;
}

export function executeEncounterLoadPlan(
	plan: EncounterLoadPlan,
	effects: EncounterLoadPlanEffects,
): void {
	if (plan.kind === "retry") {
		effects.onRetry(plan.retries);
		return;
	}
	if (plan.kind === "not-found") {
		effects.onNotFound();
		return;
	}
	effects.onLoaded(plan.encounter, plan.selectedInstance);
}

interface EncounterImportOptions {
	invalidFileMessage: string;
	missingMonstersMessage: string;
	now?: () => number;
	random?: () => number;
}

export function parseEncounterImport(
	raw: unknown,
	encounter: EncounterViewState,
	{
		invalidFileMessage,
		missingMonstersMessage,
		now = Date.now,
		random = Math.random,
	}: EncounterImportOptions,
): EncounterViewState {
	const imported = parseEncounterImportPayload(
		raw,
		invalidFileMessage,
		missingMonstersMessage,
	);
	return {
		...encounter,
		name: getImportedEncounterName(imported.name, encounter.name),
		monsters: imported.monsters.map((monster, index) =>
			ensureEncounterMonsterId({
				...monster,
				instanceId: `inst-${now()}-${index}-${Math.floor(random() * 1000)}`,
			}),
		),
	};
}

interface EncounterImportPayload {
	name?: unknown;
	monsters: EncounterViewParticipant[];
}

function parseEncounterImportPayload(
	raw: unknown,
	invalidFileMessage: string,
	missingMonstersMessage: string,
): EncounterImportPayload {
	if (typeof raw !== "string") throw new Error(invalidFileMessage);
	const imported = JSON.parse(raw) as Partial<EncounterImportPayload>;
	if (!Array.isArray(imported.monsters)) throw new Error(missingMonstersMessage);
	return { ...imported, monsters: imported.monsters };
}

function getImportedEncounterName(value: unknown, fallback: string): string {
	return String(value || fallback);
}

export function getEncounterMonsterDropPlan({
	nextMonsters,
	currentEncounter,
	reorderStart,
}: {
	nextMonsters?: EncounterViewParticipant[] | null;
	currentEncounter: EncounterViewState | null;
	reorderStart: EncounterViewState | null;
}): EncounterMonsterDropPlan {
	const encounter = nextMonsters
		? ({ ...currentEncounter, monsters: nextMonsters } as EncounterViewState)
		: currentEncounter;
	if (!encounter) return { kind: "none" };
	if (
		reorderStart &&
		JSON.stringify(reorderStart.monsters) === JSON.stringify(encounter.monsters)
	) return { kind: "none" };
	return {
		kind: "persist",
		encounter,
	};
}

export interface EncounterMonsterDropEffects {
	clearReorderStart: () => void;
	persist: (encounter: EncounterViewState) => void;
}

export function executeEncounterMonsterDropPlan(
	plan: EncounterMonsterDropPlan,
	effects: EncounterMonsterDropEffects,
): void {
	if (plan.kind === "none") return;
	effects.clearReorderStart();
	effects.persist(plan.encounter);
}

export function getSelectedEncounterParticipant(
	encounter: EncounterViewState | null,
	preferredId?: string | null,
	previousId?: string | null,
): EncounterViewParticipant | null {
	const monsters = getSelectableEncounterParticipants(encounter);
	if (!monsters) return null;
	return findSelectedEncounterParticipant(
		monsters,
		getPreferredEncounterParticipantId(preferredId, previousId),
	);
}

function getSelectableEncounterParticipants(
	encounter: EncounterViewState | null,
): EncounterViewParticipant[] | null {
	return encounter && encounter.monsters.length ? encounter.monsters : null;
}

function getPreferredEncounterParticipantId(
	preferredId?: string | null,
	previousId?: string | null,
): string | null {
	return preferredId || previousId || null;
}

function findSelectedEncounterParticipant(
	monsters: EncounterViewParticipant[],
	targetId: string | null,
): EncounterViewParticipant {
	if (!targetId) return monsters[0];
	return monsters.find((monster) => monster.instanceId === targetId) || monsters[0];
}

export function normalizeEncounterViewState(
	next: EncounterEditorState,
	current: EncounterViewState | null,
): EncounterViewState {
	return {
		...next,
		name: getNormalizedEncounterName(next.name, current?.name),
		monsters: getNormalizedEncounterMonsters(next.monsters),
	};
}

function getNormalizedEncounterName(name: unknown, fallback: unknown): string {
	return String(name || fallback || "");
}

function getNormalizedEncounterMonsters(value: unknown): EncounterViewParticipant[] {
	return Array.isArray(value) ? value : [];
}

export function getEncounterUpdatePlan(
	nextEncounter: EncounterEditorState | null,
	currentEncounter: EncounterViewState | null,
	options: EncounterUpdateOptions = {},
): EncounterUpdatePlan {
	if (!nextEncounter) return { kind: "none" };
	const normalizedOptions = normalizeEncounterUpdateOptions(options);
	return {
		kind: "update",
		encounter: normalizeEncounterViewState(nextEncounter, currentEncounter),
		persist: normalizedOptions.persist,
		saveDebounceMs: normalizedOptions.saveDebounceMs,
		preferredId: normalizedOptions.preferredId,
	};
}

interface NormalizedEncounterUpdateOptions {
	saveDebounceMs: number;
	persist: boolean;
	preferredId: string | null;
}

function normalizeEncounterUpdateOptions(
	options: EncounterUpdateOptions,
): NormalizedEncounterUpdateOptions {
	return {
		saveDebounceMs: withEncounterDefault(options.saveDebounceMs, 0),
		persist: withEncounterDefault(options.persist, true),
		preferredId: withEncounterDefault(options.preferredId, null),
	};
}

function withEncounterDefault<T>(value: T | undefined, fallback: T): T {
	return value === undefined ? fallback : value;
}

export interface EncounterUpdateEffects {
	setEncounter: (encounter: EncounterViewState) => void;
	syncSelected: (encounter: EncounterViewState, preferredId: string | null) => void;
	persist: (encounter: EncounterViewState, debounceMs: number) => void;
}

export function executeEncounterUpdatePlan(
	plan: EncounterUpdatePlan,
	effects: EncounterUpdateEffects,
): void {
	if (plan.kind === "none") return;
	effects.setEncounter(plan.encounter);
	effects.syncSelected(plan.encounter, plan.preferredId);
	if (plan.persist) effects.persist(plan.encounter, plan.saveDebounceMs);
}

export function replaceEncounterMonsterFromAi(
	encounter: EncounterViewState,
	instanceId: string,
	nextMonster: EncounterViewParticipant,
	options: MonsterAiUpdateOptions = {},
): EncounterViewState {
	return {
		...encounter,
		monsters: encounter.monsters.map((monster) =>
			monster.instanceId === instanceId
				? mergeEncounterMonsterFromAi(monster, nextMonster, instanceId, options)
				: monster,
		),
	};
}

function mergeEncounterMonsterFromAi(
	current: EncounterViewParticipant,
	next: EncounterViewParticipant,
	instanceId: string,
	options: MonsterAiUpdateOptions,
): EncounterViewParticipant {
	if (current.bestiaryRef && options.localOverride && !hasStatBlockChanges(current, next)) {
		const nextName = String(next.name || "").trim();
		return nextName && nextName !== String(current.name || "").trim()
			? setLinkedParticipantName(current, nextName)
			: current;
	}
	const linked = current.bestiaryRef;
	const nextRef = linked && !options.localOverride ? createBestiaryRef(next) : undefined;
	if (linked && nextRef) {
		if (bestiaryRefKey(linked) === bestiaryRefKey(nextRef)) {
			return hydrateBestiaryParticipant(current, next);
		}
		const retargeted = { ...current };
		delete retargeted.nameOverride;
		return hydrateBestiaryParticipant(
			{
				...retargeted,
				bestiaryRef: nextRef,
				name: String(next.name || current.name || ""),
				...(nextRef.id !== undefined ? { id: nextRef.id } : {}),
			},
			next,
		);
	}
	const averageChanged = getStructuredMonsterAverageHp(next.hp) !== getStructuredMonsterAverageHp(current.hp);
	const maxHp = averageChanged && next.hit_points === current.hit_points
		? parseInteger(getStructuredMonsterAverageHp(next.hp)) || getNextMonsterMaxHp(next, current)
		: getNextMonsterMaxHp(next, current);
	const currentHp = getNextMonsterCurrentHp(next, current, maxHp, options);
	return {
		...(linked ? localizeBestiaryParticipant(current) : {}),
		...ensureEncounterMonsterId(localizeBestiaryParticipant(next)),
		...(linked && current.id !== undefined ? { id: current.id } : {}),
		...(current.initiative !== undefined ? { initiative: current.initiative } : {}),
		...(current.npcId !== undefined ? { npcId: current.npcId } : {}),
		instanceId,
		...(current.encounterConditions !== undefined ? { encounterConditions: current.encounterConditions } : {}),
		...getLocalMonsterIdentity(current, next, options.localOverride),
		currentHp,
		hit_points: maxHp,
	};
}

function getNextMonsterMaxHp(
	next: EncounterViewParticipant,
	current: EncounterViewParticipant,
): number {
	const nextMaxHp = parseInteger(getNextMonsterHpValue(next));
	return nextMaxHp || parseInteger(current.hit_points);
}

function getNextMonsterHpValue(next: EncounterViewParticipant): unknown {
	if (next.hit_points !== null && next.hit_points !== undefined) return next.hit_points;
	return getStructuredMonsterAverageHp(next.hp);
}

function getStructuredMonsterAverageHp(value: unknown): unknown {
	return value && typeof value === "object"
		? (value as { average?: unknown }).average
		: undefined;
}

function getNextMonsterCurrentHp(
	next: EncounterViewParticipant,
	current: EncounterViewParticipant,
	maxHp: number,
	options: MonsterAiUpdateOptions,
): number {
	const candidate = options.preserveCurrentHp === false && next.currentHp !== undefined
		? Number.parseInt(String(next.currentHp), 10)
		: Number(current.currentHp);
	return Math.min(Number.isFinite(candidate) ? candidate : maxHp, maxHp);
}

function getLocalMonsterIdentity(
	current: EncounterViewParticipant,
	next: EncounterViewParticipant,
	localOverride: boolean | undefined,
): Partial<EncounterViewParticipant> {
	if (!localOverride) return {};
	return {
		source: current.source,
		originalBestiaryName:
			current.originalBestiaryName || next.originalBestiaryName || next.name,
		_localOverride: true,
	};
}

export function applyEncounterDiceHpResult({
	result,
	context,
	campaignSlug,
	sessionId,
	encounterId,
	encounter,
}: EncounterDiceResultInput): EncounterDiceHpUpdate | null {
	const target = getEncounterDiceHpTarget({
		result,
		context,
		campaignSlug,
		sessionId,
		encounterId,
		encounter,
	});
	if (!target) return null;
	return getEncounterDiceHpUpdate(target, getRolledEncounterHp(result?.total));
}

function getRolledEncounterHp(value: unknown): number {
	return Math.max(1, Number(value) || 0);
}

function getEncounterDiceHpUpdate(
	target: EncounterDiceHpTarget,
	rolledHp: number,
): EncounterDiceHpUpdate | null {
	const monsters = replaceMonsterHp(target.encounter.monsters, target.instanceId, rolledHp);
	if (monsters === target.encounter.monsters) return null;
	return {
		encounter: { ...target.encounter, monsters },
		preferredId: target.instanceId,
	};
}

interface EncounterDiceHpTarget {
	encounter: EncounterViewState;
	instanceId: string;
}

function getEncounterDiceHpTarget(
	input: EncounterDiceResultInput,
): EncounterDiceHpTarget | null {
	const target = getRequiredEncounterDiceHpTarget(input);
	if (!target) return null;
	if (!input.context) return null;
	if (!matchesEncounterDiceContext(
		input.context,
		input.campaignSlug,
		input.sessionId,
		input.encounterId,
	)) return null;
	return target;
}

function getRequiredEncounterDiceHpTarget(
	input: EncounterDiceResultInput,
): EncounterDiceHpTarget | null {
	if (!input.result || !input.encounter) return null;
	return getEncounterDiceContextTarget(input.context, input.encounter);
}

function getEncounterDiceContextTarget(
	context: EncounterDiceResultInput["context"],
	encounter: EncounterViewState,
): EncounterDiceHpTarget | null {
	if (!context?.instanceId) return null;
	return { encounter, instanceId: context.instanceId };
}

export type EncounterDiceProcessingOutcome = "ignored" | "processed" | "applied";

export function executeEncounterDiceProcessing(
	input: EncounterDiceProcessingInput,
	effects: EncounterDiceProcessingEffects,
): EncounterDiceProcessingOutcome {
	if (!input.resultId || input.resultId === input.processedResultId) return "ignored";
	effects.onProcessed(input.resultId);
	const update = applyEncounterDiceHpResult(input);
	if (!update) return "processed";
	effects.onUpdate(update);
	return "applied";
}

function matchesEncounterDiceContext(
	context: NonNullable<EncounterDiceResultInput["context"]>,
	campaignSlug: string,
	sessionId: string,
	encounterId: string,
): boolean {
	return (
		context.kind === "encounter_hp" &&
		context.campaignSlug === campaignSlug &&
		String(context.sessionId) === String(sessionId) &&
		String(context.encounterId) === String(encounterId)
	);
}

function replaceMonsterHp(
	monsters: EncounterViewParticipant[],
	instanceId: string,
	hp: number,
): EncounterViewParticipant[] {
	const index = monsters.findIndex((monster) => monster.instanceId === instanceId);
	if (index < 0) return monsters;
	return monsters.map((monster, monsterIndex) =>
		monsterIndex === index
			? { ...setEncounterMonsterMaximumHp(monster, hp), currentHp: hp }
			: monster,
	);
}

export function setEncounterMonsterMaximumHp(monster: EncounterViewParticipant, maxHp: number): EncounterViewParticipant {
	const local = localizeBestiaryParticipant(monster);
	const hp = local.hp;
	const currentHp = Number(local.currentHp);
	return {
		...local,
		...(hp && typeof hp === "object" ? { hp: { ...hp, average: maxHp, special: undefined } } : {}),
		hit_points: maxHp,
		currentHp: Number.isFinite(currentHp)
			? (maxHp > 0 ? Math.min(currentHp, maxHp) : currentHp)
			: maxHp,
	};
}

export function getBaseMonsterName(monster: {
	name?: unknown;
	originalBestiaryName?: unknown;
	bestiaryRef?: { name?: unknown } | null;
}): string {
	const raw = String(
		monster.originalBestiaryName || monster.bestiaryRef?.name || monster.name || "",
	).trim();
	return raw.replace(/\s+#\d+$/, "").trim();
}

export function autoIndexEncounterMonsters(
	existingMonsters: EncounterViewParticipant[],
	newMonster: EncounterViewParticipant,
): EncounterViewParticipant[] {
	if (isEncounterCharacterParticipant(newMonster)) {
		return [...existingMonsters, newMonster];
	}

	const baseName = getBaseMonsterName(newMonster);
	if (!baseName) return [...existingMonsters, newMonster];

	const matchingIndexes: number[] = [];
	existingMonsters.forEach((item, index) => {
		if (!isEncounterCharacterParticipant(item) && getBaseMonsterName(item).toLowerCase() === baseName.toLowerCase()) {
			matchingIndexes.push(index);
		}
	});

	if (matchingIndexes.length === 0) {
		return [...existingMonsters, newMonster];
	}

	const updated = [...existingMonsters];

	if (matchingIndexes.length === 1) {
		const firstIndex = matchingIndexes[0];
		const firstMonster = updated[firstIndex];
		const currentName = String(firstMonster.name || "").trim();
		const hasCustomName = Boolean(firstMonster.nameOverride) ||
			(Boolean(currentName) && currentName.toLowerCase() !== baseName.toLowerCase());
		if (!hasCustomName && !/#\d+$/.test(currentName)) {
			updated[firstIndex] = setLinkedParticipantName(firstMonster, `${baseName} #1`);
		}
	}

	let maxNum = matchingIndexes.length;
	matchingIndexes.forEach((idx) => {
		const match = String(updated[idx].name || "").match(/#(\d+)$/);
		if (match) {
			const num = parseInt(match[1], 10);
			if (num > maxNum) maxNum = num;
		}
	});

	const indexedNewMonster = setLinkedParticipantName(
		newMonster,
		`${baseName} #${maxNum + 1}`,
	);

	return [...updated, indexedNewMonster];
}

export function isParticipantAlive(participant: EncounterViewParticipant): boolean {
	const hpRaw = participant.currentHp !== undefined ? participant.currentHp : participant.hit_points;
	if (hpRaw === undefined || hpRaw === null || hpRaw === "") return true;
	const num = Number(hpRaw);
	return Number.isFinite(num) ? num > 0 : true;
}

/** Advance in the manually arranged participant order, skipping creatures with 0 HP and preserving identity. */
export function advanceEncounterTurn(encounter: EncounterViewState): EncounterViewState {
	const participants = encounter.monsters.filter((p) => p.instanceId != null && String(p.instanceId) !== "");
	if (!participants.length) return encounter;

	const currentId = encounter.currentTurnId == null ? "" : String(encounter.currentTurnId);
	const currentIndex = participants.findIndex((p) => String(p.instanceId) === currentId);
	const round = typeof encounter.round === "number" && Number.isInteger(encounter.round) && encounter.round > 0 ? encounter.round : 1;

	const hasAlive = participants.some(isParticipantAlive);

	if (currentIndex < 0) {
		const startIndex = hasAlive ? participants.findIndex(isParticipantAlive) : 0;
		const targetIndex = startIndex >= 0 ? startIndex : 0;
		return {
			...encounter,
			currentTurnId: String(participants[targetIndex].instanceId),
			round: 1,
		};
	}

	let nextIndex = (currentIndex + 1) % participants.length;
	let nextRound = nextIndex <= currentIndex ? round + 1 : round;

	if (hasAlive) {
		for (let step = 1; step <= participants.length; step++) {
			const candidateIndex = (currentIndex + step) % participants.length;
			if (isParticipantAlive(participants[candidateIndex])) {
				nextIndex = candidateIndex;
				nextRound = candidateIndex <= currentIndex ? round + 1 : round;
				break;
			}
		}
	}

	return {
		...encounter,
		currentTurnId: String(participants[nextIndex].instanceId),
		round: nextRound,
	};
}

/** Move to previous participant, skipping creatures with 0 HP. */
export function previousEncounterTurn(encounter: EncounterViewState): EncounterViewState {
	const participants = encounter.monsters.filter((p) => p.instanceId != null && String(p.instanceId) !== "");
	if (!participants.length || encounter.currentTurnId == null) return encounter;

	const currentId = String(encounter.currentTurnId);
	const currentIndex = participants.findIndex((p) => String(p.instanceId) === currentId);
	if (currentIndex < 0) return encounter;

	const round = typeof encounter.round === "number" && Number.isInteger(encounter.round) && encounter.round > 0 ? encounter.round : 1;
	const hasAlive = participants.some(isParticipantAlive);

	let prevIndex = (currentIndex - 1 + participants.length) % participants.length;
	let prevRound = prevIndex >= currentIndex ? Math.max(1, round - 1) : round;

	if (hasAlive) {
		for (let step = 1; step <= participants.length; step++) {
			const candidateIndex = (currentIndex - step + participants.length) % participants.length;
			if (isParticipantAlive(participants[candidateIndex])) {
				prevIndex = candidateIndex;
				prevRound = candidateIndex >= currentIndex ? Math.max(1, round - 1) : round;
				break;
			}
		}
	}

	return {
		...encounter,
		currentTurnId: String(participants[prevIndex].instanceId),
		round: prevRound,
	};
}

/** Reset turn tracking state and round counter. */
export function resetEncounterTurns(encounter: EncounterViewState): EncounterViewState {
	return { ...encounter, currentTurnId: null, round: null };
}

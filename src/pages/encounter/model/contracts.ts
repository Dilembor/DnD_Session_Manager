import type { ChangeEvent, Dispatch, RefObject, SetStateAction } from "react";
import type { CampaignEntityRecord } from "../../../entities/campaign/index.js";
import type { EncounterTemplateRecord } from "../../../entities/encounter/index.js";
import type { EncounterParticipant } from "../../../features/encounter-editor/index.js";
import type { Board } from "./board.ts";

export type EncounterViewId = string | number;

export interface EncounterViewParticipant extends EncounterParticipant {
	instanceId?: string;
	name?: string;
	currentHp?: unknown;
	hit_points?: unknown;
	encounterConditions?: string[];
	initiative?: number | null;
}

export interface EncounterViewState extends Record<string, unknown> {
	id?: EncounterViewId;
	name: string;
	description?: string;
	tags?: string[];
	monsters: EncounterViewParticipant[];
}

export interface EncounterViewSession extends Record<string, unknown> {
	data?: {
		encounters?: EncounterViewState[];
	};
}

export interface EncounterSyncEvent extends Record<string, unknown> {
	version?: string | number | null;
	campaignSlug?: string;
	sessionFileName?: string | number;
	resource?: string;
}

export interface EncounterUpdateOptions {
	saveDebounceMs?: number;
	persist?: boolean;
	preferredId?: string | null;
}

export interface MonsterAiUpdateOptions {
	preserveCurrentHp?: boolean;
	localOverride?: boolean;
}

export interface InitiativeStats {
	average: number | string;
	max: number | string;
	weightedAverage: number | string;
}

export interface EncounterViewModel {
	beginPhase(board: Board): void;
	updateBoard(board: Board, delay?: number): void;
	encounter: EncounterViewState | null;
	canUndo: boolean;
	canRedo: boolean;
	isHistoryRestoring: boolean;
	undoLabel: string;
	redoLabel: string;
	isSaving: boolean;
	selectedInstance: EncounterViewParticipant | null;
	setSelectedInstance: Dispatch<SetStateAction<EncounterViewParticipant | null>>;
	showBestiary: boolean;
	setShowBestiary: Dispatch<SetStateAction<boolean>>;
	closeBestiary: () => void;
	chooseBestiarySource: (monster: EncounterViewParticipant) => Promise<void>;
	showCharacterPicker: boolean;
	setShowCharacterPicker: Dispatch<SetStateAction<boolean>>;
	playerCharacters: CampaignEntityRecord[];
	notification: string | null;
	setNotification: Dispatch<SetStateAction<string | null>>;
	fileInputRef: RefObject<HTMLInputElement | null>;
	averageInitiative: number | string;
	initiativeStats: InitiativeStats;
	advanceTurn: () => string | undefined;
	previousTurn: () => string | undefined;
	resetTurns: () => void;
	updateMonsterInitiative: (instanceId: string, value: number | null) => void;
	rollMonsterInitiative: (instanceId: string) => void;
	rollAllInitiatives: () => void;
	sortByInitiative: () => void;
	saveFailed: boolean;
	retryEncounterSave: () => void;
	handleFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
	handleExport: () => void;
	handleRename: () => Promise<void>;
	handleAddMonster: (monster: EncounterViewParticipant) => Promise<void>;
	handleAddCharacter: (character: CampaignEntityRecord) => void;
	updateEncounterCharacter: (
		instanceId: string,
		character: Record<string, unknown>,
	) => void;
	handleAiUpdate: (session: EncounterViewSession | null) => void;
	removeMonster: (instanceId: string) => void;
	updateMonsterHp: (instanceId: string, value: string | number) => void;
	updateMonsterMaxHp: (instanceId: string, value: string | number) => void;
	updateMonsterConditions: (instanceId: string, conditions: string[]) => void;
	updateMonsterImage: (instanceId: string, imageUrl: string | null) => void;
	updateMonsterFromAi: (
		instanceId: string,
		monster: EncounterViewParticipant,
		options?: MonsterAiUpdateOptions,
	) => void;
	duplicateMonster: (monster: EncounterViewParticipant) => void;
	rollMonsterHp: (instanceId: string) => void;
	getHpColor: (current: number, max: number) => string;
	handleReorderMonsters: (monsters: EncounterViewParticipant[]) => void;
	handleMonstersDrop: (monsters?: EncounterViewParticipant[] | null) => void;
	handleUndo: () => void;
	handleRedo: () => void;
	getMonsterImageOverride: (monster: { name?: unknown }) => string | null;
	handleBack: () => void;
	isCatalogMode: boolean;
	isStandaloneMode: boolean;
	isInModal?: boolean;
	updateCatalogMetadata: (patch: { name: string; description: string; tags: string[] }) => void;
	applyCatalogTemplate: (
		template: EncounterTemplateRecord,
		options: { mode: "replace" | "hydrate"; updateName?: boolean },
	) => void;
}

import { initial, type Board } from "./board.ts";
import {
	useRef,
	useState,
} from "react";
import type { CampaignRecord } from "../../../entities/campaign/index.js";
import type {
	EncounterViewParticipant,
} from "./contracts.ts";
import { lang } from "../../../shared/lib/index.js";
import {
	getEncounterRenderContext,
} from "./encounterPagePresentation.ts";
import { useEncounterPageRuntime } from "./EncounterPageRuntime.tsx";
import { useEncounterAiModelLoading } from "./useEncounterAiModelLoading.ts";
import { useEncounterHeaderDismissal } from "./useEncounterHeaderDismissal.ts";
import { useEncounterMonsterAiEditor } from "./useEncounterMonsterAiEditor.ts";
import { useEncounterMonsterInteractions } from "./useEncounterMonsterInteractions.ts";
import { useEncounterMonsterAiWorkflows } from "./useEncounterMonsterAiWorkflows.ts";
import { useEncounterPageDisplayProjection } from "./useEncounterPageDisplayProjection.ts";
import { useEncounterPageParticipantEditing } from "./useEncounterPageParticipantEditing.ts";
import { useEncounterRequestCleanup } from "./useEncounterRequestCleanup.ts";
import useEncounterView from "./useEncounterView.ts";

function getParticipantInstanceId(participant: EncounterViewParticipant): string {
	return String(participant.instanceId || participant.id || "");
}

export function useEncounterPageController() {
	const {
		activeCampaign: runtimeCampaign,
		activeSessionFileName: sessionId,
		currentLanguage,
		refreshEntities,
		showMessage,
	} = useEncounterPageRuntime();
	const campaign = runtimeCampaign as CampaignRecord | null;
	const aiDraftResponseRef = useRef<HTMLDivElement | null>(null);
	const aiEditControllerRef = useRef<AbortController | null>(null);
	const headerActionsRef = useRef<HTMLDivElement | null>(null);
	const [isHeaderActionsOpen, setIsHeaderActionsOpen] = useState(false);
	const view = useEncounterView();
	const board = view.encounter?.dmBoard as Partial<Board> | undefined;
	const displayMode = board?.single ? "single" : "grid";
	const gridColumns = board?.cols ?? initial.cols;
	const displayProjection = useEncounterPageDisplayProjection({
		displayMode,
		gridColumns,
		view,
	});
	const participantEditing = useEncounterPageParticipantEditing({
		campaignSlug: campaign?.slug || "",
		encounterParticipants: displayProjection.encounterParticipants,
		getParticipantInstanceId,
		playerCharacters: displayProjection.playerCharacters,
		refreshEntities,
		showMessage,
		view,
	});
	const { characterModal, playerCreation } = participantEditing;
	const aiEditor = useEncounterMonsterAiEditor();

	useEncounterRequestCleanup(displayProjection.focusTimeoutRef, aiEditControllerRef);
	useEncounterHeaderDismissal(isHeaderActionsOpen, headerActionsRef, () => setIsHeaderActionsOpen(false));
	useEncounterAiModelLoading({
		aiEditingMonster: aiEditor.editingMonster,
		aiModelCount: aiEditor.models.length,
		onModels: aiEditor.setModels,
		onSelectedModel: aiEditor.setSelectedModel,
		fallbackError: lang.t("Failed to connect to AI."),
		onError: aiEditor.setError,
	});
	const {
		aiDraft,
		aiDraftDiffResources,
		aiGeneration,
		monsterAiAction,
		monsterFieldEditing,
	} = useEncounterMonsterAiWorkflows({
		aiEditor,
		aiEditControllerRef,
		campaignSlug: campaign?.slug || "",
		sessionId: sessionId || "",
		language: currentLanguage,
		view,
		refreshEntities,
		showMessage,
	});
	const monsterInteractions = useEncounterMonsterInteractions({
		selectedInstanceId: view.selectedInstance?.instanceId,
		displayMode: displayProjection.effectiveDisplayMode,
		onOpenCharacter: characterModal.open,
		onSelect: view.setSelectedInstance,
		onFocus: displayProjection.focusMonsterInGrid,
		onTokenImageUpdate: view.updateMonsterImage,
	});

	return {
		aiDraft,
		aiDraftDiffResources,
		aiDraftResponseRef,
		aiEditor,
		aiGeneration,
		...participantEditing,
		...displayProjection,
		getParticipantInstanceId,
		gridColumns,
		headerActionsRef,
		isHeaderActionsOpen,
		monsterAiAction,
		monsterFieldEditing,
		monsterInteractions,
		playerCreation,
		renderContext: getEncounterRenderContext(view, campaign, sessionId),
		selectedParticipantId: view.selectedInstance
			? getParticipantInstanceId(view.selectedInstance)
			: undefined,
		toggleHeaderActions: () => setIsHeaderActionsOpen((value) => !value),
		view,
	};
}

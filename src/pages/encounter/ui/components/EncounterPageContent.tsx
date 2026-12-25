import {
	emptyPlayerPhase,
	normalizeBoardState,
	orderGroupInitiativeParticipants,
	participantPhase,
	step,
	type Board,
} from "../../model/board.ts";
import BoardView from "./BoardView.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BestiaryMonster } from "../../../../entities/bestiary/index.js";
import {
	getHistoryChangeSummary as getAiHistoryChangeSummary,
	getLocalizedDiffResourceState,
	type AiHistoryEntry,
	type AiHistoryResource,
} from "../../../../features/ai/index.js";
import { lang } from "../../../../shared/lib/index.js";
import { Button } from "../../../../shared/ui/index.js";
import EncounterCatalogOverlays, {
	EncounterCatalogActionsContext,
} from "./EncounterCatalogOverlays.tsx";
import type { EncounterViewParticipant } from "../../model/contracts.ts";
import type { useEncounterPageController } from "../../model/useEncounterPageController.ts";
import EncounterBestiaryAiModals from "./EncounterBestiaryAiModals.tsx";
import {
	EncounterAiResponseModal,
	EncounterBestiary,
	EncounterMonsterEditorModal,
} from "./EncounterBestiary.tsx";
import EncounterBestiaryOverlay from "./EncounterBestiaryOverlay.tsx";
import EncounterCharacterOverlays from "./EncounterCharacterOverlays.tsx";
import EncounterConditionPicker from "./EncounterConditionPicker.tsx";
import EncounterDetail from "./EncounterDetail.tsx";
import EncounterHeader from "./EncounterHeader.tsx";
import EncounterMonsterActionModals from "./EncounterMonsterActionModals.tsx";
import EncounterMonsterRow from "./EncounterMonsterRow.tsx";
import EncounterNotification from "./EncounterNotification.tsx";
import EncounterParticipantList from "./EncounterParticipantList.tsx";

interface Props {
	controller: ReturnType<typeof useEncounterPageController>;
}

function translate(...args: Parameters<typeof lang.t>) {
	return lang.t(...args);
}

function getHistoryChangeSummary(entry: AiHistoryEntry) {
	return getAiHistoryChangeSummary(entry, translate);
}

function getDiffResourceState(resource: AiHistoryResource) {
	return getLocalizedDiffResourceState(resource, translate);
}

export default function EncounterPageContent({ controller }: Props) {
	const [conditionTarget, setConditionTarget] = useState<string | null>(null);
	const [turnFocus, setTurnFocus] = useState<{ instanceId: string } | null>(null);
	const [showCatalogLoad, setShowCatalogLoad] = useState(false);
	const [showCatalogSave, setShowCatalogSave] = useState(false);
	const [showCatalogMeta, setShowCatalogMeta] = useState(false);
	const {
		aiDraft,
		aiDraftDiffResources,
		aiDraftResponseRef,
		aiEditor,
		aiGeneration,
		availablePlayerCharacters,
		characterModal,
		effectiveDisplayMode,
		focusMonsterInGrid,
		focusedMonsterId,
		getParticipantInstanceId,
		gridMonsters,
		headerActionsRef,
		hpEditing,
		isHeaderActionsOpen,
		monsterAiAction,
		monsterFieldEditing,
		monsterInteractions,
		playerCreation,
		renderContext,
		selectedGridInstanceId,
		selectedParticipantId,
		setGridItemRef,
		toggleHeaderActions,
		view,
	} = controller;
	const groupInitiative = (view.encounter?.dmBoard as Board | undefined)?.custom;
	const focusMonsterInGridRef = useRef(focusMonsterInGrid);
	focusMonsterInGridRef.current = focusMonsterInGrid;
	useLayoutEffect(() => {
		if (!turnFocus) return;
		if (effectiveDisplayMode === "grid") {
			focusMonsterInGridRef.current(turnFocus.instanceId);
		}
		setTurnFocus(null);
	}, [turnFocus, effectiveDisplayMode]);

	const changeTurn = (change: () => string | undefined) => {
		const instanceId = change();
		if (effectiveDisplayMode === "grid" && instanceId !== undefined) {
			setTurnFocus({ instanceId });
		}
	};

	useEffect(() => {
		const hasValidParticipants = () =>
			Boolean(
				renderContext?.encounter.monsters.some(
					(item) => item.instanceId != null && String(item.instanceId) !== "",
				),
			);

		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
			if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
			if (document.querySelectorAll(".Modal__overlay").length > (view.isInModal ? 1 : 0)) return;
			const target = event.target as HTMLElement | null;
			if (target?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')) {
				return;
			}
			const encounterData = renderContext?.encounter;
			if (!encounterData) return;
			const board = encounterData.dmBoard as Board | undefined;
			if (board?.custom) {
				const average = Math.max(1, Math.round(Number(view.initiativeStats.average)) || 11);
				const normalized = normalizeBoardState(board, gridMonsters);
				if (!normalized.manualDC) normalized.dc = average;
				const skip = emptyPlayerPhase(encounterData.monsters, normalized.dc);
				if (normalized.active === skip) normalized.active = skip === "p1" ? "p2" : "p1";
				const delta = event.key === "ArrowRight" ? 1 : -1;
				const nextBoard = step(normalized, delta, skip);
				event.preventDefault();
				if (delta === 1) view.beginPhase(nextBoard);
				else view.updateBoard(nextBoard);
				return;
			}
			if (view.isSaving) return;
			if (event.key === "ArrowRight") {
				if (!hasValidParticipants()) return;
				event.preventDefault();
				changeTurn(view.advanceTurn);
			} else if (encounterData.currentTurnId != null) {
				event.preventDefault();
				changeTurn(view.previousTurn);
			}
		};

		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	});

	if (!renderContext) return null;
	const { campaign, encounter } = renderContext;
	const turnLabel =
		encounter.currentTurnId == null
			? lang.t("Turn tracking has not started")
			: lang.t("Round {round} · Turn: {name}", {
					round: String(encounter.round || 1),
					name:
						encounter.monsters.find(
							(item) => String(item.instanceId) === String(encounter.currentTurnId),
						)?.name || lang.t("Participant unavailable"),
				});

	return (
		<>
			<EncounterCatalogActionsContext.Provider
				value={{
					isCatalogMode: view.isCatalogMode,
					onOpenCatalogLoad: !view.isCatalogMode ? () => setShowCatalogLoad(true) : undefined,
					onOpenCatalogSave: !view.isCatalogMode ? () => setShowCatalogSave(true) : undefined,
					onEditCatalogMeta: view.isCatalogMode ? () => setShowCatalogMeta(true) : undefined,
				}}
			>
			<BoardView
				key={String(encounter.id)}
				controller={controller}
				header={(gridColumns, displaySettings, effectiveDisplayMode, turnControls) => (
					<EncounterHeader
						turnControls={turnControls}
						view={view}
						displayMode={effectiveDisplayMode}
						displayedMonsterCount={gridMonsters.length}
						gridColumns={gridColumns}
						isActionsOpen={isHeaderActionsOpen}
						actionsRef={headerActionsRef}
						onToggleActions={toggleHeaderActions}
						onDisplayMode={displaySettings.updateViewMode}
						onGridColumns={displaySettings.updateGridColumns}
					/>
				)}
				error={
					<>
						{view.saveFailed && (
							<div className="EncounterView__saveError" role="alert">
								<span>{lang.t("Encounter changes could not be saved.")}</span>
								<Button variant="ghost" disabled={view.isSaving} onClick={view.retryEncounterSave}>
									{lang.t("Retry saving")}
								</Button>
							</div>
						)}
					</>
				}
				turns={
					<div className="EncounterBoard__phasesRow EncounterBoard__individualTurns">
						<div className="EncounterBoard__turnControls">
							{encounter.currentTurnId != null && (
								<button disabled={view.isSaving} onClick={view.resetTurns}>
									{lang.t("Exit turn mode")}
								</button>
							)}
							{encounter.currentTurnId != null && (
								<button
									disabled={view.isSaving}
									onClick={() => changeTurn(view.previousTurn)}
								>
									{lang.t("Previous turn")}
								</button>
							)}
							<button
								className="EncounterBoard__active"
								disabled={
									view.isSaving ||
									!encounter.monsters.some(
										(item) => item.instanceId != null && String(item.instanceId) !== "",
									)
								}
								onClick={() => changeTurn(view.advanceTurn)}
							>
								{encounter.currentTurnId == null ? lang.t("Start turns") : lang.t("Next turn")}
							</button>
						</div>
						<span className="EncounterBoard__divider" aria-hidden="true" />
						<b title={turnLabel}>{turnLabel}</b>
					</div>
				}
				participants={(board, patch, tracker) => (
					<EncounterParticipantList
						canAddPlayers={Boolean(campaign.slug)}
						monsters={
							board.custom
								? orderGroupInitiativeParticipants(encounter.monsters, board.dc)
								: encounter.monsters
						}
						onOpenBestiary={() => view.setShowBestiary(true)}
						onOpenCharacterPicker={() => view.setShowCharacterPicker(true)}


						onRollAllInitiatives={board.custom ? undefined : view.rollAllInitiatives}
						onSortByInitiative={board.custom ? undefined : view.sortByInitiative}
						onReorder={view.handleReorderMonsters}
						onDrop={view.handleMonstersDrop}
						renderRow={(monster, isDragging) => (
							<EncounterMonsterRow
								trackers={tracker(monster)}
								ac={board.ac[getParticipantInstanceId(monster)]}
								changeAc={(value) => {
									const ac = { ...board.ac };
									const id = getParticipantInstanceId(monster);
									if (value < 0) delete ac[id];
									else ac[id] = value;
									patch({ ac }, 300);
								}}
								monster={monster}
								isDragging={isDragging}
								hpDrafts={hpEditing.drafts}
								selectedInstanceId={board.custom ? undefined : selectedParticipantId}
								view={view}
								onSelect={monsterInteractions.select}
								onHpChange={hpEditing.onChange}
								onHpBlur={hpEditing.onBlur}
								onOpenConditionPicker={setConditionTarget}
								getParticipantInstanceId={getParticipantInstanceId}
								isCurrentTurn={
									board.custom ? participantPhase(monster, board.dc) === board.active :
									encounter.currentTurnId != null &&
									String(encounter.currentTurnId) === String(getParticipantInstanceId(monster))
								}
							/>
						)}
					/>
				)}
				detail={(effectiveDisplayMode, gridMonsters, effectiveGridColumns) => (
					<EncounterDetail
						displayMode={effectiveDisplayMode}
						gridMonsters={gridMonsters}
						gridColumns={effectiveGridColumns}
						selectedInstance={view.selectedInstance}
						selectedGridInstanceId={groupInitiative ? null : selectedGridInstanceId}
						focusedMonsterId={focusedMonsterId}
						campaignSlug={campaign.slug}
						getParticipantInstanceId={getParticipantInstanceId}
						setGridItemRef={setGridItemRef}
						onAiAction={monsterAiAction.openAction}
						onFieldEdit={monsterFieldEditing.openAction}
						onChooseBestiarySource={view.chooseBestiarySource}
						onTokenImageChange={monsterInteractions.updateTokenImage}
						onCharacterChange={characterModal.getOnChange}
						getMonsterImageOverride={view.getMonsterImageOverride}
					/>
				)}
			/>
			</EncounterCatalogActionsContext.Provider>
			{conditionTarget !== null && (
				<EncounterConditionPicker
					onClose={() => setConditionTarget(null)}
					onSelect={(selection) => {
						if (selection.tabId !== "conditions" && selection.tabId !== "diseases") return;
						const participant = encounter.monsters.find(
							(monster) => getParticipantInstanceId(monster) === conditionTarget,
						);
						const rawName = selection.name.trim();
						if (participant && rawName) {
							const itemSource =
								typeof selection.item?.source === "string"
									? selection.item.source.trim().toUpperCase()
									: "";
							const entryValue =
								selection.tabId === "diseases"
									? `disease:${rawName.includes("|") || !itemSource ? rawName : `${rawName}|${itemSource}`}`
									: rawName;
							const normalizeKey = (entry: string) => {
								const isDisease = entry.startsWith("disease:");
								const raw = isDisease ? entry.slice("disease:".length) : entry;
								return `${isDisease ? "disease" : "condition"}:${raw.split("|")[0].trim().toLocaleLowerCase()}`;
							};
							const conditions = Array.isArray(participant.encounterConditions)
								? participant.encounterConditions.filter(
										(condition): condition is string =>
											typeof condition === "string" && Boolean(condition.trim()),
									)
								: [];
							const nextKey = normalizeKey(entryValue);
							const withoutSameCondition = conditions.filter(
								(condition) => normalizeKey(condition) !== nextKey,
							);
							view.updateMonsterConditions(conditionTarget, [...withoutSameCondition, entryValue]);
						}
						setConditionTarget(null);
					}}
				/>
			)}

			<EncounterBestiaryOverlay
				open={view.showBestiary}
				onClose={view.closeBestiary}
				onAdd={view.handleAddMonster}
				renderBestiary={(onAdd) => (
					<EncounterBestiary onAddMonster={(monster) => onAdd(monster as EncounterViewParticipant)} />
				)}
			/>

			<EncounterCharacterOverlays
				open={view.showCharacterPicker}
				creating={playerCreation.creating}
				submitting={playerCreation.submitting}
				draft={playerCreation.draft}
				available={availablePlayerCharacters}
				allCharacters={view.playerCharacters}
				modalCharacter={characterModal.value}
				campaignSlug={campaign.slug}
				onClosePicker={playerCreation.closePicker}
				onDraft={playerCreation.setDraft}
				onCreate={playerCreation.submit}
				onReset={playerCreation.reset}
				onStartCreate={playerCreation.start}
				onAdd={view.handleAddCharacter}
				onCloseCharacter={characterModal.close}
				getModalCharacterOnChange={(character) =>
					characterModal.getOnChange(getParticipantInstanceId(character))
				}
			/>

			<EncounterMonsterActionModals
				aiActionMonster={monsterAiAction.actionMonster}
				fieldActionMonster={monsterFieldEditing.actionMonster}
				onAiCancel={monsterAiAction.closeAction}
				onAiChoose={monsterAiAction.chooseAction}
				onFieldCancel={monsterFieldEditing.closeAction}
				onFieldChoose={monsterFieldEditing.chooseAction}
			/>
			<EncounterBestiaryAiModals
				ResponseModal={EncounterAiResponseModal}
				aiDraftDiffResources={aiDraftDiffResources}
				aiDraftResponseEntry={aiDraft.entry}
				aiDraftResponseRef={aiDraftResponseRef}
				aiEditingMonster={aiEditor.editingMonster as BestiaryMonster | null}
				aiEditAttachedImages={aiEditor.attachedImages}
				aiEditAttachedFiles={aiEditor.attachedFiles}
				setAiEditAttachedImages={aiEditor.setAttachedImages}
				setAiEditAttachedFiles={aiEditor.setAttachedFiles}
				aiEditError={aiEditor.error}
				aiEditInstructions={aiEditor.instructions}
				aiEditMode={aiEditor.mode}
				aiModels={aiEditor.models}
				getDiffResourceState={getDiffResourceState}
				getHistoryChangeSummary={getHistoryChangeSummary}
				isAiEditingMonster={aiEditor.isEditing}
				isRestoringAiResponse={aiDraft.isRestoring}
				onApplyDraft={(entry) => aiDraft.restore(entry, "apply")}
				onApplyDraftResource={(entry, resourceIds) => aiDraft.restore(entry, "apply", { resourceIds })}
				onCancelDraft={aiDraft.close}
				onCancelEdit={aiEditor.close}
				onCancelEditRequest={aiGeneration.cancel}
				onInstructionsChange={aiEditor.setInstructions}
				onModelChange={aiEditor.setSelectedModel}
				onSaveDraftChanges={aiDraft.save}
				onSaveEdit={aiGeneration.save}
				onUndoDraft={(entry) => aiDraft.restore(entry, "undo")}
				onUndoDraftResource={(entry, resourceIds) => aiDraft.restore(entry, "undo", { resourceIds })}
				selectedAiModel={aiEditor.selectedModel}
			/>
			<EncounterMonsterEditorModal
				editingMonster={monsterFieldEditing.editingMonster}
				saveNotice={
					monsterFieldEditing.willCopyStatBlock
						? lang.t("Changing the stat block creates a local copy.")
						: undefined
				}
				onCancel={monsterFieldEditing.closeEditor}
				onSave={monsterFieldEditing.save}
				title={lang.t("Edit encounter creature")}
			/>

			<EncounterCatalogOverlays
				encounter={encounter}
				isCatalogMode={view.isCatalogMode}
				showLoad={showCatalogLoad}
				showSave={showCatalogSave}
				showMeta={showCatalogMeta}
				onCloseLoad={() => setShowCatalogLoad(false)}
				onCloseSave={() => setShowCatalogSave(false)}
				onCloseMeta={() => setShowCatalogMeta(false)}
				onApplyTemplate={view.applyCatalogTemplate}
				onSavedToCatalog={() => view.setNotification(lang.t("Encounter saved to catalog."))}
				onSaveMeta={view.updateCatalogMetadata}
			/>

			<EncounterNotification message={view.notification} onClose={() => view.setNotification(null)} />
		</>
	);
}

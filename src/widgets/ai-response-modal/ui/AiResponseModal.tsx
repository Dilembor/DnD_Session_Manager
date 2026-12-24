import { useState, type ReactNode } from "react";

import type { BestiaryMonster } from "../../../entities/bestiary/index.js";
import type {
	CharacterData,
	LocationData,
} from "../../../entities/campaign/index.js";
import type {
	AiResponseModalComponent,
	AiResponseModalProps,
} from "../../../features/ai/ui/index.js";
import { EditableField } from "../../../features/editor/ui/index.js";
import { createNoteCardComponent } from "../../../features/notes/ui/index.js";
import { renderMentionText } from "../../../features/entity-link/index.js";
import { classNames, getNoteListLabel, plainNoteText } from "../../../shared/lib/index.js";
import { formatSourceLabel } from "../../../entities/reference/index.js";
import { lang } from "../../../shared/lib/index.js";
import {
	buildCardHighlightFields,
	encounterMonsterStatsChanged,
	getCardEntityType,
	getEncounterParticipantEntries,
	getEncounterParticipantMeta as buildEncounterParticipantMeta,
	getEncounterParticipantName as buildEncounterParticipantName,
	getEncounterParticipants,
	getNoteDiffKey,
	getPreviewCardType,
	isEncounterResource,
	isNoteResource,
	isObjectSnapshot,
	isResourceApplied,
	isResourceUndone,
	snapshotsEqual,
	type CardHighlightFields,
	type PreviewResource,
	type SnapshotRecord,
} from "../model/aiResponseModal.ts";
import { useAiResponseDraftController } from "../model/useAiResponseDraftController.ts";
import { useAiResponseBestiaryHydration } from "../model/useAiResponseBestiaryHydration.ts";
import AiResponseCardDiff from "./AiResponseCardDiff.tsx";
import AiResponseEncounterParticipantList from "./AiResponseEncounterParticipantList.tsx";
import AiResponseEncounterBoardDiff from "./AiResponseEncounterBoardDiff.tsx";
import AiResponseEncounterMonsterChange from "./AiResponseEncounterMonsterChange.tsx";
import AiResponseResourceActions from "./AiResponseResourceActions.tsx";
import AiResponseGenericDiff from "./AiResponseGenericDiff.tsx";
import { AiResponseFieldComparison, AiResponseValueComparison, AiResponseSingleSnapshotComparison } from "./AiResponseFieldComparison.tsx";
import AiResponseJsonDiff from "./AiResponseJsonDiff.tsx";
import AiResponseNoteDiff from "./AiResponseNoteDiff.tsx";
import AiResponseModalView from "./AiResponseModalView.tsx";
import AiResponsePreviewResourceHeader from "./AiResponsePreviewResourceHeader.tsx";
import {
	createAiResponseCreatureFieldEditing,
	type CreatureEditState,
} from "./aiResponseCreatureFieldEditing.ts";
import type { AiResponseModalCompositionSlots } from "./aiResponseModalComposition.ts";

const AiResponseNoteCard = createNoteCardComponent({
	EditableField,
	renderMentionText,
});

const getEncounterParticipantName = (participant = {}) =>
	buildEncounterParticipantName(participant, lang.t("Creature"));
const getEncounterParticipantMeta = (participant = {}) =>
	buildEncounterParticipantMeta(participant, formatSourceLabel);

interface EncounterMonsterEditOptions {
	resource: PreviewResource;
	participantKey: string;
}

type EncounterSide = "before" | "after";

const toBestiaryMonster = (snapshot: SnapshotRecord): BestiaryMonster => ({
	...snapshot,
	name: typeof snapshot.name === "string" ? snapshot.name : "",
});

const getCampaignSlug = (
	resource: PreviewResource,
	entryCampaign: unknown,
): string | null => {
	if (typeof resource.campaign === "string") return resource.campaign;
	return typeof entryCampaign === "string" ? entryCampaign : null;
};

interface AiResponseModalInternalProps
	extends AiResponseModalProps,
		AiResponseModalCompositionSlots {}

function AiResponseModal({
	CharacterCard,
	LocationCard,
	MonsterStatBlock,
	MonsterEditorModal,
	journalHeader,
	generatedPrompt,
	generatedPromptRef,
	isGeneratedPromptCopied,
	isRestoringResponse,
	markdownComponents,
	onApply,
	onApplyResource,
	onCancel,
	onCopy,
	onSaveDraftChanges,
	onUndo,
	onUndoResource,
	selectedResponseDetails,
	selectedResponseDiffResources,
	selectedResponseEntry,
	selectedResponseHasChanges,
	getDiffResourceState,
	getHistoryChangeSummary,
}: AiResponseModalInternalProps) {
	const [fieldEditingCreature, setFieldEditingCreature] =
		useState<CreatureEditState | null>(null);
	const {
		apply: handleApply,
		applyResource: handleApplyResource,
		diffViewMode,
		draftEdits,
		draftError,
		draftResources,
		isDraft,
		resolvePreviewResource: getEditedPreviewResource,
		setDiffViewMode,
		undoResource: handleUndoResource,
		updateDraftResourceAfter,
		updateDraftText,
	} = useAiResponseDraftController({
		selectedResponseEntry,
		onApply,
		onApplyResource,
		onSaveDraftChanges,
		onUndoResource,
		invalidDraftMessage: lang.t("Invalid draft changes"),
		emptyDraftMessage: lang.t("Draft value cannot be empty."),
	});
	const hydrateEncounterSnapshot = useAiResponseBestiaryHydration([
		...(selectedResponseDiffResources || []),
		...draftResources,
	]);

	if (!generatedPrompt) return null;

	const displayResources = selectedResponseDiffResources.map(resource => {
		if (resource.kind !== "session" || !resource.label) return resource;
		const sessionName = resource.label.split("#")[0].split("/").pop()?.replace(/\.json$/i, "");
		let section: string;
		if (resource.id.includes(":scenes/")) {
			section = resource.listIndex == null ? lang.t("Scene") : lang.t("Scene {number}", { number: resource.listIndex + 1 });
		} else if (resource.id.endsWith(":scene-order")) {
			section = lang.t("Session plan");
		} else if (resource.id.endsWith(":summary")) {
			section = lang.t("Summary");
		} else return resource;
		return { ...resource, label: [sessionName, section].filter(Boolean).join(" · ") };
	});
	const noop = () => {};
	const renderResourceActions = (resource: PreviewResource) => (
		!journalHeader && selectedResponseEntry?.retryPayload?.chatPlanVersion !== 1 && <AiResponseResourceActions
			resource={resource}
			isDraft={isDraft}
			isRestoringResponse={isRestoringResponse}
			onApply={handleApplyResource}
			onUndo={handleUndoResource}
		/>
	);
	const getPreviewResourceClassName = (
		resource: PreviewResource,
		...extraClassNames: Array<string | false | null | undefined>
	) =>
		classNames(
			"AiAssistantPanel__preview_resource",
			...extraClassNames,
			resource.before === null && "is_added",
			resource.after === null && "is_removed",
			isResourceApplied(resource) && "is_applied",
			isResourceUndone(resource) && "is_undone",
		);
	const getReadableResourceName = (resource: PreviewResource) => {
		const snapshot = isObjectSnapshot(resource.after)
			? resource.after
			: isObjectSnapshot(resource.before) ? resource.before : {};
		const fullName = [snapshot.firstName, snapshot.lastName].filter(Boolean).join(" ").trim();
		return fullName || String(snapshot.name || snapshot.title || "").trim() || resource.label;
	};
	const renderPreviewResourceHeader = (
		resource: PreviewResource,
		label: ReactNode = resource.label,
	) => {
		const displayLabel = label || resource.label;
		const resourceState = getDiffResourceState(resource);
		const resourceActions = renderResourceActions(resource);
		return (
			<AiResponsePreviewResourceHeader
				label={displayLabel}
				state={resourceState}
				actions={resourceActions}
			/>
		);
	};
	const {
		closeCreatureFieldEdit,
		openCreatureFieldEdit,
		saveCreatureFieldEdit,
	} = createAiResponseCreatureFieldEditing({
		fieldEditingCreature,
		setFieldEditingCreature,
		isDraft,
		resolvePreviewResource: getEditedPreviewResource,
		updateDraftResourceAfter,
		toBestiaryMonster,
	});
	const renderNoteCard = (
		resource: PreviewResource,
		note: unknown,
		editable = false,
		highlightFields: readonly string[] | null = null,
	) => {
		if (!isObjectSnapshot(note)) return null;
		const campaignSlug = getCampaignSlug(
			resource,
			selectedResponseEntry?.path?.campaign,
		);
		const images = Array.isArray(note.images)
			? note.images
					.map((url) => (typeof url === "string" ? url.trim() : ""))
					.filter(Boolean)
			: [];
		const normalizedNote = {
			id:
				typeof note.id === "string" || typeof note.id === "number"
					? note.id
					: "preview-note",
			title: typeof note.title === "string" ? note.title : "",
			text: typeof note.text === "string" ? note.text : "",
			...(images.length > 0 ? { images } : {}),
			collapsed: false,
		};
		return (
			<AiResponseNoteCard
				note={normalizedNote}
				isLast={false}
				campaignSlug={campaignSlug}
				onToggleCollapse={noop}
				onTitleChange={
					editable
						? (_id, title) =>
								updateDraftResourceAfter(resource, { ...note, title })
						: noop
				}
				onTextChange={
					editable
						? (_id, text) =>
								updateDraftResourceAfter(resource, { ...note, text })
						: noop
				}
				onDelete={noop}
				highlightFields={highlightFields}
			/>
		);
	};

	const renderEntityCard = (
		resource: PreviewResource,
		snapshot: unknown,
		editable = false,
		highlightFields: CardHighlightFields | null = null,
	) => {
		const cardType = getPreviewCardType(resource);
		if (!cardType || !isObjectSnapshot(snapshot)) return null;
		const campaignSlug = getCampaignSlug(
			resource,
			selectedResponseEntry?.path?.campaign,
		);
		if (cardType === "monster") {
			return (
				<MonsterStatBlock
					monster={toBestiaryMonster(snapshot)}
					showFavoriteAction={false}
					allowTokenUpload={false}
					onFieldEdit={
						editable
							? (monster) => openCreatureFieldEdit(resource, monster)
							: undefined
					}
					searchHighlight=""
					highlightFields={highlightFields}
				/>
			);
		}
		if (cardType === "location") {
			return (
				<LocationCard
					location={{ ...snapshot, collapsed: false } as LocationData}
					campaignSlug={campaignSlug}
					onChange={
						editable
							? (_id, next) => updateDraftResourceAfter(resource, next)
							: noop
					}
					onNameBlur={noop}
					onDelete={noop}
					onReorderDrop={noop}
					showDeleteButton={false}
					highlightFields={highlightFields}
				/>
			);
		}
		return (
			<CharacterCard
				character={{ ...snapshot, collapsed: false } as CharacterData}
				campaignSlug={campaignSlug}
				type={getCardEntityType(resource)}
				onChange={
					editable
						? (_id, next) => updateDraftResourceAfter(resource, next)
						: noop
				}
				onNameBlur={noop}
				onDelete={noop}
				onReorderDrop={noop}
				showDeleteButton={false}
				highlightFields={highlightFields}
			/>
		);
	};

	const renderEncounterMonsterCard = (
		participant: unknown,
		className: string,
		highlightFields: CardHighlightFields | null = null,
		editOptions: EncounterMonsterEditOptions | null = null,
	) => {
		if (!isObjectSnapshot(participant)) return null;
		return (
			<div
				className={classNames(
					"AiAssistantPanel__preview_card_surface",
					"AiAssistantPanel__encounter_monster_surface",
					className,
				)}
			>
				<MonsterStatBlock
					monster={toBestiaryMonster(participant)}
					showFavoriteAction={false}
					allowTokenUpload={false}
					onFieldEdit={
						editOptions
							? (monster) =>
									openCreatureFieldEdit(editOptions.resource, monster, {
										mode: "encounter-participant",
										participantKey: editOptions.participantKey,
									})
							: undefined
					}
					searchHighlight=""
					highlightFields={highlightFields}
				/>
			</div>
		);
	};

	const isChangedEncounterMonster = (
		before: SnapshotRecord | null,
		after: SnapshotRecord | null,
	): boolean => {
		if (before?.participantType === "character") return false;
		if (after?.participantType === "character") return false;
		return !before || !after || encounterMonsterStatsChanged(before, after);
	};

	const renderSingleEncounterMonsterChange = (
		resource: PreviewResource,
		key: string,
		before: SnapshotRecord | null,
		after: SnapshotRecord | null,
	) => {
		const participant = before || after;
		const isAdded = !before;
		const editOptions =
			isAdded && isDraft && !isResourceApplied(resource)
				? { resource, participantKey: key }
				: null;
		const highlightFields = isAdded
			? buildCardHighlightFields({ before: {}, after })
			: null;
		const label = getEncounterParticipantName(participant || {});
		const statusLabel = isAdded ? lang.t("New") : lang.t("Deleted");
		const singleCard = renderEncounterMonsterCard(
			participant,
			isAdded ? "is_added" : "is_removed",
			highlightFields,
			editOptions,
		);
		return (
			<AiResponseEncounterMonsterChange
				key={`${resource.id}-${key}`}
				isPaired={false}
				label={label}
				singleCard={singleCard}
				statusLabel={statusLabel}
			/>
		);
	};

	const renderPairedEncounterMonsterChange = (
		resource: PreviewResource,
		key: string,
		before: SnapshotRecord,
		after: SnapshotRecord,
	) => {
		const label = getEncounterParticipantName(after);
		const highlightFields = buildCardHighlightFields({ before, after });
		const editOptions =
			isDraft && !isResourceApplied(resource)
				? { resource, participantKey: key }
				: null;
		const beforeLabel = lang.t("Before");
		const beforeCard = renderEncounterMonsterCard(
			before,
			"is_before",
			highlightFields,
		);
		const afterLabel = lang.t("After");
		const afterCard = renderEncounterMonsterCard(
			after,
			"is_after",
			highlightFields,
			editOptions,
		);
		return (
			<AiResponseEncounterMonsterChange
				key={`${resource.id}-${key}`}
				isPaired
				label={label}
				beforeCard={beforeCard}
				beforeLabel={beforeLabel}
				afterCard={afterCard}
				afterLabel={afterLabel}
			/>
		);
	};

	const renderEncounterMonsterChange = (
		resource: PreviewResource,
		key: string,
		before: SnapshotRecord | null,
		after: SnapshotRecord | null,
	) =>
		before && after
			? renderPairedEncounterMonsterChange(resource, key, before, after)
			: renderSingleEncounterMonsterChange(resource, key, before, after);

	const renderEncounterMonsterChanges = (resource: PreviewResource) => {
		const beforeEntries = getEncounterParticipantEntries(
			getEncounterParticipants(resource.before),
		);
		const afterEntries = getEncounterParticipantEntries(
			getEncounterParticipants(resource.after),
		);
		const beforeByKey = new Map(
			beforeEntries.map((entry) => [entry.key, entry.participant]),
		);
		const afterByKey = new Map(
			afterEntries.map((entry) => [entry.key, entry.participant]),
		);
		const changedKeys = [
			...new Set([...beforeByKey.keys(), ...afterByKey.keys()]),
		].filter((key) =>
			isChangedEncounterMonster(
				beforeByKey.get(key) || null,
				afterByKey.get(key) || null,
			),
		);

		if (changedKeys.length === 0) return null;

		return (
			<div className="AiAssistantPanel__encounter_monsters">
				<div className="AiAssistantPanel__preview_column_title">
					{lang.t("Creature changes")}
				</div>
				{changedKeys.map((key) =>
					renderEncounterMonsterChange(
						resource,
						key,
						beforeByKey.get(key) || null,
						afterByKey.get(key) || null,
					),
				)}
			</div>
		);
	};

	const renderEncounterSide = (
		snapshot: unknown,
		counterpart: unknown,
		side: EncounterSide,
		label: string,
	) => {
		if (snapshot === null) return null;
		return (
			<div className="AiAssistantPanel__preview_card_frame">
				<div className="AiAssistantPanel__preview_column_title">{label}</div>
				<div className={`AiAssistantPanel__encounter_panel is_${side}`}>
					<AiResponseEncounterParticipantList
						snapshot={snapshot}
						counterpartSnapshot={counterpart}
						side={side}
						getEncounterParticipantName={getEncounterParticipantName}
						getEncounterParticipantMeta={getEncounterParticipantMeta}
					/>
				</div>
			</div>
		);
	};

	const renderEncounterDiff = (resource: PreviewResource) => {
		resource = getEditedPreviewResource(resource);
		const rawBefore = resource.before || null;
		const rawAfter = resource.after || null;
		const before = hydrateEncounterSnapshot(rawBefore);
		const after = hydrateEncounterSnapshot(rawAfter);
		if (before !== rawBefore || after !== rawAfter) {
			resource = { ...resource, before, after };
		}
		const title = String(
			(isObjectSnapshot(after) ? after.name : "") ||
				(isObjectSnapshot(before) ? before.name : "") ||
				resource.label ||
				"",
		).trim();

		return (
			<div
				key={resource.id}
				className={getPreviewResourceClassName(
					resource,
					"AiAssistantPanel__preview_resource_encounter",
				)}
			>
				{renderPreviewResourceHeader(resource, title)}
				<div className="AiAssistantPanel__preview_card_columns AiAssistantPanel__encounter_columns">
					{renderEncounterSide(before, after, "before", lang.t("Before"))}
					{renderEncounterSide(
						after,
						before,
						"after",
						before === null ? lang.t("New") : lang.t("After"),
					)}
				</div>
				<AiResponseEncounterBoardDiff before={before} after={after} />
				{renderEncounterMonsterChanges(resource)}
			</div>
		);
	};

	const renderNoteCardDiff = (resource: PreviewResource) => {
		resource = getEditedPreviewResource(resource);
		return (
			<AiResponseNoteDiff
				key={resource.id}
				resource={resource}
				isDraft={isDraft}
				getPreviewResourceClassName={getPreviewResourceClassName}
				renderPreviewResourceHeader={renderPreviewResourceHeader}
				renderNoteCard={renderNoteCard}
			/>
		);
	};

	const renderNoteArrayDiff = (
		resource: PreviewResource,
		beforeNotes: unknown,
		afterNotes: unknown,
	) => {
		const beforeList = Array.isArray(beforeNotes) ? beforeNotes : [];
		const afterList = Array.isArray(afterNotes) ? afterNotes : [];
		const beforeByKey = new Map(
			beforeList.map((note, index) => [getNoteDiffKey(note, index), note]),
		);
		const afterByKey = new Map(
			afterList.map((note, index) => [getNoteDiffKey(note, index), note]),
		);
		const beforeOrder = beforeList.map(getNoteDiffKey).filter((key) => afterByKey.has(key));
		const afterOrder = afterList.map(getNoteDiffKey).filter((key) => beforeByKey.has(key));
		const beforePositions = new Map(beforeList.map((note, index) => [getNoteDiffKey(note, index), index + 1]));
		const afterPositions = new Map(afterList.map((note, index) => [getNoteDiffKey(note, index), index + 1]));
		const uniqueOrder = new Set(beforeOrder).size === beforeOrder.length && new Set(afterOrder).size === afterOrder.length;
		const orderChanged = uniqueOrder && beforeOrder.some((key, index) => key !== afterOrder[index]);
		const noteOrderLabel = (key: string, notes: Map<string, unknown>, positions: Map<string, number>) => {
			const note = notes.get(key);
			const title = isObjectSnapshot(note) ? plainNoteText(note.title, 60) || plainNoteText(note.text, 60) : "";
			return `${positions.get(key)}. ${title || lang.t("Note")}`;
		};
		const keys = [
			...new Set([...beforeByKey.keys(), ...afterByKey.keys()]),
		].filter(
			(key) => !snapshotsEqual(beforeByKey.get(key), afterByKey.get(key)),
		);
		return (
			<div className="AiAssistantPanel__preview_note_list">
				{orderChanged && (
					<div className="AiAssistantPanel__preview_field">
						<div className="AiAssistantPanel__preview_field_label">{lang.t("Note order")}</div>
						<AiResponseValueComparison before={beforeOrder.map((key) => noteOrderLabel(key, beforeByKey, beforePositions)).join("\n")} after={afterOrder.map((key) => noteOrderLabel(key, afterByKey, afterPositions)).join("\n")} />
					</div>
				)}
				{keys.map((key, index) => {
					const before = beforeByKey.get(key) ?? null;
					const after = afterByKey.get(key) ?? null;
					const note = isObjectSnapshot(after) ? after : isObjectSnapshot(before) ? before : {};
					const noteLabel = getNoteListLabel({
						title: typeof note.title === "string" ? note.title : "",
						text: typeof note.text === "string" ? note.text : "",
					}) || `${lang.t("Note")} ${index + 1}`;
					const listIndex = afterList.findIndex(
						(note, noteIndex) => getNoteDiffKey(note, noteIndex) === key,
					);
					return (diffViewMode === "detailed" ? renderDetailed : renderNoteCardDiff)({
						...resource,
						parentResourceId: resource.id,
						id: `${resource.id}:note:${key}`,
						label: `${getReadableResourceName(resource)} / ${noteLabel}`,
						before,
						after,
						listIndex: listIndex >= 0 ? listIndex : null,
					});
				})}
			</div>
		);
	};

	const renderDetailed = (resource: PreviewResource): ReactNode => {
		const Comparison = resource.before === null || resource.after === null
			? AiResponseSingleSnapshotComparison
			: AiResponseFieldComparison;
		return (
			<div key={resource.id} className={getPreviewResourceClassName(resource)}>
				{renderPreviewResourceHeader(resource, resource.parentResourceId ? resource.label : getReadableResourceName(resource))}
				<Comparison
					before={resource.before}
					after={resource.after}
					renderNotes={(before, after) => renderNoteArrayDiff(resource, before, after)}
				/>
			</div>
		);
	};

	const renderPreviewResource = (resource: PreviewResource) => {
		resource = getEditedPreviewResource(resource);
		const cardType = getPreviewCardType(resource);
		if (diffViewMode === "detailed" && (cardType || isNoteResource(resource) || isEncounterResource(resource))) {
			return renderDetailed(resource);
		}
		if (diffViewMode === "preview" && resource.kind === "campaign"
			&& isObjectSnapshot(resource.before) && isObjectSnapshot(resource.after)
			&& resource.fieldSummary?.length === 1 && resource.fieldSummary[0] === "notes") {
			return <div key={resource.id}>{renderNoteArrayDiff(resource, resource.before.notes, resource.after.notes)}</div>;
		}
		if (isEncounterResource(resource)) return renderEncounterDiff(resource);
		if (isNoteResource(resource)) return renderNoteCardDiff(resource);
		if (cardType) {
			const name = getReadableResourceName(resource);
			const displayName = journalHeader && typeof resource.contextLabel === "string"
				? [name, resource.contextLabel].filter(Boolean).join(" · ")
				: name;
			return (
				<div
					key={resource.id}
					className={getPreviewResourceClassName(
						resource,
						"AiAssistantPanel__preview_resource_cards",
					)}
				>
					{renderPreviewResourceHeader(resource, displayName || resource.label)}
					<AiResponseCardDiff
						resource={resource}
						isDraft={isDraft}
						renderEntityCard={renderEntityCard}
					/>
				</div>
			);
		}
		return (
			<AiResponseGenericDiff
				renderNoteCard={renderNoteCard}
				preview={diffViewMode === "preview"}
				key={resource.id}
				resource={resource}
				getPreviewResourceClassName={getPreviewResourceClassName}
				renderPreviewResourceHeader={renderPreviewResourceHeader}
				renderNoteArrayDiff={renderNoteArrayDiff}
			/>
		);
	};

	return (
		<>
			<AiResponseModalView
				journalHeader={journalHeader}
				generatedPrompt={generatedPrompt}
				generatedPromptRef={generatedPromptRef}
				isGeneratedPromptCopied={isGeneratedPromptCopied}
				isRestoringResponse={isRestoringResponse}
				markdownComponents={markdownComponents}
				onApply={handleApply}
				onCancel={onCancel}
				onCopy={onCopy}
				onUndo={() => onUndo()}
				selectedResponseDetails={selectedResponseDetails}
				selectedResponseEntry={selectedResponseEntry}
				selectedResponseHasChanges={selectedResponseHasChanges}
				isDraft={isDraft}
				viewMode={diffViewMode}
				setViewMode={setDiffViewMode}
				draftError={draftError}
				resources={draftResources}
				draftEdits={draftEdits}
				getDiffResourceState={getDiffResourceState}
				getHistoryChangeSummary={getHistoryChangeSummary}
				renderResourceActions={renderResourceActions}
				updateDraftText={updateDraftText}
				preview={
					<div
						className="AiAssistantPanel__preview_diff"
						ref={element => {
							if (element) element.inert = Boolean(journalHeader && diffViewMode === "preview");
						}}
					>
						{diffViewMode !== "json" && displayResources.map(renderPreviewResource)}
					</div>
				}
				jsonDiff={
					<AiResponseJsonDiff
						resources={displayResources}
						getDiffResourceState={getDiffResourceState}
					/>
				}
			/>
			<MonsterEditorModal
				editingMonster={fieldEditingCreature?.monster || null}
				onCancel={closeCreatureFieldEdit}
				onSave={saveCreatureFieldEdit}
			/>
		</>
	);
}

export function createAiResponseModalComponent({
	CharacterCard,
	LocationCard,
	MonsterStatBlock,
	MonsterEditorModal,
}: AiResponseModalCompositionSlots): AiResponseModalComponent {
	function ConfiguredAiResponseModal(props: AiResponseModalProps) {
		return (
			<AiResponseModal
				{...props}
				CharacterCard={CharacterCard}
				LocationCard={LocationCard}
				MonsterStatBlock={MonsterStatBlock}
				MonsterEditorModal={MonsterEditorModal}
			/>
		);
	}

	return ConfiguredAiResponseModal;
}

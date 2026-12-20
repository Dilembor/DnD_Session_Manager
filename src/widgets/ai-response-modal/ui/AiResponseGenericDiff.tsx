import type { ReactNode } from "react";
import { EditableField } from "../../../features/editor/ui/index.js";
import { SessionViewModel } from "../../../entities/session/index.js";
import { renderMentionText } from "../../../features/entity-link/index.js";
import { SceneCardFields, ScenePlanItem, SessionResultSection } from "../../../features/session-editor/ui/index.js";
import { lang } from "../../../shared/lib/index.js";

import {
	formatComparisonFieldValue,
	isFieldEmpty,
	PREVIEW_IGNORED_KEYS,
	getFieldValue,
	getPreviewFieldKeys,
	isObjectSnapshot,
	type PreviewResource,
} from "../model/aiResponseModal.ts";
import { AiResponseSingleSnapshotComparison, AiResponseValueComparison } from "./AiResponseFieldComparison.tsx";
import { getAiResponseFieldLabel } from "./aiResponseFieldLabel.ts";

interface AiResponseGenericDiffProps {
	preview: boolean;
	renderNoteCard: (resource: PreviewResource, note: unknown) => ReactNode;
	getPreviewResourceClassName: (resource: PreviewResource) => string;
	renderNoteArrayDiff: (
		resource: PreviewResource,
		beforeNotes: unknown,
		afterNotes: unknown,
	) => ReactNode;
	renderPreviewResourceHeader: (resource: PreviewResource) => ReactNode;
	resource: PreviewResource;
}

function AiResponseSingleSnapshotFields({
	resource,
}: Pick<AiResponseGenericDiffProps, "resource">) {
	return <AiResponseSingleSnapshotComparison before={resource.before} after={resource.after} />;
}

function AiResponseChangedField({
	resource,
	field,
	renderNoteArrayDiff,
}: Pick<AiResponseGenericDiffProps, "resource" | "renderNoteArrayDiff"> & {
	field: string;
}) {
	const wholeSnapshot = !isObjectSnapshot(resource.before) || !isObjectSnapshot(resource.after);
	const before = getFieldValue(resource.before, field, wholeSnapshot);
	const after = getFieldValue(resource.after, field, wholeSnapshot);
	if (field === "notes" && (Array.isArray(before) || Array.isArray(after))) {
		return renderNoteArrayDiff(resource, before, after);
	}
	return <AiResponseValueComparison field={wholeSnapshot ? undefined : field} before={before} after={after} />;
}

function sceneDetails(value: unknown) {
	if (!isObjectSnapshot(value) || !isObjectSnapshot(value.texts)) return value;
	const { texts, ...rest } = value;
	return { ...texts, ...rest };
}

function SnapshotContent({ value }: { value: unknown }) {
	if (Array.isArray(value)) {
		return <ol>{value.map((item, index) => <li key={index}><SnapshotContent value={item} /></li>)}</ol>;
	}
	if (!isObjectSnapshot(value)) return <span>{renderMentionText(formatComparisonFieldValue(undefined, value))}</span>;
	return (
		<dl>
			{Object.entries(value).filter(([key, item]) => !PREVIEW_IGNORED_KEYS.has(key) && !isFieldEmpty(item))
				.map(([key, item]) => (
					<div key={key}>
						<dt>{getAiResponseFieldLabel(key)}</dt>
						<dd><SnapshotContent value={item} /></dd>
					</div>
				))}
		</dl>
	);
}

export default function AiResponseGenericDiff({
	preview,
	renderNoteCard,
	getPreviewResourceClassName,
	renderNoteArrayDiff,
	renderPreviewResourceHeader,
	resource,
}: AiResponseGenericDiffProps) {
	const isSummary = resource.kind === "session" && resource.id.endsWith(":summary");
	const isScene = resource.kind === "session" && resource.id.includes(":scenes/");
	const campaignSlug = typeof resource.campaign === "string" ? resource.campaign : undefined;
	const renderSnapshot = (value: unknown) => {
		if (resource.id.endsWith(":scene-order") && Array.isArray(value)) {
			const other = value === resource.before ? resource.after : resource.before;
			return value.map((scene, index) => isObjectSnapshot(scene) && (
				<div key={index} className="SessionWorkspace__scene"
					data-moved={Array.isArray(other) && scene.id !== other[index]?.id}>
					<ScenePlanItem scene={scene} index={index} renderMentionText={renderMentionText} />
				</div>
			));
		}
		if (isSummary) return <SessionResultSection EditableField={EditableField} value={String(value)} campaignSlug={campaignSlug} />;
		if (!isScene || !isObjectSnapshot(value)) return <SnapshotContent value={value} />;
		const { texts, notes, imageUrl, npcs, name, title } = value;
		return (
			<div className="SessionSceneCard__textSide">
				{(name || title) ? <strong>{renderMentionText(String(name || title))}</strong> : null}
				<SceneCardFields
					EditableField={EditableField}
					fields={SessionViewModel.sceneSchema}
					scene={{ texts: isObjectSnapshot(texts) ? texts : {} }}
					changedFields={getPreviewFieldKeys(
						sceneDetails(resource.before), sceneDetails(resource.after),
					)}
					enableHistory={false}
					campaignSlug={campaignSlug}
				/>
				{Array.isArray(notes) && notes.map((note, index) => (
					<div key={index}>{renderNoteCard(resource, note)}</div>
				))}
				{Array.isArray(npcs) && npcs.length > 0 && (
					<section><strong>{lang.t("NPCs")}</strong><SnapshotContent value={npcs} /></section>
				)}
				{typeof imageUrl === "string" && imageUrl && <img src={imageUrl} alt={lang.t("Scene")} style={{ maxWidth: "100%" }} />}
			</div>
		);
	};
	if (isScene && !preview) {
		resource = { ...resource, before: sceneDetails(resource.before), after: sceneDetails(resource.after) };
	}
	const fieldLabel = (field: string) => {
		const definition = isScene && SessionViewModel.sceneSchema.find(item => item.key === field);
		return definition ? lang.t(definition.title) : getAiResponseFieldLabel(field);
	};
	const isSingleSnapshot = resource.before === null || resource.after === null;
	const fieldKeys = getPreviewFieldKeys(
		resource.before,
		resource.after,
		resource.fieldSummary,
	);
	return (
		<div className={getPreviewResourceClassName(resource)}>
			{renderPreviewResourceHeader(resource)}
			{preview ? (
				<div className="AiAssistantPanel__preview_card_columns">
					{(["before", "after"] as const).map(side => resource[side] != null && (
						<div key={side} className="AiAssistantPanel__preview_card_frame">
							<div className="AiAssistantPanel__preview_column_title">
								{lang.t(side === "before" ? "Before" : "After")}
							</div>
							<div className={`AiAssistantPanel__preview_card_surface is_${side}${isSummary || isScene ? "" : " CampaignSnapshot"}`}>
								{renderSnapshot(resource[side])}
							</div>
						</div>
					))}
				</div>
			) : isSingleSnapshot ? (
				<AiResponseSingleSnapshotFields resource={resource} />
			) : (
				fieldKeys.map((field) => (
					<div
						key={`${resource.id}-${field}`}
						className="AiAssistantPanel__preview_field"
					>
						<div className="AiAssistantPanel__preview_field_label">{fieldLabel(field)}</div>
						<AiResponseChangedField
							resource={resource}
							field={field}
							renderNoteArrayDiff={renderNoteArrayDiff}
						/>
					</div>
				))
			)}
		</div>
	);
}

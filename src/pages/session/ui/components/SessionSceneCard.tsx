import type { MouseEvent, ReactNode } from "react";
import "../../../../assets/components/SessionSceneCard.css";
import type { SessionScene, SessionSceneField } from "../../../../entities/session/index.js";
import { lang, type SharedNote } from "../../../../shared/lib/index.js";
import { SceneCardFields } from "../../../../features/session-editor/ui/index.js";
import { EditableField } from "../../../../features/editor/ui/index.js";
import SceneCardHeader from "./SceneCardHeader.tsx";
import SceneCardMedia from "./SceneCardMedia.tsx";
import SceneNotes from "./SceneNotes.tsx";

interface SessionSceneCardProps {
	number: number;
	scene: SessionScene;
	fields: readonly SessionSceneField[];
	onRemove: () => void;
	onOpenEncounter: (event: MouseEvent<HTMLButtonElement>) => void;
	onCreateEncounterFromCatalog?: (event: MouseEvent<HTMLButtonElement>) => void;
	imageUrl?: string | null;
	onImageChange: (imageUrl: string | null) => void;
	campaignSlug?: string | null;
	hasEncounter: boolean;
	encounterName: string;
	onUpdateField: (field: string, value: string) => void;
	onSceneNotesReorder: (notes: SharedNote[]) => void;
	onSceneNoteAiIgnoredChange: (
		noteId: SharedNote["id"],
		ignored: boolean,
	) => void;
	simplifiedNotesEnabled: boolean;
	renderNoteCard: (note: SharedNote, isLast: boolean) => ReactNode;
}

export default function SessionSceneCard(props: SessionSceneCardProps) {
	const sceneTitle = [props.scene.name, props.scene.title].find(
		(value): value is string => typeof value === "string" && Boolean(value.trim()),
	) || "";
	const encounterLabel = props.hasEncounter
		? props.encounterName
		: lang.t("New encounter");

	return (
		<div className="SessionSceneCard">
			<SceneCardHeader
				number={props.number}
				sceneTitle={sceneTitle}
				onOpenEncounter={props.onOpenEncounter}
				onCreateEncounterFromCatalog={props.onCreateEncounterFromCatalog}
				onRemove={props.onRemove}
				hasEncounter={props.hasEncounter}
				encounterName={encounterLabel}
			/>
				<div className="SessionSceneCard__content">
					<div className="SessionSceneCard__textSide">
						<SceneCardFields
							EditableField={EditableField}
							campaignSlug={props.campaignSlug}
							fields={props.fields}
							scene={props.scene}
							enableHistory={false}
							onUpdateField={props.onUpdateField}
						/>
						<SceneNotes
							scene={props.scene}
							simplifiedNotesEnabled={props.simplifiedNotesEnabled}
							onSceneNoteAiIgnoredChange={props.onSceneNoteAiIgnoredChange}
							onSceneNotesReorder={props.onSceneNotesReorder}
							renderNoteCard={props.renderNoteCard}
						/>
					</div>
					<SceneCardMedia
						number={props.number}
						imageUrl={props.imageUrl}
						campaignSlug={props.campaignSlug}
						onImageChange={props.onImageChange}
					/>
				</div>
		</div>
	);
}

import type { MouseEvent } from "react";
import {
	Button,
	Icon,
} from "../../../../shared/ui/index.js";
import { lang } from "../../../../shared/lib/index.js";
import { renderMentionText } from "../../../../features/entity-link/index.js";

export interface SceneCardHeaderProps {
	number: number;
	sceneTitle: string;
	onOpenEncounter: (event: MouseEvent<HTMLButtonElement>) => void;
	onCreateEncounterFromCatalog?: (event: MouseEvent<HTMLButtonElement>) => void;
	onRemove: () => void;
	hasEncounter: boolean;
	encounterName: string;
}

export default function SceneCardHeader({
	number,
	sceneTitle,
	onOpenEncounter,
	onCreateEncounterFromCatalog,
	onRemove,
	hasEncounter,
	encounterName,
}: SceneCardHeaderProps) {
	return (
		<div className="SessionSceneCard__header">
			<div className="SessionSceneCard__titleGroup">
				<div className="SessionSceneCard__title">
					{sceneTitle.trim() ? renderMentionText(sceneTitle) : lang.t("Scene {number}", { number })}
				</div>
			</div>
			<div className="SessionSceneCard__headerActions">
				{!hasEncounter && onCreateEncounterFromCatalog && (
					<Button
						variant="ghost"
						icon="archive"
						aria-label={lang.t("Create encounter from catalog")}
						title={lang.t("Create encounter from catalog")}
						onClick={(event) => {
							event.stopPropagation();
							onCreateEncounterFromCatalog(event);
						}}
					/>
				)}
				<Button
					variant={hasEncounter ? "primary" : "ghost"}
					onClick={(event) => {
						event.stopPropagation();
						onOpenEncounter(event);
					}}
					title={encounterName}
				>
					<Icon name="swords" size={18} />
					<span className="SessionSceneCard__encounterName">
						{renderMentionText(encounterName)}
					</span>
				</Button>
				<Button
					variant="danger"
					icon="x"
					aria-label={lang.t("Delete scene")}
					iconSize={16}
					onClick={(event) => {
						event.stopPropagation();
						onRemove();
					}}
				/>
			</div>
		</div>
	);
}

import type { ReactNode } from "react";

import type { BestiaryMonster } from "../../../entities/bestiary/index.js";
import { lang } from "../../../shared/lib/index.js";
import { Button, Modal, type IconName } from "../../../shared/ui/index.js";
import type { MonsterAiAction } from "../model.ts";

export interface MonsterAiActionModalProps {
	aiActionMonster?: BestiaryMonster | null;
	showLocalEdit?: boolean;
	showGlobalEdit?: boolean;
	showImagePromptAction?: boolean;
	targetLabel?: ReactNode;
	title?: ReactNode;
	actionIcon?: IconName;
	onCancel: () => void;
	onChoose: (action: MonsterAiAction) => void;
}

export default function MonsterAiActionModal({
	aiActionMonster,
	showLocalEdit = false,
	showGlobalEdit = true,
	showImagePromptAction = false,
	targetLabel = null,
	title = lang.t("AI creature action"),
	actionIcon = "wand",
	onCancel,
	onChoose,
}: MonsterAiActionModalProps) {
	if (!aiActionMonster) return null;

	return (
		<Modal
			title={title}
			onConfirm={() => {}}
			onCancel={onCancel}
			showFooter={false}
			className="Bestiary__ai_action_modal"
		>
			<div className="Bestiary__ai_action_body">
				<div className="Bestiary__ai_edit_target">
					<span className="Bestiary__ai_edit_target_label">
						{targetLabel || lang.t("Custom creature")}:
					</span>{" "}
					{aiActionMonster.name}
				</div>
				<div className="Bestiary__ai_action_buttons">
					{showLocalEdit && (
						<Button
							variant="ghost"
							icon={actionIcon}
							onClick={() => onChoose("local-edit")}
						>
							{lang.t("Edit in this encounter")}
							<small>{lang.t("Changes apply only to this participant.")}</small>
						</Button>
					)}
					{showGlobalEdit && (
						<Button
							variant="ghost"
							icon={actionIcon}
							onClick={() => onChoose("edit")}
						>
							{lang.t("Edit this creature")}
							<small>{lang.t("Update the original in the bestiary.")}</small>
						</Button>
					)}
					<Button
						variant="ghost"
						icon="plus"
						onClick={() => onChoose("create-based")}
					>
						{lang.t("Create a copy")}
						<small>{lang.t("Save a separate creature in the bestiary.")}</small>
					</Button>
					{showImagePromptAction && (
						<Button
							variant="ghost"
							icon="image"
							onClick={() => onChoose("image-prompt")}
						>
							{lang.t("Generate image prompt")}
						</Button>
					)}
				</div>
			</div>
		</Modal>
	);
}

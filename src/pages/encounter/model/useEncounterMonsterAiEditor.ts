import { useState } from "react";
import type { AiUiAttachment } from "../../../features/ai/ui/index.js";
import type { AiModelDescriptor } from "../../../features/ai/index.js";
import type { MonsterAiEditMode } from "../../../features/ai-edit-monster/index.js";
import type { EncounterViewParticipant } from "./contracts.ts";

export function useEncounterMonsterAiEditor() {
	const [editingMonster, setEditingMonster] =
		useState<EncounterViewParticipant | null>(null);
	const [mode, setMode] = useState<MonsterAiEditMode>("edit");
	const [instructions, setInstructions] = useState("");
	const [error, setError] = useState("");
	const [isEditing, setIsEditing] = useState(false);
	const [attachedImages, setAttachedImages] = useState<AiUiAttachment[]>([]);
	const [attachedFiles, setAttachedFiles] = useState<AiUiAttachment[]>([]);
	const [models, setModels] = useState<AiModelDescriptor[]>([]);
	const [selectedModel, setSelectedModel] = useState("");

	const clearAttachments = () => {
		setAttachedImages([]);
		setAttachedFiles([]);
	};

	const start = (monster: EncounterViewParticipant, nextMode: MonsterAiEditMode) => {
		setModels([]);
		setSelectedModel("");
		setMode(nextMode);
		setEditingMonster(monster);
		setInstructions("");
		clearAttachments();
		setError("");
	};

	const close = () => {
		if (isEditing) return;
		setEditingMonster(null);
		setMode("edit");
		setInstructions("");
		clearAttachments();
		setError("");
	};

	const completeSuccess = () => {
		setEditingMonster(null);
		setMode("edit");
		setInstructions("");
		clearAttachments();
	};

	return {
		editingMonster,
		mode,
		instructions,
		attachedImages,
		attachedFiles,
		setAttachedImages,
		setAttachedFiles,
		error,
		isEditing,
		models,
		selectedModel,
		setError,
		setInstructions,
		setIsEditing,
		setModels,
		setSelectedModel,
		start,
		close,
		completeSuccess,
	};
}

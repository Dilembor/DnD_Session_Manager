import { useMemo, useRef, useState, type KeyboardEvent } from "react";

import { lang } from "../../../shared/lib/index.js";
import { Button, DraggableList, TextArea, TextInput } from "../../../shared/ui/index.js";
import {
	formatTableItemsForBulkEdit,
	parseBulkTableItems,
} from "../model.ts";

type EditorMode = "rows" | "bulk";

interface EditableRow {
	id: number;
	text: string;
}

interface RandomTableEditorProps {
	mode: "create" | "edit";
	initialName: string;
	initialItems: string[];
	isSaving: boolean;
	errorMessage: string | null;
	onSave: (payload: { name: string; items: string[] }) => void;
	onCancel: () => void;
}

export default function RandomTableEditor({
	mode,
	initialName,
	initialItems,
	isSaving,
	errorMessage,
	onSave,
	onCancel,
}: RandomTableEditorProps) {
	const nextRowIdRef = useRef(initialItems.length);
	const [name, setName] = useState(initialName);
	const [editorMode, setEditorMode] = useState<EditorMode>(
		mode === "create" ? "bulk" : "rows",
	);
	const [rows, setRows] = useState<EditableRow[]>(() =>
		initialItems.map((text, id) => ({ id, text })),
	);
	const [bulkText, setBulkText] = useState(() =>
		formatTableItemsForBulkEdit(initialItems),
	);
	const [newRowText, setNewRowText] = useState("");
	const [localError, setLocalError] = useState<string | null>(null);

	const bulkCount = useMemo(
		() => parseBulkTableItems(bulkText).length,
		[bulkText],
	);

	const createRow = (text: string): EditableRow => {
		const id = nextRowIdRef.current;
		nextRowIdRef.current += 1;
		return { id, text };
	};

	const switchMode = (nextMode: EditorMode) => {
		if (nextMode === editorMode) return;
		if (nextMode === "bulk") {
			setBulkText(formatTableItemsForBulkEdit(rows.map((row) => row.text)));
		} else {
			setRows(parseBulkTableItems(bulkText).map((text) => createRow(text)));
		}
		setEditorMode(nextMode);
	};

	const handleRowChange = (rowId: number, value: string) => {
		setRows((prev) =>
			prev.map((row) => (row.id === rowId ? { ...row, text: value } : row)),
		);
	};

	const handleDeleteRow = (rowId: number) => {
		setRows((prev) => prev.filter((row) => row.id !== rowId));
	};

	const handleAddRow = () => {
		const trimmed = newRowText.trim();
		if (!trimmed) return;
		setRows((prev) => [...prev, createRow(trimmed)]);
		setNewRowText("");
	};

	const handleNewRowKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Enter") {
			event.preventDefault();
			handleAddRow();
		}
	};

	const handleSubmit = () => {
		const trimmedName = name.trim();
		if (!trimmedName) {
			setLocalError(lang.t("Table name is required."));
			return;
		}
		setLocalError(null);
		const items =
			editorMode === "bulk"
				? parseBulkTableItems(bulkText)
				: [
						...rows.map((row) => row.text.trim()).filter(Boolean),
						...(newRowText.trim() ? [newRowText.trim()] : []),
					];
		onSave({ name: trimmedName, items });
	};

	const activeError = localError || errorMessage;
	const entryCount =
		editorMode === "bulk"
			? bulkCount
			: rows.filter((row) => row.text.trim()).length + (newRowText.trim() ? 1 : 0);

	return (
		<div className="PlayerQuestionsModalContent__editor">
			<div className="PlayerQuestionsModalContent__editorHeader">
				<div className="PlayerQuestionsModalContent__editorNameField">
					<label
						htmlFor="random-table-name-input"
						className="PlayerQuestionsModalContent__editorLabel"
					>
						{lang.t("Table name")}
					</label>
					<TextInput
						id="random-table-name-input"
						value={name}
						onChange={(event) => {
							setName(event.target.value);
							if (localError) setLocalError(null);
						}}
						placeholder={lang.t("Table name")}
						disabled={isSaving}
						autoFocus
					/>
				</div>

				<div
					className="PlayerQuestionsModalContent__modeSwitch"
					role="group"
					aria-label={lang.t("Edit")}
				>
					<Button
						variant={editorMode === "rows" ? "primary" : "ghost"}
						onClick={() => switchMode("rows")}
						disabled={isSaving}
					>
						{lang.t("Row list")}
					</Button>
					<Button
						variant={editorMode === "bulk" ? "primary" : "ghost"}
						onClick={() => switchMode("bulk")}
						disabled={isSaving}
					>
						{lang.t("Bulk text")}
					</Button>
				</div>
			</div>

			{activeError && (
				<div className="PlayerQuestionsModalContent__error" role="alert">
					{activeError}
				</div>
			)}

			{editorMode === "bulk" ? (
				<div className="PlayerQuestionsModalContent__bulkWrap">
					<TextArea
						className="PlayerQuestionsModalContent__bulkTextarea"
						value={bulkText}
						onChange={(event) => setBulkText(event.target.value)}
						placeholder={lang.t("One entry per line")}
						disabled={isSaving}
						aria-label={lang.t("One entry per line")}
					/>
					<div className="PlayerQuestionsModalContent__hint">
						{lang.t("One entry per line")} · {lang.t("{count} entries", { count: bulkCount })}
					</div>
				</div>
			) : (
				<div className="PlayerQuestionsModalContent__rowsWrap">
					{rows.length === 0 ? (
						<div className="PlayerQuestionsModalContent__rowsList">
							<div className="PlayerQuestionsModalContent__hint">
								{lang.t("No entries yet.")}
							</div>
						</div>
					) : (
						<DraggableList
							items={rows}
							keyExtractor={(row) => row.id}
							onReorder={setRows}
							isItemDraggable={() => !isSaving}
							keyboardReorder
							getKeyboardReorderLabel={(row, index) =>
								`${lang.t("Reorder item with arrow keys")} — ${row.text || index + 1}`
							}
							className="PlayerQuestionsModalContent__rowsList"
							renderItem={(row, _isDragging, index) => (
								<div className="PlayerQuestionsModalContent__editorRow">
									<span className="PlayerQuestionsModalContent__number">
										{index + 1}
									</span>
									<TextInput
										value={row.text}
										onChange={(event) => handleRowChange(row.id, event.target.value)}
										disabled={isSaving}
										aria-label={`${lang.t("Entry number")} ${index + 1}`}
									/>
									<Button
										variant="ghost"
										icon="trash"
										className="PlayerQuestionsModalContent__rowDeleteBtn"
										aria-label={lang.t("Delete")}
										disabled={isSaving}
										onClick={() => handleDeleteRow(row.id)}
									/>
								</div>
							)}
						/>
					)}
					<div className="PlayerQuestionsModalContent__addRow">
						<TextInput
							value={newRowText}
							onChange={(event) => setNewRowText(event.target.value)}
							onKeyDown={handleNewRowKeyDown}
							placeholder={lang.t("Add entry")}
							disabled={isSaving}
						/>
						<Button
							variant="ghost"
							icon="plus"
							onClick={handleAddRow}
							disabled={isSaving || !newRowText.trim()}
						>
							{lang.t("Add entry")}
						</Button>
					</div>
				</div>
			)}

			<div className="PlayerQuestionsModalContent__editorFooter">
				<span className="PlayerQuestionsModalContent__hint">
					{lang.t("{count} entries", { count: entryCount })}
				</span>
				<div className="PlayerQuestionsModalContent__editorFooterActions">
					<Button variant="ghost" onClick={onCancel} disabled={isSaving}>
						{lang.t("Cancel")}
					</Button>
					<Button
						variant="primary"
						onClick={handleSubmit}
						disabled={isSaving}
					>
						{isSaving ? lang.t("Saving...") : lang.t("Save")}
					</Button>
				</div>
			</div>
		</div>
	);
}

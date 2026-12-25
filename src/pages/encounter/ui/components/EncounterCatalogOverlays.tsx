import { createContext, useState, type FormEvent } from "react";
import {
	isEncounterCharacterParticipant,
	normalizeTemplateTags,
	type EncounterTemplateRecord,
} from "../../../../entities/encounter/index.js";
import {
	LoadEncounterTemplateModalContent,
	SaveEncounterTemplateModalContent,
} from "../../../../features/encounter-editor/ui/index.js";
import { lang } from "../../../../shared/lib/index.js";
import { Button, Modal, TextInput } from "../../../../shared/ui/index.js";
import type { EncounterViewState } from "../../model/contracts.ts";
import "../../../../assets/components/EncounterCatalogModals.css";

export interface EncounterCatalogActions {
	isCatalogMode?: boolean;
	onOpenCatalogLoad?: () => void;
	onOpenCatalogSave?: () => void;
	onEditCatalogMeta?: () => void;
}

export const EncounterCatalogActionsContext = createContext<EncounterCatalogActions>({});

export interface EncounterCatalogOverlaysProps {
	encounter: EncounterViewState;
	isCatalogMode: boolean;
	showLoad: boolean;
	showSave: boolean;
	showMeta: boolean;
	onCloseLoad: () => void;
	onCloseSave: () => void;
	onCloseMeta: () => void;
	onApplyTemplate: (
		template: EncounterTemplateRecord,
		options: { mode: "replace" | "hydrate"; updateName?: boolean },
	) => void;
	onSavedToCatalog: () => void;
	onSaveMeta: (patch: { name: string; description: string; tags: string[] }) => void;
}

function EncounterCatalogMetaForm({
	encounter,
	onSave,
	onCancel,
}: {
	encounter: EncounterViewState;
	onSave: (patch: { name: string; description: string; tags: string[] }) => void;
	onCancel: () => void;
}) {
	const [name, setName] = useState(encounter.name || "");
	const [description, setDescription] = useState(encounter.description || "");
	const [tags, setTags] = useState((encounter.tags || []).join(", "));
	const parsedTags = normalizeTemplateTags(tags);

	const submit = () => {
		const trimmedName = name.trim();
		if (!trimmedName) return;
		onSave({
			name: trimmedName,
			description: description.trim(),
			tags: parsedTags,
		});
	};

	const handleSubmit = (event: FormEvent) => {
		event.preventDefault();
		submit();
	};

	return (
		<form className="EncounterCatalogModal" onSubmit={handleSubmit}>
			<button type="submit" hidden />
			<div className="EncounterCatalogModal__field">
				<label className="EncounterCatalogModal__label" htmlFor="catalog-meta-name">
					{lang.t("Encounter name")}
				</label>
				<TextInput
					id="catalog-meta-name"
					value={name}
					onChange={(event) => setName(event.target.value)}
					autoFocus
					required
				/>
			</div>
			<div className="EncounterCatalogModal__field">
				<label className="EncounterCatalogModal__label" htmlFor="catalog-meta-desc">
					{lang.t("Short description")}
				</label>
				<textarea
					id="catalog-meta-desc"
					className="EncounterCatalogModal__textarea"
					value={description}
					onChange={(event) => setDescription(event.target.value)}
				/>
			</div>
			<div className="EncounterCatalogModal__field">
				<label className="EncounterCatalogModal__label" htmlFor="catalog-meta-tags">
					{lang.t("Tags (comma-separated)")}
				</label>
				<TextInput
					id="catalog-meta-tags"
					value={tags}
					onChange={(event) => setTags(event.target.value)}
					placeholder={lang.t("ambush, forest, CR 3")}
				/>
				{parsedTags.length > 0 && (
					<div className="EncounterCatalogModal__tags">
						{parsedTags.map((tag) => (
							<span key={tag} className="EncounterCatalogModal__tagChip">
								{tag}
							</span>
						))}
					</div>
				)}
			</div>
			<div className="EncounterCatalogModal__footer">
				<Button type="button" variant="ghost" onClick={onCancel}>
					{lang.t("Cancel")}
				</Button>
				<Button variant="primary" onClick={submit} disabled={!name.trim()}>
					{lang.t("Save")}
				</Button>
			</div>
		</form>
	);
}

export default function EncounterCatalogOverlays({
	encounter,
	isCatalogMode,
	showLoad,
	showSave,
	showMeta,
	onCloseLoad,
	onCloseSave,
	onCloseMeta,
	onApplyTemplate,
	onSavedToCatalog,
	onSaveMeta,
}: EncounterCatalogOverlaysProps) {
	return (
		<>
			{showLoad && (
				<Modal
					type="confirm"
					className="EncounterCatalogModal__card EncounterCatalogModal__card_load"
					title={lang.t("Load from catalog")}
					showFooter={false}
					onConfirm={() => {}}
					onCancel={onCloseLoad}
				>
					<LoadEncounterTemplateModalContent
						mode="apply"
						hasExistingMonsters={encounter.monsters.some((m) => !isEncounterCharacterParticipant(m))}
						onCancel={onCloseLoad}
						onConfirm={({ template, applyMode, updateName }) => {
							onApplyTemplate(template, { mode: applyMode, updateName });
							onCloseLoad();
						}}
					/>
				</Modal>
			)}

			{showSave && (
				<Modal
					type="confirm"
					className="EncounterCatalogModal__card EncounterCatalogModal__card_form"
					title={lang.t("Save to catalog")}
					showFooter={false}
					onConfirm={() => {}}
					onCancel={onCloseSave}
				>
					<SaveEncounterTemplateModalContent
						encounter={encounter}
						hasPlayers={encounter.monsters.some(isEncounterCharacterParticipant)}
						onCancel={onCloseSave}
						onSaved={() => {
							onCloseSave();
							onSavedToCatalog();
						}}
					/>
				</Modal>
			)}

			{showMeta && isCatalogMode && (
				<Modal
					type="confirm"
					className="EncounterCatalogModal__card EncounterCatalogModal__card_form"
					title={lang.t("Encounter details")}
					showFooter={false}
					onConfirm={() => {}}
					onCancel={onCloseMeta}
				>
					<EncounterCatalogMetaForm
						encounter={encounter}
						onCancel={onCloseMeta}
						onSave={(patch) => {
							onSaveMeta(patch);
							onCloseMeta();
						}}
					/>
				</Modal>
			)}
		</>
	);
}

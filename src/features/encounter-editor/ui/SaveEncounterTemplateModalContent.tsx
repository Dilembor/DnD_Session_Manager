import { useMemo, useState, type FormEvent } from "react";
import {
	buildEncounterTemplateFromEncounter,
	encounterTemplateApi,
	normalizeTemplateTags,
	type EncounterLike,
	type EncounterTemplateRecord,
} from "../../../entities/encounter/index.js";
import { lang } from "../../../shared/lib/index.js";
import { Button, Checkbox, TextInput } from "../../../shared/ui/index.js";
import "../../../assets/components/EncounterCatalogModals.css";

export interface SaveEncounterTemplateModalContentProps {
	encounter: EncounterLike;
	hasPlayers: boolean;
	onSaved: (template: EncounterTemplateRecord) => void;
	onCancel: () => void;
}

export default function SaveEncounterTemplateModalContent({
	encounter,
	hasPlayers,
	onSaved,
	onCancel,
}: SaveEncounterTemplateModalContentProps) {
	const [name, setName] = useState(encounter.name || "");
	const [description, setDescription] = useState("");
	const [tagsInput, setTagsInput] = useState("");
	const [excludePlayers, setExcludePlayers] = useState(true);
	const [resetCombatState, setResetCombatState] = useState(true);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState("");

	const parsedTags = useMemo(() => normalizeTemplateTags(tagsInput), [tagsInput]);

	const submit = async () => {
		const trimmedName = name.trim();
		if (!trimmedName) {
			setError(lang.t("Encounter name is required."));
			return;
		}
		if (submitting) return;
		setSubmitting(true);
		setError("");
		try {
			const payload = buildEncounterTemplateFromEncounter(encounter, {
				name: trimmedName,
				description: description.trim(),
				tags: parsedTags,
				excludePlayers,
				resetCombatState,
			});
			const created = await encounterTemplateApi.create(payload);
			if (!created) {
				throw new Error(lang.t("Unknown error"));
			}
			onSaved(created);
		} catch (err) {
			setError(err instanceof Error ? err.message : lang.t("Unknown error"));
			setSubmitting(false);
		}
	};

	const handleSubmit = (event: FormEvent) => {
		event.preventDefault();
		void submit();
	};

	return (
		<form className="EncounterCatalogModal" onSubmit={handleSubmit}>
			<button type="submit" hidden />
			{error && <div className="EncounterCatalogModal__error">{error}</div>}

			<div className="EncounterCatalogModal__field">
				<label className="EncounterCatalogModal__label" htmlFor="save-template-name">
					{lang.t("Encounter name")}
				</label>
				<TextInput
					id="save-template-name"
					value={name}
					onChange={(event) => setName(event.target.value)}
					placeholder={lang.t("Encounter name")}
					autoFocus
					required
				/>
			</div>

			<div className="EncounterCatalogModal__field">
				<label className="EncounterCatalogModal__label" htmlFor="save-template-desc">
					{lang.t("Short description")}
				</label>
				<textarea
					id="save-template-desc"
					className="EncounterCatalogModal__textarea"
					value={description}
					onChange={(event) => setDescription(event.target.value)}
					placeholder={lang.t("Optional summary, terrain, tactics, CR...")}
				/>
			</div>

			<div className="EncounterCatalogModal__field">
				<label className="EncounterCatalogModal__label" htmlFor="save-template-tags">
					{lang.t("Tags (comma-separated)")}
				</label>
				<TextInput
					id="save-template-tags"
					value={tagsInput}
					onChange={(event) => setTagsInput(event.target.value)}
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

			<div className="EncounterCatalogModal__options">
				{hasPlayers && (
					<Checkbox
						checked={excludePlayers}
						onChange={setExcludePlayers}
						label={lang.t("Exclude player characters")}
					/>
				)}
				<Checkbox
					checked={resetCombatState}
					onChange={setResetCombatState}
					label={lang.t("Reset combat state (HP, initiative, conditions, turns)")}
				/>
			</div>

			<div className="EncounterCatalogModal__footer">
				<Button type="button" variant="ghost" onClick={onCancel} disabled={submitting}>
					{lang.t("Cancel")}
				</Button>
				<Button
					type="button"
					variant="primary"
					onClick={() => void submit()}
					disabled={submitting || !name.trim()}
				>
					{lang.t("Save to catalog")}
				</Button>
			</div>
		</form>
	);
}

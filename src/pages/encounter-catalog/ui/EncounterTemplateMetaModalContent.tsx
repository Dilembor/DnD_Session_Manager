import { useMemo, useState, type FormEvent } from "react";
import { normalizeTemplateTags } from "../../../entities/encounter/index.js";
import { lang } from "../../../shared/lib/index.js";
import { Button, TextInput } from "../../../shared/ui/index.js";
import "../../../assets/components/EncounterCatalogModals.css";

export interface EncounterTemplateMetaValues {
	name: string;
	description: string;
	tags: string[];
}

export interface EncounterTemplateMetaModalContentProps {
	initial?: Partial<EncounterTemplateMetaValues>;
	submitLabel?: string;
	onSubmit: (values: EncounterTemplateMetaValues) => void | Promise<void>;
	onCancel: () => void;
}

export default function EncounterTemplateMetaModalContent({
	initial,
	submitLabel,
	onSubmit,
	onCancel,
}: EncounterTemplateMetaModalContentProps) {
	const [name, setName] = useState(initial?.name || "");
	const [description, setDescription] = useState(initial?.description || "");
	const [tagsInput, setTagsInput] = useState((initial?.tags || []).join(", "));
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
			await onSubmit({
				name: trimmedName,
				description: description.trim(),
				tags: parsedTags,
			});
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
				<label className="EncounterCatalogModal__label" htmlFor="template-meta-name">
					{lang.t("Encounter name")}
				</label>
				<TextInput
					id="template-meta-name"
					value={name}
					onChange={(event) => setName(event.target.value)}
					placeholder={lang.t("Encounter name")}
					autoFocus
					required
				/>
			</div>

			<div className="EncounterCatalogModal__field">
				<label className="EncounterCatalogModal__label" htmlFor="template-meta-desc">
					{lang.t("Short description")}
				</label>
				<textarea
					id="template-meta-desc"
					className="EncounterCatalogModal__textarea"
					value={description}
					onChange={(event) => setDescription(event.target.value)}
					placeholder={lang.t("Optional summary, terrain, tactics, CR...")}
				/>
			</div>

			<div className="EncounterCatalogModal__field">
				<label className="EncounterCatalogModal__label" htmlFor="template-meta-tags">
					{lang.t("Tags (comma-separated)")}
				</label>
				<TextInput
					id="template-meta-tags"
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
					{submitLabel || lang.t("Save")}
				</Button>
			</div>
		</form>
	);
}

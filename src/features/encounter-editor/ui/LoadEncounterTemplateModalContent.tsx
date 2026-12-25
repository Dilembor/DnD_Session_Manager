import { useEffect, useMemo, useState } from "react";
import {
	encounterTemplateApi,
	summarizeTemplateMonsters,
	type EncounterTemplateRecord,
} from "../../../entities/encounter/index.js";
import { classNames, lang } from "../../../shared/lib/index.js";
import { Button, Checkbox, TextInput } from "../../../shared/ui/index.js";
import "../../../assets/components/EncounterCatalogModals.css";

export interface EncounterTemplateSelection {
	template: EncounterTemplateRecord;
	applyMode: "replace" | "hydrate";
	updateName: boolean;
	customName?: string;
}

export interface LoadEncounterTemplateModalContentProps {
	mode?: "apply" | "create";
	hasExistingMonsters?: boolean;
	defaultName?: string;
	onConfirm: (selection: EncounterTemplateSelection) => void | Promise<void>;
	onCancel: () => void;
}

function collectAvailableTags(templates: readonly EncounterTemplateRecord[]): string[] {
	const seen = new Set<string>();
	const tags: string[] = [];
	for (const template of templates) {
		for (const tag of template.tags || []) {
			const key = tag.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			tags.push(tag);
		}
	}
	return tags.sort((a, b) => a.localeCompare(b));
}

export default function LoadEncounterTemplateModalContent({
	mode = "apply",
	hasExistingMonsters = false,
	defaultName = "",
	onConfirm,
	onCancel,
}: LoadEncounterTemplateModalContentProps) {
	const [templates, setTemplates] = useState<EncounterTemplateRecord[]>([]);
	const [loading, setLoading] = useState(true);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState("");
	const [search, setSearch] = useState("");
	const [selectedTag, setSelectedTag] = useState<string | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [applyMode, setApplyMode] = useState<"replace" | "hydrate">("replace");
	const [updateName, setUpdateName] = useState(false);
	const [customName, setCustomName] = useState(defaultName);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError("");
		encounterTemplateApi
			.list()
			.then((items) => {
				if (cancelled) return;
				const list = Array.isArray(items) ? items : [];
				setTemplates(list);
				if (list.length > 0) {
					setSelectedId(list[0].id);
					if (mode === "create" && !defaultName.trim()) {
						setCustomName(list[0].name);
					}
				}
			})
			.catch((err) => {
				if (cancelled) return;
				setError(err instanceof Error ? err.message : lang.t("Unknown error"));
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [defaultName, mode]);

	const allTags = useMemo(() => collectAvailableTags(templates), [templates]);

	const filtered = useMemo(() => {
		const query = search.trim().toLowerCase();
		return templates.filter((template) => {
			if (selectedTag) {
				const hasTag = (template.tags || []).some(
					(tag) => tag.toLowerCase() === selectedTag.toLowerCase(),
				);
				if (!hasTag) return false;
			}
			if (!query) return true;
			const nameMatch = template.name.toLowerCase().includes(query);
			const descMatch = (template.description || "").toLowerCase().includes(query);
			const tagMatch = (template.tags || []).some((tag) =>
				tag.toLowerCase().includes(query),
			);
			const monsterMatch = (template.monsters || []).some((monster) =>
				String(monster.name || "").toLowerCase().includes(query),
			);
			return nameMatch || descMatch || tagMatch || monsterMatch;
		});
	}, [search, selectedTag, templates]);

	const selectedTemplate = useMemo(
		() => filtered.find((item) => item.id === selectedId) || templates.find((item) => item.id === selectedId) || null,
		[filtered, selectedId, templates],
	);

	const handleSelect = (template: EncounterTemplateRecord) => {
		setSelectedId(template.id);
		if (mode === "create") {
			setCustomName(template.name);
		}
	};

	const handleSubmit = async () => {
		if (!selectedTemplate || submitting) return;
		setSubmitting(true);
		setError("");
		try {
			await onConfirm({
				template: selectedTemplate,
				applyMode: mode === "create" ? "replace" : applyMode,
				updateName: mode === "create" ? true : updateName,
				customName: mode === "create" ? customName.trim() || selectedTemplate.name : undefined,
			});
		} catch (err) {
			setError(err instanceof Error ? err.message : lang.t("Unknown error"));
			setSubmitting(false);
		}
	};

	return (
		<div className="EncounterCatalogModal">
			<div className="EncounterCatalogModal__searchRow">
				<TextInput
					className="EncounterCatalogModal__searchInput"
					value={search}
					onChange={(event) => setSearch(event.target.value)}
					placeholder={lang.t("Search encounters by name, tag, or monster...")}
					autoFocus
				/>
			</div>

			{allTags.length > 0 && (
				<div className="EncounterCatalogModal__tags">
					<button
						type="button"
						className={classNames("EncounterCatalogModal__tagPill", {
							is_active: selectedTag === null,
						})}
						onClick={() => setSelectedTag(null)}
					>
						{lang.t("All tags")}
					</button>
					{allTags.map((tag) => (
						<button
							key={tag}
							type="button"
							className={classNames("EncounterCatalogModal__tagPill", {
								is_active: selectedTag === tag,
							})}
							onClick={() => setSelectedTag((prev) => (prev === tag ? null : tag))}
						>
							{tag}
						</button>
					))}
				</div>
			)}

			{error && <div className="EncounterCatalogModal__error">{error}</div>}

			{loading ? (
				<div className="EncounterCatalogModal__empty">{lang.t("Loading...")}</div>
			) : filtered.length === 0 ? (
				<div className="EncounterCatalogModal__empty">
					{templates.length === 0
						? lang.t("No saved encounters yet.")
						: lang.t("No matching encounters found.")}
				</div>
			) : (
				<div className="EncounterCatalogModal__list" role="listbox" aria-label={lang.t("Encounter catalog")}>
					{filtered.map((template) => {
						const summary = summarizeTemplateMonsters(template.monsters);
						const monsterPreview = summary.groups
							.map((group) => (group.count > 1 ? `${group.name} ×${group.count}` : group.name))
							.join(", ");
						const isSelected = template.id === selectedId;
						return (
							<button
								key={template.id}
								type="button"
								role="option"
								aria-selected={isSelected}
								className={classNames("EncounterCatalogModal__item", {
									is_selected: isSelected,
								})}
								onClick={() => handleSelect(template)}
							>
								<div className="EncounterCatalogModal__itemHeader">
									<span className="EncounterCatalogModal__itemTitle">{template.name}</span>
									<span className="EncounterCatalogModal__itemCount">
										{lang.t("{count} creatures", { count: String(summary.total) })}
									</span>
								</div>
								{template.description && (
									<p className="EncounterCatalogModal__itemDesc">{template.description}</p>
								)}
								{monsterPreview && (
									<div className="EncounterCatalogModal__itemMonsters">{monsterPreview}</div>
								)}
								{template.tags?.length > 0 && (
									<div className="EncounterCatalogModal__tags">
										{template.tags.map((tag) => (
											<span key={tag} className="EncounterCatalogModal__tagChip">
												{tag}
											</span>
										))}
									</div>
								)}
							</button>
						);
					})}
				</div>
			)}

			{mode === "create" && selectedTemplate && (
				<div className="EncounterCatalogModal__field">
					<label className="EncounterCatalogModal__label" htmlFor="catalog-new-encounter-name">
						{lang.t("Encounter name")}
					</label>
					<TextInput
						id="catalog-new-encounter-name"
						value={customName}
						onChange={(event) => setCustomName(event.target.value)}
						placeholder={selectedTemplate.name}
					/>
				</div>
			)}

			{mode === "apply" && selectedTemplate && (
				<div className="EncounterCatalogModal__options">
					{hasExistingMonsters && (
						<div className="EncounterCatalogModal__modeRow">
							<label
								className={classNames("EncounterCatalogModal__modeOption", {
									is_active: applyMode === "replace",
								})}
							>
								<input
									type="radio"
									name="encounter-template-apply-mode"
									checked={applyMode === "replace"}
									onChange={() => setApplyMode("replace")}
								/>
								<span>{lang.t("Replace encounter (keep players)")}</span>
							</label>
							<label
								className={classNames("EncounterCatalogModal__modeOption", {
									is_active: applyMode === "hydrate",
								})}
							>
								<input
									type="radio"
									name="encounter-template-apply-mode"
									checked={applyMode === "hydrate"}
									onChange={() => setApplyMode("hydrate")}
								/>
								<span>{lang.t("Add to encounter (hydrate)")}</span>
							</label>
						</div>
					)}
					<Checkbox
						checked={updateName}
						onChange={setUpdateName}
						label={lang.t("Use template name")}
					/>
				</div>
			)}

			<div className="EncounterCatalogModal__footer">
				<Button variant="ghost" onClick={onCancel} disabled={submitting}>
					{lang.t("Cancel")}
				</Button>
				<Button
					variant="primary"
					onClick={() => void handleSubmit()}
					disabled={!selectedTemplate || submitting || loading}
				>
					{mode === "create"
						? lang.t("Create encounter from catalog")
						: applyMode === "hydrate"
							? lang.t("Add to encounter (hydrate)")
							: lang.t("Load from catalog")}
				</Button>
			</div>
		</div>
	);
}

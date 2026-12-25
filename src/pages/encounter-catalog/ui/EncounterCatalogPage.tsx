import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useNavigate } from "react-router";
import {
	encounterTemplateApi,
	summarizeTemplateMonsters,
	type EncounterTemplateMonster,
	type EncounterTemplateRecord,
} from "../../../entities/encounter/index.js";
import { classNames, lang } from "../../../shared/lib/index.js";
import { Button, Icon, Modal, Panel, TextInput } from "../../../shared/ui/index.js";
import { useEncounterCatalogRuntime } from "../model/EncounterCatalogRuntime.tsx";
import EncounterTemplateMetaModalContent from "./EncounterTemplateMetaModalContent.tsx";
import "../../../assets/components/EncounterCatalogPage.css";

function getErrorMessage(error: unknown): string {
	return error instanceof Error && error.message
		? error.message
		: lang.t("Unknown error");
}

function collectTags(templates: readonly EncounterTemplateRecord[]): string[] {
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

export interface EncounterCatalogPageProps {
	embedded?: boolean;
	onSelectTemplate?: (templateId: string) => void;
}

type MetaModalState =
	| { mode: "create" }
	| { mode: "edit"; template: EncounterTemplateRecord }
	| null;

export default function EncounterCatalogPage({
	embedded = false,
	onSelectTemplate,
}: EncounterCatalogPageProps) {
	const navigate = useNavigate();
	const openTemplate = useCallback(
		(templateId: string) => {
			if (onSelectTemplate) {
				onSelectTemplate(templateId);
			} else {
				navigate(`/encounters/${encodeURIComponent(templateId)}`);
			}
		},
		[navigate, onSelectTemplate],
	);
	const { syncEvent, requestConfirmation, showMessage } =
		useEncounterCatalogRuntime();
	const [templates, setTemplates] = useState<EncounterTemplateRecord[]>([]);
	const [loading, setLoading] = useState(true);
	const [search, setSearch] = useState("");
	const [selectedTag, setSelectedTag] = useState<string | null>(null);
	const [metaModal, setMetaModal] = useState<MetaModalState>(null);
	const fileInputRef = useRef<HTMLInputElement | null>(null);

	const loadTemplates = useCallback(async () => {
		try {
			const items = await encounterTemplateApi.list();
			setTemplates(Array.isArray(items) ? items : []);
		} catch (error) {
			showMessage({ title: lang.t("Error"), message: getErrorMessage(error) });
		} finally {
			setLoading(false);
		}
	}, [showMessage]);

	useEffect(() => {
		void loadTemplates();
	}, [loadTemplates]);

	useEffect(() => {
		if (!syncEvent?.version) return;
		if (
			syncEvent.resource === "encounter-templates" ||
			syncEvent.resource === "import" ||
			syncEvent.resource === "ai"
		) {
			void loadTemplates();
		}
	}, [loadTemplates, syncEvent]);

	const allTags = useMemo(() => collectTags(templates), [templates]);

	const filteredTemplates = useMemo(() => {
		const query = search.trim().toLowerCase();
		return templates.filter((template) => {
			if (selectedTag) {
				const matchesTag = (template.tags || []).some(
					(tag) => tag.toLowerCase() === selectedTag.toLowerCase(),
				);
				if (!matchesTag) return false;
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

	const handleCreate = () => {
		setMetaModal({ mode: "create" });
	};

	const handleEditMeta = (template: EncounterTemplateRecord) => {
		setMetaModal({ mode: "edit", template });
	};

	const handleDuplicate = async (template: EncounterTemplateRecord) => {
		try {
			const duplicated = await encounterTemplateApi.duplicate(template.id);
			if (!duplicated) return;
			setTemplates((prev) => [...prev, duplicated]);
		} catch (error) {
			showMessage({ title: lang.t("Error"), message: getErrorMessage(error) });
		}
	};

	const handleDelete = async (template: EncounterTemplateRecord) => {
		const confirmed = await requestConfirmation({
			title: lang.t("Delete"),
			message: lang.t("Delete this encounter from catalog?"),
		});
		if (!confirmed) return;
		try {
			await encounterTemplateApi.remove(template.id);
			setTemplates((prev) => prev.filter((item) => item.id !== template.id));
		} catch (error) {
			showMessage({ title: lang.t("Error"), message: getErrorMessage(error) });
		}
	};

	const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		try {
			const text = await file.text();
			const parsed = JSON.parse(text) as {
				name?: unknown;
				description?: unknown;
				tags?: unknown;
				monsters?: unknown;
				dmBoard?: unknown;
			};
			if (!Array.isArray(parsed?.monsters)) {
				throw new Error(lang.t("Invalid file format (monster list is missing)"));
			}
			const fallbackName = file.name.replace(/\.json$/i, "").replace(/^encounter-/i, "") || lang.t("Encounter");
			const name = typeof parsed.name === "string" && parsed.name.trim()
				? parsed.name.trim()
				: fallbackName;
			const created = await encounterTemplateApi.create({
				name,
				description: typeof parsed.description === "string" ? parsed.description : "",
				tags: Array.isArray(parsed.tags)
					? parsed.tags.filter((tag): tag is string => typeof tag === "string")
					: [],
				monsters: parsed.monsters as EncounterTemplateMonster[],
				...(parsed.dmBoard && typeof parsed.dmBoard === "object" && !Array.isArray(parsed.dmBoard)
					? { dmBoard: parsed.dmBoard as Record<string, unknown> }
					: {}),
			});
			if (!created) throw new Error(lang.t("Unknown error"));
			setTemplates((prev) => [...prev, created]);
			openTemplate(created.id);
		} catch (error) {
			showMessage({ title: lang.t("Import error"), message: getErrorMessage(error) });
		}
	};

	const actionControls = (
		<div className="EncounterCatalogPage__headerActions">
			<input
				ref={fileInputRef}
				type="file"
				accept=".json"
				hidden
				onChange={(event) => void handleImportFile(event)}
			/>
			<Button
				variant="ghost"
				icon="import"
				onClick={() => fileInputRef.current?.click()}
			>
				{lang.t("Import encounter")}
			</Button>
			<Button variant="primary" icon="plus" onClick={handleCreate}>
				{lang.t("New encounter template")}
			</Button>
		</div>
	);

	return (
		<Panel
			className={classNames("EncounterCatalogPage", {
				EncounterCatalogPage__embedded: embedded,
			})}
		>
			{!embedded && (
				<div className="Panel__header EncounterCatalogPage__header">
					<div className="EncounterCatalogPage__titleGroup">
						<h2>{lang.t("Encounter catalog")}</h2>
						<span className="EncounterCatalogPage__count">{templates.length}</span>
					</div>
					{actionControls}
				</div>
			)}

			<div className="Panel__body EncounterCatalogPage__body">
				<div className="EncounterCatalogPage__toolbar">
					{embedded ? (
						<div className="EncounterCatalogPage__topBar">
							<div className="EncounterCatalogPage__searchGroup">
								<TextInput
									className="EncounterCatalogPage__search"
									value={search}
									onChange={(event) => setSearch(event.target.value)}
									placeholder={lang.t("Search encounters by name, tag, or monster...")}
								/>
								{templates.length > 0 && (
									<span className="EncounterCatalogPage__countBadge">
										{templates.length}
									</span>
								)}
							</div>
							{actionControls}
						</div>
					) : (
						<TextInput
							className="EncounterCatalogPage__search"
							value={search}
							onChange={(event) => setSearch(event.target.value)}
							placeholder={lang.t("Search encounters by name, tag, or monster...")}
						/>
					)}
					{allTags.length > 0 && (
						<div className="EncounterCatalogPage__tags">
							<button
								type="button"
								className={classNames("EncounterCatalogPage__tagPill", {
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
									className={classNames("EncounterCatalogPage__tagPill", {
										is_active: selectedTag === tag,
									})}
									onClick={() => setSelectedTag((prev) => (prev === tag ? null : tag))}
								>
									{tag}
								</button>
							))}
						</div>
					)}
				</div>

				{loading ? (
					<div className="EncounterCatalogPage__empty">{lang.t("Loading...")}</div>
				) : filteredTemplates.length === 0 ? (
					<div className="EncounterCatalogPage__empty">
						<div className="EncounterCatalogPage__emptyIcon" aria-hidden="true">
							<Icon name="swords" size={32} />
						</div>
						<div className="EncounterCatalogPage__emptyTitle">
							{templates.length === 0
								? lang.t("No saved encounters yet.")
								: lang.t("No matching encounters found.")}
						</div>
						{templates.length === 0 && (
							<>
								<p className="EncounterCatalogPage__emptyHint">
									{lang.t("Create reusable encounters with monsters, notes, and DM screen layout, then load them into any session battle.")}
								</p>
								<div className="EncounterCatalogPage__emptyActions">
									<Button variant="primary" icon="plus" onClick={handleCreate}>
										{lang.t("New encounter template")}
									</Button>
								</div>
							</>
						)}
					</div>
				) : (
					<div className="EncounterCatalogPage__grid">
						{filteredTemplates.map((template) => {
							const summary = summarizeTemplateMonsters(template.monsters);
							const preview = summary.groups
								.map((group) => (group.count > 1 ? `${group.name} ×${group.count}` : group.name))
								.join(", ");
							return (
								<article
									key={template.id}
									className="EncounterCatalogPage__card"
									onClick={() => openTemplate(template.id)}
									role="button"
									tabIndex={0}
									onKeyDown={(event) => {
										if (event.key === "Enter" || event.key === " ") {
											event.preventDefault();
											openTemplate(template.id);
										}
									}}
								>
									<div className="EncounterCatalogPage__cardHeader">
										<h3 className="EncounterCatalogPage__cardTitle">{template.name}</h3>
										<span className="EncounterCatalogPage__cardCount">
											{lang.t("{count} creatures", { count: String(summary.total) })}
										</span>
									</div>
									{template.description && (
										<p className="EncounterCatalogPage__cardDesc">{template.description}</p>
									)}
									{preview && (
										<div className="EncounterCatalogPage__cardMonsters">{preview}</div>
									)}
									<div className="EncounterCatalogPage__cardFooter">
										<div className="EncounterCatalogPage__tags">
											{(template.tags || []).map((tag) => (
												<span key={tag} className="EncounterCatalogPage__tagChip">
													{tag}
												</span>
											))}
										</div>
										<div
											className="EncounterCatalogPage__cardActions"
											onClick={(event) => event.stopPropagation()}
										>
											<Button
												variant="ghost"
												size={Button.SIZES.SMALL}
												icon="edit"
												aria-label={lang.t("Encounter details")}
												title={lang.t("Encounter details")}
												onClick={() => handleEditMeta(template)}
											/>
											<Button
												variant="ghost"
												size={Button.SIZES.SMALL}
												icon="copy"
												aria-label={lang.t("Duplicate")}
												title={lang.t("Duplicate")}
												onClick={() => void handleDuplicate(template)}
											/>
											<Button
												variant="danger"
												size={Button.SIZES.SMALL}
												icon="trash"
												aria-label={lang.t("Delete")}
												title={lang.t("Delete")}
												onClick={() => void handleDelete(template)}
											/>
										</div>
									</div>
								</article>
							);
						})}
					</div>
				)}
			</div>
			{metaModal && (
				<Modal
					type="confirm"
					title={
						metaModal.mode === "create"
							? lang.t("New encounter template")
							: lang.t("Encounter details")
					}
					className="EncounterCatalogModal__card EncounterCatalogModal__card_form"
					showFooter={false}
					onConfirm={() => {}}
					onCancel={() => setMetaModal(null)}
				>
					<EncounterTemplateMetaModalContent
						initial={
							metaModal.mode === "edit"
								? {
										name: metaModal.template.name,
										description: metaModal.template.description,
										tags: metaModal.template.tags,
									}
								: undefined
						}
						submitLabel={
							metaModal.mode === "create" ? lang.t("Create") : lang.t("Save")
						}
						onCancel={() => setMetaModal(null)}
						onSubmit={async (values) => {
							if (metaModal.mode === "create") {
								const created = await encounterTemplateApi.create({
									name: values.name,
									description: values.description,
									tags: values.tags,
									monsters: [],
								});
								if (!created) throw new Error(lang.t("Unknown error"));
								setTemplates((prev) => [...prev, created]);
								setMetaModal(null);
								openTemplate(created.id);
							} else {
								const updated = await encounterTemplateApi.update(
									metaModal.template.id,
									{
										name: values.name,
										description: values.description,
										tags: values.tags,
									},
								);
								if (!updated) throw new Error(lang.t("Unknown error"));
								setTemplates((prev) =>
									prev.map((item) => (item.id === updated.id ? updated : item)),
								);
								setMetaModal(null);
							}
						}}
					/>
				</Modal>
			)}
		</Panel>
	);
}

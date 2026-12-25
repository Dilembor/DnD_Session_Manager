import { type ReactElement, useCallback, useId, useState } from "react";
import { createPortal } from "react-dom";
import "../../../assets/components/NoteCard.css";
import "../../../assets/components/EditableField.css";
import AiSettingsHelp from "./AiSettingsHelp.tsx";
import { getSoundPreferences, previewClick, setSoundPreferences } from "../../../shared/audio/index.ts";
import type {
	DatabaseUpdateState,
	DatabaseUpdateStepState,
	DatabaseUpdateStepStatus,
} from "../api/settingsApi.ts";
import { formatDatabaseResult, formatDatabaseUpdateStepPhase } from "../model/databaseUpdate.ts";
import type {
	ScopedSettingsStorageSummary,
	SettingsCampaign,
	SettingsStorageAction,
	SettingsStorageSegmentId,
} from "../model/settingsModal.ts";
import type { Theme } from "../model/theme.ts";
import {
	DEFAULT_IMAGE_PROMPT_BASE_PROMPT,
	GLOBAL_SETTINGS_SCOPE,
	type SettingsSaveStatus,
} from "../model/settingsModal.ts";
import { getThemeDefinition } from "../model/theme.ts";
import { formatBytes, lang } from "../../../shared/lib/index.js";
import { formatSourceLabel } from "../../../entities/reference/index.js";
import {
	Button,
	Icon,
	Modal,
	MultiSelect,
	Notification,
	Select,
	Switch,
} from "../../../shared/ui/index.js";
import AiModelSetting from "./AiModelSetting.tsx";
import ColorThemeSwitcher from "./ColorThemeSwitcher.tsx";
import type { SettingsModalCompositionSlots } from "./settingsModalComposition.ts";

export interface SettingsGeneralViewProps {
	currentTheme: Theme;
	currentLanguage: string;
	availableLanguages: string[];
	autoCollapseSidebar: boolean;
	useSearchDebounce: boolean;
	showAllCardNotes: boolean;
	animationMode: "auto" | "enabled" | "disabled";
	onAnimationModeChange: (mode: "auto" | "enabled" | "disabled") => void;
	onCardNotesChange: (enabled: boolean) => void;
	onThemeChange: (theme: Theme) => void;
	onLanguageChange: (language: string) => void;
	onAutoCollapseSidebarChange: (enabled: boolean) => void;
	onUseSearchDebounceChange: (enabled: boolean) => void;
}

export interface SettingsScopeViewProps {
	campaigns: SettingsCampaign[];
	selectedScope: string;
	onScopeChange: (scope: string) => void;
}

export interface SettingsNotesViewProps {
	isInherited: boolean;
	status: SettingsSaveStatus;
	simplifiedNotesEnabled: boolean;
	onSimplifiedNotesChange: (enabled: boolean) => void;
}

export interface SettingsSourcesViewProps {
	isGlobalScope: boolean;
	isInherited: boolean;
	status: SettingsSaveStatus;
	options: string[];
	selectedSources: string[];
	onSelectedSourcesChange: (sources: string[]) => void;
	onUseGlobal: () => void;
}

export interface SettingsAiViewProps {
	autoApplyAiChanges: boolean;
	onAutoApplyAiChangesChange: (enabled: boolean) => void;
	isGlobalScope: boolean;
	status: SettingsSaveStatus;
	basePrompt: string;
	imagePrompt: string;
	onBasePromptChange: (value: string) => void;
	onImagePromptChange: (value: string) => void;
}

export interface SettingsStorageViewProps {
	isLoading: boolean;
	error: string | null;
	summary: ScopedSettingsStorageSummary | null;
	clearingAction: SettingsStorageAction | null;
	pendingConfirmAction: SettingsStorageAction | null;
	onRefresh: () => void;
	onRequestConfirm: (action: SettingsStorageAction) => void;
	onCancelConfirm: () => void;
	onConfirmAction: (action: SettingsStorageAction) => void;
}

export interface SettingsDatabaseUpdateViewProps {
	state: DatabaseUpdateState | null;
	isStarting: boolean;
	error: string | null;
	isCacheCleared: boolean;
	isReloadPromptOpen: boolean;
	onStartUpdate: () => void;
	onDismissReloadPrompt: () => void;
	onReloadPage: () => void;
}

export interface SettingsSoundViewProps {
	syncSoundEnabled: boolean;
	onSyncSoundEnabledChange: (enabled: boolean) => void;
}

export interface SettingsModalViewProps {
	initialAi?: boolean;
	initialDrive?: boolean;
	driveControls?: (section: "drive" | "backups", navigate: (section: "drive" | "backups") => void) => ReactElement;
	archiveControls?: ReactElement;
	notification: string | null;
	general: SettingsGeneralViewProps;
	sound: SettingsSoundViewProps;
	scope: SettingsScopeViewProps;
	notes: SettingsNotesViewProps;
	sources: SettingsSourcesViewProps;
	ai: SettingsAiViewProps;
	storage: SettingsStorageViewProps;
	databaseUpdate: SettingsDatabaseUpdateViewProps;
	onNotificationClose: () => void;
	onCancel?: () => void;
}

type SettingsAiGroupProps = Omit<SettingsAiViewProps, "autoApplyAiChanges" | "onAutoApplyAiChangesChange"> & SettingsModalCompositionSlots;
type SettingsSection = "general" | "sound" | "campaign" | "ai" | "storage" | "drive" | "backups";

function LanguageFlag({ code }: { code: string }) {
	if (code !== "uk" && code !== "en") return null;

	return (
		<svg
			aria-hidden="true"
			width="21"
			height="14"
			viewBox="0 0 60 40"
			style={{ verticalAlign: "middle", marginInlineEnd: 8 }}
		>
			{code === "uk" ? (
				<>
					<path fill="#0057b8" d="M0 0h60v20H0z" />
					<path fill="#ffd700" d="M0 20h60v20H0z" />
				</>
			) : (
				<>
					<path fill="#012169" d="M0 0h60v40H0z" />
					<path stroke="white" strokeWidth="8" d="M0 0l60 40M0 40L60 0" />
					<path fill="#c8102e" d="M0 0l30 20h-6L0 4zM60 40L30 20h6l24 16zM0 40l30-20v4L6 40zM60 0L30 20v-4L54 0z" />
					<path stroke="white" strokeWidth="13" d="M30 0v40M0 20h60" />
					<path stroke="#c8102e" strokeWidth="8" d="M30 0v40M0 20h60" />
				</>
			)}
		</svg>
	);
}

function NotesModePicker({ legend, value, onChange, options }: {
	legend: string;
	value: boolean;
	onChange: (enabled: boolean) => void;
	options: { enabled: boolean; title: string; preview: ReactElement }[];
}) {
	const group = useId();
	return (
		<fieldset className="SettingsModal__notesPicker">
			<legend>{legend}</legend>
			<div className="SettingsModal__previews">
				{options.map(({ enabled, title, preview }) => (
					<label key={String(enabled)} className="SettingsModal__preview">
						<span className="SettingsModal__previewTitle">
							<input
								type="radio"
								name={group}
								checked={value === enabled}
								onChange={() => onChange(enabled)}
							/>
							{title}
						</span>
						{preview}
					</label>
				))}
			</div>
		</fieldset>
	);
}

function CardNotesPicker({ showAllCardNotes, onCardNotesChange }: Pick<
	SettingsGeneralViewProps, "showAllCardNotes" | "onCardNotesChange"
>) {
	const notes = [1, 2, 3];
	return (
		<NotesModePicker
			legend={lang.t("Notes in NPC cards, locations and scenes")}
			value={showAllCardNotes}
			onChange={onCardNotesChange}
			options={[true, false].map((showAll) => ({
				enabled: showAll,
				title: showAll ? lang.t("All notes in sequence") : lang.t("Selected note only"),
				preview: (
					<span className="SettingsModal__sampleScene" aria-hidden="true">
						<span className="SettingsModal__sampleList">
							{notes.map((id) => <span key={id}>{lang.t("Note")} {id}</span>)}
						</span>
						<span className="SettingsModal__sampleDetail">
							{(showAll ? notes : [1]).map((id) => <span key={id}>{lang.t("Note")} {id}</span>)}
						</span>
					</span>
				),
			}))}
		/>
	);
}

function NoteExample({ simplified }: { simplified: boolean }) {
	return (
		<span className="SettingsModal__noteExample">
			<span className={simplified ? "NoteCard NoteCard__simplified" : "NoteCard"} aria-hidden="true">
				{!simplified && (
					<span className="NoteCard__header">
						<span className="EditableField NoteCard__title">
							<span className="MarkdownView">{lang.t("Old tower")}</span>
						</span>
						<span className="Button Button__ghost"><Icon name="image" size={14} /></span>
						<span className="Button Button__danger"><Icon name="trash" size={14} /></span>
					</span>
				)}
				<span className="NoteCard__content">
					<span className="EditableField">
						<span className="MarkdownView">{lang.t("The guard changes at midnight.")}</span>
					</span>
				</span>
			</span>
			<span className="SettingsModal__hint">
				{simplified ? lang.t("Plain text without a title") : lang.t("Title and Markdown preview")}
			</span>
		</span>
	);
}

function CampaignNotesPicker({ simplifiedNotesEnabled, onSimplifiedNotesChange, isInherited }: SettingsNotesViewProps) {
	return (
		<>
			<NotesModePicker
				legend={lang.t("Note format")}
				value={simplifiedNotesEnabled}
				onChange={onSimplifiedNotesChange}
				options={[
					{
						enabled: false,
						title: lang.t("Standard notes"),
						preview: <NoteExample simplified={false} />,
					},
					{
						enabled: true,
						title: lang.t("Simplified notes"),
						preview: <NoteExample simplified />,
					},
				]}
			/>
			{isInherited && <span className="SettingsModal__hint">{lang.t("Uses the global simplified notes setting.")}</span>}
		</>
	);
}

function SettingsGeneralGroup({
	currentTheme,
	currentLanguage,
	availableLanguages,
	autoCollapseSidebar,
	useSearchDebounce,
	showAllCardNotes,
	animationMode,
	onAnimationModeChange,
	onCardNotesChange,
	onThemeChange,
	onLanguageChange,
	onAutoCollapseSidebarChange,
	onUseSearchDebounceChange,
}: SettingsGeneralViewProps) {
	const activeTheme = getThemeDefinition(currentTheme);
	return (
		<div className="SettingsModal__group">
			<div className="SettingsModal__sectionHeader">
				<h3>{lang.t("General settings")}</h3>
			</div>
			<div className="SettingsModal__lang">
				<label className="SettingsModal__label">{lang.t("Language")}</label>
				<Select
					aria-label={lang.t("Language")}
					value={currentLanguage}
					onChange={(event) => onLanguageChange(event.target.value)}
				>
					{availableLanguages.map((languageCode) => (
						<option key={languageCode} value={languageCode}>
							<LanguageFlag code={languageCode} />
							{languageCode === "uk"
								? lang.t("Ukrainian")
								: languageCode === "en"
									? lang.t("English")
									: languageCode.toUpperCase()}
						</option>
					))}
				</Select>
			</div>

			<div className="SettingsModal__themeSection">
				<div className="SettingsModal__themeHeader">
					<span className="SettingsModal__label">{lang.t("Theme")}</span>
					<span className="SettingsModal__hint">
						{lang.t(activeTheme.labelKey)}
					</span>
				</div>
				<ColorThemeSwitcher theme={currentTheme} onChange={onThemeChange} />
			</div>

			<div className="SettingsModal__lang">
				<label className="SettingsModal__label">{lang.t("Interface animations")}</label>
				<Select
					aria-label={lang.t("Interface animations")}
					value={animationMode}
					onChange={(event) =>
						onAnimationModeChange(
							event.target.value as "auto" | "enabled" | "disabled",
						)
					}
				>
					<option value="auto">
						{lang.t("Automatic (adapts to power saving and OS)")}
					</option>
					<option value="enabled">{lang.t("Always enabled")}</option>
					<option value="disabled">
						{lang.t("Disabled (power saving)")}
					</option>
				</Select>
			</div>

			<CardNotesPicker showAllCardNotes={showAllCardNotes} onCardNotesChange={onCardNotesChange} />
			<Switch
				checked={autoCollapseSidebar}
				onChange={onAutoCollapseSidebarChange}
				label={lang.t("Automatically collapse the sidebar on wide screens")}
				description={lang.t(
					"Hover over the sidebar or use the expand button on touchscreens.",
				)}
			/>
			<Switch
				checked={useSearchDebounce}
				onChange={onUseSearchDebounceChange}
				label={lang.t("Use search debounce")}
				description={lang.t(
					"When disabled, search results update immediately while typing.",
				)}
			/>
		</div>
	);
}

function SettingsSoundGroup({
	syncSoundEnabled,
	onSyncSoundEnabledChange,
}: SettingsSoundViewProps) {
	const [sounds, setSounds] = useState(getSoundPreferences);
	function updateSounds(patch: Partial<typeof sounds>) {
		const next = { ...sounds, ...patch };
		setSoundPreferences(next);
		setSounds(next);
	}
	return (
		<div className="SettingsModal__group">
			<div className="SettingsModal__sectionHeader">
				<h3>{lang.t("Sound")}</h3>
			</div>
			<Switch
				data-sound="none"
				checked={sounds.enabled}
				onChange={(enabled) => updateSounds({ enabled })}
				label={lang.t("Interface sounds")}
			/>
			<label className="SettingsModal__lang">
				<span className="SettingsModal__label">{lang.t("Click volume")} · {sounds.volume}%</span>
				<input
					type="range"
					min={0}
					max={100}
					disabled={!sounds.enabled}
					value={sounds.volume}
					onChange={(event) => updateSounds({ volume: event.target.valueAsNumber })}
					onPointerUp={() => previewClick()}
					onKeyUp={(event) => {
						if (/^(Arrow|Home|End|Page)/.test(event.key)) previewClick();
					}}
				/>
			</label>
			<Switch
				checked={syncSoundEnabled}
				onChange={onSyncSoundEnabledChange}
				label={lang.t("Google Drive sync sound")}
			/>
		</div>
	);
}

function SettingsSourcesGroup({
	isGlobalScope,
	isInherited,
	status,
	options,
	selectedSources,
	onSelectedSourcesChange,
	onUseGlobal,
}: SettingsSourcesViewProps) {
	return (
		<div className="SettingsModal__group SettingsModal__subsection">
			<div className="SettingsModal__sectionHeader">
				<div>
					<div className="SettingsModal__label">
						{lang.t("Content sources")}
					</div>
					<div className="SettingsModal__hint">
						{lang.t(
							"Unchecked sources are hidden in Bestiary, Spells, and official tokens.",
						)}
					</div>
					{!isGlobalScope && (
						<>
							<div className="SettingsModal__hint">
								{lang.t(isInherited ? "This campaign follows the global source selection." : "This campaign has its own source selection.")}
							</div>
							<div className="SettingsModal__hint">
								{lang.t("Copying global sources creates a campaign selection; later global changes will not update it.")}
							</div>
						</>
					)}
				</div>
				{status === "saving" && (
					<span className="SettingsModal__saveStatus" role="status">
						{lang.t("Saving...")}
					</span>
				)}
			</div>

			<div className="SettingsModal__field">
				<span className="SettingsModal__label">{lang.t("Visible sources")}</span>
				<div className="SettingsModal__sourceRow">
					<MultiSelect
						className="SettingsModal__sourceSelect"
						ariaLabel={lang.t("Visible sources")}
						value={selectedSources}
						onChange={onSelectedSourcesChange}
						optionClickMode="toggle"
						searchPlaceholder={lang.t("Search by name or code...")}
						placeholder={lang.t("Sources")}
						allSelectedLabel={lang.t("All sources")}
						noneSelectedLabel={lang.t("No sources")}
						selectAllLabel={lang.t("Select all")}
						clearLabel={lang.t("Clear")}
						dropdownMinWidth={520}
						options={options.map((source) => ({
							value: source,
							label:
								source === "CUSTOM"
									? lang.t("Custom creatures")
									: formatSourceLabel(source),
						}))}
					/>
					{!isGlobalScope && (
						<div className="SettingsModal__inlineActions">
							<Button
								variant="ghost"
								size={Button.SIZES.SMALL}
								onClick={onUseGlobal}
							>
								{lang.t("Copy global sources")}
							</Button>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

function SettingsAiGroup({
	isGlobalScope,
	status,
	basePrompt,
	imagePrompt,
	onBasePromptChange,
	onImagePromptChange,
	EditableField,
}: SettingsAiGroupProps) {
	const [expanded, setExpanded] = useState("");
	const toggle = (field: string) => (
		<button type="button" className="AiManager__expand" aria-expanded={expanded === field}
			onClick={() => setExpanded(expanded === field ? "" : field)}>
			{lang.t(expanded === field ? "Collapse editor" : "Expand editor")}
		</button>
	);
	return (
		<div className="SettingsModal__group SettingsModal__subsection SettingsModal__section_ai">
			{status === "saving" && (
					<span className="SettingsModal__saveStatus" role="status">
						{lang.t("Saving...")}
					</span>
			)}
			<div className="SettingsModal__promptGrid">
				<div className="SettingsModal__field" data-expanded={expanded === "base"}>
					<div className="AiManager__row">
						<span className="SettingsModal__label">{lang.t("AI base prompt")}</span>
						{toggle("base")}
					</div>
					<div className="SettingsModal__hint">
						{isGlobalScope
							? lang.t("These instructions are added to every future AI request.")
							: lang.t("Added alongside the global AI prompt for this campaign. Leave empty to use only the global prompt.")}
					</div>
					<EditableField
						type="textarea"
						aria-label={lang.t("AI base prompt")}
						className="SettingsModal__promptField"
						value={basePrompt}
						onChange={(event) => onBasePromptChange(event.target.value)}
						placeholder={
							isGlobalScope
								? lang.t(
										"Example: Keep answers concise, prefer dark fantasy tone, avoid comic relief...",
									)
								: lang.t(
										"Example: This campaign is grounded, political, and low magic...",
									)
						}
						disabled={false}
					/>
				</div>

				<div className="SettingsModal__field" data-expanded={expanded === "image"}>
					<div className="AiManager__row">
						<span className="SettingsModal__label">{lang.t("Image prompt base style")}</span>
						{toggle("image")}
					</div>
					<div className="SettingsModal__hint">
						{isGlobalScope
							? lang.t(
									"These style instructions are added to every image prompt generation request.",
								)
							: imagePrompt
								? lang.t("This campaign uses its own image style instead of the global style.")
								: lang.t("This campaign uses the global image style until you enter one here.")}
					</div>
					<EditableField
						type="textarea"
						aria-label={lang.t("Image prompt base style")}
						className="SettingsModal__promptField"
						value={imagePrompt}
						onChange={(event) => onImagePromptChange(event.target.value)}
						placeholder={
							isGlobalScope
								? DEFAULT_IMAGE_PROMPT_BASE_PROMPT
								: lang.t(
										"Example: gothic oil painting, muted colors, candlelight, worn parchment textures...",
									)
						}
						disabled={false}
					/>
				</div>
			</div>
		</div>
	);
}

function getSegmentLabel(
	segmentId: SettingsStorageSegmentId,
	isGlobalScope: boolean,
): string {
	switch (segmentId) {
		case "images":
			return lang.t(isGlobalScope ? "Images" : "Campaign images");
		case "content":
			return lang.t(
				isGlobalScope ? "Campaign content" : "Selected campaign content",
			);
		case "ai":
			return lang.t("AI history");
		case "undoRedo":
			return lang.t("Undo/Redo history");
		case "appData":
			return lang.t("Bestiary, favorites & settings");
	}
}

function getStorageConfirmMessage(
	action: SettingsStorageAction,
	summary: ScopedSettingsStorageSummary,
): string {
	switch (action) {
		case "ai-all":
			return lang.t(
				"Clear AI history across all campaigns and the Bestiary ({size})? This cannot be undone.",
				{ size: formatBytes(summary.aiHistory.bytes) },
			);
		case "ai-bestiary":
			return lang.t(
				"Clear Bestiary AI history ({size})? This cannot be undone.",
				{ size: formatBytes(summary.aiHistory.bestiaryBytes) },
			);
		case "ai-campaign":
			return lang.t(
				'Clear AI history for "{name}" ({size})? This cannot be undone.',
				{
					name: summary.campaignName || summary.campaignSlug || "",
					size: formatBytes(summary.aiHistory.bytes),
				},
			);
		case "undo-all":
			return lang.t(
				"Clear all Undo/Redo history and recovery snapshots across the project ({size})? This cannot be undone.",
				{ size: formatBytes(summary.undoRedo.bytes) },
			);
		case "undo-application":
			return lang.t(
				"Clear application-level Undo/Redo history and lifecycle recovery snapshots ({size})? Campaign edit histories will stay intact.",
				{ size: formatBytes(summary.undoRedo.applicationBytes) },
			);
		case "undo-campaign":
			return lang.t(
				'Clear Undo/Redo history for "{name}" ({size})? This cannot be undone.',
				{
					name: summary.campaignName || summary.campaignSlug || "",
					size: formatBytes(summary.undoRedo.bytes),
				},
			);
	}
}

function SettingsStorageGroup({
	isLoading,
	error,
	summary,
	clearingAction,
	pendingConfirmAction,
	onRefresh,
	onRequestConfirm,
	onCancelConfirm,
	onConfirmAction,
}: SettingsStorageViewProps) {
	const isBusy = Boolean(clearingAction);
	const isAiConfirmOpen =
		pendingConfirmAction === "ai-all" ||
		pendingConfirmAction === "ai-bestiary" ||
		pendingConfirmAction === "ai-campaign";
	const isUndoConfirmOpen =
		pendingConfirmAction === "undo-all" ||
		pendingConfirmAction === "undo-application" ||
		pendingConfirmAction === "undo-campaign";

	if (isLoading && !summary) {
		return (
			<div className="SettingsModal__group SettingsModal__subsection">
				<div className="SettingsModal__hint">{lang.t("Loading...")}</div>
			</div>
		);
	}

	if (!summary) {
		return (
			<div className="SettingsModal__group SettingsModal__subsection">
				<div className="SettingsModal__sectionHeader">
					<span className="SettingsModal__hint">
						{error || lang.t("No campaigns")}
					</span>
					<Button
						variant="ghost"
						size={Button.SIZES.SMALL}
						onClick={onRefresh}
						disabled={isLoading || isBusy}
					>
						{lang.t("Refresh")}
					</Button>
				</div>
			</div>
		);
	}

	const breakdownRows: Array<{
		id: SettingsStorageSegmentId;
		label: string;
		bytes: number;
		detail?: string;
	}> = summary.isGlobalScope
		? [
				{
					id: "content",
					label: lang.t("Campaign content"),
					bytes: summary.contentBytes,
				},
				{
					id: "images",
					label: lang.t("Images"),
					bytes: summary.imagesBytes,
					detail:
						summary.generalImagesBytes > 0
							? lang.t("Shared gallery: {size}", {
									size: formatBytes(summary.generalImagesBytes),
								})
							: undefined,
				},
				{
					id: "ai",
					label: lang.t("AI history"),
					bytes: summary.aiHistory.bytes,
					detail: `${lang.t("{count} entries", {
						count: summary.aiHistory.entryCount,
					})} · ${lang.t(
						"Campaigns: {campaignsSize} · Bestiary: {bestiarySize}",
						{
							campaignsSize: formatBytes(summary.aiHistory.campaignsBytes),
							bestiarySize: formatBytes(summary.aiHistory.bestiaryBytes),
						},
					)}`,
				},
				{
					id: "undoRedo",
					label: lang.t("Undo/Redo history"),
					bytes: summary.undoRedo.bytes,
					detail: `${lang.t("{count} actions", {
						count: summary.undoRedo.entryCount,
					})} · ${lang.t(
						"Application: {appSize} · Campaigns: {campaignsSize}",
						{
							appSize: formatBytes(summary.undoRedo.applicationBytes),
							campaignsSize: formatBytes(summary.undoRedo.campaignsBytes),
						},
					)}`,
				},
				{
					id: "appData",
					label: lang.t("Bestiary, favorites & settings"),
					bytes: summary.appDataBytes,
				},
			]
		: [
				{
					id: "content",
					label: lang.t("Selected campaign content"),
					bytes: summary.contentBytes,
				},
				{
					id: "images",
					label: lang.t("Campaign images"),
					bytes: summary.imagesBytes,
				},
				{
					id: "ai",
					label: lang.t("AI history"),
					bytes: summary.aiHistory.bytes,
					detail: lang.t("{count} entries", {
						count: summary.aiHistory.entryCount,
					}),
				},
				{
					id: "undoRedo",
					label: lang.t("Undo/Redo history"),
					bytes: summary.undoRedo.bytes,
					detail: lang.t("{count} actions", {
						count: summary.undoRedo.entryCount,
					}),
				},
			];

	const isAiEmpty =
		summary.aiHistory.bytes === 0 && summary.aiHistory.entryCount === 0;
	const isBestiaryAiEmpty =
		summary.aiHistory.bestiaryBytes === 0 &&
		summary.aiHistory.bestiaryEntryCount === 0;
	const isUndoEmpty =
		summary.undoRedo.bytes === 0 && summary.undoRedo.entryCount === 0;
	const isAppUndoEmpty =
		summary.undoRedo.applicationBytes === 0 &&
		summary.undoRedo.applicationEntryCount === 0;

	return (
		<div className="SettingsModal__group SettingsModal__subsection">
			<div className="SettingsModal__storageHeader">
				<div className="SettingsModal__label">
					{lang.t(
						summary.isGlobalScope
							? "Project storage usage"
							: "Campaign storage usage",
					)}
				</div>
				<div className="SettingsModal__storageHeaderRight">
					<span className="SettingsModal__storageTotal">
						{formatBytes(summary.totalBytes)}
					</span>
					<Button
						variant="ghost"
						size={Button.SIZES.SMALL}
						onClick={onRefresh}
						disabled={isLoading || isBusy}
					>
						{lang.t("Refresh")}
					</Button>
				</div>
			</div>

			{error && <div className="SettingsModal__hint">{error}</div>}

			{summary.segments.length > 0 && (
				<div className="SettingsModal__storageBar" aria-hidden="true">
					{summary.segments.map((segment) => (
						<div
							key={segment.id}
							className={`SettingsModal__storageSegment SettingsModal__storageSegment--${segment.id}`}
							style={{ width: `${segment.percent}%` }}
							title={`${getSegmentLabel(segment.id, summary.isGlobalScope)}: ${formatBytes(segment.bytes)} (${segment.percent}%)`}
						/>
					))}
				</div>
			)}

			<div className="SettingsModal__storageBreakdown">
				{breakdownRows.map((row) => (
					<div key={row.id} className="SettingsModal__storageRow">
						<div className="SettingsModal__storageRowMain">
							<span
								className={`SettingsModal__storageDot SettingsModal__storageSegment--${row.id}`}
								aria-hidden="true"
							/>
							<div>
								<div className="SettingsModal__storageLabel">{row.label}</div>
								{row.detail && (
									<div className="SettingsModal__hint">{row.detail}</div>
								)}
							</div>
						</div>
						<span className="SettingsModal__storageSize">
							{formatBytes(row.bytes)}
						</span>
					</div>
				))}
			</div>

			<div className="SettingsModal__cleanupGrid">
				<div className="SettingsModal__cleanupCard">
					<div className="SettingsModal__cleanupHeader">
						<span className="SettingsModal__label">
							{lang.t("AI history")}
						</span>
						<span className="SettingsModal__cleanupBadge">
							{formatBytes(summary.aiHistory.bytes)} ·{" "}
							{lang.t("{count} entries", {
								count: summary.aiHistory.entryCount,
							})}
						</span>
					</div>
					<div className="SettingsModal__hint">
						{lang.t(
							"Saved AI responses and draft changes will be removed. Applied campaign and bestiary data stay unchanged.",
						)}
					</div>
					{isAiConfirmOpen && pendingConfirmAction ? (
						<div className="SettingsModal__cleanupConfirm">
							<div className="SettingsModal__cleanupConfirmText">
								{getStorageConfirmMessage(pendingConfirmAction, summary)}
							</div>
							<div className="SettingsModal__cleanupConfirmButtons">
								<Button
									variant="danger"
									size={Button.SIZES.SMALL}
									disabled={isBusy}
									onClick={() => onConfirmAction(pendingConfirmAction)}
								>
									{clearingAction === pendingConfirmAction
										? lang.t("Clearing...")
										: lang.t("Confirm")}
								</Button>
								<Button
									variant="ghost"
									size={Button.SIZES.SMALL}
									disabled={isBusy}
									onClick={onCancelConfirm}
								>
									{lang.t("Cancel")}
								</Button>
							</div>
						</div>
					) : (
						<div className="SettingsModal__cleanupActions">
							{summary.isGlobalScope ? (
								<>
									<Button
										variant="danger"
										size={Button.SIZES.SMALL}
										disabled={isAiEmpty || isBusy}
										onClick={() => onRequestConfirm("ai-all")}
									>
										{lang.t("Clear all AI history")}
									</Button>
									<Button
										variant="ghost"
										size={Button.SIZES.SMALL}
										disabled={isBestiaryAiEmpty || isBusy}
										onClick={() => onRequestConfirm("ai-bestiary")}
									>
										{lang.t("Bestiary only ({size})", {
											size: formatBytes(summary.aiHistory.bestiaryBytes),
										})}
									</Button>
								</>
							) : (
								<Button
									variant="danger"
									size={Button.SIZES.SMALL}
									disabled={isAiEmpty || isBusy}
									onClick={() => onRequestConfirm("ai-campaign")}
								>
									{lang.t("Clear AI history")}
								</Button>
							)}
						</div>
					)}
				</div>

				<div className="SettingsModal__cleanupCard">
					<div className="SettingsModal__cleanupHeader">
						<span className="SettingsModal__label">
							{lang.t("Undo/Redo history")}
						</span>
						<span className="SettingsModal__cleanupBadge">
							{formatBytes(summary.undoRedo.bytes)} ·{" "}
							{lang.t("{count} actions", {
								count: summary.undoRedo.entryCount,
							})}
						</span>
					</div>
					<div className="SettingsModal__hint">
						{lang.t(
							"Saved undo/redo steps and deletion recovery snapshots will be removed. Current data stay unchanged.",
						)}
					</div>
					{isUndoConfirmOpen && pendingConfirmAction ? (
						<div className="SettingsModal__cleanupConfirm">
							<div className="SettingsModal__cleanupConfirmText">
								{getStorageConfirmMessage(pendingConfirmAction, summary)}
							</div>
							<div className="SettingsModal__cleanupConfirmButtons">
								<Button
									variant="danger"
									size={Button.SIZES.SMALL}
									disabled={isBusy}
									onClick={() => onConfirmAction(pendingConfirmAction)}
								>
									{clearingAction === pendingConfirmAction
										? lang.t("Clearing...")
										: lang.t("Confirm")}
								</Button>
								<Button
									variant="ghost"
									size={Button.SIZES.SMALL}
									disabled={isBusy}
									onClick={onCancelConfirm}
								>
									{lang.t("Cancel")}
								</Button>
							</div>
						</div>
					) : (
						<div className="SettingsModal__cleanupActions">
							{summary.isGlobalScope ? (
								<>
									<Button
										variant="danger"
										size={Button.SIZES.SMALL}
										disabled={isUndoEmpty || isBusy}
										onClick={() => onRequestConfirm("undo-all")}
									>
										{lang.t("Clear all Undo/Redo")}
									</Button>
									<Button
										variant="ghost"
										size={Button.SIZES.SMALL}
										disabled={isAppUndoEmpty || isBusy}
										onClick={() => onRequestConfirm("undo-application")}
									>
										{lang.t("Application only ({size})", {
											size: formatBytes(summary.undoRedo.applicationBytes),
										})}
									</Button>
								</>
							) : (
								<Button
									variant="danger"
									size={Button.SIZES.SMALL}
									disabled={isUndoEmpty || isBusy}
									onClick={() => onRequestConfirm("undo-campaign")}
								>
									{lang.t("Clear Undo/Redo")}
								</Button>
							)}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

function getDatabaseStepStatusLabel(status: DatabaseUpdateStepStatus): string {
	switch (status) {
		case "running":
			return lang.t("Running");
		case "completed":
			return lang.t("Completed");
		case "failed":
			return lang.t("Failed");
		case "skipped":
			return lang.t("Skipped");
		default:
			return lang.t("Queued");
	}
}

function getDatabaseJobStatusLabel(status: DatabaseUpdateState["status"]): string {
	switch (status) {
		case "running":
			return lang.t("Running");
		case "completed":
			return lang.t("Completed");
		case "failed":
			return lang.t("Failed");
		default:
			return lang.t("Idle");
	}
}

function getStepHighlights(step: DatabaseUpdateStepState): string[] {
	if (step.highlights.length > 0) return step.highlights;
	return step.summary ? [step.summary] : [];
}

export function SettingsDatabaseUpdateGroup({
	state,
	isStarting,
	error,
	isCacheCleared,
	onStartUpdate,
	onReloadPage,
}: Omit<SettingsDatabaseUpdateViewProps, "isReloadPromptOpen" | "onDismissReloadPrompt">) {
	const [showLogs, setShowLogs] = useState(true);
	const isRunning = state?.status === "running";
	const isBusy = isStarting || isRunning;
	const combinedLogs = state
		? state.steps
				.flatMap((step) => step.logs)
				.sort((left, right) => left.id - right.id)
		: [];
	const truncatedLogsCount = state
		? state.steps.reduce((acc, step) => acc + step.truncatedLogsCount, 0)
		: 0;

	return (
		<div className="SettingsModal__group SettingsModal__subsection">
			<div className="SettingsModal__dbCard">
				<div className="SettingsModal__dbHeader">
					<div>
						<div className="SettingsModal__label">
							{lang.t("Reference database")}
						</div>
						<div className="SettingsModal__hint">
							{lang.t(
								"Token downloads start as soon as the Bestiary is ready, while spells and other reference data continue downloading.",
							)}
						</div>
					</div>
					<div className="SettingsModal__dbActions">
						<Button
							variant="primary"
							size={Button.SIZES.SMALL}
							onClick={onStartUpdate}
							disabled={isBusy}
						>
							{isBusy
								? lang.t("Updating...")
								: lang.t("Update database")}
						</Button>
						{isCacheCleared && state?.status === "completed" && (
							<Button
								variant="ghost"
								size={Button.SIZES.SMALL}
								onClick={onReloadPage}
							>
								{lang.t("Reload page")}
							</Button>
						)}
					</div>
				</div>

				{error && <div className="SettingsModal__dbError">{error}</div>}

				{state && state.status !== "idle" && (
					<>
						<div className="SettingsModal__dbProgressBlock">
							<div className="SettingsModal__dbProgressHeader">
								<span className="SettingsModal__dbOverallStatus">
									{getDatabaseJobStatusLabel(state.status)}
								</span>
								<span className="SettingsModal__storageSize">
									{state.percent}%
								</span>
							</div>
							<div
								className="SettingsModal__dbProgressBar"
								role="progressbar"
								aria-label={lang.t("Database update progress")}
								aria-valuenow={state.percent}
								aria-valuemin={0}
								aria-valuemax={100}
							>
								<div
									className={`SettingsModal__dbProgressFill${
										state.status === "completed"
											? " SettingsModal__dbProgressFill--completed"
											: state.status === "failed"
												? " SettingsModal__dbProgressFill--failed"
												: ""
									}`}
									style={{ width: `${state.percent}%` }}
								/>
							</div>
						</div>

						{state.error && (
							<div className="SettingsModal__dbError">{state.error}</div>
						)}

						{isCacheCleared && state.status === "completed" && (
							<div className="SettingsModal__dbNotice">
								{lang.t(
									"Cache cleared. Reload the page to apply updated data.",
								)}
							</div>
						)}

						<div className="SettingsModal__dbSteps">
							{state.steps.map((step, index) => {
								const phaseText =
									step.status === "running"
										? formatDatabaseUpdateStepPhase(step)
										: null;
								const highlights = getStepHighlights(step).flatMap(formatDatabaseResult);
								return (
									<div key={step.id} className="SettingsModal__dbStep">
										<div className="SettingsModal__dbStepHeader">
											<span className="SettingsModal__dbStepTitle">
												{index + 1}. <code>{step.id}</code>
											</span>
											<div className="SettingsModal__dbStepMeta">
												<span
													className={`SettingsModal__dbStepStatus SettingsModal__dbStepStatus--${step.status}`}
												>
													{getDatabaseStepStatusLabel(step.status)}
												</span>
												<span className="SettingsModal__cleanupBadge">
													{step.percent}%
												</span>
											</div>
										</div>

										{phaseText && (
											<div className="SettingsModal__hint">{phaseText}</div>
										)}

										{highlights.length > 0 && (
											<div className="SettingsModal__dbHighlights">
												{highlights.map(({ label, count, isNew }, lineIndex) => (
													<div
														key={`${step.id}-hl-${lineIndex}`}
														className="SettingsModal__dbHighlightLine"
														data-new={isNew || undefined}
													>
														<span>{label}</span>
														{count !== undefined && <strong>{count}</strong>}
													</div>
												))}
											</div>
										)}

										{step.error && (
											<div className="SettingsModal__dbError">{step.error}</div>
										)}
									</div>
								);
							})}
						</div>

						{(combinedLogs.length > 0 || truncatedLogsCount > 0) && (
							<div className="SettingsModal__dbLogSection">
								<div className="SettingsModal__dbLogToggle">
									<Button
										variant="ghost"
										size={Button.SIZES.SMALL}
										onClick={() => setShowLogs((prev) => !prev)}
									>
										{showLogs
											? lang.t("Hide command output")
											: lang.t("Show command output")}
									</Button>
									{truncatedLogsCount > 0 && (
										<span className="SettingsModal__hint">
											{lang.t("Earlier lines omitted: {count}", {
												count: truncatedLogsCount,
											})}
										</span>
									)}
								</div>
								{showLogs && (
									<div className="SettingsModal__dbLog" role="log">
										{combinedLogs.map((entry) => (
											<div
												key={entry.id}
												className={`SettingsModal__dbLogLine${
													entry.stream === "stderr"
														? " SettingsModal__dbLogLine--stderr"
														: ""
												}`}
											>
												<span className="SettingsModal__dbLogPrefix">
													[{entry.stepId}]
												</span>{" "}
												{entry.text}
											</div>
										))}
									</div>
								)}
							</div>
						)}
					</>
				)}
			</div>
		</div>
	);
}

function SettingsScopedGroup({
	activeSection,
	scope,
	notes,
	sources,
	ai,
	storage,
	EditableField,
}: {
	activeSection: SettingsSection;
	scope: SettingsScopeViewProps;
	notes: SettingsNotesViewProps;
	sources: SettingsSourcesViewProps;
	ai: SettingsAiViewProps;
	storage: SettingsStorageViewProps;
} & SettingsModalCompositionSlots) {
	const scopePicker = (
		<label className="SettingsModal__field SettingsModal__scope">
			<span className="SettingsModal__label">{lang.t("Apply to")}</span>
			<Select
				aria-label={lang.t("Apply to")}
				value={scope.selectedScope}
				onChange={(event) => scope.onScopeChange(event.target.value)}
			>
				<option value={GLOBAL_SETTINGS_SCOPE}>
					{lang.t("Global settings")}
				</option>
				{scope.campaigns.length === 0 && (
					<option value="">{lang.t("No campaigns")}</option>
				)}
				{scope.campaigns.map((campaign) => (
					<option key={campaign.slug} value={campaign.slug}>
						{campaign.name}
					</option>
				))}
			</Select>
		</label>
	);
	if (activeSection === "ai") {
		const { autoApplyAiChanges, onAutoApplyAiChangesChange, ...prompts } = ai;
		return (
			<div className="SettingsModal__group">
				<Switch
					checked={autoApplyAiChanges}
					onChange={onAutoApplyAiChangesChange}
					label={lang.t("Apply parsed AI changes automatically")}
					description={lang.t(
						"When disabled, parsed AI responses are saved as drafts for review before applying.",
					)}
				/>
				<AiModelSetting>
					{scopePicker}
					<SettingsAiGroup {...prompts} EditableField={EditableField} />
				</AiModelSetting>
			</div>
		);
	}
	return (
		<div className="SettingsModal__group SettingsModal__section">
			<div className="SettingsModal__sectionHeader">
				<h3>{lang.t(activeSection === "storage" ? "Storage & history" : "Campaign settings")}</h3>
			</div>
			{scopePicker}

			<div hidden={activeSection !== "campaign"}>
			<div className="SettingsModal__group SettingsModal__subsection">
				<CampaignNotesPicker {...notes} />
			</div>

			<SettingsSourcesGroup {...sources} />
			</div>
			<div hidden={activeSection !== "storage"}>
			<SettingsStorageGroup {...storage} />
			</div>
		</div>
	);
}

export default function SettingsModalView({
	initialAi,
	initialDrive,
	driveControls,
	archiveControls,
	notification,
	general,
	sound,
	scope,
	notes,
	sources,
	ai,
	storage,
	databaseUpdate,
	onNotificationClose,
	EditableField,
}: SettingsModalViewProps & SettingsModalCompositionSlots) {
	const [activeSection, setActiveSection] = useState<SettingsSection>(
		initialDrive && driveControls ? "drive" : initialAi ? "ai" : "general",
	);
	const helpId = useId();
	const [helpOpen, setHelpOpen] = useState(false);
	const [header, setHeader] = useState<Element | null>(null);
	const findHeader = useCallback((node: HTMLDivElement | null) => {
		setHeader(node?.closest(".SettingsModal__modal")?.querySelector(".Modal__header_actions") ?? null);
	}, []);
	const helpLabel = lang.t(helpOpen ? "Hide AI settings help" : "Show AI settings help");
	const sections: Array<{ id: SettingsSection; label: string }> = [
		{ id: "general", label: "General" },
		{ id: "sound", label: "Sound" },
		{ id: "campaign", label: "Campaign" },
		{ id: "ai", label: "AI assistant" },
		{ id: "storage", label: "Storage & history" },
		...(archiveControls ? [{ id: "backups" as const, label: "Backups" }] : []),
		...(driveControls ? [{ id: "drive" as const, label: "Google Drive" }] : []),
	];
	return (
		<div className="SettingsModal" ref={findHeader}>
			{activeSection === "ai" && header && createPortal(
				<Button variant="ghost" size={Button.SIZES.SMALL} icon="help"
					className="SettingsModal__helpButton" title={helpLabel} aria-label={helpLabel}
					aria-controls={helpId} aria-expanded={helpOpen} onClick={() => setHelpOpen(!helpOpen)} />,
				header,
			)}
			{helpOpen && <>
				<AiSettingsHelp id={helpId} />
				<div className="SettingsModal__footer">
					<Button variant="primary" onClick={() => setHelpOpen(false)}>{lang.t("Back to AI settings")}</Button>
				</div>
			</>}
			{notification && (
				<Notification message={notification} onClose={onNotificationClose} />
			)}
			{databaseUpdate.isReloadPromptOpen && (
				<Modal
					title={lang.t("Database updated")}
					message={lang.t(
						"The database has been updated and the cache has been cleared. Reload the page now to apply the changes?",
					)}
					type="confirm"
					confirmLabel={lang.t("Reload page")}
					onConfirm={databaseUpdate.onReloadPage}
					onCancel={databaseUpdate.onDismissReloadPrompt}
				/>
			)}
			<div className="SettingsModal__layout" hidden={helpOpen}>
				<nav className="SettingsModal__navigation" aria-label={lang.t("Settings")}>
					{sections.map((section) => (
						<Button key={section.id} variant={activeSection === section.id ? "primary" : "ghost"} onClick={() => setActiveSection(section.id)} aria-pressed={activeSection === section.id}>
							{lang.t(section.label)}
						</Button>
					))}
				</nav>
				<div className="SettingsModal__content">
			<div hidden={activeSection !== "general"}>
				<SettingsGeneralGroup {...general} />
				<SettingsDatabaseUpdateGroup {...databaseUpdate} />
			</div>
			<div hidden={activeSection !== "sound"}>
				<SettingsSoundGroup {...sound} />
			</div>
			{activeSection === "drive" && driveControls?.("drive", setActiveSection)}
			{activeSection === "backups" && (
				<div className="SettingsModal__group SettingsModal__section">
					<h3>{lang.t("Backups")}</h3>
					{archiveControls}
					{driveControls?.("backups", setActiveSection)}
				</div>
			)}
			<div hidden={activeSection === "general" || activeSection === "sound" || activeSection === "drive" || activeSection === "backups"}>
			<SettingsScopedGroup
				activeSection={activeSection}
				scope={scope}
				notes={notes}
				sources={sources}
				ai={ai}
				storage={storage}
				EditableField={EditableField}
			/>
			</div>
				</div>
			</div>
			{!helpOpen && <div className="SettingsModal__footer">
				<span>{lang.t("Changes save automatically")}</span>
			</div>}
		</div>
	);
}

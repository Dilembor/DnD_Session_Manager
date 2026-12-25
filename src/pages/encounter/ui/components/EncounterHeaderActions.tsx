import { useContext } from "react";
import { EncounterCatalogActionsContext } from "./EncounterCatalogOverlays.tsx";
import { GridSettings } from "./GridSettings.ts";
import { MAX_BOARD_COLS, MAX_BOARD_ROWS } from "../../model/board.ts";
import type { ReactNode, RefObject } from "react";

import type { EncounterViewModel } from "../../model/contracts.ts";
import { classNames, lang } from "../../../../shared/lib/index.js";
import { Button, Switch, Tooltip, Select } from "../../../../shared/ui/index.js";

type EncounterDisplayMode = "grid" | "single";

type EncounterHeaderActionsView = Pick<
	EncounterViewModel,
	| "encounter"
	| "canUndo"
	| "canRedo"
	| "isHistoryRestoring"
	| "undoLabel"
	| "redoLabel"
	| "isSaving"
	| "fileInputRef"
	| "handleFileChange"
	| "handleExport"
	| "handleUndo"
	| "handleRedo"
>;

interface EncounterHeaderActionsProps {
	actionsRef: RefObject<HTMLDivElement | null>;
	displayMode: EncounterDisplayMode;
	displayedMonsterCount: number;
	gridColumns: number;
	isActionsOpen: boolean;
	metricsTooltip: ReactNode;
	onDisplayMode: (mode: EncounterDisplayMode) => void;
	onGridColumns: (columns: number) => void;
	onToggleActions: () => void;
	view: EncounterHeaderActionsView;
}

export default function EncounterHeaderActions({
	view,
	displayMode,
	displayedMonsterCount,
	gridColumns,
	isActionsOpen,
	actionsRef,
	metricsTooltip,
	onToggleActions,
	onDisplayMode,
	onGridColumns,
}: EncounterHeaderActionsProps) {
	const layout = useContext(GridSettings);
	const {
		isCatalogMode = false,
		onOpenCatalogLoad,
		onOpenCatalogSave,
		onEditCatalogMeta,
	} = useContext(EncounterCatalogActionsContext);
	return (
		<div
			ref={actionsRef as RefObject<HTMLDivElement>}
			className={classNames("EncounterView__headerActions", {
				is_open: isActionsOpen,
			})}
		>
			<Tooltip
				content={metricsTooltip}
				className="EncounterView__metricsTooltipTrigger"
			>
				<Button
					variant="ghost"
					size={Button.SIZES.SMALL}
					icon="swords"
					aria-label={lang.t("Combat encounters")}
				>
					{view.encounter?.monsters.length || 0}
				</Button>
			</Tooltip>
			{layout && !layout.focus && (
				<Button
					variant="ghost"
					size={Button.SIZES.SMALL}
					className="EncounterBoard__focusToggle"
					aria-label={lang.t("Focus")}
					title={lang.t("Focus")}
					onClick={layout.toggleFocus}
				>
					⛶
				</Button>
			)}
			<Button
				variant="ghost"
				size={Button.SIZES.SMALL}
				icon="menu"
				aria-label={lang.t("Encounter actions")}
				aria-expanded={isActionsOpen}
				className="EncounterView__headerActionsToggle"
				onClick={onToggleActions}
				title={lang.t("Encounter actions")}
			/>
			<div className="EncounterView__headerActionsMenu">
				<div className="EncounterBoard__menuSection">
					<EncounterViewModeControls
						displayMode={displayMode}
						displayedMonsterCount={displayedMonsterCount}
						onDisplayMode={onDisplayMode}
					/>
					<EncounterGridColumnControls
						displayMode={displayMode}
						gridColumns={gridColumns}
						onGridColumns={onGridColumns}
					/>
				</div>
				{layout && (
					<>
						<div className="EncounterBoard__menuDivider" />
						<div className="EncounterBoard__menuSection">
							{layout.initiativeControl}
							{displayMode === "grid" && (
								<Switch
									className="EncounterBoard__menuSwitch EncounterBoard__lock"
									checked={layout.locked}
									label={lang.t("Lock")}
									onChange={layout.toggleLock}
								/>
							)}
						</div>
					</>
				)}
				<div className="EncounterBoard__menuDivider" />
				<div className="EncounterBoard__menuRow">
					<EncounterHistoryControls view={view} />
					<input
						type="file"
						ref={view.fileInputRef as RefObject<HTMLInputElement>}
						style={{ display: "none" }}
						accept=".json"
						onChange={view.handleFileChange}
					/>
					<div className="EncounterBoard__menuGroup">
						{isCatalogMode && onEditCatalogMeta && (
							<Button
								variant="ghost"
								size={Button.SIZES.SMALL}
								icon="edit"
								aria-label={lang.t("Encounter details")}
								onClick={() => {
									onToggleActions();
									onEditCatalogMeta();
								}}
								title={lang.t("Encounter details")}
							/>
						)}
						{!isCatalogMode && onOpenCatalogLoad && (
							<Button
								variant="ghost"
								size={Button.SIZES.SMALL}
								icon="archive"
								aria-label={lang.t("Load from catalog")}
								onClick={() => {
									onToggleActions();
									onOpenCatalogLoad();
								}}
								title={lang.t("Load from catalog")}
							/>
						)}
						{!isCatalogMode && onOpenCatalogSave && (
							<Button
								variant="ghost"
								size={Button.SIZES.SMALL}
								icon="database"
								aria-label={lang.t("Save to catalog")}
								onClick={() => {
									onToggleActions();
									onOpenCatalogSave();
								}}
								title={lang.t("Save to catalog")}
							/>
						)}
						<Button
							variant="ghost"
							size={Button.SIZES.SMALL}
							icon="import"
							aria-label={lang.t("Import encounter")}
							onClick={() => view.fileInputRef.current?.click()}
							title={lang.t("Import encounter")}
						/>
						<Button
							variant="ghost"
							size={Button.SIZES.SMALL}
							icon="export"
							aria-label={lang.t("Export encounter")}
							onClick={view.handleExport}
							title={lang.t("Export encounter")}
						/>
					</div>
				</div>
			</div>
		</div>
	);
}

interface EncounterViewModeControlsProps {
	displayMode: EncounterDisplayMode;
	displayedMonsterCount: number;
	onDisplayMode: (mode: EncounterDisplayMode) => void;
}

function EncounterViewModeControls({
	displayMode,
	displayedMonsterCount,
	onDisplayMode,
}: EncounterViewModeControlsProps) {
	return (
		<div className="EncounterView__viewModeSwitch">
			<Button
				variant={displayMode === "single" ? "primary" : "ghost"}
				size={Button.SIZES.SMALL}
				icon="list"
				aria-label={lang.t("List")}
				aria-pressed={displayMode === "single"}
				onClick={() => onDisplayMode("single")}
				title={lang.t("List")}
			>
				{lang.t("List")}
			</Button>
			<Button
				variant={displayMode === "grid" ? "primary" : "ghost"}
				size={Button.SIZES.SMALL}
				icon="layers"
				aria-pressed={displayMode === "grid"}
				onClick={() => onDisplayMode("grid")}
				aria-label={`${lang.t("Grid")} (${displayedMonsterCount})`}
				title={lang.t("Grid")}
			>
				{lang.t("Grid")}
			</Button>
		</div>
	);
}

interface EncounterGridColumnControlsProps {
	displayMode: EncounterDisplayMode;
	gridColumns: number;
	onGridColumns: (columns: number) => void;
}

function EncounterGridColumnControls({
	displayMode,
	gridColumns,
	onGridColumns,
}: EncounterGridColumnControlsProps) {
	const layout = useContext(GridSettings);
	if (displayMode !== "grid") return null;
	if (!layout) return null;
	return (
		<div className="EncounterBoard__layout">
			<span className="EncounterBoard__menuLabel">{lang.t("Grid")}</span>
			<div className="EncounterBoard__layoutInputs">
				{["Columns", "Rows"].map((name, index) => (
					<span key={name} className="EncounterBoard__layoutPair">
						{index === 1 && <span className="EncounterBoard__layoutSep">×</span>}
						<Select
							disabled={layout.locked}
							aria-label={lang.t(name)}
							value={index ? layout.rows : gridColumns}
							onChange={(event) =>
								index
									? layout.resize(gridColumns, Number(event.target.value))
									: onGridColumns(Number(event.target.value))
							}
						>
							{Array.from({ length: index ? MAX_BOARD_ROWS : MAX_BOARD_COLS }, (_, i) => i + 1).map((n) => (
								<option key={n} value={n}>{n}</option>
							))}
						</Select>
					</span>
				))}
			</div>
		</div>
	);
}

function EncounterHistoryControls({
	view,
}: {
	view: EncounterHeaderActionsView;
}) {
	return (
		<div className="EncounterView__historyControls" role="group" aria-label={lang.t("Campaign history")}>
			<Button
				variant="ghost"
				size={Button.SIZES.SMALL}
				icon="undo"
				aria-label={view.undoLabel}
				onClick={view.handleUndo}
				disabled={!view.canUndo || view.isSaving || view.isHistoryRestoring}
				title={view.undoLabel}
			/>
			<Button
				variant="ghost"
				size={Button.SIZES.SMALL}
				icon="redo"
				aria-label={view.redoLabel}
				onClick={view.handleRedo}
				disabled={!view.canRedo || view.isSaving || view.isHistoryRestoring}
				title={view.redoLabel}
			/>
		</div>
	);
}

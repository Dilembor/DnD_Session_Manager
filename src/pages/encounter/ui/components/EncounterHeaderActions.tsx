import {useContext} from "react";
import {GridSettings} from "./GridSettings.ts";
import type { ReactNode, RefObject } from "react";

import type { EncounterViewModel } from "../../model/contracts.ts";
import { classNames, lang } from "../../../../shared/lib/index.js";
import { Button, Tooltip } from "../../../../shared/ui/index.js";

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
	const layout=useContext(GridSettings);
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
				{layout && <label className="dmLock">
					<input type="checkbox" checked={layout.locked} onChange={layout.toggleLock} />
					<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
						<rect x="2.5" y="7" width="11" height="8" rx="1.5" />
						<path d="M5 7V4a3 3 0 016 0v3M8 10v2" />
					</svg>
					Lock
				</label>}
				<EncounterHistoryControls view={view} />
				<input
					type="file"
					ref={view.fileInputRef as RefObject<HTMLInputElement>}
					style={{ display: "none" }}
					accept=".json"
					onChange={view.handleFileChange}
				/>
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
				aria-label={lang.t("Preview")}
				aria-pressed={displayMode === "single"}
				onClick={() => onDisplayMode("single")}
				title={lang.t("Preview")}
			/>
			<Button
				variant={displayMode === "grid" ? "primary" : "ghost"}
				size={Button.SIZES.SMALL}
				icon="layers"
								aria-pressed={displayMode === "grid"}
				onClick={() => onDisplayMode("grid")}
				aria-label={`${lang.t("All")} (${displayedMonsterCount})`}
				title={lang.t("All")}
			/>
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
	const layout=useContext(GridSettings);
 if (displayMode !== "grid") return null;
 return <details className="dmLayout"><summary>Grid {gridColumns} × {layout?.rows??2}</summary>
 <div>{["Columns","Rows"].map((name,i)=><label key={name}>{name}
 <select disabled={layout?.locked} aria-label={name} value={i?layout?.rows:gridColumns} onChange={e=>i?layout?.resize(gridColumns,+e.target.value):onGridColumns(+e.target.value)}>
 {Array.from({length:6},(_,n)=><option key={n}>{n+1}</option>)}</select></label>)}</div></details>;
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

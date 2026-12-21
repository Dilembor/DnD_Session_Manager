import { useState } from "react";

import { lang } from "../../../shared/lib/index.js";
import { Button, Tooltip } from "../../../shared/ui/index.js";
import { SIDEBAR_SHORTCUT_LABELS } from "../model/sidebar.ts";

interface SidebarArchiveControlsProps {
	onExport: () => Promise<void>;
	onImport: () => void;
}

export default function SidebarArchiveControls({
	onExport,
	onImport,
}: SidebarArchiveControlsProps) {
	const [isExporting, setIsExporting] = useState(false);
	const exportArchive = async () => {
		setIsExporting(true);
		try {
			await onExport();
		} finally {
			setIsExporting(false);
		}
	};

	return (
		<div className="SettingsModal__storageHeader">
			<span className="SettingsModal__label">{lang.t("Full project backup")}</span>
			<div className="SettingsModal__dbActions">
				<Tooltip delay={1200} content={SIDEBAR_SHORTCUT_LABELS.exportData}>
					<Button
						variant="ghost"
						icon="export"
						iconSize={16}
						onClick={exportArchive}
						disabled={isExporting}
						aria-busy={isExporting}
					>
						{isExporting ? lang.t("Loading...") : lang.t("Export")}
					</Button>
				</Tooltip>
				<Tooltip delay={1200} content={SIDEBAR_SHORTCUT_LABELS.importData}>
					<Button variant="ghost" icon="import" iconSize={16} onClick={onImport}>
						{lang.t("Import")}
					</Button>
				</Tooltip>
			</div>
		</div>
	);
}

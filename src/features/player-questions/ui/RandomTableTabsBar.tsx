import { lang } from "../../../shared/lib/index.js";
import { Button, SectionTabs, Tooltip } from "../../../shared/ui/index.js";
import type { RandomTableRecord } from "../model.ts";

interface RandomTableTabsBarProps {
	tables: RandomTableRecord[];
	activeTabId: string;
	idPrefix: string;
	disabled?: boolean;
	onSelectTab: (tableId: string) => void;
	onCreateTab: () => void;
}

export default function RandomTableTabsBar({
	tables,
	activeTabId,
	idPrefix,
	disabled = false,
	onSelectTab,
	onCreateTab,
}: RandomTableTabsBarProps) {
	return (
		<div className="PlayerQuestionsModalContent__tabsRow">
			<SectionTabs
				idPrefix={idPrefix}
				label={lang.t("Random tables")}
				items={tables.map((table) => ({
					id: table.id,
					label: table.name,
					count: table.items.length,
				}))}
				value={activeTabId}
				onChange={(tableId) => {
					if (!disabled) onSelectTab(tableId);
				}}
			/>
			<Tooltip content={lang.t("New table")}>
				<Button
					variant="ghost"
					icon="plus"
					disabled={disabled}
					aria-label={lang.t("New table")}
					className="PlayerQuestionsModalContent__addTabBtn"
					onClick={onCreateTab}
				/>
			</Tooltip>
		</div>
	);
}

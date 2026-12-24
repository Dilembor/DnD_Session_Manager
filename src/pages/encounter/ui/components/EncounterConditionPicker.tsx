import { lang } from "../../../../shared/lib/index.js";
import { Modal } from "../../../../shared/ui/index.js";
import type { ReferenceSelection, ReferenceTabId } from "../../../../widgets/rules-reference-modal/index.js";
import { EncounterRulesReferenceContent } from "./EncounterBestiary.tsx";

const ENCOUNTER_CONDITION_PICKER_TABS: ReferenceTabId[] = ["conditions", "diseases"];

export default function EncounterConditionPicker({ onClose, onSelect }: {
	onClose: () => void;
	onSelect: (selection: ReferenceSelection) => void;
}) {
	return (
		<Modal title={lang.t("Rules Reference")} type="custom" showFooter={false} onConfirm={() => {}} onCancel={onClose}>
			<EncounterRulesReferenceContent
				initialTab="conditions"
				forceTab
				visibleTabs={ENCOUNTER_CONDITION_PICKER_TABS}
				selectableTabs={ENCOUNTER_CONDITION_PICKER_TABS}
				selectionActionLabel={lang.t("Add condition")}
				onSelectReference={onSelect}
			/>
		</Modal>
	);
}

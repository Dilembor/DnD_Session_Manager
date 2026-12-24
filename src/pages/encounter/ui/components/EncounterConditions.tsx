import { lang } from "../../../../shared/lib/index.js";
import { RollDice } from "../../../../features/dice/index.js";
import { createRulesLinkComponent } from "../../../../features/rules-reference/index.js";
import type { EncounterViewModel, EncounterViewParticipant } from "../../model/contracts.ts";

const ConditionPreview = createRulesLinkComponent({ RollDice });

const DISEASE_ENTRY_PREFIX = "disease:";

function parseConditionEntry(entry: string): { type: "condition" | "disease"; value: string } {
	if (entry.startsWith(DISEASE_ENTRY_PREFIX)) {
		return { type: "disease", value: entry.slice(DISEASE_ENTRY_PREFIX.length) };
	}
	return { type: "condition", value: entry };
}

function formatConditionLabel(condition: string): string {
	const [name, source] = condition.split("|");
	if (!source) return name || "";
	return `${name} (${source})`;
}

function formatConditionShortLabel(condition: string): string {
	return (condition.split("|")[0] || "").trim();
}

export default function EncounterConditions({ monster, instanceId, view, onAdd }: {
	monster: EncounterViewParticipant;
	instanceId: string;
	view: Pick<EncounterViewModel, "updateMonsterConditions">;
	onAdd: (instanceId: string) => void;
}) {
	const conditions = Array.isArray(monster.encounterConditions)
		? monster.encounterConditions.filter((condition): condition is string => typeof condition === "string" && Boolean(condition.trim()))
		: [];
	return (
		<div className="EncounterMonsterRow__conditions" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
			{conditions.map((condition, index) => {
				const parsed = parseConditionEntry(condition);
				const label = formatConditionLabel(parsed.value);
				const shortLabel = formatConditionShortLabel(parsed.value) || label;
				return (
					<ConditionPreview type={parsed.type} name={parsed.value} previewOnly key={`${condition}-${index}`}>
						<span className="EncounterMonsterRow__condition" title={label}>
							<span>{shortLabel}</span>
							<button type="button" aria-label={lang.t("Remove condition: {condition}", { condition: label })} onClick={() => view.updateMonsterConditions(instanceId, conditions.filter((_, itemIndex) => itemIndex !== index))}>×</button>
						</span>
					</ConditionPreview>
				);
			})}
			<button type="button" className="EncounterMonsterRow__addCondition" onClick={() => onAdd(instanceId)}>+ {lang.t("Add condition")}</button>
		</div>
	);
}


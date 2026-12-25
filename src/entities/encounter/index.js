export {
	createEncounterCharacterParticipant,
	createEncounterMonsterInstance,
	createLinkedEncounterMonster,
	ensureEncounterMonsterId,
	getEncounterCharacterDisplayName,
	getMonsterBaseHp,
	getMonsterHpFormula,
	hasMonsterHpFormula,
	isEncounterCharacterParticipant,
} from "./model/participants.ts";
export { encounterTemplateApi } from "./api/encounterTemplateApi.ts";
export {
	applyEncounterTemplateToEncounter,
	buildEncounterTemplateFromEncounter,
	normalizeTemplateTags,
	summarizeTemplateMonsters,
} from "./model/templateTransform.ts";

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
	type EncounterCharacter,
	type EncounterMonster,
	type EncounterParticipantId,
} from "./model/participants.ts";
export {
	encounterTemplateApi,
	type EncounterTemplateCreatePayload,
	type EncounterTemplateMonster,
	type EncounterTemplateRecord,
	type EncounterTemplateUpdatePayload,
} from "./api/encounterTemplateApi.ts";
export {
	applyEncounterTemplateToEncounter,
	buildEncounterTemplateFromEncounter,
	normalizeTemplateTags,
	summarizeTemplateMonsters,
	type ApplyTemplateOptions,
	type BuildTemplateOptions,
	type EncounterLike,
	type TemplateMonsterSummary,
} from "./model/templateTransform.ts";

const SELECTED_SCENE_DEFAULTS = Object.freeze({
	included: true,
	summary: true,
	goal: true,
	stakes: true,
	location: true,
	notes: true,
	encounter: true,
});

const SELECTED_SCENE_TEXT_FIELDS = [
	"summary",
	"goal",
	"stakes",
	"location",
] as const;

type AnyRecord = Record<string, unknown>;

function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function firstTruthy(values: unknown[]): unknown {
	return values.find(Boolean);
}

function valueOr<T>(value: unknown, fallback: T): unknown {
	return value || fallback;
}

function readProperty(value: unknown, key: string): unknown {
	if (value === null || value === undefined) return undefined;
	return (value as Record<string, unknown>)[key];
}

function readNestedProperty(value: unknown, keys: string[]): unknown {
	return keys.reduce(readProperty, value);
}

function hasTruthyProperty(value: unknown, keys: string[]): boolean {
	if (!value) return false;
	return Boolean(keys.map((key) => readProperty(value, key)).find(Boolean));
}

function isAiIgnored(value: unknown = {}): boolean {
	return Boolean(readProperty(value, "_aiIgnored"));
}

function projectStringNote(note: string): AnyRecord | null {
	return note.trim() ? { text: note } : null;
}

function isProjectableObjectNote(note: unknown): note is AnyRecord {
	if (typeof note !== "object" || note === null) return false;
	return !isAiIgnored(note);
}

function projectNoteTitle(note: AnyRecord, includeTitle: boolean): string {
	if (!includeTitle) return "";
	return String(valueOr(note.title, "")).trim();
}

function hasProjectedNoteContent(title: string, text: string): boolean {
	return Boolean(firstTruthy([title, text.trim()]));
}

function projectObjectNote(note: AnyRecord, includeTitle: boolean): AnyRecord | null {
	if (!isProjectableObjectNote(note)) return null;
	const title = projectNoteTitle(note, includeTitle);
	const text = String(valueOr(note.text, ""));
	if (!hasProjectedNoteContent(title, text)) return null;
	const result: AnyRecord = { id: note.id };
	if (includeTitle) result.title = title;
	result.text = text;
	return result;
}

function noteToPromptContext(
	note: unknown,
	{ includeTitle = true }: { includeTitle?: boolean } = {},
): AnyRecord | null {
	if (!note) return null;
	if (typeof note === "string") return projectStringNote(note);
	return projectObjectNote(note as AnyRecord, includeTitle);
}

function projectNotes(
	notes: unknown,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): AnyRecord[] {
	return asArray(notes)
		.map(noteToContextNote)
		.filter((item): item is AnyRecord => Boolean(item));
}

function entityContextName(entity: AnyRecord = {}): unknown {
	const value = valueOr(entity, {}) as AnyRecord;
	const firstName = valueOr(
		firstTruthy([value.firstName, value.first_name]),
		"",
	);
	const lastName = valueOr(firstTruthy([value.lastName, value.last_name]), "");
	const fullName = `${firstName} ${lastName}`.trim();
	return firstTruthy([fullName, value.name, value.title]);
}

function characterToPromptContext(
	entity: unknown = {},
	noteToContextNote: (note: unknown) => AnyRecord | null,
): AnyRecord | null {
	if (isAiIgnored(entity)) return null;
	const value = valueOr(entity, {}) as AnyRecord;
	return {
		id: value.id,
		slug: value.slug,
		name: entityContextName(value),
		race: value.race,
		class: value.class,
		level: value.level,
		motivation: value.motivation,
		description: value.description,
		trait: value.trait,
		notes: projectNotes(value.notes, noteToContextNote),
	};
}

function npcToPromptContext(
	entity: unknown = {},
	noteToContextNote: (note: unknown) => AnyRecord | null,
): AnyRecord | null {
	if (isAiIgnored(entity)) return null;
	const value = valueOr(entity, {}) as AnyRecord;
	return {
		id: value.id,
		slug: value.slug,
		name: entityContextName(value),
		race: value.race,
		class: value.class,
		level: value.level,
		description: value.description,
		motivation: value.motivation,
		trait: value.trait,
		notes: projectNotes(value.notes, noteToContextNote),
	};
}

function locationToPromptContext(
	location: unknown = {},
	noteToContextNote: (note: unknown) => AnyRecord | null,
): AnyRecord | null {
	if (isAiIgnored(location)) return null;
	const value = valueOr(location, {}) as AnyRecord;
	return {
		id: value.id,
		slug: value.slug,
		name: firstTruthy([value.name, value.title]),
		description: value.description,
		notes: projectNotes(value.notes, noteToContextNote),
	};
}

function hasCampaignEntityContent(entity: unknown): boolean {
	return hasTruthyProperty(entity, [
		"name",
		"description",
		"motivation",
		"trait",
	]);
}

function hasSelectedNpcContent(npc: unknown): boolean {
	return hasTruthyProperty(npc, ["name", "description", "motivation"]);
}

function hasLocationContent(location: unknown): boolean {
	return hasTruthyProperty(location, ["name", "description"]);
}

function projectEntityList(
	values: unknown,
	projectEntity: (
		entity: unknown,
		noteToContextNote: (note: unknown) => AnyRecord | null,
	) => AnyRecord | null,
	noteToContextNote: (note: unknown) => AnyRecord | null,
	hasContent: (entity: unknown) => boolean,
): AnyRecord[] {
	return asArray(values)
		.map((entity) => projectEntity(entity, noteToContextNote))
		.filter((item): item is AnyRecord => Boolean(item) && hasContent(item));
}

function projectOptionalEntityList(
	values: unknown,
	projectEntity: (
		entity: unknown,
		noteToContextNote: (note: unknown) => AnyRecord | null,
	) => AnyRecord | null,
	noteToContextNote: (note: unknown) => AnyRecord | null,
	hasContent: (entity: unknown) => boolean,
): AnyRecord[] | undefined {
	if (values === null || values === undefined) return undefined;
	return projectEntityList(
		values,
		projectEntity,
		noteToContextNote,
		hasContent,
	);
}

function projectOptionalNotes(
	notes: unknown,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): AnyRecord[] | undefined {
	if (notes === null || notes === undefined) return undefined;
	return projectNotes(notes, noteToContextNote);
}

function hasConfiguredScenes(config: AnyRecord): boolean {
	return Boolean(
		config.scenes &&
			typeof config.scenes === "object" &&
			Object.keys(config.scenes).length > 0,
	);
}

function isSelectedScene(
	scene: unknown,
	config: AnyRecord,
	hasConfig: boolean,
): boolean {
	if (!hasConfig) return true;
	const sceneId = String(readProperty(scene, "id"));
	return Boolean(readNestedProperty(config, ["scenes", sceneId, "included"]));
}

function getSelectedSceneConfig(
	scene: unknown,
	config: AnyRecord,
	hasConfig: boolean,
): AnyRecord {
	if (!hasConfig) return SELECTED_SCENE_DEFAULTS;
	return {
		...SELECTED_SCENE_DEFAULTS,
		...(valueOr(
			readNestedProperty(config, ["scenes", String(readProperty(scene, "id"))]),
			{},
		) as AnyRecord),
	};
}

function findEncounter(encounters: unknown, encounterId: unknown): unknown {
	return asArray(encounters).find(
		(encounter) => String(readProperty(encounter, "id")) === String(encounterId),
	);
}

function projectMonsterName(monster: unknown): unknown {
	return firstTruthy([
		readProperty(monster, "name"),
		readProperty(monster, "monsterName"),
	]);
}

function projectEncounterMonster(monster: unknown): AnyRecord {
	const value = valueOr(monster, {}) as AnyRecord;
	const bestiaryRef = value.bestiaryRef as { name?: unknown } | undefined;
	return {
		name: value.name,
		monsterName: firstTruthy([
			value.originalBestiaryName,
			bestiaryRef?.name,
			value.name,
		]),
		cr: firstTruthy([value.cr, value.challenge_rating]),
	};
}

function projectEncounterMonsters(monsters: unknown): AnyRecord[] {
	return asArray(monsters).map(projectEncounterMonster);
}

function isEncounterCharacter(monster: unknown): boolean {
	return readProperty(monster, "participantType") === "character";
}

function projectEditableEncounterMonster(monster: unknown): AnyRecord {
	return { ...(valueOr(monster, {}) as AnyRecord) };
}

function projectEditableEncounterMonsters(monsters: unknown): AnyRecord[] {
	return asArray(monsters)
		.filter((monster) => !isEncounterCharacter(monster))
		.map(projectEditableEncounterMonster);
}

function appendSelectedSceneEncounter(
	result: AnyRecord,
	scene: unknown,
	sceneConfig: AnyRecord,
	encounters: unknown,
): void {
	if (!sceneConfig.encounter) return;
	const encounterId = readProperty(scene, "encounterId");
	if (!encounterId) return;
	const encounter = findEncounter(encounters, encounterId);
	const monsters = readProperty(encounter, "monsters");
	if (monsters) {
		result.monsters = asArray(monsters).map(projectMonsterName);
	}
}

function appendSelectedSceneNotes(
	result: AnyRecord,
	scene: unknown,
	sceneConfig: AnyRecord,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): void {
	if (!sceneConfig.notes) return;
	result.notes = projectNotes(readProperty(scene, "notes"), noteToContextNote);
}

function appendSelectedSceneText(
	result: AnyRecord,
	scene: unknown,
	sceneConfig: AnyRecord,
	field: string,
): void {
	if (!sceneConfig[field]) return;
	const value = readNestedProperty(scene, ["texts", field]);
	if (value !== undefined && value !== null) result[field] = value;
}

function projectSelectedScene(
	scene: unknown,
	config: AnyRecord,
	hasConfig: boolean,
	data: AnyRecord,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): AnyRecord {
	const sceneConfig = getSelectedSceneConfig(scene, config, hasConfig);
	const result: AnyRecord = { id: readProperty(scene, "id") };
	appendSelectedSceneEncounter(result, scene, sceneConfig, data.encounters);
	appendSelectedSceneNotes(result, scene, sceneConfig, noteToContextNote);
	SELECTED_SCENE_TEXT_FIELDS.forEach((field) => {
		appendSelectedSceneText(result, scene, sceneConfig, field);
	});
	return result;
}

function projectSelectedScenes(
	config: AnyRecord,
	data: AnyRecord,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): AnyRecord[] {
	const hasConfig = hasConfiguredScenes(config);
	return asArray(data.scenes)
		.filter((scene) => isSelectedScene(scene, config, hasConfig))
		.map((scene) =>
			projectSelectedScene(scene, config, hasConfig, data, noteToContextNote),
		);
}

function appendSelectedSessionNotes(
	result: AnyRecord,
	config: AnyRecord,
	data: AnyRecord,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): void {
	if (config.included && config.notes && data.notes) {
		result.notes = projectNotes(data.notes, noteToContextNote);
	}
}

function appendSelectedSessionResult(
	result: AnyRecord,
	config: AnyRecord,
	data: AnyRecord,
): void {
	if (config.included && config.result_text && data.result_text) {
		result.result = data.result_text;
	}
}

function appendSelectedSessionScenes(
	result: AnyRecord,
	config: AnyRecord,
	data: AnyRecord,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): void {
	if (!config.included || !data.scenes) return;
	const scenes = projectSelectedScenes(config, data, noteToContextNote);
	if (scenes.length > 0) result.scenes = scenes;
}

function appendSelectedSessionNpcs(
	result: AnyRecord,
	config: AnyRecord,
	data: AnyRecord,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): void {
	if (!config.included || !Array.isArray(data.npcs) || data.npcs.length === 0) {
		return;
	}
	result.npcs = projectEntityList(
		data.npcs,
		npcToPromptContext,
		noteToContextNote,
		hasSelectedNpcContent,
	);
}

function appendSelectedSessionLocations(
	result: AnyRecord,
	config: AnyRecord,
	data: AnyRecord,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): void {
	if (
		!config.included ||
		!Array.isArray(data.locations) ||
		data.locations.length === 0
	) {
		return;
	}
	result.locations = projectEntityList(
		data.locations,
		locationToPromptContext,
		noteToContextNote,
		hasLocationContent,
	);
}

function projectSelectedSession(
	session: unknown,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): AnyRecord {
	const value = valueOr(session, {}) as AnyRecord;
	const config = valueOr(value.conf, {}) as AnyRecord;
	const data = valueOr(value.data, {}) as AnyRecord;
	const result: AnyRecord = {
		id: value.slug,
		slug: value.slug,
		name: value.name,
	};
	appendSelectedSessionNotes(result, config, data, noteToContextNote);
	appendSelectedSessionResult(result, config, data);
	appendSelectedSessionScenes(result, config, data, noteToContextNote);
	appendSelectedSessionNpcs(result, config, data, noteToContextNote);
	appendSelectedSessionLocations(result, config, data, noteToContextNote);
	return result;
}

function hasSelectedSessionContent(session: AnyRecord): boolean {
	return hasTruthyProperty(session, [
		"notes",
		"result",
		"scenes",
		"npcs",
		"locations",
	]);
}

function buildSelectedSessions(
	sessions: unknown,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): AnyRecord[] {
	return asArray(sessions)
		.map((session) => projectSelectedSession(session, noteToContextNote))
		.filter(hasSelectedSessionContent);
}

function getCurrentSessionData(
	session: AnyRecord,
	contextData: unknown,
): AnyRecord {
	const currentData = readNestedProperty(contextData, ["currentSession", "data"]);
	if (currentData && typeof currentData === "object") {
		return currentData as AnyRecord;
	}
	return valueOr(session.data, {}) as AnyRecord;
}

function projectCurrentScene(
	scene: unknown,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): AnyRecord {
	const value = valueOr(scene, {}) as AnyRecord;
	return {
		id: value.id,
		texts: value.texts,
		encounterId: valueOr(value.encounterId, ""),
		notes: projectNotes(value.notes, noteToContextNote),
		npcs: valueOr(value.npcs, []),
	};
}

function projectCurrentEncounter(
	encounter: unknown,
	creatureEditingEnabled = false,
): AnyRecord {
	const value = valueOr(encounter, {}) as AnyRecord;
	return {
		id: value.id,
		name: value.name,
		monsters: creatureEditingEnabled
			? projectEditableEncounterMonsters(value.monsters)
			: projectEncounterMonsters(value.monsters),
	};
}

function appendCurrentSessionScenes(
	result: AnyRecord,
	data: AnyRecord,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): void {
	if (!Array.isArray(data.scenes) || data.scenes.length === 0) return;
	result.scenes = data.scenes.map((scene) =>
		projectCurrentScene(scene, noteToContextNote),
	);
}

function appendCurrentSessionEncounters(
	result: AnyRecord,
	data: AnyRecord,
): void {
	if (!Array.isArray(data.encounters) || data.encounters.length === 0) return;
	result.encounters = data.encounters.map((encounter) =>
		projectCurrentEncounter(encounter),
	);
}

function appendCurrentSessionNpcs(
	result: AnyRecord,
	data: AnyRecord,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): void {
	if (!Array.isArray(data.npcs) || data.npcs.length === 0) return;
	result.npcs = projectEntityList(
		data.npcs,
		npcToPromptContext,
		noteToContextNote,
		hasCampaignEntityContent,
	);
}

function appendCurrentSessionLocations(
	result: AnyRecord,
	data: AnyRecord,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): void {
	if (!Array.isArray(data.locations) || data.locations.length === 0) return;
	result.locations = projectEntityList(
		data.locations,
		locationToPromptContext,
		noteToContextNote,
		hasLocationContent,
	);
}

function buildCurrentSession(
	session: AnyRecord,
	contextData: unknown,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): AnyRecord {
	const data = getCurrentSessionData(session, contextData);
	const currentSession = valueOr(
		readProperty(contextData, "currentSession"),
		{},
	) as AnyRecord;
	const result: AnyRecord = {
		id: session.id,
		slug: currentSession.slug,
		fileName: currentSession.fileName,
		name: firstTruthy([currentSession.name, session.name]),
	};
	appendCurrentSessionScenes(result, data, noteToContextNote);
	appendCurrentSessionEncounters(result, data);
	appendCurrentSessionNpcs(result, data, noteToContextNote);
	appendCurrentSessionLocations(result, data, noteToContextNote);
	return result;
}

function buildCampaignContext(
	campaign: AnyRecord,
	campaignData: unknown,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): AnyRecord {
	const data = valueOr(campaignData, {}) as AnyRecord;
	return {
		name: campaign.name,
		description: campaign.description,
		notes: projectOptionalNotes(data.notes, noteToContextNote),
		characters: projectOptionalEntityList(
			data.characters,
			characterToPromptContext,
			noteToContextNote,
			hasCampaignEntityContent,
		),
		npcs: projectOptionalEntityList(
			data.npcs,
			npcToPromptContext,
			noteToContextNote,
			hasCampaignEntityContent,
		),
		locations: projectOptionalEntityList(
			data.locations,
			locationToPromptContext,
			noteToContextNote,
			hasLocationContent,
		),
	};
}

function appendCampaignContext(
	result: AnyRecord,
	campaign: AnyRecord | null | undefined,
	contextData: unknown,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): void {
	if (!campaign) return;
	result.campaign = buildCampaignContext(
		campaign,
		readProperty(contextData, "campaign"),
		noteToContextNote,
	);
}

function appendCustomBestiaryContext(
	result: AnyRecord,
	contextData: unknown,
): void {
	const customBestiary = readProperty(contextData, "customBestiary");
	if (customBestiary) {
		result.customBestiary = customBestiary;
	}
}

function appendCurrentSessionContext(
	result: AnyRecord,
	session: AnyRecord | null | undefined,
	contextData: unknown,
	entityTargetScope: unknown,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): void {
	if (!session || entityTargetScope === "campaign") return;
	result.currentSession = buildCurrentSession(
		session,
		contextData,
		noteToContextNote,
	);
}

function appendSelectedSessionsContext(
	result: AnyRecord,
	contextData: unknown,
	noteToContextNote: (note: unknown) => AnyRecord | null,
): void {
	const selectedSessions = buildSelectedSessions(
		readProperty(contextData, "sessions"),
		noteToContextNote,
	);
	if (selectedSessions.length > 0) result.selectedSessions = selectedSessions;
}

function appendCurrentEncounterContext(
	result: AnyRecord,
	session: AnyRecord | null | undefined,
	encounterId: unknown,
	creatureEditingEnabled: boolean,
): void {
	if (!encounterId) return;
	if (!session) return;
	const encounter = findEncounter(
		readNestedProperty(session, ["data", "encounters"]),
		encounterId,
	);
	if (encounter) {
		result.currentEncounter = projectCurrentEncounter(
			encounter,
			creatureEditingEnabled,
		);
	}
}

function createNoteProjector(simplifiedNotesEnabled: boolean) {
	return (note: unknown) =>
		noteToPromptContext(note, { includeTitle: !simplifiedNotesEnabled });
}

export function buildPromptContext({
	campaign,
	session,
	contextData,
	entityTargetScope,
	encounterId,
	simplifiedNotesEnabled = false,
	encounterCreatureEditingEnabled = false,
}: {
	campaign?: AnyRecord | null;
	session?: AnyRecord | null;
	contextData?: unknown;
	entityTargetScope?: unknown;
	encounterId?: unknown;
	simplifiedNotesEnabled?: boolean;
	encounterCreatureEditingEnabled?: boolean;
}): AnyRecord {
	const noteToContextNote = createNoteProjector(simplifiedNotesEnabled);
	const result: AnyRecord = {};
	appendCampaignContext(result, campaign, contextData, noteToContextNote);
	appendCustomBestiaryContext(result, contextData);
	appendCurrentSessionContext(
		result,
		session,
		contextData,
		entityTargetScope,
		noteToContextNote,
	);
	appendSelectedSessionsContext(result, contextData, noteToContextNote);
	appendCurrentEncounterContext(
		result,
		session,
		encounterId,
		encounterCreatureEditingEnabled,
	);
	return result;
}

import type { AiOperation } from "./aiPayloadContracts.ts";
import {
	defineChatStatBlock,
	projectChatStatBlock,
	type ChatStatBlockInput,
} from "./chatStatBlockContract.ts";
import {
	validateCreatureText,
	validateNonCreatureText,
} from "./creatureTextTags.ts";
import {
	MAX_BOARD_COLS,
	MAX_BOARD_ROWS,
	RESOURCE_RESETS,
	TILE_KINDS,
} from "../../../../shared/encounterBoard.ts";

export type ChatWorkspaceSection =
	| "campaign" | "session" | "currentScene" | "currentEncounter"
	| "mentionedEntities" | "characters" | "npcs" | "locations" | "bestiary"
	| "randomTables" | "encounterTemplates";

export type ChatToolSchema =
	| { readonly type: "STRING"; readonly enum?: readonly string[]; readonly description?: string }
	| { readonly type: "NUMBER" | "BOOLEAN"; readonly description?: string }
	| { readonly type: "ARRAY"; readonly items: ChatToolSchema; readonly description?: string }
	| {
		readonly type: "OBJECT";
		readonly properties: Readonly<Record<string, ChatToolSchema>>;
		readonly required?: readonly string[];
		readonly description?: string;
	};

export interface ChatToolDeclaration {
	readonly name: string;
	readonly description: string;
	readonly parameters: ChatToolSchema;
}

export interface ChatToolCall {
	name: string;
	args: unknown;
}

export type ChatToolResolution =
	| { operation: AiOperation }
	| { section: ChatWorkspaceSection }
	| { searchNotes: { query: string; scope: "campaign" | "session" | "scene" } }
	| { sessionFileName: string };

interface ChatToolContractEntry {
	name: string;
	description: string;
	parameters: ChatToolSchema;
	operation?: (args: Record<string, unknown>) => AiOperation;
}

const stringSchema: ChatToolSchema = { type: "STRING" };
const numberSchema: ChatToolSchema = { type: "NUMBER" };
const booleanSchema: ChatToolSchema = { type: "BOOLEAN" };
const choice = (...values: string[]): ChatToolSchema => ({ type: "STRING", enum: values });
const array = (items: ChatToolSchema): ChatToolSchema => ({ type: "ARRAY", items });
const object = (
	properties: Record<string, ChatToolSchema>,
	required: string[] = [],
): ChatToolSchema => ({
	type: "OBJECT",
	properties,
	...(required.length ? { required } : {}),
});

const scopeSchema = choice("campaign", "session");
const sessionScopeSchema = choice("session");
const targetSchema = { id: stringSchema, targetClientId: stringSchema };
const noteSchema = object({ title: stringSchema, text: stringSchema });
const sessionFields = { name: stringSchema, result_text: stringSchema };
const personFields: Record<string, ChatToolSchema> = {
	firstName: stringSchema,
	lastName: stringSchema,
	name: stringSchema,
	race: stringSchema,
	class: stringSchema,
	level: {
		type: "NUMBER",
		description: "Optional integer from 1 to 20. Omit when unknown.",
	},
	description: stringSchema,
	motivation: stringSchema,
	trait: stringSchema,
	notes: array(noteSchema),
};
const locationFields: Record<string, ChatToolSchema> = {
	name: stringSchema,
	description: stringSchema,
	notes: array(noteSchema),
};
const sceneFields: Record<string, ChatToolSchema> = {
	texts: object({
		summary: stringSchema,
		goal: stringSchema,
		stakes: stringSchema,
		location: stringSchema,
	}),
	notes: array(noteSchema),
	npcs: array(object({ name: stringSchema, description: stringSchema }, ["name"])),
	encounterId: stringSchema,
	encounterClientId: stringSchema,
};
const participantSchema = object({
	monsterName: {
		type: "STRING",
		description: "Exact official English or custom Bestiary monster name. Required when omitting instanceId and bestiaryId (adding, replacing, or refreshing a creature).",
	},
	bestiaryId: {
		type: "STRING",
		description: "Optional exact ID of an existing CUSTOM Bestiary monster from customBestiary.monsterRefs. Use with source \"CUSTOM\" when omitting instanceId.",
	},
	name: {
		type: "STRING",
		description: "Optional display label in the encounter (e.g. 'Skeleton 1'). Never put a display-only alias in monsterName.",
	},
	instanceId: {
		type: "STRING",
		description: "Exact existing participant instanceId to keep unchanged. Omit when adding, replacing, or refreshing a creature from the Bestiary.",
	},
	source: {
		type: "STRING",
		description: "Exact Bestiary source code (e.g. XMM, MM, CUSTOM). Required whenever a monster name exists in multiple Bestiary sources.",
	},
	npcId: stringSchema,
	npcClientId: stringSchema,
	count: {
		type: "NUMBER",
		description: "Optional copy count (1-30) when adding multiple identical creatures without instanceId. Identical copies are automatically numbered #1, #2, ...",
	},
});

const statBlock = defineChatStatBlock({
	string: stringSchema,
	number: numberSchema,
	boolean: booleanSchema,
	choice,
	array,
	object,
});

const contracts = new Map<string, ChatToolContractEntry>();

function add(
	name: string,
	description: string,
	parameters: ChatToolSchema,
	operation?: (args: Record<string, unknown>) => AiOperation,
): void {
	contracts.set(name, { name, description, parameters, operation });
}

function mutation(
	op: string,
	entity: string,
	description: string,
	parameters: ChatToolSchema,
	toOperation: (args: Record<string, unknown>) => Record<string, unknown>,
): void {
	add(`${op}_${entity.replaceAll("-", "_")}`, description, parameters, (args) => ({
		op,
		entity,
		...toOperation(args),
	}) as AiOperation);
}

function identity(args: Record<string, unknown>): Record<string, unknown> {
	const { id, targetClientId, scope: entityScope } = args;
	if (id !== undefined && targetClientId !== undefined) {
		throw new Error("Supply only one of id and targetClientId.");
	}
	return {
		...(args.sessionClientId !== undefined ? { sessionClientId: args.sessionClientId } : {}),
		...(id !== undefined ? { id } : {}),
		...(targetClientId !== undefined ? { targetClientId } : {}),
		...(entityScope !== undefined ? { scope: entityScope } : {}),
	};
}

function requireTarget(args: Record<string, unknown>): Record<string, unknown> {
	if (args.id === undefined && args.targetClientId === undefined) {
		throw new Error("Supply id or targetClientId.");
	}
	return identity(args);
}

function nonempty<T extends Record<string, unknown>>(value: T, field: string): T {
	if (!Object.keys(value).length) throw new Error(`${field} must include a field.`);
	return value;
}

interface DefineResourceOptions {
	create?: boolean;
	update?: boolean;
	remove?: boolean;
	implicit?: boolean;
	createFields?: Record<string, ChatToolSchema>;
}

function defineResource(
	entity: string,
	fields: Record<string, ChatToolSchema>,
	entityScope: ChatToolSchema | null,
	{
		create = true,
		update = true,
		remove = true,
		implicit = false,
		createFields = fields,
	}: DefineResourceOptions = {},
): void {
	const scopeArgs: Record<string, ChatToolSchema> = entityScope ? { scope: entityScope } : {};
	const scopeRequired = entityScope === scopeSchema ? ["scope"] : [];
	const targetArgs: Record<string, ChatToolSchema> = implicit
		? (entity === "session" ? { sessionClientId: stringSchema } : {})
		: targetSchema;
	const fixedScope =
		entityScope && "enum" in entityScope && entityScope.enum?.length === 1
			? { scope: entityScope.enum[0] }
			: {};
	if (create) {
		const sessionArgs: Record<string, ChatToolSchema> =
			entityScope === sessionScopeSchema || entityScope === scopeSchema
				? { sessionClientId: stringSchema }
				: {};
		mutation(
			"create",
			entity,
			`Create a ${entity}. Set clientId to refer to it in the same plan.`,
			object(
				{ ...scopeArgs, ...sessionArgs, clientId: stringSchema, data: object(createFields) },
				[...scopeRequired, "data"],
			),
			({ clientId, sessionClientId, data, ...args }) => ({
				...fixedScope,
				...identity(args),
				...(clientId !== undefined ? { clientId } : {}),
				...(sessionClientId !== undefined ? { sessionClientId } : {}),
				data: nonempty(data as Record<string, unknown>, "data"),
			}),
		);
	}
	if (update) {
		mutation(
			"update",
			entity,
			`Update only the supplied fields of the ${entity}.`,
			object({ ...scopeArgs, ...targetArgs, patch: object(fields) }, [...scopeRequired, "patch"]),
			({ patch, ...args }) => ({
				...fixedScope,
				...(implicit ? identity(args) : requireTarget(args)),
				patch: nonempty(patch as Record<string, unknown>, "patch"),
			}),
		);
	}
	if (remove) {
		mutation(
			"delete",
			entity,
			`Delete the specified ${entity}.`,
			object({ ...scopeArgs, ...targetSchema }, scopeRequired),
			(args) => ({ ...fixedScope, ...requireTarget(args) }),
		);
	}
}

add(
	"read_workspace",
	"Read the selected workspace context for the current campaign or Bestiary.",
	object(
		{
			section: choice(
				"campaign",
				"session",
				"currentScene",
				"currentEncounter",
				"mentionedEntities",
				"characters",
				"npcs",
				"locations",
				"bestiary",
				"randomTables",
				"encounterTemplates",
			),
		},
		["section"],
	),
);
add(
	"search_notes",
	"Find visible campaign, session, or scene notes by title or text.",
	object({ query: stringSchema, scope: choice("campaign", "session", "scene") }, ["query", "scope"]),
);
add(
	"select_plan_session",
	"Select the existing session targeted by subsequent commands using an exact fileName from WORKSPACE CONTEXT.",
	object({ fileName: stringSchema }, ["fileName"]),
);
defineResource("campaign", { description: stringSchema }, null, {
	create: false,
	remove: false,
	implicit: true,
});
defineResource("session", { ...sessionFields, notes: array(noteSchema) }, null, {
	update: false,
	remove: false,
});
defineResource("session", sessionFields, null, {
	create: false,
	remove: false,
	implicit: true,
});
defineResource("scene", sceneFields, sessionScopeSchema, {
	createFields: { name: stringSchema, ...sceneFields },
});
const encounterBoardSettingsSchema = object({
	cols: { type: "NUMBER", description: `Grid columns (integer 1-${MAX_BOARD_COLS}).` },
	rows: { type: "NUMBER", description: `Grid rows (integer 1-${MAX_BOARD_ROWS}).` },
	groupInitiative: { type: "BOOLEAN", description: "Enable/disable group initiative phases." },
	dc: { type: "NUMBER", description: "Manual initiative DC (integer >= 1)." },
	useAverageDc: { type: "BOOLEAN", description: "Reset initiative DC back to automatic party average." },
	round: { type: "NUMBER", description: "Current combat round (integer >= 1)." },
	activePhaseId: { type: "STRING", description: "Active phase ID (e.g. 'p1', 'dm', 'p2', or custom phase ID)." },
	locked: { type: "BOOLEAN", description: "Lock/unlock tile dragging and resizing." },
	viewMode: choice("grid", "single"),
	sidebar: { type: "BOOLEAN", description: "Show/hide participants sidebar in single view mode." },
});

const encounterPhaseFieldsSchema: Record<string, ChatToolSchema> = {
	phaseId: { type: "STRING", description: "Phase ID. Required for update/delete; optional custom ID when adding (never use p1, dm, or p2 for add/delete/update)." },
	name: { type: "STRING", description: "Phase display name (required for add)." },
	description: { type: "STRING", description: "Optional phase description / effect text (no monster-only 5eTools tags)." },
	start: { type: "NUMBER", description: "First round the phase triggers (integer >= 1, default 1)." },
	every: { type: "NUMBER", description: "Repeat interval in rounds (0 = once, 1 = every round)." },
	position: { type: "NUMBER", description: "1-based order position in phase list." },
	disabled: { type: "BOOLEAN", description: "Temporarily disable the phase without deleting it." },
};

const encounterTileFieldsSchema: Record<string, ChatToolSchema> = {
	tileId: { type: "STRING", description: "Tile ID. Required for update/remove; optional custom ID when adding." },
	kind: {
		...choice(...TILE_KINDS),
		description: "Tile kind. Prefer keeping/placing 'tracker' (participants) in the first column (x: 0, y: 0, w: 1, h: rows).",
	},
	x: { type: "NUMBER", description: `0-based grid column (integer 0-${MAX_BOARD_COLS - 1}). Omit for auto-placement.` },
	y: { type: "NUMBER", description: `0-based grid row (integer 0-${MAX_BOARD_ROWS - 1}). Omit for auto-placement.` },
	w: { type: "NUMBER", description: `Tile width in columns (integer 1-${MAX_BOARD_COLS}, default 1).` },
	h: { type: "NUMBER", description: `Tile height in rows (integer 1-${MAX_BOARD_ROWS}, default rows for 'tracker', else 1).` },
	title: { type: "STRING", description: "Optional title for a 'notes' tile." },
	text: { type: "STRING", description: "Markdown text for a 'notes' tile (required when adding a note tile)." },
	monsterName: { type: "STRING", description: "Exact Bestiary monster name for 'bestiary' or 'live' tile." },
	source: { type: "STRING", description: "Optional Bestiary or spell source code (e.g. XMM, MM, CUSTOM, XPHB, PHB)." },
	bestiaryId: { type: "STRING", description: "Optional CUSTOM Bestiary ID for a 'bestiary' tile (use with source CUSTOM)." },
	referenceName: { type: "STRING", description: "Exact name for 'spells', 'conditions', 'diseases', 'skills', 'senses', or 'variantrules' tile." },
	entityId: { type: "STRING", description: "Existing entity ID for 'npc', 'characters', or 'locations' tile." },
	entityClientId: { type: "STRING", description: "clientId of an entity created earlier in the same plan for 'npc', 'characters', or 'locations' tile." },
	entityName: { type: "STRING", description: "Exact entity name for 'npc', 'characters', or 'locations' tile." },
	entityScope: scopeSchema,
	participantId: { type: "STRING", description: "Participant instanceId for restoring a closed 'live' tile." },
	imageUrl: { type: "STRING", description: "Image URL (e.g. /api/...) for an 'image' tile." },
};

const encounterTrackerFieldsSchema: Record<string, ChatToolSchema> = {
	participantId: { type: "STRING", description: "Exact participant instanceId (preferred)." },
	participantName: { type: "STRING", description: "Participant display name when instanceId is unavailable." },
	trackerName: { type: "STRING", description: "Resource tracker name (e.g. 'Legendary Actions', 'Phase Shield')." },
	newName: { type: "STRING", description: "Optional new name when updating a tracker." },
	max: { type: "NUMBER", description: "Maximum charges (integer >= 1; required for add)." },
	left: { type: "NUMBER", description: "Remaining charges (integer >= 0, clamped to max)." },
	delta: { type: "NUMBER", description: "Signed integer delta for adjust action (e.g. -1 or +2)." },
	reset: choice(...RESOURCE_RESETS),
	phaseId: { type: "STRING", description: "Phase ID when reset is 'Phase'." },
	threshold: { type: "NUMBER", description: "d6 recharge threshold (integer 1-6) when reset is 'Recharge'." },
};

const encounterBoardInitSchema = object({
	cols: { type: "NUMBER", description: `Grid columns (integer 1-${MAX_BOARD_COLS}).` },
	rows: { type: "NUMBER", description: `Grid rows (integer 1-${MAX_BOARD_ROWS}).` },
	groupInitiative: booleanSchema,
	dc: numberSchema,
	phases: array(object(encounterPhaseFieldsSchema, ["name"])),
	tiles: array(object(encounterTileFieldsSchema, ["kind"])),
	trackers: array(object(encounterTrackerFieldsSchema, ["trackerName", "max"])),
});

const encounterFields: Record<string, ChatToolSchema> = {
	name: stringSchema,
	monsters: array(participantSchema),
};
defineResource("encounter", encounterFields, sessionScopeSchema, {
	createFields: {
		...encounterFields,
		sceneId: stringSchema,
		sceneClientId: stringSchema,
		board: encounterBoardInitSchema,
	},
});
defineResource("npc", personFields, scopeSchema);
defineResource("character", personFields, choice("campaign"));
defineResource("location", locationFields, scopeSchema);

for (const entity of ["campaign", "session", "scene", "character", "npc", "location"]) {
	const implicit = entity === "campaign" || entity === "session";
	const scoped = entity === "npc" || entity === "location";
	const owner: Record<string, ChatToolSchema> = {
		...(implicit ? {} : targetSchema),
		...(entity === "session" ? { sessionClientId: stringSchema } : {}),
		...(scoped ? { scope: scopeSchema } : {}),
	};
	const required = scoped ? ["scope"] : [];
	const toOwner = implicit ? identity : requireTarget;
	mutation(
		"appendNote",
		entity,
		`Add a note to the ${entity}.`,
		object({ ...owner, note: noteSchema }, [...required, "note"]),
		({ note: value, ...args }) => ({
			...toOwner(args),
			note: nonempty(value as Record<string, unknown>, "note"),
		}),
	);
	mutation(
		"updateNote",
		entity,
		`Update a note title or text on the ${entity}.`,
		object({ ...owner, noteId: stringSchema, patch: noteSchema }, [...required, "noteId", "patch"]),
		({ noteId, patch, ...args }) => ({
			...toOwner(args),
			noteId,
			patch: nonempty(patch as Record<string, unknown>, "patch"),
		}),
	);
	mutation(
		"deleteNote",
		entity,
		`Delete a note from the ${entity}.`,
		object({ ...owner, noteId: stringSchema }, [...required, "noteId"]),
		({ noteId, ...args }) => ({ ...toOwner(args), noteId }),
	);
}

for (const entity of ["npc", "location"]) {
	mutation(
		"moveScope",
		entity,
		`Move the ${entity} between the campaign and the active session.`,
		object(
			{ id: stringSchema, from: scopeSchema, to: scopeSchema, sessionClientId: stringSchema },
			["id", "from", "to"],
		),
		({ id, from, to, sessionClientId }) => {
			if (from === to) throw new Error("Source and destination must differ.");
			return { id, from, to, ...(sessionClientId ? { sessionClientId } : {}) };
		},
	);
}

mutation(
	"create",
	"monster",
	"Create a custom monster with a structured D&D stat block. Follow the creature text tag rules.",
	object({ stats: object(statBlock, ["name"]) }, ["stats"]),
	({ stats }) => {
		const data = projectChatStatBlock(stats as ChatStatBlockInput);
		if (typeof data.name !== "string" || !data.name.trim()) {
			throw new Error("A monster name is required.");
		}
		return { data: { ...data, source: "CUSTOM" } };
	},
);
mutation(
	"update",
	"monster",
	"Update a custom monster by ID with the changed stat block fields.",
	object({ id: stringSchema, stats: object(statBlock) }, ["id", "stats"]),
	({ id, stats }) => ({
		id,
		patch: nonempty(
			projectChatStatBlock(nonempty(stats as Record<string, unknown>, "stats") as ChatStatBlockInput),
			"stats",
		),
	}),
);
mutation(
	"delete",
	"monster",
	"Delete a custom monster by ID.",
	object({ id: stringSchema }, ["id"]),
	({ id }) => ({ id }),
);

const randomTableItemUpdateSchema = object(
	{
		index: {
			type: "NUMBER",
			description: "1-based entry index to replace.",
		},
		text: {
			type: "STRING",
			description: "New text for the entry (without leading numbering).",
		},
	},
	["index", "text"],
);

mutation(
	"create",
	"random-table",
	"Create a new global random table (e.g. d100 encounters, rumors, questions). Omit leading numbers like '1. ' from items[]. Set clientId to refer to it later in the same plan.",
	object(
		{
			clientId: stringSchema,
			data: object(
				{
					name: {
						type: "STRING",
						description: "Tab display name for the random table.",
					},
					items: {
						type: "ARRAY",
						items: stringSchema,
						description: "Ordered list of entries (1..N) without leading numbers.",
					},
				},
				["name", "items"],
			),
		},
		["data"],
	),
	({ clientId, data }) => ({
		...(clientId !== undefined ? { clientId } : {}),
		data: nonempty(data as Record<string, unknown>, "data"),
	}),
);

mutation(
	"update",
	"random-table",
	"Update an existing global random table by id or targetClientId. Use appendItems, updateItems, or removeIndices for targeted edits, or items to replace the whole list.",
	object(
		{
			...targetSchema,
			patch: object({
				name: stringSchema,
				items: {
					type: "ARRAY",
					items: stringSchema,
					description: "Full replacement list of entries without leading numbers.",
				},
				appendItems: {
					type: "ARRAY",
					items: stringSchema,
					description: "Entries to append to the end of the table.",
				},
				updateItems: {
					type: "ARRAY",
					items: randomTableItemUpdateSchema,
					description: "Replace specific 1-based entries by index.",
				},
				removeIndices: {
					type: "ARRAY",
					items: numberSchema,
					description: "1-based entry indices to remove.",
				},
			}),
		},
		["patch"],
	),
	({ patch, ...args }) => ({
		...requireTarget(args),
		patch: nonempty(patch as Record<string, unknown>, "patch"),
	}),
);

mutation(
	"delete",
	"random-table",
	"Delete a custom global random table (or reset a customized built-in table to defaults) by id or targetClientId.",
	object({ ...targetSchema }),
	(args) => requireTarget(args),
);

const encounterTemplateFieldsSchema = {
	description: {
		type: "STRING",
		description: "Optional short description, terrain, tactics, or CR summary.",
	},
	tags: {
		type: "ARRAY",
		items: stringSchema,
		description: "Optional tags for categorizing the catalog encounter (e.g. ['ambush', 'forest', 'CR 3']).",
	},
	monsters: array(participantSchema),
	board: encounterBoardInitSchema,
} as const;

mutation(
	"create",
	"encounter-template",
	"Create a reusable global Encounter Catalog template (for the DM Screen) with monsters and an optional DM board. Campaign-agnostic: never add player characters. Set clientId to refer to it later in the same plan.",
	object(
		{
			clientId: stringSchema,
			data: object(
				{
					name: {
						type: "STRING",
						description: "Encounter template title.",
					},
					...encounterTemplateFieldsSchema,
				},
				["name"],
			),
		},
		["data"],
	),
	({ clientId, data }) => ({
		...(clientId !== undefined ? { clientId } : {}),
		data: nonempty(data as Record<string, unknown>, "data"),
	}),
);

mutation(
	"update",
	"encounter-template",
	"Update an existing global Encounter Catalog template by id or targetClientId.",
	object(
		{
			...targetSchema,
			patch: object({
				name: stringSchema,
				...encounterTemplateFieldsSchema,
			}),
		},
		["patch"],
	),
	({ patch, ...args }) => ({
		...requireTarget(args),
		patch: nonempty(patch as Record<string, unknown>, "patch"),
	}),
);

mutation(
	"delete",
	"encounter-template",
	"Delete a global Encounter Catalog template by id or targetClientId.",
	object({ ...targetSchema }),
	(args) => requireTarget(args),
);

mutation(
	"update",
	"encounter-creature",
	"Update an encounter creature by its instance ID with the changed stat block fields.",
	object({ id: stringSchema, encounterId: stringSchema, stats: object(statBlock) }, ["id", "stats"]),
	({ id, encounterId, stats }) => ({
		id,
		...(encounterId !== undefined ? { encounterId } : {}),
		patch: nonempty(
			projectChatStatBlock(nonempty(stats as Record<string, unknown>, "stats") as ChatStatBlockInput),
			"stats",
		),
	}),
);

const encounterTargetRefSchema = {
	encounterId: { type: "STRING", description: "Exact existing encounter ID. Omit only when targeting currentEncounter." },
	encounterClientId: { type: "STRING", description: "clientId of an encounter created earlier in the same plan." },
	sessionClientId: stringSchema,
} as const;

function buildEncounterSubTarget(args: Record<string, unknown>): Record<string, unknown> {
	if (args.encounterId !== undefined && args.encounterClientId !== undefined) {
		throw new Error("Supply only one of encounterId and encounterClientId.");
	}
	return {
		...(args.encounterId !== undefined ? { encounterId: args.encounterId, id: args.encounterId } : {}),
		...(args.encounterClientId !== undefined ? { encounterClientId: args.encounterClientId } : {}),
		...(args.sessionClientId !== undefined ? { sessionClientId: args.sessionClientId } : {}),
	};
}

add(
	"configure_encounter_board",
	`Configure encounter DM board settings: grid cols (1-${MAX_BOARD_COLS}), rows (1-${MAX_BOARD_ROWS}), group initiative, DC, round, active phase, lock state, view mode, or sidebar.`,
	object(
		{
			...encounterTargetRefSchema,
			settings: encounterBoardSettingsSchema,
		},
		["settings"],
	),
	({ settings, ...args }) => ({
		op: "update",
		entity: "encounter-board",
		...buildEncounterSubTarget(args),
		patch: nonempty(settings as Record<string, unknown>, "settings"),
	}),
);

add(
	"manage_encounter_phase",
	"Add, update, or delete a custom combat phase on the encounter DM board. System phases ('p1', 'dm', 'p2') cannot be modified or deleted.",
	object(
		{
			...encounterTargetRefSchema,
			action: choice("add", "update", "delete"),
			...encounterPhaseFieldsSchema,
		},
		["action"],
	),
	({ action, phaseId, name, description, start, every, position, disabled, ...args }) => ({
		op: "update",
		entity: "encounter-phase",
		...buildEncounterSubTarget(args),
		patch: {
			action,
			...(phaseId !== undefined ? { phaseId } : {}),
			...(name !== undefined ? { name } : {}),
			...(description !== undefined ? { description } : {}),
			...(start !== undefined ? { start } : {}),
			...(every !== undefined ? { every } : {}),
			...(position !== undefined ? { position } : {}),
			...(disabled !== undefined ? { disabled } : {}),
		},
	}),
);

add(
	"manage_encounter_tile",
	"Add, update/move/resize, or remove a tile on the encounter DM board. Prefer keeping or placing the 'tracker' (participants) tile in the first column (x: 0, y: 0, w: 1, h: rows) unless the user asks otherwise. Reference tiles (bestiary, spells, conditions, diseases, skills, senses, variantrules, npc, characters, locations) are hydrated server-side from exact references.",
	object(
		{
			...encounterTargetRefSchema,
			action: choice("add", "update", "remove"),
			...encounterTileFieldsSchema,
		},
		["action"],
	),
	({ action, ...rest }) => {
		const { encounterId, encounterClientId, sessionClientId, ...patch } = rest;
		return {
			op: "update",
			entity: "encounter-tile",
			...buildEncounterSubTarget({ encounterId, encounterClientId, sessionClientId }),
			patch: { action, ...patch },
		};
	},
);

add(
	"manage_encounter_tracker",
	"Add, update, adjust (delta or left), or remove a resource tracker on an encounter participant.",
	object(
		{
			...encounterTargetRefSchema,
			action: choice("add", "update", "adjust", "remove"),
			...encounterTrackerFieldsSchema,
		},
		["action", "trackerName"],
	),
	({ action, ...rest }) => {
		const { encounterId, encounterClientId, sessionClientId, ...patch } = rest;
		return {
			op: "update",
			entity: "encounter-tracker",
			...buildEncounterSubTarget({ encounterId, encounterClientId, sessionClientId }),
			patch: { action, ...patch },
		};
	},
);

add(
	"update_encounter_combat_state",
	"Update live combat state: round, active turn/phase, and participant HP (currentHp or hpDelta), initiative, conditions, or AC override. Works for both monsters and player characters without altering stat blocks.",
	object({
		...encounterTargetRefSchema,
		round: { type: "NUMBER", description: "Combat round (integer >= 1)." },
		currentTurnId: { type: "STRING", description: "Exact instanceId of the participant whose turn it is." },
		activePhaseId: { type: "STRING", description: "Phase ID to activate on the DM board." },
		advancePhase: { type: "BOOLEAN", description: "When true with activePhaseId, reset resources tied to that phase/round." },
		participants: array(
			object(
				{
					participantId: { type: "STRING", description: "Exact instanceId of the participant." },
					currentHp: { type: "NUMBER", description: "Absolute current HP (integer >= 0)." },
					hpDelta: { type: "NUMBER", description: "Relative HP change (negative for damage, positive for healing)." },
					initiative: { type: "NUMBER", description: "Set initiative value." },
					clearInitiative: booleanSchema,
					conditions: array(stringSchema),
					addConditions: array(stringSchema),
					removeConditions: array(stringSchema),
					acOverride: { type: "NUMBER", description: "Temporary AC override on the board (integer >= 0)." },
					clearAcOverride: booleanSchema,
				},
				["participantId"],
			),
		),
	}),
	({ encounterId, encounterClientId, sessionClientId, ...patch }) => ({
		op: "update",
		entity: "encounter-combat-state",
		...buildEncounterSubTarget({ encounterId, encounterClientId, sessionClientId }),
		patch: nonempty(patch, "combat state"),
	}),
);

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

const STRING_ARRAY_STAT_KEYS = [
	"alignment",
	"senses",
	"languages",
	"resist",
	"immune",
	"vulnerable",
	"conditionImmune",
] as const;

const OPTIONAL_EMPTY_ID_KEYS = new Set([
	"clientId",
	"sessionClientId",
	"encounterClientId",
	"sceneClientId",
	"npcClientId",
	"npcId",
	"bestiaryId",
	"instanceId",
	"tileId",
	"phaseId",
	"entityId",
	"entityClientId",
	"participantId",
]);

const NUMERIC_ID_PATH_PATTERN =
	/\.(?:id|noteId|sceneId|encounterId|instanceId|npcId|bestiaryId|clientId|targetClientId|sessionClientId|sceneClientId|encounterClientId|npcClientId|tileId|phaseId|participantId|entityId|entityClientId|activePhaseId|currentTurnId)$/;

const SCENE_TEXT_FIELD_KEYS = ["summary", "goal", "stakes", "location"] as const;

function hoistSceneFlatFields(
	source: Record<string, unknown>,
	isUpdate: boolean,
): Record<string, unknown> {
	const next: Record<string, unknown> = { ...source };
	const existingTexts = isObject(next.texts) ? { ...next.texts } : {};
	let textsModified = false;

	for (const key of SCENE_TEXT_FIELD_KEYS) {
		if (!Object.hasOwn(next, key)) continue;
		const val = next[key];
		if (typeof val === "string" && val.trim() && !String(existingTexts[key] ?? "").trim()) {
			existingTexts[key] = val;
			textsModified = true;
		}
		delete next[key];
	}

	if (isUpdate && Object.hasOwn(next, "name")) {
		const sceneName = next.name;
		if (
			typeof sceneName === "string" &&
			sceneName.trim() &&
			!String(existingTexts.summary ?? "").trim()
		) {
			existingTexts.summary = sceneName;
			textsModified = true;
		}
		delete next.name;
	}

	if (textsModified) {
		next.texts = existingTexts;
	}
	return next;
}

function normalizeStatBlockShorthands(
	rawStats: Record<string, unknown>,
): Record<string, unknown> {
	const stats: Record<string, unknown> = { ...rawStats };
	if (typeof stats.cr === "number" && Number.isFinite(stats.cr) && stats.cr >= 0) {
		stats.cr = String(stats.cr);
	}
	if (typeof stats.ac === "number" && Number.isFinite(stats.ac)) {
		stats.ac = [{ ac: stats.ac }];
	} else if (Array.isArray(stats.ac)) {
		stats.ac = stats.ac.map((entry) =>
			typeof entry === "number" && Number.isFinite(entry) ? { ac: entry } : entry,
		);
	}
	if (typeof stats.size === "string" && stats.size.trim()) {
		stats.size = [stats.size.trim()];
	}
	for (const key of STRING_ARRAY_STAT_KEYS) {
		const val = stats[key];
		if (typeof val === "string" && val.trim()) {
			stats[key] = [val.trim()];
		}
	}
	return stats;
}

function shouldOmitEmptyOptionalId(path: string, field: string, item: unknown): boolean {
	if (typeof item !== "string" || item.trim() !== "") return false;
	if (OPTIONAL_EMPTY_ID_KEYS.has(field)) return true;
	if (field === "sceneId" && path === "create_encounter.data") return true;
	if (field === "encounterId" && path === "create_scene.data") return true;
	return false;
}

function normalizeValueBySchema(
	schema: ChatToolSchema,
	value: unknown,
	path: string,
	contractName: string,
): unknown {
	if (schema.type === "OBJECT") {
		if (!isObject(value)) return value;
		let working: Record<string, unknown> = { ...value };
		if (path === "create_scene.data" || path === "update_scene.patch") {
			working = hoistSceneFlatFields(working, path === "update_scene.patch");
		} else if (path === `${contractName}.stats`) {
			working = normalizeStatBlockShorthands(working);
		}
		if (
			(path === "create_npc.data" ||
				path === "update_npc.patch" ||
				path === "create_character.data" ||
				path === "update_character.patch") &&
			Object.hasOwn(working, "level") &&
			(working.level === null ||
				working.level === undefined ||
				(typeof working.level === "string" && working.level.trim() === ""))
		) {
			delete working.level;
		}

		const required = new Set(schema.required || []);
		const out: Record<string, unknown> = {};
		for (const [field, item] of Object.entries(working)) {
			if ((item === null || item === undefined) && !required.has(field)) {
				continue;
			}
			if (!required.has(field) && shouldOmitEmptyOptionalId(path, field, item)) {
				continue;
			}
			const childSchema = Object.hasOwn(schema.properties, field)
				? schema.properties[field]
				: undefined;
			out[field] = childSchema
				? normalizeValueBySchema(childSchema, item, `${path}.${field}`, contractName)
				: item;
		}
		return out;
	}
	if (schema.type === "ARRAY") {
		if (!Array.isArray(value)) return value;
		return value.map((item, index) =>
			normalizeValueBySchema(schema.items, item, `${path}[${index}]`, contractName),
		);
	}
	if (schema.type === "STRING") {
		if (
			typeof value === "number" &&
			Number.isFinite(value) &&
			NUMERIC_ID_PATH_PATTERN.test(path)
		) {
			return String(value);
		}
		return value;
	}
	if (schema.type === "NUMBER") {
		if (typeof value === "string") {
			const trimmed = value.trim();
			if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
				return Number(trimmed);
			}
		}
		return value;
	}
	return value;
}

function validate(schema: ChatToolSchema, value: unknown, path: string): void {
	if (schema.type === "OBJECT") {
		if (!isObject(value)) throw new Error(`${path} must be an object.`);
		for (const field of schema.required || []) {
			if (!Object.hasOwn(value, field)) throw new Error(`${path}.${field} is required.`);
		}
		for (const [field, item] of Object.entries(value)) {
			if (!Object.hasOwn(schema.properties, field)) throw new Error(`${path}.${field} is unsupported.`);
			validate(schema.properties[field], item, `${path}.${field}`);
		}
		return;
	}
	if (schema.type === "ARRAY") {
		if (!Array.isArray(value)) throw new Error(`${path} must be an array.`);
		value.forEach((item, index) => validate(schema.items, item, `${path}[${index}]`));
		return;
	}
	if (
		typeof value !== schema.type.toLowerCase() ||
		(schema.type === "NUMBER" && !Number.isFinite(value)) ||
		("enum" in schema && schema.enum && !schema.enum.includes(value as string))
	) {
		throw new Error(`${path} has an invalid value.`);
	}
	if (
		NUMERIC_ID_PATH_PATTERN.test(path) &&
		path !== "update_scene.patch.encounterId" &&
		typeof value === "string" &&
		!value.trim()
	) {
		throw new Error(`${path} must be a nonempty ID.`);
	}
}

function assertIntRange(value: unknown, path: string, min: number, max = Infinity): void {
	if (value === undefined) return;
	if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
		throw new Error(
			max === Infinity
				? `${path} must be an integer >= ${min}.`
				: `${path} must be an integer from ${min} to ${max}.`,
		);
	}
}

const REFERENCE_TILE_KINDS = new Set([
	"spells",
	"conditions",
	"diseases",
	"skills",
	"senses",
	"variantrules",
]);
const ENTITY_TILE_KINDS = new Set(["npc", "characters", "locations"]);

function validatePhaseObject(obj: Record<string, unknown>, path: string, action: string): void {
	assertIntRange(obj.start, `${path}.start`, 1);
	assertIntRange(obj.every, `${path}.every`, 0);
	assertIntRange(obj.position, `${path}.position`, 1);
	if (action === "add" && (typeof obj.name !== "string" || !obj.name.trim())) {
		throw new Error(`${path}.name is required when adding a phase.`);
	}
	if ((action === "update" || action === "delete") && (typeof obj.phaseId !== "string" || !obj.phaseId.trim())) {
		throw new Error(`${path}.phaseId is required to ${action} a phase.`);
	}
	if (obj.name !== undefined) validateNonCreatureText(obj.name, `${path}.name`);
	if (obj.description !== undefined) validateNonCreatureText(obj.description, `${path}.description`);
}

function validateTileObject(obj: Record<string, unknown>, path: string, action: string): void {
	assertIntRange(obj.x, `${path}.x`, 0, MAX_BOARD_COLS - 1);
	assertIntRange(obj.y, `${path}.y`, 0, MAX_BOARD_ROWS - 1);
	assertIntRange(obj.w, `${path}.w`, 1, MAX_BOARD_COLS);
	assertIntRange(obj.h, `${path}.h`, 1, MAX_BOARD_ROWS);
	if ((action === "update" || action === "remove") && (typeof obj.tileId !== "string" || !obj.tileId.trim())) {
		throw new Error(`${path}.tileId is required to ${action} a tile.`);
	}
	if (action === "add") {
		const kind = typeof obj.kind === "string" ? obj.kind : "";
		if (!kind) throw new Error(`${path}.kind is required when adding a tile.`);
		if (kind === "notes" && (typeof obj.text !== "string" || !obj.text.trim())) {
			throw new Error(`${path}.text is required when adding a 'notes' tile.`);
		}
		if (kind === "bestiary") {
			const hasMonster = typeof obj.monsterName === "string" && obj.monsterName.trim();
			const hasBestiaryId = typeof obj.bestiaryId === "string" && obj.bestiaryId.trim();
			if (!hasMonster && !hasBestiaryId) {
				throw new Error(`${path}.monsterName or bestiaryId is required for a 'bestiary' tile.`);
			}
			if (hasBestiaryId && typeof obj.source === "string" && obj.source.trim().toUpperCase() !== "CUSTOM") {
				throw new Error(`${path}.bestiaryId can only be used with source CUSTOM.`);
			}
		}
		if (REFERENCE_TILE_KINDS.has(kind) && (typeof obj.referenceName !== "string" || !obj.referenceName.trim())) {
			throw new Error(`${path}.referenceName is required for a '${kind}' tile.`);
		}
		if (ENTITY_TILE_KINDS.has(kind)) {
			const hasRef =
				(typeof obj.entityId === "string" && obj.entityId.trim()) ||
				(typeof obj.entityClientId === "string" && obj.entityClientId.trim()) ||
				(typeof obj.entityName === "string" && obj.entityName.trim());
			if (!hasRef) {
				throw new Error(`${path} requires entityId, entityClientId, or entityName for a '${kind}' tile.`);
			}
		}
		if (kind === "image" && (typeof obj.imageUrl !== "string" || !obj.imageUrl.trim())) {
			throw new Error(`${path}.imageUrl is required for an 'image' tile.`);
		}
	}
	if (obj.title !== undefined) validateNonCreatureText(obj.title, `${path}.title`);
	if (obj.text !== undefined) validateNonCreatureText(obj.text, `${path}.text`);
}

function validateTrackerObject(obj: Record<string, unknown>, path: string, action: string): void {
	if (typeof obj.trackerName !== "string" || !obj.trackerName.trim()) {
		throw new Error(`${path}.trackerName is required.`);
	}
	if (obj.trackerName !== undefined) validateNonCreatureText(obj.trackerName, `${path}.trackerName`);
	if (obj.newName !== undefined) validateNonCreatureText(obj.newName, `${path}.newName`);
	assertIntRange(obj.max, `${path}.max`, 1);
	assertIntRange(obj.left, `${path}.left`, 0);
	assertIntRange(obj.threshold, `${path}.threshold`, 1, 6);
	if (obj.delta !== undefined && (typeof obj.delta !== "number" || !Number.isInteger(obj.delta))) {
		throw new Error(`${path}.delta must be an integer.`);
	}
	if (action === "add") {
		if (obj.max === undefined) throw new Error(`${path}.max is required when adding a tracker.`);
		if (obj.reset === "Phase" && (typeof obj.phaseId !== "string" || !obj.phaseId.trim())) {
			throw new Error(`${path}.phaseId is required when reset is 'Phase'.`);
		}
	}
	if (action === "adjust" && obj.left === undefined && obj.delta === undefined) {
		throw new Error(`${path} requires left or delta for adjust action.`);
	}
}

function validateEncounterControlToolArgs(name: string, args: Record<string, unknown>): void {
	if (name === "configure_encounter_board" && isObject(args.settings)) {
		const s = args.settings;
		assertIntRange(s.cols, `${name}.settings.cols`, 1, MAX_BOARD_COLS);
		assertIntRange(s.rows, `${name}.settings.rows`, 1, MAX_BOARD_ROWS);
		assertIntRange(s.dc, `${name}.settings.dc`, 1);
		assertIntRange(s.round, `${name}.settings.round`, 1);
		return;
	}
	if (name === "manage_encounter_phase") {
		validatePhaseObject(args, name, String(args.action || ""));
		return;
	}
	if (name === "manage_encounter_tile") {
		validateTileObject(args, name, String(args.action || ""));
		return;
	}
	if (name === "manage_encounter_tracker") {
		validateTrackerObject(args, name, String(args.action || ""));
		return;
	}
	if (name === "update_encounter_combat_state") {
		assertIntRange(args.round, `${name}.round`, 1);
		if (Array.isArray(args.participants)) {
			args.participants.forEach((raw, idx) => {
				if (!isObject(raw)) return;
				const p = `${name}.participants[${idx}]`;
				assertIntRange(raw.currentHp, `${p}.currentHp`, 0);
				if (raw.hpDelta !== undefined && (typeof raw.hpDelta !== "number" || !Number.isInteger(raw.hpDelta))) {
					throw new Error(`${p}.hpDelta must be an integer.`);
				}
				assertIntRange(raw.acOverride, `${p}.acOverride`, 0);
				if (Array.isArray(raw.conditions)) validateNonCreatureText(raw.conditions, `${p}.conditions`);
				if (Array.isArray(raw.addConditions)) validateNonCreatureText(raw.addConditions, `${p}.addConditions`);
				if (Array.isArray(raw.removeConditions)) validateNonCreatureText(raw.removeConditions, `${p}.removeConditions`);
			});
		}
		return;
	}
	if (
		(name === "create_encounter" && isObject(args.data) && isObject(args.data.board)) ||
		(name === "create_encounter_template" && isObject(args.data) && isObject(args.data.board)) ||
		(name === "update_encounter_template" && isObject(args.patch) && isObject(args.patch.board))
	) {
		const field = name === "update_encounter_template" ? "patch" : "data";
		const container = args[field] as Record<string, unknown>;
		const board = container.board as Record<string, unknown>;
		assertIntRange(board.cols, `${name}.${field}.board.cols`, 1, MAX_BOARD_COLS);
		assertIntRange(board.rows, `${name}.${field}.board.rows`, 1, MAX_BOARD_ROWS);
		assertIntRange(board.dc, `${name}.${field}.board.dc`, 1);
		if (Array.isArray(board.phases)) {
			board.phases.forEach((phase, idx) => {
				if (isObject(phase)) validatePhaseObject(phase, `${name}.${field}.board.phases[${idx}]`, "add");
			});
		}
		if (Array.isArray(board.tiles)) {
			board.tiles.forEach((tile, idx) => {
				if (isObject(tile)) validateTileObject(tile, `${name}.${field}.board.tiles[${idx}]`, "add");
			});
		}
		if (Array.isArray(board.trackers)) {
			board.trackers.forEach((tracker, idx) => {
				if (isObject(tracker)) validateTrackerObject(tracker, `${name}.${field}.board.trackers[${idx}]`, "add");
			});
		}
	}
}

function validateEncounterTemplateToolArgs(name: string, args: Record<string, unknown>): void {
	if (name === "create_encounter_template" && isObject(args.data)) {
		if (typeof args.data.name !== "string" || !args.data.name.trim()) {
			throw new Error(`${name}.data.name must be a non-empty string.`);
		}
	}
	if (name === "update_encounter_template" && isObject(args.patch)) {
		if (args.patch.name !== undefined && (typeof args.patch.name !== "string" || !args.patch.name.trim())) {
			throw new Error(`${name}.patch.name must be a non-empty string.`);
		}
	}
}

function validateRandomTableToolArgs(name: string, args: Record<string, unknown>): void {
	if (name === "create_random_table" && isObject(args.data)) {
		const data = args.data;
		if (typeof data.name !== "string" || !data.name.trim()) {
			throw new Error(`${name}.data.name must be a non-empty string.`);
		}
		if (!Array.isArray(data.items) || data.items.length === 0) {
			throw new Error(`${name}.data.items must contain at least one entry.`);
		}
		const nonEmpty = data.items.filter((item) => typeof item === "string" && item.trim().length > 0);
		if (nonEmpty.length === 0) {
			throw new Error(`${name}.data.items must contain at least one non-empty entry.`);
		}
		return;
	}
	if (name === "update_random_table" && isObject(args.patch)) {
		const patch = args.patch;
		if (patch.name !== undefined && (typeof patch.name !== "string" || !patch.name.trim())) {
			throw new Error(`${name}.patch.name must be a non-empty string.`);
		}
		if (Array.isArray(patch.updateItems)) {
			patch.updateItems.forEach((raw, idx) => {
				if (!isObject(raw)) return;
				assertIntRange(raw.index, `${name}.patch.updateItems[${idx}].index`, 1);
				if (typeof raw.text !== "string" || !raw.text.trim()) {
					throw new Error(`${name}.patch.updateItems[${idx}].text must be a non-empty string.`);
				}
			});
		}
		if (Array.isArray(patch.removeIndices)) {
			patch.removeIndices.forEach((raw, idx) => {
				assertIntRange(raw, `${name}.patch.removeIndices[${idx}]`, 1);
			});
		}
	}
}

function isGlobalOnlyAllowedTool(name: string): boolean {
	return (
		name === "read_workspace" ||
		name.endsWith("_monster") ||
		name.endsWith("_random_table") ||
		name.endsWith("_encounter_template")
	);
}

export function getChatToolDeclarations(bestiaryOnly = false): ChatToolDeclaration[] {
	return Array.from(contracts.values())
		.filter(({ name }) => !bestiaryOnly || isGlobalOnlyAllowedTool(name))
		.map(({ name, description, parameters }) => ({ name, description, parameters }));
}

export function resolveChatToolCall(
	{ name, args }: ChatToolCall,
	bestiaryOnly = false,
): ChatToolResolution {
	const contract = contracts.get(name);
	if (!contract || (bestiaryOnly && !isGlobalOnlyAllowedTool(name))) {
		throw new Error("The tool is unavailable in this workspace.");
	}
	let normalizedArgs = normalizeValueBySchema(contract.parameters, args, name, name);
	if (/^(create|update)_(npc|character)$/.test(name) && isObject(normalizedArgs)) {
		const field = name.startsWith("create") ? "data" : "patch";
		const container = normalizedArgs[field];
		if (isObject(container) && container.level !== undefined) {
			const value = container.level;
			const level =
				typeof value === "string" && /^[0-9]+$/.test(value.trim()) ? Number(value) : value;
			if (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 20) {
				throw new Error(`${name}.${field}.level must be an integer from 1 to 20. Omit if unknown.`);
			}
			normalizedArgs = { ...normalizedArgs, [field]: { ...container, level } };
		}
	}
	validate(contract.parameters, normalizedArgs, name);
	let typedArgs = normalizedArgs as Record<string, unknown>;
	if (
		name === "create_encounter" ||
		name === "update_encounter" ||
		name === "create_encounter_template" ||
		name === "update_encounter_template"
	) {
		const field = name.startsWith("create") ? "data" : "patch";
		const container = typedArgs[field] as Record<string, unknown> | undefined;
		const monsters = container?.monsters;
		if (Array.isArray(monsters)) {
			const expandedMonsters: Record<string, unknown>[] = [];
			monsters.forEach((rawEntry, index) => {
				const entry = rawEntry as Record<string, unknown>;
				const monsterName = typeof entry.monsterName === "string" ? entry.monsterName : undefined;
				const bestiaryId = typeof entry.bestiaryId === "string" ? entry.bestiaryId : undefined;
				const source = typeof entry.source === "string" ? entry.source : undefined;
				if (entry.instanceId === undefined && !monsterName?.trim() && !bestiaryId?.trim()) {
					throw new Error(`${name}.${field}.monsters[${index}].monsterName is required when instanceId is omitted. Use the exact Bestiary name in monsterName and put any display label in name.`);
				}
				if (entry.bestiaryId !== undefined && source && source.trim().toUpperCase() !== "CUSTOM") {
					throw new Error(`${name}.${field}.monsters[${index}].bestiaryId can only be used with source CUSTOM.`);
				}
				const count = entry.count;
				if (count !== undefined) {
					if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 30) {
						throw new Error(`${name}.${field}.monsters[${index}].count must be an integer from 1 to 30.`);
					}
					if (count > 1 && (entry.instanceId !== undefined || entry.npcId !== undefined || entry.npcClientId !== undefined)) {
						throw new Error(`${name}.${field}.monsters[${index}].count > 1 cannot be used with instanceId, npcId, or npcClientId.`);
					}
				}
				const cleanEntry = { ...entry };
				delete cleanEntry.count;
				const repeat = typeof count === "number" ? count : 1;
				for (let copy = 0; copy < repeat; copy += 1) {
					expandedMonsters.push({ ...cleanEntry });
				}
			});
			typedArgs = {
				...typedArgs,
				[field]: { ...container, monsters: expandedMonsters },
			};
		}
	}
	if (typedArgs.stats) {
		validateCreatureText(typedArgs.stats, name + ".stats");
	} else if (contract.operation) {
		if (typedArgs.data !== undefined) validateNonCreatureText(typedArgs.data, name + ".data");
		if (typedArgs.patch !== undefined) validateNonCreatureText(typedArgs.patch, name + ".patch");
		if (typedArgs.note !== undefined) validateNonCreatureText(typedArgs.note, name + ".note");
	}
	validateEncounterControlToolArgs(name, typedArgs);
	validateEncounterTemplateToolArgs(name, typedArgs);
	validateRandomTableToolArgs(name, typedArgs);
	if (name === "search_notes") {
		const query = String(typedArgs.query || "");
		if (!query.trim()) throw new Error("The note query is empty.");
		return {
			searchNotes: {
				query,
				scope: typedArgs.scope as "campaign" | "session" | "scene",
			},
		};
	}
	if (name === "select_plan_session") {
		return { sessionFileName: String(typedArgs.fileName || "") };
	}
	return contract.operation
		? { operation: contract.operation(typedArgs) }
		: { section: typedArgs.section as ChatWorkspaceSection };
}

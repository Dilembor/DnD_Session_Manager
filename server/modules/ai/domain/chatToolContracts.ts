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

export type ChatWorkspaceSection =
	| "campaign" | "session" | "currentScene" | "currentEncounter"
	| "mentionedEntities" | "characters" | "npcs" | "locations" | "bestiary";

export type ChatToolSchema =
	| { readonly type: "STRING"; readonly enum?: readonly string[]; readonly description?: string }
	| { readonly type: "NUMBER" | "BOOLEAN"; readonly description?: string }
	| { readonly type: "ARRAY"; readonly items: ChatToolSchema; readonly description?: string }
	| {
		readonly type: "OBJECT";
		readonly properties: Readonly<Record<string, ChatToolSchema>>;
		readonly required?: readonly string[];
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
const encounterFields: Record<string, ChatToolSchema> = {
	name: stringSchema,
	monsters: array(participantSchema),
};
defineResource("encounter", encounterFields, sessionScopeSchema, {
	createFields: { ...encounterFields, sceneId: stringSchema, sceneClientId: stringSchema },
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
]);

const NUMERIC_ID_PATH_PATTERN =
	/\.(?:id|noteId|sceneId|encounterId|instanceId|npcId|bestiaryId|clientId|targetClientId|sessionClientId|sceneClientId|encounterClientId|npcClientId)$/;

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

export function getChatToolDeclarations(bestiaryOnly = false): ChatToolDeclaration[] {
	return Array.from(contracts.values())
		.filter(({ name }) => !bestiaryOnly || name === "read_workspace" || name.endsWith("_monster"))
		.map(({ name, description, parameters }) => ({ name, description, parameters }));
}

export function resolveChatToolCall(
	{ name, args }: ChatToolCall,
	bestiaryOnly = false,
): ChatToolResolution {
	const contract = contracts.get(name);
	if (!contract || (bestiaryOnly && name !== "read_workspace" && !name.endsWith("_monster"))) {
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
	if (name === "create_encounter" || name === "update_encounter") {
		const field = name === "create_encounter" ? "data" : "patch";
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

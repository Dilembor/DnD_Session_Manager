// Keep the generation examples aligned with parserTags.ts and contentTokens.ts.
const referenceTags = "spell creature condition status disease variantrule skill sense quickref";
const textTags = "action link item book area hazard trap deck optfeature reward feat charoption background race filter note i italic b bold";
const namedTags = new Set((referenceTags + " " + textTags).split(" "));

export const creatureTextInstruction = `Creature stat-block text ONLY (monster actions, traits, bonus actions, reactions, legendary actions, and spellcasting — NEVER use these inline tags in chat replies, action titles/descriptions, campaign/session descriptions, scenes, notes, characters, NPCs, locations, or encounter names): use only the following inline tags. Use one pair of braces per tag, never double or nest braces. Use ordinary localized prose for anything else.
- Saving throw: {@actSave wis} {@dc 13}. Alternatively use {@savingThrow wis} or write the ability in localized prose followed by {@dc 13}. Choose ONE lowercase ability from str, dex, con, int, wis, cha. IMPORTANT: @actSave, @savingThrow, and @dc already expand to the full localized saving-throw phrase and DC (for example, "Wisdom saving throw DC 13" / "Рятівний кидок Мудрості КС 13"), so NEVER write "saving throw" / "рятівний кидок" or "DC" / "КС" immediately before them. Use {@ability dex} when only the ability name is needed in prose. Never use @save or join the ability and DC with a pipe. The JSON save field stores the creature's saving throw bonuses.
- Outcomes: {@actSaveFail}, {@actSaveFail 5}, {@actSaveSuccess}, {@actSaveSuccessOrFail}. These tags already expand to localized result clauses (for example, "On a failure," / "У разі провалу,"), so do not duplicate those words in prose. Ability name: {@ability dex}.
- Attack: {@atk mw} {@hit 5} to hit, reach 5 ft. {@h}10 ({@damage 2d6 + 3}) slashing damage. Use mw, rw, mw,rw, ms, rs or ms,rs for @atk. For {@atkr m} use m, r, m,r, ms, rs or ms,rs. Use {@hitYourSpellAttack} for a variable spell attack bonus.
- Rolls and effects: {@dice 1d6}, {@scaledice 1d6}, {@scaledamage 2d6}, {@recharge 5}, {@chance 50}. Use numeric modifiers and real dice formulas. Avoid separate attack_bonus, damage_dice and damage_bonus fields.
- References: ${referenceTags}. Use canonical English names, e.g. {@condition stunned}, {@skill Perception}, {@sense darkvision}, {@spell Gust of Wind|XPHB}. Omit unknown sources. Use tagged spells in spell lists.
- Text and formatting only: ${textTags}. Prefer plain text unless formatting is needed, e.g. {@b Important}. Keep surrounding prose in the requested language.`;

export const nonCreatureTextInstruction = `NON-MONSTER TEXT TAG RULE (STRICT):
5eTools brace-at inline tags (@spell, @skill, @dc, @actSave, @savingThrow, @ability, @condition, @status, @disease, @damage, @atk, @atkr, @hit, @h, @dice, @sense, @creature, @item, @action, @quickref, @b, @i, etc.) are ONLY rendered inside monster/creature stat-block cards (create_monster, update_monster, update_encounter_creature, or entity "monster" / "encounter-creature").
NEVER output any brace-at inline tags inside chat replies, action titles/subtitles/descriptions, campaign descriptions, session descriptions/results, scenes (summary, goal, stakes, location), notes, characters, NPCs, locations/factions, or encounter names.
For non-monster content, write clean plain localized prose with standard Markdown and [Exact Entity Name] / [Exact Entity Name]{Visible text} links instead (for example: "перевірка Обману (КС 14)", "рятівний кидок Мудрості (КС 13)", "закляття «Мітка мисливця»").`;

const MONSTER_ONLY_TAG_PATTERN = /\{+\s*@[a-z][a-z0-9]*(?:\s+[^{}]*)?\}+/gi;
const STRIP_MONSTER_TAG_PATTERN = /\{+\s*@([a-z][a-z0-9]*)(?:\s+([^{}]*))?\}+/gi;

const ABILITY_LABELS: Readonly<Record<string, { en: string; uk: string }>> = Object.freeze({
	str: { en: "Strength", uk: "Сила" },
	dex: { en: "Dexterity", uk: "Спритність" },
	con: { en: "Constitution", uk: "Статура" },
	int: { en: "Intelligence", uk: "Інтелект" },
	wis: { en: "Wisdom", uk: "Мудрість" },
	cha: { en: "Charisma", uk: "Харизма" },
});

const SAVING_THROW_LABELS: Readonly<Record<string, { en: string; uk: string }>> = Object.freeze({
	str: { en: "Strength saving throw", uk: "Рятівний кидок Сили" },
	dex: { en: "Dexterity saving throw", uk: "Рятівний кидок Спритності" },
	con: { en: "Constitution saving throw", uk: "Рятівний кидок Статури" },
	int: { en: "Intelligence saving throw", uk: "Рятівний кидок Інтелекту" },
	wis: { en: "Wisdom saving throw", uk: "Рятівний кидок Мудрості" },
	cha: { en: "Charisma saving throw", uk: "Рятівний кидок Харизми" },
});

const ATK_LABELS: Readonly<Record<string, { en: string; uk: string }>> = Object.freeze({
	mw: { en: "Melee Weapon Attack:", uk: "Рукопашна атака зброєю:" },
	rw: { en: "Ranged Weapon Attack:", uk: "Далекобійна атака зброєю:" },
	"mw,rw": { en: "Melee or Ranged Weapon Attack:", uk: "Рукопашна або далекобійна атака зброєю:" },
	ms: { en: "Melee Spell Attack:", uk: "Рукопашна атака заклинанням:" },
	rs: { en: "Ranged Spell Attack:", uk: "Далекобійна атака заклинанням:" },
	"ms,rs": { en: "Melee or Ranged Spell Attack:", uk: "Рукопашна або далекобійна атака заклинанням:" },
	m: { en: "Melee Attack:", uk: "Рукопашна атака:" },
	r: { en: "Ranged Attack:", uk: "Далекобійна атака:" },
	"m,r": { en: "Melee or Ranged Attack:", uk: "Рукопашна або далекобійна атака:" },
});

const MONSTER_TAG_ENTITIES = new Set([
	"monster",
	"monsters",
	"encounter-creature",
	"encounter_creature",
]);

const PRESERVED_OPERATION_KEYS = new Set([
	"id",
	"slug",
	"clientId",
	"targetClientId",
	"ownerClientId",
	"sessionClientId",
	"sceneId",
	"sceneClientId",
	"encounterId",
	"encounterClientId",
	"noteId",
	"scope",
	"from",
	"to",
	"monsterName",
	"source",
	"bestiaryId",
	"instanceId",
	"npcId",
	"npcClientId",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function formatSingleMonsterOnlyTag(
	rawTag: unknown,
	rawArgument: unknown,
	isUk: boolean,
): string {
	const tag = String(rawTag || "").toLowerCase();
	const arg = String(rawArgument || "").trim();
	const parts = arg.split("|").map((part) => part.trim());

	switch (tag) {
		case "dc":
			return arg ? `${isUk ? "КС" : "DC"} ${arg}` : "";
		case "dcyourspellsave":
			return arg || (isUk ? "ваш КС рятівного кидка заклинання" : "your spell save DC");
		case "actsave":
		case "savingthrow": {
			const entry = SAVING_THROW_LABELS[arg.toLowerCase()];
			if (entry) return isUk ? entry.uk : entry.en;
			return isUk ? `Рятівний кидок ${arg}` : `${arg} saving throw`;
		}
		case "ability": {
			const entry = ABILITY_LABELS[arg.toLowerCase()];
			return entry ? (isUk ? entry.uk : entry.en) : arg;
		}
		case "actsavefail":
		case "actsavefailby":
			if (/^\d+$/.test(arg)) {
				return isUk
					? `У разі провалу на ${arg} або більше,`
					: `On a failure by ${arg} or more,`;
			}
			return isUk ? "У разі провалу," : "On a failure,";
		case "actsavesuccess":
			return isUk ? "У разі успіху," : "On a success,";
		case "actsavesuccessorfail":
			return isUk ? "У разі успіху або провалу," : "On a success or failure,";
		case "acttrigger":
			return isUk ? "Тригер:" : "Trigger:";
		case "actresponse":
			if (arg.toLowerCase() === "d") {
				return isUk ? "Відповідь — " : "Response—";
			}
			return isUk ? "Відповідь:" : "Response:";
		case "h":
			return isUk ? "Влучання: " : "Hit: ";
		case "hit":
		case "d20":
			if (!arg) return "";
			return arg.startsWith("+") || arg.startsWith("-") ? arg : `+${arg}`;
		case "hityourspellattack":
			return arg || (isUk ? "ваш бонус атаки заклинанням" : "your spell attack bonus");
		case "atk":
		case "atkr": {
			const key = arg.toLowerCase().replace(/\s+/g, "");
			const entry = ATK_LABELS[key];
			const label = entry
				? (isUk ? entry.uk : entry.en)
				: (isUk ? `Атака ${arg}:` : `${arg} Attack:`);
			return tag === "atkr" ? `${label} ` : label;
		}
		case "damage":
		case "scaledamage":
		case "scaledice":
			return parts[2] || parts[1] || parts[0] || "";
		case "dice":
			return parts[1] || parts[0] || "";
		case "recharge": {
			const base = arg || "6";
			const range = base.includes("-") || base === "6" ? base : `${base}-6`;
			return isUk ? `(Перезаряджання ${range})` : `(Recharge ${range})`;
		}
		case "chance":
			return parts[1] || (parts[0] ? `${parts[0]}%` : "");
		case "b":
		case "bold":
			return arg ? `**${arg}**` : "";
		case "i":
		case "italic":
			return arg ? `*${arg}*` : "";
		case "note":
			return arg;
		case "hom":
		case "loader":
			return "";
		case "quickref": {
			const label = parts.slice(1).filter(Boolean).at(-1);
			return label && !/^\d+$/.test(label) ? label : (parts[0] || "");
		}
		case "classfeature":
			return (parts[5] || parts[0] || "").trim();
		case "filter":
		case "adventure":
			return parts[0] || "";
		default:
			return (parts[2] || parts[0] || "").trim();
	}
}

export function stripMonsterOnlyTags<T>(value: T, language = "uk"): T {
	if (typeof value === "string") {
		const isUk = String(language ?? "uk").trim().toLowerCase().startsWith("uk");
		let current: string = value;
		for (let pass = 0; pass < 5; pass += 1) {
			const next = current.replace(
				STRIP_MONSTER_TAG_PATTERN,
				(_full, tag, arg) => formatSingleMonsterOnlyTag(tag, arg, isUk),
			);
			if (next === current) break;
			current = next;
		}
		return current as T;
	}
	if (Array.isArray(value)) {
		return value.map((item) => stripMonsterOnlyTags(item, language)) as T;
	}
	if (isPlainObject(value)) {
		const out: Record<string, unknown> = {};
		for (const [key, entryValue] of Object.entries(value)) {
			out[key] = stripMonsterOnlyTags(entryValue, language);
		}
		return out as T;
	}
	return value;
}

function stripMonsterOnlyTagsFromSection(value: unknown, language: string): unknown {
	if (typeof value === "string") {
		return stripMonsterOnlyTags(value, language);
	}
	if (Array.isArray(value)) {
		return value.map((item) => stripMonsterOnlyTagsFromSection(item, language));
	}
	if (isPlainObject(value)) {
		const out: Record<string, unknown> = {};
		for (const [key, entryValue] of Object.entries(value)) {
			out[key] = PRESERVED_OPERATION_KEYS.has(key)
				? entryValue
				: stripMonsterOnlyTagsFromSection(entryValue, language);
		}
		return out;
	}
	return value;
}

export function stripMonsterOnlyTagsFromOperations<T>(operations: T, language = "uk"): T {
	if (!Array.isArray(operations)) return operations;
	return operations.map((operation) => {
		if (!isPlainObject(operation)) return operation;
		const entity = String(operation.entity || "").trim().toLowerCase();
		if (MONSTER_TAG_ENTITIES.has(entity)) {
			return operation;
		}
		const nextOperation: Record<string, unknown> = { ...operation };
		if (Object.hasOwn(nextOperation, "data")) {
			nextOperation.data = stripMonsterOnlyTagsFromSection(nextOperation.data, language);
		}
		if (Object.hasOwn(nextOperation, "patch")) {
			nextOperation.patch = stripMonsterOnlyTagsFromSection(nextOperation.patch, language);
		}
		if (Object.hasOwn(nextOperation, "note")) {
			nextOperation.note = stripMonsterOnlyTagsFromSection(nextOperation.note, language);
		}
		return nextOperation;
	}) as T;
}

function validTag(tag: string, argument: string): boolean {
	if (namedTags.has(tag)) return Boolean(argument.split("|")[0].trim());
	switch (tag) {
		case "ability": case "actsave": case "savingthrow":
			return /^(str|dex|con|int|wis|cha)$/.test(argument);
		case "atk": return /^(mw|rw|mw,rw|ms|rs|ms,rs)$/.test(argument);
		case "atkr": return /^(m|r|m,r|ms|rs|ms,rs)$/.test(argument);
		case "hit": return /^[+-]?\d+$/.test(argument);
		case "dc": return /^\d+$/.test(argument);
		case "actsavefail": return !argument || /^\d+$/.test(argument);
		case "recharge": return !argument || /^\d+(?:-\d+)?$/.test(argument);
		case "h": case "actsavesuccess": case "actsavesuccessorfail": return !argument;
		case "hityourspellattack": return true;
		case "dice": case "damage": case "scaledice": case "scaledamage": case "chance":
			return Boolean(argument.split("|")[0].trim());
		default: return false;
	}
}

export function validateCreatureText(value: unknown, path: string): void {
	if (value && typeof value === "object") {
		for (const [key, child] of Object.entries(value)) validateCreatureText(child, path + "." + key);
		return;
	}
	if (typeof value !== "string") return;
	for (const match of value.matchAll(/\{+\s*@[^{}]*\}*/g)) {
		const parsed = /^\{@([a-z]+)(?:\s+(\S[^{}]*))?\}$/i.exec(match[0]);
		if (parsed && validTag(parsed[1].toLowerCase(), parsed[2] || "")) continue;
		throw new Error(`${path}: unsupported tag ${match[0].slice(0, 80)}. Use the listed tags or plain text. For saves use e.g. {@actSave wis} {@dc 13}.`);
	}
}

export function validateNonCreatureText(value: unknown, path: string): void {
	if (value && typeof value === "object") {
		for (const [key, child] of Object.entries(value)) validateNonCreatureText(child, path + "." + key);
		return;
	}
	if (typeof value !== "string") return;
	for (const match of value.matchAll(MONSTER_ONLY_TAG_PATTERN)) {
		throw new Error(`${path}: monster-only tag ${match[0].slice(0, 80)} is only allowed in monster stat-block cards (create_monster, update_monster, update_encounter_creature). Rewrite this non-monster text in plain localized prose without 5eTools tags.`);
	}
}

import { lang } from "../../../shared/lib/index.js";

export type TagTranslate = (
	phrase: string,
	variables?: Record<string, unknown>,
) => string;

const defaultTranslate: TagTranslate = (phrase, variables) =>
	lang.t(phrase, variables);

const ABILITY_MAP: Record<string, string> = {
	str: "Strength",
	dex: "Dexterity",
	con: "Constitution",
	int: "Intelligence",
	wis: "Wisdom",
	cha: "Charisma",
};

const SAVING_THROW_MAP: Record<string, string> = {
	str: "Strength saving throw",
	dex: "Dexterity saving throw",
	con: "Constitution saving throw",
	int: "Intelligence saving throw",
	wis: "Wisdom saving throw",
	cha: "Charisma saving throw",
};

const ATK_LABEL_MAP: Record<string, string> = {
	mw: "Melee Weapon Attack:",
	rw: "Ranged Weapon Attack:",
	"mw,rw": "Melee or Ranged Weapon Attack:",
	ms: "Melee Spell Attack:",
	rs: "Ranged Spell Attack:",
	"ms,rs": "Melee or Ranged Spell Attack:",
	m: "Melee Attack:",
	r: "Ranged Attack:",
	"m,r": "Melee or Ranged Attack:",
};

const ATKR_LABEL_MAP: Record<string, string> = {
	m: "Melee Attack:",
	r: "Ranged Attack:",
	"m,r": "Melee or Ranged Attack:",
	ms: "Melee Spell Attack:",
	rs: "Ranged Spell Attack:",
	"ms,rs": "Melee or Ranged Spell Attack:",
};

export function formatRechargeLabel(
	value: string,
	translate: TagTranslate = defaultTranslate,
): string {
	const match = value.match(/Recharge\s+(\d+(?:-\d+)?)/i);
	return match
		? translate("(Recharge {range})", { range: match[1] })
		: value;
}

export interface DamageAction extends Record<string, unknown> {
	damage_bonus?: unknown;
}

export const getAbilityModifier = (abilityScore: unknown): number => {
	const score = Number.parseInt(String(abilityScore), 10);
	if (Number.isNaN(score)) return 0;
	return Math.floor((score - 10) / 2);
};

export const formatModifier = (modifier: number): string => {
	if (modifier === 0) return "+0";
	return modifier > 0 ? `+${modifier}` : `${modifier}`;
};

export const capitalizeWords = (str: string): string => {
	if (!str) return str;
	return str
		.split(" ")
		.map((word) =>
			word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
		)
		.join(" ");
};

export const getDamageBonus = (action: DamageAction | null | undefined): string => {
	const bonus = Number.parseInt(String(action?.damage_bonus), 10);
	if (!bonus || Number.isNaN(bonus)) return "";
	return bonus > 0 ? `+${bonus}` : `${bonus}`;
};

export function unwrapNoteTags(text: string): string {
	let result = "";
	let cursor = 0;
	const notePattern = /\{@note\s+/gi;
	while (cursor < text.length) {
		notePattern.lastIndex = cursor;
		const match = notePattern.exec(text);
		if (!match) {
			result += text.slice(cursor);
			break;
		}
		result += text.slice(cursor, match.index);
		const contentStart = match.index + match[0].length;
		let depth = 1;
		let pos = contentStart;
		while (pos < text.length && depth > 0) {
			const char = text[pos];
			if (char === "{") depth += 1;
			else if (char === "}") depth -= 1;
			pos += 1;
		}
		if (depth !== 0) {
			result += text.slice(match.index);
			break;
		}
		result += unwrapNoteTags(text.slice(contentStart, pos - 1));
		cursor = pos;
	}
	return result;
}

export function preprocessTags<T>(
	text: T,
	translate: TagTranslate = defaultTranslate,
): T | string {
	if (typeof text !== "string") return text;
	return unwrapNoteTags(text)
		.replace(/{@h}/gi, () => `${translate("Hit:")} `)
		.replace(/{@dc\s+(\d+)}/gi, (_match, dc: string) =>
			translate("DC {dc}", { dc }),
		)
		.replace(
			/{@dcYourSpellSave(?:\s+([^}]+))?}/gi,
			(_match, label: string) => label || translate("your spell save DC"),
		)
		.replace(
			/{@atk\s+(mw\s*,\s*rw|ms\s*,\s*rs|m\s*,\s*r|mw|rw|ms|rs|m|r)}/gi,
			(_match, rawType: string) => {
				const key = rawType.toLowerCase().replace(/\s+/g, "");
				return translate(ATK_LABEL_MAP[key]);
			},
		)
		.replace(/{@(?:hit|d20)\s+([+-]?\d+)}/gi, (_match, value: string) =>
			value.startsWith("+") || value.startsWith("-") ? value : `+${value}`,
		)
		.replace(
			/{@damage\s+([^|}]+)(?:\|([^|}]*))?(?:\|([^|}]*))?}/gi,
			(_match, name: string, fallback: string, label: string) =>
				label || fallback || name,
		)
		.replace(
			/{@scaledamage\s+([^|}]+)(?:\|([^|}]*))?(?:\|([^|}]*))?}/gi,
			(_match, name: string, fallback: string, label: string) =>
				label || fallback || name,
		)
		.replace(
			/{@scaledice\s+([^|}]+)(?:\|([^|}]*))?(?:\|([^|}]*))?}/gi,
			(_match, name: string, fallback: string, label: string) =>
				label || fallback || name,
		)
		.replace(
			/{@hitYourSpellAttack(?:\s+([^}]+))?}/gi,
			(_match, label: string) => label || translate("your spell attack bonus"),
		)
		.replace(/{@actTrigger}/gi, () => translate("Trigger:"))
		.replace(/{@actResponse\s+d}/gi, () => translate("Response—"))
		.replace(/{@actResponse}/gi, () => translate("Response:"))
		.replace(/{@actSaveFail}/gi, () => translate("On a failure,"))
		.replace(/{@actSaveFail(?:By)?\s+(\d+)}/gi, (_match, margin: string) =>
			translate("On a failure by {margin} or more,", { margin }),
		)
		.replace(/{@actSaveSuccess}/gi, () => translate("On a success,"))
		.replace(/{@actSaveSuccessOrFail}/gi, () =>
			translate("On a success or failure,"),
		)
		.replace(
			/{@dice\s+([^|}]+)(?:\|([^|}]*))?[^}]*}/gi,
			(_match, formula: string, label: string) => label || formula,
		)
		.replace(/{@ability\s+([a-z]{3})}/gi, (_match, ability: string) => {
			const label = ABILITY_MAP[ability.toLowerCase()];
			return label ? translate(label) : ability;
		})
		.replace(
			/{@savingThrow\s+([a-z]{3})}/gi,
			(_match, ability: string) => {
				const key = SAVING_THROW_MAP[ability.toLowerCase()];
				return key
					? translate(key)
					: translate("{ability} saving throw", { ability });
			},
		)
		.replace(/{@actSave\s+([a-z]{3})}/gi, (_match, ability: string) => {
			const key = SAVING_THROW_MAP[ability.toLowerCase()];
			return key
				? translate(key)
				: translate("{ability} saving throw", { ability });
		})
		.replace(/{@recharge(?:\s+(\d+(?:-\d+)?))?}/gi, (_match, raw: string) => {
			const value = raw || "6";
			const range = value.includes("-")
				? value
				: value === "6"
					? "6"
					: `${value}-6`;
			return translate("(Recharge {range})", { range });
		})
		.replace(/{@atkr\s+([a-z,]+)}/gi, (_match, type: string) => {
			const label = ATKR_LABEL_MAP[type.toLowerCase()];
			return label
				? `${translate(label)} `
				: `${translate("{type} Attack:", { type })} `;
		})
		.replace(
			/{@chance\s+([^|}]+)(?:\|([^|}]*))?(?:\|([^|}]*))?(?:\|([^|}]*))?(?:\|([^|}]*))?}/gi,
			(_match, chance: string, label: string) => label || `${chance}%`,
		)
		.replace(/{@hom}/gi, "")
		.replace(/{@loader\s+[^}]+}/gi, "")
		.replace(/{@quickref\s+([^}]+)}/gi, (_match, content: string) => {
			const parts = content.split("|");
			const label = parts.slice(1).filter(Boolean).at(-1);
			return label && !/^\d+$/.test(label) ? label : parts[0];
		})
		.replace(/{@filter\s+([^|}]+)(?:\|[^}]*)?}/gi, (_match, name: string) => name)
		.replace(
			/{@adventure\s+([^|}]+)(?:\|[^}]*)?}/gi,
			(_match, name: string) => name,
		)
		.replace(/{@classFeature\s+([^}]+)}/gi, (_match, content: string) => {
			const parts = content.split("|");
			return (parts[5] || parts[0]).trim();
		})
		.replace(
			/{@(creature|action|link|item|book|area|hazard|trap|deck|optfeature|reward|feat|charoption|background|race|class|table)\s+([^|}]+)(?:\|([^|}]*))?(?:\|([^|}]*))?[^}]*}/gi,
			(_match, _tag: string, name: string, _source: string, label: string) =>
				label || name,
		)
		.replace(/{@(?:i|italic)\s+([^}]+)}/gi, "*$1*")
		.replace(/{@(?:b|bold)\s+([^}]+)}/gi, "**$1**");
}

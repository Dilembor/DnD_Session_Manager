import { ENTITY_MENTION_PATTERN, splitEntityMentions } from "./entityMentions.ts";

export function notePreview(value: unknown): string {
	const source = String(value || "")
		.replace(/^\s{0,3}(?:`{3,}|~{3,})[^\n]*$/gm, "")
		.replace(/(?<!\\)!?\[([^\]]*)\]\([^\n)]*\)/g, "$1")
		.replace(/^(\s{0,3}#{1,6}\s+.*?)\s+#+\s*$/gm, "$1")
		.replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-+*]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "")
		.replace(/^\s{0,3}[-*_]{3,}\s*$/gm, "");
	let prefix = "\uE000";
	while (source.includes(prefix)) prefix += "\uE000";
	const mentions: string[] = [];
	const protectedText = source.replace(ENTITY_MENTION_PATTERN, (match) => {
		const placeholder = `${prefix}${mentions.length}\uE001`;
		mentions.push(match);
		return placeholder;
	});
	let text = protectedText
		.replace(/(?<!\\)(`+)([^`]+)(?<!\\)\1/g, "$2")
		.replace(/(?<!\\)(\*\*|__|~~)(?=\S)([\s\S]*?\S)(?<!\\)\1/g, "$2")
		.replace(/(^|[^\p{L}\p{N}_])(?<!\\)([*_])(?=\S)([^\n]*?\S)(?<!\\)\2(?=$|[^\p{L}\p{N}_])/gu, "$1$3")
		.replace(/\\([\\`*_{}[\]()#+\-.!>~])/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
	mentions.forEach((mention, index) => {
		text = text.replace(`${prefix}${index}\uE001`, () => mention);
	});
	return text;
}

export function plainNoteText(value: unknown, limit?: number): string {
	const text = splitEntityMentions(notePreview(value))
		.map(part => typeof part === "string" ? part : part.text)
		.join("");
	return limit === undefined ? text : Array.from(text).slice(0, limit).join("").trimEnd();
}

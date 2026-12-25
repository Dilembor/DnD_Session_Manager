import type { MissingBestiaryCreature } from "../domain/missingBestiaryCreature.ts";

export type SuggestMonsters = (name: string) => Promise<{
	suggestions: Array<{ name: string; source: string }>;
}>;

function label(text: string): string {
	return text.replace(/[\r\n`]/g, " ").trim();
}

export async function askAboutCreature(
	missing: MissingBestiaryCreature,
	isUk: boolean,
	suggest?: SuggestMonsters,
) {
	const name = missing.creature;
	const lookup = async (query: string) =>
		(await suggest?.(query).catch(() => undefined))?.suggestions ?? [];
	let options = await lookup(name);
	const [first] = name.split(/\s+/);
	if (!options.length && first && first !== name) options = await lookup(first);
	const examples = options.slice(0, 4)
		.map((item) => "`" + label(item.name) + " (" + label(item.source) + ")`")
		.join(", ");
	const target = "`" + label(name) + (missing.source ? " (" + label(missing.source) + ")" : "") + "`";
	const reply = isUk
		? [
				"Не знайшов у бестіарії " + target + ". Змін не внесено.",
				examples && "Схожі записи — " + examples + ".",
				"Яку істоту використати? Вкажіть точну назву з бестіарію або напишіть «Створи нову кастомну істоту».",
			]
		: [
				"I couldn't find " + target + " in the Bestiary. No changes were made.",
				examples && "Similar entries include " + examples + ".",
				"Which creature should I use? Reply with an exact Bestiary name or say “Create a new custom creature”.",
			];
	return {
		chatTitle: "",
		reply: reply.filter(Boolean).join("\n\n"),
		actions: [],
		missingCreature: name,
	};
}

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

type Choice = { kind: "create" } | { kind: "existing"; monsterName: string; source: string; bestiaryId?: unknown };
type AmbiguousName = { kind: "ambiguous"; monsterName: string; sources: string[] };

// Match a bare name or the exact "Name (source)" format displayed in chat.
// Longer instructions and changes of topic stay in the normal conversation.
export function readCreatureChoice(answer: string, index: Map<string, Row> | null): Choice | AmbiguousName | undefined {
	const text = answer.trim().replace(/^[`\[]|[`\]]$/g, "").trim().toLowerCase();
	if (/^(?:створи(?:ти)? (?:нову )?кастомну(?: істоту)?|create (?:a )?(?:new )?custom(?: creature| monster)?)[.!]?$/u.test(text)) {
		return { kind: "create" };
	}
	const matches: Extract<Choice, { kind: "existing" }>[] = [];
	for (const monster of index?.values() ?? []) {
		const monsterName = String(monster.name || "").trim();
		const source = String(monster.source || "").trim().toUpperCase();
		if (!monsterName || !source) continue;
		const named = monsterName.toLowerCase();
		if (text !== named && text !== named + " (" + source.toLowerCase() + ")") continue;
		matches.push({ kind: "existing", monsterName, source,
			...(source === "CUSTOM" ? { bestiaryId: monster.id } : {}) });
	}
	if (matches.length <= 1) return matches[0];
	return { kind: "ambiguous", monsterName: matches[0].monsterName, sources: matches.map((m) => m.source) };
}

export function askAboutSource(choice: AmbiguousName, isUk: boolean): string {
	const options = choice.sources.map((source) =>
		"`" + label(choice.monsterName) + " (" + label(source) + ")`",
	);
	return (isUk ? "Яку версію істоти використати? " : "Which version should I use? ") + options.join(", ");
}

export function usesCreatureChoice(actions: unknown[], choice: Choice): boolean {
	const operations = actions.flatMap((a) => isRow(a) && Array.isArray(a.operations)
		? a.operations.filter(isRow) : []);
	const created = new Set(operations
		.filter((op) => op.entity === "monster" && op.op === "create" && isRow(op.data))
		.map((op) => String((op.data as Row).name || "").trim().toLowerCase())
		.filter(Boolean));
	return operations.some((op) => {
		if (
			(op.entity !== "encounter" && op.entity !== "encounter-template") ||
			!["create", "update"].includes(String(op.op))
		) return false;
		const data = op.patch ?? op.data;
		if (!isRow(data) || !Array.isArray(data.monsters)) return false;
		return data.monsters.some((participant: unknown) => {
			if (!isRow(participant) || participant.instanceId !== undefined) return false;
			const name = String(participant.monsterName || participant.name || "").trim().toLowerCase();
			const source = String(participant.source || "").trim().toUpperCase();
			if (choice.kind === "create") return created.has(name) && (!source || source === "CUSTOM");
			if (participant.bestiaryId != null) {
				return choice.bestiaryId != null && String(participant.bestiaryId) === String(choice.bestiaryId);
			}
			return name === choice.monsterName.toLowerCase() && (!source || source === choice.source);
		});
	});
}

export interface PausedProposal {
	actions: unknown[];
	missing: MissingBestiaryCreature;
}

// Never execute operations loaded from chat history or imported archives.
// Only the in-process proposal for the exact message and workspace may resume.
export function createProposalCache() {
	const entries = new Map<string, PausedProposal>();
	return {
		get(key: string) { return entries.get(key); },
		save(key: string, proposal: PausedProposal) {
			if (JSON.stringify(proposal.actions).length > 128_000) return;
			if (entries.size >= 32) entries.delete(entries.keys().next().value!);
			entries.set(key, proposal);
		},
	};
}

export function resumeProposal(
	proposal: PausedProposal,
	choice: Choice,
	generated: unknown[] = [],
): unknown[] | undefined {
	const { missing } = proposal;
	const created = generated.flatMap((a) => isRow(a) && Array.isArray(a.operations)
		? a.operations.filter(isRow) : [])
		.filter((op) => op.entity === "monster" && op.op === "create" && isRow(op.data));
	const data = created[0]?.data as Row | undefined;
	const selected = choice.kind === "existing" ? choice :
		{ monsterName: String(data?.name || "").trim(), source: "CUSTOM", bestiaryId: undefined };
	if (!selected.monsterName || (choice.kind === "create" && created.length !== 1)) return;
	const actions = structuredClone(proposal.actions);
	let replaced = false;
	for (const action of actions) {
		if (!isRow(action) || !Array.isArray(action.operations)) continue;
		for (const op of action.operations) {
			if (op.entity !== "encounter" && op.entity !== "encounter-template") continue;
			const payload = op.patch ?? op.data;
			if (!Array.isArray(payload?.monsters)) continue;
			for (const participant of payload.monsters) {
				if (!isRow(participant) || participant.instanceId !== undefined) continue;
				const matches = missing.customId
					? String(participant.bestiaryId ?? "") === missing.customId
					: String(participant.monsterName || participant.name || "").trim() === missing.creature
						&& String(participant.source || "").trim().toUpperCase() === missing.source;
				if (!matches) continue;
				if (participant.name === missing.creature) delete participant.name;
				delete participant.bestiaryId;
				participant.monsterName = selected.monsterName;
				participant.source = selected.source;
				if (selected.bestiaryId != null) participant.bestiaryId = selected.bestiaryId;
				replaced = true;
			}
		}
		if (replaced) {
			if (choice.kind === "create") action.operations.unshift(created[0]);
			return actions;
		}
	}
}

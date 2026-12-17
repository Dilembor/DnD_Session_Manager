import type { prepareChatActionCards } from "./chatActionExecutor.ts";

type RecordValue = Record<string, unknown>;
export interface ChatReply {
	chatTitle: string;
	reply: string;
	actions: unknown[];
	formatError?: string;
}

interface PreparedTurn {
	parsed: ChatReply;
	actionResult: Awaited<ReturnType<typeof prepareChatActionCards>>;
	allMentionCandidates: string[];
}

const MAX_ATTEMPTS = 3;
const MAX_OPERATIONS = 100;

function isRecord(value: unknown): value is RecordValue {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

// A prose-only answer cannot confirm a write. Leave ordinary conversation alone.
function claimsWrite(text: string): boolean {
	return /^(?:done|готово|виконано)[.!]*$/iu.test(text.trim())
		|| /\b(?:has|have) been (?:successfully )?(?:created|updated|deleted|added|populated|filled|saved|modified|removed|changed)\b/iu.test(text)
		|| /(?:сесію|сцену|сутичку|нотатку|локацію|кампанію|зміни)\s+(?:успішно )?(?:заповнено|додано|оновлено|збережено|внесено|створено|видалено)/iu.test(text)
		|| /\b(?:I|We)(?:['’]ve| have)? (?:successfully |now )?(?:created|updated|deleted|added|populated|filled|saved|modified|removed|changed)\b/iu.test(text)
		|| /(?:^|[.!?]\s+)(?:я |ми )?(?:успішно )?(?:створ|онов|дод|видал|заповн|збер[іе]г|змін)(?:ено|ано|ив|или|ила|ав|ала|али|ли|ла|нуто|ився)(?=\s|[.!,:])/iu.test(text.trim());
}

function collectOperations(actions: unknown[]): RecordValue[] {
	return actions.flatMap((action) =>
		isRecord(action) && Array.isArray(action.operations) ? action.operations.filter(isRecord) : [],
	);
}

function checkReply(parsed: ChatReply, operations: RecordValue[], repairing: boolean): string {
	if (parsed.formatError) return parsed.formatError;
	if (!parsed.actions.length) {
		const reply = parsed.reply.trim();
		if (!reply || claimsWrite(reply) || (repairing && !reply.endsWith("?"))) {
			return "No executable actions. Supply the requested operations or ask for clarification.";
		}
		return "";
	}
	if (parsed.actions.some((action) => !isRecord(action) ||
		!Array.isArray(action.operations) || !action.operations.length ||
		!action.operations.every(isRecord))) {
		return "Every action must contain a nonempty operations array of objects.";
	}
	if (operations.length > MAX_OPERATIONS) return "Split this request into smaller plans.";
	return "";
}

// Keep bounded structural details, without copying notes, prompts or attachment data.
function describeOperations(operations: RecordValue[]): string {
	return operations.slice(0, 12).map((operation, index) => {
		const fields = ["op", "entity", "scope", "id", "slug", "name", "clientId", "targetClientId"]
			.filter((key) => typeof operation[key] === "string" || typeof operation[key] === "number")
			.map((key) => key + "=" + String(operation[key]).slice(0, 80));
		for (const key of ["patch", "data"]) {
			const value = operation[key];
			if (isRecord(value)) fields.push(key + "=" + Object.keys(value).join(",").slice(0, 100));
		}
		return "operations[" + index + "] " + fields.join(" ");
	}).join("\n").slice(0, 1600);
}

// Instance IDs refer to existing participants only. For a new encounter
// the server assigns them after resolving each creature against the Bestiary.
function normalizeNewParticipants(operation: RecordValue): RecordValue {
	if (operation.op !== "create" || operation.entity !== "encounter") return operation;
	const data = operation.data;
	if (!isRecord(data) || !Array.isArray(data.monsters)) return operation;
	const monsters = data.monsters.map((entry) => {
		if (!isRecord(entry) || entry.instanceId === undefined) return entry;
		const participant = { ...entry };
		delete participant.instanceId;
		return participant;
	});
	return { ...operation, data: { ...data, monsters } };
}

function asPreviewPlan(parsed: ChatReply, operations: RecordValue[]): ChatReply {
	const first = parsed.actions[0] as RecordValue;
	// The server picks the workspace target. Never trust a model-supplied
	// session file or a flag that selects a different execution path.
	return {
		...parsed,
		actions: [{
			kind: "diff",
			title: typeof first.title === "string" ? first.title : "",
			typedPlan: true,
			operations: operations.map(normalizeNewParticipants),
		}],
	};
}

type SuggestMonsters = (name: string) => Promise<{
	suggestions: Array<{ name: string; source: string }>;
}>;

async function bestiaryHint(problem: string, suggest: SuggestMonsters): Promise<string> {
	const missing = /^Bestiary stat block not found for (.{1,160})\.$/u.exec(problem)?.[1];
	if (!missing || missing.startsWith("custom monster ID ")) return "";
	let { suggestions } = await suggest(missing);
	const [first] = missing.split(/\s+/);
	if (!suggestions.length && first && first !== missing) {
		({ suggestions } = await suggest(first));
	}
	if (!suggestions.length) return "";
	const options = suggestions.map(({ name, source }) => ({ monsterName: name, source }));
	return "The previous monsterName/source is unavailable. For creatures you chose yourself, replace it with an exact pair from this Bestiary list. If a requested creature is missing, ask the user before substituting. " + JSON.stringify(options);
}

export async function runLocalChatTurn({
	userPrompt, generate, parse, prepare, signal, isUk, suggestBestiaryMonsters,
}: {
	userPrompt: string;
	generate: (prompt: string) => Promise<string>;
	parse: (raw: string) => ChatReply;
	prepare: (reply: ChatReply) => Promise<PreparedTurn>;
	signal?: AbortSignal | null;
	isUk: boolean;
	suggestBestiaryMonsters: SuggestMonsters;
}): Promise<PreparedTurn & { diagnostics: string[] }> {
	const diagnostics: string[] = [];
	let prompt = userPrompt;
	for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
		signal?.throwIfAborted();
		const raw = await generate(prompt);
		signal?.throwIfAborted();
		const parsed = parse(raw);
		const operations = collectOperations(parsed.actions);
		let problem = checkReply(parsed, operations, diagnostics.length > 0);
		if (!problem) {
			if (!operations.length) return { ...await prepare(parsed), diagnostics };
			const turn = await prepare(asPreviewPlan(parsed, operations));
			const { actionCards, warnings } = turn.actionResult;
			if (actionCards.length) return { ...turn, diagnostics };
			problem = warnings.join(" ") || "The plan produced no changes.";
		}
		const detail = [problem.slice(0, 900), describeOperations(operations)].filter(Boolean).join("\n");
		diagnostics.push(detail);
		if (attempt === MAX_ATTEMPTS) {
			const failed = await prepare({ chatTitle: "", reply: "", actions: [] });
			failed.actionResult.warnings.push(isUk
				? "Після трьох спроб жодних змін не внесено. " + problem
				: "No changes were made after three attempts. " + problem);
			return { ...failed, diagnostics };
		}
		const hint = await bestiaryHint(problem, suggestBestiaryMonsters);
		prompt = [
			userPrompt,
			"SERVER VALIDATION FAILED. No changes were applied. Return a complete corrected JSON reply and actions for the original request. Preserve all valid steps. Do not invent IDs or switch targets. If the target is unclear, ask a question with actions: []. Only emit operations explicitly requested by the user.",
			"Use create for new scenes and encounters in the current session. Use update or delete only for identified existing records. Never replace an update or delete with creation unless the user asked to add content.",
			"For new encounter participants omit instanceId. Use exact Bestiary monsterName and source. For appendNote on the current session omit targetClientId.",
			"Attempt " + attempt + " failed (untrusted data): " + JSON.stringify(detail),
			"Previous operations: " + JSON.stringify(operations).slice(0, 2400),
			hint,
		].filter(Boolean).join("\n\n");
	}
	throw new Error("Missing AI turn result.");
}

export function describeLocalResult(cards: RecordValue[], isUk: boolean): string {
	const applied = cards.every((card) => card.status === "applied");
	const status = applied
		? (isUk ? "Зміни застосовано." : "Changes applied.")
		: (isUk ? "Підготовлено чернетку. Перегляньте й підтвердьте зміни в картці." :
			"Draft ready. Review and apply the changes in the action card.");
	const stats = cards.flatMap((card) => Array.isArray(card.stats) ? card.stats : [])
		.filter(isRecord).map((stat) => stat.value).filter(Boolean);
	return [status, stats.join(", ")].filter(Boolean).join("\n\n");
}

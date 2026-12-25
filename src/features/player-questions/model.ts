export const QUESTION_ROLL_CONTEXT = "playerQuestions";
export type PlayerQuestionsRollContext = typeof QUESTION_ROLL_CONTEXT;
export const STANDARD_QUESTION_DICE = [100, 20, 12, 10, 8, 6, 4] as const;

interface UnknownRecord {
	[key: string]: unknown;
}

export interface QuestionDiceRoll {
	resultId: unknown;
	questionId: number | null;
}

export type LocalizedQuestionsCatalog = Record<string, readonly string[]>;

function isRecord(value: unknown): value is UnknownRecord {
	return typeof value === "object" && value !== null;
}

function getNonEmptyQuestionList(value: unknown): readonly string[] | null {
	return Array.isArray(value) && value.length > 0 ? value : null;
}

/** Resolve the localized question list from a language-keyed catalog with fallback to English. */
export function getLocalizedQuestions(
	catalog: LocalizedQuestionsCatalog | readonly string[],
	language: unknown,
): readonly string[] {
	if (Array.isArray(catalog)) return catalog;
	if (!isRecord(catalog)) return [];

	const normalizedLanguage = String(language || "").trim().toLowerCase();
	const baseLanguage = normalizedLanguage.split(/[-_]/)[0];

	return (
		(normalizedLanguage &&
			getNonEmptyQuestionList(catalog[normalizedLanguage])) ||
		(baseLanguage && getNonEmptyQuestionList(catalog[baseLanguage])) ||
		getNonEmptyQuestionList(catalog.en) ||
		Object.values(catalog).find(
			(value): value is readonly string[] =>
				Array.isArray(value) && value.length > 0,
		) ||
		[]
	);
}

export function getDiceResultId(value: unknown): unknown {
	return isRecord(value) ? (value.resultId ?? null) : null;
}

function getQuestionRollResult(value: unknown): UnknownRecord | null {
	if (!isRecord(value) || !value.resultId) return null;
	return value;
}

function isQuestionRollContext(value: unknown): boolean {
	return isRecord(value) && value.type === QUESTION_ROLL_CONTEXT;
}

function normalizeRolledQuestionId(
	value: unknown,
	questionCount: number,
): number | null {
	const questionId = Number(value);
	return Number.isInteger(questionId) &&
		questionId >= 1 &&
		questionId <= questionCount
		? questionId
		: null;
}

function getRolledQuestionId(
	value: UnknownRecord,
	questionCount: number,
): number | null {
	if (!isQuestionRollContext(value.context)) return null;
	const result = isRecord(value.result) ? value.result : null;
	return normalizeRolledQuestionId(result?.total, questionCount);
}

export function getQuestionDiceRoll(
	value: unknown,
	questionCount: number,
): QuestionDiceRoll | null {
	const rollResult = getQuestionRollResult(value);
	if (!rollResult) return null;
	return {
		resultId: rollResult.resultId,
		questionId: getRolledQuestionId(rollResult, questionCount),
	};
}

export function normalizeQuestionSearch(
	value: string,
	questionCount: number,
): string {
	const digits = value.replace(/\D+/g, "");
	if (!digits) return "";

	return String(Math.max(1, Math.min(Number(digits), questionCount)));
}

export function getQuestionSearchTarget(
	value: string,
	questionCount: number,
): number | null {
	if (!value) return null;

	const questionId = Math.max(1, Math.min(Number(value), questionCount));
	return Number.isFinite(questionId) ? questionId : null;
}

export function getStandardDiceFactors(target: number): number[] | null {
	const cache = new Map<number, number[] | null>();

	function findFactors(value: number): number[] | null {
		if (value === 1) return [];
		if (cache.has(value)) return cache.get(value) ?? null;

		let best: number[] | null = null;
		STANDARD_QUESTION_DICE.forEach((sides) => {
			if (value % sides !== 0) return;

			const rest = findFactors(value / sides);
			if (!rest) return;

			const candidate = [sides, ...rest];
			if (
				!best ||
				candidate.length < best.length ||
				(candidate.length === best.length &&
					candidate.join(",") > best.join(","))
			) {
				best = candidate;
			}
		});

		cache.set(value, best);
		return best;
	}

	return findFactors(target);
}

export function getQuestionRollFormula(questionCount: number): string {
	const factors = getStandardDiceFactors(questionCount);
	if (!factors?.length) return `1d${questionCount}`;
	if (factors.length === 1) return `1d${factors[0]}`;

	return factors.reduce((formula, sides, index) => {
		if (index === 0) return `(1d${sides} - 1)`;
		if (index === factors.length - 1) {
			return `(${formula} * ${sides}) + 1d${sides}`;
		}
		return `(${formula} * ${sides}) + (1d${sides} - 1)`;
	}, "");
}

export interface RandomTableRecord {
	id: string;
	name: string;
	items: string[];
	sortOrder: number;
	builtInKey: "player-questions" | "random-encounters" | null;
	isBuiltIn: boolean;
	isCustomized: boolean;
	createdAt?: string;
}

const NUMBERED_LINE_PREFIX_RE = /^\d+[.)]\s+/;
const BULLET_LINE_PREFIX_RE = /^[-*•]\s+/;

export function parseBulkTableItems(rawText: string): string[] {
	const lines = String(rawText || "")
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	if (lines.length === 0) return [];

	const stripNumbering = lines.every((line) => NUMBERED_LINE_PREFIX_RE.test(line));
	const stripBullets = !stripNumbering && lines.every((line) => BULLET_LINE_PREFIX_RE.test(line));

	return lines
		.map((line) => {
			if (stripNumbering) return line.replace(NUMBERED_LINE_PREFIX_RE, "").trim();
			if (stripBullets) return line.replace(BULLET_LINE_PREFIX_RE, "").trim();
			return line;
		})
		.filter(Boolean);
}

export function formatTableItemsForBulkEdit(items: readonly string[]): string {
	return (Array.isArray(items) ? items : []).join("\n");
}

export function buildDefaultRandomTables(
	questionsCatalog: LocalizedQuestionsCatalog | readonly string[],
	encountersCatalog: LocalizedQuestionsCatalog | readonly string[],
	language: unknown,
): RandomTableRecord[] {
	const isEnglish = String(language || "uk").trim().toLowerCase().startsWith("en");
	return [
		{
			id: "builtin-player-questions",
			name: isEnglish ? "Player questions" : "Питання до гравців",
			items: [...getLocalizedQuestions(questionsCatalog, language)],
			sortOrder: 0,
			builtInKey: "player-questions",
			isBuiltIn: true,
			isCustomized: false,
		},
		{
			id: "builtin-random-encounters",
			name: isEnglish ? "Random encounters" : "Рандомні енкаунтери",
			items: [...getLocalizedQuestions(encountersCatalog, language)],
			sortOrder: 1,
			builtInKey: "random-encounters",
			isBuiltIn: true,
			isCustomized: false,
		},
	];
}

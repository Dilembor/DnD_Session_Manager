import {
	getCharacterDisplayName,
	getLocationDisplayName,
} from "../../../ai/entityDisplayUtils.ts";
import { coerceAiText as asText } from "../../../ai/textUtils.ts";

function escapeRegExp(value: unknown): string {
	return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeMentionCandidates(names: unknown[] = []): string[] {
	return Array.from(
		new Set(
			names.map((name) => asText(name)).filter((name) => name.length >= 2),
		),
	).sort((a, b) => b.length - a.length);
}

function wrapMentionsInText(text: string, names: string[]): string {
	if (!text || !names.length) return text;
	let output = String(text);

	for (const name of names) {
		const pattern = new RegExp(
			`(?<![\\p{L}\\p{N}_\\[])${escapeRegExp(name)}(?![\\p{L}\\p{N}_\\]])`,
			"giu",
		);
		output = output.replace(pattern, (match, offset: number, source: string) => {
			const before = source[offset - 1];
			const after = source[offset + match.length];
			if (before === "[" && after === "]") return match;
			return `[${match}]`;
		});
	}

	return output;
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && Boolean(value);
}

function collapseNestedMentionBrackets(text: string): string {
	if (!isNonEmptyString(text)) return text;
	let output = text;

	// Collapse repeated opening/closing mention brackets: [[Name]] -> [Name]
	for (let i = 0; i < 5; i += 1) {
		const next = output.replace(/\[\s*\[+/g, "[").replace(/\]+\s*\]/g, "]");
		if (next === output) break;
		output = next;
	}

	return output;
}

function normalizeNameForMatch(value: unknown): string {
	return String(value || "")
		.toLowerCase()
		.replace(/[`'\u2019]/g, "")
		.replace(/[^\p{L}\p{N}\s-]+/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function resolveCanonicalName(
	rawName: unknown,
	canonicalNames: string[],
): string | null {
	const raw = asText(rawName);
	if (!raw || !canonicalNames.length) return null;

	const exact = canonicalNames.find(
		(name) => normalizeNameForMatch(name) === normalizeNameForMatch(raw),
	);
	if (exact) return exact;

	return null;
}

function canonicalizeBracketedMentions(text: string, names: string[]): string {
	if (!text || !names.length) return text;
	return String(text).replace(/\[([^[\]]+)\]/g, (full, rawName: string) => {
		const canonical = resolveCanonicalName(rawName, names);
		return canonical ? `[${canonical}]` : full;
	});
}

function moveMentionSuffixIntoVisibleText(
	text: string,
	names: string[],
): string {
	if (!text || !names.length) return text;
	return String(text).replace(
		/\[([^[\n\]]+)\]([\p{L}\p{M}]+)/gu,
		(full, rawName: string, suffix: string) => {
			const canonical = resolveCanonicalName(rawName, names);
			if (!canonical) return full;
			return `[${canonical}]{${canonical}${suffix}}`;
		},
	);
}

export function processGeneratedTextMentions(
	text: unknown,
	names: string[],
): unknown {
	if (typeof text !== "string") return text;
	return text
		.split(/(\[[^\]\n]+\]\{(?:\\.|[^}\\\n])+\})/g)
		.map((part) => {
			if (/^\[[^\]\n]+\]\{(?:\\.|[^}\\\n])+\}$/.test(part)) return part;
			const wrapped = wrapMentionsInText(part, names);
			const canonicalized = canonicalizeBracketedMentions(wrapped, names);
			const inflected = moveMentionSuffixIntoVisibleText(canonicalized, names);
			return collapseNestedMentionBrackets(inflected);
		})
		.join("");
}

const AI_OPERATION_TEXT_KEYS = new Set([
	"description",
	"motivation",
	"trait",
	"summary",
	"goal",
	"stakes",
	"location",
	"text",
	"content",
]);

const AI_OPERATION_IDENTIFIER_KEYS = new Set([
	"id",
	"slug",
	"clientId",
	"targetClientId",
	"ownerClientId",
	"targetId",
	"noteId",
	"name",
	"title",
	"firstName",
	"first_name",
	"lastName",
	"last_name",
	"monsterName",
	"source",
	"type",
	"entity",
	"op",
	"scope",
	"from",
	"to",
	"targetScope",
]);

function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function asOptionalRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object"
		? (value as Record<string, unknown>)
		: null;
}

function asRecord(value: unknown): Record<string, unknown> {
	return asOptionalRecord(value) || {};
}

function processOperationStringMention(
	value: string,
	names: string[],
	key: string,
): unknown {
	if (AI_OPERATION_IDENTIFIER_KEYS.has(key)) return value;
	if (!AI_OPERATION_TEXT_KEYS.has(key)) return value;
	return processGeneratedTextMentions(value, names);
}

function processOperationObjectMentions(value: unknown, names: string[]): unknown {
	const record = asOptionalRecord(value);
	if (!record) return value;
	return Object.fromEntries(
		Object.entries(record).map(([entryKey, entryValue]) => [
			entryKey,
			processOperationTextMentions(entryValue, names, entryKey),
		]),
	);
}

function processOperationTextMentions(
	value: unknown,
	names: string[],
	key = "",
): unknown {
	if (typeof value === "string") {
		return processOperationStringMention(value, names, key);
	}
	if (Array.isArray(value)) {
		return value.map((item) => processOperationTextMentions(item, names, key));
	}
	return processOperationObjectMentions(value, names);
}

function applyMentionsToOperations(
	generatedContent: Record<string, unknown>,
	names: string[],
): void {
	if (!Array.isArray(generatedContent.operations)) return;
	generatedContent.operations = generatedContent.operations.map((operation) =>
		processOperationTextMentions(operation, names),
	);
}

export function applyMentionsToGeneratedContent<T>(
	generatedContent: T,
	names: string[],
): T {
	const record = asOptionalRecord(generatedContent);
	if (!record) return generatedContent;
	if (!names.length) return generatedContent;
	applyMentionsToOperations(record, names);
	return generatedContent;
}

function mapDisplayNames(
	value: unknown,
	getDisplayName: (item: Record<string, unknown>) => string,
): string[] {
	return asArray(value).map((item) => getDisplayName(asRecord(item)));
}

function collectSceneNpcNames(scenes: unknown): string[] {
	return asArray(scenes).flatMap((scene) =>
		asArray(asRecord(scene).npcs).map((npc) => asText(asRecord(npc).name)),
	);
}

function collectCampaignContextCandidates(
	contextData: Record<string, unknown>,
): string[] {
	const campaign = asRecord(contextData?.campaign);
	return [
		...mapDisplayNames(campaign.characters, getCharacterDisplayName),
		...mapDisplayNames(campaign.npcs, getCharacterDisplayName),
		...mapDisplayNames(campaign.locations, getLocationDisplayName),
	];
}

function collectCurrentSessionCandidates(
	contextData: Record<string, unknown>,
): string[] {
	const data = asRecord(asRecord(contextData?.currentSession).data);
	return [
		...mapDisplayNames(data.npcs, getCharacterDisplayName),
		...mapDisplayNames(data.locations, getLocationDisplayName),
		...collectSceneNpcNames(data.scenes),
	];
}

function isConfiguredSceneIncluded(
	scene: unknown,
	sceneConfig: Record<string, unknown>,
	hasSceneConfig: boolean,
): boolean {
	if (!hasSceneConfig) return true;
	const sceneId = asRecord(scene).id;
	return Boolean(asRecord(sceneConfig[String(sceneId)]).included);
}

function collectConfiguredSceneNpcNames(
	scenes: unknown,
	sceneConfigValue: unknown,
): string[] {
	const sceneConfig = asRecord(sceneConfigValue);
	const hasSceneConfig = Object.keys(sceneConfig).length > 0;
	return asArray(scenes)
		.filter((scene) => isConfiguredSceneIncluded(scene, sceneConfig, hasSceneConfig))
		.flatMap((scene) => collectSceneNpcNames([scene]));
}

function collectConfiguredSessionCandidateNames(
	sessionContext: unknown,
): string[] {
	const session = asRecord(sessionContext);
	const conf = asRecord(session.conf);
	if (!conf.included) return [];
	const data = asRecord(session.data);
	return [
		...mapDisplayNames(data.npcs, getCharacterDisplayName),
		...mapDisplayNames(data.locations, getLocationDisplayName),
		...collectConfiguredSceneNpcNames(data.scenes, conf.scenes),
	];
}

function collectConfiguredSessionCandidates(
	contextData: Record<string, unknown>,
): string[] {
	return asArray(contextData?.sessions).flatMap(
		collectConfiguredSessionCandidateNames,
	);
}

function collectGeneratedEntityCandidates(generatedContent: unknown): string[] {
	const generated = asRecord(generatedContent);
	return [
		...mapDisplayNames(generated.characters, getCharacterDisplayName),
		...mapDisplayNames(generated.npcs, getCharacterDisplayName),
		...mapDisplayNames(generated.locations, getLocationDisplayName),
		...collectSceneNpcNames(generated.scenes),
	];
}

const CHARACTER_OPERATION_ENTITIES = new Set([
	"character",
	"characters",
	"npc",
	"npcs",
]);
const LOCATION_OPERATION_ENTITIES = new Set([
	"location",
	"locations",
	"faction",
	"factions",
]);

function getOperationEntityData(
	operation: Record<string, unknown>,
): Record<string, unknown> | null {
	return asOptionalRecord(operation.data) || asOptionalRecord(operation.patch);
}

function getOperationEntityCandidateNames(
	entity: string,
	data: Record<string, unknown>,
): string[] {
	if (CHARACTER_OPERATION_ENTITIES.has(entity)) {
		return [getCharacterDisplayName(data)];
	}
	if (LOCATION_OPERATION_ENTITIES.has(entity)) {
		return [getLocationDisplayName(data)];
	}
	return entity === "scene" ? collectSceneNpcNames([data]) : [];
}

function collectGeneratedOperationCandidateNames(
	operationValue: unknown,
): string[] {
	const operation = asRecord(operationValue);
	const data = getOperationEntityData(operation);
	if (!data) return [];
	return getOperationEntityCandidateNames(
		asText(operation.entity).toLowerCase(),
		data,
	);
}

function collectGeneratedOperationCandidates(generatedContent: unknown): string[] {
	return asArray(asRecord(generatedContent).operations).flatMap(
		collectGeneratedOperationCandidateNames,
	);
}

export function collectMentionCandidates(
	generatedContent: unknown,
	contextData: Record<string, unknown> = {},
): string[] {
	return normalizeMentionCandidates([
		...collectCampaignContextCandidates(contextData),
		...collectCurrentSessionCandidates(contextData),
		...collectConfiguredSessionCandidates(contextData),
		...collectGeneratedEntityCandidates(generatedContent),
		...collectGeneratedOperationCandidates(generatedContent),
	]);
}

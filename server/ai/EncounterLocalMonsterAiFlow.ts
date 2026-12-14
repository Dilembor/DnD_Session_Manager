import { createRequire } from "node:module";
import { normalizeCustomMonster } from "../aiCustomMonsterService.ts";
import { asText } from "./AiHistoryWriter.ts";

const require = createRequire(import.meta.url);
const {
	hasStatBlockChanges,
	localizeBestiaryParticipant,
	mergeEncounterStatPatch,
	setLinkedParticipantName,
} = require("../../shared/encounterBestiary.mjs") as {
	hasStatBlockChanges: (
		left: Record<string, unknown>,
		right: Record<string, unknown>,
		options?: { partial?: boolean },
	) => boolean;
	localizeBestiaryParticipant: (
		participant: Record<string, unknown>,
	) => Record<string, unknown>;
	mergeEncounterStatPatch: (
		base: Record<string, unknown>,
		patch: Record<string, unknown>,
		normalized: Record<string, unknown>,
	) => Record<string, unknown>;
	setLinkedParticipantName: (
		participant: Record<string, unknown>,
		name: unknown,
	) => Record<string, unknown>;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRecord = Record<string, any>;

const LOCAL_MONSTER_ERROR = "AI did not return any valid creature.";
const MONSTER_ENTITIES = new Set([
	"monster",
	"custom-monster",
	"custommonster",
]);
const MONSTER_OPERATIONS = new Set(["create", "update"]);

function cloneJson<T>(value: T): T {
	return JSON.parse(JSON.stringify(value ?? null)) as T;
}

function hasOwn(object: unknown, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(object || {}, key);
}

function getObjectProperty(
	object: AnyRecord,
	key: string,
): { matched: boolean; value: AnyRecord | null } {
	if (!object[key] || typeof object[key] !== "object") {
		return { matched: false, value: null };
	}
	return { matched: true, value: object[key] as AnyRecord };
}

function getFirstObjectProperty(
	operation: AnyRecord,
	keys: string[],
): { matched: boolean; value: AnyRecord | null } {
	for (const key of keys) {
		const selection = getObjectProperty(operation, key);
		if (selection.matched) return selection;
	}
	return { matched: false, value: null };
}

function operationData(operation: AnyRecord = {}): AnyRecord {
	const selection = getFirstObjectProperty(operation, [
		"data",
		"monster",
		"payload",
	]);
	return selection.matched ? (selection.value as AnyRecord) : operation;
}

function operationPatch(operation: AnyRecord = {}): AnyRecord {
	const selection = getFirstObjectProperty(operation, ["patch", "changes"]);
	return selection.matched
		? (selection.value as AnyRecord)
		: operationData(operation);
}

function normalizeOperationValue(value: unknown): string {
	return asText(value).toLowerCase();
}

function isMonsterOperation(operation: AnyRecord): boolean {
	const entity = normalizeOperationValue(operation?.entity);
	const op = normalizeOperationValue(operation?.op);
	return MONSTER_ENTITIES.has(entity) && MONSTER_OPERATIONS.has(op);
}

function getGeneratedOperations(generatedContent: AnyRecord): AnyRecord[] {
	return Array.isArray(generatedContent.operations)
		? (generatedContent.operations as AnyRecord[])
		: [];
}

function findMonsterOperation(
	generatedContent: AnyRecord = {},
): AnyRecord | undefined {
	return getGeneratedOperations(generatedContent).find(isMonsterOperation);
}

function getUpdatedMonsterId(
	operation: AnyRecord,
	targetMonster: AnyRecord,
): unknown {
	return targetMonster.id || operation.id || operation.targetId;
}

function getUpdatedMonsterName(
	operation: AnyRecord,
	targetMonster: AnyRecord,
): unknown {
	return (
		operationPatch(operation).name ||
		targetMonster.name ||
		operation.name ||
		operation.targetName
	);
}

function createUpdatedMonsterInput(
	operation: AnyRecord,
	targetMonster: AnyRecord,
): AnyRecord {
	return {
		...targetMonster,
		...operationPatch(operation),
		id: getUpdatedMonsterId(operation, targetMonster),
		name: getUpdatedMonsterName(operation, targetMonster),
	};
}

function createNewMonsterInput(
	operation: AnyRecord,
	targetMonster: AnyRecord,
): AnyRecord {
	return {
		...targetMonster,
		...operationData(operation),
		id: operationData(operation).id || targetMonster.id,
		name: operationData(operation).name || targetMonster.name,
	};
}

function createRawMonsterInput(
	operation: AnyRecord,
	targetMonster: AnyRecord,
): AnyRecord {
	return normalizeOperationValue(operation.op) === "update"
		? createUpdatedMonsterInput(operation, targetMonster)
		: createNewMonsterInput(operation, targetMonster);
}

function inheritOriginalBestiaryName(
	raw: AnyRecord,
	targetMonster: AnyRecord,
): void {
	if (hasOwn(raw, "originalBestiaryName")) return;
	raw.originalBestiaryName =
		targetMonster.originalBestiaryName || targetMonster.name;
}

function inheritTargetImage(raw: AnyRecord, targetMonster: AnyRecord): void {
	if (hasOwn(raw, "imageUrl") || !targetMonster.imageUrl) return;
	raw.imageUrl = targetMonster.imageUrl;
}

function buildLocalEncounterMonsterFromOperation(
	generatedContent: AnyRecord,
	targetMonster: AnyRecord | null | undefined,
): AnyRecord | null {
	const operation = findMonsterOperation(generatedContent);
	if (!operation || !targetMonster) return null;
	if (targetMonster.bestiaryRef) {
		const opName = normalizeOperationValue(operation.op);
		const payloadFields =
			opName === "update"
				? operationPatch(operation)
				: operationData(operation);
		if (
			!hasStatBlockChanges(targetMonster, payloadFields, {
				partial: opName === "update",
			})
		) {
			const nextName =
				asText(
					payloadFields.name ||
						(opName === "update"
							? getUpdatedMonsterName(operation, targetMonster)
							: targetMonster.name),
				) || targetMonster.name;
			return {
				name: nextName,
				nameOverride: nextName,
				bestiaryRef: targetMonster.bestiaryRef,
			};
		}
		if (targetMonster.bestiaryMissing) return null;
		const raw: AnyRecord = {
			...targetMonster,
			...payloadFields,
			id:
				opName === "update"
					? getUpdatedMonsterId(operation, targetMonster)
					: payloadFields.id || targetMonster.id,
			name: payloadFields.name || targetMonster.name,
		};
		inheritOriginalBestiaryName(raw, targetMonster);
		inheritTargetImage(raw, targetMonster);
		const normalized = normalizeCustomMonster(raw);
		if (!normalized) return null;
		const normalizedTarget = normalizeCustomMonster(targetMonster);
		if (normalizedTarget && !hasStatBlockChanges(normalizedTarget, normalized)) {
			const nextName = asText(normalized.name) || targetMonster.name;
			return {
				name: nextName,
				nameOverride: nextName,
				bestiaryRef: targetMonster.bestiaryRef,
			};
		}
		const editable: AnyRecord = { ...payloadFields };
		for (const key of [
			"bestiaryRef",
			"bestiaryMissing",
			"nameOverride",
			"instanceId",
			"initiative",
			"encounterConditions",
			"currentHp",
			"npcId",
		]) {
			delete editable[key];
		}
		return mergeEncounterStatPatch(
			localizeBestiaryParticipant(targetMonster),
			editable,
			normalized,
		);
	}
	if (targetMonster.bestiaryMissing) return null;
	const raw = createRawMonsterInput(operation, targetMonster);
	inheritOriginalBestiaryName(raw, targetMonster);
	inheritTargetImage(raw, targetMonster);
	return normalizeCustomMonster(raw);
}

function parseMonsterHpAverage(monster: AnyRecord): number {
	if (!monster.hp || typeof monster.hp !== "object") return NaN;
	return Number.parseInt(String(monster.hp.average), 10);
}

function firstFiniteNumber(values: number[]): number {
	const result = values.find(Number.isFinite);
	return result === undefined ? 0 : result;
}

function getMonsterMaxHp(monster: AnyRecord = {}, fallback: unknown = 0): number {
	return firstFiniteNumber([
		parseMonsterHpAverage(monster),
		Number.parseInt(String(monster.hit_points), 10),
		Number.parseInt(String(fallback), 10),
	]);
}

function hasSessionRouteTarget({
	campaignSlug,
	sessionFile,
	encounterId,
	targetInstanceId,
}: AnyRecord): boolean {
	return Boolean(
		campaignSlug && sessionFile && encounterId && targetInstanceId,
	);
}

function hasSessionChangeData({ beforeSession, nextMonster }: AnyRecord): boolean {
	return Boolean(beforeSession && nextMonster);
}

function hasSessionChangeTarget(options: AnyRecord): boolean {
	return hasSessionRouteTarget(options) && hasSessionChangeData(options);
}

function findTargetEncounter(
	afterSession: AnyRecord,
	encounterId: unknown,
): AnyRecord | undefined {
	return (afterSession.data?.encounters || []).find(
		(item: AnyRecord) => asText(item?.id) === asText(encounterId),
	);
}

function getEncounterMonsters(
	encounter: AnyRecord | undefined,
): AnyRecord[] | null {
	if (!encounter) return null;
	return Array.isArray(encounter.monsters)
		? (encounter.monsters as AnyRecord[])
		: null;
}

function isTargetParticipant(
	monster: AnyRecord,
	targetInstanceId: unknown,
): boolean {
	return asText(monster?.instanceId) === asText(targetInstanceId);
}

function getSafeCurrentHp(monster: AnyRecord, nextMaxHp: number): number {
	const currentHp = Number.parseInt(String(monster.currentHp), 10);
	return Number.isFinite(currentHp)
		? Math.min(currentHp, nextMaxHp || currentHp)
		: nextMaxHp;
}

function createLocalParticipant(
	monster: AnyRecord,
	nextMonster: AnyRecord,
	targetInstanceId: unknown,
): AnyRecord {
	if (monster.bestiaryRef && nextMonster.bestiaryRef) {
		return setLinkedParticipantName(monster, nextMonster.name);
	}
	const nextMaxHp = getMonsterMaxHp(nextMonster, monster.hit_points);
	const firstAc =
		Array.isArray(nextMonster.ac) && nextMonster.ac.length > 0
			? nextMonster.ac[0]
			: undefined;
	const nextAc =
		firstAc !== undefined
			? typeof firstAc === "object" && firstAc
				? firstAc.ac
				: firstAc
			: undefined;
	return {
		...(monster.bestiaryRef ? localizeBestiaryParticipant(monster) : {}),
		...nextMonster,
		instanceId: targetInstanceId,
		source: monster.bestiaryRef?.source || monster.source,
		originalBestiaryName:
			monster.bestiaryRef?.name ||
			monster.originalBestiaryName ||
			nextMonster.originalBestiaryName ||
			nextMonster.name,
		_localOverride: true,
		...(monster.initiative !== undefined
			? { initiative: monster.initiative }
			: {}),
		...(monster.encounterConditions !== undefined
			? { encounterConditions: monster.encounterConditions }
			: {}),
		...(nextAc !== undefined ? { armor_class: nextAc } : {}),
		currentHp: getSafeCurrentHp(monster, nextMaxHp),
		hit_points: nextMaxHp,
	};
}

function replaceTargetParticipants(
	monsters: AnyRecord[],
	nextMonster: AnyRecord,
	targetInstanceId: unknown,
): { projected: AnyRecord[]; changed: boolean } {
	let changed = false;
	const projected = monsters.map((monster) => {
		if (!isTargetParticipant(monster, targetInstanceId)) {
			return monster;
		}
		changed = true;
		return createLocalParticipant(monster, nextMonster, targetInstanceId);
	});
	return { projected, changed };
}

function createSessionChangeResource({
	campaignSlug,
	sessionFile,
	beforeSession,
	afterSession,
}: {
	campaignSlug: string;
	sessionFile: string;
	beforeSession: AnyRecord;
	afterSession: AnyRecord;
}): AnyRecord {
	return {
		id: `session:${sessionFile}`,
		kind: "session",
		campaign: campaignSlug,
		fileName: sessionFile,
		label: `${campaignSlug}/sessions/${sessionFile}`,
		before: cloneJson(beforeSession),
		after: afterSession,
	};
}

function buildLocalEncounterMonsterSessionChange({
	campaignSlug,
	sessionFile,
	encounterId,
	targetInstanceId,
	beforeSession,
	nextMonster,
}: {
	campaignSlug: string;
	sessionFile: string;
	encounterId: unknown;
	targetInstanceId: unknown;
	beforeSession: AnyRecord;
	nextMonster: AnyRecord | null | undefined;
}): AnyRecord | null {
	const options = {
		campaignSlug,
		sessionFile,
		encounterId,
		targetInstanceId,
		beforeSession,
		nextMonster,
	};
	if (!hasSessionChangeTarget(options)) return null;
	const afterSession = cloneJson(beforeSession);
	const encounter = findTargetEncounter(afterSession, encounterId);
	const monsters = getEncounterMonsters(encounter);
	if (!monsters || !encounter || !nextMonster) return null;
	const replacement = replaceTargetParticipants(
		monsters,
		nextMonster,
		targetInstanceId,
	);
	if (!replacement.changed) return null;
	encounter.monsters = replacement.projected;
	return createSessionChangeResource({
		campaignSlug,
		sessionFile,
		beforeSession,
		afterSession,
	});
}

function getFlowPath(payload: AnyRecord): AnyRecord {
	return (payload.path as AnyRecord) || {};
}

function isEncounterLocalFlowEnabled(
	payload: AnyRecord = {},
): string | false {
	const path = getFlowPath(payload);
	return (
		payload.historyMode === "encounter" &&
		asText(path.campaign) &&
		asText(path.session) &&
		asText(path.encounter)
	);
}

function getTargetInstanceId(
	payload: AnyRecord,
	customMonsterTarget: AnyRecord | null | undefined,
): string {
	return asText(payload.targetInstanceId || customMonsterTarget?.instanceId);
}

function createResponsePath(path: AnyRecord): {
	campaign: string;
	session: string;
	encounter: string;
} {
	return {
		campaign: asText(path.campaign),
		session: asText(path.session),
		encounter: asText(path.encounter),
	};
}

function createLocalChangeInput({
	path,
	targetInstanceId,
	customSession,
	changedMonster,
}: {
	path: AnyRecord;
	targetInstanceId: string;
	customSession: AnyRecord;
	changedMonster: AnyRecord | null;
}) {
	return {
		campaignSlug: asText(path.campaign),
		sessionFile: asText(path.session),
		encounterId: asText(path.encounter),
		targetInstanceId,
		beforeSession: customSession,
		nextMonster: changedMonster,
	};
}

async function createInvalidMonsterResponse(
	historyWriter: AnyRecord,
	payload: AnyRecord,
	generatedContent: AnyRecord,
): Promise<{ status: number; body: AnyRecord }> {
	const aiResponse = await historyWriter.saveFailed(
		payload,
		{ message: LOCAL_MONSTER_ERROR },
		400,
	);
	return {
		status: 400,
		body: {
			error: LOCAL_MONSTER_ERROR,
			generated: generatedContent,
			aiResponse,
		},
	};
}

function createSnapshotInput({
	payload,
	modelName,
	historyUserInstructions,
	responsePath,
	customContextData,
	responseLanguage,
	globalBasePrompt,
	imagePromptBasePrompt,
	campaignBasePrompt,
}: AnyRecord): AnyRecord {
	return {
		type: payload.type,
		modelName,
		userInstructions: historyUserInstructions,
		path: responsePath,
		attachedImages: payload.attachedImages,
		attachedFiles: payload.attachedFiles,
		parseAIResponse: true,
		shouldParseAIResponse: true,
		generateCharacters: false,
		generateNpcs: false,
		generateLocations: false,
		generateEncounters: false,
		generateCustomMonsters: false,
		entityScope: "custom-bestiary",
		contextConfig: null,
		contextData: customContextData,
		language: responseLanguage,
		globalBasePrompt,
		imagePromptBasePrompt,
		campaignBasePrompt,
	};
}

function createHistoryPayload({
	input,
	responsePath,
	localEncounterResource,
	flow,
}: {
	input: AnyRecord;
	responsePath: AnyRecord;
	localEncounterResource: AnyRecord;
	flow: EncounterLocalMonsterAiFlow;
}): AnyRecord {
	const responseResources = [localEncounterResource];
	return {
		text: flow.historyWriter.formatGeneratedContent(input.generatedContent),
		path: responsePath,
		type: "custom-monster",
		modelName: input.modelName,
		language: input.responseLanguage,
		userInstructions: input.historyUserInstructions,
		request: flow.historyWriter.buildRequestSnapshot(
			createSnapshotInput({ ...input, responsePath }),
		),
		retryPayload: flow.historyWriter.cloneRetryPayload(input.payload),
		changes: {
			resources: responseResources,
			summary: flow.buildAiChangeSummary(responseResources),
		},
		applyState: "draft",
		appliedAt: null,
	};
}

function createSuccessfulDraftResponse(
	generatedContent: AnyRecord,
	changedMonster: AnyRecord,
	aiResponse: unknown,
): { status: number; body: AnyRecord } {
	return {
		status: 200,
		body: {
			generated: {
				...generatedContent,
				monsters: [changedMonster],
			},
			draft: true,
			aiResponse,
		},
	};
}

async function executeCreateDraft(
	input: AnyRecord,
	flow: EncounterLocalMonsterAiFlow,
): Promise<{ status: number; body: AnyRecord }> {
	const path = getFlowPath(input.payload);
	const targetInstanceId = getTargetInstanceId(
		input.payload,
		input.customMonsterTarget,
	);
	const changedMonster = buildLocalEncounterMonsterFromOperation(
		input.generatedContent,
		input.customMonsterTarget,
	);
	const localEncounterResource = buildLocalEncounterMonsterSessionChange(
		createLocalChangeInput({
			path,
			targetInstanceId,
			customSession: input.customSession,
			changedMonster,
		}),
	);
	if (!changedMonster || !localEncounterResource) {
		return createInvalidMonsterResponse(
			flow.historyWriter,
			input.payload,
			input.generatedContent,
		);
	}
	const responsePath = createResponsePath(path);
	const historyPayload = createHistoryPayload({
		input,
		responsePath,
		localEncounterResource,
		flow,
	});
	const aiResponse = await flow.historyWriter.addResponse(historyPayload);
	return createSuccessfulDraftResponse(
		input.generatedContent,
		changedMonster,
		aiResponse,
	);
}

class EncounterLocalMonsterAiFlow {
	historyWriter: AnyRecord;
	buildAiChangeSummary: (resources: unknown[]) => unknown;

	constructor({
		historyWriter,
		buildAiChangeSummary,
	}: {
		historyWriter: AnyRecord;
		buildAiChangeSummary: (resources: unknown[]) => unknown;
	}) {
		this.historyWriter = historyWriter;
		this.buildAiChangeSummary = buildAiChangeSummary;
	}

	isEnabled(payload: AnyRecord = {}): string | false {
		return isEncounterLocalFlowEnabled(payload);
	}

	async createDraft({
		payload,
		generatedContent,
		customMonsterTarget,
		customSession,
		modelName,
		responseLanguage,
		historyUserInstructions,
		customContextData,
		globalBasePrompt,
		imagePromptBasePrompt,
		campaignBasePrompt,
	}: AnyRecord): Promise<{ status: number; body: AnyRecord }> {
		return executeCreateDraft(
			{
				payload,
				generatedContent,
				customMonsterTarget,
				customSession,
				modelName,
				responseLanguage,
				historyUserInstructions,
				customContextData,
				globalBasePrompt,
				imagePromptBasePrompt,
				campaignBasePrompt,
			},
			this,
		);
	}
}

export {
	EncounterLocalMonsterAiFlow,
	buildLocalEncounterMonsterSessionChange,
};

import { coerceAiText as asText } from "../../../ai/textUtils.ts";

const EXISTING_TARGET_OPERATIONS = new Set([
	"update",
	"delete",
	"updateNote",
	"deleteNote",
]);

const EXISTING_TARGET_FIELDS = ["id", "slug", "name", "targetClientId"] as const;

export interface CurrentTargets {
	path?: { encounter?: unknown } | null;
	sceneId?: unknown;
	customMonsterTarget?: {
		id?: unknown;
		name?: unknown;
		bestiaryRef?: { id?: unknown; name?: unknown } | null;
	} | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function hasExistingTarget(operation: Record<string, unknown>): boolean {
	return EXISTING_TARGET_FIELDS.some((field) => asText(operation[field]));
}

function assignEncounterTarget(
	operation: Record<string, unknown>,
	targets: CurrentTargets,
): void {
	const encounterId = targets.path?.encounter;
	if (encounterId) operation.id = encounterId;
}

function assignSceneTarget(
	operation: Record<string, unknown>,
	targets: CurrentTargets,
): void {
	if (targets.sceneId) operation.id = targets.sceneId;
}

function assignCustomMonsterTarget(
	operation: Record<string, unknown>,
	targets: CurrentTargets,
): void {
	if (!targets.customMonsterTarget) return;
	const id = asText(
		targets.customMonsterTarget.bestiaryRef?.id ??
			targets.customMonsterTarget.id,
	);
	if (id) {
		operation.id = id;
		return;
	}
	const name = asText(
		targets.customMonsterTarget.bestiaryRef?.name ||
			targets.customMonsterTarget.name,
	);
	if (name) operation.name = name;
}

const TARGET_COMMANDS = new Map<
	string,
	(operation: Record<string, unknown>, targets: CurrentTargets) => void
>([
	["encounter", assignEncounterTarget],
	["encounters", assignEncounterTarget],
	["scene", assignSceneTarget],
	["scenes", assignSceneTarget],
	["monster", assignCustomMonsterTarget],
	["custom-monster", assignCustomMonsterTarget],
	["custommonster", assignCustomMonsterTarget],
]);

function getTargetCommand(operation: Record<string, unknown>) {
	const op = asText(operation.op);
	const entity = asText(operation.entity).toLowerCase();
	if (!EXISTING_TARGET_OPERATIONS.has(op)) return null;
	if (hasExistingTarget(operation)) return null;
	return TARGET_COMMANDS.get(entity) || null;
}

function applyCurrentTarget(operation: unknown, targets: CurrentTargets): void {
	if (!isObject(operation)) return;
	const command = getTargetCommand(operation);
	if (command) command(operation, targets);
}

function createCurrentTargets(
	path: CurrentTargets["path"],
	sceneId: unknown,
	customMonsterTarget: CurrentTargets["customMonsterTarget"],
): CurrentTargets {
	return {
		path,
		sceneId,
		customMonsterTarget,
	};
}

export function fillCurrentTargetIds<T>(
	generatedContent: T,
	{ path, sceneId, customMonsterTarget }: CurrentTargets,
): T {
	const contentRecord = isObject(generatedContent) ? generatedContent : null;
	if (!Array.isArray(contentRecord?.operations)) return generatedContent;
	const targets = createCurrentTargets(path, sceneId, customMonsterTarget);
	for (const operation of contentRecord.operations) {
		applyCurrentTarget(operation, targets);
	}
	return generatedContent;
}

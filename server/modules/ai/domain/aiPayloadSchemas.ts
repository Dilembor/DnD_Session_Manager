import type {
	AiContractError,
	AiContractValidationOptions,
	AiContractValidationResult,
} from "./aiPayloadContracts.ts";
import type { HttpError } from "../../../shared/types.ts";

const ALLOWED_OPS = new Set([
	"create",
	"update",
	"delete",
	"appendNote",
	"updateNote",
	"deleteNote",
	"moveScope",
]);

const ALLOWED_ENTITIES = new Set([
	"campaign",
	"session",
	"character",
	"characters",
	"npc",
	"npcs",
	"location",
	"locations",
	"faction",
	"factions",
	"scene",
	"scenes",
	"encounter",
	"encounters",
	"encounter-creature",
	"encounter-board",
	"encounter-phase",
	"encounter-tile",
	"encounter-tracker",
	"encounter-combat-state",
	"monster",
	"custom-monster",
	"customMonster",
	"random-table",
	"randomTable",
	"random-tables",
	"encounter-template",
	"encounterTemplate",
	"encounter-templates",
]);

const TARGET_IDENTITY_KEYS = Object.freeze([
	"id",
	"slug",
	"name",
	"targetClientId",
] as const);
const TARGETED_OPERATION_NAMES = new Set(["update", "delete"]);
const NOTE_MUTATION_NAMES = new Set(["updateNote", "deleteNote"]);
const ENTITY_SCOPES = new Set(["campaign", "session"]);

interface OperationValidationContext {
	operation: Record<string, unknown>;
	path: string;
	errors: AiContractError[];
	options: AiContractValidationOptions;
	entity: string;
	implicitCampaignUpdate: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function hasText(value: unknown): boolean {
	return String(value || "").trim().length > 0;
}

function addError(errors: AiContractError[], path: string, message: string): void {
	errors.push({ path, message });
}

function normalizedEntityName(entity: unknown): string {
	const value = String(entity || "");
	if (["npc", "npcs"].includes(value)) return "npc";
	if (["location", "locations", "faction", "factions"].includes(value)) {
		return "location";
	}
	return value;
}

function requiresExplicitEntityScope(
	operation: Record<string, unknown>,
	options: AiContractValidationOptions = {},
): boolean {
	if (!options.requireExplicitEntityScope) return false;
	if (operation.op === "moveScope") return false;
	return ["npc", "location"].includes(normalizedEntityName(operation.entity));
}

const ENCOUNTER_SUB_ENTITIES = new Set([
	"encounter-board",
	"encounter-phase",
	"encounter-tile",
	"encounter-tracker",
	"encounter-combat-state",
]);

function hasTargetIdentity(operation: Record<string, unknown>): boolean {
	if (TARGET_IDENTITY_KEYS.some((key) => hasText(operation[key]))) return true;
	if (
		typeof operation.entity === "string" &&
		ENCOUNTER_SUB_ENTITIES.has(operation.entity) &&
		(hasText(operation.encounterId) || hasText(operation.encounterClientId))
	) {
		return true;
	}
	return false;
}

function isImplicitCampaignUpdate(operation: Record<string, unknown>, entity: string): boolean {
	return operation.op === "update" && (entity === "campaign" || ENCOUNTER_SUB_ENTITIES.has(entity));
}

function createOperationValidationContext(
	operation: Record<string, unknown>,
	index: number,
	errors: AiContractError[],
	options: AiContractValidationOptions,
): OperationValidationContext {
	const entity = String(operation.entity || "");
	return {
		operation,
		path: `operations[${index}]`,
		errors,
		options,
		entity,
		implicitCampaignUpdate: isImplicitCampaignUpdate(operation, entity),
	};
}

function validateAllowedOperation(context: OperationValidationContext): void {
	if (typeof context.operation.op === "string" && ALLOWED_OPS.has(context.operation.op)) return;
	addError(
		context.errors,
		`${context.path}.op`,
		`must be one of: ${[...ALLOWED_OPS].join(", ")}`,
	);
}

function validateAllowedEntity(context: OperationValidationContext): void {
	if (
		typeof context.operation.entity === "string" &&
		ALLOWED_ENTITIES.has(context.operation.entity)
	) {
		return;
	}
	addError(
		context.errors,
		`${context.path}.entity`,
		`must be one of: ${[...ALLOWED_ENTITIES].join(", ")}`,
	);
}

function validateExistingTargetIdentity(context: OperationValidationContext): void {
	if (
		typeof context.operation.op !== "string" ||
		!TARGETED_OPERATION_NAMES.has(context.operation.op)
	) {
		return;
	}
	if (context.implicitCampaignUpdate || hasTargetIdentity(context.operation)) {
		return;
	}
	addError(
		context.errors,
		context.path,
		"must identify an existing target by id, slug, or name",
	);
}

function validateCreatePayload(context: OperationValidationContext): void {
	if (context.operation.op !== "create") return;
	if (isObject(context.operation.data) || isObject(context.operation.value)) {
		return;
	}
	addError(
		context.errors,
		`${context.path}.data`,
		"must be an object for create operations",
	);
}

function validateUpdatePayload(context: OperationValidationContext): void {
	if (context.operation.op !== "update") return;
	if (isObject(context.operation.patch) || isObject(context.operation.data)) {
		return;
	}
	addError(
		context.errors,
		`${context.path}.patch`,
		"must be an object for update operations",
	);
}

function validateAppendNotePayload(context: OperationValidationContext): void {
	if (context.operation.op !== "appendNote") return;
	if (
		isObject(context.operation.note) ||
		isObject(context.operation.data) ||
		typeof context.operation.note === "string"
	) {
		return;
	}
	addError(
		context.errors,
		`${context.path}.note`,
		"must be a note object or string",
	);
}

function validateNoteMutationIdentity(context: OperationValidationContext): void {
	if (
		typeof context.operation.op !== "string" ||
		!NOTE_MUTATION_NAMES.has(context.operation.op)
	) {
		return;
	}
	if (hasText(context.operation.noteId)) return;
	addError(
		context.errors,
		`${context.path}.noteId`,
		"is required for note updates/deletes",
	);
}

function isMoveScopeOperation(context: OperationValidationContext): boolean {
	return context.operation.op === "moveScope";
}

function validateMoveScopeTarget(context: OperationValidationContext): void {
	if (!isMoveScopeOperation(context) || hasTargetIdentity(context.operation)) {
		return;
	}
	addError(
		context.errors,
		context.path,
		"must identify an existing target by id, slug, name, or targetClientId",
	);
}

function validateMoveScopeFrom(context: OperationValidationContext): void {
	if (!isMoveScopeOperation(context)) return;
	if (typeof context.operation.from === "string" && ENTITY_SCOPES.has(context.operation.from)) {
		return;
	}
	addError(context.errors, `${context.path}.from`, "must be campaign or session");
}

function validateMoveScopeTo(context: OperationValidationContext): void {
	if (!isMoveScopeOperation(context)) return;
	if (typeof context.operation.to === "string" && ENTITY_SCOPES.has(context.operation.to)) {
		return;
	}
	addError(context.errors, `${context.path}.to`, "must be campaign or session");
}

function validateRequiredEntityScope(context: OperationValidationContext): void {
	if (!requiresExplicitEntityScope(context.operation, context.options)) return;
	if (context.operation.scope !== undefined) return;
	addError(
		context.errors,
		`${context.path}.scope`,
		"is required in mixed entity scope mode",
	);
}

function validateSuppliedEntityScope(context: OperationValidationContext): void {
	if (context.operation.scope === undefined) return;
	if (typeof context.operation.scope === "string" && ENTITY_SCOPES.has(context.operation.scope)) {
		return;
	}
	addError(
		context.errors,
		`${context.path}.scope`,
		"must be campaign or session",
	);
}

const OPERATION_VALIDATORS = Object.freeze([
	validateAllowedOperation,
	validateAllowedEntity,
	validateExistingTargetIdentity,
	validateCreatePayload,
	validateUpdatePayload,
	validateAppendNotePayload,
	validateNoteMutationIdentity,
	validateMoveScopeTarget,
	validateMoveScopeFrom,
	validateMoveScopeTo,
	validateRequiredEntityScope,
	validateSuppliedEntityScope,
]);

function validateOperation(
	operation: unknown,
	index: number,
	errors: AiContractError[],
	options: AiContractValidationOptions = {},
): void {
	const path = `operations[${index}]`;
	if (!isObject(operation)) {
		addError(errors, path, "must be an object");
		return;
	}
	const context = createOperationValidationContext(
		operation,
		index,
		errors,
		options,
	);
	for (const validate of OPERATION_VALIDATORS) validate(context);
}

function invalidPayloadResult(): AiContractValidationResult {
	return {
		valid: false,
		errors: [{ path: "$", message: "must be an object" }],
	};
}

function validatePayloadVersion(payload: Record<string, unknown>, errors: AiContractError[]): void {
	if (payload.version !== 2) addError(errors, "version", "must be 2");
}

function validateOperations(
	operations: unknown[],
	errors: AiContractError[],
	options: AiContractValidationOptions,
): void {
	operations.forEach((operation, index) =>
		validateOperation(operation, index, errors, options),
	);
}

function validatePayloadOperations(
	payload: Record<string, unknown>,
	errors: AiContractError[],
	options: AiContractValidationOptions,
): void {
	if (!Array.isArray(payload.operations)) {
		addError(errors, "operations", "must be an array");
		return;
	}
	if (options.requireOperations === true && payload.operations.length === 0) {
		addError(errors, "operations", "must not be empty");
		return;
	}
	validateOperations(payload.operations, errors, options);
}

function validationResult(errors: AiContractError[]): AiContractValidationResult {
	return {
		valid: errors.length === 0,
		errors,
	};
}

export function validateAiGeneratedContent(
	payload: unknown,
	options: AiContractValidationOptions = {},
): AiContractValidationResult {
	if (!isObject(payload)) return invalidPayloadResult();
	const errors: AiContractError[] = [];
	validatePayloadVersion(payload, errors);
	validatePayloadOperations(payload, errors, options);
	return validationResult(errors);
}

export function assertAiGeneratedContentContract(
	payload: unknown,
	options: AiContractValidationOptions = {},
): AiContractValidationResult {
	const result = validateAiGeneratedContent(payload, options);
	if (result.valid) return result;

	const error: HttpError = new Error(
		`AI response does not match expected operations schema: ${result.errors
			.map((entry) => `${entry.path} ${entry.message}`)
			.join("; ")}`,
	);
	error.status = 400;
	error.details = result.errors;
	throw error;
}

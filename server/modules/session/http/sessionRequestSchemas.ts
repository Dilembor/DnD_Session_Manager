import { type ValidationIssue } from "../../../http/requestValidation.ts";
import {
	requireObject,
	validateOptionalNonEmptyString,
	validateOrderMap,
} from "../../../http/requestSchemaUtils.ts";

export function validateSessionMutation(value: unknown, path = "body"): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	validateOptionalNonEmptyString(value.name, `${path}.name`, issues);
	if (
		value.data !== undefined &&
		!requireObject(value.data, `${path}.data`, issues)
	) {
		return issues;
	}
	if (value.data && typeof value.data === "object") {
		const data = value.data as Record<string, unknown>;
		for (const field of ["notes", "scenes", "encounters", "npcs", "locations"]) {
			if (data[field] !== undefined && !Array.isArray(data[field])) {
				issues.push({ path: `${path}.data.${field}`, code: "invalid_type", message: "Expected an array." });
			}
		}
	}
	return issues;
}

export function validateSessionReorder(value: unknown, path = "body"): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	validateOrderMap(value.orders, `${path}.orders`, issues);
	return issues;
}

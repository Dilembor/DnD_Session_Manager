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
	return issues;
}

export function validateSessionReorder(value: unknown, path = "body"): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	validateOrderMap(value.orders, `${path}.orders`, issues);
	return issues;
}

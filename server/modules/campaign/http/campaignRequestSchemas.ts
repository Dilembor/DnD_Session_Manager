import { validationIssue, type ValidationIssue } from "../../../http/requestValidation.ts";
import {
	requireObject,
	validateOptionalNonEmptyString,
	validateOrderMap,
} from "../../../http/requestSchemaUtils.ts";

export function validateCampaignCreate(value: unknown, path = "body"): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	validateOptionalNonEmptyString(value.name, `${path}.name`, issues);
	if (value.name === undefined) {
		issues.push(
			validationIssue(
				`${path}.name`,
				"Campaign name is required.",
				"required",
			),
		);
	}
	return issues;
}

export function validateCampaignPatch(value: unknown, path = "body"): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	validateOptionalNonEmptyString(value.name, `${path}.name`, issues);
	return issues;
}

export function validateEntityMove(value: unknown, path = "body"): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	requireObject(value, path, issues);
	return issues;
}

export function validateReorderRequest(value: unknown, path = "body"): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	validateOrderMap(value.orders, `${path}.orders`, issues);
	return issues;
}

import { validationIssue, type ValidationIssue } from "./requestValidation.ts";

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(
		value &&
			typeof value === "object" &&
			!Array.isArray(value),
	);
}

export function requireObject(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): value is Record<string, unknown> {
	if (isPlainObject(value)) return true;
	issues.push(
		validationIssue(
			path,
			"Expected an object.",
			"invalid_type",
		),
	);
	return false;
}

export function validateOptionalNonEmptyString(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): void {
	if (value === undefined) return;
	if (typeof value === "string" && value.trim()) return;
	issues.push(
		validationIssue(
			path,
			"Expected a non-empty string.",
			"invalid_string",
		),
	);
}

export function validateOrderMap(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!requireObject(value, path, issues)) return;
	for (const [key, order] of Object.entries(value)) {
		if (
			typeof order !== "number" ||
			!Number.isInteger(order) ||
			order < 0
		) {
			issues.push(
				validationIssue(
					`${path}.${key}`,
					"Order must be a non-negative integer.",
					"invalid_order",
				),
			);
		}
	}
}

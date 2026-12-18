import { validationIssue, type ValidationIssue } from "../../../http/requestValidation.ts";
import { requireObject } from "../../../http/requestSchemaUtils.ts";

export function validateHistoryRestoreRequest(
	value: unknown,
	path = "body",
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	if (value.expectedRevision === undefined) {
		issues.push(
			validationIssue(
				`${path}.expectedRevision`,
				"Expected history revision is required.",
				"required",
			),
		);
		return issues;
	}
	if (
		typeof value.expectedRevision !== "number" ||
		!Number.isSafeInteger(value.expectedRevision) ||
		value.expectedRevision < 0
	) {
		issues.push(
			validationIssue(
				`${path}.expectedRevision`,
				"Expected history revision must be a non-negative integer.",
				"invalid_revision",
			),
		);
	}
	return issues;
}

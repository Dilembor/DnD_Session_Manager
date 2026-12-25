import { type ValidationIssue } from "../../../http/requestValidation.ts";
import {
	requireObject,
	validateOptionalNonEmptyString,
} from "../../../http/requestSchemaUtils.ts";

function validateStringArray(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!Array.isArray(value)) {
		issues.push({
			path,
			code: "invalid_type",
			message: "Expected an array of strings.",
		});
		return;
	}
	for (let index = 0; index < value.length; index += 1) {
		if (typeof value[index] !== "string") {
			issues.push({
				path: `${path}[${index}]`,
				code: "invalid_type",
				message: "Expected a string.",
			});
		}
	}
}

export function validateRandomTableCreate(
	value: unknown,
	path = "body",
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	if (typeof value.name !== "string" || !value.name.trim()) {
		issues.push({
			path: `${path}.name`,
			code: "required",
			message: "Table name is required.",
		});
	}
	if (value.items !== undefined) {
		validateStringArray(value.items, `${path}.items`, issues);
	}
	return issues;
}

export function validateRandomTableUpdate(
	value: unknown,
	path = "body",
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	validateOptionalNonEmptyString(value.name, `${path}.name`, issues);
	if (value.items !== undefined) {
		validateStringArray(value.items, `${path}.items`, issues);
	}
	return issues;
}

export function validateRandomTableReorder(
	value: unknown,
	path = "body",
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	validateStringArray(value.ids, `${path}.ids`, issues);
	return issues;
}

export function validateRandomTableReplaceAll(
	value: unknown,
	path = "body",
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	if (!Array.isArray(value.tables)) {
		issues.push({
			path: `${path}.tables`,
			code: "invalid_type",
			message: "Expected an array of tables.",
		});
		return issues;
	}
	for (let index = 0; index < value.tables.length; index += 1) {
		const entryPath = `${path}.tables[${index}]`;
		const entry = value.tables[index];
		if (!requireObject(entry, entryPath, issues)) continue;
		if (typeof entry.id !== "string" || !entry.id.trim()) {
			issues.push({
				path: `${entryPath}.id`,
				code: "required",
				message: "Table ID is required.",
			});
		}
		if (typeof entry.name !== "string" || !entry.name.trim()) {
			issues.push({
				path: `${entryPath}.name`,
				code: "required",
				message: "Table name is required.",
			});
		}
		validateStringArray(entry.items, `${entryPath}.items`, issues);
	}
	return issues;
}

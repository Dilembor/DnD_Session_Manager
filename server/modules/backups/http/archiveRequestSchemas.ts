import { validationIssue, type ValidationIssue } from "../../../http/requestValidation.ts";
import { isPlainObject, requireObject } from "../../../http/requestSchemaUtils.ts";

const ENTITY_TYPES = ["characters", "npc", "locations"] as const;
const PARTIAL_ARCHIVE_SECTIONS = Object.freeze([
	"sessions",
	"npc",
	"locations",
	"images",
	"aiHistory",
] as const);

function validateOptionalArray(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): value is unknown[] | undefined {
	if (value === undefined) return true;
	if (Array.isArray(value)) return true;
	issues.push(
		validationIssue(
			path,
			"Expected an array.",
			"invalid_type",
		),
	);
	return false;
}

function validateObjectArray(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!validateOptionalArray(value, path, issues)) return;
	if (value === undefined) return;
	value.forEach((item, index) => {
		requireObject(item, `${path}[${index}]`, issues);
	});
}

function validateCampaignBundle(value: unknown, path = "body"): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;

	if (!requireObject(value.meta, `${path}.meta`, issues)) {
		return issues;
	}
	if (
		typeof value.meta.name !== "string" ||
		!value.meta.name.trim()
	) {
		issues.push(
			validationIssue(
				`${path}.meta.name`,
				"Campaign name is required.",
				"required",
			),
		);
	}

	validateObjectArray(value.sessions, `${path}.sessions`, issues);
	if (Array.isArray(value.sessions)) {
		value.sessions.forEach((session, index) => {
			if (
				isPlainObject(session) &&
				session.content !== undefined &&
				!isPlainObject(session.content)
			) {
				issues.push(
					validationIssue(
						`${path}.sessions[${index}].content`,
						"Expected an object.",
						"invalid_type",
					),
				);
			}
		});
	}

	if (
		value.entities !== undefined &&
		!requireObject(value.entities, `${path}.entities`, issues)
	) {
		return issues;
	}
	if (isPlainObject(value.entities)) {
		for (const type of ENTITY_TYPES) {
			validateObjectArray(
				value.entities[type],
				`${path}.entities.${type}`,
				issues,
			);
		}
	}
	validateObjectArray(
		value.aiResponses,
		`${path}.aiResponses`,
		issues,
	);
	if (Array.isArray(value.aiResponses)) {
		value.aiResponses.forEach((entry, index) => {
			if (!isPlainObject(entry) || entry.changes === undefined) return;
			if (!requireObject(entry.changes, `${path}.aiResponses[${index}].changes`, issues)) {
				return;
			}
			validateObjectArray(
				entry.changes.resources,
				`${path}.aiResponses[${index}].changes.resources`,
				issues,
			);
		});
	}
	validateObjectArray(value.aiChats, `${path}.aiChats`, issues);
	return issues;
}

function validateArchiveImages(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): void {
	validateOptionalArray(value, path, issues);
}

function validateApplicationData(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): void {
	if (value === undefined) return;
	if (!requireObject(value, path, issues)) return;
	if (value.settings !== undefined) {
		requireObject(value.settings, `${path}.settings`, issues);
	}
	if (value.customBestiary !== undefined) {
		requireObject(value.customBestiary, `${path}.customBestiary`, issues);
	}
	validateOptionalArray(value.favorites, `${path}.favorites`, issues);
	validateOptionalArray(
		value.bestiaryAiResponses,
		`${path}.bestiaryAiResponses`,
		issues,
	);
	validateObjectArray(
		value.bestiaryAiChats,
		`${path}.bestiaryAiChats`,
		issues,
	);
	validateArchiveImages(value.images, `${path}.images`, issues);
}

function validateCampaignArchiveBundle(value: unknown, path = "archive"): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	const bundle = isPlainObject(value.bundle) ? value.bundle : value;
	issues.push(
		...validateCampaignBundle(
			bundle,
			isPlainObject(value.bundle) ? `${path}.bundle` : path,
		),
	);
	if (isPlainObject(value.bundle) || value.images !== undefined) {
		validateArchiveImages(value.images, `${path}.images`, issues);
	}
	validateObjectArray(value.aiChats, `${path}.aiChats`, issues);
	return issues;
}

function campaignBundlesFromEnvelope(value: unknown): unknown[] {
	if (Array.isArray(value)) return value;
	if (isPlainObject(value) && Array.isArray(value.campaigns)) return value.campaigns;
	return [value];
}

export function validateCampaignBundleCollection(
	value: unknown,
	path = "body",
): ValidationIssue[] {
	const bundles = Array.isArray(value) ? value : [value];
	if (bundles.length === 0) {
		return [
			validationIssue(
				path,
				"At least one campaign bundle is required.",
				"min_items",
			),
		];
	}
	return bundles.flatMap((bundle, index) =>
		validateCampaignBundle(
			bundle,
			Array.isArray(value) ? `${path}[${index}]` : path,
		),
	);
}

export function validateCampaignArchiveEnvelope(
	value: unknown,
	path = "archive",
): ValidationIssue[] {
	const campaigns = campaignBundlesFromEnvelope(value);
	const issues: ValidationIssue[] = [];
	const applicationData = isPlainObject(value) ? value.applicationData : undefined;
	if (campaigns.length === 0) {
		if (!isPlainObject(applicationData)) {
			issues.push(validationIssue(
				path,
				"At least one campaign archive is required.",
				"min_items",
			));
		}
	}
	issues.push(
		...campaigns.flatMap((bundle, index) =>
			validateCampaignArchiveBundle(
				bundle,
				campaigns.length > 1
					? `${path}.campaigns[${index}]`
					: path,
			),
		),
	);
	validateApplicationData(applicationData, `${path}.applicationData`, issues);
	return issues;
}

export function validatePartialArchiveBundle(
	value: unknown,
	path = "archive",
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!requireObject(value, path, issues)) return issues;
	if (!requireObject(value.bundle, `${path}.bundle`, issues)) {
		return issues;
	}
	issues.push(
		...validateCampaignBundle(value.bundle, `${path}.bundle`),
	);
	if (!Array.isArray(value.sections) || value.sections.length === 0) {
		issues.push(
			validationIssue(
				`${path}.sections`,
				"At least one partial archive section is required.",
				"min_items",
			),
		);
	} else {
		value.sections.forEach((section, index) => {
			if (!PARTIAL_ARCHIVE_SECTIONS.includes(section as (typeof PARTIAL_ARCHIVE_SECTIONS)[number])) {
				issues.push(
					validationIssue(
						`${path}.sections[${index}]`,
						`Unknown partial archive section: ${String(section)}.`,
						"invalid_enum",
					),
				);
			}
		});
	}
	validateArchiveImages(value.images, `${path}.images`, issues);
	return issues;
}

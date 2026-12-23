import { lookupSource } from "../../../shared/lib/index.js";

export function getSourceFullName(source: unknown): string {
	const normalized = String(source || "").trim();
	if (!normalized) return "";
	if (normalized.toUpperCase() === "CUSTOM") return "Custom creatures";
	return lookupSource(normalized)?.name.trim() || normalized;
}

export interface SourceLabelOptions {
	includeCode?: boolean;
}

export function formatSourceLabel(
	source: unknown,
	{ includeCode = true }: SourceLabelOptions = {},
): string {
	const normalized = String(source || "").trim();
	if (!normalized) return "";
	const fullName = getSourceFullName(normalized);
	if (!includeCode || fullName.toUpperCase() === normalized.toUpperCase()) {
		return fullName;
	}
	return `${fullName} (${normalized.toUpperCase()})`;
}

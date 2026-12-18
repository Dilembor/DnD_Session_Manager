import { coerceAiText as asText } from "./textUtils.ts";

export interface DisplayableEntity {
	firstName?: unknown;
	first_name?: unknown;
	lastName?: unknown;
	last_name?: unknown;
	name?: unknown;
	title?: unknown;
}

export function getCharacterDisplayName(entity: DisplayableEntity = {}): string {
	const firstName = asText(entity.firstName || entity.first_name);
	const lastName = asText(entity.lastName || entity.last_name);
	const combined = `${firstName} ${lastName}`.trim();
	if (combined) return combined;
	return asText(entity.name || entity.title);
}

export function getLocationDisplayName(entity: DisplayableEntity = {}): string {
	return asText(entity.name || entity.title);
}

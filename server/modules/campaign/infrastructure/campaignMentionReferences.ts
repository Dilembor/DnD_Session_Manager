export function normalizeMentionName(value: unknown): string {
	return String(value || "")
		.trim()
		.replace(/\s+/g, " ")
		.toLowerCase();
}

function getMentionDisplayName(value: unknown): string {
	return String(value || "")
		.trim()
		.replace(/\s+/g, " ");
}

export function replaceBracketedMentionNames<T>(
	value: T,
	oldName: unknown,
	newName: unknown,
): T {
	if (typeof value !== "string") return value;
	const normalizedOldName = normalizeMentionName(oldName);
	const nextName = getMentionDisplayName(newName);
	if (!normalizedOldName || !nextName) return value;

	return value.replace(/\[([^[\]]+)\]/g, (fullMatch, rawName: string) => {
		if (normalizeMentionName(rawName) !== normalizedOldName) return fullMatch;
		return `[${nextName}]`;
	}) as T;
}

function replaceMentionsInArray(
	value: unknown[],
	oldName: unknown,
	newName: unknown,
): unknown[] {
	return value.map((item) => replaceMentionsInValue(item, oldName, newName));
}

function replaceMentionsInObject(
	value: Record<string, unknown>,
	oldName: unknown,
	newName: unknown,
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(value).map(([key, item]) => [
			key,
			replaceMentionsInValue(item, oldName, newName),
		]),
	);
}

function replaceMentionsInNonStringValue<T>(
	value: T,
	oldName: unknown,
	newName: unknown,
): T {
	if (Array.isArray(value)) {
		return replaceMentionsInArray(value, oldName, newName) as T;
	}
	if (!value) return value;
	if (typeof value === "object") {
		return replaceMentionsInObject(value as Record<string, unknown>, oldName, newName) as T;
	}
	return value;
}

export function replaceMentionsInValue<T>(
	value: T,
	oldName: unknown,
	newName: unknown,
): T {
	if (typeof value === "string") {
		return replaceBracketedMentionNames(value, oldName, newName);
	}
	return replaceMentionsInNonStringValue(value, oldName, newName);
}

function shouldSkipMentionReferenceUpdate(oldName: unknown, newName: unknown): boolean {
	if (!normalizeMentionName(oldName)) return true;
	if (!String(newName || "").trim()) return true;
	return normalizeMentionName(oldName) === normalizeMentionName(newName);
}

function hasMentionReferenceChanges(currentValue: unknown, nextValue: unknown): boolean {
	const nextSerialized = JSON.stringify(nextValue);
	const currentSerialized = JSON.stringify(currentValue);
	return nextSerialized !== currentSerialized;
}

async function updateJsonMentionReferences({
	currentValue,
	oldName,
	newName,
	write,
}: {
	currentValue: unknown;
	oldName: unknown;
	newName: unknown;
	write: (nextValue: unknown) => Promise<unknown>;
}): Promise<void> {
	const nextValue = replaceMentionsInValue(currentValue, oldName, newName);
	if (!hasMentionReferenceChanges(currentValue, nextValue)) return;
	await write(nextValue);
}

export interface CampaignMentionReferenceUpdaterDeps {
	entityTypes: readonly string[];
	campaignMetaPath: (slug: string) => string;
	exists: (targetPath: string) => Promise<boolean>;
	readJson: (targetPath: string) => Promise<unknown>;
	writeJson: (targetPath: string, value: unknown) => Promise<unknown>;
	listEntities: (campaignSlug: string, type: string) => Promise<Array<Record<string, unknown>>>;
	writeEntity: (
		campaignSlug: string,
		type: string,
		entitySlug: string,
		value: Record<string, unknown>,
	) => Promise<unknown>;
	listSessions: (campaignSlug: string) => Promise<Array<{ fileName: string }>>;
	sessionPath: (campaignSlug: string, fileName: string) => string;
}

export function createCampaignMentionReferenceUpdater({
	entityTypes,
	campaignMetaPath,
	exists,
	readJson,
	writeJson,
	listEntities,
	writeEntity,
	listSessions,
	sessionPath,
}: CampaignMentionReferenceUpdaterDeps) {
	return async function updateCampaignMentionReferences(
		campaignSlug: string,
		oldName: string,
		newName: string,
	): Promise<void> {
		if (shouldSkipMentionReferenceUpdate(oldName, newName)) return;

		const metaPath = campaignMetaPath(campaignSlug);
		if (await exists(metaPath)) {
			const meta = await readJson(metaPath);
			await updateJsonMentionReferences({
				currentValue: meta,
				oldName,
				newName,
				write: (nextMeta) => writeJson(metaPath, nextMeta),
			});
		}

		for (const type of entityTypes) {
			const entities = await listEntities(campaignSlug, type);
			for (const entity of entities) {
				await updateJsonMentionReferences({
					currentValue: entity,
					oldName,
					newName,
					write: (nextEntity) =>
						writeEntity(
							campaignSlug,
							type,
							String(entity.slug),
							nextEntity as Record<string, unknown>,
						),
				});
			}
		}

		const sessions = await listSessions(campaignSlug);
		for (const session of sessions) {
			const filePath = sessionPath(campaignSlug, session.fileName);
			const sessionData = await readJson(filePath);
			await updateJsonMentionReferences({
				currentValue: sessionData,
				oldName,
				newName,
				write: (nextSessionData) => writeJson(filePath, nextSessionData),
			});
		}
	};
}

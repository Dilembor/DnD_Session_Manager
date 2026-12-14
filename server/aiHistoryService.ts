const TEXT_SCALAR_TYPES = new Set(["string", "number", "bigint", "boolean"]);

const PARSING_OPTION_SUMMARIES: ReadonlyArray<[string, string]> = [
	["characterGeneration", "characters"],
	["npcGeneration", "npcs"],
	["locationGeneration", "locations"],
	["encounterGeneration", "encounters"],
	["customMonsterGeneration", "custom-monsters"],
];

const BASE_PROMPT_SUMMARIES: ReadonlyArray<[string, string]> = [
	["globalBasePrompt", "global-base-prompt: on"],
	["imagePromptBasePrompt", "image-base-prompt: on"],
	["campaignBasePrompt", "campaign-base-prompt: on"],
];

type AnyRecord = Record<string, unknown>;

function asText(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (!TEXT_SCALAR_TYPES.has(typeof value)) return "";
	return String(value).trim();
}

function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function isContextListIncluded(contextConfig: unknown): boolean {
	if (!contextConfig) return false;
	if (contextConfig === true) return true;
	if (typeof contextConfig !== "object") return Boolean(contextConfig);
	return (contextConfig as { included?: unknown }).included !== false;
}

function getAiRequestMode(type: unknown, path: AnyRecord = {}): unknown {
	if (type) return type;
	if (path.encounter) return "encounter";
	if (path.session) return "session";
	return "campaign";
}

function appendBooleanSummaries(
	parts: string[],
	options: AnyRecord,
	summaries: ReadonlyArray<[string, string]>,
): void {
	summaries.forEach(([key, label]) => {
		parts.push(`${label}: ${options[key] ? "on" : "off"}`);
	});
}

function appendParsingSummaries(parts: string[], options: AnyRecord): void {
	if (!options.responseParsing) return;
	if (Object.prototype.hasOwnProperty.call(options, "creatureEditing")) {
		parts.push(`creatures: ${options.creatureEditing ? "on" : "off"}`);
	}
	appendBooleanSummaries(parts, options, PARSING_OPTION_SUMMARIES);
}

function appendSummaryWhen(
	parts: string[],
	condition: unknown,
	summary: string,
): void {
	if (condition) parts.push(summary);
}

function formatImageTargetSummary(imageTarget: AnyRecord): string {
	return [imageTarget.type, imageTarget.name].filter(Boolean).join(": ");
}

function appendImageTargetSummary(parts: string[], imageTarget: unknown): void {
	if (!imageTarget || typeof imageTarget !== "object") return;
	parts.push(
		`image-target: ${formatImageTargetSummary(imageTarget as AnyRecord)}`,
	);
}

function buildAiOptionsSummary(options: AnyRecord): string {
	const parts = [
		`mode: ${options.mode}`,
		`parse: ${options.responseParsing ? "on" : "off"}`,
		`context: ${options.contextEnabled ? "on" : "off"}`,
	];
	appendParsingSummaries(parts, options);
	appendSummaryWhen(parts, options.modelName, `model: ${options.modelName}`);
	appendSummaryWhen(parts, options.sceneId, `scene: ${options.sceneId}`);
	appendImageTargetSummary(parts, options.imageTarget);
	BASE_PROMPT_SUMMARIES.forEach(([key, summary]) => {
		appendSummaryWhen(parts, options[key], summary);
	});
	return parts.join("; ");
}

function createDisabledContextSummary() {
	return {
		enabled: false,
		campaignNotes: 0,
		campaignCharacters: 0,
		campaignNpcs: 0,
		campaignLocations: 0,
		sessions: 0,
		scenes: 0,
		summary: "context: off",
	};
}

function countCampaignCollection(contextData: AnyRecord, key: string): number {
	const campaign = contextData.campaign as AnyRecord | undefined;
	return asArray(campaign?.[key]).length;
}

function countSessionScenes(session: unknown): number {
	const data = (session as AnyRecord | undefined)?.data as
		| AnyRecord
		| undefined;
	return asArray(data?.scenes).length;
}

type ContextCounts = {
	campaignNotes: number;
	campaignCharacters: number;
	campaignNpcs: number;
	campaignLocations: number;
	sessions: number;
	scenes: number;
};

function projectContextCounts(contextData: AnyRecord): ContextCounts {
	const sessions = asArray(contextData.sessions);
	return {
		campaignNotes: countCampaignCollection(contextData, "notes"),
		campaignCharacters: countCampaignCollection(contextData, "characters"),
		campaignNpcs: countCampaignCollection(contextData, "npcs"),
		campaignLocations: countCampaignCollection(contextData, "locations"),
		sessions: sessions.length,
		scenes: sessions.reduce(
			(total: number, session) => total + countSessionScenes(session),
			0,
		),
	};
}

function includesCampaignNotes(contextConfig: AnyRecord): boolean {
	return Boolean(contextConfig.campaignNotes);
}

function includesCampaignCharacters(contextConfig: AnyRecord): boolean {
	return isContextListIncluded(contextConfig.campaignCharacters);
}

function includesCampaignNpcs(contextConfig: AnyRecord): boolean {
	const npcConfig = contextConfig.campaignNpcs;
	return (
		isContextListIncluded(npcConfig) ||
		(npcConfig === undefined && includesCampaignCharacters(contextConfig))
	);
}

function includesCampaignLocations(contextConfig: AnyRecord): boolean {
	return isContextListIncluded(contextConfig.campaignLocations);
}

function includesSessions(
	_contextConfig: AnyRecord,
	counts: ContextCounts,
): boolean {
	return Boolean(counts.sessions);
}

function includesScenes(
	_contextConfig: AnyRecord,
	counts: ContextCounts,
): boolean {
	return Boolean(counts.scenes);
}

type ContextSummaryPolicy = [
	(contextConfig: AnyRecord, counts: ContextCounts) => boolean,
	string,
	keyof ContextCounts,
];

const CONTEXT_SUMMARY_POLICIES: ContextSummaryPolicy[] = [
	[includesCampaignNotes, "notes", "campaignNotes"],
	[includesCampaignCharacters, "characters", "campaignCharacters"],
	[includesCampaignNpcs, "npcs", "campaignNpcs"],
	[includesCampaignLocations, "locations", "campaignLocations"],
	[includesSessions, "sessions", "sessions"],
	[includesScenes, "scenes", "scenes"],
];

function appendContextSummaryPart(
	parts: string[],
	contextConfig: AnyRecord,
	counts: ContextCounts,
	policy: ContextSummaryPolicy,
): void {
	const [isIncluded, label, countKey] = policy;
	if (isIncluded(contextConfig, counts)) {
		parts.push(`${label}: ${counts[countKey]}`);
	}
}

function buildEnabledContextSummary(
	contextConfig: AnyRecord,
	counts: ContextCounts,
) {
	const parts: string[] = [];
	CONTEXT_SUMMARY_POLICIES.forEach((policy) => {
		appendContextSummaryPart(parts, contextConfig, counts, policy);
	});
	return {
		enabled: true,
		...counts,
		summary: parts.length ? `context: ${parts.join(", ")}` : "context: empty",
	};
}

function buildAiContextSummary(
	contextConfig: AnyRecord | null | undefined,
	contextData: AnyRecord = {},
) {
	if (!contextConfig) return createDisabledContextSummary();
	return buildEnabledContextSummary(
		contextConfig,
		projectContextCounts(contextData),
	);
}

function projectImageTarget(imageTarget: unknown) {
	if (!imageTarget || typeof imageTarget !== "object") return null;
	const rec = imageTarget as AnyRecord;
	return {
		type: asText(rec.type),
		name: asText(rec.name),
	};
}

function buildSnapshotOptions(input: AnyRecord): AnyRecord {
	const mode = getAiRequestMode(input.type, input.path as AnyRecord | undefined);
	return {
		mode,
		modelName: input.modelName || null,
		language: input.language,
		responseParsing: Boolean(input.shouldParseAIResponse),
		requestedResponseParsing: Boolean(input.parseAIResponse),
		...(mode === "encounter"
			? { creatureEditing: Boolean(input.editEncounterCreatures) }
			: {}),
		characterGeneration: Boolean(input.generateCharacters),
		npcGeneration: Boolean(input.generateNpcs),
		locationGeneration: Boolean(input.generateLocations),
		encounterGeneration: Boolean(input.generateEncounters),
		customMonsterGeneration: Boolean(input.generateCustomMonsters),
		contextEnabled: Boolean(input.contextConfig),
		globalBasePrompt: Boolean(asText(input.globalBasePrompt)),
		imagePromptBasePrompt: Boolean(asText(input.imagePromptBasePrompt)),
		campaignBasePrompt: Boolean(asText(input.campaignBasePrompt)),
		sceneId: input.sceneId || null,
		imageTarget: projectImageTarget(input.imageTarget),
	};
}

function assignTextProperty(
	target: AnyRecord,
	key: string,
	value: unknown,
): void {
	const text = asText(value);
	if (text) target[key] = text;
}

function projectImageAttachment(image: unknown): AnyRecord {
	const rec = (image || {}) as AnyRecord;
	const attachment: AnyRecord = {};
	assignTextProperty(attachment, "name", rec.name);
	assignTextProperty(attachment, "url", rec.url);
	return attachment;
}

function hasImageAttachmentContent(image: AnyRecord): boolean {
	return Boolean(image.name || image.url);
}

function projectFileAttachment(file: unknown): AnyRecord {
	const rec = (file || {}) as AnyRecord;
	return { name: asText(rec.name) };
}

function hasFileAttachmentContent(file: AnyRecord): boolean {
	return Boolean(file.name);
}

function projectAttachmentList(
	values: unknown,
	projectItem: (item: unknown) => AnyRecord,
	hasContent: (item: AnyRecord) => boolean,
): AnyRecord[] {
	return asArray(values).map(projectItem).filter(hasContent);
}

function addAttachmentList(
	attachments: AnyRecord,
	key: string,
	values: AnyRecord[],
): void {
	if (values.length > 0) attachments[key] = values;
}

function buildSnapshotAttachments(
	attachedImages: unknown,
	attachedFiles: unknown,
): AnyRecord {
	const attachments: AnyRecord = {};
	addAttachmentList(
		attachments,
		"images",
		projectAttachmentList(
			attachedImages,
			projectImageAttachment,
			hasImageAttachmentContent,
		),
	);
	addAttachmentList(
		attachments,
		"files",
		projectAttachmentList(
			attachedFiles,
			projectFileAttachment,
			hasFileAttachmentContent,
		),
	);
	return attachments;
}

function addAttachments(snapshot: AnyRecord, attachments: AnyRecord): void {
	if (Object.keys(attachments).length > 0) snapshot.attachments = attachments;
}

export function buildAiRequestSnapshot(input: AnyRecord) {
	const options = buildSnapshotOptions(input);
	const context = buildAiContextSummary(
		input.contextConfig as AnyRecord | null | undefined,
		(input.contextData as AnyRecord | undefined) || {},
	);
	const snapshot: AnyRecord = {
		userInstructions: asText(input.userInstructions),
		options,
		optionsSummary: buildAiOptionsSummary(options),
		context,
		contextSummary: context.summary,
	};
	addAttachments(
		snapshot,
		buildSnapshotAttachments(input.attachedImages, input.attachedFiles),
	);
	return snapshot;
}

export function formatGeneratedContentForHistory(
	generatedContent: unknown,
): string {
	if (typeof generatedContent === "string") return generatedContent;
	return [
		"Parsed AI response",
		"",
		"```json",
		JSON.stringify(generatedContent ?? null, null, 2),
		"```",
	].join("\n");
}

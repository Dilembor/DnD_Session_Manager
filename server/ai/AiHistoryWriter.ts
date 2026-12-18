import storage from "../storage.ts";
import {
	buildAiRequestSnapshot,
	formatGeneratedContentForHistory,
} from "../aiHistoryService.ts";
import {
	saveDraftParsedAiResponse,
	saveParsedAiResponse,
} from "../aiResponseHistoryService.ts";
import { coerceAiText as asText } from "./textUtils.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRecord = Record<string, any>;

function getFailedErrorValue(error: unknown): unknown {
	if (!error || typeof error !== "object") return undefined;
	const err = error as AnyRecord;
	return err.message || err.error;
}

function getFailedErrorMessage(error: unknown): string {
	return asText(getFailedErrorValue(error)) || "AI request failed.";
}

function getFailedStatusLine(status: number | null): string | null {
	return status ? `Status: ${status}` : null;
}

function getFailedAiResponseText(
	error: unknown,
	status: number | null = null,
): string {
	return [
		"AI request failed",
		"",
		getFailedStatusLine(status),
		getFailedErrorMessage(error),
	]
		.filter(Boolean)
		.join("\n");
}

function getRetryImageFields(image: AnyRecord): Array<[string, string | number]> {
	return [
		["name", asText(image.name)],
		["url", asText(image.url)],
		["mimeType", asText(image.mimeType)],
		["sizeBytes", Number(image.sizeBytes) || 0],
	];
}

function hasRetryImageField(
	fields: Array<[string, string | number]>,
): boolean {
	return fields.some(([, value]) => Boolean(value));
}

function compactRetryFields(
	fields: Array<[string, string | number]>,
): AnyRecord {
	return Object.fromEntries(fields.filter(([, value]) => Boolean(value)));
}

function isRetryAttachment(value: unknown): value is AnyRecord {
	return Boolean(value) && typeof value === "object";
}

function shouldKeepRetryImage(
	fields: Array<[string, string | number]>,
	image: AnyRecord,
): boolean {
	return hasRetryImageField(fields) || Boolean(image.data);
}

function createRetryImage(
	fields: Array<[string, string | number]>,
	image: AnyRecord,
): AnyRecord {
	const projected = compactRetryFields(fields);
	if (image.data) projected.omittedData = true;
	return projected;
}

function projectRetryImage(image: unknown): AnyRecord | null {
	if (!isRetryAttachment(image)) return null;
	const fields = getRetryImageFields(image);
	if (!shouldKeepRetryImage(fields, image)) return null;
	return createRetryImage(fields, image);
}

function projectRetryFile(file: unknown): { name: string } | null {
	if (!isRetryAttachment(file)) return null;
	const name = asText(file.name);
	return name ? { name } : null;
}

function projectRetryCollection<T>(
	value: unknown[],
	projectItem: (item: unknown) => T | null,
): T[] {
	return value.map(projectItem).filter((item): item is T => Boolean(item));
}

function projectRetryAttachments(cloned: AnyRecord): AnyRecord {
	if (Array.isArray(cloned.attachedImages)) {
		cloned.attachedImages = projectRetryCollection(
			cloned.attachedImages,
			projectRetryImage,
		);
	}
	if (Array.isArray(cloned.attachedFiles)) {
		cloned.attachedFiles = projectRetryCollection(
			cloned.attachedFiles,
			projectRetryFile,
		);
	}
	return cloned;
}

function cloneRetryPayload(payload: unknown): AnyRecord {
	const cloned = JSON.parse(JSON.stringify(payload || {})) as AnyRecord;
	return projectRetryAttachments(cloned);
}

function getFailedHistoryPath(payload: AnyRecord): AnyRecord {
	if (payload?.path && typeof payload.path === "object") {
		return payload.path as AnyRecord;
	}
	if (payload?.responseId && payload?.type === "custom-monster") {
		return { campaign: "bestiary" };
	}
	return {};
}

function getPendingHistoryPath(payload: AnyRecord): AnyRecord {
	if (
		payload?.path &&
		typeof payload.path === "object" &&
		asText((payload.path as AnyRecord).campaign)
	) {
		return payload.path as AnyRecord;
	}
	if (payload?.type === "custom-monster") {
		return {
			...(payload?.path && typeof payload.path === "object"
				? (payload.path as AnyRecord)
				: {}),
			campaign: "bestiary",
		};
	}
	return getFailedHistoryPath(payload);
}

function shouldParseFailedResponse(
	payload: AnyRecord,
	path: AnyRecord,
): boolean | unknown {
	return (
		payload.type !== "image" &&
		Boolean(payload.parseAIResponse) &&
		(!path.encounter ||
			payload.generateEncounters ||
			Boolean(payload.editEncounterCreatures))
	);
}

function createFailedRequestSnapshotInput({
	payload,
	path,
	historyUserInstructions,
}: {
	payload: AnyRecord;
	path: AnyRecord;
	historyUserInstructions: string;
}): AnyRecord {
	return {
		type: payload.type,
		modelName: payload.modelName,
		userInstructions: historyUserInstructions,
		path,
		sceneId: payload.sceneId,
		imageTarget: payload.imageTarget,
		attachedImages: payload.attachedImages,
		attachedFiles: payload.attachedFiles,
		parseAIResponse: payload.parseAIResponse,
		shouldParseAIResponse: shouldParseFailedResponse(payload, path),
		generateCharacters: payload.generateCharacters !== false,
		...(path.encounter
			? {
					editEncounterCreatures: Boolean(
						payload.editEncounterCreatures,
					),
				}
			: {}),
		generateNpcs: payload.generateNpcs !== false,
		generateLocations: payload.generateLocations !== false,
		generateEncounters: Boolean(payload.generateEncounters),
		generateCustomMonsters: Boolean(payload.generateCustomMonsters),
		entityScope: payload.entityScope,
		contextConfig: payload.contextConfig,
		contextData: {},
		language: payload.language,
	};
}

function createFailedResponsePayload({
	payload,
	path,
	historyUserInstructions,
	requestSnapshot,
	error,
	status,
	clonePayload,
}: {
	payload: AnyRecord;
	path: AnyRecord;
	historyUserInstructions: string;
	requestSnapshot: AnyRecord;
	error: unknown;
	status: number | null;
	clonePayload: (value: unknown) => AnyRecord;
}): AnyRecord {
	return {
		text: getFailedAiResponseText(error, status),
		path,
		type: payload.type || null,
		modelName: payload.modelName || null,
		language: payload.language || null,
		userInstructions: historyUserInstructions,
		request: requestSnapshot,
		status: "failed",
		error: {
			message: getFailedErrorMessage(error),
			status,
		},
		retryPayload: clonePayload(payload),
	};
}

function createPendingResponsePayload({
	payload,
	path,
	historyUserInstructions,
	requestSnapshot,
	clonePayload,
}: {
	payload: AnyRecord;
	path: AnyRecord;
	historyUserInstructions: string;
	requestSnapshot: AnyRecord;
	clonePayload: (value: unknown) => AnyRecord;
}): AnyRecord {
	return {
		text: "",
		path,
		type: payload.type || null,
		modelName: payload.modelName || null,
		language: payload.language || null,
		userInstructions: historyUserInstructions,
		request: requestSnapshot,
		status: "pending",
		retryPayload: clonePayload(payload),
	};
}

class AiHistoryWriter {
	cloneRetryPayload(payload: unknown = {}): AnyRecord {
		return cloneRetryPayload(payload);
	}

	shouldSave(payload: AnyRecord = {}): boolean {
		return (
			payload?.historyMode !== "ephemeral" && payload?.saveToHistory !== false
		);
	}

	createEphemeral(payload: AnyRecord = {}): AnyRecord {
		return {
			...payload,
			id: `ephemeral-${Date.now()}-${Math.random().toString(36).slice(2)}`,
			status: payload.status || "completed",
			createdAt: new Date().toISOString(),
		};
	}

	getUserInstructions(payload: AnyRecord = {}): string {
		return asText(
			Object.prototype.hasOwnProperty.call(payload, "historyUserInstructions")
				? payload.historyUserInstructions
				: payload.userInstructions,
		);
	}

	buildRequestSnapshot(options: AnyRecord): AnyRecord {
		return buildAiRequestSnapshot(options);
	}

	formatGeneratedContent(generatedContent: unknown): string {
		return formatGeneratedContentForHistory(generatedContent);
	}

	async addResponse(payload: AnyRecord): Promise<AnyRecord> {
		return storage.addAiResponse(payload) as Promise<AnyRecord>;
	}

	async addSavedOrEphemeral(
		requestPayload: AnyRecord,
		responsePayload: AnyRecord,
	): Promise<AnyRecord> {
		return (this.shouldSave(requestPayload)
			? storage.addAiResponse(responsePayload)
			: this.createEphemeral(responsePayload)) as Promise<AnyRecord>;
	}

	async savePending(payload: AnyRecord = {}): Promise<AnyRecord | null> {
		if (!this.shouldSave(payload)) return null;
		const path = getPendingHistoryPath(payload);
		const campaignSlug = asText(path.campaign);
		if (!campaignSlug) return null;
		const historyUserInstructions = this.getUserInstructions(payload);
		const requestSnapshot = this.buildRequestSnapshot(
			createFailedRequestSnapshotInput({
				payload,
				path,
				historyUserInstructions,
			}),
		);
		return storage.addAiResponse(
			createPendingResponsePayload({
				payload,
				path,
				historyUserInstructions,
				requestSnapshot,
				clonePayload: (value) => this.cloneRetryPayload(value),
			}),
		) as Promise<AnyRecord | null>;
	}

	async saveFailed(
		payload: AnyRecord = {},
		error: unknown = undefined,
		status: number | null = null,
	): Promise<AnyRecord | null> {
		if (!this.shouldSave(payload)) return null;
		const path = getFailedHistoryPath(payload);
		const campaignSlug = asText(path.campaign);
		if (!campaignSlug) return null;
		const historyUserInstructions = this.getUserInstructions(payload);
		const requestSnapshot = this.buildRequestSnapshot(
			createFailedRequestSnapshotInput({
				payload,
				path,
				historyUserInstructions,
			}),
		);
		return storage.addAiResponse(
			createFailedResponsePayload({
				payload,
				path,
				historyUserInstructions,
				requestSnapshot,
				error,
				status,
				clonePayload: (value) => this.cloneRetryPayload(value),
			}),
		) as Promise<AnyRecord | null>;
	}

	async saveDraftParsed(options: AnyRecord): Promise<AnyRecord> {
		return saveDraftParsedAiResponse({
			...options,
			retryPayload:
				options.retryPayload ?? this.cloneRetryPayload(options.payload),
		}) as Promise<AnyRecord>;
	}

	async saveParsed(options: AnyRecord): Promise<AnyRecord> {
		return saveParsedAiResponse({
			...options,
			retryPayload:
				options.retryPayload ?? this.cloneRetryPayload(options.payload),
		}) as Promise<AnyRecord>;
	}
}

export { AiHistoryWriter, asText };

interface HttpError extends Error {
	status?: number;
}

type AnyRecord = Record<string, unknown>;

async function prepareGenerateRequest(
	payload: AnyRecord,
	prepareRequest: (input: {
		payload: AnyRecord;
		apiKeyConfigured: boolean;
		readSettings: () => Promise<AnyRecord>;
	}) => Promise<AnyRecord> | AnyRecord,
	isApiKeyConfigured: (model?: unknown) => boolean | Promise<boolean>,
	readSettings: () => Promise<AnyRecord>,
) {
	return prepareRequest({
		payload,
		apiKeyConfigured: await isApiKeyConfigured(payload.modelName),
		readSettings,
	});
}

function getPreparedRequestErrorResult(preparedRequest: AnyRecord) {
	if (!preparedRequest.error) return null;
	return {
		status: (preparedRequest.error as { status: number }).status,
		body: { error: (preparedRequest.error as { message: string }).message },
	};
}

function createGenerateWorkflowInput(
	payload: AnyRecord,
	preparedRequest: AnyRecord,
	historyUserInstructions: unknown,
) {
	return { payload, preparedRequest, historyUserInstructions };
}

type WorkflowFn = (input: {
	payload: AnyRecord;
	preparedRequest: AnyRecord;
	historyUserInstructions: unknown;
}) => Promise<unknown>;

function selectGenerateWorkflow(
	payload: AnyRecord,
	preparedRequest: AnyRecord,
	generateCustomMonster: WorkflowFn,
	generateBestiaryImagePrompt: WorkflowFn,
	generateCampaignContent: WorkflowFn,
): WorkflowFn {
	if (payload.type === "custom-monster") return generateCustomMonster;
	if (preparedRequest.isBestiaryImagePromptRequest) {
		return generateBestiaryImagePrompt;
	}
	return generateCampaignContent;
}

function executeGenerateWorkflow(
	input: {
		payload: AnyRecord;
		preparedRequest: AnyRecord;
		historyUserInstructions: unknown;
	},
	generateCustomMonster: WorkflowFn,
	generateBestiaryImagePrompt: WorkflowFn,
	generateCampaignContent: WorkflowFn,
) {
	const workflow = selectGenerateWorkflow(
		input.payload,
		input.preparedRequest,
		generateCustomMonster,
		generateBestiaryImagePrompt,
		generateCampaignContent,
	);
	return workflow(input);
}

function getFailedRequestStatus(error: unknown): number {
	return (error as HttpError).status || 500;
}

function getFailedRequestMessage(error: unknown): string {
	return (error as Error).message || "AI request failed.";
}

function createSavedFailureResult(error: unknown, aiResponse: unknown) {
	return {
		status: getFailedRequestStatus(error),
		body: {
			error: getFailedRequestMessage(error),
			aiResponse,
		},
	};
}

async function recoverFailedGenerateRequest(
	payload: AnyRecord,
	error: unknown,
	historyWriter: {
		saveFailed(
			payload: AnyRecord,
			error: unknown,
			status: number,
		): Promise<unknown>;
	},
	onHistoryError: (...args: unknown[]) => void,
) {
	try {
		const aiResponse = await historyWriter.saveFailed(
			payload,
			error,
			getFailedRequestStatus(error),
		);
		if (!aiResponse) return null;
		return createSavedFailureResult(error, aiResponse);
	} catch (historyError) {
		onHistoryError("Failed to save failed AI request", historyError);
		return null;
	}
}

export function createGenerateAiRequest({
	prepareRequest,
	generateCustomMonster,
	generateBestiaryImagePrompt,
	generateCampaignContent,
	historyWriter,
	isApiKeyConfigured,
	readSettings,
	onHistoryError = console.error,
}: {
	prepareRequest: (input: {
		payload: AnyRecord;
		apiKeyConfigured: boolean;
		readSettings: () => Promise<AnyRecord>;
	}) => Promise<AnyRecord> | AnyRecord;
	generateCustomMonster: WorkflowFn;
	generateBestiaryImagePrompt: WorkflowFn;
	generateCampaignContent: WorkflowFn;
	historyWriter: {
		getUserInstructions(payload: AnyRecord): unknown;
		saveFailed(
			payload: AnyRecord,
			error: unknown,
			status: number,
		): Promise<unknown>;
	};
	isApiKeyConfigured: (model?: unknown) => boolean | Promise<boolean>;
	readSettings: () => Promise<AnyRecord>;
	onHistoryError?: (...args: unknown[]) => void;
}) {
	return async function generateAiRequest(payload: AnyRecord) {
		const historyUserInstructions = historyWriter.getUserInstructions(payload);
		try {
			const preparedRequest = await prepareGenerateRequest(
				payload,
				prepareRequest,
				isApiKeyConfigured,
				readSettings,
			);
			const preparedErrorResult =
				getPreparedRequestErrorResult(preparedRequest);
			if (preparedErrorResult) return preparedErrorResult;
			const input = createGenerateWorkflowInput(
				payload,
				preparedRequest,
				historyUserInstructions,
			);
			return executeGenerateWorkflow(
				input,
				generateCustomMonster,
				generateBestiaryImagePrompt,
				generateCampaignContent,
			);
		} catch (error) {
			const failureResult = await recoverFailedGenerateRequest(
				payload,
				error,
				historyWriter,
				onHistoryError,
			);
			if (failureResult) return failureResult;
			throw error;
		}
	};
}

export const DATABASE_UPDATE_STEP_IDS = Object.freeze([
	"database:update",
	"database:download-tokens",
] as const);

export type DatabaseUpdateStepId = (typeof DATABASE_UPDATE_STEP_IDS)[number];

export interface DatabaseUpdateProgress {
	phase?: string;
	completed?: number;
	total?: number;
	[key: string]: unknown;
}

export interface DatabaseUpdateLogEntry {
	id: number;
	stepId: DatabaseUpdateStepId;
	stream: "stdout" | "stderr";
	text: string;
	timestamp: string;
}

export interface DatabaseUpdateStepState {
	id: DatabaseUpdateStepId;
	status: "pending" | "running" | "completed" | "failed" | "skipped";
	percent: number;
	startedAt: string | null;
	finishedAt: string | null;
	exitCode: number | null;
	summary: string | null;
	highlights: string[];
	error: string | null;
	progress: DatabaseUpdateProgress | null;
	logs: DatabaseUpdateLogEntry[];
	truncatedLogsCount: number;
}

export interface DatabaseUpdateState {
	runId: number;
	status: "idle" | "running" | "completed" | "failed";
	changed: boolean;
	percent: number;
	currentStepId: DatabaseUpdateStepId | null;
	startedAt: string | null;
	finishedAt: string | null;
	error: string | null;
	steps: DatabaseUpdateStepState[];
}

export interface DatabaseUpdateCommandDeps {
	runStep: (options: {
		stepId: DatabaseUpdateStepId;
		onProgress: (progress: Record<string, unknown>) => void;
		onLog: (entry: { stream?: string; text?: string }) => void;
	}) => Promise<{ exitCode?: number } | null | undefined>;
	finishInstallation?: () => Promise<void>;
	readDatabaseFingerprint: () => Promise<string>;
	now?: () => string;
	maxLogsPerStep?: number;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function createPendingStep(id: DatabaseUpdateStepId): DatabaseUpdateStepState {
	return {
		id,
		status: "pending",
		percent: 0,
		startedAt: null,
		finishedAt: null,
		exitCode: null,
		summary: null,
		highlights: [],
		error: null,
		progress: null,
		logs: [],
		truncatedLogsCount: 0,
	};
}

function createIdleState(): DatabaseUpdateState {
	return {
		runId: 0,
		status: "idle",
		changed: false,
		percent: 0,
		currentStepId: null,
		startedAt: null,
		finishedAt: null,
		error: null,
		steps: DATABASE_UPDATE_STEP_IDS.map(createPendingStep),
	};
}

function cloneState(state: DatabaseUpdateState): DatabaseUpdateState {
	return {
		...state,
		steps: state.steps.map((step) => ({
			...step,
			highlights: [...step.highlights],
			progress: step.progress ? { ...step.progress } : null,
			logs: step.logs.map((entry) => ({ ...entry })),
		})),
	};
}

function computeStepPercent(
	stepId: DatabaseUpdateStepId,
	progress: DatabaseUpdateProgress | null | undefined,
	currentPercent: number,
): number {
	if (!progress || typeof progress !== "object") return currentPercent;
	const phase = typeof progress.phase === "string" ? progress.phase : "";
	const completed = Number(progress.completed) || 0;
	const total = Number(progress.total) || 0;
	let computed = currentPercent;

	if (stepId === "database:update") {
		switch (phase) {
			case "listing":
				computed = 5;
				break;
			case "downloading":
				computed = clamp(
					5 + Math.round((completed / Math.max(1, total)) * 50), 5, 55,
				);
				break;
			case "applying":
				computed = 56;
				break;
			case "materialize":
				computed = 60;
				break;
			case "bundle-bestiary":
				computed = 65;
				break;
			case "bestiary-ready":
				computed = 70;
				break;
			case "downloading-reference":
				computed = clamp(70 + Math.round((completed / Math.max(1, total)) * 20), 70, 90);
				break;
			case "reference":
				computed = 92;
				break;
			case "bundle":
				computed = 95;
				break;
			case "complete":
				computed = 100;
				break;
			default:
				break;
		}
	} else if (stepId === "database:download-tokens") {
		switch (phase) {
			case "tokens-init":
				computed = 5;
				break;
			case "tokens":
				computed =
					total > 0
						? clamp(5 + Math.round((completed / total) * 94), 5, 99)
						: 95;
				break;
			case "complete":
				computed = 100;
				break;
			default:
				break;
		}
	}

	return Math.max(currentPercent, computed);
}

function computeOverallPercent(steps: DatabaseUpdateStepState[]): number {
	return Math.round(steps[0].percent * 0.2 + steps[1].percent * 0.8);
}

export function createDatabaseUpdateCommands({
	runStep,
	finishInstallation,
	readDatabaseFingerprint,
	now = () => new Date().toISOString(),
	maxLogsPerStep = 250,
}: DatabaseUpdateCommandDeps) {
	let state = createIdleState();
	const listeners = new Set<(snapshot: DatabaseUpdateState) => void>();
	let logSeq = 0;

	function emit(): void {
		const snapshot = cloneState(state);
		for (const listener of listeners) {
			try {
				listener(snapshot);
			} catch {
				// Ignore broken subscribers.
			}
		}
	}

	function appendStepLog(
		step: DatabaseUpdateStepState,
		stream: string | undefined,
		text: string | undefined,
	): void {
		const normalizedText = String(text || "");
		if (!normalizedText) return;
		logSeq += 1;
		if (step.logs.length >= maxLogsPerStep) {
			step.logs.shift();
			step.truncatedLogsCount += 1;
		}
		step.logs.push({
			id: logSeq,
			stepId: step.id,
			stream: stream === "stderr" ? "stderr" : "stdout",
			text: normalizedText,
			timestamp: now(),
		});

		if (stream === "stdout" && /^(Downloaded|Done):/i.test(normalizedText)) {
			if (step.highlights.length < 20) {
				step.highlights.push(normalizedText);
			}
			if (/^Done:/i.test(normalizedText)) {
				step.summary = normalizedText;
			}
		}
	}

	function getLastStdoutLine(step: DatabaseUpdateStepState): string | null {
		for (let index = step.logs.length - 1; index >= 0; index -= 1) {
			if (step.logs[index].stream === "stdout") {
				return step.logs[index].text;
			}
		}
		return null;
	}

	async function runPipeline(): Promise<void> {
		let initialFingerprint: string | undefined;
		const [update, tokens] = state.steps;
		let tokenTask: Promise<void> | undefined;

		async function execute(step: DatabaseUpdateStepState): Promise<void> {
			step.status = "running";
			step.startedAt = now();
			state.currentStepId = step.id;
			emit();

			try {
				if (step === update) {
					initialFingerprint = await readDatabaseFingerprint();
				}
				const result = await runStep({
					stepId: step.id,
					onProgress: (progress) => {
						if (!progress || typeof progress !== "object") return;
						step.progress = { ...progress };
						if (step === update && progress.phase === "bestiary-ready" && !tokenTask) {
							tokenTask = execute(tokens);
						}
						step.percent = computeStepPercent(step.id, progress, step.percent);
						state.percent = computeOverallPercent(state.steps);
						emit();
					},
					onLog: ({ stream, text }) => {
						appendStepLog(step, stream, text);
						emit();
					},
				});

				if (step === update) await finishInstallation?.();
				step.status = "completed";
				step.percent = 100;
				step.exitCode = result?.exitCode ?? 0;
				step.finishedAt = now();
				if (!step.summary) {
					step.summary = getLastStdoutLine(step);
				}
				state.percent = computeOverallPercent(state.steps);
			} catch (error) {
				const errorMessage =
					error instanceof Error && error.message ? error.message : "Command failed.";
				step.status = "failed";
				step.error = errorMessage;
				step.finishedAt = now();
				state.error ??= errorMessage;
			} finally {
				state.currentStepId = state.steps.find(item => item.status === "running")?.id ?? null;
				emit();
			}
		}

		await execute(update);
		if (tokenTask) await tokenTask;
		else if (update.status === "completed") await execute(tokens);
		else tokens.status = "skipped";

		if (!state.error) {
			try {
				state.changed = (await readDatabaseFingerprint()) !== initialFingerprint;
			} catch (error) {
				state.error = error instanceof Error ? error.message : "Database verification failed.";
			}
		}
		state.status = state.error ? "failed" : "completed";
		state.percent = computeOverallPercent(state.steps);
		state.currentStepId = null;
		state.finishedAt = now();
		emit();
	}

	return {
		getState(): DatabaseUpdateState {
			return cloneState(state);
		},
		subscribe(listener: (snapshot: DatabaseUpdateState) => void): () => void {
			if (typeof listener !== "function") return () => {};
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		start() {
			if (state.status === "running") {
				return {
					started: false,
					alreadyRunning: true,
					state: cloneState(state),
				};
			}

			state = {
				runId: state.runId + 1,
				status: "running",
				changed: false,
				percent: 0,
				currentStepId: DATABASE_UPDATE_STEP_IDS[0],
				startedAt: now(),
				finishedAt: null,
				error: null,
				steps: DATABASE_UPDATE_STEP_IDS.map(createPendingStep),
			};
			emit();
			void runPipeline();
			return {
				started: true,
				alreadyRunning: false,
				state: cloneState(state),
			};
		},
	};
}

import { request } from "../../../shared/api/index.ts";

export type SettingsPayload = Record<string, unknown>;

export interface StorageHistoryMetric {
	bytes: number;
	entryCount: number;
}

export interface ProjectAiHistoryMetric extends StorageHistoryMetric {
	campaignsBytes: number;
	campaignsEntryCount: number;
	bestiaryBytes: number;
	bestiaryEntryCount: number;
}

export interface ProjectUndoRedoMetric extends StorageHistoryMetric {
	applicationBytes: number;
	applicationEntryCount: number;
	tombstonesBytes: number;
	campaignsBytes: number;
	campaignsEntryCount: number;
}

export interface CampaignStorageBreakdown {
	slug: string;
	name: string;
	contentBytes: number;
	imagesBytes: number;
	aiHistory: StorageHistoryMetric;
	undoRedo: StorageHistoryMetric;
	totalBytes: number;
}

export interface ProjectStorageBreakdown {
	contentBytes: number;
	imagesBytes: number;
	generalImagesBytes: number;
	appDataBytes: number;
	aiHistory: ProjectAiHistoryMetric;
	undoRedo: ProjectUndoRedoMetric;
	totalBytes: number;
}

export interface SettingsStorageOverview {
	project: ProjectStorageBreakdown;
	campaigns: CampaignStorageBreakdown[];
}

export type AiHistoryClearScope = "all" | "bestiary" | "campaign";

export interface ClearAiHistoryResponse {
	cleared: boolean;
	scope: AiHistoryClearScope;
	campaignSlug: string | null;
	storage: SettingsStorageOverview;
}

export type DatabaseUpdateJobStatus =
	| "idle"
	| "running"
	| "completed"
	| "failed";

export type DatabaseUpdateStepId =
	| "database:update"
	| "database:download-tokens";

export type DatabaseUpdateStepStatus =
	| "pending"
	| "running"
	| "completed"
	| "failed"
	| "skipped";

export interface DatabaseUpdateLogEntry {
	id: number;
	stepId: DatabaseUpdateStepId;
	stream: "stdout" | "stderr";
	text: string;
	timestamp: string;
}

export interface DatabaseUpdateStepProgress {
	phase: string;
	completed?: number;
	total?: number;
	existing?: number;
	downloaded?: number;
	missing?: number;
	skipped?: number;
}

export interface DatabaseUpdateStepState {
	id: DatabaseUpdateStepId;
	status: DatabaseUpdateStepStatus;
	percent: number;
	startedAt: string | null;
	finishedAt: string | null;
	exitCode: number | null;
	summary: string | null;
	highlights: string[];
	error: string | null;
	progress: DatabaseUpdateStepProgress | null;
	logs: DatabaseUpdateLogEntry[];
	truncatedLogsCount: number;
}

export interface DatabaseUpdateState {
	runId: number;
	status: DatabaseUpdateJobStatus;
	changed: boolean;
	percent: number;
	currentStepId: DatabaseUpdateStepId | null;
	startedAt: string | null;
	finishedAt: string | null;
	error: string | null;
	steps: DatabaseUpdateStepState[];
}

export interface StartDatabaseUpdateResponse {
	started: boolean;
	alreadyRunning: boolean;
	state: DatabaseUpdateState;
}

export interface OllamaModel {
	name: string;
	displayName: string;
	size: number;
	maxContext: number;
}

export interface OllamaMemory {
	cacheBytesPerToken: number | null;
	active: { context?: number; ram: number; vram: number } | null;
}

type Initialization = { sources: { source: string; name: string }[] } | { state: DatabaseUpdateState };

export const settingsApi = {
	initializeDatabase: (): Promise<Initialization | null> =>
		request("/settings/database/initialize", { method: "POST" }),
	getOllamaMemory: (model: string) =>
		request<OllamaMemory>("/settings/ollama-memory?model=" + encodeURIComponent(model)),
	async downloadOllamaModel(connectionId: string, model: string, signal: AbortSignal, onProgress: (percent: number) => void) {
		const response = await fetch("/api/settings/ollama-models", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ connectionId, model }),
			signal,
		});
		if (!response.ok) throw new Error((await response.json()).error);
		if (!response.body) throw new Error();
		const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
		let buffer = "";
		while (true) {
			const { value, done } = await reader.read();
			if (done) throw new Error();
			const lines = (buffer + value).split("\n");
			buffer = lines.pop() || "";
			for (const line of lines) {
				const progress = JSON.parse(line);
				if (progress.error) throw new Error(progress.error);
				if (progress.done) return;
				if (progress.total && progress.completed != null) {
					onProgress(Math.floor(progress.completed * 100 / progress.total));
				}
			}
		}
	},
	getSettings: (): Promise<SettingsPayload | null> => request("/settings"),
	updateSettings: (
		payload: SettingsPayload,
	): Promise<SettingsPayload | null> =>
		request("/settings", {
			method: "PATCH",
			body: JSON.stringify(payload),
		}),
	getStorageOverview: (): Promise<SettingsStorageOverview | null> =>
		request("/settings/storage"),
	clearAiHistory: ({
		scope,
		campaignSlug,
	}: {
		scope: AiHistoryClearScope;
		campaignSlug?: string | null;
	}): Promise<ClearAiHistoryResponse | null> => {
		const params = new URLSearchParams({ scope });
		if (scope === "campaign" && campaignSlug) {
			params.set("campaign", campaignSlug);
		}
		return request(`/settings/storage/ai-history?${params.toString()}`, {
			method: "DELETE",
		});
	},
	getDatabaseUpdateStatus: (): Promise<DatabaseUpdateState | null> =>
		request("/settings/database/update/status"),
	startDatabaseUpdate: (): Promise<StartDatabaseUpdateResponse | null> =>
		request("/settings/database/update", {
			method: "POST",
		}),
	subscribeDatabaseUpdate: async ({
		signal,
		onState,
	}: {
		signal?: AbortSignal;
		onState: (state: DatabaseUpdateState) => void;
	}): Promise<void> => {
		const response = await fetch("/api/settings/database/update/stream", {
			method: "GET",
			headers: {
				Accept: "text/event-stream",
			},
			cache: "no-store",
			signal,
		});

		if (!response.ok) {
			const data = (await response.json().catch(() => null)) as {
				error?: string;
			} | null;
			throw new Error(
				data?.error || `Request failed with status ${response.status}`,
			);
		}

		if (!response.body) {
			throw new Error("Streaming response body is unavailable.");
		}

		const reader = response.body.getReader();
		const decoder = new TextDecoder("utf-8");
		let buffer = "";

		const handleEventBlock = (block: string) => {
			if (!block.trim()) return;
			let eventType = "message";
			const dataLines: string[] = [];
			for (const line of block.split("\n")) {
				if (line.startsWith(":")) continue;
				if (line.startsWith("event:")) {
					eventType = line.slice(6).trim();
				} else if (line.startsWith("data:")) {
					dataLines.push(line.slice(5).trimStart());
				}
			}
			if (dataLines.length === 0 || eventType !== "state") return;
			try {
				const parsed = JSON.parse(dataLines.join("\n")) as DatabaseUpdateState;
				onState(parsed);
			} catch {
				// Ignore malformed SSE payloads.
			}
		};

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
			let sepIndex = buffer.indexOf("\n\n");
			while (sepIndex !== -1) {
				const block = buffer.slice(0, sepIndex);
				buffer = buffer.slice(sepIndex + 2);
				handleEventBlock(block);
				sepIndex = buffer.indexOf("\n\n");
			}
		}

		buffer += decoder.decode().replace(/\r\n/g, "\n");
		if (buffer.trim()) {
			handleEventBlock(buffer);
		}
	},
};

import { getPreferredAiModel, lang } from "../../../shared/lib/index.js";
import { aiApi, type AiModelDescriptor } from "../api/aiApi.ts";

export interface AiModelOptionSetters {
	signal?: AbortSignal;
	setAiModels(models: AiModelDescriptor[]): void;
	setSelectedAiModel(
		updater: (current: string) => string,
	): void;
	onError?(error: unknown): void;
}

export async function loadAiModelOptions({
	signal,
	setAiModels,
	setSelectedAiModel,
	onError,
}: AiModelOptionSetters): Promise<void> {
	// A provider change during discovery invalidates even the first, still pending list.
	let changed = false;
	const invalidate = () => { changed = true; };
	globalThis.window?.addEventListener("prm:ai-model-changed", invalidate);
	try {
		let result;
		do {
			changed = false;
			result = await aiApi.listAiModels(signal);
			if (signal?.aborted) return;
		} while (changed);
		if (!result) throw new Error("AI model list response was empty.");
		if (result.source === "ollama" && result.error) throw new Error(lang.t(result.error));
		const models = Array.isArray(result.models) ? result.models : [];
		if (!models.length) throw new Error(lang.t(result.error || "No models found"));
		const preferred = getPreferredAiModel() || result.defaultModel || models[0].name;
		const selected = models.find((model) => model.name === preferred);
		setAiModels(models);
		setSelectedAiModel(() => selected?.name || "");
		if (!selected) onError?.(new Error(lang.t("Selected model unavailable. Refresh the model list.")));
	} catch (error) {
		if (!signal?.aborted) onError?.(error);
	} finally {
		globalThis.window?.removeEventListener("prm:ai-model-changed", invalidate);
	}
}

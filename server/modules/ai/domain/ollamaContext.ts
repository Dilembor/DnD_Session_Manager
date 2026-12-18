export const DEFAULT_OLLAMA_CONTEXT = 8192;
export const MAX_OLLAMA_CONTEXT = 262144;

export function normalizeOllamaContext(value: unknown): number {
	return typeof value === "number" && Number.isInteger(value) &&
		value >= 2048 && value <= MAX_OLLAMA_CONTEXT
		? value : DEFAULT_OLLAMA_CONTEXT;
}

export function kvBytesPerToken(info: Record<string, unknown>): number | null {
	const arch = info["general.architecture"];
	if (typeof arch !== "string") return null;
	const read = (field: string) => Number(info[arch + "." + field]);
	const layers = read("block_count");
	const heads = read("attention.head_count_kv");
	const width = read("embedding_length") / read("attention.head_count");
	const key = read("attention.key_length") || width;
	const value = read("attention.value_length") || width;
	// Hybrid architectures only store full KV for their attention layers.
	const interval = read("full_attention_interval");
	if (read("ssm.state_size") && !interval) return null;
	const attentionLayers = interval > 1 ? Math.floor(layers / interval) : layers;
	// Two bytes per FP16 element, one sequence.
	const bytes = 2 * attentionLayers * heads * (key + value);
	return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

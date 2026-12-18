export function createSaveGeminiApiKey({
	apiKeyStore,
	clearModelCache,
}: {
	apiKeyStore: { save(apiKey: string): Promise<void> };
	clearModelCache: () => void;
}) {
	return async function saveGeminiApiKey(value: unknown) {
		const apiKey = String(value || "").trim();
		if (!apiKey) {
			return {
				status: 400 as const,
				body: { error: "GEMINI_API_KEY cannot be empty." },
			};
		}
		if (/[\r\n]/.test(apiKey)) {
			return {
				status: 400 as const,
				body: { error: "GEMINI_API_KEY must be a single line." },
			};
		}
		await apiKeyStore.save(apiKey);
		clearModelCache();
		return { status: 200 as const, body: { ok: true as const } };
	};
}

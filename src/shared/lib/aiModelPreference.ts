const preferenceKey = "prm:ai-model";

export function getPreferredAiModel(localOnly = false): string {
	try {
		const storage = globalThis.localStorage;
		return (!localOnly && storage?.getItem(preferenceKey)) || storage?.getItem(preferenceKey + ":local") || "";
	} catch {
		return "";
	}
}

export function rememberAiModel(name: string, category?: "local" | "cloud") {
	try {
		globalThis.localStorage?.setItem(preferenceKey, name);
		if (category === "local" || (!category && name.startsWith("ollama/"))) globalThis.localStorage?.setItem(preferenceKey + ":local", name);
	} catch {
		// The current selection still works with browser storage disabled.
	}
}

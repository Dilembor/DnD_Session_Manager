const preferenceKey = "prm:ai-model";

export function getPreferredAiModel(localOnly = false): string {
	try {
		return globalThis.localStorage?.getItem(localOnly ? preferenceKey + ":local" : preferenceKey) || "";
	} catch {
		return "";
	}
}

export function rememberAiModel(name: string) {
	try {
		globalThis.localStorage?.setItem(preferenceKey, name);
		if (name.startsWith("ollama/")) globalThis.localStorage?.setItem(preferenceKey + ":local", name);
	} catch {
		// The current selection still works with browser storage disabled.
	}
}

import type { ReactNode } from "react";

import { lang } from "../../../shared/lib/index.js";
import type { AiModelDescriptor } from "../api/aiApi.ts";

export function getAiModelGroups(models: readonly { name: string; id?: string; category?: "local" | "cloud" }[] = []) {
	const categories = new Map(models.map(item => [item.id ?? item.name, item.category]));
	const isLocal = (name: string) => (categories.get(name) ?? (name.startsWith("ollama/") ? "local" : "cloud")) === "local";
	return [
		{
			label: lang.t("Cloud models"),
			matches: (name: string) => !isLocal(name),
			empty: lang.t("No cloud models available. Check your connections."),
		},
		{
			label: lang.t("Local models"),
			matches: isLocal,
			empty: lang.t("No local models available. Check your connections."),
		},
	];
}

export default function renderAiModelOptions(
	models?: AiModelDescriptor[] | null,
): ReactNode {
	return Array.isArray(models) && models.length > 0 ? (
		models.map((model) => (
			<option key={model.name} value={model.name}>
				{model.connectionName && model.connectionName + " · "}{model.displayName || model.name}
			</option>
		))
	) : (
		<option value="">{lang.t("Loading models...")}</option>
	);
}

import type { ReactNode } from "react";

import { lang } from "../../../shared/lib/index.js";
import type { AiModelDescriptor } from "../api/aiApi.ts";

export function getAiModelGroups() {
	return [
		{
			label: lang.t("Cloud models"),
			matches: (name: string) => !name.startsWith("ollama/"),
			empty: lang.t("No cloud models available. Check your Gemini API key and connection."),
		},
		{
			label: lang.t("Local models"),
			matches: (name: string) => name.startsWith("ollama/"),
			empty: lang.t("No local models available. Start Ollama or download a model in settings."),
		},
	];
}

export default function renderAiModelOptions(
	models?: AiModelDescriptor[] | null,
): ReactNode {
	return Array.isArray(models) && models.length > 0 ? (
		models.map((model) => (
			<option key={model.name} value={model.name}>
				{model.displayName || model.name}
			</option>
		))
	) : (
		<option value="">{lang.t("Loading models...")}</option>
	);
}

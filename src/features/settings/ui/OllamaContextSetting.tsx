import { useEffect, useState } from "react";
import { lang } from "../../../shared/lib/index.js";
import { Select } from "../../../shared/ui/index.js";
import { settingsApi, type OllamaMemory, type OllamaModel } from "../api/settingsApi.ts";

const presets = [2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144];

function formatBytes(bytes: number) {
	const large = bytes >= 1024 ** 3;
	const amount = bytes / 1024 ** (large ? 3 : 2);
	return amount.toLocaleString(lang.getLanguage(), { maximumFractionDigits: 2 }) +
		" " + lang.t(large ? "GiB" : "MiB");
}

export default function OllamaContextSetting({ model, context, disabled, onChange }: {
	model: OllamaModel;
	context: number;
	disabled: boolean;
	onChange: (tokens: number) => void;
}) {
	const [memory, setMemory] = useState<OllamaMemory | null>(null);
	useEffect(() => {
		let active = true;
		settingsApi.getOllamaMemory(model.name)
			.then((result) => { if (active) setMemory(result); })
			.catch(() => { if (active) setMemory(null); });
		return () => { active = false; };
	}, [model]);

	const effective = Math.min(context, model.maxContext);
	const options = [...new Set([...presets, context, model.maxContext])]
		.filter((n) => n <= model.maxContext && n >= 2048)
		.sort((a, b) => a - b);
	const cache = memory?.cacheBytesPerToken ? effective * memory.cacheBytesPerToken : null;
	const running = memory?.active;
	return (
		<div className="SettingsModal__ollamaContext">
			<div className="SettingsModal__themeHeader">
				<span className="SettingsModal__label">{lang.t("Context window")}</span>
				<Select
					aria-label={lang.t("Context window")}
					value={String(effective)}
					disabled={disabled || !options.length}
					onChange={(event) => onChange(Number(event.target.value))}
				>
					{options.map((tokens) => (
						<option key={tokens} value={String(tokens)}>
							{lang.t("{count} tokens", { count: tokens.toLocaleString(lang.getLanguage()) })}
						</option>
					))}
				</Select>
			</div>
			<div className="SettingsModal__hint">
				{lang.t("Shared by local models. Includes instructions, chat history and the reply.")}
				{context > effective && " " + lang.t("Limited by this model.")}
				{effective < 8192 && " " + lang.t("Short contexts may truncate chat instructions or history.")}
			</div>
			<div className="SettingsModal__memory" aria-live="polite">
				<div>{lang.t("Model file")}<strong>{formatBytes(model.size)}</strong></div>
				<div>{lang.t("Context cache (FP16)")}<strong>{cache ? "≈ " + formatBytes(cache) : "—"}</strong></div>
				<div>{lang.t("Model + cache")}<strong>{cache ? "≈ " + formatBytes(model.size + cache) : "—"}</strong></div>
			</div>
			<div className="SettingsModal__hint">
				{lang.t(cache
					? "Estimate for one request across RAM and VRAM. Ollama also needs working memory."
					: "Cache estimate unavailable for this model.")}
			</div>
			{running && (
				<div className="SettingsModal__hint">
					{lang.t("Loaded in Ollama")} · RAM {formatBytes(running.ram)} · VRAM {formatBytes(running.vram)}
					{running.context && " · " + lang.t("{count} tokens", { count: running.context.toLocaleString(lang.getLanguage()) })}
				</div>
			)}
		</div>
	);
}

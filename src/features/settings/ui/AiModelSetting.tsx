import { useEffect, useRef, useState } from "react";
import { getPreferredAiModel, lang } from "../../../shared/lib/index.js";
import { Button, TextInput } from "../../../shared/ui/index.js";
import OllamaContextSetting from "./OllamaContextSetting.tsx";
import { settingsApi, type OllamaModel } from "../api/settingsApi.ts";

const defaultContext = 8192;

export default function AiModelSetting() {
	const [name, setName] = useState("");
	const [progress, setProgress] = useState<number | null>(null);
	const [notice, setNotice] = useState("");
	const download = useRef<AbortController | null>(null);
	useEffect(() => () => download.current?.abort(), []);

	async function install() {
		const controller = new AbortController();
		download.current = controller;
		setProgress(0);
		setNotice("");
		try {
			await settingsApi.downloadOllamaModel(name.trim(), controller.signal, setProgress);
			setName("");
			window.dispatchEvent(new Event("prm:ai-model-changed"));
			setNotice("Download complete. Choose the model in the Local models tab.");
			setRevision((value) => value + 1);
		} catch (reason) {
			if (!controller.signal.aborted) {
				setNotice(reason instanceof Error && reason.message && !(reason instanceof TypeError)
					? reason.message : "Ollama download failed. Check the model name and connection.");
			}
		} finally {
			download.current = null;
			setProgress(null);
		}
	}

	const [revision, setRevision] = useState(0);
	const [models, setModels] = useState<OllamaModel[]>([]);
	const [context, setContext] = useState(defaultContext);
	const [selected, setSelected] = useState<string | null>(null);
	const [busy, setBusy] = useState(true);
	const [error, setError] = useState("");
	const [discoveryError, setDiscoveryError] = useState("");

	useEffect(() => {
		let active = true;
		setBusy(true);
		setError("");
		Promise.all([settingsApi.getSettings(), settingsApi.listOllamaModels()])
			.then(([settings, catalog]) => {
				if (!active) return;
				if (!settings || !catalog) throw new Error();
				setSelected(getPreferredAiModel(true) || String(settings.ollamaModel || ""));
				setContext(Number(settings.ollamaContext || defaultContext));
				setModels(catalog.models);
				setDiscoveryError(catalog.error || "");
			})
			.catch(() => {
				if (active) setError("Failed to load AI models.");
			})
			.finally(() => {
				if (active) setBusy(false);
			});
		return () => { active = false; };
	}, [revision]);

	async function save(tokens: number) {
		setNotice("");
		setBusy(true);
		setError("");
		try {
			const saved = await settingsApi.updateSettings({ ollamaContext: tokens });
			if (!saved) throw new Error();
			if ((saved.ollamaContext ?? defaultContext) !== tokens) throw new Error();
			setContext(tokens);
			window.dispatchEvent(new Event("prm:ai-model-changed"));
		} catch {
			setError("Failed to save the AI model.");
		} finally {
			setBusy(false);
		}
	}

	const current = models.find((model) => model.name === selected) ?? models[0];
	return (
		<div className="SettingsModal__field">
			<div className="SettingsModal__modelRow">
				<span className="SettingsModal__label">Ollama{current && " · " + current.displayName}</span>
				<Button variant="ghost" disabled={busy} onClick={() => setRevision((value) => value + 1)}>
					{lang.t("Refresh")}
				</Button>
			</div>
			<span className="SettingsModal__hint" role="status">
				{lang.t(error || discoveryError || "Choose a model in the chat or creature editor.")}
			</span>
			{current && (
				<OllamaContextSetting
					key={current.name}
					model={current}
					context={context}
					disabled={busy}
					onChange={(tokens) => void save(tokens)}
				/>
			)}
			<div className="SettingsModal__modelRow">
				<TextInput
					aria-label={lang.t("Ollama model name")}
					placeholder={lang.t("Model name, e.g. qwen3:14b")}
					value={name}
					disabled={progress !== null}
					onChange={(event) => { setName(event.target.value); setNotice(""); }}
				/>
				{progress === null ? (
					<Button disabled={busy || !name.trim()} onClick={() => void install()}>
						{lang.t("Download")}
					</Button>
				) : (
					<Button variant="ghost" onClick={() => download.current?.abort()}>
						{lang.t("Cancel")} · {progress}%
					</Button>
				)}
			</div>
			<span className="SettingsModal__hint" role="status">
				{lang.t(notice || (progress === null
					? "Downloads from Ollama can take several GB."
					: "Keep this tab open until the download finishes."))}
			</span>
		</div>
	);
}

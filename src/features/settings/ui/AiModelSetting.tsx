import { useEffect, useRef, useState } from "react";
import { lang } from "../../../shared/lib/index.js";
import { Button, Select, TextInput } from "../../../shared/ui/index.js";
import { settingsApi } from "../api/settingsApi.ts";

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
			setNotice("Download complete. Choose a compatible text model above.");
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
	const [models, setModels] = useState<{ name: string; displayName: string }[]>([]);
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
				setSelected(String(settings.ollamaModel || ""));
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

	async function save(value: string) {
		setNotice("");
		setBusy(true);
		setError("");
		try {
			const saved = await settingsApi.updateSettings({ ollamaModel: value });
			if (!saved || (saved.ollamaModel || "") !== value) throw new Error();
			setSelected(value);
			window.dispatchEvent(new Event("prm:ai-model-changed"));
		} catch {
			setError("Failed to save the AI model.");
		} finally {
			setBusy(false);
		}
	}

	const missing = selected && !models.some((model) => model.name === selected);
	const message = error || discoveryError || (missing ? "Ollama model unavailable. Select an installed model in settings." : "");
	return (
		<div className="SettingsModal__field">
			<span className="SettingsModal__label">{lang.t("AI model")}</span>
			<div className="SettingsModal__modelRow">
				<Select
					aria-label={lang.t("AI model")}
					disabled={busy || selected === null}
					value={selected ?? ""}
					onChange={(event) => void save(event.target.value)}
				>
					<option value="">{selected === null ? lang.t("Loading models...") : "Gemini"}</option>
					{missing && <option value={selected} disabled>Ollama · {selected.slice(7)}</option>}
					{models.map((model) => (
						<option key={model.name} value={model.name}>Ollama · {model.displayName}</option>
					))}
				</Select>
				<Button variant="ghost" disabled={busy} onClick={() => setRevision((value) => value + 1)}>
					{lang.t("Refresh")}
				</Button>
			</div>
			<span className="SettingsModal__hint" role="status">
				{lang.t(message || (selected
					? "Local text generation for all campaigns and the Bestiary. Image generation is unavailable."
					: "Gemini uses a Google API key. Choose an Ollama model to run locally."))}
			</span>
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

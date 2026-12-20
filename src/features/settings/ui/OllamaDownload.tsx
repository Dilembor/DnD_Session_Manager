import { useEffect, useRef, useState } from "react";
import { lang } from "../../../shared/lib/index.js";
import { Button, TextInput } from "../../../shared/ui/index.js";
import { settingsApi } from "../api/settingsApi.ts";

export function OllamaDownload({ connectionId }: { connectionId: string }) {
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
			await settingsApi.downloadOllamaModel(connectionId, name.trim(), controller.signal, setProgress);
			setName("");
			window.dispatchEvent(new Event("prm:ai-model-changed"));
			setNotice("Download complete. Choose the model in the Local models tab.");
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

	return (
		<div className="SettingsModal__field">
			<div className="SettingsModal__modelRow">
				<TextInput
					aria-label={lang.t("Ollama model name")}
					placeholder={lang.t("Model name, e.g. qwen3:14b")}
					value={name}
					disabled={progress !== null}
					onChange={(event) => { setName(event.target.value); setNotice(""); }}
				/>
				{progress === null ? (
					<Button disabled={!name.trim()} onClick={() => void install()}>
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

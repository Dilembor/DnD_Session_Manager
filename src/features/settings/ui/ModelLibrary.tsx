import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { lang } from "../../../shared/lib/index.js";
import { Button, Select, TextInput } from "../../../shared/ui/index.js";
import { libraryApi as api, type LibraryEntry, type LibraryState } from "../api/libraryApi.ts";
import type { Connection, ListedModel } from "../api/connectionsApi.ts";
import HubCatalog, { bytes } from "./HubCatalog.tsx";

type Act = (action: () => Promise<unknown>, notice?: string) => void;
type Sources = { connections: Connection[]; models: ListedModel[] };

function ModelHeading({ file }: { file: Pick<LibraryEntry, "repo" | "name" | "quantization"> }) {
	const name = (file.name.split("/").pop() || file.name).replace(/(-\*-of-\d+)?\.gguf$/i, "");
	const variant = file.quantization && (name.endsWith("-UD-" + file.quantization) ? "UD-" : "") + file.quantization;
	const title = file.repo?.split("/").pop() || (variant && name.endsWith("-" + variant) ? name.slice(0, -variant.length - 1) : name);
	return <div className="AiLibrary__heading">
		<strong title={file.name}>{title}</strong>
		{variant && <span>{variant}</span>}
	</div>;
}

function LibraryItem({ file, act, models, connections }: Sources & { file: LibraryEntry; act: Act }) {
	const [path, setPath] = useState("");
	const [target, setTarget] = useState("");
	const [tag, setTag] = useState("");
	const [model, setModel] = useState("");
	const provider = connections.find(item => item.id === target && item.enabled);
	const candidates = models.filter(item => item.connectionId === target);
	const linked = file.links.map(link => models.find(item => item.name === link.modelId));
	return <details className="AiLibrary__item">
		<summary>
			<ModelHeading file={file} />
			<small>{bytes(file.size)} · {lang.t("Files")} · {file.files.length} · {lang.t(file.managed ? "Managed download" : "External file")}</small>
			{linked.map((item, i) => <small className={item ? undefined : "AiLibrary__warning"} key={file.links[i].modelId}>
				{item ? item.connectionName + " · " + item.displayName : lang.t("Linked model unavailable")}
			</small>)}
		</summary>
		<details>
			<summary>{lang.t("File details")}</summary>
			<small>{file.location}</small>
			{file.repo && <small>{file.repo} · {file.revision}</small>}
			{file.files.map((part, i) => <div key={part.path}>
				{part.path} · {lang.t(part.expected ? "Verified against Hub" : "Local checksum")}
				<small> SHA-256 · {file.hashes[i]}</small>
			</div>)}
		</details>
		{!file.available ? <>
			<div role="alert">{lang.t("File not found.")}</div>
			<div className="SettingsModal__modelRow">
				<TextInput value={path} placeholder={lang.t("New GGUF path")} onChange={e => setPath(e.target.value)} />
				<Button disabled={!path} onClick={() => act(() => api.scan(path, file.id))}>{lang.t("Relocate")}</Button>
			</div>
		</> : <>
			<label>{lang.t("Use with a server")}
				<Select value={target} onChange={e => { setTarget(e.target.value); setModel(""); }}>
					<option value="">{lang.t("Keep in library")}</option>
					{connections.filter(entry => entry.enabled && entry.type !== "gemini").map(entry =>
						<option key={entry.id} value={entry.id}>{entry.name}</option>)}
				</Select>
			</label>
			{provider && <>
				<small>{provider.baseUrl}</small>
				{provider.type === "ollama" && <div className="SettingsModal__modelRow">
					<TextInput value={tag} placeholder={lang.t("New Ollama tag")} onChange={e => setTag(e.target.value)} />
					<Button disabled={!tag.trim()} onClick={() => {
						if (window.confirm(lang.t("Send {size} to {server} for import?", {
							size: bytes(file.size), server: provider.baseUrl,
						}))) act(async () => {
							await api.transfer(file.id, provider.id, tag);
							window.dispatchEvent(new Event("prm:ai-model-changed"));
						}, "Import complete. Choose the model in My models.");
					}}>{lang.t("Import into Ollama")}</Button>
				</div>}
				<small>{lang.t("Import the file on the target server and start serving the model. Refresh the list, then select its model ID. Linking does not transfer the file.")}{" "}
					<a href="https://lmstudio.ai/docs/app/advanced/import-model" target="_blank" rel="noreferrer">
						{lang.t("LM Studio import guide")} ↗
					</a>
				</small>
				<div className="AiManager__actions">
					<Button variant="ghost" onClick={() => window.dispatchEvent(new Event("prm:ai-model-changed"))}>{lang.t("Refresh")}</Button>
					<Select aria-label={lang.t("Model ID")} value={model} onChange={e => setModel(e.target.value)}>
						<option value="">{lang.t("Model ID")}</option>
						{candidates.map(item => <option key={item.name} value={item.name}>{item.remoteId}</option>)}
					</Select>
					<Button disabled={!candidates.some(item => item.name === model)}
						onClick={() => act(() => api.link(file.id, model), "Model linked.")}>{lang.t(provider.models.find(item => item.id === model)?.manual ? "Test and link model" : "Link model")}</Button>
				</div>
			</>}
		</>}
		<div className="AiManager__actions">
			<Button variant="ghost" onClick={() => act(() => navigator.clipboard.writeText(file.location), "Path copied.")}>
				{lang.t("Copy path")}
			</Button>
			<Button variant="ghost" onClick={() => {
				if (window.confirm(lang.t("Remove from library without deleting files?"))) act(() => api.remove(file.id, false));
			}}>{lang.t("Remove from library")}</Button>
			{file.managed && file.available && <Button variant="ghost" onClick={() => {
				if (window.confirm(lang.t("Delete all parts from disk?") + "\n" + file.location + "\n" + bytes(file.size))) {
					act(() => api.remove(file.id, true));
				}
			}}>{lang.t("Delete from disk")}</Button>}
		</div>
	</details>;
}

export default function ModelLibrary({ models, connections, initialLibrary, onOpen }: Sources & { initialLibrary?: boolean; onOpen?: () => void }) {
	const [catalog, setCatalog] = useState(!initialLibrary);
	const [data, setData] = useState<LibraryState>({ jobs: [], folders: [], files: [] });
	const [path, setPath] = useState("");
	const [busy, setBusy] = useState(false);
	const library = useRef<HTMLFieldSetElement>(null);
	const modal = busy ? library.current?.closest(".SettingsModal__modal") : null;
	useEffect(() => {
		const settings = modal?.querySelector<HTMLElement>(".SettingsModal");
		if (!settings || settings.inert) return;
		settings.inert = true;
		return () => { settings.inert = false; };
	}, [modal]);
	const [notice, setNotice] = useState("");
	const request = useRef(0);
	const refresh = useCallback(async () => {
		const id = ++request.current;
		try {
			const response = await api.read();
			if (id === request.current) setData(response);
		} catch (error) {
			if (id === request.current && error instanceof Error) setNotice(error.message);
		}
	}, []);
	useEffect(() => { void refresh(); return () => { request.current++; }; }, [refresh]);
	useEffect(() => {
		if (!data.jobs.some(job => !["paused", "failed"].includes(job.state))) return;
		const timer = window.setTimeout(refresh, 1200);
		return () => window.clearTimeout(timer);
	}, [data, refresh]);
	const act: Act = async (action, message = "") => {
		setBusy(true);
		setNotice("");
		try {
			await action();
			setNotice(message);
			await refresh();
		} catch (error) {
			setNotice(error instanceof Error ? error.message : "Request error");
		} finally { setBusy(false); }
	};
	return <fieldset ref={library} className="AiManager AiLibrary" disabled={busy} aria-busy={busy}>
		{onOpen ? <button type="button" className="AiLibrary__link" onClick={onOpen}>
			{lang.t("GGUF library")} · {data.files.length} →
		</button> : <div className="AiManager__actions AiLibrary__tabs">
			<Button aria-pressed={catalog} variant={catalog ? "primary" : "ghost"} onClick={() => setCatalog(true)}>Hugging Face</Button>
			<Button aria-pressed={!catalog} variant={catalog ? "ghost" : "primary"} onClick={() => setCatalog(false)}>
				{lang.t("GGUF library")} · {data.files.length}
			</Button>
		</div>}
		{modal && createPortal(
			<div className="SettingsModal__busy" role="status" aria-label={lang.t("Working…")} />,
			modal,
		)}
		{!busy && notice && <small role="status">{lang.t(notice)}</small>}
		{data.jobs.map(job => <div className="AiManager__card" key={job.file.id}>
			<ModelHeading file={job.file} />
			<div className="AiManager__row">
				<small>{lang.t(job.state)} · {bytes(job.bytes)} / {bytes(job.file.size)}
					{job.state === "downloading" && job.speed > 0 && " · " + bytes(job.speed) + "/s"}
				</small>
				<strong>{Math.floor(100 * job.bytes / Math.max(1, job.file.size))}%</strong>
			</div>
			<progress aria-label={job.file.name} max={job.file.size} value={job.bytes} />
			{job.error && <div role="alert">{lang.t(job.error)}</div>}
			<div className="AiManager__actions">
				{["paused", "failed"].includes(job.state)
					? <Button onClick={() => act(() => api.control(job.file.id, "resume"))}>{lang.t("Resume")}</Button>
					: <Button onClick={() => act(() => api.control(job.file.id, "pause"))}>{lang.t("Pause")}</Button>}
				<Button variant="ghost" onClick={() => act(() => api.control(job.file.id, "cancel"))}>{lang.t("Cancel")}</Button>
			</div>
		</div>)}
		{onOpen ? null : catalog ? <HubCatalog folders={data.folders} start={(info, name, folder) => act(async () => {
			await api.download(info, name, folder);
			setCatalog(false);
		})} /> : <>
			{data.files.map(file => <LibraryItem key={file.id} file={file} act={act} models={models} connections={connections} />)}
			<details className="AiLibrary__local">
				<summary>{lang.t("Local GGUF files")}</summary>
				<small>{lang.t("Use an absolute path on the PRM server. Scanning adds files without copying them.")}</small>
				<div className="SettingsModal__modelRow">
					<TextInput value={path} placeholder={lang.t("GGUF file or directory path")} onChange={e => setPath(e.target.value)} />
					<Button disabled={!path.trim()} onClick={() => act(() => api.scan(path))}>{lang.t("Add")}</Button>
				</div>
				{data.folders.map(folder => <div key={folder.path} className="AiManager__row">
					<small>{folder.path}</small>
					<Button variant="ghost" onClick={() => act(() => api.scan(folder.path))}>{lang.t("Scan")}</Button>
				</div>)}
			</details>
		</>}
	</fieldset>;
}

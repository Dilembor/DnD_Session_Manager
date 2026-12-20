import { useCallback, useEffect, useRef, useState } from "react";
import { getPreferredAiModel, lang, rememberAiModel } from "../../../shared/lib/index.js";
import { Button, Icon, Select, TextInput } from "../../../shared/ui/index.js";
import { connectionsApi as api, type Connection, type ListedModel, type ModelOptions } from "../api/connectionsApi.ts";
import ConnectionEditor, { type Execute } from "./ConnectionEditor.tsx";
import OllamaContextSetting from "./OllamaContextSetting.tsx";
import { OllamaDownload } from "./OllamaDownload.tsx";
import ModelLibrary from "./ModelLibrary.tsx";

function ModelEditor({ model, connection, execute, close }: {
	model: ListedModel;
	connection: Connection;
	execute: Execute;
	close: () => void;
}) {
	const stored = connection.models.find(item => item.id === model.name);
	const [options, change] = useState<ModelOptions>(stored?.options || {});
	return (
		<div className="AiManager__card">
			<small>{model.remoteId}</small>
			<small>{lang.t("Context window")} · {model.inputTokenLimit?.toLocaleString() ?? lang.t("Unknown")}</small>
			<small>{(["vision", "stream", "json", "tools"] as const).map(key => {
				const label = { vision: "Image input", stream: "Streaming", json: "JSON mode", tools: "Tool calling" }[key];
				const enabled = model.capabilities?.[key];
				return lang.t(label) + " — " + lang.t(enabled == null ? "Unknown" : enabled ? "Enabled" : "Disabled");
			}).join(" · ")}</small>
			<label>{lang.t("Display name")}
				<TextInput value={options.label ?? ""} placeholder={model.displayName}
					onChange={event => change({ ...options, label: event.target.value })} />
			</label>
			{model.adapter === "ollama" && model.maxContext ? (
				<OllamaContextSetting model={{ ...model, size: model.size || 0, maxContext: model.maxContext }}
					disabled={false} context={options.context || model.inputTokenLimit || 8192}
					onChange={context => change({ ...options, context })} />
			) : model.adapter === "openai" && (
				<label>{lang.t("Context window")}
					<TextInput type="number" min={512} max={4000000} value={options.context ?? ""}
						placeholder={lang.t("Automatic")} onChange={event =>
							change({ ...options, context: Number(event.target.value) || undefined })} />
				</label>
			)}
			{model.adapter !== "gemini" && (["vision", "json", "stream"] as const).map(key => (
				<label key={key}>{lang.t({ vision: "Image input", json: "JSON mode", stream: "Streaming" }[key])}
					<Select value={String(options[key])} onChange={event => {
						const value = event.target.value;
						change({ ...options, [key]: value === "undefined" ? undefined : value === "true" });
					}}>
						<option value="undefined">{lang.t("Automatic")}</option>
						<option value="true">{lang.t("Enabled")}</option>
						<option value="false">{lang.t("Disabled")}</option>
					</Select>
				</label>
			))}
			<div className="AiManager__actions">
				<Button onClick={() => execute(async () => {
					await api.saveOptions(model.name, options);
					close();
				}, "Model settings saved.")}>{lang.t("Save")}</Button>
				<Button variant="ghost" onClick={close}>{lang.t("Cancel")}</Button>
				{model.adapter === "openai" && <Button variant="ghost"
					onClick={() => execute(() => api.test(model.name), "Test response received.", false)}>
					{lang.t("Test generation")}
				</Button>}
				{stored?.manual && <Button variant="ghost" onClick={() => execute(async () => {
					await api.forget(model.name);
					close();
				})}>{lang.t("Forget manual ID")}</Button>}
			</div>
		</div>
	);
}

function ConnectionCard({ item, execute, onEdit, error, count, selected }: {
	item: Connection;
	execute: Execute;
	onEdit: () => void;
	error?: string;
	count: number;
	selected: string;
}) {
	const [more, setMore] = useState(false);
	const [remote, setRemote] = useState("");
	return (
		<div className="AiManager__card">
			<div className="AiManager__row">
				<strong>{item.name}</strong>
				<small className="AiManager__status" data-state={!item.enabled ? "off" : error ? "error" : "on"}>
					{lang.t(!item.enabled ? "Disabled" : error ? "Connection error" : "Enabled")}
					{item.enabled && " · " + lang.t("{count} models", { count })}
				</small>
			</div>
			<small>{item.baseUrl && item.baseUrl + " · "}{lang.t(item.category === "cloud" ? "Cloud models" : "Local models")}</small>
			{item.enabled && error && <div role="alert">{lang.t(error)}</div>}
			<div className="AiManager__actions">
				<Button variant="ghost" onClick={onEdit}>{lang.t("Edit")}</Button>
				{item.enabled && <Button variant="ghost" onClick={() => execute(async () => {
					const result = await api.check(item.id);
					if (result.error || !result.models.length) throw new Error(result.error || "No models found");
				}, "Connection successful.")}>{lang.t("Test connection")}</Button>}
				<Button variant="ghost" aria-expanded={more} aria-label={lang.t("More actions")}
					onClick={() => setMore(!more)}>•••</Button>
				{more && <>
					<Button variant="ghost" onClick={() => execute(() => api.save({ ...item, enabled: !item.enabled }))}>
						{lang.t(item.enabled ? "Disable" : "Enable")}
					</Button>
					{item.type !== "gemini" && <Button variant="ghost" onClick={() => {
						const active = item.models.some(model => model.id === selected);
						if (window.confirm(lang.t(active ? "Remove this connection? Select another model before continuing."
							: "Remove this connection from PRM?"))) execute(() => api.remove(item.id));
					}}>{lang.t("Delete")}</Button>}
				</>}
			</div>
			{item.enabled && item.type === "openai" && <div className="SettingsModal__modelRow">
				<TextInput placeholder={lang.t("Model ID")} aria-label={lang.t("Model ID")}
					value={remote} onChange={event => setRemote(event.target.value)} />
				<Button disabled={!remote.trim()} onClick={() => execute(async () => {
					await api.addModel(item.id, remote.trim());
					setRemote("");
				}, "Model added. Open My models to test it.")}>{lang.t("Add model")}</Button>
			</div>}
			{item.enabled && !error && item.type === "ollama" && <OllamaDownload connectionId={item.id} />}
		</div>
	);
}

export default function AiModelSetting({ children }: { children: React.ReactNode }) {
	const [query, setQuery] = useState("");
	const [openLibrary, setOpenLibrary] = useState(false);
	const toolbar = useRef<HTMLDivElement>(null);
	function switchTab(title: string, library = false) {
		toolbar.current?.closest(".SettingsModal__content")?.scrollTo(0, 0);
		setOpenLibrary(library);
		setTab(title);
		edit(null);
		setMessage("");
	}
	const [tab, setTab] = useState("My models");
	const [connections, setConnections] = useState<Connection[]>([]);
	const [models, setModels] = useState<ListedModel[]>([]);
	const [errors, setErrors] = useState(new Map<string, string>());
	const [editing, edit] = useState<string | null>(null);
	const [selected, select] = useState("");
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState("");
	const revision = useRef(0);
	const refresh = useCallback(async () => {
		const id = ++revision.current;
		setBusy(true);
		try {
			const catalog = await api.catalog();
			const entries = await api.list();
			if (id !== revision.current) return;
			setConnections(entries);
			setModels(catalog?.models ?? []);
			select(getPreferredAiModel() || catalog?.defaultModel || "");
			setErrors(new Map(catalog?.connections?.map(item => [item.id, item.error || ""])));
		} catch (error) {
			if (id === revision.current) setMessage(error instanceof Error ? error.message : "Failed to load AI models.");
		} finally {
			if (id === revision.current) setBusy(false);
		}
	}, []);
	useEffect(() => {
		void refresh();
		window.addEventListener("prm:ai-model-changed", refresh);
		return () => {
			revision.current++;
			window.removeEventListener("prm:ai-model-changed", refresh);
		};
	}, [refresh]);
	const execute: Execute = async (action, success = "", reload = true) => {
		setBusy(true);
		setMessage("");
		try {
			await action();
			setMessage(success);
			if (reload) window.dispatchEvent(new Event("prm:ai-model-changed"));
			else setBusy(false);
		} catch (error) {
			setMessage(error instanceof Error ? error.message : "Failed to save the AI model.");
			setBusy(false);
		}
	};
	const filter = query.trim().toLowerCase();
	const visible = models.filter(model =>
		[model.displayName, model.remoteId, model.connectionName].some(value => value?.toLowerCase().includes(filter)));
	return (
		<fieldset className="AiManager" disabled={busy} aria-busy={busy}>
			<div ref={toolbar} className="AiManager__row AiManager__toolbar">
				<div className="AiManager__actions">
					{["My models", "AI connections", "Catalog", "Prompts"].map(title => (
						<Button key={title} aria-pressed={title === tab} variant={title === tab ? "primary" : "ghost"}
							onClick={() => switchTab(title)}>{lang.t(title)}</Button>
					))}
				</div>
				{tab !== "Prompts" && <Button variant="ghost" size={Button.SIZES.SMALL} className="AiManager__refresh"
					aria-label={lang.t("Refresh")} title={lang.t("Refresh")} onClick={() => { setMessage(""); void refresh(); }}>
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
						<path d="M20 10a8.5 8.5 0 1 0 0 5M20 4v6h-6" />
					</svg>
				</Button>}
			</div>
			{(busy || message) && <small role="status">{lang.t(busy ? "Loading..." : message)}</small>}
			{tab === "Prompts" ? children : tab === "Catalog" ? <ModelLibrary initialLibrary={openLibrary} key="catalog" connections={connections} models={models} /> : tab === "AI connections" ? <>
				{editing !== null ? <ConnectionEditor initial={connections.find(item => item.id === editing)}
					execute={execute} close={() => edit(null)} /> : <>
					<Button className="AiManager__add" onClick={() => edit("")}>+ {lang.t("Add connection")}</Button>
					{connections.map(item => (
						<ConnectionCard key={item.id} item={item} onEdit={() => edit(item.id)} execute={execute}
							error={errors.get(item.id)} count={models.filter(model => model.connectionId === item.id).length}
							selected={selected} />
					))}
				</>}
			</> : <>
				{!busy && selected && !models.some(item => item.name === selected) &&
					<div role="alert">{lang.t("Selected model unavailable. Refresh the model list.")}</div>}
				{!busy && !models.length && <small>{lang.t("No models found. Add or check a connection.")}</small>}
				<TextInput type="search" aria-label={lang.t("Search models")} placeholder={lang.t("Search models")}
					value={query} onChange={event => setQuery(event.target.value)} />
				{filter && !visible.length && <small role="status">{lang.t("No matching models")}</small>}
				<ModelLibrary key="library" connections={connections} models={models} onOpen={() => switchTab("Catalog", true)} />
				{connections.map(item => {
					const group = visible.filter(model => model.connectionId === item.id);
					if (!group.length) return !filter && item.enabled && errors.get(item.id) ?
						<Button key={item.id} variant="ghost" onClick={() => switchTab("AI connections")}>
							{item.name} · {lang.t("Connection error")} →
						</Button> : null;
					return <details className="AiManager__models" key={item.id} open>
						<summary>{item.name} · {group.length}</summary>
						{group.map(model => (
							<div key={model.name}>
								<div className="AiManager__row AiManager__model" data-selected={selected === model.name}>
									<label className="AiManager__choice">
										<input type="radio" name="preferred-ai-model" checked={selected === model.name}
											onChange={() => {
												select(model.name);
												rememberAiModel(model.name, model.category);
												window.dispatchEvent(new CustomEvent("prm:ai-model-changed", { detail: model.name }));
											}} />
										{model.displayName}
										{selected === model.name && <small>{lang.t("Active")}</small>}
									</label>
									<Button variant="ghost" title={lang.t("Configure")} aria-label={lang.t("Configure") + " · " + model.displayName}
										aria-expanded={editing === model.name} onClick={() => edit(editing === model.name ? null : model.name)}>
										<Icon name="settings" size={16} />
									</Button>
								</div>
								{editing === model.name && <ModelEditor model={model} connection={item} execute={execute} close={() => edit(null)} />}
							</div>
						))}
					</details>;
				})}
			</>}
		</fieldset>
	);
}

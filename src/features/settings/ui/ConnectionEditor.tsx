import { useState } from "react";
import { lang } from "../../../shared/lib/index.js";
import { Button, Select, TextInput } from "../../../shared/ui/index.js";
import { connectionsApi, type Connection } from "../api/connectionsApi.ts";

const presets = [
	{ name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", type: "openai" },
	{ name: "Ollama", baseUrl: "http://127.0.0.1:11434/api", type: "ollama" },
	{ name: "OpenAI-compatible API", baseUrl: "", type: "openai" },
] as const;

export type Execute = (action: () => Promise<unknown>, success?: string, refresh?: boolean) => void;

export default function ConnectionEditor({ initial, execute, close }: {
	initial?: Connection;
	execute: Execute;
	close: () => void;
}) {
	const [form, setForm] = useState<Connection>(initial ?? {
		...presets[0], id: "", category: "local", enabled: true, keyed: false, models: [],
	});
	const [preset, setPreset] = useState("0");
	const [key, setKey] = useState<string>();
	return (
		<div className="AiManager__card">
			{!initial && <label>{lang.t("Connection template")}
				<Select value={preset} onChange={event => {
					const value = event.target.value;
					setPreset(value);
					setForm({ ...form, ...presets[Number(value)] });
					setKey(undefined);
				}}>
					{presets.map((entry, i) => <option value={String(i)} key={entry.name}>{lang.t(entry.name)}</option>)}
				</Select>
			</label>}
			<label>{lang.t("Connection name")}
				<TextInput value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} />
			</label>
			{form.type !== "gemini" && <>
				<label>{lang.t("API address")}
					<TextInput value={form.baseUrl} placeholder={form.type === "ollama" ? presets[1].baseUrl : presets[0].baseUrl}
						onChange={event => setForm({ ...form, baseUrl: event.target.value })} />
				</label>
				<label>{lang.t("Model category")}
					<Select value={form.category} onChange={event =>
						setForm({ ...form, category: event.target.value === "cloud" ? "cloud" : "local" })}>
						<option value="local">{lang.t("Local models")}</option>
						<option value="cloud">{lang.t("Cloud models")}</option>
					</Select>
				</label>
			</>}
			{form.type !== "ollama" && <>
				<label>{lang.t("API key (optional)")}
					<TextInput type="password" autoComplete="new-password" value={key || ""}
						placeholder={initial?.keyed && key === undefined && form.baseUrl === initial.baseUrl ? "••••••••" : ""}
						onChange={event => setKey(event.target.value)} />
				</label>
				{form.type === "gemini" && <small>{lang.t("Leave empty to keep the Gemini API key stored in .env.")}</small>}
				{form.type === "openai" && initial?.keyed && <div className="AiManager__actions">
					<Button variant="ghost" onClick={() => setKey("")}>{lang.t("Clear key")}</Button>
					<small>{lang.t("Changing the address clears the saved key.")}</small>
				</div>}
			</>}
			<div className="AiManager__actions">
				<Button disabled={!form.name.trim() || (form.type !== "gemini" && !form.baseUrl.trim())}
					onClick={() => execute(async () => {
						if (form.type === "gemini" && key?.trim()) await connectionsApi.saveGeminiKey(key);
						await connectionsApi.save(form, form.type === "openai" ? key : undefined);
						close();
					}, "Connection saved.")}>{lang.t("Save")}</Button>
				<Button variant="ghost" onClick={close}>{lang.t("Cancel")}</Button>
			</div>
		</div>
	);
}

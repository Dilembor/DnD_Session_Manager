import { useEffect, useRef, useState } from "react";
import { lang } from "../../../shared/lib/index.js";
import { Button, Select, TextInput } from "../../../shared/ui/index.js";
import { libraryApi, type HubInfo, type LibraryState, type SearchPage, type WeightSet } from "../api/libraryApi.ts";

const gib = 1024 ** 3;
export function bytes(size: number) {
	const unit = size >= gib ? gib : 1024 ** 2;
	return (size / unit).toLocaleString(lang.getLanguage(), { maximumFractionDigits: 2 }) + " " + lang.t(unit === gib ? "GiB" : "MiB");
}

function Estimate({ size, context }: { size: number; context?: number }) {
	const [ram, setRam] = useState("");
	const [vram, setVram] = useState("");
	const [tokens, setTokens] = useState(String(Math.min(context || 8192, 8192)));
	const [cache, setCache] = useState("");
	const total = size / gib + Number(tokens) * Number(cache) / 1024 ** 2 + 1;
	const known = Number(ram) > 0 && vram !== "" && Number(vram) >= 0 && Number(tokens) > 0 && Number(cache) > 0;
	return <details>
		<summary>{lang.t("Estimate memory requirements")}</summary>
		<small>{lang.t("Use available memory on the target server. Estimate includes weights, KV cache and 1 GiB overhead. Actual use may vary.")}</small>
		<div className="SettingsModal__memory">
			{([
				["RAM (GiB)", ram, setRam],
				["VRAM (GiB)", vram, setVram],
				["Context window", tokens, setTokens],
				["KV cache (KiB/token)", cache, setCache],
			] as const).map(([title, value, set]) => (
				<label key={title}>{lang.t(title)}<TextInput type="number" min={0} value={value} onChange={e => set(e.target.value)} /></label>
			))}
		</div>
		<strong>{known ? "≈ " + bytes(total * gib) + " · " + lang.t(total <= Number(vram)
			? "Likely fits in VRAM" : total <= Number(ram) + Number(vram)
				? "May require CPU offload" : "Insufficient memory") : lang.t("Insufficient data")}</strong>
	</details>;
}

function FileChoice({ info, folders, download }: {
	info: HubInfo;
	folders: LibraryState["folders"];
	download: (set: WeightSet, directory: string) => void;
}) {
	const [quant, setQuant] = useState("");
	const [size, setSize] = useState("");
	const [name, setName] = useState("");
	const [folder, setFolder] = useState("");
	const destination = folders.find(item => item.path === folder) ?? folders[0];
	const sets = info.sets.filter(item => (!quant || item.quantization === quant) && (!size || item.size <= Number(size) * gib));
	const current = sets.find(item => item.name === name) ?? sets[0];
	const low = destination?.free != null && current && destination.free < current.size;
	return <div className="AiManager__card">
		<a href={"https://huggingface.co/" + info.id} target="_blank" rel="noreferrer">{info.id} ↗</a>
		<small>{info.author} · {info.architecture || "GGUF"} · {lang.t("License")} — {info.license || lang.t("Not specified")}</small>
		{info.description && <small>{info.description}</small>}
		<div className="SettingsModal__memory">
			<label>{lang.t("Quantization")}
				<Select value={quant} onChange={e => setQuant(e.target.value)}>
					<option value="">{lang.t("All")}</option>
					{Array.from(new Set(info.sets.map(item => item.quantization).filter(Boolean))).map(q =>
						<option key={q} value={q}>{q}</option>)}
				</Select>
			</label>
			<label>{lang.t("Maximum size (GiB)")}<TextInput type="number" min={0} value={size} onChange={e => setSize(e.target.value)} /></label>
		</div>
		{current ? <>
			<label>GGUF
				<Select value={current.name} onChange={e => setName(e.target.value)}>
					{sets.map(set => <option key={set.name} value={set.name}>{set.name} · {bytes(set.size)}</option>)}
				</Select>
			</label>
			<details>
				<summary>{lang.t("Files")} · {current.files.length} · {info.revision.slice(0, 10)}</summary>
				{current.files.map(weight => <div key={weight.path}>{weight.path} · {bytes(weight.size)}</div>)}
			</details>
			<Estimate size={current.size} context={info.context} />
			<label>{lang.t("Download folder")}
				<Select value={destination?.path || ""} onChange={e => setFolder(e.target.value)}>
					{folders.map(item => <option key={item.path} value={item.path}>{item.path}</option>)}
				</Select>
			</label>
			<small>{lang.t("Available space")} · {destination?.free == null ? "—" : bytes(destination.free)}</small>
			{!current.complete && <div role="alert">{lang.t("Incomplete or unsupported GGUF file.")}</div>}
			{low && <div role="alert">{lang.t("Not enough disk space.")}</div>}
			<Button disabled={!current.complete || !destination || low} onClick={() => download(current, destination.path)}>
				{lang.t("Download")} · {bytes(current.size)}
			</Button>
		</> : <small>{lang.t("No matching GGUF files.")}</small>}
	</div>;
}

export default function HubCatalog({ folders, start }: {
	folders: LibraryState["folders"];
	start: (info: HubInfo, name: string, directory: string) => void;
}) {
	const [query, setQuery] = useState("");
	const [page, setPage] = useState<SearchPage>();
	const [info, setInfo] = useState<HubInfo>();
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const controller = useRef<AbortController | null>(null);
	useEffect(() => () => controller.current?.abort(), []);
	async function search(value: string, cursor = "") {
		controller.current?.abort();
		const current = new AbortController();
		controller.current = current;
		const { signal } = current;
		setBusy(true);
		setError("");
		setInfo(undefined);
		try {
			if (value.includes("/")) {
				const data = await libraryApi.info(value.trim(), signal);
				if (!signal.aborted) setInfo(data);
			} else {
				const result = await libraryApi.search(value, cursor, signal);
				if (!signal.aborted) setPage({ ...result, items: cursor ? [...(page?.items || []), ...result.items] : result.items });
			}
		} catch (reason) {
			if (!signal.aborted) setError(reason instanceof Error ? reason.message : "Hugging Face is unavailable.");
		} finally { if (!signal.aborted) setBusy(false); }
	}
	return <>
		<div className="SettingsModal__modelRow">
			<TextInput value={query} placeholder={lang.t("Search GGUF, owner/repo or Hugging Face URL")}
				aria-label="Hugging Face" onChange={e => {
					controller.current?.abort();
					setBusy(false);
					setQuery(e.target.value);
					setPage(undefined);
					setInfo(undefined);
					setError("");
				}} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void search(query); } }} />
			<Button onClick={() => void search(query)}>{lang.t("Search")}</Button>
		</div>
		{busy && <Button variant="ghost" onClick={() => { controller.current?.abort(); setBusy(false); }}>{lang.t("Cancel")}</Button>}
		{!busy && !error && !page && !info && <div className="AiLibrary__empty">
			<strong>{lang.t("Find a GGUF model")}</strong>
			<small>{lang.t("Enter a model name, repository or Hugging Face URL.")}</small>
		</div>}
		{error && <div role="alert">{lang.t(error)}</div>}
		{info ? <>
			{page && <Button variant="ghost" onClick={() => setInfo(undefined)}>{lang.t("Back to results")}</Button>}
			<FileChoice info={info} folders={folders} download={(set, folder) => start(info, set.name, folder)} />
		</> : page && <>
			{!page.items.length && lang.t("No models found")}
			{page.items.map(item => <div key={item.id} className="AiManager__row">
				<Button variant="ghost" onClick={() => void search(item.id)}>{item.id}</Button>
				<small>↓ {item.downloads?.toLocaleString()}</small>
			</div>)}
			{page.cursor && <Button disabled={busy} onClick={() => void search(query, page.cursor!)}>{lang.t("Load more")}</Button>}
		</>}
	</>;
}

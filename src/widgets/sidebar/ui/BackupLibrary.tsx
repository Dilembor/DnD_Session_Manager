import "../../../assets/components/DriveSync.css";
import { useEffect, useState, type ReactNode } from "react";
import { backupApi } from "../../../features/backup/index.js";
import { downloadBlob, formatBytes, lang } from "../../../shared/lib/index.js";
import { Button, Checkbox, Select } from "../../../shared/ui/index.js";

type Row = {
	id: string;
	name: string;
	remote: boolean;
	at: number;
	size: number;
	kind: "manual" | "automatic" | "safety";
};
type Schedule = { enabled: boolean; mirror: boolean; hours: number; keep: number };
type Status = { rows: Row[]; schedule: Schedule; failure: string };
type Preview = { token: string; added: string[]; removed: string[]; updated: string[]; application: boolean };
const t = (key: string) => lang.t(key);
function summary(info: Preview) {
	return [
		[t("Added campaigns"), info.added],
		[t("Updated campaigns"), info.updated],
		[t("Removed campaigns"), info.removed],
	]
		.map(([label, items]) => label + " · " + ((items as string[]).join(", ") || "—"))
		.concat(
			info.application ? [t("Application data will change")] : [],
			t("A local safety copy will be created first. This replaces all project data and clears undo history."),
		)
		.join("\n");
}
export async function restoreFile(file: File) {
	const form = new FormData();
	form.append("archive", file);
	const preview = await backupApi.library<Preview>("preview", form);
	if (!window.confirm(summary(preview))) return false;
	form.append("token", preview.token);
	await backupApi.library("restore", form);
	return true;
}
const kinds = { manual: "Manual backup", automatic: "Automatic backup", safety: "Before restore" };
function describe(row: Row) {
	return (
		new Date(row.at).toLocaleString(lang.getLanguage(), { dateStyle: "short", timeStyle: "short" }) +
		" · " +
		formatBytes(row.size)
	);
}
export default function BackupLibrary({
	account,
	openDrive,
	children,
	locked,
}: {
	account?: string;
	openDrive: () => void;
	children: ReactNode;
	locked: boolean;
}) {
	const [status, setStatus] = useState<Status>();
	const [cloud, setCloud] = useState<Row[]>([]);
	const [filter, setFilter] = useState("All");
	const [error, setError] = useState("");
	const [cloudError, setCloudError] = useState("");
	const [busy, setBusy] = useState(false);
	const [generation, refresh] = useState(0);
	const [preview, setPreview] = useState<{ row: Row; info: Preview }>();
	useEffect(() => {
		let active = true;
		backupApi
			.library<Status>("status")
			.then((s) => {
				if (active) setStatus(s);
			})
			.catch((e) => {
				if (active) setError(t(e.message));
			});
		return () => {
			active = false;
		};
	}, [generation]);
	useEffect(() => {
		let active = true;
		setCloud([]);
		setCloudError("");
		if (account && filter !== "Local")
			backupApi
				.library<Row[]>("cloud")
				.then((s) => {
					if (active) setCloud(s);
				})
				.catch((e) => {
					if (active) setCloudError(t(e.message));
				});
		return () => {
			active = false;
		};
	}, [account, generation, filter]);
	const disabled = locked || busy;
	async function run(task: () => Promise<void>) {
		setBusy(true);
		setError("");
		try {
			await task();
		} catch (e) {
			setError(e instanceof Error ? t(e.message) : String(e));
		} finally {
			setBusy(false);
		}
	}
	useEffect(() => {
		if (preview) document.getElementById("backup-preview")?.scrollIntoView({ block: "nearest" });
	}, [preview]);
	const config = status?.schedule;
	function configure(patch: Partial<Schedule>) {
		void run(async () => {
			const next = await backupApi.library<Status>("configure", { ...config, ...patch });
			setStatus(next);
			refresh((n) => n + 1);
		});
	}
	const rows = [
		...(filter === "Google Drive" ? [] : (status?.rows ?? [])),
		...(filter === "Local" ? [] : cloud),
	].sort((a, b) => b.at - a.at);
	const last = status?.rows[0];
	return (
		<>
			<div className="DriveSync__actions">
				<Button
					variant="primary"
					disabled={disabled}
					onClick={() =>
						void run(async () => {
							setStatus(await backupApi.library<Status>("create"));
							setFilter("All");
						})
					}
				>
					{t("Create local backup")}
				</Button>
				<small>{last ? t("Latest local backup") + " · " + describe(last) : t("No local backups")}</small>
			</div>
			{config && (
				<fieldset className="DriveSync__schedule" disabled={disabled}>
					<legend>{t("Automatic backups")}</legend>
					<Checkbox
						checked={config.enabled}
						label={t("Back up while the server is running")}
						onChange={(enabled) => configure({ enabled })}
					/>
					<div className="DriveSync__actions">
						<label>
							{t("Frequency")}{" "}
							<Select value={config.hours} onChange={(e) => configure({ hours: Number(e.target.value) })}>
								{[1, 24, 168].map((h, i) => (
									<option key={h} value={h}>
										{t(["Hourly", "Daily", "Weekly"][i])}
									</option>
								))}
							</Select>
						</label>
						<label>
							{t("Keep latest")}{" "}
							<Select value={config.keep} onChange={(e) => configure({ keep: Number(e.target.value) })}>
								{[1, 3, 7, 14, 30].map((n) => (
									<option key={n}>{n}</option>
								))}
							</Select>
						</label>
						<label>
							{t("Destination")}{" "}
							<Select
								value={config.mirror ? "both" : "local"}
								onChange={(e) => configure({ mirror: e.target.value === "both" })}
							>
								<option value="local">{t("Local")}</option>
								<option value="both" disabled={!account}>
									{t("Local and Google Drive")}
								</option>
							</Select>
						</label>
					</div>
					<small>{t("Only automatic backups are rotated. Missed backups run when the server starts.")}</small>
				</fieldset>
			)}
			{status?.failure && <div role="alert">{t(status.failure)}</div>}
			{error && <div role="alert">{error}</div>}
			<div className="DriveSync__actions">
				<strong>{t("Backup history")}</strong>
				{["All", "Local", "Google Drive"].map((key) => (
					<Button
						key={key}
						variant={filter === key ? "primary" : "ghost"}
						aria-pressed={filter === key}
						onClick={() => {
							setFilter(key);
							setPreview(undefined);
						}}
					>
						{t(key)}
					</Button>
				))}
				<Button disabled={disabled} onClick={() => refresh((n) => n + 1)}>
					{t("Refresh")}
				</Button>
			</div>
			{cloudError && <div role="alert">{cloudError}</div>}
			{preview && (
				<div id="backup-preview" className="DriveSync__review">
					<strong>
						{t("Restore backup")} · {describe(preview.row)}
					</strong>
					<p className="DriveSync__summary">{summary(preview.info)}</p>
					<div className="DriveSync__actions">
						<Button onClick={() => setPreview(undefined)} disabled={disabled}>
							{t("Cancel")}
						</Button>
						<Button
							disabled={disabled}
							onClick={() =>
								void run(async () => {
									await backupApi.library("restore", {
										id: preview.row.id,
										remote: preview.row.remote,
										token: preview.info.token,
									});
									window.location.reload();
								})
							}
						>
							{t("Replace all existing data")}
						</Button>
					</div>
				</div>
			)}
			{!!rows.length && (
				<div className="DriveSync__versionList">
					{rows.map((row) => (
						<div className="DriveSync__version DriveSync__backupRow" key={row.id}>
							<span>
								<strong>
									{t(kinds[row.kind])} · {row.remote ? "Google Drive" : t("Local")}
								</strong>
								<br />
								{describe(row)}
							</span>
							<div className="DriveSync__actions">
								<Button
									disabled={disabled}
									onClick={() =>
										void run(async () => {
											const info = await backupApi.library<Preview>("preview", {
												id: row.id,
												remote: row.remote,
											});
											setPreview({ row, info });
										})
									}
								>
									{t("Restore")}
								</Button>
								<Button
									disabled={disabled}
									onClick={() =>
										void run(async () => {
											downloadBlob(await backupApi.downloadCopy(row.id, row.remote), row.name);
										})
									}
								>
									{t("Download")}
								</Button>
								<Button
									disabled={disabled}
									onClick={() => {
										if (window.confirm(t("Delete backup?") + " " + describe(row)))
											void run(async () => {
												await backupApi.library("remove", { id: row.id, remote: row.remote });
												setPreview(undefined);
												refresh((n) => n + 1);
											});
									}}
								>
									{t("Delete")}
								</Button>
							</div>
						</div>
					))}
				</div>
			)}
			{filter !== "Local" && children}
			<Button variant="ghost" onClick={openDrive}>
				{t(account ? "Google Drive settings" : "Connect Google Drive")}
			</Button>
		</>
	);
}

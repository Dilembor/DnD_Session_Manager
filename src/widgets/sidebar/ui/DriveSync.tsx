import BackupLibrary from "./BackupLibrary.tsx";
import { formatBytes, lang } from "../../../shared/lib/index.js";
import "../../../assets/components/DriveSync.css";
import { useEffect, useState } from "react";

import { Input } from "../../../features/editor/ui/index.js";
import { Button, Checkbox } from "../../../shared/ui/index.js";

type Counts = { records: number; images: number; deleted: number; removedImages: number; campaigns: number };
type Stats = { upload: Counts; download: Counts };
type Status = {
	cleanupWarning?: string;
	checking?: boolean;
	mode?: string;
	lastExit?: { at?: number; result?: string };
	stats?: Stats;
	history?: { digest: string; at?: number; campaigns: number; images: number }[];
	review?: { reason: string; direction: string; restore?: string; token: string; stats: Stats };
	dirty?: boolean;
	failed?: boolean;
	exitError?: string;
	email?: string;
	startup?: boolean;
	exit?: boolean;
	folder?: string;
	last?: number;
	message?: string;
	conflict?: string;
	busy?: boolean;
	changed?: boolean;
	url?: string;
	redirectUri?: string;
};
async function request<T = Status>(action: string, data: object = {}): Promise<T> {
	const response = await fetch("/api/drive/" + action, {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-DnD": "1" },
		body: JSON.stringify(data),
	});
	if (!response.ok)
		throw Error(
			response.status === 403 ? "Open the app locally on this computer." : await response.text(),
		);
	return response.json();
}
function translateStatus(value: string) {
	const conflict = /^Conflicting changes to (.*)\. Select the version to keep for conflicts\.$/.exec(value);
	if (conflict)
		return lang.t("Conflicting changes to {field}. Choose which version to keep.", { field: conflict[1] });
	const match = /^Confirm replacement: (\d+) campaigns, (\d+) images$/.exec(value);
	if (match)
		return lang.t("Confirm replacement of {campaigns} campaigns and {images} images", {
			campaigns: match[1],
			images: match[2],
		});
	return lang.t(value.replace(/^Error: /, ""));
}
function label(s: Status) {
	return s.busy
		? "Syncing"
		: s.review || s.conflict
			? "Review"
			: s.failed || s.exitError
				? "Error"
				: !s.email
					? "Offline"
					: s.checking
						? "Checking"
						: s.dirty
							? "Unsynced"
							: s.last
								? "Synced"
								: "Not synced";
}
function useDriveStatus() {
	const [status, setStatus] = useState<Status>({});
	useEffect(() => {
		let stop = false;
		let latest = 0;
		const refresh = () => {
			const id = ++latest;
			return request("status")
				.then((s) => {
					if (!stop && id === latest) setStatus(s);
				})
				.catch((e) => {
					if (!stop && id === latest) setStatus({ failed: true, message: translateStatus(String(e)) });
				});
		};
		void refresh();
		const refreshVisible = () => {
			if (!document.hidden) void refresh();
		};
		const id = setInterval(refreshVisible, 15000);
		document.addEventListener("visibilitychange", refreshVisible);
		window.addEventListener("drive:refresh", refresh);
		return () => {
			stop = true;
			clearInterval(id);
			document.removeEventListener("visibilitychange", refreshVisible);
			window.removeEventListener("drive:refresh", refresh);
		};
	}, []);
	return status;
}
function Summary({ stats }: { stats: Stats }) {
	return (
		<div className="DriveSync__stats">
			{(["download", "upload"] as const).map((k) => {
				const c = stats[k];
				return (
					<div key={k}>
						<strong>{k === "download" ? lang.t("On this computer") : lang.t("On Google Drive")}</strong>
						<div>
							{lang.t("Added or updated")} · {lang.t("Records")}: {c.records} · {lang.t("Images")}: {c.images}
						</div>
						<div>
							{lang.t("Deleted")}: {c.deleted}
							{c.deleted > 0
								? " (" +
									lang.t("Campaigns") +
									": " +
									c.campaigns +
									", " +
									lang.t("Images") +
									": " +
									c.removedImages +
									")"
								: ""}
						</div>
					</div>
				);
			})}
		</div>
	);
}
type Version = {
	id: string;
	onPC?: boolean;
	latest?: boolean;
	at?: number;
	campaigns: number;
	images: number;
	bytes: number;
	diff?: Counts;
	error?: string;
};
type Catalogue = {
	localImages: number;
	localCampaigns: number;
	rows: Version[];
	nonce: string;
	bytes: number;
	extra: number;
	partial: boolean;
};
function date(v: Version) {
	return v.at
		? new Date(v.at).toLocaleString(lang.getLanguage(), { dateStyle: "short", timeStyle: "short" })
		: lang.t("Saved checkpoint");
}
function Versions({ locked, sync }: { locked: boolean; sync: (mode: string, id?: string) => void }) {
	const [report, setReport] = useState<Catalogue>();
	const [checked, setChecked] = useState<string[]>([]);
	const [picked, pick] = useState("");
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState("");
	const [deleting, setDeleting] = useState(false);
	const [phrase, setPhrase] = useState("");
	const rows = report?.rows || [];
	const selected = rows.find((v) => v.id === picked);
	const all = !!rows.length && checked.length === rows.length;
	const current = rows.some((v) => v.latest && checked.includes(v.id));
	const required = all ? "DELETE ALL" : current ? "DELETE CURRENT" : "";
	const disabled = locked || loading;
	async function refresh(remove = false) {
		setLoading(true);
		setError("");
		setDeleting(false);
		setPhrase("");
		try {
			if (remove) {
				const result = await request<{ cleared?: boolean }>("versions", {
					remove: checked,
					nonce: report?.nonce,
					phrase,
					replacement: picked,
				});
				window.dispatchEvent(new Event("drive:refresh"));
				if (result.cleared) {
					setReport(undefined);
					setChecked([]);
					return;
				}
			}
			const data = await request<Catalogue>("versions");
			setReport(data);
			setChecked([]);
			pick("");
		} catch (e) {
			setError(translateStatus(String(e)));
			setReport(undefined);
			setChecked([]);
		} finally {
			setLoading(false);
		}
	}
	return (
		<div className="DriveSync__versions">
			<div className="DriveSync__actions">
				<strong>
					{lang.t("Drive versions")} {report ? "(" + rows.length + ")" : ""}
				</strong>
				<Button disabled={disabled} onClick={() => void refresh()}>
					{loading ? lang.t("Reading Drive…") : report ? lang.t("Refresh") : lang.t("Find all versions")}
				</Button>
			</div>
			{error && <div role="alert">{error}</div>}
			{report && (
				<>
					<div>
						<strong>{lang.t("This PC at last check")}</strong> · {lang.t("Campaigns")}:{" "}
						{report.localCampaigns} · {lang.t("Images")}: {report.localImages} ·{" "}
						{rows.some((v) => v.onPC)
							? rows.some((v) => v.onPC && v.latest)
								? lang.t("Matches latest")
								: lang.t("Matches an earlier version")
							: lang.t("No exact match")}
					</div>
					<div>
						{lang.t("Previous versions")} · {report.partial ? lang.t("at least ") : ""}
						{formatBytes(report.bytes)} {lang.t("total")} · {formatBytes(report.extra)}{" "}
						{lang.t("exclusive to history")}
					</div>
					<small>
						{lang.t("Shared files are counted once. Changes are relative to the previous version.")}
					</small>
					<div className="DriveSync__actions">
						<Checkbox
							disabled={disabled || deleting}
							checked={all}
							label={lang.t("Select all for deletion")}
							onChange={() => setChecked(all ? [] : rows.map((v) => v.id))}
						/>
						<Button
							variant="ghost"
							disabled={!checked.length || disabled || deleting}
							onClick={() => setDeleting(true)}
						>
							{lang.t("Delete selected")} ({checked.length})
						</Button>
					</div>
					<div className="DriveSync__versionList">
						{rows.map((v) => (
							<div className="DriveSync__version" data-picked={picked === v.id} key={v.id}>
								<Checkbox
									aria-label={lang.t("Mark for deletion") + " " + date(v)}
									disabled={disabled || deleting}
									checked={checked.includes(v.id)}
									onChange={() =>
										setChecked(
											checked.includes(v.id) ? checked.filter((k) => k !== v.id) : [...checked, v.id],
										)
									}
								/>
								<label>
									<input
										type="radio"
										name="version"
										disabled={disabled || !!v.error}
										checked={picked === v.id}
										onChange={() => pick(v.id)}
									/>
									<span>
										<strong>
											{date(v)} {v.latest ? lang.t("· Latest") : ""}
											{v.onPC ? lang.t(" · This PC") : ""}
										</strong>
										{v.error ? (
											<small>{translateStatus(v.error)}</small>
										) : (
											<>
												<small>
													{lang.t("Campaigns")}: {v.campaigns} · {lang.t("Images")}: {v.images}
												</small>
												{v.diff && (
													<small>
														{lang.t("Added or updated")} · {lang.t("Records")}: {v.diff.records} ·{" "}
														{lang.t("Images")}: {v.diff.images} · {lang.t("Deleted")}: {v.diff.deleted}
													</small>
												)}
											</>
										)}
									</span>
									<strong>{v.bytes != null ? formatBytes(v.bytes) : "—"}</strong>
								</label>
							</div>
						))}
					</div>
					{deleting ? (
						<div className="DriveSync__review">
							<strong>{lang.t("Permanently delete {count} versions?", { count: checked.length })}</strong>
							<p>{lang.t("This cannot be undone. Local backups and shared files remain.")}</p>
							{all ? (
								<p>{lang.t("The current index and all its revisions will be removed. Sync will pause.")}</p>
							) : (
								current && (
									<p>
										{lang.t("Select an unmarked replacement. New current version")} ·
										{selected ? date(selected) : lang.t("none")}.
									</p>
								)
							)}
							{required && (
								<label>
									{lang.t("Type to confirm")} {required}
									<Input value={phrase} onChange={(e) => setPhrase(e.target.value)} />
								</label>
							)}
							{all && report.partial && (
								<p>{lang.t("Full deletion is disabled because the scan was incomplete.")}</p>
							)}
							<div className="DriveSync__actions">
								<Button
									disabled={disabled}
									onClick={() => {
										setDeleting(false);
										setPhrase("");
									}}
								>
									{lang.t("Cancel")}
								</Button>
								<Button
									disabled={
										disabled ||
										phrase !== required ||
										(all && report.partial) ||
										(current && !all && (!selected || checked.includes(picked)))
									}
									onClick={() => void refresh(true)}
								>
									{lang.t("Permanently delete")}
								</Button>
							</div>
						</div>
					) : (
						<>
							<small>
								{lang.t("Choose one version with the round selector. Checkboxes are only for deletion.")}
							</small>
							<div className="DriveSync__actions">
								<Button
									disabled={disabled || !selected}
									onClick={() =>
										sync(selected?.latest ? "drive" : "download", selected?.latest ? undefined : picked)
									}
								>
									{lang.t("Download selected to this PC")}
								</Button>
								<Button
									disabled={disabled || !selected || selected.latest}
									onClick={() => sync("restore", picked)}
								>
									{lang.t("Make current on Drive and PC")}
								</Button>
							</div>
						</>
					)}
				</>
			)}
		</div>
	);
}
export default function DriveSync({
	section,
	navigate,
}: {
	section: "drive" | "backups";
	navigate: (s: "drive" | "backups") => void;
}) {
	const status = useDriveStatus();
	const [generation, reset] = useState(0);
	const [client, setClient] = useState(() => localStorage.getItem("dnd.google.client") || "");
	const [secret, setSecret] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	async function perform(action: string, body: object = {}) {
		setBusy(true);
		setError("");
		try {
			const result = await request(action, body);
			if (result.url) {
				window.location.assign(result.url);
				return;
			}
			if (
				action === "disconnect" ||
				(action === "sync" && (result.changed || ("confirm" in body && body.confirm)))
			)
				reset((n) => n + 1);
			if (result.changed) {
				sessionStorage.setItem("showDriveStatus", "1");
				window.location.reload();
				return;
			}
		} catch (e) {
			setError(translateStatus(String(e)));
		} finally {
			window.dispatchEvent(new Event("drive:refresh"));
			setBusy(false);
		}
	}
	const locked = busy || status.busy;
	const sync = (direction: string, restore?: string, confirm?: string) =>
		void perform("sync", { manual: true, direction, restore, confirm });
	const review = status.review;
	useEffect(() => {
		if (review?.token) document.getElementById("drive-confirm")?.scrollIntoView({ block: "nearest" });
	}, [review?.token]);
	function login() {
		localStorage.setItem("dnd.google.client", client.trim());
		void perform("login", { client_id: client.trim(), client_secret: secret.trim() });
		setSecret("");
	}
	return (
		<section className="DriveSync">
			{section === "drive" && <h2>Google Drive</h2>}
			{section === "drive" && (
				<div role="status">
					{busy || status.busy
						? lang.t("Checking Drive…")
						: error ||
							(status.checking
								? lang.t("Checking local data…")
								: status.dirty && !status.failed && !status.conflict
									? lang.t("Unsynced changes")
									: translateStatus(status.message || label(status)))}
				</div>
			)}
			{review && (
				<div id="drive-confirm" className="DriveSync__review" role="alert">
					<strong>{translateStatus(review.reason)}</strong>
					<p>
						{review.direction === "download"
							? lang.t(
									"Replace only this computer’s library? Drive stays unchanged and automatic sync pauses.",
								)
							: review.direction === "restore"
								? lang.t("Use this version on this PC and publish it as the latest for all devices?")
								: review.direction === "local"
									? lang.t("Replace Google Drive with this computer’s library?")
									: review.direction === "drive"
										? lang.t("Replace this computer’s library with Google Drive?")
										: lang.t("Apply these deletions?")}
					</p>
					<Summary stats={review.stats} />
					<div className="DriveSync__actions">
						<Button disabled={locked} onClick={() => void perform("cancel")}>
							{lang.t("Cancel")}
						</Button>
						<Button disabled={locked} onClick={() => sync(review.direction, review.restore, review.token)}>
							{lang.t("Confirm changes")}
						</Button>
					</div>
				</div>
			)}
			{section === "backups" ? (
				<BackupLibrary
					account={status.email}
					locked={!!locked || !!review}
					openDrive={() => navigate("drive")}
				>
					{error && <div role="alert">{error}</div>}
					{status.email && (
						<>
							{" "}
							<small>
								{lang.t(
									"Drive keeps the latest version and up to 6 previous versions. Older index revisions are deleted automatically.",
								)}
							</small>
							{status.cleanupWarning && <div role="alert">{translateStatus(status.cleanupWarning)}</div>}
							<Versions key={generation} locked={!!locked || !!review} sync={sync} />
						</>
					)}
				</BackupLibrary>
			) : status.email ? (
				<>
					<div>{status.email}</div>
					{status.folder && (
						<a
							target="_blank"
							rel="noreferrer"
							href={"https://drive.google.com/drive/folders/" + status.folder}
						>
							{lang.t("Open Drive folder ↗")}
						</a>
					)}
					{status.last && (
						<div>
							{lang.t("Last successful sync")} ·{" "}
							{new Date(status.last).toLocaleString(lang.getLanguage(), {
								dateStyle: "short",
								timeStyle: "short",
							})}{" "}
							{status.mode && "· " + lang.t(status.mode)}
						</div>
					)}
					{status.lastExit?.at && (
						<small>
							{lang.t("Last exit")} ·{" "}
							{new Date(status.lastExit.at).toLocaleString(lang.getLanguage(), {
								dateStyle: "short",
								timeStyle: "short",
							})}{" "}
							· {translateStatus(status.lastExit.result || "")}
						</small>
					)}
					{(["startup", "exit"] as const).map((mode) => (
						<Checkbox
							key={mode}
							checked={!!status[mode]}
							disabled={locked}
							label={lang.t(mode === "startup" ? "Sync at startup" : "Sync after the last tab closes")}
							onChange={(enabled) => void perform("auto", { mode, enabled })}
						/>
					))}
					<div className="DriveSync__actions">
						<Button variant="primary" disabled={locked || !!review} onClick={() => sync("sync")}>
							{lang.t("Sync now")}
						</Button>
					</div>
					<details open={!!status.conflict}>
						<summary>{lang.t("Advanced actions")}</summary>
						<div className="DriveSync__actions">
							<Button disabled={locked || !!review} onClick={() => sync("drive")}>
								{lang.t("Download latest from Drive")}
							</Button>
							<Button disabled={locked || !!review} onClick={() => sync("local")}>
								{lang.t("Upload this PC to Drive")}
							</Button>
						</div>
					</details>
					{status.stats && (
						<details>
							<summary>{lang.t("Sync details")}</summary>
							<>
								<strong>{lang.t("Last successful sync")}</strong>
								<Summary stats={status.stats} />
							</>
						</details>
					)}
					<Button variant="ghost" onClick={() => navigate("backups")}>
						{lang.t("Backup history")}
					</Button>{" "}
					<Button variant="ghost" disabled={locked} onClick={() => void perform("disconnect")}>
						{lang.t("Sign out")}
					</Button>
				</>
			) : (
				<>
					<label>
						{lang.t("Google OAuth Client ID")}
						<Input value={client} onChange={(e) => setClient(e.target.value)} />
					</label>
					<label>
						{lang.t("Client secret")}
						<Input
							type="password"
							autoComplete="off"
							value={secret}
							onChange={(e) => setSecret(e.target.value)}
						/>
					</label>
					<small>
						{lang.t(
							"Enable Google Drive API and create a Web OAuth client. Credentials are stored locally outside project backups.",
						)}
					</small>
					{status.redirectUri && <small>{lang.t("Web client redirect URI")} · {status.redirectUri}</small>}
					<Button disabled={locked || !client || !secret} onClick={login}>
						{lang.t("Sign in with Google")}
					</Button>
				</>
			)}
			{status.exitError && (
				<div role="alert">
					{lang.t("Previous exit sync failed")} · {translateStatus(status.exitError)}
				</div>
			)}
		</section>
	);
}

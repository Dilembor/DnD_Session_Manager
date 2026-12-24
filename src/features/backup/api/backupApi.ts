import { request, requestBlob } from "../../../shared/api/index.ts";

export type BackupImportStrategy = "append" | "replace_by_id" | "wipe_and_replace";
export type BackupImportMode = "all" | "campaign";
export type CampaignBackupBundle = Record<string, unknown>;

export interface BackupImportResult {
	ok: true;
	imported: number;
	strategy: BackupImportStrategy;
}

export const backupApi = {
	library: <T>(
		action: "status" | "cloud" | "create" | "configure" | "remove" | "preview" | "restore",
		data: object = {},
	) =>
		request<T>("/backup-library/" + action, {
			method: "POST",
			headers: { "X-PRM-Backup": "1" },
			body: data instanceof FormData ? data : JSON.stringify(data),
		}).then((result) => {
			if (result == null) throw new Error("Request error");
			return result;
		}),
	downloadCopy: (id: string, remote: boolean) =>
		requestBlob("/backup-library/download", {
			method: "POST",
			headers: { "X-PRM-Backup": "1", "Content-Type": "application/json" },
			body: JSON.stringify({ id, remote }),
		}),
	exportAll: () => request<CampaignBackupBundle[]>("/export-all"),
	exportAllArchive: () => requestBlob("/export-all/archive"),
	importAll: (
		data: CampaignBackupBundle | CampaignBackupBundle[],
		strategy: BackupImportStrategy = "append",
	) =>
		request<BackupImportResult>(`/import-all?strategy=${encodeURIComponent(strategy)}`, {
			method: "POST",
			body: JSON.stringify(data),
		}),
	importArchive: (file: Blob, mode: BackupImportMode = "all", strategy: BackupImportStrategy = "append") => {
		const formData = new FormData();
		formData.append("archive", file);
		const query = new URLSearchParams({ mode, strategy });
		return request<BackupImportResult>(`/import-archive?${query.toString()}`, {
			method: "POST",
			body: formData,
		});
	},
};

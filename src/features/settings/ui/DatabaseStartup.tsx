import { useEffect, useState, type ReactNode } from "react";
import { lang, setSourceCatalog } from "../../../shared/lib/index.js";
import { clearApplicationCaches } from "../model/databaseUpdate.ts";
import { settingsApi, type DatabaseUpdateState } from "../api/settingsApi.ts";
import { SettingsDatabaseUpdateGroup } from "./SettingsModalView.tsx";
import "../../../assets/components/SettingsModal.css";

export default function DatabaseStartup({ children }: { children: ReactNode }) {
	const [ready, setReady] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [state, setState] = useState<DatabaseUpdateState | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let stopped = false;
		let timer: number;
		async function check(poll = false) {
			try {
				const result = poll
					? { state: await settingsApi.getDatabaseUpdateStatus() }
					: await settingsApi.initializeDatabase();
				if (stopped) return;
				if (result && "sources" in result) {
					setSourceCatalog(result.sources);
					setReady(true);
					return;
				}
				const job = result?.state;
				if (!job) throw new Error(lang.t("Database update failed"));
				setState(job);
				if (job.status === "failed") {
					throw new Error(job.error || lang.t("Database update failed"));
				}
				if (job.status === "completed") await clearApplicationCaches();
				if (stopped) return;
				timer = window.setTimeout(() => void check(job.status === "running"), 800);
			} catch (cause) {
				if (!stopped) setError(cause instanceof Error ? cause.message : String(cause));
			}
		}
		void check();
		return () => {
			stopped = true;
			window.clearTimeout(timer);
		};
	}, [attempt]);

	if (ready) return children;
	return (
		<main className="SettingsModal DatabaseStartup">
			{!state && !error ? <p role="status">{lang.t("Loading...")}</p> : (
				<SettingsDatabaseUpdateGroup
					state={error && state?.status === "running" ? null : state}
					error={error}
					isStarting={!error}
					isCacheCleared={false}
					onReloadPage={() => window.location.reload()}
					onStartUpdate={() => {
						setState(null);
						setError(null);
						setAttempt(value => value + 1);
					}}
				/>
			)}
		</main>
	);
}

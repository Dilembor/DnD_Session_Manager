import { useEffect, useState, type ReactNode } from "react";
import { lang, setSourceCatalog } from "../../../shared/lib/index.js";
import { clearApplicationCaches } from "../model/databaseUpdate.ts";
import { settingsApi, type DatabaseUpdateState } from "../api/settingsApi.ts";
import { SettingsDatabaseUpdateGroup } from "./SettingsModalView.tsx";
import "../../../assets/components/SettingsModal.css";

const startupRetryLimit = 30;

function isTemporaryStartupError(cause: unknown) {
	return cause instanceof TypeError ||
		(cause instanceof Error && "status" in cause &&
			typeof cause.status === "number" && cause.status >= 500);
}

export default function DatabaseStartup({ children }: { children: ReactNode }) {
	const [ready, setReady] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [state, setState] = useState<DatabaseUpdateState | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let stopped = false;
		let timer: number;
		async function check(poll = false, retries = 0) {
			let waitingForResponse = true;
			try {
				const result = poll
					? { state: await settingsApi.getDatabaseUpdateStatus() }
					: await settingsApi.initializeDatabase();
				waitingForResponse = false;
				if (stopped) return;
				if (result && "sources" in result) {
					setSourceCatalog(result.sources);
					setReady(true);
					return;
				}
				const job = result?.state;
				if (!job) throw new Error(lang.t("Database update failed"));
				setState(job);
				const update = job.steps.find(step => step.id === "database:update");
				if (update?.status === "completed") {
					await clearApplicationCaches();
					if (!stopped) void check();
					return;
				}
				if (job.status === "failed") {
					throw new Error(update?.error || job.error || lang.t("Database update failed"));
				}
				timer = window.setTimeout(() => void check(job.status === "running"), 800);
			} catch (cause) {
				if (stopped) return;
				if (waitingForResponse && retries < startupRetryLimit && isTemporaryStartupError(cause)) {
					timer = window.setTimeout(() => void check(poll, retries + 1), 1000);
					return;
				}
				setError(cause instanceof Error ? cause.message : String(cause));
			}
		}
		void check();
		return () => {
			stopped = true;
			window.clearTimeout(timer);
		};
	}, [attempt]);

	if (ready) return children;
	function retry() {
		setState(null);
		setError(null);
		setAttempt(value => value + 1);
	}

	return (
		<main className="SettingsModal DatabaseStartup">
			{!state && !error && <p role="status">{lang.t("Loading...")}</p>}
			{!state && error && (
				<>
					<p role="alert">{error}</p>
					<button type="button" onClick={retry}>{lang.t("Retry")}</button>
				</>
			)}
			{state && (
				<SettingsDatabaseUpdateGroup
					state={error && state?.status === "running" ? null : state}
					error={error}
					isStarting={!error}
					isCacheCleared={false}
					onReloadPage={() => window.location.reload()}
					onStartUpdate={retry}
				/>
			)}
		</main>
	);
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { campaignApi } from "../../../entities/campaign/index.js";
import { bestiaryApi } from "../../../entities/bestiary/index.js";
import { historyApi } from "../../../entities/history/index.js";
import { spellApi } from "../../../entities/spell/index.js";
import {
	getIgnoreSourcesListFromSelectedSources,
	getSelectedSourcesFromIgnoreList,
	normalizeIgnoreSourcesList,
} from "../../../entities/reference/index.js";
import { lang } from "../../../shared/lib/index.js";
import {
	settingsApi,
	type DatabaseUpdateState,
	type SettingsStorageOverview,
} from "../api/settingsApi.ts";
import {
	clearApplicationCaches,
	normalizeDatabaseUpdateState,
} from "../model/databaseUpdate.ts";
import {
	DEFAULT_IMAGE_PROMPT_BASE_PROMPT,
	GLOBAL_SETTINGS_SCOPE,
	buildCampaignIgnoreSourcesMap,
	buildPromptSettingsPayload,
	mergeContentSourceOptions,
	normalizeSavedIgnoreSources,
	normalizeSavedPromptSettings,
	normalizeSettingsCampaigns,
	normalizeSettingsStorageOverview,
	resolveScopedStorageSummary,
	resolveSelectedPromptSettings,
	resolveSelectedSimplifiedNotesSettings,
	resolveSelectedSourceSettings,
	resolveSettingsScope,
	setCampaignIgnoreSourcesForScope,
	setCampaignSimplifiedNotesSetting,
	setSettingsPromptForScope,
	type CampaignIgnoreSourcesMap,
	type SettingsPromptMap,
	type SettingsSaveStatus,
	type SettingsStorageAction,
} from "../model/settingsModal.ts";
import type { Theme } from "../model/theme.ts";
import type { SettingsModalViewProps } from "./SettingsModalView.tsx";
import type { SettingsModalRuntime } from "./settingsModalComposition.ts";

function useSettingsScopeRecovery(options: {
	selectedScope: string;
	setSelectedScope: (scope: string) => void;
	activeCampaignSlug: string | null;
	campaigns: ReturnType<typeof normalizeSettingsCampaigns>;
}): void {
	const { selectedScope, setSelectedScope, activeCampaignSlug, campaigns } =
		options;
	useEffect(() => {
		const nextScope = resolveSettingsScope(
			selectedScope,
			activeCampaignSlug,
			campaigns,
		);
		if (nextScope !== selectedScope) setSelectedScope(nextScope);
	}, [activeCampaignSlug, campaigns, selectedScope, setSelectedScope]);
}

interface QueuedAutosaveOptions<T> {
	delay?: number;
	onSave: (value: T, isLatest: () => boolean) => Promise<void>;
}

function useQueuedAutosave<T>({
	delay = 500,
	onSave,
}: QueuedAutosaveOptions<T>) {
	const onSaveRef = useRef(onSave);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pendingRef = useRef<{ value: T; version: number } | null>(null);
	const queueRef = useRef<Promise<void>>(Promise.resolve());
	const versionRef = useRef(0);
	onSaveRef.current = onSave;

	const flush = useCallback(() => {
		if (timerRef.current) clearTimeout(timerRef.current);
		timerRef.current = null;
		const pending = pendingRef.current;
		pendingRef.current = null;
		if (!pending) return;

		queueRef.current = queueRef.current
			.catch(() => undefined)
			.then(() =>
				onSaveRef.current(
					pending.value,
					() => pending.version === versionRef.current,
				),
			);
	}, []);

	const schedule = useCallback(
		(value: T, immediate = false) => {
			versionRef.current += 1;
			pendingRef.current = { value, version: versionRef.current };
			if (timerRef.current) clearTimeout(timerRef.current);
			if (immediate) flush();
			else timerRef.current = setTimeout(flush, delay);
		},
		[delay, flush],
	);

	useEffect(() => flush, [flush]);
	return schedule;
}

interface SourceSaveRequest {
	scope: string;
	ignoreSourcesList: string[];
}

interface SimplifiedNotesSaveRequest {
	scope: string;
	enabled: boolean;
}

export function useSettingsModalController(
	onCancel: () => void,
	runtime: SettingsModalRuntime,
): SettingsModalViewProps {
	const currentLanguage = runtime.currentLanguage;
	const availableLanguages = runtime.availableLanguages;
	const currentTheme = runtime.currentTheme;
	const simplifiedNotesEnabled = runtime.simplifiedNotesEnabled;
	const storedCampaigns = runtime.storedCampaigns;
	const campaigns = useMemo(
		() => normalizeSettingsCampaigns(storedCampaigns),
		[storedCampaigns],
	);
	const activeCampaignSlug = runtime.activeCampaignSlug;
	const storedAiBasePrompt = runtime.storedAiBasePrompt || "";
	const storedImagePromptBasePrompt =
		runtime.storedImagePromptBasePrompt === undefined
			? DEFAULT_IMAGE_PROMPT_BASE_PROMPT
			: runtime.storedImagePromptBasePrompt;
	const storedCampaignAiBasePrompts = runtime.storedCampaignAiBasePrompts;
	const storedCampaignImagePromptBasePrompts =
		runtime.storedCampaignImagePromptBasePrompts;
	const storedIgnoreSourcesList = runtime.storedIgnoreSourcesList || [];
	const autoApplyAiChanges = runtime.autoApplyAiChanges !== false;
	const autoCollapseSidebar = runtime.autoCollapseSidebar === true;
	const useSearchDebounce = runtime.useSearchDebounce !== false;
	const syncSoundEnabled = runtime.syncSoundEnabled !== false;
	const [aiBasePrompt, setAiBasePrompt] = useState(storedAiBasePrompt);
	const [imagePromptBasePrompt, setImagePromptBasePrompt] = useState(
		storedImagePromptBasePrompt,
	);
	const [campaignAiBasePrompts, setCampaignAiBasePrompts] =
		useState<SettingsPromptMap>(storedCampaignAiBasePrompts);
	const [campaignImagePromptBasePrompts, setCampaignImagePromptBasePrompts] =
		useState<SettingsPromptMap>(storedCampaignImagePromptBasePrompts);
	const [ignoreSourcesList, setIgnoreSourcesList] = useState(
		storedIgnoreSourcesList,
	);
	const [campaignIgnoreSourcesLists, setCampaignIgnoreSourcesLists] =
		useState<CampaignIgnoreSourcesMap>({});
	const [sourceOptions, setSourceOptions] = useState<string[]>([]);
	const [selectedScope, setSelectedScope] = useState(
		activeCampaignSlug || GLOBAL_SETTINGS_SCOPE,
	);
	const [notesStatus, setNotesStatus] = useState<SettingsSaveStatus>("idle");
	const [pendingSimplifiedNotes, setPendingSimplifiedNotes] = useState<
		Record<string, boolean>
	>({});
	const [promptStatus, setPromptStatus] =
		useState<SettingsSaveStatus>("idle");
	const [sourceStatus, setSourceStatus] =
		useState<SettingsSaveStatus>("idle");
	const [storageOverview, setStorageOverview] =
		useState<SettingsStorageOverview | null>(null);
	const [isStorageLoading, setIsStorageLoading] = useState(false);
	const [storageError, setStorageError] = useState<string | null>(null);
	const [clearingAction, setClearingAction] =
		useState<SettingsStorageAction | null>(null);
	const [pendingConfirmAction, setPendingConfirmAction] =
		useState<SettingsStorageAction | null>(null);
	const [databaseUpdateState, setDatabaseUpdateState] =
		useState<DatabaseUpdateState | null>(null);
	const [isStartingDatabaseUpdate, setIsStartingDatabaseUpdate] =
		useState(false);
	const [databaseUpdateError, setDatabaseUpdateError] = useState<string | null>(
		null,
	);
	const [cacheClearedRunId, setCacheClearedRunId] = useState<number | null>(
		null,
	);
	const [isReloadPromptOpen, setIsReloadPromptOpen] = useState(false);
	const [notification, setNotification] = useState<string | null>(null);
	const isMountedRef = useRef(true);
	const handledCompletionRunIdRef = useRef<number | null>(null);
	const dbStreamAbortRef = useRef<AbortController | null>(null);
	const dbReconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
		null,
	);

	useEffect(() => {
		isMountedRef.current = true;
		return () => {
			isMountedRef.current = false;
		};
	}, []);

	useEffect(() => setAiBasePrompt(storedAiBasePrompt), [storedAiBasePrompt]);
	useEffect(
		() => setImagePromptBasePrompt(storedImagePromptBasePrompt),
		[storedImagePromptBasePrompt],
	);
	useEffect(
		() => setCampaignAiBasePrompts(storedCampaignAiBasePrompts),
		[storedCampaignAiBasePrompts],
	);
	useEffect(
		() =>
			setCampaignImagePromptBasePrompts(
				storedCampaignImagePromptBasePrompts,
			),
		[storedCampaignImagePromptBasePrompts],
	);
	useEffect(
		() => setIgnoreSourcesList(storedIgnoreSourcesList),
		[storedIgnoreSourcesList],
	);
	useEffect(
		() => setCampaignIgnoreSourcesLists(buildCampaignIgnoreSourcesMap(campaigns)),
		[campaigns],
	);
	const loadSourceOptions = useCallback(async () => {
		try {
			const [bestiarySources, spellSources] = await Promise.all([
				bestiaryApi.getBestiarySources(),
				spellApi.getSpellSources(),
			]);
			if (!isMountedRef.current) return;
			setSourceOptions(
				mergeContentSourceOptions(bestiarySources, spellSources),
			);
		} catch (error) {
			console.error("Failed to load content sources", error);
		}
	}, []);

	useEffect(() => {
		void loadSourceOptions();
	}, [loadSourceOptions]);

	useSettingsScopeRecovery({
		selectedScope,
		setSelectedScope,
		activeCampaignSlug,
		campaigns,
	});

	const loadStorageOverview = useCallback(async () => {
		if (isMountedRef.current) {
			setIsStorageLoading(true);
			setStorageError(null);
		}
		try {
			const overview = normalizeSettingsStorageOverview(
				await settingsApi.getStorageOverview(),
			);
			if (!overview) {
				throw new Error("Storage overview response is empty");
			}
			if (isMountedRef.current) {
				setStorageOverview(overview);
			}
		} catch (error) {
			console.error("Failed to load storage overview", error);
			if (isMountedRef.current) {
				setStorageError(lang.t("Failed to load storage overview."));
			}
		} finally {
			if (isMountedRef.current) {
				setIsStorageLoading(false);
			}
		}
	}, []);

	useEffect(() => {
		void loadStorageOverview();
	}, [loadStorageOverview]);

	useEffect(() => {
		setPendingConfirmAction(null);
	}, [selectedScope]);

	const stopDatabaseUpdateStream = useCallback(() => {
		if (dbReconnectTimerRef.current) {
			clearTimeout(dbReconnectTimerRef.current);
			dbReconnectTimerRef.current = null;
		}
		if (dbStreamAbortRef.current) {
			dbStreamAbortRef.current.abort();
			dbStreamAbortRef.current = null;
		}
	}, []);

	const handleDatabaseUpdateState = useCallback(
		(
			nextState: DatabaseUpdateState,
			{ suppressCompletionPrompt = false } = {},
		) => {
			if (!isMountedRef.current) return;
			setDatabaseUpdateState(nextState);
			setDatabaseUpdateError(null);

			if (nextState.status === "completed") {
				stopDatabaseUpdateStream();
				if (suppressCompletionPrompt || !nextState.changed) {
					handledCompletionRunIdRef.current = nextState.runId;
					return;
				}
				if (handledCompletionRunIdRef.current !== nextState.runId) {
					handledCompletionRunIdRef.current = nextState.runId;
					void (async () => {
						await clearApplicationCaches();
						if (isMountedRef.current) {
							setCacheClearedRunId(nextState.runId);
							setIsReloadPromptOpen(true);
						}
						void loadSourceOptions();
						void loadStorageOverview();
					})();
				}
				return;
			}

			if (nextState.status === "failed") {
				stopDatabaseUpdateStream();
			}
		},
		[loadSourceOptions, loadStorageOverview, stopDatabaseUpdateStream],
	);

	const connectDatabaseUpdateStream = useCallback(() => {
		stopDatabaseUpdateStream();
		const controller = new AbortController();
		dbStreamAbortRef.current = controller;
		let latestStatus: DatabaseUpdateState["status"] = "running";

		void (async () => {
			try {
				await settingsApi.subscribeDatabaseUpdate({
					signal: controller.signal,
					onState: (rawState) => {
						const normalized = normalizeDatabaseUpdateState(rawState);
						if (!normalized) return;
						latestStatus = normalized.status;
						handleDatabaseUpdateState(normalized);
					},
				});
			} catch (error) {
				if (controller.signal.aborted) return;
				console.error("Database update stream interrupted", error);
			}

			if (
				!isMountedRef.current ||
				controller.signal.aborted ||
				latestStatus !== "running"
			) {
				return;
			}

			dbReconnectTimerRef.current = setTimeout(async () => {
				if (!isMountedRef.current || controller.signal.aborted) return;
				try {
					const current = normalizeDatabaseUpdateState(
						await settingsApi.getDatabaseUpdateStatus(),
					);
					if (!current || !isMountedRef.current) return;
					handleDatabaseUpdateState(current);
					if (current.status === "running") {
						connectDatabaseUpdateStream();
					}
				} catch (reconnectError) {
					console.error(
						"Failed to reconnect to database update stream",
						reconnectError,
					);
				}
			}, 1500);
		})();
	}, [handleDatabaseUpdateState, stopDatabaseUpdateStream]);

	useEffect(() => {
		let active = true;
		void (async () => {
			try {
				const normalized = normalizeDatabaseUpdateState(
					await settingsApi.getDatabaseUpdateStatus(),
				);
				if (!active || !isMountedRef.current || !normalized) return;
				handleDatabaseUpdateState(normalized, {
					suppressCompletionPrompt: normalized.status === "completed",
				});
				if (normalized.status === "running") {
					connectDatabaseUpdateStream();
				}
			} catch (error) {
				console.error("Failed to load database update status", error);
			}
		})();

		return () => {
			active = false;
			stopDatabaseUpdateStream();
		};
	}, [
		connectDatabaseUpdateStream,
		handleDatabaseUpdateState,
		stopDatabaseUpdateStream,
	]);

	const handleStartDatabaseUpdate = useCallback(async () => {
		if (
			isStartingDatabaseUpdate ||
			databaseUpdateState?.status === "running"
		) {
			return;
		}
		setIsStartingDatabaseUpdate(true);
		setDatabaseUpdateError(null);
		setIsReloadPromptOpen(false);
		try {
			const response = await settingsApi.startDatabaseUpdate();
			const normalized = normalizeDatabaseUpdateState(response?.state);
			if (normalized) {
				handleDatabaseUpdateState(normalized);
			}
			connectDatabaseUpdateStream();
		} catch (error) {
			console.error("Failed to start database update", error);
			const message = lang.t("Failed to start database update.");
			if (isMountedRef.current) {
				setDatabaseUpdateError(message);
				setNotification(message);
			}
		} finally {
			if (isMountedRef.current) {
				setIsStartingDatabaseUpdate(false);
			}
		}
	}, [
		connectDatabaseUpdateStream,
		databaseUpdateState?.status,
		handleDatabaseUpdateState,
		isStartingDatabaseUpdate,
	]);

	const handleReloadPage = useCallback(() => {
		if (typeof window !== "undefined") {
			window.location.reload();
		}
	}, []);

	const promptSelection = resolveSelectedPromptSettings({
		scope: selectedScope,
		aiBasePrompt,
		imagePromptBasePrompt,
		campaignAiBasePrompts,
		campaignImagePromptBasePrompts,
	});
	const sourceSelection = resolveSelectedSourceSettings({
		scope: selectedScope,
		ignoreSourcesList,
		campaignIgnoreSourcesLists,
	});
	const simplifiedNotesCampaigns = useMemo(
		() =>
			campaigns.map((campaign) =>
				Object.hasOwn(pendingSimplifiedNotes, campaign.slug)
					? {
							...campaign,
							simplifiedNotes: pendingSimplifiedNotes[campaign.slug],
						}
					: campaign,
			),
		[campaigns, pendingSimplifiedNotes],
	);
	const simplifiedNotesSelection = resolveSelectedSimplifiedNotesSettings({
		scope: selectedScope,
		simplifiedNotes: simplifiedNotesEnabled,
		campaigns: simplifiedNotesCampaigns,
	});
	const selectedSources = useMemo(
		() =>
			getSelectedSourcesFromIgnoreList(
				sourceOptions,
				sourceSelection.ignoreSourcesList,
			),
		[sourceOptions, sourceSelection.ignoreSourcesList],
	);

	const patchSettings = async (payload: Record<string, unknown>) => {
		try {
			await settingsApi.updateSettings(payload);
		} catch (error) {
			console.error("Failed to save settings", error);
		}
	};
	const handleThemeChange = (nextTheme: Theme) => {
		if (nextTheme === currentTheme) return;
		runtime.patchUiSettings({ theme: nextTheme });
		patchSettings({ theme: nextTheme });
	};
	const handleLanguageChange = (language: string) => {
		runtime.setLanguage(language);
		patchSettings({ language });
	};
	const handleAutoApplyAiChangesChange = (enabled: boolean) => {
		runtime.patchUiSettings({ autoApplyAiChanges: enabled });
		patchSettings({ autoApplyAiChanges: enabled });
	};
	const handleAutoCollapseSidebarChange = (enabled: boolean) => {
		runtime.patchUiSettings({ autoCollapseSidebar: enabled });
		patchSettings({ autoCollapseSidebar: enabled });
	};
	const handleUseSearchDebounceChange = (enabled: boolean) => {
		runtime.patchUiSettings({ useSearchDebounce: enabled });
		patchSettings({ useSearchDebounce: enabled });
	};
	const handleAnimationModeChange = (mode: "auto" | "enabled" | "disabled") => {
		runtime.patchUiSettings({ animationMode: mode });
		patchSettings({ animationMode: mode });
	};
	const handleSyncSoundEnabledChange = (enabled: boolean) => {
		runtime.patchUiSettings({ syncSoundEnabled: enabled });
		patchSettings({ syncSoundEnabled: enabled });
	};
	const schedulePromptSave = useQueuedAutosave({
		onSave: async (payload: ReturnType<typeof buildPromptSettingsPayload>, isLatest) => {
			if (isLatest() && isMountedRef.current) setPromptStatus("saving");
			try {
				const saved = await settingsApi.updateSettings(payload);
				if (!saved) throw new Error("Settings response is empty");
				if (!isLatest()) return;
				const nextUiSettings = normalizeSavedPromptSettings(saved);
				runtime.patchUiSettings(nextUiSettings);
				if (!isMountedRef.current) return;
				setAiBasePrompt(nextUiSettings.aiBasePrompt);
				setImagePromptBasePrompt(nextUiSettings.imagePromptBasePrompt);
				setCampaignAiBasePrompts(nextUiSettings.campaignAiBasePrompts);
				setCampaignImagePromptBasePrompts(
					nextUiSettings.campaignImagePromptBasePrompts,
				);
			} catch (error) {
				console.error("Failed to save AI base prompts", error);
				if (isLatest() && isMountedRef.current) {
					setNotification(lang.t("Failed to save prompts"));
				}
			} finally {
				if (isLatest() && isMountedRef.current) setPromptStatus("idle");
			}
		},
	});
	const scheduleSourceSave = useQueuedAutosave<SourceSaveRequest>({
		onSave: async ({ scope, ignoreSourcesList: nextIgnoreSourcesList }, isLatest) => {
			if (isLatest() && isMountedRef.current) setSourceStatus("saving");
			try {
				if (scope === GLOBAL_SETTINGS_SCOPE) {
					const saved = await settingsApi.updateSettings({
						ignoreSourcesList: nextIgnoreSourcesList,
					});
					if (!saved) throw new Error("Settings response is empty");
					if (!isLatest()) return;
					const savedIgnoreSourcesList = normalizeSavedIgnoreSources(saved);
					runtime.patchUiSettings({
						ignoreSourcesList: savedIgnoreSourcesList,
					});
					if (isMountedRef.current) {
						setIgnoreSourcesList(savedIgnoreSourcesList);
					}
				} else {
					await campaignApi.updateCampaign(scope, {
						ignoreSourcesList: nextIgnoreSourcesList,
					});
					const nextCampaigns = await campaignApi.listCampaigns();
					if (isLatest()) {
						runtime.setCampaigns(normalizeSettingsCampaigns(nextCampaigns));
					}
				}
			} catch (error) {
				console.error("Failed to save source settings", error);
				if (isLatest() && isMountedRef.current) {
					setNotification(lang.t("Failed to save source settings"));
				}
			} finally {
				if (isLatest() && isMountedRef.current) setSourceStatus("idle");
			}
		},
	});
	const scheduleSimplifiedNotesSave =
		useQueuedAutosave<SimplifiedNotesSaveRequest>({
			onSave: async ({ scope, enabled }, isLatest) => {
				if (isLatest() && isMountedRef.current) setNotesStatus("saving");
				try {
					if (scope === GLOBAL_SETTINGS_SCOPE) {
						const saved = await settingsApi.updateSettings({
							simplifiedNotes: enabled,
						});
						if (!saved) throw new Error("Settings response is empty");
						if (isLatest()) {
							runtime.patchUiSettings({
								simplifiedNotes: Boolean(saved.simplifiedNotes),
							});
						}
					} else {
						await campaignApi.updateCampaign(scope, {
							simplifiedNotes: enabled,
						});
						const nextCampaigns = await campaignApi.listCampaigns();
						if (isLatest()) {
							runtime.setCampaigns(
								normalizeSettingsCampaigns(nextCampaigns),
							);
						}
						if (isMountedRef.current) {
							setPendingSimplifiedNotes((current) => {
								const next = { ...current };
								delete next[scope];
								return next;
							});
						}
					}
				} catch (error) {
					console.error("Failed to save simplified notes setting", error);
					if (isLatest() && isMountedRef.current) {
						setNotification(
							lang.t("Failed to save simplified notes setting"),
						);
					}
					if (scope !== GLOBAL_SETTINGS_SCOPE) {
						if (isMountedRef.current) {
							setPendingSimplifiedNotes((current) => {
								const next = { ...current };
								delete next[scope];
								return next;
							});
						}
						try {
							const currentCampaigns = await campaignApi.listCampaigns();
							if (isLatest()) {
								runtime.setCampaigns(
									normalizeSettingsCampaigns(currentCampaigns),
								);
							}
						} catch (reloadError) {
							console.error("Failed to reload campaigns", reloadError);
						}
					}
				} finally {
					if (isLatest() && isMountedRef.current) setNotesStatus("idle");
				}
			},
		});
	const handleSimplifiedNotesChange = (enabled: boolean) => {
		if (simplifiedNotesSelection.isGlobalScope) {
			runtime.patchUiSettings({ simplifiedNotes: enabled });
		} else {
			setPendingSimplifiedNotes((current) => ({
				...current,
				[selectedScope]: enabled,
			}));
			runtime.setCampaigns(
				setCampaignSimplifiedNotesSetting(
					campaigns,
					selectedScope,
					enabled,
				),
			);
		}
		scheduleSimplifiedNotesSave(
			{ scope: selectedScope, enabled },
			true,
		);
	};
	const handleSelectedBasePromptChange = (value: string) => {
		const nextAiBasePrompt = promptSelection.isGlobalScope
			? value
			: aiBasePrompt;
		const nextCampaignAiBasePrompts = promptSelection.isGlobalScope
			? campaignAiBasePrompts
			: setSettingsPromptForScope(
					campaignAiBasePrompts,
					selectedScope,
					value,
				);
		setAiBasePrompt(nextAiBasePrompt);
		setCampaignAiBasePrompts(nextCampaignAiBasePrompts);
		const payload = buildPromptSettingsPayload({
			aiBasePrompt: nextAiBasePrompt,
			imagePromptBasePrompt,
			campaignAiBasePrompts: nextCampaignAiBasePrompts,
			campaignImagePromptBasePrompts,
		});
		runtime.patchUiSettings(payload);
		schedulePromptSave(payload);
	};
	const handleSelectedImagePromptChange = (value: string) => {
		const nextImagePromptBasePrompt = promptSelection.isGlobalScope
			? value
			: imagePromptBasePrompt;
		const nextCampaignImagePromptBasePrompts = promptSelection.isGlobalScope
			? campaignImagePromptBasePrompts
			: setSettingsPromptForScope(
					campaignImagePromptBasePrompts,
					selectedScope,
					value,
				);
		setImagePromptBasePrompt(nextImagePromptBasePrompt);
		setCampaignImagePromptBasePrompts(nextCampaignImagePromptBasePrompts);
		const payload = buildPromptSettingsPayload({
			aiBasePrompt,
			imagePromptBasePrompt: nextImagePromptBasePrompt,
			campaignAiBasePrompts,
			campaignImagePromptBasePrompts: nextCampaignImagePromptBasePrompts,
		});
		runtime.patchUiSettings(payload);
		schedulePromptSave(payload);
	};
	const handleSelectedSourcesChange = (nextSelectedSources: string[]) => {
		const nextIgnoreSourcesList = getIgnoreSourcesListFromSelectedSources(
			sourceOptions,
			nextSelectedSources,
		);
		if (sourceSelection.isGlobalScope) {
			setIgnoreSourcesList(nextIgnoreSourcesList);
			runtime.patchUiSettings({ ignoreSourcesList: nextIgnoreSourcesList });
		} else {
			setCampaignIgnoreSourcesLists(
				setCampaignIgnoreSourcesForScope(
					campaignIgnoreSourcesLists,
					selectedScope,
					nextIgnoreSourcesList,
				),
			);
		}
		scheduleSourceSave({
			scope: selectedScope,
			ignoreSourcesList: nextIgnoreSourcesList,
		});
	};
	const handleUseGlobalSources = () => {
		if (sourceSelection.isGlobalScope || !selectedScope) return;
		const nextIgnoreSourcesList = normalizeIgnoreSourcesList(ignoreSourcesList);
		setCampaignIgnoreSourcesLists(
			setCampaignIgnoreSourcesForScope(
				campaignIgnoreSourcesLists,
				selectedScope,
				nextIgnoreSourcesList,
			),
		);
		scheduleSourceSave(
			{
				scope: selectedScope,
				ignoreSourcesList: nextIgnoreSourcesList,
			},
			true,
		);
	};

	const scopedStorageSummary = useMemo(
		() =>
			resolveScopedStorageSummary(
				storageOverview,
				selectedScope,
				campaigns,
			),
		[storageOverview, selectedScope, campaigns],
	);

	const handleConfirmStorageAction = async (action: SettingsStorageAction) => {
		if (clearingAction) return;
		const isCampaignAction =
			action === "ai-campaign" || action === "undo-campaign";
		if (
			isCampaignAction &&
			(!selectedScope || selectedScope === GLOBAL_SETTINGS_SCOPE)
		) {
			return;
		}

		setClearingAction(action);
		try {
			if (action === "ai-all") {
				const result = await settingsApi.clearAiHistory({ scope: "all" });
				const nextOverview = normalizeSettingsStorageOverview(
					result?.storage,
				);
				if (nextOverview && isMountedRef.current) {
					setStorageOverview(nextOverview);
				} else {
					await loadStorageOverview();
				}
				if (isMountedRef.current) {
					setNotification(lang.t("AI history cleared."));
				}
			} else if (action === "ai-bestiary") {
				const result = await settingsApi.clearAiHistory({
					scope: "bestiary",
				});
				const nextOverview = normalizeSettingsStorageOverview(
					result?.storage,
				);
				if (nextOverview && isMountedRef.current) {
					setStorageOverview(nextOverview);
				} else {
					await loadStorageOverview();
				}
				if (isMountedRef.current) {
					setNotification(lang.t("AI history cleared."));
				}
			} else if (action === "ai-campaign") {
				const result = await settingsApi.clearAiHistory({
					scope: "campaign",
					campaignSlug: selectedScope,
				});
				const nextOverview = normalizeSettingsStorageOverview(
					result?.storage,
				);
				if (nextOverview && isMountedRef.current) {
					setStorageOverview(nextOverview);
				} else {
					await loadStorageOverview();
				}
				if (isMountedRef.current) {
					setNotification(lang.t("AI history cleared."));
				}
			} else if (action === "undo-all") {
				await historyApi.clearApplication("all");
				await loadStorageOverview();
				if (isMountedRef.current) {
					setNotification(lang.t("Undo/Redo history cleared."));
				}
			} else if (action === "undo-application") {
				await historyApi.clearApplication("application");
				await loadStorageOverview();
				if (isMountedRef.current) {
					setNotification(lang.t("Undo/Redo history cleared."));
				}
			} else if (action === "undo-campaign") {
				await historyApi.clearCampaign(selectedScope);
				await loadStorageOverview();
				if (isMountedRef.current) {
					setNotification(lang.t("Undo/Redo history cleared."));
				}
			}
		} catch (error) {
			console.error("Failed to clear history", error);
			if (isMountedRef.current) {
				setNotification(lang.t("Failed to clear history."));
			}
		} finally {
			if (isMountedRef.current) {
				setClearingAction(null);
				setPendingConfirmAction(null);
			}
		}
	};

	const isDatabaseCacheCleared =
		databaseUpdateState?.changed === true &&
		databaseUpdateState.runId === cacheClearedRunId;

	return {
		notification,
		onNotificationClose: () => setNotification(null),
		onCancel,
		general: {
			currentTheme,
			currentLanguage,
			availableLanguages,
			autoCollapseSidebar,
			useSearchDebounce,
			animationMode: runtime.animationMode || "auto",
			onAnimationModeChange: handleAnimationModeChange,
			showAllCardNotes: runtime.showAllCardNotes,
			onCardNotesChange: runtime.setCardNotesViewMode,
			onThemeChange: handleThemeChange,
			onLanguageChange: handleLanguageChange,
			onAutoCollapseSidebarChange: handleAutoCollapseSidebarChange,
			onUseSearchDebounceChange: handleUseSearchDebounceChange,
		},
		sound: {
			syncSoundEnabled,
			onSyncSoundEnabledChange: handleSyncSoundEnabledChange,
		},
		scope: {
			campaigns,
			selectedScope,
			onScopeChange: setSelectedScope,
		},
		notes: {
			isInherited: simplifiedNotesSelection.isInherited,
			status: notesStatus,
			simplifiedNotesEnabled: simplifiedNotesSelection.enabled,
			onSimplifiedNotesChange: handleSimplifiedNotesChange,
		},
		sources: {
			isGlobalScope: sourceSelection.isGlobalScope,
			isInherited: !sourceSelection.isGlobalScope && !Object.hasOwn(campaignIgnoreSourcesLists, selectedScope),
			status: sourceStatus,
			options: sourceOptions,
			selectedSources,
			onSelectedSourcesChange: handleSelectedSourcesChange,
			onUseGlobal: handleUseGlobalSources,
		},
		ai: {
			autoApplyAiChanges,
			onAutoApplyAiChangesChange: handleAutoApplyAiChangesChange,
			isGlobalScope: promptSelection.isGlobalScope,
			status: promptStatus,
			basePrompt: promptSelection.basePrompt,
			imagePrompt: promptSelection.imagePrompt,
			onBasePromptChange: handleSelectedBasePromptChange,
			onImagePromptChange: handleSelectedImagePromptChange,
		},
		storage: {
			isLoading: isStorageLoading,
			error: storageError,
			summary: scopedStorageSummary,
			clearingAction,
			pendingConfirmAction,
			onRefresh: () => {
				void loadStorageOverview();
			},
			onRequestConfirm: setPendingConfirmAction,
			onCancelConfirm: () => setPendingConfirmAction(null),
			onConfirmAction: (action) => {
				void handleConfirmStorageAction(action);
			},
		},
		databaseUpdate: {
			state: databaseUpdateState,
			isStarting: isStartingDatabaseUpdate,
			error: databaseUpdateError,
			isCacheCleared: isDatabaseCacheCleared,
			isReloadPromptOpen: isDatabaseCacheCleared && isReloadPromptOpen,
			onStartUpdate: () => {
				void handleStartDatabaseUpdate();
			},
			onDismissReloadPrompt: () => setIsReloadPromptOpen(false),
			onReloadPage: handleReloadPage,
		},
	};
}

import { applyRecharge, rechargeTargets, type Board, type RechargeTarget } from "./board.ts";
import {
	type ChangeEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import { campaignApi } from "../../../entities/campaign/index.js";
import { sessionApi } from "../../../entities/session/index.js";
import type { EncounterUpdateResult } from "../../../entities/session/index.js";
import { bestiaryApi } from "../../../entities/bestiary/index.js";
import {
	compactBestiaryParticipant,
	createBestiaryRef,
	hydrateBestiaryParticipant,
	localizeBestiaryParticipant,
	setLinkedParticipantName,
} from "../../../../shared/encounterBestiary.mjs";
import {
	useEncounterBestiary,
	useEncounterParticipantSynchronization,
	useEncounterPersistence,
	type EncounterEditorState,
} from "../../../features/encounter-editor/index.js";

const api = { ...campaignApi, ...sessionApi, ...bestiaryApi };
import { lang } from "../../../shared/lib/index.js";
import {
	applyEncounterTemplateToEncounter,
	createLinkedEncounterMonster,
	encounterTemplateApi,
	ensureEncounterMonsterId,
	getMonsterHpFormula,
	isEncounterCharacterParticipant,
	type EncounterTemplateRecord,
} from "../../../entities/encounter/index.js";
import {
	isHistoryShortcutEvent,
	shouldUseAppHistoryForEvent,
} from "../../../shared/lib/index.js";
import {
	usePersistentCampaignHistory,
	type HistoryMutationResult,
} from "../../../entities/history/index.js";

import type {
	EncounterUpdateOptions,
	EncounterViewModel,
	EncounterViewParticipant,
	EncounterViewSession,
	EncounterViewState,
	InitiativeStats,
	MonsterAiUpdateOptions,
} from "./contracts.ts";
import { useEncounterPageRuntime } from "./EncounterPageRuntime.tsx";
import {
	calculateInitiativeStats,
	getExpectedInitiative,
	rollParticipantInitiative,
} from "./encounterViewMetrics.ts";
import {
	executeEncounterDiceProcessing,
	executeEncounterHistoryAction,
	executeEncounterLoadPlan,
	executeEncounterMonsterDropPlan,
	executeEncounterNavigationAction,
	executeEncounterUpdatePlan,
	getEncounterAddCharacterPlan,
	getEncounterLoadPlan,
	getEncounterHistoryAction,
	getEncounterMonsterDropPlan,
	getEncounterNavigationAction,
	getEncounterRenamePlan,
	getEncounterSessionEncounters,
	getEncounterUpdatePlan,
	advanceEncounterTurn,
	previousEncounterTurn,
	resetEncounterTurns,
	autoIndexEncounterMonsters,
	getBaseMonsterName,
	getSelectedEncounterParticipant,
	isEncounterEditableTarget,
	parseEncounterImport,
	replaceEncounterMonsterFromAi,
	setEncounterMonsterMaximumHp,
	shouldReloadEncounterFromSync,
} from "./encounterPagePresentation.ts";

function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function cloneEncounterSnapshot<T>(value: T): T {
	if (!value) return value;
	if (typeof structuredClone === "function") return structuredClone(value);
	return JSON.parse(JSON.stringify(value));
}

function getEncounterKeyboardInput(event: KeyboardEvent, showBestiary: boolean) {
	const target = event.target instanceof HTMLElement ? event.target : null;
	return {
		key: event.key,
		code: event.code,
		shiftKey: event.shiftKey,
		isEditableTarget: isEncounterEditableTarget(target),
		isHistoryShortcut: isHistoryShortcutEvent(event),
		shouldUseAppHistory: shouldUseAppHistoryForEvent(event),
		showBestiary,
	};
}

export default function useEncounterView(): EncounterViewModel {
	const {
		activeCampaign: campaign,
		activeEncounterId,
		activeSessionFileName,
		catalogTemplateId,
		inModal = false,
		diceRolledResult,
		navigateToCatalog,
		navigateToSession,
		requestCampaignReload,
		requestConfirmation,
		requestDiceRoll,
		requestPrompt,
		setActiveEncounter,
		setActiveSession,
		showMessage,
		syncEvent,
		theme: storeTheme,
	} = useEncounterPageRuntime();
	const sessionId = activeSessionFileName || "";
	const encounterId = activeEncounterId ?? "";
	const catalog = Boolean(catalogTemplateId);
	const scratch = !catalog && campaign.slug === "" && encounterId === "dm-screen";
	const draftKey = "dm.scratch";
	const past = useRef<EncounterViewState[]>([]),
		future = useRef<EncounterViewState[]>([]);
	const handleBack = useCallback(
		() => {
			if (catalog) {
				navigateToCatalog?.();
				return;
			}
			if (scratch) {
				if (inModal && navigateToCatalog) {
					navigateToCatalog();
					return;
				}
				location.assign("/");
				return;
			}
			navigateToSession(campaign.slug, sessionId);
		},
		[campaign.slug, catalog, inModal, navigateToCatalog, navigateToSession, sessionId, scratch],
	);
	const [storedEncounter, setEncounter] = useState<EncounterViewState | null>(null);
	const [showBestiary, setShowBestiary] = useState(false);
	const [bestiaryRevision, setBestiaryRevision] = useState(0);
	const bestiaryRefresh = ["bestiary", "custom-bestiary", "ai", "import", "history"].includes(syncEvent?.resource || "")
		? syncEvent?.version : undefined;
	const encounter = useEncounterBestiary(storedEncounter, `${bestiaryRefresh ?? ""}:${bestiaryRevision}`);
	const [selection, setSelectedInstance] =
		useState<EncounterViewParticipant | null>(null);
	const selectedInstance = selection?.instanceId
		? encounter?.monsters.find((monster) => monster.instanceId === selection.instanceId) ?? null
		: selection;
	const [relinkTarget, setRelinkTarget] = useState<string | null>(null);
	const closeBestiary = useCallback(() => {
		setShowBestiary(false);
		setRelinkTarget(null);
		setBestiaryRevision((current) => current + 1);
	}, []);
	const [showCharacterPicker, setShowCharacterPicker] = useState(false);
	const [notification, setNotification] = useState<string | null>(null);
	const [saveFailed, setSaveFailed] = useState(false);
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const processedDiceResultIdRef = useRef<string | number | null>(null);
	const encounterRef = useRef<EncounterViewState | null>(null);
	const encounterLoadRequestRef = useRef(0);
	const encounterLoadRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const reorderStartRef = useRef<EncounterViewState | null>(null);
	const pendingTurnRef = useRef<{ before: EncounterViewState; after: EncounterViewState } | null>(null);
	const catalogSaveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const catalogPendingRef = useRef<EncounterViewState | null>(null);
	const catalogSaveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
	const catalogQueuedCountRef = useRef(0);
	const [catalogIsSaving, setCatalogIsSaving] = useState(false);
	const encounterMountedRef = useRef(true);
	useEffect(() => {
		encounterMountedRef.current = true;
		return () => { encounterMountedRef.current = false; };
	}, []);
	const handleEncounterSaved = useCallback(
		(result: EncounterUpdateResult, hasNewer: boolean) => {
			const pendingTurn = pendingTurnRef.current;
			if (pendingTurn && result.encounter.currentTurnId === pendingTurn.after.currentTurnId && result.encounter.round === pendingTurn.after.round) pendingTurnRef.current = null;
			if (!hasNewer) setSaveFailed(false);
			setActiveSession(result.session);
			requestCampaignReload();
		},
		[requestCampaignReload, setActiveSession],
	);
	const reportEncounterSaveError = useCallback((error: unknown, failed: EncounterEditorState, hasNewer: boolean) => {
		if (!encounterMountedRef.current) {
			if (!hasNewer) showMessage({ title: lang.t("Error"), message: lang.t("Encounter changes could not be saved after leaving. Reopen the encounter and enter them again.") });
			return;
		}
		const pendingTurn = pendingTurnRef.current;
		if (!hasNewer && pendingTurn && failed.currentTurnId === pendingTurn.after.currentTurnId && failed.round === pendingTurn.after.round) {
			pendingTurnRef.current = null;
			setEncounter((current) => {
				if (!current || current.currentTurnId !== pendingTurn.after.currentTurnId || current.round !== pendingTurn.after.round) return current;
				return { ...current, currentTurnId: pendingTurn.before.currentTurnId, round: pendingTurn.before.round };
			});
		}
		console.error("Failed to save encounter updates", error);
		setSaveFailed(true);
		setNotification(lang.t("Encounter changes could not be saved."));
	}, [showMessage]);
	const {
		flush: flushSessionEncounterSave,
		hasPendingSave: hasPendingSessionSave,
		isSaving: sessionIsSaving,
		scheduleSave: saveSessionEncounter,
	} = useEncounterPersistence({
		campaignSlug: campaign.slug,
		sessionId,
		encounterId,
		onSaved: handleEncounterSaved,
		onError: reportEncounterSaveError,
	});
	const flushCatalogSave = useCallback(
		async ({ updateUi = true }: { updateUi?: boolean } = {}) => {
			if (!catalogTemplateId) return;
			if (catalogSaveTimeoutRef.current) {
				clearTimeout(catalogSaveTimeoutRef.current);
				catalogSaveTimeoutRef.current = null;
			}
			const pending = catalogPendingRef.current;
			catalogPendingRef.current = null;
			if (!pending) {
				await catalogSaveQueueRef.current;
				return;
			}
			catalogQueuedCountRef.current += 1;
			if (updateUi) setCatalogIsSaving(true);
			const job = catalogSaveQueueRef.current.then(async () => {
				try {
					await encounterTemplateApi.update(catalogTemplateId, {
						name: pending.name,
						description: typeof pending.description === "string" ? pending.description : "",
						tags: Array.isArray(pending.tags) ? pending.tags : [],
						monsters: (pending.monsters || []).map(compactBestiaryParticipant),
						dmBoard: pending.dmBoard
							? (pending.dmBoard as Record<string, unknown>)
							: null,
					});
					if (catalogQueuedCountRef.current <= 1 && !catalogPendingRef.current && encounterMountedRef.current) {
						setSaveFailed(false);
					}
				} catch (err) {
					console.error("Failed to save encounter template", err);
					if (encounterMountedRef.current) {
						setSaveFailed(true);
						setNotification(lang.t("Encounter changes could not be saved."));
					} else {
						showMessage({
							title: lang.t("Error"),
							message: lang.t("Encounter changes could not be saved after leaving. Reopen the encounter and enter them again."),
						});
					}
				} finally {
					catalogQueuedCountRef.current -= 1;
					if (updateUi && catalogQueuedCountRef.current === 0 && !catalogPendingRef.current && encounterMountedRef.current) {
						setCatalogIsSaving(false);
					}
				}
			});
			catalogSaveQueueRef.current = job.catch(() => null);
			await job;
		},
		[catalogTemplateId, showMessage],
	);
	useEffect(() => {
		if (!catalog) return;
		return () => {
			void flushCatalogSave({ updateUi: false });
		};
	}, [catalog, flushCatalogSave]);
	const hasPendingSave = useCallback(
		() =>
			catalog
				? Boolean(catalogSaveTimeoutRef.current || catalogPendingRef.current || catalogQueuedCountRef.current)
				: hasPendingSessionSave(),
		[catalog, hasPendingSessionSave],
	);
	const isSaving = catalog ? catalogIsSaving : sessionIsSaving;
	const flushEncounterSave = flushSessionEncounterSave;

	useEffect(() => {
		encounterRef.current = encounter;
	}, [encounter]);

	useEffect(() => {
		setActiveEncounter(encounter);
	}, [encounter, setActiveEncounter]);

	useEffect(() => {
		if (inModal) return;
		const handleKeyDown = (e: KeyboardEvent) => {
			if (document.querySelector(".Modal__overlay") || (e.key === "Escape" && document.querySelector(".EncounterBoard__focus"))) return;
			executeEncounterNavigationAction(
				getEncounterNavigationAction(getEncounterKeyboardInput(e, showBestiary)),
				{
					onHandled: () => e.preventDefault(),
					onCloseBestiary: closeBestiary,
					onBack: handleBack,
				},
			);
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [showBestiary, handleBack, closeBestiary, inModal]);

	const loadEncounter = useCallback(
		async ({ retries = 3 } = {}) => {
			if (catalog && catalogTemplateId) {
				const requestId = ++encounterLoadRequestRef.current;
				const isCurrentRequest = () => encounterLoadRequestRef.current === requestId;
				try {
					const template = await encounterTemplateApi.get(catalogTemplateId);
					if (!isCurrentRequest()) return;
					if (!template) {
						showMessage({
							title: lang.t("Error"),
							message: lang.t("Encounter not found or data is still updating."),
						});
						handleBack();
						return;
					}
					const loaded: EncounterViewState = {
						id: template.id,
						name: template.name,
						description: template.description || "",
						tags: Array.isArray(template.tags) ? template.tags : [],
						monsters: (Array.isArray(template.monsters) ? template.monsters : []) as EncounterViewParticipant[],
						...(template.dmBoard ? { dmBoard: template.dmBoard } : {}),
					};
					setEncounter(loaded);
					setSelectedInstance((current) =>
						getSelectedEncounterParticipant(
							loaded,
							current?.instanceId,
							loaded.monsters[0]?.instanceId,
						),
					);
				} catch (err) {
					if (!isCurrentRequest()) return;
					console.error("Failed to load encounter template", err);
					showMessage({
						title: lang.t("Error"),
						message: lang.t("Encounter not found or data is still updating."),
					});
					handleBack();
				}
				return;
			}
			if (scratch) {
				const blank = { id: "dm-screen", name: "DM Screen", monsters: [] };
				try {
					const draft = JSON.parse(localStorage.getItem(draftKey) || "null");
					setEncounter(Array.isArray(draft?.monsters) ? draft : blank);
				} catch {
					setEncounter(blank);
					setSaveFailed(true);
				}
				return;
			}
			if (!sessionId || encounterId === "") return;

			const requestId = ++encounterLoadRequestRef.current;
			if (encounterLoadRetryRef.current) {
				clearTimeout(encounterLoadRetryRef.current);
				encounterLoadRetryRef.current = null;
			}
			const isCurrentRequest = () =>
				encounterLoadRequestRef.current === requestId;

			try {
				const session = await api.getSession(campaign.slug, sessionId);
				if (!isCurrentRequest()) return;
				setActiveSession(session);
				executeEncounterLoadPlan(
					getEncounterLoadPlan(session, encounterId, retries),
					{
						onRetry: (nextRetries) => {
							encounterLoadRetryRef.current = setTimeout(() => {
								if (!isCurrentRequest()) return;
								loadEncounter({ retries: nextRetries });
							}, 300);
						},
						onNotFound: () => {
							showMessage({
								title: lang.t("Error"),
								message: lang.t("Encounter not found or data is still updating."),
							});
							handleBack();
						},
						onLoaded: (found, selected) => {
							setEncounter(found);
							setSelectedInstance((current) =>
								getSelectedEncounterParticipant(
									found,
									current?.instanceId,
									selected?.instanceId,
								),
							);
						},
					},
				);
			} catch (err) {
				if (!isCurrentRequest()) return;
				console.error("Failed to load encounter", err);
			}
		},
		[
			campaign.slug,
			catalog,
			catalogTemplateId,
			encounterId,
			scratch,
			handleBack,
			setActiveSession,
			sessionId,
			showMessage,
		],
	);

	useEffect(() => {
		loadEncounter();
		return () => {
			encounterLoadRequestRef.current += 1;
			if (encounterLoadRetryRef.current) {
				clearTimeout(encounterLoadRetryRef.current);
				encounterLoadRetryRef.current = null;
			}
		};
	}, [loadEncounter]);

	useEffect(() => {
		if (catalog) {
			if (
				syncEvent?.version &&
				!hasPendingSave() &&
				(syncEvent.resource === "encounter-templates" ||
					syncEvent.resource === "import" ||
					syncEvent.resource === "ai")
			) {
				void loadEncounter();
			}
			return;
		}
		if (
			shouldReloadEncounterFromSync(
				syncEvent,
				campaign.slug,
				sessionId,
				hasPendingSave(),
			)
		) {
			loadEncounter();
		}
	}, [campaign.slug, catalog, hasPendingSave, loadEncounter, sessionId, syncEvent]);

	const beforeHistoryRestore = useCallback(async () => {
		await flushEncounterSave({ throwOnError: true });
	}, [flushEncounterSave]);
	const afterHistoryRestore = useCallback(async (
		result?: HistoryMutationResult,
	) => {
		const affected = result?.transaction?.affected;
		const affectsCurrentEncounter = !affected || affected.encounters.some(
			(id) => String(id) === String(encounterId),
		);
		const restoredEncounterExists = !result?.focus ||
			result.focus.encounterId == null ||
			String(result.focus.encounterId) !== String(encounterId) ||
			result.focus.encounterExists !== false;
		if (affectsCurrentEncounter && restoredEncounterExists) {
			await loadEncounter();
		}
		requestCampaignReload();
	}, [encounterId, loadEncounter, requestCampaignReload]);
	const reportHistoryError = useCallback((error: unknown) => {
		console.error("Failed to restore encounter history", error);
		showMessage({ title: lang.t("Error"), message: getErrorMessage(error) });
	}, [showMessage]);
	const reportHistoryConflict = useCallback(async () => {
		try {
			await afterHistoryRestore();
		} finally {
			showMessage({
				title: lang.t("History conflict"),
				message: lang.t(
					"The change could not be restored because the data was edited elsewhere. Current data and history were reloaded; review the latest changes and try again.",
				),
			});
		}
	}, [afterHistoryRestore, showMessage]);
	const {
		canUndo:sessionUndo,
		canRedo:sessionRedo,
		handleUndo:undoSession,
		handleRedo:redoSession,
		isRestoring: isHistoryRestoring,
		undoLabel,
		redoLabel,
	} = usePersistentCampaignHistory({
		campaignSlug: campaign.slug,
		beforeRestore: beforeHistoryRestore,
		onConflict: reportHistoryConflict,
		onRestored: afterHistoryRestore,
		onError: reportHistoryError,
		syncVersion: syncEvent?.version,
	});

	const saveCatalogEncounter = useCallback(
		(next: EncounterEditorState, delay = 0) => {
			if (!catalogTemplateId) return;
			const nextState = next as EncounterViewState;
			const prev = encounterRef.current;
			if (prev && prev !== nextState) {
				past.current.push(cloneEncounterSnapshot(prev));
				if (past.current.length > 40) past.current.shift();
				future.current = [];
			}
			catalogPendingRef.current = nextState;
			if (catalogSaveTimeoutRef.current) {
				clearTimeout(catalogSaveTimeoutRef.current);
				catalogSaveTimeoutRef.current = null;
			}
			setCatalogIsSaving(true);
			if (delay > 0) {
				catalogSaveTimeoutRef.current = setTimeout(() => void flushCatalogSave(), delay);
				return;
			}
			void flushCatalogSave();
		},
		[catalogTemplateId, flushCatalogSave],
	);
	const restoreDraft = useCallback((undo: boolean) => {
		const source = undo ? past.current : future.current;
		const target = undo ? future.current : past.current;
		const prev = source.at(-1);
		if (!prev) return;
		if (catalog) {
			source.pop();
			if (encounterRef.current) target.push(cloneEncounterSnapshot(encounterRef.current));
			setEncounter(prev);
			catalogPendingRef.current = prev;
			setCatalogIsSaving(true);
			void flushCatalogSave();
			return;
		}
		try {
			localStorage.setItem(draftKey, JSON.stringify(prev));
		} catch {
			setSaveFailed(true);
			return;
		}
		source.pop();
		if (encounterRef.current) target.push(encounterRef.current);
		setSaveFailed(false);
		setEncounter(prev);
	}, [catalog, flushCatalogSave]);
	const canUndo = scratch || catalog ? !!past.current.length : sessionUndo,
		canRedo = scratch || catalog ? !!future.current.length : sessionRedo;
	const handleUndo = useCallback(
		() => (scratch || catalog ? restoreDraft(true) : undoSession()),
		[scratch, catalog, restoreDraft, undoSession],
	);
	const handleRedo = useCallback(
		() => (scratch || catalog ? restoreDraft(false) : redoSession()),
		[scratch, catalog, restoreDraft, redoSession],
	);
	const syncSelectedInstance = useCallback(
		(nextEncounter: EncounterViewState | null, preferredId: string | null = null) => {
			setSelectedInstance((prev) => {
				return getSelectedEncounterParticipant(
					nextEncounter,
					preferredId,
					prev?.instanceId,
				);
			});
		},
		[],
	);

	const saveEncounterState = useCallback<typeof saveSessionEncounter>(
		(next, delay) => {
			if (catalog) return saveCatalogEncounter(next, delay);
			if (!scratch) return saveSessionEncounter(next, delay);
			try {
				const old = JSON.parse(localStorage.getItem(draftKey) || "null") ?? {
					id: "dm-screen",
					name: "DM Screen",
					monsters: [],
				};
				localStorage.setItem(draftKey, JSON.stringify(next));
				if (old) {
					past.current.push(old);
					if (past.current.length > 40) past.current.shift();
				}
				future.current = [];
				setSaveFailed(false);
			} catch {
				setSaveFailed(true);
			}
		},
		[catalog, saveCatalogEncounter, scratch, saveSessionEncounter],
	);
	const applyEncounterUpdate = useCallback(
		(
			nextEncounter: EncounterEditorState | null,
			options: EncounterUpdateOptions = {},
		) => {
			executeEncounterUpdatePlan(
				getEncounterUpdatePlan(
					nextEncounter,
					encounterRef.current,
					options,
				),
				{
					setEncounter,
					syncSelected: syncSelectedInstance,
					persist: saveEncounterState,
				},
			);
		},
		[saveEncounterState, syncSelectedInstance],
	);

	const retryEncounterSave = useCallback(() => {
		if (encounterRef.current) saveEncounterState(encounterRef.current);
	}, [saveEncounterState]);

	const pendingRecharge = useRef<{
		key: string;
		targets: RechargeTarget[];
		encounterId: unknown;
		sessionId: unknown;
		campaignSlug: string;
	} | null>(null);
	const startTurn = useCallback(
		(next: EncounterViewState, turn: string | null, preferredId?: string) => {
			const board = next.dmBoard as Board | undefined;
			const targets = board ? rechargeTargets(board, next.monsters, turn) : [];
			applyEncounterUpdate(next, { preferredId });
			pendingRecharge.current = null;
			if (!targets.length) return;
			const key = crypto.randomUUID();
			pendingRecharge.current = { key, targets, encounterId, sessionId, campaignSlug: campaign.slug };
			requestDiceRoll({
				formula: targets.length + "d6",
				context: {
					kind: "encounter_recharge",
					campaignSlug: campaign.slug,
					sessionId: String(sessionId),
					encounterId: String(encounterId),
					instanceId: targets[0].id,
					rollKey: key,
					checks: targets.map(({ label, threshold }) => ({ label, threshold })),
					...(targets.length === 1 ? { type: "recharge" as const, threshold: targets[0].threshold } : {}),
				},
			});
		},
		[applyEncounterUpdate, campaign.slug, sessionId, encounterId, requestDiceRoll],
	);
	useEffect(() => {
		const pending = pendingRecharge.current;
		if (!pending || diceRolledResult?.context?.rollKey !== pending.key) return;
		pendingRecharge.current = null;
		const current = encounterRef.current;
		if (
			!current?.dmBoard ||
			pending.encounterId !== encounterId ||
			pending.sessionId !== sessionId ||
			pending.campaignSlug !== campaign.slug
		) return;
		const values = diceRolledResult.result?.breakdown?.map((item) => item.val) ?? [
			Number(diceRolledResult.result?.total),
		];
		const dmBoard = applyRecharge(current.dmBoard as Board, pending.targets, values);
		if (dmBoard !== current.dmBoard) applyEncounterUpdate({ ...current, dmBoard });
	}, [diceRolledResult, applyEncounterUpdate, encounterId, sessionId, campaign.slug]);
	const beginPhase = useCallback(
		(board: Board) => {
			const current = encounterRef.current;
			if (!current) return;
			const next = { ...current, dmBoard: board };
			if (board.active === "dm") startTurn(next, null);
			else {
				pendingRecharge.current = null;
				applyEncounterUpdate(next);
			}
		},
		[startTurn, applyEncounterUpdate],
	);

	const advanceTurn = useCallback(() => {
		const current = encounterRef.current;
		if (!current) return;
		const next = advanceEncounterTurn(current);
		if (next !== current) {
			pendingTurnRef.current = { before: current, after: next };
			const nextTurnParticipant = next.monsters.find(
				(item) => String(item.instanceId) === String(next.currentTurnId),
			);
			const shouldSelect = nextTurnParticipant && !isEncounterCharacterParticipant(nextTurnParticipant);
			startTurn(
				next,
				String(next.currentTurnId),
				shouldSelect ? String(nextTurnParticipant.instanceId) : undefined,
			);
			return shouldSelect ? String(nextTurnParticipant.instanceId) : undefined;
		}
	}, [startTurn]);

	const resetTurns = useCallback(() => {
		const current = encounterRef.current;
		if (!current || current.currentTurnId == null) return;
		pendingRecharge.current = null;
		const next = resetEncounterTurns(current);
		applyEncounterUpdate(next);
	}, [applyEncounterUpdate]);

	const previousTurn = useCallback(() => {
		const current = encounterRef.current;
		if (!current) return;
		pendingRecharge.current = null;
		const next = previousEncounterTurn(current);
		if (next !== current) {
			pendingTurnRef.current = { before: current, after: next };
			const prevTurnParticipant = next.monsters.find(
				(item) => String(item.instanceId) === String(next.currentTurnId),
			);
			const shouldSelect =
				prevTurnParticipant && !isEncounterCharacterParticipant(prevTurnParticipant);
			applyEncounterUpdate(next, {
				preferredId: shouldSelect ? String(prevTurnParticipant.instanceId) : undefined,
			});
			return shouldSelect ? String(prevTurnParticipant.instanceId) : undefined;
		}
	}, [applyEncounterUpdate]);

	const updateMonsterInitiative = useCallback(
		(instanceId: string, value: number | null) => {
			if (!encounter) return;
			const updatedMonsters = encounter.monsters.map((m) =>
				m.instanceId === instanceId
					? { ...m, initiative: value }
					: m,
			);
			applyEncounterUpdate({ ...encounter, monsters: updatedMonsters });
		},
		[encounter, applyEncounterUpdate],
	);

	const isLinkedMonsterLoading = (m: EncounterViewParticipant): boolean =>
		Boolean(m.bestiaryRef && m.hit_points === undefined && !m.bestiaryMissing);

	const rollMonsterInitiative = useCallback(
		(instanceId: string) => {
			if (!encounter) return;
			const target = encounter.monsters.find((m) => m.instanceId === instanceId);
			if (!target || isEncounterCharacterParticipant(target) || isLinkedMonsterLoading(target)) return;
			const roll = rollParticipantInitiative(target);
			const updatedMonsters = encounter.monsters.map((m) =>
				m.instanceId === instanceId ? { ...m, initiative: roll } : m,
			);
			applyEncounterUpdate({ ...encounter, monsters: updatedMonsters });
		},
		[encounter, applyEncounterUpdate],
	);

	const rollAllInitiatives = useCallback(() => {
		if (!encounter || !encounter.monsters.length) return;
		const canRoll = (m: EncounterViewParticipant) =>
			!isEncounterCharacterParticipant(m) && !isLinkedMonsterLoading(m);
		if (!encounter.monsters.some(canRoll)) return;
		const updatedMonsters = encounter.monsters.map((m) => (
			canRoll(m)
				? { ...m, initiative: rollParticipantInitiative(m) }
				: m
		));
		updatedMonsters.sort((a, b) => {
			const initA = a.initiative != null ? Number(a.initiative) : getExpectedInitiative(a);
			const initB = b.initiative != null ? Number(b.initiative) : getExpectedInitiative(b);
			return Number(initB) - Number(initA);
		});
		applyEncounterUpdate({ ...encounter, monsters: updatedMonsters });
		setNotification(lang.t("Initiative rolled for all participants."));
	}, [encounter, applyEncounterUpdate]);

	const sortByInitiative = useCallback(() => {
		if (!encounter || !encounter.monsters.length) return;
		const updatedMonsters = [...encounter.monsters].sort((a, b) => {
			const initA = a.initiative != null ? Number(a.initiative) : getExpectedInitiative(a);
			const initB = b.initiative != null ? Number(b.initiative) : getExpectedInitiative(b);
			return Number(initB) - Number(initA);
		});
		applyEncounterUpdate({ ...encounter, monsters: updatedMonsters });
		setNotification(lang.t("Participants sorted by initiative."));
	}, [encounter, applyEncounterUpdate]);

	const reportParticipantSyncError = useCallback((error: unknown, operation: string) => {
		console.error(`Failed encounter participant operation: ${operation}`, error);
	}, []);
	const { getMonsterImageOverride, playerCharacters } =
		useEncounterParticipantSynchronization({
			campaignSlug: campaign.slug,
			onError: reportParticipantSyncError,
		});

	useEffect(() => {
		const handleHistoryShortcuts = (e: KeyboardEvent) => {
			if (document.querySelectorAll(".Modal__overlay").length > (inModal ? 1 : 0)) return;
			executeEncounterHistoryAction(
				getEncounterHistoryAction(getEncounterKeyboardInput(e, showBestiary)),
				{
					onHandled: () => e.preventDefault(),
					onUndo: handleUndo,
					onRedo: handleRedo,
				},
			);
		};

		window.addEventListener("keydown", handleHistoryShortcuts);
		return () => window.removeEventListener("keydown", handleHistoryShortcuts);
	}, [handleUndo, handleRedo, showBestiary, inModal]);

	const handleAiUpdate = useCallback(
		(updatedSession: EncounterViewSession | null) => {
			if (!updatedSession) return;
			const sData = updatedSession.data || updatedSession;
			const found = getEncounterSessionEncounters({ data: sData }).find(
					(e) => String(e.id ?? "") === String(encounterId),
			);
			if (found) {
				applyEncounterUpdate(found, { persist: false });
			}
			requestCampaignReload();
		},
		[encounterId, requestCampaignReload, applyEncounterUpdate],
	);

	const handleAddMonster = useCallback(
		async (m: EncounterViewParticipant) => {
			if (!encounter) return;
			if (relinkTarget) {
				const bestiaryRef = createBestiaryRef(m);
				if (!bestiaryRef) return;
				const current = encounterRef.current;
				if (!current) return;
				applyEncounterUpdate({
					...current,
					monsters: current.monsters.map((monster) => {
						if (monster.instanceId !== relinkTarget) return monster;
						const existingName = String(monster.name || "").trim();
						const preservedOverride = monster.nameOverride ||
							(existingName && existingName !== bestiaryRef.name ? existingName : undefined);
						const relinkedCompact = compactBestiaryParticipant({
							...monster,
							id: bestiaryRef.id ?? m.id ?? monster.id,
							bestiaryRef,
							name: preservedOverride || bestiaryRef.name,
							...(preservedOverride ? { nameOverride: preservedOverride } : { nameOverride: undefined }),
						});
						return hydrateBestiaryParticipant(relinkedCompact, m);
					}),
				}, { preferredId: relinkTarget });
				closeBestiary();
				return;
			}

			const newMonster = createLinkedEncounterMonster(m);
			const monsters = autoIndexEncounterMonsters(encounter.monsters || [], newMonster);
			const created = monsters[monsters.length - 1];

			const updated = {
				...encounter,
				monsters,
			};

			applyEncounterUpdate(updated);
			setNotification(
				lang.t("{name} added to encounter.", {
					name: created?.name || m.name,
				}),
			);
		},
		[encounter, applyEncounterUpdate, closeBestiary, relinkTarget],
	);
	const chooseBestiarySource = useCallback(async (monster: EncounterViewParticipant) => {
		if (!monster.instanceId || !await requestConfirmation({
			title: lang.t("Link to Bestiary"),
			message: lang.t("Use the chosen Bestiary stat block and keep this participant’s name and combat state?"),
		})) return;
		setRelinkTarget(monster.instanceId);
		setShowBestiary(true);
	}, [requestConfirmation]);

	const handleAddCharacter = useCallback(
		(character: import("../../../entities/campaign/index.js").CampaignEntityRecord) => {
			const plan = getEncounterAddCharacterPlan(encounter, character);
			if (!plan) return;
			applyEncounterUpdate(plan.encounter, {
				preferredId: plan.preferredId,
			});
			setShowCharacterPicker(false);
			setNotification(
				lang.t("{name} added to encounter.", {
					name: plan.displayName,
				}),
			);
		},
		[encounter, applyEncounterUpdate],
	);

	const removeMonster = useCallback(
		(instanceId: string) => {
			if (!encounter) return;
			const updated = {
				...encounter,
				monsters: encounter.monsters.filter((m) => m.instanceId !== instanceId),
			};
			applyEncounterUpdate(updated);
		},
		[encounter, applyEncounterUpdate],
	);

	const updateMonsterHp = useCallback(
		(instanceId: string, newHp: string | number) => {
			if (!encounter) return;
			const updatedMonsters = encounter.monsters.map((m) =>
				m.instanceId === instanceId
					? { ...m, currentHp: Math.max(0, parseInt(String(newHp), 10) || 0) }
					: m,
			);
			const updated = { ...encounter, monsters: updatedMonsters };
			applyEncounterUpdate(updated, {
				saveDebounceMs: 500,
				preferredId: instanceId,
			});
		},
		[encounter, applyEncounterUpdate],
	);

	const updateMonsterMaxHp = useCallback(
		(instanceId: string, newMaxHp: string | number) => {
			if (!encounter) return;
			const maxHp = Math.max(0, parseInt(String(newMaxHp), 10) || 0);
			const updatedMonsters = encounter.monsters.map((m) =>
				m.instanceId === instanceId && Number(m.hit_points) !== maxHp &&
				(!m.bestiaryRef || (m.hit_points !== undefined && !m.bestiaryMissing))
					? setEncounterMonsterMaximumHp(m, maxHp)
					: m,
			);
			const updated = { ...encounter, monsters: updatedMonsters };
			applyEncounterUpdate(updated, {
				saveDebounceMs: 500,
				preferredId: instanceId,
			});
		},
		[encounter, applyEncounterUpdate],
	);

	const updateMonsterConditions = useCallback(
		(instanceId: string, conditions: string[]) => {
			if (!encounter) return;
			const updated = {
				...encounter,
				monsters: encounter.monsters.map((monster) =>
					monster.instanceId === instanceId
						? { ...monster, encounterConditions: conditions }
						: monster,
				),
			};
			applyEncounterUpdate(updated, { preferredId: instanceId });
		},
		[encounter, applyEncounterUpdate],
	);

	const updateMonsterImage = useCallback(
		(instanceId: string, imageUrl: string | null) => {
			if (!encounter) return;
			const updatedMonsters = encounter.monsters.map((monster) =>
				monster.instanceId === instanceId && (monster.imageUrl || "") !== (imageUrl || "")
					? {
							...localizeBestiaryParticipant(monster),
							imageUrl: imageUrl || "",
							_localOverride: true,
						}
					: monster,
			);
			const updated = { ...encounter, monsters: updatedMonsters };
			applyEncounterUpdate(updated, { preferredId: instanceId });
		},
		[encounter, applyEncounterUpdate],
	);

	const updateMonsterFromAi = useCallback(
		(
			instanceId: string,
			nextMonster: EncounterViewParticipant,
			options: MonsterAiUpdateOptions = {},
		) => {
			if (!encounter || !nextMonster) return;
			const updated = replaceEncounterMonsterFromAi(
				encounter,
				instanceId,
				nextMonster,
				options,
			);
			applyEncounterUpdate(updated, { preferredId: instanceId });
			if (!options.localOverride) setBestiaryRevision((current) => current + 1);
		},
		[encounter, applyEncounterUpdate],
	);

	const handleRename = useCallback(async () => {
		if (!encounter) return;
		const name = await requestPrompt({
			title: lang.t("Rename"),
			message: lang.t("Enter a new encounter name:"),
			defaultValue: encounter.name,
		});
		const plan = getEncounterRenamePlan(encounter, name);
		if (plan) applyEncounterUpdate(plan.encounter);
	}, [encounter, applyEncounterUpdate, requestPrompt]);

	const handleExport = useCallback(() => {
		if (!encounter) return;
		const data = {
			name: encounter.name,
			dmBoard: encounter.dmBoard,
			round: encounter.round,
			currentTurnId: encounter.currentTurnId,
			monsters: encounter.monsters.map(compactBestiaryParticipant),
		};
		const filename = `encounter-${encounter.name.toLowerCase().replace(/\s+/g, "-")}.json`;
		const blob = new Blob([JSON.stringify(data, null, 2)], {
			type: "application/json",
		});
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = filename;
		a.click();
		URL.revokeObjectURL(url);
	}, [encounter]);

	const handleFileChange = useCallback(
		(e: ChangeEvent<HTMLInputElement>) => {
			if (!encounter) return;
			const file = e.target.files?.[0];
			if (!file) return;

			const reader = new FileReader();
			reader.onload = async (event: ProgressEvent<FileReader>) => {
				try {
					const updated = parseEncounterImport(event.target?.result, encounter, {
						invalidFileMessage: lang.t("Invalid file format"),
						missingMonstersMessage: lang.t(
							"Invalid file format (monster list is missing)",
						),
					});

					applyEncounterUpdate(updated, {
						preferredId: updated.monsters[0]?.instanceId,
					});
					setNotification(lang.t("Encounter imported successfully."));
				} catch (err) {
					showMessage({
						title: lang.t("Import error"),
						message: getErrorMessage(err),
					});
				}
				e.target.value = "";
			};
			reader.readAsText(file);
		},
		[encounter, applyEncounterUpdate, showMessage],
	);

	const duplicateMonster = useCallback(
		(m: EncounterViewParticipant) => {
			if (!encounter) return;
			if (isEncounterCharacterParticipant(m)) return;
			const nextInstanceId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
				? `inst-${crypto.randomUUID()}`
				: `inst-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
			const newMonster = {
				...ensureEncounterMonsterId(m),
				instanceId: nextInstanceId,
			};
			const baseName = getBaseMonsterName(m);
			const matching = encounter.monsters.filter(
				(item) => !isEncounterCharacterParticipant(item) && getBaseMonsterName(item).toLowerCase() === baseName.toLowerCase(),
			);

			let updatedMonsters = [...encounter.monsters];
			if (matching.length === 1) {
				const firstIdx = updatedMonsters.findIndex((item) => item.instanceId === matching[0].instanceId);
				if (firstIdx >= 0) {
					const firstMonster = updatedMonsters[firstIdx];
					const firstName = String(firstMonster.name || "").trim();
					const hasCustomName = Boolean(firstMonster.nameOverride) ||
						(Boolean(firstName) && firstName.toLowerCase() !== baseName.toLowerCase());
					if (!hasCustomName && !/#\d+$/.test(firstName)) {
						updatedMonsters[firstIdx] = setLinkedParticipantName(
							firstMonster,
							`${baseName} #1`,
						);
					}
				}
			}

			let maxNum = matching.length;
			matching.forEach((item) => {
				const match = String(item.name || "").match(/#(\d+)$/);
				if (match) {
					const num = parseInt(match[1], 10);
					if (num > maxNum) maxNum = num;
				}
			});
			const numberedNewMonster = setLinkedParticipantName(
				newMonster,
				`${baseName} #${maxNum + 1}`,
			);

			const index = updatedMonsters.findIndex(
				(item) => item.instanceId === m.instanceId,
			);
			updatedMonsters.splice(index + 1, 0, numberedNewMonster);

			const updated = { ...encounter, monsters: updatedMonsters };
			applyEncounterUpdate(updated);
		},
		[encounter, applyEncounterUpdate],
	);

	const updateEncounterCharacter = useCallback(
		(instanceId: string, updatedCharacter: Record<string, unknown>) => {
			if (!encounter) return;
			const updatedMonsters = encounter.monsters.map((entry) =>
				entry.instanceId === instanceId
					? {
							...entry,
							...updatedCharacter,
							participantType: "character",
							instanceId,
						}
					: entry,
			);
			const updated = { ...encounter, monsters: updatedMonsters };
			applyEncounterUpdate(updated, {
				saveDebounceMs: 500,
				preferredId: instanceId,
			});
		},
		[encounter, applyEncounterUpdate],
	);

	const rollMonsterHp = useCallback(
		(instanceId: string) => {
			if (!encounter) return;

			const target = encounter.monsters.find(
				(monster) => monster.instanceId === instanceId,
			);
			if (!target) return;

			const hpFormula = getMonsterHpFormula(target);

			if (!hpFormula) {
				setNotification(
					lang.t("No HP formula found for {name}.", { name: target.name }),
				);
				return;
			}
			requestDiceRoll({
				formula: hpFormula,
				context: {
					kind: "encounter_hp",
					campaignSlug: campaign.slug,
					sessionId: String(sessionId),
					encounterId: String(encounterId),
					instanceId,
				},
			});
		},
		[requestDiceRoll, encounter, campaign.slug, sessionId, encounterId],
	);

	useEffect(() => {
		executeEncounterDiceProcessing({
			resultId: diceRolledResult?.resultId,
			processedResultId: processedDiceResultIdRef.current,
			result: diceRolledResult?.result,
			context: diceRolledResult?.context,
			campaignSlug: campaign.slug,
			sessionId: String(sessionId),
			encounterId: String(encounterId),
			encounter,
		}, {
			onProcessed: (resultId) => {
				processedDiceResultIdRef.current = resultId;
			},
			onUpdate: (update) => applyEncounterUpdate(update.encounter, {
				preferredId: update.preferredId,
			}),
		});
	}, [
		campaign.slug,
		diceRolledResult,
		sessionId,
		encounterId,
		encounter,
		applyEncounterUpdate,
	]);

	const getHpColor = useCallback(
		(current: number, max: number) => {
			const ratio = max > 0 ? Math.min(Math.max(0, current / max), 1) : 0;
			const hue = ratio * 110;
			return `hsl(${hue}, 80%, ${storeTheme === "dark" ? "60" : "43"}%)`;
		},
		[storeTheme],
	);

	const initiativeStats = useMemo<InitiativeStats>(
		() => calculateInitiativeStats(encounter?.monsters || []),
		[encounter],
	);

	const handleReorderMonsters = useCallback(
		(newMonsters: EncounterViewParticipant[]) => {
			if (!reorderStartRef.current && encounterRef.current) {
				reorderStartRef.current = cloneEncounterSnapshot(encounterRef.current);
			}
			setEncounter((prev) =>
				prev ? { ...prev, monsters: newMonsters } : prev,
			);
			syncSelectedInstance(
				encounterRef.current
					? { ...encounterRef.current, monsters: newMonsters }
					: null,
			);
		},
		[syncSelectedInstance],
	);

	const handleMonstersDrop = useCallback(
		(nextMonsters: EncounterViewParticipant[] | null = null) => {
			executeEncounterMonsterDropPlan(
				getEncounterMonsterDropPlan({
					nextMonsters,
					currentEncounter: encounterRef.current,
					reorderStart: reorderStartRef.current,
				}),
				{
					clearReorderStart: () => {
						reorderStartRef.current = null;
					},
					persist: saveEncounterState,
				},
			);
		},
		[saveEncounterState],
	);

	const updateCatalogMetadata = useCallback(
		(patch: { name: string; description: string; tags: string[] }) => {
			const current = encounterRef.current;
			if (!current || !catalog) return;
			applyEncounterUpdate({
				...current,
				name: patch.name,
				description: patch.description,
				tags: patch.tags,
			});
		},
		[applyEncounterUpdate, catalog],
	);

	const applyCatalogTemplate = useCallback(
		(
			template: EncounterTemplateRecord,
			options: { mode: "replace" | "hydrate"; updateName?: boolean },
		) => {
			const current = encounterRef.current;
			if (!current) return;
			const next = applyEncounterTemplateToEncounter(current, template, {
				mode: options.mode,
				updateName: options.updateName,
				preservePlayers: true,
			});
			applyEncounterUpdate(next, {
				preferredId: next.monsters[0]?.instanceId ?? null,
			});
			setNotification(
				options.mode === "hydrate"
					? lang.t("Monsters added from catalog.")
					: lang.t("Encounter loaded from catalog."),
			);
		},
		[applyEncounterUpdate],
	);

	return {
		encounter,
		isCatalogMode: catalog,
		isStandaloneMode: scratch,
		isInModal: Boolean(inModal),
		updateCatalogMetadata,
		applyCatalogTemplate,
		canUndo,
		canRedo,
		isHistoryRestoring,
		undoLabel,
		redoLabel,
		isSaving,
		selectedInstance,
		beginPhase,
		updateBoard(board, delay = 0) {
			const current = encounterRef.current;
			if (current) applyEncounterUpdate({ ...current, dmBoard: board }, { saveDebounceMs: delay });
		},
		setSelectedInstance,
		showBestiary,
		setShowBestiary,
		closeBestiary,
		chooseBestiarySource,
		showCharacterPicker,
		setShowCharacterPicker,
		playerCharacters,
		notification,
		setNotification,
		fileInputRef,
		averageInitiative: initiativeStats.average,
		initiativeStats,
		advanceTurn,
		previousTurn,
		resetTurns,
		updateMonsterInitiative,
		rollMonsterInitiative,
		rollAllInitiatives,
		sortByInitiative,
		saveFailed,
		retryEncounterSave,
		handleFileChange,
		handleExport,
		handleRename,
		handleAddMonster,
		handleAddCharacter,
		updateEncounterCharacter,
		handleAiUpdate,
		removeMonster,
		updateMonsterHp,
		updateMonsterMaxHp,
		updateMonsterConditions,
		updateMonsterImage,
		updateMonsterFromAi,
		duplicateMonster,
		rollMonsterHp,
		getHpColor,
		handleReorderMonsters,
		handleMonstersDrop,
		handleUndo,
		handleRedo,
		getMonsterImageOverride,
		handleBack,
	};
}

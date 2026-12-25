import {
	type Dispatch,
	type MouseEvent,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

import { campaignApi } from "../../../entities/campaign/index.js";
import type { CampaignEntityRecord, EntityTransferEndpoint } from "../../../entities/campaign/index.js";
import { sessionApi } from "../../../entities/session/index.js";
import type { SessionRecord } from "../../../entities/session/index.js";
import {
	applyEncounterTemplateToEncounter,
	type EncounterTemplateRecord,
} from "../../../entities/encounter/index.js";
import { compactBestiaryParticipant } from "../../../../shared/encounterBestiary.mjs";
import {
	useCampaignEntityScopeMovement,
	type CampaignEntitySession,
} from "../../../features/campaign-entity/index.js";
import {
	useEncounterCreation,
	type EncounterCreationSession,
	type EncounterScene,
} from "../../../features/encounter-editor/index.js";
import {
	useSessionEditing,
	useSessionHistory,
	useSessionPersistence,
	type SessionResourceId,
} from "../../../features/session-editor/index.js";

const api = { ...campaignApi, ...sessionApi };
import { idsEqual } from "../../../shared/lib/index.js";
import { shouldOpenInNewTabFromEvent } from "../../../shared/lib/index.js";
import {
	isHistoryShortcutEvent,
	shouldUseAppHistoryForEvent,
} from "../../../shared/lib/index.js";
import { lang } from "../../../shared/lib/index.js";
import {
	getSessionEntityDisplayName,
	normalizeSessionEntities,
	normalizeSessionEntity,
	sessionEntityKey,
} from "./sessionEntityModel.ts";
import type {
	SessionChecklistItem,
	SessionLoadOptions,
	SessionPageSession,
} from "./contracts.ts";
import { useSessionPageRuntime } from "./SessionPageRuntime.tsx";
import {
	executeSessionRenamePlan,
	getSessionKeyboardAction,
	getSessionRenamePlan,
	getSessionSyncAction,
	isSessionEditableTarget,
	normalizeSessionPageSession,
} from "./sessionPagePresentation.ts";

type SessionUpdate = Partial<SessionPageSession>;
type SessionEntityUpdater = (
	entities: import("./sessionEntityModel.ts").SessionPageEntity[],
) => import("./sessionEntityModel.ts").SessionPageEntity[];

function getKeyboardActionFromEvent(event: KeyboardEvent) {
	const target = event.target instanceof HTMLElement ? event.target : null;
	return getSessionKeyboardAction({
		key: event.key,
		code: event.code,
		shiftKey: event.shiftKey,
		isHistoryShortcut: isHistoryShortcutEvent(event),
		shouldUseAppHistory: shouldUseAppHistoryForEvent(event),
		isEditableTarget: isSessionEditableTarget(target),
	});
}

export default function useSessionView() {
	const {
		activeCampaign: campaign,
		activeSessionFileName,
		navigateToCampaign,
		navigateToEncounter: navigateToEncounterRoute,
		navigateToSession,
		refreshEntities,
		requestCampaignReload,
		requestConfirmation,
		requestPrompt,
		setActiveSession,
		showMessage,
		syncEvent,
	} = useSessionPageRuntime();
	const sessionId = activeSessionFileName || "";

	const [session, setSession] = useState<SessionPageSession | null>(null);
	const [isChecklistOpen, setIsChecklistOpen] = useState(false);
	const failedTransferSaveRef = useRef(new Set<string>());

	const campaignSlug = campaign.slug;
	const handleBack = useCallback(() => {
		navigateToCampaign(campaignSlug);
	}, [campaignSlug, navigateToCampaign]);
	const handleSessionRenamed = useCallback(
		(result: SessionRecord & { fileName: string }) => {
			navigateToSession(campaignSlug, result.fileName, true);
			requestCampaignReload();
		},
		[campaignSlug, navigateToSession, requestCampaignReload],
	);
	const reportSessionSaveError = useCallback((error: unknown) => {
		failedTransferSaveRef.current.add(`${campaignSlug}\0${sessionId}`);
		showMessage({ title: lang.t("Error"), message: error instanceof Error ? error.message : String(error) });
	}, [campaignSlug, sessionId, showMessage]);
	const reportSessionHistoryError = useCallback((error: unknown) => {
		console.error("Failed to restore session history", error);
		showMessage({
			title: lang.t("Error"),
			message: error instanceof Error ? error.message : String(error),
		});
	}, [showMessage]);
	const reportSessionHistoryConflict = useCallback(() => {
		requestCampaignReload();
		showMessage({
			title: lang.t("History conflict"),
			message: lang.t(
				"The change could not be restored because the data was edited elsewhere. Current data and history were reloaded; review the latest changes and try again.",
			),
		});
	}, [requestCampaignReload, showMessage]);
	const {
		discardPendingSave: discardPendingSessionSave,
		flushPendingSave,
		hasPendingSave,
		waitForActiveSave,
		isSaving,
		scheduleSave: triggerSave,
	} = useSessionPersistence({
		campaignSlug,
		sessionId,
		onSessionRenamed: handleSessionRenamed,
		onSaveError: reportSessionSaveError,
	});
	const normalizeLoadedSession = useCallback(normalizeSessionPageSession, []);
	const {
		canRedo,
		canUndo,
		handleRedo,
		handleUndo,
		isRestoring: isHistoryRestoring,
		redoLabel,
		replaceFromExternalUpdate,
		undoLabel,
	} = useSessionHistory({
		campaignSlug,
		sessionId,
		session,
		setSession,
		flushPendingSave,
		normalizeSession: normalizeLoadedSession,
		onSessionFileChanged: (restored) => {
			if (restored.fileName) handleSessionRenamed(restored as SessionRecord & { fileName: string });
		},
		onHistoryConflict: reportSessionHistoryConflict,
		onHistoryError: reportSessionHistoryError,
		onHistoryRestored: () => requestCampaignReload(),
		syncVersion: syncEvent?.version,
	});
	const setScopeSession = useCallback<
		Dispatch<
			SetStateAction<CampaignEntitySession | SessionRecord | null>
		>
	>((value) => {
		setSession((current) => {
			const next =
				typeof value === "function" ? value(current) : value;
			return next ? normalizeLoadedSession(next) : null;
		});
	}, [normalizeLoadedSession]);
	const transferSessionEntity = useCallback(async (type: "npc" | "locations", entityId: string | number, target: EntityTransferEndpoint) => {
		const saveScope = `${campaignSlug}\0${sessionId}`;
		const activeSaved = await waitForActiveSave();
		if (failedTransferSaveRef.current.has(saveScope) && !hasPendingSave()) {
			if (!session) throw new Error("Session is required.");
			triggerSave(session);
		}
		let flushed;
		try {
			flushed = await flushPendingSave({ throwOnError: true });
			failedTransferSaveRef.current.delete(saveScope);
		} catch (error) {
			failedTransferSaveRef.current.add(saveScope);
			throw error;
		}
		const fileName = flushed?.fileName || activeSaved?.fileName || session?.fileName || sessionId;
		if (!fileName) throw new Error("Session file name is required.");
		const result = await api.transferEntity(campaignSlug, type, { scope: "session", fileName, entityId }, target);
		if (!result?.sourceSession) throw new Error("Transfer did not return the source session.");
		setScopeSession(result.sourceSession as CampaignEntitySession);
		refreshEntities();
		requestCampaignReload();
	}, [campaignSlug, flushPendingSave, hasPendingSave, refreshEntities, requestCampaignReload, session, sessionId, setScopeSession, triggerSave, waitForActiveSave]);
	const setEncounterSession = useCallback<
		Dispatch<
			SetStateAction<EncounterCreationSession | SessionRecord | null>
		>
	>((value) => {
		setSession((current) => {
			const next =
				typeof value === "function" ? value(current) : value;
			return next ? normalizeLoadedSession(next) : null;
		});
	}, [normalizeLoadedSession]);

	const lastLoadedSessionIdRef = useRef<string | null>(null);
	const loadRevision = useRef(0);

	const loadSession = useCallback(
		async ({ force = false }: SessionLoadOptions = {}) => {
			const routeKey = `${campaignSlug}:${sessionId}`;
			if (!force && lastLoadedSessionIdRef.current === routeKey) return;
			const revision = ++loadRevision.current;

			try {
				const data = normalizeLoadedSession(
					await api.getSession(campaignSlug, sessionId),
				);

				if (revision !== loadRevision.current || hasPendingSave()) return;
				setSession(data);
				lastLoadedSessionIdRef.current = routeKey;
			} catch (err) {
				console.error("Failed to load session", err);
			}
		},
		[campaignSlug, sessionId, normalizeLoadedSession, hasPendingSave],
	);

	useEffect(() => {
		loadSession();
		return () => { loadRevision.current += 1; };
	}, [loadSession]);

	useEffect(() => {
		const action = getSessionSyncAction(
			syncEvent,
			campaignSlug,
			sessionId,
			hasPendingSave(),
		);
		if (action === "reload") loadSession({ force: true });
	}, [
		campaignSlug,
		hasPendingSave,
		loadSession,
		sessionId,
		syncEvent,
	]);

	useEffect(() => {
		setActiveSession(session);
	}, [session, setActiveSession]);

	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if (document.querySelector(".Modal__overlay")) return;
			const action = getKeyboardActionFromEvent(e);
			if (action === "none") return;
			e.preventDefault();
			const handlers = { back: handleBack, undo: handleUndo, redo: handleRedo };
			handlers[action]();
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [handleBack, handleUndo, handleRedo]);

	const updateSession = (updates: SessionUpdate, instant = false): void => {
		loadRevision.current += 1;
		setSession((prev) => {
			const next = { ...prev, ...updates };
			triggerSave(next, instant);
			return next;
		});
	};

	const updateData = (key: string, value: unknown, instant = false): void => {
		if (!session) return;
		const nextData = { ...session.data, [key]: value };
		updateSession({ data: nextData }, instant);
	};

	const updateSessionEntityList = (
		type: import("./sessionEntityModel.ts").SessionEntityType,
		updater: SessionEntityUpdater,
		instant = false,
	): void => {
		if (!session) return;
		const key = sessionEntityKey(type);
		const current = normalizeSessionEntities(type, session.data?.[key]);
		const next = updater(current);
		updateData(key, normalizeSessionEntities(type, next), instant);
	};

	const handleCreateSessionEntity = async (
		type: import("./sessionEntityModel.ts").SessionEntityType,
		payload: Record<string, unknown>,
	): Promise<import("./sessionEntityModel.ts").SessionPageEntity> => {
		const entity = normalizeSessionEntity(type, payload);
		updateSessionEntityList(
			type,
			(current) => [...current, entity],
			true,
		);
		return entity;
	};

	const handleSessionEntityChange = (
		type: import("./sessionEntityModel.ts").SessionEntityType,
		id: string | number | undefined,
		updatedEntity: Record<string, unknown>,
	): void => {
		if (id == null) return;
		updateSessionEntityList(type, (current) =>
			current.map((entity) =>
				idsEqual(entity.id, id)
					? normalizeSessionEntity(type, updatedEntity)
					: entity,
			),
		);
	};

	const handleSessionEntityDelete = (
		type: import("./sessionEntityModel.ts").SessionEntityType,
		id: string | number | undefined,
	): void => {
		if (id == null) return;
		updateSessionEntityList(
			type,
			(current) => current.filter((entity) => !idsEqual(entity.id, id)),
			true,
		);
	};

	const handleSessionEntityToggleCollapse = (
		type: import("./sessionEntityModel.ts").SessionEntityType,
		id: string | number | undefined,
	): void => {
		if (id == null) return;
		updateSessionEntityList(
			type,
			(current) =>
				current.map((entity) =>
					idsEqual(entity.id, id)
						? { ...entity, collapsed: !entity.collapsed }
						: entity,
				),
			true,
		);
	};

	const handleSessionEntitiesReorder = (
		type: import("./sessionEntityModel.ts").SessionEntityType,
		nextEntities: import("./sessionEntityModel.ts").SessionPageEntity[],
	): void => {
		updateData(
			sessionEntityKey(type),
			normalizeSessionEntities(type, nextEntities),
		);
	};

	const confirmScopeMove = useCallback(
		async (
			targetScope: "campaign" | "session",
			type: string,
			entity: CampaignEntityRecord,
		): Promise<boolean> => {
			const name = getSessionEntityDisplayName(
				type === "locations" ? "locations" : "npc",
				entity,
				lang.t("Untitled"),
			);
			return Boolean(await requestConfirmation({
				title:
					targetScope === "session"
						? lang.t("Move to session")
						: lang.t("Move to campaign"),
				message:
					targetScope === "session"
						? lang.t('Move "{name}" to this session?', { name })
						: lang.t('Move "{name}" to campaign scope?', { name }),
			}));
		},
		[requestConfirmation],
	);
	const handleScopeMoveComplete = useCallback(() => {
		refreshEntities();
		requestCampaignReload();
	}, [refreshEntities, requestCampaignReload]);
	const handleScopeMoveError = useCallback(
		(error: unknown, operation: string) => {
			console.error(`Failed campaign entity scope operation: ${operation}`, error);
			if (operation === "load") return;
			showMessage({
				title: lang.t("Error"),
				message: lang.t("Failed to move entity."),
			});
		},
		[showMessage],
	);
	const {
		closeScopeImportModal,
		moveCampaignEntityToSession,
		moveSessionEntityToCampaign,
		openCampaignScopeImport,
		scopeImportModal,
	} = useCampaignEntityScopeMovement({
		campaignSlug,
		session,
		setSession: setScopeSession,
		confirmMove: confirmScopeMove,
		flushPendingSave,
		onMoved: handleScopeMoveComplete,
		onError: handleScopeMoveError,
	});

	const confirmSceneRemoval = useCallback(
		async (): Promise<boolean> =>
			Boolean(await requestConfirmation({
				title: lang.t("Delete scene"),
				message: lang.t(
					"Are you sure? This will also delete the linked combat encounter.",
				),
			})),
		[requestConfirmation],
	);
	const {
		addScene,
		changeSceneNote,
		changeSessionNote,
		deleteSceneNote,
		deleteSessionNote,
		removeScene,
		reorderSceneNotes,
		toggleSceneCollapse,
		toggleSceneNoteCollapse,
		toggleSceneNotesCollapse,
		toggleSectionCollapse,
		toggleSessionNoteCollapse,
		updateScene,
	} = useSessionEditing({ session, updateSession, confirmSceneRemoval });

	const requestEncounterName = useCallback(
		async (_scene: EncounterScene, sceneIndex: number): Promise<string | null> => {
			const fallbackName = lang.t("Encounter in scene {number}", {
				number: sceneIndex + 1,
			});
			const value = await requestPrompt({
				title: lang.t("New encounter"),
				message: lang.t("Enter encounter name:"),
				defaultValue: fallbackName,
			});
			return value === null
				? null
				: typeof value === "string" && value
					? value
					: fallbackName;
		},
		[requestPrompt],
	);
	const navigateToEncounter = useCallback(
		(
			encounterId: string | number,
			{ fileName, openInNewTab }: { fileName: string; openInNewTab: boolean },
		) =>
			navigateToEncounterRoute(
				campaignSlug,
				fileName,
				encounterId,
				openInNewTab,
			),
		[campaignSlug, navigateToEncounterRoute],
	);
	const reportEncounterCreationError = useCallback(
		(error: unknown) => {
			console.error("Failed to create encounter", error);
			showMessage({
				title: lang.t("Error"),
				message: lang.t("Failed to update session."),
			});
		},
		[showMessage],
	);
	const openEncounter = useEncounterCreation({
		campaignSlug,
		session,
		sessionId,
		setSession: setEncounterSession,
		flushPendingSave,
		requestEncounterName,
		navigateToEncounter,
		onError: reportEncounterCreationError,
	});
	const handleOpenEncounter = (
		scene: EncounterScene,
		event: MouseEvent | null = null,
	) =>
		openEncounter(scene, {
			openInNewTab: shouldOpenInNewTabFromEvent(event),
		});

	const handleCreateEncounterFromCatalog = useCallback(
		async (
			scene: EncounterScene,
			selection: {
				template: EncounterTemplateRecord;
				customName?: string;
			},
			openInNewTab = false,
		) => {
			if (!session) return;
			const flushedSession = await flushPendingSave({ throwOnError: true });
			const fileName = flushedSession?.fileName || session.fileName || sessionId;
			const desiredName = selection.customName?.trim() || selection.template.name;
			const created = await sessionApi.createSceneEncounter(
				campaignSlug,
				fileName,
				scene.id,
				desiredName,
			);
			if (!created) {
				throw new Error("Encounter creation returned an incomplete result");
			}
			const encounterId = created.encounter?.id;
			if (encounterId == null) {
				throw new Error("Encounter creation returned an incomplete result");
			}
			const applied = applyEncounterTemplateToEncounter(
				{
					...created.encounter,
					name: String(created.encounter.name || desiredName),
					monsters: Array.isArray(created.encounter.monsters)
						? created.encounter.monsters
						: [],
				},
				selection.template,
				{
					mode: "replace",
					preservePlayers: true,
					updateName: false,
				},
			);
			const updated = await sessionApi.updateEncounter(
				campaignSlug,
				fileName,
				encounterId,
				{
					...applied,
					monsters: applied.monsters.map(compactBestiaryParticipant),
				},
			);
			if (!updated) {
				throw new Error("Encounter update returned an incomplete result");
			}
			setEncounterSession(updated.session);
			navigateToEncounter(encounterId, { fileName, openInNewTab });
		},
		[campaignSlug, flushPendingSave, navigateToEncounter, session, sessionId, setEncounterSession],
	);

	const handleNoteTitleChange = (id: SessionResourceId, title: string) =>
		changeSessionNote(id, { title });
	const handleNoteChange = (id: SessionResourceId, text: string) =>
		changeSessionNote(id, { text });
	const handleNoteImagesChange = (id: SessionResourceId, images: string[]) =>
		changeSessionNote(id, { images });
	const handleToggleNoteCollapse = toggleSessionNoteCollapse;
	const handleDeleteNote = deleteSessionNote;
	const handleToggleSceneNotesCollapse = toggleSceneNotesCollapse;
	const handleSceneNoteTitleChange = (
		sceneId: SessionResourceId,
		noteId: SessionResourceId,
		title: string,
	) =>
		changeSceneNote(sceneId, noteId, { title });
	const handleSceneNoteChange = (
		sceneId: SessionResourceId,
		noteId: SessionResourceId,
		text: string,
	) =>
		changeSceneNote(sceneId, noteId, { text });
	const handleSceneNoteImagesChange = (
		sceneId: SessionResourceId,
		noteId: SessionResourceId,
		images: string[],
	) =>
		changeSceneNote(sceneId, noteId, { images });
	const handleSceneNotesReorder = reorderSceneNotes;
	const handleSceneToggleNoteCollapse = toggleSceneNoteCollapse;
	const handleSceneDeleteNote = deleteSceneNote;
	const handleToggleSectionCollapse = toggleSectionCollapse;

	const handleAiUpdate = useCallback((updatedSession: unknown) => {
		replaceFromExternalUpdate(updatedSession, {
			discardPendingSave: discardPendingSessionSave,
			normalizeSession: normalizeLoadedSession,
		});
	}, [
		discardPendingSessionSave,
		normalizeLoadedSession,
		replaceFromExternalUpdate,
	]);

	const checklistItems: SessionChecklistItem[] = [
		{ id: "goal", label: lang.t("Define the main session goal") },
		{ id: "conflict", label: lang.t("Formulate the main conflict") },
		{
			id: "social",
			label: lang.t("Prepare a social scene"),
			note: lang.t("Negotiation, interrogation, argument."),
		},
		{
			id: "exploration",
			label: lang.t("Prepare an exploration scene"),
			note: lang.t("Location, puzzle, trap."),
		},
		{
			id: "combat",
			label: lang.t("Prepare a combat / tension scene"),
			note: lang.t("Risk and pressure."),
		},
	];

	const totalChecks = checklistItems.length;
	const completedChecks = checklistItems.filter(
		(item) => session?.data?.[`${item.id}_check`],
	).length;
	const progress = Math.round((completedChecks / totalChecks) * 100);

	const handleRename = async () => {
		if (!session) return;
		const name = await requestPrompt({
			title: lang.t("Rename"),
			message: lang.t("Enter a new session name:"),
			defaultValue: session.name,
		});
		executeSessionRenamePlan(
			getSessionRenamePlan(name, session.name),
			(nextName) => updateSession({ name: nextName }, true),
		);
	};

	const handleDeleteSessionAndBack = async () => {
		if (!session) return;
		if (
			await requestConfirmation({
				title: lang.t("Delete session"),
				message: lang.t('Delete session "{name}"?', {
					name: session.name,
				}),
			})
		) {
			await api.deleteSession(campaignSlug, sessionId);
			handleBack();
			requestCampaignReload();
		}
	};

	return {
		session,
		sessionNpcs: normalizeSessionEntities("npc", session?.data?.npcs),
		sessionLocations: normalizeSessionEntities(
			"locations",
			session?.data?.locations,
		),
		scopeImportModal,
		isSaving,
		isChecklistOpen,
		setIsChecklistOpen,
		canUndo,
		canRedo,
		isHistoryRestoring,
		undoLabel,
		redoLabel,
		campaignSlug,
		triggerSave,
		flushPendingSave,
		handleUndo,
		handleRedo,
		updateSession,
		updateData,
		handleCreateSessionNpc: (payload: Record<string, unknown>) =>
			handleCreateSessionEntity("npc", payload),
		handleCreateSessionLocation: (payload: Record<string, unknown>) =>
			handleCreateSessionEntity("locations", payload),
		handleSessionNpcChange: (id: string | number | undefined, updatedEntity: Record<string, unknown>) =>
			handleSessionEntityChange("npc", id, updatedEntity),
		handleSessionLocationChange: (id: string | number | undefined, updatedEntity: Record<string, unknown>) =>
			handleSessionEntityChange("locations", id, updatedEntity),
		handleSessionNpcDelete: (id: string | number | undefined) => handleSessionEntityDelete("npc", id),
		handleSessionLocationDelete: (id: string | number | undefined) =>
			handleSessionEntityDelete("locations", id),
		handleSessionNpcToggleCollapse: (id: string | number | undefined) =>
			handleSessionEntityToggleCollapse("npc", id),
		handleSessionLocationToggleCollapse: (id: string | number | undefined) =>
			handleSessionEntityToggleCollapse("locations", id),
		handleSessionNpcsReorder: (nextEntities: import("./sessionEntityModel.ts").SessionPageEntity[]) =>
			handleSessionEntitiesReorder("npc", nextEntities),
		handleSessionLocationsReorder: (nextEntities: import("./sessionEntityModel.ts").SessionPageEntity[]) =>
			handleSessionEntitiesReorder("locations", nextEntities),
		openCampaignScopeImport,
		closeScopeImportModal,
		moveCampaignEntityToSession,
		moveSessionEntityToCampaign,
		transferSessionEntity,
		addScene,
		updateScene,
		toggleSceneCollapse,
		handleOpenEncounter,
		handleCreateEncounterFromCatalog,
		removeScene,
		handleNoteTitleChange,
		handleNoteChange,
		handleNoteImagesChange,
		handleToggleNoteCollapse,
		handleDeleteNote,
		handleToggleSceneNotesCollapse,
		handleSceneNoteTitleChange,
		handleSceneNoteChange,
		handleSceneNoteImagesChange,
		handleSceneNotesReorder,
		handleSceneToggleNoteCollapse,
		handleSceneDeleteNote,
		handleToggleSectionCollapse,
		handleAiUpdate,
		checklistItems,
		progress,
		handleBack,
		handleRename,
		handleDeleteSessionAndBack,
	};
}

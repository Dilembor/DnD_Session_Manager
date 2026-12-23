import { useCallback, useEffect, useRef, useState } from "react";
import { sessionApi } from "../../../entities/session/index.js";
import type { SessionRecord } from "../../../entities/session/index.js";
import type { SessionEditorSession } from "./sessionMutations.ts";
import { createSessionSaveTracker } from "./sessionSaveTracker.ts";
import {
	executeSessionSave,
	normalizeSessionSavePolicy,
	type SessionRenamedRecord,
} from "./sessionPersistence.ts";

export interface SessionSaveOptions {
	throwOnError?: boolean;
	updateUi?: boolean;
}

interface SessionPersistenceOptions {
	campaignSlug: string;
	sessionId: string;
	onSessionRenamed?: (session: SessionRenamedRecord) => void;
	onSaveError?: (error: unknown) => void;
	delay?: number;
}

export type ScheduleSessionSave = (
	session: SessionEditorSession,
	instant?: boolean,
) => Promise<SessionRecord | null> | undefined;

export interface SessionPersistence {
	discardPendingSave: () => void;
	flushPendingSave: (
		options?: SessionSaveOptions,
	) => Promise<SessionRecord | null>;
	hasPendingSave: () => boolean;
	waitForActiveSave: () => Promise<SessionRecord | null>;
	isSaving: boolean;
	scheduleSave: ScheduleSessionSave;
}

export function useSessionPersistence({
	campaignSlug,
	sessionId,
	onSessionRenamed,
	onSaveError,
	delay = 250,
}: SessionPersistenceOptions): SessionPersistence {
	const [isSaving, setIsSaving] = useState(false);
	const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pendingSessionRef = useRef<SessionEditorSession | null>(null);
	const saveTrackerRef = useRef<ReturnType<typeof createSessionSaveTracker> | null>(null);
	if (!saveTrackerRef.current) saveTrackerRef.current = createSessionSaveTracker();
	const saveTracker = saveTrackerRef.current;
	const savedRevision = useRef<{ base: unknown; current: unknown } | null>(null);
	const editVersion = useRef(0);
	const failed = useRef<unknown>(null);
	const scope = `${campaignSlug}\0${sessionId}`;

	const clearTimer = useCallback(() => {
		if (!saveTimeoutRef.current) return;
		clearTimeout(saveTimeoutRef.current);
		saveTimeoutRef.current = null;
	}, []);

	const discardPendingSave = useCallback(() => {
		editVersion.current++;
		failed.current = null;
		savedRevision.current = null;
		clearTimer();
		pendingSessionRef.current = null;
		setIsSaving(false);
	}, [clearTimer]);

	const save = useCallback(
		async (
			session: SessionEditorSession | null,
			options: SessionSaveOptions = {},
		): Promise<SessionRecord | null> => {
			if (!session) return null;
			clearTimer();
			pendingSessionRef.current = null;
			const version = editVersion.current;
			const previousSave = saveTracker.last(scope);
			const activeSave = (async () => {
				const previousSaved = previousSave ? await previousSave.catch(() => null) : null;
				const revision = savedRevision.current;
				const payload = revision && session._revision === revision.base
					? { ...session, _revision: revision.current }
					: session;
				const result = await executeSessionSave({
					campaignSlug,
					sessionId: previousSaved?.fileName || sessionId,
					session: payload,
					policy: normalizeSessionSavePolicy(options),
					updateSession: sessionApi.updateSession,
					setSaving: (busy) => {
						if (version === editVersion.current) setIsSaving(busy);
					},
					onSessionRenamed,
					onSaveError: (error) => {
						if (version === editVersion.current) {
							pendingSessionRef.current = session;
							failed.current = error;
						}
						onSaveError?.(error);
					},
				});
				if (result) {
					savedRevision.current = { base: session._revision, current: result._revision };
					failed.current = null;
				}
				return result;
			})();
			saveTracker.track(activeSave, scope);
			return activeSave;
		},
		[campaignSlug, clearTimer, onSaveError, onSessionRenamed, saveTracker, scope, sessionId],
	);

	const flushPendingSave = useCallback(
		(options: SessionSaveOptions = {}): Promise<SessionRecord | null> => {
			clearTimer();
			const pendingSession = pendingSessionRef.current;
			pendingSessionRef.current = null;
			return pendingSession
				? save(pendingSession, options)
				: saveTracker.wait(scope).then((result) => {
					if (options.throwOnError && failed.current) throw failed.current;
					return result;
				});
		},
		[clearTimer, save, saveTracker, scope],
	);

	const scheduleSave = useCallback<ScheduleSessionSave>(
		(session, instant = false) => {
			editVersion.current++;
			pendingSessionRef.current = session;
			clearTimer();
			if (instant) return flushPendingSave();
			setIsSaving(true);
			saveTimeoutRef.current = setTimeout(() => {
				saveTimeoutRef.current = null;
				const pendingSession = pendingSessionRef.current;
				pendingSessionRef.current = null;
				void save(pendingSession);
			}, delay);
			return undefined;
		},
		[clearTimer, delay, flushPendingSave, save],
	);

	const hasPendingSave = useCallback(
		() => Boolean(saveTimeoutRef.current || pendingSessionRef.current || saveTracker.last(scope)),
		[saveTracker, scope],
	);
	const waitForActiveSave = useCallback(() => saveTracker.wait(scope), [scope, saveTracker]);

	useEffect(() => {
		const guard = (event: BeforeUnloadEvent) => {
			if (!hasPendingSave()) return;
			event.preventDefault();
			event.returnValue = true;
		};
		window.addEventListener("beforeunload", guard);
		return () => window.removeEventListener("beforeunload", guard);
	}, [hasPendingSave]);

	useEffect(
		() => () => {
			void flushPendingSave({ updateUi: false });
		},
		[flushPendingSave],
	);

	return {
		discardPendingSave,
		flushPendingSave,
		hasPendingSave,
		waitForActiveSave,
		isSaving,
		scheduleSave,
	};
}

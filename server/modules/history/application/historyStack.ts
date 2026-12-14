import { createHttpError } from "../../../shared/types.ts";

export const HISTORY_VERSION = 1;
export const HISTORY_LIMIT = 100;

export interface HistoryRestoringState {
	transactionId: string;
	direction: "undo" | "redo";
	active: number | null;
	completed: number[];
}

export interface HistoryPendingState {
	id: string;
	operation?: string;
	startedAt?: string;
	[key: string]: unknown;
}

export interface HistoryTransactionRecord {
	id: string;
	createdAt?: string;
	operation?: string;
	params?: Record<string, unknown>;
	status?: string;
	affected?: Record<string, unknown>;
	changes?: unknown[];
	[key: string]: unknown;
}

export interface HistoryDocument {
	version: number;
	revision: number;
	limit: number;
	past: HistoryTransactionRecord[];
	future: HistoryTransactionRecord[];
	pending: HistoryPendingState | null;
	restoring: HistoryRestoringState | null;
}

function clone<T>(value: T): T {
	if (value === undefined) return undefined as T;
	return JSON.parse(JSON.stringify(value)) as T;
}

function normalizeEntries(value: unknown): HistoryTransactionRecord[] {
	return Array.isArray(value) ? (value.slice(0, HISTORY_LIMIT) as HistoryTransactionRecord[]) : [];
}

function normalizeRestoring(value: unknown): HistoryRestoringState | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const rec = value as Record<string, unknown>;
	if (!rec.transactionId || (rec.direction !== "undo" && rec.direction !== "redo")) {
		return null;
	}
	return {
		transactionId: String(rec.transactionId),
		direction: rec.direction,
		active:
			typeof rec.active === "number" && Number.isSafeInteger(rec.active) && rec.active >= 0
				? rec.active
				: null,
		completed: Array.isArray(rec.completed)
			? [...new Set(
					rec.completed.filter(
						(index): index is number =>
							typeof index === "number" && Number.isSafeInteger(index) && index >= 0,
					),
				)].sort((left, right) => left - right)
			: [],
	};
}

export function normalizeHistory(value: unknown): HistoryDocument {
	if (value == null || typeof value !== "object" || Array.isArray(value)) {
		return {
			version: HISTORY_VERSION,
			revision: 0,
			limit: HISTORY_LIMIT,
			past: [],
			future: [],
			pending: null,
			restoring: null,
		};
	}
	const rec = value as Record<string, unknown>;
	if (rec.version === undefined) {
		return normalizeHistory(null);
	}
	if (rec.version !== HISTORY_VERSION) {
		throw createHttpError("Unsupported change history version.", 409);
	}
	return {
		version: HISTORY_VERSION,
		revision:
			typeof rec.revision === "number" &&
			Number.isSafeInteger(rec.revision) &&
			rec.revision >= 0
				? rec.revision
				: 0,
		limit: HISTORY_LIMIT,
		past: normalizeEntries(rec.past),
		future: normalizeEntries(rec.future),
		pending:
			rec.pending && typeof rec.pending === "object"
				? clone(rec.pending as HistoryPendingState)
				: null,
		restoring: normalizeRestoring(rec.restoring),
	};
}

export function valuesEqual(left: unknown, right: unknown): boolean {
	return JSON.stringify(left) === JSON.stringify(right);
}

export function transactionSummary(transaction: HistoryTransactionRecord) {
	return {
		id: transaction.id,
		createdAt: transaction.createdAt,
		operation: transaction.operation,
		params: clone(transaction.params || {}),
		status: transaction.status || "committed",
		affected: clone(transaction.affected || {}),
	};
}

export function getHistoryStatus(history: unknown) {
	const normalized = normalizeHistory(history);
	const undo = normalized.past[0] || null;
	const redo = normalized.future[0] || null;
	return {
		version: normalized.version,
		revision: normalized.revision,
		limit: normalized.limit,
		canUndo: Boolean(undo),
		canRedo: Boolean(redo),
		undo: undo ? transactionSummary(undo) : null,
		redo: redo ? transactionSummary(redo) : null,
		pending: normalized.pending
			? {
					id: normalized.pending.id,
					operation: normalized.pending.operation,
					startedAt: normalized.pending.startedAt,
				}
			: null,
		restoring: normalized.restoring ? clone(normalized.restoring) : null,
	};
}

export function beginHistoryTransaction(
	history: unknown,
	pending: HistoryPendingState,
): HistoryDocument {
	const normalized = normalizeHistory(history);
	if (normalized.restoring) {
		throw createHttpError("Finish the pending history restoration first.", 409);
	}
	return {
		...normalized,
		pending: clone(pending),
	};
}

export function commitHistoryTransaction(
	history: unknown,
	transaction: HistoryTransactionRecord,
): HistoryDocument {
	const normalized = normalizeHistory(history);
	return {
		...normalized,
		revision: normalized.revision + 1,
		past: [clone(transaction), ...normalized.past].slice(0, HISTORY_LIMIT),
		future: [],
		pending: null,
		restoring: null,
	};
}

export function clearPendingHistoryTransaction(history: unknown): HistoryDocument {
	return { ...normalizeHistory(history), pending: null };
}

export function assertExpectedRevision(
	history: HistoryDocument,
	expectedRevision: unknown,
): void {
	if (
		expectedRevision === undefined ||
		expectedRevision === null ||
		Number(expectedRevision) === history.revision
	) {
		return;
	}
	throw createHttpError("Change history has been updated. Reload and try again.", 409);
}

export function prepareHistoryRestore(
	history: unknown,
	direction: "undo" | "redo",
	expectedRevision: unknown,
) {
	const normalized = normalizeHistory(history);
	assertExpectedRevision(normalized, expectedRevision);
	const sourceKey = direction === "redo" ? "future" : "past";
	const transaction = normalized[sourceKey][0] || null;
	if (!transaction) return { history: normalized, transaction: null };
	if (
		normalized.restoring &&
		(normalized.restoring.transactionId !== String(transaction.id) ||
			normalized.restoring.direction !== direction)
	) {
		throw createHttpError("A different history restoration is pending.", 409);
	}
	return {
		transaction: clone(transaction),
		history: normalized.restoring
			? normalized
			: {
					...normalized,
					restoring: {
						transactionId: String(transaction.id),
						direction,
						active: null,
						completed: [],
					},
				},
	};
}

export function markHistoryRestoreActive(
	history: unknown,
	index: number,
): HistoryDocument {
	const normalized = normalizeHistory(history);
	if (!normalized.restoring) {
		throw createHttpError("No history restoration is pending.", 409);
	}
	return {
		...normalized,
		restoring: {
			...normalized.restoring,
			active: index,
		},
	};
}

export function markHistoryRestoreChange(
	history: unknown,
	index: number,
): HistoryDocument {
	const normalized = normalizeHistory(history);
	if (!normalized.restoring) {
		throw createHttpError("No history restoration is pending.", 409);
	}
	return {
		...normalized,
		restoring: {
			...normalized.restoring,
			active: null,
			completed: [...new Set([...normalized.restoring.completed, index])].sort(
				(left, right) => left - right,
			),
		},
	};
}

export function createHistoryTransition(
	history: unknown,
	direction: "undo" | "redo",
	expectedRevision: unknown,
) {
	const normalized = normalizeHistory(history);
	assertExpectedRevision(normalized, expectedRevision);
	const sourceKey = direction === "redo" ? "future" : "past";
	const targetKey = direction === "redo" ? "past" : "future";
	const transaction = normalized[sourceKey][0] || null;
	if (!transaction) return { history: normalized, transaction: null };
	return {
		transaction: clone(transaction),
		history: {
			...normalized,
			revision: normalized.revision + 1,
			[sourceKey]: normalized[sourceKey].slice(1),
			[targetKey]: [clone(transaction), ...normalized[targetKey]].slice(
				0,
				HISTORY_LIMIT,
			),
			pending: null,
			restoring: null,
		},
	};
}

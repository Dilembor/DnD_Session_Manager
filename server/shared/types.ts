export type EntityId = string | number;

export interface HttpError extends Error {
	status?: number;
	code?: string;
	details?: unknown[];
}

export function createHttpError(
	message: string,
	status: number,
	code?: string,
	details?: unknown[],
): HttpError {
	const error: HttpError = new Error(message);
	error.status = status;
	if (code !== undefined) error.code = code;
	if (details !== undefined) error.details = details;
	return error;
}

export interface NoteRecord extends Record<string, unknown> {
	id?: EntityId;
	title?: string;
	text?: string;
	collapsed?: boolean;
	images?: string[];
	_aiIgnored?: boolean;
}

export interface SceneRecord extends Record<string, unknown> {
	id?: EntityId;
	texts?: {
		summary?: string;
		goal?: string;
		stakes?: string;
		location?: string;
		[key: string]: unknown;
	};
	notes?: NoteRecord[];
	collapsed?: boolean;
	isNotesCollapsed?: boolean;
	imageUrl?: string | null;
	encounterId?: EntityId | null;
}

export interface EncounterRecord extends Record<string, unknown> {
	id: EntityId;
	name?: string;
	monsters?: Record<string, unknown>[];
}

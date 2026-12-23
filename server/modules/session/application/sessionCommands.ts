import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import type {
	SessionRecord,
	SessionRepository,
} from "./ports/sessionRepository.ts";

interface HttpError extends Error {
	status?: number;
}

export interface SessionCommands {
	list(input: { campaignSlug: string }): Promise<SessionRecord[]>;
	create(input: {
		campaignSlug: string;
		payload?: { name?: unknown; data?: unknown };
	}): Promise<SessionRecord & { fileName: string }>;
	get(input: {
		campaignSlug: string;
		fileName: string;
	}): Promise<SessionRecord & { fileName: string }>;
	update(input: {
		campaignSlug: string;
		fileName: string;
		patch?: Partial<SessionRecord>;
	}): Promise<SessionRecord & { fileName: string }>;
	updateNote(input: {
		campaignSlug: string;
		fileName: string;
		noteId: string;
		sceneId?: string;
		expected: unknown;
		updates: unknown;
	}): Promise<SessionRecord & { fileName: string }>;
	remove(input: { campaignSlug: string; fileName: string }): Promise<void>;
	reorder(input: {
		campaignSlug: string;
		orders: Record<string, number>;
	}): Promise<{ ok: true }>;
}

function fail(message: string, status: number): never {
	const error = new Error(message) as HttpError;
	error.status = status;
	throw error;
}

// Derived from the stored content so AI, history and encounter writes also invalidate stale editors.
function withRevision(session: SessionRecord, fileName: string) {
	const { fileName: _file, _revision: _previous, ...content } = session;
	const _revision = createHash("sha256").update(JSON.stringify(content)).digest("hex");
	return { ...content, fileName, _revision };
}

export function createSessionCommands(
	repository: SessionRepository,
	{ now = () => new Date() }: { now?: () => Date } = {},
): SessionCommands {
	async function requireSession(
		campaignSlug: string,
		fileName: string,
	): Promise<SessionRecord> {
		if (!(await repository.exists(campaignSlug, fileName))) {
			fail("Session not found.", 404);
		}
		return repository.read(campaignSlug, fileName);
	}

	return {
		list({ campaignSlug }) {
			return repository.list(campaignSlug);
		},

		async create({ campaignSlug, payload = {} }) {
			const sessions = await repository.list(campaignSlug);
			const maxOrder = sessions.reduce(
				(max, session) => Math.max(max, session.order || 0),
				-1,
			);
			const name =
				repository.sanitizeName(payload.name) ||
				now().toISOString().slice(0, 10);
			const session = repository.createDefault(name);
			session.order = maxOrder + 1;
			if (payload.data && typeof payload.data === "object") {
				session.data = payload.data;
			}
			const fileName = await repository.ensureUniqueFile(
				campaignSlug,
				session.name,
			);
			return withRevision(await repository.write(campaignSlug, fileName, session), fileName);
		},

		async get({ campaignSlug, fileName }) {
			const session = await requireSession(campaignSlug, fileName);
			return withRevision(session, fileName);
		},

		async update({ campaignSlug, fileName, patch = {} }) {
			return repository.transaction(async () => {
				const current = await requireSession(campaignSlug, fileName);
				const { _revision, fileName: _file, ...fields } = patch;
				if (_revision !== undefined && _revision !== withRevision(current, fileName)._revision) {
					fail("The session changed elsewhere. Your local changes have not been saved.", 409);
				}
				const nextName = patch.name
					? repository.sanitizeName(patch.name)
					: current.name;
				if (!nextName) fail("Name cannot be empty.", 400);
				const nextFileName = await repository.ensureUniqueFile(
					campaignSlug,
					nextName,
					fileName,
				);
				const updated: SessionRecord = {
					...current,
					...fields,
					name: nextName,
					id: current.id,
				};
				if (nextFileName !== fileName) {
					await repository.rename(campaignSlug, fileName, nextFileName);
				}
				return withRevision(await repository.write(campaignSlug, nextFileName, updated), nextFileName);
			});
		},

		async updateNote({ campaignSlug, fileName, noteId, sceneId, expected, updates }) {
			if (!updates || typeof updates !== "object" || Array.isArray(updates)) fail("Invalid note.", 400);
			return repository.transaction(async () => {
				const session = await requireSession(campaignSlug, fileName);
				const data = session.data as Record<string, unknown> | undefined;
				const scenes = Array.isArray(data?.scenes) ? data.scenes : [];
				const target = sceneId === undefined ? data : scenes.find((scene) => String(scene?.id) === sceneId);
				const notes: Record<string, unknown>[] = Array.isArray(target?.notes) ? target.notes : [];
				const index = notes.findIndex((note) => String(note?.id) === noteId);
				if (index < 0) fail("Note not found.", 404);
				const note = notes[index];
				if (!isDeepStrictEqual(note, expected)) {
					fail("The session changed elsewhere. Your local changes have not been saved.", 409);
				}
				const nextNotes = notes.slice();
				nextNotes[index] = { ...note, ...updates, id: note.id };
				const nextData = sceneId === undefined
					? { ...data, notes: nextNotes }
					: { ...data, scenes: scenes.map((scene) => scene === target ? { ...scene, notes: nextNotes } : scene) };
				const saved = await repository.write(campaignSlug, fileName, { ...session, data: nextData });
				return withRevision(saved, fileName);
			});
		},

		async remove({ campaignSlug, fileName }) {
			await requireSession(campaignSlug, fileName);
			await repository.remove(campaignSlug, fileName);
		},

		async reorder({ campaignSlug, orders }) {
			if (!orders || typeof orders !== "object" || Array.isArray(orders)) {
				fail("Session orders are required.", 400);
			}
			await repository.transaction(async () => {
				const changes = [];
				for (const [fileName, order] of Object.entries(orders)) {
					const session = await requireSession(campaignSlug, fileName);
					changes.push({ fileName, session: { ...session, order } });
				}
				for (const { fileName, session } of changes) {
					await repository.write(campaignSlug, fileName, session);
				}
			});
			return { ok: true };
		},
	};
}

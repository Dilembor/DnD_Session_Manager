import type { SessionRepository } from "./ports/sessionRepository.ts";

interface HttpError extends Error {
	status?: number;
}

interface EncounterItem extends Record<string, unknown> {
	id?: unknown;
}

interface SessionData extends Record<string, unknown> {
	encounters?: EncounterItem[];
}

export interface UpdateEncounterInput {
	campaignSlug: string;
	fileName: string;
	encounterId: unknown;
	patch?: Record<string, unknown>;
}

export function createUpdateEncounterCommand(repository: SessionRepository) {
	return async function updateEncounter({
		campaignSlug,
		fileName,
		encounterId,
		patch = {},
	}: UpdateEncounterInput) {
		const session = await repository.read(campaignSlug, fileName);
		const sessionData = (session.data ?? {}) as SessionData;
		const encounters = Array.isArray(sessionData.encounters)
			? sessionData.encounters
			: [];
		const index = encounters.findIndex(
			(item) => String(item.id) === String(encounterId),
		);
		if (index < 0) {
			const error = new Error("Encounter not found.") as HttpError;
			error.status = 404;
			throw error;
		}
		const currentEncounter = encounters[index];
		const encounter: EncounterItem = {
			...currentEncounter,
			...patch,
			id: currentEncounter.id,
		};
		const nextEncounters = [...encounters];
		nextEncounters[index] = encounter;
		const nextSession = {
			...session,
			data: { ...sessionData, encounters: nextEncounters },
		};
		const savedSession = await repository.write(
			campaignSlug,
			fileName,
			nextSession,
		);
		return { encounter, session: savedSession };
	};
}

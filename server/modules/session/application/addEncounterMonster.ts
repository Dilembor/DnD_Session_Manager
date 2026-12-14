import type { SessionRepository } from "./ports/sessionRepository.ts";

interface HttpError extends Error {
	status?: number;
}

interface EncounterItem extends Record<string, unknown> {
	id?: unknown;
	monsters?: unknown[];
}

interface SessionData extends Record<string, unknown> {
	encounters?: EncounterItem[];
}

export interface AddEncounterMonsterInput {
	campaignSlug: string;
	fileName: string;
	encounterId: unknown;
	monster: unknown;
}

export function createAddEncounterMonsterCommand(repository: SessionRepository) {
	return async function addEncounterMonster({
		campaignSlug,
		fileName,
		encounterId,
		monster,
	}: AddEncounterMonsterInput) {
		if (!monster || typeof monster !== "object" || Array.isArray(monster)) {
			const error = new Error(
				"Encounter monster must be an object.",
			) as HttpError;
			error.status = 400;
			throw error;
		}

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

		const savedMonster = { ...(monster as Record<string, unknown>) };
		const currentEncounter = encounters[index];
		const encounter: EncounterItem = {
			...currentEncounter,
			monsters: [
				...(Array.isArray(currentEncounter.monsters)
					? currentEncounter.monsters
					: []),
				savedMonster,
			],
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

		return { monster: savedMonster, encounter, session: savedSession };
	};
}

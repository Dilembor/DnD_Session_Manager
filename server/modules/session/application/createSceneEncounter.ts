import { encounterPlayers } from "./encounterPlayers.ts";
import type {
	SessionId,
	SessionRecord,
	SessionRepository,
} from "./ports/sessionRepository.ts";

interface HttpError extends Error {
	status?: number;
}

interface SceneItem extends Record<string, unknown> {
	id?: unknown;
	encounterId?: unknown;
}

interface EncounterItem extends Record<string, unknown> {
	id: SessionId;
	name: string;
	monsters: unknown[];
}

export interface CreateSceneEncounterInput {
	campaignSlug: string;
	fileName: string;
	sceneId: unknown;
	name?: unknown;
}

export function findById<T extends { id?: unknown }>(
	items: T[] | null | undefined,
	id: unknown,
): T | undefined {
	return (items || []).find((item) => String(item.id) === String(id));
}

function readSessionArray<T>(
	session: SessionRecord,
	property: "scenes" | "encounters",
): T[] {
	return Array.isArray(
		(session.data as Record<string, unknown> | undefined)?.[property],
	)
		? ((session.data as Record<string, unknown>)[property] as T[])
		: [];
}

function requireScene(scenes: SceneItem[], sceneId: unknown): SceneItem {
	const scene = findById(scenes, sceneId);
	if (scene) return scene;
	const error = new Error("Scene not found.") as HttpError;
	error.status = 404;
	throw error;
}

function findLinkedEncounter(
	scene: SceneItem,
	encounters: EncounterItem[],
): EncounterItem | undefined {
	if (scene.encounterId === null || scene.encounterId === undefined) {
		return undefined;
	}
	return findById(encounters, scene.encounterId);
}

function createExistingEncounterResult(
	session: SessionRecord,
	fileName: string,
	encounter: EncounterItem,
) {
	return {
		created: false as const,
		encounter,
		session: { ...session, fileName },
	};
}

function normalizeEncounterName(name: unknown): string {
	return String(name || "").trim() || "Encounter";
}

function createEncounter(
	repository: SessionRepository,
	name: unknown,
): EncounterItem {
	return {
		id: repository.createId(),
		name: normalizeEncounterName(name),
		monsters: [],
	};
}

function linkSceneToEncounter(
	scene: SceneItem,
	sceneId: unknown,
	encounterId: SessionId,
): SceneItem {
	return String(scene.id) === String(sceneId)
		? { ...scene, encounterId }
		: scene;
}

function createNextSession(
	session: SessionRecord,
	scenes: SceneItem[],
	encounters: EncounterItem[],
	sceneId: unknown,
	encounter: EncounterItem,
): SessionRecord {
	return {
		...session,
		data: {
			...(session.data as Record<string, unknown> | undefined),
			encounters: [...encounters, encounter],
			scenes: scenes.map((scene) =>
				linkSceneToEncounter(scene, sceneId, encounter.id),
			),
		},
	};
}

export function createSceneEncounterCommand(
	repository: SessionRepository,
	listPlayers?: (slug: string) => Promise<Record<string, unknown>[]>,
) {
	return async function createSceneEncounter({
		campaignSlug,
		fileName,
		sceneId,
		name,
	}: CreateSceneEncounterInput) {
		const session = await repository.read(campaignSlug, fileName);
		const scenes = readSessionArray<SceneItem>(session, "scenes");
		const scene = requireScene(scenes, sceneId);
		const encounters = readSessionArray<EncounterItem>(session, "encounters");
		const existing = findLinkedEncounter(scene, encounters);
		if (existing) {
			return createExistingEncounterResult(session, fileName, existing);
		}
		const encounter = createEncounter(repository, name);
		if (listPlayers) encounter.monsters = encounterPlayers(await listPlayers(campaignSlug));
		const nextSession = createNextSession(
			session,
			scenes,
			encounters,
			sceneId,
			encounter,
		);
		const savedSession = await repository.write(
			campaignSlug,
			fileName,
			nextSession,
		);
		return { created: true as const, encounter, session: savedSession };
	};
}

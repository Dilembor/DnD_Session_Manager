import { useCallback, useEffect, useState } from "react";
import { campaignApi } from "../../../entities/campaign/index.js";
import type { CampaignEntityRecord } from "../../../entities/campaign/index.js";
import {
	buildEntityImageMap,
	normalizeParticipantName,
} from "./participantSynchronization.ts";

interface EncounterParticipantSynchronizationOptions {
	campaignSlug: string;
	onError?: (error: unknown, operation: "load-entities") => void;
}

export interface EncounterParticipantSynchronization {
	getMonsterImageOverride: (monster: { name?: unknown }) => string | null;
	playerCharacters: CampaignEntityRecord[];
}

function loadParticipantEntitySources(campaignSlug: string) {
	return Promise.all([
		campaignApi.getEntities(campaignSlug, "characters"),
		campaignApi.getEntities(campaignSlug, "npc"),
	]);
}

export function useEncounterParticipantSynchronization({
	campaignSlug,
	onError,
}: EncounterParticipantSynchronizationOptions): EncounterParticipantSynchronization {
	const [playerCharacters, setPlayerCharacters] = useState<
		CampaignEntityRecord[]
	>([]);
	const [entityImageMap, setEntityImageMap] = useState<Map<string, string>>(
		new Map(),
	);

	useEffect(() => {
		if (!campaignSlug) return;
		let active = true;
		loadParticipantEntitySources(campaignSlug)
			.then(([characters, npcs]) => {
				if (!active) return;
				const safeCharacters = Array.isArray(characters) ? characters : [];
				const safeNpcs = Array.isArray(npcs) ? npcs : [];
				setPlayerCharacters(safeCharacters);
				setEntityImageMap(
					buildEntityImageMap([...safeCharacters, ...safeNpcs]),
				);
			})
			.catch((error: unknown) => {
				if (active) onError?.(error, "load-entities");
			});
		return () => {
			active = false;
		};
	}, [campaignSlug, onError]);

	const getMonsterImageOverride = useCallback(
		(monster: { name?: unknown }) =>
			entityImageMap.get(normalizeParticipantName(monster?.name)) || null,
		[entityImageMap],
	);

	return { getMonsterImageOverride, playerCharacters };
}

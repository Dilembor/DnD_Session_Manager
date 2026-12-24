import { randomUUID } from "node:crypto";

type Character = Record<string, unknown>;

export function encounterPlayers(characters: Character[]) {
	return characters.map((character) => ({
		...character,
		participantType: "character",
		instanceId: "char-" + randomUUID(),
		originalCharacterId: character.id ?? null,
		originalCharacterSlug: character.slug ?? null,
		name:
			[character.firstName, character.lastName].filter(Boolean).join(" ").trim() ||
			String(character.name || character.title || "").trim() || "Character",
	}));
}

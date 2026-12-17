// A missing reference needs a DM decision. Keep it distinct from errors
// that can be corrected by regenerating the same plan.
export class MissingBestiaryCreature extends Error {
	readonly code = "AI_PLAN_INVALID";
	readonly status = 422;
	readonly creature: string;
	readonly source: string;
	readonly customId: string;

	constructor(name: string, source = "", customId = "") {
		super("Bestiary stat block not found for " + (customId ? "custom monster ID " + customId : name) + ".");
		this.creature = (name || customId).trim().slice(0, 200);
		this.source = source.trim().toUpperCase().slice(0, 32);
		this.customId = customId;
	}
}

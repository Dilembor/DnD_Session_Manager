import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { hydrateEncounterBestiary } = require(
	"../../../../shared/encounterBestiary.mjs",
) as {
	hydrateEncounterBestiary: (
		encounter: Record<string, unknown>,
		index: Map<string, Record<string, unknown>>,
	) => Record<string, unknown>;
};

export async function hydrateEncounterContext<T>(
	data: T,
	getBestiaryIndex?: () => Promise<Map<string, Record<string, unknown>>>,
): Promise<T> {
	const dataRecord = data as { encounters?: Array<{ monsters?: Array<{ bestiaryRef?: unknown }> }> } | null | undefined;
	if (
		!Array.isArray(dataRecord?.encounters) ||
		!dataRecord.encounters.some(
			(encounter) =>
				Array.isArray(encounter?.monsters) &&
				encounter.monsters.some((monster) => monster?.bestiaryRef),
		)
	) {
		return data;
	}
	const index = typeof getBestiaryIndex === "function" ? await getBestiaryIndex() : null;
	if (!index) return data;
	return {
		...dataRecord,
		encounters: dataRecord.encounters.map((encounter) =>
			hydrateEncounterBestiary(encounter, index),
		),
	} as T;
}

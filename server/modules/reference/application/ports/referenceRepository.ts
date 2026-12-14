export type ReferenceRecord = Record<string, unknown>;

export interface ReferenceRepository {
	readSpellAggregate(): Promise<{
		exists: boolean;
		spells: ReferenceRecord[];
	}>;
	readSpellIndex(): Promise<Record<string, string> | null>;
	readSpellFile(fileName: string): Promise<ReferenceRecord[]>;
	readReferenceFile(fileName: string): Promise<unknown | null>;
}

const REQUIRED_METHODS: readonly (keyof ReferenceRepository)[] = Object.freeze([
	"readSpellAggregate",
	"readSpellIndex",
	"readSpellFile",
	"readReferenceFile",
]);

export function createReferenceRepositoryPort(
	implementation: ReferenceRepository = {} as ReferenceRepository,
): Readonly<ReferenceRepository> {
	for (const method of REQUIRED_METHODS) {
		if (typeof implementation[method] !== "function") {
			throw new TypeError(`Reference repository requires ${method}().`);
		}
	}
	return Object.freeze(
		Object.fromEntries(
			REQUIRED_METHODS.map((method) => [
				method,
				(implementation[method] as (...args: unknown[]) => unknown).bind(implementation),
			]),
		),
	) as Readonly<ReferenceRepository>;
}

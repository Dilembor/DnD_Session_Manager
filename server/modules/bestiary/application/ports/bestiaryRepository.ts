export interface MonsterRecord extends Record<string, unknown> {
	name?: string;
	source?: string;
}

export interface FavoriteMonsterRef extends Record<string, unknown> {
	name?: string;
	source?: string;
}

export interface BestiaryRepository {
	transaction<T>(work: () => Promise<T>): Promise<T>;
	getIndex(): Promise<Map<string, MonsterRecord>>;
	readCustomMonsters(): Promise<MonsterRecord[]>;
	writeCustomMonsters(monsters: MonsterRecord[]): Promise<unknown>;
	readFavorites(): Promise<FavoriteMonsterRef[]>;
	writeFavorites(favorites: FavoriteMonsterRef[]): Promise<unknown>;
	readAllMonsters(): Promise<{ exists: boolean; monsters: MonsterRecord[] }>;
	listSourceFiles(): Promise<string[]>;
	readLegendaryGroups(): Promise<Record<string, unknown>[]>;
	readSourceMonsters(source: string): Promise<{
		fileSource: string;
		monsters: MonsterRecord[];
	} | null>;
}

const REQUIRED_METHODS: readonly (keyof BestiaryRepository)[] = Object.freeze([
	"transaction",
	"getIndex",
	"readCustomMonsters",
	"writeCustomMonsters",
	"readFavorites",
	"writeFavorites",
	"readAllMonsters",
	"listSourceFiles",
	"readLegendaryGroups",
	"readSourceMonsters",
]);

export function createBestiaryRepositoryPort(
	implementation: BestiaryRepository = {} as BestiaryRepository,
): Readonly<BestiaryRepository> {
	for (const method of REQUIRED_METHODS) {
		if (typeof implementation[method] !== "function") {
			throw new TypeError(`Bestiary repository requires ${method}().`);
		}
	}
	return Object.freeze(
		Object.fromEntries(
			REQUIRED_METHODS.map((method) => [
				method,
				(implementation[method] as (...args: unknown[]) => unknown).bind(implementation),
			]),
		),
	) as Readonly<BestiaryRepository>;
}

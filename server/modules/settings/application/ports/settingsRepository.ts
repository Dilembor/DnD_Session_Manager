export type SettingsRecord = Record<string, unknown>;

export interface SettingsRepository {
	read(): Promise<SettingsRecord>;
	update(patch: SettingsRecord): Promise<SettingsRecord>;
}

const REQUIRED_METHODS: readonly (keyof SettingsRepository)[] = Object.freeze(["read", "update"]);

export function createSettingsRepositoryPort(
	implementation: SettingsRepository = {} as SettingsRepository,
): Readonly<SettingsRepository> {
	for (const method of REQUIRED_METHODS) {
		if (typeof implementation[method] !== "function") {
			throw new TypeError(`Settings repository requires ${method}().`);
		}
	}
	return Object.freeze(
		Object.fromEntries(
			REQUIRED_METHODS.map((method) => [
				method,
				(implementation[method] as (...args: unknown[]) => unknown).bind(implementation),
			]),
		),
	) as Readonly<SettingsRepository>;
}

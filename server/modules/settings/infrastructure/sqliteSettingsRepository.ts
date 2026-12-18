import {
	createSettingsRepositoryPort,
	type SettingsRecord,
	type SettingsRepository,
} from "../application/ports/settingsRepository.ts";
import type { SqliteStorage } from "../../../storage.ts";

export function createSqliteSettingsRepository(
	storage: SqliteStorage,
): Readonly<SettingsRepository> {
	return createSettingsRepositoryPort({
		read: () => storage.readSettings(),
		update: (patch: SettingsRecord) => storage.updateSettings(patch),
	});
}

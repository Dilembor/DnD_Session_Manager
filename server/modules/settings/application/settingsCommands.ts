import type { SettingsRecord, SettingsRepository } from "./ports/settingsRepository.ts";

export interface SettingsCommands {
	get(): Promise<SettingsRecord>;
	update(input: { patch?: Record<string, unknown> }): Promise<SettingsRecord>;
}

export function createSettingsCommands(repository: SettingsRepository): SettingsCommands {
	return {
		get() {
			return repository.read();
		},
		update({ patch = {} }) {
			const safePatch =
				patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
			return repository.update(safePatch);
		},
	};
}

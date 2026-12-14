const {
	createSettingsRepositoryPort,
} = require("../application/ports/settingsRepository.ts");

function createFileSettingsRepository(storage) {
	return createSettingsRepositoryPort({
		read: () => storage.readSettings(),
		update: (patch) => storage.updateSettings(patch),
	});
}

module.exports = { createFileSettingsRepository };

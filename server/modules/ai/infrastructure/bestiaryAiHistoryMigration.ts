export interface BestiaryAiHistoryMigrationDeps {
	aiResponsesPath: (slug: string) => string;
	campaignAiResponsesPath: (slug: string) => string;
	exists: (targetPath: string) => Promise<boolean>;
	normalizeResponses: (raw: unknown) => Record<string, unknown>[];
	readJson: (targetPath: string) => Promise<unknown>;
	writeJson: (targetPath: string, value: unknown) => Promise<void>;
}

export function createBestiaryAiHistoryMigration({
	aiResponsesPath,
	campaignAiResponsesPath,
	exists,
	normalizeResponses,
	readJson,
	writeJson,
}: BestiaryAiHistoryMigrationDeps) {
	const migrationPromises = new Map<string, Promise<{ responses?: Record<string, unknown>[]; responsesPath: string }>>();

	async function migrateLegacyBestiaryResponses(slug: string) {
		const responsesPath = aiResponsesPath(slug);
		if (slug !== "bestiary" || (await exists(responsesPath))) {
			return { responsesPath };
		}

		const legacyResponsesPath = campaignAiResponsesPath(slug);
		if (!(await exists(legacyResponsesPath))) {
			return { responsesPath };
		}

		let responses: Record<string, unknown>[];
		try {
			responses = normalizeResponses(await readJson(legacyResponsesPath));
		} catch {
			return { responsesPath };
		}

		try {
			await writeJson(responsesPath, responses);
		} catch {
			// Keep the normalized in-memory history available.
		}
		return { responses, responsesPath };
	}

	async function ensureCanonicalAiResponses(slug: string) {
		const migrationKey = String(slug);
		const pendingMigration = migrationPromises.get(migrationKey);
		if (pendingMigration) return pendingMigration;

		const migration = migrateLegacyBestiaryResponses(slug);
		migrationPromises.set(migrationKey, migration);
		try {
			return await migration;
		} finally {
			if (migrationPromises.get(migrationKey) === migration) {
				migrationPromises.delete(migrationKey);
			}
		}
	}

	async function writeCanonicalAiResponses(slug: string, responses: Record<string, unknown>[]) {
		const migrationKey = String(slug);
		const previousOperation = ensureCanonicalAiResponses(slug);
		const responsesPath = aiResponsesPath(slug);
		const writeOperation = (async () => {
			try {
				await previousOperation;
			} catch {
				// Live write remains eligible.
			}
			await writeJson(responsesPath, responses);
			return { responsesPath };
		})();
		const operationBarrier = writeOperation.then(
			() => ({ responsesPath }),
			() => ({ responsesPath }),
		);
		migrationPromises.set(migrationKey, operationBarrier);
		try {
			return await writeOperation;
		} finally {
			if (migrationPromises.get(migrationKey) === operationBarrier) {
				migrationPromises.delete(migrationKey);
			}
		}
	}

	return {
		ensureCanonicalAiResponses,
		writeCanonicalAiResponses,
	};
}

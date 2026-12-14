import type { SqliteStorage } from "../../../storage.ts";

export const LEGACY_ARCHIVE_CHAT_ID = "chat-legacy-archive";
export const LEGACY_ARCHIVE_CHAT_TITLE = "Архів старого асистента";

function asTrimmedText(value: unknown): string {
	return String(value ?? "").trim();
}

function parseTimestampMs(rawDate: unknown, fallback: number): number {
	const parsed = Date.parse(String(rawDate || ""));
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function extractLegacyAssistantError(entry: Record<string, unknown> | null | undefined): string {
	if (!entry || entry.status !== "failed") return "";
	if (typeof entry.error === "string") return entry.error.trim();
	if (entry.error && typeof entry.error === "object") {
		const err = entry.error as Record<string, unknown>;
		return asTrimmedText(err.message || err.error || entry.text);
	}
	return asTrimmedText(entry.text);
}

function isMigratableLegacyEntry(entry: unknown): entry is Record<string, unknown> {
	if (!entry || typeof entry !== "object") return false;
	const rec = entry as Record<string, unknown>;
	if (rec.type === "chat-action") return false;
	if (rec.status === "pending") return false;
	return Boolean(
		asTrimmedText(rec.userInstructions) ||
			asTrimmedText(rec.text) ||
			asTrimmedText(rec.imageUrl) ||
			extractLegacyAssistantError(rec),
	);
}

export interface LegacyChatRepositoryAdapter {
	hasLegacyHistoryMigrated(campaignSlug: string): Promise<boolean>;
	markLegacyHistoryMigrated(
		campaignSlug: string,
		archiveChat?: Record<string, unknown> | null,
	): Promise<unknown>;
}

export function createLegacyAiHistoryChatMigration({
	storage,
	chatRepository,
}: {
	storage: SqliteStorage;
	chatRepository: LegacyChatRepositoryAdapter;
}) {
	const inFlightBySlug = new Map<string, Promise<{ migrated: boolean; importedCount: number }>>();

	async function runMigration(campaignSlug: string) {
		const slug = asTrimmedText(campaignSlug);
		if (!slug) return { migrated: false, importedCount: 0 };

		const alreadyMigrated = await chatRepository.hasLegacyHistoryMigrated(slug);
		if (alreadyMigrated) {
			return { migrated: false, importedCount: 0 };
		}

		const rawEntries = await storage.readAiResponses(slug).catch(() => []);
		const eligible = (Array.isArray(rawEntries) ? rawEntries : [])
			.filter(isMigratableLegacyEntry)
			.slice()
			.sort((left, right) => parseTimestampMs(left.createdAt, 0) - parseTimestampMs(right.createdAt, 0));

		if (eligible.length === 0) {
			return { migrated: false, importedCount: 0 };
		}

		const settings =
			typeof storage.readSettings === "function"
				? await storage.readSettings().catch(() => ({}))
				: {};
		const isUk = String((settings as Record<string, unknown>)?.language ?? "uk")
			.trim()
			.toLowerCase()
			.startsWith("uk");

		const now = Date.now();
		const messages: Record<string, unknown>[] = [];
		let lastModelName = "";

		eligible.forEach((entry, idx) => {
			const createdMs = parseTimestampMs(entry.createdAt, now + idx * 10);
			const entryId = asTrimmedText(entry.id) || String(idx + 1);
			const userText = asTrimmedText(entry.userInstructions);
			const typeLabel = asTrimmedText(entry.type) || "AI";
			const assistantText = asTrimmedText(entry.text);
			const imageUrl = asTrimmedText(entry.imageUrl);
			const errorText = extractLegacyAssistantError(entry);
			if (asTrimmedText(entry.modelName)) {
				lastModelName = asTrimmedText(entry.modelName);
			}

			messages.push({
				id: `legacy-u-${entryId}`,
				role: "user",
				content: userText || (isUk ? `[Запит: ${typeLabel}]` : `[Request: ${typeLabel}]`),
				timestamp: createdMs,
				status: "done",
			});

			messages.push({
				id: `legacy-a-${entryId}`,
				role: "assistant",
				content:
					assistantText ||
					(errorText
						? isUk
							? `Помилка: ${errorText}`
							: `Error: ${errorText}`
						: imageUrl
							? isUk
								? "Згенероване зображення"
								: "Generated image"
							: ""),
				...(imageUrl ? { imageUrl } : {}),
				timestamp: createdMs + 1,
				status: entry.status === "failed" ? "error" : "done",
				...(entry.status === "failed" && errorText ? { errorMessage: errorText } : {}),
			});
		});

		const firstTimestamp = (messages[0]?.timestamp as number) || now;
		const lastTimestamp = (messages[messages.length - 1]?.timestamp as number) || now;
		const archiveChat = {
			id: LEGACY_ARCHIVE_CHAT_ID,
			title: isUk ? LEGACY_ARCHIVE_CHAT_TITLE : "Legacy assistant archive",
			isAutoTitled: true,
			isLegacyArchive: true,
			createdAt: firstTimestamp,
			updatedAt: lastTimestamp,
			model: lastModelName,
			autoApply: false,
			messages,
		};

		await chatRepository.markLegacyHistoryMigrated(slug, archiveChat);
		return { migrated: true, importedCount: eligible.length };
	}

	async function ensureMigrated(campaignSlug: string) {
		const key = asTrimmedText(campaignSlug);
		if (!key) return { migrated: false, importedCount: 0 };
		const existing = inFlightBySlug.get(key);
		if (existing) {
			return existing;
		}
		const promise = runMigration(key).finally(() => {
			if (inFlightBySlug.get(key) === promise) {
				inFlightBySlug.delete(key);
			}
		});
		inFlightBySlug.set(key, promise);
		return promise;
	}

	return { ensureMigrated };
}

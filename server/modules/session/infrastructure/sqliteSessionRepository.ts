import {
	createSessionRepositoryPort,
	type SessionRecord,
	type SessionRepository,
} from "../application/ports/sessionRepository.ts";
import type { SqliteStorage } from "../../../storage.ts";

export function createSqliteSessionRepository(
	storage: SqliteStorage,
): Readonly<SessionRepository> {
	return createSessionRepositoryPort({
		transaction: (work) => storage.getDb().asyncTransaction(work),
		exists: (campaignSlug: string, fileName: string) =>
			storage.sessionExists(campaignSlug, fileName),
		list: (campaignSlug: string) =>
			storage.listSessions(campaignSlug) as unknown as Promise<SessionRecord[]>,
		read: (campaignSlug: string, fileName: string) =>
			storage.readSession(campaignSlug, fileName) as Promise<SessionRecord>,
		write: async (campaignSlug: string, fileName: string, session: SessionRecord) => {
			const saved = await storage.writeSession(campaignSlug, fileName, session);
			return { ...(saved as SessionRecord), fileName };
		},
		remove: (campaignSlug: string, fileName: string) =>
			storage.deleteSession(campaignSlug, fileName),
		rename: (campaignSlug: string, oldFileName: string, newFileName: string) =>
			storage.renameSession(campaignSlug, oldFileName, newFileName),
		createId: () => storage.createId(),
		sanitizeName: (name: unknown) => storage.sanitizeName(name),
		createDefault: (name: string) =>
			storage.makeDefaultSessionData(name) as SessionRecord,
		ensureUniqueFile: (campaignSlug: string, name: string, currentFileName?: string) =>
			storage.ensureUniqueSessionFile(campaignSlug, name, currentFileName),
	});
}

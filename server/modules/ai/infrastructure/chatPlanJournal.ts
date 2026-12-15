import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { initializeSchema } from "../../../db/schema.ts";
import { openSqliteDatabase, type SqliteDatabase } from "../../../db/sqliteClient.ts";
import type { HttpError } from "../../../shared/types.ts";
import type { SqliteStorage } from "../../../storage.ts";

export interface ChatPlanResource {
	id: string;
	label?: string;
	before?: unknown;
	after?: unknown;
	[key: string]: unknown;
}

export interface ChatPlanJournalRecord {
	id: string;
	campaign: string;
	source: "before" | "after";
	destination: "before" | "after";
	resources: ChatPlanResource[];
	recoveryConflicts?: string[];
}

function conflict(message: string): HttpError {
	const error: HttpError = new Error(message);
	error.status = 409;
	error.code = "AI_PLAN_CONFLICT";
	return error;
}

export interface ChatPlanJournalDeps<TResource extends ChatPlanResource = ChatPlanResource> {
	db?: SqliteDatabase;
	root?: string;
	storage?: Pick<SqliteStorage, "DATA_DIR" | "getDb">;
	readResource: (resource: TResource) => Promise<unknown>;
	writeResource: (resource: TResource, value: unknown) => Promise<unknown>;
	isCommitted: (journal: ChatPlanJournalRecord) => Promise<boolean>;
}

export function createChatPlanJournal<TResource extends ChatPlanResource = ChatPlanResource>({
	db: explicitDb,
	root,
	storage,
	readResource,
	writeResource,
	isCommitted,
}: ChatPlanJournalDeps<TResource>) {
	let queued: Promise<unknown> = Promise.resolve();

	function serialize<T>(action: () => Promise<T>): Promise<T> {
		const next = queued.then(action);
		queued = next.catch(() => {});
		return next;
	}

	async function withJournalDb<T>(action: (db: SqliteDatabase) => Promise<T>): Promise<T> {
		if (explicitDb) {
			return action(explicitDb);
		}
		if (
			storage?.getDb &&
			(!root ||
				path.resolve(root) === path.resolve(path.join(storage.DATA_DIR, "_ai-plan-pending")))
		) {
			return action(storage.getDb());
		}
		const dbFile = root ? path.join(root, "plan-journals.sqlite") : ":memory:";
		const localDb = openSqliteDatabase(dbFile);
		try {
			initializeSchema(localDb);
			return await action(localDb);
		} finally {
			localDb.close();
		}
	}

	async function rollback(
		db: SqliteDatabase,
		journal: ChatPlanJournalRecord,
		writtenCount = journal.resources.length,
	): Promise<void> {
		const candidates = journal.resources.slice(0, writtenCount);
		const pending: string[] = [];
		for (const resource of [...candidates].reverse()) {
			const current = await readResource(resource as TResource);
			if (isDeepStrictEqual(current, resource[journal.source])) continue;
			if (!isDeepStrictEqual(current, resource[journal.destination])) {
				pending.push(resource.id);
				continue;
			}
			await writeResource(resource as TResource, resource[journal.source] ?? null);
		}
		if (pending.length) {
			await db.waitForIdle();
			db.run(
				`INSERT OR REPLACE INTO ai_plan_journals (id, campaign, data_json) VALUES (?, ?, ?)`,
				journal.id,
				journal.campaign,
				JSON.stringify({ ...journal, resources: candidates, recoveryConflicts: pending }),
			);
			throw conflict("Campaign changes prevent automatic recovery of the AI plan.");
		}
		await db.waitForIdle();
		db.run(`DELETE FROM ai_plan_journals WHERE id = ?`, journal.id);
	}

	async function recoverOne(
		db: SqliteDatabase,
		id: string,
		writtenCount?: number,
	): Promise<void> {
		const row = db.get<{ data_json: string }>(
			`SELECT data_json FROM ai_plan_journals WHERE id = ?`,
			id,
		);
		if (!row) return;
		const journal = JSON.parse(row.data_json) as ChatPlanJournalRecord;
		if (await isCommitted(journal)) {
			await db.waitForIdle();
			db.run(`DELETE FROM ai_plan_journals WHERE id = ?`, id);
		} else {
			await rollback(db, journal, writtenCount);
		}
	}

	function execute<T = unknown>({
		id,
		campaign,
		destination,
		resources,
		prepare,
		commit,
	}: {
		id: string;
		campaign: string;
		destination: "before" | "after";
		resources: ChatPlanResource[];
		prepare: () => Promise<T | null | undefined>;
		commit: () => Promise<T>;
	}): Promise<T> {
		return serialize(() =>
			withJournalDb(async (db) => {
				await recoverOne(db, String(id));
				const priorResult = await prepare();
				if (priorResult) return priorResult;
				const source: "before" | "after" = destination === "after" ? "before" : "after";
				for (const resource of resources) {
					if (!isDeepStrictEqual(await readResource(resource as TResource), resource[source])) {
						throw conflict(
							`The resource ${resource.label || resource.id} changed after the AI plan was prepared.`,
						);
					}
				}
				const journal: ChatPlanJournalRecord = {
					id: String(id),
					campaign: String(campaign || ""),
					source,
					destination,
					resources,
				};
				await db.waitForIdle();
				db.run(
					`INSERT OR REPLACE INTO ai_plan_journals (id, campaign, data_json) VALUES (?, ?, ?)`,
					journal.id,
					journal.campaign,
					JSON.stringify(journal),
				);
				let attemptedCount = 0;
				try {
					for (const resource of resources) {
						if (!isDeepStrictEqual(await readResource(resource as TResource), resource[source])) {
							throw conflict(
								`The resource ${resource.label || resource.id} changed while applying the AI plan.`,
							);
						}
						attemptedCount += 1;
						await writeResource(resource as TResource, resource[destination] ?? null);
					}
					return await commit();
				} finally {
					await recoverOne(db, journal.id, attemptedCount);
				}
			}),
		);
	}

	function recoverAll(onConflict: (error: HttpError) => void): Promise<void> {
		return serialize(() =>
			withJournalDb(async (db) => {
				const rows = db.all<{ id: string }>(`SELECT id FROM ai_plan_journals`);
				for (const row of rows) {
					try {
						await recoverOne(db, row.id);
					} catch (error) {
						const httpErr = error as HttpError;
						if (httpErr.code !== "AI_PLAN_CONFLICT") throw error;
						onConflict(httpErr);
					}
				}
			}),
		);
	}

	function afterRecovery<T>(id: string, action: () => Promise<T>): Promise<T> {
		return serialize(() =>
			withJournalDb(async (db) => {
				await recoverOne(db, String(id));
				return action();
			}),
		);
	}

	return { execute, recoverAll, afterRecovery };
}

import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";

const activeAsyncTxDbs = new AsyncLocalStorage<Set<SqliteDatabase>>();

export type SqliteRow = Record<string, unknown>;

export interface SqliteRunResult {
	changes: number | bigint;
	lastInsertRowid: number | bigint;
}

function normalizeRow<T extends SqliteRow>(row: unknown): T | undefined {
	if (!row || typeof row !== "object") return undefined;
	return { ...(row as SqliteRow) } as T;
}

function normalizeRows<T extends SqliteRow>(rows: unknown[]): T[] {
	return rows.map((row) => ({ ...(row as SqliteRow) }) as T);
}

export class SqliteDatabase {
	readonly #db: DatabaseSync;
	readonly #dbPath: string;
	#readerDb: DatabaseSync | null = null;
	#closed = false;
	#txDepth = 0;
	#asyncTxActive = false;
	#asyncTxQueue: Promise<unknown> = Promise.resolve();

	constructor(dbPath: string) {
		this.#dbPath = dbPath;
		if (dbPath !== ":memory:") {
			fs.mkdirSync(path.dirname(dbPath), { recursive: true });
		}
		this.#db = new DatabaseSync(dbPath);
		if (dbPath !== ":memory:") {
			this.#db.exec("PRAGMA journal_mode = WAL;");
		}
		this.#db.exec("PRAGMA foreign_keys = ON;");
		this.#db.exec("PRAGMA busy_timeout = 5000;");
		this.#db.exec("PRAGMA synchronous = NORMAL;");
	}

	#getReaderDb(): DatabaseSync {
		if (!this.#readerDb) {
			const reader = new DatabaseSync(this.#dbPath);
			reader.exec("PRAGMA query_only = ON;");
			reader.exec("PRAGMA busy_timeout = 5000;");
			this.#readerDb = reader;
		}
		return this.#readerDb;
	}

	isExternalAsyncTxActive(): boolean {
		return this.#asyncTxActive && !activeAsyncTxDbs.getStore()?.has(this);
	}

	getPath(): string {
		return this.#dbPath;
	}

	isOpen(): boolean {
		return !this.#closed;
	}

	exec(sql: string): void {
		this.#db.exec(sql);
	}

	prepare(sql: string): StatementSync {
		return this.#db.prepare(sql);
	}

	run(sql: string, ...params: SQLInputValue[]): SqliteRunResult {
		if (this.isExternalAsyncTxActive()) {
			throw new Error("Cannot run SQLite write outside the active asyncTransaction.");
		}
		const result = this.#db.prepare(sql).run(...params);
		return {
			changes: result.changes,
			lastInsertRowid: result.lastInsertRowid,
		};
	}

	get<T extends SqliteRow = SqliteRow>(
		sql: string,
		...params: SQLInputValue[]
	): T | undefined {
		const target =
			this.isExternalAsyncTxActive() && this.#dbPath !== ":memory:"
				? this.#getReaderDb()
				: this.#db;
		return normalizeRow<T>(target.prepare(sql).get(...params));
	}

	all<T extends SqliteRow = SqliteRow>(
		sql: string,
		...params: SQLInputValue[]
	): T[] {
		const target =
			this.isExternalAsyncTxActive() && this.#dbPath !== ":memory:"
				? this.#getReaderDb()
				: this.#db;
		return normalizeRows<T>(target.prepare(sql).all(...params));
	}

	async waitForIdle(): Promise<void> {
		if (!this.#asyncTxActive) return;
		if (activeAsyncTxDbs.getStore()?.has(this)) return;
		while (this.#asyncTxActive && !activeAsyncTxDbs.getStore()?.has(this)) {
			await this.#asyncTxQueue;
		}
	}

	transaction<T>(fn: () => T): T {
		if (this.#asyncTxActive && !activeAsyncTxDbs.getStore()?.has(this)) {
			throw new Error(
				"Cannot run synchronous SQLite transaction outside the active asyncTransaction.",
			);
		}
		const depth = this.#txDepth;
		if (depth === 0) {
			this.#db.exec("BEGIN IMMEDIATE;");
			this.#txDepth = depth + 1;
			try {
				const result = fn();
				this.#db.exec("COMMIT;");
				return result;
			} catch (error) {
				try {
					this.#db.exec("ROLLBACK;");
				} catch {
					// Preserve original error if rollback fails.
				}
				throw error;
			} finally {
				this.#txDepth = depth;
			}
		}

		const savepoint = `sp_${depth}`;
		this.#db.exec(`SAVEPOINT ${savepoint};`);
		this.#txDepth = depth + 1;
		try {
			const result = fn();
			this.#db.exec(`RELEASE SAVEPOINT ${savepoint};`);
			return result;
		} catch (error) {
			try {
				this.#db.exec(`ROLLBACK TO SAVEPOINT ${savepoint};`);
				this.#db.exec(`RELEASE SAVEPOINT ${savepoint};`);
			} catch {
				// Preserve original error if savepoint rollback fails.
			}
			throw error;
		} finally {
			this.#txDepth = depth;
		}
	}

	async asyncTransaction<T>(fn: () => Promise<T>): Promise<T> {
		const ownedDbs = activeAsyncTxDbs.getStore();
		if (ownedDbs?.has(this)) {
			const depth = this.#txDepth;
			const savepoint = `sp_${depth}`;
			this.#db.exec(`SAVEPOINT ${savepoint};`);
			this.#txDepth = depth + 1;
			try {
				const result = await fn();
				this.#db.exec(`RELEASE SAVEPOINT ${savepoint};`);
				return result;
			} catch (error) {
				try {
					this.#db.exec(`ROLLBACK TO SAVEPOINT ${savepoint};`);
					this.#db.exec(`RELEASE SAVEPOINT ${savepoint};`);
				} catch {
					// Preserve original error if savepoint rollback fails.
				}
				throw error;
			} finally {
				this.#txDepth = depth;
			}
		}

		const runTopLevel = async (): Promise<T> => {
			const depth = this.#txDepth;
			this.#db.exec("BEGIN IMMEDIATE;");
			this.#txDepth = depth + 1;
			this.#asyncTxActive = true;
			const nextOwned = new Set(ownedDbs || []);
			nextOwned.add(this);
			try {
				const result = await activeAsyncTxDbs.run(nextOwned, fn);
				this.#db.exec("COMMIT;");
				return result;
			} catch (error) {
				try {
					this.#db.exec("ROLLBACK;");
				} catch {
					// Preserve original error if rollback fails.
				}
				throw error;
			} finally {
				this.#asyncTxActive = false;
				this.#txDepth = depth;
			}
		};

		const queued = this.#asyncTxQueue.then(runTopLevel);
		this.#asyncTxQueue = queued.catch(() => {});
		return queued;
	}

	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		if (this.#readerDb) {
			try {
				this.#readerDb.close();
			} catch {
				// ignore reader cleanup failures on close
			}
			this.#readerDb = null;
		}
		this.#db.close();
	}
}

export function openSqliteDatabase(dbPath: string): SqliteDatabase {
	return new SqliteDatabase(dbPath);
}

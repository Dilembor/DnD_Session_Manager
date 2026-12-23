export type SessionId = string | number;

export interface SessionRecord extends Record<string, unknown> {
	id?: SessionId;
	name: string;
	order?: number;
	data?: unknown;
	fileName?: string;
}

export interface SessionRepository {
	transaction<T>(work: () => Promise<T>): Promise<T>;
	exists(campaignSlug: string, fileName: string): Promise<boolean>;
	list(campaignSlug: string): Promise<SessionRecord[]>;
	read(campaignSlug: string, fileName: string): Promise<SessionRecord>;
	write(
		campaignSlug: string,
		fileName: string,
		session: SessionRecord,
	): Promise<SessionRecord & { fileName: string }>;
	remove(campaignSlug: string, fileName: string): Promise<void>;
	rename(
		campaignSlug: string,
		oldFileName: string,
		newFileName: string,
	): Promise<void>;
	createId(): SessionId;
	sanitizeName(name: unknown): string;
	createDefault(name: string): SessionRecord;
	ensureUniqueFile(
		campaignSlug: string,
		name: string,
		currentFileName?: string,
	): Promise<string>;
}

const REQUIRED_METHODS: readonly (keyof SessionRepository)[] = Object.freeze([
	"transaction",
	"exists",
	"list",
	"read",
	"write",
	"remove",
	"rename",
	"createId",
	"sanitizeName",
	"createDefault",
	"ensureUniqueFile",
]);

export function createSessionRepositoryPort(
	implementation: SessionRepository = {} as SessionRepository,
): Readonly<SessionRepository> {
	for (const method of REQUIRED_METHODS) {
		if (typeof implementation[method] !== "function") {
			throw new TypeError(`Session repository requires ${method}().`);
		}
	}
	return Object.freeze(
		Object.fromEntries(
			REQUIRED_METHODS.map((method) => [
				method,
				(implementation[method] as (...args: unknown[]) => unknown).bind(implementation),
			]),
		),
	) as Readonly<SessionRepository>;
}

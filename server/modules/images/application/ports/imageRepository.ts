export interface ImageLocation {
	slug: string;
	category: string;
	subcategory?: string;
}

export interface ImageQuery extends Record<string, unknown> {
	source?: string;
	category?: string;
	subcategory?: string;
	categories?: string[];
	ignoreSourcesList?: string[];
	search?: string;
	recursive?: boolean;
}

export interface ImageRecord extends Record<string, unknown> {
	name?: string;
	path?: string;
	url?: string;
}

export interface ImageRepository {
	ensureUploadDirectory(location: ImageLocation): Promise<string> | string;
	resolveUploadFileName(location: ImageLocation, originalName: string): Promise<string> | string;
	list(slug: string, category: string, subcategory?: string): Promise<ImageRecord[]>;
	stats(query: ImageQuery): Promise<Record<string, unknown>>;
	listBestiaryTokens(
		query: ImageQuery,
	): Promise<{ subcategories: string[]; images: ImageRecord[] }>;
	search(query: ImageQuery): Promise<{ images: ImageRecord[] }>;
	listSubcategories(
		slug: string,
		category: string,
		parent?: string,
		options?: { includeMeta?: boolean },
	): Promise<unknown[]>;
	createSubcategory(location: ImageLocation): Promise<void> | void;
	renameImage(
		slug: string,
		category: string,
		subcategory: string | undefined,
		oldName: string,
		newName: string,
	): Promise<unknown>;
	renameSubcategory(
		slug: string,
		category: string,
		oldName: string,
		newName: string,
	): Promise<unknown>;
	move(items: string[], source: ImageLocation, destination: ImageLocation): Promise<unknown>;
	delete(items: string[], source: ImageLocation, options?: Record<string, unknown>): Promise<unknown>;
}

const REQUIRED_METHODS: readonly (keyof ImageRepository)[] = Object.freeze([
	"ensureUploadDirectory",
	"resolveUploadFileName",
	"list",
	"stats",
	"listBestiaryTokens",
	"search",
	"listSubcategories",
	"createSubcategory",
	"renameImage",
	"renameSubcategory",
	"move",
	"delete",
]);

export function createImageRepositoryPort(
	implementation: ImageRepository = {} as ImageRepository,
): Readonly<ImageRepository> {
	for (const method of REQUIRED_METHODS) {
		if (typeof implementation[method] !== "function") {
			throw new TypeError(`Image repository requires ${method}().`);
		}
	}
	return Object.freeze(
		Object.fromEntries(
			REQUIRED_METHODS.map((method) => [
				method,
				(implementation[method] as (...args: unknown[]) => unknown).bind(implementation),
			]),
		),
	) as Readonly<ImageRepository>;
}

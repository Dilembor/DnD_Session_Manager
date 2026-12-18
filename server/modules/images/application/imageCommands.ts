import type { ImageLocation, ImageRepository } from "./ports/imageRepository.ts";

export interface GalleryQueryInput {
	source?: string;
	category?: string;
	subcategory?: string;
	categories?: string;
	ignoreSources?: string;
}

export function parseList(value: unknown): string[] {
	return String(value || "")
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
}

export function parseGalleryQuery(query: GalleryQueryInput = {}, defaultSource = "") {
	return {
		source: query.source || defaultSource,
		category: query.category || "",
		subcategory: query.subcategory || "",
		categories: parseList(query.categories),
		ignoreSourcesList: parseList(query.ignoreSources),
	};
}

export function createImageCommands(repository: ImageRepository) {
	return {
		list({
			slug,
			category,
			subcategory = "",
		}: {
			slug: string;
			category: string;
			subcategory?: string;
		}) {
			return repository.list(slug, category, subcategory);
		},
		stats({ query }: { query?: GalleryQueryInput }) {
			return repository.stats(parseGalleryQuery(query, "general"));
		},
		listBestiaryTokens({
			query,
		}: {
			query?: { subcategory?: string; search?: string; recursive?: string; ignoreSources?: string };
		}) {
			return repository.listBestiaryTokens({
				subcategory: query?.subcategory || "",
				search: query?.search || "",
				recursive: query?.recursive === "1",
				ignoreSourcesList: parseList(query?.ignoreSources),
			});
		},
		search({ query }: { query?: GalleryQueryInput & { search?: string } }) {
			return repository.search({
				search: query?.search || "",
				...parseGalleryQuery(query),
			});
		},
		listSubcategories({
			slug,
			category,
			query,
		}: {
			slug: string;
			category: string;
			query?: { subcategory?: string; includeMeta?: string };
		}) {
			return repository.listSubcategories(slug, category, query?.subcategory || "", {
				includeMeta: query?.includeMeta === "1",
			});
		},
		async createSubcategory({
			slug,
			category,
			name,
		}: {
			slug: string;
			category: string;
			name: string;
		}) {
			await repository.createSubcategory({ slug, category, subcategory: name });
			return { ok: true };
		},
		renameImage({
			slug,
			category,
			payload,
		}: {
			slug: string;
			category: string;
			payload: { subcategory?: string; oldName: string; newName: string };
		}) {
			return repository.renameImage(
				slug,
				category,
				payload.subcategory,
				payload.oldName,
				payload.newName,
			);
		},
		async renameSubcategory({
			slug,
			category,
			oldName,
			newName,
		}: {
			slug: string;
			category: string;
			oldName: string;
			newName: string;
		}) {
			await repository.renameSubcategory(slug, category, oldName, newName);
			return { ok: true };
		},
		move({ items, src, dest }: { items: string[]; src: ImageLocation; dest: ImageLocation }) {
			return repository.move(items, src, dest);
		},
		async delete({
			items,
			src,
			options = {},
		}: {
			items: string[];
			src: ImageLocation;
			options?: { extractFolderContents?: boolean };
		}) {
			await repository.delete(items, src, options);
			return { ok: true };
		},
	};
}

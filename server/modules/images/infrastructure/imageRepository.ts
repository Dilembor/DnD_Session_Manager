import fs from "node:fs/promises";
import path from "node:path";
import {
	createImageRepositoryPort,
	type ImageLocation,
	type ImageQuery,
	type ImageRecord,
	type ImageRepository,
} from "../application/ports/imageRepository.ts";
import type { SqliteStorage } from "../../../storage.ts";

export function createImageRepository(
	storage: SqliteStorage,
): Readonly<ImageRepository> {
	const imageDirectory = ({ slug, category, subcategory = "" }: ImageLocation) =>
		storage.campaignImagesDir(slug, category, subcategory);

	return createImageRepositoryPort({
		ensureUploadDirectory: async (location: ImageLocation) => {
			const directory = imageDirectory(location);
			await storage.ensureDir(directory);
			return directory;
		},
		resolveUploadFileName: async (location: ImageLocation, originalName: string) => {
			const decodedName = Buffer.from(originalName, "latin1").toString("utf8");
			const extension = path.extname(decodedName);
			const baseName =
				storage.sanitizeName(path.parse(decodedName).name) || "image";
			const directory = imageDirectory(location);
			let candidate = `${baseName}${extension}`;
			let counter = 2;
			while (true) {
				try {
					await fs.access(path.join(directory, candidate));
					candidate = `${baseName}-${counter}${extension}`;
					counter += 1;
				} catch {
					return candidate;
				}
			}
		},
		list: (slug: string, category: string, subcategory?: string) =>
			storage.listImages(slug, category, subcategory) as Promise<ImageRecord[]>,
		stats: (query: ImageQuery) => storage.getImageGalleryStorageStats(query),
		listBestiaryTokens: (query: ImageQuery) =>
			storage.listBestiaryTokenAssets(query) as Promise<{
				subcategories: string[];
				images: ImageRecord[];
			}>,
		search: (query: ImageQuery) =>
			storage.searchImageGalleryAssets(query) as Promise<{ images: ImageRecord[] }>,
		listSubcategories: (
			slug: string,
			category: string,
			parent?: string,
			options?: { includeMeta?: boolean },
		) => storage.listSubcategories(slug, category, parent, options),
		createSubcategory: async (location: ImageLocation) => {
			await storage.ensureDir(imageDirectory(location));
		},
		renameImage: (
			slug: string,
			category: string,
			subcategory: string | undefined,
			oldName: string,
			newName: string,
		) => storage.renameImage(slug, category, subcategory, oldName, newName),
		renameSubcategory: (
			slug: string,
			category: string,
			oldName: string,
			newName: string,
		) => storage.renameSubcategory(slug, category, oldName, newName),
		move: (items: string[], source: ImageLocation, destination: ImageLocation) =>
			storage.moveImages(items, source, destination),
		delete: (
			items: string[],
			source: ImageLocation,
			options?: Record<string, unknown>,
		) => storage.deleteImages(items, source, options as { extractFolderContents?: boolean }),
	});
}

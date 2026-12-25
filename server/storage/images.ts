import fs from "node:fs/promises";
import path from "node:path";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import { reindexCampaignFts } from "../db/searchIndex.ts";
import {
	buildImageUrl,
	encodeUrlPathSegments,
	ensureDir,
	exists as pathExists,
	getDirectorySize,
	getFileSize,
	IMAGE_FILE_RE,
	normalizePathSegments,
	renameWithRetry,
	type StoragePaths,
} from "./paths.ts";
import { normalizeSourceList } from "./settings.ts";

export interface ImageMoveResult {
	oldUrl: string;
	newUrl: string;
}

export interface ImageLocationInput {
	slug: string;
	category: string;
	subcategory?: string;
}

interface ImageRecord extends Record<string, unknown> {
	name: string;
	displayName?: string;
	url: string;
	path: string;
	sizeBytes: number;
	readonly?: boolean;
	source?: string;
	assetSource?: string;
	category?: string;
	subcategory?: string;
	locationLabel?: string;
	globalSearch?: boolean;
}

function replaceSerializedImageUrls<T>(value: T, moveResults: ImageMoveResult[]): T | null {
	let json = JSON.stringify(value);
	let changed = false;
	for (const result of moveResults) {
		if (!json.includes(result.oldUrl)) continue;
		json = json.split(result.oldUrl).join(result.newUrl);
		changed = true;
	}
	return changed ? (JSON.parse(json) as T) : null;
}

function imageUrlFromParts(slug: string, relParts: string[]): string {
	const [category, ...rest] = relParts;
	const fileName = rest.pop() || "";
	const subcategory = rest.join("/");
	return buildImageUrl(slug, category, subcategory, fileName);
}

async function ensureUniqueImagePath(filePath: string): Promise<string> {
	if (!(await pathExists(filePath))) return filePath;
	const parsed = path.parse(filePath);
	let counter = 2;
	while (true) {
		const candidate = path.join(parsed.dir, `${parsed.name}-${counter}${parsed.ext}`);
		if (!(await pathExists(candidate))) return candidate;
		counter += 1;
	}
}

export function createImagesStorage(deps: {
	getDb: () => SqliteDatabase;
	paths: StoragePaths;
}) {
	const { getDb, paths } = deps;

	async function updateAllImageReferences(moveResults: ImageMoveResult[]): Promise<void> {
		if (!moveResults.length) return;
		const db = getDb();
		await db.waitForIdle();
		const touchedCampaigns = new Set<string>();

		db.transaction(() => {
			for (const row of db.all<{ slug: string; data_json: string }>(
				`SELECT slug, data_json FROM campaigns`,
			)) {
				const parsed = JSON.parse(row.data_json) as Record<string, unknown>;
				const updated = replaceSerializedImageUrls(parsed, moveResults);
				if (updated) {
					db.run(
						`UPDATE campaigns SET data_json = ? WHERE slug = ?`,
						JSON.stringify(updated),
						row.slug,
					);
					touchedCampaigns.add(row.slug);
				}
			}

			for (const row of db.all<{
				campaign_slug: string;
				type: string;
				slug: string;
				data_json: string;
			}>(`SELECT campaign_slug, type, slug, data_json FROM campaign_entities`)) {
				const parsed = JSON.parse(row.data_json) as Record<string, unknown>;
				const updated = replaceSerializedImageUrls(parsed, moveResults);
				if (updated) {
					db.run(
						`UPDATE campaign_entities SET data_json = ? WHERE campaign_slug = ? AND type = ? AND slug = ?`,
						JSON.stringify(updated),
						row.campaign_slug,
						row.type,
						row.slug,
					);
					touchedCampaigns.add(row.campaign_slug);
				}
			}

			for (const row of db.all<{
				campaign_slug: string;
				file_name: string;
				data_json: string;
			}>(`SELECT campaign_slug, file_name, data_json FROM sessions`)) {
				const parsed = JSON.parse(row.data_json) as Record<string, unknown>;
				const updated = replaceSerializedImageUrls(parsed, moveResults);
				if (updated) {
					db.run(
						`UPDATE sessions SET data_json = ? WHERE campaign_slug = ? AND file_name = ?`,
						JSON.stringify(updated),
						row.campaign_slug,
						row.file_name,
					);
					touchedCampaigns.add(row.campaign_slug);
				}
			}

			for (const row of db.all<{ scope: string; id: string; data_json: string }>(
				`SELECT scope, id, data_json FROM ai_responses`,
			)) {
				const parsed = JSON.parse(row.data_json) as Record<string, unknown>;
				const updated = replaceSerializedImageUrls(parsed, moveResults);
				if (updated) {
					db.run(
						`UPDATE ai_responses SET data_json = ? WHERE scope = ? AND id = ?`,
						JSON.stringify(updated),
						row.scope,
						row.id,
					);
				}
			}

			for (const row of db.all<{ scope: string; id: string; data_json: string }>(
				`SELECT scope, id, data_json FROM ai_chats`,
			)) {
				const parsed = JSON.parse(row.data_json) as Record<string, unknown>;
				const updated = replaceSerializedImageUrls(parsed, moveResults);
				if (updated) {
					db.run(
						`UPDATE ai_chats SET data_json = ? WHERE scope = ? AND id = ?`,
						JSON.stringify(updated),
						row.scope,
						row.id,
					);
				}
			}

			for (const row of db.all<{ id: string; data_json: string }>(
				`SELECT id, data_json FROM custom_monsters`,
			)) {
				const parsed = JSON.parse(row.data_json) as Record<string, unknown>;
				const updated = replaceSerializedImageUrls(parsed, moveResults);
				if (updated) {
					db.run(
						`UPDATE custom_monsters SET data_json = ? WHERE id = ?`,
						JSON.stringify(updated),
						row.id,
					);
				}
			}

			for (const row of db.all<{ id: string; data_json: string }>(
				`SELECT id, data_json FROM encounter_templates`,
			)) {
				const parsed = JSON.parse(row.data_json) as Record<string, unknown>;
				const updated = replaceSerializedImageUrls(parsed, moveResults);
				if (updated) {
					db.run(
						`UPDATE encounter_templates SET data_json = ? WHERE id = ?`,
						JSON.stringify(updated),
						row.id,
					);
				}
			}

			for (const campaignSlug of touchedCampaigns) {
				reindexCampaignFts(db, campaignSlug);
			}
		});
	}

	async function moveCampaignImagesToGeneral(slug: string): Promise<ImageMoveResult[]> {
		const sourceSlug = path.basename(String(slug || ""));
		if (!sourceSlug || sourceSlug === "general") return [];

		const sourceRoot = path.join(paths.IMAGES_DIR, sourceSlug);
		if (!(await pathExists(sourceRoot))) return [];

		const resolvedSourceRoot = path.resolve(sourceRoot);
		const results: ImageMoveResult[] = [];

		async function walk(dir: string): Promise<void> {
			const entries = await fs.readdir(dir, { withFileTypes: true });
			for (const entry of entries) {
				const oldPath = path.join(dir, entry.name);
				if (entry.isDirectory()) {
					await walk(oldPath);
					continue;
				}
				if (!entry.isFile()) continue;

				const relPath = path.relative(sourceRoot, oldPath);
				if (!relPath || relPath.startsWith("..")) continue;

				const relParts = relPath.split(path.sep);
				if (relParts.length < 2) continue;
				const destDir = path.join(paths.IMAGES_DIR, "general", ...relParts.slice(0, -1));
				await ensureDir(destDir);

				const newPath = await ensureUniqueImagePath(path.join(destDir, relParts.at(-1)!));
				await renameWithRetry(oldPath, newPath);

				const oldParts = path
					.relative(resolvedSourceRoot, oldPath)
					.split(path.sep)
					.filter(Boolean);
				const newParts = path
					.relative(path.join(paths.IMAGES_DIR, "general"), newPath)
					.split(path.sep)
					.filter(Boolean);

				results.push({
					oldUrl: imageUrlFromParts(sourceSlug, oldParts),
					newUrl: imageUrlFromParts("general", newParts),
				});
			}
		}

		await walk(sourceRoot);
		await fs.rm(sourceRoot, { recursive: true, force: true });
		await updateAllImageReferences(results);
		return results;
	}

	async function listImages(
		slug: string,
		category: string,
		subcategory = "",
	): Promise<ImageRecord[]> {
		const sub = subcategory || "";
		const dir = paths.campaignImagesDir(slug, category, sub);
		if (!(await pathExists(dir))) return [];
		const entries = await fs.readdir(dir, { withFileTypes: true });
		const files = entries
			.filter((e) => e.isFile() && IMAGE_FILE_RE.test(e.name))
			.map(async (e) => ({
				name: e.name,
				url: buildImageUrl(slug, category, sub, e.name),
				path: path.join(category, sub, e.name),
				sizeBytes: await getFileSize(path.join(dir, e.name)),
			}));
		return Promise.all(files);
	}

	async function listBestiaryTokenAssets({
		subcategory = "",
		search = "",
		recursive = false,
		ignoreSourcesList = [],
	}: {
		subcategory?: string;
		search?: string;
		recursive?: boolean;
		ignoreSourcesList?: unknown;
	} = {}): Promise<{ subcategories: string[]; images: ImageRecord[] }> {
		const subParts = normalizePathSegments(subcategory);
		const query = String(search || "").trim().toLowerCase();
		const ignoredSources = new Set(normalizeSourceList(ignoreSourcesList));
		const baseDir = path.join(paths.BESTIARY_TOKENS_DIR, ...subParts);

		const isIgnored = (relativeParts: string[]): boolean => {
			const rootSource = String(relativeParts[0] || "").trim().toUpperCase();
			return Boolean(rootSource && ignoredSources.has(rootSource));
		};

		if (subParts.length > 0 && isIgnored(subParts)) {
			return { subcategories: [], images: [] };
		}
		if (!(await pathExists(baseDir))) {
			return { subcategories: [], images: [] };
		}

		const projectToken = async (
			filePath: string,
			relativeParts: string[],
		): Promise<ImageRecord> => {
			const fileName = relativeParts[relativeParts.length - 1];
			const folderParts = relativeParts.slice(0, -1);
			return {
				name: fileName,
				displayName:
					query && folderParts.length > 0
						? `${path.parse(fileName).name} (${folderParts.join("/")})`
						: fileName,
				url: `/api/bestiary/tokens/${encodeUrlPathSegments(...relativeParts)}`,
				path: path.join("bestiary", "tokens", ...relativeParts),
				sizeBytes: await getFileSize(filePath),
				readonly: true,
				source: "bestiary",
			};
		};

		if (query || recursive) {
			const images: ImageRecord[] = [];
			const walk = async (directory: string, relativeParts: string[]): Promise<void> => {
				const entries = await fs.readdir(directory, { withFileTypes: true });
				for (const entry of entries) {
					const nextParts = [...relativeParts, entry.name];
					if (isIgnored(nextParts)) continue;
					const nextPath = path.join(directory, entry.name);
					if (entry.isDirectory()) {
						await walk(nextPath, nextParts);
					} else if (
						entry.isFile() &&
						IMAGE_FILE_RE.test(entry.name) &&
						(!query || nextParts.join("/").toLowerCase().includes(query))
					) {
						images.push(await projectToken(nextPath, nextParts));
					}
				}
			};
			await walk(baseDir, subParts);
			images.sort((left, right) =>
				String(left.displayName || "").localeCompare(String(right.displayName || "")),
			);
			return { subcategories: [], images };
		}

		const entries = await fs.readdir(baseDir, { withFileTypes: true });
		const subcategories: string[] = [];
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			if (isIgnored([...subParts, entry.name])) continue;
			subcategories.push(entry.name);
		}
		subcategories.sort((a, b) => a.localeCompare(b));

		const images = await Promise.all(
			entries
				.filter((entry) => entry.isFile() && IMAGE_FILE_RE.test(entry.name))
				.map((entry) =>
					projectToken(path.join(baseDir, entry.name), [...subParts, entry.name]),
				),
		);
		images.sort((a, b) => a.name.localeCompare(b.name));
		return { subcategories, images };
	}

	async function searchImageGalleryAssets({
		search = "",
		source = "",
		category = "",
		subcategory = "",
		categories = [],
		ignoreSourcesList = [],
	}: {
		search?: string;
		source?: string;
		category?: string;
		subcategory?: string;
		categories?: string[];
		ignoreSourcesList?: unknown;
	} = {}): Promise<{ images: ImageRecord[] }> {
		const query = String(search || "").trim().toLowerCase();
		const sourceFilter = String(source || "").trim();
		const selectedCategory = String(category || "").trim();
		const selectedSubParts = normalizePathSegments(subcategory);
		const selectedSubcategory = selectedSubParts.join("/");
		const categoryFilter = new Set(
			(Array.isArray(categories) ? categories : [])
				.map((item) => String(item || "").trim())
				.filter(Boolean),
		);
		const images: ImageRecord[] = [];

		const isCatIncluded = (cat: string): boolean => {
			if (selectedCategory && cat !== selectedCategory) return false;
			return categoryFilter.size === 0 || categoryFilter.has(cat);
		};

		if (await pathExists(paths.IMAGES_DIR)) {
			const sourceEntries = await fs.readdir(paths.IMAGES_DIR, { withFileTypes: true });
			for (const sourceEntry of sourceEntries) {
				if (!sourceEntry.isDirectory()) continue;
				if (sourceFilter && sourceEntry.name !== sourceFilter) continue;
				const srcName = sourceEntry.name;
				const srcDir = path.join(paths.IMAGES_DIR, srcName);
				const catEntries = await fs.readdir(srcDir, { withFileTypes: true });
				for (const catEntry of catEntries) {
					if (!catEntry.isDirectory() || !isCatIncluded(catEntry.name)) continue;
					const catDir = path.join(srcDir, catEntry.name, ...selectedSubParts);
					if (!(await pathExists(catDir))) continue;
					const walkUser = async (dir: string, nested: string[]): Promise<void> => {
						const entries = await fs.readdir(dir, { withFileTypes: true });
						for (const entry of entries) {
							const nextPath = path.join(dir, entry.name);
							if (entry.isDirectory()) {
								await walkUser(nextPath, [...nested, entry.name]);
								continue;
							}
							if (!entry.isFile() || !IMAGE_FILE_RE.test(entry.name)) continue;
							const fullSub = [...selectedSubParts, ...nested].join("/");
							const searchText = [entry.name, srcName, catEntry.name, fullSub]
								.filter(Boolean)
								.join("/")
								.toLowerCase();
							if (query && !searchText.includes(query)) continue;
							const urlSub = fullSub ? `/${encodeUrlPathSegments(fullSub)}` : "";
							images.push({
								name: entry.name,
								displayName: path.parse(entry.name).name,
								url: `/api/images/${encodeURIComponent(srcName)}/${encodeURIComponent(catEntry.name)}${urlSub}/${encodeURIComponent(entry.name)}`,
								path: path.join(catEntry.name, fullSub, entry.name),
								sizeBytes: await getFileSize(nextPath),
								source: srcName,
								category: catEntry.name,
								subcategory: fullSub,
								locationLabel: [srcName, catEntry.name, fullSub].filter(Boolean).join(" / "),
								readonly: false,
								globalSearch: true,
							});
						}
					};
					await walkUser(catDir, []);
				}
			}
		}

		if ((!sourceFilter || sourceFilter === "general") && isCatIncluded("tokens")) {
			const officialAssets = await listBestiaryTokenAssets({
				subcategory: selectedCategory === "tokens" ? selectedSubcategory : "",
				search: query,
				ignoreSourcesList,
			});
			for (const image of officialAssets.images) {
				const relativeParts = String(image.path || "")
					.split(/[\\/]+/)
					.filter(Boolean)
					.slice(2);
				const sub = relativeParts.slice(0, -1).join("/");
				images.push({
					...image,
					assetSource: image.source,
					source: "general",
					category: "tokens",
					subcategory: sub,
					locationLabel: ["general", "tokens", sub].filter(Boolean).join(" / "),
					globalSearch: true,
				});
			}
		}

		images.sort((left, right) =>
			String(left.displayName || left.name).localeCompare(
				String(right.displayName || right.name),
			),
		);
		return { images };
	}

	async function getImageGalleryStorageStats({
		source = "general",
		category = "",
		subcategory = "",
		categories = [],
	}: {
		source?: string;
		category?: string;
		subcategory?: string;
		categories?: unknown;
	} = {}): Promise<Record<string, unknown>> {
		const sourceSlug = path.basename(String(source || "general"));
		const sourceDir = path.join(paths.IMAGES_DIR, sourceSlug);
		const selectedCategory = String(category || "");
		const selectedSubcategory = String(subcategory || "");
		const categoryIds = Array.isArray(categories)
			? categories.map((item) => String(item || "")).filter(Boolean)
			: [];

		const listDirNames = async (dir: string): Promise<string[]> => {
			if (!(await pathExists(dir))) return [];
			const entries = await fs.readdir(dir, { withFileTypes: true });
			return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
		};
		const measureNamed = async (dir: string, names: string[]): Promise<Record<string, number>> => {
			const sizes: Record<string, number> = {};
			for (const name of names) {
				sizes[name] = await getDirectorySize(path.join(dir, name));
			}
			return sizes;
		};

		const sourceNames = await listDirNames(paths.IMAGES_DIR);
		const sourceSizes = await measureNamed(paths.IMAGES_DIR, sourceNames);
		const categoryNames = categoryIds.length > 0 ? categoryIds : await listDirNames(sourceDir);
		const categorySizes = await measureNamed(sourceDir, categoryNames);

		return {
			totalBytes: await getDirectorySize(paths.IMAGES_DIR),
			sourceBytes: await getDirectorySize(sourceDir),
			categoryBytes: selectedCategory
				? await getDirectorySize(path.join(sourceDir, selectedCategory))
				: 0,
			subcategoryBytes: selectedCategory
				? await getDirectorySize(path.join(sourceDir, selectedCategory, selectedSubcategory))
				: 0,
			sourceSizes,
			categorySizes,
		};
	}

	async function listSubcategories(
		slug: string,
		category: string,
		subcategory = "",
		options: { includeMeta?: boolean } = {},
	): Promise<unknown[]> {
		const dir = paths.campaignImagesDir(slug, category, subcategory);
		if (!(await pathExists(dir))) return [];
		const entries = await fs.readdir(dir, { withFileTypes: true });
		const subcategories = entries
			.filter((e) => e.isDirectory())
			.map((e) => e.name)
			.sort((a, b) => a.localeCompare(b));
		if (!options.includeMeta) return subcategories;

		return Promise.all(
			subcategories.map(async (name) => {
				const subDir = path.join(dir, name);
				const subEntries = await fs.readdir(subDir, { withFileTypes: true });
				return {
					name,
					hasFiles: subEntries.some(
						(entry) => entry.isFile() && IMAGE_FILE_RE.test(entry.name),
					),
				};
			}),
		);
	}

	async function collectNestedDirectoryFiles(
		dir: string,
		subcategory = "",
		files: string[] = [],
	): Promise<string[]> {
		const entries = await fs.readdir(dir, { withFileTypes: true });
		for (const entry of entries) {
			const relativePath = path.join(subcategory, entry.name);
			if (entry.isFile()) files.push(relativePath);
			else if (entry.isDirectory()) {
				await collectNestedDirectoryFiles(path.join(dir, entry.name), relativePath, files);
			}
		}
		return files;
	}

	async function moveImages(
		items: string[],
		src: ImageLocationInput,
		dest: ImageLocationInput,
	): Promise<ImageMoveResult[]> {
		const sourceSlug = decodeURIComponent(src.slug);
		const destinationSlug = decodeURIComponent(dest.slug);
		const sourceSubcategory = src.subcategory || "";
		const destinationSubcategory = dest.subcategory || "";
		const sourceDir = paths.campaignImagesDir(sourceSlug, src.category, sourceSubcategory);
		const destinationDir = paths.campaignImagesDir(
			destinationSlug,
			dest.category,
			destinationSubcategory,
		);
		if (sourceDir === destinationDir) return [];
		await ensureDir(destinationDir);

		const makeSub = (base: string, name: string, rel: string, isDir: boolean): string => {
			if (!isDir) return base;
			return base ? path.join(base, name, rel) : path.join(name, rel);
		};
		const makeUrl = (
			slug: string,
			category: string,
			subcategory: string,
			fileName: string,
			isDir: boolean,
		): string => buildImageUrl(slug, category, subcategory, isDir ? undefined : fileName);

		const results: ImageMoveResult[] = [];
		for (const name of items) {
			const oldPath = path.join(sourceDir, name);
			if (!(await pathExists(oldPath))) continue;
			const newPath = path.join(destinationDir, name);
			const isDir = (await fs.stat(oldPath)).isDirectory();
			const filesToTrack = isDir ? await collectNestedDirectoryFiles(oldPath) : [""];
			await renameWithRetry(oldPath, newPath);
			for (const rel of filesToTrack) {
				const fileName = isDir ? rel : name;
				results.push({
					oldUrl: makeUrl(
						sourceSlug,
						src.category,
						makeSub(sourceSubcategory, name, rel, isDir),
						fileName,
						isDir,
					),
					newUrl: makeUrl(
						destinationSlug,
						dest.category,
						makeSub(destinationSubcategory, name, rel, isDir),
						fileName,
						isDir,
					),
				});
			}
		}
		await updateAllImageReferences(results);
		return results;
	}

	async function renameImage(
		slug: string,
		category: string,
		subcategory: string | undefined,
		oldName: string,
		newName: string,
	): Promise<ImageMoveResult> {
		const dir = paths.campaignImagesDir(slug, category, subcategory);
		const oldPath = path.join(dir, oldName);
		const newPath = path.join(dir, newName);
		if (!(await pathExists(oldPath))) throw new Error("File was not found.");
		if (oldPath !== newPath && (await pathExists(newPath))) {
			throw new Error("File already exists.");
		}
		await renameWithRetry(oldPath, newPath);
		const normalizedSub = subcategory || "";
		const result: ImageMoveResult = {
			oldUrl: buildImageUrl(slug, category, normalizedSub, oldName),
			newUrl: buildImageUrl(slug, category, normalizedSub, newName),
		};
		await updateAllImageReferences([result]);
		return result;
	}

	async function deleteImages(
		items: string[],
		src: ImageLocationInput,
		options: { extractFolderContents?: boolean } = {},
	): Promise<void> {
		const slug = decodeURIComponent(src.slug);
		const subcategory = src.subcategory || "";
		const dir = paths.campaignImagesDir(slug, src.category, subcategory);
		const extract = Boolean(options.extractFolderContents);

		for (const name of items) {
			const target = path.join(dir, name);
			if (!(await pathExists(target))) continue;
			const stats = await fs.stat(target);
			if (extract && stats.isDirectory()) {
				const nestedItems = await fs.readdir(target);
				if (nestedItems.length > 0) {
					const nestedSub = subcategory ? path.join(subcategory, name) : name;
					await moveImages(
						nestedItems,
						{ slug, category: src.category, subcategory: nestedSub },
						{ slug, category: src.category, subcategory },
					);
				}
			}
			await fs.rm(target, { recursive: true, force: true });
		}
	}

	async function renameSubcategory(
		slug: string,
		category: string,
		oldName: string,
		newName: string,
	): Promise<void> {
		const root = path.join(paths.IMAGES_DIR, path.basename(slug), category);
		const oldPath = path.join(root, oldName);
		const newPath = path.join(root, newName);
		if (!(await pathExists(oldPath))) {
			throw new Error("Subcategory was not found.");
		}
		if (oldPath !== newPath && (await pathExists(newPath))) {
			throw new Error("Subcategory already exists.");
		}
		await fs.rename(oldPath, newPath);
	}

	return {
		updateAllImageReferences,
		moveCampaignImagesToGeneral,
		listImages,
		listBestiaryTokenAssets,
		searchImageGalleryAssets,
		getImageGalleryStorageStats,
		listSubcategories,
		moveImages,
		renameSubcategory,
		renameImage,
		deleteImages,
	};
}

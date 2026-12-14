import path from "node:path";

export interface ArchiveImageEntry {
	relativePath?: string;
	base64?: string;
}

export interface CampaignArchiveImageRestorerDeps {
	imagesDir: string;
	ensureDir: (dirPath: string) => Promise<void>;
	writeFile: (targetPath: string, data: Buffer) => Promise<void>;
}

function hasArchiveImageFiles(files: unknown): files is ArchiveImageEntry[] {
	if (!Array.isArray(files)) return false;
	return files.length !== 0;
}

function getCampaignArchiveImageRoot(imagesDir: string, slug: string): string {
	return path.join(imagesDir, path.basename(String(slug || "")));
}

function normalizeArchiveImageRelativePath(file: ArchiveImageEntry): string {
	return String(file?.relativePath || "")
		.replace(/\\/g, "/")
		.replace(/^\/+/, "");
}

function hasArchiveImagePayload(file: ArchiveImageEntry, relativePath: string): boolean {
	if (!relativePath) return false;
	return Boolean(file?.base64);
}

function isArchiveImageTargetWithinRoot(targetPath: string, resolvedRoot: string): boolean {
	if (targetPath === resolvedRoot) return true;
	return targetPath.startsWith(`${resolvedRoot}${path.sep}`);
}

async function restoreArchiveImageFile({
	file,
	root,
	resolvedRoot,
	ensureDir,
	writeFile,
}: {
	file: ArchiveImageEntry;
	root: string;
	resolvedRoot: string;
	ensureDir: (dirPath: string) => Promise<void>;
	writeFile: (targetPath: string, data: Buffer) => Promise<void>;
}): Promise<void> {
	const relativePath = normalizeArchiveImageRelativePath(file);
	if (!hasArchiveImagePayload(file, relativePath)) return;

	const targetPath = path.resolve(root, relativePath);
	if (!isArchiveImageTargetWithinRoot(targetPath, resolvedRoot)) return;

	await ensureDir(path.dirname(targetPath));
	await writeFile(targetPath, Buffer.from(file.base64 as unknown as string, "base64"));
}

export function createCampaignArchiveImageRestorer({
	imagesDir,
	ensureDir,
	writeFile,
}: CampaignArchiveImageRestorerDeps) {
	return async function restoreCampaignImagesFromArchive(
		slug: string,
		files: ArchiveImageEntry[] = [],
	): Promise<void> {
		if (!hasArchiveImageFiles(files)) return;

		const root = getCampaignArchiveImageRoot(imagesDir, slug);
		const resolvedRoot = path.resolve(root);
		for (const file of files) {
			await restoreArchiveImageFile({
				file,
				root,
				resolvedRoot,
				ensureDir,
				writeFile,
			});
		}
	};
}

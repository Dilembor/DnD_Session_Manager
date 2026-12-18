import fs from "node:fs/promises";
import path from "node:path";
import storage from "../../../storage.ts";

const MAX_AI_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_AI_IMAGES = 4;
const MAX_AI_FILE_BYTES = 10 * 1024 * 1024;
const MAX_AI_FILES = 4;
const AI_IMAGE_MIME_TYPES: Record<string, string> = Object.freeze({
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".png": "image/png",
	".webp": "image/webp",
	".gif": "image/gif",
});
const AI_ALLOWED_IMAGE_MIME_TYPES = new Set(Object.values(AI_IMAGE_MIME_TYPES));
const AI_FILE_MIME_TYPES: Record<string, string> = Object.freeze({
	".csv": "text/csv",
	".css": "text/css",
	".htm": "text/html",
	".html": "text/html",
	".js": "text/javascript",
	".json": "application/json",
	".md": "text/markdown",
	".markdown": "text/markdown",
	".pdf": "application/pdf",
	".scss": "text/css",
	".txt": "text/plain",
	".xml": "application/xml",
	".yaml": "application/x-yaml",
	".yml": "application/x-yaml",
});
const AI_TEXT_FILE_MIME_TYPES = new Set([
	"application/json",
	"application/x-yaml",
	"application/xml",
	"text/css",
	"text/csv",
	"text/html",
	"text/javascript",
	"text/markdown",
	"text/plain",
	"text/xml",
]);
const AI_ALLOWED_FILE_MIME_TYPES = new Set([
	...Object.values(AI_FILE_MIME_TYPES),
	"text/xml",
]);

const UNSAFE_IMAGE_PATH_PARTS = new Set(["", ".", ".."]);
const LOCAL_IMAGE_ROUTE_PREFIX = Object.freeze(["api", "images"]);

export interface AttachedItemInput {
	name?: unknown;
	mimeType?: unknown;
	data?: unknown;
	url?: unknown;
}

export interface InlineDataPart {
	inlineData: {
		data: string;
		mimeType: string;
	};
}

export type AttachmentPart = { text: string } | InlineDataPart;

interface LocalImageLocation {
	slug: string;
	category: string;
	relativeParts: string[];
}

function getCappedAttachmentList<T>(value: unknown, limit: number): T[] {
	return Array.isArray(value) ? (value.slice(0, limit) as T[]) : [];
}

function appendCollectedImageUrl(
	output: string[],
	item: AttachedItemInput | null | undefined,
): void {
	if (item?.url) output.push(String(item.url).trim());
}

function hasCollectedMaximumImages(output: string[]): boolean {
	return output.length >= MAX_AI_IMAGES;
}

export function collectImageUrls(value: unknown, output: string[] = []): string[] {
	if (!Array.isArray(value)) return output;
	for (const item of value) {
		appendCollectedImageUrl(output, item as AttachedItemInput | null | undefined);
		if (hasCollectedMaximumImages(output)) break;
	}
	return output;
}

function toAttachmentString(value: unknown): string {
	return String(value || "");
}

function hasImagePathSeparator(part: string): boolean {
	return ["/", "\\"].some((separator) => part.includes(separator));
}

function isSafeImagePathPart(value: unknown): boolean {
	const part = toAttachmentString(value);
	if (UNSAFE_IMAGE_PATH_PARTS.has(part)) return false;
	return !hasImagePathSeparator(part);
}

function getLocalImageUrlPathname(imageUrl: unknown): string {
	try {
		return new URL(toAttachmentString(imageUrl), "http://local").pathname;
	} catch {
		return toAttachmentString(imageUrl);
	}
}

function decodeLocalImagePathParts(pathname: string): string[] {
	return pathname
		.split("/")
		.filter(Boolean)
		.map((part) => decodeURIComponent(part));
}

function hasLocalImageRoutePrefix(parts: string[]): boolean {
	return (
		parts[0] === LOCAL_IMAGE_ROUTE_PREFIX[0] &&
		parts[1] === LOCAL_IMAGE_ROUTE_PREFIX[1]
	);
}

function hasCompleteLocalImageRoute(parts: string[]): boolean {
	return parts.length >= 5 && hasLocalImageRoutePrefix(parts);
}

function projectLocalImageRoute(parts: string[]): LocalImageLocation {
	const [, , slug, category, ...relativeParts] = parts;
	return { slug, category, relativeParts };
}

function hasCompleteLocalImageLocation(location: LocalImageLocation): boolean {
	return Boolean(
		location.slug &&
			location.category &&
			location.relativeParts.length > 0,
	);
}

function hasSafeLocalImageLocation(location: LocalImageLocation): boolean {
	return [
		location.slug,
		location.category,
		...location.relativeParts,
	].every(isSafeImagePathPart);
}

function getValidLocalImageLocation(
	parts: string[],
): LocalImageLocation | null {
	if (!hasCompleteLocalImageRoute(parts)) return null;
	const location = projectLocalImageRoute(parts);
	if (!hasCompleteLocalImageLocation(location)) return null;
	if (!hasSafeLocalImageLocation(location)) return null;
	return location;
}

function resolveLocalImageFilePath(location: LocalImageLocation): string {
	return path.resolve(
		storage.IMAGES_DIR,
		location.slug,
		location.category,
		...location.relativeParts,
	);
}

function isWithinLocalImageRoot(filePath: string): boolean {
	const rootPath = path.resolve(storage.IMAGES_DIR);
	return (
		filePath === rootPath ||
		filePath.startsWith(`${rootPath}${path.sep}`)
	);
}

function getImageMimeTypeForPath(filePath: string): string | undefined {
	return AI_IMAGE_MIME_TYPES[path.extname(filePath).toLowerCase()];
}

function resolveLocalImageLocation(
	location: LocalImageLocation,
): { filePath: string; mimeType: string } | null {
	const filePath = resolveLocalImageFilePath(location);
	if (!isWithinLocalImageRoot(filePath)) return null;
	const mimeType = getImageMimeTypeForPath(filePath);
	return mimeType ? { filePath, mimeType } : null;
}

export function resolveLocalImageUrl(
	imageUrl: unknown,
): { filePath: string; mimeType: string } | null {
	const pathname = getLocalImageUrlPathname(imageUrl);
	const parts = decodeLocalImagePathParts(pathname);
	const location = getValidLocalImageLocation(parts);
	return location ? resolveLocalImageLocation(location) : null;
}

function readLocalImageStats(filePath: string) {
	return fs.stat(filePath).catch(() => null);
}

function isReadableLocalImage(
	stats: Awaited<ReturnType<typeof readLocalImageStats>>,
): boolean {
	if (!stats?.isFile()) return false;
	return stats.size <= MAX_AI_IMAGE_BYTES;
}

function createInlinePart(buffer: Buffer, mimeType: string): InlineDataPart {
	return {
		inlineData: {
			data: buffer.toString("base64"),
			mimeType,
		},
	};
}

async function imageUrlToInlinePart(
	imageUrl: unknown,
): Promise<InlineDataPart | null> {
	const resolved = resolveLocalImageUrl(imageUrl);
	if (!resolved) return null;
	const stats = await readLocalImageStats(resolved.filePath);
	if (!isReadableLocalImage(stats)) return null;
	const data = await fs.readFile(resolved.filePath);
	return createInlinePart(data, resolved.mimeType);
}

function extensionFromName(fileName: unknown): string {
	return path.extname(toAttachmentString(fileName)).toLowerCase();
}

function normalizeDeclaredMimeType(mimeType: unknown): string {
	return toAttachmentString(mimeType).trim().toLowerCase();
}

function normalizeAttachedImageMimeType(image: AttachedItemInput = {}): string {
	const mimeType = normalizeDeclaredMimeType(image.mimeType);
	if (AI_ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) return mimeType;
	return AI_IMAGE_MIME_TYPES[extensionFromName(image.name)] || "";
}

function stripAttachedDataUrlPrefix(value: string): string {
	const commaIndex = value.indexOf(",");
	return value.startsWith("data:") && commaIndex !== -1
		? value.slice(commaIndex + 1)
		: value;
}

function normalizeAttachedData(data: unknown): string {
	const value = toAttachmentString(data).trim();
	return value ? stripAttachedDataUrlPrefix(value) : "";
}

function decodeAttachedBase64(data: string): Buffer | null {
	try {
		return Buffer.from(data, "base64");
	} catch {
		return null;
	}
}

function hasAllowedAttachmentSize(
	buffer: Buffer | null,
	maximumBytes: number,
): buffer is Buffer {
	if (!buffer?.length) return false;
	return buffer.length <= maximumBytes;
}

function attachedImageToInlinePart(
	image: AttachedItemInput = {},
): InlineDataPart | null {
	const mimeType = normalizeAttachedImageMimeType(image);
	if (!mimeType) return null;
	const data = normalizeAttachedData(image.data);
	if (!data) return null;
	const buffer = decodeAttachedBase64(data);
	if (!hasAllowedAttachmentSize(buffer, MAX_AI_IMAGE_BYTES)) return null;
	return createInlinePart(buffer, mimeType);
}

function getAttachedImageUrl(image: AttachedItemInput | null | undefined): string {
	return toAttachmentString(image?.url).trim();
}

async function getUrlBackedImagePart(
	image: AttachedItemInput,
	seenUrls: Set<string>,
): Promise<InlineDataPart | null> {
	const url = getAttachedImageUrl(image);
	if (!url || seenUrls.has(url)) return null;
	seenUrls.add(url);
	return imageUrlToInlinePart(url);
}

async function getAttachedImagePart(
	image: AttachedItemInput,
	seenUrls: Set<string>,
): Promise<InlineDataPart | null> {
	const inlinePart = attachedImageToInlinePart(image);
	return inlinePart || getUrlBackedImagePart(image, seenUrls);
}

async function appendAttachedImagePart(
	parts: InlineDataPart[],
	image: AttachedItemInput,
	seenUrls: Set<string>,
): Promise<void> {
	const part = await getAttachedImagePart(image, seenUrls);
	if (part) parts.push(part);
}

export async function buildImageParts(
	attachedImages: unknown[] = [],
): Promise<InlineDataPart[]> {
	const images = getCappedAttachmentList<AttachedItemInput>(
		attachedImages as AttachedItemInput[],
		MAX_AI_IMAGES,
	);
	const parts: InlineDataPart[] = [];
	const seenUrls = new Set<string>();
	for (const image of images) {
		await appendAttachedImagePart(parts, image, seenUrls);
	}
	return parts;
}

function normalizeAttachedFileMimeType(file: AttachedItemInput = {}): string {
	const byExtension = AI_FILE_MIME_TYPES[extensionFromName(file.name)];
	if (byExtension) return byExtension;
	const mimeType = normalizeDeclaredMimeType(file.mimeType);
	return AI_ALLOWED_FILE_MIME_TYPES.has(mimeType) ? mimeType : "";
}

function attachmentNameForPrompt(name: unknown): string {
	return toAttachmentString(name || "attached-file")
		.replace(/[\r\n]+/g, " ")
		.trim();
}

function createTextFileParts(
	name: string,
	mimeType: string,
	buffer: Buffer,
): AttachmentPart[] {
	return [
		{
			text: `ATTACHED FILE: ${name} (${mimeType})\n\n${buffer.toString("utf8")}`,
		},
	];
}

function createBinaryFileParts(
	name: string,
	mimeType: string,
	buffer: Buffer,
): AttachmentPart[] {
	return [
		{ text: `ATTACHED FILE: ${name} (${mimeType})` },
		createInlinePart(buffer, mimeType),
	];
}

function createAttachedFileParts(
	name: string,
	mimeType: string,
	buffer: Buffer,
): AttachmentPart[] {
	return AI_TEXT_FILE_MIME_TYPES.has(mimeType)
		? createTextFileParts(name, mimeType, buffer)
		: createBinaryFileParts(name, mimeType, buffer);
}

function attachedFileToPart(file: AttachedItemInput = {}): AttachmentPart[] {
	const mimeType = normalizeAttachedFileMimeType(file);
	if (!mimeType) return [];
	const data = normalizeAttachedData(file.data);
	if (!data) return [];
	const buffer = decodeAttachedBase64(data);
	if (!hasAllowedAttachmentSize(buffer, MAX_AI_FILE_BYTES)) return [];
	const name = attachmentNameForPrompt(file.name);
	return createAttachedFileParts(name, mimeType, buffer);
}

export function buildFileParts(
	attachedFiles: unknown[] = [],
): AttachmentPart[] {
	return getCappedAttachmentList<AttachedItemInput>(
		attachedFiles as AttachedItemInput[],
		MAX_AI_FILES,
	).flatMap(attachedFileToPart);
}

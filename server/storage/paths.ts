import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const ROOT_DIR = path.resolve(import.meta.dirname, "..", "..");
export const BESTIARY_DIR = path.join(ROOT_DIR, "database", "bestiary");
export const BESTIARY_TOKENS_DIR = path.join(BESTIARY_DIR, "tokens");
export const SPELLS_DIR = path.join(ROOT_DIR, "database", "spells");
export const CUSTOM_BESTIARY_SOURCE = "CUSTOM";
export const ENTITY_TYPES = Object.freeze(["characters", "npc", "locations"] as const);
export const RESERVED_CAMPAIGN_SLUGS = new Set(["general", "bestiary", "reorder"]);
export const IMAGE_FILE_RE = /\.(jpg|jpeg|png|webp|gif|svg)$/i;
export const DEFAULT_IMAGE_PROMPT_BASE_PROMPT =
	"cinematic, photorealistic, ultra realistic, high detail, 8k, dramatic lighting, volumetric light, sharp focus, depth of field, film still, concept art";

export const DEFAULT_APP_SETTINGS = Object.freeze({
	language: "en",
	theme: "light",
	encounterViewMode: "grid",
	encounterGridColumns: 3,
	simplifiedNotes: false,
	showAllCardNotes: true,
	aiBasePrompt: "",
	imagePromptBasePrompt: DEFAULT_IMAGE_PROMPT_BASE_PROMPT,
	campaignAiBasePrompts: {} as Record<string, string>,
	campaignImagePromptBasePrompts: {} as Record<string, string>,
	ignoreSourcesList: [] as string[],
	autoApplyAiChanges: false,
	autoCollapseSidebar: false,
	useSearchDebounce: true,
	syncSoundEnabled: true,
});

const jsonWriteQueues = new Map<string, Promise<unknown>>();

export function todayString(): string {
	return new Date().toISOString().slice(0, 10);
}

export function createId(): string {
	return crypto.randomUUID();
}

export function hasOwn(value: unknown, key: PropertyKey): boolean {
	return Boolean(
		value &&
			typeof value === "object" &&
			Object.prototype.hasOwnProperty.call(value, key),
	);
}

export function sanitizeName(name: unknown): string {
	const cleaned = String(name || "")
		.trim()
		.replace(/[<>:"/\\|?*]/g, "")
		.replace(/\.+$/g, "")
		.replace(/\s+/g, " ")
		.slice(0, 120);
	return [...cleaned].filter((char) => char.charCodeAt(0) >= 32).join("");
}

export function campaignSlug(name: unknown): string {
	return (
		sanitizeName(name)
			.toLowerCase()
			.normalize("NFKD")
			.replace(/[\u0300-\u036f]/g, "")
			.replace(/[^\p{L}\p{N}]+/gu, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 80) || `campaign-${Date.now()}`
	);
}

export function sessionFileName(name: unknown): string {
	const safe = sanitizeName(name);
	return `${safe || todayString()}.json`;
}

export function encodeUrlPathSegments(...parts: unknown[]): string {
	return parts
		.flatMap((part) =>
			String(part || "")
				.split(/[\\/]+/)
				.filter(Boolean),
		)
		.map((part) => encodeURIComponent(part))
		.join("/");
}

export function buildImageUrl(
	slug: string,
	category: string,
	subcategory?: string,
	fileName?: string,
): string {
	const encodedSub = encodeUrlPathSegments(subcategory);
	const subPart = encodedSub ? `/${encodedSub}` : "";
	const filePart = fileName ? `/${encodeURIComponent(String(fileName))}` : "";
	return `/api/images/${encodeURIComponent(slug)}/${encodeURIComponent(category)}${subPart}${filePart}`;
}

export function normalizePathSegments(value: unknown): string[] {
	return String(value || "")
		.split(/[\\/]+/)
		.map((part) => part.trim())
		.filter(Boolean)
		.filter((part) => part !== "." && part !== ".." && part === path.basename(part));
}

export interface StoragePaths {
	ROOT_DIR: string;
	DATA_DIR: string;
	CAMPAIGNS_DIR: string;
	IMAGES_DIR: string;
	BESTIARY_DIR: string;
	BESTIARY_TOKENS_DIR: string;
	SPELLS_DIR: string;
	DB_PATH: string;
	campaignDir: (slug: string) => string;
	campaignMetaPath: (slug: string) => string;
	campaignAiResponsesPath: (slug: string) => string;
	aiResponsesPath: (slug: string) => string;
	campaignImagesDir: (slug: string, category: string, subcategory?: string) => string;
	sessionPath: (slug: string, fileName: string) => string;
}

export function createStoragePaths(options: {
	dataDir?: string;
	rootDir?: string;
	dbPath?: string;
} = {}): StoragePaths {
	const rootDir = options.rootDir ? path.resolve(options.rootDir) : ROOT_DIR;
	const dataDir = options.dataDir ? path.resolve(options.dataDir) : path.join(rootDir, "data");
	const campaignsDir = path.join(dataDir, "campaigns");
	const imagesDir = path.join(dataDir, "images");
	const bestiaryDir = path.join(rootDir, "database", "bestiary");
	const bestiaryTokensDir = path.join(bestiaryDir, "tokens");
	const spellsDir = path.join(rootDir, "database", "spells");
	const dbPath = options.dbPath ? path.resolve(options.dbPath) : path.join(dataDir, "prm.sqlite");
	const bestiaryAiResponsesPath = path.join(dataDir, "_aiResponses-bestiary.json");

	const campaignDir = (slug: string): string =>
		path.join(campaignsDir, path.basename(String(slug || "")));
	const campaignMetaPath = (slug: string): string =>
		path.join(campaignDir(slug), "_campaign.json");
	const campaignAiResponsesPath = (slug: string): string =>
		path.join(campaignDir(slug), "_aiResponses.json");
	const aiResponsesPath = (slug: string): string =>
		slug === "bestiary" ? bestiaryAiResponsesPath : campaignAiResponsesPath(slug);
	const campaignImagesDir = (slug: string, category: string, subcategory = ""): string => {
		const safeSlug = path.basename(String(slug || "general"));
		const safeCat = String(category || "attachments");
		const safeSub = String(subcategory || "");
		return path.join(imagesDir, safeSlug, safeCat, safeSub);
	};
	const sessionPath = (slug: string, fileName: string): string =>
		path.join(campaignDir(slug), "sessions", path.basename(String(fileName || "")));

	return {
		ROOT_DIR: rootDir,
		DATA_DIR: dataDir,
		CAMPAIGNS_DIR: campaignsDir,
		IMAGES_DIR: imagesDir,
		BESTIARY_DIR: bestiaryDir,
		BESTIARY_TOKENS_DIR: bestiaryTokensDir,
		SPELLS_DIR: spellsDir,
		DB_PATH: dbPath,
		campaignDir,
		campaignMetaPath,
		campaignAiResponsesPath,
		aiResponsesPath,
		campaignImagesDir,
		sessionPath,
	};
}

export async function ensureDir(dirPath: string): Promise<void> {
	await fs.mkdir(dirPath, { recursive: true });
}

export async function exists(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

export async function getFileSize(filePath: string): Promise<number> {
	try {
		const stats = await fs.stat(filePath);
		return stats.isFile() ? stats.size : 0;
	} catch {
		return 0;
	}
}

export async function getDirectorySize(dirPath: string): Promise<number> {
	if (!(await exists(dirPath))) return 0;
	let total = 0;
	const entries = await fs.readdir(dirPath, { withFileTypes: true });
	for (const entry of entries) {
		const fullPath = path.join(dirPath, entry.name);
		if (entry.isDirectory()) {
			total += await getDirectorySize(fullPath);
		} else if (entry.isFile()) {
			total += await getFileSize(fullPath);
		}
	}
	return total;
}

export function stripUpdatedAtFields<T>(value: T): T {
	if (Array.isArray(value)) {
		return value.map(stripUpdatedAtFields) as T;
	}
	if (!value || typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(([key]) => key !== "updatedAt")
			.map(([key, entryValue]) => [key, stripUpdatedAtFields(entryValue)]),
	) as T;
}

export async function readJson(filePath: string): Promise<unknown> {
	const raw = await fs.readFile(filePath, "utf8");
	return stripUpdatedAtFields(JSON.parse(raw));
}

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function renameWithRetry(
	oldPath: string,
	newPath: string,
	retries = 12,
	delay = 50,
): Promise<void> {
	for (let i = 0; i < retries; i++) {
		try {
			await fs.rename(oldPath, newPath);
			return;
		} catch (err) {
			const code = (err as NodeJS.ErrnoException)?.code;
			const isLocked = code === "EPERM" || code === "EBUSY" || code === "EACCES";
			if (isLocked && i < retries - 1) {
				await wait(delay * (i + 1));
				continue;
			}
			throw err;
		}
	}
}

async function writeJsonNow(filePath: string, value: unknown): Promise<void> {
	await ensureDir(path.dirname(filePath));
	const content = JSON.stringify(stripUpdatedAtFields(value), null, 2);
	const tempPath = path.join(
		path.dirname(filePath),
		`.${path.basename(filePath)}.${process.pid}.${Date.now()}.${crypto
			.randomBytes(6)
			.toString("hex")}.tmp`,
	);
	try {
		await fs.writeFile(tempPath, content, "utf8");
		await renameWithRetry(tempPath, filePath);
	} catch (error) {
		await fs.rm(tempPath, { force: true }).catch(() => {});
		throw error;
	}
}

export async function writeJson(filePath: string, value: unknown): Promise<void> {
	const resolvedPath = path.resolve(filePath);
	const previousWrite = jsonWriteQueues.get(resolvedPath) || Promise.resolve();
	const queuedWrite = previousWrite
		.catch(() => {})
		.then(() => writeJsonNow(resolvedPath, value));
	const storedWrite = queuedWrite
		.catch(() => {})
		.finally(() => {
			if (jsonWriteQueues.get(resolvedPath) === storedWrite) {
				jsonWriteQueues.delete(resolvedPath);
			}
		});
	jsonWriteQueues.set(resolvedPath, storedWrite);
	await queuedWrite;
}

export function createEnoentError(message = "ENOENT: no such file or directory"): NodeJS.ErrnoException {
	const error: NodeJS.ErrnoException = new Error(message);
	error.code = "ENOENT";
	return error;
}

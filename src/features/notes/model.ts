import { notePreview } from "../../../shared/notePreview.ts";
import { splitEntityMentions } from "../../../shared/entityMentions.ts";

export type NoteId = string | number;

export interface NoteCardNote {
	id: NoteId;
	title?: string;
	text?: string;
	images?: string[];
	collapsed?: boolean;
}

export interface NoteCardPresentation {
	canCollapse: boolean;
	isCollapsed: boolean;
	showClassicHeader: boolean;
	showSimplifiedActions: boolean;
	shortText: string;
	hasTruncatedPreview: boolean;
}

export type NoteCardField = "title" | "text";

export interface CollapsibleNoteItem {
	collapsed?: boolean;
	_isVirtual?: boolean;
}

export interface AiIgnoredNote extends CollapsibleNoteItem {
	id: NoteId;
	_aiIgnored?: boolean;
	_renderKey?: string | number;
}

export function getNoteImages(note: Pick<NoteCardNote, "images">): string[] {
	if (!Array.isArray(note.images)) return [];
	return note.images
		.map((url) => (typeof url === "string" ? url.trim() : ""))
		.filter(Boolean);
}

export function appendNoteImage(
	images: readonly string[],
	url: string,
): string[] {
	const trimmed = String(url || "").trim();
	return trimmed ? [...images, trimmed] : [...images];
}

export function replaceNoteImageAt(
	images: readonly string[],
	index: number,
	url: string,
): string[] {
	const trimmed = String(url || "").trim();
	if (!trimmed) return [...images];
	return images.map((item, currentIndex) =>
		currentIndex === index ? trimmed : item,
	);
}

export function removeNoteImageAt(
	images: readonly string[],
	index: number,
): string[] {
	return images.filter((_item, currentIndex) => currentIndex !== index);
}

export function getNoteCardPresentation(
	note: NoteCardNote,
	isLast: boolean,
	simplifiedNotesEnabled: boolean,
	shortTextLength = 50,
): NoteCardPresentation {
	const noteTitle = String(note.title || "").trim();
	const rawText = String(note.text || "");
	const noteText = rawText.trim();
	const hasImages = getNoteImages(note).length > 0;
	const canCollapse =
		!isLast && (noteTitle.length > 0 || noteText.length > 0 || hasImages);
	const isCollapsed = Boolean(canCollapse && note.collapsed);
	let shortText = "";
	let remaining = shortTextLength;
	let hasTruncatedPreview = false;
	for (const part of splitEntityMentions(notePreview(rawText))) {
		const characters = Array.from(typeof part === "string" ? part : part.text);
		if (characters.length > remaining) {
			shortText += characters.slice(0, remaining).join("");
			hasTruncatedPreview = true;
			break;
		}
		shortText += typeof part === "string" ? part : part.raw;
		remaining -= characters.length;
	}

	return {
		canCollapse,
		isCollapsed,
		showClassicHeader: !simplifiedNotesEnabled,
		showSimplifiedActions: simplifiedNotesEnabled && !isLast,
		shortText,
		hasTruncatedPreview,
	};
}

export function shouldExpandNoteFromCardClick(
	presentation: Pick<NoteCardPresentation, "canCollapse" | "isCollapsed">,
	simplifiedNotesEnabled: boolean,
): boolean {
	return (
		simplifiedNotesEnabled &&
		presentation.canCollapse &&
		presentation.isCollapsed
	);
}

export function isNoteCardFieldHighlighted(
	highlightFields: readonly string[] | null | undefined,
	field: NoteCardField,
): boolean {
	return Boolean(highlightFields?.includes(field));
}

export function getBulkCollapseAction(
	items: readonly CollapsibleNoteItem[],
): boolean | null {
	const realItems = items.filter((item) => !item._isVirtual);
	if (realItems.length === 0) return null;
	return realItems.some((item) => !item.collapsed);
}

export function isRealNote(note: CollapsibleNoteItem): boolean {
	return !note._isVirtual;
}

const NOTE_IMAGE_EXTENSION_REGEX = /\.(?:png|jpe?g|webp|gif|avif|bmp|svg)$/i;

export interface NoteImageFileLike {
	name: string;
	type: string;
}

export interface NoteImageDragItemLike {
	kind?: string;
	type?: string;
}

export interface NoteImageDragDataTransferLike {
	types?: ArrayLike<string> | Iterable<string> | null;
	items?: ArrayLike<NoteImageDragItemLike> | Iterable<NoteImageDragItemLike> | null;
	files?: ArrayLike<File> | Iterable<File> | null;
}

export function isNoteImageFile(
	file: NoteImageFileLike | null | undefined,
): boolean {
	if (!file) return false;
	const mimeType = String(file.type || "").trim().toLowerCase();
	if (mimeType) {
		return mimeType.startsWith("image/");
	}
	return NOTE_IMAGE_EXTENSION_REGEX.test(String(file.name || "").trim());
}

export function hasDraggedNoteImageCandidate(
	dataTransfer?: NoteImageDragDataTransferLike | null,
): boolean {
	if (!dataTransfer) return false;
	const hasFilesType = Boolean(
		dataTransfer.types && Array.from(dataTransfer.types).includes("Files"),
	);
	const files = dataTransfer.files ? Array.from(dataTransfer.files) : [];
	if (files.length > 0) {
		return files.some((file) => isNoteImageFile(file));
	}
	if (!hasFilesType) return false;

	const fileItems = dataTransfer.items
		? Array.from(dataTransfer.items).filter((item) => item?.kind === "file")
		: [];
	if (fileItems.length > 0) {
		return fileItems.some((item) => {
			const mimeType = String(item.type || "").trim().toLowerCase();
			return !mimeType || mimeType.startsWith("image/");
		});
	}
	return true;
}

export function extractFirstDroppedNoteImageFile(
	dataTransfer?: Pick<NoteImageDragDataTransferLike, "files"> | null,
): File | null {
	if (!dataTransfer?.files) return null;
	for (const file of Array.from(dataTransfer.files)) {
		if (isNoteImageFile(file)) {
			return file;
		}
	}
	return null;
}

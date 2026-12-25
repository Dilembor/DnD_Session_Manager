export type ResourceReset = "Manual" | "DM" | "Phase" | "Round" | "Recharge";

export type Resource = {
	custom?: boolean;
	name: string;
	max: number;
	left: number;
	reset: ResourceReset;
	phaseId?: string;
	source?: string;
	threshold?: number;
	result?: number;
};

export type Phase = {
	id: string;
	name: string;
	description?: string;
	start?: number;
	every?: number;
	disabled?: boolean;
	tileIds?: string[];
};

export const TILE_KINDS = [
	"tracker",
	"live",
	"notes",
	"bestiary",
	"spells",
	"conditions",
	"diseases",
	"skills",
	"senses",
	"variantrules",
	"npc",
	"characters",
	"locations",
	"image",
] as const;

export type TileKind = (typeof TILE_KINDS)[number];

export const RESOURCE_RESETS = ["Manual", "Phase", "Round", "Recharge", "DM"] as const;

export const SYSTEM_PHASE_IDS = new Set(["p1", "dm", "p2"]);

export const MAX_BOARD_COLS = 12;
export const MAX_BOARD_ROWS = 6;

export type Tile = {
	id: string;
	kind: string;
	name: string;
	x: number;
	y: number;
	w: number;
	h: number;
	data?: Record<string, unknown>;
	text?: string;
	title?: string;
	images?: string[];
};

export type Board = {
	cols: number;
	rows: number;
	custom: boolean;
	dc: number;
	manualDC?: boolean;
	round: number;
	active: string;
	phases: Phase[];
	tiles: Tile[];
	hidden: string[];
	ac: Record<string, number>;
	resources: Record<string, Resource[]>;
	hiddenResources?: Record<string, string[]>;
	sidebar: boolean;
	locked: boolean;
	single: boolean;
};

export interface BoardMonsterLike {
	id?: unknown;
	instanceId?: unknown;
	name?: unknown;
	originalBestiaryName?: unknown;
	source?: unknown;
	bestiaryRef?: { name?: unknown; source?: unknown } | null;
	participantType?: unknown;
	initiative?: unknown;
	legendary?: unknown;
	legendaryActions?: unknown;
	legendary_actions_count?: unknown;
	trait?: unknown;
	traits?: unknown;
	special_abilities?: unknown;
	action?: unknown;
	actions?: unknown;
	bonus?: unknown;
	reaction?: unknown;
	mythic?: unknown;
	spellcasting?: unknown;
	[key: string]: unknown;
}

export const initial: Board = {
	cols: 4,
	rows: 2,
	custom: false,
	dc: 11,
	round: 1,
	active: "p1",
	phases: [
		{ id: "p1", name: "Players I" },
		{ id: "dm", name: "DM Phase" },
		{ id: "p2", name: "Players II" },
	],
	tiles: [{ id: "tracker", kind: "tracker", name: "Participants", x: 0, y: 0, w: 1, h: 2 }],
	hidden: [],
	ac: {},
	resources: {},
	sidebar: true,
	locked: false,
	single: false,
};

function makeId(prefix: string): string {
	return typeof globalThis.crypto?.randomUUID === "function"
		? globalThis.crypto.randomUUID()
		: `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export class BoardValidationError extends Error {}

export function species(m: BoardMonsterLike): string {
	if (m._localOverride || m.bestiaryMissing)
		return "local:" + String(m.instanceId ?? m.id ?? m.name ?? "");
	const normalize = (value: unknown) =>
		String(value ?? "")
			.trim()
			.toLowerCase();
	const base = normalize(
		m.originalBestiaryName || m.bestiaryRef?.name || m.name || m.id,
	).replace(/\s+#\d+$/, "");
	if (!base) return String(m.instanceId ?? "");
	const key = base + "|" + normalize(m.source || m.bestiaryRef?.source);
	const alias = m.bestiaryRef && normalize(m.nameOverride);
	return alias && alias.replace(/\s+#\d+$/, "") !== base ? key + "|" + alias : key;
}

export const fits = (b: Board, t: Tile, list = b.tiles) =>
	t.x >= 0 &&
	t.y >= 0 &&
	t.w >= 1 &&
	t.h >= 1 &&
	t.x + t.w <= b.cols &&
	t.y + t.h <= b.rows &&
	!list.some(
		(o) =>
			o.id !== t.id &&
			o.x < t.x + t.w &&
			t.x < o.x + o.w &&
			o.y < t.y + t.h &&
			t.y < o.y + o.h,
	);

function omitPhaseTileIds(phase: Phase): Phase {
	const copy = { ...phase };
	delete copy.tileIds;
	return copy;
}

export function prunePhaseTileLinks(phases: Phase[], tiles: Tile[]): Phase[] {
	const validIds = new Set(tiles.map((t) => t.id));
	let changed = false;
	const next = phases.map((p) => {
		if (SYSTEM_PHASE_IDS.has(p.id) || !Array.isArray(p.tileIds)) {
			if (p.tileIds !== undefined) {
				changed = true;
				return omitPhaseTileIds(p);
			}
			return p;
		}
		const seen = new Set<string>();
		const nextIds: string[] = [];
		for (const rawId of p.tileIds) {
			if (typeof rawId !== "string" || !rawId.trim() || !validIds.has(rawId) || seen.has(rawId)) {
				continue;
			}
			seen.add(rawId);
			nextIds.push(rawId);
		}
		if (nextIds.length === 0) {
			changed = true;
			return omitPhaseTileIds(p);
		}
		if (
			nextIds.length === p.tileIds.length &&
			nextIds.every((id, index) => id === p.tileIds![index])
		) {
			return p;
		}
		changed = true;
		return { ...p, tileIds: nextIds };
	});
	return changed ? next : phases;
}

export function linkPhaseTile(board: Board, phaseId: string, tileId: string): Board {
	if (!phaseId || SYSTEM_PHASE_IDS.has(phaseId)) return board;
	const phase = board.phases.find((p) => p.id === phaseId);
	if (!phase) return board;
	if (!board.tiles.some((t) => t.id === tileId)) return board;
	if (phase.tileIds?.includes(tileId)) return board;
	return {
		...board,
		phases: board.phases.map((p) =>
			p.id === phaseId ? { ...p, tileIds: [...(p.tileIds ?? []), tileId] } : p,
		),
	};
}

export function unlinkPhaseTile(board: Board, phaseId: string, tileId: string): Board {
	const phase = board.phases.find((p) => p.id === phaseId);
	if (!phase || !phase.tileIds?.includes(tileId)) return board;
	const nextIds = phase.tileIds.filter((id) => id !== tileId);
	return {
		...board,
		phases: board.phases.map((p) => {
			if (p.id !== phaseId) return p;
			if (nextIds.length === 0) {
				return omitPhaseTileIds(p);
			}
			return { ...p, tileIds: nextIds };
		}),
	};
}

export function place(b: Board, monsters: BoardMonsterLike[]) {
	const unique = new Set(
		monsters.filter((m) => m.participantType !== "character").map(species),
	);
	// Old boards stored the source in its original case.
	const canonical = (key: string) => (unique.has(key.toLowerCase()) ? key.toLowerCase() : key);
	const hidden = b.hidden.map(canonical);
	const tiles = b.tiles
		.filter((t) => t.kind !== "dice" && (t.kind !== "live" || unique.has(canonical(t.name))))
		.map((t) => (t.kind === "live" ? { ...t, name: canonical(t.name) } : t));
	for (const name of unique.keys()) {
		if (hidden.includes(name) || tiles.some((t) => t.kind === "live" && t.name === name))
			continue;
		for (let i = 0; i < b.rows * b.cols; i++) {
			const t: Tile = {
				id: "live:" + name,
				name,
				kind: "live",
				x: i % b.cols,
				y: Math.floor(i / b.cols),
				w: 1,
				h: 1,
			};
			if (fits(b, t, tiles)) {
				tiles.push(t);
				break;
			}
		}
	}
	const phases = prunePhaseTileLinks(b.phases, tiles);
	return phases === b.phases ? { ...b, tiles, hidden } : { ...b, tiles, hidden, phases };
}

export function normalizeBoardState(
	raw?: Partial<Board> | null,
	monsters: BoardMonsterLike[] = [],
): Board {
	const base: Board = {
		...initial,
		...(raw ?? {}),
		phases:
			Array.isArray(raw?.phases) && raw.phases.length > 0
				? raw.phases.map((p) =>
						Array.isArray(p.tileIds) ? { ...p, tileIds: [...p.tileIds] } : { ...p },
					)
				: initial.phases.map((p) => ({ ...p })),
		tiles: Array.isArray(raw?.tiles)
			? raw.tiles.map((t) => ({ ...t }))
			: initial.tiles.map((t) => ({ ...t })),
		hidden: Array.isArray(raw?.hidden) ? [...raw.hidden] : [],
		ac: raw?.ac && typeof raw.ac === "object" ? { ...raw.ac } : {},
		resources:
			raw?.resources && typeof raw.resources === "object"
				? Object.fromEntries(
						Object.entries(raw.resources).map(([k, v]) => [
							k,
							Array.isArray(v) ? v.map((r) => ({ ...r })) : [],
						]),
					)
				: {},
		hiddenResources:
			raw?.hiddenResources && typeof raw.hiddenResources === "object"
				? Object.fromEntries(
						Object.entries(raw.hiddenResources).map(([k, v]) => [
							k,
							Array.isArray(v) ? [...v] : [],
						]),
					)
				: {},
	};
	return place(base, monsters);
}

export function findFreeCell(
	board: Board,
	w: number,
	h: number,
	tiles: Tile[] = board.tiles,
	preferColumnZero = false,
): { x: number; y: number } | null {
	if (w < 1 || h < 1 || w > board.cols || h > board.rows) return null;
	if (preferColumnZero) {
		for (let y = 0; y <= board.rows - h; y += 1) {
			const probe: Tile = { id: "__probe__", kind: "tracker", name: "", x: 0, y, w, h };
			if (fits(board, probe, tiles)) return { x: 0, y };
		}
	}
	for (let y = 0; y <= board.rows - h; y += 1) {
		for (let x = 0; x <= board.cols - w; x += 1) {
			const probe: Tile = { id: "__probe__", kind: "notes", name: "", x, y, w, h };
			if (fits(board, probe, tiles)) return { x, y };
		}
	}
	return null;
}

function isValidBoardCols(n: unknown): n is number {
	return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAX_BOARD_COLS;
}

function isValidBoardRows(n: unknown): n is number {
	return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAX_BOARD_ROWS;
}

export function resizeBoard(board: Board, cols: number, rows: number): Board {
	if (!isValidBoardCols(cols) || !isValidBoardRows(rows)) {
		throw new BoardValidationError(
			`Board cols must be 1–${MAX_BOARD_COLS} and rows must be 1–${MAX_BOARD_ROWS}.`,
		);
	}
	const grownRows = rows > board.rows;
	const placed: Tile[] = [];
	const sorted = [...board.tiles].sort((a, b) => {
		const aTracker = a.kind === "tracker" && a.x === 0 && a.y === 0 ? 1 : 0;
		const bTracker = b.kind === "tracker" && b.x === 0 && b.y === 0 ? 1 : 0;
		if (aTracker !== bTracker) return bTracker - aTracker;
		return b.w * b.h - a.w * a.h;
	});
	const nextBoard: Board = { ...board, cols, rows };
	for (const tile of sorted) {
		const keepFullHeightTracker =
			grownRows &&
			tile.kind === "tracker" &&
			tile.x === 0 &&
			tile.y === 0 &&
			tile.h === board.rows;
		const next: Tile = {
			...tile,
			w: Math.min(cols, tile.w),
			h: keepFullHeightTracker ? rows : Math.min(rows, tile.h),
		};
		if (!fits(nextBoard, next, placed)) {
			if (keepFullHeightTracker) {
				next.h = Math.min(rows, tile.h);
			}
		}
		if (!fits(nextBoard, next, placed)) {
			const free = findFreeCell(nextBoard, next.w, next.h, placed, tile.kind === "tracker");
			if (!free) {
				throw new BoardValidationError(
					`Not enough room for existing tiles in a ${cols}x${rows} grid. Remove or shrink tiles first.`,
				);
			}
			next.x = free.x;
			next.y = free.y;
		}
		placed.push(next);
	}
	return { ...board, cols, rows, tiles: placed };
}

export interface BoardSettingsPatch {
	cols?: number;
	rows?: number;
	groupInitiative?: boolean;
	dc?: number;
	useAverageDc?: boolean;
	round?: number;
	activePhaseId?: string;
	locked?: boolean;
	viewMode?: "grid" | "single";
	sidebar?: boolean;
}

export function configureBoard(board: Board, settings: BoardSettingsPatch): Board {
	let next: Board = { ...board };
	if (settings.cols !== undefined || settings.rows !== undefined) {
		const cols = settings.cols ?? next.cols;
		const rows = settings.rows ?? next.rows;
		next = resizeBoard(next, cols, rows);
	}
	if (settings.groupInitiative !== undefined) {
		next.custom = Boolean(settings.groupInitiative);
	}
	if (settings.useAverageDc) {
		next.manualDC = false;
	}
	if (settings.dc !== undefined) {
		if (!Number.isInteger(settings.dc) || settings.dc < 1) {
			throw new BoardValidationError("Board dc must be an integer >= 1.");
		}
		next.dc = settings.dc;
		next.manualDC = true;
	}
	if (settings.round !== undefined) {
		if (!Number.isInteger(settings.round) || settings.round < 1) {
			throw new BoardValidationError("Board round must be an integer >= 1.");
		}
		next.round = settings.round;
	}
	if (settings.activePhaseId !== undefined) {
		const phaseId = String(settings.activePhaseId).trim();
		if (!next.phases.some((p) => p.id === phaseId)) {
			throw new BoardValidationError(`Phase "${phaseId}" does not exist on this board.`);
		}
		next.active = phaseId;
	}
	if (settings.locked !== undefined) {
		next.locked = Boolean(settings.locked);
	}
	if (settings.viewMode !== undefined) {
		if (settings.viewMode !== "grid" && settings.viewMode !== "single") {
			throw new BoardValidationError('Board viewMode must be "grid" or "single".');
		}
		next.single = settings.viewMode === "single";
	}
	if (settings.sidebar !== undefined) {
		next.sidebar = Boolean(settings.sidebar);
	}
	return next;
}

export interface PhaseMutationInput {
	action: "add" | "update" | "delete";
	phaseId?: string;
	name?: string;
	description?: string;
	start?: number;
	every?: number;
	position?: number;
	disabled?: boolean;
}

export function upsertPhase(board: Board, input: PhaseMutationInput): Board {
	const phaseId = input.phaseId !== undefined ? String(input.phaseId).trim() : "";
	if (input.action === "delete") {
		if (!phaseId) throw new BoardValidationError("phaseId is required to delete a phase.");
		if (SYSTEM_PHASE_IDS.has(phaseId)) {
			throw new BoardValidationError(`System phase "${phaseId}" cannot be deleted.`);
		}
		if (!board.phases.some((p) => p.id === phaseId)) {
			throw new BoardValidationError(`Phase "${phaseId}" not found.`);
		}
		const phases = board.phases.filter((p) => p.id !== phaseId);
		const updatedResources = Object.fromEntries(
			Object.entries(board.resources).map(([id, list]) => [
				id,
				list.map((r) =>
					r.reset === "Phase" && r.phaseId === phaseId
						? { ...r, reset: "Manual" as const, phaseId: undefined }
						: r,
				),
			]),
		);
		const active = phases.some((p) => p.id === board.active && available(p, board.round))
			? board.active
			: "p1";
		return { ...board, phases, resources: updatedResources, active };
	}

	if (input.start !== undefined && (!Number.isInteger(input.start) || input.start < 1)) {
		throw new BoardValidationError("Phase start round must be an integer >= 1.");
	}
	if (input.every !== undefined && (!Number.isInteger(input.every) || input.every < 0)) {
		throw new BoardValidationError("Phase repeat interval (every) must be an integer >= 0.");
	}
	if (
		input.position !== undefined &&
		(!Number.isInteger(input.position) || input.position < 1)
	) {
		throw new BoardValidationError("Phase position must be an integer >= 1.");
	}

	if (input.action === "add") {
		const name = String(input.name ?? "").trim();
		if (!name)
			throw new BoardValidationError("A nonempty phase name is required to add a phase.");
		const id = phaseId || makeId("phase");
		if (SYSTEM_PHASE_IDS.has(id)) {
			throw new BoardValidationError(`Phase ID "${id}" is reserved for a system phase.`);
		}
		if (board.phases.some((p) => p.id === id)) {
			throw new BoardValidationError(`Phase "${id}" already exists.`);
		}
		const phase: Phase = {
			id,
			name,
			...(input.description !== undefined ? { description: String(input.description) } : {}),
			start: input.start ?? 1,
			every: input.every ?? 1,
			...(input.disabled !== undefined ? { disabled: Boolean(input.disabled) } : {}),
		};
		const phases = [...board.phases];
		const insertAt =
			input.position !== undefined
				? Math.max(0, Math.min(phases.length, input.position - 1))
				: phases.length;
		phases.splice(insertAt, 0, phase);
		return { ...board, phases };
	}

	if (input.action === "update") {
		if (!phaseId) throw new BoardValidationError("phaseId is required to update a phase.");
		if (SYSTEM_PHASE_IDS.has(phaseId)) {
			throw new BoardValidationError(`System phase "${phaseId}" cannot be modified.`);
		}
		const index = board.phases.findIndex((p) => p.id === phaseId);
		if (index < 0) throw new BoardValidationError(`Phase "${phaseId}" not found.`);
		const current = board.phases[index];
		const nextName = input.name !== undefined ? String(input.name).trim() : current.name;
		if (!nextName) throw new BoardValidationError("Phase name cannot be empty.");
		const updated: Phase = {
			...current,
			name: nextName,
			...(input.description !== undefined ? { description: String(input.description) } : {}),
			...(input.start !== undefined ? { start: input.start } : {}),
			...(input.every !== undefined ? { every: input.every } : {}),
			...(input.disabled !== undefined ? { disabled: Boolean(input.disabled) } : {}),
		};
		const phases = board.phases.filter((p) => p.id !== phaseId);
		const targetIndex =
			input.position !== undefined
				? Math.max(0, Math.min(phases.length, input.position - 1))
				: index;
		phases.splice(targetIndex, 0, updated);
		const active = phases.some((p) => p.id === board.active && available(p, board.round))
			? board.active
			: "p1";
		return { ...board, phases, active };
	}

	throw new BoardValidationError(`Unsupported phase action: ${String(input.action)}.`);
}

export interface TileMutationInput {
	action: "add" | "update" | "remove";
	tileId?: string;
	kind?: TileKind;
	name?: string;
	x?: number;
	y?: number;
	w?: number;
	h?: number;
	data?: Record<string, unknown>;
	title?: string;
	text?: string;
	images?: string[];
}

export function mutateTile(board: Board, input: TileMutationInput): Board {
	const tileId = input.tileId !== undefined ? String(input.tileId).trim() : "";

	if (input.action === "remove") {
		if (!tileId) throw new BoardValidationError("tileId is required to remove a tile.");
		const target = board.tiles.find((t) => t.id === tileId);
		if (!target) throw new BoardValidationError(`Tile "${tileId}" not found.`);
		const nextTiles = board.tiles.filter((t) => t.id !== tileId);
		const phases = prunePhaseTileLinks(board.phases, nextTiles);
		return {
			...board,
			tiles: nextTiles,
			...(phases !== board.phases ? { phases } : {}),
			hidden:
				target.kind === "live" && !board.hidden.includes(target.name)
					? [...board.hidden, target.name]
					: board.hidden,
		};
	}

	if (input.w !== undefined && !isValidBoardCols(input.w)) {
		throw new BoardValidationError(
			`Tile width (w) must be an integer from 1 to ${MAX_BOARD_COLS}.`,
		);
	}
	if (input.h !== undefined && !isValidBoardRows(input.h)) {
		throw new BoardValidationError(
			`Tile height (h) must be an integer from 1 to ${MAX_BOARD_ROWS}.`,
		);
	}
	if (
		input.x !== undefined &&
		(!Number.isInteger(input.x) || input.x < 0 || input.x >= MAX_BOARD_COLS)
	) {
		throw new BoardValidationError(
			`Tile x coordinate must be an integer from 0 to ${MAX_BOARD_COLS - 1}.`,
		);
	}
	if (
		input.y !== undefined &&
		(!Number.isInteger(input.y) || input.y < 0 || input.y >= MAX_BOARD_ROWS)
	) {
		throw new BoardValidationError(
			`Tile y coordinate must be an integer from 0 to ${MAX_BOARD_ROWS - 1}.`,
		);
	}

	if (input.action === "add") {
		const kind = input.kind;
		if (!kind || !(TILE_KINDS as readonly string[]).includes(kind)) {
			throw new BoardValidationError(`Tile kind must be one of: ${TILE_KINDS.join(", ")}.`);
		}
		const name =
			String(input.name ?? (kind === "tracker" ? "Participants" : kind)).trim() || kind;
		const w = input.w ?? 1;
		let h = input.h ?? (kind === "tracker" ? board.rows : 1);
		let x = input.x;
		let y = input.y;

		if (x === undefined || y === undefined) {
			let free = findFreeCell(board, w, h, board.tiles, kind === "tracker");
			if (!free && kind === "tracker" && h > 1 && input.h === undefined) {
				h = 1;
				free = findFreeCell(board, w, h, board.tiles, true);
			}
			if (!free) {
				throw new BoardValidationError(
					`No free space for a ${w}x${h} tile on the ${board.cols}x${board.rows} grid. Resize the grid or remove a tile first.`,
				);
			}
			x = free.x;
			y = free.y;
		}

		const id = tileId || (kind === "live" ? `live:${name}` : makeId("tile"));
		if (board.tiles.some((t) => t.id === id)) {
			throw new BoardValidationError(`Tile "${id}" already exists on this board.`);
		}
		const tile: Tile = {
			id,
			kind,
			name,
			x,
			y,
			w,
			h,
			...(input.data !== undefined ? { data: input.data } : {}),
			...(input.title !== undefined ? { title: input.title } : {}),
			...(input.text !== undefined ? { text: input.text } : {}),
			...(input.images !== undefined ? { images: input.images } : {}),
		};
		if (!fits(board, tile)) {
			throw new BoardValidationError(
				`Tile at (${x}, ${y}, ${w}x${h}) overlaps another tile or exceeds the ${board.cols}x${board.rows} grid.`,
			);
		}
		return {
			...board,
			tiles: [...board.tiles, tile],
			hidden: kind === "live" ? board.hidden.filter((n) => n !== name) : board.hidden,
		};
	}

	if (input.action === "update") {
		if (!tileId) throw new BoardValidationError("tileId is required to update a tile.");
		const current = board.tiles.find((t) => t.id === tileId);
		if (!current) throw new BoardValidationError(`Tile "${tileId}" not found.`);
		const next: Tile = {
			...current,
			...(input.kind !== undefined ? { kind: input.kind } : {}),
			...(input.name !== undefined && String(input.name).trim()
				? { name: String(input.name).trim() }
				: {}),
			...(input.x !== undefined ? { x: input.x } : {}),
			...(input.y !== undefined ? { y: input.y } : {}),
			...(input.w !== undefined ? { w: input.w } : {}),
			...(input.h !== undefined ? { h: input.h } : {}),
			...(input.data !== undefined ? { data: input.data } : {}),
			...(input.title !== undefined ? { title: input.title } : {}),
			...(input.text !== undefined ? { text: input.text } : {}),
			...(input.images !== undefined ? { images: input.images } : {}),
		};
		if (!fits(board, next, board.tiles)) {
			throw new BoardValidationError(
				`Tile at (${next.x}, ${next.y}, ${next.w}x${next.h}) overlaps another tile or exceeds the ${board.cols}x${board.rows} grid.`,
			);
		}
		return {
			...board,
			tiles: board.tiles.map((t) => (t.id === tileId ? next : t)),
		};
	}

	throw new BoardValidationError(`Unsupported tile action: ${String(input.action)}.`);
}

export interface TrackerMutationInput {
	action: "add" | "update" | "adjust" | "remove";
	trackerName: string;
	newName?: string;
	max?: number;
	left?: number;
	delta?: number;
	reset?: ResourceReset;
	phaseId?: string;
	threshold?: number;
}

export function mutateTracker(
	board: Board,
	participant: BoardMonsterLike,
	participantId: string,
	input: TrackerMutationInput,
): Board {
	const name = String(input.trackerName ?? "").trim();
	if (!name) throw new BoardValidationError("trackerName is required.");
	const needle = name.toLowerCase();
	const currentList = resources(
		participant,
		board.resources[participantId],
		board.hiddenResources?.[participantId],
	);
	const findIndex = () =>
		currentList.findIndex(
			(r) =>
				r.name.toLowerCase() === needle || (r.source && r.source.toLowerCase() === needle),
		);

	const validateReset = (reset: ResourceReset, phaseId?: string, threshold?: number) => {
		if (!(RESOURCE_RESETS as readonly string[]).includes(reset)) {
			throw new BoardValidationError(
				`Tracker reset must be one of: ${RESOURCE_RESETS.join(", ")}.`,
			);
		}
		if (reset === "Phase") {
			const pid = String(phaseId ?? "").trim();
			if (!pid || !board.phases.some((p) => p.id === pid)) {
				throw new BoardValidationError(
					`Tracker reset "Phase" requires an existing phaseId on this board.`,
				);
			}
		}
		if (reset === "Recharge" && threshold !== undefined) {
			if (!Number.isInteger(threshold) || threshold < 1 || threshold > 6) {
				throw new BoardValidationError("Recharge threshold must be an integer from 1 to 6.");
			}
		}
	};

	if (input.action === "add") {
		if (findIndex() >= 0) {
			throw new BoardValidationError(`Tracker "${name}" already exists on this participant.`);
		}
		if (input.max === undefined || !Number.isInteger(input.max) || input.max < 1) {
			throw new BoardValidationError("Tracker max must be an integer >= 1.");
		}
		const max = input.max;
		const leftRaw = input.left ?? max;
		if (!Number.isInteger(leftRaw) || leftRaw < 0) {
			throw new BoardValidationError("Tracker left must be an integer >= 0.");
		}
		const left = Math.min(max, leftRaw);
		const reset: ResourceReset = input.reset ?? "Manual";
		validateReset(reset, input.phaseId, input.threshold);
		const row: Resource = {
			custom: true,
			name,
			max,
			left,
			reset,
			...(reset === "Phase" ? { phaseId: String(input.phaseId).trim() } : {}),
			...(reset === "Recharge" ? { threshold: input.threshold ?? 6 } : {}),
		};
		return {
			...board,
			resources: {
				...board.resources,
				[participantId]: [...currentList, row],
			},
		};
	}

	const index = findIndex();
	if (index < 0) {
		throw new BoardValidationError(`Tracker "${name}" not found on this participant.`);
	}
	const existing = currentList[index];

	if (input.action === "remove") {
		const rows = currentList.filter((_, i) => i !== index);
		const nextHidden = existing.source
			? {
					...board.hiddenResources,
					[participantId]: Array.from(
						new Set([...(board.hiddenResources?.[participantId] ?? []), existing.source]),
					),
				}
			: board.hiddenResources;
		return {
			...board,
			resources: { ...board.resources, [participantId]: rows },
			...(nextHidden ? { hiddenResources: nextHidden } : {}),
		};
	}

	if (input.action === "adjust") {
		let nextLeft = existing.left;
		if (input.left !== undefined) {
			if (!Number.isInteger(input.left) || input.left < 0) {
				throw new BoardValidationError("Tracker left must be an integer >= 0.");
			}
			nextLeft = Math.min(existing.max, input.left);
		} else if (input.delta !== undefined) {
			if (!Number.isInteger(input.delta)) {
				throw new BoardValidationError("Tracker delta must be an integer.");
			}
			nextLeft = Math.max(0, Math.min(existing.max, existing.left + input.delta));
		} else {
			throw new BoardValidationError("Supply left or delta to adjust a tracker.");
		}
		const rows = currentList.map((r, i) =>
			i === index ? { ...r, left: nextLeft, result: undefined } : r,
		);
		return {
			...board,
			resources: { ...board.resources, [participantId]: rows },
		};
	}

	if (input.action === "update") {
		const max = input.max ?? existing.max;
		if (!Number.isInteger(max) || max < 1) {
			throw new BoardValidationError("Tracker max must be an integer >= 1.");
		}
		const leftRaw = input.left ?? existing.left;
		if (!Number.isInteger(leftRaw) || leftRaw < 0) {
			throw new BoardValidationError("Tracker left must be an integer >= 0.");
		}
		const left = Math.min(max, leftRaw);
		const reset: ResourceReset = input.reset ?? existing.reset;
		const phaseId = input.phaseId ?? existing.phaseId;
		const threshold = input.threshold ?? existing.threshold;
		validateReset(reset, phaseId, threshold);
		const nextName =
			input.newName !== undefined ? String(input.newName).trim() : existing.name;
		if (!nextName) throw new BoardValidationError("Tracker name cannot be empty.");
		const row: Resource = {
			...existing,
			custom: true,
			name: nextName,
			max,
			left,
			reset,
			phaseId: reset === "Phase" ? String(phaseId).trim() : undefined,
			threshold: reset === "Recharge" ? (threshold ?? 6) : undefined,
		};
		if (reset !== "Phase") delete row.phaseId;
		if (reset !== "Recharge") delete row.threshold;
		const rows = currentList.map((r, i) => (i === index ? row : r));
		return {
			...board,
			resources: { ...board.resources, [participantId]: rows },
		};
	}

	throw new BoardValidationError(`Unsupported tracker action: ${String(input.action)}.`);
}

export function resources(
	m: BoardMonsterLike,
	saved?: Resource[],
	hidden: string[] = [],
): Resource[] {
	const rows = [...(saved ?? [])];
	function add(row: Resource) {
		if (
			hidden.includes(row.name) ||
			rows.some((x) => x.source === row.name || x.name === row.name)
		)
			return;
		rows.push({ ...row, source: row.name });
	}
	if (!saved && Array.isArray(m.legendary) && m.legendary.length) {
		const max = Number(m.legendaryActions || m.legendary_actions_count || 3);
		add({ name: "Legendary Actions", max, left: max, reset: "DM" });
	}
	for (const group of [
		m.trait,
		m.traits,
		m.special_abilities,
		m.action,
		m.actions,
		m.bonus,
		m.reaction,
		m.legendary,
		m.mythic,
		m.spellcasting,
	]) {
		if (!Array.isArray(group)) continue;
		for (const entry of group) {
			const label = String((entry as { name?: unknown } | null)?.name ?? "");
			const match = label.match(
				/\{@recharge(?:\s+([1-6]))?\s*\}|\(\s*recharge(?:\s+([1-6])[^)]*)?\)/i,
			);
			if (match) {
				const name = label.slice(0, match.index).trim();
				if (name) {
					add({
						name,
						max: 1,
						left: 1,
						reset: "Recharge",
						threshold: Number(match[1] ?? match[2] ?? 6),
					});
				}
			} else if (!saved && /^legendary resistance\b/i.test(label)) {
				const max = Number(label.match(/(\d+)\s*\/\s*day/i)?.[1] ?? 3);
				add({ name: "Legendary Resistance", max, left: max, reset: "Manual" });
			}
		}
	}
	return rows;
}

export function participantPhase(m: BoardMonsterLike, dc: number) {
	if (m.participantType !== "character") return "dm";
	if (
		m.initiative == null ||
		String(m.initiative).trim() === "" ||
		!Number.isFinite(Number(m.initiative))
	) {
		return null;
	}
	return Number(m.initiative) >= dc ? "p1" : "p2";
}

const GROUP_INITIATIVE_ORDER: Record<string, number> = {
	p1: 0,
	dm: 1,
	p2: 2,
};

export function orderGroupInitiativeParticipants<T extends BoardMonsterLike>(
	monsters: readonly T[],
	dc: number,
): T[] {
	return [...monsters].sort((a, b) => {
		const phaseA = participantPhase(a, dc);
		const phaseB = participantPhase(b, dc);
		const rankA = phaseA ? (GROUP_INITIATIVE_ORDER[phaseA] ?? 3) : 3;
		const rankB = phaseB ? (GROUP_INITIATIVE_ORDER[phaseB] ?? 3) : 3;
		return rankA - rankB;
	});
}

export function tileAtPointer(
	board: Board,
	tile: Tile,
	x: number,
	y: number,
	resize: boolean,
) {
	if (resize) {
		const left = Math.min(tile.x, x),
			top = Math.min(tile.y, y);
		const expanding = x < tile.x || x >= tile.x + tile.w || y < tile.y || y >= tile.y + tile.h;
		const right = expanding ? Math.max(tile.x + tile.w, x + 1) : x + 1;
		const bottom = expanding ? Math.max(tile.y + tile.h, y + 1) : y + 1;
		return { ...tile, x: left, y: top, w: right - left, h: bottom - top };
	}
	const target = board.tiles.find(
		(t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h,
	);
	return {
		...tile,
		x: target?.x ?? Math.min(x, board.cols - tile.w),
		y: target?.y ?? Math.min(y, board.rows - tile.h),
	};
}

export function planTileChange(board: Board, from: Tile, next: Tile, swap: boolean) {
	const dest = swap
		? board.tiles.find((t) => t.id !== from.id && t.x === next.x && t.y === next.y)
		: undefined;
	const tiles = board.tiles.map((t) =>
		t.id === from.id ? next : t === dest ? { ...t, x: from.x, y: from.y } : t,
	);
	return {
		tiles,
		valid: tiles.every((t) => fits(board, t, tiles)),
		preview: tiles.filter((t) => t.id === from.id || t.id === dest?.id),
	};
}

export type RechargeTarget = {
	id: string;
	index: number;
	name: string;
	threshold: number;
	label: string;
};

export function rechargeTargets(b: Board, monsters: BoardMonsterLike[], turn: string | null) {
	return monsters.flatMap((m) => {
		const id = String(m.instanceId ?? m.id);
		if (m.participantType === "character" || (turn !== null && id !== turn)) return [];
		return resources(m, b.resources[id], b.hiddenResources?.[id]).flatMap((r, index) =>
			r.reset === "Recharge" && r.left === 0
				? [
						{
							id,
							index,
							name: r.name,
							threshold: r.threshold ?? 6,
							label: String(m.name) + " · " + r.name,
						},
					]
				: [],
		);
	});
}

export function applyRecharge(b: Board, targets: RechargeTarget[], values: number[]) {
	const updated = { ...b.resources };
	let changed = false;
	targets.forEach(({ id, index, name, threshold }, i) => {
		const r = updated[id]?.[index],
			result = values[i];
		if (
			!r ||
			r.name !== name ||
			r.reset !== "Recharge" ||
			r.left !== 0 ||
			(r.threshold ?? 6) !== threshold ||
			!Number.isInteger(result) ||
			result < 1 ||
			result > 6
		) {
			return;
		}
		updated[id] = updated[id].map((row, j) =>
			j === index ? { ...row, result, left: result >= threshold ? row.max : 0 } : row,
		);
		changed = true;
	});
	return changed ? { ...b, resources: updated } : b;
}

export function available(p: Phase, r: number) {
	const start = p.start || 1;
	return (
		!p.disabled &&
		r >= start &&
		(p.every === 0 ? r === start : (r - start) % (p.every || 1) === 0)
	);
}

export function activate(b: Board, active: string, round = b.round, forward = true) {
	const updated = Object.fromEntries(
		Object.entries(b.resources).map(([id, list]) => [
			id,
			list.map((r) =>
				forward &&
				((active === "dm" && r.reset === "DM") ||
					(r.reset === "Phase" && r.phaseId === active) ||
					(round !== b.round && r.reset === "Round"))
					? { ...r, left: r.max }
					: r,
			),
		]),
	);
	return { ...b, round, active, resources: updated };
}

export function emptyPlayerPhase(monsters: BoardMonsterLike[], dc: number) {
	const groups = new Set(monsters.map((m) => participantPhase(m, dc)));
	if (!groups.has("p2")) return "p2";
	return groups.has("p1") ? null : "p1";
}

export function step(b: Board, d: number, skip: string | null = null) {
	let round = b.round;
	let i = b.phases.findIndex((p) => p.id === b.active);
	for (let n = 0; n <= b.phases.length; n++) {
		i += d;
		if (i < 0) {
			if (round === 1) return b;
			round--;
			i = b.phases.length - 1;
		}
		if (i >= b.phases.length) {
			round++;
			i = 0;
		}
		const p = b.phases[i];
		if (!p || p.id === skip || !available(p, round)) continue;
		return activate(b, p.id, round, d > 0);
	}
	return b;
}

export function importBoard(board: Board, ids: Map<string, string>, error: string): Board {
	if (
		!isValidBoardCols(board.cols) ||
		!isValidBoardRows(board.rows) ||
		!Array.isArray(board.tiles) ||
		!Array.isArray(board.phases) ||
		!Array.isArray(board.hidden) ||
		board.hidden.some((name) => typeof name !== "string") ||
		[...SYSTEM_PHASE_IDS].some((id) => !board.phases.some((p) => p?.id === id)) ||
		!board.phases.some((p) => p?.id === board.active) ||
		!Number.isSafeInteger(board.round) ||
		board.round < 1 ||
		new Set(board.phases.map((p) => p?.id)).size !== board.phases.length ||
		new Set(board.tiles.map((t) => t?.id)).size !== board.tiles.length ||
		board.phases.some(
			(p) =>
				!p ||
				typeof p.id !== "string" ||
				!p.id.trim() ||
				(p.start !== undefined && (!Number.isSafeInteger(p.start) || p.start < 1)) ||
				(p.every !== undefined && (!Number.isSafeInteger(p.every) || p.every < 0)) ||
				(p.description !== undefined && typeof p.description !== "string") ||
				(p.tileIds !== undefined &&
					(SYSTEM_PHASE_IDS.has(p.id) ||
						!Array.isArray(p.tileIds) ||
						p.tileIds.some(
							(id) =>
								typeof id !== "string" ||
								!id.trim() ||
								!board.tiles.some((t) => t?.id === id),
						))) ||
				(SYSTEM_PHASE_IDS.has(p.id) &&
					(p.disabled || p.every !== undefined || p.start !== undefined)),
		) ||
		Object.values(board.hiddenResources ?? {}).some(
			(list) => !Array.isArray(list) || list.some((v) => typeof v !== "string"),
		) ||
		board.phases.some((p) => !p || typeof p.name !== "string" || typeof p.id !== "string") ||
		board.tiles.some(
			(t) =>
				!t ||
				typeof t.name !== "string" ||
				typeof t.id !== "string" ||
				!t.id.trim() ||
				!TILE_KINDS.some((kind) => kind === t.kind) ||
				(t.text !== undefined && typeof t.text !== "string") ||
				(t.images !== undefined &&
					(!Array.isArray(t.images) || t.images.some((v) => typeof v !== "string"))) ||
				!Number.isInteger(t.x) ||
				!Number.isInteger(t.y) ||
				!isValidBoardCols(t.w) ||
				!isValidBoardRows(t.h),
		) ||
		board.tiles.some((t) => !fits(board, t))
	) {
		throw new BoardValidationError(error);
	}
	const remap = <T>(values: Record<string, T>) =>
		Object.fromEntries(
			Object.entries(values || {}).flatMap(([id, value]) =>
				ids.has(id) ? [[ids.get(id)!, value]] : [],
			),
		) as Record<string, T>;
	const remapName = (name: string) =>
		name.startsWith("local:") && ids.has(name.slice(6))
			? "local:" + ids.get(name.slice(6))
			: name;
	const trackers = remap(board.resources);
	if (
		Object.values(board.resources ?? {}).some(
			(list) =>
				!Array.isArray(list) ||
				list.some(
					(r) =>
						!r ||
						typeof r.name !== "string" ||
						!Number.isSafeInteger(r.max) ||
						r.max < 1 ||
						!Number.isSafeInteger(r.left) ||
						r.left < 0 ||
						r.left > r.max ||
						!RESOURCE_RESETS.includes(r.reset) ||
						(r.reset === "Phase" && !board.phases.some((p) => p.id === r.phaseId)) ||
						(r.threshold !== undefined &&
							(!Number.isInteger(r.threshold) || r.threshold < 1 || r.threshold > 6)),
				),
		)
	) {
		throw new BoardValidationError(error);
	}
	const remappedTileIds = new Map<string, string>();
	const mappedTiles = board.tiles.map((t) => {
		if (t.kind !== "live") return t;
		const name = remapName(t.name);
		const nextId = t.id === "live:" + t.name ? "live:" + name : t.id;
		if (nextId !== t.id) remappedTileIds.set(t.id, nextId);
		return { ...t, name, id: nextId };
	});
	const mappedPhases = board.phases.map((p) => {
		if (!Array.isArray(p.tileIds)) return p;
		const seen = new Set<string>();
		const nextIds: string[] = [];
		for (const id of p.tileIds) {
			const mapped = remappedTileIds.get(id) ?? id;
			if (!seen.has(mapped)) {
				seen.add(mapped);
				nextIds.push(mapped);
			}
		}
		return { ...p, tileIds: nextIds };
	});
	return {
		...initial,
		...board,
		phases: mappedPhases,
		tiles: mappedTiles,
		hidden: board.hidden.map(remapName),
		resources: trackers,
		hiddenResources: remap(board.hiddenResources ?? {}),
		ac: remap(board.ac),
	};
}

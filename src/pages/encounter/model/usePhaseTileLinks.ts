import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type PointerEvent as ReactPointerEvent,
	type RefObject,
} from "react";
import { SYSTEM_PHASE_IDS, type Board } from "./board.ts";
import { isDisconnectDetached } from "./phaseTileLinkGeometry.ts";

export type SocketRef = {
	phaseId: string;
	tileId: string;
};

export type MeasuredConnection = {
	key: string;
	phaseId: string;
	phaseName: string;
	tileId: string;
	x1: number;
	y1: number;
	x2: number;
	y2: number;
	dimmed?: boolean;
	dragging?: boolean;
	detaching?: boolean;
};

export type MeasuredDraftLine = {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
	snapped: boolean;
};

export type PhaseTileLinksGeometry = {
	width: number;
	height: number;
	connections: MeasuredConnection[];
	draftLine: MeasuredDraftLine | null;
};

type LinkDragState = {
	phaseId: string;
	clientX: number;
	clientY: number;
	targetTileId: string | null;
};

type DisconnectDragState = {
	phaseId: string;
	tileId: string;
	clientX: number;
	clientY: number;
	detached: boolean;
};

type HoverTarget =
	| { kind: "phase"; phaseId: string }
	| { kind: "tile"; tileId: string }
	| { kind: "socket"; phaseId: string; tileId: string }
	| null;

type VisiblePair = {
	phaseId: string;
	phaseName: string;
	tileId: string;
	dimmed?: boolean;
};

const HOVER_CLEAR_DELAY_MS = 80;
const CLICK_DRAG_THRESHOLD_PX = 5;
const SOCKET_SPACING_PX = 20;

function findElementByDataset(
	root: HTMLElement,
	selector: string,
	key: "tileId" | "phaseLinkId",
	value: string,
): HTMLElement | null {
	const nodes = root.querySelectorAll<HTMLElement>(selector);
	for (const node of nodes) {
		if (node.dataset[key] === value) return node;
	}
	return null;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function findTileAtPoint(
	boardEl: HTMLElement,
	clientX: number,
	clientY: number,
): string | null {
	if (typeof document.elementsFromPoint !== "function") return null;
	const stack = document.elementsFromPoint(clientX, clientY);
	for (const el of stack) {
		if (!(el instanceof HTMLElement)) continue;
		const tile = el.closest<HTMLElement>(".EncounterBoard__tile[data-tile-id]");
		if (tile && boardEl.contains(tile) && tile.dataset.tileId) {
			return tile.dataset.tileId;
		}
	}
	return null;
}

function isSameGeometry(
	a: PhaseTileLinksGeometry | null,
	b: PhaseTileLinksGeometry | null,
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (a.width !== b.width || a.height !== b.height) return false;
	if (a.draftLine !== b.draftLine) {
		if (!a.draftLine || !b.draftLine) return false;
		if (
			a.draftLine.x1 !== b.draftLine.x1 ||
			a.draftLine.y1 !== b.draftLine.y1 ||
			a.draftLine.x2 !== b.draftLine.x2 ||
			a.draftLine.y2 !== b.draftLine.y2 ||
			a.draftLine.snapped !== b.draftLine.snapped
		) {
			return false;
		}
	}
	if (a.connections.length !== b.connections.length) return false;
	for (let i = 0; i < a.connections.length; i++) {
		const left = a.connections[i];
		const right = b.connections[i];
		if (
			left.key !== right.key ||
			left.phaseId !== right.phaseId ||
			left.phaseName !== right.phaseName ||
			left.tileId !== right.tileId ||
			left.x1 !== right.x1 ||
			left.y1 !== right.y1 ||
			left.x2 !== right.x2 ||
			left.y2 !== right.y2 ||
			left.dimmed !== right.dimmed ||
			left.dragging !== right.dragging ||
			left.detaching !== right.detaching
		) {
			return false;
		}
	}
	return true;
}

export function usePhaseTileLinks({
	board,
	boardRef,
	enabled,
	suspended,
	onLinkTile,
	onUnlinkTile,
}: {
	board: Board;
	boardRef: RefObject<HTMLDivElement | null>;
	enabled: boolean;
	suspended: boolean;
	onLinkTile: (phaseId: string, tileId: string) => void;
	onUnlinkTile: (phaseId: string, tileId: string) => void;
}) {
	const [hoverTarget, setHoverTargetState] = useState<HoverTarget>(null);
	const [focusedPhaseId, setFocusedPhaseId] = useState<string | null>(null);
	const [focusedSocket, setFocusedSocket] = useState<SocketRef | null>(null);
	const [linkDrag, setLinkDrag] = useState<LinkDragState | null>(null);
	const [disconnectDrag, setDisconnectDrag] = useState<DisconnectDragState | null>(null);
	const [layoutTick, setLayoutTick] = useState(0);
	const [geometry, setGeometry] = useState<PhaseTileLinksGeometry | null>(null);

	const hoveredPhaseId = hoverTarget?.kind === "phase" ? hoverTarget.phaseId : null;
	const hoveredTileId = hoverTarget?.kind === "tile" ? hoverTarget.tileId : null;
	const hoveredSocket: SocketRef | null =
		hoverTarget?.kind === "socket"
			? { phaseId: hoverTarget.phaseId, tileId: hoverTarget.tileId }
			: null;

	const hoverClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const activeDragCleanupRef = useRef<(() => void) | null>(null);
	const onLinkTileRef = useRef(onLinkTile);
	const onUnlinkTileRef = useRef(onUnlinkTile);
	onLinkTileRef.current = onLinkTile;
	onUnlinkTileRef.current = onUnlinkTile;

	const cancelHoverClear = useCallback(() => {
		if (hoverClearTimerRef.current !== null) {
			clearTimeout(hoverClearTimerRef.current);
			hoverClearTimerRef.current = null;
		}
	}, []);

	const scheduleHoverClear = useCallback((clearFn: () => void) => {
		if (hoverClearTimerRef.current !== null) {
			clearTimeout(hoverClearTimerRef.current);
		}
		hoverClearTimerRef.current = setTimeout(() => {
			hoverClearTimerRef.current = null;
			clearFn();
		}, HOVER_CLEAR_DELAY_MS);
	}, []);

	const clearHover = useCallback(() => {
		cancelHoverClear();
		setHoverTargetState(null);
	}, [cancelHoverClear]);

	const setHoveredPhaseId = useCallback(
		(phaseId: string | null) => {
			if (activeDragCleanupRef.current) return;
			if (phaseId !== null) {
				cancelHoverClear();
				setHoverTargetState({ kind: "phase", phaseId });
				return;
			}
			scheduleHoverClear(() =>
				setHoverTargetState((prev) => (prev?.kind === "phase" ? null : prev)),
			);
		},
		[cancelHoverClear, scheduleHoverClear],
	);

	const setHoveredTileId = useCallback(
		(tileId: string | null) => {
			if (activeDragCleanupRef.current) return;
			if (tileId !== null) {
				cancelHoverClear();
				setHoverTargetState({ kind: "tile", tileId });
				return;
			}
			scheduleHoverClear(() =>
				setHoverTargetState((prev) => (prev?.kind === "tile" ? null : prev)),
			);
		},
		[cancelHoverClear, scheduleHoverClear],
	);

	const setHoveredSocket = useCallback(
		(socket: SocketRef | null) => {
			if (activeDragCleanupRef.current) return;
			if (socket !== null) {
				cancelHoverClear();
				setHoverTargetState({
					kind: "socket",
					phaseId: socket.phaseId,
					tileId: socket.tileId,
				});
				return;
			}
			scheduleHoverClear(() =>
				setHoverTargetState((prev) => (prev?.kind === "socket" ? null : prev)),
			);
		},
		[cancelHoverClear, scheduleHoverClear],
	);

	useEffect(
		() => () => {
			cancelHoverClear();
			activeDragCleanupRef.current?.();
		},
		[cancelHoverClear],
	);

	useEffect(() => {
		if (!enabled || suspended) {
			activeDragCleanupRef.current?.();
			cancelHoverClear();
			setHoverTargetState(null);
			setFocusedPhaseId(null);
			setFocusedSocket(null);
		}
	}, [enabled, suspended, cancelHoverClear]);

	const hasActiveHoverOrFocus =
		hoverTarget !== null || focusedPhaseId !== null || focusedSocket !== null;

	useEffect(() => {
		if (!hasActiveHoverOrFocus) return;
		const onBlur = () => {
			cancelHoverClear();
			setHoverTargetState(null);
			setFocusedPhaseId(null);
			setFocusedSocket(null);
		};
		const onPointerDown = () => {
			setFocusedPhaseId(null);
			setFocusedSocket(null);
		};
		window.addEventListener("blur", onBlur);
		window.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
		return () => {
			window.removeEventListener("blur", onBlur);
			window.removeEventListener("pointerdown", onPointerDown, { capture: true });
		};
	}, [hasActiveHoverOrFocus, cancelHoverClear]);

	useEffect(() => {
		if (hoverTarget === null || linkDrag || disconnectDrag) return;
		const boardEl = boardRef.current;
		const onPointerMove = (e: PointerEvent) => {
			const target = e.target;
			if (!boardEl || !(target instanceof Node) || !boardEl.contains(target)) {
				clearHover();
				return;
			}
			if (
				!(target instanceof Element) ||
				!target.closest(
					".EncounterBoard__phaseItem[data-phase-id], .EncounterBoard__tile[data-tile-id], .EncounterBoard__linkSocket",
				)
			) {
				scheduleHoverClear(() => setHoverTargetState(null));
			}
		};
		document.addEventListener("pointermove", onPointerMove, { passive: true });
		return () => {
			document.removeEventListener("pointermove", onPointerMove);
		};
	}, [hoverTarget, linkDrag, disconnectDrag, boardRef, clearHover, scheduleHoverClear]);

	const customPhasesJson = JSON.stringify(
		board.phases
			.filter((p) => !SYSTEM_PHASE_IDS.has(p.id))
			.map((p) => ({ id: p.id, name: p.name, tileIds: p.tileIds })),
	);
	const customPhases = useMemo(
		() =>
			JSON.parse(customPhasesJson) as Array<{
				id: string;
				name: string;
				tileIds?: string[];
			}>,
		[customPhasesJson],
	);
	const boardLayoutSignature = `${board.cols}x${board.rows}:${board.tiles
		.map((t) => `${t.id}@${t.x},${t.y},${t.w},${t.h}`)
		.join("|")}`;

	const activeLinkedTileIds = useMemo(() => {
		const ids = new Set<string>();
		if (!enabled) return ids;
		const activePhase = customPhases.find((p) => p.id === board.active);
		if (!activePhase?.tileIds?.length) return ids;
		for (const tileId of activePhase.tileIds) ids.add(tileId);
		return ids;
	}, [enabled, customPhases, board.active]);

	const hoverLinkedTileIds = useMemo(() => {
		const ids = new Set<string>();
		if (!enabled || suspended || linkDrag || disconnectDrag) return ids;
		const targetPhaseId = hoveredPhaseId ?? focusedPhaseId;
		if (!targetPhaseId) return ids;
		const phase = customPhases.find((p) => p.id === targetPhaseId);
		if (!phase?.tileIds?.length) return ids;
		for (const tileId of phase.tileIds) ids.add(tileId);
		return ids;
	}, [enabled, suspended, linkDrag, disconnectDrag, hoveredPhaseId, focusedPhaseId, customPhases]);

	const highlightedPhaseIds = useMemo(() => {
		const ids = new Set<string>();
		if (!enabled || suspended) return ids;
		if (disconnectDrag) {
			ids.add(disconnectDrag.phaseId);
			return ids;
		}
		if (hoveredSocket) {
			ids.add(hoveredSocket.phaseId);
		}
		if (focusedSocket) {
			ids.add(focusedSocket.phaseId);
		}
		if (hoveredTileId) {
			for (const phase of customPhases) {
				if (phase.tileIds?.includes(hoveredTileId)) ids.add(phase.id);
			}
		}
		return ids;
	}, [enabled, suspended, disconnectDrag, hoveredSocket, focusedSocket, hoveredTileId, customPhases]);

	const visiblePairs = useMemo<VisiblePair[]>(() => {
		if (!enabled || suspended) return [];
		const seen = new Set<string>();
		const list: VisiblePair[] = [];
		const pushPair = (phaseId: string, phaseName: string, tileId: string, dimmed?: boolean) => {
			const key = `${phaseId}::${tileId}`;
			if (seen.has(key)) return;
			seen.add(key);
			list.push({ phaseId, phaseName, tileId, dimmed });
		};

		if (disconnectDrag) {
			const phase = customPhases.find((p) => p.id === disconnectDrag.phaseId);
			if (phase) {
				pushPair(phase.id, phase.name, disconnectDrag.tileId);
			}
			return list;
		}

		if (linkDrag) {
			const phase = customPhases.find((p) => p.id === linkDrag.phaseId);
			if (phase?.tileIds?.length) {
				for (const tileId of phase.tileIds) {
					pushPair(phase.id, phase.name, tileId, true);
				}
			}
			return list;
		}

		const matchingPhaseIds = new Set<string>();
		if (hoveredPhaseId) matchingPhaseIds.add(hoveredPhaseId);
		if (focusedPhaseId) matchingPhaseIds.add(focusedPhaseId);

		for (const phase of customPhases) {
			if (!phase.tileIds?.length) continue;
			const phaseMatch = matchingPhaseIds.has(phase.id);
			for (const tileId of phase.tileIds) {
				const tileMatch = hoveredTileId === tileId;
				const socketMatch =
					(hoveredSocket?.phaseId === phase.id && hoveredSocket.tileId === tileId) ||
					(focusedSocket?.phaseId === phase.id && focusedSocket.tileId === tileId);
				if (phaseMatch || tileMatch || socketMatch) {
					pushPair(phase.id, phase.name, tileId);
				}
			}
		}
		return list;
	}, [
		enabled,
		suspended,
		disconnectDrag,
		linkDrag,
		customPhases,
		hoveredPhaseId,
		focusedPhaseId,
		hoveredTileId,
		hoveredSocket,
		focusedSocket,
	]);

	const isOverlayActive = Boolean(enabled && !suspended && (visiblePairs.length > 0 || linkDrag));

	useEffect(() => {
		if (!isOverlayActive) return;
		const boardEl = boardRef.current;
		if (!boardEl) return;

		let rafId: number | null = null;
		const scheduleTick = () => {
			if (rafId !== null) return;
			rafId = requestAnimationFrame(() => {
				rafId = null;
				setLayoutTick((tick) => tick + 1);
			});
		};

		const gridEl = boardEl.querySelector<HTMLElement>(".EncounterBoard__grid");
		const stripEl = boardEl.querySelector<HTMLElement>(".EncounterBoard__phaseStrip");
		gridEl?.addEventListener("scroll", scheduleTick, { passive: true });
		stripEl?.addEventListener("scroll", scheduleTick, { passive: true });
		window.addEventListener("resize", scheduleTick);

		let observer: ResizeObserver | null = null;
		if (typeof ResizeObserver !== "undefined") {
			observer = new ResizeObserver(scheduleTick);
			observer.observe(boardEl);
			if (gridEl) observer.observe(gridEl);
		}

		return () => {
			if (rafId !== null) cancelAnimationFrame(rafId);
			gridEl?.removeEventListener("scroll", scheduleTick);
			stripEl?.removeEventListener("scroll", scheduleTick);
			window.removeEventListener("resize", scheduleTick);
			observer?.disconnect();
		};
	}, [isOverlayActive, boardRef]);

	useLayoutEffect(() => {
		if (!isOverlayActive) {
			setGeometry((prev) => (prev === null ? prev : null));
			return;
		}
		const boardEl = boardRef.current;
		if (!boardEl) {
			setGeometry((prev) => (prev === null ? prev : null));
			return;
		}
		const gridEl = boardEl.querySelector<HTMLElement>(".EncounterBoard__grid");
		const stripEl = boardEl.querySelector<HTMLElement>(".EncounterBoard__phaseStrip");
		const boardRect = boardEl.getBoundingClientRect();
		const gridRect = gridEl?.getBoundingClientRect() ?? boardRect;
		const stripRect = stripEl?.getBoundingClientRect() ?? boardRect;

		const getPhaseAnchor = (phaseId: string): { x: number; y: number } | null => {
			const linkBtn = findElementByDataset(
				boardEl,
				"[data-phase-link-id]",
				"phaseLinkId",
				phaseId,
			);
			if (!linkBtn) return null;
			const rect = linkBtn.getBoundingClientRect();
			const clampedX = clamp(
				rect.left + rect.width / 2,
				stripRect.left + 8,
				Math.max(stripRect.left + 8, stripRect.right - 8),
			);
			return {
				x: clampedX - boardRect.left,
				y: rect.bottom - boardRect.top,
			};
		};

		const getTileAnchor = (
			tileId: string,
			slotIndex: number,
			slotCount: number,
		): { x: number; y: number } | null => {
			const tileEl = findElementByDataset(
				boardEl,
				".EncounterBoard__tile[data-tile-id]",
				"tileId",
				tileId,
			);
			if (!tileEl) return null;
			const tileRect = tileEl.getBoundingClientRect();
			if (
				tileRect.bottom <= gridRect.top + 4 ||
				tileRect.top >= gridRect.bottom - 4 ||
				tileRect.right <= gridRect.left + 4 ||
				tileRect.left >= gridRect.right - 4
			) {
				return null;
			}
			const minX = tileRect.left + 16;
			const maxX = Math.max(minX, tileRect.right - 68);
			const centerX = tileRect.left + tileRect.width / 2;
			const offset = slotCount > 1 ? (slotIndex - (slotCount - 1) / 2) * SOCKET_SPACING_PX : 0;
			const x = clamp(centerX + offset, minX, maxX) - boardRect.left;
			const y = Math.max(gridRect.top + 2, tileRect.top + 1) - boardRect.top;
			return { x, y };
		};

		const pairsByTile = new Map<string, VisiblePair[]>();
		for (const pair of visiblePairs) {
			const bucket = pairsByTile.get(pair.tileId);
			if (bucket) bucket.push(pair);
			else pairsByTile.set(pair.tileId, [pair]);
		}

		const connections: MeasuredConnection[] = [];
		for (const [tileId, bucket] of pairsByTile) {
			bucket.forEach((pair, slotIndex) => {
				const start = getPhaseAnchor(pair.phaseId);
				if (!start) return;
				const isDisconnecting =
					disconnectDrag?.phaseId === pair.phaseId && disconnectDrag.tileId === pair.tileId;
				const end = isDisconnecting
					? {
							x: disconnectDrag.clientX - boardRect.left,
							y: disconnectDrag.clientY - boardRect.top,
						}
					: getTileAnchor(tileId, slotIndex, bucket.length);
				if (!end) return;
				connections.push({
					key: `${pair.phaseId}::${pair.tileId}`,
					phaseId: pair.phaseId,
					phaseName: pair.phaseName,
					tileId: pair.tileId,
					x1: start.x,
					y1: start.y,
					x2: end.x,
					y2: end.y,
					dimmed: pair.dimmed,
					dragging: isDisconnecting,
					detaching: isDisconnecting ? disconnectDrag.detached : false,
				});
			});
		}

		let draftLine: MeasuredDraftLine | null = null;
		if (linkDrag) {
			const start = getPhaseAnchor(linkDrag.phaseId);
			if (start) {
				const snappedEnd = linkDrag.targetTileId
					? getTileAnchor(linkDrag.targetTileId, 0, 1)
					: null;
				const end = snappedEnd ?? {
					x: linkDrag.clientX - boardRect.left,
					y: linkDrag.clientY - boardRect.top,
				};
				draftLine = {
					x1: start.x,
					y1: start.y,
					x2: end.x,
					y2: end.y,
					snapped: Boolean(snappedEnd),
				};
			}
		}

		if (connections.length === 0 && !draftLine) {
			setGeometry((prev) => (prev === null ? prev : null));
			return;
		}
		const nextGeometry: PhaseTileLinksGeometry = {
			width: Math.max(1, Math.round(boardRect.width)),
			height: Math.max(1, Math.round(boardRect.height)),
			connections,
			draftLine,
		};
		setGeometry((prev) => (isSameGeometry(prev, nextGeometry) ? prev : nextGeometry));
	}, [
		isOverlayActive,
		boardRef,
		visiblePairs,
		linkDrag,
		disconnectDrag,
		layoutTick,
		boardLayoutSignature,
	]);

	const startLinkDrag = useCallback(
		(event: ReactPointerEvent<HTMLButtonElement>, phaseId: string) => {
			if (event.button !== 0 || !enabled || suspended || activeDragCleanupRef.current) return;
			const boardEl = boardRef.current;
			if (!boardEl) return;
			event.preventDefault();
			event.stopPropagation();
			cancelHoverClear();
			setHoverTargetState(null);
			setFocusedPhaseId(null);
			setFocusedSocket(null);

			const { pointerId } = event;
			let currentTargetTileId = findTileAtPoint(boardEl, event.clientX, event.clientY);
			setLinkDrag({
				phaseId,
				clientX: event.clientX,
				clientY: event.clientY,
				targetTileId: currentTargetTileId,
			});

			const cleanup = () => {
				window.removeEventListener("pointermove", onMove);
				window.removeEventListener("pointerup", onUp);
				window.removeEventListener("pointercancel", onCancel);
				window.removeEventListener("keydown", onKeyDown);
				activeDragCleanupRef.current = null;
				setLinkDrag(null);
			};

			const onMove = (e: PointerEvent) => {
				if (e.pointerId !== pointerId) return;
				currentTargetTileId = findTileAtPoint(boardEl, e.clientX, e.clientY);
				setLinkDrag({
					phaseId,
					clientX: e.clientX,
					clientY: e.clientY,
					targetTileId: currentTargetTileId,
				});
			};

			const onUp = (e: PointerEvent) => {
				if (e.pointerId !== pointerId) return;
				const finalTarget = findTileAtPoint(boardEl, e.clientX, e.clientY);
				cleanup();
				if (finalTarget) {
					onLinkTileRef.current(phaseId, finalTarget);
					setHoverTargetState({ kind: "tile", tileId: finalTarget });
				} else {
					setHoverTargetState(null);
				}
			};

			const onCancel = (e: PointerEvent) => {
				if (e.pointerId !== pointerId) return;
				cleanup();
				setHoverTargetState(null);
			};

			const onKeyDown = (e: KeyboardEvent) => {
				if (e.key === "Escape") {
					e.preventDefault();
					cleanup();
					setHoverTargetState(null);
				}
			};

			activeDragCleanupRef.current = cleanup;
			window.addEventListener("pointermove", onMove);
			window.addEventListener("pointerup", onUp);
			window.addEventListener("pointercancel", onCancel);
			window.addEventListener("keydown", onKeyDown);
		},
		[enabled, suspended, boardRef, cancelHoverClear],
	);

	const startSocketInteraction = useCallback(
		(event: ReactPointerEvent<HTMLButtonElement>, phaseId: string, tileId: string) => {
			if (event.button !== 0 || !enabled || activeDragCleanupRef.current) return;
			const boardEl = boardRef.current;
			if (!boardEl) return;
			event.preventDefault();
			event.stopPropagation();
			cancelHoverClear();
			setHoverTargetState(null);
			setFocusedPhaseId(null);
			setFocusedSocket(null);

			const { pointerId } = event;
			const startX = event.clientX;
			const startY = event.clientY;
			const socketRect = event.currentTarget.getBoundingClientRect();
			const anchorClientX = socketRect.left + socketRect.width / 2;
			const anchorClientY = socketRect.top + socketRect.height / 2;
			const tileEl = findElementByDataset(
				boardEl,
				".EncounterBoard__tile[data-tile-id]",
				"tileId",
				tileId,
			);
			const tileRect = tileEl?.getBoundingClientRect() ?? socketRect;

			let dragging = false;
			let maxMove = 0;
			let detached = false;

			const cleanup = () => {
				window.removeEventListener("pointermove", onMove);
				window.removeEventListener("pointerup", onUp);
				window.removeEventListener("pointercancel", onCancel);
				window.removeEventListener("keydown", onKeyDown);
				activeDragCleanupRef.current = null;
				setDisconnectDrag(null);
			};

			const onMove = (e: PointerEvent) => {
				if (e.pointerId !== pointerId) return;
				const move = Math.hypot(e.clientX - startX, e.clientY - startY);
				if (move > maxMove) maxMove = move;
				if (!dragging && move < CLICK_DRAG_THRESHOLD_PX) return;
				dragging = true;
				detached = isDisconnectDetached(
					e.clientX,
					e.clientY,
					anchorClientX,
					anchorClientY,
					tileRect,
				);
				setDisconnectDrag({
					phaseId,
					tileId,
					clientX: e.clientX,
					clientY: e.clientY,
					detached,
				});
			};

			const onUp = (e: PointerEvent) => {
				if (e.pointerId !== pointerId) return;
				const shouldUnlink = !dragging || detached;
				cleanup();
				setHoverTargetState(null);
				setFocusedPhaseId(null);
				setFocusedSocket(null);
				if (shouldUnlink) {
					onUnlinkTileRef.current(phaseId, tileId);
				}
			};

			const onCancel = (e: PointerEvent) => {
				if (e.pointerId !== pointerId) return;
				cleanup();
				setHoverTargetState(null);
				setFocusedPhaseId(null);
				setFocusedSocket(null);
			};

			const onKeyDown = (e: KeyboardEvent) => {
				if (e.key === "Escape") {
					e.preventDefault();
					cleanup();
					setHoverTargetState(null);
					setFocusedPhaseId(null);
					setFocusedSocket(null);
				}
			};

			activeDragCleanupRef.current = cleanup;
			window.addEventListener("pointermove", onMove);
			window.addEventListener("pointerup", onUp);
			window.addEventListener("pointercancel", onCancel);
			window.addEventListener("keydown", onKeyDown);
		},
		[enabled, boardRef, cancelHoverClear],
	);

	const unlinkByKeyboard = useCallback(
		(phaseId: string, tileId: string) => {
			cancelHoverClear();
			setHoverTargetState(null);
			setFocusedSocket(null);
			onUnlinkTileRef.current(phaseId, tileId);
		},
		[cancelHoverClear],
	);

	return {
		geometry,
		activeLinkedTileIds,
		hoverLinkedTileIds,
		highlightedPhaseIds,
		linkingPhaseId: linkDrag?.phaseId ?? null,
		linkTargetTileId: linkDrag?.targetTileId ?? null,
		isDisconnecting: Boolean(disconnectDrag),
		clearHover,
		setHoveredPhaseId,
		setHoveredTileId,
		setHoveredSocket,
		setFocusedPhaseId,
		setFocusedSocket,
		startLinkDrag,
		startSocketInteraction,
		unlinkByKeyboard,
	};
}

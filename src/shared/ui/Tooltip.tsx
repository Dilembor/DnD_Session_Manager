import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import "../../assets/components/Tooltip.css";
import { classNames } from "../lib/index.js";
import {
	calculateTooltipPosition,
	cancelOtherTooltipTimeouts,
	closeAllTooltips,
	getActiveTooltipId,
	isAncestorTooltip,
	removeTooltipParent,
	removeTooltipTimeoutController,
	setActiveTooltip,
	setTooltipParent,
	setTooltipTimeoutController,
	subscribeActiveTooltip,
	type TooltipId,
	type TooltipPosition,
} from "./tooltipModel.ts";

const CLOSE_DELAY = 90;

export interface TooltipProps {
	content: ReactNode;
	children: ReactNode;
	delay?: number;
	disabled?: boolean;
	className?: string;
	anchorElement?: Element | null;
	interactive?: boolean;
	openOnClick?: boolean;
}

function containsNode(parent: Node | null, child: Node | null): boolean {
	if (!parent || !child) return false;
	return parent === child || parent.contains(child);
}

function isDraggableListDragging(): boolean {
	return Boolean(
		document.body?.classList.contains("prm_draggable_list_dragging") ||
		document.body?.classList.contains("prm_draggable_list_pressing"),
	);
}


function findParentTooltipId(
	element: HTMLElement | null,
	selfId: TooltipId,
): TooltipId | null {
	if (!element?.parentElement) return null;
	let parent = element.parentElement.closest<HTMLElement>("[data-tooltip-id]");
	while (parent && parent.dataset.tooltipId === selfId) {
		parent =
			parent.parentElement?.closest<HTMLElement>("[data-tooltip-id]") || null;
	}
	return parent?.dataset.tooltipId || null;
}

function matchesHover(element: Element | null): boolean {
	if (!element) return false;
	try {
		return element.matches(":hover");
	} catch {
		return false;
	}
}

function hasHoveredDescendant(ancestorId: TooltipId): boolean {
	try {
		const hoveredElements = document.querySelectorAll<HTMLElement>(
			"[data-tooltip-id]:hover",
		);
		for (const el of hoveredElements) {
			const id = el.dataset.tooltipId;
			if (id && isAncestorTooltip(ancestorId, id)) {
				return true;
			}
		}
	} catch {
		return false;
	}
	return false;
}

export default function Tooltip({
	content,
	children,
	delay = 160,
	disabled = false,
	className,
	anchorElement = null,
	interactive = false,
	openOnClick = false,
}: TooltipProps) {
	const tooltipIdRef = useRef(`tooltip-${Math.random().toString(36).slice(2)}`);
	const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const parentTooltipIdRef = useRef<TooltipId | null>(null);
	const triggerRef = useRef<HTMLSpanElement | null>(null);
	const triggerActiveRef = useRef(false);
	const tooltipRef = useRef<HTMLDivElement | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [isOpen, setIsOpen] = useState(false);
	const [activeId, setActiveId] = useState<TooltipId | null>(
		getActiveTooltipId(),
	);
	const [position, setPosition] = useState<TooltipPosition>({
		top: 0,
		left: 0,
		ready: false,
	});

	const hasContent = Boolean(content);

	const closeTooltip = useCallback(() => {
		if (timerRef.current) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
		if (closeTimerRef.current) {
			clearTimeout(closeTimerRef.current);
			closeTimerRef.current = null;
		}
		setIsOpen(false);
		if (getActiveTooltipId() === tooltipIdRef.current) {
			setActiveTooltip(parentTooltipIdRef.current || null);
		}
	}, []);

	const cancelOpenTooltip = useCallback(() => {
		if (timerRef.current) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}, []);

	const scheduleCloseTooltip = useCallback(() => {
		if (openOnClick) return;
		triggerActiveRef.current = false;
		if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
		closeTimerRef.current = setTimeout(() => {
			const focused = document.activeElement;
			if (
				containsNode(triggerRef.current, focused) ||
				(interactive && containsNode(tooltipRef.current, focused))
			) {
				return;
			}
			if (
				matchesHover(triggerRef.current) ||
				(interactive && matchesHover(tooltipRef.current)) ||
				(anchorElement && matchesHover(anchorElement))
			) {
				return;
			}
			if (hasHoveredDescendant(tooltipIdRef.current)) {
				return;
			}
			closeTooltip();
		}, CLOSE_DELAY);
	}, [anchorElement, closeTooltip, interactive, openOnClick]);

	const cancelCloseTooltip = useCallback(() => {
		if (closeTimerRef.current) {
			clearTimeout(closeTimerRef.current);
			closeTimerRef.current = null;
		}
	}, []);

	const showTooltip = useCallback(() => {
		const parentId = findParentTooltipId(
			triggerRef.current,
			tooltipIdRef.current,
		);
		parentTooltipIdRef.current = parentId;
		setTooltipParent(tooltipIdRef.current, parentId);
		setPosition((prev) => ({ ...prev, ready: false }));
		setIsOpen(true);
		setActiveTooltip(tooltipIdRef.current);
		timerRef.current = null;
	}, []);

	const openTooltip = useCallback(() => {
		if (disabled || !hasContent || isDraggableListDragging()) return;
		cancelOpenTooltip();
		cancelCloseTooltip();
		cancelOtherTooltipTimeouts(tooltipIdRef.current);
		timerRef.current = setTimeout(() => {
			showTooltip();
		}, delay);
	}, [
		cancelCloseTooltip,
		cancelOpenTooltip,
		delay,
		disabled,
		hasContent,
		showTooltip,
	]);

	const handleTriggerEnter = () => {
		if (openOnClick) return;
		if (isDraggableListDragging()) {
			closeTooltip();
			return;
		}
		triggerActiveRef.current = true;
		cancelOtherTooltipTimeouts(tooltipIdRef.current);
		openTooltip();
	};

	const handleTooltipEnter = () => {
		cancelOtherTooltipTimeouts(tooltipIdRef.current);
		cancelCloseTooltip();
	};

	useEffect(() => {
		if (disabled || !hasContent) closeTooltip();
	}, [closeTooltip, disabled, hasContent]);

	useEffect(() => {
		if (
			!triggerActiveRef.current ||
			isOpen ||
			disabled ||
			!hasContent ||
			isDraggableListDragging()
		)
			return;
		if (timerRef.current) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
		if (closeTimerRef.current) {
			clearTimeout(closeTimerRef.current);
			closeTimerRef.current = null;
		}
		cancelOtherTooltipTimeouts(tooltipIdRef.current);
		timerRef.current = setTimeout(() => {
			showTooltip();
		}, delay);
	}, [content, delay, disabled, hasContent, isOpen, showTooltip]);

	useEffect(() => {
		if (!isOpen) return;
		if (!activeId || activeId === tooltipIdRef.current) return;
		if (isAncestorTooltip(tooltipIdRef.current, activeId)) return;
		closeTooltip();
	}, [activeId, closeTooltip, isOpen]);

	useLayoutEffect(() => {
		const anchor = anchorElement || triggerRef.current;
		if (!isOpen || !anchor || !tooltipRef.current) return;
		const triggerRect = anchor.getBoundingClientRect();
		const tooltipRect = tooltipRef.current.getBoundingClientRect();
		setPosition(
			calculateTooltipPosition(
				triggerRect,
				tooltipRect,
				window.innerWidth,
				window.innerHeight,
			),
		);
	}, [isOpen, content, anchorElement]);

	useEffect(() => {
		if (!isOpen) return;
		const handleReposition = () => {
			const anchor = anchorElement || triggerRef.current;
			if (!anchor || !tooltipRef.current) return;
			const triggerRect = anchor.getBoundingClientRect();
			const tooltipRect = tooltipRef.current.getBoundingClientRect();
			setPosition(
				calculateTooltipPosition(
					triggerRect,
					tooltipRect,
					window.innerWidth,
					window.innerHeight,
				),
			);
		};

		window.addEventListener("scroll", handleReposition, true);
		window.addEventListener("resize", handleReposition);
		return () => {
			window.removeEventListener("scroll", handleReposition, true);
			window.removeEventListener("resize", handleReposition);
		};
	}, [isOpen, anchorElement]);

	useEffect(() => {
		if (!isOpen) return;
		if (openOnClick) {
			const dismiss = (event: PointerEvent) => {
				if (event.target instanceof Node && !containsNode(triggerRef.current, event.target) && !containsNode(tooltipRef.current, event.target)) closeTooltip();
			};
			document.addEventListener("pointerdown", dismiss, true);
			return () => document.removeEventListener("pointerdown", dismiss, true);
		}
		const handlePointerMove = (event: PointerEvent) => {
			if (isDraggableListDragging()) {
				closeTooltip();
				return;
			}

			const trigger = triggerRef.current;
			const anchor = anchorElement;
			const hoveredElement = document.elementFromPoint(
				event.clientX,
				event.clientY,
			);
			const isOverTrigger = containsNode(trigger, hoveredElement);
			const isOverAnchor = anchor && containsNode(anchor, hoveredElement);
			const isOverTooltip =
				interactive && containsNode(tooltipRef.current, hoveredElement);
			const hoveredTooltipContainer =
				hoveredElement?.closest<HTMLElement>("[data-tooltip-id]");
			const hoveredTooltipId = hoveredTooltipContainer?.dataset.tooltipId;
			const isOverDescendant = hoveredTooltipId
				? isAncestorTooltip(tooltipIdRef.current, hoveredTooltipId)
				: false;

			if (
				!isOverTrigger &&
				!isOverAnchor &&
				!isOverTooltip &&
				!isOverDescendant
			) {
				scheduleCloseTooltip();
			} else {
				cancelCloseTooltip();
			}
		};

		document.addEventListener("pointermove", handlePointerMove, true);
		return () => {
			document.removeEventListener("pointermove", handlePointerMove, true);
		};
	}, [
		anchorElement,
		cancelCloseTooltip,
		closeTooltip,
		interactive,
		openOnClick,
		isOpen,
		scheduleCloseTooltip,
	]);

	useEffect(() => {
		const tooltipId = tooltipIdRef.current;
		const handleDragModeChange = (event: Event) => {
			const dragEvent = event as CustomEvent<{ enabled?: boolean }>;
			if (dragEvent.detail?.enabled) closeAllTooltips();
		};
		window.addEventListener(
			"prm-draggable-list-drag-mode",
			handleDragModeChange,
		);
		return () => {
			window.removeEventListener(
				"prm-draggable-list-drag-mode",
				handleDragModeChange,
			);
			if (timerRef.current) clearTimeout(timerRef.current);
			if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
			removeTooltipParent(tooltipId);
			if (getActiveTooltipId() === tooltipId) {
				setActiveTooltip(parentTooltipIdRef.current || null);
			}
		};
	}, []);

	useEffect(() => {
		const tooltipId = tooltipIdRef.current;
		const unsubscribe = subscribeActiveTooltip(setActiveId);
		setTooltipTimeoutController(tooltipId, {
			cancelOpen: cancelOpenTooltip,
			cancelClose: cancelCloseTooltip,
			close: closeTooltip,
		});
		return () => {
			unsubscribe();
			removeTooltipTimeoutController(tooltipId);
			if (getActiveTooltipId() === tooltipId) {
				setActiveTooltip(parentTooltipIdRef.current || null);
			}
		};
	}, [cancelCloseTooltip, cancelOpenTooltip, closeTooltip]);

	return (
		<>
			<span
				data-tooltip-id={tooltipIdRef.current}
				ref={triggerRef}
				onClickCapture={openOnClick ? () => {
					if (isOpen) closeTooltip();
					else if (!disabled && hasContent && !isDraggableListDragging()) showTooltip();
				} : undefined}
				onMouseEnter={handleTriggerEnter}
				onMouseLeave={scheduleCloseTooltip}
				onBlur={scheduleCloseTooltip}
				onFocus={handleTriggerEnter}
				onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); triggerActiveRef.current = false; closeTooltip(); } }}
				className={classNames("Tooltip__trigger", className)}
			>
				{children}
			</span>
			{isOpen && hasContent
				? createPortal(
						<div
							ref={tooltipRef}
							data-modal-owner={openOnClick ? triggerRef.current?.closest(".Modal__card")?.id : undefined}
							onPointerDown={openOnClick ? (event) => event.stopPropagation() : undefined}
							data-tooltip-id={tooltipIdRef.current}
							className={classNames("Tooltip", interactive && "Tooltip__interactive")}
							tabIndex={interactive ? 0 : undefined}
							onMouseEnter={handleTooltipEnter}
							onMouseLeave={scheduleCloseTooltip}
							onFocus={cancelCloseTooltip}
							onBlur={scheduleCloseTooltip}
							onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); triggerActiveRef.current = false; closeTooltip(); } }}
							style={{
								top: `${position.top}px`,
								left: `${position.left}px`,
								visibility: position.ready ? "visible" : "hidden",
							}}
						>
							{content}
						</div>,
						document.body,
					)
				: null}
		</>
	);
}

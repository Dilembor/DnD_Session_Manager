export type RectBounds = {
	left: number;
	right: number;
	top: number;
	bottom: number;
};

/**
 * Builds a smooth cubic Bezier path between a phase pill anchor and a board tile
 * or pointer position. Keeps control points monotonic along Y so the curve never
 * loops back over itself.
 */
export function buildSmoothConnectorPath(
	x1: number,
	y1: number,
	x2: number,
	y2: number,
): string {
	const dy = y2 - y1;
	if (dy >= 0) {
		const bend = Math.min(160, Math.max(dy * 0.55, Math.min(dy * 0.9, 36)));
		return `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`;
	}
	const bend = Math.min(120, Math.abs(dy) * 0.5);
	return `M ${x1} ${y1} C ${x1} ${y1 - bend}, ${x2} ${y2 + bend}, ${x2} ${y2}`;
}

/**
 * Determines whether a dragged tile link socket has been pulled far enough from
 * its tile anchor to disconnect on release.
 */
export function isDisconnectDetached(
	clientX: number,
	clientY: number,
	anchorClientX: number,
	anchorClientY: number,
	tileRect: RectBounds,
): boolean {
	const dist = Math.hypot(clientX - anchorClientX, clientY - anchorClientY);
	const outsideTile =
		clientX < tileRect.left - 4 ||
		clientX > tileRect.right + 4 ||
		clientY < tileRect.top - 10 ||
		clientY > tileRect.bottom + 4;
	return dist >= 28 || (outsideTile && dist >= 16);
}

import type { PointerEvent as ReactPointerEvent } from "react";
import { lang } from "../../../../shared/lib/index.js";
import { Tooltip } from "../../../../shared/ui/index.js";
import { buildSmoothConnectorPath } from "../../model/phaseTileLinkGeometry.ts";
import type {
	PhaseTileLinksGeometry,
	SocketRef,
} from "../../model/usePhaseTileLinks.ts";

type Props = {
	geometry: PhaseTileLinksGeometry | null;
	onSocketPointerDown: (
		event: ReactPointerEvent<HTMLButtonElement>,
		phaseId: string,
		tileId: string,
	) => void;
	onSocketKeyboardUnlink: (phaseId: string, tileId: string) => void;
	onSocketHoverChange: (socket: SocketRef | null) => void;
	onSocketFocusChange: (socket: SocketRef | null) => void;
};

export function PhaseTileLinksOverlay({
	geometry,
	onSocketPointerDown,
	onSocketKeyboardUnlink,
	onSocketHoverChange,
	onSocketFocusChange,
}: Props) {
	if (!geometry || (geometry.connections.length === 0 && !geometry.draftLine)) {
		return null;
	}

	const { width, height, connections, draftLine } = geometry;

	return (
		<div className="EncounterBoard__linksOverlay">
			<svg
				className="EncounterBoard__linksSvg"
				width={width}
				height={height}
				viewBox={`0 0 ${width} ${height}`}
				aria-hidden="true"
			>
				{connections.map((c) => (
					<g key={c.key}>
						<path
							className={
								"EncounterBoard__linkPath" +
								(c.dimmed ? " is_dimmed" : "") +
								(c.detaching ? " is_detaching" : "")
							}
							d={buildSmoothConnectorPath(c.x1, c.y1, c.x2, c.y2)}
						/>
						<circle
							className={
								"EncounterBoard__linkOrigin" +
								(c.dimmed ? " is_dimmed" : "") +
								(c.detaching ? " is_detaching" : "")
							}
							cx={c.x1}
							cy={c.y1}
							r={3.5}
						/>
					</g>
				))}
				{draftLine && (
					<g>
						<path
							className={
								"EncounterBoard__linkPath is_dragging" +
								(draftLine.snapped ? " is_snapped" : "")
							}
							d={buildSmoothConnectorPath(
								draftLine.x1,
								draftLine.y1,
								draftLine.x2,
								draftLine.y2,
							)}
						/>
						<circle
							className="EncounterBoard__linkOrigin is_dragging"
							cx={draftLine.x1}
							cy={draftLine.y1}
							r={4}
						/>
						<circle
							className={
								"EncounterBoard__linkTargetDot" + (draftLine.snapped ? " is_snapped" : "")
							}
							cx={draftLine.x2}
							cy={draftLine.y2}
							r={draftLine.snapped ? 6.5 : 4.5}
						/>
					</g>
				)}
			</svg>
			{connections
				.filter((c) => !c.dimmed)
				.map((c) => (
					<div
						key={`socket:${c.key}`}
						className="EncounterBoard__linkSocketAnchor"
						style={{ left: c.x2, top: c.y2 }}
					>
						<Tooltip
							content={lang.t("Click or drag away to unlink from {name}", { name: c.phaseName })}
							disabled={Boolean(c.dragging)}
							className="EncounterBoard__linkSocketTrigger"
						>
							<button
								type="button"
								className={
									"EncounterBoard__linkSocket" +
									(c.dragging ? " is_dragging" : "") +
									(c.detaching ? " is_detaching" : "")
								}
								aria-label={lang.t("Disconnect from phase {name}", { name: c.phaseName })}
								onPointerDown={(e) => onSocketPointerDown(e, c.phaseId, c.tileId)}
								onClick={(e) => {
									if (e.detail === 0) onSocketKeyboardUnlink(c.phaseId, c.tileId);
								}}
								onPointerEnter={() =>
									onSocketHoverChange({ phaseId: c.phaseId, tileId: c.tileId })
								}
								onPointerLeave={() => onSocketHoverChange(null)}
								onFocus={() => onSocketFocusChange({ phaseId: c.phaseId, tileId: c.tileId })}
								onBlur={() => onSocketFocusChange(null)}
							>
								<span className="EncounterBoard__linkSocketDot" aria-hidden="true" />
								<span className="EncounterBoard__linkSocketClose" aria-hidden="true">
									×
								</span>
							</button>
						</Tooltip>
					</div>
				))}
		</div>
	);
}

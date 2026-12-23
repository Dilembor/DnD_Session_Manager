import { useCallback, useMemo, useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { CSSProperties } from "react";
import {
	Background,
	BackgroundVariant,
	Controls,
	ViewportPortal,
	ReactFlow,
	useReactFlow,
	useStore,
	useViewport,
	type AriaLabelConfig,
	type Edge,
	type Node,
	type NodeChange,
	type NodeTypes,
	type OnNodeDrag,
	type ReactFlowInstance,
} from "@xyflow/react";

import type {
	CampaignGraphGroupingMode,
	CampaignGraphPositions,
} from "../../graph.js";
import {
	getCampaignGraphMiniMapBounds,
	getCampaignGraphMiniMapNodeSize,
	getCampaignGraphOrbitRings,
	type CampaignGraphOrbitRingPresentation,
} from "../../model/campaignGraphPresentation.ts";
import { lang } from "../../../../shared/lib/index.js";

export interface CampaignGraphCanvasNodeData extends Record<string, unknown> {
	color?: string;
	graphNode?: { type?: string };
}

export type CampaignGraphFlowNode<
	Data extends CampaignGraphCanvasNodeData = CampaignGraphCanvasNodeData,
> = Node<Data, "campaignGraphNode">;

export type CampaignGraphFlowEdge = Edge;

type GraphCssProperties = CSSProperties & Record<`--${string}`, string | number>;

interface CampaignGraphCanvasProps<Data extends CampaignGraphCanvasNodeData> {
	layoutPositions: CampaignGraphPositions;
	groupingMode?: CampaignGraphGroupingMode;
	error: string;
	isLoading: boolean;
	visibleNodeCount: number;
	query: string;
	flowNodes: CampaignGraphFlowNode<Data>[];
	flowEdges: CampaignGraphFlowEdge[];
	nodeTypes: NodeTypes;
	onInit: (
		instance: ReactFlowInstance<CampaignGraphFlowNode<Data>, CampaignGraphFlowEdge>,
	) => void;
	onNodesChange: (changes: NodeChange<CampaignGraphFlowNode<Data>>[]) => void;
	onNodeSelect: (nodeId: string) => void;
	onNodeOpen: (nodeId: string) => void;
	onNodeHover: (nodeId: string | null) => void;
	onNodeDragStop: OnNodeDrag<CampaignGraphFlowNode<Data>>;
	onPaneClick: () => void;
	ariaLabelConfig: Partial<AriaLabelConfig>;
	colorMode: "dark" | "light";
}

function CampaignGraphMiniMap<Data extends CampaignGraphCanvasNodeData>({
	nodes,
}: {
	nodes: CampaignGraphFlowNode<Data>[];
}) {
	const svgRef = useRef<SVGSVGElement>(null);
	const activePointerRef = useRef<number | null>(null);
	const { setCenter } = useReactFlow<
		CampaignGraphFlowNode<Data>,
		CampaignGraphFlowEdge
	>();
	const viewport = useViewport();
	const flowWidth = useStore((state) => state.width);
	const flowHeight = useStore((state) => state.height);
	const bounds = useMemo(() => getCampaignGraphMiniMapBounds(nodes), [nodes]);

	// Panning changes the viewport mask, but the marker layer stays in graph coordinates.
	const markers = useMemo(() => (
		<g>
			{nodes.filter((node) => !node.hidden).map((node) => {
				const { width, height } = getCampaignGraphMiniMapNodeSize(node);
				return (
					<rect
						key={node.id}
						x={node.position.x - width / 2}
						y={node.position.y - height / 2}
						width={width}
						height={height}
						rx={10}
						fill={node.data?.color || "var(--muted)"}
					/>
				);
			})}
		</g>
	), [nodes]);

	const moveViewport = useCallback((event: ReactPointerEvent<SVGSVGElement>) => {
		if (!bounds || !svgRef.current) return;
		const transform = svgRef.current.getScreenCTM();
		if (!transform) return;
		const point = svgRef.current.createSVGPoint();
		point.x = event.clientX;
		point.y = event.clientY;
		const graphPoint = point.matrixTransform(transform.inverse());
		setCenter(graphPoint.x, graphPoint.y, { zoom: viewport.zoom, duration: 0 });
	}, [bounds, setCenter, viewport.zoom]);

	if (!bounds) return null;

	const viewportRect = {
		x: -viewport.x / viewport.zoom,
		y: -viewport.y / viewport.zoom,
		width: flowWidth / viewport.zoom,
		height: flowHeight / viewport.zoom,
	};
	const maskX = Math.max(bounds.x, viewportRect.x);
	const maskY = Math.max(bounds.y, viewportRect.y);
	const maskRight = Math.min(bounds.x + bounds.width, viewportRect.x + viewportRect.width);
	const maskBottom = Math.min(bounds.y + bounds.height, viewportRect.y + viewportRect.height);
	const hasVisibleViewport = maskRight > maskX && maskBottom > maskY;

	return (
		<div className="react-flow__panel bottom right react-flow__minimap CampaignNotesGraph__miniMap nopan nowheel">
			<svg
				ref={svgRef}
				className="CampaignNotesGraph__miniMapSvg"
				viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`}
				preserveAspectRatio="xMidYMid meet"
				aria-label={lang.t("Graph minimap")}
				onPointerDown={(event) => {
					activePointerRef.current = event.pointerId;
					event.currentTarget.setPointerCapture(event.pointerId);
					moveViewport(event);
				}}
				onPointerMove={(event) => {
					if (activePointerRef.current === event.pointerId) moveViewport(event);
				}}
				onPointerUp={(event) => {
					if (activePointerRef.current === event.pointerId) activePointerRef.current = null;
				}}
			>
				{markers}
				{hasVisibleViewport && (
					<>
						<path
							className="CampaignNotesGraph__miniMapMask"
							fillRule="evenodd"
							d={`M ${bounds.x} ${bounds.y} h ${bounds.width} v ${bounds.height} h ${-bounds.width} Z M ${maskX} ${maskY} h ${maskRight - maskX} v ${maskBottom - maskY} h ${maskX - maskRight} Z`}
						/>
						<rect
							className="CampaignNotesGraph__miniMapViewport"
							x={maskX}
							y={maskY}
							width={maskRight - maskX}
							height={maskBottom - maskY}
						/>
					</>
				)}
			</svg>
		</div>
	);
}

function GroupBackgrounds({
	nodes,
	positions,
	groupingMode = "default",
}: {
	nodes: CampaignGraphFlowNode[];
	positions: CampaignGraphPositions;
	groupingMode?: CampaignGraphGroupingMode;
}) {
	if (groupingMode === "planetary") return null;
	const isEntityGroup = ["locations", "npc", "characters"].includes(groupingMode);
	const nodeColorById = new Map<string, string>();
	for (const node of nodes) {
		if (node.data?.color) nodeColorById.set(node.id, node.data.color);
	}
	const groups = new Map<
		string,
		{ left: number; top: number; right: number; bottom: number; color?: string }
	>();
	for (const node of nodes) {
		const group = (node.position as { group?: string }).group ?? positions[node.id]?.group;
		if (!group || node.hidden) continue;
		const { width, height } = getCampaignGraphMiniMapNodeSize(node);
		const { x, y } = node.position;
		const previous = groups.get(group);
		groups.set(group, {
			left: Math.min(previous?.left ?? Infinity, x - width / 2 - 22),
			top: Math.min(previous?.top ?? Infinity, y - height / 2 - 22),
			right: Math.max(previous?.right ?? -Infinity, x + width / 2 + 22),
			bottom: Math.max(previous?.bottom ?? -Infinity, y + height / 2 + 22),
			color: previous?.color ?? nodeColorById.get(group),
		});
	}
	return (
		<ViewportPortal>
			{[...groups].map(([id, bounds]) => (
				<div
					key={id}
					aria-hidden="true"
					className={
						isEntityGroup
							? "CampaignNotesGraph__groupBackground is_entity_group"
							: "CampaignNotesGraph__groupBackground"
					}
					style={
						{
							left: bounds.left,
							top: bounds.top,
							width: bounds.right - bounds.left,
							height: bounds.bottom - bounds.top,
							...(isEntityGroup && bounds.color
								? { "--group-color": bounds.color }
								: {}),
						} as GraphCssProperties
					}
				/>
			))}
		</ViewportPortal>
	);
}

function getOrbitRingLabel(ring: CampaignGraphOrbitRingPresentation): string {
	if (ring.kind === "mentions") {
		return ring.weight === 1
			? lang.t("1 mention")
			: lang.t("{count} mentions", { count: ring.weight });
	}
	if (ring.kind === "structural") return lang.t("Direct structure");
	if (ring.kind === "indirect") return lang.t("Indirect links");
	return lang.t("Other nodes");
}

function OrbitRings({
	nodes,
	positions,
	groupingMode = "default",
}: {
	nodes: CampaignGraphFlowNode[];
	positions: CampaignGraphPositions;
	groupingMode?: CampaignGraphGroupingMode;
}) {
	const rings = useMemo(() => {
		if (groupingMode !== "planetary") return [];
		return getCampaignGraphOrbitRings(nodes, positions);
	}, [groupingMode, nodes, positions]);

	if (groupingMode !== "planetary") return null;

	const maxRadius = rings.reduce((max, ring) => Math.max(max, ring.radius), 240) + 40;
	const size = maxRadius * 2;

	return (
		<ViewportPortal>
			<svg
				aria-hidden="true"
				className="CampaignNotesGraph__orbitSvg"
				width={size}
				height={size}
				viewBox={`${-maxRadius} ${-maxRadius} ${size} ${size}`}
				style={{ left: -maxRadius, top: -maxRadius }}
			>
				<circle
					cx={0}
					cy={0}
					r={138}
					className="CampaignNotesGraph__orbitCenterHalo"
				/>
				{rings.map((ring) => (
					<circle
						key={ring.ring}
						cx={0}
						cy={0}
						r={ring.radius}
						className={`CampaignNotesGraph__orbitCircle is_${ring.kind}`}
					/>
				))}
			</svg>
			{rings.map((ring) => (
				<div
					key={`label-${ring.ring}`}
					aria-hidden="true"
					className={`CampaignNotesGraph__orbitLabel is_${ring.kind}`}
					style={{ left: 0, top: -ring.radius }}
				>
					{getOrbitRingLabel(ring)}
				</div>
			))}
		</ViewportPortal>
	);
}

export function CampaignGraphCanvas<Data extends CampaignGraphCanvasNodeData>({
	layoutPositions,
	groupingMode = "default",
	error,
	isLoading,
	visibleNodeCount,
	query,
	flowNodes,
	flowEdges,
	nodeTypes,
	onInit,
	onNodesChange,
	onNodeSelect,
	onNodeOpen,
	onNodeHover,
	onNodeDragStop,
	onPaneClick,
	ariaLabelConfig,
	colorMode,
}: CampaignGraphCanvasProps<Data>) {
	const movingRef = useRef(false);
	const handleMoveStart = useCallback(() => {
		movingRef.current = true;
		onNodeHover(null);
	}, [onNodeHover]);
	const handleMoveEnd = useCallback(() => {
		movingRef.current = false;
	}, []);

	return (
		<div className="CampaignNotesGraph__canvasWrap">
			<CampaignGraphCanvasMessages
				error={error}
				isLoading={isLoading}
				visibleNodeCount={visibleNodeCount}
				query={query}
			/>
			<ReactFlow<CampaignGraphFlowNode<Data>, CampaignGraphFlowEdge>
				nodes={flowNodes}
				edges={flowEdges}
				nodeTypes={nodeTypes}
				onInit={onInit}
				onNodesChange={onNodesChange}
				onNodeClick={(_event, node) => onNodeSelect(node.id)}
				onNodeDoubleClick={(_event, node) => onNodeOpen(node.id)}
				onMoveStart={handleMoveStart}
				onMoveEnd={handleMoveEnd}
				onNodeMouseMove={(_event, node) => {
					if (!movingRef.current) onNodeHover(node.id);
				}}
				onNodeMouseLeave={() => onNodeHover(null)}
				onNodeDragStop={onNodeDragStop}
				onPaneClick={onPaneClick}
				fitView
				fitViewOptions={{ padding: 0.16 }}
				minZoom={0.18}
				maxZoom={2.2}
				nodeOrigin={[0.5, 0.5]}
				nodeDragThreshold={4}
				nodesConnectable={false}
				edgesReconnectable={false}
				deleteKeyCode={null}
				multiSelectionKeyCode={null}
				zoomOnDoubleClick={false}
				autoPanOnNodeDrag
				autoPanOnNodeFocus
				// Avoid mounting and unmounting hundreds of links while panning dense graphs.
				onlyRenderVisibleElements={flowNodes.length > 200 || flowEdges.length > 1000}
				aria-label={lang.t("Campaign graph")}
				ariaLabelConfig={ariaLabelConfig}
				attributionPosition="top-right"
				colorMode={colorMode}
			>
				<GroupBackgrounds
					nodes={flowNodes}
					positions={layoutPositions}
					groupingMode={groupingMode}
				/>
				<OrbitRings
					nodes={flowNodes}
					positions={layoutPositions}
					groupingMode={groupingMode}
				/>
				<Background variant={BackgroundVariant.Dots} gap={24} size={1.25} />
				<Controls
					position="bottom-left"
					showInteractive={false}
					fitViewOptions={{ padding: 0.16, duration: 420 }}
				/>
				<CampaignGraphMiniMap nodes={flowNodes} />
			</ReactFlow>
		</div>
	);
}

function CampaignGraphCanvasMessages({
	error,
	isLoading,
	visibleNodeCount,
	query,
}: Pick<CampaignGraphCanvasProps<CampaignGraphCanvasNodeData>, "error" | "isLoading" | "visibleNodeCount" | "query">) {
	return (
		<>
			<CampaignGraphErrorMessage error={error} />
			<CampaignGraphLoadingMessage isLoading={isLoading} />
			<CampaignGraphEmptyMessage
				isLoading={isLoading}
				visibleNodeCount={visibleNodeCount}
				query={query}
			/>
		</>
	);
}

function CampaignGraphErrorMessage({ error }: Pick<CampaignGraphCanvasProps<CampaignGraphCanvasNodeData>, "error">) {
	if (!error) return null;
	return <div className="CampaignNotesGraph__message CampaignNotesGraph__message__error">{error}</div>;
}

function CampaignGraphLoadingMessage({ isLoading }: Pick<CampaignGraphCanvasProps<CampaignGraphCanvasNodeData>, "isLoading">) {
	if (!isLoading) return null;
	return <div className="CampaignNotesGraph__message">{lang.t("Loading graph...")}</div>;
}

function CampaignGraphEmptyMessage({
	isLoading,
	visibleNodeCount,
	query,
}: Pick<CampaignGraphCanvasProps<CampaignGraphCanvasNodeData>, "isLoading" | "visibleNodeCount" | "query">) {
	if (visibleNodeCount !== 0 || isLoading) return null;
	const label = query ? "Nothing found." : "No graph links yet.";
	return <div className="CampaignNotesGraph__message">{lang.t(label)}</div>;
}

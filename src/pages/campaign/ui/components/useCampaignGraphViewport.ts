import {
	useCallback,
	useEffect,
	useRef,
	type Dispatch,
	type MutableRefObject,
	type SetStateAction,
} from "react";
import type { ReactFlowInstance } from "@xyflow/react";

import { layoutCampaignGraph } from "../../graph.js";
import type {
	CampaignGraphEdge,
	CampaignGraphLayoutOptions,
	CampaignGraphNode,
} from "../../graph.js";
import { shouldFitCampaignGraphTopology } from "../../model/campaignGraphPresentation.ts";
import type { CampaignGraphFlowEdge } from "./CampaignGraphCanvas.tsx";
import type { CampaignGraphFlowNode } from "./CampaignGraphNodeCard.tsx";

interface UseCampaignGraphViewportOptions {
	campaignSlug: string;
	flowInstance: ReactFlowInstance<CampaignGraphFlowNode, CampaignGraphFlowEdge> | null;
	setFlowNodes: Dispatch<SetStateAction<CampaignGraphFlowNode[]>>;
	visibleNodes: CampaignGraphNode[];
	visibleEdges: CampaignGraphEdge[];
	layoutOptions?: CampaignGraphLayoutOptions;
	flowNodeCount: number;
	graphNodeCount: number;
	readyToFit: boolean;
	flowNodeTopologyKey: string;
	nodeTopologyKey: string;
	hasManualPositionsRef: MutableRefObject<boolean>;
}

interface CampaignGraphViewportControls {
	requestFilterRelayout: () => void;
	handleRelayout: () => void;
}

export function useCampaignGraphViewport({
	campaignSlug,
	flowInstance,
	setFlowNodes,
	visibleNodes,
	visibleEdges,
	layoutOptions,
	flowNodeCount,
	graphNodeCount,
	readyToFit,
	flowNodeTopologyKey,
	nodeTopologyKey,
	hasManualPositionsRef,
}: UseCampaignGraphViewportOptions): CampaignGraphViewportControls {
	const fittedNodeTopologyRef = useRef<string | null>(null);
	const shouldRelayoutForFilterRef = useRef(false);
	const layoutMode = layoutOptions?.mode ?? "default";
	const layoutCenterNodeId = layoutOptions?.centerNodeId ?? null;

	useEffect(() => {
		fittedNodeTopologyRef.current = null;
	}, [campaignSlug, flowInstance]);

	useEffect(() => {
		if (!shouldRelayoutForFilterRef.current) return undefined;
		shouldRelayoutForFilterRef.current = false;

		const nextPositions = layoutCampaignGraph(visibleNodes, visibleEdges, {
			mode: layoutMode,
			centerNodeId: layoutCenterNodeId,
		});
		setFlowNodes((currentNodes) =>
			currentNodes.map((node) =>
				nextPositions[node.id]
					? { ...node, position: nextPositions[node.id] }
					: node,
			),
		);

		const frame = requestAnimationFrame(() => {
			flowInstance?.fitView({ padding: 0.16, duration: 360 });
		});
		return () => cancelAnimationFrame(frame);
	}, [flowInstance, layoutCenterNodeId, layoutMode, setFlowNodes, visibleEdges, visibleNodes]);

	useEffect(() => {
		if (!readyToFit || !flowInstance) return;
		if (!shouldFitCampaignGraphTopology({
			hasFlowInstance: flowInstance.viewportInitialized,
			flowNodeCount,
			graphNodeCount,
			flowNodeTopologyKey,
			nodeTopologyKey,
			hasManualPositions: hasManualPositionsRef.current,
			hasFittedTopology: fittedNodeTopologyRef.current === nodeTopologyKey,
		})) {
			return undefined;
		}
		const frame = requestAnimationFrame(() => {
			if (hasManualPositionsRef.current) return;
			const initialFit = fittedNodeTopologyRef.current === null;
			void flowInstance.fitView({ padding: 0.16, duration: initialFit ? 0 : 520 });
			fittedNodeTopologyRef.current = nodeTopologyKey;
		});
		return () => cancelAnimationFrame(frame);
	}, [
		campaignSlug,
		readyToFit,
		flowInstance,
		flowNodeCount,
		flowNodeTopologyKey,
		graphNodeCount,
		hasManualPositionsRef,
		nodeTopologyKey,
	]);

	const requestFilterRelayout = useCallback(() => {
		shouldRelayoutForFilterRef.current = true;
	}, []);

	const handleRelayout = useCallback(() => {
		hasManualPositionsRef.current = false;
		const nextPositions = layoutCampaignGraph(visibleNodes, visibleEdges, {
			mode: layoutMode,
			centerNodeId: layoutCenterNodeId,
		});
		setFlowNodes((currentNodes) =>
			currentNodes.map((node) => ({
				...node,
				position: nextPositions[node.id] || node.position,
			})),
		);
		requestAnimationFrame(() => {
			flowInstance?.fitView({ padding: 0.16, duration: 520 });
		});
	}, [
		flowInstance,
		hasManualPositionsRef,
		layoutCenterNodeId,
		layoutMode,
		setFlowNodes,
		visibleEdges,
		visibleNodes,
	]);

	return { requestFilterRelayout, handleRelayout };
}

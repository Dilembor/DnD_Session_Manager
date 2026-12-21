import { useEffect, useRef, useState, type ReactNode } from "react";

import { lang, makeDomId } from "../../../shared/lib/index.js";
import {
	Button,
	DraggableList,
	ListCard,
	Tooltip,
} from "../../../shared/ui/index.js";
import { makeHistoryTargetId } from "../../../entities/history/index.js";
import {
	getSidebarCampaignMonogram,
	SIDEBAR_SHORTCUT_LABELS,
	type SidebarCampaign,
	type SidebarCampaignGroup,
	type SidebarCampaignGroups,
} from "../model/sidebar.ts";

interface SidebarCampaignSectionProps {
	historyActions: ReactNode;
	groups: SidebarCampaignGroups;
	activeCampaignId: string;
	onCreateCampaign: () => void;
	onSelectCampaign: (campaignSlug: string) => void;
	onReorder: (
		group: SidebarCampaignGroup,
		campaigns: SidebarCampaign[],
	) => void;
	onDrop: (
		group: SidebarCampaignGroup,
		campaigns: SidebarCampaign[],
	) => void;
}

export default function SidebarCampaignSection({
	historyActions,
	groups,
	activeCampaignId,
	onCreateCampaign,
	onSelectCampaign,
	onReorder,
	onDrop,
}: SidebarCampaignSectionProps) {
	const [open, setOpen] = useState(false);
	const actions = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const hasCompleted = groups.completed.length > 0;

	useEffect(() => {
		if (!open) return;
		if (!hasCompleted) {
			setOpen(false);
			return;
		}
		const dismiss = (event: Event) => {
			if (event.target instanceof Node && !actions.current?.contains(event.target)) {
				setOpen(false);
			}
		};
		const escape = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			setOpen(false);
			trigger.current?.focus();
		};
		document.addEventListener("pointerdown", dismiss);
		document.addEventListener("focusin", dismiss);
		document.addEventListener("keydown", escape);
		return () => {
			document.removeEventListener("pointerdown", dismiss);
			document.removeEventListener("focusin", dismiss);
			document.removeEventListener("keydown", escape);
		};
	}, [open, hasCompleted]);

	const renderCampaignCard = (campaign: SidebarCampaign) => (
		<ListCard
			id={makeDomId("sidebar", "campaign", campaign.slug)}
			data-history-focus-id={makeHistoryTargetId(
				"sidebar",
				"campaign",
				campaign.slug,
			)}
			active={activeCampaignId === campaign.slug}
			href={`/campaign/${encodeURIComponent(campaign.slug)}`}
			onClick={() => {
				setOpen(false);
				onSelectCampaign(campaign.slug);
			}}
		>
			<div className="ListCard__sidebar_content">
				<div className="Sidebar__campaignCompact" aria-hidden="true">
					<span className="Sidebar__campaignMonogram">
						{getSidebarCampaignMonogram(campaign.name)}
					</span>
					<span
						className={`Sidebar__campaignStatusDot${campaign.completed ? " Sidebar__campaignStatusDot__done" : ""}`}
					/>
				</div>
				<div
					className="ListCard__title Sidebar__campaignTitle"
					title={campaign.name}
				>
					{campaign.name}
				</div>
			</div>
		</ListCard>
	);

	return (
		<div
			id={makeDomId("sidebar", "campaigns")}
			className="Sidebar__section Sidebar__section__campaigns"
			data-history-focus-id={makeHistoryTargetId("sidebar", "campaigns")}
		>
			<div className="Sidebar__headerSection">
				<h2 className="Sidebar__sectionTitle">
					<span>{lang.t("Campaigns")}</span>
				</h2>
				{historyActions}
			</div>
			<div className="Sidebar__campaignActions" ref={actions}>
				<Tooltip delay={1200} content={SIDEBAR_SHORTCUT_LABELS.newCampaign}>
					<Button
						variant="create"
						icon="plus"
						onClick={() => {
							setOpen(false);
							onCreateCampaign();
						}}
					>
						<span className="Sidebar__buttonLabel">
							{lang.t("New campaign")}
						</span>
					</Button>
				</Tooltip>
				{hasCompleted && (
					<Button
						ref={trigger}
						variant="ghost"
						className="Sidebar__completedTrigger"
						icon="archive"
						title={lang.t("Completed campaigns")}
						aria-label={lang.t("Completed campaigns")}
						aria-expanded={open}
						onClick={() => setOpen(!open)}
					/>
				)}
				{open && hasCompleted && (
					<div className="Sidebar__completedDropdown">
						<div className="Sidebar__sectionTitle">{lang.t("Completed campaigns")}</div>
						<DraggableList
							items={groups.completed}
							className="Sidebar__list"
							onReorder={(items) => onReorder("completed", items)}
							onDrop={(items) => onDrop("completed", items)}
							keyExtractor={(campaign) => campaign.slug}
							renderItem={renderCampaignCard}
						/>
					</div>
				)}
			</div>

			<DraggableList
				items={groups.active}
				className="Sidebar__list"
				onReorder={(items) => onReorder("active", items)}
				onDrop={(items) => onDrop("active", items)}
				keyExtractor={(campaign) => campaign.slug}
				renderItem={renderCampaignCard}
			/>
		</div>
	);
}

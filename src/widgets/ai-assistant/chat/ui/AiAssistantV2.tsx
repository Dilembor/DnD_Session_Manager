import { createPortal } from "react-dom";
import { lang } from "../../../../shared/lib/index.js";
import { Notification } from "../../../../shared/ui/index.js";
import { getLocalizedChatTitle } from "../model/aiChatLocalization.ts";
import "../../../../assets/components/AiAssistantV2.css";
import type { AiResponseModalComponent } from "../../../../features/ai/ui/index.js";
import { useAiChatLayout } from "../model/useAiChatLayout.ts";
import { useAiChatState } from "../model/useAiChatState.ts";
import AiAssistantPanelV2 from "./AiAssistantPanelV2.tsx";
import AiFloatingTriggerV2 from "./AiFloatingTriggerV2.tsx";
import AiAssistantModalV2 from "./AiAssistantModalV2.tsx";

interface AiAssistantV2Props {
	campaignTitle?: string;
	sessionTitle?: string;
	sceneTitle?: string;
	onOpenBestiaryCreature?: (name: string) => void;
	ResponseModal?: AiResponseModalComponent;
}

export default function AiAssistantV2({
	campaignTitle,
	sessionTitle,
	sceneTitle,
	onOpenBestiaryCreature,
	ResponseModal,
}: AiAssistantV2Props) {
	const layout = useAiChatLayout();
	const chatState = useAiChatState({
		visible: layout.isDesktop ? !layout.isCollapsed : layout.isMobileOpen,
		campaignTitle,
		sessionTitle,
		sceneTitle,
	});

	const {
		isDesktop,
		isCollapsed,
		isMobileOpen,
		expandDesktop,
		collapseDesktop,
		openMobile,
		closeMobile,
	} = layout;

	const { notification, dismissNotification } = chatState;
	const target = chatState.sessions.find(session => session.id === notification?.chatId);
	const toast = notification && target && createPortal(
		<Notification
			key={notification.id}
			duration={7000}
			onClose={dismissNotification}
			onClick={() => {
				dismissNotification();
				if (isDesktop) expandDesktop();
				else openMobile();
				void chatState.selectSession(target.id);
			}}
			message={<>
				<strong>{lang.t("AI reply ready")} →</strong>
				<span>{getLocalizedChatTitle(target)}</span>
			</>}
		/>,
		document.body,
	);

	return (
		<>
			{toast}
			{isDesktop ? (
				<>
					{isCollapsed && (
						<button
							type="button"
							className="AiAssistantEdgeExpandV2"
							onClick={expandDesktop}
							title={lang.t("Expand AI chat (Ctrl+J)")}
							aria-label={lang.t("Expand AI chat")}
						>
							<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
								<polyline points="15 18 9 12 15 6" />
							</svg>
							<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
								<path d="M12 2.5 14.4 9.6 21.5 12 14.4 14.4 12 21.5 9.6 14.4 2.5 12 9.6 9.6 12 2.5Z" />
							</svg>
							{chatState.runningCount > 0 ? (
								<span className="AiAssistantEdgeExpandV2__status" role="status">⏳{chatState.runningCount}</span>
							) : null}
							{chatState.unreadCount > 0 ? (
								<span className="AiCollapsedRailV2__badge">{chatState.unreadCount}</span>
							) : null}
						</button>
					)}
					<aside
						ref={(el) => {
							if (el) el.inert = isCollapsed;
						}}
						className={isCollapsed ? "AiAssistantSidebarV2 AiAssistantSidebarV2--collapsed" : "AiAssistantSidebarV2"}
						aria-hidden={isCollapsed || undefined}
					>
						<AiAssistantPanelV2
							state={chatState}
							onClose={collapseDesktop}
							onOpenBestiaryCreature={onOpenBestiaryCreature}
							ResponseModal={ResponseModal}
						/>
					</aside>
				</>
			) : (
				<>
					{!isMobileOpen && <AiFloatingTriggerV2 count={chatState.runningCount + chatState.unreadCount} onClick={openMobile} isOpen={false} />}
					<AiAssistantModalV2
						isOpen={isMobileOpen}
						onClose={closeMobile}
						state={chatState}
						onOpenBestiaryCreature={onOpenBestiaryCreature}
						ResponseModal={ResponseModal}
					/>
				</>
			)}
		</>
	);
}

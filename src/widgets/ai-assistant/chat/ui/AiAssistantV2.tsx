import { createPortal } from "react-dom";
import { lang } from "../../../../shared/lib/index.js";
import { Notification } from "../../../../shared/ui/index.js";
import { getLocalizedChatTitle } from "../model/aiChatLocalization.ts";
import "../../../../assets/components/AiAssistantV2.css";
import type { AiResponseModalComponent } from "../../../../features/ai/ui/index.js";
import { useAiChatLayout } from "../model/useAiChatLayout.ts";
import { useAiChatState } from "../model/useAiChatState.ts";
import AiAssistantPanelV2 from "./AiAssistantPanelV2.tsx";
import AiCollapsedRailV2 from "./AiCollapsedRailV2.tsx";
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
				isCollapsed ? (
					<AiCollapsedRailV2 running={chatState.runningCount} unreadCount={chatState.unreadCount} onExpand={expandDesktop} />
				) : (
					<aside className="AiAssistantSidebarV2">
						<AiAssistantPanelV2
							state={chatState}
							onClose={collapseDesktop}
							onOpenBestiaryCreature={onOpenBestiaryCreature}
							ResponseModal={ResponseModal}
						/>
					</aside>
				)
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

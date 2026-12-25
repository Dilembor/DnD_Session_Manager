import { useCallback, useMemo, type ReactNode } from "react";
import { useLocation } from "react-router";

import {
	AiAssistantRuntimeProvider,
	type AiAssistantRuntime,
} from "../../widgets/ai-assistant/index.js";
import {
	alert,
	confirm,
	dataSyncReceivedAction,
	refreshEntitiesAction,
	requestCampaignsReloadAction,
	requestRulesReferenceNavigationAction,
	setActiveCampaignAction,
	setActiveEncounterAction,
	setActiveSessionAction,
	setUiSettingsAction,
} from "../../shared/model/index.js";
import { settingsApi } from "../../features/settings/index.js";
import { navigateTo } from "../model/index.js";
import { useAppDispatch, useAppSelector } from "../model/index.js";
import { useDmScreenModal } from "../model/useDmScreenModal.ts";

export default function AiAssistantRuntimeHost({
	children,
}: {
	children?: ReactNode;
}) {
	const dispatch = useAppDispatch();
	const location = useLocation();
	const { activeTemplateId: dmScreenTemplateId } = useDmScreenModal();
	const routeTemplateMatch = location.pathname.match(/^\/encounters\/([^/]+)$/);
	const activeEncounterTemplateId =
		dmScreenTemplateId ||
		(routeTemplateMatch ? decodeURIComponent(routeTemplateMatch[1]) : null);
	const autoApplyAiChanges = useAppSelector((state) => state.ui.autoApplyAiChanges !== false);
	const setAutoApplyAiChanges = useCallback((enabled: boolean) => {
		const patch = { autoApplyAiChanges: enabled };
		dispatch(setUiSettingsAction(patch));
		void settingsApi.updateSettings(patch).catch((error) => {
			console.error("Failed to save settings", error);
		});
	}, [dispatch]);
	const currentLanguage = useAppSelector(
		(state) => state.localization.language,
	);
	const activeCampaign = useAppSelector((state) => state.active.campaign);
	const activeSession = useAppSelector((state) => state.active.session);
	const activeEncounter = useAppSelector((state) => state.active.encounter);
	const imagePromptBasePrompt = useAppSelector(
		(state) => state.ui.imagePromptBasePrompt || "",
	);
	const globalAiBasePrompt = useAppSelector(
		(state) => state.ui.aiBasePrompt || "",
	);
	const campaignAiBasePrompts = useAppSelector(
		(state) => state.ui.campaignAiBasePrompts || {},
	);
	const campaignImagePromptBasePrompts = useAppSelector(
		(state) => state.ui.campaignImagePromptBasePrompts || {},
	);
	const navigation = useAppSelector(
		(state) => state.navigation,
	) as AiAssistantRuntime["navigation"];
	const setActiveCampaign = useCallback<
		AiAssistantRuntime["setActiveCampaign"]
	>(
		(campaign) => {
			dispatch(setActiveCampaignAction(campaign));
		},
		[dispatch],
	);
	const setActiveSession = useCallback<
		AiAssistantRuntime["setActiveSession"]
	>(
		(session) => {
			dispatch(setActiveSessionAction(session));
		},
		[dispatch],
	);
	const setActiveEncounter = useCallback<
		AiAssistantRuntime["setActiveEncounter"]
	>(
		(encounter) => {
			dispatch(setActiveEncounterAction(encounter));
		},
		[dispatch],
	);
	const requestCampaignReload = useCallback<
		AiAssistantRuntime["requestCampaignReload"]
	>(
		() => {
			dispatch(requestCampaignsReloadAction());
		},
		[dispatch],
	);
	const refreshEntities = useCallback<AiAssistantRuntime["refreshEntities"]>(
		() => {
			dispatch(refreshEntitiesAction());
		},
		[dispatch],
	);
	const publishSyncEvent = useCallback<
		AiAssistantRuntime["publishSyncEvent"]
	>(
		(event) => {
			dispatch(dataSyncReceivedAction(event));
		},
		[dispatch],
	);
	const requestConfirmation = useCallback<
		AiAssistantRuntime["requestConfirmation"]
	>(
		(copy) => dispatch(confirm(copy)),
		[dispatch],
	);
	const showMessage = useCallback<AiAssistantRuntime["showMessage"]>(
		(message) => {
			dispatch(alert(message));
		},
		[dispatch],
	);
	const runtime = useMemo<AiAssistantRuntime>(
		() => ({
			activeCampaign,
			activeEncounter,
			activeEncounterTemplateId,
			activeSession,
			campaignAiBasePrompts,
			campaignImagePromptBasePrompts,
			currentLanguage,
			autoApplyAiChanges,
			setAutoApplyAiChanges,
			globalAiBasePrompt,
			imagePromptBasePrompt,
			navigation,
			openCreature(name) {
				dispatch(requestRulesReferenceNavigationAction("bestiary", name + "|CUSTOM", { forceTab: true }));
			},
			openTarget(campaign, fileName, encounter, hash) {
				navigateTo(campaign, fileName, false, encounter);
				if (hash) {
					window.history.replaceState(window.history.state, "", "#" + encodeURIComponent(hash));
					window.dispatchEvent(new HashChangeEvent("hashchange"));
				}
			},
			publishSyncEvent,
			refreshEntities,
			requestCampaignReload,
			requestConfirmation,
			setActiveCampaign,
			setActiveEncounter,
			setActiveSession,
			showMessage,
		}),
		[
			dispatch,
			activeCampaign,
			activeEncounter,
			activeEncounterTemplateId,
			activeSession,
			campaignAiBasePrompts,
			campaignImagePromptBasePrompts,
			currentLanguage,
			autoApplyAiChanges,
			setAutoApplyAiChanges,
			globalAiBasePrompt,
			imagePromptBasePrompt,
			navigation,
			publishSyncEvent,
			refreshEntities,
			requestCampaignReload,
			requestConfirmation,
			setActiveCampaign,
			setActiveEncounter,
			setActiveSession,
			showMessage,
		],
	);

	return (
		<AiAssistantRuntimeProvider runtime={runtime}>
			{children}
		</AiAssistantRuntimeProvider>
	);
}

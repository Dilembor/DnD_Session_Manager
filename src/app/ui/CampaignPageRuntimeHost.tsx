import { useCampaignCompletionToggle, type CampaignCompletionRecord } from "../model/useCampaignCompletionToggle.ts";
import { useCallback, useMemo, type ReactNode } from "react";

import {
	CampaignPageRuntimeProvider,
	type CampaignPageRuntime,
} from "../../pages/campaign/index.js";
import { getThemeColorScheme } from "../../shared/lib/index.js";
import {
	alert,
	confirm,
	prompt,
	requestCampaignsReloadAction,
} from "../../shared/model/index.js";
import {
	navigateTo,
	openModalRequest,
	useAppDispatch,
	useAppSelector,
} from "../model/index.js";

export default function CampaignPageRuntimeHost({
	children,
}: {
	children?: ReactNode;
}) {
	const dispatch = useAppDispatch();
	const activeCampaign = useAppSelector((state) => state.active.campaign);
	const campaign = activeCampaign as CampaignCompletionRecord | null;
	const toggleCompletion = useCampaignCompletionToggle(dispatch);
	const toggleCampaignCompletion = useCallback(async () => {
		if (campaign) await toggleCompletion(campaign);
	}, [campaign, toggleCompletion]);
	const campaignCompleted = Boolean(campaign?.completed);
	const entityRefreshVersion = useAppSelector(
		(state) => state.entityRefreshVersion,
	);
	const syncEvent = useAppSelector(
		(state) => state.sync.event,
	) as CampaignPageRuntime["syncEvent"];
	const rawTheme = useAppSelector((state) => state.ui.theme);
	const theme = getThemeColorScheme(rawTheme);
	const currentLanguage = useAppSelector(
		(state) => state.localization.language,
	);
	const navigateToCampaignList = useCallback<
		CampaignPageRuntime["navigateToCampaignList"]
	>(() => {
		navigateTo(null);
	}, []);
	const navigateToRenamedCampaign = useCallback<
		CampaignPageRuntime["navigateToRenamedCampaign"]
	>((campaignSlug) => {
		navigateTo(campaignSlug, null, true);
	}, []);
	const navigateToSession = useCallback<
		CampaignPageRuntime["navigateToSession"]
	>((campaignSlug, sessionFileName) => {
		navigateTo(campaignSlug, sessionFileName);
	}, []);
	const openModal = useCallback<CampaignPageRuntime["openModal"]>(
		(config) => openModalRequest(config),
		[],
	);
	const requestCampaignReload = useCallback<
		CampaignPageRuntime["requestCampaignReload"]
	>(() => {
		dispatch(requestCampaignsReloadAction());
	}, [dispatch]);
	const requestConfirmation = useCallback<
		CampaignPageRuntime["requestConfirmation"]
	>(
		(copy) => dispatch(confirm(copy)),
		[dispatch],
	);
	const requestPrompt = useCallback<CampaignPageRuntime["requestPrompt"]>(
		(copy) => dispatch(prompt(copy)),
		[dispatch],
	);
	const showMessage = useCallback<CampaignPageRuntime["showMessage"]>(
		(message) => {
			dispatch(alert(message));
		},
		[dispatch],
	);
	const runtime = useMemo<CampaignPageRuntime>(
		() => ({
			activeCampaign,
			campaignCompleted,
			toggleCampaignCompletion,
			currentLanguage,
			entityRefreshVersion,
			navigateToCampaignList,
			navigateToRenamedCampaign,
			navigateToSession,
			openModal,
			requestCampaignReload,
			requestConfirmation,
			requestPrompt,
			showMessage,
			syncEvent,
			theme,
		}),
		[
			activeCampaign,
			campaignCompleted,
			toggleCampaignCompletion,
			currentLanguage,
			entityRefreshVersion,
			navigateToCampaignList,
			navigateToRenamedCampaign,
			navigateToSession,
			openModal,
			requestCampaignReload,
			requestConfirmation,
			requestPrompt,
			showMessage,
			syncEvent,
			theme,
		],
	);

	return (
		<CampaignPageRuntimeProvider runtime={runtime}>
			{children}
		</CampaignPageRuntimeProvider>
	);
}

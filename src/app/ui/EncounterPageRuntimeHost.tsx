import { useCallback, useMemo, type ReactNode } from "react";
import { useNavigate } from "react-router";

import {
	EncounterPageRuntimeProvider,
	type EncounterPageRuntime,
} from "../../pages/encounter/index.js";
import { getThemeColorScheme } from "../../shared/lib/index.js";
import {
	alert,
	confirm,
	prompt,
	refreshEntitiesAction,
	requestCampaignsReloadAction,
	requestDiceRollAction,
	setActiveEncounterAction,
	setActiveSessionAction,
} from "../../shared/model/index.js";
import { navigateTo, useAppDispatch, useAppSelector } from "../model/index.js";

export default function EncounterPageRuntimeHost({
	children,
	standalone = false,
	catalogTemplateId = null,
	inModal = false,
	onBack,
}: {
	standalone?: boolean;
	catalogTemplateId?: string | null;
	inModal?: boolean;
	onBack?: () => void;
	children?: ReactNode;
}) {
	const dispatch = useAppDispatch();
	const routerNavigate = useNavigate();
	const activeCampaign = useAppSelector(
		(state) => state.active.campaign,
	) as EncounterPageRuntime["activeCampaign"];
	const activeSessionFileName = useAppSelector(
		(state) => state.navigation.activeSessionFileName,
	);
	const activeEncounterId = useAppSelector(
		(state) => state.navigation.activeEncounterId,
	);
	const syncEvent = useAppSelector(
		(state) => state.sync.event,
	) as EncounterPageRuntime["syncEvent"];
	const diceRolledResult = useAppSelector(
		(state) => state.dice.rolledResult,
	) as EncounterPageRuntime["diceRolledResult"];
	const rawTheme = useAppSelector((state) => state.ui.theme);
	const theme = getThemeColorScheme(rawTheme);
	const currentLanguage = useAppSelector(
		(state) => state.localization.language,
	) as EncounterPageRuntime["currentLanguage"];
	const navigateToSession = useCallback<
		EncounterPageRuntime["navigateToSession"]
	>((campaignSlug, sessionFileName) => {
		navigateTo(campaignSlug, sessionFileName);
	}, []);
	const navigateToCatalog = useCallback(() => {
		if (onBack) {
			onBack();
			return;
		}
		routerNavigate("/encounters");
	}, [onBack, routerNavigate]);
	const refreshEntities = useCallback<EncounterPageRuntime["refreshEntities"]>(
		() => {
			dispatch(refreshEntitiesAction());
		},
		[dispatch],
	);
	const requestCampaignReload = useCallback<
		EncounterPageRuntime["requestCampaignReload"]
	>(() => {
		dispatch(requestCampaignsReloadAction());
	}, [dispatch]);
	const requestDiceRoll = useCallback<
		EncounterPageRuntime["requestDiceRoll"]
	>((request) => {
		dispatch(requestDiceRollAction(request));
	}, [dispatch]);
	const requestPrompt = useCallback<EncounterPageRuntime["requestPrompt"]>(
		(copy) => dispatch(prompt(copy)),
		[dispatch],
	);
	const requestConfirmation = useCallback<EncounterPageRuntime["requestConfirmation"]>(
		(copy) => dispatch(confirm(copy)),
		[dispatch],
	);
	const setActiveEncounter = useCallback<
		EncounterPageRuntime["setActiveEncounter"]
	>((encounter) => {
		dispatch(setActiveEncounterAction(encounter));
	}, [dispatch]);
	const setActiveSession = useCallback<
		EncounterPageRuntime["setActiveSession"]
	>((session) => {
		dispatch(setActiveSessionAction(session));
	}, [dispatch]);
	const showMessage = useCallback<EncounterPageRuntime["showMessage"]>(
		(message) => {
			dispatch(alert(message));
		},
		[dispatch],
	);
	const runtime = useMemo<EncounterPageRuntime>(
		() => ({
			activeCampaign,
			activeEncounterId,
			activeSessionFileName,
			currentLanguage,
			diceRolledResult,
			navigateToCatalog,
			navigateToSession,
			refreshEntities,
			requestCampaignReload,
			requestDiceRoll,
			requestPrompt,
			requestConfirmation,
			setActiveEncounter,
			setActiveSession,
			showMessage,
			syncEvent,
			theme,
			inModal: Boolean(inModal),
			...(catalogTemplateId
				? {
						activeCampaign: { slug: "" },
						activeSessionFileName: "encounter-catalog",
						activeEncounterId: catalogTemplateId,
						catalogTemplateId,
					}
				: standalone
					? {
							activeCampaign: { slug: "" },
							activeSessionFileName: "dm-screen",
							activeEncounterId: "dm-screen",
						}
					: {}),
		}),
		[
			catalogTemplateId,
			inModal,
			standalone,
			activeCampaign,
			activeEncounterId,
			activeSessionFileName,
			currentLanguage,
			diceRolledResult,
			navigateToCatalog,
			navigateToSession,
			refreshEntities,
			requestCampaignReload,
			requestDiceRoll,
			requestPrompt,
			requestConfirmation,
			setActiveEncounter,
			setActiveSession,
			showMessage,
			syncEvent,
			theme,
		],
	);

	return (
		<EncounterPageRuntimeProvider runtime={runtime}>
			{children}
		</EncounterPageRuntimeProvider>
	);
}

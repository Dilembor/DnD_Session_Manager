import { useCallback, useEffect, useMemo, type ReactNode } from "react";

import {
	CampaignSearchRuntimeProvider,
	type CampaignSearchRuntime,
} from "../../widgets/campaign-search/index.js";
import { useLocation, useNavigate } from "react-router";
import { buildNavigationUrl } from "../../shared/lib/index.js";
import { useAppSelector } from "../model/index.js";

export default function CampaignSearchRuntimeHost({
	children,
}: {
	children?: ReactNode;
}) {
	const navigate = useNavigate();
	const location = useLocation();
	const activeCampaign = useAppSelector((state) => state.active.campaign);
	const navigateToCampaignSearchTarget = useCallback<
		CampaignSearchRuntime["navigateTo"]
	>(({ campaignSlug, sessionFileName, encounterId, tab, hash }) => {
		void navigate({
			pathname: buildNavigationUrl(campaignSlug, sessionFileName ?? null, encounterId ?? null),
			search: tab ? "?tab=" + tab : "",
			hash: hash ? "#" + encodeURIComponent(hash) : "",
		}, { state: { campaignSearch: true } });
	}, [navigate]);

	useEffect(() => {
		if (!location.state?.campaignSearch || !location.hash) return;
		// Router navigation does not emit a native hashchange for mounted sections.
		window.dispatchEvent(new HashChangeEvent("hashchange"));
		const timer = window.setTimeout(() => {
			void navigate({ pathname: location.pathname, search: location.search, hash: "" }, { replace: true });
			window.dispatchEvent(new HashChangeEvent("hashchange"));
		}, 2400);
		return () => window.clearTimeout(timer);
	}, [location, navigate]);
	const runtime = useMemo<CampaignSearchRuntime>(
		() => ({
			activeCampaign,
			navigateTo: navigateToCampaignSearchTarget,
		}),
		[activeCampaign, navigateToCampaignSearchTarget],
	);

	return (
		<CampaignSearchRuntimeProvider runtime={runtime}>
			{children}
		</CampaignSearchRuntimeProvider>
	);
}

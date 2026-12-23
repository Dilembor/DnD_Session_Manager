import "../../../assets/components/GlobalSearchModal.css";
import type { CampaignSearchResult } from "../model.js";
import { useCampaignSearchRuntime } from "./CampaignSearchRuntime.tsx";
import GlobalSearchModalView from "./GlobalSearchModalView.tsx";
import { useGlobalSearchModalController } from "./useGlobalSearchModalController.ts";

export interface GlobalSearchModalProps {
	onCancel?: () => void;
}

export default function GlobalSearchModal({ onCancel }: GlobalSearchModalProps) {
	const controller = useGlobalSearchModalController();
	const { navigateTo } = useCampaignSearchRuntime();
	const openResult = (result: CampaignSearchResult) => {
		onCancel?.();
		navigateTo(result.target);
	};
	return <GlobalSearchModalView {...controller} onQueryChange={controller.setQuery} onToggleFilter={controller.toggleFilter} onOpen={openResult} onCancel={onCancel} />;
}

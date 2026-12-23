import { lang } from "../../../../shared/lib/index.js";

interface AiCollapsedRailV2Props {
	onExpand: () => void;
	running?: number;
	unreadCount?: number;
}

export default function AiCollapsedRailV2({
	onExpand,
	running,
	unreadCount,
}: AiCollapsedRailV2Props) {
	const count = (running ?? 0) + (unreadCount ?? 0);
	return (
		<button
			type="button"
			className="AiCollapsedRailV2__expandBtn"
			onClick={onExpand}
			title={lang.t("Expand AI chat (Ctrl+J)") + (count ? " (" + count + ")" : "")}
			aria-label={lang.t("Expand AI chat")}
			aria-expanded={false}
		>
			<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
				<polyline points="15 18 9 12 15 6" />
			</svg>
		</button>
	);
}

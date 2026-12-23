import { lang } from "../../../shared/lib/index.js";
import { Icon, Tooltip } from "../../../shared/ui/index.js";
import { SIDEBAR_SHORTCUT_LABELS } from "../model/sidebar.ts";

import type { Resource } from "../model/resources.ts";

export default function SidebarResources({
	resources,
	onManage,
	onOpenPlayerQuestions,
}: {
	resources: Resource[];
	onManage: () => void;
	onOpenPlayerQuestions: () => void;
}) {
	return (
		<div className="Sidebar__section Sidebar__section__resources">
			<h2 className="Sidebar__sectionTitle">
				<span>{lang.t("Useful resources")}</span>
				<button
					type="button"
					className="Sidebar__manageResources"
					aria-label={lang.t("Manage links")}
					title={lang.t("Manage links")}
					onClick={onManage}
				>
					<Icon name="edit" size={14} />
				</button>
			</h2>
			<div className="Sidebar__resource_list">
				<Tooltip delay={1200} content={SIDEBAR_SHORTCUT_LABELS.playerQuestions}>
					<button
						type="button"
						className="Sidebar__resource_item"
						onClick={onOpenPlayerQuestions}
					>
						<Icon name="help" size={16} />
						<span>{lang.t("Player questions")}</span>
					</button>
				</Tooltip>
				{resources.map((resource, index) => (
					<a
						key={index}
						href={resource.href}
						target="_blank"
						rel="noopener noreferrer"
						className="Sidebar__resource_item"
					>
						<Icon name={resource.icon} size={16} />
						<span>{resource.label}</span>
					</a>
				))}
			</div>
		</div>
	);
}

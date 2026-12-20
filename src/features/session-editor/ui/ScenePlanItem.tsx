import type { ReactNode } from "react";
import { lang } from "../../../shared/lib/index.js";
import "../../../assets/components/SessionScenesSection.css";

export function ScenePlanItem({ scene, index, renderMentionText }: {
	scene: { name?: unknown; title?: unknown; texts?: { summary?: unknown }; encounterId?: unknown };
	index: number;
	renderMentionText: (text: string) => ReactNode;
}) {
	return (
		<>
			<span className="WorkspaceEyebrow">{lang.t("Scene {number}", { number: String(index + 1).padStart(2, "0") })}</span>
			<strong>{renderMentionText(String(scene.name || scene.title || scene.texts?.summary || lang.t("Untitled")).split("\n")[0])}</strong>
			<small>{lang.t(scene.encounterId !== null && scene.encounterId !== undefined && String(scene.encounterId).trim() !== "" ? "Combat encounter" : "Preparation")}</small>
		</>
	);
}

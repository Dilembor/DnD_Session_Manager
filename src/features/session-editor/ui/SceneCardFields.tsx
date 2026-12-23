import type { SessionSceneField } from "../../../entities/session/index.js";
import type { SessionResultSectionProps } from "./SessionResultSection.tsx";
import "../../../assets/components/SceneCardFields.css";
import "../../../assets/components/SessionSceneCard.css";
import { lang } from "../../../shared/lib/index.js";

export interface SceneCardFieldsProps {
	EditableField: SessionResultSectionProps["EditableField"];
	campaignSlug?: string | null;
	fields: readonly SessionSceneField[];
	scene: { texts?: Record<string, unknown> };
	changedFields?: readonly string[];
	enableHistory?: boolean;
	onUpdateField?: (field: string, value: string) => void;
}

export default function SceneCardFields({
	EditableField,
	campaignSlug,
	fields,
	scene,
	changedFields,
	enableHistory = true,
	onUpdateField,
}: SceneCardFieldsProps) {
	return (
		<div className="SessionSceneCard__grid">
			{fields.map((field) => (
				<div key={field.key} className="SceneCardFields__item">
					<div className="SceneCardFields__title">{lang.t(field.title)}</div>
					<EditableField
						data-history-field={onUpdateField ? field.key : undefined}
						className={changedFields?.includes(field.key) ? "is_ai_changed_field" : undefined}
						readOnly={!onUpdateField}
						campaignSlug={campaignSlug}
						type={field.type}
						value={String(scene.texts?.[field.key] || "")}
						enableHistory={enableHistory}
						onChange={(event) => onUpdateField?.(field.key, event.target.value)}
						placeholder={onUpdateField ? lang.t(field.placeholder) : ""}
					/>
				</div>
			))}
		</div>
	);
}

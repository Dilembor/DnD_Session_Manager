import type { ComponentType } from "react";
import { lang } from "../../../shared/lib/index.js";
import "../../../assets/components/SessionResultSection.css";
import TodoSection from "./TodoSection.tsx";

export interface SessionResultSectionProps {
	EditableField: ComponentType<{
		campaignSlug?: string | null;
		readOnly: boolean;
		type: "textarea";
		className?: string;
		enableHistory: boolean;
		placeholder: string;
		value: string;
		onChange: (event: { target: { value: string } }) => void;
	}>;
	value: string;
	campaignSlug?: string | null;
	onChange?: (value: string) => void;
}

export default function SessionResultSection({
	EditableField,
	value,
	campaignSlug,
	onChange,
}: SessionResultSectionProps) {
	return (
		<TodoSection title={lang.t("Session result")}>
			<EditableField
				data-history-field={onChange ? "result_text" : undefined}
				campaignSlug={campaignSlug}
				readOnly={!onChange}
				type="textarea"
				className="SessionResultSection__field"
				enableHistory={false}
				placeholder={onChange ? lang.t("Summary of what actually happened...") : ""}
				value={value}
				onChange={(event) => onChange?.(event.target.value)}
			/>
		</TodoSection>
	);
}

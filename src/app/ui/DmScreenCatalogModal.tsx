import { useEffect, useState } from "react";
import { EncounterCatalogPage } from "../../pages/encounter-catalog/index.js";
import { EncounterPage } from "../../pages/encounter/index.js";
import { classNames, lang } from "../../shared/lib/index.js";
import { Modal } from "../../shared/ui/index.js";
import { setDmScreenActiveTemplateId } from "../model/useDmScreenModal.ts";
import EncounterCatalogRuntimeHost from "./EncounterCatalogRuntimeHost.tsx";
import EncounterPageRuntimeHost from "./EncounterPageRuntimeHost.tsx";
import "../../assets/components/DmScreenCatalogModal.css";

type DmScreenModalView =
	| { kind: "catalog" }
	| { kind: "template"; templateId: string };

export default function DmScreenCatalogModal({
	onClose,
}: {
	onClose: () => void;
}) {
	const [view, setView] = useState<DmScreenModalView>({ kind: "catalog" });
	const isEditor = view.kind === "template";

	useEffect(() => {
		setDmScreenActiveTemplateId(
			view.kind === "template" ? view.templateId : null,
		);
		return () => {
			setDmScreenActiveTemplateId(null);
		};
	}, [view]);

	return (
		<Modal
			type="custom"
			title={lang.t("DM Screen")}
			className={classNames("DmScreenCatalogModal", {
				DmScreenCatalogModal__editor: isEditor,
			})}
			showFooter={false}
			onConfirm={() => {}}
			onCancel={onClose}
		>
			{view.kind === "catalog" && (
				<EncounterCatalogRuntimeHost>
					<EncounterCatalogPage
						embedded
						onSelectTemplate={(templateId) =>
							setView({ kind: "template", templateId })
						}
					/>
				</EncounterCatalogRuntimeHost>
			)}
			{view.kind === "template" && (
				<EncounterPageRuntimeHost
					key={view.templateId}
					catalogTemplateId={view.templateId}
					inModal
					onBack={() => setView({ kind: "catalog" })}
				>
					<EncounterPage />
				</EncounterPageRuntimeHost>
			)}
		</Modal>
	);
}

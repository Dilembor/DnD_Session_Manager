import { useCallback, useMemo, type ReactNode } from "react";
import {
	EncounterCatalogRuntimeProvider,
	type EncounterCatalogRuntime,
} from "../../pages/encounter-catalog/index.js";
import { alert, confirm } from "../../shared/model/index.js";
import {
	useAppDispatch,
	useAppSelector,
} from "../model/index.js";

export default function EncounterCatalogRuntimeHost({
	children,
}: {
	children?: ReactNode;
}) {
	const dispatch = useAppDispatch();
	const syncEvent = useAppSelector(
		(state) => state.sync.event,
	) as EncounterCatalogRuntime["syncEvent"];
	const requestConfirmation = useCallback<
		EncounterCatalogRuntime["requestConfirmation"]
	>((copy) => dispatch(confirm(copy)), [dispatch]);
	const showMessage = useCallback<EncounterCatalogRuntime["showMessage"]>(
		(message) => {
			dispatch(alert(message));
		},
		[dispatch],
	);

	const runtime = useMemo<EncounterCatalogRuntime>(
		() => ({
			syncEvent,
			requestConfirmation,
			showMessage,
		}),
		[requestConfirmation, showMessage, syncEvent],
	);

	return (
		<EncounterCatalogRuntimeProvider runtime={runtime}>
			{children}
		</EncounterCatalogRuntimeProvider>
	);
}

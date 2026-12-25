import { createContext, useContext, type ReactNode } from "react";

export interface EncounterCatalogMessage extends Record<string, unknown> {
	title: string;
	message: string;
}

export interface EncounterCatalogSyncEvent {
	version?: string | number | null;
	resource?: string;
}

export interface EncounterCatalogRuntime {
	syncEvent: EncounterCatalogSyncEvent | null;
	requestConfirmation: (copy: EncounterCatalogMessage) => Promise<unknown>;
	showMessage: (message: EncounterCatalogMessage) => void;
}

const EncounterCatalogRuntimeContext = createContext<EncounterCatalogRuntime | null>(null);

export function EncounterCatalogRuntimeProvider({
	runtime,
	children,
}: {
	runtime: EncounterCatalogRuntime;
	children?: ReactNode;
}) {
	return (
		<EncounterCatalogRuntimeContext.Provider value={runtime}>
			{children}
		</EncounterCatalogRuntimeContext.Provider>
	);
}

export function useEncounterCatalogRuntime(): EncounterCatalogRuntime {
	const runtime = useContext(EncounterCatalogRuntimeContext);
	if (!runtime) {
		throw new Error("EncounterCatalogRuntimeProvider is required");
	}
	return runtime;
}

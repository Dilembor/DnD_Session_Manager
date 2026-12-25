import { createContext, type ReactNode } from "react";
export const GridSettings = createContext<{
	rows: number;
	locked: boolean;
	toggleLock: () => void;
	resize: (columns: number, rows: number) => void;
	initiativeControl: ReactNode;
} | null>(null);

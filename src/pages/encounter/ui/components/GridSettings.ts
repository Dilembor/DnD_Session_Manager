import { createContext } from "react";
export const GridSettings=createContext<{rows:number;resize:(columns:number,rows:number)=>void}|null>(null);

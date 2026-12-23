import { createContext } from "react";

export const CampaignCreationContext = createContext<(() => void) | null>(null);

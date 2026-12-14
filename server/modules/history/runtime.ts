import storage from "../../storage.ts";
import { createHistoryService } from "./application/historyService.ts";

export const historyService = createHistoryService(storage);

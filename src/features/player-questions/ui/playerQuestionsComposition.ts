import type { PlayerQuestionsRollContext } from "../model.ts";

export interface PlayerQuestionsDiceRollRequest {
	formula: string;
	context: { type: PlayerQuestionsRollContext };
}

export interface PlayerQuestionsRuntime {
	rolledResult: unknown;
	useSearchDebounce: boolean;
	requestDiceRoll(request: PlayerQuestionsDiceRollRequest): void;
	syncEvent?: { version?: string | number | null; resource?: string | null } | null;
	reportError?: (error: { title: string; message: string }) => void;
}

export interface PlayerQuestionsModalContentProps {
	runtime: PlayerQuestionsRuntime;
}

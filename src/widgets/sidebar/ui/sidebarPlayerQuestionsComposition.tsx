import { useMemo } from "react";

import {
	PlayerQuestionsModalContent,
	type PlayerQuestionsRuntime,
} from "../../../features/player-questions/index.js";
import { useSidebarRuntime } from "./SidebarRuntime.tsx";

function useSidebarPlayerQuestionsRuntime(): PlayerQuestionsRuntime {
	const { rolledResult, requestDiceRoll, useSearchDebounce } =
		useSidebarRuntime();
	const { syncEvent, reportError } = useSidebarRuntime();

	return useMemo<PlayerQuestionsRuntime>(
		() => ({
			rolledResult,
			useSearchDebounce: useSearchDebounce !== false,
			requestDiceRoll,
			syncEvent,
			reportError,
		}),
		[reportError, requestDiceRoll, rolledResult, syncEvent, useSearchDebounce],
	);
}

export function SidebarPlayerQuestionsModalContent() {
	const runtime = useSidebarPlayerQuestionsRuntime();
	return <PlayerQuestionsModalContent runtime={runtime} />;
}

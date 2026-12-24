import { useEffect, useRef } from "react";
import { resolveEncounterHpInputValue } from "./encounterPagePresentation.ts";
export function useHpWheel(
	instanceId: string,
	currentHp: unknown,
	onHpChange: (id: string, hp: string) => void,
) {
	const inputRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		const input = inputRef.current;
		if (!input) return;
		const handleWheel = (event: WheelEvent) => {
			if (document.activeElement !== input || event.ctrlKey || !event.deltaY) return;
			event.preventDefault();
			const hp = resolveEncounterHpInputValue(input.value, currentHp);
			onHpChange(instanceId, String(Math.max(0, hp - Math.sign(event.deltaY))));
		};
		input.addEventListener("wheel", handleWheel, { passive: false });
		return () => input.removeEventListener("wheel", handleWheel);
	}, [instanceId, currentHp, onHpChange]);
	return inputRef;
}

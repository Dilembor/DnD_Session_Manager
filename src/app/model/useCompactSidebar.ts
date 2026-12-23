import { useEffect, useMemo, useState } from "react";
import { useAppSelector } from "./index.js";

export function useCompactSidebar() {
	const autoCollapseSidebar = useAppSelector((store) => store.ui.autoCollapseSidebar);
	const query = useMemo(() => window.matchMedia("(min-width: 1400px)"), []);
	const [isWideScreen, setWideScreen] = useState(query.matches);
	useEffect(() => {
		const syncWidth = () => setWideScreen(query.matches);
		syncWidth();
		query.addEventListener("change", syncWidth);
		return () => query.removeEventListener("change", syncWidth);
	}, [query]);
	return !isWideScreen || autoCollapseSidebar;
}

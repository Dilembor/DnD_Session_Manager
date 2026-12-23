import { useLayoutEffect, useRef, type ReactNode } from "react";

export function PanelScroll({ children }: { children: ReactNode }) {
	const root = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const holder = root.current!;
		const viewport =
			holder.querySelector<HTMLElement>(".EncounterParticipantList,textarea.dmPlain") ||
			holder.querySelector<HTMLElement>(".dmScroll")!;
		const thumb = holder.querySelector<HTMLElement>(".dmThumb")!;
		const draw = () => {
			const { clientHeight: h, scrollHeight: full, scrollTop } = viewport;
			const height = Math.max(24, (h * h) / full);
			thumb.hidden = full <= h + 1 || h < 25;
			thumb.style.height = height + "px";
			thumb.style.top =
				viewport.getBoundingClientRect().top -
				holder.getBoundingClientRect().top +
				(scrollTop * (h - height)) / Math.max(1, full - h) +
				"px";
		};
		const observer = new ResizeObserver(draw);
		observer.observe(viewport);
		for (const el of viewport.children) observer.observe(el);
		viewport.addEventListener("scroll", draw);
		thumb.onpointerdown = (e) => {
			e.preventDefault();
			thumb.setPointerCapture(e.pointerId);
			const start = viewport.scrollTop,
				y = e.clientY;
			thumb.onpointermove = (event) => {
				viewport.scrollTop =
					start +
					((event.clientY - y) * (viewport.scrollHeight - viewport.clientHeight)) /
						Math.max(1, viewport.clientHeight - thumb.offsetHeight);
			};
			thumb.onlostpointercapture = () => {
				thumb.onpointermove = null;
			};
		};
		draw();
		return () => {
			observer.disconnect();
			viewport.removeEventListener("scroll", draw);
		};
	}, [children]);
	return (
		<div className="dmViewport" ref={root}>
			<div className="dmScroll">{children}</div>
			<div className="dmThumb" hidden />
		</div>
	);
}

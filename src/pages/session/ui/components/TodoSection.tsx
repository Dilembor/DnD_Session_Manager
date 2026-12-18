import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Button, CollapseToggleButton } from "../../../../shared/ui/index.js";
import { classNames } from "../../../../shared/lib/index.js";
import "../../../../assets/components/TodoSection.css";

export interface TodoSectionProps {
	title: ReactNode;
	children?: ReactNode;
	action?: ReactNode;
	collapsed?: boolean;
	onToggle?: () => void;
	historyFocusId?: string;
}

export default function TodoSection({
	title,
	children,
	action,
	collapsed = false,
	onToggle,
	historyFocusId,
}: TodoSectionProps) {
	const isCollapsible = typeof onToggle === "function";
	const headerRef = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const header = headerRef.current;
		const section = header?.parentElement;
		const panel = section?.closest(".Panel__body");
		if (!header || !section || !panel) return;

		const updateOffsets = () => {
			section.style.setProperty("--section-header-height", `${header.getBoundingClientRect().height}px`);
			section.style.setProperty("--section-viewport-height", `${panel.clientHeight}px`);
		};
		updateOffsets();
		const observer = new ResizeObserver(updateOffsets);
		observer.observe(header, { box: "border-box" });
		observer.observe(panel);
		return () => observer.disconnect();
	}, []);

	return (
		<section
			className="TodoSection"
			data-history-focus-id={historyFocusId}
		>
			<div
				ref={headerRef}
				className={classNames("TodoSection__header", {
					is_collapsible: isCollapsible,
				})}
				onClick={() => {
					if (isCollapsible) onToggle();
				}}
			>
				<div className="TodoSection__titleGroup">
					{isCollapsible && (
						<CollapseToggleButton
							size={Button.SIZES.MEDIUM}
							collapsed={collapsed}
							onClick={() => onToggle?.()}
						/>
					)}
					<h3>{title}</h3>
				</div>
				{action}
			</div>
			{!collapsed && children && (
				<div className="TodoSection__body">{children}</div>
			)}
		</section>
	);
}

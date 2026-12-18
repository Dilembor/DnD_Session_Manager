import React, {
	type HTMLAttributes,
	type OptionHTMLAttributes,
	type ReactElement,
	type ReactNode,
	type KeyboardEvent,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";

import "../../assets/components/Select.css";
import { classNames } from "../lib/index.js";
import Icon from "./Icon.tsx";
import {
	calculateSelectDropdownStyle,
	createSelectChangeEvent,
	getSelectedOption,
	getSelectScrollTop,
	type SelectChangeEvent,
	type SelectDropdownStyle,
	type SelectOption,
	type SelectValue,
} from "./selectModel.ts";
import { useDropdownPortalLifecycle } from "./useDropdownPortalLifecycle.ts";

type SelectOptionElement<Value extends SelectValue> = ReactElement<
	OptionHTMLAttributes<HTMLOptionElement> & { value: Value }
>;

export interface SelectGroup {
	label: string;
	matches: (value: string) => boolean;
	empty: string;
}

export function SelectTabs({ groups, active, onChange, label }: {
	groups: SelectGroup[];
	active: number;
	onChange: (index: number) => void;
	label?: string;
}) {
	return (
		<div className="Select__tabs" role="tablist" aria-label={label}>
			{groups.map((group, index) => (
				<button
					key={group.label}
					type="button"
					role="tab"
					aria-selected={active === index}
					tabIndex={active === index ? 0 : -1}
					onMouseDown={(event) => event.preventDefault()}
					onClick={() => onChange(index)}
					onKeyDown={(event) => {
						if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
						event.preventDefault();
						const next = (index + (event.key === "ArrowRight" ? 1 : -1) + groups.length) % groups.length;
						onChange(next);
						event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
					}}
				>
					{group.label}
				</button>
			))}
		</div>
	);
}

export interface SelectProps<Value extends SelectValue = SelectValue>
	extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "onChange"> {
	value: Value;
	onChange?: (event: SelectChangeEvent<Value>) => void;
	children: ReactNode;
	disabled?: boolean;
	dropdownMinWidth?: number;
	groups?: SelectGroup[];
}

export default function Select<Value extends SelectValue = SelectValue>({
	value,
	onChange,
	children,
	className = "",
	disabled = false,
	dropdownMinWidth = 180,
	groups,
	...props
}: SelectProps<Value>) {
	const [isOpen, setIsOpen] = useState(false);
	const [activeIndex, setActiveIndex] = useState(0);
	const listboxId = useId();
	const [dropdownStyle, setDropdownStyle] =
		useState<SelectDropdownStyle>();
	const containerRef = useRef<HTMLDivElement>(null);
	const dropdownRef = useRef<HTMLDivElement>(null);
	const selectedOptionRef = useRef<HTMLDivElement>(null);

	const allOptions =
		React.Children.map(children, (child): SelectOption<Value> | null => {
			if (!React.isValidElement(child)) return null;
			const option = child as SelectOptionElement<Value>;
			return {
				value: option.props.value,
				label: option.props.children,
			};
		})?.filter((option): option is SelectOption<Value> => option !== null) ?? [];

	const selectedOption = groups ? allOptions.find((item) => item.value === value) : getSelectedOption(allOptions, value);
	const [groupIndex, setGroupIndex] = useState<number | null>(null);
	const activeGroup = (isOpen ? groupIndex : null) ?? Math.max(0, groups?.findIndex((group) => group.matches(String(value))) ?? 0);
	const group = groups?.[activeGroup];
	const options = group ? allOptions.filter((option) => group.matches(String(option.value))) : allOptions;
	const listRef = useRef<HTMLDivElement>(null);
	const changeGroup = (index: number) => {
		setGroupIndex(index);
		setActiveIndex(0);
		if (listRef.current) listRef.current.scrollTop = 0;
	};
	useEffect(() => {
		if (!isOpen) setGroupIndex(null);
	}, [isOpen]);

	const updateDropdownPosition = useCallback(() => {
		const container = containerRef.current;
		if (!container) return;

		setDropdownStyle(
			calculateSelectDropdownStyle(
				container.getBoundingClientRect(),
				{ width: window.innerWidth, height: window.innerHeight },
				dropdownMinWidth,
			),
		);
	}, [dropdownMinWidth]);

	useDropdownPortalLifecycle({
		isOpen,
		triggerRef: containerRef,
		dropdownRef,
		setIsOpen,
		updatePosition: updateDropdownPosition,
	});

	const handleSelect = (nextValue: Value) => {
		if (disabled || typeof onChange !== "function") return;
		onChange(createSelectChangeEvent(nextValue));
		setIsOpen(false);
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
		if (disabled) return;
		if (isOpen && groups?.length && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
			event.preventDefault();
			changeGroup((activeGroup + (event.key === "ArrowRight" ? 1 : -1) + groups.length) % groups.length);
			return;
		}
		if (event.key === "Tab") { setIsOpen(false); return; }
		if (event.key === "Escape" && isOpen) {
			event.preventDefault();
			event.stopPropagation();
			setIsOpen(false);
			return;
		}
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			if (isOpen && options[activeIndex]) handleSelect(options[activeIndex].value);
			else if (!isOpen) {
				setActiveIndex(Math.max(0, options.findIndex((option) => option.value === selectedOption?.value)));
				updateDropdownPosition();
				setIsOpen(true);
			}
			return;
		}
		if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || options.length === 0) return;
		event.preventDefault();
		if (!isOpen) {
			setActiveIndex(Math.max(0, options.findIndex((option) => option.value === selectedOption?.value)));
			updateDropdownPosition();
			setIsOpen(true);
			return;
		}
		setActiveIndex((current) => event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : (current + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
	};

	const scrollSelectedOptionIntoView = useCallback(() => {
		const dropdown = listRef.current;
		const selected = selectedOptionRef.current;
		if (!dropdown || !selected) return;

		dropdown.scrollTop = getSelectScrollTop({
			optionTop: selected.offsetTop,
			optionHeight: selected.offsetHeight,
			scrollTop: dropdown.scrollTop,
			viewportHeight: dropdown.clientHeight,
		});
	}, []);

	useEffect(() => {
		if (!isOpen) return;
		const frame = requestAnimationFrame(scrollSelectedOptionIntoView);
		return () => cancelAnimationFrame(frame);
	}, [activeIndex, isOpen, scrollSelectedOptionIntoView, value]);

	const renderDropdown =
		isOpen &&
		!disabled &&
		typeof document !== "undefined" &&
		createPortal(
			<div
				ref={dropdownRef}
				data-modal-owner={containerRef.current?.closest(".Modal__card")?.id || undefined}
				className="Select__dropdown Select__dropdown__portal"
				style={dropdownStyle}
			>
				{groups && <SelectTabs groups={groups} active={activeGroup} onChange={changeGroup} label={props["aria-label"]} />}
				{group && !options.length && <div className="Select__empty">{group.empty}</div>}
				<div ref={listRef} id={listboxId} role="listbox" className="Select__list">
					{options.map((option, index) => (
						<div
							key={option.value}
							id={`${listboxId}-${index}`}
							role="option"
							aria-selected={option.value === value}
							ref={index === activeIndex ? selectedOptionRef : null}
							className={classNames("Select__option", {
								is_selected: option.value === value,
								is_active: index === activeIndex,
							})}
							onClick={() => handleSelect(option.value)}
						>
							{option.label as ReactNode}
						</div>
					))}
				</div>
			</div>,
			document.body,
		);

	return (
		<>
			<div
				className={classNames("Select", className, {
					is_open: isOpen,
					is_disabled: disabled,
				})}
				ref={containerRef}
				{...props}
			>
				<button
					type="button"
					className="Select__trigger"
					disabled={disabled}
					role="combobox"
					aria-label={props["aria-label"]}
					aria-labelledby={props["aria-labelledby"]}
					aria-expanded={isOpen && !disabled}
					aria-controls={isOpen && !disabled ? listboxId : undefined}
					aria-activedescendant={isOpen && options[activeIndex] ? `${listboxId}-${activeIndex}` : undefined}
					aria-haspopup="listbox"
					onKeyDown={handleKeyDown}
					onClick={() => {
						if (disabled) return;
						if (!isOpen) {
							setActiveIndex(Math.max(0, options.findIndex((option) => option.value === selectedOption?.value)));
							updateDropdownPosition();
						}
						setIsOpen((previous) => !previous);
					}}
				>
					<span className="Select__label">
						{(selectedOption?.label ?? props["aria-label"]) as ReactNode}
					</span>
					<Icon name="chevron" className="Select__icon" />
				</button>
			</div>
			{renderDropdown}
		</>
	);
}

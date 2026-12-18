import type { ReactNode, RefObject } from "react";

import { classNames, lang } from "../lib/index.js";
import Icon from "./Icon.tsx";
import Checkbox from "./Checkbox.tsx";
import type { DropdownPortalStyle } from "./dropdownPortalModel.ts";
import {
	getMultiSelectOptionPresentation,
	type MultiSelectOption,
	type MultiSelectSelectionState,
	type MultiSelectValue,
} from "./multiSelectModel.ts";

interface MultiSelectDropdownProps<Value extends MultiSelectValue> {
	dropdownRef: RefObject<HTMLDivElement>;
	dropdownId: string;
	activeOptionRef: RefObject<HTMLButtonElement>;
	dropdownStyle: DropdownPortalStyle | undefined;
	modalOwnerId?: string;
	onEscape: () => void;
	options: readonly MultiSelectOption<Value, ReactNode>[];
	selection: MultiSelectSelectionState;
	activeValue: Value | "all" | "";
	allOptionLabel: ReactNode;
	selectAllLabel: ReactNode;
	clearLabel: ReactNode;
	onAllOptionSelect: () => void;
	listRef: RefObject<HTMLDivElement>;
	searchPlaceholder?: string;
	query: string;
	onQueryChange: (query: string) => void;
	onSetSelected: (selected: boolean) => void;
	onOptionClick: (value: Value) => void;
	onOptionToggle: (value: Value) => void;
}

export default function MultiSelectDropdown<
	Value extends MultiSelectValue,
>({
	dropdownRef,
	dropdownId,
	activeOptionRef,
	dropdownStyle,
	modalOwnerId,
	onEscape,
	options,
	selection,
	activeValue,
	allOptionLabel,
	selectAllLabel,
	clearLabel,
	onAllOptionSelect,
	listRef,
	searchPlaceholder,
	query,
	onQueryChange,
	onSetSelected,
	onOptionClick,
	onOptionToggle,
}: MultiSelectDropdownProps<Value>) {
	const searching = Boolean(query.trim());
	const selectedCount = options.filter(({ value }) => selection.normalizedValues.has(String(value))).length;
	const isAllOptionActive = activeValue === "all" || !activeValue;
	return (
		<div
			ref={dropdownRef}
			id={dropdownId}
			data-modal-owner={modalOwnerId}
			onKeyDown={(event) => {
				if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onEscape(); }
				else if ((event.key === "Enter" || event.key === " ") && event.target instanceof HTMLButtonElement) {
					event.preventDefault();
					event.stopPropagation();
					event.target.click();
				}
			}}
			className="MultiSelect__dropdown MultiSelect__dropdown__portal"
			style={dropdownStyle}
		>
			{searchPlaceholder && (
				<div className="MultiSelect__search">
					<Icon name="search" size={16} />
					<input
						type="search"
						aria-label={searchPlaceholder}
						placeholder={searchPlaceholder}
						value={query}
						onChange={(event) => onQueryChange(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") event.preventDefault();
							if (event.key === "ArrowDown") {
								event.preventDefault();
								listRef.current?.querySelector("button")?.focus();
							}
						}}
					/>
					{query && (
						<button
							type="button"
							aria-label={lang.t("Clear search")}
							onClick={() => {
								onQueryChange("");
								dropdownRef.current?.querySelector("input")?.focus();
							}}
						>
							<Icon name="x" size={15} />
						</button>
					)}
				</div>
			)}
			<div className="MultiSelect__actions">
				<span role="status">{lang.t("Selected")} {selectedCount} / {options.length}</span>
				<button type="button" disabled={!options.length} onClick={() => onSetSelected(true)}>
					{searching ? lang.t("Select matches") : selectAllLabel}
				</button>
				<button type="button" disabled={!selectedCount} onClick={() => onSetSelected(false)}>
					{searching ? lang.t("Clear matches") : clearLabel}
				</button>
			</div>
			<div className="MultiSelect__list" ref={listRef}>
				{!options.length && <div className="MultiSelect__empty">{lang.t("No results")}</div>}
				{!searching && allOptionLabel && (
					<button
						type="button"
						ref={isAllOptionActive ? activeOptionRef : null}
						className={classNames("MultiSelect__option", {
							is_active_filter: isAllOptionActive,
						})}
						onClick={onAllOptionSelect}
					>
						<Icon name="layers" size={16} />
						<span className="MultiSelect__optionLabel">
							{allOptionLabel}
						</span>
					</button>
				)}
				{options.map((option, index) => {
					const { optionKey, isSelected, isActive } =
						getMultiSelectOptionPresentation(
							option.value,
							selection,
							activeValue,
						);
					const parts = typeof option.label === "string" && option.label.match(/^(.+) \(([^()]+)\)$/);
					return (
						<div
							key={optionKey}
							className={classNames("MultiSelect__option", {
								is_selected: isSelected,
								is_active_filter: isActive,
							})}
						>
							<Checkbox
								checked={isSelected}
								onChange={() => onOptionToggle(option.value)}
								className="MultiSelect__checkbox"
								aria-labelledby={`${dropdownId}-option-${index}`}
							/>
							<button
								type="button"
								ref={isActive ? activeOptionRef : null}
								className="MultiSelect__optionAction"
								onClick={() => onOptionClick(option.value)}
							>
								<span id={`${dropdownId}-option-${index}`} className="MultiSelect__optionLabel">
									{parts ? parts[1] : option.label}
								</span>
								{parts && <span className="MultiSelect__code">{parts[2]}</span>}
							</button>
						</div>
					);
				})}
			</div>
		</div>
	);
}

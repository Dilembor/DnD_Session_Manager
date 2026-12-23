import { useRef, useState } from "react";
import { lang } from "../../../shared/lib/index.js";
import {
	Button,
	DraggableList,
	Tooltip,
	closeAllTooltips,
} from "../../../shared/ui/index.js";

import {
	defaults,
	resourceIcons,
	storageKey,
	validResource,
	type Resource,
} from "../model/resources.ts";

function editableRows(items: Resource[]) {
	return items.map((item, id) => ({ ...item, id }));
}

export default function ResourceEditor({
	initial,
	onSave,
	onCancel,
}: {
	initial: Resource[];
	onSave: (items: Resource[]) => void;
	onCancel: () => void;
}) {
	const [rows, setRows] = useState(() => editableRows(initial));
	const nextId = useRef(initial.length);
	const [error, setError] = useState("");
	function update(index: number, patch: Partial<Resource>) {
		setRows(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
		setError("");
	}
	return (
		<form
			className="SidebarResourceEditor"
			onSubmit={(event) => {
				event.preventDefault();
				const items = rows.map(({ label, href, icon }) => ({
					icon,
					label: label.trim(),
					href: href.trim(),
				}));
				if (!items.every(validResource))
					return setError(lang.t("Enter a name and an HTTP or HTTPS URL."));
				try {
					localStorage.setItem(storageKey, JSON.stringify(items));
				} catch {
					return setError(lang.t("Could not save links in this browser."));
				}
				onSave(items);
			}}
		>
			{rows.length > 0 && (
				<div className="SidebarResourceEditor__labels">
					<span>{lang.t("Icon")}</span>
					<span>{lang.t("Name")}</span>
					<span>URL</span>
				</div>
			)}
			<DraggableList
				items={rows}
				keyExtractor={(row) => row.id}
				onReorder={setRows}
				keyboardReorder
				getKeyboardReorderLabel={({ label }, index) =>
					lang.t("Reorder item with arrow keys") + " — " + (label || index + 1)
				}
				renderItem={({ label, href, icon }, _dragging, index) => (
					<div className="SidebarResourceEditor__row">
						<Tooltip
							interactive
							openOnClick
							content={
								<div
									className="SidebarResourceEditor__icons"
									role="group"
									aria-label={lang.t("Choose icon")}
								>
									{resourceIcons.map((name) => (
										<Button
											key={name}
											type="button"
											variant="ghost"
											icon={name}
											aria-label={lang.t("Resource icon " + name)}
											aria-pressed={icon === name}
											onClick={() => {
												update(index, { icon: name });
												closeAllTooltips();
											}}
										/>
									))}
								</div>
							}
						>
							<Button
								type="button"
								variant="ghost"
								className="SidebarResourceEditor__icon"
								icon={icon}
								aria-label={
									lang.t("Choose icon") + " — " + (label || index + 1)
								}
							/>
						</Tooltip>
						<input
							className="Input"
							required
							aria-label={lang.t("Name")}
							placeholder={lang.t("Name")}
							value={label}
							onChange={(event) => update(index, { label: event.target.value })}
						/>
						<input
							className="Input"
							required
							type="url"
							aria-label="URL"
							placeholder="https://…"
							value={href}
							onChange={(event) => update(index, { href: event.target.value })}
						/>
						<Button
							type="button"
							variant="ghost"
							icon="trash"
							className="SidebarResourceEditor__delete"
							aria-label={lang.t("Delete") + " " + label}
							onClick={() => setRows(rows.filter((_, i) => i !== index))}
						/>
					</div>
				)}
			/>
			{error && <span role="alert">{error}</span>}

			<Button
				type="button"
				variant="ghost"
				className="SidebarResourceEditor__add"
				icon="plus"
				onClick={() =>
					setRows([
						...rows,
						{ id: nextId.current++, label: "", href: "", icon: "star" },
					])
				}
			>
				{lang.t("Add link")}
			</Button>
			<footer>
				<Button
					type="button"
					variant="ghost"
					onClick={() => {
						setRows(editableRows(defaults));
						nextId.current = defaults.length;
						setError("");
					}}
				>
					{lang.t("Restore default links")}
				</Button>
				<Button type="button" variant="ghost" onClick={onCancel}>
					{lang.t("Cancel")}
				</Button>
				<Button
					variant="primary"
					type="submit"
					onClick={(event) => event.currentTarget.form?.requestSubmit()}
				>
					{lang.t("Save")}
				</Button>
			</footer>
		</form>
	);
}

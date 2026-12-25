import { lang } from "../../../../shared/lib/index.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Input } from "../../../../features/editor/ui/index.js";
import {
	Button,
	Checkbox,
	Modal,
	Tooltip,
	Select,
	Switch,
} from "../../../../shared/ui/index.js";
import { RollDice } from "../../../../features/dice/index.js";
import {
	SYSTEM_PHASE_IDS,
	activate,
	participantPhase,
	available,
	step,
	type Phase,
	resources,
	type Board,
	type Resource,
} from "../../model/board.ts";
import type { EncounterViewParticipant } from "../../model/contracts.ts";

export type Patch = (values: Partial<Board>, delay?: number) => void;
function Text({ text }: { text: string }) {
	return (
		<>
			{text.split(/(\b(?:\d+)?d\d+(?:\s*[+-]\s*\d+)?\b)/gi).map((s, i) =>
				i % 2 ? (
					<RollDice key={i} formula={s.replace(/\s/g, "")}>
						{s}
					</RollDice>
				) : (
					s
				),
			)}
		</>
	);
}
function phaseName(p: Phase, skip: string | null) {
	if (skip && p.id !== skip && (p.id === "p1" || p.id === "p2")) return lang.t("Players");
	return SYSTEM_PHASE_IDS.has(p.id) ? lang.t(p.name) : p.name;
}
export function Phases({
	skip,
	b,
	patch,
	monsters,
	begin,
	canLinkTiles = false,
	linkingPhaseId = null,
	highlightedPhaseIds,
	onStartPhaseLink,
	onPhaseHoverChange,
	onPhaseFocusVisibleChange,
}: {
	b: Board;
	patch: Patch;
	monsters: EncounterViewParticipant[];
	skip: string | null;
	begin: (board: Board) => void;
	canLinkTiles?: boolean;
	linkingPhaseId?: string | null;
	highlightedPhaseIds?: ReadonlySet<string>;
	onStartPhaseLink?: (event: React.PointerEvent<HTMLButtonElement>, phaseId: string) => void;
	onPhaseHoverChange?: (phaseId: string | null) => void;
	onPhaseFocusVisibleChange?: (phaseId: string | null) => void;
}) {
	const players = monsters.filter((m) => m.participantType === "character");
	const unassigned = players.filter((m) => participantPhase(m, b.dc) == null);
	function roster(id: string) {
		const members = players.filter((m) => participantPhase(m, b.dc) === id);
		return members.map((m) => m.name).join(", ") || lang.t("No players in this phase");
	}
	const [edit, setEdit] = useState<{ p: Phase; index: number } | null>(null);
	const [drag, setDrag] = useState<{ phaseId: string; targetIndex: number } | null>(null);
	const stripRef = useRef<HTMLDivElement | null>(null);
	const prevRectsRef = useRef<Map<string, number>>(new Map());
	const suppressClickRef = useRef(false);
	const dragCleanupRef = useRef<(() => void) | null>(null);
	useEffect(() => () => dragCleanupRef.current?.(), []);

	const visiblePhases = b.phases.filter((p) => p.id !== skip);
	const displayPhases = (() => {
		if (!drag) return visiblePhases;
		const fromIndex = visiblePhases.findIndex((p) => p.id === drag.phaseId);
		if (fromIndex < 0) return visiblePhases;
		const next = [...visiblePhases];
		const [moved] = next.splice(fromIndex, 1);
		next.splice(Math.max(0, Math.min(next.length, drag.targetIndex)), 0, moved);
		return next;
	})();

	useLayoutEffect(() => {
		const strip = stripRef.current;
		if (!strip || prevRectsRef.current.size === 0) return;
		const prev = prevRectsRef.current;
		prevRectsRef.current = new Map();
		const items = Array.from(
			strip.querySelectorAll<HTMLElement>(".EncounterBoard__phaseItem[data-phase-id]"),
		);
		for (const el of items) {
			const id = el.dataset.phaseId;
			if (!id || id === drag?.phaseId) continue;
			const oldLeft = prev.get(id);
			if (oldLeft === undefined) continue;
			const dx = oldLeft - el.getBoundingClientRect().left;
			if (Math.abs(dx) <= 0.5) continue;
			el.animate([{ transform: "translateX(" + dx + "px)" }, { transform: "none" }], {
				duration: 180,
				easing: "cubic-bezier(0.2, 0, 0, 1)",
			});
		}
	}, [drag?.phaseId, drag?.targetIndex]);

	function capturePhaseRects() {
		const strip = stripRef.current;
		const next = new Map<string, number>();
		if (strip) {
			for (const el of strip.querySelectorAll<HTMLElement>(
				".EncounterBoard__phaseItem[data-phase-id]",
			)) {
				const id = el.dataset.phaseId;
				if (id) next.set(id, el.getBoundingClientRect().left);
			}
		}
		prevRectsRef.current = next;
	}

	function startPhaseDrag(event: React.PointerEvent<HTMLDivElement>, phaseId: string) {
		if (event.button !== 0 || visiblePhases.length < 2 || dragCleanupRef.current) return;
		const target = event.target as HTMLElement | null;
		if (target?.closest(".EncounterBoard__phaseEdit, .EncounterBoard__phaseLink")) return;
		const strip = stripRef.current;
		const item = event.currentTarget;
		if (!strip) return;

		const { pointerId } = event;
		const startX = event.clientX;
		const startY = event.clientY;
		const itemRect = item.getBoundingClientRect();
		const grabOffsetX = startX - itemRect.left;
		const gap =
			parseFloat(getComputedStyle(strip).columnGap || getComputedStyle(strip).gap) || 0;
		const initialIndex = visiblePhases.findIndex((p) => p.id === phaseId);
		if (initialIndex < 0) return;

		const allNodes = Array.from(
			strip.querySelectorAll<HTMLElement>(".EncounterBoard__phaseItem[data-phase-id]"),
		);
		const remainingWidths = allNodes
			.filter((el) => el.dataset.phaseId !== phaseId)
			.map((el) => el.getBoundingClientRect().width + gap);
		const dragWidth = itemRect.width;

		let dragging = false;
		let currentTargetIndex = initialIndex;
		let ghost: HTMLElement | null = null;

		const calcTargetIndex = (clientX: number) => {
			const stripRect = strip.getBoundingClientRect();
			const dragCenter =
				clientX - grabOffsetX + dragWidth / 2 - (stripRect.left - strip.scrollLeft);
			let cursor = 0;
			for (let i = 0; i < remainingWidths.length; i++) {
				if (dragCenter < cursor + remainingWidths[i] / 2) return i;
				cursor += remainingWidths[i];
			}
			return remainingWidths.length;
		};

		const commitOrder = (finalIndex: number) => {
			if (finalIndex === initialIndex) return;
			const reorderedVisible = [...visiblePhases];
			const [moved] = reorderedVisible.splice(initialIndex, 1);
			reorderedVisible.splice(
				Math.max(0, Math.min(reorderedVisible.length, finalIndex)),
				0,
				moved,
			);
			let cursor = 0;
			const nextPhases = b.phases.map((p) => (p.id === skip ? p : reorderedVisible[cursor++]));
			patch({ phases: nextPhases });
		};

		const cleanup = () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
			window.removeEventListener("keydown", onKeyDown);
			ghost?.remove();
			ghost = null;
			dragCleanupRef.current = null;
			setDrag(null);
		};

		const onMove = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) return;
			if (!dragging) {
				if (Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return;
				dragging = true;
				ghost = item.cloneNode(true) as HTMLElement;
				ghost.classList.add("EncounterBoard__phaseGhost");
				ghost.setAttribute("aria-hidden", "true");
				ghost.style.transform = `translate3d(${e.clientX - grabOffsetX}px, ${itemRect.top + (e.clientY - startY) * 0.25}px, 0)`;
				document.body.appendChild(ghost);
				capturePhaseRects();
				setDrag({ phaseId, targetIndex: currentTargetIndex });
			}
			if (ghost) {
				ghost.style.transform = `translate3d(${e.clientX - grabOffsetX}px, ${itemRect.top + (e.clientY - startY) * 0.25}px, 0)`;
			}
			const nextIdx = calcTargetIndex(e.clientX);
			if (nextIdx !== currentTargetIndex) {
				currentTargetIndex = nextIdx;
				capturePhaseRects();
				setDrag({ phaseId, targetIndex: nextIdx });
			}
		};

		const onUp = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) return;
			const didDrag = dragging;
			const finalIdx = currentTargetIndex;
			cleanup();
			if (didDrag) {
				suppressClickRef.current = true;
				setTimeout(() => {
					suppressClickRef.current = false;
				}, 0);
				commitOrder(finalIdx);
			}
		};

		const onCancel = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) return;
			cleanup();
		};

		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") cleanup();
		};

		dragCleanupRef.current = cleanup;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
		window.addEventListener("keydown", onKeyDown);
	}

	const existing = edit && b.phases.some((p) => p.id === edit.p.id);
	const current = b.phases.find((p) => p.id === b.active);
	function insert(index: number) {
		setEdit({ index, p: { name: "", id: crypto.randomUUID(), every: 1, start: 1 } });
	}
	function update(p: Phase | null, index = 0) {
		if (!edit) return;
		const phases = b.phases.filter((x) => x.id !== edit.p.id);
		if (p) phases.splice(index, 0, p);
		patch({
			resources: p
				? b.resources
				: Object.fromEntries(
						Object.entries(b.resources).map(([id, list]) => [
							id,
							list.map((r) =>
								r.reset === "Phase" && r.phaseId === edit.p.id
									? { ...r, reset: "Manual" as const, phaseId: undefined }
									: r,
							),
						]),
					),
			phases,
			active: phases.some((x) => x.id === b.active && x.id !== skip && available(x, b.round))
				? b.active
				: skip === "p1" ? "p2" : "p1",
		});
		setEdit(null);
	}
	return (
		<div className="EncounterBoard__phases">
			<div className="EncounterBoard__phasesRow">
				<div className="EncounterBoard__turnControls">
					<b>
						{lang.t("Round")} {b.round}
					</b>
					<button title={lang.t("Previous phase")} onClick={() => patch(step(b, -1, skip))}>
						{lang.t("‹ Prev")}
					</button>
					<button className="EncounterBoard__active" onClick={() => begin(step(b, 1, skip))}>
						{lang.t("Next phase ›")}
					</button>
					<button
						aria-label={lang.t("Reset to round 1")}
						title={lang.t("Reset to round 1")}
						onClick={() => patch({ round: 1, active: skip === "p1" ? "p2" : "p1" })}
					>
						↺
					</button>
				</div>
				<span className="EncounterBoard__divider" aria-hidden="true" />
				<div ref={stripRef} className="EncounterBoard__phaseStrip">
					{displayPhases.map((p) => {
						const realIndex = b.phases.findIndex((x) => x.id === p.id);
						const isPreview = drag?.phaseId === p.id;
						const isActive = b.active === p.id;
						const control = (
							<button
								disabled={!available(p, b.round)}
								onClick={() => {
									if (suppressClickRef.current) {
										suppressClickRef.current = false;
										return;
									}
									if (p.id !== b.active) begin(activate(b, p.id));
								}}
							>
								{phaseName(p, skip)}
							</button>
						);
						const isCustom = !SYSTEM_PHASE_IDS.has(p.id);
						const isTileHoverLinked = isCustom && Boolean(highlightedPhaseIds?.has(p.id));
						return (
							<div
								key={p.id}
								data-phase-id={p.id}
								className={
									"EncounterBoard__phaseItem" +
									(isActive ? " is_active" : "") +
									(isPreview ? " is_dropPreview" : "") +
									(isTileHoverLinked ? " is_tileHoverLinked" : "")
								}
								onPointerDown={(e) => startPhaseDrag(e, p.id)}
								onPointerEnter={isCustom ? () => onPhaseHoverChange?.(p.id) : undefined}
								onPointerLeave={isCustom ? () => onPhaseHoverChange?.(null) : undefined}
								onFocus={
									isCustom
										? (e) => {
												try {
													if (e.target.matches(":focus-visible")) {
														onPhaseFocusVisibleChange?.(p.id);
													}
												} catch {
													// Ignore unsupported selector errors
												}
											}
										: undefined
								}
								onBlur={
									isCustom
										? (e) => {
												if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
													onPhaseFocusVisibleChange?.(null);
												}
											}
										: undefined
								}
							>
								{p.id === "p1" || p.id === "p2" ? (
									<Tooltip content={roster(p.id)}>{control}</Tooltip>
								) : (
									control
								)}
								{isCustom && (
									<>
										<button
											type="button"
											className={
												"EncounterBoard__phaseLink" +
												(p.tileIds?.length ? " has_links" : "") +
												(linkingPhaseId === p.id ? " is_linking" : "")
											}
											data-phase-link-id={p.id}
											disabled={!canLinkTiles}
											aria-label={lang.t("Link phase to panel")}
											title={lang.t("Drag to a panel to link with this phase")}
											onPointerDown={(e) => onStartPhaseLink?.(e, p.id)}
										>
											<svg
												width="12"
												height="12"
												viewBox="0 0 12 12"
												fill="none"
												aria-hidden="true"
											>
												<circle cx="3" cy="9" r="1.75" stroke="currentColor" strokeWidth="1.4" />
												<circle cx="9" cy="3" r="1.75" fill="currentColor" />
												<path
													d="M4.3 7.7C5.4 6.6 5.6 5.4 7.7 4.3"
													stroke="currentColor"
													strokeWidth="1.4"
													strokeLinecap="round"
												/>
											</svg>
										</button>
										<button
											className="EncounterBoard__phaseEdit"
											aria-label={lang.t("Edit phase")}
											title={lang.t("Edit phase")}
											onClick={() => setEdit({ p, index: realIndex })}
										>
											✎
										</button>
									</>
								)}
							</div>
						);
					})}
					<button
						className="EncounterBoard__phaseAdd"
						aria-label={lang.t("Insert phase")}
						title={lang.t("Insert phase")}
						onClick={() => insert(b.phases.length)}
					>
						+
					</button>
					{!!unassigned.length && (
						<Tooltip content={unassigned.map((m) => m.name).join(", ")}>
							<span className="EncounterBoard__phaseUnassigned">
								{lang.t("Awaiting initiative")}: {unassigned.length}
							</span>
						</Tooltip>
					)}
				</div>
			</div>
			{current?.description && (
				<div className="EncounterBoard__phaseDescription">
					<Text text={current.description} />
				</div>
			)}
			{edit && (
				<Modal
					title={lang.t(existing ? "Edit phase" : "Custom phase")}
					type="custom"
					className="EncounterBoard__editorModal"
					showFooter={false}
					onConfirm={() => {}}
					onCancel={() => setEdit(null)}
				>
					<form
						className="EncounterBoard__editor"
						onSubmit={(e) => {
							e.preventDefault();
							const f = new FormData(e.currentTarget);
							update(
								{
									...edit.p,
									name: String(f.get("name")).trim(),
									description: String(f.get("desc")),
									start: Number(f.get("start")),
									every: Number(f.get("every")),
								},
								Number(f.get("position")) - 1,
							);
						}}
					>
						<label>
							{lang.t("Name")}
							<Input
								name="name"
								autoFocus
								required
								pattern=".*\S.*"
								placeholder={lang.t("Volcano eruption")}
								defaultValue={edit.p.name}
							/>
						</label>
						<label>
							{lang.t("Description")}
							<Input
								type="textarea"
								name="desc"
								placeholder={lang.t("DC 15 DEX · 6d6 fire")}
								defaultValue={edit.p.description}
							/>
						</label>
						<div className="EncounterBoard__fields">
							<label>
								{lang.t("First round")}
								<Input
									type="number"
									min={1}
									name="start"
									required
									defaultValue={edit.p.start}
								/>
							</label>
							<label>
								{lang.t("Position")}
								<Input
									type="number"
									min={1}
									max={b.phases.length + (existing ? 0 : 1)}
									required
									name="position"
									defaultValue={edit.index + 1}
								/>
							</label>
						</div>
						<label>
							{lang.t("Repeat interval (rounds)")}
							<Input name="every" type="number" min={0} required defaultValue={edit.p.every} />
							<small>{lang.t("0 means once, 1 means every round.")}</small>
						</label>
						<Checkbox
							checked={!!edit.p.disabled}
							label={lang.t("Disable phase")}
							onChange={(disabled) => setEdit({ ...edit, p: { ...edit.p, disabled } })}
						/>
						<div className="EncounterBoard__editorActions">
							{existing && (
								<Button variant="danger" onClick={() => update(null)}>
									{lang.t("Delete phase")}
								</Button>
							)}
							<Button variant="ghost" onClick={() => setEdit(null)}>
								{lang.t("Cancel")}
							</Button>
							<Button
								type="submit"
								variant="primary"
								onClick={(e) => e.currentTarget.form?.requestSubmit()}
							>
								{lang.t("Save phase")}
							</Button>
						</div>
					</form>
				</Modal>
			)}
		</div>
	);
}

export function InitiativeControl({
	b,
	patch,
	average,
}: {
	b: Board;
	patch: Patch;
	average: number;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	const dc = b.manualDC ? b.dc : average;
	return (
		<div className="EncounterBoard__initiative">
			<Switch
				className="EncounterBoard__menuSwitch"
				checked={b.custom}
				label={lang.t("Group initiative")}
				onChange={(custom) => patch({ custom, dc })}
			/>
			{b.custom && (
				<label className="EncounterBoard__dcRow">
					{lang.t("DC")}
					<Input
						className="EncounterBoard__dcInput"
						type="number"
						min={1}
						step={1}
						aria-label={lang.t("Initiative DC")}
						value={draft ?? dc}
						onChange={(e) => {
							const value = e.target.value;
							setDraft(value);
							if (Number.isSafeInteger(+value) && +value > 0)
								patch({ dc: +value, manualDC: true });
						}}
						onBlur={() => {
							if (draft === "") patch({ dc: average, manualDC: false });
							setDraft(null);
						}}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.stopPropagation();
								e.currentTarget.blur();
							}
						}}
					/>
				</label>
			)}
		</div>
	);
}

export function Trackers({
	b,
	patch,
	m,
	skip,
}: {
	skip: string | null;
	b: Board;
	patch: Patch;
	m: EncounterViewParticipant;
}) {
	const id = String(m.instanceId ?? m.id);
	const list = resources(m, b.resources[id], b.hiddenResources?.[id]);
	const [edit, setEdit] = useState<number | null>(null);
	const [reset, setReset] = useState<Resource["reset"]>("Manual");
	const [phase, setPhase] = useState("dm");
	function open(index: number) {
		const r = list[index];
		setPhase(r?.phaseId ?? "dm");
		setReset(r?.reset === "DM" ? "Phase" : (r?.reset ?? "Manual"));
		setEdit(index);
	}
	const save = (rows: Resource[]) => patch({ resources: { ...b.resources, [id]: rows } });
	const change = (index: number, changes: Partial<Resource>) =>
		save(list.map((x, i) => (i === index ? { ...x, ...changes } : x)));
	const item = edit === null ? undefined : list[edit];
	return (
		<div
			className={"EncounterBoard__resources" + (list.length > 0 ? " has_items" : "")}
			onClick={(e) => e.stopPropagation()}
			onPointerDown={(e) => e.stopPropagation()}
		>
			{list.map((r, i) => (
				<div className="EncounterBoard__line" key={i}>
					<button
						className="EncounterBoard__label"
						title={lang.t("Edit tracker")}
						onClick={() => open(i)}
					>
						{r.custom ? r.name : lang.t(r.name)}
					</button>
					{r.reset === "Recharge" && (
						<span
							className="EncounterBoard__rechargeTag"
							title={lang.t("Recharge at turn start")}
						>
							⚄ {r.threshold ?? 6}+
						</span>
					)}
					{r.result && <span className="EncounterBoard__rechargeResult">d6·{r.result}</span>}
					<div className="EncounterBoard__stepper">
						<button
							aria-label={lang.t("Decrease {name}", { name: r.custom ? r.name : lang.t(r.name) })}
							disabled={!r.left}
							onClick={() => change(i, { left: r.left - 1, result: undefined })}
						>
							−
						</button>
						<b>
							{r.left}/{r.max}
						</b>
						<button
							aria-label={lang.t("Increase {name}", { name: r.custom ? r.name : lang.t(r.name) })}
							disabled={r.left >= r.max}
							onClick={() => change(i, { left: r.left + 1, result: undefined })}
						>
							+
						</button>
					</div>
				</div>
			))}
			<button className="EncounterBoard__add" onClick={() => open(list.length)}>
				{lang.t("+ Tracker")}
			</button>
			{edit !== null && (
				<Modal
					title={lang.t(item ? "Edit tracker" : "Resource tracker")}
					type="custom"
					className="EncounterBoard__editorModal"
					onCancel={() => setEdit(null)}
					onConfirm={() => {}}
					showFooter={false}
				>
					<form
						className="EncounterBoard__editor"
						onSubmit={(e) => {
							e.preventDefault();
							const f = new FormData(e.currentTarget),
								max = Number(f.get("max"));
							const rows = [...list];
							rows[edit] = {
								custom: true,
								name: String(f.get("name")).trim(),
								max,
								left: Math.min(max, Number(f.get("left") || max)),
								source: item?.source,
								reset,
								...(reset === "Phase" ? { phaseId: phase } : {}),
								...(reset === "Recharge" ? { threshold: Number(f.get("threshold")) } : {}),
							};
							save(rows);
							setEdit(null);
						}}
					>
						<label>
							{lang.t("Name")}
							<Input
								name="name"
								autoFocus
								pattern=".*\S.*"
								required
								placeholder={lang.t("Explosive arrows")}
								defaultValue={item?.name}
							/>
						</label>
						<div className="EncounterBoard__fields">
							<label>
								{lang.t("Maximum")}{" "}
								<Input
									type="number"
									min={1}
									name="max"
									required
									defaultValue={item?.max || 3}
								/>
							</label>
							<label>
								{lang.t("Remaining")}{" "}
								<Input
									type="number"
									min={0}
									name="left"
									placeholder={lang.t("Full")}
									defaultValue={item?.left}
								/>
							</label>
						</div>
						<label>
							{lang.t("Tracker reset")}
							<Select
								aria-label={lang.t("Tracker reset")}
								value={reset}
								onChange={(e) => setReset(e.target.value as Resource["reset"])}
							>
								{(["Manual", "Phase", "Round", "Recharge"] as const).map((key, i) => (
									<option value={key} key={key}>
										{lang.t(["Manual", "Start of phase", "Start of round", "Recharge"][i])}
									</option>
								))}
							</Select>
						</label>
						{reset === "Phase" && (
							<label>
								{lang.t("Phase")}
								<Select
									aria-label={lang.t("Phase")}
									value={phase}
									onChange={(e) => setPhase(String(e.target.value))}
								>
									{b.phases
										.filter((p) => p.id !== skip || p.id === phase)
										.map((p) => (
											<option key={p.id} value={p.id}>
												{phaseName(p, skip)}
											</option>
										))}
								</Select>
							</label>
						)}
						{reset === "Recharge" && (
							<label>
								{lang.t("Recharge d6 ≥")}
								<Input
									type="number"
									min={1}
									max={6}
									required
									name="threshold"
									defaultValue={item?.threshold ?? 6}
								/>
							</label>
						)}
						<div className="EncounterBoard__editorActions">
							{item && (
								<Button
									variant="danger"
									type="button"
									onClick={() => {
										const rows = list.filter((_, i) => i !== edit);
										if (item.source)
											patch({
												resources: { ...b.resources, [id]: rows },
												hiddenResources: {
													...b.hiddenResources,
													[id]: [...(b.hiddenResources?.[id] ?? []), item.source],
												},
											});
										else save(rows);
										setEdit(null);
									}}
								>
									{lang.t("Remove tracker")}
								</Button>
							)}
							<Button variant="ghost" onClick={() => setEdit(null)}>
								{lang.t("Cancel")}
							</Button>
							<Button
								type="submit"
								variant="primary"
								onClick={(e) => e.currentTarget.form?.requestSubmit()}
							>
								{lang.t("Save tracker")}
							</Button>
						</div>
					</form>
				</Modal>
			)}
		</div>
	);
}

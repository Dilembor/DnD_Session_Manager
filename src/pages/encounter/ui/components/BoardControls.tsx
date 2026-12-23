import { useState } from "react";
import { Modal } from "../../../../shared/ui/index.js";
import { RollDice } from "../../../../features/dice/index.js";
import {
	activate,
	available,
	step,
	resources,
	type Board,
	type Resource,
	type Phase,
} from "../../model/board.ts";
import type { EncounterViewParticipant } from "../../model/contracts.ts";

export type Patch = (values: Partial<Board>, delay?: number) => void;
export function Text({ text }: { text: string }) {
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
export function Phases({ b, patch }: { b: Board; patch: Patch }) {
	const [edit, setEdit] = useState<{ p: Phase; index: number } | null>(null);
	const current = b.phases.find((p) => p.id === b.active);
	function insert(index: number) {
		setEdit({ index, p: { name: "", id: crypto.randomUUID(), every: 1, start: 1 } });
	}
	function update(p: Phase | null) {
		if (!edit) return;
		const phases = b.phases.filter((x) => x.id !== edit.p.id);
		if (p) phases.splice(edit.index, 0, p);
		patch({
			phases,
			active: phases.some((x) => x.id === b.active && available(x, b.round)) ? b.active : "p1",
		});
		setEdit(null);
	}
	return (
		<div className="dmPhases">
			<div className="dmLine">
				<b>Round {b.round}</b>
				<button title="Previous phase" onClick={() => patch(step(b, -1))}>
					‹ Prev
				</button>
				<button className="dmActive" onClick={() => patch(step(b, 1))}>
					Next phase ›
				</button>
				<button title="Reset to round 1" onClick={() => patch({ round: 1, active: "p1" })}>
					↺
				</button>
			</div>
			<div className="dmLine">
				<button title="Insert phase" onClick={() => insert(0)}>
					+
				</button>
				{b.phases.map((p, index) => (
					<span key={p.id} className="dmLine">
						<button
							disabled={!available(p, b.round)}
							className={b.active === p.id ? "dmActive" : ""}
							onClick={() => {
								if (p.id !== b.active) patch(activate(b, p.id));
							}}
						>
							{p.name}
						</button>
						{!["p1", "dm", "p2"].includes(p.id) && (
							<button title="Edit phase" onClick={() => setEdit({ p, index })}>
								✎
							</button>
						)}
						<button title="Insert phase" onClick={() => insert(index + 1)}>
							+
						</button>
					</span>
				))}
			</div>
			{current?.description && (
				<div className="dmDescription">
					<Text text={current.description} />
				</div>
			)}
			{edit && (
				<Modal
					title="Custom phase"
					type="custom"
					showFooter={false}
					onConfirm={() => {}}
					onCancel={() => setEdit(null)}
				>
					<form
						className="dmForm"
						onSubmit={(e) => {
							e.preventDefault();
							const f = new FormData(e.currentTarget);
							update({
								...edit.p,
								name: String(f.get("name")),
								description: String(f.get("desc")),
								start: Number(f.get("start")),
								every: Number(f.get("every")),
								disabled: f.has("off"),
							});
						}}
					>
						<input name="name" placeholder="Volcano eruption" required defaultValue={edit.p.name} />
						<textarea name="desc" placeholder="DC 15 DEX · 6d6 fire" defaultValue={edit.p.description} />
						<label>
							First round{" "}
							<input type="number" min={1} name="start" required defaultValue={edit.p.start} />
						</label>
						<label>
							Repeat every N rounds (0 = once){" "}
							<input name="every" type="number" min={0} required defaultValue={edit.p.every} />
						</label>
						<label>
							Position{" "}
							<input
								type="number"
								min={1}
								max={b.phases.length + 1}
								value={edit.index + 1}
								onChange={(e) => setEdit({ ...edit, index: Math.max(0, +e.target.value - 1) })}
							/>
						</label>
						<label>
							<input name="off" type="checkbox" defaultChecked={edit.p.disabled} /> Disabled
						</label>
						<button className="dmActive">Save phase</button>
						{b.phases.some((p) => p.id === edit.p.id) && (
							<button type="button" onClick={() => update(null)}>
								Delete phase
							</button>
						)}
					</form>
				</Modal>
			)}
		</div>
	);
}

export function Trackers({ b, patch, m }: { b: Board; patch: Patch; m: EncounterViewParticipant }) {
	const id = String(m.instanceId || m.id);
	const list = resources(m,b.resources[id]);
	const [edit, setEdit] = useState<number | null>(null);
	const save = (rows: Resource[]) => patch({ resources: { ...b.resources, [id]: rows } });
	const change = (index: number, changes: Partial<Resource>) =>
		save(list.map((x, i) => (i === index ? { ...x, ...changes } : x)));
	const item = edit === null ? undefined : list[edit];
	return (
		<div
			className="dmResources"
			onClick={(e) => e.stopPropagation()}
			onPointerDown={(e) => e.stopPropagation()}
		>
			{list.map((r, i) => (
				<div className="dmLine" key={i}>
					<button className="dmLabel" title="Edit tracker" onClick={() => setEdit(i)}>
						{r.name}
					</button>
					{r.reset === "Recharge" && !r.left && (
						<button
							title="Roll d6 for recharge"
							onClick={() => {
								const result = Math.floor(Math.random() * 6) + 1;
								change(i, { result, left: result >= (r.threshold || 6) ? r.max : 0 });
							}}
						>
							⚄ {r.threshold}+
						</button>
					)}
					{r.result && <span>d6·{r.result}</span>}
					<button disabled={!r.left} onClick={() => change(i, { left: r.left - 1, result: undefined })}>
						−
					</button>
					<b>
						{r.left}/{r.max}
					</b>
					<button
						disabled={r.left >= r.max}
						onClick={() => change(i, { left: r.left + 1, result: undefined })}
					>
						+
					</button>
				</div>
			))}
			<button className="dmAdd" onClick={() => setEdit(list.length)}>
				+ Tracker
			</button>
			{edit !== null && (
				<Modal
					title="Resource tracker"
					type="custom"
					onCancel={() => setEdit(null)}
					onConfirm={() => {}}
					showFooter={false}
				>
					<form
						className="dmForm"
						onSubmit={(e) => {
							e.preventDefault();
							const f = new FormData(e.currentTarget),
								max = Number(f.get("max"));
							const rows = [...list];
							rows[edit] = {
 custom:true,
								name: String(f.get("name")),
								max,
								left: Math.min(max, Number(f.get("left") || max)),
								reset: f.get("reset") as Resource["reset"],
								threshold: Number(f.get("threshold")),
							};
							save(rows);
							setEdit(null);
						}}
					>
						<input name="name" required placeholder="Explosive arrows" defaultValue={item?.name} />
						<label>
							Maximum <input type="number" min={1} name="max" required defaultValue={item?.max || 3} />
						</label>
						<label>
							Remaining{" "}
							<input type="number" min={0} name="left" placeholder="Full" defaultValue={item?.left} />
						</label>
						<label>
							Reset{" "}
							<select name="reset" defaultValue={item?.reset}>
								<option>Manual</option>
								<option value="DM">DM Phase</option>
								<option value="Round">Round</option>
								<option>Recharge</option>
							</select>
						</label>
						<label>
							Recharge d6 ≥{" "}
							<input
								type="number"
								min={1}
								max={6}
								name="threshold"
								defaultValue={item?.threshold || 6}
							/>
						</label>
						<button className="dmActive">Save tracker</button>
						{item && (
							<button
								type="button"
								onClick={() => {
									save(list.filter((_, i) => i !== edit));
									setEdit(null);
								}}
							>
								Remove tracker
							</button>
						)}
					</form>
				</Modal>
			)}
		</div>
	);
}

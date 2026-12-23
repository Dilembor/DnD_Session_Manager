import { useState } from "react";
import { Modal } from "../../../../shared/ui/index.js";
import { RollDice } from "../../../../features/dice/index.js";
import {
	resources,
	type Board,
	type Resource,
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
export function InitiativeControl({ b, patch, average }: { b: Board; patch: Patch; average: number }) {
	const [draft, setDraft] = useState<string | null>(null);
	const dc = b.manualDC ? b.dc : average;
	return <div className="dmInitiative">
		<label>
			<input type="checkbox" checked={b.custom}
				onChange={e => patch({custom:e.target.checked, dc})}/>
			Custom Initiative
		</label>
		{b.custom && <label>DC
			<input type="number" min={1} step={1} aria-label="Initiative DC"
				value={draft ?? dc}
				onChange={e => {
					const value=e.target.value;
					setDraft(value);
					if (Number.isSafeInteger(+value) && +value>0) patch({dc:+value,manualDC:true});
				}}
				onBlur={() => {
					if(draft==="") patch({dc:average,manualDC:false});
					setDraft(null);
				}}
				onKeyDown={e=>{if(e.key==="Enter"){e.stopPropagation();e.currentTarget.blur();}}}/>
		</label>}
	</div>;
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
								<option value="DM">Start of round</option>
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

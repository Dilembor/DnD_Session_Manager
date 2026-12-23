import {GridSettings} from "./GridSettings.ts";
import { useEffect, useState, type ReactNode } from "react";
import { ImageGallery } from "../../../../features/images/index.js";
import { campaignApi, type CampaignEntityRecord } from "../../../../entities/campaign/index.js";
import { Modal } from "../../../../shared/ui/index.js";
import { PanelSearch } from "./PanelSearch.tsx";
import { PanelScroll } from "./PanelScroll.tsx";
import { SpellCard, renderSpellCardContent } from "../../../../widgets/spells-browser/index.js";
import type { ReferenceTabId } from "../../../../widgets/rules-reference-modal/index.js";
import { MonsterStatBlock } from "../../../../widgets/monster-stat-block/index.js";
import type { BestiaryMonster } from "../../../../entities/bestiary/index.js";
import { EncounterRulesReferenceContent } from "./EncounterBestiary.tsx";
import type { EncounterViewParticipant as Monster } from "../../model/contracts.ts";
import type { useEncounterPageController } from "../../model/useEncounterPageController.ts";
import { initial, place, fits, species, type Board, type Tile } from "../../model/board.ts";
import { Phases, Trackers, Text, type Patch } from "./BoardControls.tsx";
import "./board.css";

const tabs: Record<string, ReferenceTabId> = {
	Monsters: "bestiary",
	Spells: "spells",
	Conditions: "conditions",
	Skills: "skills",
	Senses: "senses",
	Diseases: "diseases",
	Rules: "variantrules",
};
type Props = {
	controller: ReturnType<typeof useEncounterPageController>;
	header: (gridColumns: number, settings: Props["controller"]["displaySettings"]) => ReactNode;
	error: ReactNode;
	turns: ReactNode;
	participants: (board: Board, patch: Patch, tracker: (m: Monster) => ReactNode) => ReactNode;
	detail: (mode: "grid" | "single", monsters: Monster[], cols: number) => ReactNode;
};
export default function BoardView({ controller, header, error, turns, participants, detail }: Props) {
	const { view, gridMonsters, effectiveDisplayMode } = controller;
	const encounter = view.encounter!;
	const b = place({ ...initial, ...(encounter.dmBoard as Partial<Board>) }, gridMonsters);
	const [focus,setFocus]=useState(()=>location.pathname==="/dm-screen"||location.hash==="#dm");
 useEffect(()=>{
  if(location.pathname.includes("/encounter/"))localStorage.setItem("dm.last",location.pathname);
  if(location.hash==="#dm")history.replaceState(history.state,"",location.pathname+location.search);
  const enter=()=>setFocus(true);
  window.addEventListener("dm:focus",enter);
  return ()=>window.removeEventListener("dm:focus",enter);
 },[]);
	const [cell, setCell] = useState<{ x: number; y: number } | null>(null);
	const [gallery, setGallery] = useState(false);
	const [people, setPeople] = useState<CampaignEntityRecord[]>();
	const [tab, setTab] = useState<ReferenceTabId>();
	
	const [moving, move] = useState("");
	const [notice, warn] = useState("");
	const patch: Patch = (values, delay) => view.updateBoard({ ...b, ...values }, delay);
	const single = effectiveDisplayMode === "single" && !focus;
	useEffect(() => {
		const esc = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !cell && !document.querySelector(".Modal__overlay,.EncounterView__headerActions.is_open")) setFocus(false);
		};
		window.addEventListener("keydown", esc);
		return () => window.removeEventListener("keydown", esc);
	}, [cell]);
	useEffect(() => {
		if (!notice) return;
		const t = setTimeout(() => warn(""), 3200);
		return () => clearTimeout(t);
	}, [notice]);
	const resize = (cols: number, rows: number) => {
		const tiles:Tile[]=[];
 for(const t of [...b.tiles].sort((a,b)=>b.w*b.h-a.w*a.h)){
 const next={...t,w:Math.min(cols,t.w),h:Math.min(rows,t.h)};
 if(!fits({...b,cols,rows},next,tiles)){
 let i=0;
 for(;i<cols*rows;i++){
 next.x=i%cols;next.y=Math.floor(i/cols);
 if(fits({...b,cols,rows},next,tiles))break;
 }
 if(i===cols*rows)return warn("Not enough room. Close or shrink a panel first.");
 }
 tiles.push(next);
 }
 patch({cols,rows,tiles});
	};
	function change(tile: Tile, delay = 0) {
		if (!fits(b, tile)) return warn("Free adjacent cells first.");
		patch({ tiles: b.tiles.map((t) => (t.id === tile.id ? tile : t)) }, delay);
	}
	function drop(x: number, y: number) {
		const from = b.tiles.find((t) => t.id === moving);
		move("");
		if (!from || b.locked) return;
		const dest = b.tiles.find((t) => t.x === x && t.y === y);
		const tiles = b.tiles.map((t) =>
			t === from ? { ...t, x, y } : t === dest ? { ...t, x: from.x, y: from.y } : t,
		);
		if (tiles.every((t) => fits(b, t, tiles))) patch({ tiles });
		else warn("Not enough free cells.");
	}
	function close() {
		setCell(null);
		setTab(undefined);
		setPeople(undefined);
		setGallery(false);
	}
	function add(kind: string, name: string, data?: Record<string, unknown>) {
		if (!cell) return;
		const tile = { ...cell, w: 1, h: 1, kind, name, data, id: crypto.randomUUID() };
		if (fits(b, tile)) patch({ tiles: [...b.tiles, tile], hidden: b.hidden.filter((n) => n !== name) });
		close();
	}
	const phase = b.custom ? <Phases b={b} patch={patch} /> : turns;
	const list = () => participants(b, patch, (m) => <Trackers b={b} m={m} patch={patch} />);
	function content(t: Tile) {
		if (t.kind === "live")
			return detail("grid", gridMonsters.filter((m) => species(m) === t.name).slice(0, 1), 1);
		if (t.kind === "tracker")
			return (
				<div className="dmEmbedded">
					{phase}
					{list()}
				</div>
			);
		if (t.kind === "bestiary")
			return <MonsterStatBlock monster={t.data as BestiaryMonster} layoutMode="grid" />;
		if (t.kind === "spells") return t.data ? <SpellCard spell={t.data as import("../../../../entities/spell/index.js").SpellData} /> : null;
		if (t.kind === "image")
			return <img className="dmImage" alt={t.name} src={String(t.data?.url || "")} />;
		if (t.kind === "npc")
			return (
				<div className="dmNote">
					{Object.entries(t.data || {})
						.filter(
							([key, v]) =>
								typeof v === "string" && v && !["slug", "id", "image", "imageUrl"].includes(key),
						)
						.map(([k, v]) => (
							<p key={k}>
								<b>{k}</b> · <Text text={String(v)} />
							</p>
						))}
				</div>
			);
		if (t.kind === "notes")
			return (
				<textarea
					className="dmPlain"
					placeholder="Notes"
					value={t.text || ""}
					onChange={(e) => change({ ...t, text: e.target.value }, 300)}
				/>
			);
		return (
			<div className="dmNote">
				<b>{t.name.split("|")[0]}</b>
				{renderSpellCardContent(
					t.data?.entries ?? t.data?.entry ?? t.data?.desc ?? t.data?.description ?? t.data,
					"",
					{},
				)}
			</div>
		);
	}
	const stats = view.initiativeStats;
	return (
		<>
			<div className={"dmBoard" + (focus ? " dmFocus" : "") + (b.custom ? " dmCustom" : "")}>
				<GridSettings.Provider value={{rows:b.rows,resize}}>
 {header(b.cols, {
							updateViewMode: (mode) => {
								patch({ single: mode === "single" });
								controller.displaySettings.updateViewMode(mode);
							},
							updateGridColumns: (n) => resize(n, b.rows),
						})}</GridSettings.Provider>
{!focus && (<><div className="dmLine dmTools">
							<button aria-pressed={b.sidebar} onClick={() => patch({ sidebar: !b.sidebar })}>
								Participants
							</button>
							<label>
								<input
									type="checkbox"
									checked={b.custom}
									onChange={(e) => patch({ custom: e.target.checked })}
								/>{" "}
								Custom Initiative
							</label>
							{b.custom && (
								<>
									DC{" "}
									<input
										type="number"
										min={1}
										value={b.dc}
										onChange={(e) => patch({ dc: Math.max(1, +e.target.value) })}
									/>
									{[stats.average, stats.max, stats.weightedAverage].map((n, i) => (
										<button
											key={i}
											disabled={!Number.isFinite(+n)}
											onClick={() => patch({ dc: Math.max(1, Math.round(+n)) })}
										>
											{["Avg", "Max", "CR"][i]} {n}
										</button>
									))}
								</>
							)}
							<button aria-pressed={b.locked} onClick={() => patch({ locked: !b.locked })}>
								{b.locked ? "Unlock" : "Lock"}
							</button>
							<button onClick={() => setFocus(true)}>⛶ Focus</button>
						</div>
						{phase}
					</>
				)}
				{focus && (
					<button className="dmExit" title="Exit Focus (Esc)" onClick={() => setFocus(false)}>
						⛶
					</button>
				)}
				{error}
				<div className="dmWorkspace">
					{b.sidebar && !focus && <aside>{list()}</aside>}
					{single ? (
						detail("single", gridMonsters, 1)
					) : (
						<div
							className="dmGrid"
							style={{
								gridTemplateColumns: "repeat(" + b.cols + ",minmax(220px,1fr))",
								gridTemplateRows: "repeat(" + b.rows + ",minmax(150px,1fr))",
							}}
						>
							{Array.from({ length: b.cols * b.rows }, (_, i) => {
								const x = i % b.cols,
									y = Math.floor(i / b.cols);
								const tile = b.tiles.find((t) => t.x === x && t.y === y);
								if (!tile && b.tiles.some((t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h))
									return null;
								const pos = {
									gridColumn: x + 1 + " / span " + (tile?.w || 1),
									gridRow: y + 1 + " / span " + (tile?.h || 1),
								};
								const handlers = {
									onDragOver: (e: React.DragEvent) => {
										if (moving) e.preventDefault();
									},
									onDrop: (e: React.DragEvent) => {
										if (moving) {
											e.preventDefault();
											drop(x, y);
										}
									},
								};
								if (!tile)
									return (
										<button
											key={"empty" + i}
											{...handlers}
											style={pos}
											disabled={b.locked}
											className="dmEmpty"
											title="Add panel"
											onClick={() => setCell({ x, y })}
										>
											+
										</button>
									);
								const t = tile;
								return (
									<section key={t.id} className={"dmTile"+(t.y===0&&t.x+t.w===b.cols?" dmCorner":"")} style={pos} {...handlers}>
										<div
											className="dmLine dmHandle"
											hidden={b.locked}
											draggable={!b.locked}
											onDragStart={(e) => {
												e.dataTransfer.setData("text/plain", t.id);
												move(t.id);
											}}
											onDragEnd={() => move("")}
										>
											{!b.locked && (
												<>
													<button title="Move panel" className="dmMove" aria-label="Move panel">
														{"\u2725"}
													</button>
													<button
														title="Resize panel"
														className="dmResize"
														aria-label="Resize panel"
														onPointerDown={(event) => {
															event.preventDefault();
															event.stopPropagation();
															const grid = event.currentTarget.closest(".dmGrid")!;
															const rect = grid.getBoundingClientRect(),
																width = grid.scrollWidth / b.cols,
																height = grid.scrollHeight / b.rows;
															const el = event.currentTarget;
															el.setPointerCapture(event.pointerId);
															el.onpointerup = (e) => {
																const w = Math.min(
																	b.cols - t.x,
																	Math.max(
																		1,
																		Math.floor((e.clientX - rect.left + grid.scrollLeft) / width) -
																			t.x +
																			1,
																	),
																);
																const h = Math.min(
																	b.rows - t.y,
																	Math.max(
																		1,
																		Math.floor((e.clientY - rect.top + grid.scrollTop) / height) -
																			t.y +
																			1,
																	),
																);
																change({ ...t, w, h });
																el.onpointerup = null;
															};
														}}
													>
														{"\u2922"}
													</button>
													<button
														title="Close panel"
														onClick={() => {
															if (t.text && !confirm("Remove this panel and its text?")) return;
															patch({
																tiles: b.tiles.filter((v) => v !== t),
																hidden: t.kind === "live" ? [...b.hidden, t.name] : b.hidden,
															});
														}}
													>
														×
													</button>
												</>
											)}
										</div>
										<PanelScroll>{content(t)}</PanelScroll>
									</section>
								);
							})}
						</div>
					)}
				</div>
			</div>
			{notice && (
				<div role="status" className="dmNotice">
					{notice}
				</div>
			)}
			{gallery && (
				<ImageGallery
					isOpen
					onClose={close}
					onSelect={(img) => {
						if (img) add("image", img.displayName || img.name, { url: img.url });
					}}
				/>
			)}
			{cell && !gallery && (
				<Modal type="custom" title="Add panel" showFooter={false} onConfirm={() => {}} onCancel={close}>
					{people ? (
						<div className="dmForm">
							{!people.length && "No NPCs in this campaign."}
							{people.map((npc, i) => {
								const name =
									npc.name ||
									[npc.firstName, npc.lastName].filter(Boolean).join(" ") ||
									npc.slug ||
									"NPC";
								return (
									<button key={i} onClick={() => add("npc", name, npc)}>
										{name}
									</button>
								);
							})}
						</div>
					) : tab ? (
						<EncounterRulesReferenceContent
							forceTab initialTab={tab}
							onSelectReference={(s) => add(s.tabId, s.name, s.item)}
							selectionActionLabel="Add panel"
						/>
					) : (
						<div className="dmForm">
							<PanelSearch slug={controller.renderContext!.campaign.slug} add={add} />
							<button className="dmActive" onClick={() => add("tracker", "Participants")}>
								Participants / Initiative Tracker
							</button>
							<div className="dmLine">
								{Object.entries(tabs).map(([name, value]) => (
									<button key={name} onClick={() => setTab(value)}>
										{name}
									</button>
								))}
								<button onClick={() => setGallery(true)}>Gallery</button>
								<button
									disabled={!controller.renderContext!.campaign.slug}
									onClick={() =>
										campaignApi
											.getEntities(controller.renderContext!.campaign.slug, "npc")
											.then((items) => setPeople(items ?? []))
											.catch(() => warn("Cannot load NPCs"))
									}
								>
									NPC
								</button>
								<button onClick={() => add("notes", "Notes")}>Notes</button>
							</div>
							{gridMonsters
								.filter((m) => b.hidden.includes(species(m)))
								.map((m) => (
									<button key={m.instanceId} onClick={() => add("live", species(m))}>
										Restore · {m.name}
									</button>
								))}
						</div>
					)}
				</Modal>
			)}
		</>
	);
}

import { EditableField } from "../../../../features/editor/ui/index.js";
import {
	createNoteCardComponent,
	SimplifiedNotesProvider,
} from "../../../../features/notes/ui/index.js";
import { renderMentionText } from "../../../../features/entity-link/index.js";
import {
	getNoteListLabel,
	isNoteEmpty,
	lang,
	type SharedNote,
} from "../../../../shared/lib/index.js";
import { sessionApi } from "../../../../entities/session/index.js";
import { GridSettings } from "./GridSettings.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ImageGallery } from "../../../../features/images/index.js";
import {
	campaignApi,
	type CampaignEntityRecord,
	type CharacterData,
	type LocationData,
} from "../../../../entities/campaign/index.js";
import {
	CharacterCard,
	LocationCard,
} from "../../../../widgets/campaign-entity-card/index.js";
import { Modal } from "../../../../shared/ui/index.js";
import { PanelSearch } from "./PanelSearch.tsx";
import { PanelScroll } from "./PanelScroll.tsx";
import {
	SpellCard,
	renderSpellCardContent,
} from "../../../../widgets/spells-browser/index.js";
import type { ReferenceTabId } from "../../../../widgets/rules-reference-modal/index.js";
import { MonsterStatBlock } from "../../../../widgets/monster-stat-block/index.js";
import type { BestiaryMonster } from "../../../../entities/bestiary/index.js";
import { EncounterRulesReferenceContent } from "./EncounterBestiary.tsx";
import {
	getConditionByName,
	getCreatureByName,
	getDiseaseByName,
	getSenseByName,
	getSkillByName,
	getSpellByName,
	getVariantRuleByName,
} from "../../../../features/rules-reference/model.js";
import type { EncounterViewParticipant as Monster } from "../../model/contracts.ts";
import type { useEncounterPageController } from "../../model/useEncounterPageController.ts";
import {
	normalizeBoardState,
	resizeBoard,
	fits,
	linkPhaseTile,
	prunePhaseTileLinks,
	species,
	emptyPlayerPhase,
	tileAtPointer,
	planTileChange,
	unlinkPhaseTile,
	type Board,
	type Tile,
} from "../../model/board.ts";
import { usePhaseTileLinks } from "../../model/usePhaseTileLinks.ts";
import { Phases, InitiativeControl, Trackers, type Patch } from "./BoardControls.tsx";
import { PhaseTileLinksOverlay } from "./PhaseTileLinksOverlay.tsx";
import "../../../../assets/components/EncounterBoard.css";

const EncounterNote = createNoteCardComponent({
	EditableField,
	renderMentionText,
});

const tabs: Record<string, ReferenceTabId> = {
	Monsters: "bestiary",
	Spells: "spells",
	Conditions: "conditions",
	Skills: "skills",
	Senses: "senses",
	Diseases: "diseases",
	Rules: "variantrules",
};
type NotePickerItem = {
	id: string;
	label: string;
	scope: "session" | "scene" | "campaign";
	scopeLabel?: string;
	note: SharedNote;
};

type Props = {
	controller: ReturnType<typeof useEncounterPageController>;
	header: (
		gridColumns: number,
		settings: {
			updateViewMode(mode: "grid" | "single"): void;
			updateGridColumns(columns: number): void;
		},
		boardMode: "grid" | "single",
	) => ReactNode;
	error: ReactNode;
	turns: ReactNode;
	participants: (board: Board, patch: Patch, tracker: (m: Monster) => ReactNode) => ReactNode;
	detail: (mode: "grid" | "single", monsters: Monster[], cols: number) => ReactNode;
};
export default function BoardView({
	controller,
	header,
	error,
	turns,
	participants,
	detail,
}: Props) {
	const { view, gridMonsters } = controller;
	const encounter = view.encounter!;

	const average = Math.max(1, Math.round(Number(view.initiativeStats.average)) || 11);
	const b = normalizeBoardState(encounter.dmBoard as Partial<Board>, gridMonsters);
	if (!b.manualDC) b.dc = average;
	const skip = emptyPlayerPhase(encounter.monsters, b.dc);
	if (b.active === skip) b.active = skip === "p1" ? "p2" : "p1";
	const [focus, setFocus] = useState(false);
	const [cell, setCell] = useState<{ x: number; y: number } | null>(null);
	const [dragOverCell, setDragOverCell] = useState<string | null>(null);
	const [gallery, setGallery] = useState(false);
	const [entityPicker, setEntityPicker] = useState<{
		kind: "npc" | "characters" | "locations";
		items: CampaignEntityRecord[];
	}>();
	const [notePicker, setNotePicker] = useState<{
		loading: boolean;
		sessionNotes: NotePickerItem[];
		campaignNotes: NotePickerItem[];
	} | null>(null);
	const [tab, setTab] = useState<ReferenceTabId>();

	const [preview, setPreview] = useState<ReturnType<typeof planTileChange> | null>(null);
	const boardRef = useRef<HTMLDivElement | null>(null);
	const dragCleanup = useRef<(() => void) | null>(null);
	useEffect(() => () => dragCleanup.current?.(), []);
	const [notice, warn] = useState("");
	const patch: Patch = (values, delay) => view.updateBoard({ ...b, ...values }, delay);
	const single = b.single && !focus;
	const phaseLinks = usePhaseTileLinks({
		board: b,
		boardRef,
		enabled: b.custom && !single,
		suspended: Boolean(preview),
		onLinkTile: (phaseId, tileId) => patch({ phases: linkPhaseTile(b, phaseId, tileId).phases }),
		onUnlinkTile: (phaseId, tileId) =>
			patch({ phases: unlinkPhaseTile(b, phaseId, tileId).phases }),
	});
	useEffect(() => {
		const esc = (e: KeyboardEvent) => {
			if (
				e.key === "Escape" &&
				!cell &&
				!document.querySelector(".Modal__overlay,.EncounterView__headerActions.is_open")
			)
				setFocus(false);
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
		if (b.locked) return;
		try {
			patch(resizeBoard(b, cols, rows));
		} catch {
			warn(lang.t("Not enough room. Close or shrink a panel first."));
		}
	};
	function change(tile: Tile, delay = 0) {
		if (!fits(b, tile)) return warn(lang.t("Free adjacent cells first."));
		patch({ tiles: b.tiles.map((t) => (t.id === tile.id ? tile : t)) }, delay);
	}
	function drag(event: React.PointerEvent<HTMLButtonElement>, tile: Tile, resize: boolean) {
		if (event.button !== 0 || b.locked || dragCleanup.current) return;
		event.preventDefault();
		event.stopPropagation();
		const el = event.currentTarget;
		const grid = el.closest(".EncounterBoard__grid") as HTMLElement;
		const style = getComputedStyle(grid);
		const gapX = parseFloat(style.columnGap) || 0,
			gapY = parseFloat(style.rowGap) || 0;
		const columns = style.gridTemplateColumns.split(" ").map(parseFloat);
		const rows = style.gridTemplateRows.split(" ").map(parseFloat);
		function track(offset: number, sizes: number[], gap: number) {
			for (let i = 0; i < sizes.length; i++) {
				if (offset < sizes[i] + gap / 2) return i;
				offset -= sizes[i] + gap;
			}
			return sizes.length - 1;
		}
		const panel = el.closest(".EncounterBoard__tile") as HTMLElement;
		const bounds = panel.getBoundingClientRect();
		let ghost: HTMLElement | undefined;
		function moveGhost(e: PointerEvent) {
			if (!ghost) {
				ghost = panel.cloneNode(true) as HTMLElement;
				ghost.inert = true;
				ghost.classList.add("EncounterBoard__ghost");
				ghost.setAttribute("aria-hidden", "true");
				ghost.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
				ghost.style.width = bounds.width + "px";
				ghost.style.height = bounds.height + "px";
				document.body.appendChild(ghost);
				const scroll = ghost.querySelector(".EncounterBoard__scroll");
				if (scroll)
					scroll.scrollTop = panel.querySelector(".EncounterBoard__scroll")?.scrollTop ?? 0;
			}
			ghost.style.transform =
				"translate3d(" +
				(bounds.left + e.clientX - event.clientX) +
				"px," +
				(bounds.top + e.clientY - event.clientY) +
				"px,0)";
		}
		const plan = (e: PointerEvent) => {
			const rect = grid.getBoundingClientRect();
			const x = track(
				e.clientX - rect.left - grid.clientLeft + grid.scrollLeft,
				columns,
				gapX,
			);
			const y = track(e.clientY - rect.top - grid.clientTop + grid.scrollTop, rows, gapY);
			const candidate = tileAtPointer(b, tile, x, y, resize);
			const result = planTileChange(b, tile, candidate, !resize);
			if (
				e.clientX < rect.left ||
				e.clientX > rect.right ||
				e.clientY < rect.top ||
				e.clientY > rect.bottom
			)
				result.valid = false;
			return result;
		};
		const clear = () => {
			el.onpointermove = el.onpointerup = el.onpointercancel = el.onlostpointercapture = null;
			ghost?.remove();
			dragCleanup.current = null;
			setPreview(null);
		};
		el.setPointerCapture(event.pointerId);
		dragCleanup.current = clear;
		el.onpointermove = (e) => {
			if (!resize) moveGhost(e);
			setPreview(plan(e));
		};
		el.onpointercancel = el.onlostpointercapture = clear;
		el.onpointerup = (e) => {
			clear();
			if (Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 3) return;
			const result = plan(e);
			if (result.valid) patch({ tiles: result.tiles });
			else warn(lang.t("Not enough free cells."));
		};
	}
	function close() {
		setCell(null);
		setTab(undefined);
		setEntityPicker(undefined);
		setNotePicker(null);
		setGallery(false);
	}
	function openEntityPicker(kind: "npc" | "characters" | "locations") {
		const slug = controller.renderContext!.campaign.slug;
		if (!slug) return;
		campaignApi
			.getEntities(slug, kind)
			.then((items) => setEntityPicker({ kind, items: items ?? [] }))
			.catch(() => warn(lang.t("Cannot load NPCs")));
	}
	function mapNotePickerItems(
		notes: unknown,
		scope: NotePickerItem["scope"],
		prefix: string,
		scopeLabel?: string,
	): NotePickerItem[] {
		if (!Array.isArray(notes)) return [];
		return (notes as SharedNote[])
			.filter((note) => note && typeof note === "object" && !isNoteEmpty(note))
			.map((note, index) => ({
				id: `${prefix}:${String(note.id ?? index)}`,
				label: getNoteListLabel(note) || lang.t("Notes"),
				scope,
				scopeLabel,
				note,
			}));
	}
	function openNotePicker() {
		const { campaign, sessionId } = controller.renderContext!;
		const campaignNotes = mapNotePickerItems(campaign.notes, "campaign", "campaign");
		const shouldLoadSession = Boolean(campaign.slug && sessionId);
		setNotePicker({
			loading: shouldLoadSession,
			sessionNotes: [],
			campaignNotes,
		});
		if (!shouldLoadSession) return;
		sessionApi
			.getSession(campaign.slug, String(sessionId))
			.then((session) => {
				const data =
					session && typeof session.data === "object" && session.data !== null
						? (session.data as Record<string, unknown>)
						: {};
				const sessionNotes = [
					...mapNotePickerItems(data.notes, "session", "session"),
					...(Array.isArray(data.scenes)
						? data.scenes.flatMap((scene, sceneIndex) => {
								if (!scene || typeof scene !== "object") return [];
								const sceneRecord = scene as Record<string, unknown>;
								const sceneName =
									typeof sceneRecord.name === "string" && sceneRecord.name.trim()
										? sceneRecord.name.trim()
										: lang.t("Scene notes");
								return mapNotePickerItems(
									sceneRecord.notes,
									"scene",
									`scene:${String(sceneRecord.id ?? sceneIndex)}`,
									sceneName,
								);
							})
						: []),
				];
				setNotePicker((prev) => (prev ? { ...prev, loading: false, sessionNotes } : null));
			})
			.catch(() => {
				setNotePicker((prev) => (prev ? { ...prev, loading: false } : null));
				warn(lang.t("Cannot load session notes"));
			});
	}
	function addExistingNote(item: NotePickerItem) {
		add("notes", item.label || lang.t("Notes"), undefined, {
			title: item.note.title || undefined,
			text: item.note.text || "",
			images:
				Array.isArray(item.note.images) && item.note.images.length
					? [...item.note.images]
					: undefined,
		});
	}
	function addAtCell(
		targetCell: { x: number; y: number },
		kind: string,
		name: string,
		data?: Record<string, unknown>,
		extra?: Partial<Pick<Tile, "title" | "text" | "images">>,
	) {
		const tile = { ...targetCell, w: 1, h: 1, kind, name, data, ...extra, id: crypto.randomUUID() };
		if (fits(b, tile)) {
			patch({ tiles: [...b.tiles, tile], hidden: b.hidden.filter((n) => n !== name) });
			return true;
		}
		return false;
	}
	function add(
		kind: string,
		name: string,
		data?: Record<string, unknown>,
		extra?: Partial<Pick<Tile, "title" | "text" | "images">>,
	) {
		if (!cell) return;
		addAtCell(cell, kind, name, data, extra);
		close();
	}
	async function handleCellDrop(
		event: React.DragEvent<HTMLButtonElement>,
		targetCell: { x: number; y: number },
	) {
		event.preventDefault();
		setDragOverCell(null);
		if (b.locked) return;

		const participantPayload = event.dataTransfer.getData("application/x-prm-participant");
		if (participantPayload) {
			try {
				const parsed = JSON.parse(participantPayload) as { name?: unknown };
				const name = typeof parsed?.name === "string" ? parsed.name.trim() : "";
				if (!name) return;
				addAtCell(targetCell, "live", name);
			} catch {
				warn(lang.t("Could not add item to panel."));
			}
			return;
		}

		const rulesLinkPayload = event.dataTransfer.getData("application/x-prm-rules-link");
		if (!rulesLinkPayload) return;
		try {
			const parsed = JSON.parse(rulesLinkPayload) as { type?: unknown; name?: unknown };
			const rawType = typeof parsed?.type === "string" ? parsed.type : "";
			const rawName = typeof parsed?.name === "string" ? parsed.name.trim() : "";
			if (!rawName) return;

			const config: Record<
				string,
				{ kind: string; load: (value: string) => Promise<unknown> }
			> = {
				spell: { kind: "spells", load: getSpellByName },
				creature: { kind: "bestiary", load: getCreatureByName },
				bestiary: { kind: "bestiary", load: getCreatureByName },
				condition: { kind: "conditions", load: getConditionByName },
				status: { kind: "conditions", load: getConditionByName },
				disease: { kind: "diseases", load: getDiseaseByName },
				skill: { kind: "skills", load: getSkillByName },
				sense: { kind: "senses", load: getSenseByName },
				variantrule: { kind: "variantrules", load: getVariantRuleByName },
			};
			const entry = config[rawType];
			if (!entry) return;
			const resolved = await entry.load(rawName);
			if (!resolved || typeof resolved !== "object") {
				warn(lang.t("Could not find item: {name}", { name: rawName }));
				return;
			}
			const record = resolved as Record<string, unknown>;
			const resolvedName =
				typeof record.name === "string" && record.name.trim() ? record.name : rawName;
			addAtCell(targetCell, entry.kind, resolvedName, record);
		} catch {
			warn(lang.t("Could not add item to panel."));
		}
	}
	const phases = (
		<Phases
			skip={skip}
			b={b}
			patch={patch}
			monsters={encounter.monsters}
			begin={view.beginPhase}
			canLinkTiles={b.custom && !single && b.tiles.length > 0}
			linkingPhaseId={phaseLinks.linkingPhaseId}
			highlightedPhaseIds={phaseLinks.highlightedPhaseIds}
			onStartPhaseLink={phaseLinks.startLinkDrag}
			onPhaseHoverChange={phaseLinks.setHoveredPhaseId}
			onPhaseFocusVisibleChange={phaseLinks.setFocusedPhaseId}
		/>
	);
	const initiative = <InitiativeControl b={b} patch={patch} average={average} />;
	const tracker = (m: Monster) => <Trackers skip={skip} b={b} m={m} patch={patch} />;
	const list = () => participants(b, patch, tracker);
	function remove(t: Tile) {
		const nextTiles = b.tiles.filter((v) => v.id !== t.id);
		patch({
			tiles: nextTiles,
			phases: prunePhaseTileLinks(b.phases, nextTiles),
			hidden: t.kind === "live" ? [...b.hidden, t.name] : b.hidden,
		});
	}
	function content(t: Tile) {
		if (t.kind === "live")
			return detail("grid", gridMonsters.filter((m) => species(m) === t.name).slice(0, 1), 1);
		if (t.kind === "tracker") return <div className="EncounterBoard__embedded">{list()}</div>;
		if (t.kind === "bestiary")
			return <MonsterStatBlock monster={t.data as BestiaryMonster} layoutMode="grid" />;
		if (t.kind === "spells")
			return t.data ? (
				<SpellCard spell={t.data as import("../../../../entities/spell/index.js").SpellData} />
			) : null;
		if (t.kind === "image")
			return (
				<img className="EncounterBoard__image" alt={t.name} src={String(t.data?.url || "")} />
			);
		if (t.kind === "npc" || t.kind === "characters")
			return (
				<CharacterCard
					character={t.data as CharacterData}
					campaignSlug={controller.renderContext!.campaign.slug}
					type={t.kind}
					viewMode="modal"
					showDeleteButton={false}
					showHeader={false}
					onChange={(_, next) => change({ ...t, data: next as Record<string, unknown> }, 300)}
				/>
			);
		if (t.kind === "locations")
			return (
				<LocationCard
					location={t.data as LocationData}
					campaignSlug={controller.renderContext!.campaign.slug}
					viewMode="modal"
					showDeleteButton={false}
					showHeader={false}
					onChange={(_, next) => change({ ...t, data: next as Record<string, unknown> }, 300)}
				/>
			);
		if (t.kind === "notes")
			return (
				<SimplifiedNotesProvider simplifiedNotesEnabled>
					<EncounterNote
						note={t.title ? { ...t, text: [t.title, t.text].filter(Boolean).join("\n\n") } : t}
						isLast
						campaignSlug={controller.renderContext!.campaign.slug}
						collapsible={false}
						onToggleCollapse={() => {}}
						onTitleChange={(_, title) => change({ ...t, title }, 300)}
						onTextChange={(_, text) => change({ ...t, title: undefined, text }, 300)}
						onImagesChange={(_, images) => change({ ...t, images })}
						onDelete={() => remove(t)}
					/>
				</SimplifiedNotesProvider>
			);
		return (
			<div className="EncounterBoard__note">
				<b className="EncounterBoard__ruleTitle">{t.name.split("|")[0]}</b>
				{renderSpellCardContent(
					t.data?.entries ?? t.data?.entry ?? t.data?.desc ?? t.data?.description ?? t.data,
					"",
					{},
				)}
			</div>
		);
	}
	return (
		<>
			<div
				ref={boardRef}
				onPointerLeave={phaseLinks.clearHover}
				className={
					"EncounterBoard" +
					(focus ? " EncounterBoard__focus" : "") +
					(b.custom ? " EncounterBoard__custom" : "") +
					(phaseLinks.linkingPhaseId ? " is_linking_phase" : "") +
					(phaseLinks.isDisconnecting ? " is_disconnecting_phase_link" : "")
				}
			>
				<GridSettings.Provider
					value={{
						rows: b.rows,
						resize,
						locked: b.locked,
						focus,
						toggleLock: () => patch({ locked: !b.locked }),
						toggleFocus: () => setFocus((v) => !v),
						initiativeControl: initiative,
					}}
				>
					{header(
						b.cols,
						{
							updateViewMode: (mode) => {
								patch({ single: mode === "single" });
							},
							updateGridColumns: (n) => resize(n, b.rows),
						},
						single ? "single" : "grid",
					)}
				</GridSettings.Provider>
				{b.custom ? (
					<div className="EncounterBoard__line EncounterBoard__tools">{phases}</div>
				) : (
					turns
				)}
				{focus && (
					<button
						className="EncounterBoard__exit"
						aria-label={lang.t("Exit DM Screen (Esc)")}
						title={lang.t("Exit DM Screen (Esc)")}
						onClick={() => setFocus(false)}
					>
						⛶
					</button>
				)}

				{error}
				<div className="EncounterBoard__workspace">
					{single && <aside>{list()}</aside>}
					{single ? (
						detail("single", gridMonsters, 1)
					) : (
						<div
							className="EncounterBoard__grid"
							style={{
								gridTemplateColumns: "repeat(" + b.cols + ",minmax(220px,1fr))",
								gridTemplateRows: "repeat(" + b.rows + ",minmax(150px,1fr))",
							}}
						>
							{preview?.preview.map((t) => (
								<div
									key={"preview-" + t.id}
									aria-hidden="true"
									className={"EncounterBoard__preview" + (preview.valid ? "" : " is_invalid")}
									style={{
										gridColumn:
											Math.max(0, Math.min(b.cols - t.w, t.x)) + 1 + " / span " + t.w,
										gridRow: Math.max(0, Math.min(b.rows - t.h, t.y)) + 1 + " / span " + t.h,
									}}
								/>
							))}
							{Array.from({ length: b.cols * b.rows }, (_, i) => {
								const x = i % b.cols,
									y = Math.floor(i / b.cols);
								const tile = b.tiles.find((t) => t.x === x && t.y === y);
								if (
									!tile &&
									b.tiles.some((t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h)
								)
									return null;
								const pos = {
									gridColumn: x + 1 + " / span " + (tile?.w || 1),
									gridRow: y + 1 + " / span " + (tile?.h || 1),
								};
								if (!tile) {
									const cellKey = `${x},${y}`;
									const isDropTarget = dragOverCell === cellKey;
									return (
										<button
											key={"empty" + i}
											style={pos}
											disabled={b.locked}
											className={
												"EncounterBoard__empty" + (isDropTarget ? " is_dropTarget" : "")
											}
											aria-label={lang.t("Add panel")}
											title={lang.t("Add panel")}
											onClick={() => setCell({ x, y })}
											onDragOver={(event) => {
												if (b.locked) return;
												const types = event.dataTransfer.types;
												if (
													types.includes("application/x-prm-participant") ||
													types.includes("application/x-prm-rules-link")
												) {
													event.preventDefault();
													event.dataTransfer.dropEffect = "copy";
													if (dragOverCell !== cellKey) setDragOverCell(cellKey);
												}
											}}
											onDragLeave={() => {
												if (dragOverCell === cellKey) setDragOverCell(null);
											}}
											onDrop={(event) => void handleCellDrop(event, { x, y })}
										>
											+
										</button>
									);
								}
								const t = tile;
								const isPhaseActiveLinked = phaseLinks.activeLinkedTileIds.has(t.id);
								const isPhaseHoverLinked = phaseLinks.hoverLinkedTileIds.has(t.id);
								const isLinkTarget = phaseLinks.linkTargetTileId === t.id;
								return (
									<section
										key={t.id}
										data-tile-id={t.id}
										className={
											"EncounterBoard__tile" +
											(t.y === 0 && t.x + t.w === b.cols ? " EncounterBoard__corner" : "") +
											(isPhaseActiveLinked ? " is_phaseActiveLinked" : "") +
											(isPhaseHoverLinked ? " is_phaseHoverLinked" : "") +
											(isLinkTarget ? " is_linkTarget" : "")
										}
										style={pos}
										onPointerEnter={() => phaseLinks.setHoveredTileId(t.id)}
										onPointerLeave={() => phaseLinks.setHoveredTileId(null)}
									>
										<div
											className="EncounterBoard__line EncounterBoard__handle"
											hidden={b.locked}
										>
											{!b.locked && (
												<>
													<button
														aria-label={lang.t("Move panel")}
														title={lang.t("Move panel")}
														className="EncounterBoard__move"
														onPointerDown={(event) => drag(event, t, false)}
													>
														{"\u2725"}
													</button>
													<button
														aria-label={lang.t("Resize panel")}
														title={lang.t("Resize panel")}
														className="EncounterBoard__resize"
														onPointerDown={(event) => drag(event, t, true)}
													>
														{"\u2922"}
													</button>
													<button
														className="EncounterBoard__close"
														aria-label={lang.t("Close panel")}
														title={lang.t("Close panel")}
														onClick={() => remove(t)}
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
				{b.custom && !single && (
					<PhaseTileLinksOverlay
						geometry={phaseLinks.geometry}
						onSocketPointerDown={phaseLinks.startSocketInteraction}
						onSocketKeyboardUnlink={phaseLinks.unlinkByKeyboard}
						onSocketHoverChange={phaseLinks.setHoveredSocket}
						onSocketFocusChange={phaseLinks.setFocusedSocket}
					/>
				)}
			</div>
			{notice && (
				<div role="status" className="EncounterBoard__notice">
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
				<Modal
					type="custom"
					title={notePicker ? lang.t("Notes") : lang.t("Add panel")}
					className={
						tab ? undefined : "EncounterBoard__editorModal EncounterBoard__panelModal"
					}
					showFooter={false}
					onConfirm={() => {}}
					onCancel={close}
				>
					{notePicker ? (
						<div className="EncounterBoard__form EncounterBoard__notePicker">
							<button
								className="EncounterBoard__active EncounterBoard__pickerItem"
								onClick={() => add("notes", lang.t("Notes"))}
							>
								<span>{lang.t("New note")}</span>
								<small>{lang.t("Only in this encounter")}</small>
							</button>
							{(notePicker.loading || notePicker.sessionNotes.length > 0) && (
								<div className="EncounterBoard__pickerSection">
									<div className="EncounterBoard__pickerHeading">
										{lang.t("Session notes")}
									</div>
									{notePicker.loading ? (
										<div className="EncounterBoard__pickerEmpty">{lang.t("Loading...")}</div>
									) : (
										<div className="EncounterBoard__pickerList">
											{notePicker.sessionNotes.map((item) => (
												<button
													key={item.id}
													className="EncounterBoard__pickerItem"
													onClick={() => addExistingNote(item)}
												>
													<span>{item.label}</span>
													{item.scopeLabel && <small>{item.scopeLabel}</small>}
												</button>
											))}
										</div>
									)}
								</div>
							)}
							{notePicker.campaignNotes.length > 0 && (
								<div className="EncounterBoard__pickerSection">
									<div className="EncounterBoard__pickerHeading">
										{lang.t("Campaign notes")}
									</div>
									<div className="EncounterBoard__pickerList">
										{notePicker.campaignNotes.map((item) => (
											<button
												key={item.id}
												className="EncounterBoard__pickerItem"
												onClick={() => addExistingNote(item)}
											>
												<span>{item.label}</span>
											</button>
										))}
									</div>
								</div>
							)}
							{!notePicker.loading &&
								!notePicker.sessionNotes.length &&
								!notePicker.campaignNotes.length && (
									<div className="EncounterBoard__pickerEmpty">
										{lang.t("No notes in campaign or session yet")}
									</div>
								)}
							<button onClick={() => setNotePicker(null)}>{lang.t("Back")}</button>
						</div>
					) : entityPicker ? (
						<div className="EncounterBoard__form">
							{!entityPicker.items.length &&
								lang.t(
									entityPicker.kind === "locations"
										? "No locations yet"
										: entityPicker.kind === "characters"
											? "No characters yet"
											: "No NPCs in this campaign.",
								)}
							{entityPicker.items.map((entity, i) => {
								const name =
									entity.name ||
									[entity.firstName, entity.lastName].filter(Boolean).join(" ") ||
									entity.slug ||
									entityPicker.kind;
								return (
									<button key={i} onClick={() => add(entityPicker.kind, name, entity)}>
										{name}
									</button>
								);
							})}
						</div>
					) : tab ? (
						<EncounterRulesReferenceContent
							forceTab
							initialTab={tab}
							onSelectReference={(s) => add(s.tabId, s.name, s.item)}
							selectionActionLabel={lang.t("Add panel")}
						/>
					) : (
						<div className="EncounterBoard__form">
							<PanelSearch slug={controller.renderContext!.campaign.slug} add={add} />
							<button
								className="EncounterBoard__active"
								onClick={() => add("tracker", "Participants")}
							>
								{lang.t("Participants / Initiative Tracker")}
							</button>
							<div className="EncounterBoard__line">
								{Object.entries(tabs).map(([name, value]) => (
									<button key={name} onClick={() => setTab(value)}>
										{lang.t(name)}
									</button>
								))}
								<button onClick={() => setGallery(true)}>{lang.t("Gallery")}</button>
								<button
									disabled={!controller.renderContext!.campaign.slug}
									onClick={() => openEntityPicker("npc")}
								>
									{lang.t("NPC")}
								</button>
								<button
									disabled={!controller.renderContext!.campaign.slug}
									onClick={() => openEntityPicker("characters")}
								>
									{lang.t("Characters")}
								</button>
								<button
									disabled={!controller.renderContext!.campaign.slug}
									onClick={() => openEntityPicker("locations")}
								>
									{lang.t("Locations")}
								</button>
								<button onClick={openNotePicker}>{lang.t("Notes")}</button>
							</div>
							{gridMonsters
								.filter((m) => b.hidden.includes(species(m)))
								.map((m) => (
									<button key={m.instanceId} onClick={() => add("live", species(m))}>
										{lang.t("Restore")} · {m.name}
									</button>
								))}
						</div>
					)}
				</Modal>
			)}
		</>
	);
}

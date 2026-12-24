import { classNames, lang } from "../../../shared/lib/index.js";
import {
	getEncounterParticipants,
	getEncounterParticipantName,
	isObjectSnapshot,
	snapshotsEqual,
	type SnapshotRecord,
} from "../model/aiResponseModal.ts";

interface BoardDiffEntry {
	id: string;
	kind: "added" | "removed" | "modified";
	label: string;
	detail: string;
}

function asBoard(snapshot: unknown): SnapshotRecord | null {
	if (!isObjectSnapshot(snapshot) || !isObjectSnapshot(snapshot.dmBoard)) return null;
	return snapshot.dmBoard;
}

function formatTileCoords(tile: SnapshotRecord): string {
	const coords = `(${String(tile.x ?? 0)}, ${String(tile.y ?? 0)}, ${String(tile.w ?? 1)}×${String(tile.h ?? 1)})`;
	return tile.kind === "notes"
		? [coords, tile.title, tile.text].filter(Boolean).join(" · ")
		: coords;
}

function collectBoardSettingsDiff(
	before: SnapshotRecord | null,
	after: SnapshotRecord | null,
): BoardDiffEntry[] {
	if (!before && !after) return [];
	const rows: BoardDiffEntry[] = [];
	const check = (key: string, label: string, format: (v: unknown) => string) => {
		const bv = before ? before[key] : undefined;
		const av = after ? after[key] : undefined;
		if (snapshotsEqual(bv, av)) return;
		rows.push({
			id: `setting:${key}`,
			kind: before === null ? "added" : after === null ? "removed" : "modified",
			label,
			detail:
				before === null
					? format(av)
					: after === null
						? format(bv)
						: `${format(bv)} → ${format(av)}`,
		});
	};
	const beforeGrid = before ? `${String(before.cols ?? 4)}×${String(before.rows ?? 2)}` : "—";
	const afterGrid = after ? `${String(after.cols ?? 4)}×${String(after.rows ?? 2)}` : "—";
	if (beforeGrid !== afterGrid) {
		rows.push({
			id: "setting:grid",
			kind: before === null ? "added" : after === null ? "removed" : "modified",
			label: lang.t("Grid"),
			detail: `${beforeGrid} → ${afterGrid}`,
		});
	}
	check("manualDC", lang.t("Manual DC"), (v) => lang.t(v ? "On" : "Off"));
	check("sidebar", lang.t("Sidebar"), (v) => lang.t(v ? "On" : "Off"));
	check("hidden", lang.t("Hidden panels"), (v) => JSON.stringify(v ?? []));
	check("hiddenResources", lang.t("Hidden trackers"), (v) => JSON.stringify(v ?? {}));
	check("custom", lang.t("Group initiative"), (v) => lang.t(v ? "On" : "Off"));
	check("dc", lang.t("DC"), (v) => (v == null ? "—" : String(v)));
	check("round", lang.t("Round"), (v) => (v == null ? "—" : String(v)));
	check("active", lang.t("Active phase"), (v) => (v == null ? "—" : String(v)));
	check("locked", lang.t("Lock"), (v) => lang.t(v ? "On" : "Off"));
	check("single", lang.t("View mode"), (v) => lang.t(v ? "Preview" : "Grid"));
	return rows;
}

function collectKeyedDiff(
	beforeList: unknown,
	afterList: unknown,
	getKey: (item: SnapshotRecord) => string,
	getLabel: (item: SnapshotRecord) => string,
	getDetail: (item: SnapshotRecord) => string,
	prefix: string,
): BoardDiffEntry[] {
	const beforeItems = Array.isArray(beforeList) ? beforeList.filter(isObjectSnapshot) : [];
	const afterItems = Array.isArray(afterList) ? afterList.filter(isObjectSnapshot) : [];
	const beforeMap = new Map(beforeItems.map((item) => [getKey(item), item]));
	const afterMap = new Map(afterItems.map((item) => [getKey(item), item]));
	const entries: BoardDiffEntry[] = [];
	for (const key of new Set([...beforeMap.keys(), ...afterMap.keys()])) {
		const b = beforeMap.get(key);
		const a = afterMap.get(key);
		if (b && !a) {
			entries.push({
				id: `${prefix}:${key}`,
				kind: "removed",
				label: getLabel(b),
				detail: getDetail(b),
			});
		} else if (!b && a) {
			entries.push({
				id: `${prefix}:${key}`,
				kind: "added",
				label: getLabel(a),
				detail: getDetail(a),
			});
		} else if (b && a && !snapshotsEqual(b, a)) {
			entries.push({
				id: `${prefix}:${key}`,
				kind: "modified",
				label: getLabel(a),
				detail: `${getDetail(b)} → ${getDetail(a)}`,
			});
		}
	}
	return entries;
}

function collectResourceDiff(
	before: SnapshotRecord | null,
	after: SnapshotRecord | null,
	participantNames: Map<string, string>,
): BoardDiffEntry[] {
	const beforeRes = before && isObjectSnapshot(before.resources) ? before.resources : {};
	const afterRes = after && isObjectSnapshot(after.resources) ? after.resources : {};
	const entries: BoardDiffEntry[] = [];
	for (const pid of new Set([...Object.keys(beforeRes), ...Object.keys(afterRes)])) {
		const owner = participantNames.get(pid) || pid;
		const sub = collectKeyedDiff(
			beforeRes[pid],
			afterRes[pid],
			(r) => String(r.source || r.name || ""),
			(r) => `${owner} · ${String(r.name || "")}`,
			(r) => `${String(r.left ?? 0)}/${String(r.max ?? 0)} (${String(r.reset || "Manual")})`,
			`res:${pid}`,
		);
		entries.push(...sub);
	}
	return entries;
}

function collectCombatStateDiff(before: unknown, after: unknown): BoardDiffEntry[] {
	const bObj = isObjectSnapshot(before) ? before : {};
	const aObj = isObjectSnapshot(after) ? after : {};
	const entries: BoardDiffEntry[] = [];
	if (!snapshotsEqual(bObj.round, aObj.round)) {
		entries.push({
			id: "combat:round",
			kind: "modified",
			label: lang.t("Round"),
			detail: `${String(bObj.round ?? "—")} → ${String(aObj.round ?? "—")}`,
		});
	}
	const participants = getEncounterParticipants(after ?? before);
	const participantNames = new Map<string, string>(
		participants.map((p) => [
			String(p.instanceId ?? p.id ?? ""),
			getEncounterParticipantName(p),
		]),
	);
	if (!snapshotsEqual(bObj.currentTurnId, aObj.currentTurnId)) {
		const bName =
			participantNames.get(String(bObj.currentTurnId ?? "")) ||
			String(bObj.currentTurnId ?? "—");
		const aName =
			participantNames.get(String(aObj.currentTurnId ?? "")) ||
			String(aObj.currentTurnId ?? "—");
		entries.push({
			id: "combat:turn",
			kind: "modified",
			label: lang.t("Current turn"),
			detail: `${bName} → ${aName}`,
		});
	}
	const bBoard = asBoard(before);
	const aBoard = asBoard(after);
	const bAc = bBoard && isObjectSnapshot(bBoard.ac) ? bBoard.ac : {};
	const aAc = aBoard && isObjectSnapshot(aBoard.ac) ? aBoard.ac : {};
	for (const pid of new Set([...Object.keys(bAc), ...Object.keys(aAc)])) {
		if (snapshotsEqual(bAc[pid], aAc[pid])) continue;
		entries.push({
			id: `combat:ac:${pid}`,
			kind: bAc[pid] === undefined ? "added" : aAc[pid] === undefined ? "removed" : "modified",
			label: `${participantNames.get(pid) || pid} · ${lang.t("AC")}`,
			detail: `${String(bAc[pid] ?? "—")} → ${String(aAc[pid] ?? "—")}`,
		});
	}
	const bMap = new Map(
		getEncounterParticipants(before).map((p) => [String(p.instanceId ?? p.id ?? ""), p]),
	);
	const aMap = new Map(
		getEncounterParticipants(after).map((p) => [String(p.instanceId ?? p.id ?? ""), p]),
	);
	for (const pid of new Set([...bMap.keys(), ...aMap.keys()])) {
		const bp = bMap.get(pid);
		const ap = aMap.get(pid);
		if (!bp || !ap) continue;
		const name = getEncounterParticipantName(ap);
		const changes: string[] = [];
		if (!snapshotsEqual(bp.currentHp, ap.currentHp)) {
			changes.push(
				`${lang.t("HP")}: ${String(bp.currentHp ?? "—")} → ${String(ap.currentHp ?? "—")}`,
			);
		}
		if (!snapshotsEqual(bp.initiative, ap.initiative)) {
			changes.push(
				`${lang.t("Initiative")}: ${String(bp.initiative ?? "—")} → ${String(ap.initiative ?? "—")}`,
			);
		}
		if (!snapshotsEqual(bp.encounterConditions, ap.encounterConditions)) {
			const bc = Array.isArray(bp.encounterConditions)
				? bp.encounterConditions.join(", ") || "—"
				: "—";
			const ac = Array.isArray(ap.encounterConditions)
				? ap.encounterConditions.join(", ") || "—"
				: "—";
			changes.push(`${lang.t("Conditions")}: ${bc} → ${ac}`);
		}
		if (changes.length > 0) {
			entries.push({
				id: `combat:p:${pid}`,
				kind: "modified",
				label: name,
				detail: changes.join(" · "),
			});
		}
	}
	return entries;
}

function DiffGroup({ title, entries }: { title: string; entries: BoardDiffEntry[] }) {
	if (entries.length === 0) return null;
	return (
		<div className="AiAssistantPanel__board_diff_group">
			<div className="AiAssistantPanel__board_diff_title">{title}</div>
			<ul className="AiAssistantPanel__board_diff_list">
				{entries.map((entry) => (
					<li
						key={entry.id}
						className={classNames("AiAssistantPanel__board_diff_item", `is_${entry.kind}`)}
					>
						<strong>{entry.label}</strong>
						<span>{entry.detail}</span>
					</li>
				))}
			</ul>
		</div>
	);
}

export default function AiResponseEncounterBoardDiff({
	before,
	after,
}: {
	before: unknown;
	after: unknown;
}) {
	const bBoard = asBoard(before);
	const aBoard = asBoard(after);
	const participants = [
		...getEncounterParticipants(before),
		...getEncounterParticipants(after),
	];
	const participantNames = new Map<string, string>(
		participants.map((p) => [
			String(p.instanceId ?? p.id ?? ""),
			getEncounterParticipantName(p),
		]),
	);

	const combatEntries = collectCombatStateDiff(before, after);
	const settingsEntries = collectBoardSettingsDiff(bBoard, aBoard);
	const phaseEntries = collectKeyedDiff(
		bBoard?.phases,
		aBoard?.phases,
		(p) => String(p.id || p.name || ""),
		(p) => String(p.name || p.id || ""),
		(p) => {
			const parts: string[] = [];
			if (p.start !== undefined) parts.push(`${lang.t("First round")} ${String(p.start)}`);
			if (p.every !== undefined) parts.push(`×${String(p.every)}`);
			if (p.disabled) parts.push(lang.t("Disabled"));
			if (p.description) parts.push(String(p.description).slice(0, 60));
			return parts.join(" · ") || String(p.id || "");
		},
		"phase",
	);
	const phaseOrder = (board: SnapshotRecord | null) =>
		Array.isArray(board?.phases)
			? board.phases
					.filter(isObjectSnapshot)
					.map((p) => String(p.name))
					.join(" → ")
			: "";
	if (bBoard && aBoard && phaseOrder(bBoard) !== phaseOrder(aBoard)) {
		phaseEntries.push({
			id: "phase:order",
			kind: "modified",
			label: lang.t("Phase order"),
			detail: phaseOrder(bBoard) + " ⇒ " + phaseOrder(aBoard),
		});
	}
	const tileEntries = collectKeyedDiff(
		bBoard?.tiles,
		aBoard?.tiles,
		(t) => String(t.id || `${String(t.kind)}:${String(t.name)}`),
		(t) => `${String(t.kind || "")} · ${String(t.name || t.title || "")}`,
		formatTileCoords,
		"tile",
	);
	const resourceEntries = collectResourceDiff(bBoard, aBoard, participantNames);

	if (
		combatEntries.length === 0 &&
		settingsEntries.length === 0 &&
		phaseEntries.length === 0 &&
		tileEntries.length === 0 &&
		resourceEntries.length === 0
	) {
		return null;
	}

	return (
		<div className="AiAssistantPanel__board_diff">
			<DiffGroup title={lang.t("Combat state")} entries={combatEntries} />
			<DiffGroup title={lang.t("DM board settings")} entries={settingsEntries} />
			<DiffGroup title={lang.t("Phases")} entries={phaseEntries} />
			<DiffGroup title={lang.t("Tiles")} entries={tileEntries} />
			<DiffGroup title={lang.t("Resource trackers")} entries={resourceEntries} />
		</div>
	);
}

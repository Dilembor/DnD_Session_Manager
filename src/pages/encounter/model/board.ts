import type { EncounterViewParticipant as Monster } from "./contracts.ts";

export type Resource = {
	custom?: boolean;
	name: string;
	max: number;
	left: number;
	reset: "Manual" | "DM" | "Round" | "Recharge";
	threshold?: number;
	result?: number;
};
export type Phase = {
	id: string;
	name: string;
	description?: string;
	start?: number;
	every?: number;
	disabled?: boolean;
};
export type Tile = {
	id: string;
	kind: string;
	name: string;
	x: number;
	y: number;
	w: number;
	h: number;
	data?: Record<string, unknown>;
	text?: string;
};
export type Board = {
	cols: number;
	rows: number;
	custom: boolean;
	dc: number;
	manualDC?: boolean;
	round: number;
	active: string;
	phases: Phase[];
	tiles: Tile[];
	hidden: string[];
	ac: Record<string, number>;

	resources: Record<string, Resource[]>;
	sidebar: boolean;

	locked: boolean;
	single: boolean;
};
export const initial: Board = {
	cols: 4,
	rows: 2,
	custom: false,
	dc: 11,
	round: 1,
	active: "p1",
	phases: [
		{ id: "p1", name: "Players I" },
		{ id: "dm", name: "DM Phase" },
		{ id: "p2", name: "Players II" },
	],
	tiles: [],
	hidden: [],
	ac: {},

	resources: {},
	sidebar: true,

	locked: false,
	single: false,
};
export const species = (m: Monster) =>
	String(m.originalBestiaryName || m.bestiaryRef?.name || m.name || m.id)
		.replace(/\s+#\d+$/, "")
		.toLowerCase() +
	"|" +
	String(m.source || m.bestiaryRef?.source || "");
export const fits = (b: Board, t: Tile, list = b.tiles) =>
	t.x >= 0 &&
	t.y >= 0 &&
	t.x + t.w <= b.cols &&
	t.y + t.h <= b.rows &&
	!list.some(
		(o) => o.id !== t.id && o.x < t.x + t.w && t.x < o.x + o.w && o.y < t.y + t.h && t.y < o.y + o.h,
	);
export function place(b: Board, monsters: Monster[]) {
	const unique = new Map(monsters.map((m) => [species(m), m]));
	const tiles = b.tiles.filter((t) => t.kind !== "dice" && (t.kind !== "live" || unique.has(t.name)));
	for (const name of unique.keys()) {
		if (b.hidden.includes(name) || tiles.some((t) => t.kind === "live" && t.name === name)) continue;
		for (let i = 0; i < b.rows * b.cols; i++) {
			const t = {
				id: "live:" + name,
				name,
				kind: "live",
				x: i % b.cols,
				y: Math.floor(i / b.cols),
				w: 1,
				h: 1,
			};
			if (fits(b, t, tiles)) {
				tiles.push(t);
				break;
			}
		}
	}
	return { ...b, tiles };
}
function previousResources(m: Monster) {
	const result: Resource[] = [];
	function add(name: string, n: number, reset: Resource["reset"], threshold?: number) {
		if (n > 0 && !result.some((x) => x.name === name))
			result.push({ name, max: n, left: n, reset, threshold });
	}
	if (Array.isArray(m.legendary) && m.legendary.length)
		add("Legendary Actions", Number(m.legendaryActions || m.legendary_actions_count || 3), "DM");
	for (const group of [
		m.trait,
		m.traits,
		m.special_abilities,
		m.action,
		m.actions,
		m.bonus,
		m.reaction,
		m.spellcasting,
	]) {
		if (!Array.isArray(group)) continue;
		for (const entry of group) {
			const label = String(entry?.name || "");
			const clean = label.split(/\s*[(\{]/)[0];
			const recharge = label.match(/recharge(?:\s+(\d))?/i);
			const daily = label.match(/(\d+)\s*\/\s*day/i);
			if (recharge) add(clean, 1, "Recharge", Number(recharge[1] || 6));
			else if (daily) add(clean, Number(daily[1]), "Manual");
			else if (/legendary resistance/i.test(label)) add(clean, 3, "Manual");
			for (const [key, spells] of Object.entries(entry?.daily || {})) {
				if (!Array.isArray(spells)) continue;
				const n = parseInt(key);
				if (key.endsWith("e"))
					for (const spell of spells)
						add(String(spell).replace(/\{@spell ([^|}]+).*?\}/g, "$1"), n, "Manual");
				else add(label + " " + n + "/day", n, "Manual");
			}
		}
	}
	return result;
}
export function resources(m: Monster, saved?: Resource[]) {
	const all = previousResources(m);
	const legendary = (name: string) => /^legendary (actions|resistance)$/i.test(name.trim());
	if (!saved) return all.filter((row) => legendary(row.name));
	return saved.filter(
		(row) =>
			row.custom ||
			legendary(row.name) ||
			!all.some((auto) => auto.name === row.name && auto.reset === row.reset && auto.max === row.max),
	);
}
export function available(p: Phase, r: number) {
	const start = p.start || 1;
	return !p.disabled && r >= start && (p.every === 0 ? r === start : (r - start) % (p.every || 1) === 0);
}
export function activate(b: Board, active: string, round = b.round, forward = true) {
	const updated = Object.fromEntries(
		Object.entries(b.resources).map(([id, list]) => [
			id,
			list.map((r) =>
				forward && ((active === "dm" && r.reset === "DM") || (round !== b.round && r.reset === "Round"))
					? { ...r, left: r.max }
					: r,
			),
		]),
	);
	return { ...b, round, active, resources: updated };
}
export function step(b: Board, d: number) {
	let round = b.round;
	let i = b.phases.findIndex((p) => p.id === b.active);
	for (let n = 0; n <= b.phases.length; n++) {
		i += d;
		if (i < 0) {
			if (round === 1) return b;
			round--;
			i = b.phases.length - 1;
		}
		if (i >= b.phases.length) {
			round++;
			i = 0;
		}
		const p = b.phases[i];
		if (!p || !available(p, round)) continue;
		return activate(b, p.id, round, d > 0);
	}
	return b;
}

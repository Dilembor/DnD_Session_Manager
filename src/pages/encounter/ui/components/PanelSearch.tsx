import { lang } from "../../../../shared/lib/index.js";
import { useEffect, useState } from "react";
import { bestiaryApi } from "../../../../entities/bestiary/index.js";
import { referenceApi } from "../../../../entities/reference/index.js";
import { spellApi } from "../../../../entities/spell/index.js";
import { campaignApi } from "../../../../entities/campaign/index.js";
import { Input } from "../../../../features/editor/ui/index.js";
import { imageApi } from "../../../../features/images/index.js";

type Item = { kind: string; name: string; data?: Record<string, unknown> };
export function PanelSearch({
	slug,
	add,
}: {
	slug: string;
	add: (kind: string, name: string, data?: Record<string, unknown>) => void;
}) {
	const [query, set] = useState("");
	const [rows, show] = useState<Item[]>([]);
	const [busy, wait] = useState(false);
	const [partial, failed] = useState(false);
	const q = query.trim().toLowerCase();
	useEffect(() => {
		if (!q) return;
		const controller = new AbortController(),
			{ signal } = controller;
		const timer = setTimeout(async () => {
			const matches: Item[] = [];
			async function group(kind: string, source: Promise<Record<string, unknown>[] | null>) {
				for (const data of (await source) || []) {
					const name = String(
						data.displayName ||
							data.name ||
							[data.firstName, data.lastName].filter(Boolean).join(" ") ||
							data.slug ||
							"",
					);
					if (name.toLowerCase().includes(q)) matches.push({ kind, name, data });
				}
			}
			const tasks = await Promise.allSettled([
				group("bestiary", bestiaryApi.searchBestiary(q, undefined, { signal })),
				group("bestiary", bestiaryApi.getCustomBestiaryData({ signal })),
				group("spells", spellApi.searchSpells({ name: q }, { signal })),
				group(
					"npc",
					!slug ? Promise.resolve([]) : campaignApi.getEntities(slug, "npc", { signal }),
				),
				group(
					"characters",
					!slug
						? Promise.resolve([])
						: campaignApi.getEntities(slug, "characters", { signal }),
				),
				group(
					"locations",
					!slug ? Promise.resolve([]) : campaignApi.getEntities(slug, "locations", { signal }),
				),
				group(
					"image",
					imageApi.searchImageGallery({ search: q }).then((res) => res?.images || []),
				),
				group("conditions", referenceApi.getConditions({ signal })),
				group("diseases", referenceApi.getDiseases({ signal })),
				group("skills", referenceApi.getSkills({ signal })),
				group("senses", referenceApi.getSenses({ signal })),
				group("variantrules", referenceApi.getVariantRules({ signal })),
			]);
			if (signal.aborted) return;
			const rank = (s: string) =>
				s.toLowerCase() === q ? 0 : s.toLowerCase().startsWith(q) ? 1 : 2;
			matches.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
			show([
				...new Map(
					matches.map((x) => [
						[x.kind, x.name, x.data?.source, x.data?.url, x.data?.id].join("|"),
						x,
					]),
				).values(),
			]);
			failed(tasks.some((r) => r.status === "rejected"));
			wait(false);
		}, 200);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [q, slug]);
	const [limit, more] = useState(40);
	const tools: Item[] = [
		{ kind: "tracker", name: lang.t("Participants / Initiative Tracker") },
		{ kind: "notes", name: lang.t("Notes") },
	];
	const results = tools.filter((t) => t.name.toLowerCase().includes(q)).concat(rows);
	return (
		<>
			<Input
				autoFocus
				type="search"
				className="EncounterBoard__search"
				placeholder={lang.t("Search monsters, spells, rules, NPCs, images...")}
				value={query}
				onChange={(e) => {
					const v = e.target.value;
					set(v);
					if (v.trim().toLowerCase() !== q) {
						wait(true);
						failed(false);
						show([]);
						more(40);
					}
				}}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						const first = results[0];
						if (q && first && !busy) add(first.kind, first.name, first.data);
					}
				}}
			/>
			{q && (
				<div className="EncounterBoard__hits">
					{busy && lang.t("Searching...")}
					{partial && lang.t("Some sources are unavailable.")}
					{!busy && !results.length && lang.t("No matches")}
					{results.slice(0, limit).map(({ kind, name, data }, i) => (
						<button key={i} onClick={() => add(kind, name, data)}>
							{name}
							<small>
								{lang.t(kind)} {String(data?.source || "")}
							</small>
						</button>
					))}
					{results.length > limit && (
						<button onClick={() => more(limit + 40)}>{lang.t("More results")}</button>
					)}
				</div>
			)}
		</>
	);
}

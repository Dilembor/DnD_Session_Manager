import { lang } from "../../shared/lib/index.js";
import "../../assets/components/ProjectGuide.css";

const emblems = [
	"M12 6Q7 2 2 5v15q5-3 10 0 5-3 10 0V5q-5-3-10 1v14",
	"M6 3h13a2 2 0 0 1 2 2v3h-4M4 16V5a2 2 0 0 1 2-2M2 16h11v2a2 2 0 0 0 4 0V5q0-2 2-2M2 16v2q0 2 2 2h11M8 8h5M8 12h4",
	"M2 20 9 6l7 14H2Zm11-8 4-7 6 15h-7M6 12l3 2 3-2M9 6V1l5 2-5 1",
	"M3 3l5 1 12 15-1 1L4 8zM14 20l6-6M16 10l4-3 1-4-4 1-3 4M8 14l-5 6 1 1 6-5M4 14l6 6",
	"M10 3q1 9 9 10-8 1-9 9-1-8-9-9 8-1 9-10ZM19 1v7m-3-3h6",
	"M2 12V9q0-5 5-5h10q5 0 5 5v11H2zM2 11h8v4h4v-4h8M6 5v15M18 5v15",
];

const HOTKEYS = [
	"Ctrl+K — Add character/NPC/location link",
	"Ctrl+B — Bold",
	"Ctrl+I — Italic",
	"Ctrl+] — List",
	"Ctrl+[ — Remove list",
	"Ctrl+1-6 — Headings",
	"Ctrl+Q — Quote",
] as const;

const NAVIGATION_HOTKEYS = [
	"Ctrl+B — Bestiary",
	"Ctrl+S — Spells",
	"Ctrl+/ — Rules Reference",
	"Ctrl+G — Gallery",
	"Ctrl+E — DM Screen",
	"Ctrl+D — Dice calculator",
	"Ctrl+P — Player questions",
	"Ctrl+, — Settings",
	"Alt+N — New campaign",
	"Ctrl+K — Global search",
	"Ctrl+J — AI assistant",
] as const;

export default function ProjectGuide() {
	const featureGroups = [
		{
			title: lang.t("Campaign workspace"),
			description: lang.t(
				"Keep campaign story, notes, characters, NPCs, locations, and factions in one place.",
			),
		},
		{
			title: lang.t("Session preparation"),
			description: lang.t(
				"Create sessions with scenes, goals, checks, notes, outcomes, and encounters.",
			),
		},
		{
			title: lang.t("Characters and worldbuilding"),
			description: lang.t(
				"Build character, NPC, location, and faction cards with notes, images, and quick mentions.",
			),
		},
		{
			title: lang.t("Encounters and references"),
			description: lang.t(
				"Use the bestiary, spell list, conditions, dice tools, and encounter view during play.",
			),
		},
		{
			title: lang.t("AI assistant"),
			description: lang.t(
				"Generate scenes, notes, outcomes, characters, NPCs, and locations using selected campaign context.",
			),
		},
		{
			title: lang.t("Local archive"),
			description: lang.t(
				"Export and import campaigns with their sessions, entities, and image assets.",
			),
		},
	];

	const workflowSteps = [
		lang.t("Start with the campaign story and reusable notes."),
		lang.t("Add player characters, NPCs, locations, and factions."),
		lang.t("Create a session, plan scenes, then add encounters as needed."),
		lang.t("Use mentions to connect notes, scenes, and entity cards."),
	];

	return (
		<section className="ProjectGuide">
			<h2>{lang.t("Project guide")}</h2>
			<div className="ProjectGuide__features">
				{featureGroups.map((feature, index) => (
					<div className="ProjectGuide__feature" key={feature.title}>
						<svg viewBox="0 0 24 24" aria-hidden="true">
							<path d={emblems[index]} />
						</svg>
						<h3>{feature.title}</h3>
						<p>{feature.description}</p>
					</div>
				))}
			</div>
			<div className="ProjectGuide__side">
				<details>
					<summary>{lang.t("Suggested workflow")}</summary>
					<ol>
						{workflowSteps.map((step) => (
							<li key={step}>{step}</li>
						))}
					</ol>
				</details>
				{[HOTKEYS, NAVIGATION_HOTKEYS].map((keys) => (
					<details className="ProjectGuide__hotkeys" key={keys[0]}>
						<summary>
							{keys === HOTKEYS ? lang.t("Notes hotkeys:") : lang.t("Hotkeys:")}
						</summary>
						<ul>
							{keys.map((key) => {
								const [shortcut, label] = lang.t(key).split(" — ");
								return (
									<li key={key}>
										<kbd>{shortcut}</kbd> {label}
									</li>
								);
							})}
						</ul>
					</details>
				))}
			</div>
		</section>
	);
}

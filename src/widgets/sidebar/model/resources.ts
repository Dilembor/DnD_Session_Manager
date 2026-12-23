export const resourceIcons = [
	"star",
	"book",
	"user",
	"layers",
	"monitor",
	"map",
	"dice",
	"swords",
	"wand",
	"skull",
	"image",
	"users",
	"moon",
	"sun",
	"folder",
	"database",
] as const;
type ResourceIcon = (typeof resourceIcons)[number];
export type Resource = { label: string; href: string; icon: ResourceIcon };
export const storageKey = "prm.sidebar.resources";

export const defaults: Resource[] = [
	{
		href: "https://homebrewery.naturalcrit.com/",
		label: "Homebrewery",
		icon: "book",
	},
	{
		href: "https://crowsnest.me/tokenizer/",
		label: "Tokenizer",
		icon: "user",
	},
	{
		href: "https://forgottenadventures.piwigo.com",
		label: "Assets",
		icon: "layers",
	},
	{
		href: "https://www.owlbear.rodeo/",
		label: "Owlbear Rodeo",
		icon: "monitor",
	},
];

export function validResource(item: Resource) {
	if (
		typeof item?.label !== "string" ||
		!item.label.trim() ||
		typeof item.href !== "string"
	)
		return false;
	try {
		return ["http:", "https:"].includes(new URL(item.href).protocol);
	} catch {
		return false;
	}
}

export function readResources(): Resource[] {
	try {
		const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
		if (Array.isArray(saved))
			return saved
				.filter(validResource)
				.map(({ label, href, icon }: Resource) => ({
					label,
					href,
					icon: resourceIcons.includes(icon)
						? icon
						: (defaults.find((item) => item.label === label)?.icon ?? "star"),
				}));
	} catch {
		return defaults;
	}
	return defaults;
}

import { DEFAULT_OLLAMA_CONTEXT, normalizeOllamaContext } from "../modules/ai/domain/ollamaContext.ts";
import type { SqliteDatabase } from "../db/sqliteClient.ts";
import { DEFAULT_APP_SETTINGS, DEFAULT_IMAGE_PROMPT_BASE_PROMPT } from "./paths.ts";

export function normalizeSourceList(value: unknown): string[] {
	const seen = new Set<string>();
	const sourceList = Array.isArray(value) ? value : [];
	for (const source of sourceList) {
		const normalized = String(source || "").trim().toUpperCase();
		if (normalized) seen.add(normalized);
	}
	return [...seen].sort((a, b) => a.localeCompare(b));
}

function getNormalizedSettingsGridColumns(settings: Record<string, unknown>): number {
	const parsed = Number.parseInt(String(settings.encounterGridColumns ?? ""), 10);
	const finiteValue = Number.isFinite(parsed) ? parsed : 2;
	return Math.min(4, Math.max(1, finiteValue));
}

function isSettingsPromptMap(settings: Record<string, unknown>, key: string): boolean {
	const val = settings[key];
	return Boolean(val && typeof val === "object" && !Array.isArray(val));
}

function normalizeSettingsPromptMap(
	settings: Record<string, unknown>,
	key: string,
): Record<string, string> {
	if (!isSettingsPromptMap(settings, key)) return {};
	return Object.fromEntries(
		Object.entries(settings[key] as Record<string, unknown>)
			.map(([slug, prompt]) => [String(slug || "").trim(), String(prompt || "")])
			.filter(([slug]) => Boolean(slug)),
	);
}

const SUPPORTED_SETTINGS_THEMES = new Set([
	"light",
	"light-parchment",
	"light-slate",
	"dark",
	"dark-obsidian",
	"dark-slate",
	"dark-midnight",
	"dark-tavern",
	"dark-crimson",
	"dark-ash",
	"dark-abyss",
	"dark-onyx",
]);

export function normalizeSettings(raw: Record<string, unknown> = {}): Record<string, unknown> {
	const settings = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
	const encounterGridColumns = getNormalizedSettingsGridColumns(settings);
	const campaignAiBasePrompts = normalizeSettingsPromptMap(
		settings,
		"campaignAiBasePrompts",
	);
	const campaignImagePromptBasePrompts = normalizeSettingsPromptMap(
		settings,
		"campaignImagePromptBasePrompts",
	);
	return {
		language: settings.language === "uk" ? "uk" : "en",
		theme:
			typeof settings.theme === "string" && SUPPORTED_SETTINGS_THEMES.has(settings.theme)
				? settings.theme
				: "light",
		encounterViewMode: settings.encounterViewMode === "grid" ? "grid" : "single",
		encounterGridColumns,
		simplifiedNotes: Boolean(settings.simplifiedNotes),
		showAllCardNotes: settings.showAllCardNotes !== false,
		...(normalizeOllamaContext(settings.ollamaContext) !== DEFAULT_OLLAMA_CONTEXT
			? { ollamaContext: settings.ollamaContext } : {}),
		...(typeof settings.ollamaModel === "string" && settings.ollamaModel.startsWith("ollama/") && settings.ollamaModel.length > 7
			? { ollamaModel: settings.ollamaModel }
			: {}),
		aiBasePrompt: String(settings.aiBasePrompt || ""),
		imagePromptBasePrompt:
			settings.imagePromptBasePrompt === undefined
				? DEFAULT_IMAGE_PROMPT_BASE_PROMPT
				: String(settings.imagePromptBasePrompt || ""),
		campaignAiBasePrompts,
		campaignImagePromptBasePrompts,
		ignoreSourcesList: normalizeSourceList(settings.ignoreSourcesList),
		autoApplyAiChanges: settings.autoApplyAiChanges !== false,
		autoCollapseSidebar: settings.autoCollapseSidebar === true,
		useSearchDebounce: settings.useSearchDebounce !== false,
		syncSoundEnabled: settings.syncSoundEnabled !== false,
	};
}

export function createSettingsStorage(getDb: () => SqliteDatabase) {
	function cloneDefaults(): Record<string, unknown> {
		return {
			...DEFAULT_APP_SETTINGS,
			campaignAiBasePrompts: {},
			campaignImagePromptBasePrompts: {},
			ignoreSourcesList: [],
		};
	}

	async function readSettings(): Promise<Record<string, unknown>> {
		const db = getDb();
		const row = db.get<{ value_json: string }>(
			`SELECT value_json FROM settings WHERE key = ?`,
			"app",
		);
		if (!row) {
			const defaults = cloneDefaults();
			if (!db.isExternalAsyncTxActive()) {
				db.run(
					`INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)`,
					"app",
					JSON.stringify(DEFAULT_APP_SETTINGS),
				);
			}
			return defaults;
		}
		try {
			const saved = JSON.parse(row.value_json) as Record<string, unknown>;
			const normalized = normalizeSettings(saved);
			if (JSON.stringify(saved) !== JSON.stringify(normalized) && !db.isExternalAsyncTxActive()) {
				db.run(
					`INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)`,
					"app",
					JSON.stringify(normalized),
				);
			}
			return normalized;
		} catch {
			const defaults = cloneDefaults();
			if (!db.isExternalAsyncTxActive()) {
				db.run(
					`INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)`,
					"app",
					JSON.stringify(DEFAULT_APP_SETTINGS),
				);
			}
			return defaults;
		}
	}

	async function updateSettings(patch: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
		const db = getDb();
		await db.waitForIdle();
		return db.transaction(() => {
			const current = (() => {
				const row = db.get<{ value_json: string }>(
					`SELECT value_json FROM settings WHERE key = ?`,
					"app",
				);
				if (!row) return cloneDefaults();
				try {
					return normalizeSettings(JSON.parse(row.value_json) as Record<string, unknown>);
				} catch {
					return cloneDefaults();
				}
			})();
			const next = normalizeSettings({
				...current,
				...(patch && typeof patch === "object" ? patch : {}),
			});
			db.run(
				`INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)`,
				"app",
				JSON.stringify(next),
			);
			return next;
		});
	}

	return {
		readSettings,
		updateSettings,
	};
}

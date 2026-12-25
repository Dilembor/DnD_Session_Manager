import type { ReactElement } from "react";
import type { SettingsPromptMap } from "../model/settingsModal.ts";
import type { Theme } from "../model/theme.ts";

export interface SettingsModalUiPatch extends Record<string, unknown> {
	theme?: Theme;
	simplifiedNotes?: boolean;
	aiBasePrompt?: string;
	imagePromptBasePrompt?: string;
	campaignAiBasePrompts?: SettingsPromptMap;
	campaignImagePromptBasePrompts?: SettingsPromptMap;
	ignoreSourcesList?: string[];
	autoApplyAiChanges?: boolean;
	autoCollapseSidebar?: boolean;
	useSearchDebounce?: boolean;
	animationMode?: "auto" | "enabled" | "disabled";
	syncSoundEnabled?: boolean;
}

export interface SettingsModalRuntime {
	currentLanguage: string;
	availableLanguages: string[];
	currentTheme: Theme;
	simplifiedNotesEnabled: boolean;
	showAllCardNotes: boolean;
	setCardNotesViewMode(showAll: boolean): void;
	storedCampaigns: unknown[];
	activeCampaignSlug: string | null;
	storedAiBasePrompt: string | undefined;
	storedImagePromptBasePrompt: string | undefined;
	storedCampaignAiBasePrompts: SettingsPromptMap;
	storedCampaignImagePromptBasePrompts: SettingsPromptMap;
	storedIgnoreSourcesList: string[] | undefined;
	autoApplyAiChanges: boolean | undefined;
	autoCollapseSidebar: boolean | undefined;
	useSearchDebounce: boolean | undefined;
	animationMode?: "auto" | "enabled" | "disabled";
	syncSoundEnabled?: boolean;
	setLanguage(language: string): void;
	patchUiSettings(patch: SettingsModalUiPatch): void;
	setCampaigns(campaigns: unknown[]): void;
}

export interface SettingsModalContentProps {
	initialAi?: boolean;
	initialDrive?: boolean;
	driveControls?: (section: "drive" | "backups", navigate: (section: "drive" | "backups") => void) => ReactElement;
	archiveControls?: ReactElement;
	onCancel: () => void;
	runtime: SettingsModalRuntime;
}

export interface SettingsModalEditableFieldChangeEvent {
	target: { value: string };
}

export interface SettingsModalEditableFieldSlotProps {
	type: "textarea";
	className: string;
	value: string;
	onChange: (event: SettingsModalEditableFieldChangeEvent) => void;
	placeholder: string;
	disabled: boolean;
}

export type SettingsModalEditableFieldSlot = (
	props: SettingsModalEditableFieldSlotProps,
) => ReactElement | null;

export interface SettingsModalCompositionSlots {
	EditableField: SettingsModalEditableFieldSlot;
}

export type SettingsModalContentComponent = (
	props: SettingsModalContentProps,
) => ReactElement | null;

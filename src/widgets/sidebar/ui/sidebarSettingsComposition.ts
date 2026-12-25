import DriveSync from "./DriveSync.tsx";
import { createElement, useMemo } from "react";
import { EditableField } from "../../../features/editor/ui/index.js";
import {
	createSettingsModalContentComponent,
	type SettingsModalContentProps,
	type SettingsModalRuntime,
} from "../../../features/settings/ui/index.js";
import { useSidebarRuntime } from "./SidebarRuntime.tsx";

const SidebarConfiguredSettingsModalContent =
	createSettingsModalContentComponent({ EditableField });

function useSidebarSettingsModalRuntime(): SettingsModalRuntime {
	const {
		activeCampaignSlug,
		autoApplyAiChanges,
		availableLanguages,
		currentLanguage,
		currentTheme,
		patchUiSettings,
		setCampaigns,
		setLanguage,
		simplifiedNotesEnabled,
		showAllCardNotes,
		setCardNotesViewMode,
		storedAiBasePrompt,
		storedCampaignAiBasePrompts,
		storedCampaignImagePromptBasePrompts,
		storedCampaigns,
		storedIgnoreSourcesList,
		storedImagePromptBasePrompt,
		autoCollapseSidebar,
		useSearchDebounce,
		animationMode,
		syncSoundEnabled,
	} = useSidebarRuntime();

	return useMemo<SettingsModalRuntime>(
		() => ({
			currentLanguage,
			availableLanguages,
			currentTheme,
			simplifiedNotesEnabled,
			showAllCardNotes,
			setCardNotesViewMode,
			storedCampaigns,
			activeCampaignSlug,
			storedAiBasePrompt,
			storedImagePromptBasePrompt,
			storedCampaignAiBasePrompts,
			storedCampaignImagePromptBasePrompts,
			storedIgnoreSourcesList,
			autoApplyAiChanges,
			autoCollapseSidebar,
			useSearchDebounce,
			animationMode,
			syncSoundEnabled,
			setLanguage,
			patchUiSettings,
			setCampaigns,
		}),
		[
			currentLanguage,
			availableLanguages,
			currentTheme,
			simplifiedNotesEnabled,
			showAllCardNotes,
			setCardNotesViewMode,
			storedCampaigns,
			activeCampaignSlug,
			storedAiBasePrompt,
			storedImagePromptBasePrompt,
			storedCampaignAiBasePrompts,
			storedCampaignImagePromptBasePrompts,
			storedIgnoreSourcesList,
			autoApplyAiChanges,
			autoCollapseSidebar,
			useSearchDebounce,
			animationMode,
			syncSoundEnabled,
			setLanguage,
			patchUiSettings,
			setCampaigns,
		],
	);
}

export function SidebarSettingsModalContent({
	initialAi, initialDrive,
	archiveControls,
	onCancel,
}: Omit<SettingsModalContentProps, "runtime">) {
	const runtime = useSidebarSettingsModalRuntime();
	return createElement(SidebarConfiguredSettingsModalContent, {
		initialAi, initialDrive,
		archiveControls,
		onCancel,
		driveControls: (section, navigate) => createElement(DriveSync, { section, navigate }),
		runtime,
	});
}

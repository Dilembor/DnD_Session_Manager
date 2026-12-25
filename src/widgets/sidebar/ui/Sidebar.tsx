import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ChangeEvent,
	type ComponentType,
	type FocusEvent,
	type PointerEvent,
} from "react";

import { campaignApi } from "../../../entities/campaign/index.js";
import { usePersistentApplicationHistory } from "../../../entities/history/index.js";
import {
	backupApi,
	type BackupImportStrategy,
} from "../../../features/backup/index.js";
import { downloadBlob, lang } from "../../../shared/lib/index.js";
import { Button, getTopModal, Icon, Tooltip } from "../../../shared/ui/index.js";
import {
	buildSidebarCampaignOrder,
	getSidebarCampaignSelection,
	getSidebarClassName,
	getSidebarErrorMessage,
	getSidebarShortcutAction,
	groupSidebarCampaigns,
	isSidebarEditableTarget,
	mergeSidebarCampaignGroup,
	SIDEBAR_SHORTCUT_LABELS,
	type SidebarCampaign,
	type SidebarCampaignGroup,
	type SidebarShortcutAction,
} from "../model/sidebar.ts";
import SidebarArchiveControls from "./SidebarArchiveControls.tsx";
import SidebarCampaignSection from "./SidebarCampaignSection.tsx";
import SidebarLinks from "./SidebarLinks.tsx";
import { readResources } from "../model/resources.ts";
import ResourceEditor from "./ResourceEditor.tsx";
import SidebarResources from "./SidebarResources.tsx";
import { SidebarPlayerQuestionsModalContent } from "./sidebarPlayerQuestionsComposition.tsx";
import {
	type SidebarRulesReferenceNavigationOptions,
	useSidebarRuntime,
} from "./SidebarRuntime.tsx";
import { restoreFile } from "./BackupLibrary.tsx";
import { SidebarSettingsModalContent } from "./sidebarSettingsComposition.ts";
import "../../../assets/components/Sidebar.css";

const DB_IMPORT_STRATEGIES: Array<{
	id: BackupImportStrategy;
	labelKey: string;
}> = [
		{ id: "append", labelKey: "Add to existing data" },
		{ id: "replace_by_id", labelKey: "Replace data by ID" },
		{ id: "wipe_and_replace", labelKey: "Replace all existing data" },
	];

export interface SidebarProps {
	HistoryJournalButton: ComponentType<{ slug: null; disabled: boolean; className?: string }>;
	campaigns: SidebarCampaign[];
	activeCampaignId?: string | null;
	isMobileOpen?: boolean;
	onClose?: () => void;
	onOpenGallery: () => void;
	isGalleryActive: boolean;
	onOpenDmScreen?: () => void;
	isDmScreenActive?: boolean;
	onSelectCampaign: (campaignSlug: string) => void;
	onCreateCampaign: () => void;
}

const shortcutModalSelectors: Partial<
	Record<NonNullable<SidebarShortcutAction>, string>
> = {
	bestiary: '[data-reference-tab="bestiary"]',
	spells: '[data-reference-tab="spells"]',
	rulesReference: '[data-reference-tab="conditions"]',
	dmScreen: ".DmScreenCatalogModal",
	playerQuestions: ".PlayerQuestionsModalContent__modal",
	settings: ".SettingsModal__modal",
	newCampaign: ".CreateCampaignModalContent",
	importData: ".Sidebar__importStrategyModal",
	globalSearch: ".GlobalSearchModal",
};

export default function Sidebar({
	HistoryJournalButton,
	campaigns,
	activeCampaignId = "",
	isMobileOpen = false,
	onClose,
	onOpenGallery,
	isGalleryActive,
	onOpenDmScreen,
	isDmScreenActive = false,
	onSelectCampaign,
	onCreateCampaign,
}: SidebarProps) {
	const {
		activeCampaignSlug: activeNavigationSlug,
		activeEncounterId,
		activeSessionFileName,
		closeModal,
		openModal,
		publishHistoryRefresh,
		reportError,
		requestRulesReferenceNavigation,
		setCampaigns,
		syncEvent,
	} = useSidebarRuntime();
	const asideRef = useRef<HTMLElement>(null);
	const lastInputWasKeyboardRef = useRef(false);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [dbImportStrategy, setDbImportStrategy] =
		useState<BackupImportStrategy | null>(null);
	const [localCampaigns, setLocalCampaigns] =
		useState<SidebarCampaign[]>(campaigns);
	const exportingBackup = useRef(false);
	const [campaignsCollapsed, setCampaignsCollapsed] = useState(false);
	const [isSidebarHovered, setIsSidebarHovered] = useState(false);
	const [isSidebarPinnedOpen, setIsSidebarPinnedOpen] = useState(false);
	const [isSidebarFocusExpanded, setIsSidebarFocusExpanded] = useState(false);
	const effectiveActiveSlug = activeCampaignId || activeNavigationSlug;
	const reportApplicationHistoryError = useCallback((error: unknown) => {
		reportError({
			title: lang.t("Error"),
			message: getSidebarErrorMessage(error, lang.t("Unknown error")),
		});
	}, [reportError]);
	const reloadApplicationCampaigns = useCallback(async () => {
		const latestCampaigns = (await campaignApi.listCampaigns()) || [];
		setLocalCampaigns(latestCampaigns as SidebarCampaign[]);
		setCampaigns(latestCampaigns);
	}, [setCampaigns]);
	const handleApplicationHistoryConflict = useCallback(async () => {
		try {
			await reloadApplicationCampaigns();
			publishHistoryRefresh();
		} finally {
			reportError({
				title: lang.t("History conflict"),
				message: lang.t(
					"The change could not be restored because the data was edited elsewhere. Current data and history were reloaded; review the latest changes and try again.",
				),
			});
		}
	}, [publishHistoryRefresh, reloadApplicationCampaigns, reportError]);
	const applicationHistory = usePersistentApplicationHistory({
		onRestored: async () => {
			await reloadApplicationCampaigns();
			publishHistoryRefresh();
		},
		onConflict: handleApplicationHistoryConflict,
		onError: reportApplicationHistoryError,
		syncVersion: syncEvent?.version,
	});

	useEffect(() => {
		setLocalCampaigns(campaigns);
	}, [campaigns]);

	const campaignGroups = useMemo(
		() => groupSidebarCampaigns(localCampaigns),
		[localCampaigns],
	);

	const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		if (!file || !dbImportStrategy) return;

		try {
			if (dbImportStrategy === "wipe_and_replace") {
				if (!(await restoreFile(file))) return;
			} else await backupApi.importArchive(file, "all", dbImportStrategy);
			window.location.reload();
		} catch (error) {
			reportError({
				title: lang.t("Import data"),
				message: getSidebarErrorMessage(error, lang.t("Unknown error")),
			});
		} finally {
			event.target.value = "";
		}
	};

	const mergeCampaignGroup = (
		group: SidebarCampaignGroup,
		newGroupList: SidebarCampaign[],
	) => mergeSidebarCampaignGroup(campaignGroups, group, newGroupList);

	const handleCampaignGroupReorder = (
		group: SidebarCampaignGroup,
		newGroupList: SidebarCampaign[],
	) => {
		setLocalCampaigns(mergeCampaignGroup(group, newGroupList));
	};

	const handleCampaignGroupDrop = (
		group: SidebarCampaignGroup,
		newGroupList: SidebarCampaign[],
	) => {
		const next = mergeCampaignGroup(group, newGroupList);
		void campaignApi.reorderCampaigns(buildSidebarCampaignOrder(next)).catch((error) => {
			setLocalCampaigns(campaigns);
			reportApplicationHistoryError(error);
			void reloadApplicationCampaigns().catch(reportApplicationHistoryError);
		});
	};

	const handleSelectImportStrategy = (strategy: BackupImportStrategy) => {
		setDbImportStrategy(strategy);
		closeModal();
		setTimeout(() => fileInputRef.current?.click(), 0);
	};

	const handleOpenImportDb = () => {
		onClose?.();
		setIsSidebarPinnedOpen(false);
		void openModal({
			title: lang.t("Import data"),
			type: "confirm",
			showFooter: false,
			children: (
				<div className="Sidebar__importStrategyModal">
					<p className="Sidebar__importStrategyText">
						{lang.t("Choose import mode:")}
					</p>
					<div className="Sidebar__importStrategyRow">
						{DB_IMPORT_STRATEGIES.map((item) => (
							<Button
								key={item.id}
								size={Button.SIZES.SMALL}
								variant={dbImportStrategy === item.id ? "primary" : "ghost"}
								onClick={() => handleSelectImportStrategy(item.id)}
							>
								{lang.t(item.labelKey)}
							</Button>
						))}
					</div>
					<div className="Sidebar__importStrategyActions">
						<Button variant="ghost" onClick={() => closeModal()}>
							{lang.t("Cancel")}
						</Button>
					</div>
				</div>
			),
		});
	};

	const handleOpenRulesReference = (
		initialTab = "conditions",
		options: SidebarRulesReferenceNavigationOptions = {},
	) => {
		onClose?.();
		setIsSidebarPinnedOpen(false);
		requestRulesReferenceNavigation(initialTab, "", options);
	};

	const [resources, setResources] = useState(readResources);
	const manageResources = () => {
		onClose?.();
		setIsSidebarPinnedOpen(false);
		void openModal({
			title: lang.t("Manage links"),
			type: "confirm",
			showFooter: false,
			children: <ResourceEditor initial={resources} onCancel={() => closeModal()} onSave={(items) => {
				setResources(items);
				closeModal();
			}} />,
		});
	};

	const handleOpenPlayerQuestions = () => {
		onClose?.();
		setIsSidebarPinnedOpen(false);
		void openModal({
			title: lang.t("Random tables"),
			type: "confirm",
			className: "PlayerQuestionsModalContent__modal",
			showFooter: false,
			children: <SidebarPlayerQuestionsModalContent />,
		});
	};

	const handleOpenSettingsModal = (initialAi = false, initialDrive = false) => {
		onClose?.();
		setIsSidebarPinnedOpen(false);
		void openModal({
			title: lang.t("Settings"),
			type: "confirm",
			className: "SettingsModal__modal",
			showFooter: false,
			children: (
				<SidebarSettingsModalContent
					onCancel={() => closeModal()}
					initialAi={initialAi} initialDrive={initialDrive}
					archiveControls={
						<SidebarArchiveControls
							onExport={handleExport}
							onImport={handleOpenImportDb}
						/>
					}
				/>
			),
		});
	};

	useEffect(() => {
		if (
			!sessionStorage.getItem("showDriveStatus") &&
			new URLSearchParams(location.search).get("drive") !== "connected"
		)
			return;
		sessionStorage.removeItem("showDriveStatus");
		history.replaceState(history.state, "", location.pathname + location.hash);
		handleOpenSettingsModal(false, true);
	}, [handleOpenSettingsModal]);
	const handleOpenSettings = () => handleOpenSettingsModal();
	useEffect(() => {
		const open = () => handleOpenSettingsModal(true);
		window.addEventListener("prm:manage-ai", open);
		return () => window.removeEventListener("prm:manage-ai", open);
	}, [handleOpenSettingsModal]);

	const handleCampaignClick = (campaignSlug: string) => {
		setIsSidebarPinnedOpen(false);
		onSelectCampaign(
			getSidebarCampaignSelection({
				campaignSlug,
				activeCampaignSlug: effectiveActiveSlug,
				activeSessionFileName,
				activeEncounterId,
			}),
		);
	};

	const handleOpenGallery = () => {
		onClose?.();
		setIsSidebarPinnedOpen(false);
		onOpenGallery();
	};

	const handleOpenDmScreen = onOpenDmScreen
		? () => {
				onClose?.();
				setIsSidebarPinnedOpen(false);
				onOpenDmScreen();
			}
		: undefined;

	const canUseHoverSidebar = () =>
		typeof window !== "undefined" &&
		Boolean(
			window.matchMedia?.("(hover: hover) and (pointer: fine)")?.matches,
		);

	const handleSidebarPointerEnter = (event: PointerEvent<HTMLElement>) => {
		if (event.pointerType !== "mouse" || !canUseHoverSidebar()) return;
		setIsSidebarHovered(true);
	};

	const handleSidebarPointerLeave = (event: PointerEvent<HTMLElement>) => {
		if (event.pointerType !== "mouse") return;
		if (document.body.classList.contains("prm_draggable_list_dragging")) {
			return;
		}
		setIsSidebarHovered(false);
	};

	const handleExport = async () => {
		if (exportingBackup.current) return;
		exportingBackup.current = true;
		try {
			const blob = await backupApi.exportAllArchive();
			downloadBlob(
				blob,
				`prm-full-backup-${new Date().toISOString().slice(0, 10)}.prma.gz`,
			);
		} catch (error) {
			reportError({
				title: lang.t("Backup error"),
				message: getSidebarErrorMessage(error, lang.t("Unknown error")),
			});
		} finally {
			exportingBackup.current = false;
		}
	};

	const shortcutHandlersRef = useRef({
		bestiary: () => handleOpenRulesReference("bestiary", { forceTab: true }),
		spells: () => handleOpenRulesReference("spells", { forceTab: true }),
		rulesReference: () =>
			handleOpenRulesReference("conditions", { forceTab: true }),
		gallery: handleOpenGallery,
		dmScreen: () => handleOpenDmScreen?.(),
		playerQuestions: handleOpenPlayerQuestions,
		settings: handleOpenSettings,
		newCampaign: () => {
			onClose?.();
			setIsSidebarPinnedOpen(false);
			onCreateCampaign();
		},
		exportData: () => {
			void handleExport();
		},
		importData: handleOpenImportDb,
	});
	shortcutHandlersRef.current = {
		bestiary: () => handleOpenRulesReference("bestiary", { forceTab: true }),
		spells: () => handleOpenRulesReference("spells", { forceTab: true }),
		rulesReference: () =>
			handleOpenRulesReference("conditions", { forceTab: true }),
		gallery: handleOpenGallery,
		dmScreen: () => handleOpenDmScreen?.(),
		playerQuestions: handleOpenPlayerQuestions,
		settings: handleOpenSettings,
		newCampaign: () => {
			onClose?.();
			setIsSidebarPinnedOpen(false);
			onCreateCampaign();
		},
		exportData: () => {
			void handleExport();
		},
		importData: handleOpenImportDb,
	};

	useEffect(() => {
		const handleDragModeChange = (event: Event) => {
			const dragEvent = event as CustomEvent<{ enabled?: boolean }>;
			if (
				dragEvent.detail?.enabled === false &&
				!asideRef.current?.matches(":hover")
			) {
				setIsSidebarHovered(false);
			}
		};

		window.addEventListener(
			"prm-draggable-list-drag-mode",
			handleDragModeChange,
		);
		return () =>
			window.removeEventListener(
				"prm-draggable-list-drag-mode",
				handleDragModeChange,
			);
	}, []);

	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			const action = getSidebarShortcutAction({
				key: event.key,
				code: event.code,
				ctrlKey: event.ctrlKey,
				metaKey: event.metaKey,
				altKey: event.altKey,
				shiftKey: event.shiftKey,
				repeat: event.repeat,
			});
			if (!action || event.defaultPrevented) return;

			const editable = isSidebarEditableTarget(event.target);
			if (editable && action !== "globalSearch") return;

			const modal = getTopModal();
			const selector = shortcutModalSelectors[action];
			if (
				modal && selector &&
				(modal.matches(selector) || modal.querySelector(selector))
			) {
				event.preventDefault();
				modal.querySelector<HTMLButtonElement>(".Modal__close")?.click();
				return;
			}
			if (editable) return;

			if (action === "globalSearch") {
				if (modal) return;
				const trigger = document.querySelector<HTMLElement>(
					'[data-global-search-trigger="true"]',
				);
				if (!trigger) return;
				event.preventDefault();
				trigger.click();
				return;
			}

			if (action === "aiAssistant") {
				event.preventDefault();
				window.dispatchEvent(new CustomEvent("prm:toggle-ai-chat"));
				return;
			}

			event.preventDefault();
			shortcutHandlersRef.current[action]();
		};

		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, []);

	useEffect(() => {
		const navigationKeys = new Set([
			"Tab",
			"ArrowUp",
			"ArrowDown",
			"ArrowLeft",
			"ArrowRight",
			"Home",
			"End",
		]);
		const handleModalityKeyDown = (event: KeyboardEvent) => {
			if (navigationKeys.has(event.key)) {
				lastInputWasKeyboardRef.current = true;
			}
		};
		const handleModalityPointerDown = () => {
			lastInputWasKeyboardRef.current = false;
			setIsSidebarFocusExpanded(false);
		};

		window.addEventListener("keydown", handleModalityKeyDown, {
			capture: true,
		});
		window.addEventListener("pointerdown", handleModalityPointerDown, {
			capture: true,
		});
		return () => {
			window.removeEventListener("keydown", handleModalityKeyDown, {
				capture: true,
			});
			window.removeEventListener(
				"pointerdown",
				handleModalityPointerDown,
				{ capture: true },
			);
		};
	}, []);

	const handleSidebarFocus = () => {
		if (lastInputWasKeyboardRef.current) {
			setIsSidebarFocusExpanded(true);
		}
	};

	const handleSidebarBlur = (event: FocusEvent<HTMLElement>) => {
		if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
			setIsSidebarFocusExpanded(false);
		}
	};

	const isSidebarExpanded =
		isSidebarHovered ||
		isSidebarPinnedOpen ||
		isSidebarFocusExpanded ||
		isMobileOpen;

	return (
		<>
			{campaignsCollapsed && (
				<button
					type="button"
					className="Sidebar__expand"
					title={lang.t("Expand campaigns")}
					aria-label={lang.t("Expand campaigns")}
					onClick={() => setCampaignsCollapsed(false)}
				>
					<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
						<polyline points="15 18 9 12 15 6" />
					</svg>
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
						<path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5Q17 3 12 6v14" />
					</svg>
				</button>
			)}
			<aside
				ref={asideRef}
				className={getSidebarClassName(isSidebarExpanded, isMobileOpen)}
				onPointerEnter={handleSidebarPointerEnter}
				onPointerLeave={handleSidebarPointerLeave}
				onFocus={handleSidebarFocus}
				onBlur={handleSidebarBlur}
			>
				<Button
					variant="ghost"
					size={Button.SIZES.SMALL}
					icon={isSidebarPinnedOpen ? "back" : "menu"}
					className="Sidebar__touchToggle"
					aria-label={
						isSidebarPinnedOpen
							? lang.t("Close navigation")
							: lang.t("Open navigation")
					}
					aria-expanded={isSidebarPinnedOpen}
					onClick={() => setIsSidebarPinnedOpen((value) => !value)}
				/>
				<SidebarCampaignSection
					historyActions={
						<div className="Sidebar__historyActions" role="group" aria-label={lang.t("Application history")}>
							<HistoryJournalButton
								slug={null}
								disabled={(!applicationHistory.canUndo && !applicationHistory.canRedo) || applicationHistory.isRestoring}
								className="Sidebar__historyJournal"
							/>
							<Tooltip delay={1200} content={SIDEBAR_SHORTCUT_LABELS.undo}>
								<Button
									variant="ghost"
									size={Button.SIZES.SMALL}
									icon="undo"
									aria-label={`${lang.t("Application history")}: ${applicationHistory.undoLabel}`}
									disabled={!applicationHistory.canUndo || applicationHistory.isRestoring}
									onClick={() => void applicationHistory.handleUndo()}
								/>
							</Tooltip>
							<Tooltip delay={1200} content={SIDEBAR_SHORTCUT_LABELS.redo}>
								<Button
									variant="ghost"
									size={Button.SIZES.SMALL}
									icon="redo"
									aria-label={`${lang.t("Application history")}: ${applicationHistory.redoLabel}`}
									disabled={!applicationHistory.canRedo || applicationHistory.isRestoring}
									onClick={() => void applicationHistory.handleRedo()}
								/>
							</Tooltip>
							<Button
								variant="ghost"
								size={Button.SIZES.SMALL}
								className="Sidebar__collapse"
								title={lang.t("Collapse campaigns")}
								aria-label={lang.t("Collapse campaigns")}
								onClick={() => {
									setIsSidebarHovered(false);
									setIsSidebarPinnedOpen(false);
									setIsSidebarFocusExpanded(false);
									setCampaignsCollapsed(true);
								}}
							>
								<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
									<path d="M6 6l12 12M18 6 6 18" />
								</svg>
							</Button>
						</div>
					}
					groups={campaignGroups}
					activeCampaignId={activeCampaignId || ""}
					onCreateCampaign={() => {
						setIsSidebarPinnedOpen(false);
						onCreateCampaign();
					}}
					onSelectCampaign={handleCampaignClick}
					onReorder={handleCampaignGroupReorder}
					onDrop={handleCampaignGroupDrop}
				/>
				<SidebarLinks
					onOpenGallery={handleOpenGallery}
					isGalleryActive={isGalleryActive}
					onOpenDmScreen={handleOpenDmScreen}
					isDmScreenActive={isDmScreenActive}
					onOpenBestiary={() =>
						handleOpenRulesReference("bestiary", { forceTab: true })
					}
					onOpenSpells={() =>
						handleOpenRulesReference("spells", { forceTab: true })
					}
					onOpenRulesReference={() => handleOpenRulesReference()}
				/>
				<SidebarResources
					resources={resources}
					onManage={manageResources}
					onOpenPlayerQuestions={handleOpenPlayerQuestions}
				/>
				<input
					hidden
					type="file"
					ref={fileInputRef}
					accept=".json,.gz,.prma,.prma.gz"
					onChange={handleFileChange}
				/>
				<Tooltip delay={1200} content={SIDEBAR_SHORTCUT_LABELS.settings}>
					<button
						type="button"
						className="Sidebar__link Sidebar__settings"
						onClick={handleOpenSettings}
					>
						<Icon name="settings" size={20} />
						<span>{lang.t("Settings")}</span>
					</button>
				</Tooltip>
			</aside>
		</>
	);
}

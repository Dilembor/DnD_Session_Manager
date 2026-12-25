import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import { campaignApi } from "./entities/campaign/index.js";
import { backupApi } from "./features/backup/index.js";
import { DiceRequestRuntimeProvider } from "./features/dice/index.js";
import { AiAttachmentAlertRuntimeProvider } from "./features/ai/ui/index.js";
import { CampaignCreationContext } from "./app/routing/CampaignCreationContext";
import MainContent from "./app/routing/MainContent.tsx";
import AiAssistantRuntimeHost from "./app/ui/AiAssistantRuntimeHost.tsx";
import BestiaryBrowserRuntimeHost from "./app/ui/BestiaryBrowserRuntimeHost.tsx";
import CampaignEntityCreationRuntimeHost from "./app/ui/CampaignEntityCreationRuntimeHost.tsx";
import DiceCalculatorHost from "./app/ui/DiceCalculatorHost.tsx";
import DmScreenCatalogModal from "./app/ui/DmScreenCatalogModal.tsx";
import ImageGalleryRuntimeHost from "./app/ui/ImageGalleryRuntimeHost.tsx";
import { ImageGallery } from "./features/images/index.js";
import HistoryFocusRuntimeHost from "./app/ui/HistoryFocusRuntimeHost.tsx";
import MessageBoxHost from "./app/ui/MessageBoxHost.tsx";
import MentionPickerModalHost from "./app/ui/MentionPickerModalHost.tsx";
import NoteImagePickerHost from "./app/ui/NoteImagePickerHost.tsx";
import SidebarRuntimeHost from "./app/ui/SidebarRuntimeHost.tsx";
import {
	CharacterCard,
	LocationCard,
} from "./widgets/campaign-entity-card/index.js";
import { CampaignEntityModalProvider } from "./widgets/campaign-entity-modal/index.js";
import { Icon, Modal } from "./shared/ui/index.js";
import { createHistoryJournalButton } from "./widgets/ai-response-modal/index.js";
import { Sidebar } from "./widgets/sidebar/index.js";
import {
	EditableFieldEntityLinkProvider,
	EditorMentionPickerRuntimeProvider,
	type EditableFieldEntityLinkRuntime,
} from "./features/editor/ui/index.js";
import { SimplifiedNotesProvider } from "./features/notes/ui/index.js";
import { RulesReferenceRuntimeProvider } from "./features/rules-reference/index.js";
import {
	EntityLinkContext,
	EntityLinkResolverContext,
	EntityModal,
	openEntityLinkModal,
} from "./features/entity-link/index.js";
import {
	buildDemoCampaignBundle,
	useCampaignCreationModal,
} from "./features/campaign-create/index.js";
import {
	RulesReferenceModalHost,
	RulesReferenceModalRuntimeProvider,
} from "./widgets/rules-reference-modal/index.js";
import { EncounterBestiary } from "./pages/encounter/index.js";
import {
	MonsterStatBlock,
	MonsterStatBlockRuntimeProvider,
} from "./widgets/monster-stat-block/index.js";
import {
	SpellsBrowser,
	SpellsBrowserRuntimeProvider,
} from "./widgets/spells-browser/index.js";
import {
	initMotionSystem,
	lang,
	setMotionAnimationMode,
} from "./shared/lib/index.js";
import {
	alert,
	requestCampaignsReloadAction,
} from "./shared/model/index.js";
import { initRealtimeSync } from "./app/realtime/index.js";
import {
	navigateTo,
	resolveModalRequest,
	setRouterNavigate,
	syncNavigationFromPath,
} from "./app/model/index.js";
import { useAppBootstrap } from "./app/model/useAppBootstrap.ts";
import { useMobileSidebar } from "./app/model/useMobileSidebar.ts";
import { useAppRuntimes } from "./app/model/useAppRuntimes.ts";
import { useAppModifierKey } from "./app/model/useAppModifierKey.ts";
import { useDicePanelRequest } from "./app/model/useDicePanelRequest.ts";
import { setCardNotesViewMode } from "./app/model/cardNotesSetting.ts";
import { useGalleryModal } from "./app/model/useGalleryModal.ts";
import { useDmScreenModal } from "./app/model/useDmScreenModal.ts";

const HistoryJournalButton = createHistoryJournalButton({ CharacterCard, LocationCard, MonsterStatBlock });

const APP_EDITABLE_FIELD_ENTITY_LINK_RUNTIME = Object.freeze({
	EntityLinkContext,
	EntityLinkResolverContext,
	EntityModal,
	openEntityLinkModal,
}) satisfies EditableFieldEntityLinkRuntime;

export default function App() {
	const { request: dicePanelRequest } = useDicePanelRequest();
	const location = useLocation();
	const routerNavigate = useNavigate();
	const { isOpen: isGalleryOpen, setOpen: setGalleryOpen } = useGalleryModal();
	const { isOpen: isDmScreenOpen, setOpen: setDmScreenOpen } = useDmScreenModal();
	const isCTRLPressed = useAppModifierKey();
	const {
		dispatch,
		modalState,
		campaigns,
		campaignsReloadVersion,
		activeCampaignSlug,
		currentLanguage,
		currentTheme,
		compactSidebar,
		animationMode,
		simplifiedNotesEnabled,
		showAllCardNotes,
		syncEvent,
		rulesReferenceRuntime,
		aiAttachmentAlertRuntime,
		editorMentionPickerRuntime,
		diceRequestRuntime,
		campaignEntityModalRuntime,
		monsterStatBlockRuntime,
		spellsBrowserRuntime,
		rulesReferenceModalRuntime,
		openModal,
		closeModal,
	} = useAppRuntimes();

	useEffect(() => {
		initRealtimeSync();
	}, []);

	useEffect(() => {
		const cleanup = initMotionSystem(animationMode);
		return cleanup;
	}, []);

	useEffect(() => {
		setMotionAnimationMode(animationMode);
	}, [animationMode]);

	useEffect(() => {
		setRouterNavigate(routerNavigate);
		return () => setRouterNavigate(null);
	}, [routerNavigate]);

	useEffect(() => {
		syncNavigationFromPath(location.pathname);
	}, [location.pathname]);

	const [isMobileSidebarOpen, setMobileSidebarOpen] = useMobileSidebar(
		location.pathname,
	);

	useAppBootstrap({
		dispatch,
		campaignsReloadVersion,
		currentTheme,
		syncEvent,
	});
	const openCreateCampaignModal = useCampaignCreationModal({
		openModal,
		closeModal,
		createCampaign: campaignApi.createCampaign,
		importCampaign: (file) => backupApi.importArchive(file, "campaign"),
		createDemoCampaign: async () => {
			const bundle = buildDemoCampaignBundle({ language: lang.getLanguage() });
			await backupApi.importAll(bundle, "append");
			const campaigns = await campaignApi.listCampaigns();
			return campaigns?.find((campaign) => campaign.id === bundle.meta.id);
		},
		requestCampaignsReload: () => dispatch(requestCampaignsReloadAction()),
		navigateToCampaign: (slug) => navigateTo(slug),
		reportError: (error) => dispatch(alert(error)),
	});

	return (
		<ImageGalleryRuntimeHost>
			<SidebarRuntimeHost>
			<CampaignEntityCreationRuntimeHost>
				<DiceRequestRuntimeProvider runtime={diceRequestRuntime}>
				<EditorMentionPickerRuntimeProvider runtime={editorMentionPickerRuntime}>
					<AiAttachmentAlertRuntimeProvider runtime={aiAttachmentAlertRuntime}>
				<RulesReferenceRuntimeProvider runtime={rulesReferenceRuntime}>
					<RulesReferenceModalRuntimeProvider
						runtime={rulesReferenceModalRuntime}
					>
					<MonsterStatBlockRuntimeProvider runtime={monsterStatBlockRuntime}>
					<SpellsBrowserRuntimeProvider runtime={spellsBrowserRuntime}>
					<NoteImagePickerHost>
					<SimplifiedNotesProvider
						simplifiedNotesEnabled={simplifiedNotesEnabled}
						showAllCardNotes={showAllCardNotes}
						onShowAllCardNotesChange={setCardNotesViewMode}
				>
						<EditableFieldEntityLinkProvider
							runtime={APP_EDITABLE_FIELD_ENTITY_LINK_RUNTIME}
					>
						<div className="App" data-lang={currentLanguage} data-compact-sidebar={compactSidebar || undefined}>
					<CampaignEntityModalProvider
						CharacterCard={CharacterCard}
						LocationCard={LocationCard}
						runtime={campaignEntityModalRuntime}
						campaignSlug={activeCampaignSlug}
					>
						<AiAssistantRuntimeHost>
						<BestiaryBrowserRuntimeHost>
						<HistoryFocusRuntimeHost />
						<button
							type="button"
							className="App__mobileNavButton"
							aria-label={
								isMobileSidebarOpen
									? lang.t("Close navigation")
									: lang.t("Open navigation")
							}
							aria-expanded={isMobileSidebarOpen}
							onClick={() => setMobileSidebarOpen((isOpen) => !isOpen)}
						>
							<Icon name={isMobileSidebarOpen ? "x" : "menu"} size={22} />
						</button>
						{isMobileSidebarOpen && (
							<button
								type="button"
								className="App__sidebarBackdrop"
								aria-label={lang.t("Close navigation")}
								onClick={() => setMobileSidebarOpen(false)}
							/>
						)}
						<Sidebar
							HistoryJournalButton={HistoryJournalButton}
							campaigns={campaigns}
							activeCampaignId={activeCampaignSlug}
							isMobileOpen={isMobileSidebarOpen}
							isGalleryActive={isGalleryOpen}
							isDmScreenActive={isDmScreenOpen}
							onOpenGallery={() => {
								setMobileSidebarOpen(false);
								setGalleryOpen((isOpen) => !isOpen);
							}}
							onOpenDmScreen={() => {
								setMobileSidebarOpen(false);
								setDmScreenOpen((isOpen) => !isOpen);
							}}
							onClose={() => setMobileSidebarOpen(false)}
							onSelectCampaign={(slug) => {
								setMobileSidebarOpen(false);
								navigateTo(slug, null, false, null, isCTRLPressed);
							}}
							onCreateCampaign={() => {
								setMobileSidebarOpen(false);
								openCreateCampaignModal();
							}}
						/>
						<CampaignCreationContext.Provider value={openCreateCampaignModal}>
							<MainContent />
						</CampaignCreationContext.Provider>
						{isGalleryOpen && <ImageGallery isOpen onClose={() => setGalleryOpen(false)} />}
						{isDmScreenOpen && <DmScreenCatalogModal onClose={() => setDmScreenOpen(false)} />}

						{modalState.config && (
							<Modal
								key={modalState.requestId ?? "modal"}
								{...modalState.config}
								onConfirm={(value) =>
									resolveModalRequest(modalState.requestId, value)
								}
								onCancel={
									modalState.config?.isAlert
										? null
										: () => {
												const cancelAction = modalState.config?.onCancelAction;
												if (typeof cancelAction === "function") cancelAction();
												resolveModalRequest(modalState.requestId, null);
											}
								}
							/>
						)}
						<MessageBoxHost />
						<DiceCalculatorHost openRequest={dicePanelRequest} />
						<MentionPickerModalHost />
						<RulesReferenceModalHost
							BestiaryBrowser={EncounterBestiary}
							MonsterStatBlock={MonsterStatBlock}
							SpellsBrowser={SpellsBrowser}
						/>
						</BestiaryBrowserRuntimeHost>
						</AiAssistantRuntimeHost>
					</CampaignEntityModalProvider>
						</div>
						</EditableFieldEntityLinkProvider>
					</SimplifiedNotesProvider>
					</NoteImagePickerHost>
					</SpellsBrowserRuntimeProvider>
					</MonsterStatBlockRuntimeProvider>
					</RulesReferenceModalRuntimeProvider>
				</RulesReferenceRuntimeProvider>
					</AiAttachmentAlertRuntimeProvider>
				</EditorMentionPickerRuntimeProvider>
				</DiceRequestRuntimeProvider>
			</CampaignEntityCreationRuntimeHost>
			</SidebarRuntimeHost>
		</ImageGalleryRuntimeHost>
	);
}

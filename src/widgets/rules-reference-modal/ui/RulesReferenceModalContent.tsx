import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type ReactList from "react-list";

import { isAbortError } from "../../../shared/api/index.ts";
import {
	bestiaryApi,
	type BestiaryMonster,
} from "../../../entities/bestiary/index.js";
import { spellApi, type SpellRecord } from "../../../entities/spell/index.js";
import "../../../assets/components/Bestiary.css";
import "../../../assets/components/RulesReferenceModalContent.css";
import { lang } from "../../../shared/lib/index.js";
import {
	formatSourceLabel,
	getConditionMeta,
	getDiseaseMeta,
	getSenseMeta,
	getSkillMeta,
	getSpellMeta as formatSpellMeta,
	referenceApi,
} from "../../../entities/reference/index.js";
import {
	REFERENCE_TAB_POLICIES,
	applyReferenceTabOnlySelection,
	rememberEmbeddedReferenceSelection,
	applyReferenceSelectionReconciliationPlan,
	combineBestiaryLists,
	createReferenceSelection,
	filterReferenceItems,
	findSelectedReferenceItem,
	getInitialTabId,
	executeReferenceInitialNavigationPlan,
	executeReferenceTabSelectionPlan,
	getReferenceInitialNavigationPlan,
	getReferenceNavigationRequestPlan,
	getReferenceHistoryAvailability,
	getReferenceKeyboardPlan,
	getReferenceItemKey,
	getReferenceScrollPlan,
	getReferenceSelectionName,
	getReferenceSelectionReconciliationPlan,
	getReferenceTabSelectionPlan,
	isReferenceTabId,
	type ReferenceItem,
	type ReferenceTabId,
	type ReferenceTabPolicy,
} from "../model.js";
import RulesReferenceListItem from "./RulesReferenceListItem.tsx";
import RulesReferenceModalView from "./RulesReferenceModalView.tsx";
import {
	useReferenceTabLoadLifecycle,
	useReferenceTabLoadRuntime,
	useReferenceTabLoading,
} from "./useReferenceTabLoading.ts";
import type {
	RulesReferenceModalCompositionSlots,
	RulesReferenceModalContentComponent,
	RulesReferenceModalContentProps,
} from "./rulesReferenceModalComposition.ts";
import {
	useRulesReferenceModalRuntime,
	type RulesReferenceModalHistoryEntry,
} from "./RulesReferenceModalRuntime.tsx";

type UiReferenceItem = ReferenceItem &
	Partial<BestiaryMonster> &
	Partial<SpellRecord>;

interface ReferenceTab extends ReferenceTabPolicy {
	load: (options?: RequestInit) => Promise<unknown>;
	meta?: (item: UiReferenceItem) => string;
	listMeta?: (item: UiReferenceItem) => string;
}

const VARIANT_RULE_TYPE_LABELS = {
	C: "Core Rule",
	O: "Optional Rule",
	V: "Variant Rule",
	VO: "Variant Optional Rule",
};

function getVariantRuleTypeLabel(ruleType: unknown) {
	const value = String(ruleType || "");
	return lang.t(VARIANT_RULE_TYPE_LABELS[value as keyof typeof VARIANT_RULE_TYPE_LABELS] || value);
}

function getSpellMeta(spell: UiReferenceItem = {}) {
	return formatSpellMeta(spell, " · ");
}

function getMonsterMeta(monster: UiReferenceItem = {}) {
	const crValue = getMonsterCr(monster);
	return [formatSourceLabel(monster.source), crValue ? `CR ${crValue}` : ""]
		.filter(Boolean)
		.join(" / ");
}

function getMonsterCr(monster: UiReferenceItem = {}) {
	return monster.cr && typeof monster.cr === "object"
		? monster.cr.cr
		: monster.cr;
}

async function loadSpellReferenceItems(options: RequestInit = {}) {
	return spellApi.getSpellData("all", options);
}

async function loadBestiaryReferenceItems(options: RequestInit = {}) {
	const [officialData, customData] = await Promise.all([
		bestiaryApi.getBestiaryData("all", options),
		bestiaryApi
			.getCustomBestiaryData(options)
			.catch((error) =>
				isAbortError(error) ? Promise.reject(error) : [],
			),
	]);
	return combineBestiaryLists(officialData, customData);
}

const LOADERS: Record<
	ReferenceTabId,
	(options?: RequestInit) => Promise<unknown>
> = {
	conditions: (options) => referenceApi.getConditions(options),
	diseases: (options) => referenceApi.getDiseases(options),
	senses: (options) => referenceApi.getSenses(options),
	skills: (options) => referenceApi.getSkills(options),
	variantrules: (options) => referenceApi.getVariantRules(options),
	spells: loadSpellReferenceItems,
	bestiary: loadBestiaryReferenceItems,
};

const META: Partial<Record<ReferenceTabId, (item: UiReferenceItem) => string>> = {
	conditions: getConditionMeta,
	diseases: getDiseaseMeta,
	senses: getSenseMeta,
	skills: getSkillMeta,
	variantrules: (item) => getVariantRuleTypeLabel(item.ruleType),
	spells: getSpellMeta,
	bestiary: getMonsterMeta,
};

const LIST_META: Partial<Record<ReferenceTabId, (item: UiReferenceItem) => string>> = {
	conditions: (item) => String(item.source || "").trim(),
	diseases: (item) =>
		[String(item.type || "").trim(), String(item.source || "").trim()]
			.filter(Boolean)
			.join(" · "),
	senses: (item) => String(item.source || "").trim(),
	skills: (item) => String(item.ability || "").toUpperCase(),
};

const REFERENCE_TABS: ReferenceTab[] = REFERENCE_TAB_POLICIES.map((policy) => ({
	...policy,
	load: LOADERS[policy.id],
	meta: META[policy.id],
	listMeta: LIST_META[policy.id],
}));

const TAB_BY_ID = new Map(REFERENCE_TABS.map((tab) => [tab.id, tab]));
const EMPTY_ITEMS: UiReferenceItem[] = [];

function isEditableTarget(target: EventTarget | null) {
	if (!(target instanceof HTMLElement)) return false;
	return Boolean(
		target.closest("input, textarea, select, [contenteditable='true']"),
	);
}

function getReferenceListMeta(tab: ReferenceTab, item: UiReferenceItem | null): string {
	if (!item) return "";
	if (tab.listMeta) return tab.listMeta(item);
	if (tab.meta) return tab.meta(item);
	return "";
}

function getReferenceMeta(tab: ReferenceTab, item: UiReferenceItem | null): string {
	if (!item || !tab.meta) return "";
	return tab.meta(item);
}

function getEnabledHandler<THandler>(enabled: unknown, handler: THandler): THandler | null {
	return enabled ? handler : null;
}

export type RulesReferenceModalContentInternalProps =
	RulesReferenceModalContentProps & RulesReferenceModalCompositionSlots;

export default function RulesReferenceModalContent({
	initialTab = "conditions",
	initialName = "",
	forceTab = false,
	onSelectReference = null,
	visibleTabs,
	selectableTab,
	selectableTabs,
	selectionActionLabel,
	BestiaryBrowser,
	MonsterStatBlock,
	SpellsBrowser,
}: RulesReferenceModalContentInternalProps) {
	const {
		navigationRequest,
		navigationHistory,
		recordHistoryEntry,
		reportError,
		setHistoryIndex,
		setModalOpen,
	} = useRulesReferenceModalRuntime();
	const visibleTabList = useMemo(() => {
		if (!visibleTabs?.length) return REFERENCE_TABS;
		const allowed = new Set(visibleTabs);
		const filtered = REFERENCE_TABS.filter((tab) => allowed.has(tab.id));
		return filtered.length ? filtered : REFERENCE_TABS;
	}, [visibleTabs]);
	const visibleTabIds = useMemo(
		() => visibleTabList.map((tab) => tab.id),
		[visibleTabList],
	);
	const visibleTabSet = useMemo(
		() => new Set<ReferenceTabId>(visibleTabIds),
		[visibleTabIds],
	);
	const allowedSelectableTabs = useMemo<Set<ReferenceTabId> | null>(() => {
		if (selectableTabs?.length) return new Set(selectableTabs);
		if (selectableTab) return new Set([selectableTab]);
		return null;
	}, [selectableTab, selectableTabs]);
	const listRef = useRef<ReactList | null>(null);
	const referenceTabLoadRefs = useReferenceTabLoadRuntime();
	const handledNavigationRequestIdRef = useRef<number | null>(null);
	const hasInitializedNavigationRef = useRef(false);
	const shouldScrollToActiveRef = useRef(false);
	const pendingNavigationTabRef = useRef<ReferenceTabId | null>(null);
	const [activeTabId, setActiveTabId] = useState<ReferenceTabId>(() => {
		const initialTabId = getInitialTabId(initialTab);
		return visibleTabSet.has(initialTabId) ? initialTabId : visibleTabList[0].id;
	});
	const [query, setQuery] = useState("");
	const [isDetailedSearch, setIsDetailedSearch] = useState(false);
	const [itemsByTab, setItemsByTab] = useState<Partial<Record<ReferenceTabId, UiReferenceItem[]>>>({});
	const [selectedByTab, setSelectedByTab] = useState<Partial<Record<ReferenceTabId, string>>>({});
	const [loadingByTab, setLoadingByTab] = useState<Partial<Record<ReferenceTabId, boolean>>>({});
	const referenceTabLoadRuntime = {
		...referenceTabLoadRefs,
		reportError,
		setItemsByTab,
		setLoadingByTab,
		setSelectedByTab,
	};

	const {
		activeTab,
		hasLoadedActiveTab,
		activeItems,
		activeSelectedName,
		isLoading,
		normalizedQuery,
	} = deriveActiveState(activeTabId, visibleTabList, itemsByTab, selectedByTab, loadingByTab, query);
	const isGlobalSearch = Boolean(normalizedQuery);
	const { canNavigateBack, canNavigateForward } = getReferenceHistoryAvailability(
		navigationHistory.index,
		navigationHistory.entries.length,
	);

	const recordNavigation = useCallback((tabId: ReferenceTabId, name: string) => {
		if (!tabId || !name) return;
		recordHistoryEntry(tabId, name);
	}, [recordHistoryEntry]);

	const applyNavigationEntry = useCallback((entry: RulesReferenceModalHistoryEntry) => {
		if (!isReferenceTabId(entry.tabId) || !visibleTabSet.has(entry.tabId)) return;
		shouldScrollToActiveRef.current = true;
		pendingNavigationTabRef.current = null;
		setActiveTabId(entry.tabId);
		setSelectedByTab((current) => ({
			...current,
			[entry.tabId]: entry.name,
		}));
	}, [visibleTabSet]);

	const navigateHistory = useCallback(
		(direction: -1 | 1) => {
			const nextIndex = navigationHistory.index + direction;
			const nextEntry = navigationHistory.entries[nextIndex];
			if (!nextEntry) return;

			setHistoryIndex(nextIndex);
			applyNavigationEntry(nextEntry);
		},
		[applyNavigationEntry, navigationHistory, setHistoryIndex],
	);

	const navigateToReference = useCallback(
		(tabId: unknown, name: string) => {
			if (!isReferenceTabId(tabId) || !visibleTabSet.has(tabId) || !name) return;

			shouldScrollToActiveRef.current = true;
			pendingNavigationTabRef.current = null;
			recordNavigation(tabId, name);
			setActiveTabId(tabId);
			setSelectedByTab((current) => ({
				...current,
				[tabId]: name,
			}));
		},
		[recordNavigation, visibleTabSet],
	);

	const applyTabOnlyNavigation = useCallback((tabId: unknown) => {
		if (!isReferenceTabId(tabId) || !visibleTabSet.has(tabId)) return;

		shouldScrollToActiveRef.current = false;
		pendingNavigationTabRef.current = null;
		setActiveTabId(tabId);
		setSelectedByTab((current) => applyReferenceTabOnlySelection(current, tabId));
	}, [visibleTabSet]);

	useReferenceTabLoadLifecycle(referenceTabLoadRuntime, setModalOpen);

	useEffect(() => {
		const plan = getReferenceNavigationRequestPlan(
			navigationRequest,
			handledNavigationRequestIdRef.current,
		);
		if (!plan) return;
		handledNavigationRequestIdRef.current = plan.requestId;
		if (plan.type === "tab-only") applyTabOnlyNavigation(plan.tabId);
		else navigateToReference(plan.tabId, plan.name);
	}, [applyTabOnlyNavigation, navigateToReference, navigationRequest]);

	useEffect(() => {
		const currentEntry = navigationHistory.entries[navigationHistory.index];
		const plan = getReferenceInitialNavigationPlan(
			hasInitializedNavigationRef.current,
			forceTab,
			initialTab,
			initialName,
			currentEntry,
		);
		if (!plan) return;
		hasInitializedNavigationRef.current = true;
		executeReferenceInitialNavigationPlan(plan, {
			onTabOnly: applyTabOnlyNavigation,
			onReference: navigateToReference,
			onHistory: (entry) => applyNavigationEntry(entry as RulesReferenceModalHistoryEntry),
			onTab: setActiveTabId,
		});
	}, [
		applyNavigationEntry,
		applyTabOnlyNavigation,
		forceTab,
		initialName,
		initialTab,
		navigationHistory,
		navigateToReference,
		recordNavigation,
	]);

	useEffect(() => {
		if (!activeSelectedName) return;
		if (navigationHistory.entries.length) return;
		recordNavigation(activeTab.id, activeSelectedName);
	}, [
		activeSelectedName,
		activeTab.id,
		navigationHistory.entries.length,
		recordNavigation,
	]);

	useReferenceTabLoading({
		activeTab,
		isGlobalSearch,
		itemsByTab,
		runtime: referenceTabLoadRuntime,
		tabById: TAB_BY_ID,
		tabIds: visibleTabIds,
	});
	const filteredItemsByTab = useMemo(() => {
		return visibleTabList.reduce<Partial<Record<ReferenceTabId, UiReferenceItem[]>>>((result, tab) => {
			const items = itemsByTab[tab.id] || EMPTY_ITEMS;
			const searchMatches = filterReferenceItems(
				tab,
				items,
				normalizedQuery,
				isDetailedSearch,
				(item) => tab.meta?.(item),
			);
			result[tab.id] = searchMatches;
			return result;
		}, {});
	}, [
		itemsByTab,
		normalizedQuery,
		isDetailedSearch,
		visibleTabList,
	]);
	const filteredItems = filteredItemsByTab[activeTab.id] || EMPTY_ITEMS;
	const tabsWithSearchMatches = useMemo<Set<ReferenceTabId>>(() => {
		if (!normalizedQuery) return new Set<ReferenceTabId>();

		return new Set(
			visibleTabList.filter(
				(tab) => (filteredItemsByTab[tab.id] || EMPTY_ITEMS).length > 0,
			).map((tab) => tab.id),
		);
	}, [filteredItemsByTab, normalizedQuery, visibleTabList]);

	useEffect(() => {
		const plan = getReferenceSelectionReconciliationPlan({
			tabId: activeTab.id,
			hasLoaded: hasLoadedActiveTab,
			isLoading,
			activeItems,
			filteredItems,
			selectedName: activeSelectedName,
		});
		if (!plan) return;
		setSelectedByTab((current) =>
			applyReferenceSelectionReconciliationPlan(current, plan),
		);
	}, [
		activeSelectedName,
		activeTab.id,
		activeItems,
		filteredItems,
		hasLoadedActiveTab,
		isLoading,
	]);

	useEffect(() => {
		const plan = getReferenceScrollPlan({
			tabId: activeTab.id,
			hasLoaded: hasLoadedActiveTab,
			isLoading,
			shouldScroll: shouldScrollToActiveRef.current,
			filteredItems,
			selectedName: activeSelectedName,
		});
		if (!plan) return;
		shouldScrollToActiveRef.current = false;
		if (plan.scrollIndex >= 0) {
			setTimeout(() => listRef.current?.scrollTo(plan.scrollIndex), 0);
		}
	}, [
		activeSelectedName,
		activeTab.id,
		filteredItems,
		hasLoadedActiveTab,
		isLoading,
	]);

	useEffect(() => {
		if (
			pendingNavigationTabRef.current !== activeTab.id ||
			!activeSelectedName
		) {
			return;
		}

		pendingNavigationTabRef.current = null;
		recordNavigation(activeTab.id, activeSelectedName);
	}, [activeSelectedName, activeTab.id, recordNavigation]);

	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			const plan = getReferenceKeyboardPlan({
				key: event.key,
				altKey: event.altKey,
				ctrlKey: event.ctrlKey,
				metaKey: event.metaKey,
				shiftKey: event.shiftKey,
				isEditableTarget: isEditableTarget(event.target),
				canNavigateBack,
			});
			if (!plan) return;

			if (plan.preventDefault) event.preventDefault();
			navigateHistory(plan.historyDirection);
		};

		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [canNavigateBack, navigateHistory]);

	const selectedItem = resolveSelectedItem(activeTab.id, filteredItems, activeItems, activeSelectedName);
	const selectedMeta = getReferenceMeta(activeTab, selectedItem);

	const selectTab = (tabId: ReferenceTabId) => {
		if (!visibleTabSet.has(tabId)) return;
		const plan = getReferenceTabSelectionPlan(
			tabId,
			selectedByTab[tabId] || "",
			(itemsByTab[tabId] || EMPTY_ITEMS)[0],
		);
		executeReferenceTabSelectionPlan(plan, {
			onScrollRequest: (shouldScroll) => {
				shouldScrollToActiveRef.current = shouldScroll;
			},
			onPendingNavigation: (pendingTabId) => {
				pendingNavigationTabRef.current = pendingTabId;
			},
			onNavigation: recordNavigation,
			onActiveTab: setActiveTabId,
		});
	};

	const selectItem = (name: string) => {
		shouldScrollToActiveRef.current = false;
		pendingNavigationTabRef.current = null;
		recordNavigation(activeTab.id, name);
		setSelectedByTab((current) => ({ ...current, [activeTab.id]: name }));
	};

	const selectSpellReference = (spell: SpellRecord) => {
		const selection = createReferenceSelection("spells", spell);
		if (selection && onSelectReference) onSelectReference(selection);
	};

	const selectBestiaryReference = (monster: BestiaryMonster) => {
		const selection = createReferenceSelection("bestiary", monster);
		if (selection && onSelectReference) onSelectReference(selection);
	};

	const recordEmbeddedReferenceSelection = useCallback(
		(tabId: ReferenceTabId, name: string) => {
			if (!isReferenceTabId(tabId) || !name) return;
			shouldScrollToActiveRef.current = false;
			pendingNavigationTabRef.current = null;
			recordNavigation(tabId, name);
			setSelectedByTab((current) => rememberEmbeddedReferenceSelection(current, tabId, name));
		},
		[recordNavigation],
	);

	const insertReference = (tabId: ReferenceTabId, item: UiReferenceItem) => {
		if (allowedSelectableTabs && !allowedSelectableTabs.has(tabId)) return;
		const selection = createReferenceSelection(tabId, item);
		if (selection && onSelectReference) onSelectReference(selection);
	};

	const renderReferenceItem = (index: number) => {
		const item = filteredItems[index];
		if (!item) return null;
		const selectionName = getReferenceSelectionName(activeTab.id, item);
		return (
			<RulesReferenceListItem
				key={getReferenceItemKey(activeTab.id, item)}
				tabId={activeTab.id}
				item={item}
				query={query}
				meta={getReferenceListMeta(activeTab, item)}
				active={selectedItem === item}
				onSelect={() => selectItem(selectionName)}
				onInsert={allowedSelectableTabs ? undefined : () => insertReference(activeTab.id, item)}
			/>
		);
	};

	return (
		<RulesReferenceModalView
			activeTab={activeTab}
			tabs={visibleTabList}
			query={query}
			isDetailedSearch={isDetailedSearch}
			activeSelectedName={activeSelectedName}
			tabsWithSearchMatches={tabsWithSearchMatches}
			canNavigateBack={canNavigateBack}
			canNavigateForward={canNavigateForward}
			isLoading={isLoading}
			normalizedQuery={normalizedQuery}
			filteredItems={filteredItems}
			selectedItem={selectedItem}
			selectedMeta={selectedMeta}
			canInsertReference={Boolean(onSelectReference) && (!allowedSelectableTabs || allowedSelectableTabs.has(activeTab.id))}
			selectionActionLabel={selectionActionLabel}
			listRef={listRef}
			renderReferenceItem={renderReferenceItem}
			onNavigateHistory={navigateHistory}
			onQueryChange={setQuery}
			onToggleDetailedSearch={() => setIsDetailedSearch((value) => !value)}
			onSelectTab={selectTab}
			onEmbeddedSelection={recordEmbeddedReferenceSelection}
			onSelectBestiary={getEnabledHandler(onSelectReference && (!allowedSelectableTabs || allowedSelectableTabs.has("bestiary")), selectBestiaryReference)}
			onSelectSpell={getEnabledHandler(onSelectReference && (!allowedSelectableTabs || allowedSelectableTabs.has("spells")), selectSpellReference)}
			onInsertReference={insertReference}
			BestiaryBrowser={BestiaryBrowser}
			MonsterStatBlock={MonsterStatBlock}
			SpellsBrowser={SpellsBrowser}
		/>
	);
}

export function createRulesReferenceModalContentComponent({
	BestiaryBrowser,
	MonsterStatBlock,
	SpellsBrowser,
}: RulesReferenceModalCompositionSlots): RulesReferenceModalContentComponent {
	function ConfiguredRulesReferenceModalContent(
		props: RulesReferenceModalContentProps,
	) {
		return (
			<RulesReferenceModalContent
				{...props}
				BestiaryBrowser={BestiaryBrowser}
				MonsterStatBlock={MonsterStatBlock}
				SpellsBrowser={SpellsBrowser}
			/>
		);
	}

	return ConfiguredRulesReferenceModalContent;
}

function deriveActiveState(
	activeTabId: ReferenceTabId,
	visibleTabList: ReferenceTab[],
	itemsByTab: Partial<Record<ReferenceTabId, UiReferenceItem[]>>,
	selectedByTab: Partial<Record<ReferenceTabId, string>>,
	loadingByTab: Partial<Record<ReferenceTabId, boolean>>,
	query: string,
) {
	const candidate = TAB_BY_ID.get(activeTabId);
	const activeTab =
		candidate && visibleTabList.includes(candidate)
			? candidate
			: visibleTabList[0];
	return {
		activeTab,
		hasLoadedActiveTab: Object.prototype.hasOwnProperty.call(itemsByTab, activeTab.id),
		activeItems: itemsByTab[activeTab.id] ?? EMPTY_ITEMS,
		activeSelectedName: selectedByTab[activeTab.id] ?? "",
		isLoading: Boolean(loadingByTab[activeTab.id]),
		normalizedQuery: query.trim().toLowerCase(),
	};
}

function resolveSelectedItem(
	tabId: ReferenceTabId,
	filteredItems: UiReferenceItem[],
	activeItems: UiReferenceItem[],
	selectedName: string,
): UiReferenceItem | null {
	return (findSelectedReferenceItem(tabId, filteredItems, selectedName) ??
		findSelectedReferenceItem(tabId, activeItems, selectedName)) as UiReferenceItem | null;
}

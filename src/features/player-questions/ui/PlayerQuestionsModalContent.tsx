import {
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	type ChangeEvent,
	type MutableRefObject,
} from "react";

import questionsCatalog from "../../../../database/questions.json";
import randomEncountersCatalog from "../../../../database/random-encounters.json";
import "../../../assets/components/PlayerQuestionsModalContent.css";
import { lang, useDebounce } from "../../../shared/lib/index.js";
import {
	Button,
	ListCard,
	TextInput,
	UndoRedoButtons,
} from "../../../shared/ui/index.js";
import { randomTablesApi } from "../api/randomTablesApi.ts";
import {
	QUESTION_ROLL_CONTEXT,
	buildDefaultRandomTables,
	getDiceResultId,
	getQuestionDiceRoll,
	getQuestionRollFormula,
	getQuestionSearchTarget,
	normalizeQuestionSearch,
	type RandomTableRecord,
} from "../model.ts";
import RandomTableEditor from "./RandomTableEditor.tsx";
import RandomTableTabsBar from "./RandomTableTabsBar.tsx";
import type { PlayerQuestionsModalContentProps } from "./playerQuestionsComposition.ts";

const SCROLL_DURATION_MS = 260;
const SEARCH_DEBOUNCE_MS = 250;
const MAX_HISTORY_ENTRIES = 50;

function easeOutCubic(value: number): number {
	return 1 - Math.pow(1 - value, 3);
}

function cancelScheduledScroll(
	animationFrameRef: MutableRefObject<number | null>,
): void {
	if (animationFrameRef.current === null) return;
	cancelAnimationFrame(animationFrameRef.current);
	animationFrameRef.current = null;
}

function scrollToQuestion(
	container: HTMLDivElement | null,
	target: HTMLDivElement | undefined,
	animationFrameRef: MutableRefObject<number | null>,
): void {
	cancelScheduledScroll(animationFrameRef);
	if (!container || !target) return;

	const scrollContainer = container;
	const containerRect = scrollContainer.getBoundingClientRect();
	const targetRect = target.getBoundingClientRect();
	const startTop = scrollContainer.scrollTop;
	const targetTop =
		startTop +
		targetRect.top -
		containerRect.top -
		scrollContainer.clientHeight / 2 +
		target.clientHeight / 2;
	const maxTop = Math.max(
		0,
		scrollContainer.scrollHeight - scrollContainer.clientHeight,
	);
	const endTop = Math.max(0, Math.min(targetTop, maxTop));
	const distance = endTop - startTop;
	if (Math.abs(distance) < 0.5) return;

	const startedAt = performance.now();

	function step(now: number): void {
		const progress = Math.min((now - startedAt) / SCROLL_DURATION_MS, 1);
		scrollContainer.scrollTop = startTop + distance * easeOutCubic(progress);
		if (progress < 1) {
			animationFrameRef.current = requestAnimationFrame(step);
			return;
		}
		animationFrameRef.current = null;
	}

	animationFrameRef.current = requestAnimationFrame(step);
}

function getErrorMessage(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback;
}

function cloneTablesSnapshot(tables: RandomTableRecord[]): RandomTableRecord[] {
	return tables.map((table) => ({
		...table,
		items: [...table.items],
	}));
}

function isEditableElement(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	const tag = target.tagName;
	return (
		tag === "INPUT" ||
		tag === "TEXTAREA" ||
		tag === "SELECT" ||
		target.isContentEditable
	);
}

function dispatchAiTablePrefill(table?: RandomTableRecord | null): void {
	if (typeof window === "undefined") return;
	const text = table
		? `@table «${table.name}» `
		: "@table ";
	window.dispatchEvent(
		new CustomEvent("prm:ai-chat-prefill", {
			detail: {
				text,
				open: true,
				focus: true,
			},
		}),
	);
}

type ViewMode = "view" | "edit" | "create";

interface TablesHistoryState {
	past: RandomTableRecord[][];
	future: RandomTableRecord[][];
}

export default function PlayerQuestionsModalContent({
	runtime,
}: PlayerQuestionsModalContentProps) {
	const { rolledResult, useSearchDebounce } = runtime;
	const currentLanguage = lang.getLanguage();
	const idPrefix = useId();
	const defaultTables = useMemo(
		() =>
			buildDefaultRandomTables(
				questionsCatalog,
				randomEncountersCatalog,
				currentLanguage,
			),
		[currentLanguage],
	);
	const [tables, setTables] = useState<RandomTableRecord[]>(defaultTables);
	const [activeTabId, setActiveTabId] = useState<string>(
		defaultTables[0]?.id ?? "builtin-player-questions",
	);
	const [history, setHistory] = useState<TablesHistoryState>({
		past: [],
		future: [],
	});
	const [mode, setMode] = useState<ViewMode>("view");
	const [isSaving, setIsSaving] = useState(false);
	const [editorError, setEditorError] = useState<string | null>(null);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const processedResultIdRef = useRef<unknown>(getDiceResultId(rolledResult));
	const skippedSearchScrollValueRef = useRef<string | null>(null);
	const scrollAnimationFrameRef = useRef<number | null>(null);
	const listContainerRef = useRef<HTMLDivElement>(null);
	const questionRefs = useRef<Partial<Record<number, HTMLDivElement>>>({});
	const [activeQuestionId, setActiveQuestionId] = useState<number | null>(null);
	const [questionSearch, setQuestionSearch] = useState("");
	const debouncedQuestionSearch = useDebounce(
		questionSearch,
		useSearchDebounce ? SEARCH_DEBOUNCE_MS : 0,
	);
	const modeRef = useRef<ViewMode>(mode);
	modeRef.current = mode;
	const tablesRef = useRef<RandomTableRecord[]>(tables);
	tablesRef.current = tables;
	const isSavingRef = useRef(isSaving);
	isSavingRef.current = isSaving;
	const reportErrorRef = useRef(runtime.reportError);
	reportErrorRef.current = runtime.reportError;
	const didInitialLoadRef = useRef(false);

	const activeTable = useMemo(() => {
		return tables.find((table) => table.id === activeTabId) ?? tables[0] ?? null;
	}, [tables, activeTabId]);

	const questions = activeTable?.items ?? [];
	const QUESTIONS_COUNT = questions.length;
	const questionRollFormula =
		QUESTIONS_COUNT > 0 ? getQuestionRollFormula(QUESTIONS_COUNT) : "";

	const pushHistorySnapshot = useCallback((snapshot: RandomTableRecord[]) => {
		setHistory((prev) => ({
			past: [...prev.past, cloneTablesSnapshot(snapshot)].slice(-MAX_HISTORY_ENTRIES),
			future: [],
		}));
	}, []);

	const loadTables = useCallback(async (selectSingleNewTable = false) => {
		try {
			const loaded = await randomTablesApi.listTables(currentLanguage);
			let addedTableId: string | null = null;
			if (selectSingleNewTable) {
				const prevIds = new Set(tablesRef.current.map((table) => table.id));
				const added = loaded.filter((table) => !prevIds.has(table.id));
				if (added.length === 1) {
					addedTableId = added[0].id;
				}
			}
			setTables(loaded);
			setActiveTabId((prev) => {
				if (loaded.length === 0) return "";
				if (addedTableId) return addedTableId;
				return loaded.some((table) => table.id === prev) ? prev : loaded[0].id;
			});
		} catch (error) {
			// Keep existing/default tables visible if request fails temporarily.
			if (modeRef.current === "view") {
				reportErrorRef.current?.({
					title: lang.t("Error"),
					message: getErrorMessage(error, lang.t("Unknown error")),
				});
			}
		}
	}, [currentLanguage]);

	const syncVersion = runtime.syncEvent?.version;
	const syncResource = runtime.syncEvent?.resource;

	useEffect(() => {
		if (!didInitialLoadRef.current) {
			didInitialLoadRef.current = true;
			void loadTables(false);
			return;
		}
		if (
			syncResource &&
			syncResource !== "random-tables" &&
			syncResource !== "import" &&
			syncResource !== "ai"
		) {
			return;
		}
		if (modeRef.current !== "view") return;
		void loadTables(true);
	}, [currentLanguage, loadTables, syncResource, syncVersion]);

	const cancelScrollAnimation = useCallback(() => {
		cancelScheduledScroll(scrollAnimationFrameRef);
	}, []);

	useEffect(() => cancelScrollAnimation, [cancelScrollAnimation]);

	const scrollToQuestionId = useCallback((questionId: number) => {
		setActiveQuestionId(questionId);
		scrollToQuestion(
			listContainerRef.current,
			questionRefs.current[questionId],
			scrollAnimationFrameRef,
		);
	}, []);

	useEffect(() => {
		if (mode !== "view" || QUESTIONS_COUNT <= 0) return;
		const roll = getQuestionDiceRoll(rolledResult, QUESTIONS_COUNT);
		if (!roll || processedResultIdRef.current === roll.resultId) return;
		processedResultIdRef.current = roll.resultId;
		if (roll.questionId === null) return;

		const nextSearch = String(roll.questionId);
		skippedSearchScrollValueRef.current = nextSearch;
		setQuestionSearch(nextSearch);
		scrollToQuestionId(roll.questionId);
	}, [QUESTIONS_COUNT, mode, rolledResult, scrollToQuestionId]);

	useEffect(() => {
		if (mode !== "view" || QUESTIONS_COUNT <= 0) return;
		if (
			skippedSearchScrollValueRef.current !== null &&
			debouncedQuestionSearch === skippedSearchScrollValueRef.current
		) {
			skippedSearchScrollValueRef.current = null;
			return;
		}

		const questionId = getQuestionSearchTarget(
			debouncedQuestionSearch,
			QUESTIONS_COUNT,
		);
		if (questionId === null) return;
		scrollToQuestionId(questionId);
	}, [QUESTIONS_COUNT, debouncedQuestionSearch, mode, scrollToQuestionId]);

	const handleSelectTab = (tableId: string) => {
		setActiveTabId(tableId);
		setMode("view");
		setEditorError(null);
		setConfirmDelete(false);
		setActiveQuestionId(null);
		setQuestionSearch("");
		skippedSearchScrollValueRef.current = null;
		questionRefs.current = {};
		if (listContainerRef.current) {
			listContainerRef.current.scrollTop = 0;
		}
	};

	const handleStartCreate = () => {
		setMode("create");
		setEditorError(null);
		setConfirmDelete(false);
	};

	const handleStartEdit = () => {
		if (!activeTable) return;
		setMode("edit");
		setEditorError(null);
		setConfirmDelete(false);
	};

	const handleCancelEditor = () => {
		setMode("view");
		setEditorError(null);
	};

	const handleSaveCreate = async (payload: { name: string; items: string[] }) => {
		const previousSnapshot = cloneTablesSnapshot(tablesRef.current);
		setIsSaving(true);
		setEditorError(null);
		try {
			const result = await randomTablesApi.createTable(payload, currentLanguage);
			pushHistorySnapshot(previousSnapshot);
			setTables(result.tables);
			if (result.table) setActiveTabId(result.table.id);
			setMode("view");
			setActiveQuestionId(null);
			setQuestionSearch("");
		} catch (error) {
			setEditorError(getErrorMessage(error, lang.t("Unknown error")));
		} finally {
			setIsSaving(false);
		}
	};

	const handleSaveEdit = async (payload: { name: string; items: string[] }) => {
		if (!activeTable) return;
		const previousSnapshot = cloneTablesSnapshot(tablesRef.current);
		setIsSaving(true);
		setEditorError(null);
		try {
			const result = await randomTablesApi.updateTable(
				activeTable.id,
				payload,
				currentLanguage,
			);
			pushHistorySnapshot(previousSnapshot);
			setTables(result.tables);
			setMode("view");
			setActiveQuestionId(null);
			setQuestionSearch("");
		} catch (error) {
			setEditorError(getErrorMessage(error, lang.t("Unknown error")));
		} finally {
			setIsSaving(false);
		}
	};

	const handleConfirmDelete = async () => {
		if (!activeTable) return;
		const previousSnapshot = cloneTablesSnapshot(tablesRef.current);
		setIsSaving(true);
		setEditorError(null);
		try {
			const result = await randomTablesApi.deleteTable(
				activeTable.id,
				currentLanguage,
			);
			pushHistorySnapshot(previousSnapshot);
			setTables(result.tables);
			setActiveTabId(result.tables[0]?.id ?? "");
			setConfirmDelete(false);
			setActiveQuestionId(null);
			setQuestionSearch("");
		} catch (error) {
			reportErrorRef.current?.({
				title: lang.t("Error"),
				message: getErrorMessage(error, lang.t("Unknown error")),
			});
		} finally {
			setIsSaving(false);
		}
	};

	const handleUndo = useCallback(async () => {
		if (isSavingRef.current || history.past.length === 0) return;
		const previous = history.past[history.past.length - 1];
		const currentSnapshot = cloneTablesSnapshot(tablesRef.current);
		setIsSaving(true);
		setConfirmDelete(false);
		try {
			const result = await randomTablesApi.replaceAllTables(
				previous,
				currentLanguage,
			);
			setHistory((prev) => ({
				past: prev.past.slice(0, -1),
				future: [currentSnapshot, ...prev.future].slice(0, MAX_HISTORY_ENTRIES),
			}));
			setTables(result.tables);
			setActiveTabId((prevId) => {
				if (result.tables.length === 0) return "";
				return result.tables.some((table) => table.id === prevId)
					? prevId
					: result.tables[0].id;
			});
			setActiveQuestionId(null);
			setQuestionSearch("");
		} catch (error) {
			reportErrorRef.current?.({
				title: lang.t("Error"),
				message: getErrorMessage(error, lang.t("Unknown error")),
			});
		} finally {
			setIsSaving(false);
		}
	}, [currentLanguage, history.past]);

	const handleRedo = useCallback(async () => {
		if (isSavingRef.current || history.future.length === 0) return;
		const next = history.future[0];
		const currentSnapshot = cloneTablesSnapshot(tablesRef.current);
		setIsSaving(true);
		setConfirmDelete(false);
		try {
			const result = await randomTablesApi.replaceAllTables(
				next,
				currentLanguage,
			);
			setHistory((prev) => ({
				past: [...prev.past, currentSnapshot].slice(-MAX_HISTORY_ENTRIES),
				future: prev.future.slice(1),
			}));
			setTables(result.tables);
			setActiveTabId((prevId) => {
				if (result.tables.length === 0) return "";
				return result.tables.some((table) => table.id === prevId)
					? prevId
					: result.tables[0].id;
			});
			setActiveQuestionId(null);
			setQuestionSearch("");
		} catch (error) {
			reportErrorRef.current?.({
				title: lang.t("Error"),
				message: getErrorMessage(error, lang.t("Unknown error")),
			});
		} finally {
			setIsSaving(false);
		}
	}, [currentLanguage, history.future]);

	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			if (modeRef.current !== "view" || isEditableElement(event.target)) {
				return;
			}
			const isMod = event.ctrlKey || event.metaKey;
			if (!isMod || event.altKey) return;
			const key = event.key.toLowerCase();
			if ((key === "z" || key === "я") && !event.shiftKey) {
				if (history.past.length === 0) return;
				event.preventDefault();
				event.stopPropagation();
				void handleUndo();
			} else if (
				((key === "y" || key === "н") && !event.shiftKey) ||
				((key === "z" || key === "я") && event.shiftKey)
			) {
				if (history.future.length === 0) return;
				event.preventDefault();
				event.stopPropagation();
				void handleRedo();
			}
		};

		window.addEventListener("keydown", handleKeyDown, true);
		return () => window.removeEventListener("keydown", handleKeyDown, true);
	}, [handleRedo, handleUndo, history.future.length, history.past.length]);

	const rollQuestion = () => {
		if (QUESTIONS_COUNT <= 0) return;
		runtime.requestDiceRoll({
			formula: questionRollFormula,
			context: { type: QUESTION_ROLL_CONTEXT },
		});
	};

	const handleQuestionSearchChange = (event: ChangeEvent<HTMLInputElement>) => {
		if (QUESTIONS_COUNT <= 0) return;
		skippedSearchScrollValueRef.current = null;
		setQuestionSearch(
			normalizeQuestionSearch(event.target.value, QUESTIONS_COUNT),
		);
	};

	return (
		<div className="PlayerQuestionsModalContent">
			<RandomTableTabsBar
				tables={tables}
				activeTabId={activeTable?.id ?? ""}
				idPrefix={idPrefix}
				disabled={isSaving}
				onSelectTab={handleSelectTab}
				onCreateTab={handleStartCreate}
			/>

			<div
				className="PlayerQuestionsModalContent__panel"
				role="tabpanel"
				id={
					activeTable && mode !== "create"
						? `${idPrefix}-panel-${activeTable.id}`
						: undefined
				}
				aria-labelledby={
					activeTable && mode !== "create"
						? `${idPrefix}-tab-${activeTable.id}`
						: undefined
				}
			>
				{mode === "create" ? (
					<RandomTableEditor
						mode="create"
						initialName=""
						initialItems={[]}
						isSaving={isSaving}
						errorMessage={editorError}
						onSave={(payload) => void handleSaveCreate(payload)}
						onCancel={handleCancelEditor}
					/>
				) : mode === "edit" && activeTable ? (
					<RandomTableEditor
						key={activeTable.id}
						mode="edit"
						initialName={activeTable.name}
						initialItems={activeTable.items}
						isSaving={isSaving}
						errorMessage={editorError}
						onSave={(payload) => void handleSaveEdit(payload)}
						onCancel={handleCancelEditor}
					/>
				) : !activeTable ? (
					<div className="PlayerQuestionsModalContent__panelBody">
						<div className="PlayerQuestionsModalContent__toolbar">
							<div className="PlayerQuestionsModalContent__toolbarActions">
								<UndoRedoButtons
									canUndo={history.past.length > 0}
									canRedo={history.future.length > 0}
									disabled={isSaving}
									onUndo={() => void handleUndo()}
									onRedo={() => void handleRedo()}
								/>
							</div>
						</div>
						<div className="PlayerQuestionsModalContent__empty">
							<p className="PlayerQuestionsModalContent__emptyText">
								{lang.t("No random tables yet.")}
							</p>
							<div className="PlayerQuestionsModalContent__emptyActions">
								<Button
									variant="primary"
									icon="plus"
									onClick={handleStartCreate}
								>
									{lang.t("New table")}
								</Button>
								<Button
									variant="ghost"
									icon="magic"
									onClick={() => dispatchAiTablePrefill(null)}
								>
									{lang.t("Generate with AI")}
								</Button>
							</div>
						</div>
					</div>
				) : (
					<div className="PlayerQuestionsModalContent__panelBody">
						<div className="PlayerQuestionsModalContent__toolbar">
							<Button
								variant="primary"
								icon="dice"
								disabled={QUESTIONS_COUNT <= 0}
								onClick={rollQuestion}
							>
								{lang.t("Roll 1d{count}", { count: QUESTIONS_COUNT })}
							</Button>
							<div className="PlayerQuestionsModalContent__search">
								<TextInput
									value={questionSearch}
									onChange={handleQuestionSearchChange}
									inputMode="numeric"
									disabled={QUESTIONS_COUNT <= 0}
									placeholder={lang.t("Entry number")}
								/>
							</div>
							{QUESTIONS_COUNT > 0 && (
								<div className="PlayerQuestionsModalContent__hint">
									{lang.t("Standard dice formula for {count} entries: {formula}", {
										count: QUESTIONS_COUNT,
										formula: questionRollFormula,
									})}
								</div>
							)}
							<div className="PlayerQuestionsModalContent__toolbarActions">
								<UndoRedoButtons
									canUndo={history.past.length > 0}
									canRedo={history.future.length > 0}
									disabled={isSaving}
									onUndo={() => void handleUndo()}
									onRedo={() => void handleRedo()}
								/>
								<Button
									variant="ghost"
									size={Button.SIZES.SMALL}
									icon="magic"
									onClick={() => dispatchAiTablePrefill(activeTable)}
								>
									{lang.t("Ask AI")}
								</Button>
								<Button
									variant="ghost"
									size={Button.SIZES.SMALL}
									icon="edit"
									disabled={!activeTable || isSaving}
									onClick={handleStartEdit}
								>
									{lang.t("Edit")}
								</Button>
								<Button
									variant="ghost"
									size={Button.SIZES.SMALL}
									icon="trash"
									aria-label={lang.t("Delete table")}
									title={lang.t("Delete table")}
									disabled={isSaving}
									onClick={() => setConfirmDelete(true)}
								/>
							</div>
						</div>

						{confirmDelete && activeTable && (
							<div className="PlayerQuestionsModalContent__confirmBar" role="alert">
								<span>
									{lang.t("Delete table «{name}»?", { name: activeTable.name })}
								</span>
								<div className="PlayerQuestionsModalContent__confirmActions">
									<Button
										variant="ghost"
										size={Button.SIZES.SMALL}
										disabled={isSaving}
										onClick={() => setConfirmDelete(false)}
									>
										{lang.t("Cancel")}
									</Button>
									<Button
										variant="primary"
										size={Button.SIZES.SMALL}
										disabled={isSaving}
										onClick={() => void handleConfirmDelete()}
									>
										{lang.t("Delete")}
									</Button>
								</div>
							</div>
						)}

						{QUESTIONS_COUNT === 0 ? (
							<div className="PlayerQuestionsModalContent__empty">
								<p className="PlayerQuestionsModalContent__emptyText">
									{lang.t("This table has no entries yet.")}
								</p>
								<div className="PlayerQuestionsModalContent__emptyActions">
									<Button
										variant="primary"
										icon="plus"
										onClick={handleStartEdit}
									>
										{lang.t("Add entries")}
									</Button>
									<Button
										variant="ghost"
										icon="magic"
										onClick={() => dispatchAiTablePrefill(activeTable)}
									>
										{lang.t("Generate with AI")}
									</Button>
								</div>
							</div>
						) : (
							<div
								ref={listContainerRef}
								className="PlayerQuestionsModalContent__list"
								role="list"
								onWheel={cancelScrollAnimation}
								onTouchStart={cancelScrollAnimation}
								onPointerDown={cancelScrollAnimation}
							>
								{questions.map((question, index) => {
									const questionId = index + 1;
									return (
										<div
											key={questionId}
											ref={(node) => {
												if (node) questionRefs.current[questionId] = node;
												else delete questionRefs.current[questionId];
											}}
											className="PlayerQuestionsModalContent__itemWrap"
											role="listitem"
										>
											<ListCard
												active={activeQuestionId === questionId}
												selectionState={activeQuestionId === questionId}
												className="PlayerQuestionsModalContent__item"
												onClick={() => setActiveQuestionId(questionId)}
											>
												<div className="PlayerQuestionsModalContent__itemContent">
													<span className="PlayerQuestionsModalContent__number">
														{questionId}
													</span>
													<span className="PlayerQuestionsModalContent__question">
														{question}
													</span>
												</div>
											</ListCard>
										</div>
									);
								})}
							</div>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

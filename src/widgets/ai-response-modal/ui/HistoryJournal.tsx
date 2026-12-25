import { useEffect, useMemo, useRef, useState } from "react";
import { formatJournalLabel, historyApi } from "../../../entities/history/index.js";
import { buildDiffResources, getLocalizedDiffResourceState } from "../../../features/ai/index.js";
import { Button, Select } from "../../../shared/ui/index.js";
import { lang } from "../../../shared/lib/index.js";
import { createAiResponseModalComponent } from "./AiResponseModal.tsx";
import type { AiResponseModalCompositionSlots } from "./aiResponseModalComposition.ts";
import type { AiResponseModalComponent } from "../../../features/ai/ui/index.js";

export function createHistoryJournalButton(cards: Omit<AiResponseModalCompositionSlots, "MonsterEditorModal">) {
	const Modal = createAiResponseModalComponent({ ...cards, MonsterEditorModal: () => null });
	return function HistoryJournalButton({ slug, disabled, onOpen, className }: {
		slug: string | null;
		disabled: boolean;
		onOpen?: () => void;
		className?: string;
	}) {
		const [open, setOpen] = useState(false);
		return (
			<>
				<Button
					variant="ghost"
					size={Button.SIZES.SMALL}
					icon="history"
					className={className}
					title={lang.t("Change log")}
					aria-label={lang.t("Change log")}
					disabled={disabled || slug === ""}
					onClick={() => {
						onOpen?.();
						setOpen(true);
					}}
				/>
				{open && <HistoryJournal key={slug} JournalModal={Modal} slug={slug} onClose={() => setOpen(false)} />}
			</>
		);
	};
}

type Journal = Awaited<ReturnType<typeof historyApi.getJournal>>;
type Entry = Awaited<ReturnType<typeof historyApi.getJournalEntry>>;
const noop = () => {};
const noopAsync = async () => {};

function HistoryJournal({ slug, onClose, JournalModal }: { slug: string | null; onClose: () => void; JournalModal: AiResponseModalComponent }) {
	const ref = useRef<HTMLDivElement>(null);
	const [journal, setJournal] = useState<Journal>();
	const [id, setId] = useState("");
	const [entry, setEntry] = useState<Entry>();
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		let active = true;
		historyApi.getJournal(slug).then(result => {
			if (!active) return;
			if (!result) return setFailed(true);
			setJournal(result);
			setId((result.past[0] || result.future[0])?.id || "");
		}).catch(() => { if (active) setFailed(true); });
		return () => { active = false; };
	}, [slug]);

	useEffect(() => {
		if (!id) return;
		let active = true;
		historyApi.getJournalEntry(slug, id).then(result => {
			if (!active) return;
			if (!result) return setFailed(true);
			setEntry(result);
		}).catch(() => { if (active) setFailed(true); });
		return () => { active = false; };
	}, [slug, id]);

	const resources = useMemo(() => buildDiffResources({ id, changes: entry ?? undefined }, {
		note: lang.t("Note"), scene: lang.t("Scene"), encounter: lang.t("Encounter"),
	}), [id, entry]);
	const groups = (["past", "future"] as const).map(side => {
		const items = journal?.[side] ?? [];
		const ids = new Set(items.map(item => item.id));
		return {
			label: lang.t(side === "past" ? "Undo" : "Redo"),
			matches: (value: string) => ids.has(value),
			empty: lang.t("No changes to display"),
			items,
		};
	});
	const header = (
		<div className="HistoryJournal">
			{journal && id && (
				<Select
					aria-label={lang.t("Change log")}
					value={id}
					groups={groups}
					onChange={({ target }) => {
						if (target.value === id) return;
						setEntry(undefined);
						setFailed(false);
						setId(target.value);
					}}
				>
					{groups.flatMap(({ items }) => items.map(item => (
						<option key={item.id} value={item.id}>
							{new Date(item.createdAt).toLocaleString(lang.getLanguage() === "uk" ? "uk-UA" : "en-US")} · {formatJournalLabel(item)}
						</option>
					)))}
				</Select>
			)}
			{!resources.length && <p role="status">{failed ? lang.t("Could not load changes")
				: !journal || (id && !entry) ? lang.t("Loading...") : lang.t("No changes to display")}</p>}
		</div>
	);
	return (
		<JournalModal
			generatedPrompt={lang.t(slug === null ? "Application history" : "Change log")}
			journalHeader={header}
			generatedPromptRef={ref}
			isGeneratedPromptCopied={false}
			isRestoringResponse={false}
			markdownComponents={{}}
			onApply={noop}
			onApplyResource={noopAsync}
			onCancel={onClose}
			onCopy={noop}
			onSaveDraftChanges={async () => null}
			onUndo={noop}
			onUndoResource={noopAsync}
			selectedResponseDetails={[]}
			selectedResponseDiffResources={resources}
			selectedResponseEntry={null}
			selectedResponseHasChanges={resources.length > 0}
			getDiffResourceState={resource => getLocalizedDiffResourceState(resource, key => lang.t(key))}
			getHistoryChangeSummary={() => String(resources.length)}
		/>
	);
}

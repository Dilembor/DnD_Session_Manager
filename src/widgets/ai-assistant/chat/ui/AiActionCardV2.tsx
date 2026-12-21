import { Children, useRef, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import { Button, Tooltip, closeAllTooltips } from "../../../../shared/ui/index.js";
import { useAiAssistantRuntime } from "../../ui/AiAssistantRuntime.tsx";
import { lang, makeDomId, splitEntityMentions } from "../../../../shared/lib/index.js";
import {
	formatActionCardStatValue,
	formatActionCardTitle,
} from "../model/aiChatLocalization.ts";
import { renderChatMentionText } from "./renderChatMentionText.tsx";
import type { AiActionCard, AiActionCardStat, AiActionStatItem } from "../model/aiChatTypes.ts";

// Keep the entire row a single navigation target, including mentions and links.
function statText(children: ReactNode) {
	return Children.map(children, child => typeof child !== "string" ? child :
		splitEntityMentions(child).map((part, index) => typeof part === "string"
			? part
			: <span key={index} className="AiActionCardV2__mention">{part.text}</span>));
}

function StatHeading({ children }: { children?: ReactNode }) {
	return <strong className="AiActionCardV2__heading">{statText(children)}</strong>;
}

const statMarkdown: Components = {
	h1: StatHeading, h2: StatHeading, h3: StatHeading,
	h4: StatHeading, h5: StatHeading, h6: StatHeading,
	p: ({ children }) => <span>{statText(children)}</span>,
	strong: ({ children }) => <strong>{statText(children)}</strong>,
	em: ({ children }) => <em>{statText(children)}</em>,
	li: ({ children }) => <span className="AiActionCardV2__listItem">{statText(children)}</span>,
	img: ({ alt }) => <span>{alt}</span>,
};

function StatLabel({ text }: { text: string }) {
	return (
		<Markdown components={statMarkdown} allowedElements={[...Object.keys(statMarkdown), "br", "code"]} unwrapDisallowed>
			{text}
		</Markdown>
	);
}

function ActionStat({ stat, applied }: { stat: AiActionCardStat; applied: boolean }) {
	const runtime = useAiAssistantRuntime();
	const list = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const className = `AiActionCardV2__statPill AiActionCardV2__statPill--${stat.type || "neutral"}`;
	const title = formatActionCardStatValue(stat);
	if (!stat.items?.length) return <span className={className}>{title}</span>;

	const available = stat.op === "changed" || (stat.op === "added" ? applied : !applied);
	const open = (item: AiActionStatItem) => {
		closeAllTooltips();
		if (item.monsterName) {
			runtime.openCreature((!applied && item.previousName) || item.monsterName);
			return;
		}
		if (!item.campaign) return;
		const kind = stat.kind?.replace(/^session_/, "");
		const hash = kind === "session" || kind === "encounter" ? undefined
			: makeDomId(item.fileName ? "session" : "campaign", kind, item.id);
		runtime.openTarget(item.campaign, item.fileName, kind === "encounter" ? item.id : undefined, hash);
	};

	return (
		<Tooltip interactive delay={0} content={
			<div className="AiActionCardV2__statList" ref={list} role="group" aria-label={title}
				onKeyDown={(event) => { if (event.key === "Escape") trigger.current?.focus(); }}>
				{stat.items.map((item, index) => (
					<button key={index} type="button"
						disabled={!available || !(item.monsterName || (item.campaign && (item.id || stat.kind === "session")))}
						onClick={() => open(item)}>
						<StatLabel text={item.label || item.id} />
						{item.owner && stat.kind !== "session" && <small>{statText(item.owner)}</small>}
					</button>
				))}
			</div>
		}>
			<button type="button" ref={trigger} className={className}
				onClick={() => list.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus()}>
				{title}
			</button>
		</Tooltip>
	);
}

interface AiActionCardV2Props {
	card: AiActionCard;
	isBusy?: boolean;
	onApply: (cardId: string) => void;
	onUndo?: (cardId: string) => void;
	onReject?: (cardId: string) => void;
	onOpenDiff: (card: AiActionCard) => void;
}

export default function AiActionCardV2({
	card,
	isBusy = false,
	onApply,
	onUndo,
	onReject,
	onOpenDiff,
}: AiActionCardV2Props) {
	const isAtomic = card.type === "atomic";
	const isApplied = card.status === "applied";
	const isRejected = card.status === "rejected";
	const isUndone = card.status === "undone";
	const canApply = !isApplied && !isRejected;
	const hasDiffPreview = Boolean(
		(card.diffResources && card.diffResources.length > 0) ||
			card.aiResponseId ||
			(card.diffSnippet && (card.diffSnippet.before || card.diffSnippet.after)),
	);

	return (
		<div
			className={`AiActionCardV2 ${
				isAtomic ? "AiActionCardV2--atomic" : "AiActionCardV2--diff"
			} ${isApplied ? "is-applied" : ""} ${isRejected ? "is-rejected" : ""}`}
		>
			<div className="AiActionCardV2__header">
				<div
					className={`AiActionCardV2__iconBadge ${
						!isAtomic ? "AiActionCardV2__iconBadge--diff" : ""
					}`}
				>
					{isAtomic ? (
						<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
							<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
						</svg>
					) : (
						<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
							<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
							<polyline points="14 2 14 8 20 8" />
							<line x1="16" y1="13" x2="8" y2="13" />
							<line x1="16" y1="17" x2="8" y2="17" />
						</svg>
					)}
				</div>

				<div className="AiActionCardV2__titleGroup">
					<span className="AiActionCardV2__title">{formatActionCardTitle(card.title)}</span>
					{card.subtitle && (
						<span className="AiActionCardV2__subtitle">
							{card.subtitle}
							{isUndone ? ` · ${lang.t("Undone")}` : ""}
						</span>
					)}
				</div>

				{canApply && onReject && (
					<button
						type="button"
						className="AiActionCardV2__dismissBtn"
						disabled={isBusy}
						onClick={() => onReject(card.id)}
						title={lang.t("Dismiss suggestion")}
						aria-label={lang.t("Dismiss suggestion")}
					>
						<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
							<line x1="18" y1="6" x2="6" y2="18" />
							<line x1="6" y1="6" x2="18" y2="18" />
						</svg>
					</button>
				)}
			</div>

			{card.stats && card.stats.length > 0 && (
				<div className="AiActionCardV2__stats">
					{card.stats.map((stat, idx) => (
						<ActionStat key={idx} stat={stat} applied={isApplied} />
					))}
				</div>
			)}

			{card.description && (
				<div className="AiActionCardV2__description">
					{renderChatMentionText(card.description)}
				</div>
			)}

			<div className="AiActionCardV2__actions">
				{isApplied ? (
					<div className="AiActionCardV2__appliedRow">
						<div className="AiActionCardV2__appliedStatus">
							<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
								<polyline points="20 6 9 17 4 12" />
							</svg>
							<span>{isAtomic ? lang.t("Applied") : lang.t("Changes saved")}</span>
						</div>
						<div className="AiActionCardV2__appliedBtns">
							{hasDiffPreview && (
								<button
									type="button"
									className="AiActionCardV2__btn AiActionCardV2__btn--ghost"
									disabled={isBusy}
									onClick={() => onOpenDiff(card)}
									title={lang.t("View details / card")}
								>
									{lang.t("Details")}
								</button>
							)}
							{card.aiResponseId && onUndo && (
								<Button
									variant="ghost"
									size={Button.SIZES.SMALL}
									icon="undo"
									disabled={isBusy}
									onClick={() => onUndo(card.id)}
									aria-label={isBusy ? lang.t("Undoing...") : lang.t("Undo these changes")}
									title={lang.t("Undo these changes")}
								/>
							)}
						</div>
					</div>
				) : isRejected ? (
					<div className="AiActionCardV2__rejectedStatus">
						<span>{lang.t("Suggestion dismissed")}</span>
					</div>
				) : (
					<>
						<button
							type="button"
							className="AiActionCardV2__btn AiActionCardV2__btn--primary"
							disabled={isBusy}
							onClick={() => onApply(card.id)}
						>
							<span>
								{isBusy
									? lang.t("Working...")
									: isAtomic
										? lang.t("Run action")
										: lang.t("Apply")}
							</span>
						</button>
						{hasDiffPreview && (
							<button
								type="button"
								className="AiActionCardV2__btn AiActionCardV2__btn--secondary"
								disabled={isBusy}
								onClick={() => onOpenDiff(card)}
							>
								<span>{lang.t("View Diff")}</span>
							</button>
						)}
					</>
				)}
			</div>
		</div>
	);
}

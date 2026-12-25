import {
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";

import {
	formatSourceLabel,
	getSpellMeta,
} from "../../../entities/reference/index.js";
import { classNames, lang } from "../../../shared/lib/index.js";
import { Tooltip } from "../../../shared/ui/index.js";
import {
	buildTooltipTextParts,
	getConditionByName,
	getCreatureByName,
	getDiseaseByName,
	getSenseByName,
	getSkillByName,
	getSpellByName,
	getVariantRuleByName,
	loadRulesLinkPreview,
	resolveConditionInput,
	resolveDiseaseInput,
	resolveRulesLinkNavigation,
	resolveSenseInput,
	resolveSkillInput,
	resolveSpellInput,
	resolveVariantRuleInput,
	type RulesReferencePreview,
	type RulesReferencePreviewLoaders,
	type RulesReferenceResolvers,
} from "../model.js";
import type {
	RulesLinkComponent,
	RulesLinkCompositionSlots,
	RulesLinkProps,
	RulesLinkRollDiceSlot,
} from "./rulesLinkComposition.ts";
import { useRulesReferenceRuntime } from "./RulesReferenceRuntime.tsx";
import "../../../assets/components/RulesLink.css";

const RULES_REFERENCE_RESOLVERS: RulesReferenceResolvers = {
	resolveSpell: resolveSpellInput,
	resolveCondition: resolveConditionInput,
	resolveDisease: resolveDiseaseInput,
	resolveVariantRule: resolveVariantRuleInput,
	resolveSkill: resolveSkillInput,
	resolveSense: resolveSenseInput,
};

const RULES_REFERENCE_LOADERS: RulesReferencePreviewLoaders = {
	getSpell: getSpellByName,
	getCreature: getCreatureByName,
	getCondition: getConditionByName,
	getDisease: getDiseaseByName,
	getVariantRule: getVariantRuleByName,
	getSkill: getSkillByName,
	getSense: getSenseByName,
};

const RULES_REFERENCE_FORMATTERS = {
	formatSource: formatSourceLabel,
	formatSpellMeta: getSpellMeta,
};

interface TooltipRollDiceSlotProps {
	RollDice: RulesLinkRollDiceSlot;
}

interface TooltipEntryRecord extends Record<string, unknown> {
	entry?: unknown;
	type?: string;
	items?: unknown[];
	entries?: unknown[];
	name?: string;
	rows?: unknown[];
	colLabels?: unknown[];
}

function asTooltipEntryRecord(value: unknown): TooltipEntryRecord | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as TooltipEntryRecord)
		: null;
}

function TooltipTextContent({
	value,
	RollDice,
}: { value: unknown } & TooltipRollDiceSlotProps) {
	return buildTooltipTextParts(value).map((part, index) => {
		if (part.kind === "roll") {
			return (
				<RollDice
					key={`roll-${index}`}
					formula={part.formula}
					context={part.context}
				>
					{part.label}
				</RollDice>
			);
		}
		if (part.kind === "reference") {
			return (
				<RulesLink
					key={`ref-${index}`}
					type={part.referenceType}
					name={part.name}
					RollDice={RollDice}
				>
					{part.label}
				</RulesLink>
			);
		}
		return <span key={`text-${index}`}>{part.value}</span>;
	});
}

function TooltipList({
	items,
	RollDice,
}: { items: unknown[] } & TooltipRollDiceSlotProps) {
	return (
		<ul>
			{items.map((item, index) => (
				<li key={index}>
					<TooltipEntries content={item} RollDice={RollDice} />
				</li>
			))}
		</ul>
	);
}

function TooltipSection({
	content,
	RollDice,
}: { content: TooltipEntryRecord } & TooltipRollDiceSlotProps) {
	return (
		<div>
			{content.name && <strong>{content.name}. </strong>}
			<TooltipEntries content={content.entries} RollDice={RollDice} />
		</div>
	);
}

function TooltipTable({
	content,
	RollDice,
}: { content: TooltipEntryRecord } & TooltipRollDiceSlotProps) {
	const rows = Array.isArray(content.rows) ? content.rows : [];
	return (
		<table>
			{Array.isArray(content.colLabels) && (
				<thead>
					<tr>
						{content.colLabels.map((label, index) => (
							<th key={index}>
								<TooltipEntries content={label} RollDice={RollDice} />
							</th>
						))}
					</tr>
				</thead>
			)}
			<tbody>
				{rows.map((row, rowIndex) => (
					<tr key={rowIndex}>
						{(Array.isArray(row) ? row : [row]).map((cell, cellIndex) => (
							<td key={cellIndex}>
								<TooltipEntries content={cell} RollDice={RollDice} />
							</td>
						))}
					</tr>
				))}
			</tbody>
		</table>
	);
}

function TooltipObject({
	content,
	RollDice,
}: { content: TooltipEntryRecord } & TooltipRollDiceSlotProps) {
	if (content.entry !== undefined) {
		return <TooltipEntries content={content.entry} RollDice={RollDice} />;
	}
	if (content.type === "list" && Array.isArray(content.items)) {
		return <TooltipList items={content.items} RollDice={RollDice} />;
	}
	if (
		(content.type === "entries" || content.type === "section") &&
		Array.isArray(content.entries)
	) {
		return <TooltipSection content={content} RollDice={RollDice} />;
	}
	if (content.type === "table" && Array.isArray(content.rows)) {
		return <TooltipTable content={content} RollDice={RollDice} />;
	}
	return (
		<TooltipTextContent
			value={JSON.stringify(content)}
			RollDice={RollDice}
		/>
	);
}

function TooltipEntries({
	content,
	RollDice,
}: { content: unknown } & TooltipRollDiceSlotProps): ReactNode {
	if (content === undefined || content === null) return null;
	if (typeof content === "string" || typeof content === "number") {
		return <TooltipTextContent value={content} RollDice={RollDice} />;
	}
	if (Array.isArray(content)) {
		return <div className="Tooltip__entries">{content.map((item, index) => (
			<div key={index}>
				<TooltipEntries content={item} RollDice={RollDice} />
			</div>
		))}</div>;
	}
	const record = asTooltipEntryRecord(content);
	return record ? (
		<TooltipObject content={record} RollDice={RollDice} />
	) : null;
}

function CreaturePreview({ preview }: { preview: Extract<RulesReferencePreview, { kind: "creature" }> }) {
	return (
		<div className="Tooltip__creature_card">
			<img
				className="Tooltip__creature_token"
				src={preview.imageSrc}
				alt=""
				loading="lazy"
				draggable={false}
				onError={(event) => {
					event.currentTarget.hidden = true;
				}}
			/>
			<div className="Tooltip__creature_body">
				<div className="Tooltip__title">{preview.title}</div>
				{preview.meta && <div className="Tooltip__meta">{preview.meta}</div>}
				<div className="Tooltip__creature_stats">
					{preview.ac !== "" && (
						<span>
							<strong>AC</strong> {preview.ac}
						</span>
					)}
					{preview.hp !== "" && (
						<span>
							<strong>HP</strong> {preview.hp}
						</span>
					)}
				</div>
			</div>
		</div>
	);
}

function RulesLinkPreview({
	preview,
	RollDice,
}: { preview: RulesReferencePreview } & TooltipRollDiceSlotProps) {
	if (preview.kind === "creature") return <CreaturePreview preview={preview} />;
	return (
		<div className={preview.kind === "spell" ? "Tooltip__spell_card" : undefined}>
			<div className="Tooltip__title">{preview.title}</div>
			{preview.meta && <div className="Tooltip__meta">{preview.meta}</div>}
			<div className="Tooltip__text">
				<TooltipEntries content={preview.entries} RollDice={RollDice} />
			</div>
		</div>
	);
}

function getErrorMessage(error: unknown): string {
	return error instanceof Error && error.message
		? error.message
		: lang.t("Unknown error");
}

type RulesLinkInternalProps = RulesLinkProps & RulesLinkCompositionSlots;

function RulesLink({
	children,
	name,
	type = "spell",
	previewOnly = false,
	RollDice,
}: RulesLinkInternalProps) {
	const { navigate, reportError } = useRulesReferenceRuntime();
	const [tooltipPreview, setTooltipPreview] =
		useState<RulesReferencePreview | null>(null);
	const [isLoading, setIsLoading] = useState(false);
	const referenceName = name || String(children || "").trim();
	const referenceKey = `${type}:${referenceName}`;
	const activeTooltipLoadRef = useRef(0);

	useEffect(() => {
		activeTooltipLoadRef.current += 1;
		setTooltipPreview(null);
		setIsLoading(false);
	}, [referenceKey]);

	const showLoadError = (error: unknown) => {
		console.error("Failed to load rule reference", error);
		reportError({
			title: lang.t("Error"),
			message: getErrorMessage(error),
		});
	};

	const handleClick = async () => {
		try {
			const target = await resolveRulesLinkNavigation(
				type,
				referenceName,
				RULES_REFERENCE_RESOLVERS,
			);
			if (target) navigate(target.tab, target.name);
		} catch (error) {
			showLoadError(error);
		}
	};

	const handleMouseEnter = async () => {
		if (tooltipPreview || isLoading) return;
		const loadId = activeTooltipLoadRef.current + 1;
		activeTooltipLoadRef.current = loadId;
		setIsLoading(true);
		try {
			const preview = await loadRulesLinkPreview(
				type,
				referenceName,
				RULES_REFERENCE_LOADERS,
				RULES_REFERENCE_FORMATTERS,
			);
			if (activeTooltipLoadRef.current === loadId) {
				setTooltipPreview(preview);
			}
		} catch (error) {
			console.error("Failed to load tooltip content", error);
			if (activeTooltipLoadRef.current === loadId) {
				setTooltipPreview(null);
			}
		} finally {
			if (activeTooltipLoadRef.current === loadId) setIsLoading(false);
		}
	};

	const resolvedContent = tooltipPreview ? (
		<RulesLinkPreview preview={tooltipPreview} RollDice={RollDice} />
	) : isLoading ? (
		<div className="Tooltip__text">{lang.t("Loading...")}</div>
	) : null;

	return (
		<Tooltip content={resolvedContent} interactive>
			<span
				className={previewOnly ? undefined : classNames("RulesLink", type && `RulesLink__${type}`)}
				tabIndex={0}
				role={previewOnly ? undefined : "button"}
				draggable={!previewOnly}
				onDragStart={previewOnly ? undefined : (event) => {
					event.stopPropagation();
					event.dataTransfer.setData(
						"application/x-prm-rules-link",
						JSON.stringify({ type, name: referenceName }),
					);
					event.dataTransfer.setData("text/plain", referenceName);
					event.dataTransfer.effectAllowed = "copy";
				}}
				onKeyDown={previewOnly ? undefined : (event) => {
					if (event.key !== "Enter" && event.key !== " ") return;
					event.preventDefault();
					event.stopPropagation();
					void handleClick();
				}}
				onClick={previewOnly ? undefined : handleClick}
				onMouseEnter={handleMouseEnter}
				onFocus={handleMouseEnter}
			>
				{children}
			</span>
		</Tooltip>
	);
}

export function createRulesLinkComponent({
	RollDice,
}: RulesLinkCompositionSlots): RulesLinkComponent {
	function ConfiguredRulesLink(props: RulesLinkProps) {
		return <RulesLink {...props} RollDice={RollDice} />;
	}

	return ConfiguredRulesLink;
}

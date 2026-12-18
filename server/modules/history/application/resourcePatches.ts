import crypto from "node:crypto";

const ARRAY_IDENTITY_KEYS = ["instanceId", "id", "slug"] as const;

export interface SelectorSegment {
	by: string;
	value: unknown;
}

export type PatchPathSegment = string | number | SelectorSegment;

export interface SnapshotState {
	exists: boolean;
	value?: unknown;
	index?: number;
}

export interface ValuePatch {
	kind: "value";
	path: PatchPathSegment[];
	before: SnapshotState;
	after: SnapshotState;
}

export interface ArrayOrderPatch {
	kind: "array-order";
	path: PatchPathSegment[];
	identityKey: string;
	before: unknown[];
	after: unknown[];
}

export interface ArraySpliceSide {
	index: number;
	length: number;
	items: unknown[];
}

export interface ArraySplicePatch {
	kind: "array-splice";
	path: PatchPathSegment[];
	before: ArraySpliceSide;
	after: ArraySpliceSide;
}

export type JsonPatch = ValuePatch | ArrayOrderPatch | ArraySplicePatch;
export type PatchSide = "before" | "after";

export interface ResourceLocation {
	resource:
		| "campaign-meta"
		| "session"
		| "entity"
		| "ai-history"
		| "app-settings"
		| "custom-monster";
	campaignSlug?: string;
	fileName?: string;
	entityType?: string;
	entitySlug?: string;
	monsterId?: string;
}

export interface ResourceChange {
	kind: "json-resource";
	resource: string;
	campaignId: unknown;
	stableId: unknown;
	beforeLocation: ResourceLocation | null;
	afterLocation: ResourceLocation | null;
	beforeHash: string;
	afterHash: string;
	patches: JsonPatch[];
}

interface ArrayIdentityRecord {
	index: number;
	item: Record<string, unknown>;
	value: unknown;
}

interface ArrayIdentityResult {
	key: string;
	beforeIndex: Map<string, ArrayIdentityRecord>;
	afterIndex: Map<string, ArrayIdentityRecord>;
}

interface ResourceRecordInput {
	location: ResourceLocation;
	value: unknown;
}

interface BundleLike {
	meta?: Record<string, unknown>;
	sessions?: Array<{ fileName?: unknown; content?: unknown }>;
	entities?: Record<string, unknown>;
	aiResponses?: unknown;
}

function clone<T>(value: T): T {
	return (
		value === undefined ? undefined : JSON.parse(JSON.stringify(value))
	) as T;
}

function valuesEqual(left: unknown, right: unknown): boolean {
	return JSON.stringify(left) === JSON.stringify(right);
}

function isPresentationKey(key: string): boolean {
	return key === "collapsed" || /^is.*Collapsed$/.test(key);
}

export function canonicalHistoryValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonicalHistoryValue);
	if (!value || typeof value !== "object") return value;
	const record = value as Record<string, unknown>;
	return Object.fromEntries(
		Object.keys(record)
			.filter((key) => !isPresentationKey(key))
			.sort()
			.map((key) => [key, canonicalHistoryValue(record[key])]),
	);
}

export function historyValueHash(value: unknown, exists = true): string {
	const serialized = exists
		? JSON.stringify(canonicalHistoryValue(value))
		: "<missing>";
	return crypto.createHash("sha256").update(serialized).digest("hex");
}

function snapshotState(
	exists: boolean,
	value: unknown,
	index?: number,
): SnapshotState {
	if (!exists) return { exists: false };
	const state: SnapshotState = { exists: true, value: clone(value) };
	if (Number.isSafeInteger(index)) state.index = index;
	return state;
}

function identityToken(value: unknown): string {
	return String(value);
}

function uniqueArrayIdentity(
	items: unknown[],
	key: string,
): Map<string, ArrayIdentityRecord> | null {
	const result = new Map<string, ArrayIdentityRecord>();
	for (const [index, item] of items.entries()) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return null;
		const record = item as Record<string, unknown>;
		if (record[key] === null || record[key] === undefined) return null;
		const token = identityToken(record[key]);
		if (result.has(token)) return null;
		result.set(token, { index, item: record, value: record[key] });
	}
	return result;
}

function findArrayIdentity(
	before: unknown[],
	after: unknown[],
): ArrayIdentityResult | null {
	if (before.length === 0 && after.length === 0) return null;
	for (const key of ARRAY_IDENTITY_KEYS) {
		const beforeIndex = uniqueArrayIdentity(before, key);
		const afterIndex = uniqueArrayIdentity(after, key);
		if (beforeIndex && afterIndex) return { key, beforeIndex, afterIndex };
	}
	return null;
}

function selector(key: string, value: unknown): SelectorSegment {
	return { by: key, value: clone(value) };
}

function createValuePatch(
	path: PatchPathSegment[],
	beforeExists: boolean,
	before: unknown,
	afterExists: boolean,
	after: unknown,
	indexes: { before?: number; after?: number } = {},
): ValuePatch {
	return {
		kind: "value",
		path: clone(path),
		before: snapshotState(beforeExists, before, indexes.before),
		after: snapshotState(afterExists, after, indexes.after),
	};
}

function diffKeyedArray(
	before: unknown[],
	after: unknown[],
	path: PatchPathSegment[],
	identity: ArrayIdentityResult,
): JsonPatch[] {
	const patches: JsonPatch[] = [];
	const { key, beforeIndex, afterIndex } = identity;
	for (const [token, record] of beforeIndex) {
		const next = afterIndex.get(token);
		const itemPath = [...path, selector(key, record.value)];
		if (!next) {
			patches.push(
				createValuePatch(itemPath, true, record.item, false, undefined, {
					before: record.index,
				}),
			);
			continue;
		}
		patches.push(...diffJson(record.item, next.item, itemPath));
	}
	for (const [token, record] of afterIndex) {
		if (beforeIndex.has(token)) continue;
		patches.push(
			createValuePatch(
				[...path, selector(key, record.value)],
				false,
				undefined,
				true,
				record.item,
				{ after: record.index },
			),
		);
	}
	const beforeOrder = before.map((item) =>
		clone((item as Record<string, unknown>)[key]),
	);
	const afterOrder = after.map((item) =>
		clone((item as Record<string, unknown>)[key]),
	);
	if (!valuesEqual(beforeOrder, afterOrder)) {
		patches.push({
			kind: "array-order",
			path: clone(path),
			identityKey: key,
			before: beforeOrder,
			after: afterOrder,
		});
	}
	return patches;
}

function findCommonArrayRange(before: unknown[], after: unknown[]) {
	let start = 0;
	while (
		start < before.length &&
		start < after.length &&
		valuesEqual(
			canonicalHistoryValue(before[start]),
			canonicalHistoryValue(after[start]),
		)
	) {
		start += 1;
	}
	let beforeEnd = before.length;
	let afterEnd = after.length;
	while (
		beforeEnd > start &&
		afterEnd > start &&
		valuesEqual(
			canonicalHistoryValue(before[beforeEnd - 1]),
			canonicalHistoryValue(after[afterEnd - 1]),
		)
	) {
		beforeEnd -= 1;
		afterEnd -= 1;
	}
	return { start, beforeEnd, afterEnd };
}

function diffUnkeyedArray(
	before: unknown[],
	after: unknown[],
	path: PatchPathSegment[],
): JsonPatch[] {
	if (before.length === after.length) {
		return before.flatMap((item, index) =>
			diffJson(item, after[index], [...path, index]),
		);
	}
	const { start, beforeEnd, afterEnd } = findCommonArrayRange(before, after);
	return [
		{
			kind: "array-splice",
			path: clone(path),
			before: {
				index: start,
				length: before.length,
				items: clone(before.slice(start, beforeEnd)),
			},
			after: {
				index: start,
				length: after.length,
				items: clone(after.slice(start, afterEnd)),
			},
		},
	];
}

function diffJson(
	before: unknown,
	after: unknown,
	path: PatchPathSegment[] = [],
): JsonPatch[] {
	if (
		valuesEqual(
			canonicalHistoryValue(before),
			canonicalHistoryValue(after),
		)
	) {
		return [];
	}
	if (Array.isArray(before) && Array.isArray(after)) {
		const identity = findArrayIdentity(before, after);
		return identity
			? diffKeyedArray(before, after, path, identity)
			: diffUnkeyedArray(before, after, path);
	}
	const beforeObject = Boolean(
		before && typeof before === "object" && !Array.isArray(before),
	);
	const afterObject = Boolean(
		after && typeof after === "object" && !Array.isArray(after),
	);
	if (beforeObject && afterObject) {
		const beforeRecord = before as Record<string, unknown>;
		const afterRecord = after as Record<string, unknown>;
		const keys = [...Object.keys(beforeRecord)];
		for (const key of Object.keys(afterRecord)) {
			if (!Object.prototype.hasOwnProperty.call(beforeRecord, key)) {
				keys.push(key);
			}
		}
		return keys.flatMap((key) => {
			if (isPresentationKey(key)) return [];
			const beforeExists = Object.prototype.hasOwnProperty.call(
				beforeRecord,
				key,
			);
			const afterExists = Object.prototype.hasOwnProperty.call(
				afterRecord,
				key,
			);
			if (!beforeExists || !afterExists) {
				return [
					createValuePatch(
						[...path, key],
						beforeExists,
						beforeRecord[key],
						afterExists,
						afterRecord[key],
					),
				];
			}
			return diffJson(beforeRecord[key], afterRecord[key], [...path, key]);
		});
	}
	return [createValuePatch(path, true, before, true, after)];
}

export function createJsonPatches(
	before: unknown,
	after: unknown,
	beforeExists = true,
	afterExists = true,
): JsonPatch[] {
	if (!beforeExists || !afterExists) {
		if (beforeExists === afterExists) return [];
		return [createValuePatch([], beforeExists, before, afterExists, after)];
	}
	return diffJson(before, after);
}

function isSelector(segment: unknown): segment is SelectorSegment {
	return Boolean(
		segment &&
			typeof segment === "object" &&
			!Array.isArray(segment) &&
			typeof (segment as SelectorSegment).by === "string",
	);
}

function selectorIndex(array: unknown, segment: SelectorSegment): number {
	if (!Array.isArray(array)) return -1;
	return array.findIndex((item) => {
		if (!item || typeof item !== "object") return false;
		const keyValue = (item as Record<string, unknown>)[segment.by];
		return (
			keyValue !== null &&
			keyValue !== undefined &&
			identityToken(keyValue) === identityToken(segment.value)
		);
	});
}

interface LocateResult {
	exists: boolean;
	value?: unknown;
	root?: boolean;
	missingParent?: boolean;
	parent?: unknown;
	segment?: PatchPathSegment;
	index?: number;
	selector?: boolean;
}

function locate(root: unknown, path: PatchPathSegment[]): LocateResult {
	if (path.length === 0) {
		return { exists: root !== undefined, value: root, root: true };
	}
	let current: unknown = root;
	for (let index = 0; index < path.length - 1; index += 1) {
		const segment = path[index];
		if (isSelector(segment)) {
			const itemIndex = selectorIndex(current, segment);
			if (itemIndex < 0) return { exists: false, missingParent: true };
			current = (current as unknown[])[itemIndex];
			continue;
		}
		if (
			current === null ||
			current === undefined ||
			!Object.prototype.hasOwnProperty.call(
				Object(current),
				segment as PropertyKey,
			)
		) {
			return { exists: false, missingParent: true };
		}
		current = (current as Record<string | number, unknown>)[segment];
	}
	const segment = path[path.length - 1];
	if (isSelector(segment)) {
		const index = selectorIndex(current, segment);
		return {
			exists: index >= 0,
			value: index >= 0 ? (current as unknown[])[index] : undefined,
			parent: current,
			segment,
			index,
			selector: true,
		};
	}
	const exists = Boolean(
		current !== null &&
			current !== undefined &&
			Object.prototype.hasOwnProperty.call(
				Object(current),
				segment as PropertyKey,
			),
	);
	return {
		exists,
		value: exists
			? (current as Record<string | number, unknown>)[segment]
			: undefined,
		parent: current,
		segment,
		index:
			Array.isArray(current) && typeof segment === "number" && Number.isInteger(segment)
				? segment
				: undefined,
	};
}

function stateMatches(location: LocateResult, state: SnapshotState): boolean {
	if (Boolean(location.exists) !== Boolean(state.exists)) return false;
	if (!state.exists) return true;
	return valuesEqual(
		canonicalHistoryValue(location.value),
		canonicalHistoryValue(state.value),
	);
}

function arrayIdentityOrder(
	array: unknown,
	identityKey: string,
): unknown[] | null {
	if (!Array.isArray(array)) return null;
	const indexed = uniqueArrayIdentity(array, identityKey);
	if (!indexed) return null;
	return array.map((item) =>
		clone((item as Record<string, unknown>)[identityKey]),
	);
}

export function validateJsonPatches(
	value: unknown,
	patches: JsonPatch[],
	side: PatchSide,
): boolean {
	for (const patch of patches) {
		if (patch.kind === "value") {
			if (!stateMatches(locate(value, patch.path), patch[side])) return false;
			continue;
		}
		const location = locate(value, patch.path);
		if (!location.exists) return false;
		if (patch.kind === "array-order") {
			if (
				!valuesEqual(
					arrayIdentityOrder(location.value, patch.identityKey),
					patch[side],
				)
			) {
				return false;
			}
			continue;
		}
		if (patch.kind === "array-splice") {
			const expected = patch[side];
			if (
				!Array.isArray(location.value) ||
				location.value.length !== expected.length
			) {
				return false;
			}
			if (
				!valuesEqual(
					canonicalHistoryValue(
						location.value.slice(
							expected.index,
							expected.index + expected.items.length,
						),
					),
					canonicalHistoryValue(expected.items),
				)
			) {
				return false;
			}
			continue;
		}
		return false;
	}
	return true;
}

function setValueAtPath(
	root: unknown,
	path: PatchPathSegment[],
	target: SnapshotState,
): unknown {
	if (path.length === 0) return target.exists ? clone(target.value) : undefined;
	const location = locate(root, path);
	if (location.missingParent || !location.parent) {
		throw new Error("History patch target is missing.");
	}
	if (location.selector) {
		if (!Array.isArray(location.parent)) {
			throw new Error("History array patch target is invalid.");
		}
		if (!target.exists) {
			if (location.exists && location.index !== undefined) {
				location.parent.splice(location.index, 1);
			}
			return root;
		}
		if (location.exists && location.index !== undefined) {
			location.parent[location.index] = clone(target.value);
			return root;
		}
		const index =
			target.index !== undefined && Number.isSafeInteger(target.index)
				? Math.max(0, Math.min(target.index, location.parent.length))
				: location.parent.length;
		location.parent.splice(index, 0, clone(target.value));
		return root;
	}
	if (
		Array.isArray(location.parent) &&
		typeof location.segment === "number" &&
		Number.isInteger(location.segment)
	) {
		if (!target.exists) {
			if (location.exists) location.parent.splice(location.segment, 1);
		} else if (location.exists) {
			location.parent[location.segment] = clone(target.value);
		} else {
			location.parent.splice(location.segment, 0, clone(target.value));
		}
		return root;
	}
	const parentRecord = location.parent as Record<string | number, unknown>;
	const segKey = location.segment as string | number;
	if (target.exists) parentRecord[segKey] = clone(target.value);
	else delete parentRecord[segKey];
	return root;
}

function applyArrayOrder(
	root: unknown,
	patch: ArrayOrderPatch,
	side: PatchSide,
): unknown {
	const location = locate(root, patch.path);
	if (!location.exists || !Array.isArray(location.value)) {
		throw new Error("History array order target is missing.");
	}
	const index = uniqueArrayIdentity(location.value, patch.identityKey);
	const order = patch[side];
	if (!index || index.size !== order.length) {
		throw new Error(
			"History array order target conflicts with the transaction.",
		);
	}
	const reordered = order.map((value) => {
		const record = index.get(identityToken(value));
		if (!record) {
			throw new Error("History array item is missing.");
		}
		return record.item;
	});
	location.value.splice(0, location.value.length, ...reordered);
	return root;
}

function applyArraySplice(
	root: unknown,
	patch: ArraySplicePatch,
	side: PatchSide,
): unknown {
	const location = locate(root, patch.path);
	if (!location.exists || !Array.isArray(location.value)) {
		throw new Error("History array splice target is missing.");
	}
	const expectedSide: PatchSide = side === "before" ? "after" : "before";
	const expected = patch[expectedSide];
	const target = patch[side];
	location.value.splice(
		expected.index,
		expected.items.length,
		...clone(target.items),
	);
	return root;
}

export function applyJsonPatches(
	value: unknown,
	patches: JsonPatch[],
	side: PatchSide,
): unknown {
	let result = clone(value);
	for (const patch of patches) {
		if (patch.kind === "value") {
			result = setValueAtPath(result, patch.path, patch[side]);
		}
	}
	for (const patch of patches) {
		if (patch.kind === "array-splice") {
			result = applyArraySplice(result, patch, side);
		}
	}
	for (const patch of patches) {
		if (patch.kind === "array-order") {
			result = applyArrayOrder(result, patch, side);
		}
	}
	return result;
}

export function locationKey(location: ResourceLocation | null | undefined): string {
	if (!location) return "<missing>";
	if (location.resource === "campaign-meta") {
		return `meta:${location.campaignSlug}`;
	}
	if (location.resource === "session") {
		return `session:${location.campaignSlug}:${location.fileName}`;
	}
	if (location.resource === "entity") {
		return `entity:${location.campaignSlug}:${location.entityType}:${location.entitySlug}`;
	}
	if (location.resource === "app-settings") {
		return "app-settings";
	}
	if (location.resource === "custom-monster") {
		return `custom-monster:${location.monsterId}`;
	}
	return `ai:${location.campaignSlug}`;
}

function contentId(record: ResourceRecordInput | null | undefined): unknown {
	const value = record?.value;
	if (!value || typeof value !== "object") return undefined;
	return (value as Record<string, unknown>).id;
}

function stableToken(
	record: ResourceRecordInput | null | undefined,
): string | null {
	const id = contentId(record);
	return id === null || id === undefined ? null : String(id);
}

function uniqueStableIndex(
	records: ResourceRecordInput[],
): Map<string, ResourceRecordInput> {
	const counts = new Map<string, number>();
	for (const record of records) {
		const token = stableToken(record);
		if (token !== null) counts.set(token, (counts.get(token) || 0) + 1);
	}
	const result = new Map<string, ResourceRecordInput>();
	for (const record of records) {
		const token = stableToken(record);
		if (token !== null && counts.get(token) === 1) result.set(token, record);
	}
	return result;
}

function pairResourceRecords(
	beforeRecords: ResourceRecordInput[],
	afterRecords: ResourceRecordInput[],
): Array<{
	before: ResourceRecordInput | null;
	after: ResourceRecordInput | null;
}> {
	const pairs: Array<{
		before: ResourceRecordInput | null;
		after: ResourceRecordInput | null;
	}> = [];
	const matchedBefore = new Set<ResourceRecordInput>();
	const matchedAfter = new Set<ResourceRecordInput>();
	const beforeIds = uniqueStableIndex(beforeRecords);
	const afterIds = uniqueStableIndex(afterRecords);
	for (const [token, before] of beforeIds) {
		const after = afterIds.get(token);
		if (!after) continue;
		pairs.push({ before, after });
		matchedBefore.add(before);
		matchedAfter.add(after);
	}
	const remainingAfterByLocation = new Map<string, ResourceRecordInput>();
	for (const record of afterRecords) {
		if (!matchedAfter.has(record)) {
			remainingAfterByLocation.set(locationKey(record.location), record);
		}
	}
	for (const before of beforeRecords) {
		if (matchedBefore.has(before)) continue;
		const after = remainingAfterByLocation.get(locationKey(before.location));
		if (!after || matchedAfter.has(after)) continue;
		pairs.push({ before, after });
		matchedBefore.add(before);
		matchedAfter.add(after);
	}
	for (const before of beforeRecords) {
		if (!matchedBefore.has(before)) pairs.push({ before, after: null });
	}
	for (const after of afterRecords) {
		if (!matchedAfter.has(after)) pairs.push({ before: null, after });
	}
	return pairs;
}

function sessionRecords(
	bundle: BundleLike | null | undefined,
	campaignSlug: string,
): ResourceRecordInput[] {
	return (Array.isArray(bundle?.sessions) ? bundle.sessions : []).map(
		(session) => ({
			location: {
				resource: "session",
				campaignSlug,
				fileName: String(session?.fileName || ""),
			},
			value: session?.content,
		}),
	);
}

function entityRecords(
	bundle: BundleLike | null | undefined,
	campaignSlug: string,
): ResourceRecordInput[] {
	const result: ResourceRecordInput[] = [];
	for (const entityType of ["characters", "npc", "locations"]) {
		const entries = bundle?.entities?.[entityType];
		for (const entity of Array.isArray(entries) ? entries : []) {
			const record = entity as Record<string, unknown> | null | undefined;
			result.push({
				location: {
					resource: "entity",
					campaignSlug,
					entityType,
					entitySlug: String(record?.slug || ""),
				},
				value: entity,
			});
		}
	}
	return result;
}

export function createResourceChange(
	resource: string,
	before: ResourceRecordInput | null,
	after: ResourceRecordInput | null,
	campaignId: unknown,
): ResourceChange | null {
	const beforeExists = Boolean(before);
	const afterExists = Boolean(after);
	const beforeValue = before?.value;
	const afterValue = after?.value;
	const patches = createJsonPatches(
		beforeValue,
		afterValue,
		beforeExists,
		afterExists,
	);
	const moved = locationKey(before?.location) !== locationKey(after?.location);
	if (patches.length === 0 && !moved) return null;
	const stableId =
		contentId(before) ??
		contentId(after) ??
		locationKey(before?.location || after?.location);
	return {
		kind: "json-resource",
		resource,
		campaignId: campaignId === undefined ? null : clone(campaignId),
		stableId: clone(stableId),
		beforeLocation: clone(before?.location || null),
		afterLocation: clone(after?.location || null),
		beforeHash: historyValueHash(beforeValue, beforeExists),
		afterHash: historyValueHash(afterValue, afterExists),
		patches,
	};
}

function appendPairedChanges(
	target: ResourceChange[],
	resource: string,
	beforeRecords: ResourceRecordInput[],
	afterRecords: ResourceRecordInput[],
	campaignId: unknown,
): void {
	for (const pair of pairResourceRecords(beforeRecords, afterRecords)) {
		const change = createResourceChange(
			resource,
			pair.before,
			pair.after,
			campaignId,
		);
		if (change) target.push(change);
	}
}

export function buildCampaignResourceChanges(
	beforeBundle: BundleLike | null | undefined,
	afterBundle: BundleLike | null | undefined,
	beforeSlug: string,
	afterSlug = beforeSlug,
	options: { includeAiResponses?: boolean } = {},
): ResourceChange[] {
	const changes: ResourceChange[] = [];
	const campaignId = beforeBundle?.meta?.id ?? afterBundle?.meta?.id ?? null;
	if (beforeBundle?.meta || afterBundle?.meta) {
		const metaChange = createResourceChange(
			"campaign-meta",
			beforeBundle?.meta
				? {
						location: { resource: "campaign-meta", campaignSlug: beforeSlug },
						value: beforeBundle.meta,
					}
				: null,
			afterBundle?.meta
				? {
						location: { resource: "campaign-meta", campaignSlug: afterSlug },
						value: afterBundle.meta,
					}
				: null,
			campaignId,
		);
		if (metaChange) changes.push(metaChange);
	}
	appendPairedChanges(
		changes,
		"session",
		sessionRecords(beforeBundle, beforeSlug),
		sessionRecords(afterBundle, afterSlug),
		campaignId,
	);
	appendPairedChanges(
		changes,
		"entity",
		entityRecords(beforeBundle, beforeSlug),
		entityRecords(afterBundle, afterSlug),
		campaignId,
	);
	if (options.includeAiResponses) {
		const beforeExists = Boolean(
			beforeBundle &&
				Object.prototype.hasOwnProperty.call(beforeBundle, "aiResponses"),
		);
		const afterExists = Boolean(
			afterBundle &&
				Object.prototype.hasOwnProperty.call(afterBundle, "aiResponses"),
		);
		const aiChange = createResourceChange(
			"ai-history",
			beforeExists
				? {
						location: { resource: "ai-history", campaignSlug: beforeSlug },
						value: beforeBundle?.aiResponses,
					}
				: null,
			afterExists
				? {
						location: { resource: "ai-history", campaignSlug: afterSlug },
						value: afterBundle?.aiResponses,
					}
				: null,
			campaignId,
		);
		if (aiChange) changes.push(aiChange);
	}
	return changes;
}

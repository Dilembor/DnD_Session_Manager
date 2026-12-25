import { MissingBestiaryCreature } from "../domain/missingBestiaryCreature.ts";
import type { SqliteStorage } from "../../../storage.ts";

interface HttpError extends Error {
	status?: number;
	details?: unknown;
}

type AnyRecord = Record<string, unknown>;

const DESTRUCTIVE_OPS = new Set(["delete", "deletenote"]);
const MAX_PREVIEW_CHARS = 6000;
const SESSION_REQUIRED_ENTITIES = new Set([
	"session",
	"scene",
	"scenes",
	"encounter",
	"encounters",
	"encounter-creature",
	"encounter-board",
	"encounter-phase",
	"encounter-tile",
	"encounter-tracker",
	"encounter-combat-state",
]);

function isObject(value: unknown): value is AnyRecord {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function asText(value: unknown): string {
	return String(value ?? "").trim();
}

function hasOwn(value: unknown, key: string): boolean {
	return Boolean(
		value &&
			typeof value === "object" &&
			Object.prototype.hasOwnProperty.call(value, key),
	);
}

function isUkrainianLanguage(language: unknown): boolean {
	return String(language ?? "uk")
		.trim()
		.toLowerCase()
		.startsWith("uk");
}

function isSessionCreateOperation(op: unknown): boolean {
	if (!isObject(op)) return false;
	const opName = asText(op.op).toLowerCase();
	const entity = asText(op.entity).toLowerCase();
	return opName === "create" && (entity === "session" || entity === "sessions");
}

function hasCreateSessionOperation(operations: unknown[] = []): boolean {
	return (Array.isArray(operations) ? operations : []).some(
		isSessionCreateOperation,
	);
}

function collectReferencedClientIds(operations: unknown[] = []): string[] {
	const refs: string[] = [];
	for (const op of Array.isArray(operations) ? operations : []) {
		if (!isObject(op)) continue;
		const opData = isObject(op.data) ? op.data : undefined;
		const opPatch = isObject(op.patch) ? op.patch : undefined;
		const targetClientId = asText(op.targetClientId);
		const ownerClientId = asText(op.ownerClientId);
		const sessionClientId = asText(op.sessionClientId);
		const dataSessionClientId = asText(opData?.sessionClientId);
		const dataEncounterClientId = asText(opData?.encounterClientId);
		const patchEncounterClientId = asText(opPatch?.encounterClientId);
		const opEncounterClientId = asText(op.encounterClientId);
		const entityClientId = asText(op.entityClientId);
		const patchEntityClientId = asText(opPatch?.entityClientId);
		if (targetClientId) refs.push(targetClientId);
		if (ownerClientId) refs.push(ownerClientId);
		if (sessionClientId) refs.push(sessionClientId);
		if (dataSessionClientId) refs.push(dataSessionClientId);
		if (dataEncounterClientId) refs.push(dataEncounterClientId);
		if (patchEncounterClientId) refs.push(patchEncounterClientId);
		if (opEncounterClientId) refs.push(opEncounterClientId);
		if (entityClientId) refs.push(entityClientId);
		if (patchEntityClientId) refs.push(patchEntityClientId);
		if (opData && isObject(opData.board) && Array.isArray(opData.board.tiles)) {
			for (const tile of opData.board.tiles) {
				if (isObject(tile)) {
					const ref = asText(tile.entityClientId);
					if (ref) refs.push(ref);
				}
			}
		}
	}
	return refs;
}

function operationsRequireSession(operations: unknown[] = []): boolean {
	if (!Array.isArray(operations)) return false;
	return operations.some((op) => {
		if (!isObject(op)) return false;
		const entity = asText(op.entity).toLowerCase();
		const scope = asText(op.scope).toLowerCase();
		const opName = asText(op.op).toLowerCase();
		if (SESSION_REQUIRED_ENTITIES.has(entity)) return true;
		if (scope === "session") return true;
		if (
			opName === "movescope" &&
			(asText(op.from).toLowerCase() === "session" ||
				asText(op.to).toLowerCase() === "session")
		) {
			return true;
		}
		return false;
	});
}

function mergeDependentRawActions(rawActions: unknown[] = []): AnyRecord[] {
	const valid = (Array.isArray(rawActions) ? rawActions : []).filter(
		(raw): raw is AnyRecord & { operations: AnyRecord[] } =>
			isObject(raw) &&
			Array.isArray(raw.operations) &&
			raw.operations.length > 0,
	);
	if (valid.length <= 1) return valid;

	const definedIn = new Map<string, number>();
	valid.forEach((raw, idx) => {
		for (const op of raw.operations) {
			const cid = asText(op?.clientId);
			if (cid && !definedIn.has(cid)) {
				definedIn.set(cid, idx);
			}
		}
	});

	const parent = valid.map((_, idx) => idx);
	const find = (x: number): number => {
		let cur = x;
		while (parent[cur] !== cur) {
			parent[cur] = parent[parent[cur]];
			cur = parent[cur];
		}
		return cur;
	};
	const union = (a: number, b: number) => {
		const ra = find(a);
		const rb = find(b);
		if (ra !== rb) {
			const minRoot = Math.min(ra, rb);
			const maxRoot = Math.max(ra, rb);
			parent[maxRoot] = minRoot;
		}
	};

	valid.forEach((raw, idx) => {
		for (const ref of collectReferencedClientIds(raw.operations)) {
			const owner = definedIn.get(ref);
			if (owner !== undefined) {
				union(idx, owner);
			}
		}
	});

	const createSessionIdx = valid.findIndex((raw) =>
		hasCreateSessionOperation(raw.operations),
	);
	if (createSessionIdx >= 0) {
		valid.forEach((raw, idx) => {
			if (
				idx !== createSessionIdx &&
				!hasCreateSessionOperation(raw.operations) &&
				operationsRequireSession(raw.operations)
			) {
				union(createSessionIdx, idx);
			}
		});
	}

	const groups = new Map<number, Array<AnyRecord & { operations: AnyRecord[] }>>();
	valid.forEach((raw, idx) => {
		const root = find(idx);
		let list = groups.get(root);
		if (!list) {
			list = [];
			groups.set(root, list);
		}
		list.push(raw);
	});

	const merged: AnyRecord[] = [];
	for (const group of groups.values()) {
		if (group.length === 1) {
			merged.push(group[0]);
		} else {
			const primary =
				group.find((item) => hasCreateSessionOperation(item.operations)) ||
				group[0];
			merged.push({
				...primary,
				kind: group.some((item) => asText(item.kind) === "diff")
					? "diff"
					: primary.kind,
				operations: group.flatMap((item) => item.operations),
			});
		}
	}
	return merged;
}

function expandEncounterMonsters(monsters: unknown): unknown {
	if (!Array.isArray(monsters)) return monsters;
	const expanded: unknown[] = [];
	for (const entry of monsters) {
		if (!isObject(entry)) {
			expanded.push(entry);
			continue;
		}
		const rawCount = entry.count ?? entry.quantity;
		const parsedCount = Number(rawCount);
		const cleanEntry = { ...entry };
		delete cleanEntry.count;
		delete cleanEntry.quantity;
		if (Number.isInteger(parsedCount) && parsedCount >= 2 && parsedCount <= 12) {
			const customName = asText(cleanEntry.name);
			for (let idx = 0; idx < parsedCount; idx += 1) {
				expanded.push({
					...cleanEntry,
					...(customName ? { name: `${customName} ${idx + 1}` } : {}),
				});
			}
		} else {
			expanded.push(cleanEntry);
		}
	}
	return expanded;
}

function stripClientIdCopy<T>(item: T): T {
	if (!isObject(item)) return item;
	const copy = { ...item };
	delete copy.clientId;
	return copy as T;
}

function collectNestedList(
	rootSource: AnyRecord,
	nestedData: AnyRecord | null,
	key: string,
): unknown[] {
	const items: unknown[] = [];
	if (nestedData && Array.isArray(nestedData[key])) {
		items.push(...(nestedData[key] as unknown[]));
		delete nestedData[key];
	}
	if (Array.isArray(rootSource?.[key])) {
		items.push(...(rootSource[key] as unknown[]));
		delete rootSource[key];
	}
	return items;
}

function unpackSessionCreateOperation(op: AnyRecord, isUk = true): AnyRecord[] {
	op.entity = "session";
	delete op.scope;
	if (!isObject(op.data) && isObject(op.value)) {
		op.data = { ...op.value };
	}
	if (!isObject(op.data)) {
		op.data = {};
	}
	const rootSource = op.data as AnyRecord;
	const nestedData = isObject(rootSource.data) ? rootSource.data : null;
	if (
		nestedData &&
		hasOwn(nestedData, "result_text") &&
		!hasOwn(rootSource, "result_text")
	) {
		rootSource.result_text = nestedData.result_text;
	}
	const unpacked: AnyRecord[] = [];
	const descText = asText(
		rootSource.description ||
			rootSource.summary ||
			nestedData?.description ||
			nestedData?.summary,
	);
	delete rootSource.description;
	delete rootSource.summary;
	if (nestedData) {
		delete nestedData.description;
		delete nestedData.summary;
	}
	if (descText) {
		unpacked.push({
			op: "appendNote",
			entity: "session",
			note: {
				title: isUk ? "Опис сесії" : "Session description",
				text: descText,
			},
		});
	}
	for (const noteItem of collectNestedList(rootSource, nestedData, "notes")) {
		if (typeof noteItem === "string" || isObject(noteItem)) {
			unpacked.push({ op: "appendNote", entity: "session", note: noteItem });
		}
	}
	for (const charItem of collectNestedList(
		rootSource,
		nestedData,
		"characters",
	)) {
		if (!isObject(charItem)) continue;
		const cid = asText(charItem.clientId);
		unpacked.push({
			op: "create",
			entity: "character",
			scope: "campaign",
			...(cid ? { clientId: cid } : {}),
			data: stripClientIdCopy(charItem),
		});
	}
	for (const npcItem of collectNestedList(rootSource, nestedData, "npcs")) {
		if (!isObject(npcItem)) continue;
		const cid = asText(npcItem.clientId);
		unpacked.push({
			op: "create",
			entity: "npc",
			scope: "session",
			...(cid ? { clientId: cid } : {}),
			data: stripClientIdCopy(npcItem),
		});
	}
	for (const locItem of collectNestedList(
		rootSource,
		nestedData,
		"locations",
	)) {
		if (!isObject(locItem)) continue;
		const cid = asText(locItem.clientId);
		unpacked.push({
			op: "create",
			entity: "location",
			scope: "session",
			...(cid ? { clientId: cid } : {}),
			data: stripClientIdCopy(locItem),
		});
	}
	for (const encItem of collectNestedList(
		rootSource,
		nestedData,
		"encounters",
	)) {
		if (!isObject(encItem)) continue;
		const cid = asText(encItem.clientId);
		unpacked.push({
			op: "create",
			entity: "encounter",
			scope: "session",
			...(cid ? { clientId: cid } : {}),
			data: stripClientIdCopy(encItem),
		});
	}
	for (const sceneItem of collectNestedList(
		rootSource,
		nestedData,
		"scenes",
	)) {
		if (!isObject(sceneItem)) continue;
		const cid = asText(sceneItem.clientId);
		unpacked.push({
			op: "create",
			entity: "scene",
			scope: "session",
			...(cid ? { clientId: cid } : {}),
			data: stripClientIdCopy(sceneItem),
		});
	}
	if (nestedData) {
		delete rootSource.data;
	}
	return unpacked;
}

function normalizeActionOperationsForExecution(
	operations: unknown[],
	{
		sessionData = null,
		sceneId = null,
		language = "uk",
	}: {
		sessionData?: AnyRecord | null;
		sceneId?: unknown;
		language?: unknown;
	} = {},
): unknown[] {
	const isUk = isUkrainianLanguage(language);
	const rawCloned = (Array.isArray(operations) ? operations : []).map((op) =>
		isObject(op) ? (JSON.parse(JSON.stringify(op)) as AnyRecord) : op,
	);
	const createdSessionOp = rawCloned.find(isSessionCreateOperation) as
		| AnyRecord
		| undefined;
	const hoistedSessionOps: unknown[] = [];
	const remainingOps: unknown[] = [];
	for (const op of rawCloned) {
		if (!isObject(op)) {
			remainingOps.push(op);
			continue;
		}
		const opName = asText(op.op).toLowerCase();
		if (asText(op.entity).toLowerCase() === "sessions") {
			op.entity = "session";
		}
		const entity = asText(op.entity).toLowerCase();
		if (entity === "session" && opName === "update") {
			const hasIdentity = Boolean(
				asText(op.id) ||
					asText(op.slug) ||
					asText(op.name) ||
					asText(op.targetClientId),
			);
			if (!hasIdentity) {
				if (
					sessionData?.id !== undefined &&
					sessionData?.id !== null &&
					sessionData?.id !== ""
				) {
					op.id = sessionData.id;
				} else if (sessionData?.name) {
					op.id = sessionData.name;
				} else if (createdSessionOp) {
					const createdData = isObject(createdSessionOp.data)
						? createdSessionOp.data
						: undefined;
					op.id =
						createdSessionOp.clientId || createdData?.name || "new-session";
				}
			}
		}
		if (isSessionCreateOperation(op)) {
			hoistedSessionOps.push(op, ...unpackSessionCreateOperation(op, isUk));
		} else {
			remainingOps.push(op);
		}
	}
	const cloned = [...hoistedSessionOps, ...remainingOps];
	const usedClientIds = new Set(
		cloned
			.map((op) => asText(isObject(op) ? op.clientId : undefined))
			.filter(Boolean),
	);
	const allocateClientId = (prefix: string): string => {
		let idx = 1;
		while (usedClientIds.has(`${prefix}-${idx}`)) {
			idx += 1;
		}
		const id = `${prefix}-${idx}`;
		usedClientIds.add(id);
		return id;
	};

	cloned.forEach((op) => {
		if (!isObject(op)) return;
		const opName = asText(op.op).toLowerCase();
		const entity = asText(op.entity).toLowerCase();

		if (entity === "scene" || entity === "scenes") {
			if (asText(op.scope).toLowerCase() === "campaign") {
				op.scope = "session";
			}
			if (opName === "create") {
				if (!isObject(op.data) && isObject(op.value)) {
					op.data = { ...op.value };
				}
				if (isObject(op.data)) {
					const texts = isObject(op.data.texts) ? { ...op.data.texts } : {};
					const fallbackSummary = asText(
						texts.summary ||
							op.data.summary ||
							op.data.description ||
							op.data.title ||
							op.data.name,
					);
					if (fallbackSummary && !asText(texts.summary)) {
						texts.summary = fallbackSummary;
					}
					if (!asText(texts.goal) && asText(op.data.goal)) {
						texts.goal = asText(op.data.goal);
					}
					if (!asText(texts.stakes) && asText(op.data.stakes)) {
						texts.stakes = asText(op.data.stakes);
					}
					if (!asText(texts.location) && asText(op.data.location)) {
						texts.location = asText(op.data.location);
					}
					op.data = { ...op.data, texts };
				}
			}
			return;
		}

		if (
			entity === "encounter" ||
			entity === "encounters" ||
			entity === "encounter-template" ||
			entity === "encountertemplate" ||
			entity === "encounter-templates"
		) {
			if (opName === "create") {
				if (entity === "encounter" || entity === "encounters") {
					op.scope = "session";
				}
				if (!isObject(op.data) && isObject(op.value)) {
					op.data = { ...op.value };
				}
				if (!isObject(op.data)) {
					op.data = {};
				}
				const encData = op.data as AnyRecord;
				if (Array.isArray(encData.monsters)) {
					encData.monsters = expandEncounterMonsters(encData.monsters);
				}
				if (!asText(op.clientId)) {
					op.clientId = allocateClientId("enc-auto");
				}
			} else if (opName === "update") {
				if (isObject(op.patch) && Array.isArray(op.patch.monsters)) {
					op.patch.monsters = expandEncounterMonsters(op.patch.monsters);
				}
				if (isObject(op.data) && Array.isArray(op.data.monsters)) {
					op.data.monsters = expandEncounterMonsters(op.data.monsters);
				}
			}
		}
	});

	const linkedEncounterClientIds = new Set<string>();
	for (const op of cloned) {
		if (!isObject(op)) continue;
		const opName = asText(op.op).toLowerCase();
		const entity = asText(op.entity).toLowerCase();
		if (
			(entity === "scene" || entity === "scenes") &&
			(opName === "create" || opName === "update")
		) {
			const opData = isObject(op.data) ? op.data : undefined;
			const opPatch = isObject(op.patch) ? op.patch : undefined;
			const refId = asText(
				opData?.encounterClientId || opPatch?.encounterClientId,
			);
			if (refId) linkedEncounterClientIds.add(refId);
		}
	}

	const sessionBody = isObject(sessionData?.data)
		? sessionData.data
		: undefined;
	const existingScenes = Array.isArray(sessionBody?.scenes)
		? (sessionBody.scenes as AnyRecord[])
		: [];
	const targetSceneId =
		sceneId !== undefined && sceneId !== null && sceneId !== ""
			? String(sceneId)
			: "";
	const existingTargetScene = targetSceneId
		? existingScenes.find((s) => String(s?.id ?? "") === targetSceneId) || null
		: null;
	let canUseExistingTargetScene =
		Boolean(existingTargetScene && !asText(existingTargetScene.encounterId)) &&
		!cloned.some((op) => {
			if (!isObject(op)) return false;
			const opEntity = asText(op.entity).toLowerCase();
			const opData = isObject(op.data) ? op.data : undefined;
			const opPatch = isObject(op.patch) ? op.patch : undefined;
			return (
				asText(op.op).toLowerCase() === "update" &&
				(opEntity === "scene" || opEntity === "scenes") &&
				String(op.id ?? "") === targetSceneId &&
				Boolean(asText(opPatch?.encounterClientId || opData?.encounterClientId))
			);
		});

	const createdEncounters = cloned.filter((op): op is AnyRecord => {
		if (!isObject(op)) return false;
		const opEntity = asText(op.entity).toLowerCase();
		return (
			asText(op.op).toLowerCase() === "create" &&
			(opEntity === "encounter" || opEntity === "encounters")
		);
	});

	for (const encOp of createdEncounters) {
		const cid = asText(encOp.clientId);
		if (!cid || linkedEncounterClientIds.has(cid)) continue;
		linkedEncounterClientIds.add(cid);

		const unlinkedCreatedSceneOp = cloned.find((op): op is AnyRecord => {
			if (!isObject(op)) return false;
			const opEntity = asText(op.entity).toLowerCase();
			return (
				asText(op.op).toLowerCase() === "create" &&
				(opEntity === "scene" || opEntity === "scenes") &&
				isObject(op.data) &&
				!asText(op.data.encounterClientId || op.data.encounterId)
			);
		});

		if (unlinkedCreatedSceneOp) {
			(unlinkedCreatedSceneOp.data as AnyRecord).encounterClientId = cid;
		} else if (canUseExistingTargetScene) {
			canUseExistingTargetScene = false;
			cloned.push({
				op: "update",
				entity: "scene",
				scope: "session",
				id: targetSceneId,
				patch: { encounterClientId: cid },
			});
		} else {
			const encData = isObject(encOp.data) ? encOp.data : {};
			let sceneCid = `scene-${cid}`;
			if (usedClientIds.has(sceneCid)) {
				sceneCid = allocateClientId("scene-auto");
			} else {
				usedClientIds.add(sceneCid);
			}
			cloned.push({
				op: "create",
				entity: "scene",
				scope: "session",
				clientId: sceneCid,
				data: {
					texts: {
						summary:
							asText(encData.description || encData.summary || encData.name) ||
							(isUk ? "Бойова сутичка" : "Combat encounter"),
						goal: asText(encData.goal),
						stakes: asText(encData.stakes),
						location: asText(encData.location),
					},
					encounterClientId: cid,
				},
			});
		}
	}

	return cloned;
}

export function isDestructiveOperationList(operations: unknown): boolean {
	if (!Array.isArray(operations)) return false;
	return operations.some((op) =>
		DESTRUCTIVE_OPS.has(asText((op as AnyRecord | null)?.op).toLowerCase()),
	);
}

function truncatePreviewText(text: unknown, isUk = true): string {
	const value = String(text || "");
	if (value.length <= MAX_PREVIEW_CHARS) return value;
	return `${value.slice(0, MAX_PREVIEW_CHARS)}\n... (${isUk ? "скорочено" : "truncated"})`;
}

function serializePreviewObject(value: unknown): string {
	if (value === null || value === undefined) return "—";
	if (typeof value === "string") return value || "—";
	return JSON.stringify(value, null, 2);
}

function projectSessionDiffFields(
	beforeSession: unknown = {},
	afterSession: unknown = {},
) {
	const beforeObj = isObject(beforeSession) ? beforeSession : {};
	const afterObj = isObject(afterSession) ? afterSession : {};
	const beforeData = isObject(beforeObj.data) ? beforeObj.data : {};
	const afterData = isObject(afterObj.data) ? afterObj.data : {};
	const beforeOut: AnyRecord = {};
	const afterOut: AnyRecord = {};

	if (beforeObj.name !== afterObj.name) {
		beforeOut.name = beforeObj.name ?? "";
		afterOut.name = afterObj.name ?? "";
	}

	for (const key of ["notes", "scenes", "npcs", "locations", "encounters"]) {
		const prevVal = beforeData[key] ?? [];
		const nextVal = afterData[key] ?? [];
		if (JSON.stringify(prevVal) === JSON.stringify(nextVal)) continue;

		if (Array.isArray(prevVal) && Array.isArray(nextVal)) {
			const prevMap = new Map(
				prevVal.map((item, idx) => [
					String((item as AnyRecord | null)?.id ?? idx),
					item,
				]),
			);
			const nextMap = new Map(
				nextVal.map((item, idx) => [
					String((item as AnyRecord | null)?.id ?? idx),
					item,
				]),
			);
			const changedPrev: unknown[] = [];
			const changedNext: unknown[] = [];
			for (const id of new Set([...prevMap.keys(), ...nextMap.keys()])) {
				const p = prevMap.get(id);
				const n = nextMap.get(id);
				if (JSON.stringify(p ?? null) !== JSON.stringify(n ?? null)) {
					if (p !== undefined) changedPrev.push(p);
					if (n !== undefined) changedNext.push(n);
				}
			}
			if (changedPrev.length > 0 || changedNext.length > 0) {
				beforeOut[key] = changedPrev;
				afterOut[key] = changedNext;
			}
		} else {
			beforeOut[key] = prevVal;
			afterOut[key] = nextVal;
		}
	}

	return { before: beforeOut, after: afterOut };
}

function projectObjectChangedFields(beforeVal: unknown, afterVal: unknown) {
	if (!isObject(beforeVal) || !isObject(afterVal)) {
		return { before: beforeVal, after: afterVal };
	}
	const beforeOut: AnyRecord = {};
	const afterOut: AnyRecord = {};
	for (const key of new Set([
		...Object.keys(beforeVal),
		...Object.keys(afterVal),
	])) {
		if (key.startsWith("_")) continue;
		if (
			JSON.stringify(beforeVal[key] ?? null) !==
			JSON.stringify(afterVal[key] ?? null)
		) {
			if (beforeVal[key] !== undefined) beforeOut[key] = beforeVal[key];
			if (afterVal[key] !== undefined) afterOut[key] = afterVal[key];
		}
	}
	return { before: beforeOut, after: afterOut };
}

function formatSingleResourceDiff(resource: AnyRecord) {
	if (resource.kind === "session") {
		if (!resource.before || !resource.after) {
			return { before: resource.before, after: resource.after };
		}
		return projectSessionDiffFields(resource.before, resource.after);
	}
	return projectObjectChangedFields(resource.before, resource.after);
}

const COLLECTION_STAT_LABELS: Record<
	string,
	{ ukSingular: string; ukPlural: string; enSingular: string; enPlural: string }
> = {
	note: {
		ukSingular: "нотатка",
		ukPlural: "нотатки",
		enSingular: "note",
		enPlural: "notes",
	},
	scene: {
		ukSingular: "сцена",
		ukPlural: "сцени",
		enSingular: "scene",
		enPlural: "scenes",
	},
	session_npc: {
		ukSingular: "NPC (сесія)",
		ukPlural: "NPC (сесія)",
		enSingular: "NPC (session)",
		enPlural: "NPC (session)",
	},
	session_location: {
		ukSingular: "локація (сесія)",
		ukPlural: "локації (сесія)",
		enSingular: "location (session)",
		enPlural: "locations (session)",
	},
	encounter: {
		ukSingular: "бій",
		ukPlural: "бої",
		enSingular: "encounter",
		enPlural: "encounters",
	},
};

interface StatItem {
	label: string;
	id: string;
	campaign: unknown;
	fileName: unknown;
	owner: unknown;
	previousName: unknown;
	monsterName: unknown;
	tableId?: unknown;
}

interface ResourceStat {
	label: string;
	value: string;
	type: string;
	kind: string;
	op?: string;
	count?: number;
	delta?: number;
	items?: StatItem[];
}

function statItem(
	resource: AnyRecord,
	before: unknown,
	after: unknown,
): StatItem {
	const record = (isObject(after) ? after : isObject(before) ? before : {}) as AnyRecord;
	const texts = isObject(record.texts) ? record.texts : undefined;
	const person = [record.firstName, record.lastName].filter(Boolean).join(" ");
	const label =
		person ||
		record.name ||
		record.title ||
		texts?.summary ||
		record.text ||
		resource.name;
	const ownerRec = isObject(resource.after)
		? resource.after
		: isObject(resource.before)
			? resource.before
			: undefined;
	return {
		label: asText(label).slice(0, 160),
		id: asText(record.id ?? record.slug ?? resource.slug),
		campaign: resource.campaign,
		fileName: resource.fileName,
		owner: resource.kind === "session" ? ownerRec?.name : undefined,
		previousName: isObject(before) ? before.name : undefined,
		monsterName: resource.kind === "custom-monster" ? record.name : undefined,
		tableId:
			resource.kind === "random-table"
				? String(resource.id || "").replace(/^random-table:/, "") || record.id
				: undefined,
	};
}

function countCollectionChanges(
	prevArr: unknown,
	nextArr: unknown,
	kind: string,
	isUk: boolean,
	stats: ResourceStat[],
	resource: AnyRecord,
): void {
	const prev = Array.isArray(prevArr) ? prevArr : [];
	const next = Array.isArray(nextArr) ? nextArr : [];
	if (JSON.stringify(prev) === JSON.stringify(next)) return;

	const key = (item: unknown) =>
		String((item as AnyRecord | null)?.id ?? JSON.stringify(item));
	const remaining = new Map(prev.map((item) => [key(item), item]));
	const changes: Record<string, StatItem[]> = {
		added: [],
		changed: [],
		removed: [],
	};
	for (const item of next) {
		const previous = remaining.get(key(item));
		remaining.delete(key(item));
		if (!previous) changes.added.push(statItem(resource, null, item));
		else if (JSON.stringify(previous) !== JSON.stringify(item)) {
			changes.changed.push(statItem(resource, previous, item));
		}
	}
	for (const previous of remaining.values()) {
		changes.removed.push(statItem(resource, previous, null));
	}
	const labels = COLLECTION_STAT_LABELS[kind];
	const singular = isUk ? labels.ukSingular : labels.enSingular;
	const plural = isUk ? labels.ukPlural : labels.enPlural;
	for (const [op, items] of Object.entries(changes)) {
		const count = items.length;
		if (!count) continue;
		const sign = op === "added" ? "+" : op === "changed" ? "~" : "-";
		stats.push({
			label: plural,
			value: `${sign}${count} ${count === 1 ? singular : plural}`,
			type: op === "removed" ? "info" : op,
			kind,
			op,
			count,
			items,
		});
	}
}

function collectEntityStat(
	resource: AnyRecord,
	isUk: boolean,
	stats: ResourceStat[],
): void {
	const entityConfig: Record<
		string,
		{ kind: string; uk: string; en: string }
	> = {
		characters: { kind: "character", uk: "Персонаж", en: "Character" },
		npc: { kind: "npc", uk: "NPC", en: "NPC" },
		locations: { kind: "location", uk: "Локація", en: "Location" },
	};
	const entry = entityConfig[String(resource.type || "")] || {
		kind: "entity",
		uk: "Сутність",
		en: "Entity",
	};
	const label = isUk ? entry.uk : entry.en;
	const valueLabel =
		isUk || entry.kind === "npc" ? label : label.toLowerCase();
	if (resource.before === null || resource.before === undefined) {
		stats.push({
			label,
			value: `+1 ${valueLabel}`,
			type: "added",
			kind: entry.kind,
			op: "added",
			count: 1,
		});
	} else if (resource.after === null || resource.after === undefined) {
		stats.push({
			label,
			value: `-1 ${valueLabel}`,
			type: "info",
			kind: entry.kind,
			op: "removed",
			count: 1,
		});
	} else {
		stats.push({
			label,
			value: `~1 ${valueLabel}`,
			type: "changed",
			kind: entry.kind,
			op: "changed",
			count: 1,
		});
	}
}

function collectResourceStats(
	resource: AnyRecord,
	isUk: boolean,
	stats: ResourceStat[],
): void {
	if (resource.kind === "entity") {
		collectEntityStat(resource, isUk, stats);
		return;
	}
	if (
		resource.kind === "custom-monster" ||
		resource.kind === "custom-bestiary"
	) {
		const isNew = resource.before === null || resource.before === undefined;
		const isDeleted = resource.after === null || resource.after === undefined;
		const monsterWord = isUk ? "монстр" : "monster";
		stats.push({
			label: isUk ? "Монстр" : "Monster",
			value: isNew
				? `+1 ${monsterWord}`
				: isDeleted
					? `-1 ${monsterWord}`
					: `~1 ${monsterWord}`,
			type: isNew ? "added" : isDeleted ? "info" : "changed",
			kind: "monster",
			op: isNew ? "added" : isDeleted ? "removed" : "changed",
			count: 1,
		});
		return;
	}
	if (resource.kind === "random-table") {
		const isNew = resource.before === null || resource.before === undefined;
		const isDeleted = resource.after === null || resource.after === undefined;
		const tableWord = isUk ? "таблиця" : "table";
		stats.push({
			label: isUk ? "Таблиця" : "Table",
			value: isNew
				? `+1 ${tableWord}`
				: isDeleted
					? `-1 ${tableWord}`
					: `~1 ${tableWord}`,
			type: isNew ? "added" : isDeleted ? "info" : "changed",
			kind: "random_table",
			op: isNew ? "added" : isDeleted ? "removed" : "changed",
			count: 1,
		});
		return;
	}
	if (resource.kind === "encounter-template") {
		const isNew = resource.before === null || resource.before === undefined;
		const isDeleted = resource.after === null || resource.after === undefined;
		const tplWord = isUk ? "сутичка каталогу" : "catalog encounter";
		stats.push({
			label: isUk ? "Сутичка каталогу" : "Catalog encounter",
			value: isNew
				? `+1 ${tplWord}`
				: isDeleted
					? `-1 ${tplWord}`
					: `~1 ${tplWord}`,
			type: isNew ? "added" : isDeleted ? "info" : "changed",
			kind: "encounter_template",
			op: isNew ? "added" : isDeleted ? "removed" : "changed",
			count: 1,
		});
		return;
	}
	if (resource.kind === "campaign") {
		const beforeRec = isObject(resource.before) ? resource.before : undefined;
		const afterRec = isObject(resource.after) ? resource.after : undefined;
		const prevDesc = String(beforeRec?.description || "").trim();
		const nextDesc = String(afterRec?.description || "").trim();
		if (prevDesc !== nextDesc) {
			const wordsDelta =
				nextDesc.split(/\s+/).filter(Boolean).length -
				prevDesc.split(/\s+/).filter(Boolean).length;
			const wordsUnit = isUk ? "слів" : "words";
			stats.push({
				label: isUk ? "Опис" : "Description",
				value:
					wordsDelta >= 0
						? `+${wordsDelta} ${wordsUnit}`
						: `${wordsDelta} ${wordsUnit}`,
				type: "changed",
				kind: "words",
				delta: wordsDelta,
			});
		}
		countCollectionChanges(
			beforeRec?.notes,
			afterRec?.notes,
			"note",
			isUk,
			stats,
			resource,
		);
		return;
	}
	if (resource.kind === "session") {
		const isNewSession =
			resource.before === null || resource.before === undefined;
		const isDeletedSession =
			resource.after === null || resource.after === undefined;
		const sessionLabel = isUk ? "Сесія" : "Session";
		const sessionWord = isUk ? "сесія" : "session";
		if (isNewSession) {
			stats.push({
				label: sessionLabel,
				value: `+1 ${sessionWord}`,
				type: "added",
				kind: "session",
				op: "added",
				count: 1,
			});
		} else if (isDeletedSession) {
			stats.push({
				label: sessionLabel,
				value: `-1 ${sessionWord}`,
				type: "info",
				kind: "session",
				op: "removed",
				count: 1,
			});
		}
		const beforeSess = resource.before as AnyRecord | undefined;
		const afterSess = resource.after as AnyRecord | undefined;
		const bData = (isObject(beforeSess?.data) ? beforeSess.data : {}) as AnyRecord;
		const aData = (isObject(afterSess?.data) ? afterSess.data : {}) as AnyRecord;
		if (
			!isNewSession &&
			!isDeletedSession &&
			(beforeSess?.name !== afterSess?.name ||
				bData.result_text !== aData.result_text)
		) {
			stats.push({
				label: sessionLabel,
				value: `~1 ${sessionWord}`,
				type: "changed",
				kind: "session",
				op: "changed",
				count: 1,
			});
		}
		countCollectionChanges(
			bData.scenes,
			aData.scenes,
			"scene",
			isUk,
			stats,
			resource,
		);
		countCollectionChanges(
			bData.notes,
			aData.notes,
			"note",
			isUk,
			stats,
			resource,
		);
		countCollectionChanges(
			bData.npcs,
			aData.npcs,
			"session_npc",
			isUk,
			stats,
			resource,
		);
		countCollectionChanges(
			bData.locations,
			aData.locations,
			"session_location",
			isUk,
			stats,
			resource,
		);
		countCollectionChanges(
			bData.encounters,
			aData.encounters,
			"encounter",
			isUk,
			stats,
			resource,
		);
	}
}

export function summarizeResourceStats(
	resources: AnyRecord[],
	language: unknown = "uk",
): ResourceStat[] {
	const isUk = isUkrainianLanguage(language);
	const stats: ResourceStat[] = [];
	for (const resource of resources) {
		const first = stats.length;
		collectResourceStats(resource, isUk, stats);
		for (const stat of stats.slice(first)) {
			if (stat.count && !stat.items && resource.kind !== "custom-bestiary") {
				stat.items = [statItem(resource, resource.before, resource.after)];
			}
		}
	}
	const groups = new Map<string, ResourceStat>();
	const plurals: Record<string, [string, string]> = {
		location: ["локації", "locations"],
		npc: ["NPC", "NPC"],
		character: ["персонажі", "characters"],
		entity: ["сутності", "entities"],
		session: ["сесії", "sessions"],
		monster: ["монстри", "monsters"],
		random_table: ["таблиці", "tables"],
	};
	for (const stat of stats) {
		const key = `${stat.kind}:${stat.op}`;
		const group = groups.get(key);
		if (!group) {
			groups.set(key, stat);
			continue;
		}
		group.count = (group.count ?? 0) + (stat.count ?? 0);
		if (stat.items) (group.items ||= []).push(...stat.items);
		const plural = plurals[stat.kind]?.[isUk ? 0 : 1] || stat.label;
		group.value = `${stat.value[0]}${group.count} ${plural}`;
	}
	return [...groups.values()];
}

export function formatDiffResourcesForPreview(
	resources: AnyRecord[] = [],
	language: unknown = "uk",
) {
	const isUk = isUkrainianLanguage(language);
	const safeResources = Array.isArray(resources) ? resources : [];
	const beforeSections: string[] = [];
	const afterSections: string[] = [];

	for (const resource of safeResources) {
		const projected = formatSingleResourceDiff(resource);
		const header = String(
			resource.label || resource.name || resource.id || resource.kind,
		);
		beforeSections.push(
			`[${header}]\n${serializePreviewObject(projected.before)}`,
		);
		afterSections.push(
			`[${header}]\n${serializePreviewObject(projected.after)}`,
		);
	}

	return {
		stats: summarizeResourceStats(safeResources, language),
		diffSnippet: {
			before: truncatePreviewText(beforeSections.join("\n\n"), isUk),
			after: truncatePreviewText(afterSections.join("\n\n"), isUk),
		},
	};
}

function buildRandomTableResourcesFallback(
	customBuilder: ((before?: unknown, after?: unknown) => AnyRecord[]) | undefined,
	before: unknown,
	after: unknown,
): AnyRecord[] {
	if (typeof customBuilder === "function") {
		return customBuilder(before, after);
	}
	const beforeList = (Array.isArray(before) ? before : []).filter(isObject);
	const afterList = (Array.isArray(after) ? after : []).filter(isObject);
	const beforeMap = new Map(beforeList.map((t) => [String(t.id || ""), t]));
	const afterMap = new Map(afterList.map((t) => [String(t.id || ""), t]));
	const resources: AnyRecord[] = [];
	for (const id of new Set([...beforeMap.keys(), ...afterMap.keys()])) {
		if (!id) continue;
		const b = beforeMap.get(id) ?? null;
		const a = afterMap.get(id) ?? null;
		if (JSON.stringify(b) === JSON.stringify(a)) continue;
		const name = String(a?.name || b?.name || id);
		resources.push({
			id: `random-table:${id}`,
			kind: "random-table",
			name,
			label: name,
			before: b,
			after: a,
		});
	}
	return resources;
}

function buildEncounterTemplateResourcesFallback(
	customBuilder: ((before?: unknown, after?: unknown) => AnyRecord[]) | undefined,
	before: unknown,
	after: unknown,
): AnyRecord[] {
	if (typeof customBuilder === "function") {
		return customBuilder(before, after);
	}
	const beforeList = (Array.isArray(before) ? before : []).filter(isObject);
	const afterList = (Array.isArray(after) ? after : []).filter(isObject);
	const beforeMap = new Map(beforeList.map((t) => [String(t.id || ""), t]));
	const afterMap = new Map(afterList.map((t) => [String(t.id || ""), t]));
	const resources: AnyRecord[] = [];
	for (const id of new Set([...beforeMap.keys(), ...afterMap.keys()])) {
		if (!id) continue;
		const b = beforeMap.get(id) ?? null;
		const a = afterMap.get(id) ?? null;
		if (JSON.stringify(b) === JSON.stringify(a)) continue;
		const name = String(a?.name || b?.name || id);
		resources.push({
			id: `encounter-template:${id}`,
			kind: "encounter-template",
			name,
			label: name,
			before: b,
			after: a,
		});
	}
	return resources;
}

function extractChangedEntityTypes(resources: AnyRecord[] = []): string[] {
	const types = new Set<string>();
	for (const resource of Array.isArray(resources) ? resources : []) {
		if (resource?.kind === "entity" && resource.type) {
			types.add(String(resource.type));
		} else if (resource?.kind === "random-table") {
			types.add("random-table");
		} else if (resource?.kind === "encounter-template") {
			types.add("encounter-template");
		}
	}
	return Array.from(types);
}

function buildActionHistoryPath(
	campaignSlug: string,
	sessionFileName: string,
	encounterId: unknown,
) {
	return {
		campaign: campaignSlug,
		...(sessionFileName ? { session: sessionFileName } : {}),
		...(encounterId !== undefined && encounterId !== null && encounterId !== ""
			? { encounter: encounterId }
			: {}),
	};
}

interface HistoryWriterLike {
	buildRequestSnapshot(input: AnyRecord): AnyRecord;
	saveParsed(input: AnyRecord): Promise<AnyRecord>;
	saveDraftParsed(input: AnyRecord): Promise<AnyRecord>;
}

function buildActionHistoryContext({
	payload,
	responsePath,
	modelName,
	language,
	title,
	sceneId,
	simplifiedNotes,
	historyWriter,
}: {
	payload: AnyRecord;
	responsePath: AnyRecord;
	modelName: unknown;
	language: unknown;
	title: string;
	sceneId: unknown;
	simplifiedNotes: unknown;
	historyWriter: HistoryWriterLike;
}) {
	const requestSnapshot = historyWriter.buildRequestSnapshot({
		type: "chat-action",
		modelName,
		userInstructions: title,
		path: responsePath,
		sceneId,
		parseAIResponse: true,
		shouldParseAIResponse: true,
		generateCharacters: true,
		generateNpcs: true,
		generateLocations: true,
		generateEncounters: true,
		generateCustomMonsters: true,
		editEncounterCreatures: Boolean(responsePath.encounter),
		entityScope: responsePath.session ? "mixed" : "campaign",
		language,
		simplifiedNotes,
	});
	return {
		payload,
		path: responsePath,
		type: "chat-action",
		modelName,
		responseLanguage: language,
		historyUserInstructions: title,
		requestSnapshot,
	};
}

function buildGeneratedOperationPayload({
	operations,
	responsePath,
	sceneId,
	mentionCandidateNames,
	fillCurrentTargetIds,
	applyMentionsToGeneratedContent,
}: {
	operations: unknown[];
	responsePath: { encounter?: unknown };
	sceneId: unknown;
	mentionCandidateNames: string[];
	fillCurrentTargetIds: (payload: AnyRecord, targets: AnyRecord) => void;
	applyMentionsToGeneratedContent: (payload: AnyRecord, names: string[]) => void;
}) {
	const payload: AnyRecord & { operations: unknown[] } = {
		version: 2,
		operations: JSON.parse(JSON.stringify(operations)) as unknown[],
	};
	fillCurrentTargetIds(payload, {
		path: responsePath,
		sceneId,
		customMonsterTarget: null,
	});
	if (Array.isArray(mentionCandidateNames) && mentionCandidateNames.length > 0) {
		applyMentionsToGeneratedContent(payload, mentionCandidateNames);
	}
	return payload;
}

function addExplicitEncounterSceneLinks(operations: AnyRecord[]): AnyRecord[] {
	const usedClientIds = new Set(
		operations.map((op) => asText(op?.clientId)).filter(Boolean),
	);
	let autoIdx = 1;
	const allocateEncounterClientId = (): string => {
		while (usedClientIds.has(`enc-auto-${autoIdx}`)) {
			autoIdx += 1;
		}
		const cid = `enc-auto-${autoIdx}`;
		usedClientIds.add(cid);
		return cid;
	};
	const existingSceneLinkedEncounterIds = new Set<string>();
	for (const op of operations) {
		if (
			(op.entity === "scene" || op.entity === "scenes") &&
			(op.op === "create" || op.op === "update")
		) {
			const opData = isObject(op.data) ? op.data : undefined;
			const opPatch = isObject(op.patch) ? op.patch : undefined;
			const encRef = asText(opData?.encounterClientId || opPatch?.encounterClientId);
			if (encRef) existingSceneLinkedEncounterIds.add(encRef);
		}
	}
	return operations.flatMap((operation) => {
		if (operation.op !== "create" || operation.entity !== "encounter") {
			return [operation];
		}
		const opData = isObject(operation.data) ? operation.data : {};
		const { sceneId, sceneClientId } = opData;
		if (!sceneId && !sceneClientId) return [operation];
		const cid = asText(operation.clientId) || allocateEncounterClientId();
		const normalizedOp =
			asText(operation.clientId) === cid
				? operation
				: { ...operation, clientId: cid };
		if (existingSceneLinkedEncounterIds.has(cid)) {
			return [normalizedOp];
		}
		return [
			normalizedOp,
			{
				op: "update",
				entity: "scene",
				scope: "session",
				...(sceneId ? { id: sceneId } : { targetClientId: sceneClientId }),
				patch: { encounterClientId: cid },
			},
		];
	});
}

function groupNewSessions(operations: AnyRecord[]): AnyRecord[][] {
	const sessions = operations.filter(isSessionCreateOperation);
	if (sessions.length < 2) return [operations];
	const groups = new Map<string, AnyRecord[]>(
		sessions.map((op) => [String(op.clientId || ""), []]),
	);
	if (sessions.some((op) => !op.clientId) || groups.size !== sessions.length) {
		throw new Error("Each new session needs a unique clientId.");
	}
	const campaign: AnyRecord[] = [];
	const campaignClientIds = new Set<unknown>();
	const owners = new Map<unknown, string>();
	for (const op of operations) {
		if (!operationsRequireSession([op])) {
			if (op.clientId) campaignClientIds.add(op.clientId);
			campaign.push(op);
			continue;
		}
		const data = (isObject(op.data)
			? op.data
			: isObject(op.patch)
				? op.patch
				: {}) as AnyRecord;
		const monsters = Array.isArray(data.monsters)
			? (data.monsters as AnyRecord[])
			: [];
		const tiles = isObject(data.board) && Array.isArray(data.board.tiles) ? data.board.tiles : [];
		const refs = [
			op.targetClientId,
			op.encounterClientId,
			data.entityClientId,
			...tiles.filter(isObject).map(tile => tile.entityClientId),
			data.sceneClientId,
			data.encounterClientId,
			...monsters.map((item) => item.npcClientId),
		].filter((ref) => Boolean(ref) && !campaignClientIds.has(ref));
		const id = isSessionCreateOperation(op)
			? String(op.clientId)
			: String(op.sessionClientId || owners.get(refs[0]) || "");
		const group = groups.get(id);
		if (!group || refs.some((ref) => owners.get(ref) !== id)) {
			throw new Error(
				`Missing or inconsistent sessionClientId for ${op.op} ${op.entity}.`,
			);
		}
		if (op.clientId) owners.set(op.clientId, id);
		group.push(op);
	}
	return [campaign, ...groups.values()].filter((group) => group.length > 0);
}

const FULL_PERMISSIONS = Object.freeze({
	allowCharacters: true,
	allowNpcs: true,
	allowLocations: true,
	allowEncounters: true,
	allowCustomMonsters: true,
	allowEncounterCreatureEditing: true,
});

interface ChatActionDeps {
	storage: Pick<
		SqliteStorage,
		| "createId"
		| "listSessions"
		| "readSession"
		| "exportCampaignBundle"
		| "withCampaignPreview"
		| "readAiResponses"
	>;
	applyAiOperations: (input: AnyRecord) => Promise<AnyRecord>;
	historyWriter: HistoryWriterLike;
	buildCustomMonsterChangeResources: (before?: unknown, after?: unknown) => AnyRecord[];
	buildRandomTableChangeResources?: (before?: unknown, after?: unknown) => AnyRecord[];
	buildEncounterTemplateChangeResources?: (before?: unknown, after?: unknown) => AnyRecord[];
	fillCurrentTargetIds: (payload: AnyRecord, targets: AnyRecord) => void;
	applyMentionsToGeneratedContent: (payload: AnyRecord, names: string[]) => void;
	validateAiGeneratedContent: (
		payload: AnyRecord,
		options: { type: string; requireExplicitEntityScope: boolean },
	) => { valid: boolean; errors?: Array<{ path?: string; message?: string }> };
	restoreAiResponseSnapshot: (
		entry: AnyRecord,
		side: "before" | "after",
		options?: { resourceIds?: unknown; expectedCampaignSlug?: string },
	) => Promise<{ response: AnyRecord | null; updated?: unknown; [key: string]: unknown }>;
	createId?: () => string | number;
}

export async function prepareChatActionCards(
	{
		storage,
		applyAiOperations,
		historyWriter,
		buildCustomMonsterChangeResources,
		buildRandomTableChangeResources,
		buildEncounterTemplateChangeResources,
		fillCurrentTargetIds,
		applyMentionsToGeneratedContent,
		validateAiGeneratedContent,
		restoreAiResponseSnapshot,
		createId = storage.createId,
	}: ChatActionDeps,
	{
		rawActions = [],
		campaignSlug,
		sessionFileName = "",
		encounterId = null,
		sceneId = null,
		modelName = "",
		language = "uk",
		simplifiedNotes = false,
		autoApply = false,
		mutationPermission = "diff_only",
		mentionCandidateNames = [],
		signal,
	}: {
		rawActions?: unknown[];
		campaignSlug: string;
		sessionFileName?: string;
		encounterId?: unknown;
		sceneId?: unknown;
		modelName?: unknown;
		language?: unknown;
		simplifiedNotes?: boolean;
		autoApply?: boolean;
		mutationPermission?: string;
		mentionCandidateNames?: string[];
		signal?: AbortSignal;
	},
) {
	const actionCards: AnyRecord[] = [];
	const appliedActionIds: string[] = [];
	const changedEntityTypesSet = new Set<string>();
	const warnings: string[] = [];
	let lastUpdated: unknown = null;
	let cachedSessions: AnyRecord[] | null = null;

	let missingCreature: MissingBestiaryCreature | undefined;
	const mergedRawActions = mergeDependentRawActions(rawActions);

	for (const raw of mergedRawActions) {
		if (signal?.aborted) {
			if (actionCards.length === 0 && appliedActionIds.length === 0) {
				signal.throwIfAborted();
			}
			break;
		}
		if (!isObject(raw) || !Array.isArray(raw.operations) || raw.operations.length === 0) {
			continue;
		}
		const rawOps = raw.operations as AnyRecord[];

		const createsNewSession = hasCreateSessionOperation(rawOps);
		let effectiveSessionFileName = createsNewSession
			? ""
			: asText((raw.typedPlan && raw.targetSessionFileName) || sessionFileName);
		const differentSession = effectiveSessionFileName !== asText(sessionFileName);
		const effectiveEncounterId =
			createsNewSession || differentSession ? null : encounterId;
		const effectiveSceneId =
			createsNewSession || differentSession ? null : sceneId;

		if (
			!createsNewSession &&
			!effectiveSessionFileName &&
			campaignSlug !== "bestiary" &&
			operationsRequireSession(rawOps)
		) {
			if (!cachedSessions) {
				cachedSessions =
					typeof storage.listSessions === "function"
						? await storage.listSessions(campaignSlug).catch(() => [])
						: [];
			}
			if (raw.typedPlan) {
				if (Array.isArray(cachedSessions) && cachedSessions.length === 1) {
					effectiveSessionFileName = asText(cachedSessions[0]?.fileName);
				} else if (!Array.isArray(cachedSessions) || cachedSessions.length === 0) {
					warnings.push(
						isUkrainianLanguage(language)
							? "У кампанії ще немає жодної сесії — спочатку створіть сесію, щоб додати сцену або сутичку."
							: "This campaign has no sessions yet — create a session first to add a scene or encounter.",
					);
					continue;
				} else {
					warnings.push(
						isUkrainianLanguage(language)
							? "Вкажіть сесію для цієї зміни."
							: "Select a session for this change.",
					);
					continue;
				}
			} else {
				if (Array.isArray(cachedSessions) && cachedSessions.length > 0) {
					const lastSession = cachedSessions[cachedSessions.length - 1];
					effectiveSessionFileName = asText(lastSession?.fileName);
				}
				if (!effectiveSessionFileName) {
					warnings.push(
						isUkrainianLanguage(language)
							? "У кампанії ще немає жодної сесії — спочатку створіть сесію, щоб додати сцену або сутичку."
							: "This campaign has no sessions yet — create a session first to add a scene or encounter.",
					);
					continue;
				}
			}
		}

		const preApplyResponsePath = buildActionHistoryPath(
			campaignSlug,
			effectiveSessionFileName,
			effectiveEncounterId,
		);
		const targetSessionData =
			!createsNewSession &&
			effectiveSessionFileName &&
			campaignSlug !== "bestiary" &&
			typeof storage.readSession === "function"
				? await storage
						.readSession(campaignSlug, effectiveSessionFileName)
						.catch(() => null)
				: null;
		if (raw.typedPlan && targetSessionData) {
			// The session command writes by file. Reject conflicting identifiers
			// before it can apply a valid patch to the wrong session.
			const mismatch = rawOps.findIndex((op) => {
				if (!isObject(op) || !["session", "sessions"].includes(asText(op.entity).toLowerCase())) return false;
				return (asText(op.id) && asText(op.id) !== asText(targetSessionData.id)) ||
					(asText(op.name) && asText(op.name) !== asText(targetSessionData.name)) ||
					(asText(op.slug) && asText(op.slug) !== asText(targetSessionData.slug));
			});
			if (mismatch >= 0) {
				warnings.push(isUkrainianLanguage(language)
					? "operations[" + mismatch + "] вказує на іншу сесію. Уточніть потрібну сесію."
					: "operations[" + mismatch + "] targets another session. Clarify the intended session.");
				continue;
			}
		}
		let groups: AnyRecord[][];
		try {
			groups = raw.typedPlan ? groupNewSessions(rawOps) : [rawOps];
		} catch (error) {
			warnings.push((error as Error).message);
			continue;
		}
		const normalizedGroups = groups.map((group) =>
			normalizeActionOperationsForExecution(
				raw.typedPlan ? addExplicitEncounterSceneLinks(group) : group,
				{
					sessionData: targetSessionData,
					sceneId: effectiveSceneId,
					language,
				},
			),
		);
		const normalizedOperations = normalizedGroups.flat();

		const generatedPayload = buildGeneratedOperationPayload({
			operations: normalizedOperations,
			responsePath: preApplyResponsePath,
			sceneId: effectiveSceneId,
			mentionCandidateNames,
			fillCurrentTargetIds,
			applyMentionsToGeneratedContent,
		});
		if (raw.typedPlan) generatedPayload.chatPlanVersion = 1;
		const validation = validateAiGeneratedContent(generatedPayload, {
			type: "campaign",
			requireExplicitEntityScope: false,
		});
		if (!validation.valid || generatedPayload.operations.length === 0) {
			if (
				!validation.valid &&
				Array.isArray(validation.errors) &&
				validation.errors.length > 0
			) {
				const reason = validation.errors
					.slice(0, 2)
					.map((err) => `${err.path || "op"}: ${err.message}`)
					.join("; ");
				warnings.push(
					isUkrainianLanguage(language)
						? `Операції відхилено валідацією (${reason}).`
						: `Operations rejected by validation (${reason}).`,
				);
			}
			continue;
		}

		const isUk = isUkrainianLanguage(language);
		const cardId = `act-${createId()}`;
		const title =
			asText(raw.title) || (isUk ? "Дія асистента" : "Assistant action");
		const beforeApplyBundle =
			campaignSlug === "bestiary"
				? {
						meta: { slug: "bestiary", name: "Bestiary" },
						sessions: [],
						entities: {},
						aiResponses: [],
					}
				: await storage.exportCampaignBundle(campaignSlug);
		const sharedClientIdMap = new Map<string, AnyRecord>();
		const executeOperations = (payload = generatedPayload) =>
			applyAiOperations({
				payload: { ...payload, language },
				...(raw.typedPlan ? { typedPlan: true } : {}),
				...(raw.typedPlan && normalizedGroups.length > 1 ? { sharedClientIdMap } : {}),
				campaignSlug,
				sessionFile: effectiveSessionFileName || null,
				encounterId: effectiveEncounterId ?? null,
				entityScope:
					campaignSlug === "bestiary"
						? "custom-bestiary"
						: createsNewSession || effectiveSessionFileName
							? "mixed"
							: "campaign",
				simplifiedNotes: Boolean(simplifiedNotes),
				permissions: FULL_PERMISSIONS,
			});
		const shouldAutoApply =
			(Boolean(autoApply) || mutationPermission === "direct_mutation") &&
			!isDestructiveOperationList(generatedPayload.operations);
		let previewBundle: unknown;
		let applied: AnyRecord;
		try {
			applied = raw.typedPlan
				? await storage.withCampaignPreview(campaignSlug, async () => {
						signal?.throwIfAborted();
						let result: AnyRecord = {};
						let offset = 0;
						for (const group of normalizedGroups) {
							signal?.throwIfAborted();
							const operations = generatedPayload.operations.slice(
								offset,
								offset + group.length,
							);
							const current = await executeOperations({
								...generatedPayload,
								operations,
							});
							if (Array.isArray(current.warnings) && current.warnings.length) {
								return current;
							}
							result =
								normalizedGroups.length === 1
									? current
									: {
											customBestiaryChange:
												current.customBestiaryChange ||
												result?.customBestiaryChange,
											randomTablesChange:
												current.randomTablesChange ||
												result?.randomTablesChange,
											encounterTemplatesChange:
												current.encounterTemplatesChange ||
												result?.encounterTemplatesChange,
										};
							offset += group.length;
						}
						signal?.throwIfAborted();
						previewBundle =
							campaignSlug === "bestiary"
								? beforeApplyBundle
								: await storage.exportCampaignBundle(campaignSlug);
						return result;
					})
				: await executeOperations();
		} catch (error) {
			if ((error as { code?: unknown })?.code === "AI_PLAN_INVALID") {
				warnings.push((error as Error).message);
				if (error instanceof MissingBestiaryCreature) {
					missingCreature = error;
					break;
				}
				continue;
			}
			throw error;
		}
		if (raw.typedPlan && Array.isArray(applied.warnings) && applied.warnings.length) {
			warnings.push(...(applied.warnings as string[]));
			continue;
		}
		if (raw.typedPlan) signal?.throwIfAborted();
		const resolvedSessionFileName = asText(
			applied.renamedSessionFile ||
				applied.createdSessionFile ||
				effectiveSessionFileName,
		);
		const cardResponsePath = buildActionHistoryPath(
			campaignSlug,
			resolvedSessionFileName,
			effectiveEncounterId,
		);
		const customChange = isObject(applied.customBestiaryChange)
			? applied.customBestiaryChange
			: undefined;
		const randomTableChange = isObject(applied.randomTablesChange)
			? applied.randomTablesChange
			: undefined;
		const encounterTemplateChange = isObject(applied.encounterTemplatesChange)
			? applied.encounterTemplatesChange
			: undefined;
		const extraChangeResources = [
			...(customChange?.hasChanges
				? buildCustomMonsterChangeResources(
						customChange.before,
						customChange.after,
					)
				: []),
			...(randomTableChange?.hasChanges
				? buildRandomTableResourcesFallback(
						buildRandomTableChangeResources,
						randomTableChange.before,
						randomTableChange.after,
					)
				: []),
			...(encounterTemplateChange?.hasChanges
				? buildEncounterTemplateResourcesFallback(
						buildEncounterTemplateChangeResources,
						encounterTemplateChange.before,
						encounterTemplateChange.after,
					)
				: []),
		];
		const historyContext = buildActionHistoryContext({
			payload: generatedPayload,
			responsePath: cardResponsePath,
			modelName,
			language,
			title,
			sceneId: effectiveSceneId,
			simplifiedNotes,
			historyWriter,
		});

		let aiResponse: AnyRecord | null =
			shouldAutoApply && !raw.typedPlan
				? await historyWriter.saveParsed({
						beforeApplyBundle,
						generatedContent: generatedPayload,
						path: cardResponsePath,
						type: "chat-action",
						modelName,
						language,
						userInstructions: title,
						requestSnapshot: historyContext.requestSnapshot,
						retryPayload: raw.typedPlan
							? { ...generatedPayload, chatActionCardId: cardId }
							: generatedPayload,
						extraChangeResources,
					})
				: await historyWriter.saveDraftParsed({
						beforeApplyBundle,
						...(previewBundle ? { previewBundle } : {}),
						generatedContent: generatedPayload,
						path: cardResponsePath,
						type: "chat-action",
						modelName,
						language,
						userInstructions: title,
						requestSnapshot: historyContext.requestSnapshot,
						retryPayload: raw.typedPlan
							? { ...generatedPayload, chatActionCardId: cardId }
							: generatedPayload,
						extraChangeResources,
					});

		const aiChanges = isObject(aiResponse?.changes) ? aiResponse.changes : undefined;
		const resources = (Array.isArray(aiChanges?.resources)
			? aiChanges.resources
			: []) as AnyRecord[];
		if (resources.length === 0) {
			if (Array.isArray(applied.warnings) && applied.warnings.length > 0) {
				warnings.push(...(applied.warnings as string[]));
			} else {
				warnings.push(
					isUk
						? `Дія «${title}» не внесла змін у кампанію.`
						: `Action "${title}" made no changes to the campaign.`,
				);
			}
			continue;
		}
		let updated = applied.updated;
		if (raw.typedPlan && shouldAutoApply) {
			const restored = await restoreAiResponseSnapshot(aiResponse, "after", {
				expectedCampaignSlug: campaignSlug,
			});
			aiResponse = restored.response;
			updated = restored.updated;
		}

		const cardSessionFileName =
			createsNewSession && !shouldAutoApply ? "" : resolvedSessionFileName;
		const preview = formatDiffResourcesForPreview(resources, language);
		const card = {
			id: cardId,
			type: raw.kind === "atomic" ? "atomic" : "diff",
			title,
			...(raw.subtitle ? { subtitle: asText(raw.subtitle) } : {}),
			...(raw.description ? { description: asText(raw.description) } : {}),
			...(raw.targetEntity ? { targetEntity: asText(raw.targetEntity) } : {}),
			...(raw.targetType ? { targetType: asText(raw.targetType) } : {}),
			...(cardSessionFileName
				? { targetSessionFileName: cardSessionFileName }
				: {}),
			...(preview.stats.length > 0 ? { stats: preview.stats } : {}),
			status: shouldAutoApply ? "applied" : "pending",
			diffSnippet: preview.diffSnippet,
			diffResources: resources,
			operations: generatedPayload.operations,
			...(raw.typedPlan ? { chatPlanVersion: 1 } : {}),
			...(aiResponse?.id ? { aiResponseId: String(aiResponse.id) } : {}),
			...(shouldAutoApply ? { appliedAt: Date.now() } : {}),
		};

		actionCards.push(card);
		if (shouldAutoApply) {
			appliedActionIds.push(cardId);
			if (updated) lastUpdated = updated;
			for (const t of extractChangedEntityTypes(resources)) {
				changedEntityTypesSet.add(t);
			}
		}
	}

	return {
		actionCards,
		updated: lastUpdated,
		appliedActionIds,
		changedEntityTypes: Array.from(changedEntityTypesSet),
		warnings,
		...(missingCreature ? { missingCreature } : {}),
	};
}

function assertActionCardMatchesResponse(actionCard: AnyRecord, entry: AnyRecord): void {
	const entryRetry = isObject(entry?.retryPayload) ? entry.retryPayload : undefined;
	const linkedCardId = asText(entryRetry?.chatActionCardId);
	const cardId = asText(actionCard?.id);
	if (linkedCardId && cardId && linkedCardId !== cardId) {
		const error = new Error("The linked AI plan does not match this action card.") as HttpError;
		error.status = 409;
		throw error;
	}
	if (actionCard?.chatPlanVersion === 1 && !linkedCardId) {
		const cardResources = Array.isArray(actionCard.diffResources)
			? (actionCard.diffResources as AnyRecord[])
			: [];
		const entryChanges = isObject(entry?.changes) ? entry.changes : undefined;
		const entryResources = Array.isArray(entryChanges?.resources)
			? (entryChanges.resources as AnyRecord[])
			: [];
		if (cardResources.length > 0) {
			const cardKeys = new Set(
				cardResources.map((r) => `${String(r?.kind || "")}:${String(r?.id || "")}`),
			);
			const entryKeys = new Set(
				entryResources.map((r) => `${String(r?.kind || "")}:${String(r?.id || "")}`),
			);
			const sameShape =
				cardKeys.size > 0 &&
				cardKeys.size === entryKeys.size &&
				[...cardKeys].every((k) => entryKeys.has(k));
			if (!sameShape) {
				const error = new Error("The saved AI plan is unavailable.") as HttpError;
				error.status = 409;
				throw error;
			}
		}
	}
}

export async function applyChatActionCard(
	{
		storage,
		applyAiOperations,
		historyWriter,
		buildCustomMonsterChangeResources,
		buildRandomTableChangeResources,
		buildEncounterTemplateChangeResources,
		validateAiGeneratedContent,
		restoreAiResponseSnapshot,
	}: Omit<ChatActionDeps, "fillCurrentTargetIds" | "applyMentionsToGeneratedContent">,
	{
		actionCard,
		campaignSlug,
		sessionFileName = "",
		encounterId = null,
		sceneId = null,
		modelName = "",
		language = "uk",
		simplifiedNotes = false,
		useDraftSnapshot = false,
	}: {
		actionCard: AnyRecord;
		campaignSlug: string;
		sessionFileName?: string;
		encounterId?: unknown;
		sceneId?: unknown;
		modelName?: unknown;
		language?: unknown;
		simplifiedNotes?: boolean;
		useDraftSnapshot?: boolean;
	},
) {
	if (
		(useDraftSnapshot || actionCard?.chatPlanVersion === 1) &&
		actionCard?.aiResponseId &&
		typeof restoreAiResponseSnapshot === "function"
	) {
		const responses = await storage.readAiResponses(campaignSlug);
		const entry = (Array.isArray(responses) ? responses : []).find(
			(item) => String(item?.id ?? "") === String(actionCard.aiResponseId),
		) as AnyRecord | undefined;
		if (entry) {
			assertActionCardMatchesResponse(actionCard, entry);
			const restored = await restoreAiResponseSnapshot(entry, "after", {
				expectedCampaignSlug: campaignSlug,
			});
			const restoredChanges = isObject(restored?.response?.changes)
				? (restored.response.changes as AnyRecord)
				: undefined;
			const entryChanges = isObject(entry?.changes) ? entry.changes : undefined;
			const resources = (restoredChanges?.resources ||
				entryChanges?.resources ||
				[]) as AnyRecord[];
			const preview = formatDiffResourcesForPreview(resources, language);
			const entryPath = isObject(entry?.path) ? entry.path : undefined;
			const nextCard = {
				...actionCard,
				status: "applied",
				appliedAt:
					Date.parse(String(restored?.response?.appliedAt || "")) || Date.now(),
				...(entryPath?.session
					? { targetSessionFileName: String(entryPath.session) }
					: {}),
				...(entry?.id ? { aiResponseId: String(entry.id) } : {}),
				...(preview.stats.length > 0 ? { stats: preview.stats } : {}),
				...(resources.length > 0
					? { diffSnippet: preview.diffSnippet, diffResources: resources }
					: {}),
			};
			return {
				actionCard: nextCard,
				updated: restored?.updated || null,
				aiResponse: restored?.response || entry,
				changedEntityTypes: extractChangedEntityTypes(resources),
			};
		}
	}
	if (actionCard?.chatPlanVersion === 1) {
		const error = new Error("The saved AI plan is unavailable.") as HttpError;
		error.status = 409;
		throw error;
	}

	if (
		!Array.isArray(actionCard?.operations) ||
		actionCard.operations.length === 0
	) {
		const error = new Error(
			"Action card has no executable operations.",
		) as HttpError;
		error.status = 400;
		throw error;
	}

	const createsNewSession = hasCreateSessionOperation(actionCard.operations);
	const effectiveSessionFileName = createsNewSession
		? ""
		: asText(actionCard?.targetSessionFileName || sessionFileName);
	const effectiveEncounterId = createsNewSession ? null : encounterId;
	const effectiveSceneId = createsNewSession ? null : sceneId;
	const targetSessionData =
		!createsNewSession &&
		effectiveSessionFileName &&
		campaignSlug !== "bestiary" &&
		typeof storage.readSession === "function"
			? await storage
					.readSession(campaignSlug, effectiveSessionFileName)
					.catch(() => null)
			: null;
	const normalizedOperations = normalizeActionOperationsForExecution(
		actionCard.operations,
		{
			sessionData: targetSessionData,
			sceneId: effectiveSceneId,
			language,
		},
	);
	const payload = {
		version: 2,
		operations: normalizedOperations,
		language,
	};
	const validation = validateAiGeneratedContent(payload, {
		type: "campaign",
		requireExplicitEntityScope: false,
	});
	if (!validation.valid) {
		const error = new Error("Action operations are invalid.") as HttpError;
		error.status = 400;
		error.details = validation.errors;
		throw error;
	}

	const beforeApplyBundle =
		campaignSlug === "bestiary"
			? {
					meta: { slug: "bestiary", name: "Bestiary" },
					sessions: [],
					entities: {},
					aiResponses: [],
				}
			: await storage.exportCampaignBundle(campaignSlug);
	const applied = await applyAiOperations({
		payload,
		campaignSlug,
		sessionFile: effectiveSessionFileName || null,
		encounterId: effectiveEncounterId ?? null,
		entityScope:
			campaignSlug === "bestiary"
				? "custom-bestiary"
				: createsNewSession || effectiveSessionFileName
					? "mixed"
					: "campaign",
		simplifiedNotes: Boolean(simplifiedNotes),
		permissions: FULL_PERMISSIONS,
	});
	const finalSessionFileName = asText(
		applied.createdSessionFile || effectiveSessionFileName,
	);
	const responsePath = buildActionHistoryPath(
		campaignSlug,
		finalSessionFileName,
		effectiveEncounterId,
	);
	const customChange = isObject(applied.customBestiaryChange)
		? applied.customBestiaryChange
		: undefined;
	const randomTableChange = isObject(applied.randomTablesChange)
		? applied.randomTablesChange
		: undefined;
	const encounterTemplateChange = isObject(applied.encounterTemplatesChange)
		? applied.encounterTemplatesChange
		: undefined;
	const extraChangeResources = [
		...(customChange?.hasChanges
			? buildCustomMonsterChangeResources(customChange.before, customChange.after)
			: []),
		...(randomTableChange?.hasChanges
			? buildRandomTableResourcesFallback(
					buildRandomTableChangeResources,
					randomTableChange.before,
					randomTableChange.after,
				)
			: []),
		...(encounterTemplateChange?.hasChanges
			? buildEncounterTemplateResourcesFallback(
					buildEncounterTemplateChangeResources,
					encounterTemplateChange.before,
					encounterTemplateChange.after,
				)
			: []),
	];
	const fallbackActionTitle = isUkrainianLanguage(language)
		? "Дія асистента"
		: "Assistant action";
	const historyContext = buildActionHistoryContext({
		payload,
		responsePath,
		modelName,
		language,
		title: String(actionCard.title || fallbackActionTitle),
		sceneId: effectiveSceneId,
		simplifiedNotes,
		historyWriter,
	});
	const aiResponse = await historyWriter.saveParsed({
		beforeApplyBundle,
		generatedContent: payload,
		path: responsePath,
		type: "chat-action",
		modelName,
		language,
		userInstructions: actionCard.title || fallbackActionTitle,
		requestSnapshot: historyContext.requestSnapshot,
		retryPayload: payload,
		extraChangeResources,
	});
	const aiChanges = isObject(aiResponse?.changes) ? aiResponse.changes : undefined;
	const resources = (Array.isArray(aiChanges?.resources)
		? aiChanges.resources
		: []) as AnyRecord[];
	const preview = formatDiffResourcesForPreview(resources, language);
	const nextCard = {
		...actionCard,
		status: "applied",
		appliedAt: Date.now(),
		...(finalSessionFileName
			? { targetSessionFileName: finalSessionFileName }
			: {}),
		...(aiResponse?.id ? { aiResponseId: String(aiResponse.id) } : {}),
		...(preview.stats.length > 0 ? { stats: preview.stats } : {}),
		...(resources.length > 0
			? { diffSnippet: preview.diffSnippet, diffResources: resources }
			: {}),
	};

	return {
		actionCard: nextCard,
		updated: applied.updated || null,
		aiResponse,
		changedEntityTypes: extractChangedEntityTypes(resources),
	};
}

export async function undoChatActionCard(
	{
		storage,
		restoreAiResponseSnapshot,
	}: {
		storage: Pick<SqliteStorage, "readAiResponses">;
		restoreAiResponseSnapshot: (
			entry: AnyRecord,
			side: "before" | "after",
			options?: { resourceIds?: unknown; expectedCampaignSlug?: string },
		) => Promise<{ response: AnyRecord | null; updated?: unknown; [key: string]: unknown }>;
	},
	{
		actionCard,
		campaignSlug,
	}: { actionCard: AnyRecord; campaignSlug: string },
) {
	const responseId = asText(actionCard?.aiResponseId);
	if (!responseId) {
		const error = new Error(
			"Action card has no linked AI history record to undo.",
		) as HttpError;
		error.status = 400;
		throw error;
	}
	const responses = await storage.readAiResponses(campaignSlug);
	const entry = (Array.isArray(responses) ? responses : []).find(
		(item) => String(item?.id ?? "") === responseId,
	) as AnyRecord | undefined;
	if (!entry) {
		const error = new Error(
			"AI history entry for this action was not found.",
		) as HttpError;
		error.status = 404;
		throw error;
	}
	assertActionCardMatchesResponse(actionCard, entry);
	const restored = await restoreAiResponseSnapshot(entry, "before", {
		expectedCampaignSlug: campaignSlug,
	});
	const entryChanges = isObject(entry?.changes) ? entry.changes : undefined;
	const resources = (Array.isArray(entryChanges?.resources)
		? entryChanges.resources
		: []) as AnyRecord[];
	const nextCard = {
		...actionCard,
		status: "undone",
		appliedAt: null,
	};
	return {
		actionCard: nextCard,
		updated: restored?.updated || null,
		aiResponse: restored?.response || null,
		changedEntityTypes: extractChangedEntityTypes(resources),
	};
}

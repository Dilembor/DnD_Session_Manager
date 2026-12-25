import { MissingBestiaryCreature } from "../domain/missingBestiaryCreature.ts";
import { askAboutCreature, type SuggestMonsters } from "./bestiaryClarification.ts";
import type { Content, FunctionCall, FunctionDeclaration, Part } from "@google/generative-ai";
import {
	getChatToolDeclarations,
	resolveChatToolCall,
} from "../domain/chatToolContracts.ts";
import {
	stripMonsterOnlyTags,
} from "../domain/creatureTextTags.ts";

const MAX_TOOL_ROUNDS = 12;
const MAX_TOOL_RETRIES = 4;
const MAX_PLAN_STEPS = 100;

type AnyRecord = Record<string, unknown>;

interface ToolGateway {
	generateChatToolTurn(input: {
		modelName: string;
		systemInstruction?: string;
		declarations: FunctionDeclaration[];
		contents: Content[];
		signal?: AbortSignal;
		stream?: boolean;
		onText?: (text: string) => void;
	}): Promise<Content>;
}

interface ResolvedToolCall {
	operation?: AnyRecord;
	section?: string;
	searchNotes?: { query: string; scope: string };
	sessionFileName?: string;
}

function readWorkspaceSection(workspace: AnyRecord, section: string): unknown {
	const campaign = workspace.campaign as AnyRecord | undefined;
	switch (section) {
		case "session":
			return workspace.currentSession;
		case "characters":
			return campaign?.characters;
		case "npcs":
			return campaign?.npcs;
		case "locations":
			return campaign?.locations;
		case "bestiary":
			return workspace.customBestiary;
		case "randomTables":
			return workspace.randomTablesFull ?? workspace.randomTables;
		case "encounterTemplates":
			return workspace.encounterTemplatesFull ?? workspace.encounterTemplates;
		default:
			return workspace[section];
	}
}

function searchVisibleNotes(
	workspace: AnyRecord,
	{ query, scope }: { query: string; scope: string },
) {
	const campaign = workspace.campaign as AnyRecord | undefined;
	const currentSession = workspace.currentSession as AnyRecord | undefined;
	const sessionData = currentSession?.data as AnyRecord | undefined;
	const scenes = Array.isArray(sessionData?.scenes)
		? (sessionData.scenes as AnyRecord[])
		: [];
	const groups: Array<{ notes: unknown; ownerId?: string }> =
		scope === "campaign"
			? [{ notes: campaign?.notes }]
			: scope === "session"
				? [
						{
							notes: sessionData?.notes,
							ownerId: currentSession?.fileName as string | undefined,
						},
					]
				: scenes.map((scene) => ({
						notes: scene.notes,
						ownerId: scene?.id == null ? undefined : String(scene.id),
					}));
	const needle = query.trim().toLocaleLowerCase();
	const results: Array<{
		scope: string;
		ownerId?: string;
		noteId: string;
		title: string;
		text: string;
	}> = [];
	for (const { notes, ownerId } of groups) {
		for (const note of Array.isArray(notes) ? (notes as AnyRecord[]) : []) {
			if (note?.id == null || note._aiIgnored) continue;
			const title = String(note.title ?? "");
			const text = String(note.text ?? "");
			if (
				!title.toLocaleLowerCase().includes(needle) &&
				!text.toLocaleLowerCase().includes(needle)
			) {
				continue;
			}
			results.push({ scope, ownerId, noteId: String(note.id), title, text });
			if (results.length === 20) return results;
		}
	}
	return results;
}

function targetsExistingSession(operation: AnyRecord): boolean {
	if (
		(operation.op === "create" && operation.entity === "session") ||
		operation.sessionClientId
	) {
		return false;
	}
	if (
		[
			"session",
			"scene",
			"encounter",
			"encounter-creature",
			"encounter-board",
			"encounter-phase",
			"encounter-tile",
			"encounter-tracker",
			"encounter-combat-state",
		].includes(String(operation.entity || ""))
	) {
		return true;
	}
	if (operation.scope === "session") return true;
	return (
		operation.op === "moveScope" &&
		(operation.from === "session" || operation.to === "session")
	);
}

function validateReferences(
	operation: AnyRecord,
	created: Map<string, { entity: unknown; scope: unknown }>,
	lookup: Map<string, { entity: unknown; scope: unknown }> = created,
): void {
	const { clientId, targetClientId, sessionClientId, entity, scope } =
		operation;
	if (
		sessionClientId &&
		(scope === "campaign" ||
			lookup.get(String(sessionClientId))?.entity !== "session")
	) {
		throw new Error(`Invalid session reference to ${String(sessionClientId)}.`);
	}
	if (targetClientId) {
		const target = lookup.get(String(targetClientId));
		if (!target || target.entity !== entity || (scope && scope !== target.scope)) {
			throw new Error(`Invalid reference to ${String(targetClientId)}.`);
		}
	}
	const opData = (operation.data as AnyRecord | undefined) || {};
	const opPatch = (operation.patch as AnyRecord | undefined) || {};
	const { encounterId, encounterClientId } = (operation.data ||
		operation.patch ||
		{}) as AnyRecord;
	if (encounterId && encounterClientId) {
		throw new Error("Supply one scene encounter reference.");
	}
	if (
		encounterClientId &&
		lookup.get(String(encounterClientId))?.entity !== "encounter"
	) {
		throw new Error(
			`Invalid encounter reference to ${String(encounterClientId)}.`,
		);
	}
	const opEncounterClientId = operation.encounterClientId;
	if (
		opEncounterClientId &&
		lookup.get(String(opEncounterClientId))?.entity !== "encounter"
	) {
		throw new Error(
			`Invalid encounter reference to ${String(opEncounterClientId)}.`,
		);
	}
	const validateTileEntityRef = (rawTile: AnyRecord) => {
		const entityClientId = rawTile.entityClientId;
		if (!entityClientId) return;
		const ref = lookup.get(String(entityClientId));
		const expected =
			rawTile.kind === "npc"
				? "npc"
				: rawTile.kind === "characters"
					? "character"
					: rawTile.kind === "locations"
						? "location"
						: "";
		if (!ref || (expected && ref.entity !== expected)) {
			throw new Error(`Invalid tile entity reference to ${String(entityClientId)}.`);
		}
	};
	if (operation.entity === "encounter-tile") {
		validateTileEntityRef(opPatch);
	}
	if (
		operation.entity === "encounter" &&
		opData.board &&
		typeof opData.board === "object" &&
		Array.isArray((opData.board as AnyRecord).tiles)
	) {
		for (const rawTile of (opData.board as AnyRecord).tiles as AnyRecord[]) {
			if (rawTile && typeof rawTile === "object") validateTileEntityRef(rawTile);
		}
	}
	const { sceneId, sceneClientId } = opData;
	if (sceneId || sceneClientId) {
		if (!clientId || (sceneId && sceneClientId)) {
			throw new Error(
				"A linked encounter needs a clientId and one scene reference.",
			);
		}
		if (
			sceneClientId &&
			lookup.get(String(sceneClientId))?.entity !== "scene"
		) {
			throw new Error(`Invalid scene reference to ${String(sceneClientId)}.`);
		}
	}
	const monsters = ((operation.data || operation.patch) as AnyRecord | undefined)
		?.monsters;
	for (const participant of Array.isArray(monsters)
		? (monsters as AnyRecord[])
		: []) {
		const { instanceId, npcId, npcClientId, monsterName, bestiaryId } =
			participant;
		if (
			instanceId === undefined &&
			(npcId || npcClientId) &&
			((!String(monsterName || "").trim() &&
				!String(bestiaryId || "").trim()) ||
				(npcId && npcClientId))
		) {
			throw new Error(
				"An NPC participant needs one NPC reference and a Bestiary stat block.",
			);
		}
		if (instanceId !== undefined && npcId && npcClientId) {
			throw new Error(
				"An NPC participant cannot combine npcId and npcClientId.",
			);
		}
		if (npcClientId) {
			const npc = lookup.get(String(npcClientId));
			if (!npc || npc.entity !== "npc") {
				throw new Error(`Invalid NPC reference to ${String(npcClientId)}.`);
			}
		}
	}
	if (clientId) {
		const id = String(clientId);
		if (created.has(id)) {
			throw new Error(`Duplicate result reference ${id}.`);
		}
		created.set(id, { entity, scope });
	}
}

function normalizeResolutionResult(raw: unknown): {
	status: string;
	sources: string[];
} {
	if (typeof raw === "boolean") {
		return raw
			? { status: "ok", sources: [] }
			: { status: "not_found", sources: [] };
	}
	if (raw && typeof raw === "object") {
		const record = raw as { status?: unknown; sources?: unknown };
		if (typeof record.status === "string") {
			return {
				status: record.status,
				sources: Array.isArray(record.sources)
					? (record.sources as string[])
					: [],
			};
		}
	}
	return { status: raw ? "ok" : "not_found", sources: [] };
}

type ResolveBestiaryMonsterFn = (
	name: string,
	source: string,
	bestiaryId?: string,
) => Promise<unknown>;

async function validateBatchBestiaryMonsters(
	resolved: ResolvedToolCall[],
	createdMonsters: Map<string, string>,
	resolveBestiaryMonster?: ResolveBestiaryMonsterFn,
	rulesEdition?: string,
): Promise<Map<string, string>> {
	const batchMonsters = new Map(createdMonsters);
	const editionHint = rulesEdition
		? ` Prefer ${rulesEdition === "5e" ? "MM" : "XMM"} for D&D ${rulesEdition} when available.`
		: "";
	for (const { operation } of resolved) {
		if (!operation) continue;
		if (operation.entity === "monster" && operation.op === "create") {
			const name = String(
				(operation.data as AnyRecord | undefined)?.name || "",
			).trim();
			if (name) batchMonsters.set(name.toLowerCase(), name);
			continue;
		}
		if (operation.entity === "monster" && operation.op === "update") {
			const name = String(
				(operation.patch as AnyRecord | undefined)?.name || "",
			).trim();
			if (name) batchMonsters.set(name.toLowerCase(), name);
			continue;
		}
		const monsters = ((operation.data || operation.patch) as
			| AnyRecord
			| undefined)?.monsters;
		const bestiaryTileRefs: AnyRecord[] = [];
		if (
			operation.entity === "encounter-tile" &&
			(operation.patch as AnyRecord | undefined)?.kind === "bestiary" &&
			(operation.patch as AnyRecord | undefined)?.action === "add"
		) {
			bestiaryTileRefs.push(operation.patch as AnyRecord);
		}
		if (
			operation.entity === "encounter" &&
			operation.op === "create" &&
			(operation.data as AnyRecord | undefined)?.board &&
			typeof (operation.data as AnyRecord).board === "object"
		) {
			const tiles = ((operation.data as AnyRecord).board as AnyRecord).tiles;
			if (Array.isArray(tiles)) {
				for (const tile of tiles as AnyRecord[]) {
					if (tile && tile.kind === "bestiary") bestiaryTileRefs.push(tile);
				}
			}
		}
		if (
			bestiaryTileRefs.length > 0 ||
			(operation.entity === "encounter" &&
				(operation.op === "create" || operation.op === "update"))
		) {
			const refsToCheck = [
				...(Array.isArray(monsters) ? (monsters as AnyRecord[]) : []),
				...bestiaryTileRefs,
			];
			for (const p of refsToCheck) {
				if (p.instanceId !== undefined) continue;
				const lookupName = String(p.monsterName || p.name || "").trim();
				const bestiaryId = String(p.bestiaryId ?? "").trim();
				const source =
					typeof p.source === "string" ? p.source.trim().toUpperCase() : "";
				if (!lookupName && !bestiaryId) continue;
				if (bestiaryId) {
					if (source && source !== "CUSTOM") {
						throw new Error("bestiaryId can only be used with source CUSTOM.");
					}
					if (typeof resolveBestiaryMonster === "function") {
						const resolution = normalizeResolutionResult(
							await resolveBestiaryMonster(lookupName, "CUSTOM", bestiaryId),
						);
						if (resolution.status !== "ok") {
							throw new MissingBestiaryCreature(lookupName, "CUSTOM", bestiaryId);
						}
					}
					continue;
				}
				const inBatch =
					(!source || source === "CUSTOM") &&
					batchMonsters.has(lookupName.toLowerCase());
				if (source === "CUSTOM" && inBatch) continue;
				if (typeof resolveBestiaryMonster !== "function") continue;
				const resolution = normalizeResolutionResult(
					await resolveBestiaryMonster(lookupName, source),
				);
				const allSources = inBatch
					? Array.from(new Set(["CUSTOM", ...resolution.sources]))
					: resolution.sources;
				if (!source && allSources.length > 1) {
					throw new Error(
						`Ambiguous Bestiary monster "${lookupName}": multiple sources exist (${allSources.join(", ")}). Specify source (or bestiaryId for a CUSTOM monster).${editionHint}`,
					);
				}
				if (inBatch) continue;
				if (resolution.status === "ambiguous") {
					throw new Error(
						`Ambiguous Bestiary monster "${lookupName}": multiple sources exist (${resolution.sources.join(", ")}). Specify source (or bestiaryId for a CUSTOM monster).${editionHint}`,
					);
				}
				if (resolution.status !== "ok") {
					throw new MissingBestiaryCreature(lookupName, source);
				}
			}
		}
	}
	return batchMonsters;
}

function resolveAvailableSessionMatch(
	requestedFileName: string,
	availableSessions: Array<{ fileName?: unknown; name?: unknown; id?: unknown }>,
): string {
	const raw = requestedFileName.trim();
	if (!raw) return "";
	const exact = availableSessions.find(({ fileName }) => fileName === raw);
	if (exact?.fileName) return String(exact.fileName);

	const withJson = raw.toLowerCase().endsWith(".json") ? raw : `${raw}.json`;
	const jsonMatch = availableSessions.find(
		({ fileName }) => String(fileName || "").toLowerCase() === withJson.toLowerCase(),
	);
	if (jsonMatch?.fileName) return String(jsonMatch.fileName);

	const needle = raw.toLowerCase();
	const byIdOrName = availableSessions.filter(
		({ id, name }) =>
			(id != null && String(id).trim().toLowerCase() === needle) ||
			String(name || "").trim().toLowerCase() === needle,
	);
	if (byIdOrName.length === 1 && byIdOrName[0]?.fileName) {
		return String(byIdOrName[0].fileName);
	}
	return "";
}

function prepareBatchOperationReferences(
	resolved: ResolvedToolCall[],
	roundCreated: Map<string, { entity: unknown; scope: unknown }>,
): Map<string, { entity: unknown; scope: unknown }> {
	const lookup = new Map(roundCreated);
	const batchIds = new Set<string>(roundCreated.keys());
	let autoIdx = 1;
	const allocateEncounterClientId = () => {
		while (batchIds.has(`enc-auto-${autoIdx}`)) {
			autoIdx += 1;
		}
		const id = `enc-auto-${autoIdx}`;
		batchIds.add(id);
		return id;
	};
	for (const item of resolved) {
		const op = item.operation;
		if (!op) continue;
		if (
			op.op === "create" &&
			op.entity === "encounter" &&
			!String(op.clientId ?? "").trim()
		) {
			op.clientId = allocateEncounterClientId();
		}
		const clientId = op.clientId ? String(op.clientId) : "";
		if (clientId) {
			if (batchIds.has(clientId) && lookup.has(clientId)) {
				throw new Error(`Duplicate result reference ${clientId}.`);
			}
			batchIds.add(clientId);
			lookup.set(clientId, { entity: op.entity, scope: op.scope });
		}
	}
	return lookup;
}

function sanitizeNonMonsterTagArgs(call: FunctionCall, language: string): FunctionCall {
	const nonMonster =
		typeof call.name === "string" &&
		call.name !== "create_monster" &&
		call.name !== "update_monster" &&
		call.name !== "update_encounter_creature";
	if (!nonMonster) return call;
	return {
		...call,
		args: stripMonsterOnlyTags(call.args, language) as Record<string, unknown>,
	};
}

export async function runChatToolTurn({
	gateway,
	modelName,
	systemInstruction,
	userPrompt,
	attachmentParts,
	workspace = {},
	bestiaryOnly,
	signal,
	onStreamEvent,
	language,
	rulesEdition,
	readSelectedSession,
	resolveBestiaryMonster,
	suggestBestiaryMonsters,
}: {
	gateway: ToolGateway;
	modelName: string;
	systemInstruction?: string;
	userPrompt: string;
	attachmentParts: Part[];
	workspace: AnyRecord;
	bestiaryOnly?: boolean;
	signal?: AbortSignal;
	onStreamEvent?: (event: { type: string; [key: string]: unknown }) => void;
	language?: unknown;
	rulesEdition?: string;
	readSelectedSession?: (fileName: string) => Promise<unknown>;
	resolveBestiaryMonster?: ResolveBestiaryMonsterFn;
	suggestBestiaryMonsters?: SuggestMonsters;
}) {
	const declarations = getChatToolDeclarations(
		Boolean(bestiaryOnly),
	) as unknown as FunctionDeclaration[];
	const contents: Content[] = [
		{ role: "user", parts: [{ text: userPrompt }, ...attachmentParts] },
	];
	const operations: AnyRecord[] = [];
	const created = new Map<string, { entity: unknown; scope: unknown }>();
	const createdMonsters = new Map<string, string>();
	let correction: { message: string } | undefined;
	let retries = 0;
	let targetSessionFileName = "";
	let selectedWorkspace = workspace;
	let lastNonThoughtText = "";
	const isUk = String(language).toLowerCase().startsWith("uk");
	const cleanLang = String(language || "uk");

	for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
		signal?.throwIfAborted();
		const content = await gateway.generateChatToolTurn({
			modelName,
			systemInstruction,
			declarations,
			contents,
			signal,
			stream: typeof onStreamEvent === "function",
			onText: text => {
				if (correction || operations.length || /^\s*[{\[`]/.test(text)) return;
				onStreamEvent?.({
					type: "delta",
					text: stripMonsterOnlyTags(text, cleanLang),
					replyComplete: false,
				});
			},
		});
		const parts = content.parts || [];
		const roundText = parts
			.filter((part) => !(part as { thought?: boolean }).thought)
			.map((part) => part.text || "")
			.join("")
			.trim();
		if (roundText) lastNonThoughtText = roundText;
		const calls: FunctionCall[] = parts.flatMap((part) =>
			part.functionCall ? [part.functionCall] : [],
		);
		if (correction && calls.length === 0) {
			onStreamEvent?.({
				type: "delta",
				text: correction.message,
				replyComplete: true,
			});
			return { chatTitle: "", reply: correction.message, actions: [] };
		}
		if (calls.length === 0) {
			const reply = stripMonsterOnlyTags(
				roundText || lastNonThoughtText,
				cleanLang,
			);
			if (reply && operations.length === 0) {
				onStreamEvent?.({ type: "delta", text: reply, replyComplete: true });
			}
			return {
				chatTitle: "",
				reply:
					reply ||
					(operations.length &&
						(isUk
							? "План змін передано на перевірку."
							: "The proposed changes were sent for validation.")) ||
					"",
				actions: operations.length
					? [
							{
								kind: "diff" as const,
								typedPlan: true,
								operations,
								targetSessionFileName,
							},
						]
					: [],
			};
		}
		try {
			if (round === MAX_TOOL_ROUNDS) throw new Error("Too many tool rounds.");
			let roundCreated = new Map(created);
			let roundOperations = [...operations];
			let roundTargetSessionFileName = targetSessionFileName;
			let roundSelectedWorkspace = selectedWorkspace;
			let batchMonsters = new Map(createdMonsters);
			const responses: AnyRecord[] = [];

			try {
				let resolved: ResolvedToolCall[];
				try {
					resolved = calls.map(
						(call) =>
							resolveChatToolCall(
								call as unknown as Parameters<typeof resolveChatToolCall>[0],
								Boolean(bestiaryOnly),
							) as ResolvedToolCall,
					);
				} catch (firstResolveError) {
					const errMsg = (firstResolveError as Error).message;
					const exhausted = retries >= MAX_TOOL_RETRIES || round >= MAX_TOOL_ROUNDS - 1;
					if (exhausted && /monster-only tag/i.test(errMsg)) {
						resolved = calls.map(
							(call) =>
								resolveChatToolCall(
									sanitizeNonMonsterTagArgs(call, cleanLang) as unknown as Parameters<
										typeof resolveChatToolCall
									>[0],
									Boolean(bestiaryOnly),
								) as ResolvedToolCall,
						);
					} else {
						throw firstResolveError;
					}
				}
				const batchLookup = prepareBatchOperationReferences(
					resolved,
					roundCreated,
				);
				const metaWorkspace = workspace?.workspace as AnyRecord | undefined;
				const availableSessions = Array.isArray(metaWorkspace?.availableSessions)
					? (metaWorkspace.availableSessions as Array<{
							fileName?: unknown;
							name?: unknown;
							id?: unknown;
						}>)
					: [];
				const batchCreatesSession = resolved.some(
					({ operation }) =>
						operation?.entity === "session" && operation?.op === "create",
				);

				for (const {
					operation,
					section,
					searchNotes,
					sessionFileName,
				} of resolved) {
					if (searchNotes) {
						responses.push({
							notes: searchVisibleNotes(roundSelectedWorkspace, searchNotes),
						});
						continue;
					}
					if (sessionFileName !== undefined) {
						if (roundOperations.length || roundTargetSessionFileName) {
							throw new Error("Select a session once, before proposing changes.");
						}
						const matchedFile =
							metaWorkspace?.sessionFileName === sessionFileName
								? sessionFileName
								: resolveAvailableSessionMatch(
										sessionFileName,
										availableSessions,
									);
						if (!matchedFile) {
							const listHint =
								availableSessions.length > 0
									? ` Available sessions: ${availableSessions
											.map((s) => String(s.fileName || ""))
											.filter(Boolean)
											.join(", ")}.`
									: "";
							throw new Error(
								`This session is outside the available workspace.${listHint}`,
							);
						}
						roundTargetSessionFileName = matchedFile;
						const currentWorkspaceSession =
							workspace?.currentSession as AnyRecord | undefined;
						if (currentWorkspaceSession?.fileName !== matchedFile) {
							const currentSession = await readSelectedSession?.(matchedFile);
							roundSelectedWorkspace = {
								...(workspace || {}),
								currentSession,
								currentScene: undefined,
								currentEncounter: undefined,
							};
						}
						responses.push({ sessionFileName: matchedFile });
						continue;
					}
					if (!operation) {
						responses.push({
							section,
							data: section
								? (readWorkspaceSection(roundSelectedWorkspace, section) ?? null)
								: null,
						});
						continue;
					}
					if (roundOperations.length >= MAX_PLAN_STEPS) {
						throw new Error("Too many plan steps.");
					}
					if (
						operation.entity === "session" &&
						operation.op === "create" &&
						(roundTargetSessionFileName ||
							(!roundOperations.some(
								(step) => step.entity === "session" && step.op === "create",
							) &&
								roundOperations.some(targetsExistingSession)))
					) {
						throw new Error(
							"Create a new session before proposing its changes, and do not mix it with an existing session.",
						);
					}
					if (
						targetsExistingSession(operation) &&
						!batchCreatesSession &&
						!roundOperations.some(
							(step) => step.entity === "session" && step.op === "create",
						) &&
						!metaWorkspace?.sessionFileName &&
						!roundTargetSessionFileName &&
						(metaWorkspace?.viewType === "campaign" ||
							availableSessions.length > 0)
					) {
						if (availableSessions.length === 1 && availableSessions[0]?.fileName) {
							const autoFile = String(availableSessions[0].fileName);
							roundTargetSessionFileName = autoFile;
							const currentSession = await readSelectedSession?.(autoFile);
							roundSelectedWorkspace = {
								...(workspace || {}),
								currentSession,
								currentScene: undefined,
								currentEncounter: undefined,
							};
						} else if (availableSessions.length > 1) {
							throw new Error(
								`Multiple sessions exist in this campaign. Call select_plan_session first with one exact fileName (${availableSessions
									.map((s) => String(s.fileName || ""))
									.filter(Boolean)
									.join(", ")}), then propose your session changes.`,
							);
						} else if (metaWorkspace?.viewType === "campaign") {
							throw new Error(
								"This campaign has no sessions yet. Call create_session first (with a clientId) before creating scenes, encounters, or session entities.",
							);
						}
					}
					if (
						operation.op === "create" &&
						operation.entity === "encounter" &&
						(operation.data as AnyRecord | undefined)?.sceneId
					) {
						const reqSceneId = String(
							(operation.data as AnyRecord).sceneId,
						).trim();
						const scenesList = (
							(roundSelectedWorkspace.currentSession as AnyRecord | undefined)
								?.data as AnyRecord | undefined
						)?.scenes;
						if (Array.isArray(scenesList)) {
							const matchedScene = (scenesList as AnyRecord[]).find(
								(sc) => String(sc?.id ?? "") === reqSceneId,
							);
							if (
								matchedScene &&
								matchedScene.encounterId !== undefined &&
								matchedScene.encounterId !== null &&
								String(matchedScene.encounterId).trim() !== ""
							) {
								throw new Error(
									`Scene ${reqSceneId} already has linked encounter ${String(matchedScene.encounterId)}. Update that encounter with update_encounter, or create a new scene for a separate encounter.`,
								);
							}
						}
					}
					validateReferences(operation, roundCreated, batchLookup);
					roundOperations.push(operation);
					responses.push({ status: "proposed" });
				}
				batchMonsters = await validateBatchBestiaryMonsters(
					resolved, createdMonsters, resolveBestiaryMonster, rulesEdition,
				);
			} catch (error) {
				if (error instanceof MissingBestiaryCreature) {
					const question = await askAboutCreature(error, isUk, suggestBestiaryMonsters);
					onStreamEvent?.({ type: "delta", text: question.reply, replyComplete: true });
					return {
						...question,
						paused: {
							missing: error,
							actions: [{ kind: "diff", typedPlan: true, operations: roundOperations,
								targetSessionFileName: roundTargetSessionFileName }],
						},
					};
				}
				const errMsg = (error as Error).message;
				if (++retries > MAX_TOOL_RETRIES || round >= MAX_TOOL_ROUNDS - 1) {
					throw error;
				}
				correction = {
					message:
						(isUk
							? "Не вдалося виправити аргументи. "
							: "Could not correct arguments. ") + errMsg,
				};
				contents.push(content, {
					role: "user",
					parts: calls.map(({ name }) => ({
						functionResponse: {
							name,
							response: {
								error: errMsg,
								instruction:
									"This batch was not staged because of the error above. Fix the arguments or call read_workspace/select_plan_session/create_monster as needed and retry. Earlier accepted batches are retained.",
							},
						},
					})),
				});
				continue;
			}
			correction = undefined;
			created.clear();
			for (const [k, v] of roundCreated) {
				created.set(k, v);
			}
			operations.length = 0;
			operations.push(...roundOperations);
			targetSessionFileName = roundTargetSessionFileName;
			selectedWorkspace = roundSelectedWorkspace;
			createdMonsters.clear();
			for (const [key, value] of batchMonsters) {
				createdMonsters.set(key, value);
			}
			contents.push(content, {
				role: "user",
				parts: responses.map((response, index) => ({
					functionResponse: { name: calls[index].name, response },
				})),
			});
			if (operations.length) {
				onStreamEvent?.({ type: "status", phase: "preparing_actions" });
			}
		} catch (error) {
			const message = isUk
				? "Команди відхилено через некоректні аргументи або зв’язки."
				: "Tool calls were rejected because of invalid arguments or references.";
			const reply = `${message} ${(error as Error).message}`;
			onStreamEvent?.({ type: "delta", text: reply, replyComplete: true });
			return { chatTitle: "", reply, actions: [] };
		}
	}
	return { chatTitle: "", reply: "", actions: [] };
}

import type { Content, FunctionCall, FunctionDeclaration, Part } from "@google/generative-ai";
import {
	getChatToolDeclarations,
	resolveChatToolCall,
} from "../domain/chatToolContracts.ts";
import { stripMonsterOnlyTags } from "../domain/creatureTextTags.ts";

const MAX_TOOL_ROUNDS = 8;
const MAX_PLAN_STEPS = 64;

type AnyRecord = Record<string, unknown>;

interface ToolGateway {
	generateChatToolTurn(input: {
		modelName: string;
		systemInstruction?: string;
		declarations: FunctionDeclaration[];
		contents: Content[];
		signal?: AbortSignal;
		stream?: boolean;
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
		["session", "scene", "encounter", "encounter-creature"].includes(
			String(operation.entity || ""),
		)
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
): void {
	const { clientId, targetClientId, sessionClientId, entity, scope } =
		operation;
	if (
		sessionClientId &&
		(scope === "campaign" ||
			created.get(String(sessionClientId))?.entity !== "session")
	) {
		throw new Error(`Invalid session reference to ${String(sessionClientId)}.`);
	}
	if (targetClientId) {
		const target = created.get(String(targetClientId));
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
		created.get(String(encounterClientId))?.entity !== "encounter"
	) {
		throw new Error(
			`Invalid encounter reference to ${String(encounterClientId)}.`,
		);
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
			created.get(String(sceneClientId))?.entity !== "scene"
		) {
			throw new Error(`Invalid scene reference to ${String(sceneClientId)}.`);
		}
	}
	const monsters = ((operation.data || operation.patch) as AnyRecord | undefined)
		?.monsters;
	for (const participant of Array.isArray(monsters)
		? (monsters as AnyRecord[])
		: []) {
		const { npcId, npcClientId, monsterName, bestiaryId } = participant;
		if (
			(npcId || npcClientId) &&
			((!String(monsterName || "").trim() &&
				!String(bestiaryId || "").trim()) ||
				(npcId && npcClientId))
		) {
			throw new Error(
				"An NPC participant needs one NPC reference and a Bestiary stat block.",
			);
		}
		if (npcClientId) {
			const npc = created.get(String(npcClientId));
			if (npc?.entity !== "npc" || npc.scope !== "session") {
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
	void opPatch;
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
	listCustomBestiaryNames?: () => Promise<string[]>,
): Promise<Map<string, string>> {
	const batchMonsters = new Map(createdMonsters);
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
		if (
			operation.entity === "encounter" &&
			(operation.op === "create" || operation.op === "update")
		) {
			const monsters = ((operation.data || operation.patch) as
				| AnyRecord
				| undefined)?.monsters;
			for (const p of Array.isArray(monsters) ? (monsters as AnyRecord[]) : []) {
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
							throw new Error(
								`Bestiary stat block not found for custom monster ID ${bestiaryId}.`,
							);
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
						`Ambiguous Bestiary monster "${lookupName}": multiple sources exist (${allSources.join(", ")}). Specify source (or bestiaryId for a CUSTOM monster).`,
					);
				}
				if (inBatch) continue;
				if (resolution.status === "ambiguous") {
					throw new Error(
						`Ambiguous Bestiary monster "${lookupName}": multiple sources exist (${resolution.sources.join(", ")}). Specify source (or bestiaryId for a CUSTOM monster).`,
					);
				}
				if (resolution.status !== "ok") {
					const diskCustomNames =
						typeof listCustomBestiaryNames === "function"
							? await listCustomBestiaryNames()
							: [];
					const customNames = Array.from(
						new Set(
							[
								...batchMonsters.values(),
								...(Array.isArray(diskCustomNames) ? diskCustomNames : []),
							]
								.map((value) => String(value || "").trim())
								.filter(Boolean),
						),
					).slice(0, 25);
					const hint = customNames.length
						? ` Available custom monsters: ${customNames.join(", ")}.`
						: "";
					throw new Error(
						`Bestiary stat block not found for ${lookupName}. Set monsterName to an exact official English Bestiary name or exact custom monster name, and put any numbered/localized label in name.${hint}`,
					);
				}
			}
		}
	}
	return batchMonsters;
}

export async function runChatToolTurn({
	gateway,
	modelName,
	systemInstruction,
	userPrompt,
	attachmentParts,
	workspace,
	bestiaryOnly,
	signal,
	onStreamEvent,
	language,
	readSelectedSession,
	resolveBestiaryMonster,
	listCustomBestiaryNames,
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
	readSelectedSession?: (fileName: string) => Promise<unknown>;
	resolveBestiaryMonster?: ResolveBestiaryMonsterFn;
	listCustomBestiaryNames?: () => Promise<string[]>;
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
	let correction: { names: string[]; message: string } | undefined;
	let retries = 0;
	let targetSessionFileName = "";
	let selectedWorkspace = workspace;
	const isUk = String(language).toLowerCase().startsWith("uk");
	for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
		signal?.throwIfAborted();
		const content = await gateway.generateChatToolTurn({
			modelName,
			systemInstruction,
			declarations,
			contents,
			signal,
			stream: typeof onStreamEvent === "function",
		});
		const parts = content.parts || [];
		const calls: FunctionCall[] = parts.flatMap((part) =>
			part.functionCall ? [part.functionCall] : [],
		);
		if (
			correction &&
			(calls.length !== correction.names.length ||
				calls.some((call, i) => call.name !== correction!.names[i]))
		) {
			onStreamEvent?.({
				type: "delta",
				text: correction.message,
				replyComplete: true,
			});
			return { chatTitle: "", reply: correction.message, actions: [] };
		}
		if (calls.length === 0) {
			const rawReply = parts
				.filter((part) => !(part as { thought?: boolean }).thought)
				.map((part) => part.text || "")
				.join("")
				.trim();
			const reply = stripMonsterOnlyTags(rawReply, String(language || "uk"));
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
			let resolved: ResolvedToolCall[];
			let batchMonsters: Map<string, string>;
			try {
				resolved = calls.map(
					(call) =>
						resolveChatToolCall(
							call as unknown as Parameters<typeof resolveChatToolCall>[0],
							Boolean(bestiaryOnly),
						) as ResolvedToolCall,
				);
				batchMonsters = await validateBatchBestiaryMonsters(
					resolved,
					createdMonsters,
					resolveBestiaryMonster,
					listCustomBestiaryNames,
				);
			} catch (error) {
				const errMsg = (error as Error).message;
				if (++retries > 2 || round >= MAX_TOOL_ROUNDS - 1) throw error;
				correction = {
					names: calls.map(({ name }) => name),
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
									"This entire batch was rejected. Repeat exactly these calls in order with corrected arguments. Earlier batches are retained.",
							},
						},
					})),
				});
				continue;
			}
			correction = undefined;
			const responses: AnyRecord[] = [];
			for (const {
				operation,
				section,
				searchNotes,
				sessionFileName,
			} of resolved) {
				if (searchNotes) {
					responses.push({
						notes: searchVisibleNotes(selectedWorkspace, searchNotes),
					});
					continue;
				}
				if (sessionFileName !== undefined) {
					if (operations.length || targetSessionFileName) {
						throw new Error("Select a session once, before proposing changes.");
					}
					const metaWorkspace = workspace.workspace as AnyRecord | undefined;
					const availableSessions = Array.isArray(metaWorkspace?.availableSessions)
						? (metaWorkspace.availableSessions as Array<{ fileName?: unknown }>)
						: [];
					const knownSession =
						metaWorkspace?.sessionFileName === sessionFileName ||
						availableSessions.some(
							({ fileName }) => fileName === sessionFileName,
						);
					if (!sessionFileName || !knownSession) {
						throw new Error(
							"This session is outside the available workspace.",
						);
					}
					targetSessionFileName = sessionFileName;
					const currentWorkspaceSession =
						workspace.currentSession as AnyRecord | undefined;
					if (currentWorkspaceSession?.fileName !== sessionFileName) {
						const currentSession = await readSelectedSession?.(sessionFileName);
						selectedWorkspace = {
							...workspace,
							currentSession,
							currentScene: undefined,
							currentEncounter: undefined,
						};
					}
					responses.push({ sessionFileName });
					continue;
				}
				if (!operation) {
					responses.push({
						section,
						data: section
							? (readWorkspaceSection(selectedWorkspace, section) ?? null)
							: null,
					});
					continue;
				}
				if (operations.length >= MAX_PLAN_STEPS) {
					throw new Error("Too many plan steps.");
				}
				if (
					operation.entity === "session" &&
					operation.op === "create" &&
					(targetSessionFileName ||
						(!operations.some(
							(step) => step.entity === "session" && step.op === "create",
						) &&
							operations.some(targetsExistingSession)))
				) {
					throw new Error(
						"Create a new session before proposing its changes, and do not mix it with an existing session.",
					);
				}
				validateReferences(operation, created);
				operations.push(operation);
				responses.push({ status: "proposed" });
			}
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

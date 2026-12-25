import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSqliteStorage } from "../server/storage.ts";
import { createEncounterTemplateCommands } from "../server/modules/encounter-templates/application/encounterTemplateCommands.ts";
import { createBackupCommands } from "../server/modules/backups/application/backupCommands.ts";
import { createSqliteBackupRepository } from "../server/modules/backups/infrastructure/sqliteBackupRepository.ts";
import { inventory, mergeLibrary } from "../server/modules/drive/libraryData.ts";
import { __test as realtimeTest } from "../server/realtime.ts";
import {
	applyEncounterTemplateToEncounter,
	buildEncounterTemplateFromEncounter,
	normalizeTemplateTags,
	summarizeTemplateMonsters,
} from "../src/entities/encounter/model/templateTransform.ts";
import { buildDemoCampaignBundle } from "../src/features/campaign-create/model/demoCampaign.ts";
import { validateCampaignBundleCollection } from "../server/modules/backups/http/archiveRequestSchemas.ts";
import { getSidebarShortcutAction } from "../src/widgets/sidebar/model/sidebar.ts";
import {
	getChatToolDeclarations,
	resolveChatToolCall,
} from "../server/modules/ai/domain/chatToolContracts.ts";
import { resumeProposal, usesCreatureChoice } from "../server/modules/ai/application/bestiaryClarification.ts";
import { MissingBestiaryCreature } from "../server/modules/ai/domain/missingBestiaryCreature.ts";
import { buildAiUpdatedDataPlan } from "../src/features/ai/model/updatedDataWorkflow.ts";
import { applyAiOperations } from "../server/aiPatchService.ts";
import {
	buildCustomMonsterChangeResources,
	buildEncounterTemplateChangeResources,
	buildRandomTableChangeResources,
	restoreAiResponseSnapshot,
} from "../server/aiResponseHistoryService.ts";
import { prepareChatActionCards } from "../server/modules/ai/application/chatActionExecutor.ts";
import { AiHistoryWriter } from "../server/ai/AiHistoryWriter.ts";
import { fillCurrentTargetIds } from "../server/modules/ai/application/fillCurrentTargetIds.ts";
import { applyMentionsToGeneratedContent } from "../server/modules/ai/application/mentionProcessing.ts";
import { validateAiGeneratedContent } from "../server/modules/ai/domain/aiPayloadSchemas.ts";

async function withTempStorage(fn) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "prm-enc-templates-"));
	const storage = createSqliteStorage({ dataDir: dir });
	try {
		await storage.initializeStorage();
		await fn(storage, dir);
	} finally {
		storage.close();
		await fs.rm(dir, { recursive: true, force: true });
	}
}

async function testCrudAndDuplicate() {
	await withTempStorage(async (storage) => {
		const commands = createEncounterTemplateCommands(storage);

		await assert.rejects(() => commands.create({ name: "   " }), (err) => err.status === 400);
		await assert.rejects(() => commands.get("missing"), (err) => err.status === 404);

		const created = await commands.create({
			name: "Forest Ambush",
			description: "Goblins hiding in trees",
			tags: ["forest", "Forest", " ambush ", "CR 1"],
			monsters: [
				{
					instanceId: "orig-1",
					name: "Goblin",
					source: "MM",
					bestiaryRef: { source: "MM", name: "Goblin" },
					hit_points: 7,
					currentHp: 7,
					armor_class: 15,
					// Should be compacted away since bestiaryRef is present
					trait: [{ name: "Nimble Escape", entries: ["Hide or Disengage"] }],
				},
			],
			dmBoard: {
				cols: 4,
				rows: 2,
				custom: false,
				dc: 11,
				round: 1,
				active: "p1",
				phases: [
					{ id: "p1", name: "Players I" },
					{ id: "dm", name: "DM Phase" },
					{ id: "p2", name: "Players II" },
				],
				tiles: [{ id: "tracker", kind: "tracker", name: "Participants", x: 0, y: 0, w: 1, h: 2 }],
				hidden: [],
				ac: { "orig-1": 16 },
				resources: {
					"orig-1": [{ name: "Arrows", max: 10, left: 8, reset: "Manual" }],
				},
				sidebar: true,
				locked: false,
				single: false,
			},
		});

		assert.equal(created.name, "Forest Ambush");
		assert.deepEqual(created.tags, ["forest", "ambush", "CR 1"]);
		assert.equal(created.monsters[0].trait, undefined, "Linked monster should be compacted");

		const updated = await commands.update(created.id, {
			name: "Road Ambush",
			description: "Updated description",
		});
		assert.equal(updated.name, "Road Ambush");
		assert.equal(updated.description, "Updated description");

		const duplicated = await commands.duplicate(created.id);
		assert.notEqual(duplicated.id, created.id);
		assert.equal(duplicated.name, "Road Ambush (copy)");
		assert.notEqual(duplicated.monsters[0].instanceId, "orig-1");
		const newId = duplicated.monsters[0].instanceId;
		assert.equal(duplicated.dmBoard.ac[newId], 16, "dmBoard AC should be remapped to new instanceId");
		assert.equal(duplicated.dmBoard.ac["orig-1"], undefined);
		assert.equal(duplicated.dmBoard.resources[newId][0].left, 8);

		const reordered = await commands.reorder({ [duplicated.id]: 0, [created.id]: 1 });
		assert.equal(reordered[0].id, duplicated.id);
		assert.equal(reordered[1].id, created.id);

		await commands.remove(created.id);
		await assert.rejects(() => commands.get(created.id), (err) => err.status === 404);
		assert.equal((await commands.list()).length, 1);
	});
}

async function testImageReferencePropagation() {
	await withTempStorage(async (storage, dir) => {
		const tokenDir = path.join(dir, "images", "general", "tokens");
		await fs.mkdir(tokenDir, { recursive: true });
		await fs.writeFile(path.join(tokenDir, "old.png"), "fake-png");

		const created = await storage.createEncounterTemplate({
			name: "Image Ref Test",
			monsters: [
				{
					instanceId: "m1",
					name: "Bandit",
					imageUrl: "/api/images/general/tokens/old.png",
				},
			],
			dmBoard: {
				tiles: [
					{
						id: "img1",
						kind: "image",
						name: "Map",
						x: 0,
						y: 0,
						w: 1,
						h: 1,
						data: { url: "/api/images/general/tokens/old.png" },
					},
				],
			},
		});

		await storage.renameImage("general", "tokens", undefined, "old.png", "new.png");
		const reloaded = await storage.readEncounterTemplate(created.id);
		assert.equal(reloaded.monsters[0].imageUrl, "/api/images/general/tokens/new.png");
		assert.equal(reloaded.dmBoard.tiles[0].data.url, "/api/images/general/tokens/new.png");
	});
}

async function testArchivesAndDriveSync() {
	await withTempStorage(async (sourceStorage) => {
		const sourceBackups = createBackupCommands(createSqliteBackupRepository(sourceStorage));
		const t1 = await sourceStorage.createEncounterTemplate({
			name: "Alpha",
			description: "First template",
			tags: ["boss"],
			monsters: [{ instanceId: "a1", name: "Ogre" }],
		});
		const t2 = await sourceStorage.createEncounterTemplate({
			name: "Beta",
			description: "Second template",
			tags: ["trap"],
			monsters: [{ instanceId: "b1", name: "Skeleton" }],
		});

		const archive = await sourceBackups.exportAllArchive();
		const payload = JSON.parse((await import("node:zlib")).gunzipSync(archive.buffer).toString("utf8"));
		assert.equal(payload.applicationData.encounterTemplates.length, 2);

		// Drive inventory keys encounterTemplates by id
		const inv = inventory(JSON.stringify(payload));
		assert.ok(inv.has(`encounterTemplates/${t1.id}`));
		assert.ok(inv.has(`encounterTemplates/${t2.id}`));

		// Drive mergeLibrary merges concurrent additions/edits to different templates
		const baseJson = JSON.stringify(payload);
		const localPayload = JSON.parse(baseJson);
		localPayload.applicationData.encounterTemplates[0].name = "Alpha Local";
		const remotePayload = JSON.parse(baseJson);
		remotePayload.applicationData.encounterTemplates.push({
			id: "t3",
			name: "Gamma Remote",
			description: "",
			tags: [],
			order: 2,
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			monsters: [],
		});
		const merged = JSON.parse(
			mergeLibrary(baseJson, JSON.stringify(localPayload), JSON.stringify(remotePayload)),
		);
		assert.equal(merged.applicationData.encounterTemplates.length, 3);
		assert.equal(
			merged.applicationData.encounterTemplates.find((t) => t.id === t1.id).name,
			"Alpha Local",
		);
		assert.equal(
			merged.applicationData.encounterTemplates.find((t) => t.id === "t3").name,
			"Gamma Remote",
		);

		// Import strategies on fresh target storage
		await withTempStorage(async (targetStorage) => {
			const targetBackups = createBackupCommands(createSqliteBackupRepository(targetStorage));
			const localOnly = await targetStorage.createEncounterTemplate({
				name: "Local Only",
				monsters: [],
			});

			// append preserves local and adds incoming
			await targetBackups.importArchive({ buffer: archive.buffer, mode: "all", strategy: "append" });
			assert.equal((await targetStorage.listEncounterTemplates()).length, 3);

			// replace_by_id updates matching id and preserves localOnly
			const modPayload = JSON.parse(baseJson);
			modPayload.applicationData.encounterTemplates[0].name = "Alpha Replaced";
			await targetBackups.importArchive({ payload: modPayload, mode: "all", strategy: "replace_by_id" });
			assert.equal((await targetStorage.readEncounterTemplate(t1.id)).name, "Alpha Replaced");
			assert.ok(await targetStorage.readEncounterTemplate(localOnly.id));

			// wipe_and_replace replaces everything
			await targetBackups.importArchive({ buffer: archive.buffer, mode: "all", strategy: "wipe_and_replace" });
			const wiped = await targetStorage.listEncounterTemplates();
			assert.equal(wiped.length, 2);
			assert.equal(await targetStorage.readEncounterTemplate(localOnly.id), null);
		});
	});
}

function testTemplateTransforms() {
	assert.deepEqual(normalizeTemplateTags(" forest, Forest , ambush, , CR 2 "), [
		"forest",
		"ambush",
		"CR 2",
	]);

	const summary = summarizeTemplateMonsters([
		{ participantType: "character", name: "Hero" },
		{ name: "Goblin #1", originalBestiaryName: "Goblin" },
		{ name: "Goblin #2", originalBestiaryName: "Goblin" },
		{ name: "Hobgoblin" },
	]);
	assert.equal(summary.total, 3);
	assert.deepEqual(summary.groups, [
		{ name: "Goblin", count: 2 },
		{ name: "Hobgoblin", count: 1 },
	]);

	const battle = {
		id: "enc-1",
		name: "Active Battle",
		round: 3,
		currentTurnId: "char-1",
		monsters: [
			{
				instanceId: "char-1",
				participantType: "character",
				name: "Aragorn",
				currentHp: 20,
				hit_points: 30,
			},
			{
				instanceId: "old-g1",
				name: "Goblin",
				originalBestiaryName: "Goblin",
				currentHp: 2,
				hit_points: 7,
				initiative: 14,
				encounterConditions: ["Prone"],
			},
		],
		dmBoard: {
			cols: 4,
			rows: 2,
			custom: false,
			dc: 12,
			round: 3,
			active: "dm",
			phases: [
				{ id: "p1", name: "Players I" },
				{ id: "dm", name: "DM Phase" },
				{ id: "p2", name: "Players II" },
			],
			tiles: [{ id: "tracker", kind: "tracker", name: "Participants", x: 0, y: 0, w: 1, h: 2 }],
			hidden: [],
			ac: { "old-g1": 16 },
			resources: {
				"old-g1": [{ name: "Breath", max: 1, left: 0, reset: "Recharge", threshold: 5 }],
			},
			sidebar: true,
			locked: false,
			single: false,
		},
	};

	const saved = buildEncounterTemplateFromEncounter(battle, {
		name: "Goblin Pack",
		description: "Saved from fight",
		tags: ["goblin", "Goblin"],
		excludePlayers: true,
		resetCombatState: true,
	});
	assert.equal(saved.monsters.length, 1);
	assert.equal(saved.monsters[0].currentHp, 7);
	assert.equal(saved.monsters[0].initiative, undefined);
	assert.equal(saved.monsters[0].encounterConditions, undefined);
	assert.equal(saved.dmBoard.active, "p1");
	assert.equal(saved.dmBoard.round, 1);
	assert.equal(saved.dmBoard.resources["old-g1"][0].left, 1);

	const replaced = applyEncounterTemplateToEncounter(battle, saved, {
		mode: "replace",
		updateName: true,
		preservePlayers: true,
		now: () => 1000,
		random: () => 0.1,
	});
	assert.equal(replaced.name, "Goblin Pack");
	assert.equal(replaced.round, 1);
	assert.equal(replaced.currentTurnId, null);
	assert.equal(replaced.monsters.length, 2);
	assert.equal(replaced.monsters[0].instanceId, "char-1", "PC must be preserved");
	assert.notEqual(replaced.monsters[1].instanceId, "old-g1", "Template monster gets new instanceId");
	assert.equal(replaced.dmBoard.ac[replaced.monsters[1].instanceId], 16);

	const hydrated = applyEncounterTemplateToEncounter(battle, saved, {
		mode: "hydrate",
		updateName: false,
		preservePlayers: true,
		now: () => 2000,
		random: () => 0.2,
	});
	assert.equal(hydrated.name, "Active Battle");
	assert.equal(hydrated.round, 3);
	assert.equal(hydrated.currentTurnId, "char-1");
	assert.equal(hydrated.monsters.length, 3);
	assert.equal(hydrated.monsters[1].name, "Goblin #1");
	assert.equal(hydrated.monsters[2].name, "Goblin #2");
	assert.equal(hydrated.dmBoard.ac["old-g1"], 16);
	assert.equal(hydrated.dmBoard.ac[hydrated.monsters[2].instanceId], 16);
}

function testRealtimeClassification() {
	const ev = realtimeTest.describeChange({
		method: "PATCH",
		originalUrl: "/api/encounter-templates/abc-123",
	});
	assert.equal(ev.resource, "encounter-templates");
}

function testDemoCampaignPhaseAndTiles() {
	for (const language of ["en", "uk"]) {
		let counter = 0;
		const bundle = buildDemoCampaignBundle({
			language,
			createId: () => `id-${++counter}`,
			now: () => new Date("2026-01-01T00:00:00.000Z"),
		});
		assert.deepEqual(validateCampaignBundleCollection(bundle), []);

		const names = new Set([
			...bundle.entities.characters.map((p) => `${p.firstName} ${p.lastName}`.trim().toLowerCase()),
			...bundle.entities.npc.map((p) => `${p.firstName} ${p.lastName}`.trim().toLowerCase()),
			...bundle.entities.locations.map((l) => l.name.toLowerCase()),
		]);
		for (const [, mention] of JSON.stringify(bundle).matchAll(/\[([^\[\]"]+)\]/g)) {
			assert.ok(names.has(mention.toLowerCase()), `${language}: unresolved mention [${mention}]`);
		}

		const board = bundle.sessions[0].content.data.encounters[0].dmBoard;
		assert.equal(board.custom, true);
		const customPhase = board.phases.find((p) => !["p1", "dm", "p2"].includes(p.id));
		assert.ok(customPhase, `${language}: demo encounter must have a custom phase`);
		assert.equal(customPhase.tileIds.length, 2);
		const linkedTiles = customPhase.tileIds.map((id) => board.tiles.find((t) => t.id === id));
		assert.ok(linkedTiles.some((t) => t?.kind === "variantrules" && t?.name === "Cover"));
		assert.ok(linkedTiles.some((t) => t?.kind === "notes"));
	}
}

function testDmScreenShortcut() {
	assert.equal(
		getSidebarShortcutAction({ key: "e", code: "KeyE", ctrlKey: true }),
		"dmScreen",
	);
	assert.equal(
		getSidebarShortcutAction({ key: "у", code: "KeyE", ctrlKey: true }),
		"dmScreen",
	);
	assert.equal(
		getSidebarShortcutAction({ key: "E", code: "KeyE", ctrlKey: true, shiftKey: true }),
		"exportData",
	);
}

async function testAiEncounterTemplateTools() {
	const globalNames = new Set(getChatToolDeclarations(true).map((d) => d.name));
	const campaignNames = new Set(getChatToolDeclarations(false).map((d) => d.name));
	for (const tool of [
		"create_encounter_template",
		"update_encounter_template",
		"delete_encounter_template",
	]) {
		assert.equal(globalNames.has(tool), true, `${tool} must be available in bestiaryOnly`);
		assert.equal(campaignNames.has(tool), true, `${tool} must be available in campaign`);
	}

	const createCall = resolveChatToolCall(
		{
			name: "create_encounter_template",
			args: {
				clientId: "tpl-1",
				data: {
					name: "AI Forest Ambush",
					description: "Ambushed by scouts",
					tags: ["forest", "ambush"],
					monsters: [{ monsterName: "Guard", source: "MM", count: 2 }],
					board: {
						cols: 4,
						rows: 2,
						dc: 12,
						phases: [{ name: "Arrows", start: 1, every: 2 }],
						tiles: [
							{ kind: "notes", title: "Tactics", text: "Stay behind cover." },
							{ kind: "variantrules", referenceName: "Cover" },
						],
					},
				},
			},
		},
		true,
	);
	assert.equal(createCall.operation.entity, "encounter-template");
	assert.equal(createCall.operation.data.monsters.length, 2);

	const resumed = resumeProposal(
		{
			actions: [{ operations: [createCall.operation] }],
			missing: new MissingBestiaryCreature("Guard", "MM"),
		},
		{ kind: "existing", monsterName: "Bandit", source: "MM" },
	);
	assert.ok(resumed);
	assert.equal(resumed[0].operations[0].data.monsters[0].monsterName, "Bandit");
	assert.equal(
		usesCreatureChoice(resumed, { kind: "existing", monsterName: "Bandit", source: "MM" }),
		true,
	);

	const plan = buildAiUpdatedDataPlan({
		updated: { encounterTemplates: [] },
		isBestiary: true,
		isCampaign: false,
		isEncounter: false,
		historyEntry: { changes: { resources: [{ kind: "encounter-template", id: "encounter-template:1" }] } },
	});
	assert.deepEqual(plan.syncEvent, { resource: "encounter-templates" });
	assert.equal(plan.refreshEntities, false);

	const resources = buildEncounterTemplateChangeResources(
		[],
		[{ id: "tpl-x", name: "Road Fight", monsters: [] }],
	);
	assert.equal(resources.length, 1);
	assert.equal(resources[0].kind, "encounter-template");
	assert.equal(resources[0].id, "encounter-template:tpl-x");

	const templateStorage = (await import("../server/storage.ts")).default;
	await templateStorage.withCampaignPreview("bestiary", async () => {
		const beforeIds = new Set((await templateStorage.listEncounterTemplates()).map((t) => t.id));
		const deps = {
			storage: templateStorage,
			applyAiOperations,
			historyWriter: new AiHistoryWriter(),
			buildCustomMonsterChangeResources,
			buildRandomTableChangeResources,
			buildEncounterTemplateChangeResources,
			fillCurrentTargetIds,
			applyMentionsToGeneratedContent,
			validateAiGeneratedContent,
			restoreAiResponseSnapshot,
		};
		const prepared = await prepareChatActionCards(deps, {
			rawActions: [
				{
					kind: "diff",
					title: "Create catalog encounter",
					operations: [createCall.operation],
				},
			],
			campaignSlug: "bestiary",
			language: "uk",
			autoApply: false,
		});
		assert.equal(prepared.actionCards.length, 1, prepared.warnings.join(" "));
		const stat = prepared.actionCards[0].stats.find((s) => s.kind === "encounter_template");
		assert.ok(stat, "action card must include encounter_template stat");

		// Nothing written while draft
		const duringDraft = await templateStorage.listEncounterTemplates();
		assert.equal(duringDraft.filter((t) => !beforeIds.has(t.id)).length, 0);

		const entry = await templateStorage.getAiResponse("bestiary", prepared.actionCards[0].aiResponseId);
		const applied = await restoreAiResponseSnapshot(entry, "after");
		assert.ok(Array.isArray(applied.updated?.encounterTemplates));
		const created = (await templateStorage.listEncounterTemplates()).find((t) => !beforeIds.has(t.id));
		assert.ok(created, "restoring after snapshot must create template");
		assert.equal(created.name, "AI Forest Ambush");
		assert.equal(created.monsters.length, 2);
		assert.equal(created.monsters.some((m) => m.participantType === "character"), false);
		assert.ok(created.dmBoard?.phases.some((p) => p.name === "Arrows"));
		assert.ok(created.dmBoard?.tiles.some((t) => t.kind === "notes"));
		assert.ok(created.dmBoard?.tiles.some((t) => t.kind === "variantrules"));

		// Undo removes the created template
		await restoreAiResponseSnapshot(entry, "before");
		assert.equal(await templateStorage.readEncounterTemplate(created.id), null);
	});
}

await testCrudAndDuplicate();
await testImageReferencePropagation();
await testArchivesAndDriveSync();
testTemplateTransforms();
testRealtimeClassification();
testDemoCampaignPhaseAndTiles();
testDmScreenShortcut();
await testAiEncounterTemplateTools();
console.log("encounter-templates tests passed");

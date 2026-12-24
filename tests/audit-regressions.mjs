import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
	initial,
	importBoard,
	normalizeBoardState,
	orderGroupInitiativeParticipants,
	mutateTile,
	BoardValidationError,
	activate,
} from "../shared/encounterBoard.ts";
import { createAccountProtection } from "../server/modules/drive/accountProtection.ts";
import {
	createLibraryGate,
	guardLibraryWrites,
	libraryGate,
} from "../server/modules/backups/libraryGate.ts";
import { buildDemoCampaignBundle } from "../src/features/campaign-create/model/demoCampaign.ts";
import { parseArchivePayload } from "../server/modules/backups/application/backupCommands.ts";
import * as delta from "../server/modules/drive/driveDelta.ts";

const players = Array.from({ length: 4 }, (_, i) => ({
	name: "Player " + i,
	participantType: "character",
}));
const monsters = ["a", "b"].map((instanceId) => ({
	name: "Goblin",
	instanceId,
	_localOverride: true,
}));
const board = normalizeBoardState(undefined, [...players, ...monsters]);
assert.deepEqual(
	board.tiles.map((t) => t.name),
	["Participants", "local:a", "local:b"],
);
assert.equal(
	mutateTile(board, { action: "add", kind: "notes", name: "Notes" }).tiles.length,
	4,
);
assert.throws(
	() => mutateTile(board, { action: "add", kind: "notes", w: 12, h: 6 }),
	BoardValidationError,
);
const ids = new Map([["a", "new-a"]]);
assert.equal(importBoard(board, ids, "invalid").tiles[1].name, "local:new-a");
for (const patch of [
	{ phases: initial.phases.slice(0, 1) },
	{ phases: [...initial.phases, initial.phases[0]] },
	{ hiddenResources: { a: {} } },
	{ resources: { a: [{ name: "Blink", left: 3, max: 2, reset: "Manual" }] } },
	{ tiles: [{ ...initial.tiles[0], kind: "invalid" }] },
])
	assert.throws(() => importBoard({ ...board, ...patch }, ids, "invalid"), /invalid/);
const round = activate(
	{ ...board, resources: { a: [{ reset: "Round", max: 3, left: 0 }] } },
	"dm",
	2,
);
assert.equal(round.resources.a[0].left, 3);
const orderedGroup = orderGroupInitiativeParticipants(
	[
		{ name: "Unassigned", participantType: "character", initiative: null },
		{ name: "LowHero1", participantType: "character", initiative: 8 },
		{ name: "Goblin1" },
		{ name: "HighHero1", participantType: "character", initiative: 15 },
		{ name: "Goblin2" },
		{ name: "LowHero2", participantType: "character", initiative: 10 },
		{ name: "HighHero2", participantType: "character", initiative: 12 },
	],
	12,
);
assert.deepEqual(
	orderedGroup.map((m) => m.name),
	["HighHero1", "HighHero2", "Goblin1", "Goblin2", "LowHero1", "LowHero2", "Unassigned"],
);
assert.throws(() => parseArchivePayload(Buffer.from([31, 139, 0])), { status: 400 });
await assert.rejects(
	delta.resolve({ format: 4, block: 123 }, {}, () => assert.fail()),
	/Invalid Drive history/,
);
const credentials = JSON.stringify({ refresh_token: "test-credential", name: "Київ" });
const encrypted = await createAccountProtection().encode(credentials);
if (process.platform === "win32") assert(!encrypted.includes("test-credential"));
assert.equal(await createAccountProtection().decode(encrypted), credentials);
assert.equal(await createAccountProtection().decode(credentials), credentials);

const gate = createLibraryGate();
const order = [];
const pending = Promise.withResolvers();
const before = gate.write(async () => {
	await pending.promise;
	order.push("saved");
});
const restore = gate.exclusive(async () => {
	order.push("safety");
	await Promise.resolve();
	order.push("restore");
});
const after = gate.write(async () => {
	order.push("next");
});
pending.resolve();
await Promise.all([before, restore, after]);
assert.deepEqual(order, ["saved", "safety", "restore", "next"]);
await assert.rejects(
	gate.exclusive(async () => {
		throw Error("cancel");
	}),
);
await gate.write(async () => order.push("released"));
assert.equal(order.at(-1), "released");

const makeRes = () => Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false });

for (const path of ["/import-all", "/import-archive", "/backup-library/restore"]) {
	let enteredExclusive = false;
	let calledNextDuringExclusive = false;
	await libraryGate.exclusive(async () => {
		enteredExclusive = true;
		await new Promise((resolve, reject) => {
			guardLibraryWrites({ method: "POST", path }, makeRes(), (err) => {
				if (err) return reject(err);
				calledNextDuringExclusive = true;
				resolve();
			});
		});
	});
	assert.equal(enteredExclusive, true, path);
	assert.equal(calledNextDuringExclusive, true, path);
}

const ordinaryRes = makeRes();
const ordinaryOrder = [];
let ordinaryNextCalled;
const ordinaryNextPromise = new Promise((resolve) => {
	ordinaryNextCalled = resolve;
});
guardLibraryWrites({ method: "POST", path: "/campaigns/demo/sessions" }, ordinaryRes, () => {
	ordinaryOrder.push("write-started");
	ordinaryNextCalled();
});
await ordinaryNextPromise;
const exclusivePromise = libraryGate.exclusive(async () => {
	ordinaryOrder.push("exclusive-ran");
});
await new Promise((resolve) => setTimeout(resolve, 20));
assert.deepEqual(ordinaryOrder, ["write-started"]);
ordinaryRes.writableEnded = true;
ordinaryRes.emit("finish");
await exclusivePromise;
assert.deepEqual(ordinaryOrder, ["write-started", "exclusive-ran"]);

for (const language of ["uk", "en"]) {
	let demoSeq = 0;
	const demo = buildDemoCampaignBundle({
		language,
		createId: () => `demo-id-${++demoSeq}`,
		now: () => new Date("2026-01-01T00:00:00.000Z"),
	});
	const enc = demo.sessions[0].content.data.encounters[0];
	const heroParticipants = enc.monsters.filter((m) => m.participantType === "character");
	assert.equal(heroParticipants.length, demo.entities.characters.length);
	for (const heroParticipant of heroParticipants) {
		const sourceHero = demo.entities.characters.find(
			(c) => c.id === heroParticipant.originalCharacterId,
		);
		assert.ok(sourceHero);
		for (const field of ["firstName", "lastName", "race", "class", "level", "motivation", "trait"]) {
			assert.equal(heroParticipant[field], sourceHero[field], `${language}:${field}`);
		}
		assert.equal(heroParticipant.id, undefined);
	}
	const goblins = enc.monsters.filter((m) => m.originalBestiaryName === "Goblin");
	assert.deepEqual(
		goblins.map((m) => m.name),
		language === "uk" ? ["Гоблін #1", "Гоблін #2"] : ["Goblin #1", "Goblin #2"],
	);
	const shaman = enc.monsters.find((m) => m._localOverride === true);
	assert.ok(shaman, `${language}: missing local custom creature`);
	assert.equal(shaman.source, "CUSTOM");
	assert.equal(shaman.bestiaryRef, undefined);
	assert.ok(JSON.stringify(shaman.spellcasting).includes("Burning Hands"));
	const normalizedDemoBoard = normalizeBoardState(enc.dmBoard, enc.monsters);
	const spellTile = normalizedDemoBoard.tiles.find(
		(t) => t.kind === "spells" && t.name === "Burning Hands",
	);
	assert.ok(spellTile, `${language}: missing Burning Hands tile`);
	assert.equal(spellTile.data?.name, "Burning Hands");
	const shamanTile = normalizedDemoBoard.tiles.find(
		(t) => t.kind === "live" && t.name === `local:${shaman.instanceId}`,
	);
	assert.ok(shamanTile, `${language}: missing shaman tile`);
	for (let i = 0; i < normalizedDemoBoard.tiles.length; i++) {
		for (let j = i + 1; j < normalizedDemoBoard.tiles.length; j++) {
			const a = normalizedDemoBoard.tiles[i];
			const b = normalizedDemoBoard.tiles[j];
			const overlaps = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
			assert.equal(overlaps, false, `${language}: overlapping tiles ${a.id} and ${b.id}`);
		}
	}
}

console.log("PASS audit regressions");

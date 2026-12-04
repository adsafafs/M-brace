import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// Load the module against the in-memory Owlbear fake instead of the vendored SDK.
register("./fake-obr-loader.mjs", import.meta.url);
globalThis.window = globalThis.window ?? {};
const arena = await import("../js/arcane-arena.mjs");
const { fake } = await import("./fake-obr.mjs");

const { HISTORY_KEY, INITIATIVE_KEY, SHEET_KEY, TURN_KEY } = arena;

const token = (id, sheet = null, metadata = {}) => ({
  id, type: "IMAGE", name: id, layer: "CHARACTER", visible: true,
  metadata: { ...(sheet ? { [SHEET_KEY]: sheet } : {}), ...metadata },
});
const sheetOf = (id) => arena.sheetFromItem(fake.item(id));
const initiativeOf = (id) => fake.item(id)?.metadata?.[INITIATIVE_KEY]?.initiative ?? null;
const turn = () => arena.readTurn(fake.metadata());
const steps = () => arena.readHistory(fake.metadata()).entries;
const lastMessage = (type) => [...fake.state.messages].reverse().find((m) => m.data?.type === type);
const asGm = () => { fake.state.role = "GM"; fake.state.playerId = "gm"; };
const asPlayer = (id) => { fake.state.role = "PLAYER"; fake.state.playerId = id; };
/** A player's attack on the goblin: they broadcast the request, the GM applies it. */
async function playerHits(id, n, label) {
  asPlayer(id);
  await arena.mutateSheet("goblin", [{ op: "damage", n }], { label });
  asGm();
  await arena.applySheetRequest(lastMessage("sheet-op").data);
}
const withRoll = async (value, run) => {
  const original = Math.random;
  Math.random = () => value;
  try { return await run(); } finally { Math.random = original; }
};

test("the module loads against the fake SDK", () => {
  assert.equal(typeof arena.applyUndoRequest, "function");
  assert.equal(typeof arena.requestUndo, "function");
});

test("an undo request that cannot be sent reports failure instead of waiting for a verdict", async () => {
  fake.reset();
  fake.addItem(token("goblin", { name: "Goblin", hp: 20, maxHp: 20 }));
  await arena.mutateSheet("goblin", [{ op: "damage", n: 5 }]);
  fake.state.playerId = ""; // no player id: nothing can be attributed or requested
  assert.equal((await arena.requestUndo()).status, "failed");
  assert.equal(sheetOf("goblin").hp, 15);
  assert.equal(steps().length, 1);
  // Only a GM applies undo requests, and only for a named requester.
  asGm();
  assert.equal((await arena.applyUndoRequest({})).status, "none");
  assert.equal((await arena.applyUndoRequest({ by: "p1" })).status, "none");
  assert.equal(sheetOf("goblin").hp, 15);
});

test("an attack's damage is one undo step, and undoing it restores HP and temp HP", async () => {
  fake.reset();
  fake.addItem(token("goblin", { name: "Goblin", hp: 20, maxHp: 20, tempHp: 4, ac: 15 }));
  const label = "Thorin — Longsword → Goblin (hit, 6 damage)";
  assert.equal((await arena.mutateSheet("goblin", [{ op: "damage", n: 6 }], { label })).status, "applied");
  assert.deepEqual([sheetOf("goblin").hp, sheetOf("goblin").tempHp], [18, 0]);
  assert.deepEqual(steps().map((s) => [s.kind, s.by, s.label]), [["hp", "gm", label]]);

  const undone = await arena.requestUndo();
  assert.equal(undone.status, "undone");
  assert.deepEqual([sheetOf("goblin").hp, sheetOf("goblin").tempHp], [20, 4]);
  assert.deepEqual(steps(), []);
  // Everyone is told what was taken back, so other clients can log it.
  const result = lastMessage("undo-result");
  assert.deepEqual([result.data.status, result.data.label, result.data.by, result.options.destination],
    ["undone", label, "gm", "ALL"]);
  // Nothing left to undo.
  assert.equal((await arena.requestUndo()).status, "none");
});

test("the last few steps are undone newest first", async () => {
  fake.reset();
  fake.addItem(token("goblin", { name: "Goblin", hp: 20, maxHp: 20 }));
  await arena.mutateSheet("goblin", [{ op: "damage", n: 6 }], { label: "first hit" });
  await arena.mutateSheet("goblin", [{ op: "heal", n: 3 }], { label: "patch up" });
  await arena.mutateSheet("goblin", [{ op: "damage", n: 4 }], { label: "second hit" });
  assert.deepEqual(steps().map((s) => s.label), ["first hit", "patch up", "second hit"]);
  assert.deepEqual([sheetOf("goblin").hp, steps().length], [13, 3]);

  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual([sheetOf("goblin").hp, steps().map((s) => s.label)], [17, ["first hit", "patch up"]]);
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual([sheetOf("goblin").hp, steps().map((s) => s.label)], [14, ["first hit"]]);
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual([sheetOf("goblin").hp, steps().length], [20, 0]);
});

test("a player's attack and undo go through the GM, and a redelivered request changes nothing", async () => {
  fake.reset({ role: "PLAYER", playerId: "p1" });
  fake.state.players = [{ id: "gm", role: "GM" }, { id: "p1", role: "PLAYER" }];
  fake.addItem(token("goblin", { name: "Goblin", hp: 20, maxHp: 20 }));

  const sent = await arena.mutateSheet("goblin", [{ op: "damage", n: 5 }], { label: "Mira — Dagger → Goblin (hit, 5 damage)" });
  assert.equal(sent.status, "pending");
  const request = lastMessage("sheet-op");
  assert.deepEqual([request.data.tokenId, request.data.by, request.options.destination], ["goblin", "p1", "REMOTE"]);

  asGm();
  assert.equal((await arena.applySheetRequest(request.data)).status, "applied");
  // The same broadcast arriving twice is a no-op and leaves no second step.
  assert.equal((await arena.applySheetRequest(request.data)).status, "none");
  assert.deepEqual([sheetOf("goblin").hp, steps().map((s) => s.by)], [15, ["p1"]]);

  asPlayer("p1");
  assert.equal((await arena.requestUndo()).status, "pending");
  const ask = lastMessage("undo");
  assert.deepEqual([ask.data.by, ask.options.destination], ["p1", "REMOTE"]);

  asGm();
  const undone = await arena.applyUndoRequest(ask.data);
  assert.equal(undone.status, "undone");
  assert.deepEqual([sheetOf("goblin").hp, steps()], [20, []]);
  const result = lastMessage("undo-result");
  assert.deepEqual([result.data.status, result.data.by], ["undone", "p1"]);
});

test("a player takes back only their own last step; the GM takes back anyone's", async () => {
  fake.reset();
  fake.state.players = [{ id: "gm", role: "GM" }, { id: "p1", role: "PLAYER" }, { id: "p2", role: "PLAYER" }];
  fake.addItem(token("goblin", { name: "Goblin", hp: 20, maxHp: 20 }));
  await arena.mutateSheet("goblin", [{ op: "damage", n: 2 }], { label: "GM hit" });
  await playerHits("p1", 3, "p1 hit");
  await playerHits("p2", 4, "p2 hit");
  await arena.mutateSheet("goblin", [{ op: "damage", n: 1 }], { label: "GM hit again" });
  assert.deepEqual(steps().map((s) => s.label), ["GM hit", "p1 hit", "p2 hit", "GM hit again"]);

  // p1's own newest step is the 3-damage hit, which is no longer the newest step overall.
  const p1 = await arena.applyUndoRequest({ by: "p1" });
  assert.equal(p1.status, "undone");
  assert.deepEqual([sheetOf("goblin").hp, steps().map((s) => s.label)], [13, ["GM hit", "p2 hit", "GM hit again"]]);
  // p1 has nothing left; p2 still has theirs.
  assert.equal((await arena.applyUndoRequest({ by: "p1" })).status, "none");
  assert.equal((await arena.applyUndoRequest({ by: "p2" })).status, "undone");
  assert.deepEqual([sheetOf("goblin").hp, steps().map((s) => s.label)], [17, ["GM hit", "GM hit again"]]);
  // The GM reverts the newest step whoever made it.
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual([sheetOf("goblin").hp, steps().map((s) => s.label)], [18, ["GM hit"]]);
  // Only a GM may revert anyone's steps: a second GM in the room can.
  fake.state.players.push({ id: "gm2", role: "GM" });
  assert.equal((await arena.applyUndoRequest({ by: "gm2" })).status, "undone");
  assert.deepEqual([sheetOf("goblin").hp, steps()], [20, []]);
});

test("an out-of-order HP undo gives back exactly what its own step took", async () => {
  fake.reset();
  fake.state.players = [{ id: "gm", role: "GM" }, { id: "p1", role: "PLAYER" }, { id: "p2", role: "PLAYER" }];
  fake.addItem(token("goblin", { name: "Goblin", hp: 20, maxHp: 20, tempHp: 4 }));
  await playerHits("p1", 6, "p1 hit"); // temp soaks 4, hp 20 -> 18
  await playerHits("p2", 5, "p2 hit"); // 18 -> 13
  asGm();

  assert.equal((await arena.applyUndoRequest({ by: "p1" })).status, "undone");
  assert.deepEqual([sheetOf("goblin").hp, sheetOf("goblin").tempHp], [15, 4]);
  assert.equal((await arena.applyUndoRequest({ by: "p2" })).status, "undone");
  assert.deepEqual([sheetOf("goblin").hp, sheetOf("goblin").tempHp], [20, 4]);
});

test("changes that change nothing leave no step behind", async () => {
  fake.reset();
  fake.addItem(token("down", { name: "Down", hp: 0, maxHp: 10 }));
  fake.addItem(token("hero", { name: "Hero", hp: 10, maxHp: 10, ac: 15 }));
  fake.addItem(token("plain"));
  await arena.mutateSheet("down", [{ op: "damage", n: 5 }]); // already at 0
  await arena.mutateSheet("hero", [{ op: "set", field: "ac", value: 15 }]); // same value
  await arena.mutateSheet("plain", [{ op: "damage", n: 5 }]); // no statblock
  await arena.mutateSheet("missing", [{ op: "damage", n: 5 }]); // not in the scene
  await arena.applyTurnOp("previous"); // no combat running
  await arena.applyTurnOp("start"); // nobody in initiative
  await arena.setInitiative("hero", 12); // the one real change in this test
  await arena.setInitiative("hero", 12); // same value
  await arena.addToInitiative(["hero"]); // already there
  await arena.removeFromInitiative(["plain"]); // was never there
  assert.deepEqual(steps().map((s) => s.label), ["Added Hero to initiative at 12"]);
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.equal(initiativeOf("hero"), null);
  assert.equal((await arena.requestUndo()).status, "none");
});

test("statblock edits are one step each and undo restores the previous sheet", async () => {
  fake.reset();
  fake.addItem(token("hero", { name: "Hero", hp: 12, maxHp: 20, ac: 15, attacks: [{ name: "Sword", toHit: 5, damage: "1d8" }] }));
  const original = sheetOf("hero");

  // The editor's save: several changed fields in one request.
  await arena.mutateSheet("hero", [
    { op: "set", field: "ac", value: 18 },
    { op: "set", field: "maxHp", value: 30 },
    { op: "set", field: "hp", value: 30 },
    { op: "set", field: "attacks", value: [{ name: "Axe", toHit: 6, damage: "1d12" }] },
  ]);
  const edited = sheetOf("hero");
  assert.equal(steps().length, 1);
  assert.equal(steps()[0].label, "Hero: statblock edited");
  assert.deepEqual([edited.ac, edited.maxHp, edited.hp, edited.attacks[0].name], [18, 30, 30, "Axe"]);

  // A library Apply over an existing sheet.
  await arena.mutateSheet("hero", [{ op: "replace", sheet: arena.sheetForToken({ name: "Orc", maxHp: 15, ac: 13 }, { name: "Hero" }) }], {
    label: "Applied Orc to Hero",
  });
  const applied = sheetOf("hero");
  assert.deepEqual([applied.name, applied.hp, applied.maxHp, applied.ac, applied.attacks], ["Hero", 15, 15, 13, []]);

  // Removing the statblock.
  await arena.mutateSheet("hero", [{ op: "remove" }]);
  assert.equal(sheetOf("hero"), null);
  assert.deepEqual(steps().map((s) => [s.kind, s.label]), [["edit", "Hero: statblock edited"], ["edit", "Applied Orc to Hero"], ["edit", "Hero: statblock removed"]]);

  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual(sheetOf("hero"), applied);
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual(sheetOf("hero"), edited);
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual(sheetOf("hero"), original);
  assert.deepEqual(steps(), []);
});

test("a statblock that was added is removed again by undo", async () => {
  fake.reset();
  fake.addItem(token("goblin"));
  await arena.mutateSheet("goblin", [{ op: "replace", sheet: { name: "Goblin", maxHp: 7, hp: 7 } }]);
  assert.equal(steps()[0].label, "goblin: statblock added");
  assert.equal(sheetOf("goblin").maxHp, 7);
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.equal(sheetOf("goblin"), null);
});

test("an edit is not undone over later changes; the skipped step is dropped", async () => {
  fake.reset();
  fake.state.players = [{ id: "gm", role: "GM" }, { id: "p1", role: "PLAYER" }];
  fake.addItem(token("goblin", { name: "Goblin", hp: 20, maxHp: 20, ac: 15 }));
  asPlayer("p1");
  await arena.mutateSheet("goblin", [{ op: "set", field: "ac", value: 17 }], { label: "p1 edit" });
  asGm();
  await arena.applySheetRequest(lastMessage("sheet-op").data);
  await arena.mutateSheet("goblin", [{ op: "damage", n: 5 }], { label: "GM hit" });

  // p1's edit is no longer the newest step and the sheet has changed since: skip it
  // rather than overwrite the hit, and drop it so it never blocks the steps behind.
  const skipped = await arena.applyUndoRequest({ by: "p1" });
  assert.equal(skipped.status, "skipped");
  assert.deepEqual([sheetOf("goblin").ac, sheetOf("goblin").hp], [17, 15]);
  assert.deepEqual(steps().map((s) => s.label), ["GM hit"]);
  assert.equal((await arena.applyUndoRequest({ by: "p1" })).status, "none");
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual([sheetOf("goblin").ac, sheetOf("goblin").hp], [17, 20]);
});

test("turn pointer changes are undo steps", async () => {
  fake.reset();
  fake.addItem(token("aster", { name: "Aster" }, { [INITIATIVE_KEY]: { initiative: 18 } }));
  fake.addItem(token("boar", { name: "Boar" }, { [INITIATIVE_KEY]: { initiative: 9 } }));
  await arena.applyTurnOp("start");
  await arena.applyTurnOp("next");
  await arena.applyTurnOp("next");
  assert.deepEqual(turn(), { active: true, round: 2, currentId: "aster" });
  assert.deepEqual(steps().map((s) => s.label), [
    "Combat started: Aster first", "Turn: Aster → Boar", "Turn: Boar → Aster (round 2)",
  ]);

  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual(turn(), { active: true, round: 1, currentId: "boar" });
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual(turn(), { active: true, round: 1, currentId: "aster" });
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual(turn(), { active: false, round: 0, currentId: null });
  assert.deepEqual(steps(), []);
  assert.equal((await arena.requestUndo()).status, "none");

  // Ending combat and clearing the order are steps too.
  await arena.applyTurnOp("start");
  await arena.applyTurnOp("end");
  await arena.removeFromInitiative(["aster", "boar"]);
  assert.deepEqual(steps().map((s) => s.label), ["Combat started: Aster first", "Combat ended", "Removed from initiative: Aster, Boar"]);
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual([initiativeOf("aster"), initiativeOf("boar"), turn().active], [18, 9, false]);
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual(turn(), { active: true, round: 1, currentId: "aster" });
});

test("initiative adds, edits and removals are undo steps", async () => {
  fake.reset();
  fake.addItem(token("aster", { name: "Aster", initiativeBonus: 2 }));
  fake.addItem(token("boar", { name: "Boar" }));
  await withRoll(0.5, () => arena.addToInitiative(["aster", "boar"])); // d20 = 11 for both
  assert.deepEqual([initiativeOf("aster"), initiativeOf("boar")], [13, 11]);
  await arena.setInitiative("boar", 15.5);
  await arena.removeFromInitiative(["aster"]);
  assert.deepEqual([initiativeOf("aster"), initiativeOf("boar")], [null, 15.5]);
  assert.deepEqual(steps().map((s) => s.label), [
    "Added to initiative: Aster, Boar", "Initiative: Boar 11 → 15.5", "Removed from initiative: Aster",
  ]);

  assert.equal((await arena.requestUndo()).status, "undone");
  assert.equal(initiativeOf("aster"), 13);
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.equal(initiativeOf("boar"), 11);
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.deepEqual([initiativeOf("aster"), initiativeOf("boar")], [null, null]);
  assert.deepEqual(steps(), []);
});

test("a step whose token has left the scene is skipped, not applied to anything else", async () => {
  fake.reset();
  fake.addItem(token("goblin", { name: "Goblin", hp: 20, maxHp: 20 }));
  fake.addItem(token("decoy", { name: "Decoy", hp: 20, maxHp: 20 }));
  await arena.mutateSheet("goblin", [{ op: "damage", n: 5 }]);
  fake.state.items.delete("goblin");
  const skipped = await arena.requestUndo();
  assert.equal(skipped.status, "skipped");
  assert.equal(sheetOf("decoy").hp, 20);
  assert.deepEqual(steps(), []);
});

test("a history write that fails after the undo is applied never double-applies on retry", async () => {
  fake.reset();
  fake.addItem(token("goblin", { name: "Goblin", hp: 20, maxHp: 20 }));
  await arena.mutateSheet("goblin", [{ op: "damage", n: 5 }]);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  fake.state.failMetadata = (update) => Object.hasOwn(update, HISTORY_KEY);
  let first;
  try { first = await arena.requestUndo(); } finally { console.warn = originalWarn; }
  assert.equal(first.status, "undone");
  assert.equal(sheetOf("goblin").hp, 20);
  assert.equal(steps().length, 1); // the step could not be removed
  assert.ok(warnings.some((line) => /undo history/.test(line)));

  fake.state.failMetadata = null;
  assert.equal((await arena.requestUndo()).status, "undone");
  assert.equal(sheetOf("goblin").hp, 20); // already back: nothing was applied twice
  assert.deepEqual(steps(), []);
});

test("a failed history write never fails the action itself", async () => {
  fake.reset();
  fake.addItem(token("goblin", { name: "Goblin", hp: 20, maxHp: 20 }));
  fake.state.failMetadata = (update) => Object.hasOwn(update, HISTORY_KEY);
  const originalWarn = console.warn;
  console.warn = () => {}; // the module warns about each failed history write
  let result, started;
  try {
    result = await arena.mutateSheet("goblin", [{ op: "damage", n: 5 }]);
    // The turn pointer is stored under its own key, so it still works.
    await arena.setInitiative("goblin", 5);
    started = await arena.applyTurnOp("start");
  } finally { console.warn = originalWarn; }
  assert.equal(result.status, "applied");
  assert.equal(sheetOf("goblin").hp, 15);
  assert.equal(started.status, "applied");
  assert.deepEqual(turn(), { active: true, round: 1, currentId: "goblin" });
  assert.deepEqual(steps(), []);
});

test("undo never writes to an item that is not a token", async () => {
  fake.reset();
  const shape = { id: "shape", type: "SHAPE", name: "Marker", layer: "DRAWING", metadata: { [SHEET_KEY]: { name: "Marker", hp: 10, maxHp: 10 } } };
  fake.addItem(shape);
  await arena.mutateSheet("shape", [{ op: "damage", n: 5 }]);
  assert.equal(steps().length, 0);
  assert.equal((await arena.requestUndo()).status, "none");
  assert.equal(fake.item("shape").metadata[SHEET_KEY].hp, 10);
  // A hand-written step naming the shape is refused as well.
  fake.state.metadata[HISTORY_KEY] = {
    version: 1,
    entries: [{ id: "x", by: "gm", kind: "hp", label: "forged", tokenId: "shape", hp: [10, 5], temp: [0, 0] }],
  };
  assert.equal((await arena.requestUndo()).status, "skipped");
  assert.equal(fake.item("shape").metadata[SHEET_KEY].hp, 10);
});

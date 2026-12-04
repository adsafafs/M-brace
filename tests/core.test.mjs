import test from "node:test";
import assert from "node:assert/strict";
import {
  ABILITIES,
  ABILITY_KEYS,
  EMPTY_TURN,
  HISTORY_KEY,
  INITIATIVE_KEY,
  LIBRARY_KEY,
  MAX_HISTORY_BYTES,
  MAX_HISTORY_ENTRIES,
  MAX_LIBRARY_ENTRIES,
  SHEET_KEY,
  TURN_KEY,
  abilityModifier,
  advance,
  applyDamage,
  applyHealing,
  applySheetOps,
  attackVfxSpec,
  buildCharacterList,
  buildOrder,
  characterSwitchCancelsTargeting,
  chooseCharacterId,
  describeSheetOps,
  describeTurnOp,
  dropHistoryEntry,
  expandBounds,
  exportSheetJson,
  findLibraryEntry,
  formatActionLines,
  formatDamageParts,
  healthBarSpecs,
  initiativeHistoryEntry,
  isToken,
  librarySheet,
  normalizeLibrary,
  normalizeSheet,
  parseActionLines,
  parseDice,
  parseSheetJson,
  pickFromSelection,
  pickUndoEntry,
  planInitiativeUndo,
  planSheetUndo,
  planTurnUndo,
  proficiencyBonus,
  pushHistory,
  readHistory,
  readTurn,
  removeLibraryEntry,
  rollDamage,
  sanitizeOps,
  sheetForToken,
  sheetHistoryEntry,
  shouldFocusTurn,
  turnHistoryEntry,
  upsertLibraryEntry,
  vfxScaleAt,
  actionRoll,
  normalizeAttack,
} from "../js/arcane-arena.mjs";

test("dice parser accepts flat and multi-die expressions", () => {
  assert.deepEqual(parseDice("d8 + 2d6 - 1"), [
    { sign: 1, count: 1, sides: 8 },
    { sign: 1, count: 2, sides: 6 },
    { sign: -1, value: 1 },
  ]);
  assert.deepEqual(parseDice("4"), [{ sign: 1, value: 4 }]);
  assert.equal(parseDice("2d6 + nope"), null);
  assert.equal(parseDice("101d6"), null);
  assert.equal(parseDice("100d6+101d6"), null);
  assert.equal(parseDice("999999999999999999999999"), null);
});

test("critical hits double dice, not flat bonuses", () => {
  const original = Math.random;
  Math.random = () => 0.999999;
  try {
    assert.equal(rollDamage("2d6+3").total, 15);
    assert.equal(rollDamage("2d6+3", true).total, 27);
    assert.equal(rollDamage("2d6+1d4+3", true).total, 35);
  } finally {
    Math.random = original;
  }
});

test("damage consumes temporary HP first and floors HP at zero", () => {
  const sheet = normalizeSheet({ name: "Guard", hp: 5, maxHp: 10, tempHp: 3 });
  const result = applyDamage(sheet, 20);
  assert.equal(result.absorbed, 3);
  assert.equal(result.dealt, 5);
  assert.equal(result.downed, true);
  assert.equal(sheet.hp, 0);
  assert.equal(sheet.tempHp, 0);
});

test("healing is capped at maximum HP", () => {
  const sheet = normalizeSheet({ hp: 8, maxHp: 10 });
  assert.equal(applyHealing(sheet, 5), 2);
  assert.equal(sheet.hp, 10);
});

test("older sheets normalize without losing unused fields", () => {
  const sheet = normalizeSheet({
    name: "Mage",
    hp: 20,
    maxHp: 16,
    armorClass: 14,
    initiative: 3,
    abilities: { dex: 16 },
    attacks: [{
      name: "Fireball",
      kind: "save",
      save: { ability: "dex", dc: 15, halfOnSuccess: true },
      damage: [{ dice: "8d6", bonus: 0, type: "fire" }],
    }],
  });
  assert.equal(sheet.hp, 16);
  assert.equal(sheet.ac, 14);
  assert.equal(sheet.initiativeBonus, 3);
  assert.deepEqual(sheet.abilities, { dex: 16 });
  assert.equal(sheet.attacks[0].kind, "manual");
  assert.match(sheet.attacks[0].notes, /DEX save DC 15/);
  assert.equal(sheet.attacks[0].damage, "8d6");
});

test("auto-hit attacks keep a null hit bonus", () => {
  const sheet = normalizeSheet({ attacks: [{ name: "Magic Missile", autoHit: true, damage: "3d4+3" }] });
  assert.equal(sheet.attacks[0].toHit, null);
});

test("legacy NPC visibility is honored", () => {
  assert.equal(normalizeSheet({ sheetType: "npc", playersSeeHpBar: false }).playersSeeStats, false);
  assert.equal(normalizeSheet({}).playersSeeStats, true);
});

test("action lines round-trip attack, heal, and manual actions", () => {
  const source = [
    "Longsword | attack | +5 | 1d8+3",
    "Magic Missile | attack | auto | 3d4+3",
    "Healing Word | heal | | 1d4+3",
    "Fireball | manual | | 8d6 | DEX save DC 15",
  ].join("\n");
  const actions = parseActionLines(source);
  assert.deepEqual(actions.map(({ kind, toHit, damage }) => [kind, toHit, damage]), [
    ["attack", 5, "1d8+3"],
    ["attack", null, "3d4+3"],
    ["heal", null, "1d4+3"],
    ["manual", null, "8d6"],
  ]);
  assert.deepEqual(parseActionLines(formatActionLines(actions)), actions);
});

test("damage builder formats dice and bonuses without pipe syntax", () => {
  const damage = formatDamageParts([
    { sign: 1, expression: "2d6" },
    { sign: 1, expression: "1d4" },
    { sign: -1, expression: "3" },
  ]);
  assert.equal(damage, "2d6+1d4-3");
  assert.deepEqual(parseDice(damage), [
    { sign: 1, count: 2, sides: 6 },
    { sign: 1, count: 1, sides: 4 },
    { sign: -1, value: 3 },
  ]);
});

test("action lines report useful validation errors", () => {
  assert.throws(() => parseActionLines("Sword | attack | nope | 1d8"), /hit bonus/);
  assert.throws(() => parseActionLines("Fireball | manual | | unknown"), /invalid damage dice/);
});

test("normalizeAttack reads attackStat, damageStat, and proficient", () => {
  const atk = normalizeAttack({
    name: "Longsword", kind: "attack", toHit: 3,
    attackStat: "str", damageStat: "str", proficient: true,
    damage: "1d8+3",
  });
  assert.deepEqual(atk, {
    id: "attack-1", name: "Longsword", kind: "attack", toHit: 3,
    attackStat: "str", damageStat: "str", proficient: true,
    damage: "1d8+3", notes: "",
  });
});

test("normalizeAttack treats blank or invalid stats as none", () => {
  const atk = normalizeAttack({
    name: "Dagger", kind: "attack", toHit: null,
    attackStat: "none", damageStat: "notastat", proficient: "false",
    damage: "1d4",
  });
  assert.equal(atk.attackStat, null);
  assert.equal(atk.damageStat, null);
  assert.equal(atk.proficient, false);
  assert.equal(atk.toHit, null);
});

test("normalizeAttack rolls when an attack stat or proficiency is chosen", () => {
  const withStat = normalizeAttack({
    name: "Bow", kind: "attack", damage: "1d6+2", attackStat: "dex",
  });
  assert.equal(withStat.toHit, 0); // blank bonus becomes +0, not auto-hit

  const withProf = normalizeAttack({
    name: "Slam", kind: "attack", damage: "1d6", proficient: true,
  });
  assert.equal(withProf.toHit, 0);

  const flatOnly = normalizeAttack({
    name: "Sword", kind: "attack", toHit: 5, damage: "1d8",
  });
  assert.equal(flatOnly.toHit, 5);
  assert.equal(flatOnly.attackStat, null);
});

test("actionRoll applies ability modifier and proficiency to attack, damage stat to damage", () => {
  const sheet = normalizeSheet({
    name: "Fighter", level: 5, stats: { str: 16, dex: 12 },
  });
  const atk = normalizeAttack({
    name: "Greataxe", kind: "attack", toHit: 0,
    attackStat: "str", damageStat: "str", proficient: true,
    damage: "1d12",
  });
  const roll = actionRoll(sheet, atk);
  // str 16 -> +3, proficiency at level 5 -> +3, flat toHit 0
  assert.equal(roll.toHit, 6);
  assert.equal(roll.damage, "1d12+3");
  assert.equal(roll.attackStat, "str");
  assert.equal(roll.damageStat, "str");
  assert.equal(roll.proficient, true);
  assert.equal(roll.damageMod, 3);
});

test("actionRoll uses flat bonus when no attack stat is chosen", () => {
  const sheet = normalizeSheet({ name: "Wizard", level: 3, stats: { str: 10 } });
  const atk = normalizeAttack({
    name: "Dagger", kind: "attack", toHit: 4, damage: "1d4",
  });
  const roll = actionRoll(sheet, atk);
  assert.equal(roll.toHit, 4);
  assert.equal(roll.damage, "1d4");
  assert.equal(roll.attackStat, null);
  assert.equal(roll.damageStat, null);
  assert.equal(roll.proficient, false);
});

test("actionRoll auto-hit and heal are not stat-modified", () => {
  const sheet = normalizeSheet({ name: "Cleric", level: 1, stats: { wis: 18 } });
  const auto = normalizeAttack({ name: "Missile", kind: "attack", toHit: null, damage: "3d4" });
  assert.equal(actionRoll(sheet, auto).toHit, null);
  assert.equal(actionRoll(sheet, auto).damage, "3d4");

  const heal = normalizeAttack({ name: "Heal", kind: "heal", toHit: null, damage: "1d8+4" });
  assert.equal(actionRoll(sheet, heal).toHit, null);
  assert.equal(actionRoll(sheet, heal).damage, "1d8+4");
});

test("normalizeSheet defaults type to pc and sets level", () => {
  const sheet = normalizeSheet({ name: "Fighter", stats: { str: 16 } });
  assert.equal(sheet.type, "pc");
  assert.equal(sheet.level, 1);
});

test("normalizeSheet npc has no level and type npc", () => {
  const sheet = normalizeSheet({ name: "Goblin", type: "npc", stats: { str: 10, dex: 14 } });
  assert.equal(sheet.type, "npc");
  assert.equal(sheet.level, undefined);
});

test("normalizeSheet pc accepts level and type pc", () => {
  const sheet = normalizeSheet({ name: "Fighter", type: "pc", level: 5, stats: { str: 16 } });
  assert.equal(sheet.type, "pc");
  assert.equal(sheet.level, 5);
});

test("normalizeSheet rejects invalid type", () => {
  assert.throws(() => normalizeSheet({ name: "Bad", type: "monster", stats: { str: 10 } }), /type must be/);
});

test("actionRoll npc does not add proficiency even when proficient is true", () => {
  const sheet = normalizeSheet({ name: "Ogre", type: "npc", stats: { str: 18 } });
  const atk = normalizeAttack({
    name: "Club", kind: "attack", toHit: 0,
    attackStat: "str", damageStat: "str", proficient: true,
    damage: "1d6",
  });
  const roll = actionRoll(sheet, atk);
  // str 18 -> +4, no proficiency (npc), flat toHit 0
  assert.equal(roll.toHit, 4);
  assert.equal(roll.proficient, true);
});

test("actionRoll npc attackStat still applies ability modifier", () => {
  const sheet = normalizeSheet({ name: "Ogre", type: "npc", stats: { str: 18, dex: 10 } });
  const atk = normalizeAttack({
    name: "Club", kind: "attack", toHit: 0,
    attackStat: "str", damageStat: "str",
    damage: "1d6",
  });
  const roll = actionRoll(sheet, atk);
  assert.equal(roll.toHit, 4); // str 18 -> +4, no proficiency
  assert.equal(roll.damage, "1d6+4");
});

test("exportSheetJson omits level for npc", () => {
  const sheet = normalizeSheet({ name: "Orc", type: "npc", stats: { str: 16 } });
  const json = JSON.parse(exportSheetJson(sheet));
  assert.equal(json.type, "npc");
  assert.equal(json.level, undefined);
});

test("exportSheetJson includes level for pc", () => {
  const sheet = normalizeSheet({ name: "Fighter", type: "pc", level: 5, stats: { str: 16 } });
  const json = JSON.parse(exportSheetJson(sheet));
  assert.equal(json.type, "pc");
  assert.equal(json.level, 5);
});

test("action lines round-trip attackStat, damageStat, and proficient", () => {
  const source = [
    "Longsword | attack | +3 | 1d8+3 | str | str | true |",
    "Magic Missile | attack | auto | 3d4+3 ||||",
    "Dagger | attack | +2 | 1d4 | dex | | false |",
  ].join("\n");
  const actions = parseActionLines(source);
  assert.deepEqual(actions.map(({ kind, toHit, attackStat, damageStat, proficient }) => [kind, toHit, attackStat, damageStat, proficient]), [
    ["attack", 3, "str", "str", true],
    ["attack", null, null, null, false],
    ["attack", 2, "dex", null, false],
  ]);
  assert.deepEqual(parseActionLines(formatActionLines(actions)), actions);
});

test("sheet replacement applies to the latest shape and keeps legacy fields", () => {
  const current = normalizeSheet({ name: "Old", hp: 5, maxHp: 8, abilities: { str: 12 } });
  const updated = applySheetOps(current, [{
    op: "replace",
    sheet: { name: "New", hp: 9, maxHp: 12, ac: 15, attacks: [] },
  }]);
  assert.equal(updated.name, "New");
  assert.equal(updated.hp, 9);
  assert.deepEqual(updated.abilities, { str: 12 });
});

test("field edits preserve concurrent HP changes", () => {
  const current = normalizeSheet({ hp: 10, maxHp: 20, ac: 12 });
  const damaged = applySheetOps(current, [{ op: "damage", n: 4 }]);
  const edited = applySheetOps(damaged, [{ op: "set", field: "ac", value: 16 }]);
  assert.equal(edited.hp, 6);
  assert.equal(edited.ac, 16);
});

test("max HP can be changed before setting current HP", () => {
  const sheet = normalizeSheet({ hp: 10, maxHp: 10 });
  const updated = applySheetOps(sheet, [
    { op: "set", field: "maxHp", value: 20 },
    { op: "set", field: "hp", value: 15 },
  ]);
  assert.equal(updated.maxHp, 20);
  assert.equal(updated.hp, 15);
});

test("invalid sheets are rejected", () => {
  assert.throws(() => normalizeSheet(null), /must be an object/);
});

test("character list sorts tokens and preserves the remembered selection", () => {
  const items = [
    { id: "zed", type: "IMAGE", metadata: { [SHEET_KEY]: { name: "Zed" } } },
    { id: "aster", type: "IMAGE", metadata: { [SHEET_KEY]: { name: "Aster" } } },
    { id: "hidden", type: "IMAGE", visible: false, metadata: { [SHEET_KEY]: { name: "Hidden" } } },
    { id: "attached", type: "IMAGE", attachedTo: "zed", metadata: {} },
  ];
  assert.deepEqual(buildCharacterList(items, "GM").map(({ id }) => id), ["aster", "hidden", "zed"]);
  const playerList = buildCharacterList(items, "PLAYER");
  assert.deepEqual(playerList.map(({ id }) => id), ["aster", "zed"]);
  assert.equal(chooseCharacterId(playerList, "zed"), "zed");
  assert.equal(chooseCharacterId(playerList, "removed-token"), "aster");
  assert.equal(chooseCharacterId([], "removed-token"), null);
});

test("a changed single-token map selection picks that character; nothing else does", () => {
  const ids = ["boar", "goblin"];
  // Fresh click on a listed token -> picked, with the new key.
  const first = pickFromSelection(["goblin"], null, { characterIds: ids });
  assert.deepEqual(first, { id: "goblin", key: "goblin" });
  // Same selection again (scene refresh) -> no pick, same key.
  assert.deepEqual(pickFromSelection(["goblin"], first.key, { characterIds: ids }), { id: null, key: "goblin" });
  // Order-independent key, so re-ordering a multi-selection is not a change.
  assert.equal(pickFromSelection(["boar", "goblin"], "boar\ngoblin", { characterIds: ids }).id, null);
  // Multi-select, empty selection, and unlisted items never pick.
  assert.deepEqual(pickFromSelection(["boar", "goblin"], "", { characterIds: ids }), { id: null, key: "boar\ngoblin" });
  assert.deepEqual(pickFromSelection([], "goblin", { characterIds: ids }), { id: null, key: "" });
  assert.deepEqual(pickFromSelection(["prop"], "goblin", { characterIds: ids }), { id: null, key: "prop" });
  // While an action waits for a target, the click is the target pick, not a list pick.
  assert.deepEqual(pickFromSelection(["goblin"], "boar", { characterIds: ids, pending: true }), { id: null, key: "goblin" });
  // Null/undefined selections are tolerated.
  assert.deepEqual(pickFromSelection(null, null), { id: null, key: "" });
});

test("switching to a different character cancels a pending target selection; re-choosing the same one does not", () => {
  const waitingForTarget = { attack: { name: "Bite" }, attackerId: "goblin", attackerName: "Goblin" };
  const waitingForAc = { pending: waitingForTarget, target: { id: "statue" } };
  // Picking another character in the list while an action waits for its target or AC.
  assert.equal(characterSwitchCancelsTargeting("boar", "goblin", waitingForTarget), true);
  assert.equal(characterSwitchCancelsTargeting("boar", "goblin", waitingForAc), true);
  // Clicking the already-chosen character again is not a switch.
  assert.equal(characterSwitchCancelsTargeting("goblin", "goblin", waitingForTarget), false);
  // The attacker's token leaving the scene (fallback pick, possibly none) also drops the prompt.
  assert.equal(characterSwitchCancelsTargeting("aster", "goblin", waitingForTarget), true);
  assert.equal(characterSwitchCancelsTargeting(null, "goblin", waitingForTarget), true);
  // Switching while nothing is pending is just a switch.
  assert.equal(characterSwitchCancelsTargeting("boar", "goblin", null), false);
  assert.equal(characterSwitchCancelsTargeting("boar", "goblin", undefined), false);
});

test("attack vfx ring is red for hits, bigger for crits, grey for misses, green for heals, absent otherwise", () => {
  const bounds = { width: 150, height: 150, center: { x: 10, y: 20 } };
  assert.deepEqual(attackVfxSpec("hit", bounds), { color: "#e5584f", size: 240, stroke: 3, endScale: 0.15 });
  assert.deepEqual(attackVfxSpec("crit", bounds), { color: "#ff5f55", size: 300, stroke: 4, endScale: 0.15 });
  assert.deepEqual([attackVfxSpec("miss", bounds).color, attackVfxSpec("fumble", bounds).color], ["#9aa0ad", "#9aa0ad"]);
  assert.deepEqual(attackVfxSpec("heal", bounds), { color: "#54c17b", size: 240, stroke: 3, endScale: 0.15 });
  // Sized from the larger bounds side, clamped for tiny and huge tokens; unknown outcomes get nothing.
  assert.equal(attackVfxSpec("hit", { width: 100, height: 180 }).size, 288);
  assert.equal(attackVfxSpec("hit", { width: 10, height: 10 }).size, 48);
  assert.equal(attackVfxSpec("crit", { width: 9000 }).size, 600);
  assert.equal(attackVfxSpec("hit", {}).size, 48);
  assert.equal(attackVfxSpec("manual", bounds), null);
  assert.equal(attackVfxSpec(undefined, bounds), null);
  // The shrink eases in: full size at the start, endScale at the end, monotonic, clamped outside 0..1.
  assert.equal(vfxScaleAt(0), 1);
  assert.equal(vfxScaleAt(1), 0.15);
  assert.equal(vfxScaleAt(-3), 1);
  assert.equal(vfxScaleAt(2), 0.15);
  const frames = [0, 0.25, 0.5, 0.75, 1].map((t) => vfxScaleAt(t));
  assert.ok(frames.every((v, i) => i === 0 || v < frames[i - 1]), "scale decreases every frame");
  assert.ok(frames[0] - frames[1] < frames[2] - frames[3], "shrinks slowly at first, faster later");
});

test("only CHARACTER/MOUNT-layer images, or anything already carrying a sheet, count as tokens", () => {
  const map = { id: "map", type: "IMAGE", name: "Village Map", layer: "MAP", metadata: {} };
  const prop = { id: "prop", type: "IMAGE", name: "Barrel", layer: "PROP", metadata: {} };
  const hero = { id: "hero", type: "IMAGE", name: "Aster", layer: "CHARACTER", metadata: {} };
  const mount = { id: "mount", type: "IMAGE", name: "Pony", layer: "MOUNT", metadata: {} };
  const stattedProp = { id: "door", type: "IMAGE", name: "Door", layer: "PROP", metadata: { [SHEET_KEY]: { name: "Door", maxHp: 12, hp: 12 } } };
  const shape = { id: "shape", type: "SHAPE", layer: "DRAWING", metadata: { [SHEET_KEY]: { name: "Nope", maxHp: 1 } } };
  const attached = { id: "badge", type: "IMAGE", layer: "CHARACTER", attachedTo: "hero", metadata: {} };
  assert.deepEqual([map, prop, hero, mount, stattedProp, shape, attached].map(isToken), [false, false, true, true, true, false, false]);
  // The scene map and unsheeted props never appear in the Characters list.
  assert.deepEqual(buildCharacterList([map, prop, hero, mount, stattedProp, shape], "GM").map(({ id }) => id), ["hero", "door", "mount"]);
  // Nor in initiative, even if flagged; a flagged character still rolls in.
  const flagged = [
    { ...map, metadata: { [INITIATIVE_KEY]: { initiative: 20 } } },
    { ...hero, metadata: { [INITIATIVE_KEY]: { initiative: 5 }, [SHEET_KEY]: { name: "Aster", hp: 3, maxHp: 3, ac: 10 } } },
  ];
  assert.deepEqual(buildOrder(flagged, "GM").map(({ id }) => id), ["hero"]);
});

test("turn order is sorted by initiative and includes privacy-aware sheet stats", () => {
  const items = [
    { id: "slow", type: "IMAGE", metadata: { [INITIATIVE_KEY]: { initiative: 8 }, [SHEET_KEY]: { name: "Mira", hp: 7, maxHp: 12, ac: 15 } } },
    { id: "fast", type: "IMAGE", metadata: { [INITIATIVE_KEY]: { initiative: 19 }, [SHEET_KEY]: { name: "Orin", hp: 9, maxHp: 9, ac: 17, playersSeeStats: false } } },
  ];
  const gmOrder = buildOrder(items, "GM");
  assert.deepEqual(gmOrder.map(({ id }) => id), ["fast", "slow"]);
  assert.deepEqual([gmOrder[0].hp, gmOrder[0].ac], [9, 17]);
  const playerOrder = buildOrder(items, "PLAYER");
  assert.deepEqual([playerOrder[0].hp, playerOrder[0].maxHp, playerOrder[0].ac], [null, null, null]);
  assert.equal(playerOrder[0].privateStats, true);
});

test("camera target bounds add a little framing without moving the center", () => {
  assert.deepEqual(expandBounds({
    min: { x: 10, y: 20 }, max: { x: 50, y: 60 }, width: 40, height: 40, center: { x: 30, y: 40 },
  }), {
    min: { x: 5, y: 15 }, max: { x: 55, y: 65 }, width: 50, height: 50, center: { x: 30, y: 40 },
  });
});

test("camera focus triggers only when a new active turn begins", () => {
  assert.equal(shouldFocusTurn({ active: false, currentId: null }, { active: true, currentId: "a" }), true);
  assert.equal(shouldFocusTurn({ active: true, currentId: "a" }, { active: true, currentId: "b" }), true);
  assert.equal(shouldFocusTurn({ active: true, currentId: "a" }, { active: true, currentId: "a" }), false);
  assert.equal(shouldFocusTurn({ active: true, currentId: "a" }, { active: false, currentId: null }), false);
});

test("turn order wraps rounds in either direction", () => {
  const order = [{ id: "a" }, { id: "b" }];
  assert.deepEqual(advance({ active: true, round: 2, currentId: "b" }, order), {
    active: true, round: 3, currentId: "a",
  });
  assert.deepEqual(advance({ active: true, round: 2, currentId: "a" }, order, -1), {
    active: true, round: 1, currentId: "b",
  });
  assert.deepEqual(advance({ active: true, round: 1, currentId: "gone" }, order), {
    active: true, round: 1, currentId: "a",
  });
});

test("turn metadata is normalized", () => {
  assert.deepEqual(readTurn({ [TURN_KEY]: { active: true, round: 3.8, currentId: "token" } }), {
    active: true, round: 3, currentId: "token",
  });
  assert.deepEqual(readTurn(null), { active: false, round: 0, currentId: null });
});

test("health bar stacks a track, a proportional inset fill and a centred current/max label", () => {
  const token = {
    id: "boar", type: "IMAGE", position: { x: 300, y: 200 }, scale: { x: 1, y: 1 },
    image: { width: 300, height: 300 }, grid: { dpi: 300, offset: { x: 150, y: 150 } },
  };
  const [bg, fill, text] = healthBarSpecs(token, normalizeSheet({ name: "Boar", maxHp: 30, hp: 24 }), 150);
  assert.deepEqual([bg.part, fill.part, text.part], ["bg", "fill", "text"]);
  assert.deepEqual([bg.kind, fill.kind, text.kind], ["shape", "shape", "text"]);
  assert.ok(bg.zIndex < fill.zIndex && fill.zIndex < text.zIndex);
  // Track sits centred under a 150px token and is 80% of its width.
  assert.deepEqual([bg.x, bg.y, bg.width, bg.height], [240, 279, 120, 15]);
  // The label spans the whole bar, so its centred text lands over the middle.
  assert.deepEqual([text.x, text.y, text.width, text.height], [bg.x, bg.y, bg.width, bg.height]);
  assert.equal(text.plainText, "24/30");
  assert.deepEqual([text.textAlign, text.textAlignVertical], ["CENTER", "MIDDLE"]);
  // The fill is inset inside the track and follows the hp ratio.
  const inset = fill.x - bg.x;
  assert.equal(inset, 2);
  assert.deepEqual([fill.y, fill.height], [bg.y + inset, bg.height - inset * 2]);
  assert.equal(fill.width, Math.round((bg.width - inset * 2) * (24 / 30)));
  assert.equal(fill.fillColor, "#54c17b");
  assert.equal(fill.fillOpacity, 1);

  const [, deadFill, deadText] = healthBarSpecs(token, normalizeSheet({ maxHp: 30, hp: 0 }), 150);
  assert.equal(deadText.plainText, "0/30");
  assert.equal(deadFill.fillOpacity, 0);
  assert.equal(deadFill.fillColor, "#e5584f");
  const [, hurtFill] = healthBarSpecs(token, normalizeSheet({ maxHp: 40, hp: 20 }), 150);
  assert.equal(hurtFill.fillColor, "#f0a44a");
  // Hidden tokens keep hidden bars; everything stays attached to the token.
  const [hiddenBg] = healthBarSpecs({ ...token, visible: false }, normalizeSheet({ maxHp: 30, hp: 30 }), 150);
  assert.deepEqual([hiddenBg.visible, hiddenBg.tokenId], [false, "boar"]);
});

test("library entries are stored at full health and applied under the token's name", () => {
  assert.equal(LIBRARY_KEY, "rodeo.arcanearena.combat/library");
  const entry = librarySheet({ name: "Goblin", maxHp: 21, hp: 4, tempHp: 5, ac: 15, attacks: [] });
  assert.deepEqual([entry.hp, entry.maxHp, entry.tempHp], [21, 21, 0]);
  const applied = sheetForToken(entry, { name: "Goblin 2", text: { plainText: "label is ignored when named" } });
  assert.deepEqual([applied.name, applied.hp, applied.maxHp, applied.ac, applied.playersSeeStats], ["Goblin 2", 21, 21, 15, true]);
  assert.equal(sheetForToken(entry, { name: "" }).name, "Goblin");
  assert.equal(sheetForToken(entry, { text: { plainText: "Label" } }).name, "Label");
  assert.equal(sheetForToken(entry, null).name, "Goblin");
  const hidden = sheetForToken(librarySheet({ name: "Spy", maxHp: 9, playersSeeStats: false }), { name: "Spy" });
  assert.equal(hidden.playersSeeStats, false);
});

test("library upserts by id or name, removes, normalizes junk, and refuses to overflow", () => {
  let seq = 0;
  const newId = () => `lib-${++seq}`;
  assert.deepEqual(normalizeLibrary(null), { version: 1, entries: [] });
  // Bare lists and wrappers without entries are not a library.
  assert.deepEqual(normalizeLibrary([{ id: "x", name: "Bare" }]).entries, []);
  assert.deepEqual(normalizeLibrary({ version: 1 }).entries, []);

  const goblin = { name: "Goblin", maxHp: 7, ac: 15, hp: 1 };
  const first = upsertLibraryEntry(normalizeLibrary(null), goblin, { newId });
  assert.deepEqual([first.replaced, first.entry.id, first.entry.sheet.hp, first.library.entries.length], [false, "lib-1", 7, 1]);
  // Same name (any case/whitespace) updates in place instead of duplicating.
  const renamed = upsertLibraryEntry(first.library, { ...goblin, name: "  goblin ", maxHp: 9 }, { newId });
  assert.deepEqual([renamed.replaced, renamed.entry.id, renamed.entry.sheet.name, renamed.entry.sheet.maxHp], [true, "lib-1", "goblin", 9]);
  assert.deepEqual(renamed.library.entries, [{ id: "lib-1", sheet: renamed.entry.sheet }]);
  const other = upsertLibraryEntry(renamed.library, { name: "Orc", maxHp: 12 }, { newId });
  assert.deepEqual(other.library.entries.map((e) => e.id), ["lib-1", "lib-2"]);
  // An explicit id wins over the name match.
  const byId = upsertLibraryEntry(other.library, { name: "goblin", maxHp: 30 }, { replaceId: "lib-2", newId });
  assert.deepEqual([byId.replaced, byId.entry.id, byId.entry.sheet.name, byId.library.entries.length], [true, "lib-2", "goblin", 2]);
  assert.deepEqual(byId.library.entries.map((e) => [e.id, e.sheet.name, e.sheet.maxHp]), [["lib-1", "goblin", 9], ["lib-2", "goblin", 30]]);
  assert.deepEqual([findLibraryEntry(byId.library, { id: "lib-2" }).sheet.maxHp, findLibraryEntry(byId.library, { name: "GOBLIN" }).sheet.maxHp], [30, 9]);
  assert.equal(findLibraryEntry(byId.library, { id: "nope", name: "nope" }), null);

  const removed = removeLibraryEntry(byId.library, "lib-1");
  assert.deepEqual(removed.entries.map((e) => e.sheet.name), ["goblin"]);
  assert.equal(removeLibraryEntry(removed, "missing").entries.length, 1);

  // Normalization drops junk, repairs missing ids from the raw position, dedupes repeated ones and keeps order.
  const messy = normalizeLibrary({ version: 1, entries: [
    null, "text", { id: "a", sheet: { name: "A", maxHp: 3 } }, { id: "a", sheet: { name: "Duplicate id" } },
    { sheet: { name: "No id" } }, { id: "bad", sheet: null }, { id: "", sheet: { name: "x".repeat(60), hp: 2, maxHp: 5 } },
  ] });
  assert.deepEqual(messy.entries.map((e) => [e.id, e.sheet.name, e.sheet.hp]), [["a", "A", 3], ["entry-5", "No id", 10], ["entry-7", "x".repeat(48), 5]]);

  const full = { entries: Array.from({ length: MAX_LIBRARY_ENTRIES + 5 }, (_, i) => ({ id: `e${i}`, sheet: { name: `N${i}` } })) };
  assert.equal(normalizeLibrary(full).entries.length, MAX_LIBRARY_ENTRIES);
  assert.throws(() => upsertLibraryEntry(full, { name: "New" }), /full/);
  assert.equal(upsertLibraryEntry(full, { name: "n3", maxHp: 44 }).entry.sheet.maxHp, 44);

  // JSON pasted into the library (same format as the editor export) becomes an entry.
  const fromJson = upsertLibraryEntry(null, parseSheetJson('{"name":"Orc","maxHp":12,"hp":3,"ac":13}'), { newId });
  assert.deepEqual([fromJson.entry.sheet.name, fromJson.entry.sheet.hp], ["Orc", 12]);
});

test("ability scores, modifiers, and proficiency bonus follow 5e rules", () => {
  const sheet = normalizeSheet({
    name: "Aelar",
    level: 5,
    className: "Wizard",
    ancestry: "Elf",
    background: "Sage",
    speed: 35,
    stats: { str: 8, dex: 16, con: 14, int: 18, wis: 12, cha: 10 },
  });
  assert.equal(sheet.level, 5);
  assert.deepEqual([sheet.className, sheet.ancestry, sheet.background, sheet.speed], ["Wizard", "Elf", "Sage", 35]);
  assert.deepEqual(sheet.stats, { str: 8, dex: 16, con: 14, int: 18, wis: 12, cha: 10 });
  assert.deepEqual(ABILITY_KEYS.map((key) => [key, abilityModifier(sheet.stats[key])]), [
    ["str", -1], ["dex", 3], ["con", 2], ["int", 4], ["wis", 1], ["cha", 0],
  ]);
  assert.deepEqual([1, 4, 5, 8, 9, 12, 13, 16, 17, 20].map(proficiencyBonus),
    [2, 2, 3, 3, 4, 4, 5, 5, 6, 6]);
  // Scores, level and speed are clamped to sane sheet ranges.
  const wild = normalizeSheet({ level: 99, speed: 999, stats: { str: 0, dex: 99 } });
  assert.deepEqual([wild.level, wild.speed, wild.stats.str, wild.stats.dex], [20, 120, 1, 30]);
  assert.deepEqual(normalizeSheet({}).stats, { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 });
});

test("ability scores accept common aliases and old sheets keep their data", () => {
  const fromNames = normalizeSheet({ abilities: { Strength: 15, DEX: 14, constitution: 13 } });
  assert.deepEqual(fromNames.stats, { str: 15, dex: 14, con: 13, int: 10, wis: 10, cha: 10 });
  // Legacy `abilities` survives when a newer `stats` key exists alongside it.
  const legacy = normalizeSheet({ stats: { str: 12 }, abilities: { str: 9, dex: 16 } });
  assert.deepEqual(legacy.stats, { str: 12, dex: 10, con: 10, int: 10, wis: 10, cha: 10 });
  assert.deepEqual(legacy.abilities, { str: 9, dex: 16 });
});

test("level, class, and stats can be changed through sheet ops", () => {
  const current = normalizeSheet({ name: "Aelar", level: 3, stats: { int: 16 } });
  const updated = applySheetOps(current, [
    { op: "set", field: "level", value: 7 },
    { op: "set", field: "className", value: "Wizard" },
    { op: "set", field: "stats", value: { int: 18, dex: 14 } },
    { op: "set", field: "speed", value: 30 },
  ]);
  assert.deepEqual([updated.level, updated.className, updated.speed], [7, "Wizard", 30]);
  assert.deepEqual(updated.stats, { str: 10, dex: 14, con: 10, int: 18, wis: 10, cha: 10 });
  // Malformed stats ops are dropped at the boundary.
  assert.deepEqual(sanitizeOps([{ op: "set", field: "stats", value: "nope" }]), []);
  assert.deepEqual(sanitizeOps([{ op: "set", field: "stats", value: { int: 99 } }]), [
    { op: "set", field: "stats", value: { str: 10, dex: 10, con: 10, int: 30, wis: 10, cha: 10 } },
  ]);
});

test("sheet JSON export includes level, tags, speed, and stats", () => {
  const sheet = normalizeSheet({
    name: "Aelar", level: 4, className: "Wizard", ancestry: "Elf", speed: 35,
    stats: { int: 18, dex: 14 }, maxHp: 24, hp: 20,
  });
  const exported = JSON.parse(exportSheetJson(sheet));
  assert.deepEqual(
    [exported.level, exported.className, exported.ancestry, exported.speed, exported.stats.int, exported.stats.dex],
    [4, "Wizard", "Elf", 35, 18, 14],
  );
  assert.deepEqual(parseSheetJson(JSON.stringify(exported)).stats, sheet.stats);
  assert.deepEqual(buildOrder([
    { id: "pc", type: "IMAGE", metadata: { [INITIATIVE_KEY]: { initiative: 12 }, [SHEET_KEY]: exported } },
  ], "GM")[0].level, 4);
});

test("library keeps stats and tags, and applying preserves them under the token name", () => {
  const entry = librarySheet({
    name: "Goblin Shaman", level: 3, className: "Druid", ancestry: "Goblin",
    speed: 30, maxHp: 18, hp: 5, tempHp: 4, stats: { wis: 16, dex: 14 }, attacks: [],
  });
  const applied = sheetForToken(entry, { name: "Shaman 2" });
  assert.deepEqual(
    [applied.name, applied.level, applied.className, applied.ancestry, applied.stats.wis, applied.stats.dex],
    ["Shaman 2", 3, "Druid", "Goblin", 16, 14],
  );
  assert.deepEqual([applied.hp, applied.maxHp, applied.tempHp], [18, 18, 0]);
});

test("sheet requests become undo steps only when something changed", () => {
  const before = normalizeSheet({ name: "Goblin", hp: 20, maxHp: 20, tempHp: 4, ac: 15 });
  const damaged = applySheetOps(before, [{ op: "damage", n: 6 }]);
  const hpStep = sheetHistoryEntry({ id: "s1", by: "gm", tokenId: "goblin", name: "Goblin", ops: [{ op: "damage", n: 6 }], before, after: damaged });
  assert.deepEqual(hpStep, { id: "s1", by: "gm", label: "Goblin took 6 damage", tokenId: "goblin", kind: "hp", hp: [20, 18], temp: [4, 0] });
  // A caller's own label wins, with whitespace tidied and length capped.
  assert.equal(sheetHistoryEntry({ id: "s2", tokenId: "goblin", ops: [{ op: "damage", n: 6 }], before, after: damaged, label: "  Thorin   — Longsword → Goblin  " }).label, "Thorin — Longsword → Goblin");
  assert.equal(sheetHistoryEntry({ id: "s2", tokenId: "goblin", ops: [{ op: "damage", n: 6 }], before, after: damaged, label: "x".repeat(300) }).label.length, 96);

  // Anything that is not pure HP keeps the previous sheet and a signature of the result.
  const edited = applySheetOps(before, [{ op: "set", field: "ac", value: 17 }]);
  const editStep = sheetHistoryEntry({ id: "s3", by: "p1", tokenId: "goblin", name: "Goblin", ops: [{ op: "set", field: "ac", value: 17 }], before, after: edited });
  assert.equal(editStep.kind, "edit");
  assert.deepEqual(editStep.before, before);
  assert.equal(editStep.label, "Goblin: statblock edited");
  assert.equal(typeof editStep.afterSig, "string");
  const removed = sheetHistoryEntry({ id: "s4", tokenId: "goblin", name: "Goblin", ops: [{ op: "remove" }], before, after: null });
  assert.deepEqual([removed.kind, removed.before, typeof removed.afterSig], ["edit", before, "string"]);
  const added = sheetHistoryEntry({ id: "s5", tokenId: "goblin", name: "Goblin", ops: [{ op: "replace", sheet: edited }], before: null, after: edited });
  assert.deepEqual([added.kind, added.before, added.label], ["edit", null, "Goblin: statblock added"]);
  assert.notEqual(removed.afterSig, added.afterSig);
  // A request that mixes an HP change with an edit is treated as an edit.
  const mixed = sheetHistoryEntry({ id: "s6", tokenId: "goblin", name: "Goblin", ops: [{ op: "damage", n: 2 }, { op: "set", field: "ac", value: 17 }], before, after: applySheetOps(before, [{ op: "damage", n: 2 }, { op: "set", field: "ac", value: 17 }]) });
  assert.equal(mixed.kind, "edit");

  // Nothing changed, or there is no token: no step.
  assert.equal(sheetHistoryEntry({ id: "s7", tokenId: "goblin", ops: [{ op: "damage", n: 6 }], before, after: before }), null);
  assert.equal(sheetHistoryEntry({ id: "s8", tokenId: "goblin", ops: [{ op: "damage", n: 6 }], before: null, after: null }), null);
  assert.equal(sheetHistoryEntry({ id: "s9", tokenId: "", ops: [], before, after: edited }), null);
  // The step survives a round trip through scene metadata.
  assert.deepEqual(readHistory({ [HISTORY_KEY]: JSON.parse(JSON.stringify({ version: 1, entries: [hpStep, editStep, removed, added] })) }).entries,
    [hpStep, editStep, removed, added]);
});

test("fallback labels describe what a request did", () => {
  assert.equal(describeSheetOps([{ op: "damage", n: 7 }], "Goblin"), "Goblin took 7 damage");
  assert.equal(describeSheetOps([{ op: "heal", n: 3 }], "Goblin"), "Goblin healed 3");
  assert.equal(describeSheetOps([{ op: "damage", n: 2 }, { op: "damage", n: 3 }], "Goblin"), "Goblin took 5 damage");
  assert.equal(describeSheetOps([{ op: "replace", sheet: {} }], "Goblin", false), "Goblin: statblock added");
  assert.equal(describeSheetOps([{ op: "replace", sheet: {} }], "Goblin"), "Goblin: statblock replaced");
  assert.equal(describeSheetOps([{ op: "remove" }], "Goblin"), "Goblin: statblock removed");
  assert.equal(describeSheetOps([{ op: "set", field: "ac", value: 16 }], "Goblin"), "Goblin: statblock edited");
  assert.equal(describeSheetOps([{ op: "damage", n: 2 }, { op: "set", field: "ac", value: 16 }], "Goblin"), "Goblin: statblock edited");
  assert.equal(describeSheetOps(null), "Token: statblock edited");
});

test("an HP step gives back exactly what it took, even after other hits", () => {
  const start = normalizeSheet({ name: "Goblin", hp: 20, maxHp: 20, tempHp: 4 });
  const first = applySheetOps(start, [{ op: "damage", n: 6 }]); // temp soaks 4, hp 20 -> 18
  const second = applySheetOps(first, [{ op: "damage", n: 5 }]); // 18 -> 13
  const step1 = sheetHistoryEntry({ id: "a", tokenId: "g", ops: [{ op: "damage", n: 6 }], before: start, after: first });
  const step2 = sheetHistoryEntry({ id: "b", tokenId: "g", ops: [{ op: "damage", n: 5 }], before: first, after: second });
  assert.deepEqual([first.hp, first.tempHp, second.hp], [18, 0, 13]);

  // Newest first: an exact restore.
  assert.deepEqual(planSheetUndo(step2, second), { ops: [{ op: "set", field: "hp", value: 18 }] });
  // Out of order: still exactly the 2 hp and 4 temp that step took.
  const plan = planSheetUndo(step1, second);
  assert.deepEqual(plan, { ops: [{ op: "set", field: "hp", value: 15 }, { op: "set", field: "tempHp", value: 4 }] });
  // With both steps taken back, the token is where it started.
  const afterStep1 = applySheetOps(second, plan.ops);
  assert.deepEqual(afterStep1, { ...second, hp: 15, tempHp: 4 });
  assert.deepEqual(applySheetOps(afterStep1, planSheetUndo(step2, afterStep1).ops), start);

  // Already back: nothing to write, and a retry cannot apply the change twice.
  assert.deepEqual(planSheetUndo(step1, start), { ops: [] });
  // Undoing a heal takes the healing back.
  const healed = applySheetOps(first, [{ op: "heal", n: 5 }]);
  const healStep = sheetHistoryEntry({ id: "c", tokenId: "g", ops: [{ op: "heal", n: 5 }], before: first, after: healed });
  assert.deepEqual(planSheetUndo(healStep, healed), { ops: [{ op: "set", field: "hp", value: 18 }] });
  // HP never goes past the current maximum or below zero.
  const lowered = normalizeSheet({ name: "Goblin", hp: 8, maxHp: 8 });
  assert.deepEqual(planSheetUndo(step1, lowered), { ops: [{ op: "set", field: "tempHp", value: 4 }] }); // 8 + 2 is already the max
  assert.equal(planSheetUndo(step2, lowered), null); // hp is already at the max and the step touched no temp HP
  assert.deepEqual(planSheetUndo(healStep, normalizeSheet({ hp: 2, maxHp: 20 })), { ops: [{ op: "set", field: "hp", value: 0 }] });
  // No sheet left on the token: nothing to give back to.
  assert.equal(planSheetUndo(step1, null), null);
  assert.equal(planSheetUndo({ kind: "edit", tokenId: "g", before: null, afterSig: "x" }, second), null);
  assert.equal(planSheetUndo(null, second), null);
});

test("a statblock step restores the previous sheet only while nothing else touched it", () => {
  const before = normalizeSheet({ name: "Goblin", hp: 7, maxHp: 7, ac: 15 });
  const after = applySheetOps(before, [{ op: "set", field: "ac", value: 17 }]);
  const step = sheetHistoryEntry({ id: "e", tokenId: "g", ops: [{ op: "set", field: "ac", value: 17 }], before, after });
  assert.deepEqual(planSheetUndo(step, after), { ops: [{ op: "replace", sheet: before }] });
  assert.deepEqual(applySheetOps(after, planSheetUndo(step, after).ops), before);
  // An HP hit since then is not overwritten.
  assert.equal(planSheetUndo(step, applySheetOps(after, [{ op: "damage", n: 3 }])), null);
  // Already back.
  assert.deepEqual(planSheetUndo(step, before), { ops: [] });
  // A step that created the sheet removes it again.
  const created = sheetHistoryEntry({ id: "c", tokenId: "g", ops: [{ op: "replace", sheet: after }], before: null, after });
  assert.deepEqual(planSheetUndo(created, after), { ops: [], remove: true });
  assert.deepEqual(planSheetUndo(created, null), { ops: [] }); // already gone
  assert.equal(planSheetUndo(created, before), null); // a different sheet is there now
  // A step that removed the sheet puts it back.
  const removed = sheetHistoryEntry({ id: "r", tokenId: "g", ops: [{ op: "remove" }], before, after: null });
  assert.deepEqual(planSheetUndo(removed, null), { ops: [{ op: "replace", sheet: before }] });
  assert.equal(planSheetUndo(removed, after), null);
});

test("initiative steps restore the previous value, all tokens or nothing", () => {
  const added = initiativeHistoryEntry({ id: "i1", by: "gm", action: "add", items: [
    { id: "a", name: "Aster", before: null, after: 14 }, { id: "b", name: "Boar", before: null, after: 9 },
  ] });
  assert.deepEqual(added, { id: "i1", by: "gm", kind: "initiative", label: "Added to initiative: Aster, Boar", items: [{ id: "a", before: null, after: 14 }, { id: "b", before: null, after: 9 }] });
  assert.deepEqual(planInitiativeUndo(added, { a: 14, b: 9 }), [{ id: "a", initiative: null }, { id: "b", initiative: null }]);
  assert.deepEqual(planInitiativeUndo(added, { a: null, b: null }), []); // already back
  assert.equal(planInitiativeUndo(added, { a: 14 }), null); // a token left the scene
  assert.equal(planInitiativeUndo(added, { a: 14, b: 12 }), null); // one moved on

  const set = initiativeHistoryEntry({ id: "i2", action: "set", items: [{ id: "a", name: "Aster", before: 14, after: 20 }] });
  assert.equal(set.label, "Initiative: Aster 14 → 20");
  assert.deepEqual(planInitiativeUndo(set, { a: 20 }), [{ id: "a", initiative: 14 }]);
  assert.deepEqual(planInitiativeUndo(set, { a: 14 }), []);
  assert.equal(planInitiativeUndo(set, { a: 18 }), null);
  const firstSet = initiativeHistoryEntry({ id: "i3", action: "set", items: [{ id: "a", name: "Aster", before: null, after: 14 }] });
  assert.equal(firstSet.label, "Added Aster to initiative at 14");
  const removed = initiativeHistoryEntry({ id: "i4", action: "remove", items: [{ id: "a", name: "Aster", before: 14, after: null }] });
  assert.equal(removed.label, "Removed from initiative: Aster");
  assert.deepEqual(planInitiativeUndo(removed, { a: null }), [{ id: "a", initiative: 14 }]);
  // Nothing actually changed: no step.
  assert.equal(initiativeHistoryEntry({ id: "i5", action: "set", items: [{ id: "a", name: "Aster", before: 14, after: 14 }, { id: "b", name: "Boar", before: null, after: null }] }), null);
  assert.equal(initiativeHistoryEntry({ id: "i6", action: "add", items: [] }), null);
  assert.equal(planInitiativeUndo({ kind: "turn" }, { a: 14 }), null);
});

test("turn steps move the pointer back, and labels name the combatants", () => {
  const order = [{ id: "a", name: "Aster" }, { id: "b", name: "Boar" }];
  const idle = { ...EMPTY_TURN };
  const started = { active: true, round: 1, currentId: "a" };
  const second = { active: true, round: 1, currentId: "b" };
  const wrapped = { active: true, round: 2, currentId: "a" };
  assert.equal(describeTurnOp("start", idle, started, order), "Combat started: Aster first");
  assert.equal(describeTurnOp("next", started, second, order), "Turn: Aster → Boar");
  assert.equal(describeTurnOp("next", second, wrapped, order), "Turn: Boar → Aster (round 2)");
  assert.equal(describeTurnOp("previous", wrapped, second, order), "Turn: Aster → Boar (round 1)");
  assert.equal(describeTurnOp("end", second, idle, order), "Combat ended");
  assert.equal(describeTurnOp("next", idle, started, order), "Turn: Aster (round 1)");
  assert.equal(describeTurnOp("next", second, { active: true, round: 1, currentId: "gone" }, order), "Turn: Boar → someone");

  const step = turnHistoryEntry({ id: "t1", by: "gm", label: describeTurnOp("next", started, second, order), before: started, after: second });
  assert.deepEqual(step, { id: "t1", by: "gm", kind: "turn", label: "Turn: Aster → Boar", before: started, after: second });
  assert.deepEqual(planTurnUndo(step, second), started);
  assert.deepEqual(planTurnUndo(step, started), started); // already back
  assert.equal(planTurnUndo(step, wrapped), null); // moved on
  assert.equal(planTurnUndo(step, idle), null);
  assert.equal(turnHistoryEntry({ id: "t2", before: second, after: second }), null);
  assert.equal(planTurnUndo({ kind: "hp" }, second), null);
  // Stored turn steps are normalized on the way in.
  assert.deepEqual(readHistory({ [HISTORY_KEY]: { entries: [{ ...step, after: { active: true, round: 1.9, currentId: "b" } }] } }).entries[0].after, second);
});

test("history keeps the newest steps within its count and size budget", () => {
  const step = (id, by = "gm") => ({ id, by, kind: "hp", label: `step ${id}`, tokenId: "g", hp: [10, 5], temp: [0, 0] });
  assert.equal(HISTORY_KEY, "rodeo.arcanearena.combat/history");
  assert.deepEqual(readHistory(null), { version: 1, entries: [] });
  assert.deepEqual(readHistory({ [HISTORY_KEY]: { entries: "nope" } }), { version: 1, entries: [] });
  assert.deepEqual(readHistory({ [HISTORY_KEY]: { entries: [step("a")] } }).entries, [step("a")]);

  // Only the newest MAX_HISTORY_ENTRIES steps are kept.
  let history = { version: 1, entries: [] };
  for (let i = 1; i <= MAX_HISTORY_ENTRIES + 5; i++) history = pushHistory(history, step(`s${i}`));
  assert.equal(history.entries.length, MAX_HISTORY_ENTRIES);
  assert.deepEqual(history.entries.map((entry) => entry.id), Array.from({ length: MAX_HISTORY_ENTRIES }, (_, i) => `s${i + 6}`));
  assert.deepEqual(dropHistoryEntry(history, "s7").entries.map((entry) => entry.id), history.entries.map((entry) => entry.id).filter((id) => id !== "s7"));

  // Malformed steps are dropped rather than trusted; a repeated id is kept once.
  const messy = readHistory({ [HISTORY_KEY]: { entries: [
    step("a"), step("a"), null, "x", { id: "b" }, { ...step("c"), hp: [1] }, { ...step("d"), kind: "weird" },
    { ...step("e"), by: 5 }, { ...step("f"), hp: [10, -1] }, { ...step("g"), temp: [0, 1.5] },
    { id: "h", by: "gm", kind: "edit", tokenId: "g", before: "nope", afterSig: "x" },
    { id: "i", by: "gm", kind: "edit", tokenId: "g", before: null, afterSig: "x" },
    { id: "j", by: "gm", kind: "initiative", items: [{ id: "a", before: 1, after: "x" }] },
    { id: "k", by: "gm", kind: "turn", before: { active: true }, after: null },
    { ...step("l"), label: "x".repeat(300) },
  ] } });
  assert.deepEqual(messy.entries.map((entry) => entry.id), ["a", "e", "i", "l"]);
  assert.deepEqual(messy.entries.map((entry) => entry.by), ["gm", "", "gm", "gm"]);
  assert.equal(messy.entries[3].label.length, 96);
  // A malformed step is never appended.
  assert.deepEqual(pushHistory({ version: 1, entries: [step("keep")] }, { id: "nope" }).entries.map((entry) => entry.id), ["keep"]);

  // Big statblock steps push older ones out instead of blowing the budget.
  const big = (id, attacks = 9) => ({
    id, by: "gm", kind: "edit", label: id, tokenId: "g", afterSig: "sig",
    before: normalizeSheet({ name: "Big", attacks: Array.from({ length: attacks }, () => ({ name: "y".repeat(40), notes: "z".repeat(160), damage: "1d8" })) }),
  });
  const bigSize = JSON.stringify(big("x")).length;
  assert.ok(bigSize > MAX_HISTORY_BYTES / 4 && bigSize < MAX_HISTORY_BYTES / 2, `a big step is ${bigSize} bytes`);
  let heavy = pushHistory({ version: 1, entries: [step("old")] }, big("b1"));
  heavy = pushHistory(heavy, big("b2"));
  heavy = pushHistory(heavy, big("b3"));
  heavy = pushHistory(heavy, big("b4"));
  assert.ok(JSON.stringify(heavy).length <= MAX_HISTORY_BYTES);
  assert.equal(heavy.entries.at(-1).id, "b4");
  assert.ok(!heavy.entries.some((entry) => entry.id === "old"));
  assert.ok(heavy.entries.length < 4);
  // A single step larger than the whole budget is not recorded at all.
  const huge = big("huge", 32);
  assert.ok(JSON.stringify(huge).length > MAX_HISTORY_BYTES);
  assert.deepEqual(pushHistory(heavy, huge).entries.map((entry) => entry.id), heavy.entries.map((entry) => entry.id));
});

test("a GM reverts the newest step; anyone else reverts only their own newest step", () => {
  const history = { version: 1, entries: [step("a", "gm"), step("b", "p1"), step("c", "gm"), step("d", "p2")] };
  function step(id, by) { return { id, by, kind: "hp", label: id, tokenId: "g", hp: [10, 5], temp: [0, 0] }; }
  assert.deepEqual(pickUndoEntry(history, { by: "gm", any: true }), { entry: step("d", "p2"), index: 3 });
  assert.deepEqual(pickUndoEntry(history, { by: "p1" }), { entry: step("b", "p1"), index: 1 });
  assert.deepEqual(pickUndoEntry(history, { by: "p2" }), { entry: step("d", "p2"), index: 3 });
  assert.equal(pickUndoEntry(history, { by: "p3" }), null);
  assert.equal(pickUndoEntry(history, { by: "" }), null);
  assert.equal(pickUndoEntry(history), null);
  assert.equal(pickUndoEntry({ version: 1, entries: [] }, { by: "gm", any: true }), null);
});

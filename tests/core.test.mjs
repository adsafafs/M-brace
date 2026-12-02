import test from "node:test";
import assert from "node:assert/strict";
import {
  ABILITIES,
  ABILITY_KEYS,
  INITIATIVE_KEY,
  LIBRARY_KEY,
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
  expandBounds,
  exportSheetJson,
  findLibraryEntry,
  formatActionLines,
  formatDamageParts,
  healthBarSpecs,
  isToken,
  librarySheet,
  normalizeLibrary,
  normalizeSheet,
  parseActionLines,
  parseDice,
  parseSheetJson,
  pickFromSelection,
  proficiencyBonus,
  readTurn,
  removeLibraryEntry,
  rollDamage,
  sanitizeOps,
  sheetForToken,
  shouldFocusTurn,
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

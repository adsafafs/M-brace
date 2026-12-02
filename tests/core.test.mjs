import test from "node:test";
import assert from "node:assert/strict";
import {
  INITIATIVE_KEY,
  SHEET_KEY,
  TURN_KEY,
  advance,
  applyDamage,
  applyHealing,
  applySheetOps,
  buildCharacterList,
  buildOrder,
  chooseCharacterId,
  expandBounds,
  formatActionLines,
  formatDamageParts,
  healthBarSpecs,
  normalizeSheet,
  parseActionLines,
  parseDice,
  readTurn,
  rollDamage,
  shouldFocusTurn,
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

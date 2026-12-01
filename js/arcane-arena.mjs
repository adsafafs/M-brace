/**
 * Arcane Arena — all first-party runtime logic in one file.
 * Page entry points are selected by body[data-app]; only the Owlbear SDK is
 * kept separate as a vendored third-party dependency.
 */
let OBR = null;
let isImage = () => false;
let buildShape = null;
let buildText = null;
if (typeof window !== "undefined") {
  const sdk = await import("./vendor/obr-sdk.mjs");
  OBR = sdk.default;
  isImage = sdk.isImage;
  buildShape = sdk.buildShape;
  buildText = sdk.buildText;
}

// ------------------------------- constants & core helpers
export const ID = "rodeo.arcanearena.combat";
export const SHEET_KEY = `${ID}/sheet`;
export const INITIATIVE_KEY = `${ID}/initiative`;
export const TURN_KEY = `${ID}/turn`;
export const CHANNEL = `${ID}/events`;
export const STATBLOCK_POPOVER_ID = `${ID}/popover/statblock`;
export const EMPTY_TURN = Object.freeze({ active: false, round: 0, currentId: null });
export const STATBLOCK_URL = new URL("../statblock.html", import.meta.url).href;

const APPLIED_KEY = `${ID}/applied`;
const LEGACY_OPS_KEY = `${SHEET_KEY}/ops`;
const OVERLAY_KEY = `${ID}/overlay`;

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const int = (v, fallback, min, max) => {
  const n = typeof v === "string" && !v.trim() ? NaN : Number(v);
  return Number.isFinite(n) ? clamp(Math.trunc(n), min, max) : fallback;
};
const getRole = () => OBR.player.getRole().catch(() => "PLAYER");
const notify = (text, variant = "DEFAULT") => OBR.notification.show(text, variant).catch(() => {});
const syncTheme = () =>
  OBR.theme.getTheme().then((t) => document.body.classList.toggle("light", t.mode === "LIGHT")).catch(() => {});

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function injectStyles(id, css) {
  if (typeof document === "undefined" || $(id)) return;
  const style = document.createElement("style");
  style.id = id;
  style.textContent = css;
  document.head.appendChild(style);
}

// ------------------------------- dice
export function parseDice(expression) {
  const text = String(expression ?? "").replace(/\s+/g, "").toLowerCase();
  if (!text || text.length > 80) return null;
  const terms = [];
  let diceCount = 0;
  let i = 0;
  while (i < text.length) {
    if (terms.length >= 12) return null;
    let sign = 1;
    if (text[i] === "+" || text[i] === "-") {
      sign = text[i++] === "-" ? -1 : 1;
    } else if (i !== 0) {
      return null;
    }
    const m = /^(?:(\d*)d(\d+)|(\d+))/.exec(text.slice(i));
    if (!m) return null;
    i += m[0].length;
    if (m[3] !== undefined) {
      const value = Number(m[3]);
      if (!Number.isSafeInteger(value) || value > 999999) return null;
      terms.push({ sign, value });
      continue;
    }
    const count = m[1] === "" ? 1 : Number(m[1]);
    const sides = Number(m[2]);
    if (!Number.isInteger(count) || count < 1 || count > 100) return null;
    if (!Number.isInteger(sides) || sides < 2 || sides > 1000) return null;
    if ((diceCount += count) > 200) return null;
    terms.push({ sign, count, sides });
  }
  return terms.length ? terms : null;
}

export const rollDie = (sides) => Math.floor(Math.random() * sides) + 1;

export function rollD20(mode = "normal") {
  const rolls = [rollDie(20)];
  if (mode !== "normal") rolls.push(rollDie(20));
  const kept = mode === "advantage" ? Math.max(...rolls) : mode === "disadvantage" ? Math.min(...rolls) : rolls[0];
  return { kept, rolls, mode };
}

export function rollDamage(expression, critical = false) {
  const terms = parseDice(expression);
  if (!terms) throw new Error(`Invalid dice expression: ${expression}`);
  let total = 0;
  const details = terms.map((t) => {
    const sign = t.sign < 0 ? "-" : "+";
    if (t.sides === undefined) {
      total += t.sign * t.value;
      return `${sign}${t.value}`;
    }
    const count = t.count * (critical ? 2 : 1);
    const rolls = Array.from({ length: count }, () => rollDie(t.sides));
    total += t.sign * rolls.reduce((a, b) => a + b, 0);
    return `${sign}${count}d${t.sides} [${rolls.join(",")}]`;
  });
  return {
    total: Math.max(0, total),
    detail: details.join(" ").replace(/^\+/, "") || "0",
  };
}

export function formatMod(value) {
  const n = Math.trunc(Number(value) || 0);
  return n >= 0 ? `+${n}` : String(n);
}

// ------------------------------- sheet model
export function defaultSheet(name = "New Character") {
  return {
    version: 1,
    name: String(name || "New Character").slice(0, 48),
    maxHp: 10,
    hp: 10,
    tempHp: 0,
    ac: 10,
    initiativeBonus: 0,
    playersSeeStats: true,
    attacks: [],
  };
}

function damagePart(v) {
  if (typeof v === "number" || typeof v === "string") return String(v).trim();
  if (!v || typeof v !== "object") return "";
  const formula = String(v.dice ?? v.formula ?? v.expression ?? v.damage ?? "").trim();
  const bonus = int(v.bonus ?? v.mod ?? 0, 0, -999, 999);
  return !formula ? String(bonus) : `${formula}${bonus > 0 ? "+" : ""}${bonus || ""}`;
}

export function normalizeAttack(input, index = 0) {
  if (!input || typeof input !== "object") return null;
  const oldKind = String(input.kind ?? input.type ?? "attack").toLowerCase();
  const kind = oldKind === "heal" ? "heal" : oldKind === "save" || oldKind === "manual" ? "manual" : "attack";
  const rawDamage = input.damage ?? input.damageFormula ?? input.dice ?? input.formula ?? (kind === "heal" ? "1d8" : "1");
  let damage = (Array.isArray(rawDamage) ? rawDamage : [rawDamage])
    .map(damagePart)
    .filter(Boolean)
    .join("+")
    .replace(/\+-/g, "-") || "1";

  let notes = String(input.notes ?? input.description ?? "").slice(0, 160);
  if (!parseDice(damage)) {
    const m = /^([+-]?(?:\d*d\d+|\d+)(?:\s*[+-]\s*(?:\d*d\d+|\d+))*)\s+([a-z].*)$/i.exec(damage.trim());
    if (m && parseDice(m[1])) {
      damage = m[1].replace(/\s+/g, "");
      if (!notes) notes = m[2].trim().slice(0, 160);
    } else {
      return null;
    }
  }

  if (oldKind === "save" && input.save && !notes) {
    const { ability = "dex", dc, halfOnSuccess } = input.save;
    notes = `${String(ability).toUpperCase()} save DC ${int(dc, 13, 1, 40)}${halfOnSuccess ? "; half damage on success" : ""}`;
  }
  const rawHit = input.toHit === null || input.autoHit === true
    ? null
    : input.toHit ?? input.attackBonus ?? input.hit ?? input.modifier ?? 0;

  return {
    ...input,
    id: String(input.id ?? `attack-${index + 1}`).slice(0, 48),
    name: String(input.name ?? input.attackName ?? input.title ?? `Attack ${index + 1}`).slice(0, 40),
    kind,
    toHit: kind === "attack" && rawHit !== null ? int(rawHit, 0, -20, 40) : null,
    damage,
    notes,
  };
}

export function normalizeSheet(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A character sheet must be an object");
  }
  const src = (input.sheet && typeof input.sheet === "object" && input.sheet) ||
    (input.character && typeof input.character === "object" && input.character) ||
    input;
  const maxHp = int(src.maxHp ?? src.hpMax ?? src.hitPoints?.max, 10, 1, 9999);
  const hp = int(src.hp ?? src.currentHp ?? src.hitPoints?.current, maxHp, 0, 9999);
  const attacks = Array.isArray(src.attacks) ? src.attacks : Array.isArray(src.actions) ? src.actions : [];
  const vis = src.playersSeeStats ?? src.playersSeeHpBar;
  const playersSeeStats = typeof vis === "boolean" ? vis : String(src.sheetType || "").toLowerCase() !== "npc";

  return {
    ...src,
    version: 1,
    name: String(src.name ?? src.characterName ?? "Unnamed").slice(0, 48) || "Unnamed",
    maxHp,
    hp: Math.min(hp, maxHp),
    tempHp: int(src.tempHp ?? src.temp, 0, 0, 999),
    ac: int(src.ac ?? src.armorClass, 10, 0, 60),
    initiativeBonus: int(src.initiativeBonus ?? src.initiative, 0, -20, 20),
    playersSeeStats,
    playersSeeHpBar: playersSeeStats,
    attacks: attacks.map(normalizeAttack).filter(Boolean).slice(0, 32),
  };
}

export function exportSheetJson(sheet) {
  const s = normalizeSheet(sheet);
  return JSON.stringify({
    version: 1,
    name: s.name,
    maxHp: s.maxHp,
    hp: s.hp,
    tempHp: s.tempHp,
    ac: s.ac,
    initiativeBonus: s.initiativeBonus,
    playersSeeStats: s.playersSeeStats,
    attacks: s.attacks.map((a) => ({
      name: a.name,
      kind: a.kind,
      toHit: a.kind === "attack" ? a.toHit : null,
      damage: a.damage,
      ...(a.notes ? { notes: a.notes } : {}),
    })),
  }, null, 2);
}

export function parseSheetJson(raw) {
  let text = String(raw ?? "").trim();
  if (!text) throw new Error("Paste character JSON first.");
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fence) text = fence[1].trim();

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(text.slice(start, end + 1));
      } catch {
        throw new Error("Invalid JSON. Check syntax and try again.");
      }
    } else {
      throw new Error("Invalid JSON. Check syntax and try again.");
    }
  }
  return normalizeSheet(parsed);
}

export function buildAiPrompt(characterHint = "") {
  const target = String(characterHint || "").trim() || "[PASTE STATBLOCK, CLASS/LEVEL, OR DESCRIPTION HERE]";
  return `Convert the following D&D 5e character or monster into a single valid JSON object for Arcane Arena.
Return ONLY raw JSON (no markdown commentary).

Schema:
{
  "version": 1,
  "name": "string (max 48 chars)",
  "maxHp": 10,
  "hp": 10,
  "tempHp": 0,
  "ac": 10,
  "initiativeBonus": 0,
  "playersSeeStats": true,
  "attacks": [
    {
      "name": "string (max 40 chars)",
      "kind": "attack | heal | manual",
      "toHit": 5,
      "damage": "1d8+3",
      "notes": "optional string (max 160 chars)"
    }
  ]
}

Rules:
- "playersSeeStats": true for PCs/allies, false for hidden enemy/NPC stats.
- "attacks" (up to 32 items):
  - Use kind "attack" for attack rolls with integer "toHit", or "toHit": null for auto-hit (e.g., Magic Missile).
  - Use kind "heal" for healing spells/abilities with "toHit": null.
  - Use kind "manual" for saving throws, AoEs, multiattack notes, conditions, or homebrew/edge-case rules, with "toHit": null, "damage": "1" (or roll formula), and details in "notes".
- "damage" MUST be a pure dice/integer formula using + or - only (e.g., "1d8+4", "2d6+3+1d6", "10"). Put damage types, save DCs, ranges, and riders in "notes".

Example:
{
  "version": 1,
  "name": "Aelar Voss",
  "maxHp": 38,
  "hp": 38,
  "tempHp": 0,
  "ac": 16,
  "initiativeBonus": 3,
  "playersSeeStats": true,
  "attacks": [
    { "name": "Longsword", "kind": "attack", "toHit": 6, "damage": "1d8+3", "notes": "Slashing; 1d10+3 versatile" },
    { "name": "Fireball (DC 14)", "kind": "manual", "toHit": null, "damage": "8d6", "notes": "DEX save DC 14, 20ft radius, half on save" },
    { "name": "Healing Word", "kind": "heal", "toHit": null, "damage": "1d4+3", "notes": "Bonus action, 60ft" }
  ]
}

Character / Monster to convert:
${target}`;
}

export function sheetFromItem(item) {
  const raw = item?.metadata?.[SHEET_KEY];
  if (!raw || typeof raw !== "object") return null;
  try {
    return normalizeSheet(raw);
  } catch {
    return null;
  }
}

export function applyDamage(sheet, amount) {
  const total = int(amount, 0, 0, 999999);
  const hpBefore = sheet.hp;
  const tempBefore = sheet.tempHp;
  const absorbed = Math.min(tempBefore, total);
  sheet.tempHp -= absorbed;
  sheet.hp = Math.max(0, hpBefore - (total - absorbed));
  return {
    total,
    absorbed,
    dealt: hpBefore - sheet.hp,
    hpBefore,
    hpAfter: sheet.hp,
    tempBefore,
    tempAfter: sheet.tempHp,
    downed: hpBefore > 0 && sheet.hp === 0,
  };
}

export function applyHealing(sheet, amount) {
  const before = sheet.hp;
  sheet.hp = Math.min(sheet.maxHp, before + int(amount, 0, 0, 999999));
  return sheet.hp - before;
}

const MUTABLE_FIELDS = new Set([
  "name", "maxHp", "hp", "tempHp", "ac", "initiativeBonus", "playersSeeStats", "playersSeeHpBar", "attacks",
]);

export function applySheetOps(current, ops) {
  let sheet = normalizeSheet(current);
  for (const op of Array.isArray(ops) ? ops : []) {
    if (!op || typeof op !== "object") continue;
    if (op.op === "replace" && op.sheet && typeof op.sheet === "object") {
      sheet = normalizeSheet({ ...sheet, ...op.sheet });
    } else if (op.op === "damage") {
      applyDamage(sheet, op.n);
    } else if (op.op === "heal") {
      applyHealing(sheet, op.n);
    } else if (op.op === "set" && MUTABLE_FIELDS.has(op.field)) {
      sheet = normalizeSheet({ ...sheet, [op.field]: op.value });
    }
  }
  return sheet;
}

// ------------------------------- action-line format
export function parseActionLines(text) {
  const attacks = [];
  for (const [i, src] of String(text || "").split(/\r?\n/).entries()) {
    const line = src.trim();
    if (!line || line.startsWith("#")) continue;
    const cols = line.split("|").map((s) => s.trim());
    const name = cols[0];
    const kind = String(cols[1] || "attack").toLowerCase();
    const mod = cols[2] || "";
    const damage = cols[3] || (kind === "attack" ? "" : mod);
    const notes = cols.slice(4).join(" | ");

    if (!name || !["attack", "heal", "manual"].includes(kind)) {
      throw new Error(`Line ${i + 1}: use attack, heal, or manual.`);
    }
    if (!parseDice(damage)) throw new Error(`Line ${i + 1}: invalid damage dice.`);

    let toHit = null;
    if (kind === "attack" && mod.toLowerCase() !== "auto") {
      if (!/^[+-]?\d+$/.test(mod)) throw new Error(`Line ${i + 1}: enter a hit bonus or "auto".`);
      toHit = clamp(Number.parseInt(mod, 10), -20, 40);
    }
    if (attacks.length >= 32) throw new Error("A sheet can have at most 32 actions.");
    attacks.push({
      id: `attack-${attacks.length + 1}`,
      name: name.slice(0, 40),
      kind,
      toHit,
      damage: damage.trim(),
      notes: notes.slice(0, 160),
    });
  }
  return attacks;
}

export function formatActionLines(attacks) {
  return (attacks || []).map((a) => {
    const mod = a.kind === "attack" ? (a.toHit === null ? "auto" : formatMod(a.toHit)) : "";
    const name = String(a.name || "Action").replace(/\|/g, "/");
    const extra = [a.notes, a.range ? `Range: ${a.range}` : ""].filter(Boolean).join("; ").replace(/\|/g, "/");
    return `${name} | ${a.kind} | ${mod} | ${a.damage} | ${extra}`;
  }).join("\n");
}

// ------------------------------- pure turn-order model
export function readTurn(metadata) {
  const t = metadata?.[TURN_KEY];
  if (!t || typeof t !== "object") return { ...EMPTY_TURN };
  return {
    active: Boolean(t.active),
    round: clamp(Math.trunc(Number(t.round) || 0), 0, 1_000_000),
    currentId: typeof t.currentId === "string" ? t.currentId : null,
  };
}

export function advance(turn, order, direction = 1) {
  if (!order.length) return { ...EMPTY_TURN };
  const idx = order.findIndex((e) => e.id === turn.currentId);
  let round = Math.max(1, turn.round || 1);
  if (idx < 0) return { active: true, round, currentId: order[0].id };
  let next = idx + direction;
  if (next >= order.length) {
    next = 0;
    round += 1;
  } else if (next < 0) {
    next = order.length - 1;
    round = Math.max(1, round - 1);
  }
  return { active: true, round, currentId: order[next].id };
}

// ------------------------------- sheet store
const newRequestId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export async function mutateSheet(tokenId, ops) {
  if (typeof tokenId !== "string" || !Array.isArray(ops) || !ops.length) return { status: "none" };
  const requestId = newRequestId();
  if ((await getRole()) === "GM") return applySheetRequest({ tokenId, ops, requestId });
  try {
    await OBR.broadcast.sendMessage(CHANNEL, { type: "sheet-op", tokenId, ops, requestId }, { destination: "REMOTE" });
    return { status: "pending" };
  } catch (error) {
    return { status: "error", error };
  }
}

export async function applySheetRequest(request) {
  const { tokenId, ops, requestId } = request || {};
  if (typeof tokenId !== "string" || !Array.isArray(ops) || !ops.length) return { status: "none" };
  const id = typeof requestId === "string" && requestId.length <= 80 ? requestId : newRequestId();
  let found = false;
  let changed = false;
  try {
    await OBR.scene.items.updateItems(
      (item) => item.id === tokenId && isImage(item) && !item.attachedTo,
      (drafts) => {
        for (const draft of drafts) {
          found = true;
          const meta = (draft.metadata ||= {});
          delete meta[LEGACY_OPS_KEY];
          const done = Array.isArray(meta[APPLIED_KEY]) ? meta[APPLIED_KEY] : [];
          if (done.includes(id)) continue;
          let sheet = sheetFromItem(draft);
          for (const op of ops) {
            if (!op || typeof op !== "object") continue;
            if (op.op === "remove") {
              delete meta[SHEET_KEY];
              sheet = null;
              changed = true;
            } else {
              if (!sheet && op.op === "replace") sheet = defaultSheet(draft.name || draft.text?.plainText || "New Character");
              if (!sheet) continue;
              sheet = applySheetOps(sheet, [op]);
              changed = true;
            }
          }
          if (sheet) meta[SHEET_KEY] = sheet;
          meta[APPLIED_KEY] = [...done, id].slice(-32);
        }
      }
    );
  } catch (error) {
    return { status: "error", error };
  }
  return { status: found && changed ? "applied" : "none" };
}

export async function getItem(tokenId) {
  try {
    const items = await OBR.scene.items.getItems((i) => i.id === tokenId);
    return items[0] || null;
  } catch {
    return null;
  }
}

// ------------------------------- initiative and turns
export const tokenName = (item, sheet = sheetFromItem(item)) =>
  sheet?.name || item?.name || item?.text?.plainText || "Unnamed";

export const isCombatant = (item) =>
  isImage(item) && !item.attachedTo && Number.isFinite(item.metadata?.[INITIATIVE_KEY]?.initiative);

export function buildOrder(items, role = "GM") {
  return (items || [])
    .filter((i) => isCombatant(i) && (role === "GM" || i.visible !== false))
    .map((i) => ({
      id: i.id,
      name: tokenName(i),
      initiative: i.metadata[INITIATIVE_KEY].initiative,
      hidden: i.visible === false,
    }))
    .sort((a, b) => b.initiative - a.initiative || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

const idsFrom = (list) => [...new Set((list || []).map((i) => (typeof i === "string" ? i : i?.id)).filter(Boolean))];

async function requestInitiative(action, itemsOrIds, extra = {}) {
  const ids = idsFrom(itemsOrIds);
  if (!ids.length) return { status: "none", rolls: [] };
  if ((await getRole()) === "GM") return applyInitiativeRequest({ action, ids, ...extra });
  try {
    await OBR.broadcast.sendMessage(CHANNEL, { type: "initiative-op", action, ids, ...extra }, { destination: "REMOTE" });
    return { status: "pending", rolls: [] };
  } catch (error) {
    return { status: "error", error, rolls: [] };
  }
}

export const addToInitiative = (itemsOrIds) => requestInitiative("add", itemsOrIds);
export const removeFromInitiative = (itemsOrIds) => requestInitiative("remove", itemsOrIds);
export const setInitiative = (tokenId, value) => requestInitiative("set", [tokenId], { value });

export async function applyInitiativeRequest(request) {
  if ((await getRole()) !== "GM") return { status: "denied", rolls: [] };
  const ids = idsFrom(request?.ids);
  if (!ids.length || !["add", "remove", "set"].includes(request?.action)) return { status: "none", rolls: [] };
  let setVal = null;
  if (request.action === "set") {
    const n = Number(request.value);
    if (!Number.isFinite(n)) return { status: "none", rolls: [] };
    setVal = clamp(Math.round(n * 100) / 100, -99, 999);
  }
  const rolls = [];
  await OBR.scene.items.updateItems(
    (item) => ids.includes(item.id),
    (drafts) => {
      for (const draft of drafts) {
        const meta = (draft.metadata ||= {});
        if (request.action === "remove") {
          delete meta[INITIATIVE_KEY];
        } else if (request.action === "set" && isImage(draft) && !draft.attachedTo) {
          meta[INITIATIVE_KEY] = { initiative: setVal };
        } else if (request.action === "add" && isImage(draft) && !draft.attachedTo && !meta[INITIATIVE_KEY]) {
          const sheet = sheetFromItem(draft);
          const d20 = rollDie(20);
          const bonus = sheet?.initiativeBonus ?? 0;
          const total = d20 + bonus;
          meta[INITIATIVE_KEY] = { initiative: total };
          rolls.push({ id: draft.id, name: tokenName(draft, sheet), d20, bonus, total });
        }
      }
    }
  );
  return { status: "applied", rolls };
}

export async function applyTurnOp(action) {
  if ((await getRole()) !== "GM") return { status: "denied" };
  const [metadata, items] = await Promise.all([
    OBR.scene.getMetadata(),
    OBR.scene.items.getItems((i) => Boolean(i.metadata?.[INITIATIVE_KEY])),
  ]);
  const turn = readTurn(metadata);
  const order = buildOrder(items, "GM");
  const start = () => (order.length ? { active: true, round: 1, currentId: order[0].id } : { ...EMPTY_TURN });

  let next;
  if (action === "start") next = start();
  else if (action === "next") next = turn.active ? advance(turn, order, 1) : start();
  else if (action === "previous") next = turn.active ? advance(turn, order, -1) : turn;
  else if (action === "end") next = { ...EMPTY_TURN };
  else return { status: "none" };

  await OBR.scene.setMetadata({ [TURN_KEY]: next });
  return { status: "applied", turn: next };
}

export async function repairTurn(items) {
  if ((await getRole()) !== "GM") return;
  const turn = readTurn(await OBR.scene.getMetadata().catch(() => ({})));
  if (!turn.active) return;
  const order = buildOrder(items, "GM");
  if (!order.length) {
    await OBR.scene.setMetadata({ [TURN_KEY]: { ...EMPTY_TURN } }).catch(() => {});
  } else if (!order.some((e) => e.id === turn.currentId)) {
    await OBR.scene.setMetadata({ [TURN_KEY]: advance(turn, order, 1) }).catch(() => {});
  }
}

// ------------------------------- Owlbear context menus
const asset = (path) => new URL(path, import.meta.url).href;

export async function openStatblock(tokenId, anchorElementId = null) {
  const popover = {
    id: STATBLOCK_POPOVER_ID,
    url: `${STATBLOCK_URL}?token=${encodeURIComponent(tokenId)}`,
    width: 360,
    height: 590,
  };
  if (anchorElementId) {
    Object.assign(popover, {
      anchorElementId,
      anchorReference: "ELEMENT",
      anchorOrigin: { horizontal: "RIGHT", vertical: "TOP" },
      transformOrigin: { horizontal: "LEFT", vertical: "TOP" },
    });
  }
  await OBR.popover.open(popover);
}

const tokenFilter = [
  { key: "layer", value: "CHARACTER", coordinator: "||" },
  { key: "layer", value: "MOUNT" },
];

export async function registerContextMenus() {
  await OBR.contextMenu.create({
    id: `${ID}/menu/sheet`,
    shortcut: "E",
    icons: [
      {
        icon: asset("../icons/statblock.svg"),
        label: "Edit Statblock",
        filter: { max: 1, every: [...tokenFilter, { key: ["metadata", SHEET_KEY], value: undefined, operator: "!=" }] },
      },
      {
        icon: asset("../icons/statblock.svg"),
        label: "Add Statblock",
        filter: { max: 1, every: [...tokenFilter, { key: ["metadata", SHEET_KEY], value: undefined }] },
      },
    ],
    onClick: (ctx, elementId) => {
      const token = ctx.items[0];
      if (token) openStatblock(token.id, elementId).catch(() => notify("Could not open the statblock.", "ERROR"));
    },
  });

  await OBR.contextMenu.create({
    id: `${ID}/menu/initiative`,
    shortcut: "I",
    icons: [
      {
        icon: asset("../icons/initiative.svg"),
        label: "Add to Initiative",
        filter: { every: [...tokenFilter, { key: ["metadata", INITIATIVE_KEY], value: undefined }] },
      },
      {
        icon: asset("../icons/initiative-remove.svg"),
        label: "Remove from Initiative",
        filter: { every: [...tokenFilter, { key: ["metadata", INITIATIVE_KEY], value: undefined, operator: "!=" }] },
      },
    ],
    onClick: async (ctx) => {
      const items = ctx.items || [];
      if (!items.length) return;
      try {
        if (items.every((i) => Boolean(i.metadata?.[INITIATIVE_KEY]))) {
          const res = await removeFromInitiative(items);
          if (res.status === "pending") notify("Remove request sent to the GM.");
          else if (res.status === "applied") notify(`Removed ${items.length} from initiative.`);
          else notify("Could not update initiative.", "ERROR");
        } else {
          const res = await addToInitiative(items.filter((i) => !i.metadata?.[INITIATIVE_KEY]));
          if (res.status === "pending") notify("Initiative request sent to the GM.");
          else if (res.rolls?.length) notify(`Initiative: ${res.rolls.map((r) => `${r.name} ${r.total}`).join(", ")}`, "INFO");
          else if (res.status !== "applied") notify("Could not update initiative.", "ERROR");
        }
      } catch {
        notify("Could not update initiative.", "ERROR");
      }
    },
  });
}

// ------------------------------- combat panel page
function startPanelPage() {
  injectStyles("aa-panel-extra-styles", `
    .aa-init-input {
      width: 56px;
      text-align: right;
      font: inherit;
      font-weight: 600;
      color: inherit;
      background: rgba(127, 127, 127, 0.14);
      border: 1px solid rgba(127, 127, 127, 0.3);
      border-radius: 6px;
      padding: 2px 6px;
      margin-left: auto;
    }
    .aa-init-input:focus {
      outline: 2px solid var(--accent, #6c8cff);
      outline-offset: -1px;
      background: rgba(127, 127, 127, 0.22);
    }
    .aa-turn-remove {
      background: transparent;
      border: none;
      color: inherit;
      opacity: 0.55;
      cursor: pointer;
      padding: 2px 5px;
      margin-left: 4px;
      font-size: 14px;
      line-height: 1;
      border-radius: 4px;
    }
    .aa-turn-remove:hover {
      opacity: 1;
      color: var(--red, #e05252);
      background: rgba(224, 82, 82, 0.12);
    }
  `);

  let role = "PLAYER";
  let token = null;
  let order = [];
  let turn = { ...EMPTY_TURN };
  let pendingAttack = null;
  let pendingTarget = null;
  let deferredTurnRender = false;
  const logs = [];

  function setLog(message, kind = "info") {
    const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    logs.unshift({ message, kind, time });
    logs.length = Math.min(logs.length, 45);
    renderLog();
  }

  function renderLog() {
    const box = $("combat-log");
    if (!logs.length) {
      box.className = "empty";
      box.textContent = "No rolls yet.";
      return;
    }
    box.classList.remove("empty");
    box.replaceChildren(...logs.map((entry) => {
      const row = el("div", `log-entry ${entry.kind}`);
      row.append(el("span", "log-time", entry.time), el("span", "", entry.message));
      return row;
    }));
  }

  function renderCharacter() {
    $("selection-empty").classList.toggle("hidden", Boolean(token));
    $("selection-card").classList.toggle("hidden", !token);
    if (!token) return;

    const sheet = sheetFromItem(token);
    const isPrivate = Boolean(sheet && role !== "GM" && sheet.playersSeeStats === false);
    const locked = !sheet || isPrivate;

    $("character-name").textContent = tokenName(token, sheet);
    $("character-meta").textContent = !sheet
      ? "No statblock yet — edit this token to add one."
      : isPrivate ? "This statblock is private." : "Token statblock";
    $("damage-self").disabled = locked;
    $("heal-self").disabled = locked;
    $("hp-amount").disabled = locked;

    const stats = $("character-stats");
    const attacks = $("attacks");
    const fill = $("hp-fill");
    stats.replaceChildren();
    attacks.replaceChildren();

    if (!sheet) {
      fill.style.width = "0%";
      attacks.append(el("div", "empty", "No attacks. Use Edit sheet to add a statblock."));
      return;
    }
    if (isPrivate) {
      const r = sheet.hp / Math.max(1, sheet.maxHp);
      const label = sheet.hp <= 0 ? "Down" : r <= 0.25 ? "Critical" : r <= 0.5 ? "Bloodied" : r < 1 ? "Wounded" : "Healthy";
      stats.append(el("span", "stat", `Health ${label}`));
      fill.style.width = "0%";
      attacks.append(el("div", "empty", "HP, AC, and actions are hidden by the GM."));
      return;
    }

    stats.append(
      el("span", "stat", `HP ${sheet.hp}/${sheet.maxHp}${sheet.tempHp ? ` +${sheet.tempHp} temp` : ""}`),
      el("span", "stat", `AC ${sheet.ac}`),
      el("span", "stat", `INIT ${formatMod(sheet.initiativeBonus)}`)
    );

    const pct = clamp((sheet.hp / Math.max(1, sheet.maxHp)) * 100, 0, 100);
    fill.style.width = `${pct}%`;
    fill.style.background = pct <= 0 ? "var(--red)" : pct < 25 ? "#f28b45" : "var(--green)";

    if (!sheet.attacks.length) {
      attacks.append(el("div", "empty", "No attacks yet. Use Edit sheet to add an action."));
      return;
    }

    for (const atk of sheet.attacks) {
      const btn = el("button", "attack-button");
      btn.type = "button";
      const copy = el("span", "attack-copy");
      const detail = atk.kind === "manual"
        ? `Manual · ${atk.damage}${atk.notes ? ` · ${atk.notes}` : ""}`
        : atk.kind === "heal"
          ? `Heal · ${atk.damage}`
          : `${atk.toHit === null ? "Auto-hit" : formatMod(atk.toHit)} · ${atk.damage}`;
      copy.append(el("span", "attack-name", atk.name), el("span", "attack-detail", detail));
      btn.append(copy, el("span", "attack-kind", atk.kind));
      btn.addEventListener("click", () => {
        if (atk.kind === "manual") setLog(`${atk.name}: ${atk.notes || "Resolve this action manually."}`, "info");
        else beginTargeting(atk, sheet);
      });
      attacks.append(btn);
    }
  }

  function renderTurns() {
    const gm = role === "GM";
    const current = order.find((e) => e.id === turn.currentId);
    $("turn-round").textContent = turn.active ? `Round ${turn.round}` : "No combat running";
    $("turn-current").textContent = turn.active
      ? (current ? `${current.name}'s turn` : "The active token is not visible here.")
      : order.length ? `${order.length} combatant${order.length === 1 ? "" : "s"} in order` : "Add tokens, then start.";

    $("start-combat").disabled = !gm || !order.length || turn.active;
    $("previous-turn").disabled = !gm || !turn.active;
    $("next-turn").disabled = !gm || !order.length || !turn.active;
    $("end-combat").disabled = !gm || !turn.active;
    $("clear-order").disabled = !gm || !order.length;

    const list = $("turn-list");
    if (document.activeElement?.classList?.contains("aa-init-input") && list.contains(document.activeElement)) {
      deferredTurnRender = true;
      return;
    }
    deferredTurnRender = false;

    if (!order.length) {
      list.className = "empty";
      list.textContent = "No combatants yet.";
      return;
    }
    list.classList.remove("empty");
    list.replaceChildren(...order.map((entry, idx) => {
      const active = turn.active && turn.currentId === entry.id;
      const row = el("div", `turn-row${active ? " active" : ""}`);
      const name = el("span", "turn-name", entry.name + (entry.hidden && gm ? " (hidden)" : ""));
      if (active) name.append(el("span", "turn-current", "Now"));

      const initInput = el("input", "aa-init-input");
      initInput.type = "number";
      initInput.step = "any";
      initInput.min = "-99";
      initInput.max = "999";
      initInput.value = String(entry.initiative);
      initInput.title = "Edit initiative (Enter to apply; decimals like 15.5 break ties)";
      initInput.setAttribute("aria-label", `${entry.name} initiative`);

      let canceled = false;
      const commitInit = async () => {
        if (canceled) return;
        const raw = initInput.value.trim();
        const parsed = raw ? Number(raw) : NaN;
        if (!Number.isFinite(parsed)) {
          initInput.value = String(entry.initiative);
          return;
        }
        const nextVal = clamp(Math.round(parsed * 100) / 100, -99, 999);
        if (nextVal === entry.initiative) {
          initInput.value = String(entry.initiative);
          return;
        }
        const res = await setInitiative(entry.id, nextVal);
        if (res.status === "pending") setLog(`${entry.name}: initiative change (${nextVal}) sent to GM.`);
        else if (res.status === "applied") setLog(`${entry.name}: initiative set to ${nextVal}.`);
        else {
          initInput.value = String(entry.initiative);
          setLog("Could not update initiative.", "miss");
        }
      };

      initInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          initInput.blur();
        } else if (e.key === "Escape") {
          canceled = true;
          initInput.value = String(entry.initiative);
          initInput.blur();
        }
      });
      initInput.addEventListener("focus", () => {
        canceled = false;
        initInput.select();
      });
      initInput.addEventListener("blur", () => {
        commitInit().finally(() => {
          if (deferredTurnRender) renderTurns();
        });
      });

      row.append(el("span", "turn-number", String(idx + 1)), name, initInput);

      if (gm) {
        const rm = el("button", "aa-turn-remove", "×");
        rm.type = "button";
        rm.title = `Remove ${entry.name} from initiative`;
        rm.setAttribute("aria-label", `Remove ${entry.name}`);
        rm.addEventListener("click", async () => {
          const res = await removeFromInitiative([entry.id]);
          if (res.status === "applied") setLog(`Removed ${entry.name} from initiative.`);
          else if (res.status === "error") setLog("Could not remove combatant.", "miss");
        });
        row.append(rm);
      }
      return row;
    }));
  }

  function beginTargeting(attack, sheet) {
    if (!token || !sheet) return setLog("Select a token with a statblock first.");
    if (pendingAttack || pendingTarget) return setLog("Finish or cancel the current target selection first.");
    pendingAttack = { attack, attackerId: token.id, attackerName: sheet.name };
    $("targeting-text").textContent = `Choose a target for ${attack.name}.`;
    $("targeting").classList.remove("hidden");
    $("ac-prompt").classList.add("hidden");
  }

  function cancelTargeting() {
    pendingAttack = null;
    pendingTarget = null;
    $("targeting").classList.add("hidden");
    $("ac-prompt").classList.add("hidden");
  }

  const hpStatus = (res) =>
    res?.status === "applied" ? "HP updated" :
    res?.status === "pending" ? "sent to GM" :
    res?.status === "error" ? "HP update failed" : "HP unchanged";

  async function resolveAttack(pending, target, acOverride = null) {
    const { attack, attackerName } = pending;
    const sheet = sheetFromItem(target);
    const targetName = tokenName(target, sheet);

    if (!sheet && acOverride === null && attack.kind === "attack" && attack.toHit !== null) {
      pendingTarget = { pending, target };
      $("target-ac").value = "10";
      $("ac-prompt").classList.remove("hidden");
      return;
    }

    let outcome = "hit";
    let rollText = "";
    let amount = 0;
    let damageText = "";

    if (attack.kind === "heal") {
      const roll = rollDamage(attack.damage);
      amount = roll.total;
      damageText = `${roll.detail} = ${amount} healing`;
    } else {
      const ac = acOverride ?? sheet?.ac ?? 10;
      const acLabel = role !== "GM" && sheet?.playersSeeStats === false ? "hidden" : String(ac);
      let crit = false;
      let hit = true;
      if (attack.toHit !== null) {
        const roll = rollD20();
        const total = roll.kept + attack.toHit;
        crit = roll.kept === 20;
        const fumble = roll.kept === 1;
        hit = crit || (!fumble && total >= ac);
        outcome = crit ? "crit" : fumble ? "fumble" : hit ? "hit" : "miss";
        rollText = `d20 ${roll.kept} ${formatMod(attack.toHit)} = ${total} vs AC ${acLabel}`;
      } else {
        rollText = sheet ? `Auto-hit vs AC ${acLabel}` : "Auto-hit";
      }
      if (hit) {
        const roll = rollDamage(attack.damage, crit);
        amount = roll.total;
        damageText = `${roll.detail} = ${amount} damage`;
      }
    }

    const update = sheet && amount > 0
      ? await mutateSheet(target.id, [{ op: attack.kind === "heal" ? "heal" : "damage", n: amount }])
      : { status: "none" };

    const action = attack.kind === "heal" ? "heal" : outcome;
    const details = [rollText, damageText, sheet ? hpStatus(update) : "No statblock; adjust HP manually."].filter(Boolean).join(" · ");
    setLog(`${attackerName} — ${attack.name} → ${targetName}: ${outcome.toUpperCase()}${details ? ` · ${details}` : ""}`, action);

    OBR.broadcast.sendMessage(CHANNEL, {
      type: "combat-event",
      event: { outcome: action, attackerName, targetName, attackName: attack.name, amount },
    }, { destination: "ALL" }).catch(() => {});
  }

  async function applyAcPrompt() {
    const next = pendingTarget;
    pendingTarget = null;
    $("ac-prompt").classList.add("hidden");
    if (next) await resolveAttack(next.pending, next.target, clamp(Number.parseInt($("target-ac").value, 10) || 0, 0, 60));
  }

  async function changeOwnHp(op) {
    const sheet = sheetFromItem(token);
    const n = Math.max(0, Number.parseInt($("hp-amount").value, 10) || 0);
    if (!token || !sheet || !n) return;
    const res = await mutateSheet(token.id, [{ op, n }]);
    setLog(`${op === "damage" ? "Damage" : "Heal"} ${n} on ${sheet.name} · ${hpStatus(res)}`, op === "damage" ? "miss" : "heal");
  }

  async function refreshScene() {
    try {
      if (!(await OBR.scene.isReady())) return;
      const [items, selection = []] = await Promise.all([
        OBR.scene.items.getItems(() => true),
        OBR.player.getSelection().catch(() => []),
      ]);
      order = buildOrder(items, role);
      const selected = items.filter((i) => selection.includes(i.id) && isImage(i) && !i.attachedTo);
      const picked = selected.length === 1 ? selected[0] : null;

      if (pendingAttack && picked && picked.id !== pendingAttack.attackerId) {
        const atk = pendingAttack;
        pendingAttack = null;
        $("targeting").classList.add("hidden");
        token = picked;
        renderCharacter();
        resolveAttack(atk, picked).catch(() => setLog("Could not resolve that action.", "miss"));
      } else {
        token = picked;
        renderCharacter();
      }
      renderTurns();
    } catch {}
  }

  async function addSelected() {
    const sel = await OBR.player.getSelection().catch(() => []);
    const items = await OBR.scene.items.getItems((i) => sel.includes(i.id) && isImage(i) && !i.attachedTo);
    if (!items.length) return setLog("Select one or more tokens on the map first.");
    const res = await addToInitiative(items);
    if (res.status === "pending") setLog("Initiative request sent to the GM.");
    else if (res.status === "error") setLog("Could not update initiative.", "miss");
    else if (res.rolls?.length) res.rolls.forEach((r) => setLog(`${r.name}: initiative ${r.total} (d20 ${r.d20} ${formatMod(r.bonus)})`));
    else setLog("No new combatants were added.");
  }

  OBR.onReady(async () => {
    role = await getRole();
    turn = readTurn(await OBR.scene.getMetadata().catch(() => ({})));
    $("connection").textContent = role === "GM" ? "GM" : "Connected";
    $("connection").classList.add("ready");
    syncTheme();
    OBR.theme.onChange(syncTheme);

    $("edit-sheet").addEventListener("click", () => {
      if (token) openStatblock(token.id).catch(() => setLog("Could not open the statblock."));
    });
    $("damage-self").addEventListener("click", () => changeOwnHp("damage").catch(() => setLog("Could not update HP.")));
    $("heal-self").addEventListener("click", () => changeOwnHp("heal").catch(() => setLog("Could not update HP.")));
    $("cancel-target").addEventListener("click", cancelTargeting);
    $("confirm-ac").addEventListener("click", () => applyAcPrompt().catch(() => setLog("Could not resolve that attack.")));
    $("target-ac").addEventListener("keydown", (e) => e.key === "Enter" && applyAcPrompt().catch(() => {}));

    document.querySelectorAll(".tab-button").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab-button").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === `tab-${btn.dataset.tab}`));
      });
    });

    $("add-selected").addEventListener("click", () => addSelected().catch(() => setLog("Could not add selected tokens.")));
    $("start-combat").addEventListener("click", () => applyTurnOp("start").catch(() => setLog("Could not start combat.")));
    $("previous-turn").addEventListener("click", () => applyTurnOp("previous").catch(() => setLog("Could not change turns.")));
    $("next-turn").addEventListener("click", () => applyTurnOp("next").catch(() => setLog("Could not change turns.")));
    $("end-combat").addEventListener("click", () => applyTurnOp("end").catch(() => setLog("Could not end combat.")));
    $("clear-order").addEventListener("click", async () => {
      if (role !== "GM") return;
      try {
        await applyTurnOp("end");
        if (order.length) await removeFromInitiative(order);
        setLog("Initiative cleared.");
      } catch {
        setLog("Could not clear initiative.");
      }
    });

    OBR.player.onChange((p) => {
      role = p.role || role;
      $("connection").textContent = role === "GM" ? "GM" : "Connected";
      refreshScene();
    });
    OBR.scene.items.onChange(refreshScene);
    OBR.scene.onMetadataChange((meta) => {
      turn = readTurn(meta);
      renderTurns();
    });
    OBR.scene.onReadyChange(async (ready) => {
      if (ready) {
        turn = readTurn(await OBR.scene.getMetadata().catch(() => ({})));
        await refreshScene();
      } else {
        token = null;
        order = [];
        turn = { ...EMPTY_TURN };
        cancelTargeting();
        renderCharacter();
        renderTurns();
      }
    });

    renderLog();
    await refreshScene();
  });
}

// ------------------------------- statblock editor page
function startEditorPage() {
  injectStyles("aa-editor-extra-styles", `
    .aa-tools {
      margin-top: 10px;
      border: 1px solid var(--border, rgba(127, 127, 127, 0.28));
      border-radius: 8px;
      padding: 8px 10px;
      background: var(--panel, rgba(127, 127, 127, 0.08));
    }
    .aa-tools summary {
      cursor: pointer;
      font-size: 12px;
      font-weight: 600;
      user-select: none;
    }
    .aa-tools-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }
    .aa-btn-sm {
      font: inherit;
      font-size: 11px;
      font-weight: 600;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--border, rgba(127, 127, 127, 0.32));
      background: rgba(127, 127, 127, 0.14);
      color: inherit;
      cursor: pointer;
    }
    .aa-btn-sm:hover:not(:disabled) {
      background: rgba(127, 127, 127, 0.24);
    }
    .aa-btn-sm:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .aa-json-box {
      width: 100%;
      box-sizing: border-box;
      margin-top: 8px;
      padding: 6px 8px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      line-height: 1.35;
      border-radius: 6px;
      border: 1px solid var(--border, rgba(127, 127, 127, 0.32));
      background: rgba(0, 0, 0, 0.18);
      color: inherit;
      resize: vertical;
    }
    body.light .aa-json-box {
      background: rgba(255, 255, 255, 0.75);
    }
  `);

  const tokenId = new URLSearchParams(location.search).get("token");
  const controlIds = [
    "sheet-name", "sheet-hp", "sheet-max-hp", "sheet-temp-hp", "sheet-ac",
    "sheet-initiative", "sheet-public", "sheet-attacks", "save-sheet", "remove-sheet",
  ];
  let originalSheet = null;
  let hadSheet = false;
  let toolsDisabled = false;
  let jsonTools = null;

  const setStatus = (msg, type = "") => {
    const s = $("editor-status");
    s.textContent = msg;
    s.className = `status ${type}`;
  };
  const disableEditor = () => {
    toolsDisabled = true;
    controlIds.forEach((id) => { $(id).disabled = true; });
    if (jsonTools) {
      jsonTools.loadBtn.disabled = true;
      jsonTools.importBtn.disabled = true;
    }
  };
  const close = () => OBR.popover.close(STATBLOCK_POPOVER_ID).catch(() => {});

  function readNum(id, label, fallback, min, max) {
    const raw = $(id).value.trim();
    if (!raw) return fallback;
    if (!/^-?\d+$/.test(raw)) throw new Error(`${label} must be a whole number.`);
    return clamp(Number.parseInt(raw, 10), min, max);
  }

  function readFormSheet(allowEmptyName = false) {
    const rawName = $("sheet-name").value.trim();
    const name = rawName || (allowEmptyName ? "Unnamed" : "");
    if (!name) throw new Error("Enter a name for this token.");
    const maxHp = readNum("sheet-max-hp", "Max HP", 10, 1, 9999);
    const pub = $("sheet-public").checked;
    return normalizeSheet({
      name,
      hp: readNum("sheet-hp", "Current HP", maxHp, 0, 9999),
      maxHp,
      tempHp: readNum("sheet-temp-hp", "Temp HP", 0, 0, 999),
      ac: readNum("sheet-ac", "AC", 10, 0, 60),
      initiativeBonus: readNum("sheet-initiative", "Initiative bonus", 0, -20, 20),
      playersSeeStats: pub,
      playersSeeHpBar: pub,
      attacks: parseActionLines($("sheet-attacks").value),
    });
  }

  function populateForm(sheet) {
    $("sheet-name").value = sheet.name;
    $("sheet-hp").value = String(sheet.hp);
    $("sheet-max-hp").value = String(sheet.maxHp);
    $("sheet-temp-hp").value = String(sheet.tempHp);
    $("sheet-ac").value = String(sheet.ac);
    $("sheet-initiative").value = String(sheet.initiativeBonus);
    $("sheet-public").checked = sheet.playersSeeStats !== false;
    $("sheet-attacks").value = formatActionLines(sheet.attacks);
    document.title = `${sheet.name} — Statblock`;
  }

  function showSheet(sheet, exists) {
    originalSheet = sheet;
    hadSheet = exists;
    populateForm(sheet);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  function mountJsonTools() {
    const details = el("details", "aa-tools");
    const summary = el("summary", "", "JSON Import / Export & AI Prompt");
    const topRow = el("div", "aa-tools-row");
    const bottomRow = el("div", "aa-tools-row");

    const exportBtn = el("button", "aa-btn-sm", "Export JSON");
    const downloadBtn = el("button", "aa-btn-sm", "Download .json");
    const importBtn = el("button", "aa-btn-sm", "Import .json");
    const promptBtn = el("button", "aa-btn-sm", "AI Prompt");
    const loadBtn = el("button", "aa-btn-sm", "Load JSON into Editor");
    const clearBtn = el("button", "aa-btn-sm", "Clear");

    [exportBtn, downloadBtn, importBtn, promptBtn, loadBtn, clearBtn].forEach((b) => { b.type = "button"; });
    importBtn.disabled = toolsDisabled;
    loadBtn.disabled = toolsDisabled;

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = ".json,application/json";
    fileInput.style.display = "none";

    const box = el("textarea", "aa-json-box");
    box.rows = 6;
    box.spellcheck = false;
    box.placeholder = "Paste character JSON here, or click Export JSON / AI Prompt...";

    const currentExportable = () => {
      try {
        return readFormSheet(true);
      } catch {
        return originalSheet || defaultSheet("Character");
      }
    };

    const applyJson = (raw) => {
      if (toolsDisabled) return;
      try {
        const imported = parseSheetJson(raw);
        populateForm(imported);
        setStatus("JSON loaded into editor. Tweak fields if needed, then click Save.", "ok");
      } catch (err) {
        setStatus(err.message || "Could not import JSON.", "error");
      }
    };

    exportBtn.addEventListener("click", async () => {
      const json = exportSheetJson(currentExportable());
      box.value = json;
      const copied = await copyText(json);
      setStatus(copied ? "Exported JSON copied to clipboard." : "Exported JSON shown below (press Ctrl+C to copy).", "ok");
    });

    downloadBtn.addEventListener("click", () => {
      const sheet = currentExportable();
      const json = exportSheetJson(sheet);
      const slug = sheet.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "character";
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${slug}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(`Downloaded ${slug}.json.`, "ok");
    });

    importBtn.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (!file) return;
      const text = await file.text();
      box.value = text;
      applyJson(text);
    });

    promptBtn.addEventListener("click", async () => {
      const hint = $("sheet-name")?.value?.trim();
      const prompt = buildAiPrompt(hint && hint !== "New Character" ? hint : "");
      box.value = prompt;
      const copied = await copyText(prompt);
      setStatus(
        copied
          ? "AI prompt copied! Paste into an AI, then paste its JSON back here."
          : "AI prompt shown below (press Ctrl+C to copy).",
        "ok"
      );
    });

    loadBtn.addEventListener("click", () => applyJson(box.value));
    clearBtn.addEventListener("click", () => { box.value = ""; });

    topRow.append(exportBtn, downloadBtn, importBtn, promptBtn);
    bottomRow.append(loadBtn, clearBtn);
    details.append(summary, topRow, box, bottomRow, fileInput);

    const statusNode = $("editor-status");
    if (statusNode?.parentElement) statusNode.insertAdjacentElement("afterend", details);
    else document.body.appendChild(details);

    jsonTools = { loadBtn, importBtn };
  }

  async function save() {
    try {
      const sheet = readFormSheet(false);

      const ops = hadSheet ? [] : [{ op: "replace", sheet }];
      if (hadSheet) {
        for (const f of ["name", "maxHp", "hp", "tempHp", "ac", "initiativeBonus", "playersSeeStats", "playersSeeHpBar"]) {
          if (sheet[f] !== originalSheet[f]) ops.push({ op: "set", field: f, value: sheet[f] });
        }
        if (formatActionLines(sheet.attacks) !== formatActionLines(originalSheet.attacks)) {
          ops.push({ op: "set", field: "attacks", value: sheet.attacks });
        }
      }
      if (!ops.length) return setStatus("No changes.", "ok");

      const res = await mutateSheet(tokenId, ops);
      if (res.status === "applied") {
        originalSheet = sheet;
        hadSheet = true;
        setStatus("Saved.", "ok");
      } else if (res.status === "pending") {
        setStatus("Sent to the GM. The scene will update when applied.", "warn");
      } else {
        setStatus(res.error ? "Could not save this statblock." : "No token was updated.", "error");
      }
    } catch (err) {
      setStatus(err.message || "Could not save this statblock.", "error");
    }
  }

  async function remove() {
    const res = await mutateSheet(tokenId, [{ op: "remove" }]);
    if (res.status === "applied") {
      originalSheet = null;
      hadSheet = false;
      setStatus("Statblock removed.", "ok");
    } else if (res.status === "pending") {
      setStatus("Remove request sent to the GM.", "warn");
    } else {
      setStatus("Could not remove this statblock.", "error");
    }
  }

  OBR.onReady(async () => {
    mountJsonTools();
    $("save-sheet").addEventListener("click", save);
    $("remove-sheet").addEventListener("click", () => remove().catch(() => setStatus("Could not remove this statblock.", "error")));
    $("close-editor").addEventListener("click", close);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") save();
    });
    OBR.theme.onChange(syncTheme);
    await syncTheme();

    if (!tokenId) {
      setStatus("No token was supplied.", "error");
      return disableEditor();
    }
    const item = await getItem(tokenId);
    if (!item) {
      setStatus("Token not found in this scene.", "error");
      return disableEditor();
    }
    const sheet = sheetFromItem(item);
    const role = await getRole();
    if (sheet && sheet.playersSeeStats === false && role !== "GM") {
      setStatus("This statblock is private. Ask the GM to edit it.", "warn");
      return disableEditor();
    }
    const fresh = defaultSheet(item.name || item.text?.plainText);
    if (role === "GM") fresh.playersSeeStats = false;
    showSheet(sheet || fresh, Boolean(sheet));
  });
}

// ------------------------------- token health bars & persistent background page
function healthBarSpecs(item, sheet, sceneDpi = 150) {
  const imgW = item.image?.width || sceneDpi;
  const imgH = item.image?.height || sceneDpi;
  const itemDpi = item.grid?.dpi || sceneDpi;
  const scaleX = Math.abs(item.scale?.x ?? 1);
  const scaleY = Math.abs(item.scale?.y ?? 1);
  const offX = item.grid?.offset?.x ?? imgW / 2;
  const offY = item.grid?.offset?.y ?? imgH / 2;

  const tokenW = (imgW / itemDpi) * sceneDpi * scaleX;
  const centerX = item.position.x + ((imgW / 2 - offX) / itemDpi) * sceneDpi * (item.scale?.x ?? 1);
  const bottomY = item.position.y + ((imgH - offY) / itemDpi) * sceneDpi * scaleY;

  const width = clamp(tokenW * 0.8, 36, 240);
  const height = clamp(sceneDpi * 0.08, 8, 14);
  const x = centerX - width / 2;
  const y = bottomY + 4;

  const ratio = clamp(sheet.hp / Math.max(1, sheet.maxHp), 0, 1);
  const fillW = Math.max(1, Math.round(width * ratio));
  const fillColor = ratio <= 0.25 ? "#e05252" : ratio <= 0.5 ? "#f28b45" : "#3fa66b";
  const visible = item.visible !== false;

  // AC badge: sits to the left of the bar, vertically centered on it
  const fontSize = clamp(Math.round(sceneDpi * 0.1), 11, 16);
  const acH = Math.round(fontSize * 1.5);
  const acW = Math.round(fontSize * 3.2);
  const acX = x - acW - 4;
  const acY = y + height / 2 - acH / 2;

  const specs = [
    {
      id: `${item.id}-hp-bg`,
      kind: "shape",
      tokenId: item.id,
      part: "bg",
      x,
      y,
      width,
      height,
      fillColor: "#11161d",
      fillOpacity: 0.78,
      strokeColor: "#000000",
      strokeOpacity: 0.9,
      strokeWidth: 2,
      zIndex: 1,
      visible,
    },
    {
      id: `${item.id}-hp-fill`,
      kind: "shape",
      tokenId: item.id,
      part: "fill",
      x,
      y,
      width: fillW,
      height,
      fillColor,
      fillOpacity: ratio > 0 ? 0.95 : 0,
      strokeColor: "#000000",
      strokeOpacity: 0,
      strokeWidth: 0,
      zIndex: 2,
      visible,
    },
  ];

  if (buildText) {
    specs.push({
      id: `${item.id}-hp-ac`,
      kind: "text",
      tokenId: item.id,
      part: "ac",
      x: acX,
      y: acY,
      width: acW,
      height: acH,
      fontSize,
      text: `AC ${sheet.ac}`,
      zIndex: 3,
      visible,
    });
  }
  return specs;
}

function makeBarShape(spec) {
  if (spec.kind === "text") {
    const node = buildText()
      .id(spec.id)
      .textType("PLAIN")
      .plainText(spec.text)
      .position({ x: spec.x, y: spec.y })
      .layer("ATTACHMENT")
      .zIndex(spec.zIndex)
      .attachedTo(spec.tokenId)
      .disableAttachmentBehavior(["ROTATION", "COPY"])
      .locked(true)
      .disableHit(true)
      .visible(spec.visible)
      .metadata({ [OVERLAY_KEY]: { tokenId: spec.tokenId, part: spec.part } })
      .build();
    node.text.width = spec.width;
    node.text.height = spec.height;
    Object.assign(node.text.style, {
      fontSize: spec.fontSize,
      fontWeight: 700,
      textAlign: "CENTER",
      textAlignVertical: "MIDDLE",
      fillColor: "#ffffff",
      fillOpacity: 1,
      strokeColor: "#000000",
      strokeOpacity: 1,
      strokeWidth: 0,
      backgroundColor: "#11161d",
      backgroundOpacity: 0.78,
      padding: 0,
    });
    return node;
  }
  return buildShape()
    .id(spec.id)
    .shapeType("RECTANGLE")
    .position({ x: spec.x, y: spec.y })
    .width(spec.width)
    .height(spec.height)
    .fillColor(spec.fillColor)
    .fillOpacity(spec.fillOpacity)
    .strokeColor(spec.strokeColor)
    .strokeOpacity(spec.strokeOpacity)
    .strokeWidth(spec.strokeWidth)
    .layer("ATTACHMENT")
    .zIndex(spec.zIndex)
    .attachedTo(spec.tokenId)
    .disableAttachmentBehavior(["ROTATION", "COPY"])
    .locked(true)
    .disableHit(true)
    .visible(spec.visible)
    .metadata({ [OVERLAY_KEY]: { tokenId: spec.tokenId, part: spec.part } })
    .build();
}

const sameBar = (item, spec) => {
  const samePlace =
    Math.abs((item.position?.x ?? 0) - spec.x) < 0.5 &&
    Math.abs((item.position?.y ?? 0) - spec.y) < 0.5 &&
    item.visible === spec.visible;
  if (!samePlace) return false;
  if (spec.kind === "text") {
    return item.text?.plainText === spec.text &&
      Math.abs((item.text?.width ?? 0) - spec.width) < 0.5 &&
      item.text?.style?.fontSize === spec.fontSize;
  }
  return Math.abs((item.width ?? 0) - spec.width) < 0.5 &&
    Math.abs((item.height ?? 0) - spec.height) < 0.5 &&
    item.style?.fillColor === spec.fillColor &&
    item.style?.fillOpacity === spec.fillOpacity;
};

function startBackgroundPage() {
  let role = "PLAYER";
  let syncingBars = false;
  let resyncBars = false;

  function showCombatEvent(ev) {
    if (!ev || typeof ev !== "object") return;
    const who = ev.attackerName || "Someone";
    const tgt = ev.targetName || "a target";
    const atk = ev.attackName ? ` (${ev.attackName})` : "";
    const amt = Number(ev.amount) > 0 ? ` — ${ev.amount}` : "";
    const messages = {
      crit: `${who} scores a critical hit on ${tgt}${atk}${amt}!`,
      hit: `${who} hits ${tgt}${atk}${amt}.`,
      miss: `${who} misses ${tgt}${atk}.`,
      fumble: `${who} rolls a natural 1${atk}.`,
      heal: `${who} heals ${tgt}${amt}.`,
    };
    if (messages[ev.outcome]) {
      notify(messages[ev.outcome], ev.outcome === "crit" || ev.outcome === "heal" ? "SUCCESS" : "INFO");
    }
  }

  async function renderHealthBars() {
    if (!buildShape || !(await OBR.scene.isReady().catch(() => false))) return;
    const [items, localItems, dpi] = await Promise.all([
      OBR.scene.items.getItems(() => true),
      OBR.scene.local.getItems((i) => Boolean(i.metadata?.[OVERLAY_KEY])),
      OBR.scene.grid.getDpi().catch(() => 150),
    ]);

    const desired = new Map();
    for (const item of items) {
      if (!isImage(item) || item.attachedTo) continue;
      const sheet = sheetFromItem(item);
      if (!sheet) continue;
      if (role !== "GM" && (item.visible === false || sheet.playersSeeStats === false)) continue;
      for (const spec of healthBarSpecs(item, sheet, dpi)) desired.set(spec.id, spec);
    }

    const existing = new Map(localItems.map((i) => [i.id, i]));
    const toDelete = localItems.filter((i) => !desired.has(i.id)).map((i) => i.id);
    const toAdd = [];
    const toUpdate = new Map();

    for (const [id, spec] of desired) {
      const cur = existing.get(id);
      if (!cur) toAdd.push(makeBarShape(spec));
      else if (!sameBar(cur, spec)) toUpdate.set(id, spec);
    }

    if (toDelete.length) await OBR.scene.local.deleteItems(toDelete);
    if (toAdd.length) await OBR.scene.local.addItems(toAdd);
    if (toUpdate.size) {
      await OBR.scene.local.updateItems([...toUpdate.keys()], (drafts) => {
        for (const d of drafts) {
          const s = toUpdate.get(d.id);
          if (!s) continue;
          d.position = { x: s.x, y: s.y };
          d.visible = s.visible;
          if (s.kind === "text") {
            d.text.plainText = s.text;
            d.text.width = s.width;
            d.text.height = s.height;
            d.text.style.fontSize = s.fontSize;
          } else {
            d.width = s.width;
            d.height = s.height;
            d.style.fillColor = s.fillColor;
            d.style.fillOpacity = s.fillOpacity;
          }
        }
      });
    }
  }

  async function syncHealthBars() {
    if (syncingBars) {
      resyncBars = true;
      return;
    }
    syncingBars = true;
    try {
      do {
        resyncBars = false;
        await renderHealthBars();
      } while (resyncBars);
    } catch {}
    syncingBars = false;
  }

  const syncScene = () => {
    syncHealthBars();
    if (role === "GM") OBR.scene.items.getItems(() => true).then(repairTurn).catch(() => {});
  };

  OBR.onReady(async () => {
    role = await getRole();
    await registerContextMenus().catch(() => {});

    OBR.broadcast.onMessage(CHANNEL, ({ data }) => {
      if (!data || typeof data !== "object") return;
      if (data.type === "combat-event") showCombatEvent(data.event);
      else if (role === "GM" && data.type === "sheet-op") applySheetRequest(data).catch(() => {});
      else if (role === "GM" && data.type === "initiative-op") applyInitiativeRequest(data).catch(() => {});
    });

    OBR.player.onChange((p) => {
      role = p.role || "PLAYER";
      syncScene();
    });
    OBR.scene.items.onChange((items) => {
      syncHealthBars();
      if (role === "GM") repairTurn(items).catch(() => {});
    });
    OBR.scene.onReadyChange((ready) => {
      if (ready) syncScene();
    });
    if (await OBR.scene.isReady().catch(() => false)) syncScene();
  });
}

// ------------------------------- bootstrap
if (OBR && typeof document !== "undefined") {
  const pages = { panel: startPanelPage, editor: startEditorPage, background: startBackgroundPage };
  pages[document.body?.dataset?.app]?.();
}

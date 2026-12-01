/**
 * Arcane Arena — all first-party runtime logic in one file.
 * Page entry points are selected by body[data-app]; only the Owlbear SDK is
 * kept separate as a vendored third-party dependency.
 */
let OBR = null;
let isImage = () => false;
if (typeof window !== "undefined") {
  const sdk = await import("./vendor/obr-sdk.mjs");
  OBR = sdk.default;
  isImage = sdk.isImage;
}

// ------------------------------- constants

/** Stable namespace for metadata stored by this extension. */
export const ID = "rodeo.arcanearena.combat";
export const SHEET_KEY = `${ID}/sheet`;
export const INITIATIVE_KEY = `${ID}/initiative`;
export const TURN_KEY = `${ID}/turn`;
export const CHANNEL = `${ID}/events`;
export const STATBLOCK_POPOVER_ID = `${ID}/popover/statblock`;

// ------------------------------- dice

/** Small dice parser and roller. Accepts expressions such as 2d6+1d4+3. */

export function parseDice(expression) {
  const text = String(expression ?? "").replace(/\s+/g, "").toLowerCase();
  if (!text || text.length > 80) return null;

  const terms = [];
  let diceCount = 0;
  let index = 0;
  while (index < text.length) {
    if (terms.length >= 12) return null;
    let sign = 1;
    if (text[index] === "+" || text[index] === "-") {
      sign = text[index] === "-" ? -1 : 1;
      index += 1;
    } else if (index !== 0) {
      return null;
    }

    const match = /^(?:(\d*)d(\d+)|(\d+))/i.exec(text.slice(index));
    if (!match) return null;
    index += match[0].length;

    if (match[3] !== undefined) {
      const value = Number(match[3]);
      if (!Number.isSafeInteger(value) || value > 999999) return null;
      terms.push({ sign, value });
      continue;
    }

    const count = match[1] === "" ? 1 : Number(match[1]);
    const sides = Number(match[2]);
    if (!Number.isInteger(count) || count < 1 || count > 100) return null;
    if (!Number.isInteger(sides) || sides < 2 || sides > 1000) return null;
    diceCount += count;
    if (diceCount > 200) return null;
    terms.push({ sign, count, sides });
  }

  return terms.length ? terms : null;
}

export function rollDie(sides) {
  return Math.floor(Math.random() * sides) + 1;
}

export function rollD20(mode = "normal") {
  const rolls = [rollDie(20)];
  if (mode !== "normal") rolls.push(rollDie(20));
  const kept = mode === "advantage" ? Math.max(...rolls) : mode === "disadvantage" ? Math.min(...rolls) : rolls[0];
  return { kept, rolls, mode };
}

/** On a critical hit, roll every damage die twice; flat bonuses stay once. */
export function rollDamage(expression, critical = false) {
  const terms = parseDice(expression);
  if (!terms) throw new Error(`Invalid dice expression: ${expression}`);

  let total = 0;
  const details = [];
  for (const term of terms) {
    if (term.sides === undefined) {
      total += term.sign * term.value;
      details.push(`${term.sign < 0 ? "-" : "+"}${term.value}`);
      continue;
    }

    const count = term.count * (critical ? 2 : 1);
    const rolls = Array.from({ length: count }, () => rollDie(term.sides));
    total += term.sign * rolls.reduce((sum, roll) => sum + roll, 0);
    const sign = term.sign < 0 ? "-" : "+";
    details.push(`${sign}${count}d${term.sides} [${rolls.join(",")}]`);
  }

  return {
    total: Math.max(0, total),
    detail: details.join(" ").replace(/^\+/, "") || "0",
  };
}

export function formatMod(value) {
  const number = Math.trunc(Number(value) || 0);
  return number >= 0 ? `+${number}` : String(number);
}

// ------------------------------- sheet model

/** Character-sheet shape and the HP rules used by every UI surface. */

const integer = (value, fallback, min, max) => {
  const number = typeof value === "string" && value.trim() === "" ? NaN : Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.trunc(number))) : fallback;
};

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

function damagePart(value) {
  if (typeof value === "number" || typeof value === "string") return String(value).trim();
  if (!value || typeof value !== "object") return "";
  const formula = String(value.dice ?? value.formula ?? value.expression ?? value.damage ?? "").trim();
  const bonus = integer(value.bonus ?? value.mod ?? 0, 0, -999, 999);
  if (!formula) return String(bonus);
  return `${formula}${bonus > 0 ? "+" : ""}${bonus || ""}`;
}

function damageExpression(value) {
  const parts = (Array.isArray(value) ? value : [value])
    .map(damagePart)
    .filter(Boolean);
  return parts.join("+").replace(/\+\-/g, "-") || "1";
}

export function normalizeAttack(input, index = 0) {
  if (!input || typeof input !== "object") return null;

  const oldKind = String(input.kind ?? input.type ?? "attack").toLowerCase();
  const kind = oldKind === "heal" ? "heal" : oldKind === "save" || oldKind === "manual" ? "manual" : "attack";
  const rawDamage = input.damage ?? input.damageFormula ?? input.dice ?? input.formula;
  const damage = damageExpression(rawDamage ?? (kind === "heal" ? "1d8" : "1"));
  if (!parseDice(damage)) return null;

  let notes = String(input.notes ?? input.description ?? "").slice(0, 160);
  if (oldKind === "save" && input.save && !notes) {
    const save = input.save;
    const ability = String(save.ability ?? "dex").toUpperCase();
    const dc = integer(save.dc, 13, 1, 40);
    notes = `${ability} save DC ${dc}${save.halfOnSuccess ? "; half damage on success" : ""}`;
  }

  const rawHit = input.toHit === null || input.autoHit === true
    ? null
    : input.toHit ?? input.attackBonus ?? input.hit ?? input.modifier ?? 0;
  const autoHit = rawHit === null;
  const toHit = kind === "attack" && !autoHit
    ? integer(rawHit, 0, -20, 40)
    : null;

  return {
    ...input,
    id: String(input.id ?? `attack-${index + 1}`).slice(0, 48),
    name: String(input.name ?? input.attackName ?? input.title ?? `Attack ${index + 1}`).slice(0, 40),
    kind,
    toHit,
    damage,
    notes,
  };
}

/** Convert current and older sheet metadata to the small, stable core shape. */
export function normalizeSheet(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A character sheet must be an object");
  }
  const source = input.sheet && typeof input.sheet === "object"
    ? input.sheet
    : input.character && typeof input.character === "object"
      ? input.character
      : input;

  const maxHp = integer(source.maxHp ?? source.hpMax ?? source.hitPoints?.max, 10, 1, 9999);
  const hp = integer(source.hp ?? source.currentHp ?? source.hitPoints?.current, maxHp, 0, 9999);
  const attackList = Array.isArray(source.attacks) ? source.attacks : Array.isArray(source.actions) ? source.actions : [];
  const visibility = source.playersSeeStats ?? source.playersSeeHpBar;
  const playersSeeStats = typeof visibility === "boolean"
    ? visibility
    : String(source.sheetType || "").toLowerCase() !== "npc";

  // Keep extra keys from older sheets so simplifying the addon never erases
  // data the new editor does not use (for example abilities or conditions).
  return {
    ...source,
    version: 1,
    name: String(source.name ?? source.characterName ?? "Unnamed").slice(0, 48) || "Unnamed",
    maxHp,
    hp: Math.min(hp, maxHp),
    tempHp: integer(source.tempHp ?? source.temp, 0, 0, 999),
    ac: integer(source.ac ?? source.armorClass, 10, 0, 60),
    initiativeBonus: integer(source.initiativeBonus ?? source.initiative, 0, -20, 20),
    playersSeeStats,
    playersSeeHpBar: playersSeeStats,
    attacks: attackList.map(normalizeAttack).filter(Boolean).slice(0, 32),
  };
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

/** Temporary HP absorbs damage first; current HP never falls below zero. */
export function applyDamage(sheet, amount) {
  const damage = integer(amount, 0, 0, 999999);
  const hpBefore = sheet.hp;
  const tempBefore = sheet.tempHp;
  const absorbed = Math.min(tempBefore, damage);
  sheet.tempHp -= absorbed;
  sheet.hp = Math.max(0, hpBefore - (damage - absorbed));
  return {
    total: damage,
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
  sheet.hp = Math.min(sheet.maxHp, before + integer(amount, 0, 0, 999999));
  return sheet.hp - before;
}

/** Apply a short list of serializable changes to the latest sheet value. */
export function applySheetOps(current, ops) {
  let sheet = normalizeSheet(current);
  for (const operation of Array.isArray(ops) ? ops : []) {
    if (!operation || typeof operation !== "object") continue;
    if (operation.op === "replace" && operation.sheet && typeof operation.sheet === "object") {
      sheet = normalizeSheet({ ...sheet, ...operation.sheet });
    } else if (operation.op === "damage") {
      applyDamage(sheet, operation.n);
    } else if (operation.op === "heal") {
      applyHealing(sheet, operation.n);
    } else if (operation.op === "set" && ["name", "maxHp", "hp", "tempHp", "ac", "initiativeBonus", "playersSeeStats", "playersSeeHpBar", "attacks"].includes(operation.field)) {
      sheet = normalizeSheet({ ...sheet, [operation.field]: operation.value });
    }
  }
  return sheet;
}

// ------------------------------- action-line format

/** Parse the statblock's compact, one-action-per-line editor format. */
export function parseActionLines(text) {
  const attacks = [];
  for (const [index, source] of String(text || "").split(/\r?\n/).entries()) {
    const line = source.trim();
    if (!line || line.startsWith("#")) continue;

    const columns = line.split("|").map((part) => part.trim());
    const name = columns[0];
    const kind = String(columns[1] || "attack").toLowerCase();
    const modifier = columns[2] || "";
    const damage = columns[3] || (kind === "attack" ? "" : modifier);
    const notes = columns.slice(4).join(" | ");
    if (!name || !["attack", "heal", "manual"].includes(kind)) {
      throw new Error(`Line ${index + 1}: use attack, heal, or manual.`);
    }
    if (!parseDice(damage)) throw new Error(`Line ${index + 1}: invalid damage dice.`);

    let toHit = null;
    if (kind === "attack" && modifier.toLowerCase() !== "auto") {
      if (!/^[+-]?\d+$/.test(modifier)) throw new Error(`Line ${index + 1}: enter a hit bonus or "auto".`);
      toHit = Math.max(-20, Math.min(40, Number.parseInt(modifier, 10)));
    }
    attacks.push({
      id: `attack-${attacks.length + 1}`,
      name: name.slice(0, 40),
      kind,
      toHit,
      damage: damage.trim(),
      notes: notes.slice(0, 160),
    });
    if (attacks.length > 32) throw new Error("A sheet can have at most 32 actions.");
  }
  return attacks;
}

export function formatActionLines(attacks) {
  return (attacks || []).map((attack) => {
    const modifier = attack.kind === "attack" ? (attack.toHit === null ? "auto" : formatMod(attack.toHit)) : "";
    const name = String(attack.name || "Action").replace(/\|/g, "/");
    const extra = [attack.notes, attack.range ? `Range: ${attack.range}` : ""].filter(Boolean).join("; ");
    const notes = String(extra).replace(/\|/g, "/");
    return `${name} | ${attack.kind} | ${modifier} | ${attack.damage} | ${notes}`;
  }).join("\n");
}

// ------------------------------- pure turn-order model

export const EMPTY_TURN = Object.freeze({ active: false, round: 0, currentId: null });

export function readTurn(metadata) {
  const turn = metadata?.[TURN_KEY];
  if (!turn || typeof turn !== "object") return { ...EMPTY_TURN };
  return {
    active: Boolean(turn.active),
    round: Math.max(0, Math.min(1_000_000, Math.trunc(Number(turn.round) || 0))),
    currentId: typeof turn.currentId === "string" ? turn.currentId : null,
  };
}

/** Move through a pre-sorted order and adjust the round when it wraps. */
export function advance(turn, order, direction = 1) {
  if (!order.length) return { ...EMPTY_TURN };
  const index = order.findIndex((entry) => entry.id === turn.currentId);
  if (index < 0) return { active: true, round: Math.max(1, turn.round || 1), currentId: order[0].id };

  let nextIndex = index + direction;
  let round = Math.max(1, turn.round || 1);
  if (nextIndex >= order.length) {
    nextIndex = 0;
    round += 1;
  } else if (nextIndex < 0) {
    nextIndex = order.length - 1;
    round = Math.max(1, round - 1);
  }
  return { active: true, round, currentId: order[nextIndex].id };
}

// ------------------------------- sheet store

/** Sheet writes have one authority: the GM client. Players send small ops. */

const APPLIED_KEY = `${ID}/applied`;
const LEGACY_OPS_KEY = `${SHEET_KEY}/ops`;
const REMEMBERED_REQUESTS = 32;

function newRequestId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function sheetItemName(item) {
  return item.name || item.text?.plainText || "New Character";
}

/** Called by any UI. A player never races the GM to update a token. */
export async function mutateSheet(tokenId, ops) {
  if (typeof tokenId !== "string" || !Array.isArray(ops) || !ops.length) {
    return { status: "none" };
  }
  const requestId = newRequestId();
  const role = await OBR.player.getRole().catch(() => "PLAYER");
  if (role === "GM") return applySheetRequest({ tokenId, ops, requestId });

  try {
    await OBR.broadcast.sendMessage(
      CHANNEL,
      { type: "sheet-op", tokenId, ops, requestId },
      { destination: "REMOTE" }
    );
    return { status: "pending" };
  } catch (error) {
    return { status: "error", error };
  }
}

/** Apply a validated request on the GM's live item, not a UI snapshot. */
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
          const metadata = draft.metadata || (draft.metadata = {});
          delete metadata[LEGACY_OPS_KEY];
          const done = Array.isArray(metadata[APPLIED_KEY]) ? metadata[APPLIED_KEY] : [];
          if (done.includes(id)) continue;

          let sheet = sheetFromItem(draft);
          for (const operation of ops) {
            if (!operation || typeof operation !== "object") continue;
            if (operation.op === "remove") {
              delete metadata[SHEET_KEY];
              sheet = null;
              changed = true;
            } else {
              if (!sheet && operation.op === "replace") sheet = defaultSheet(sheetItemName(draft));
              if (!sheet) continue;
              sheet = applySheetOps(sheet, [operation]);
              changed = true;
            }
          }
          if (sheet) metadata[SHEET_KEY] = sheet;
          metadata[APPLIED_KEY] = [...done, id].slice(-REMEMBERED_REQUESTS);
        }
      }
    );
  } catch (error) {
    return { status: "error", error };
  }

  if (!found) return { status: "none" };
  return { status: changed ? "applied" : "none" };
}

export async function getItem(tokenId) {
  try {
    const items = await OBR.scene.items.getItems((item) => item.id === tokenId);
    return items[0] || null;
  } catch {
    return null;
  }
}

// ------------------------------- initiative and turns

/** Initiative and turn order. Initiative lives on tokens; the pointer lives on the scene. */

export function tokenName(item, sheet = sheetFromItem(item)) {
  return sheet?.name || item?.name || item?.text?.plainText || "Unnamed";
}

export function isCombatant(item) {
  return isImage(item) && !item.attachedTo && Number.isFinite(item.metadata?.[INITIATIVE_KEY]?.initiative);
}

export function buildOrder(items, role = "GM") {
  return (items || [])
    .filter((item) => isCombatant(item) && (role === "GM" || item.visible !== false))
    .map((item) => {
      const sheet = sheetFromItem(item);
      return {
        id: item.id,
        name: tokenName(item, sheet),
        initiative: item.metadata[INITIATIVE_KEY].initiative,
        hidden: item.visible === false,
      };
    })
    .sort((a, b) => b.initiative - a.initiative || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

async function role() {
  return OBR.player.getRole().catch(() => "PLAYER");
}

function idsFrom(itemsOrIds) {
  return [...new Set((itemsOrIds || []).map((item) => typeof item === "string" ? item : item?.id).filter(Boolean))];
}

async function requestInitiative(action, ids) {
  if (!ids.length) return { status: "none", rolls: [] };
  if (await role() === "GM") return applyInitiativeRequest({ action, ids });
  try {
    await OBR.broadcast.sendMessage(CHANNEL, { type: "initiative-op", action, ids }, { destination: "REMOTE" });
    return { status: "pending", rolls: [] };
  } catch (error) {
    return { status: "error", error, rolls: [] };
  }
}

export function addToInitiative(itemsOrIds) {
  return requestInitiative("add", idsFrom(itemsOrIds));
}

export function removeFromInitiative(itemsOrIds) {
  return requestInitiative("remove", idsFrom(itemsOrIds));
}

/** GM-side handler for add/remove requests. Always reads the current scene items. */
export async function applyInitiativeRequest(request) {
  if (await role() !== "GM") return { status: "denied", rolls: [] };
  const ids = idsFrom(request?.ids);
  if (!ids.length || !["add", "remove"].includes(request?.action)) return { status: "none", rolls: [] };

  const rolls = [];
  await OBR.scene.items.updateItems(
    (item) => ids.includes(item.id),
    (drafts) => {
      for (const draft of drafts) {
        const metadata = draft.metadata || (draft.metadata = {});
        if (request.action === "remove") {
          delete metadata[INITIATIVE_KEY];
          continue;
        }
        if (!isImage(draft) || draft.attachedTo || metadata[INITIATIVE_KEY]) continue;

        const sheet = sheetFromItem(draft);
        const d20 = rollDie(20);
        const bonus = sheet?.initiativeBonus ?? 0;
        const total = d20 + bonus;
        metadata[INITIATIVE_KEY] = { initiative: total };
        rolls.push({ id: draft.id, name: tokenName(draft, sheet), d20, bonus, total });
      }
    }
  );
  return { status: "applied", rolls };
}

export async function applyTurnOp(action) {
  if (await role() !== "GM") return { status: "denied" };
  const [metadata, items] = await Promise.all([
    OBR.scene.getMetadata(),
    OBR.scene.items.getItems((item) => Boolean(item.metadata?.[INITIATIVE_KEY])),
  ]);
  const turn = readTurn(metadata);
  const order = buildOrder(items, "GM");
  let next;

  switch (action) {
    case "start":
      next = order.length ? { active: true, round: 1, currentId: order[0].id } : { ...EMPTY_TURN };
      break;
    case "next":
      next = turn.active ? advance(turn, order, 1) : order.length ? { active: true, round: 1, currentId: order[0].id } : { ...EMPTY_TURN };
      break;
    case "previous":
      next = turn.active ? advance(turn, order, -1) : turn;
      break;
    case "end":
      next = { ...EMPTY_TURN };
      break;
    default:
      return { status: "none" };
  }

  await OBR.scene.setMetadata({ [TURN_KEY]: next });
  return { status: "applied", turn: next };
}

/** Keep an active pointer valid if the GM removes a combatant or deletes its token. */
export async function repairTurn(items) {
  if (await role() !== "GM") return;
  const metadata = await OBR.scene.getMetadata().catch(() => ({}));
  const turn = readTurn(metadata);
  if (!turn.active) return;

  const order = buildOrder(items, "GM");
  if (!order.length) {
    await OBR.scene.setMetadata({ [TURN_KEY]: { ...EMPTY_TURN } }).catch(() => {});
  } else if (!order.some((entry) => entry.id === turn.currentId)) {
    await OBR.scene.setMetadata({ [TURN_KEY]: advance(turn, order, 1) }).catch(() => {});
  }
}

// ------------------------------- Owlbear context menus

/** The two context-menu actions used by the addon. */

const asset = (path) => new URL(path, import.meta.url).href;
export const STATBLOCK_URL = asset("../statblock.html");

export async function openStatblock(tokenId, anchorElementId = null) {
  const popover = {
    id: STATBLOCK_POPOVER_ID,
    url: `${STATBLOCK_URL}?token=${encodeURIComponent(tokenId)}`,
    width: 360,
    height: 590,
  };
  if (anchorElementId) {
    popover.anchorElementId = anchorElementId;
    popover.anchorReference = "ELEMENT";
    popover.anchorOrigin = { horizontal: "RIGHT", vertical: "TOP" };
    popover.transformOrigin = { horizontal: "LEFT", vertical: "TOP" };
  }
  await OBR.popover.open(popover);
}

const tokenFilter = [
  { key: "layer", value: "CHARACTER", coordinator: "||" },
  { key: "layer", value: "MOUNT" },
];

function notify(text, variant = "DEFAULT") {
  OBR.notification.show(text, variant).catch(() => {});
}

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
    onClick: (context, elementId) => {
      const token = context.items[0];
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
    onClick: async (context) => {
      const items = context.items || [];
      if (!items.length) return;
      const allInOrder = items.every((item) => Boolean(item.metadata?.[INITIATIVE_KEY]));
      try {
        if (allInOrder) {
          const result = await removeFromInitiative(items.map((item) => item.id));
          if (result.status === "pending") notify("Remove request sent to the GM.");
          else if (result.status === "applied") notify(`Removed ${items.length} from initiative.`);
          else notify("Could not update initiative.", "ERROR");
        } else {
          const result = await addToInitiative(items.filter((item) => !item.metadata?.[INITIATIVE_KEY]).map((item) => item.id));
          if (result.status === "pending") notify("Initiative request sent to the GM.");
          else if (result.rolls?.length) {
            const summary = result.rolls.map((roll) => `${roll.name} ${roll.total}`).join(", ");
            notify(`Initiative: ${summary}`, "INFO");
          } else if (result.status !== "applied") notify("Could not update initiative.", "ERROR");
        }
      } catch {
        notify("Could not update initiative.", "ERROR");
      }
    },
  });
}

// ------------------------------- combat panel page

function startPanelPage() {
  /** Main panel: select a token, resolve a simple attack, or advance initiative. */

  const $ = (id) => document.getElementById(id);
  const ui = {
    connection: $("connection"),
    empty: $("selection-empty"),
    card: $("selection-card"),
    name: $("character-name"),
    meta: $("character-meta"),
    stats: $("character-stats"),
    hpFill: $("hp-fill"),
    hpAmount: $("hp-amount"),
    attacks: $("attacks"),
    targeting: $("targeting"),
    targetingText: $("targeting-text"),
    acPrompt: $("ac-prompt"),
    acInput: $("target-ac"),
    log: $("combat-log"),
    round: $("turn-round"),
    current: $("turn-current"),
    turnList: $("turn-list"),
  };

  const state = {
    role: "PLAYER",
    activeId: null,
    activeItem: null,
    sheet: null,
    order: [],
    turn: readTurn(null),
    pendingAttack: null,
    pendingTarget: null,
    log: [],
  };

  let syncing = false;
  let syncAgain = false;

  function theme() {
    OBR.theme.getTheme().then((value) => {
      document.body.classList.toggle("light", value.mode === "LIGHT");
    }).catch(() => {});
  }

  function setLog(message, kind = "info") {
    state.log.unshift({ message, kind, time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) });
    state.log.length = Math.min(state.log.length, 45);
    renderLog();
  }

  function renderLog() {
    ui.log.replaceChildren();
    if (!state.log.length) {
      ui.log.classList.add("empty");
      ui.log.textContent = "No rolls yet.";
      return;
    }
    ui.log.classList.remove("empty");
    for (const entry of state.log) {
      const row = document.createElement("div");
      row.className = `log-entry ${entry.kind}`;
      const time = document.createElement("span");
      time.className = "log-time";
      time.textContent = entry.time;
      const text = document.createElement("span");
      text.textContent = entry.message;
      row.append(time, text);
      ui.log.append(row);
    }
  }

  function stat(label, value) {
    const chip = document.createElement("span");
    chip.className = "stat";
    chip.textContent = `${label} ${value}`;
    return chip;
  }

  function healthLabel(sheet) {
    const ratio = sheet.hp / Math.max(1, sheet.maxHp);
    if (sheet.hp <= 0) return "Down";
    if (ratio <= 0.25) return "Critical";
    if (ratio <= 0.5) return "Bloodied";
    return sheet.hp < sheet.maxHp ? "Wounded" : "Healthy";
  }

  function renderCharacter() {
    if (!state.activeId) {
      ui.empty.classList.remove("hidden");
      ui.card.classList.add("hidden");
      return;
    }

    ui.empty.classList.add("hidden");
    ui.card.classList.remove("hidden");
    ui.name.textContent = tokenName(state.activeItem, state.sheet);
    ui.stats.replaceChildren();
    ui.attacks.replaceChildren();

    const hasSheet = Boolean(state.sheet);
    const privateSheet = hasSheet && state.role !== "GM" && state.sheet.playersSeeStats === false;
    ui.meta.textContent = !hasSheet ? "No statblock yet — edit this token to add one." : privateSheet ? "This statblock is private." : "Token statblock";
    $("damage-self").disabled = !hasSheet || privateSheet;
    $("heal-self").disabled = !hasSheet || privateSheet;
    ui.hpAmount.disabled = !hasSheet || privateSheet;

    if (!hasSheet) {
      ui.hpFill.style.width = "0%";
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "No attacks. Use Edit sheet to add a statblock.";
      ui.attacks.append(empty);
      return;
    }

    const sheet = state.sheet;
    if (privateSheet) {
      ui.stats.append(stat("Health", healthLabel(sheet)));
      ui.hpFill.style.width = "0%";
      const hidden = document.createElement("div");
      hidden.className = "empty";
      hidden.textContent = "HP, AC, and actions are hidden by the GM.";
      ui.attacks.append(hidden);
      return;
    }
    ui.stats.append(
      stat("HP", `${sheet.hp}/${sheet.maxHp}${sheet.tempHp ? ` +${sheet.tempHp} temp` : ""}`),
      stat("AC", sheet.ac),
      stat("INIT", formatMod(sheet.initiativeBonus))
    );
    const percent = Math.max(0, Math.min(100, sheet.hp / Math.max(1, sheet.maxHp) * 100));
    ui.hpFill.style.width = `${percent}%`;
    ui.hpFill.style.background = percent <= 0 ? "var(--red)" : percent < 25 ? "#f28b45" : "var(--green)";

    if (!sheet.attacks.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "No attacks yet. Use Edit sheet to add an action.";
      ui.attacks.append(empty);
      return;
    }

    for (const attack of sheet.attacks) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "attack-button";
      const copy = document.createElement("span");
      copy.className = "attack-copy";
      const name = document.createElement("span");
      name.className = "attack-name";
      name.textContent = attack.name;
      const detail = document.createElement("span");
      detail.className = "attack-detail";
      detail.textContent = attack.kind === "manual"
        ? `Manual · ${attack.damage}${attack.notes ? ` · ${attack.notes}` : ""}`
        : attack.kind === "heal"
          ? `Heal · ${attack.damage}`
          : `${attack.toHit === null ? "Auto-hit" : formatMod(attack.toHit)} · ${attack.damage}`;
      copy.append(name, detail);
      const kind = document.createElement("span");
      kind.className = "attack-kind";
      kind.textContent = attack.kind;
      button.append(copy, kind);
      button.addEventListener("click", () => {
        if (attack.kind === "manual") {
          setLog(`${attack.name}: ${attack.notes || "Resolve this action manually."}`, "info");
        } else {
          beginTargeting(attack);
        }
      });
      ui.attacks.append(button);
    }
  }

  function renderTurns() {
    const gm = state.role === "GM";
    const current = state.order.find((entry) => entry.id === state.turn.currentId);
    ui.round.textContent = state.turn.active ? `Round ${state.turn.round}` : "No combat running";
    ui.current.textContent = state.turn.active
      ? (current ? `${current.name}'s turn` : "The active token is not visible here.")
      : state.order.length ? `${state.order.length} combatant${state.order.length === 1 ? "" : "s"} in order` : "Add tokens, then start.";

    $("start-combat").disabled = !gm || !state.order.length || state.turn.active;
    $("previous-turn").disabled = !gm || !state.turn.active;
    $("next-turn").disabled = !gm || !state.order.length || !state.turn.active;
    $("end-combat").disabled = !gm || !state.turn.active;
    $("clear-order").disabled = !gm || !state.order.length;

    ui.turnList.replaceChildren();
    if (!state.order.length) {
      ui.turnList.classList.add("empty");
      ui.turnList.textContent = "No combatants yet.";
      return;
    }
    ui.turnList.classList.remove("empty");
    state.order.forEach((entry, index) => {
      const row = document.createElement("div");
      row.className = `turn-row${state.turn.active && state.turn.currentId === entry.id ? " active" : ""}`;
      const number = document.createElement("span");
      number.className = "turn-number";
      number.textContent = String(index + 1);
      const name = document.createElement("span");
      name.className = "turn-name";
      name.textContent = entry.name + (entry.hidden && gm ? " (hidden)" : "");
      if (state.turn.active && state.turn.currentId === entry.id) {
        const currentLabel = document.createElement("span");
        currentLabel.className = "turn-current";
        currentLabel.textContent = "Now";
        name.append(currentLabel);
      }
      const initiative = document.createElement("span");
      initiative.className = "turn-initiative";
      initiative.textContent = String(entry.initiative);
      row.append(number, name, initiative);
      ui.turnList.append(row);
    });
  }

  function refreshSelectionFrom(items, selection) {
    const selected = items.filter((item) => selection.includes(item.id) && isImage(item) && !item.attachedTo);
    if (state.pendingAttack && selected.length === 1 && selected[0].id !== state.pendingAttack.attackerId) {
      const target = selected[0];
      const pending = state.pendingAttack;
      state.pendingAttack = null;
      ui.targeting.classList.add("hidden");
      state.activeId = target.id;
      state.activeItem = target;
      state.sheet = sheetFromItem(target);
      renderCharacter();
      resolveAttack(pending, target).catch(() => setLog("Could not resolve that action.", "miss"));
      return;
    }

    if (selected.length === 1) {
      state.activeId = selected[0].id;
      state.activeItem = selected[0];
      state.sheet = sheetFromItem(selected[0]);
    } else if (selection.length === 0) {
      state.activeId = null;
      state.activeItem = null;
      state.sheet = null;
    } else {
      state.activeId = null;
      state.activeItem = null;
      state.sheet = null;
    }
    renderCharacter();
  }

  async function refreshScene() {
    if (syncing) {
      syncAgain = true;
      return;
    }
    syncing = true;
    do {
      syncAgain = false;
      try {
        if (!(await OBR.scene.isReady())) continue;
        const [items, selection] = await Promise.all([
          OBR.scene.items.getItems(() => true),
          OBR.player.getSelection().catch(() => []),
        ]);
        state.order = buildOrder(items, state.role);
        refreshSelectionFrom(items, selection || []);
        renderTurns();
      } catch {
        // A scene can change while a pass is running; the next event retries.
      }
    } while (syncAgain);
    syncing = false;
  }

  function beginTargeting(attack) {
    if (!state.activeId || !state.sheet) {
      setLog("Select a token with a statblock first.");
      return;
    }
    if (state.pendingAttack || state.pendingTarget) {
      setLog("Finish or cancel the current target selection first.");
      return;
    }
    state.pendingAttack = {
      attack,
      attackerId: state.activeId,
      attackerName: state.sheet.name,
    };
    ui.targetingText.textContent = `Choose a target for ${attack.name}.`;
    ui.targeting.classList.remove("hidden");
    ui.acPrompt.classList.add("hidden");
  }

  function cancelTargeting() {
    state.pendingAttack = null;
    state.pendingTarget = null;
    ui.targeting.classList.add("hidden");
    ui.acPrompt.classList.add("hidden");
  }

  function broadcastCombat(event) {
    OBR.broadcast.sendMessage(CHANNEL, { type: "combat-event", event }, { destination: "ALL" }).catch(() => {});
  }

  function hpUpdateText(result) {
    if (result?.status === "applied") return "HP updated";
    if (result?.status === "pending") return "sent to GM";
    if (result?.status === "error") return "HP update failed";
    return "HP unchanged";
  }

  async function resolveAttack(pending, target, acOverride = null) {
    const attack = pending.attack;
    const sheet = sheetFromItem(target);
    const targetName = tokenName(target, sheet);
    if (!sheet && acOverride === null && attack.kind === "attack" && attack.toHit !== null) {
      state.pendingTarget = { pending, target };
      $("target-ac").value = "10";
      ui.acPrompt.classList.remove("hidden");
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
      const acLabel = state.role !== "GM" && sheet?.playersSeeStats === false ? "hidden" : String(ac);
      let critical = false;
      let hit = true;
      if (attack.toHit !== null) {
        const roll = rollD20();
        const total = roll.kept + attack.toHit;
        critical = roll.kept === 20;
        const fumble = roll.kept === 1;
        hit = critical || (!fumble && total >= ac);
        outcome = critical ? "crit" : fumble ? "fumble" : hit ? "hit" : "miss";
        rollText = `d20 ${roll.kept} ${formatMod(attack.toHit)} = ${total} vs AC ${acLabel}`;
      } else {
        rollText = sheet ? `Auto-hit vs AC ${acLabel}` : "Auto-hit";
      }
      if (hit) {
        const roll = rollDamage(attack.damage, critical);
        amount = roll.total;
        damageText = `${roll.detail} = ${amount} damage`;
      }
    }

    let update = { status: "none" };
    if (sheet && amount > 0) {
      update = await mutateSheet(target.id, [{ op: attack.kind === "heal" ? "heal" : "damage", n: amount }]);
    }
    const action = attack.kind === "heal" ? "heal" : outcome === "crit" ? "crit" : outcome === "fumble" ? "fumble" : outcome === "miss" ? "miss" : "hit";
    const details = [rollText, damageText, sheet ? hpUpdateText(update) : "No statblock; adjust HP manually."].filter(Boolean).join(" · ");
    setLog(`${pending.attackerName} — ${attack.name} → ${targetName}: ${outcome.toUpperCase()}${details ? ` · ${details}` : ""}`, action);
    broadcastCombat({
      outcome: action,
      attackerName: pending.attackerName,
      targetName,
      attackName: attack.name,
      amount,
    });
  }

  async function applyAcPrompt() {
    const pending = state.pendingTarget;
    state.pendingTarget = null;
    ui.acPrompt.classList.add("hidden");
    if (!pending) return;
    const ac = Math.max(0, Math.min(60, Number.parseInt(ui.acInput.value, 10) || 0));
    await resolveAttack(pending.pending, pending.target, ac);
  }

  async function changeOwnHp(kind) {
    if (!state.activeId || !state.sheet) return;
    const amount = Math.max(0, Number.parseInt(ui.hpAmount.value, 10) || 0);
    if (!amount) return;
    const result = await mutateSheet(state.activeId, [{ op: kind, n: amount }]);
    setLog(`${kind === "damage" ? "Damage" : "Heal"} ${amount} on ${state.sheet.name} · ${hpUpdateText(result)}`, kind === "damage" ? "miss" : "heal");
  }

  function connectTabs() {
    document.querySelectorAll(".tab-button").forEach((button) => {
      button.addEventListener("click", () => {
        document.querySelectorAll(".tab-button").forEach((tab) => tab.classList.toggle("active", tab === button));
        document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.id === `tab-${button.dataset.tab}`));
      });
    });
  }

  async function addSelected() {
    const selection = await OBR.player.getSelection().catch(() => []);
    const selected = await OBR.scene.items.getItems((item) => selection.includes(item.id) && isImage(item) && !item.attachedTo);
    if (!selected.length) {
      setLog("Select one or more tokens on the map first.");
      return;
    }
    const result = await addToInitiative(selected.map((item) => item.id));
    if (result.status === "pending") {
      setLog("Initiative request sent to the GM.");
    } else if (result.status === "error") {
      setLog("Could not update initiative.", "miss");
    } else if (result.rolls?.length) {
      for (const roll of result.rolls) {
        setLog(`${roll.name}: initiative ${roll.total} (d20 ${roll.d20} ${formatMod(roll.bonus)})`);
      }
    } else {
      setLog("No new combatants were added.");
    }
  }

  async function clearOrder() {
    if (state.role !== "GM") return;
    await applyTurnOp("end");
    const ids = state.order.map((entry) => entry.id);
    if (ids.length) await removeFromInitiative(ids);
    setLog("Initiative cleared.");
  }

  function connectTurnControls() {
    $("add-selected").addEventListener("click", () => addSelected().catch(() => setLog("Could not add selected tokens.")));
    $("start-combat").addEventListener("click", () => applyTurnOp("start").catch(() => setLog("Could not start combat.")));
    $("previous-turn").addEventListener("click", () => applyTurnOp("previous").catch(() => setLog("Could not change turns.")));
    $("next-turn").addEventListener("click", () => applyTurnOp("next").catch(() => setLog("Could not change turns.")));
    $("end-combat").addEventListener("click", () => applyTurnOp("end").catch(() => setLog("Could not end combat.")));
    $("clear-order").addEventListener("click", () => clearOrder().catch(() => setLog("Could not clear initiative.")));
  }

  OBR.onReady(async () => {
    state.role = await OBR.player.getRole().catch(() => "PLAYER");
    state.turn = readTurn(await OBR.scene.getMetadata().catch(() => ({})));
    ui.connection.textContent = state.role === "GM" ? "GM" : "Connected";
    ui.connection.classList.add("ready");
    theme();
    OBR.theme.onChange(theme);

    $("edit-sheet").addEventListener("click", () => {
      if (state.activeId) openStatblock(state.activeId).catch(() => setLog("Could not open the statblock."));
    });
    $("damage-self").addEventListener("click", () => changeOwnHp("damage").catch(() => setLog("Could not update HP.")));
    $("heal-self").addEventListener("click", () => changeOwnHp("heal").catch(() => setLog("Could not update HP.")));
    $("cancel-target").addEventListener("click", cancelTargeting);
    $("confirm-ac").addEventListener("click", () => applyAcPrompt().catch(() => setLog("Could not resolve that attack.")));
    $("target-ac").addEventListener("keydown", (event) => {
      if (event.key === "Enter") applyAcPrompt().catch(() => {});
    });
    connectTabs();
    connectTurnControls();

    OBR.player.onChange((player) => {
      state.role = player.role || state.role;
      ui.connection.textContent = state.role === "GM" ? "GM" : "Connected";
      refreshScene().catch(() => {});
    });
    OBR.scene.items.onChange(() => refreshScene().catch(() => {}));
    OBR.scene.onMetadataChange((metadata) => {
      state.turn = readTurn(metadata);
      renderTurns();
    });
    OBR.scene.onReadyChange(async (ready) => {
      if (ready) {
        state.turn = readTurn(await OBR.scene.getMetadata().catch(() => ({})));
        await refreshScene();
      } else {
        state.activeId = null;
        state.activeItem = null;
        state.sheet = null;
        state.order = [];
        state.turn = readTurn(null);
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
  /** A deliberately small editor: token stats plus one text list of actions. */

  const $ = (id) => document.getElementById(id);
  const tokenId = new URLSearchParams(location.search).get("token");
  const fields = ["sheet-name", "sheet-hp", "sheet-max-hp", "sheet-temp-hp", "sheet-ac", "sheet-initiative", "sheet-public", "sheet-attacks"];
  let originalSheet = null;
  let hadSheet = false;

  function setStatus(message, type = "") {
    const status = $("editor-status");
    status.textContent = message;
    status.className = `status ${type}`;
  }

  function disableEditor() {
    [...fields, "save-sheet", "remove-sheet"].forEach((id) => { $(id).disabled = true; });
  }

  function readNumber(id, label, fallback, min, max) {
    const raw = $(id).value.trim();
    if (!raw) return fallback;
    if (!/^-?\d+$/.test(raw)) throw new Error(`${label} must be a whole number.`);
    return Math.max(min, Math.min(max, Number.parseInt(raw, 10)));
  }

  function showSheet(sheet, exists) {
    originalSheet = sheet;
    hadSheet = exists;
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

  function same(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  async function save() {
    try {
      const name = $("sheet-name").value.trim();
      if (!name) throw new Error("Enter a name for this token.");
      const maxHp = readNumber("sheet-max-hp", "Max HP", 10, 1, 9999);
      const sheet = normalizeSheet({
        name,
        hp: readNumber("sheet-hp", "Current HP", maxHp, 0, 9999),
        maxHp,
        tempHp: readNumber("sheet-temp-hp", "Temp HP", 0, 0, 999),
        ac: readNumber("sheet-ac", "AC", 10, 0, 60),
        initiativeBonus: readNumber("sheet-initiative", "Initiative bonus", 0, -20, 20),
        playersSeeStats: $("sheet-public").checked,
        playersSeeHpBar: $("sheet-public").checked,
        attacks: parseActionLines($("sheet-attacks").value),
      });

      const ops = hadSheet ? [] : [{ op: "replace", sheet }];
      if (hadSheet) {
        // Send only changed fields. An HP hit that lands while this form is open
        // will not be overwritten when the user edits an unrelated field.
        for (const field of ["name", "maxHp", "hp", "tempHp", "ac", "initiativeBonus", "playersSeeStats", "playersSeeHpBar"]) {
          if (!same(sheet[field], originalSheet[field])) ops.push({ op: "set", field, value: sheet[field] });
        }
        if (formatActionLines(sheet.attacks) !== formatActionLines(originalSheet.attacks)) {
          ops.push({ op: "set", field: "attacks", value: sheet.attacks });
        }
      }
      if (!ops.length) {
        setStatus("No changes.", "ok");
        return;
      }

      const result = await mutateSheet(tokenId, ops);
      if (result.status === "applied") {
        originalSheet = sheet;
        hadSheet = true;
        setStatus("Saved.", "ok");
      } else if (result.status === "pending") {
        setStatus("Sent to the GM. The scene will update when applied.", "warn");
      } else {
        setStatus(result.error ? "Could not save this statblock." : "No token was updated.", "error");
      }
    } catch (error) {
      setStatus(error.message || "Could not save this statblock.", "error");
    }
  }

  async function remove() {
    const result = await mutateSheet(tokenId, [{ op: "remove" }]);
    if (result.status === "applied") {
      originalSheet = null;
      hadSheet = false;
      setStatus("Statblock removed.", "ok");
    } else if (result.status === "pending") setStatus("Remove request sent to the GM.", "warn");
    else setStatus("Could not remove this statblock.", "error");
  }

  function close() {
    OBR.popover.close(STATBLOCK_POPOVER_ID).catch(() => {});
  }

  async function applyTheme() {
    const value = await OBR.theme.getTheme().catch(() => null);
    if (value) document.body.classList.toggle("light", value.mode === "LIGHT");
  }

  OBR.onReady(async () => {
    $("save-sheet").addEventListener("click", () => save());
    $("remove-sheet").addEventListener("click", () => remove().catch(() => setStatus("Could not remove this statblock.", "error")));
    $("close-editor").addEventListener("click", close);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") save();
    });
    OBR.theme.onChange(() => applyTheme());
    await applyTheme();

    if (!tokenId) {
      setStatus("No token was supplied.", "error");
      disableEditor();
      return;
    }
    const item = await getItem(tokenId);
    if (!item) {
      setStatus("Token not found in this scene.", "error");
      disableEditor();
      return;
    }
    const sheet = sheetFromItem(item);
    const role = await OBR.player.getRole().catch(() => "PLAYER");
    if (sheet && sheet.playersSeeStats === false && role !== "GM") {
      setStatus("This statblock is private. Ask the GM to edit it.", "warn");
      disableEditor();
      return;
    }
    const fresh = defaultSheet(item.name || item.text?.plainText);
    if (role === "GM") fresh.playersSeeStats = false;
    showSheet(sheet || fresh, Boolean(sheet));
  });

}

// ------------------------------- persistent background page

function startBackgroundPage() {
  /** Persistent background: register menus and apply requests with GM permission. */

  let role = "PLAYER";

  function showCombatEvent(event) {
    if (!event || typeof event !== "object") return;
    const attacker = event.attackerName || "Someone";
    const target = event.targetName || "a target";
    const attack = event.attackName ? ` (${event.attackName})` : "";
    const amount = Number(event.amount) > 0 ? ` — ${event.amount}` : "";
    let message;

    switch (event.outcome) {
      case "crit": message = `${attacker} scores a critical hit on ${target}${attack}${amount}!`; break;
      case "hit": message = `${attacker} hits ${target}${attack}${amount}.`; break;
      case "miss": message = `${attacker} misses ${target}${attack}.`; break;
      case "fumble": message = `${attacker} rolls a natural 1${attack}.`; break;
      case "heal": message = `${attacker} heals ${target}${amount}.`; break;
      default: return;
    }
    OBR.notification.show(message, event.outcome === "crit" || event.outcome === "heal" ? "SUCCESS" : "INFO").catch(() => {});
  }

  async function handleMessage(data) {
    if (!data || typeof data !== "object") return;
    if (data.type === "combat-event") {
      showCombatEvent(data.event);
      return;
    }
    if (role !== "GM") return;

    switch (data.type) {
      case "sheet-op":
        await applySheetRequest(data);
        break;
      case "initiative-op":
        await applyInitiativeRequest(data);
        break;
      default:
        break;
    }
  }

  async function removeOldOverlays() {
    try {
      const key = `${ID}/overlay`;
      const items = await OBR.scene.local.getItems((item) => typeof item.metadata?.[key] === "string");
      if (items.length) await OBR.scene.local.deleteItems(items.map((item) => item.id));
    } catch {
      // Local overlays were optional; their absence is not an error.
    }
  }

  OBR.onReady(async () => {
    role = await OBR.player.getRole().catch(() => "PLAYER");
    await removeOldOverlays();
    await registerContextMenus().catch(() => {});

    OBR.broadcast.onMessage(CHANNEL, (message) => {
      handleMessage(message.data).catch(() => {});
    });
    OBR.player.onChange((player) => {
      role = player.role || "PLAYER";
      if (role === "GM") {
        OBR.scene.items.getItems(() => true).then((items) => repairTurn(items)).catch(() => {});
      }
    });
    OBR.scene.items.onChange((items) => {
      if (role === "GM") repairTurn(items).catch(() => {});
    });
    OBR.scene.onReadyChange((ready) => {
      if (!ready) return;
      removeOldOverlays();
      if (role !== "GM") return;
      OBR.scene.items.getItems(() => true).then((items) => repairTurn(items)).catch(() => {});
    });

    if (role === "GM" && await OBR.scene.isReady().catch(() => false)) {
      const items = await OBR.scene.items.getItems(() => true).catch(() => []);
      await repairTurn(items);
    }
  });

}

// Run just the entry point belonging to this Owlbear page.
if (OBR && typeof document !== "undefined") {
  switch (document.body?.dataset?.app) {
    case "panel": startPanelPage(); break;
    case "editor": startEditorPage(); break;
    case "background": startBackgroundPage(); break;
    default: break;
  }
}

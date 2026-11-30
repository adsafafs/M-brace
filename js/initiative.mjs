/**
 * Arcane Arena — initiative & turn order
 *
 * Model:
 *  - Each combatant token carries `INITIATIVE_KEY` metadata
 *    ({ initiative, tiebreak }). Because it lives on the item it moves with
 *    the token and disappears when the token is deleted.
 *  - The scene carries `TURN_KEY` metadata ({ active, round, currentId }).
 *
 * Turn advancement is always computed by the GM (so hidden creatures are
 * never skipped by a player who can't see them); players send turn-ops over
 * the broadcast channel.
 */
import OBR, { isImage } from "./vendor/obr-sdk.mjs";
import { CHANNEL, INITIATIVE_KEY, SHEET_KEY, TURN_KEY } from "./shared/constants.mjs";
import { sheetFromItem } from "./shared/model.mjs";
import { rollDie } from "./shared/dice.mjs";
import { patchItemMetadata, writeSceneMetadata } from "./store.mjs";

export const EMPTY_TURN = Object.freeze({ active: false, round: 0, currentId: null });

/** Read the turn pointer out of scene metadata */
export function readTurn(meta) {
  const raw = meta?.[TURN_KEY];
  if (!raw || typeof raw !== "object") return { ...EMPTY_TURN };
  return {
    active: Boolean(raw.active),
    round: Number.isFinite(raw.round) ? raw.round : 0,
    currentId: typeof raw.currentId === "string" ? raw.currentId : null,
  };
}

/** Is this item a combatant (has an initiative entry)? */
export function isCombatant(item) {
  return isImage(item) && !item.attachedTo && Boolean(item.metadata?.[INITIATIVE_KEY]);
}

/** Display name for a token: sheet name, else item name/text */
export function tokenName(item, sheet = null) {
  return (sheet && sheet.name) || item.name || item.text?.plainText || "Unnamed";
}

/**
 * Build the sorted turn order from a list of scene items.
 * Players never see hidden tokens (OBR filters them), but we also filter
 * defensively on `visible`.
 */
export function buildOrder(items, role = "GM") {
  const out = [];
  for (const item of items) {
    if (!isCombatant(item)) continue;
    if (role !== "GM" && item.visible === false) continue;
    const entry = item.metadata[INITIATIVE_KEY];
    const sheet = sheetFromItem(item);
    out.push({
      id: item.id,
      item,
      sheet,
      name: tokenName(item, sheet),
      initiative: Number.isFinite(entry.initiative) ? entry.initiative : 0,
      tiebreak: Number.isFinite(entry.tiebreak) ? entry.tiebreak : sheet?.abilities?.dex ?? 10,
      hidden: item.visible === false,
      ownerId: item.createdUserId,
    });
  }
  out.sort((a, b) => b.initiative - a.initiative || b.tiebreak - a.tiebreak || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return out;
}

/** Fetch every item and build the order */
export async function fetchOrder(role = "GM") {
  const items = await OBR.scene.items.getItems((item) => Boolean(item.metadata?.[INITIATIVE_KEY]));
  return buildOrder(items, role);
}

/** Roll initiative for a sheet (d20 + initiative bonus) */
export function rollInitiative(sheet) {
  const d20 = rollDie(20);
  const bonus = sheet?.initiativeBonus ?? 0;
  return { d20, bonus, total: d20 + bonus };
}

function entryFor(item, initiative) {
  const sheet = sheetFromItem(item);
  return {
    initiative,
    tiebreak: sheet?.abilities?.dex ?? 10,
  };
}

/**
 * Add tokens to the initiative order, rolling for each.
 * Returns the rolls as [{ id, name, d20, bonus, total }].
 */
export async function addToInitiative(items) {
  const rolls = [];
  for (const item of items) {
    const sheet = sheetFromItem(item);
    const roll = rollInitiative(sheet);
    rolls.push({ id: item.id, name: tokenName(item, sheet), ...roll });
    await patchItemMetadata(item.id, { [INITIATIVE_KEY]: entryFor(item, roll.total) });
  }
  return rolls;
}

/** Re-roll initiative for tokens that are already combatants */
export async function rerollInitiative(items) {
  return addToInitiative(items);
}

/** Set an explicit initiative value on a token */
export async function setInitiative(item, value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "none";
  return patchItemMetadata(item.id, { [INITIATIVE_KEY]: entryFor(item, Math.trunc(n)) });
}

/** Remove tokens from the order */
export async function removeFromInitiative(ids) {
  return patchItemMetadata(ids, { [INITIATIVE_KEY]: null });
}

/* ------------------------------------------------------------- turn ops */

/** Pure: compute the next turn state */
export function advance(turn, order, direction = 1) {
  if (!order.length) return { ...EMPTY_TURN };
  const idx = order.findIndex((c) => c.id === turn.currentId);
  if (idx === -1) {
    // Pointer lost (token deleted) — restart at the top of this round
    return { active: true, round: Math.max(1, turn.round || 1), currentId: order[0].id };
  }
  let next = idx + direction;
  let round = turn.round || 1;
  if (next >= order.length) {
    next = 0;
    round += 1;
  } else if (next < 0) {
    next = order.length - 1;
    round = Math.max(1, round - 1);
  }
  return { active: true, round, currentId: order[next].id };
}

/**
 * Apply a turn op. GMs compute and write directly; players forward the op
 * to the GM. Ops: "start" | "next" | "prev" | "end".
 */
export async function turnOp(op) {
  let role = "PLAYER";
  try {
    role = await OBR.player.getRole();
  } catch {
    /* player */
  }
  if (role !== "GM") {
    await OBR.broadcast.sendMessage(CHANNEL, { type: "turn-op", op }).catch(() => {});
    return "fallback";
  }
  return applyTurnOp(op);
}

/** GM-side implementation of a turn op */
export async function applyTurnOp(op) {
  const [meta, order] = await Promise.all([OBR.scene.getMetadata(), fetchOrder("GM")]);
  const turn = readTurn(meta);
  let next;
  switch (op) {
    case "start":
      if (!order.length) return "none";
      next = { active: true, round: 1, currentId: order[0].id };
      break;
    case "next":
      next = turn.active ? advance(turn, order, 1) : { active: true, round: 1, currentId: order[0]?.id ?? null };
      break;
    case "prev":
      next = turn.active ? advance(turn, order, -1) : turn;
      break;
    case "end":
      next = { ...EMPTY_TURN };
      break;
    default:
      return "none";
  }
  if (next.active && !next.currentId) next = { ...EMPTY_TURN };
  return writeSceneMetadata(TURN_KEY, next);
}

/**
 * GM housekeeping: if the current combatant vanished (token deleted or
 * removed from the order) move the pointer to a valid combatant, or end the
 * combat when nobody is left.
 */
export async function repairTurn(items) {
  const meta = await OBR.scene.getMetadata();
  const turn = readTurn(meta);
  if (!turn.active) return;
  const order = buildOrder(items, "GM");
  if (!order.length) {
    await writeSceneMetadata(TURN_KEY, { ...EMPTY_TURN });
    return;
  }
  if (!order.some((c) => c.id === turn.currentId)) {
    await writeSceneMetadata(TURN_KEY, advance(turn, order, 1));
  }
}

/** Can this player drive the turn order right now? */
export function canControlTurn(role, playerId, turn, order) {
  if (role === "GM") return true;
  const current = order.find((c) => c.id === turn.currentId);
  return Boolean(current && current.ownerId === playerId);
}

/** Does this token have a sheet? (helper for menus) */
export function hasSheet(item) {
  return Boolean(item?.metadata?.[SHEET_KEY]);
}

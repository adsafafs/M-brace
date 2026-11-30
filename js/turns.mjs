/**
 * Arcane Arena — turn engine (background page)
 * Reacts to the turn pointer in scene metadata:
 *  - draws a gold ring under the active combatant (local item, per client)
 *  - slides the camera to the active combatant (preserving zoom)
 *  - shows "X's turn" toasts
 */
import OBR, { buildShape } from "./vendor/obr-sdk.mjs";
import { ID, DEFAULT_PREFS } from "./shared/constants.mjs";
import { sheetFromItem } from "./shared/model.mjs";
import { readTurn, tokenName } from "./initiative.mjs";
import { itemBounds, withTimeout } from "./geometry.mjs";

const RING_KEY = `${ID}/turn-ring`;
const RING_COLOR = "#ffd166";

const state = {
  role: "PLAYER",
  playerId: null,
  prefs: { ...DEFAULT_PREFS },
  lastActive: false,
  lastCurrentId: null,
  lastRound: 0,
  ringTokenId: null,
};

export function setTurnRole(role) {
  state.role = role;
}
export function setTurnPlayerId(id) {
  state.playerId = id;
}
export function setTurnPrefs(prefs) {
  state.prefs = { ...DEFAULT_PREFS, ...(prefs || {}) };
}

let ringCounter = 0;
function ringId() {
  ringCounter += 1;
  return `${ID}/turn-ring/${ringCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function tokenBounds(idOrItem) {
  try {
    const item =
      typeof idOrItem === "string"
        ? (await withTimeout(OBR.scene.items.getItems((i) => i.id === idOrItem), 2000))[0]
        : idOrItem;
    return item ? await itemBounds(item) : null;
  } catch {
    return null;
  }
}

/** Remove any ring items we own */
export async function clearRing() {
  state.ringTokenId = null;
  try {
    const rings = await OBR.scene.local.getItems((item) => Boolean(item.metadata?.[RING_KEY]));
    if (rings.length) await OBR.scene.local.deleteItems(rings.map((r) => r.id));
  } catch {
    /* noop */
  }
}

function ringSize(bounds) {
  return Math.max(bounds.width, bounds.height) * 1.12 + 12;
}

/** Draw the active-turn ring under a token */
async function drawRing(token) {
  await clearRing();
  const bounds = await tokenBounds(token);
  if (!bounds) return;
  const size = ringSize(bounds);
  const ring = buildShape()
    .id(ringId())
    .shapeType("CIRCLE")
    .width(size)
    .height(size)
    .position({ x: bounds.center.x, y: bounds.center.y })
    .fillColor(RING_COLOR)
    .fillOpacity(0.08)
    .strokeColor(RING_COLOR)
    .strokeOpacity(0.95)
    .strokeWidth(Math.max(4, Math.round(size * 0.035)))
    .strokeDash([Math.round(size * 0.12), Math.round(size * 0.06)])
    .attachedTo(token.id)
    .layer("ATTACHMENT")
    .disableHit(true)
    .disableAutoZIndex(true)
    .zIndex(1)
    .locked(true)
    .visible(token.visible)
    .metadata({ [RING_KEY]: true })
    .build();
  state.ringTokenId = token.id;
  await OBR.scene.local.addItems([ring]).catch(() => {});
}

/** Keep the ring sized to its token (called from items.onChange, debounced by caller) */
export async function refreshRing(items) {
  if (!state.ringTokenId) return;
  const token = items.find((i) => i.id === state.ringTokenId);
  if (!token) {
    await clearRing();
    return;
  }
  const bounds = await tokenBounds(token);
  if (!bounds) return;
  const size = ringSize(bounds);
  await OBR.scene.local
    .updateItems(
      (item) => Boolean(item.metadata?.[RING_KEY]),
      (drafts) => {
        for (const d of drafts) {
          d.width = size;
          d.height = size;
          d.visible = token.visible;
        }
      }
    )
    .catch(() => {});
}

/** Slide the camera so the token is centred, keeping the current zoom */
async function focusCamera(tokenId) {
  const bounds = await tokenBounds(tokenId);
  if (!bounds) return;
  try {
    const [scale, width, height] = await Promise.all([
      OBR.viewport.getScale(),
      OBR.viewport.getWidth(),
      OBR.viewport.getHeight(),
    ]);
    await OBR.viewport.animateTo({
      scale,
      position: {
        x: width / 2 - bounds.center.x * scale,
        y: height / 2 - bounds.center.y * scale,
      },
    });
  } catch {
    /* viewport not available */
  }
}

/** Public: focus a token on demand (panel "click to focus") */
export function focusToken(tokenId) {
  return focusCamera(tokenId);
}

/** React to a (possibly unchanged) turn pointer */
export async function applyTurn(meta) {
  const turn = readTurn(meta);
  if (!turn.active) {
    if (state.lastActive) {
      await clearRing();
      if (state.prefs.turnToasts) OBR.notification.show("Combat ended.", "INFO").catch(() => {});
    }
    state.lastActive = false;
    state.lastCurrentId = null;
    state.lastRound = 0;
    return;
  }
  const changed = !state.lastActive || turn.currentId !== state.lastCurrentId || turn.round !== state.lastRound;
  if (!changed) return;
  const wasActive = state.lastActive;
  state.lastActive = true;
  state.lastCurrentId = turn.currentId;
  state.lastRound = turn.round;

  const items = await OBR.scene.items.getItems((i) => i.id === turn.currentId).catch(() => []);
  const token = items[0];
  if (!token || (state.role !== "GM" && token.visible === false)) {
    // Hidden from this client (GM-only creature) or already gone
    await clearRing();
    if (state.prefs.turnToasts && wasActive && state.role !== "GM") {
      OBR.notification.show(`Round ${turn.round} — the GM is taking a turn.`, "DEFAULT").catch(() => {});
    }
    return;
  }

  const sheet = sheetFromItem(token);
  const name = tokenName(token, sheet);
  const mine = token.createdUserId && token.createdUserId === state.playerId;

  await drawRing(token);
  if (state.prefs.turnToasts) {
    const text = mine ? `Round ${turn.round} — it's your turn, ${name}!` : `Round ${turn.round} — ${name}'s turn.`;
    OBR.notification.show(text, mine ? "SUCCESS" : "DEFAULT").catch(() => {});
  }
  if (state.prefs.followTurns) {
    await focusCamera(token.id);
  }
}

/** Reset tracking state (scene change) */
export async function resetTurnState() {
  state.lastActive = false;
  state.lastCurrentId = null;
  state.lastRound = 0;
  await clearRing();
}

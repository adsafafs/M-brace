/**
 * Arcane Arena — turn events (background page)
 * Reacts to the turn pointer in scene metadata with one-off EVENTS:
 *  - slides the camera to the active combatant (preserving zoom)
 *  - shows "X's turn" toasts
 * The gold ring is display state and is drawn by the overlay reconciler
 * in bars.mjs, not here.
 */
import OBR from "./vendor/obr-sdk.mjs";
import { DEFAULT_PREFS } from "./shared/constants.mjs";
import { sheetFromItem } from "./shared/model.mjs";
import { readTurn, tokenName } from "./initiative.mjs";

const state = {
  role: "PLAYER",
  playerId: null,
  prefs: { ...DEFAULT_PREFS },
  lastActive: false,
  lastCurrentId: null,
  lastRound: 0,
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

/** Bounds via the host (used only for the one-off camera slide) */
async function tokenBounds(tokenId) {
  try {
    const b = await OBR.scene.items.getItemBounds([tokenId]);
    return b && Number.isFinite(b.width) ? b : null;
  } catch {
    return null;
  }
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
    if (state.prefs.turnToasts && wasActive && state.role !== "GM") {
      OBR.notification.show(`Round ${turn.round} — the GM is taking a turn.`, "DEFAULT").catch(() => {});
    }
    return;
  }

  const sheet = sheetFromItem(token);
  const name = tokenName(token, sheet);
  const mine = token.createdUserId && token.createdUserId === state.playerId;

  if (state.prefs.turnToasts) {
    const text = mine ? `Round ${turn.round} — it's your turn, ${name}!` : `Round ${turn.round} — ${name}'s turn.`;
    OBR.notification.show(text, mine ? "SUCCESS" : "DEFAULT").catch(() => {});
  }
  if (state.prefs.followTurns) {
    await focusCamera(token.id);
  }
}

/** Reset tracking state (scene change) */
export function resetTurnState() {
  state.lastActive = false;
  state.lastCurrentId = null;
  state.lastRound = 0;
}

/** Persistent background: register menus and apply requests with GM permission. */
import OBR from "./vendor/obr-sdk.mjs";
import { CHANNEL, ID } from "./shared/constants.mjs";
import { applyInitiativeRequest, repairTurn } from "./initiative.mjs";
import { registerContextMenus } from "./menus.mjs";
import { applySheetRequest } from "./store.mjs";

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

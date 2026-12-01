/** Initiative and turn order. Initiative lives on tokens; the pointer lives on the scene. */
import OBR, { isImage } from "./vendor/obr-sdk.mjs";
import { CHANNEL, INITIATIVE_KEY, TURN_KEY } from "./shared/constants.mjs";
import { sheetFromItem } from "./shared/model.mjs";
import { rollDie } from "./shared/dice.mjs";
import { advance, EMPTY_TURN, readTurn } from "./shared/turn-order.mjs";

export { advance, EMPTY_TURN, readTurn };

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

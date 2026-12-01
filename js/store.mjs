/** Sheet writes have one authority: the GM client. Players send small ops. */
import OBR, { isImage } from "./vendor/obr-sdk.mjs";
import { CHANNEL, ID, SHEET_KEY } from "./shared/constants.mjs";
import { applySheetOps, defaultSheet, sheetFromItem } from "./shared/model.mjs";

const APPLIED_KEY = `${ID}/applied`;
const LEGACY_OPS_KEY = `${SHEET_KEY}/ops`;
const REMEMBERED_REQUESTS = 32;

function newRequestId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function tokenName(item) {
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
              if (!sheet && operation.op === "replace") sheet = defaultSheet(tokenName(draft));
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

/**
 * Arcane Arena — metadata store helpers
 * Writes to token / scene metadata with read-back verification. When a
 * player lacks permission the write is forwarded to the GM's background page
 * over the broadcast channel, which applies it on their behalf.
 */
import OBR from "./vendor/obr-sdk.mjs";
import { CHANNEL, SHEET_KEY } from "./shared/constants.mjs";

function same(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Patch metadata keys on one or more items. `patch` maps key → value; a value
 * of `null` deletes the key. Returns "applied" | "fallback" | "none".
 */
export async function patchItemMetadata(ids, patch) {
  const idList = Array.isArray(ids) ? ids : [ids];
  if (!idList.length) return "none";
  let ok = true;
  try {
    await OBR.scene.items.updateItems(
      (item) => idList.includes(item.id),
      (drafts) => {
        for (const draft of drafts) {
          for (const [key, value] of Object.entries(patch)) {
            if (value === null || value === undefined) delete draft.metadata[key];
            else draft.metadata[key] = value;
          }
        }
      }
    );
  } catch {
    ok = false;
  }
  if (ok) {
    // Verify the write actually landed (players may lack update permission)
    try {
      const after = await OBR.scene.items.getItems((item) => idList.includes(item.id));
      for (const item of after) {
        for (const [key, value] of Object.entries(patch)) {
          const expected = value === null || value === undefined ? undefined : value;
          if (!same(item.metadata?.[key], expected)) ok = false;
        }
      }
    } catch {
      /* keep ok */
    }
  }
  if (ok) return "applied";
  let role = "PLAYER";
  try {
    role = await OBR.player.getRole();
  } catch {
    /* assume player */
  }
  if (role === "GM") return "none";
  await OBR.broadcast.sendMessage(CHANNEL, { type: "gm-update-item", ids: idList, patch }).catch(() => {});
  return "fallback";
}

/** Replace the whole sheet on a token */
export function writeSheet(tokenId, sheet) {
  return patchItemMetadata(tokenId, { [SHEET_KEY]: sheet });
}

/** Remove the sheet from a token */
export function removeSheet(tokenId) {
  return patchItemMetadata(tokenId, { [SHEET_KEY]: null });
}

/**
 * Write one key of scene metadata with verification + GM fallback.
 * Returns "applied" | "fallback" | "none".
 */
export async function writeSceneMetadata(key, value) {
  let ok = true;
  try {
    await OBR.scene.setMetadata({ [key]: value });
  } catch {
    ok = false;
  }
  if (ok) {
    try {
      const meta = await OBR.scene.getMetadata();
      if (!same(meta?.[key], value)) ok = false;
    } catch {
      /* keep ok */
    }
  }
  if (ok) return "applied";
  let role = "PLAYER";
  try {
    role = await OBR.player.getRole();
  } catch {
    /* assume player */
  }
  if (role === "GM") return "none";
  await OBR.broadcast.sendMessage(CHANNEL, { type: "gm-scene-metadata", key, value }).catch(() => {});
  return "fallback";
}

/** Fetch a single scene item by id (or null) */
export async function getItem(id) {
  try {
    const items = await OBR.scene.items.getItems((item) => item.id === id);
    return items[0] || null;
  } catch {
    return null;
  }
}

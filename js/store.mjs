/**
 * Arcane Arena — metadata store helpers
 * Writes to token / scene metadata with read-back verification. When a
 * player lacks permission the write is forwarded to the GM's background page
 * over the broadcast channel, which applies it on their behalf.
 */
import OBR from "./vendor/obr-sdk.mjs";
import { CHANNEL, SHEET_KEY } from "./shared/constants.mjs";
import { applySheetOps, normalizeSheet } from "./shared/model.mjs";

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

/* ---------------------------------------------------------- sheet ops */

/** Item-metadata key holding the ids of the last few ops applied (idempotency) */
export const OPS_KEY = `${SHEET_KEY}/ops`;
const OPS_REMEMBERED = 48;

function opId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const snap = (sheet) => ({ hp: sheet.hp, maxHp: sheet.maxHp, tempHp: sheet.tempHp });

/**
 * THE write path for sheets. Applies `ops` (see model.applySheetOps) to the
 * live sheet inside a read-modify-write on the scene item.
 *
 *  - Every op carries an id; the item remembers the last few, so applying
 *    the same op list twice is a no-op. That makes the player → GM
 *    permission fallback safe: if the player's write did land after all,
 *    the GM's copy is skipped.
 *  - `create`: a sheet to install first if the token has none.
 *
 * Returns { status: "applied" | "fallback" | "none", before, after, downed }.
 */
export async function mutateSheet(tokenId, ops, { create = null } = {}) {
  const stamped = (ops || []).map((o) => (o.id ? o : { ...o, id: opId() }));
  let found = false;
  let before = null;
  let after = null;
  let downed = false;

  const applyTo = (draft) => {
    const raw = draft.metadata?.[SHEET_KEY];
    let sheet = null;
    if (raw && typeof raw === "object") {
      try {
        sheet = normalizeSheet(raw);
      } catch {
        sheet = null;
      }
    }
    if (!sheet && create) sheet = normalizeSheet(create);
    if (!sheet) return;
    found = true;
    before = snap(sheet);
    const done = Array.isArray(draft.metadata[OPS_KEY]) ? draft.metadata[OPS_KEY] : [];
    const fresh = stamped.filter((o) => !done.includes(o.id));
    if (!fresh.length && raw) {
      after = before; // nothing new to apply (already applied, or no-op) — leave the item untouched
      return;
    }
    const result = applySheetOps(sheet, fresh);
    draft.metadata[SHEET_KEY] = result.sheet;
    if (fresh.length) draft.metadata[OPS_KEY] = [...done, ...fresh.map((o) => o.id)].slice(-OPS_REMEMBERED);
    after = snap(result.sheet);
    downed = result.downed;
  };

  let ok = true;
  try {
    await OBR.scene.items.updateItems((item) => item.id === tokenId, (drafts) => drafts.forEach(applyTo));
  } catch {
    ok = false;
  }
  if (!found) return { status: "none", before, after, downed: false };

  let role = "PLAYER";
  try {
    role = await OBR.player.getRole();
  } catch {
    /* assume player */
  }
  // The GM can always write; a failed read-back would only be a false alarm.
  if (role === "GM") return { status: ok ? "applied" : "none", before, after, downed };

  // Players: confirm the op ids are on the item; otherwise hand the ops to the GM.
  let landed = false;
  try {
    const [item] = await OBR.scene.items.getItems((i) => i.id === tokenId);
    const done = item?.metadata?.[OPS_KEY];
    landed = Array.isArray(done) && stamped.every((o) => done.includes(o.id)) && (stamped.length > 0 || Boolean(item?.metadata?.[SHEET_KEY]));
  } catch {
    landed = false;
  }
  if (landed) return { status: "applied", before, after, downed };
  await OBR.broadcast
    .sendMessage(CHANNEL, { type: "gm-mutate", targetId: tokenId, ops: stamped, create }, { destination: "REMOTE" })
    .catch(() => {});
  return { status: "fallback", before, after: null, downed: false };
}

/** Replace the whole sheet on a token (import / template) */
export function writeSheet(tokenId, sheet) {
  return mutateSheet(tokenId, [{ op: "replace", sheet }], { create: sheet }).then((r) => r.status);
}

/** Remove the sheet from a token */
export function removeSheet(tokenId) {
  return patchItemMetadata(tokenId, { [SHEET_KEY]: null, [OPS_KEY]: null });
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

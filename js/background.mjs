/**
 * Arcane Arena — persistent background engine
 * Loaded by Owlbear Rodeo via `background_url`. Handles:
 *  - token context menus (statblock editor, initiative)
 *  - turn engine: active-turn ring, camera follow, turn toasts
 *  - combat event broadcasts → toasts
 *  - HP bar maintenance
 *  - GM-fallback writes (when a player lacks edit permission)
 */
import OBR from "./vendor/obr-sdk.mjs";
import { CHANNEL, SHEET_KEY, PREFS_KEY, DEFAULT_PREFS } from "./shared/constants.mjs";
import { applyDamage, applyHealing, applyTempHp, normalizeSheet } from "./shared/model.mjs";
import { queueBarSync, fullBarSync, setBarRole } from "./bars.mjs";
import { registerContextMenus } from "./menus.mjs";
import { applyTurnOp, repairTurn } from "./initiative.mjs";
import { applyTurn, refreshRing, resetTurnState, setTurnPlayerId, setTurnPrefs, setTurnRole } from "./turns.mjs";

let myRole = "PLAYER";

/** Apply a damage/heal mutation to a token's sheet metadata (scene items) */
async function applySheetMutation(targetId, mutation) {
  let applied = false;
  try {
    await OBR.scene.items.updateItems(
      (item) => item.id === targetId,
      (drafts) => {
        for (const draft of drafts) {
          const raw = draft.metadata?.[SHEET_KEY];
          if (!raw || typeof raw !== "object") continue;
          try {
            const sheet = normalizeSheet(raw);
            if (mutation.damage) applyDamage(sheet, mutation.damage);
            if (mutation.healing) applyHealing(sheet, mutation.healing);
            if (mutation.tempHp) applyTempHp(sheet, mutation.tempHp);
            draft.metadata[SHEET_KEY] = sheet;
            applied = true;
          } catch {
            /* malformed sheet, skip */
          }
        }
      }
    );
  } catch {
    applied = false;
  }
  return applied;
}

/** GM fallback: apply a metadata patch to items on behalf of a player */
async function applyItemPatch(ids, patch) {
  if (!Array.isArray(ids) || !patch || typeof patch !== "object") return;
  // Sheets are re-normalized so a malformed payload can't poison a token
  const safe = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === SHEET_KEY && value) {
      try {
        safe[key] = normalizeSheet(value);
      } catch {
        continue;
      }
    } else {
      safe[key] = value;
    }
  }
  await OBR.scene.items
    .updateItems(
      (item) => ids.includes(item.id),
      (drafts) => {
        for (const draft of drafts) {
          for (const [key, value] of Object.entries(safe)) {
            if (value === null || value === undefined) delete draft.metadata[key];
            else draft.metadata[key] = value;
          }
        }
      }
    )
    .catch(() => {});
}

/** Handle one broadcast message */
async function handleMessage(data) {
  if (!data || typeof data !== "object") return;
  switch (data.type) {
    case "combat-event": {
      // Toast banners for big moments
      const e = data.event;
      if (!e || typeof e !== "object") return;
      const label = `${e.attackerName || "Someone"} → ${e.targetName || "target"}`;
      if (e.outcome === "crit") {
        OBR.notification.show(`CRITICAL HIT! ${label} — ${e.amount} damage!`, "INFO").catch(() => {});
      } else if (e.outcome === "fumble") {
        OBR.notification.show(`FUMBLE! ${e.attackerName || "Someone"} rolls a natural 1...`, "WARNING").catch(() => {});
      } else if (e.downed) {
        OBR.notification.show(`${e.targetName || "Target"} is DOWNED!`, "ERROR").catch(() => {});
      }
      break;
    }
    case "gm-apply": {
      // Only the GM applies (used when the attacking player lacks permission)
      if (myRole !== "GM") return;
      await applySheetMutation(data.targetId, {
        damage: data.damage,
        healing: data.healing,
        tempHp: data.tempHp,
      });
      break;
    }
    case "gm-update-item": {
      if (myRole !== "GM") return;
      await applyItemPatch(data.ids, data.patch);
      break;
    }
    case "gm-scene-metadata": {
      if (myRole !== "GM" || typeof data.key !== "string") return;
      await OBR.scene.setMetadata({ [data.key]: data.value }).catch(() => {});
      break;
    }
    case "turn-op": {
      if (myRole !== "GM") return;
      await applyTurnOp(data.op);
      break;
    }
    case "resync-bars": {
      await fullBarSync();
      break;
    }
    default:
      break;
  }
}

/** Read personal preferences from player metadata */
function readPrefs(meta) {
  const stored = meta?.[PREFS_KEY];
  return stored && typeof stored === "object" ? { ...DEFAULT_PREFS, ...stored } : { ...DEFAULT_PREFS };
}

OBR.onReady(async () => {
  try {
    myRole = await OBR.player.getRole();
  } catch {
    myRole = "PLAYER";
  }
  setBarRole(myRole);
  setTurnRole(myRole);
  try {
    setTurnPlayerId(await OBR.player.getId());
  } catch {
    /* unknown id */
  }
  try {
    setTurnPrefs(readPrefs(await OBR.player.getMetadata()));
  } catch {
    /* defaults */
  }

  await registerContextMenus().catch(() => {});

  // Broadcasts
  OBR.broadcast.onMessage(CHANNEL, (event) => {
    handleMessage(event.data).catch(() => {});
  });

  // Player changes: role (bar visibility) + personal prefs
  OBR.player.onChange((player) => {
    if (player.role !== myRole) {
      myRole = player.role;
      setBarRole(myRole);
      setTurnRole(myRole);
    }
    setTurnPrefs(readPrefs(player.metadata));
  });

  // Turn pointer lives in scene metadata
  OBR.scene.onMetadataChange((meta) => {
    applyTurn(meta).catch(() => {});
  });

  // Scene lifecycle
  OBR.scene.onReadyChange(async (ready) => {
    await resetTurnState();
    if (ready) {
      await fullBarSync().catch(() => {});
      const meta = await OBR.scene.getMetadata().catch(() => ({}));
      await applyTurn(meta).catch(() => {});
    }
  });

  // Keep bars + ring in sync with token/sheet changes (bars debounce inside)
  let ringTimer = null;
  OBR.scene.items.onChange((items) => {
    queueBarSync(items);
    clearTimeout(ringTimer);
    ringTimer = setTimeout(() => {
      refreshRing(items).catch(() => {});
      if (myRole === "GM") repairTurn(items).catch(() => {});
    }, 200);
  });

  // Initial pass once the scene is ready
  const ready = await OBR.scene.isReady().catch(() => false);
  if (ready) {
    await fullBarSync().catch(() => {});
    const meta = await OBR.scene.getMetadata().catch(() => ({}));
    await applyTurn(meta).catch(() => {});
  }
});

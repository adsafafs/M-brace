/**
 * Arcane Arena — persistent background engine
 * Loaded by Owlbear Rodeo via `background_url`. Handles:
 *  - combat event broadcasts → FX, sounds, toasts
 *  - HP bar maintenance
 *  - GM-fallback damage application (when a player lacks edit permission)
 */
import OBR from "./vendor/obr-sdk.mjs";
import { CHANNEL, PLAYER_SETTINGS_KEY, DEFAULT_PLAYER_SETTINGS, SHEET_KEY } from "./shared/constants.mjs";
import { applyDamage, applyHealing, applyTempHp, normalizeSheet } from "./shared/model.mjs";
import { renderCombatEvent, clearAllFx } from "./fx.mjs";
import { configureAudio, playFx, playCombatSounds } from "./audio.mjs";
import { queueBarSync, fullBarSync, setBarRole } from "./bars.mjs";

let myRole = "PLAYER";
let mySettings = { ...DEFAULT_PLAYER_SETTINGS };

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
            if (mutation.damage) {
              applyDamage(sheet, mutation.damage);
            }
            if (mutation.healing) {
              applyHealing(sheet, mutation.healing);
            }
            if (mutation.tempHp) {
              applyTempHp(sheet, mutation.tempHp);
            }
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

/** Handle one broadcast message */
async function handleMessage(data) {
  if (!data || typeof data !== "object") return;
  switch (data.type) {
    case "combat-event": {
      // Every client renders FX + sounds locally
      try {
        await renderCombatEvent(data.event);
      } catch {
        /* never let FX errors cascade */
      }
      playCombatSounds({
        outcome: data.event.outcome,
        fx: data.event.fx,
        ranged: data.event.ranged,
        downed: data.event.downed,
      });
      // Toast banners for big moments
      const e = data.event;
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
    case "test-sound": {
      playFx("heal");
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

/** Read personal settings from player metadata */
async function loadPlayerSettings() {
  try {
    const meta = await OBR.player.getMetadata();
    const stored = meta?.[PLAYER_SETTINGS_KEY];
    if (stored && typeof stored === "object") {
      mySettings = { ...DEFAULT_PLAYER_SETTINGS, ...stored };
    }
  } catch {
    /* defaults */
  }
  configureAudio(mySettings);
}

OBR.onReady(async () => {
  try {
    myRole = await OBR.player.getRole();
  } catch {
    myRole = "PLAYER";
  }
  setBarRole(myRole);
  await loadPlayerSettings();

  // Broadcasts
  OBR.broadcast.onMessage(CHANNEL, (event) => {
    handleMessage(event.data).catch(() => {});
  });

  // Player changes: role (bar visibility) + personal settings
  OBR.player.onChange((player) => {
    if (player.role !== myRole) {
      myRole = player.role;
      setBarRole(myRole);
    }
    const stored = player.metadata?.[PLAYER_SETTINGS_KEY];
    if (stored && typeof stored === "object") {
      mySettings = { ...DEFAULT_PLAYER_SETTINGS, ...stored };
      configureAudio(mySettings);
    }
  });

  // Scene lifecycle
  OBR.scene.onReadyChange(async (ready) => {
    if (ready) {
      await clearAllFx().catch(() => {});
      await fullBarSync().catch(() => {});
    }
  });

  // Keep bars in sync with token/sheet changes (debounced inside)
  OBR.scene.items.onChange((items) => {
    queueBarSync(items);
  });

  // Initial pass once the scene is ready
  const ready = await OBR.scene.isReady().catch(() => false);
  if (ready) {
    await fullBarSync().catch(() => {});
  }
});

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
import { refreshSceneDpi } from "./geometry.mjs";

let myRole = "PLAYER";
let myPrefs = { ...DEFAULT_PREFS };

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
      // The table-facing story of combat: every hit, miss, crit, save and
      // heal is a notification for everyone. The panel log keeps the math.
      const e = data.event;
      if (!e || typeof e !== "object") return;
      if (myPrefs.combatToasts === false) return;
      showCombatToast(e);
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

/** One short, loud line per combat event */
function showCombatToast(e) {
  const a = e.attackerName || "Someone";
  const t = e.targetName || "the target";
  const atk = e.attackName ? ` (${e.attackName})` : "";
  const dmg = e.amount ? ` — ${e.amount} damage` : "";
  const toast = (text, variant) => OBR.notification.show(text, variant).catch(() => {});
  switch (e.outcome) {
    case "crit":
      toast(`💥 CRITICAL! ${a} crits ${t}${atk}${dmg}!`, "SUCCESS");
      break;
    case "hit":
      toast(`⚔️ ${a} hits ${t}${atk}${dmg}`, "INFO");
      break;
    case "miss":
      toast(`${a} misses ${t}${atk}`, "DEFAULT");
      break;
    case "fumble":
      toast(`💀 ${a} fumbles${atk} — natural 1!`, "WARNING");
      break;
    case "heal":
      toast(`✚ ${a} heals ${t} for ${e.amount || 0}`, "SUCCESS");
      break;
    case "save-pass":
      toast(`🛡️ ${t} saves against ${a}${atk}${e.amount ? ` — ${e.amount} damage` : ""}`, "DEFAULT");
      break;
    case "save-fail":
      toast(`🔥 ${t} fails the save vs ${a}${atk}${dmg}`, "INFO");
      break;
    default:
      break;
  }
  if (e.downed) toast(`☠️ ${t} is DOWN!`, "ERROR");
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
    myPrefs = readPrefs(await OBR.player.getMetadata());
    setTurnPrefs(myPrefs);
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
    myPrefs = readPrefs(player.metadata);
    setTurnPrefs(myPrefs);
  });

  // Turn pointer lives in scene metadata
  OBR.scene.onMetadataChange((meta) => {
    applyTurn(meta).catch(() => {});
  });

  // Grid DPI drives token geometry (bars, ring)
  OBR.scene.grid.onChange(() => {
    refreshSceneDpi().then(() => fullBarSync()).catch(() => {});
  });

  // Scene lifecycle
  OBR.scene.onReadyChange(async (ready) => {
    await resetTurnState();
    if (ready) {
      await refreshSceneDpi();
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
    await refreshSceneDpi();
    await fullBarSync().catch(() => {});
    const meta = await OBR.scene.getMetadata().catch(() => ({}));
    await applyTurn(meta).catch(() => {});
  }
});

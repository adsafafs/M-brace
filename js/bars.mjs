/**
 * Arcane Arena — HP bars
 * Draws a health bar + HP text under every token that has a character sheet.
 * Bars are LOCAL items (per client) so each player only sees what they should.
 */
import OBR, { buildShape, buildText, isImage } from "./vendor/obr-sdk.mjs";
import { SHEET_KEY, ID } from "./shared/constants.mjs";
import { sheetFromItem } from "./shared/model.mjs";

const BAR_KEY = "rodeo.arcanearena.combat/bar";
const BAR_BG_KEY = "rodeo.arcanearena.combat/bar-bg";
const BAR_TEXT_KEY = "rodeo.arcanearena.combat/bar-text";

/** Unique per-client ids for local bar items */
let barCounter = 0;
function barId(prefix) {
  barCounter += 1;
  return `${ID}/bar/${prefix}-${barCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const role = { current: "PLAYER" };
export function setBarRole(next) {
  if (role.current !== next) {
    role.current = next;
    fullBarSync().catch(() => {});
  }
}

/** HP percentage color */
function hpColor(pct) {
  if (pct <= 0) return "#b71c1c";
  if (pct < 0.25) return "#f4511e";
  if (pct < 0.5) return "#ffb300";
  return "#4caf50";
}

/** Compute bar geometry for a token from its world bounds */
function barGeometry(bounds) {
  const width = Math.max(60, Math.round(bounds.width * 0.9));
  const height = 14;
  return {
    width,
    height,
    x: bounds.center.x,
    y: bounds.max.y + height / 2 + 10,
    fontSize: Math.max(13, Math.round(Math.min(22, bounds.width * 0.12))),
  };
}

/** Create the three bar items for a token */
function buildBarItems(token, sheet, bounds) {
  const g = barGeometry(bounds);
  const pct = Math.max(0, Math.min(1, sheet.hp / sheet.maxHp));
  const fillWidth = Math.max(0.01, g.width * pct);

  const bg = buildShape()
    .id(barId("bg"))
    .shapeType("RECTANGLE")
    .width(g.width)
    .height(g.height)
    .position({ x: g.x, y: g.y })
    .fillColor("#000000")
    .fillOpacity(0.65)
    .strokeColor("#000000")
    .strokeOpacity(0.8)
    .strokeWidth(1)
    .attachedTo(token.id)
    .layer("ATTACHMENT")
    .disableHit(true)
    .disableAutoZIndex(true)
    .zIndex(500)
    .visible(token.visible)
    .metadata({ [BAR_BG_KEY]: true })
    .build();

  const fill = buildShape()
    .id(barId("fill"))
    .shapeType("RECTANGLE")
    .width(fillWidth)
    .height(g.height - 4)
    .position({ x: g.x - g.width / 2 + fillWidth / 2, y: g.y })
    .fillColor(hpColor(pct))
    .fillOpacity(1)
    .strokeOpacity(0)
    .strokeWidth(0)
    .attachedTo(token.id)
    .layer("ATTACHMENT")
    .disableHit(true)
    .disableAutoZIndex(true)
    .zIndex(501)
    .visible(token.visible)
    .metadata({ [BAR_KEY]: true })
    .build();

  const label = buildText()
    .id(barId("label"))
    .textType("PLAIN")
    .plainText(sheet.hp <= 0 ? `${sheet.name} — DOWN` : `${sheet.hp}/${sheet.maxHp}`)
    .width(220)
    .height("AUTO")
    .fontSize(g.fontSize)
    .fontWeight(700)
    .fontFamily("Arial, Helvetica, sans-serif")
    .textAlign("CENTER")
    .textAlignVertical("TOP")
    .fillColor("#ffffff")
    .fillOpacity(1)
    .strokeColor("#000000")
    .strokeOpacity(0.75)
    .strokeWidth(1)
    .position({ x: g.x, y: g.y + g.height / 2 + 4 })
    .attachedTo(token.id)
    .layer("ATTACHMENT")
    .disableHit(true)
    .disableAutoZIndex(true)
    .zIndex(502)
    .visible(token.visible)
    .metadata({ [BAR_TEXT_KEY]: true })
    .build();

  return [bg, fill, label];
}

/** Serialize all sync operations so concurrent syncs can't duplicate bars */
let syncChain = Promise.resolve();
function serialized(task) {
  const run = syncChain.then(task);
  syncChain = run.then(
    () => {},
    () => {}
  );
  return run;
}

let syncScheduled = false;
let pendingItems = [];

/** Debounced sync entry point — call from scene.items.onChange */
export function queueBarSync(items) {
  pendingItems = items;
  if (syncScheduled) return;
  syncScheduled = true;
  setTimeout(() => {
    syncScheduled = false;
    const snapshot = pendingItems;
    pendingItems = [];
    serialized(() => barSync(snapshot)).catch(() => {});
  }, 160);
}

/** Should this client see the bar for a sheet? */
function canSeeBar(sheet) {
  if (sheet.showHpBar === false) return false;
  if (role.current === "GM") return true;
  return sheet.playersSeeHpBar !== false;
}

/** Sync bars for all sheet tokens found in the current scene */
async function barSync(items = null) {
  if (!(await OBR.scene.isReady())) return;
  let sheetTokens = [];
  if (items) {
    sheetTokens = items.filter((item) => isImage(item) && item.metadata?.[SHEET_KEY] && !item.attachedTo);
  } else {
    sheetTokens = (await OBR.scene.items.getItems((item) => isImage(item) && Boolean(item.metadata?.[SHEET_KEY]) && !item.attachedTo)).filter((t) => !t.attachedTo);
  }

  // Existing bar items (local)
  const localBars = await OBR.scene.local.getItems(
    (item) => Boolean(item.metadata?.[BAR_KEY] || item.metadata?.[BAR_BG_KEY] || item.metadata?.[BAR_TEXT_KEY])
  );

  const validParentIds = new Set(sheetTokens.filter((t) => canSeeBar(sheetFromItem(t))).map((t) => t.id));
  const keep = new Set();

  // Update or recreate bars for every visible sheet token
  const toAdd = [];
  for (const token of sheetTokens) {
    const sheet = sheetFromItem(token);
    if (!canSeeBar(sheet)) continue;
    keep.add(token.id);

    const bars = localBars.filter((b) => b.attachedTo === token.id);
    const hasAll = bars.length >= 3;
    const bounds = await OBR.scene.items.getItemBounds([token.id]).then((b) => b[0]).catch(() => null);
    if (!bounds) continue;

    if (!hasAll) {
      // Remove any partial bars then add fresh ones
      if (bars.length) {
        await OBR.scene.local.deleteItems(bars.map((b) => b.id)).catch(() => {});
      }
      toAdd.push(...buildBarItems(token, sheet, bounds));
    } else {
      // Update in place
      const g = barGeometry(bounds);
      const pct = Math.max(0, Math.min(1, sheet.hp / sheet.maxHp));
      const fillWidth = Math.max(0.01, g.width * pct);
      const ids = bars.map((b) => b.id);
      await OBR.scene.local
        .updateItems(
          (item) => ids.includes(item.id),
          (drafts) => {
            for (const d of drafts) {
              d.visible = token.visible;
              if (d.metadata[BAR_BG_KEY]) {
                d.width = g.width;
                d.height = g.height;
                d.position = { x: g.x, y: g.y };
              } else if (d.metadata[BAR_KEY]) {
                d.width = fillWidth;
                d.height = g.height - 4;
                d.position = { x: g.x - g.width / 2 + fillWidth / 2, y: g.y };
                d.style.fillColor = hpColor(pct);
              } else if (d.metadata[BAR_TEXT_KEY]) {
                d.text.plainText = sheet.hp <= 0 ? `${sheet.name} — DOWN` : `${sheet.hp}/${sheet.maxHp}`;
                d.position = { x: g.x, y: g.y + g.height / 2 + 4 };
                d.text.style.fontSize = g.fontSize;
                d.visible = token.visible && pct <= 0.99; // hide full-hp text to reduce clutter
              }
            }
          },
          true
        )
        .catch(() => {});
    }
  }

  // Delete bars whose token lost its sheet (or should be hidden for this client)
  const stale = localBars.filter((b) => !validParentIds.has(b.attachedTo)).map((b) => b.id);
  const additions = toAdd;

  const ops = [];
  if (stale.length) ops.push(OBR.scene.local.deleteItems(stale).catch(() => {}));
  if (additions.length) ops.push(OBR.scene.local.addItems(additions).catch(() => {}));
  await Promise.allSettled(ops);
}

/** Full resync (role change, scene load, panel request) */
export function fullBarSync() {
  return serialized(doFullBarSync);
}

async function doFullBarSync() {
  if (!(await OBR.scene.isReady())) return;
  try {
    const localBars = await OBR.scene.local.getItems(
      (item) => Boolean(item.metadata?.[BAR_KEY] || item.metadata?.[BAR_BG_KEY] || item.metadata?.[BAR_TEXT_KEY])
    );
    if (localBars.length) {
      await OBR.scene.local.deleteItems(localBars.map((b) => b.id));
    }
  } catch {
    /* noop */
  }
  await barSync(null);
}

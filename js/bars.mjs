/**
 * Arcane Arena — HP bars
 * Draws a health bar (with temp-HP segment), HP text and an AC badge under
 * every token that has a character sheet. Bars are LOCAL items (per client)
 * so each player only sees what they're allowed to.
 */
import OBR, { buildShape, buildText, isImage } from "./vendor/obr-sdk.mjs";
import { SHEET_KEY, ID } from "./shared/constants.mjs";
import { sheetFromItem } from "./shared/model.mjs";

/** Single metadata key; the value names the part ("bg" | "fill" | "temp" | "text" | "ac" | "actext") */
const BAR_KEY = `${ID}/bar`;
const PARTS = ["bg", "fill", "temp", "text", "ac", "actext"];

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

const TEMP_COLOR = "#4fc3f7";

/**
 * Compute bar geometry for a token from its world bounds.
 * The bar hugs the bottom edge of the token; the HP number sits inside the
 * bar; the AC badge sits just left of the bar, vertically centred on it.
 */
function barGeometry(bounds) {
  const width = Math.max(64, Math.round(bounds.width * 0.86));
  const height = Math.max(12, Math.min(22, Math.round(bounds.width * 0.11)));
  const badge = Math.round(height * 1.55);
  return {
    width,
    height,
    badge,
    x: bounds.center.x + badge * 0.25, // nudge right so bar + badge stay centred under the token
    y: bounds.max.y + height / 2 + 3,
    fontSize: Math.max(10, Math.round(height * 0.78)),
    badgeFont: Math.max(10, Math.round(badge * 0.6)),
  };
}

/**
 * Everything that depends on the sheet + geometry, shared by build and update.
 * Rectangles and text are positioned by their TOP-LEFT corner, circles by
 * their CENTRE (Owlbear Rodeo / Konva semantics).
 */
function layout(sheet, g) {
  const pct = Math.max(0, Math.min(1, sheet.hp / Math.max(1, sheet.maxHp)));
  const inner = g.width - 4;
  const fillWidth = Math.max(0.01, inner * pct);
  const tempPct = Math.max(0, Math.min(1 - pct, (sheet.tempHp || 0) / Math.max(1, sheet.maxHp)));
  const tempWidth = Math.max(0.01, inner * tempPct);
  const barLeft = g.x - g.width / 2;
  const barTop = g.y - g.height / 2;
  const innerTop = barTop + 2;
  const badgeCx = barLeft - g.badge / 2 - 3;
  return {
    pct,
    fillWidth,
    tempWidth,
    tempVisible: tempPct > 0.001,
    bgPos: { x: barLeft, y: barTop },
    fillPos: { x: barLeft + 2, y: innerTop },
    tempPos: { x: barLeft + 2 + fillWidth, y: innerTop },
    textPos: { x: barLeft, y: barTop },
    label: sheet.hp <= 0 ? "DOWN" : `${sheet.hp}/${sheet.maxHp}${sheet.tempHp ? ` +${sheet.tempHp}` : ""}`,
    badgePos: { x: badgeCx, y: g.y },
    badgeTextPos: { x: badgeCx - g.badge, y: g.y - g.badge / 2 },
  };
}

function common(builder, token, part, z) {
  return builder
    .attachedTo(token.id)
    .layer("ATTACHMENT")
    .disableHit(true)
    .disableAutoZIndex(true)
    .zIndex(z)
    .locked(true)
    .visible(token.visible)
    .metadata({ [BAR_KEY]: part });
}

/** Create all bar items for a token */
function buildBarItems(token, sheet, bounds) {
  const g = barGeometry(bounds);
  const l = layout(sheet, g);

  const bg = common(
    buildShape()
      .id(barId("bg"))
      .shapeType("RECTANGLE")
      .width(g.width)
      .height(g.height)
      .position(l.bgPos)
      .fillColor("#000000")
      .fillOpacity(0.7)
      .strokeColor("#000000")
      .strokeOpacity(0.9)
      .strokeWidth(1),
    token,
    "bg",
    500
  ).build();

  const fill = common(
    buildShape()
      .id(barId("fill"))
      .shapeType("RECTANGLE")
      .width(l.fillWidth)
      .height(g.height - 4)
      .position(l.fillPos)
      .fillColor(hpColor(l.pct))
      .fillOpacity(1)
      .strokeOpacity(0)
      .strokeWidth(0),
    token,
    "fill",
    501
  ).build();

  const temp = common(
    buildShape()
      .id(barId("temp"))
      .shapeType("RECTANGLE")
      .width(l.tempWidth)
      .height(g.height - 4)
      .position(l.tempPos)
      .fillColor(TEMP_COLOR)
      .fillOpacity(0.95)
      .strokeOpacity(0)
      .strokeWidth(0),
    token,
    "temp",
    502
  )
    .visible(token.visible && l.tempVisible)
    .build();

  const text = common(
    buildText()
      .id(barId("text"))
      .textType("PLAIN")
      .plainText(l.label)
      .width(g.width)
      .height(g.height)
      .fontSize(g.fontSize)
      .fontWeight(800)
      .fontFamily("Arial, Helvetica, sans-serif")
      .textAlign("CENTER")
      .textAlignVertical("MIDDLE")
      .fillColor("#ffffff")
      .fillOpacity(1)
      .strokeColor("#000000")
      .strokeOpacity(0.85)
      .strokeWidth(1)
      .position(l.textPos),
    token,
    "text",
    503
  ).build();

  const ac = common(
    buildShape()
      .id(barId("ac"))
      .shapeType("CIRCLE")
      .width(g.badge)
      .height(g.badge)
      .position(l.badgePos)
      .fillColor("#1e2a44")
      .fillOpacity(0.95)
      .strokeColor("#90caf9")
      .strokeOpacity(1)
      .strokeWidth(2),
    token,
    "ac",
    504
  ).build();

  const actext = common(
    buildText()
      .id(barId("actext"))
      .textType("PLAIN")
      .plainText(String(sheet.ac))
      .width(g.badge * 2)
      .height(g.badge)
      .fontSize(g.badgeFont)
      .fontWeight(800)
      .fontFamily("Arial, Helvetica, sans-serif")
      .textAlign("CENTER")
      .textAlignVertical("MIDDLE")
      .fillColor("#ffffff")
      .fillOpacity(1)
      .strokeOpacity(0)
      .strokeWidth(0)
      .position(l.badgeTextPos),
    token,
    "actext",
    505
  ).build();

  return [bg, fill, temp, text, ac, actext];
}

/** Update an existing set of bar parts in place */
function updateDrafts(drafts, token, sheet, g) {
  const l = layout(sheet, g);
  for (const d of drafts) {
    d.visible = token.visible;
    switch (d.metadata[BAR_KEY]) {
      case "bg":
        d.width = g.width;
        d.height = g.height;
        d.position = l.bgPos;
        break;
      case "fill":
        d.width = l.fillWidth;
        d.height = g.height - 4;
        d.position = l.fillPos;
        d.style.fillColor = hpColor(l.pct);
        break;
      case "temp":
        d.width = l.tempWidth;
        d.height = g.height - 4;
        d.position = l.tempPos;
        d.visible = token.visible && l.tempVisible;
        break;
      case "text":
        d.text.plainText = l.label;
        d.text.style.fontSize = g.fontSize;
        d.width = g.width;
        d.height = g.height;
        d.position = l.textPos;
        break;
      case "ac":
        d.width = g.badge;
        d.height = g.badge;
        d.position = l.badgePos;
        break;
      case "actext":
        d.text.plainText = String(sheet.ac);
        d.text.style.fontSize = g.badgeFont;
        d.width = g.badge * 2;
        d.height = g.badge;
        d.position = l.badgeTextPos;
        break;
      default:
        break;
    }
  }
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
  if (!sheet) return false;
  if (sheet.showHpBar === false) return false;
  if (role.current === "GM") return true;
  return sheet.playersSeeHpBar !== false;
}

/** Bounds for one token (the SDK returns a single BoundingBox for the id list) */
async function tokenBounds(id) {
  try {
    const bounds = await OBR.scene.items.getItemBounds([id]);
    return bounds && Number.isFinite(bounds.width) ? bounds : null;
  } catch {
    return null;
  }
}

function isSheetToken(item) {
  return isImage(item) && Boolean(item.metadata?.[SHEET_KEY]) && !item.attachedTo;
}

/** Sync bars for all sheet tokens found in the current scene */
async function barSync(items = null) {
  if (!(await OBR.scene.isReady())) return;
  const sheetTokens = items ? items.filter(isSheetToken) : await OBR.scene.items.getItems(isSheetToken);

  // Existing bar items (local)
  const localBars = await OBR.scene.local.getItems((item) => PARTS.includes(item.metadata?.[BAR_KEY]));

  const keep = new Set();
  const toAdd = [];
  const toDelete = [];

  for (const token of sheetTokens) {
    const sheet = sheetFromItem(token);
    if (!canSeeBar(sheet)) continue;
    const bounds = await tokenBounds(token.id);
    if (!bounds) continue;
    keep.add(token.id);

    const bars = localBars.filter((b) => b.attachedTo === token.id);
    if (bars.length !== PARTS.length) {
      // Remove any partial/legacy set, then add a fresh one
      toDelete.push(...bars.map((b) => b.id));
      toAdd.push(...buildBarItems(token, sheet, bounds));
      continue;
    }
    const g = barGeometry(bounds);
    const ids = bars.map((b) => b.id);
    await OBR.scene.local
      .updateItems(
        (item) => ids.includes(item.id),
        (drafts) => updateDrafts(drafts, token, sheet, g)
      )
      .catch(() => {});
  }

  // Delete bars whose token lost its sheet, vanished, or is hidden for this client
  for (const b of localBars) {
    if (!keep.has(b.attachedTo) && !toDelete.includes(b.id)) toDelete.push(b.id);
  }

  if (toDelete.length) await OBR.scene.local.deleteItems(toDelete).catch(() => {});
  if (toAdd.length) await OBR.scene.local.addItems(toAdd).catch(() => {});
}

/** Full resync (role change, scene load, panel request) */
export function fullBarSync() {
  return serialized(doFullBarSync);
}

async function doFullBarSync() {
  if (!(await OBR.scene.isReady())) return;
  try {
    const localBars = await OBR.scene.local.getItems((item) => PARTS.includes(item.metadata?.[BAR_KEY]));
    if (localBars.length) {
      await OBR.scene.local.deleteItems(localBars.map((b) => b.id));
    }
  } catch {
    /* noop */
  }
  await barSync(null);
}

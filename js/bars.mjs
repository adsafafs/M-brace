/**
 * Arcane Arena — map overlays (HP bars, AC badges, active-turn ring)
 *
 * Design: a RECONCILER, not an event machine.
 *   every tick:  truth = scene items + scene metadata + my role
 *                want  = overlay items derived from truth
 *                have  = overlay items currently in the local scene
 *                add(want − have), update(want ∩ have that differ), delete(have − want)
 *
 * The tick runs on a fixed interval AND immediately after any scene change.
 * There is no cached state between ticks: if a tick is lost, the next one
 * redraws everything from truth. Overlay item ids are deterministic
 * (`<ID>/bar/<tokenId>/<part>`), so duplicates are impossible by
 * construction and no bookkeeping is needed to find "our" items.
 *
 * Overlays are LOCAL items (per client) so each player only sees what they
 * are allowed to.
 */
import OBR, { buildShape, buildText, isImage } from "./vendor/obr-sdk.mjs";
import { SHEET_KEY, ID } from "./shared/constants.mjs";
import { sheetFromItem } from "./shared/model.mjs";
import { readTurn } from "./initiative.mjs";

const OVERLAY_KEY = `${ID}/overlay`; // value: "bg" | "fill" | "temp" | "text" | "ac" | "actext" | "ring"
const TICK_MS = 500;
const TICK_BUDGET_MS = 4000; // a tick that takes longer is abandoned; the next one starts fresh

const RING_COLOR = "#ffd166";
const TEMP_COLOR = "#4fc3f7";

/* ------------------------------------------------------------------ truth */

const isOverlay = (item) => typeof item.metadata?.[OVERLAY_KEY] === "string";
const isSheetToken = (item) => isImage(item) && Boolean(item.metadata?.[SHEET_KEY]) && !item.attachedTo;

function canSeeBar(sheet, role) {
  if (!sheet) return false;
  if (sheet.showHpBar === false) return false;
  if (role === "GM") return true;
  return sheet.playersSeeHpBar !== false;
}

/** World-space axis-aligned bounds of an IMAGE item, computed locally (no host call). */
function imageBounds(item, sceneDpi) {
  if (!item?.image || !item?.grid) return null;
  const k = sceneDpi / (item.grid.dpi || sceneDpi);
  const sx = (item.scale?.x ?? 1) * k;
  const sy = (item.scale?.y ?? 1) * k;
  const width = Math.abs(item.image.width * sx);
  const height = Math.abs(item.image.height * sy);
  if (!(width > 0 && height > 0)) return null;
  const min = { x: item.position.x - (item.grid.offset?.x ?? 0) * sx, y: item.position.y - (item.grid.offset?.y ?? 0) * sy };
  const max = { x: min.x + width, y: min.y + height };
  return { min, max, width, height, center: { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 } };
}

/* --------------------------------------------------------------- geometry */

function hpColor(pct) {
  if (pct <= 0) return "#b71c1c";
  if (pct < 0.25) return "#f4511e";
  if (pct < 0.5) return "#ffb300";
  return "#4caf50";
}

/**
 * Bar hugs the token's bottom edge, HP number inside the bar, AC badge just
 * left of the bar and vertically centred on it. Rectangles and text are
 * positioned by TOP-LEFT, circles by CENTRE (Owlbear/Konva semantics).
 */
function barLayout(sheet, b) {
  const width = Math.max(64, Math.round(b.width * 0.86));
  const height = Math.max(12, Math.min(22, Math.round(b.width * 0.11)));
  const badge = Math.round(height * 1.55);
  const cx = b.center.x + badge * 0.25; // keep bar + badge centred as a unit
  const cy = b.max.y + height / 2 + 3;
  const left = cx - width / 2;
  const top = cy - height / 2;
  const inner = width - 4;
  const pct = Math.max(0, Math.min(1, sheet.hp / Math.max(1, sheet.maxHp)));
  const tempPct = Math.max(0, Math.min(1 - pct, (sheet.tempHp || 0) / Math.max(1, sheet.maxHp)));
  const fillWidth = Math.max(0.01, inner * pct);
  const badgeCx = left - badge / 2 - 3;
  return {
    width,
    height,
    badge,
    fontSize: Math.max(10, Math.round(height * 0.78)),
    badgeFont: Math.max(10, Math.round(badge * 0.6)),
    pct,
    fillWidth,
    tempWidth: Math.max(0.01, inner * tempPct),
    tempVisible: tempPct > 0.001,
    bgPos: { x: left, y: top },
    fillPos: { x: left + 2, y: top + 2 },
    tempPos: { x: left + 2 + fillWidth, y: top + 2 },
    textPos: { x: left, y: top },
    label: sheet.hp <= 0 ? "DOWN" : `${sheet.hp}/${sheet.maxHp}${sheet.tempHp ? ` +${sheet.tempHp}` : ""}`,
    badgePos: { x: badgeCx, y: cy },
    badgeTextPos: { x: badgeCx - badge, y: cy - badge / 2 },
  };
}

/* ------------------------------------------------------------ want (spec) */

const overlayId = (tokenId, part) => `${ID}/bar/${tokenId}/${part}`;

/**
 * A spec is the small set of mutable properties we care about. It is used
 * both to build a new item and to decide whether an existing one differs.
 */
function barSpecs(token, sheet, b) {
  const l = barLayout(sheet, b);
  const vis = token.visible !== false;
  return [
    { part: "bg", kind: "RECTANGLE", z: 500, visible: vis, width: l.width, height: l.height, position: l.bgPos, fill: "#000000" },
    { part: "fill", kind: "RECTANGLE", z: 501, visible: vis, width: l.fillWidth, height: l.height - 4, position: l.fillPos, fill: hpColor(l.pct) },
    { part: "temp", kind: "RECTANGLE", z: 502, visible: vis && l.tempVisible, width: l.tempWidth, height: l.height - 4, position: l.tempPos, fill: TEMP_COLOR },
    { part: "text", kind: "TEXT", z: 503, visible: vis, width: l.width, height: l.height, position: l.textPos, text: l.label, fontSize: l.fontSize },
    { part: "ac", kind: "CIRCLE", z: 504, visible: vis, width: l.badge, height: l.badge, position: l.badgePos, fill: "#1e2a44" },
    { part: "actext", kind: "TEXT", z: 505, visible: vis, width: l.badge * 2, height: l.badge, position: l.badgeTextPos, text: String(sheet.ac), fontSize: l.badgeFont },
  ].map((s) => ({ ...s, id: overlayId(token.id, s.part), tokenId: token.id }));
}

function ringSpec(token, b) {
  const size = Math.max(b.width, b.height) * 1.12 + 12;
  return {
    id: overlayId(token.id, "ring"),
    tokenId: token.id,
    part: "ring",
    kind: "CIRCLE",
    z: 1,
    visible: token.visible !== false,
    width: size,
    height: size,
    position: { x: b.center.x, y: b.center.y },
    fill: RING_COLOR,
    strokeWidth: Math.max(4, Math.round(size * 0.035)),
    dash: [Math.round(size * 0.12), Math.round(size * 0.06)],
  };
}

/* -------------------------------------------------------- build / update */

function build(spec) {
  const base = (bld) =>
    bld
      .id(spec.id)
      .attachedTo(spec.tokenId)
      .layer("ATTACHMENT")
      .disableHit(true)
      .disableAutoZIndex(true)
      .zIndex(spec.z)
      .locked(true)
      .visible(spec.visible)
      .width(spec.width)
      .height(spec.height)
      .position(spec.position)
      .metadata({ [OVERLAY_KEY]: spec.part });

  if (spec.kind === "TEXT") {
    return base(
      buildText()
        .textType("PLAIN")
        .plainText(spec.text)
        .fontSize(spec.fontSize)
        .fontWeight(800)
        .fontFamily("Arial, Helvetica, sans-serif")
        .textAlign("CENTER")
        .textAlignVertical("MIDDLE")
        .fillColor("#ffffff")
        .fillOpacity(1)
        .strokeColor("#000000")
        .strokeOpacity(spec.part === "text" ? 0.85 : 0)
        .strokeWidth(spec.part === "text" ? 1 : 0)
    ).build();
  }

  const shape = buildShape().shapeType(spec.kind).fillColor(spec.fill);
  switch (spec.part) {
    case "bg":
      shape.fillOpacity(0.7).strokeColor("#000000").strokeOpacity(0.9).strokeWidth(1);
      break;
    case "ac":
      shape.fillOpacity(0.95).strokeColor("#90caf9").strokeOpacity(1).strokeWidth(2);
      break;
    case "ring":
      shape.fillOpacity(0.08).strokeColor(RING_COLOR).strokeOpacity(0.95).strokeWidth(spec.strokeWidth).strokeDash(spec.dash);
      break;
    default:
      shape.fillOpacity(spec.part === "temp" ? 0.95 : 1).strokeOpacity(0).strokeWidth(0);
  }
  return base(shape).build();
}

const near = (a, b) => Math.abs(a - b) < 0.5;

/** Does the item on screen already match the spec? (compared against truth, not a cache) */
function matches(item, spec) {
  if (!item) return false;
  if (item.visible !== spec.visible) return false;
  if (!near(item.width, spec.width) || !near(item.height, spec.height)) return false;
  if (!near(item.position.x, spec.position.x) || !near(item.position.y, spec.position.y)) return false;
  if (spec.kind === "TEXT") {
    return item.text?.plainText === spec.text && item.text?.style?.fontSize === spec.fontSize;
  }
  if (spec.part === "ring") return near(item.style?.strokeWidth ?? 0, spec.strokeWidth);
  return item.style?.fillColor === spec.fill;
}

function applySpec(draft, spec) {
  draft.visible = spec.visible;
  draft.width = spec.width;
  draft.height = spec.height;
  draft.position = spec.position;
  if (spec.kind === "TEXT") {
    draft.text.plainText = spec.text;
    draft.text.style.fontSize = spec.fontSize;
  } else if (spec.part === "ring") {
    draft.style.strokeWidth = spec.strokeWidth;
    draft.style.strokeDash = spec.dash;
  } else {
    draft.style.fillColor = spec.fill;
  }
}

/* -------------------------------------------------------------- reconcile */

async function reconcile() {
  if (!(await OBR.scene.isReady())) return;

  // --- truth (all read fresh, every tick)
  const [role, dpi, meta, sheetTokens, have] = await Promise.all([
    OBR.player.getRole(),
    OBR.scene.grid.getDpi(),
    OBR.scene.getMetadata(),
    OBR.scene.items.getItems(isSheetToken),
    OBR.scene.local.getItems(isOverlay),
  ]);
  const turn = readTurn(meta);

  // --- want
  const want = new Map();
  for (const token of sheetTokens) {
    const sheet = sheetFromItem(token);
    if (!canSeeBar(sheet, role)) continue;
    const b = imageBounds(token, dpi);
    if (!b) continue;
    for (const spec of barSpecs(token, sheet, b)) want.set(spec.id, spec);
  }
  if (turn.active && turn.currentId) {
    let token = sheetTokens.find((t) => t.id === turn.currentId);
    if (!token) token = (await OBR.scene.items.getItems((i) => i.id === turn.currentId))[0];
    if (token && isImage(token) && (role === "GM" || token.visible !== false)) {
      const b = imageBounds(token, dpi);
      if (b) want.set(overlayId(token.id, "ring"), ringSpec(token, b));
    }
  }

  // --- diff
  const haveById = new Map(have.map((i) => [i.id, i]));
  const toAdd = [];
  const toUpdate = new Map();
  for (const [id, spec] of want) {
    const existing = haveById.get(id);
    if (!existing) toAdd.push(build(spec));
    else if (!matches(existing, spec)) toUpdate.set(id, spec);
  }
  const toDelete = have.filter((i) => !want.has(i.id)).map((i) => i.id);

  // --- apply
  if (toDelete.length) await OBR.scene.local.deleteItems(toDelete);
  if (toUpdate.size) {
    await OBR.scene.local.updateItems(
      (i) => toUpdate.has(i.id),
      (drafts) => drafts.forEach((d) => applySpec(d, toUpdate.get(d.id)))
    );
  }
  if (toAdd.length) await OBR.scene.local.addItems(toAdd);
}

/* ------------------------------------------------------------------- loop */

let ticking = false;
let tickStartedAt = 0;

/** One pass. Overlapping calls are coalesced; a hung pass is abandoned after TICK_BUDGET_MS. */
export async function tick() {
  if (ticking && Date.now() - tickStartedAt < TICK_BUDGET_MS) return;
  ticking = true;
  tickStartedAt = Date.now();
  try {
    await reconcile();
  } catch {
    /* next tick redraws from truth */
  } finally {
    ticking = false;
  }
}

/** Start the overlay loop: fixed interval + immediate pass on every scene change. */
export function startOverlayLoop() {
  setInterval(tick, TICK_MS);
  OBR.scene.items.onChange(() => tick());
  OBR.scene.onMetadataChange(() => tick());
  OBR.scene.grid.onChange(() => tick());
  OBR.player.onChange(() => tick());
  OBR.scene.onReadyChange(() => tick());
  tick();
}

/** Nuke everything we drew and redraw from truth (Setup → Resync) */
export async function resyncOverlays() {
  try {
    const have = await OBR.scene.local.getItems(isOverlay);
    if (have.length) await OBR.scene.local.deleteItems(have.map((i) => i.id));
  } catch {
    /* ignore */
  }
  await tick();
}

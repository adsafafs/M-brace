/**
 * Arcane Arena — visual FX engine
 * Renders video-game style combat effects as LOCAL scene items (per client,
 * no permissions required) and shakes the viewport.
 *
 * Everything here runs inside each player's background page.
 */
import OBR, { buildShape, buildText } from "./vendor/obr-sdk.mjs";
import { FX_COLORS, POPUP, FX_DURATIONS, ID } from "./shared/constants.mjs";

const FX_KEY = "rodeo.arcanearena.combat/fx";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Client-side unique id for local FX items (local items are per client) */
let fxCounter = 0;
function fxId(prefix) {
  fxCounter += 1;
  return `${ID}/fx/${prefix}-${Date.now().toString(36)}-${fxCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Cache of token bounds so FX don't refetch constantly */
const boundsCache = new Map();

async function tokenBounds(tokenId) {
  const cached = boundsCache.get(tokenId);
  if (cached && Date.now() - cached.at < 800) return cached.bounds;
  try {
    const [bounds] = await OBR.scene.items.getItemBounds([tokenId]);
    if (bounds) {
      boundsCache.set(tokenId, { at: Date.now(), bounds });
      return bounds;
    }
  } catch {
    /* token may be gone */
  }
  return null;
}

/**
 * Animation runner: applies `apply(draft, t, meta)` over `steps` frames
 * (t goes 0 → 1) then deletes the items.
 */
async function animate(items, duration, steps, apply) {
  const ids = new Set(items.map((i) => i.id));
  const dt = duration / steps;
  for (let k = 1; k <= steps; k++) {
    await sleep(dt);
    const t = k / steps;
    try {
      await OBR.scene.local.updateItems(
        (item) => ids.has(item.id),
        (drafts) => {
          for (const draft of drafts) {
            const meta = draft.metadata?.[FX_KEY];
            if (meta && typeof meta === "object") {
              apply(draft, t, meta);
            }
          }
        },
        true
      );
    } catch {
      break;
    }
  }
  try {
    await OBR.scene.local.deleteItems([...ids]);
  } catch {
    /* already gone */
  }
}

/** Create a text popup (damage number, MISS, CRIT, SAVED...) above a token */
async function popup(tokenId, text, { color = "#ffffff", stroke = "#000000", fontSize = 40 } = {}) {
  const bounds = await tokenBounds(tokenId);
  if (!bounds) return;
  const size = Math.max(fontSize, Math.round(bounds.width * 0.28));
  const meta = {
    startX: bounds.center.x + (Math.random() * 24 - 12),
    startY: bounds.min.y - size * 0.55,
    rise: bounds.height * 0.35 + 60,
    wobble: Math.random() * 10 - 5,
  };
  const item = buildText()
    .id(fxId("popup"))
    .textType("PLAIN")
    .plainText(text)
    .width(420)
    .height("AUTO")
    .fontSize(size)
    .fontWeight(800)
    .fontFamily("Arial, Helvetica, sans-serif")
    .textAlign("CENTER")
    .textAlignVertical("BOTTOM")
    .fillColor(color)
    .fillOpacity(1)
    .strokeColor(stroke)
    .strokeOpacity(0.9)
    .strokeWidth(Math.max(2, Math.round(size * 0.07)))
    .position({ x: meta.startX, y: meta.startY })
    .attachedTo(tokenId)
    .layer("ATTACHMENT")
    .disableHit(true)
    .disableAutoZIndex(true)
    .zIndex(1000)
    .metadata({ [FX_KEY]: meta })
    .build();

  try {
    await OBR.scene.local.addItems([item]);
    await animate([item], FX_DURATIONS.popup, 10, (draft, t, m) => {
      // pop-in overshoot then settle
      const pop = t < 0.2 ? 1 + t * 1.8 : 1.36 - 0.36 * Math.min(1, (t - 0.2) / 0.2);
      draft.scale = { x: pop, y: pop };
      draft.position = { x: m.startX + m.wobble * t, y: m.startY - m.rise * t * t };
      const fade = t < 0.55 ? 1 : Math.max(0, 1 - (t - 0.55) / 0.45);
      draft.text.style.fillOpacity = fade;
      draft.text.style.strokeOpacity = 0.9 * fade;
    });
  } catch {
    /* token may have been deleted */
  }
}

/** Local shape factory */
function shape({ shapeType = "CIRCLE", position, width, height, rotation = 0, color, fillOpacity = 0, strokeColor, strokeOpacity = 1, strokeWidth = 4, tokenId, role = "main", extra = {} }) {
  return buildShape()
    .id(fxId(role))
    .shapeType(shapeType)
    .width(width)
    .height(height)
    .position(position)
    .rotation(rotation)
    .fillColor(color)
    .fillOpacity(fillOpacity)
    .strokeColor(strokeColor || color)
    .strokeOpacity(strokeOpacity)
    .strokeWidth(strokeWidth)
    .strokeDash([])
    .attachedTo(tokenId)
    .layer("ATTACHMENT")
    .disableHit(true)
    .disableAutoZIndex(true)
    .zIndex(900)
    .metadata({ [FX_KEY]: { role, ...extra } })
    .build();
}

/** Expand helper: grow scale from a to b over t */
const grow = (t, a, b) => ({ x: a + (b - a) * t, y: a + (b - a) * t });

/**
 * Impact effect drawn on the target token. Each kind builds a few shapes with
 * roles and an animator that mutates scale / opacity / rotation over time.
 */
async function impact(tokenId, fxKind, { crit = false } = {}) {
  const bounds = await tokenBounds(tokenId);
  if (!bounds) return;
  const c = bounds.center;
  const s = Math.max(70, bounds.width);
  const color = FX_COLORS[fxKind] || "#ffffff";
  const duration = FX_DURATIONS.impact * (crit ? 1.35 : 1);
  let shapes = [];
  let apply = () => {};

  switch (fxKind) {
    case "slash": {
      const rot = Math.random() * 30 - 15;
      shapes = [
        shape({ shapeType: "RECTANGLE", position: c, width: s * 1.35, height: s * 0.1, rotation: 45 + rot, color: "#ffffff", fillOpacity: 0.85, strokeWidth: 0, tokenId, role: "a" }),
        shape({ shapeType: "RECTANGLE", position: c, width: s * 1.15, height: s * 0.07, rotation: -40 + rot, color, fillOpacity: 0.75, strokeWidth: 0, tokenId, role: "b" }),
      ];
      apply = (d, t, m) => {
        d.scale = { x: 1 + 0.25 * t, y: 1 - 0.6 * t };
        d.style.fillOpacity = (m.role === "a" ? 0.85 : 0.75) * (1 - t);
      };
      break;
    }
    case "pierce": {
      shapes = [
        shape({ shapeType: "CIRCLE", position: c, width: s * 0.5, height: s * 0.5, color, fillOpacity: 0.9, strokeWidth: 0, tokenId, role: "core" }),
        shape({ shapeType: "CIRCLE", position: c, width: s, height: s, color, fillOpacity: 0, strokeColor: color, strokeOpacity: 1, strokeWidth: 6, tokenId, role: "ring" }),
      ];
      apply = (d, t, m) => {
        if (m.role === "core") {
          d.scale = grow(t, 1, 0.6);
          d.style.fillOpacity = Math.max(0, 0.9 - t * 1.4);
        } else {
          d.scale = grow(t, 0.3, 1.3);
          d.style.strokeOpacity = 1 - t;
        }
      };
      break;
    }
    case "blunt": {
      shapes = [
        shape({ shapeType: "CIRCLE", position: c, width: s * 0.8, height: s * 0.8, color, fillOpacity: 0.55, strokeWidth: 0, tokenId, role: "a" }),
        shape({ shapeType: "CIRCLE", position: { x: c.x + s * 0.28, y: c.y + s * 0.28 }, width: s * 0.55, height: s * 0.55, color, fillOpacity: 0.4, strokeWidth: 0, tokenId, role: "b" }),
      ];
      apply = (d, t) => {
        d.scale = grow(t, 0.55, 1.1);
        d.style.fillOpacity = 0.55 * (1 - t);
      };
      break;
    }
    case "fire": {
      shapes = [
        shape({ shapeType: "CIRCLE", position: c, width: s * 0.9, height: s * 0.9, color: "#ff9800", fillOpacity: 0.85, strokeWidth: 0, tokenId, role: "core" }),
        shape({ shapeType: "CIRCLE", position: c, width: s * 1.3, height: s * 1.3, color, fillOpacity: 0, strokeColor: "#ffcc80", strokeOpacity: 0.9, strokeWidth: 8, tokenId, role: "ring" }),
      ];
      for (let i = 0; i < 5; i++) {
        const angle = (i / 5) * Math.PI * 2 + Math.random();
        shapes.push(
          shape({
            shapeType: "CIRCLE",
            position: { x: c.x + Math.cos(angle) * s * 0.4, y: c.y + Math.sin(angle) * s * 0.4 },
            width: s * 0.22,
            height: s * 0.22,
            color: "#ffb74d",
            fillOpacity: 0.9,
            strokeWidth: 0,
            tokenId,
            role: "ember",
            extra: { angle },
          })
        );
      }
      apply = (d, t, m) => {
        if (m.role === "ember") {
          d.position = { x: d.position.x, y: d.position.y - 1.2 * t * (s / 12) };
          d.scale = grow(t, 1, 0.2);
          d.style.fillOpacity = 0.9 * (1 - t);
        } else if (m.role === "core") {
          d.scale = grow(t, 1, 0.75);
          d.style.fillOpacity = 0.85 * (1 - t);
        } else {
          d.scale = grow(t, 0.35, 1.25);
          d.style.strokeOpacity = 0.9 * (1 - t);
        }
      };
      break;
    }
    case "frost": {
      shapes = [
        shape({ shapeType: "HEXAGON", position: c, width: s, height: s, color, fillOpacity: 0.35, strokeColor: "#e1f5fe", strokeOpacity: 1, strokeWidth: 6, tokenId, role: "outer" }),
        shape({ shapeType: "HEXAGON", position: c, width: s * 0.55, height: s * 0.55, color: "#e1f5fe", fillOpacity: 0.5, strokeWidth: 0, tokenId, role: "inner" }),
      ];
      apply = (d, t, m) => {
        d.rotation = d.rotation + (m.role === "outer" ? 4 : -4);
        d.scale = grow(t, 1, 1.3);
        d.style.fillOpacity = (m.role === "outer" ? 0.35 : 0.5) * (1 - t);
        d.style.strokeOpacity = 1 - t;
      };
      break;
    }
    case "lightning": {
      for (let i = 0; i < 3; i++) {
        shapes.push(
          shape({
            shapeType: "RECTANGLE",
            position: { x: c.x + (Math.random() * 30 - 15), y: c.y + (Math.random() * 30 - 15) },
            width: s * 1.4,
            height: s * 0.08,
            rotation: Math.random() * 180,
            color: "#ffee58",
            fillOpacity: 0.95,
            strokeWidth: 0,
            tokenId,
            role: "zap",
            extra: { dir: i % 2 === 0 ? 12 : -12 },
          })
        );
      }
      shapes.push(shape({ shapeType: "CIRCLE", position: c, width: s * 0.9, height: s * 0.9, color: "#fff59d", fillOpacity: 0.5, strokeWidth: 0, tokenId, role: "flash" }));
      apply = (d, t, m) => {
        if (m.role === "flash") {
          d.style.fillOpacity = 0.5 * (1 - t);
        } else {
          d.style.fillOpacity = t < 0.5 ? 0.95 : Math.max(0, 0.95 * (1 - (t - 0.5) * 2));
          if (t > 0.5) d.rotation = d.rotation + m.dir;
        }
      };
      break;
    }
    case "poison": {
      for (let i = 0; i < 4; i++) {
        const angle = (i / 4) * Math.PI * 2;
        shapes.push(
          shape({
            shapeType: "CIRCLE",
            position: { x: c.x + Math.cos(angle) * s * 0.32, y: c.y + Math.sin(angle) * s * 0.32 },
            width: s * 0.5,
            height: s * 0.5,
            color,
            fillOpacity: 0.5,
            strokeColor: "#c5e1a5",
            strokeOpacity: 0.8,
            strokeWidth: 3,
            tokenId,
            role: "blob",
            extra: { drift: { x: Math.cos(angle), y: Math.sin(angle) } },
          })
        );
      }
      apply = (d, t, m) => {
        d.position = { x: d.position.x + m.drift.x * 0.8, y: d.position.y + m.drift.y * 0.8 - t };
        d.scale = grow(t, 1, 1.4);
        d.style.fillOpacity = 0.5 * (1 - t);
        d.style.strokeOpacity = 0.8 * (1 - t);
      };
      break;
    }
    case "holy": {
      shapes = [
        shape({ shapeType: "CIRCLE", position: c, width: s * 0.8, height: s * 0.8, color: "#fff8e1", fillOpacity: 0.65, strokeWidth: 0, tokenId, role: "core" }),
        shape({ shapeType: "CIRCLE", position: c, width: s * 1.5, height: s * 1.5, color, fillOpacity: 0, strokeColor: "#ffe082", strokeOpacity: 1, strokeWidth: 7, tokenId, role: "ring" }),
      ];
      apply = (d, t, m) => {
        if (m.role === "core") {
          d.scale = grow(t, 1, 0.7);
          d.style.fillOpacity = 0.65 * (1 - t);
        } else {
          d.scale = grow(t, 0.25, 1.1);
          d.style.strokeOpacity = 1 - t;
        }
      };
      break;
    }
    case "arcane": {
      shapes = [
        shape({ shapeType: "CIRCLE", position: c, width: s * 0.95, height: s * 0.95, color, fillOpacity: 0.4, strokeWidth: 0, tokenId, role: "core" }),
        shape({ shapeType: "TRIANGLE", position: c, width: s * 1.15, height: s * 1.15, color, fillOpacity: 0, strokeColor: "#d1c4e9", strokeOpacity: 1, strokeWidth: 5, rotation: 0, tokenId, role: "spin", extra: { spin: 5 } }),
        shape({ shapeType: "TRIANGLE", position: c, width: s * 0.8, height: s * 0.8, color, fillOpacity: 0, strokeColor: "#b39ddb", strokeOpacity: 0.9, strokeWidth: 4, rotation: 60, tokenId, role: "spin", extra: { spin: -8 } }),
      ];
      apply = (d, t, m) => {
        if (m.role === "core") {
          d.style.fillOpacity = 0.4 * (1 - t);
        } else {
          d.rotation = d.rotation + m.spin;
          d.scale = grow(t, 1, 1.2);
          d.style.strokeOpacity = Math.max(0, (1 - t) * 0.95);
        }
      };
      break;
    }
    case "heal": {
      shapes = [
        shape({ shapeType: "RECTANGLE", position: c, width: s * 0.16, height: s * 0.5, color: "#b9f6ca", fillOpacity: 0.95, strokeWidth: 0, tokenId, role: "rise" }),
        shape({ shapeType: "RECTANGLE", position: c, width: s * 0.5, height: s * 0.16, color: "#b9f6ca", fillOpacity: 0.95, strokeWidth: 0, tokenId, role: "rise" }),
        shape({ shapeType: "CIRCLE", position: c, width: s * 1.1, height: s * 1.1, color, fillOpacity: 0, strokeColor: "#a5d6a7", strokeOpacity: 1, strokeWidth: 6, tokenId, role: "ring" }),
      ];
      apply = (d, t, m) => {
        if (m.role === "rise") {
          d.position = { x: d.position.x, y: d.position.y - t * (s / 10) };
          d.scale = grow(t, 1, 1.15);
          d.style.fillOpacity = 0.95 * (1 - t);
        } else {
          d.scale = grow(t, 0.3, 1.15);
          d.style.strokeOpacity = 1 - t;
        }
      };
      break;
    }
    default: {
      shapes = [shape({ shapeType: "CIRCLE", position: c, width: s, height: s, color, fillOpacity: 0.5, strokeWidth: 0, tokenId, role: "main" })];
      apply = (d, t) => {
        d.scale = grow(t, 0.6, 1.1);
        d.style.fillOpacity = 0.5 * (1 - t);
      };
    }
  }

  try {
    await OBR.scene.local.addItems(shapes);
    await animate(shapes, duration, 8, apply);
  } catch {
    /* token gone */
  }
}

/** White flash over the token on a hit */
async function flash(tokenId) {
  const bounds = await tokenBounds(tokenId);
  if (!bounds) return;
  const s = Math.max(bounds.width, bounds.height) * 1.15;
  const item = shape({
    shapeType: "CIRCLE",
    position: bounds.center,
    width: s,
    height: s,
    color: "#ffffff",
    fillOpacity: 0.7,
    strokeWidth: 0,
    tokenId,
  });
  try {
    await OBR.scene.local.addItems([item]);
    await animate([item], FX_DURATIONS.flash, 4, (d, t) => {
      d.style.fillOpacity = 0.7 * (1 - t);
      d.scale = grow(t, 1, 1.15);
    });
  } catch {
    /* noop */
  }
}

/** Projectile traveling from attacker to target (arrows, bolts, fire orbs) */
async function projectile(from, to, fxKind) {
  if (!from || !to) return;
  const color = FX_COLORS[fxKind] || "#ffe0b2";
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const len = Math.hypot(dx, dy);
  const isOrb = fxKind === "fire" || fxKind === "arcane" || fxKind === "holy";
  const trail = Math.min(90, Math.max(35, len * 0.18));
  const item = shape({
    shapeType: isOrb ? "CIRCLE" : "RECTANGLE",
    position: { x: from.x, y: from.y },
    width: isOrb ? 36 : trail,
    height: isOrb ? 36 : 10,
    rotation: isOrb ? 0 : angle,
    color,
    fillOpacity: 0.95,
    strokeWidth: 0,
    role: "projectile",
  });
  try {
    await OBR.scene.local.addItems([item]);
    const startX = item.position.x;
    const startY = item.position.y;
    await animate([item], FX_DURATIONS.projectile, 7, (d, t) => {
      d.position = { x: startX + dx * t, y: startY + dy * t };
      d.style.fillOpacity = 0.95 * (1 - 0.3 * t);
    });
  } catch {
    /* noop */
  }
}

/** Shake the local viewport (crits and heavy hits). No-ops if another shake runs. */
let shaking = false;
async function shakeViewport(strength = 1) {
  if (shaking) return;
  shaking = true;
  try {
    const origin = await OBR.viewport.getPosition();
    const zoom = await OBR.viewport.getScale();
    const amp = (14 * strength) / Math.max(0.25, zoom);
    const offsets = [
      [1, 0.2],
      [-0.8, 0.9],
      [0.65, -0.7],
      [-0.45, 0.4],
      [0.2, -0.15],
      [0, 0],
    ];
    for (const [ox, oy] of offsets) {
      await OBR.viewport.setPosition({ x: origin.x + ox * amp, y: origin.y + oy * amp });
      await sleep(38);
    }
    await OBR.viewport.setPosition(origin);
  } catch {
    /* viewport not available */
  } finally {
    shaking = false;
  }
}

/**
 * Master entry: render the full FX sequence for one combat event.
 * @param {object} event
 * @param {"hit"|"miss"|"crit"|"fumble"|"save-pass"|"save-fail"|"heal"} event.outcome
 */
export async function renderCombatEvent(event) {
  const {
    targetId,
    attackerPos,
    targetPos,
    fx = "slash",
    outcome,
    amount = 0,
    crit = false,
    downed = false,
    ranged = false,
    saved = false,
    saveRoll,
    halfOnSuccess = false,
    popupColor,
  } = event;

  const promises = [];

  // Projectile for ranged attacks
  if (ranged && attackerPos && targetPos && outcome !== "miss" && outcome !== "fumble") {
    promises.push(projectile(attackerPos, targetPos, fx));
  }

  // Impact + popups
  if (outcome === "miss") {
    promises.push(popup(targetId, "MISS", { color: POPUP.missColor, stroke: "#37474f", fontSize: 30 }));
  } else if (outcome === "fumble") {
    promises.push(popup(targetId, "FUMBLE!", { color: POPUP.fumbleColor, stroke: "#4a0000", fontSize: 34 }));
  } else if (outcome === "heal") {
    promises.push(impact(targetId, "heal", {}));
    promises.push(popup(targetId, `+${amount}`, { color: POPUP.healColor, stroke: "#1b5e20", fontSize: 40 }));
  } else {
    // hit / crit / save outcomes get an impact + flash
    promises.push(impact(targetId, fx, { crit }));
    promises.push(flash(targetId));
    if (outcome === "crit") {
      promises.push(popup(targetId, `CRIT ${amount}!`, { color: POPUP.critColor, stroke: POPUP.critStroke, fontSize: 46 }));
    } else if (saved) {
      const halfTag = halfOnSuccess ? " half" : " no";
      promises.push(
        popup(targetId, `SAVE ${saveRoll} ·${halfTag} dmg`, { color: POPUP.saveColor, stroke: "#01579b", fontSize: 24 })
      );
    } else {
      promises.push(popup(targetId, String(amount), { color: popupColor || "#ffffff", stroke: "#212121", fontSize: 40 }));
    }
  }

  if (downed) {
    promises.push(popup(targetId, "DOWNED!", { color: POPUP.downedColor, stroke: "#3e0000", fontSize: 38 }));
  }

  await Promise.allSettled(promises);

  // Screen shake on crits, fumbles and downed tokens
  if (event.shake !== false && (crit || outcome === "fumble" || downed)) {
    await shakeViewport(outcome === "crit" || downed ? 1 : 0.6);
  }
}

/** Clean up any leftover local FX items (e.g. after reconnects) */
export async function clearAllFx() {
  try {
    const items = await OBR.scene.local.getItems((item) => Boolean(item.metadata?.[FX_KEY]));
    if (items.length) {
      await OBR.scene.local.deleteItems(items.map((i) => i.id));
    }
  } catch {
    /* noop */
  }
}

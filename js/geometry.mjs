/**
 * Arcane Arena — token geometry without SDK round-trips
 * OBR.scene.items.getItemBounds() is an async call into the host and can
 * stall; everything we need for an IMAGE token can be derived locally from
 * the item itself plus the scene DPI (cached here).
 */
import OBR from "./vendor/obr-sdk.mjs";

let sceneDpi = 150;

/** Call once on ready and again from OBR.scene.grid.onChange */
export async function refreshSceneDpi() {
  try {
    const dpi = await withTimeout(OBR.scene.grid.getDpi(), 2000);
    if (Number.isFinite(dpi) && dpi > 0) sceneDpi = dpi;
  } catch {
    /* keep previous */
  }
  return sceneDpi;
}

export function getSceneDpi() {
  return sceneDpi;
}

/** Reject after `ms` so a stalled host call can never wedge a promise chain */
export function withTimeout(promise, ms, label = "timeout") {
  let timer = null;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

/**
 * Axis-aligned world bounds of an IMAGE item (rotation ignored on purpose —
 * bars and rings should stay upright). Shape matches OBR's BoundingBox.
 */
export function imageBounds(item) {
  if (!item || item.type !== "IMAGE" || !item.image || !item.grid) return null;
  const k = sceneDpi / (item.grid.dpi || sceneDpi);
  const sx = (item.scale?.x ?? 1) * k;
  const sy = (item.scale?.y ?? 1) * k;
  const width = Math.abs(item.image.width * sx);
  const height = Math.abs(item.image.height * sy);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const ox = (item.grid.offset?.x ?? 0) * sx;
  const oy = (item.grid.offset?.y ?? 0) * sy;
  const min = { x: item.position.x - ox, y: item.position.y - oy };
  const max = { x: min.x + width, y: min.y + height };
  return { min, max, width, height, center: { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 } };
}

/** Bounds for any item: local math for images, SDK (time-boxed) otherwise */
export async function itemBounds(item) {
  const local = imageBounds(item);
  if (local) return local;
  try {
    const b = await withTimeout(OBR.scene.items.getItemBounds([item.id]), 2000);
    return b && Number.isFinite(b.width) ? b : null;
  } catch {
    return null;
  }
}

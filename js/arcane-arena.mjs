/**
 * Arcane Arena — all first-party runtime logic in one file.
 * Page entry points are selected by body[data-app]; only the Owlbear SDK is
 * kept separate as a vendored third-party dependency.
 *
 * Invariants:
 * - Pure functions (dice, sheet, turn) never touch OBR.
 * - All GM scene writes are serialized via enqueueGm().
 * - Combat HP ops are deltas applied inside updateItems() on the current
 *   sheet; editor ops are absolute sets diffed vs. the loaded sheet.
 * - Broadcast sheet-ops carry a requestId (deduped via APPLIED_KEY);
 *   initiative ops are idempotent by construction.
 * - Every GM-applied change leaves one undo step in scene metadata; the GM
 *   reverts steps on request (see the undo history section).
 * - The statblock library is per player: only the local user's player metadata
 *   is read or written; applying an entry reuses the sheet write path.
 */
let OBR = null;
let isImage = (item) => item?.type === "IMAGE";
let buildShape = null;
let buildText = null;
if (typeof window !== "undefined") {
  try {
    const sdk = await import("./vendor/obr-sdk.mjs");
    OBR = sdk.default ?? sdk ?? null;
    if (typeof sdk.isImage === "function") isImage = sdk.isImage;
    if (typeof sdk.buildShape === "function") buildShape = sdk.buildShape;
    if (typeof sdk.buildText === "function") buildText = sdk.buildText;
    if (!OBR) console.warn("[ArcaneArena] SDK loaded but no default export");
  } catch (err) {
    console.error("[ArcaneArena] Failed to load Owlbear SDK", err);
  }
}
// ------------------------------- constants & core helpers
export const ID = "rodeo.arcanearena.combat";
export const SHEET_KEY = `${ID}/sheet`;
export const INITIATIVE_KEY = `${ID}/initiative`;
export const TURN_KEY = `${ID}/turn`;
export const CHANNEL = `${ID}/events`;
export const STATBLOCK_POPOVER_ID = `${ID}/popover/statblock`;
export const LIBRARY_POPOVER_ID = `${ID}/popover/library`;
export const LIBRARY_KEY = `${ID}/library`;
export const MAX_LIBRARY_ENTRIES = 64;
export const LAST_CHARACTER_KEY = `${ID}/last-character`;
export const HISTORY_KEY = `${ID}/history`;
export const EMPTY_TURN = Object.freeze({ active: false, round: 0, currentId: null });
export const STATBLOCK_URL = new URL("../statblock.html", import.meta.url).href;
const APPLIED_KEY = `${ID}/applied`;
const LEGACY_OPS_KEY = `${SHEET_KEY}/ops`;
const OVERLAY_KEY = `${ID}/overlay`;
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const int = (v, fallback, min, max) => {
  const n = typeof v === "string" && !v.trim() ? NaN : Number(v);
  return Number.isFinite(n) ? clamp(Math.trunc(n), min, max) : fallback;
};
const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const warn = (...args) => console.warn("[ArcaneArena]", ...args);
const getRole = async () => {
  try { return (await OBR?.player?.getRole?.()) ?? "PLAYER"; } catch { return "PLAYER"; }
};
const notify = (text, variant = "DEFAULT") => {
  try { const p = OBR?.notification?.show?.(text, variant); p?.catch?.(() => {}); } catch {}
};
const syncTheme = async () => {
  try {
    const t = await OBR?.theme?.getTheme?.();
    if (t) document.body.classList.toggle("light", t.mode === "LIGHT");
  } catch {}
};
const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
function injectStyles(id, css) {
  if (typeof document === "undefined" || $(id)) return;
  const style = document.createElement("style");
  style.id = id;
  style.textContent = css;
  document.head.appendChild(style);
}
// ------------------------------- dice
export function parseDice(expression) {
  const text = String(expression ?? "").replace(/\s+/g, "").toLowerCase();
  if (!text || text.length > 80) return null;
  const terms = [];
  let diceCount = 0;
  let i = 0;
  while (i < text.length) {
    if (terms.length >= 12) return null;
    let sign = 1;
    if (text[i] === "+" || text[i] === "-") {
      sign = text[i++] === "-" ? -1 : 1;
    } else if (i !== 0) return null;
    const m = /^(?:(\d*)d(\d+)|(\d+))/.exec(text.slice(i));
    if (!m) return null;
    i += m[0].length;
    if (m[3] !== undefined) {
      const value = Number(m[3]);
      if (!Number.isSafeInteger(value) || value > 999999) return null;
      terms.push({ sign, value });
      continue;
    }
    const count = m[1] === "" ? 1 : Number(m[1]);
    const sides = Number(m[2]);
    if (!Number.isInteger(count) || count < 1 || count > 100) return null;
    if (!Number.isInteger(sides) || sides < 2 || sides > 1000) return null;
    if ((diceCount += count) > 200) return null;
    terms.push({ sign, count, sides });
  }
  return terms.length ? terms : null;
}
export const rollDie = (sides) => Math.floor(Math.random() * sides) + 1;
export function rollD20(mode = "normal") {
  const safeMode = ["normal", "advantage", "disadvantage"].includes(mode) ? mode : "normal";
  const rolls = [rollDie(20)];
  if (safeMode !== "normal") rolls.push(rollDie(20));
  const kept = safeMode === "advantage" ? Math.max(...rolls)
    : safeMode === "disadvantage" ? Math.min(...rolls) : rolls[0];
  return { kept, rolls, mode: safeMode };
}
export function rollDamage(expression, critical = false) {
  const terms = parseDice(expression);
  if (!terms) throw new Error(`Invalid dice expression: ${expression}`);
  let total = 0;
  const details = terms.map((t) => {
    const sign = t.sign < 0 ? "-" : "+";
    if (t.sides === undefined) {
      total += t.sign * t.value;
      return `${sign}${t.value}`;
    }
    const count = t.count * (critical ? 2 : 1);
    const rolls = Array.from({ length: count }, () => rollDie(t.sides));
    total += t.sign * rolls.reduce((a, b) => a + b, 0);
    return `${sign}${count}d${t.sides} [${rolls.join(",")}]`;
  });
  return { total: Math.max(0, total), detail: details.join(" ").replace(/^\+/, "") || "0" };
}
export function formatMod(value) {
  const n = Math.trunc(Number(value) || 0);
  return n >= 0 ? `+${n}` : String(n);
}
// ------------------------------- sheet model
/** D&D 5e ability scores, in the classic sheet order. */
export const ABILITIES = Object.freeze([
  { key: "str", label: "STR", name: "Strength" },
  { key: "dex", label: "DEX", name: "Dexterity" },
  { key: "con", label: "CON", name: "Constitution" },
  { key: "int", label: "INT", name: "Intelligence" },
  { key: "wis", label: "WIS", name: "Wisdom" },
  { key: "cha", label: "CHA", name: "Charisma" },
]);
export const ABILITY_KEYS = Object.freeze(ABILITIES.map((a) => a.key));
export const abilityModifier = (score) => Math.floor((int(score, 10, 1, 30) - 10) / 2);
export const proficiencyBonus = (level) => Math.floor((int(level, 1, 1, 20) - 1) / 4) + 2;
export function defaultStats() {
  return { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
}
function normalizeStats(input) {
  const src = isPlainObject(input) ? input : {};
  const stats = {};
  for (const key of ABILITY_KEYS) {
    // Accept full names and short keys in any casing: { strength: 16 }, { STR: 16 }.
    const label = ABILITIES.find((a) => a.key === key);
    const raw = src[key] ?? src[key.toUpperCase()] ?? src[label.name] ?? src[label.name.toLowerCase()];
    stats[key] = int(raw, 10, 1, 30);
  }
  return stats;
}
const shortText = (value, max = 40) => String(value ?? "").trim().replace(/\s+/g, " ").slice(0, max);
/** Optional, user-facing character details. Empty strings are omitted from exports by the caller. */
function normalizeTags(src) {
  const type = String(src.type ?? "pc");
  if (!["pc", "npc"].includes(type)) throw new Error("Character type must be 'pc' or 'npc'.");
  return {
    ...(type === "pc" ? { level: int(src.level ?? src.characterLevel, 1, 1, 20) } : {}),
    type,
    className: shortText(src.className ?? src.class),
    ancestry: shortText(src.ancestry ?? src.race ?? src.species),
    background: shortText(src.background),
    speed: int(src.speed ?? src.speedFt ?? src.movement, 30, 0, 120),
  };
}
/** Parse a user-provided ability reference into a canonical ability key (or null). */
function statKey(value) {
  const key = String(value ?? "").trim().toLowerCase();
  if (!key || ["none", "manual", "flat", "-"].includes(key)) return null;
  const full = ABILITIES.find((a) => a.name.toLowerCase() === key);
  return ABILITY_KEYS.includes(key) ? key : full?.key ?? null;
}
export function defaultSheet(name = "New Character") {
  return {
    version: 1,
    name: String(name || "New Character").slice(0, 48),
    type: "pc",
    level: 1, className: "", ancestry: "", background: "", speed: 30,
    maxHp: 10, hp: 10, tempHp: 0, ac: 10,
    initiativeBonus: 0, stats: defaultStats(),
    playersSeeStats: true, playersSeeHpBar: true, attacks: [],
  };
}
function damagePart(v) {
  if (typeof v === "number" || typeof v === "string") return String(v).trim();
  if (!v || typeof v !== "object") return "";
  const formula = String(v.dice ?? v.formula ?? v.expression ?? v.damage ?? "").trim();
  const bonus = int(v.bonus ?? v.mod ?? 0, 0, -999, 999);
  return !formula ? String(bonus) : `${formula}${bonus > 0 ? "+" : ""}${bonus || ""}`;
}
export function normalizeAttack(input, index = 0) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const oldKind = String(input.kind ?? input.type ?? "attack").toLowerCase();
  const kind = oldKind === "heal" ? "heal" : oldKind === "save" || oldKind === "manual" ? "manual" : "attack";
  const rawDamage = input.damage ?? input.damageFormula ?? input.dice ?? input.formula ?? (kind === "heal" ? "1d8" : "1");
  let damage = (Array.isArray(rawDamage) ? rawDamage : [rawDamage])
    .map(damagePart).filter(Boolean).join("+").replace(/\+-/g, "-") || "1";
  let notes = String(input.notes ?? input.description ?? "").slice(0, 160);
  if (!parseDice(damage)) {
    const m = /^([+-]?(?:\d*d\d+|\d+)(?:\s*[+-]\s*(?:\d*d\d+|\d+))*)\s+([a-z].*)$/i.exec(damage.trim());
    if (m && parseDice(m[1])) {
      damage = m[1].replace(/\s+/g, "");
      if (!notes) notes = m[2].trim().slice(0, 160);
    } else return null;
  }
  if (oldKind === "save" && input.save && !notes) {
    const { ability = "dex", dc, halfOnSuccess } = input.save;
    notes = `${String(ability).toUpperCase()} save DC ${int(dc, 13, 1, 40)}${halfOnSuccess ? "; half damage on success" : ""}`;
  }
  // Legacy `range` field -> notes (keeps round-trip stable, no extra field).
  if (input.range && !/range:/i.test(notes)) {
    notes = (notes ? `${notes}; ` : "") + `Range: ${String(input.range).slice(0, 40)}`;
    notes = notes.slice(0, 160);
  }
  const rawHit = input.toHit === null || input.autoHit === true
    ? null : input.toHit ?? input.attackBonus ?? input.hit ?? input.modifier ?? 0;
  const attackStat = statKey(input.attackStat ?? input.attackAbility);
  const damageStat = statKey(input.damageStat ?? input.damageAbility ?? input.damageModifier);
  const proficient = input.proficient === true || input.proficiency === true || input.proficient === "true";
  // Choosing an attack ability or proficiency means this attack rolls; a blank
  // manual bonus then counts as +0 instead of silently becoming auto-hit.
  const rolls = rawHit !== null || attackStat !== null || proficient;
  return {
    id: String(input.id ?? `attack-${index + 1}`).slice(0, 48),
    name: String(input.name ?? input.attackName ?? input.title ?? `Attack ${index + 1}`).slice(0, 40),
    kind,
    toHit: kind === "attack" && rolls ? int(rawHit, 0, -20, 40) : null,
    // Which ability feeds the attack roll / damage, and whether proficiency is
    // added to the attack roll. `toHit` stays the manual/extra flat bonus.
    attackStat,
    damageStat,
    proficient,
    damage, notes,
  };
}
/**
 * Resolve an action's numbers against its sheet: chosen ability modifier plus
 * proficiency (attack only), and the damage expression with the damage
 * ability's modifier appended. Pure; a legacy action with no stats is unchanged.
 */
export function actionRoll(sheet, attack) {
  const modFor = (key) => key ? abilityModifier(sheet.stats?.[key] ?? 10) : 0;
  const prof = sheet.type === "npc" ? 0 : proficiencyBonus(sheet.level ?? 1);
  const auto = attack.toHit === null && !attack.attackStat && !attack.proficient;
  const baseToHit = attack.toHit ?? 0;
  const toHit = attack.kind !== "attack" || auto ? null
    : attack.attackStat ? modFor(attack.attackStat) + (attack.proficient ? prof : 0) + baseToHit
    : baseToHit + (attack.proficient ? prof : 0);
  const damageMod = modFor(attack.damageStat);
  const damage = damageMod ? `${attack.damage}${damageMod > 0 ? "+" : ""}${damageMod}` : attack.damage;
  return {
    toHit,
    damage,
    attackStat: attack.attackStat ?? null,
    damageStat: attack.damageStat ?? null,
    proficient: Boolean(attack.proficient),
    damageMod,
  };
}
export function normalizeSheet(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A character sheet must be an object");
  }
  const src = (input.sheet && typeof input.sheet === "object" && !Array.isArray(input.sheet) && input.sheet)
    || (input.character && typeof input.character === "object" && !Array.isArray(input.character) && input.character)
    || input;
  const maxHp = int(src.maxHp ?? src.hpMax ?? src.hitPoints?.max, 10, 1, 9999);
  const hpRaw = int(src.hp ?? src.currentHp ?? src.hitPoints?.current, maxHp, 0, 9999);
  const attacksRaw = Array.isArray(src.attacks) ? src.attacks : Array.isArray(src.actions) ? src.actions : [];
  const vis = src.playersSeeStats ?? src.playersSeeHpBar;
  const playersSeeStats = typeof vis === "boolean" ? vis : String(src.sheetType || "").toLowerCase() !== "npc";
  // Keep keys this version does not model (older sheets keep their data), but drop
  // aliases consumed above so they are not duplicated under a second name.
  // `abilities` is deliberately kept: older sheets stored scores under it, and
  // `stats` is the canonical key from now on.
  const legacy = { ...src };
  for (const key of ["sheet", "character", "name", "characterName", "maxHp", "hpMax", "hitPoints", "hp",
    "currentHp", "tempHp", "temp", "ac", "armorClass", "initiativeBonus", "initiative", "attacks", "actions",
    "playersSeeStats", "playersSeeHpBar", "sheetType", "level", "characterLevel", "className", "class",
    "ancestry", "race", "species", "background", "speed", "speedFt", "movement", "stats", "version", "type"])
    delete legacy[key];
  return {
    version: 1,
    ...legacy,
    name: String(src.name ?? src.characterName ?? "Unnamed").slice(0, 48) || "Unnamed",
    ...normalizeTags(src),
    maxHp, hp: Math.min(hpRaw, maxHp),
    tempHp: int(src.tempHp ?? src.temp, 0, 0, 999),
    ac: int(src.ac ?? src.armorClass, 10, 0, 60),
    initiativeBonus: int(src.initiativeBonus ?? src.initiative, 0, -20, 20),
    stats: normalizeStats(src.stats ?? src.abilities),
    playersSeeStats, playersSeeHpBar: playersSeeStats,
    attacks: attacksRaw.map(normalizeAttack).filter(Boolean).slice(0, 32),
  };
}
export function exportSheetJson(sheet) {
  const s = normalizeSheet(sheet);
  const tags = {};
  if (s.className) tags.className = s.className;
  if (s.ancestry) tags.ancestry = s.ancestry;
  if (s.background) tags.background = s.background;
  return JSON.stringify({
    version: 1, name: s.name, type: s.type, ...(s.type === "pc" ? { level: s.level } : {}), ...tags, speed: s.speed,
    maxHp: s.maxHp, hp: s.hp, tempHp: s.tempHp,
    ac: s.ac, initiativeBonus: s.initiativeBonus,
    stats: { ...s.stats },
    playersSeeStats: s.playersSeeStats,
    attacks: s.attacks.map((a) => ({
      name: a.name, kind: a.kind, toHit: a.kind === "attack" ? a.toHit : null,
      ...(a.attackStat ? { attackStat: a.attackStat } : {}),
      ...(a.damageStat ? { damageStat: a.damageStat } : {}),
      ...(a.proficient ? { proficient: true } : {}),
      damage: a.damage, ...(a.notes ? { notes: a.notes } : {}),
    })),
  }, null, 2);
}
export function parseSheetJson(raw) {
  let text = String(raw ?? "").trim();
  if (!text) throw new Error("Paste character JSON first.");
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fence) text = fence[1].trim();
  let parsed;
  try { parsed = JSON.parse(text); } catch {
    const start = text.indexOf("{"), end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try { parsed = JSON.parse(text.slice(start, end + 1)); }
      catch { throw new Error("Invalid JSON. Check syntax and try again."); }
    } else throw new Error("Invalid JSON. Check syntax and try again.");
  }
  return normalizeSheet(parsed);
}
export function buildAiPrompt(characterHint = "") {
  const target = String(characterHint || "").trim() || "[PASTE STATBLOCK, CLASS/LEVEL, OR DESCRIPTION HERE]";
  return `Convert the following D&D 5e character or monster into a single valid JSON object for Arcane Arena.
Return ONLY raw JSON (no markdown commentary).
Schema:
{
  "version": 1,
  "name": "string (max 48 chars)",
  "type": "pc",
  "level": 1,
  "className": "Fighter",
  "ancestry": "Human",
  "background": "Soldier",
  "speed": 30,
  "maxHp": 10,
  "hp": 10,
  "tempHp": 0,
  "ac": 10,
  "initiativeBonus": 0,
  "stats": { "str": 10, "dex": 10, "con": 10, "int": 10, "wis": 10, "cha": 10 },
  "playersSeeStats": true,
  "attacks": [
    {
      "name": "string (max 40 chars)",
      "kind": "attack | heal | manual",
      "toHit": 5,
      "attackStat": "str",
      "damageStat": "str",
      "proficient": true,
      "damage": "1d8+3",
      "notes": "optional string (max 160 chars)"
    }
  ]
}
Rules:
- "type" is "pc" or "npc". PCs have a level (1-20) and proficiency bonus. NPCs have no level and no proficiency bonus.
- "level" is 1-20 (pc only), "speed" is feet per round (0-120). "className", "ancestry", "background" are optional free text.
- "stats" are the six ability scores (1-30). Modifiers and proficiency bonus are derived, never stored separately.
- "playersSeeStats": true for PCs/allies, false for hidden enemy/NPC stats.
- "attacks" (up to 32 items):
  - Use kind "attack" for attack rolls with integer "toHit", or "toHit": null for auto-hit (e.g., Magic Missile).
  - Use kind "heal" for healing spells/abilities with "toHit": null.
  - Use kind "manual" for saving throws, AoEs, multiattack notes, conditions, or homebrew/edge-case rules, with "toHit": null, "damage": "1" (or roll formula), and details in "notes".
  - "attackStat" is the ability key (str/dex/con/int/wis/cha) added to the attack roll; omit or null for a flat bonus.
  - "damageStat" is the ability key added to damage; omit or null for no damage modifier.
  - "proficient": true adds proficiency bonus to the attack roll (attack kind only, pc type only; NPCs never add proficiency).
- "damage" MUST be a pure dice/integer formula using + or - only (e.g., "1d8+4", "2d6+3+1d6", "10"). Put damage types, save DCs, ranges, and riders in "notes".
Example:
{
  "version": 1,
  "name": "Aelar Voss",
  "maxHp": 38,
  "hp": 38,
  "tempHp": 0,
  "ac": 16,
  "initiativeBonus": 3,
  "playersSeeStats": true,
  "attacks": [
    { "name": "Longsword", "kind": "attack", "toHit": 6, "attackStat": "str", "damageStat": "str", "proficient": true, "damage": "1d8+3", "notes": "Slashing; 1d10+3 versatile" },
    { "name": "Fireball (DC 14)", "kind": "manual", "toHit": null, "damage": "8d6", "notes": "DEX save DC 14, 20ft radius, half on save" },
    { "name": "Healing Word", "kind": "heal", "toHit": null, "damage": "1d4+3", "notes": "Bonus action, 60ft" }
  ]
}
Character / Monster to convert:
${target}`;
}
export function sheetFromItem(item) {
  const raw = item?.metadata?.[SHEET_KEY];
  if (!raw || typeof raw !== "object") return null;
  try { return normalizeSheet(raw); } catch { return null; }
}
/** Layers that hold statblock-capable tokens — the same rule the context menu filters on. */
export const TOKEN_LAYERS = Object.freeze(["CHARACTER", "MOUNT"]);
/**
 * A token is an unattached image on the CHARACTER or MOUNT layer, or any image
 * that already carries a sheet (so older sheets stay reachable). Owlbear keeps
 * maps on MAP, props on PROP and drawings on DRAWING; those are never listed as
 * characters, given HP bars, added to initiative, or accepted as write targets.
 */
export function isToken(item) {
  if (!isImage(item) || item.attachedTo) return false;
  return TOKEN_LAYERS.includes(item.layer) || Boolean(sheetFromItem(item));
}
export function applyDamage(sheet, amount) {
  const total = int(amount, 0, 0, 999999);
  const hpBefore = sheet.hp, tempBefore = sheet.tempHp;
  const absorbed = Math.min(tempBefore, total);
  sheet.tempHp -= absorbed;
  sheet.hp = Math.max(0, hpBefore - (total - absorbed));
  return { total, absorbed, dealt: hpBefore - sheet.hp, hpBefore, hpAfter: sheet.hp,
    tempBefore, tempAfter: sheet.tempHp, downed: hpBefore > 0 && sheet.hp === 0 };
}
export function applyHealing(sheet, amount) {
  const before = sheet.hp;
  sheet.hp = Math.min(sheet.maxHp, before + int(amount, 0, 0, 999999));
  return sheet.hp - before;
}
const MUTABLE_FIELDS = new Set([
  "name", "level", "className", "ancestry", "background", "speed",
  "maxHp", "hp", "tempHp", "ac", "initiativeBonus", "stats",
  "playersSeeStats", "playersSeeHpBar", "attacks",
]);
/** Whitelist ops at every boundary (direct call + broadcast). Drops zero deltas. */
export function sanitizeOps(ops) {
  if (!Array.isArray(ops)) return [];
  const out = [];
  for (const op of ops) {
    if (!isPlainObject(op)) continue;
    if (op.op === "remove") out.push({ op: "remove" });
    else if (op.op === "replace" && isPlainObject(op.sheet)) out.push({ op: "replace", sheet: op.sheet });
    else if (op.op === "damage" || op.op === "heal") {
      const n = int(op.n ?? op.amount, 0, 0, 999999);
      if (n > 0) out.push({ op: op.op, n });
    } else if (op.op === "set" && MUTABLE_FIELDS.has(op.field)) {
      const v = op.value;
      if (v === undefined || typeof v === "function") continue;
      if (op.field === "attacks") { if (Array.isArray(v)) out.push({ op: "set", field: "attacks", value: v }); }
      else if (["name", "className", "ancestry", "background"].includes(op.field)) {
        if (typeof v === "string" || typeof v === "number") out.push({ op: "set", field: op.field, value: String(v) });
      } else if (op.field === "playersSeeStats" || op.field === "playersSeeHpBar") {
        if (typeof v === "boolean") out.push({ op: "set", field: op.field, value: v });
      } else if (op.field === "stats") { if (isPlainObject(v)) out.push({ op: "set", field: "stats", value: normalizeStats(v) }); }
      else if (typeof v === "number" || typeof v === "string") out.push({ op: "set", field: op.field, value: v });
    }
  }
  return out;
}
export function applySheetOps(current, ops) {
  let sheet = normalizeSheet(current);
  for (const op of sanitizeOps(ops)) {
    if (op.op === "replace") sheet = normalizeSheet({ ...sheet, ...op.sheet });
    else if (op.op === "damage") applyDamage(sheet, op.n);
    else if (op.op === "heal") applyHealing(sheet, op.n);
    else if (op.op === "set") sheet = normalizeSheet({ ...sheet, [op.field]: op.value });
    // "remove" is handled by applySheetRequest, not by this pure helper.
  }
  return sheet;
}
// ------------------------------- action-line format
export function parseActionLines(text) {
  const attacks = [];
  for (const [i, src] of String(text || "").split(/\r?\n/).entries()) {
    const line = src.trim();
    if (!line || line.startsWith("#")) continue;
    const cols = line.split("|").map((s) => s.trim());
    const name = cols[0];
    const kind = String(cols[1] || "attack").toLowerCase();
    const mod = cols[2] || "";
    const damage = cols[3] || (kind === "attack" ? "" : mod);
    // New columns: attackStat | damageStat | proficient | notes.
    // Old lines have 5 columns (… | notes); detect by column count.
    let attackStat = null, damageStat = null, proficient = false, notesStart = 4;
    if (cols.length >= 8) {
      attackStat = statKey(cols[4]) || null;
      damageStat = statKey(cols[5]) || null;
      proficient = String(cols[6] || "").toLowerCase() === "true";
      notesStart = 7;
    }
    const notes = cols.slice(notesStart).join(" | ");
    if (!name || !["attack", "heal", "manual"].includes(kind)) throw new Error(`Line ${i + 1}: use attack, heal, or manual.`);
    if (!parseDice(damage)) throw new Error(`Line ${i + 1}: invalid damage dice.`);
    let toHit = null;
    if (kind === "attack" && mod.toLowerCase() !== "auto") {
      if (!/^[+-]?\d+$/.test(mod)) throw new Error(`Line ${i + 1}: enter a hit bonus or "auto".`);
      toHit = clamp(Number.parseInt(mod, 10), -20, 40);
    }
    if (attacks.length >= 32) throw new Error("A sheet can have at most 32 actions.");
    attacks.push({ id: `attack-${attacks.length + 1}`, name: name.slice(0, 40), kind, toHit, attackStat, damageStat, proficient, damage: damage.trim(), notes: notes.slice(0, 160) });
  }
  return attacks;
}
export function formatActionLines(attacks) {
  return (attacks || []).map((a) => {
    const mod = a.kind === "attack" ? (a.toHit === null ? "auto" : formatMod(a.toHit)) : "";
    const name = String(a.name || "Action").replace(/\|/g, "/");
    const attackStat = String(a.attackStat || "").replace(/\|/g, "/");
    const damageStat = String(a.damageStat || "").replace(/\|/g, "/");
    const proficient = a.proficient === true ? "true" : "";
    const extra = String(a.notes || "").replace(/\|/g, "/");
    return `${name} | ${a.kind} | ${mod} | ${a.damage} | ${attackStat} | ${damageStat} | ${proficient} | ${extra}`;
  }).join("\n");
}
export function formatDamageParts(parts) {
  return (parts || []).map((part, index) => {
    const sign = Number(part.sign) < 0 ? "-" : index === 0 ? "" : "+";
    return `${sign}${part.expression}`;
  }).join("");
}
// ------------------------------- pure turn-order model
export function readTurn(metadata) {
  const t = metadata?.[TURN_KEY];
  if (!t || typeof t !== "object") return { ...EMPTY_TURN };
  return {
    active: Boolean(t.active),
    round: clamp(Math.trunc(Number(t.round) || 0), 0, 1_000_000),
    currentId: typeof t.currentId === "string" ? t.currentId : null,
  };
}
export function advance(turn, order, direction = 1) {
  if (!order.length) return { ...EMPTY_TURN };
  const idx = order.findIndex((e) => e.id === turn.currentId);
  let round = Math.max(1, turn.round || 1);
  if (idx < 0) return { active: true, round, currentId: order[0].id };
  let next = idx + direction;
  if (next >= order.length) { next = 0; round += 1; }
  else if (next < 0) { next = order.length - 1; round = Math.max(1, round - 1); }
  return { active: true, round, currentId: order[next].id };
}
// ------------------------------- GM mutation queue (anti-desync)
let gmQueue = Promise.resolve();
function enqueueGm(task) {
  const result = gmQueue.then(task, task);
  gmQueue = result.then(() => {}, () => {});
  return result;
}
// ------------------------------- sheet store
const newRequestId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
export async function mutateSheet(tokenId, ops, { label = "" } = {}) {
  const cleanOps = sanitizeOps(ops);
  if (typeof tokenId !== "string" || !tokenId || !cleanOps.length) return { status: "none" };
  const requestId = newRequestId();
  const by = await playerId();
  if ((await getRole()) === "GM") return applySheetRequest({ tokenId, ops: cleanOps, requestId, by, label });
  if (!OBR?.broadcast?.sendMessage) return { status: "error", error: new Error("Owlbear SDK not loaded") };
  try {
    await OBR.broadcast.sendMessage(CHANNEL, { type: "sheet-op", tokenId, ops: cleanOps, requestId, by, label }, { destination: "REMOTE" });
    return { status: "pending" };
  } catch (error) { return { status: "error", error }; }
}
export async function applySheetRequest(request) {
  const tokenId = request?.tokenId;
  const ops = sanitizeOps(request?.ops);
  if (typeof tokenId !== "string" || !tokenId || !ops.length) return { status: "none" };
  if ((await getRole()) !== "GM") return { status: "denied" };
  return enqueueGm(() => applySheetRequestInner({
    tokenId, ops, requestId: request?.requestId,
    by: typeof request?.by === "string" ? request.by : "",
    label: typeof request?.label === "string" ? request.label : "",
  }));
}
async function applySheetRequestInner({ tokenId, ops, requestId, by = "", label = "" }) {
  const id = typeof requestId === "string" && requestId && requestId.length <= 80 ? requestId : newRequestId();
  let found = false, changed = false, step = null;
  try {
    await OBR.scene.items.updateItems(
      (item) => item.id === tokenId && isToken(item),
      (drafts) => {
        found = false; changed = false; step = null; // reset in case SDK retries the callback
        for (const draft of drafts) {
          found = true;
          const meta = (draft.metadata ||= {});
          delete meta[LEGACY_OPS_KEY];
          const done = Array.isArray(meta[APPLIED_KEY]) ? meta[APPLIED_KEY].filter((x) => typeof x === "string") : [];
          if (done.includes(id)) continue; // idempotent: duplicate delivery is a no-op
          const before = sheetFromItem(draft);
          let sheet = before;
          for (const op of ops) {
            if (op.op === "remove") {
              if (sheet) { delete meta[SHEET_KEY]; sheet = null; changed = true; }
            } else {
              if (!sheet && op.op === "replace") sheet = defaultSheet(draft.name || draft.text?.plainText || "New Character");
              if (!sheet) continue;
              sheet = applySheetOps(sheet, [op]); // re-reads current sheet inside updateItems
              changed = true;
            }
          }
          if (sheet) meta[SHEET_KEY] = sheet; else delete meta[SHEET_KEY];
          meta[APPLIED_KEY] = [...done, id].slice(-32);
          step = sheetHistoryEntry({ id: newRequestId(), by, label, tokenId, name: tokenName(draft, before), ops, before, after: sheet });
        }
      }
    );
  } catch (error) { return { status: "error", error }; }
  if (step) await recordHistory(step); // best effort: a failed history write never fails the op
  return { status: found && changed ? "applied" : "none" };
}
export async function getItem(tokenId) {
  try {
    const items = await OBR?.scene?.items?.getItems?.((i) => i.id === tokenId);
    return items?.[0] || null;
  } catch { return null; }
}
// ------------------------------- undo history
// Every GM-applied change (sheet ops, initiative ops, the turn pointer) leaves
// one undo step in scene metadata, so any client can ask for "the last thing
// that happened" and the GM can take it back. Steps stay small: an HP change
// keeps only the before/after numbers, a statblock edit keeps the previous
// sheet plus a signature of the result, initiative and turn steps keep the
// before/after values. Pure helpers first; the GM-side calls sit at the end.
export const MAX_HISTORY_ENTRIES = 20;
// Owlbear documents 16 kB for metadata; keep the history well inside that so it
// never crowds out the turn pointer or another extension's keys.
export const MAX_HISTORY_BYTES = 8 * 1024;
/** Stable JSON text: object keys in sorted order, so two equal sheets compare equal. */
const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
};
const sameValue = (a, b) => canonical(a) === canonical(b);
/** Short content hash, used to check that a sheet is still exactly as an undo step left it. */
const signature = (value) => {
  const text = canonical(value);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
};
/** Label for a sheet request that did not bring its own. */
export function describeSheetOps(ops, name = "Token", hadSheet = true) {
  const list = Array.isArray(ops) ? ops : [];
  const kinds = new Set(list.map((op) => op?.op));
  if (kinds.has("remove")) return `${name}: statblock removed`;
  if (kinds.has("replace")) return `${name}: statblock ${hadSheet ? "replaced" : "added"}`;
  const sum = (kind) => list.reduce((n, op) => n + (op?.op === kind ? int(op.n, 0, 0, 999999) : 0), 0);
  const damage = sum("damage"), heal = sum("heal");
  if (kinds.size === 1 && damage) return `${name} took ${damage} damage`;
  if (kinds.size === 1 && heal) return `${name} healed ${heal}`;
  return `${name}: statblock edited`;
}
/**
 * The undo step for one sheet request, or null when the request changed
 * nothing. `before` / `after` are the normalized sheet (or null) around it.
 */
export function sheetHistoryEntry({ id, by = "", label = "", tokenId, name = "", ops = [], before = null, after = null }) {
  if (!tokenId || sameValue(before, after)) return null;
  const base = { id, by, label: shortText(label || describeSheetOps(ops, name, Boolean(before)), 96), tokenId };
  if (before && after && ops.length && ops.every((op) => op.op === "damage" || op.op === "heal")) {
    return { ...base, kind: "hp", hp: [before.hp, after.hp], temp: [before.tempHp, after.tempHp] };
  }
  return { ...base, kind: "edit", before, afterSig: signature(after) };
}
/** The undo step for one initiative request; `items` are the tokens it touched. */
export function initiativeHistoryEntry({ id, by = "", action, items = [] }) {
  const changed = items.filter((item) => item && item.before !== item.after);
  if (!changed.length) return null;
  const names = changed.map((item) => item.name).join(", ");
  const label = action === "add" ? `Added to initiative: ${names}`
    : action === "remove" ? `Removed from initiative: ${names}`
    : changed.map((item) => item.before === null ? `Added ${item.name} to initiative at ${item.after}`
      : `Initiative: ${item.name} ${item.before} → ${item.after}`).join(", ");
  return {
    id, by, kind: "initiative", label: shortText(label, 96),
    items: changed.map((item) => ({ id: item.id, before: item.before, after: item.after })),
  };
}
/** Label for a turn-pointer change, e.g. "Turn: Thorin → Goblin (round 2)". */
export function describeTurnOp(action, before, after, order = []) {
  const nameOf = (id) => order.find((entry) => entry.id === id)?.name ?? "someone";
  if (action === "start") return after.active ? `Combat started: ${nameOf(after.currentId)} first` : "Combat started";
  if (action === "end") return "Combat ended";
  if (!after.active) return action === "previous" ? "Previous turn" : "Next turn";
  const from = before.active && before.currentId !== after.currentId ? `${nameOf(before.currentId)} → ` : "";
  const round = after.round !== before.round ? ` (round ${after.round})` : "";
  return `Turn: ${from}${nameOf(after.currentId)}${round}`;
}
/** The undo step for a turn-pointer change, or null when the pointer did not move. */
export function turnHistoryEntry({ id, by = "", label = "Turn changed", before, after }) {
  if (sameValue(before, after)) return null;
  return { id, by, kind: "turn", label: shortText(label, 96), before: { ...before }, after: { ...after } };
}
/** Validate one stored step; anything malformed is dropped rather than trusted. */
function normalizeHistoryEntry(entry) {
  if (!isPlainObject(entry) || typeof entry.id !== "string" || !entry.id || entry.id.length > 80) return null;
  const base = { id: entry.id, by: typeof entry.by === "string" ? entry.by.slice(0, 80) : "", label: shortText(entry.label, 96) };
  if (entry.kind === "hp") {
    const pair = (p) => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 999999);
    if (typeof entry.tokenId !== "string" || !entry.tokenId || !pair(entry.hp) || !pair(entry.temp)) return null;
    return { ...base, kind: "hp", tokenId: entry.tokenId, hp: [...entry.hp], temp: [...entry.temp] };
  }
  if (entry.kind === "edit") {
    if (typeof entry.tokenId !== "string" || !entry.tokenId || typeof entry.afterSig !== "string" || !entry.afterSig) return null;
    let before = null;
    if (entry.before !== null) {
      try { before = normalizeSheet(entry.before); } catch { return null; }
    }
    return { ...base, kind: "edit", tokenId: entry.tokenId, before, afterSig: entry.afterSig };
  }
  if (entry.kind === "initiative") {
    if (!Array.isArray(entry.items) || !entry.items.length) return null;
    const items = [];
    for (const item of entry.items) {
      const isValue = (v) => v === null || (typeof v === "number" && Number.isFinite(v));
      if (!isPlainObject(item) || typeof item.id !== "string" || !item.id || !isValue(item.before) || !isValue(item.after)) return null;
      items.push({ id: item.id, before: item.before, after: item.after });
    }
    return { ...base, kind: "initiative", items };
  }
  if (entry.kind === "turn") {
    if (!isPlainObject(entry.before) || !isPlainObject(entry.after)) return null;
    return { ...base, kind: "turn", before: readTurn({ [TURN_KEY]: entry.before }), after: readTurn({ [TURN_KEY]: entry.after }) };
  }
  return null;
}
/** The undo history held in scene metadata (a history object is accepted too). */
export function readHistory(metadata) {
  const raw = isPlainObject(metadata?.[HISTORY_KEY]) ? metadata[HISTORY_KEY]
    : isPlainObject(metadata) && Array.isArray(metadata.entries) ? metadata : null;
  const entries = [];
  for (const entry of Array.isArray(raw?.entries) ? raw.entries : []) {
    const clean = normalizeHistoryEntry(entry);
    if (clean && !entries.some((existing) => existing.id === clean.id)) entries.push(clean);
  }
  return { version: 1, entries: entries.slice(-MAX_HISTORY_ENTRIES) };
}
const historyBytes = (entries) => JSON.stringify({ version: 1, entries }).length;
/** Append a step, dropping the oldest until it fits the count and size budget. */
export function pushHistory(history, entry) {
  const current = readHistory(history).entries;
  const clean = normalizeHistoryEntry(entry);
  if (!clean) return { version: 1, entries: current };
  const entries = [...current, clean];
  while (entries.length > 1 && (entries.length > MAX_HISTORY_ENTRIES || historyBytes(entries) > MAX_HISTORY_BYTES)) entries.shift();
  // A single step larger than the whole budget is not recorded at all.
  return { version: 1, entries: historyBytes(entries) > MAX_HISTORY_BYTES ? current : entries };
}
export function dropHistoryEntry(history, id) {
  return { version: 1, entries: readHistory(history).entries.filter((entry) => entry.id !== id) };
}
/**
 * Which step a request reverts: the newest one, or — for a client that may only
 * take back its own actions — the newest one it made itself.
 */
export function pickUndoEntry(history, { by = "", any = false } = {}) {
  const entries = readHistory(history).entries;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (any || (by && entries[i].by === by)) return { entry: entries[i], index: i };
  }
  return null;
}
/**
 * How to take a sheet step back on the token's current sheet: `{ ops }` to
 * apply (possibly none, when it is already back), `{ ops: [], remove: true }`
 * to drop a sheet the step created, or null when the token has moved on.
 *
 * An HP step gives back exactly what it took (or takes back what it healed), so
 * it still works when other hits landed in between; a statblock step restores
 * the previous sheet only while the token is still exactly as the step left it.
 */
export function planSheetUndo(entry, current) {
  if (entry?.kind === "hp") {
    if (!current) return null; // the token lost its sheet: nothing to give back
    const [hpBefore, hpAfter] = entry.hp, [tempBefore, tempAfter] = entry.temp;
    if (current.hp === hpBefore && current.tempHp === tempBefore) return { ops: [] }; // already taken back
    const hp = clamp(current.hp - (hpAfter - hpBefore), 0, current.maxHp);
    const tempHp = clamp(current.tempHp - (tempAfter - tempBefore), 0, 999);
    const ops = [];
    if (hp !== current.hp) ops.push({ op: "set", field: "hp", value: hp });
    if (tempHp !== current.tempHp) ops.push({ op: "set", field: "tempHp", value: tempHp });
    return ops.length ? { ops } : null;
  }
  if (entry?.kind === "edit") {
    const now = signature(current ?? null);
    if (now === signature(entry.before)) return { ops: [] }; // already taken back
    if (now !== entry.afterSig) return null; // changed since: do not overwrite it
    return entry.before ? { ops: [{ op: "replace", sheet: entry.before }] } : { ops: [], remove: true };
  }
  return null;
}
/**
 * Initiative values to restore for a step, given each touched token's current
 * value (`null` when it is not in initiative). An empty list means it is
 * already back; null means a token left the scene or moved on since.
 */
export function planInitiativeUndo(entry, currentById = {}) {
  if (entry?.kind !== "initiative") return null;
  const plan = [];
  for (const item of entry.items) {
    if (!Object.hasOwn(currentById, item.id)) return null;
    const current = currentById[item.id];
    if (current === item.before) continue; // already back where it was
    if (current !== item.after) return null; // changed again since
    plan.push({ id: item.id, initiative: item.before });
  }
  return plan;
}
/** The turn pointer to restore for a step, or null when it has moved on. */
export function planTurnUndo(entry, current) {
  if (entry?.kind !== "turn") return null;
  const now = readTurn({ [TURN_KEY]: current });
  if (sameValue(now, entry.before) || sameValue(now, entry.after)) return entry.before;
  return null;
}
// ---- GM side: record steps, and take them back
const playerId = async () => {
  try { return OBR?.player?.id ?? ""; } catch { return ""; }
};
/** Whether the client that made a request is a GM (only GMs may revert anyone's steps). */
async function isGmPlayer(id) {
  try { return (await OBR.room.getPlayers()).some((player) => player.id === id && player.role === "GM"); }
  catch { return false; }
}
/** Runs inside an enqueueGm task: append one step. Best effort — history is never worth failing an action for. */
async function recordHistory(step) {
  try {
    const next = pushHistory(readHistory(await OBR.scene.getMetadata()), step);
    await OBR.scene.setMetadata({ [HISTORY_KEY]: next });
  } catch (err) { warn("could not record undo history", err); }
}
/** Ask for the newest step this client may take back; players go through the GM. */
export async function requestUndo() {
  const by = await playerId();
  // "failed" means the request never reached the GM, so no verdict will come back.
  if (!by) return { status: "failed", error: new Error("No player id") };
  if ((await getRole()) === "GM") return applyUndoRequest({ by });
  if (!OBR?.broadcast?.sendMessage) return { status: "failed", error: new Error("Owlbear SDK not loaded") };
  try {
    await OBR.broadcast.sendMessage(CHANNEL, { type: "undo", by }, { destination: "REMOTE" });
    return { status: "pending" };
  } catch (error) { return { status: "failed", error }; }
}
export async function applyUndoRequest(request) {
  const by = typeof request?.by === "string" ? request.by : "";
  if (!by) return { status: "none" };
  if ((await getRole()) !== "GM") return { status: "denied" };
  const result = await enqueueGm(() => applyUndoRequestInner(by));
  try {
    const p = OBR?.broadcast?.sendMessage?.(CHANNEL, {
      type: "undo-result", by, status: result.status, label: result.entry?.label ?? "",
    }, { destination: "ALL" });
    p?.catch?.(() => {});
  } catch {}
  return result;
}
async function applyUndoRequestInner(by) {
  let entry;
  try {
    const pick = pickUndoEntry(readHistory(await OBR.scene.getMetadata()), { by, any: await isGmPlayer(by) });
    if (!pick) return { status: "none" };
    entry = pick.entry;
  } catch (error) { return { status: "error", error }; }
  let result;
  try {
    if (entry.kind === "hp" || entry.kind === "edit") result = await undoSheetEntry(entry);
    else if (entry.kind === "initiative") result = await undoInitiativeEntry(entry);
    else if (entry.kind === "turn") result = await undoTurnEntry(entry);
    else result = { status: "none" };
  } catch (error) { return { status: "error", error }; }
  if (result.status === "error") return result; // keep the step so it can be retried
  // The step is spent either way: a step that can no longer be applied is dropped
  // so it never blocks the ones behind it. Re-read first so a step another page
  // recorded meanwhile is not lost.
  try { await OBR.scene.setMetadata({ [HISTORY_KEY]: dropHistoryEntry(readHistory(await OBR.scene.getMetadata()), entry.id) }); }
  catch (err) { warn("could not update undo history", err); }
  return { status: result.status === "applied" ? "undone" : "skipped", entry };
}
async function undoSheetEntry(entry) {
  let found = false, applied = false;
  await OBR.scene.items.updateItems(
    (item) => item.id === entry.tokenId && isToken(item),
    (drafts) => {
      found = false; applied = false;
      for (const draft of drafts) {
        found = true;
        const current = sheetFromItem(draft);
        const plan = planSheetUndo(entry, current);
        if (!plan) continue;
        applied = true;
        if (!plan.ops.length && !plan.remove) continue; // already back: nothing to write
        const meta = (draft.metadata ||= {});
        const [first] = plan.ops;
        if (plan.remove) delete meta[SHEET_KEY];
        // A statblock step puts back the sheet exactly as it was, also onto a token that has none now.
        else if (first?.op === "replace") meta[SHEET_KEY] = normalizeSheet(first.sheet);
        else meta[SHEET_KEY] = applySheetOps(current, plan.ops);
      }
    }
  );
  return { status: found && applied ? "applied" : "none" };
}
async function undoInitiativeEntry(entry) {
  const ids = entry.items.map((item) => item.id);
  let found = false, applied = false;
  await OBR.scene.items.updateItems(
    (item) => ids.includes(item.id) && isToken(item),
    (drafts) => {
      found = false; applied = false;
      const currentById = {};
      for (const draft of drafts) {
        found = true;
        const value = draft.metadata?.[INITIATIVE_KEY]?.initiative;
        currentById[draft.id] = Number.isFinite(value) ? value : null;
      }
      const plan = planInitiativeUndo(entry, currentById); // all-or-nothing
      if (!plan) return;
      applied = true;
      for (const step of plan) {
        const draft = drafts.find((d) => d.id === step.id);
        const meta = (draft.metadata ||= {});
        if (step.initiative === null) delete meta[INITIATIVE_KEY];
        else meta[INITIATIVE_KEY] = { initiative: step.initiative };
      }
    }
  );
  return { status: found && applied ? "applied" : "none" };
}
async function undoTurnEntry(entry) {
  const plan = planTurnUndo(entry, readTurn(await OBR.scene.getMetadata()));
  if (!plan) return { status: "none" };
  await OBR.scene.setMetadata({ [TURN_KEY]: plan });
  return { status: "applied" };
}
// ------------------------------- statblock library (one per player)
// The library is the user's own list of reusable sheets. It lives in player
// metadata, so each client reads and writes only its own copy; applying an
// entry to a token goes through the normal sheet-op path (GM applies, players
// ask the GM). Pure helpers first; the two OBR calls sit at the bottom.
/** A stored entry is always at full health with a trimmed name — applying it starts a fresh creature. */
export function librarySheet(sheet) {
  const s = normalizeSheet(sheet);
  return normalizeSheet({ ...s, name: s.name.trim() || "Unnamed", hp: s.maxHp, tempHp: 0 });
}
/** Accepts `{ version, entries: [{ id, sheet }] }`; anything malformed is dropped, never thrown on. */
export function normalizeLibrary(raw) {
  const list = Array.isArray(raw?.entries) ? raw.entries : [];
  const seen = new Set();
  const entries = [];
  for (const [index, entry] of list.entries()) {
    if (!isPlainObject(entry) || !isPlainObject(entry.sheet) || entries.length >= MAX_LIBRARY_ENTRIES) continue;
    let sheet;
    try { sheet = librarySheet(entry.sheet); } catch { continue; }
    const id = (typeof entry.id === "string" && entry.id.trim() ? entry.id.trim() : `entry-${index + 1}`).slice(0, 64);
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push({ id, sheet });
  }
  return { version: 1, entries };
}
const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
/** Index of the entry with this id, else the first with this name, else -1. */
const libraryEntryIndex = (entries, { id = null, name = null }) => {
  const byId = id === null ? -1 : entries.findIndex((e) => e.id === id);
  return byId >= 0 ? byId : name === null ? -1 : entries.findIndex((e) => sameName(e.sheet.name, name));
};
export function findLibraryEntry(library, { id = null, name = null } = {}) {
  const entries = normalizeLibrary(library).entries;
  const i = libraryEntryIndex(entries, { id, name });
  return i >= 0 ? entries[i] : null;
}
/** Add a sheet, or replace the entry with this id / the same name. Throws when the library is full. */
export function upsertLibraryEntry(library, sheet, { replaceId = null, newId = newRequestId } = {}) {
  const clean = librarySheet(sheet);
  const lib = normalizeLibrary(library);
  const i = libraryEntryIndex(lib.entries, { id: replaceId, name: clean.name });
  if (i >= 0) {
    const entry = { id: lib.entries[i].id, sheet: clean };
    const entries = lib.entries.slice();
    entries[i] = entry;
    return { library: normalizeLibrary({ ...lib, entries }), entry, replaced: true };
  }
  if (lib.entries.length >= MAX_LIBRARY_ENTRIES) {
    throw new Error(`The library is full (${MAX_LIBRARY_ENTRIES} entries). Remove one first.`);
  }
  const entry = { id: String(newId()).slice(0, 64), sheet: clean };
  return { library: normalizeLibrary({ ...lib, entries: [...lib.entries, entry] }), entry, replaced: false };
}
export function removeLibraryEntry(library, id) {
  const lib = normalizeLibrary(library);
  return normalizeLibrary({ ...lib, entries: lib.entries.filter((e) => e.id !== id) });
}
/** The sheet written onto a token: the entry's numbers and visibility, the token's name, full health. */
export function sheetForToken(sheet, token) {
  const base = librarySheet(sheet);
  const name = String(token?.name || token?.text?.plainText || "").trim() || base.name;
  return normalizeSheet({ ...base, name });
}
/** Persist the library to localStorage so it survives page reloads even when
 *  Owlbear's player-metadata backend doesn't retain data across sessions. */
function storageLibraryKey() { return `${ID}/library-storage`; }
async function loadLibrary() {
  // localStorage first — reliable per-browser persistence across reloads.
  try {
    const raw = localStorage.getItem(storageLibraryKey());
    if (raw) return normalizeLibrary(JSON.parse(raw));
  } catch {}
  // Owlbear player metadata next — cross-device sync when available.
  try {
    const meta = await OBR?.player?.getMetadata?.();
    if (meta?.[LIBRARY_KEY]) return normalizeLibrary(meta[LIBRARY_KEY]);
  } catch {}
  return normalizeLibrary(null);
}
async function storeLibrary(library) {
  const clean = normalizeLibrary(library);
  // Reliable per-browser copy.
  try { localStorage.setItem(storageLibraryKey(), JSON.stringify(clean)); } catch {}
  // Cross-device copy via Owlbear's backend (best effort).
  try { await OBR.player.setMetadata({ [LIBRARY_KEY]: clean }); } catch {}
  return clean;
}
/** Tell this user's other extension pages (panel, editor) that the library changed. */
function signalLibraryChanged() {
  try {
    const p = OBR?.broadcast?.sendMessage?.(CHANNEL, { type: "library-changed" }, { destination: "ALL" });
    p?.catch?.(() => {});
  } catch {}
}
// ------------------------------- initiative and turns
export const tokenName = (item, sheet = sheetFromItem(item)) =>
  sheet?.name || item?.name || item?.text?.plainText || "Unnamed";
export const isCombatant = (item) =>
  isToken(item) && Number.isFinite(item.metadata?.[INITIATIVE_KEY]?.initiative);
export function buildCharacterList(items, role = "GM") {
  return (items || [])
    .filter((item) => isToken(item) && (role === "GM" || item.visible !== false))
    .sort((a, b) => tokenName(a).localeCompare(tokenName(b)) || a.id.localeCompare(b.id));
}
export function chooseCharacterId(characters, previousId) {
  return characters?.some((item) => item.id === previousId) ? previousId : characters?.[0]?.id ?? null;
}
/**
 * Which character a map selection should pick in the Characters list. Only a
 * *changed* single-token selection picks (so a list choice survives scene
 * refreshes), never for multi-selections or non-tokens, and never while an
 * action is waiting for a target (the attacker stays selected). The new
 * selection key is returned either way so callers can track changes.
 */
export function pickFromSelection(selectedIds, previousKey, { characterIds = [], pending = false } = {}) {
  const key = [...(selectedIds || [])].sort().join("\n");
  if (key === previousKey || pending || key === "" || (selectedIds?.length ?? 0) !== 1) return { id: null, key };
  const id = selectedIds[0];
  return { id: characterIds.includes(id) ? id : null, key };
}
/**
 * Switching the active character to a *different* one abandons any target
 * selection in progress — an action waiting for a target, or for the target's
 * AC — because that prompt was started from the previous attacker. Re-choosing
 * the same character, or any change while nothing is pending, leaves it alone.
 */
export function characterSwitchCancelsTargeting(nextId, previousId, targeting) {
  return Boolean(targeting) && nextId !== previousId;
}
export function shouldFocusTurn(previous, next) {
  return Boolean(next?.active && next.currentId
    && (!previous?.active || previous.currentId !== next.currentId));
}
export function expandBounds(bounds, factor = 1.25) {
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const center = bounds.center || {
    x: (bounds.min.x + bounds.max.x) / 2,
    y: (bounds.min.y + bounds.max.y) / 2,
  };
  const width = bounds.width * safeFactor;
  const height = bounds.height * safeFactor;
  return {
    min: { x: center.x - width / 2, y: center.y - height / 2 },
    max: { x: center.x + width / 2, y: center.y + height / 2 },
    width, height, center,
  };
}
export function buildOrder(items, role = "GM") {
  return (items || [])
    .filter((i) => isCombatant(i) && (role === "GM" || i.visible !== false))
    .map((i) => {
      const sheet = sheetFromItem(i);
      const privateStats = role !== "GM" && sheet?.playersSeeStats === false;
      return {
        id: i.id, name: tokenName(i, sheet),
        initiative: i.metadata[INITIATIVE_KEY].initiative,
        hp: sheet && !privateStats ? sheet.hp : null,
        maxHp: sheet && !privateStats ? sheet.maxHp : null,
        ac: sheet && !privateStats ? sheet.ac : null,
        level: sheet && !privateStats ? sheet.level : null,
        className: sheet && !privateStats ? sheet.className : "",
        hasSheet: Boolean(sheet), privateStats,
        hidden: i.visible === false,
      };
    })
    .sort((a, b) => b.initiative - a.initiative || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
const idsFrom = (list) => [...new Set((list || []).map((i) => (typeof i === "string" ? i : i?.id)).filter(Boolean))];
async function requestInitiative(action, itemsOrIds, extra = {}) {
  const ids = idsFrom(itemsOrIds);
  if (!ids.length) return { status: "none", rolls: [] };
  const by = await playerId();
  if ((await getRole()) === "GM") return applyInitiativeRequest({ action, ids, ...extra, by });
  if (!OBR?.broadcast?.sendMessage) return { status: "error", error: new Error("Owlbear SDK not loaded"), rolls: [] };
  try {
    await OBR.broadcast.sendMessage(CHANNEL, { type: "initiative-op", action, ids, ...extra, by }, { destination: "REMOTE" });
    return { status: "pending", rolls: [] };
  } catch (error) { return { status: "error", error, rolls: [] }; }
}
export const addToInitiative = (itemsOrIds) => requestInitiative("add", itemsOrIds);
export const removeFromInitiative = (itemsOrIds) => requestInitiative("remove", itemsOrIds);
export const setInitiative = (tokenId, value) => requestInitiative("set", [tokenId], { value });
export async function applyInitiativeRequest(request) {
  const action = request?.action;
  const ids = idsFrom(request?.ids);
  if (!ids.length || !["add", "remove", "set"].includes(action)) return { status: "none", rolls: [] };
  if ((await getRole()) !== "GM") return { status: "denied", rolls: [] };
  let setVal = null;
  if (action === "set") {
    const n = Number(request.value);
    if (!Number.isFinite(n)) return { status: "none", rolls: [] };
    setVal = clamp(Math.round(n * 100) / 100, -99, 999);
  }
  const by = typeof request?.by === "string" ? request.by : "";
  return enqueueGm(() => applyInitiativeRequestInner({ action, ids, setVal, by }));
}
async function applyInitiativeRequestInner({ action, ids, setVal, by = "" }) {
  const rolls = [];
  const changes = [];
  try {
    await OBR.scene.items.updateItems(
      (item) => ids.includes(item.id) && isToken(item),
      (drafts) => {
        rolls.length = 0; changes.length = 0; // reset on SDK retry
        for (const draft of drafts) {
          const meta = (draft.metadata ||= {});
          const sheet = sheetFromItem(draft);
          const name = tokenName(draft, sheet);
          const before = Number.isFinite(meta[INITIATIVE_KEY]?.initiative) ? meta[INITIATIVE_KEY].initiative : null;
          let after = before;
          if (action === "remove") { delete meta[INITIATIVE_KEY]; after = null; }
          else if (action === "set") { meta[INITIATIVE_KEY] = { initiative: setVal }; after = setVal; }
          else if (action === "add") {
            if (meta[INITIATIVE_KEY]) continue; // idempotent
            const d20 = rollDie(20);
            const bonus = sheet?.initiativeBonus ?? 0;
            const total = d20 + bonus;
            meta[INITIATIVE_KEY] = { initiative: total };
            after = total;
            rolls.push({ id: draft.id, name, d20, bonus, total });
          }
          changes.push({ id: draft.id, name, before, after });
        }
      }
    );
  } catch (error) { return { status: "error", error, rolls: [] }; }
  const step = initiativeHistoryEntry({ id: newRequestId(), by, action, items: changes });
  if (step) await recordHistory(step);
  return { status: "applied", rolls };
}
let lastKnownOrder = [];
const rememberOrder = (order) => { lastKnownOrder = order.map((e) => e.id); };
function repairNextTurn(turn, order) {
  const oldIdx = lastKnownOrder.indexOf(turn.currentId);
  if (oldIdx >= 0) {
    for (let i = 1; i <= lastKnownOrder.length; i++) {
      const candidate = order.find((e) => e.id === lastKnownOrder[(oldIdx + i) % lastKnownOrder.length]);
      if (candidate) {
        const wrapped = oldIdx + i >= lastKnownOrder.length;
        return { active: true, round: Math.max(1, turn.round + (wrapped ? 1 : 0)), currentId: candidate.id };
      }
    }
  }
  return { active: true, round: Math.max(1, turn.round || 1), currentId: order[0].id };
}
export async function applyTurnOp(action) {
  if (!["start", "next", "previous", "end"].includes(action)) return { status: "none" };
  if ((await getRole()) !== "GM") return { status: "denied" };
  const by = await playerId();
  return enqueueGm(() => applyTurnOpInner(action, by));
}
async function applyTurnOpInner(action, by = "") {
  const [metadata, items] = await Promise.all([
    OBR.scene.getMetadata(),
    OBR.scene.items.getItems((i) => Boolean(i.metadata?.[INITIATIVE_KEY])),
  ]);
  const turn = readTurn(metadata);
  const order = buildOrder(items, "GM");
  const start = () => (order.length ? { active: true, round: 1, currentId: order[0].id } : { ...EMPTY_TURN });
  let next;
  if (action === "start") next = start();
  else if (action === "next") next = turn.active ? advance(turn, order, 1) : start();
  else if (action === "previous") next = turn.active ? advance(turn, order, -1) : turn;
  else next = { ...EMPTY_TURN };
  await OBR.scene.setMetadata({ [TURN_KEY]: next });
  rememberOrder(order);
  const step = turnHistoryEntry({ id: newRequestId(), by, label: describeTurnOp(action, turn, next, order), before: turn, after: next });
  if (step) await recordHistory(step);
  return { status: "applied", turn: next };
}
let repairRunning = false, repairQueued = false, repairQueuedItems = null;
export async function repairTurn(items) {
  if ((await getRole()) !== "GM") return;
  if (repairRunning) { repairQueued = true; repairQueuedItems = items ?? repairQueuedItems; return; }
  repairRunning = true;
  let currentItems = items;
  try {
    do {
      repairQueued = false;
      await enqueueGm(() => repairTurnInner(currentItems));
      if (repairQueued) currentItems = repairQueuedItems;
    } while (repairQueued);
  } catch (err) { warn("repairTurn failed", err); }
  finally { repairRunning = false; }
}
async function repairTurnInner(items) {
  const turn = readTurn(await OBR.scene.getMetadata().catch(() => ({})));
  if (!turn.active) return;
  const list = items ?? await OBR.scene.items.getItems(() => true).catch(() => []);
  const order = buildOrder(list, "GM");
  if (!order.length) {
    await OBR.scene.setMetadata({ [TURN_KEY]: { ...EMPTY_TURN } }).catch(() => {});
  } else if (!order.some((e) => e.id === turn.currentId)) {
    await OBR.scene.setMetadata({ [TURN_KEY]: repairNextTurn(turn, order) }).catch(() => {});
  }
  rememberOrder(order);
}
// ------------------------------- Owlbear context menus
const asset = (path) => new URL(path, import.meta.url).href;
async function openPopover(id, url, anchorElementId = null) {
  const popover = { id, url, width: 360, height: 590 };
  if (anchorElementId) {
    Object.assign(popover, {
      anchorElementId, anchorReference: "ELEMENT",
      anchorOrigin: { horizontal: "RIGHT", vertical: "TOP" },
      transformOrigin: { horizontal: "LEFT", vertical: "TOP" },
    });
  }
  await OBR.popover.open(popover);
}
export async function openStatblock(tokenId, anchorElementId = null) {
  await openPopover(STATBLOCK_POPOVER_ID, `${STATBLOCK_URL}?token=${encodeURIComponent(tokenId)}`, anchorElementId);
}
/** Open the statblock editor on a library entry instead of a token. */
export async function openLibraryEntry(entryId, anchorElementId = null) {
  await openPopover(LIBRARY_POPOVER_ID, `${STATBLOCK_URL}?library=${encodeURIComponent(entryId)}`, anchorElementId);
}
const tokenFilter = [ // CHARACTER || MOUNT — mirrors TOKEN_LAYERS / isToken()
  { key: "layer", value: "CHARACTER", coordinator: "||" },
  { key: "layer", value: "MOUNT" },
];
export async function registerContextMenus() {
  if (!OBR?.contextMenu?.create) { warn("Context menu API not available"); return; }
  try { await OBR.contextMenu.remove?.(`${ID}/menu/character`); } catch {}
  await OBR.contextMenu.create({
    id: `${ID}/menu/sheet`,
    shortcut: "E",
    icons: [
      { icon: asset("../icons/statblock.svg"), label: "Edit Statblock",
        filter: { max: 1, every: [...tokenFilter, { key: ["metadata", SHEET_KEY], value: undefined, operator: "!=" }] } },
      { icon: asset("../icons/statblock.svg"), label: "Add Statblock",
        filter: { max: 1, every: [...tokenFilter, { key: ["metadata", SHEET_KEY], value: undefined }] } },
    ],
    onClick: (ctx, elementId) => {
      const token = ctx.items?.[0];
      if (token) openStatblock(token.id, elementId).catch(() => notify("Could not open the statblock.", "ERROR"));
    },
  });
  await OBR.contextMenu.create({
    id: `${ID}/menu/initiative`,
    shortcut: "I",
    icons: [
      { icon: asset("../icons/initiative.svg"), label: "Add to Initiative",
        filter: { every: [...tokenFilter, { key: ["metadata", INITIATIVE_KEY], value: undefined }] } },
      { icon: asset("../icons/initiative-remove.svg"), label: "Remove from Initiative",
        filter: { every: [...tokenFilter, { key: ["metadata", INITIATIVE_KEY], value: undefined, operator: "!=" }] } },
    ],
    onClick: async (ctx) => {
      const items = ctx.items || [];
      if (!items.length) return;
      try {
        if (items.every((i) => Boolean(i.metadata?.[INITIATIVE_KEY]))) {
          const res = await removeFromInitiative(items);
          if (res.status === "pending") notify("Remove request sent to the GM.");
          else if (res.status === "applied") notify(`Removed ${items.length} from initiative.`);
          else notify("Could not update initiative.", "ERROR");
        } else {
          const res = await addToInitiative(items.filter((i) => !i.metadata?.[INITIATIVE_KEY]));
          if (res.status === "pending") notify("Initiative request sent to the GM.");
          else if (res.rolls?.length) notify(`Initiative: ${res.rolls.map((r) => `${r.name} ${r.total}`).join(", ")}`, "INFO");
          else if (res.status !== "applied") notify("Could not update initiative.", "ERROR");
        }
      } catch { notify("Could not update initiative.", "ERROR"); }
    },
  });
}
// ------------------------------- attack vfx (a brief ring under the target)
/**
 * Every resolved action flashes a ring under its target: red for a hit, a
 * larger red for a crit, grey for a miss or fumble, green for healing. The ring
 * is an Owlbear interaction — rendered on every client with interpolation and
 * never written to the scene — that shrinks into the token and then stops.
 * It sits on the DRAWING layer, i.e. *under* the token, so it vanishes behind
 * the art as it collapses.
 */
const ATTACK_VFX = Object.freeze({
  duration: 480, // ms
  frame: 32, // ms between updates (~30 fps)
  endScale: 0.15,
  fillOpacity: 0.3, strokeOpacity: 0.95,
  colors: Object.freeze({ hit: "#e5584f", crit: "#ff5f55", miss: "#9aa0ad", fumble: "#9aa0ad", heal: "#54c17b" }),
});
/** Ring geometry for an outcome given the target's bounds, or null when the outcome has no effect. */
export function attackVfxSpec(outcome, bounds = {}) {
  const color = ATTACK_VFX.colors[outcome];
  if (!color) return null;
  const w = Number(bounds.width) || 0, h = Number(bounds.height) || 0;
  const size = clamp(Math.round(Math.max(w, h) * (outcome === "crit" ? 2 : 1.6)), 48, 600);
  return { color, size, stroke: outcome === "crit" ? 4 : 3, endScale: ATTACK_VFX.endScale };
}
/** Ease-in shrink used by the animation: 1 at t=0, endScale at t=1 (t clamped). */
export function vfxScaleAt(t, endScale = ATTACK_VFX.endScale) {
  const k = clamp(Number(t) || 0, 0, 1);
  return Math.round((1 - (1 - endScale) * k * k) * 1000) / 1000;
}
let vfxSeq = 0;
async function playAttackVfx(target, outcome) {
  if (!OBR?.interaction?.startItemInteraction || !buildShape || !target?.id) return;
  // Hidden targets get no ring: interactions are shown to everyone, so it would give the position away.
  if (target.visible === false) return;
  let stop = null;
  try {
    const bounds = await OBR.scene.items.getItemBounds([target.id]);
    const spec = attackVfxSpec(outcome, bounds);
    if (!spec) return;
    const ring = buildShape()
      .id(`${ID}/vfx/${Date.now().toString(36)}-${vfxSeq++}`).name(`${outcome} vfx`)
      .shapeType("CIRCLE").position(bounds.center).width(spec.size).height(spec.size)
      .fillColor(spec.color).fillOpacity(ATTACK_VFX.fillOpacity)
      .strokeColor(spec.color).strokeOpacity(ATTACK_VFX.strokeOpacity).strokeWidth(spec.stroke)
      .layer("DRAWING").locked(true).disableHit(true).build();
    const [update, stopInteraction] = await OBR.interaction.startItemInteraction(ring);
    stop = stopInteraction;
    const started = Date.now();
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, ATTACK_VFX.frame));
      const t = clamp((Date.now() - started) / ATTACK_VFX.duration, 0, 1);
      const s = vfxScaleAt(t, spec.endScale);
      update((item) => { item.scale = { x: s, y: s }; });
      if (t >= 1) break;
    }
  } catch (err) { warn("attack vfx failed", err); }
  finally { try { stop?.(); } catch {} }
}
// ------------------------------- combat panel page
function startPanelPage() {
  injectStyles("aa-panel-extra-styles", `
    .aa-init-input { width: 48px; text-align: center; font: inherit; font-weight: 700; color: var(--accent,inherit);
      background: rgba(127,127,127,0.14); border: 1px solid rgba(127,127,127,0.3); border-radius: 6px;
      padding: 3px 2px; margin: 0; }
    .aa-init-input:focus { outline: 2px solid var(--accent,#6c8cff); outline-offset: -1px; background: rgba(127,127,127,0.22); }
    .aa-turn-remove { background: transparent; border: none; color: inherit; opacity: 0.55; cursor: pointer;
      padding: 2px 4px; margin-left: 0; font-size: 14px; line-height: 1; border-radius: 4px; }
    .aa-turn-remove:hover { opacity: 1; color: var(--red,#e05252); background: rgba(224,82,82,0.12); }
    @media (max-width: 360px) {
      .turn-table-head, .turn-row { grid-template-columns: 42px minmax(0,1fr) 42px 26px auto; gap: 4px; }
    }
  `);
  const ui = {
    connection: $("connection"), characterList: $("character-list"), selectionEmpty: $("selection-empty"), selectionCard: $("selection-card"),
    characterName: $("character-name"), characterMeta: $("character-meta"), damageSelf: $("damage-self"),
    healSelf: $("heal-self"), hpAmount: $("hp-amount"), characterStats: $("character-stats"),
    characterAbilities: $("character-abilities"),
    attacks: $("attacks"), hpFill: $("hp-fill"), combatLog: $("combat-log"),
    turnRound: $("turn-round"), turnCurrent: $("turn-current"), startCombat: $("start-combat"),
    previousTurn: $("previous-turn"), nextTurn: $("next-turn"), endCombat: $("end-combat"),
    clearOrder: $("clear-order"), turnList: $("turn-list"), turnTableHead: $("turn-table-head"), targeting: $("targeting"),
    targetingText: $("targeting-text"), acPrompt: $("ac-prompt"), targetAc: $("target-ac"),
    cancelTarget: $("cancel-target"), confirmAc: $("confirm-ac"), editSheet: $("edit-sheet"), addSelected: $("add-selected"),
    undo: $("undo"),
    libraryList: $("library-list"), libraryStatus: $("library-status"), libraryName: $("library-name"),
    librarySaveCurrent: $("library-save-current"), libraryJson: $("library-json"), libraryAddJson: $("library-add-json"),
    libraryImportFile: $("library-import-file"), libraryFile: $("library-file"),
  };
  if (!ui.connection || !ui.turnList || !ui.combatLog || !ui.characterList) { warn("Panel DOM missing critical elements"); return; }
  let selectedCharacterId = null;
  try { selectedCharacterId = localStorage.getItem(LAST_CHARACTER_KEY); } catch {}
  const state = { role: "PLAYER", token: null, characters: [], order: [], turn: { ...EMPTY_TURN }, library: normalizeLibrary(null),
    pendingAttack: null, pendingTarget: null, deferredTurnRender: false, selectionKey: null,
    history: { version: 1, entries: [] }, playerId: "" };
  /**
   * Remembers the Characters-tab selection across panel reloads. Every way the
   * active character changes (list click, map click, the previous token leaving
   * the scene) goes through here, so this is also where a pending target
   * selection is dropped when the attacker changes.
   */
  function rememberCharacter(id) {
    if (characterSwitchCancelsTargeting(id, selectedCharacterId, state.pendingAttack || state.pendingTarget)) {
      cancelTargeting();
      setLog("Target selection cancelled: character changed.");
    }
    selectedCharacterId = id;
    try {
      if (id) localStorage.setItem(LAST_CHARACTER_KEY, id);
      else localStorage.removeItem(LAST_CHARACTER_KEY);
    } catch {}
  }
  const logs = [];
  function setLog(message, kind = "info") {
    const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    logs.unshift({ message, kind, time });
    logs.length = Math.min(logs.length, 45);
    renderLog();
  }
  function renderLog() {
    if (!logs.length) { ui.combatLog.className = "empty"; ui.combatLog.textContent = "No rolls yet."; return; }
    ui.combatLog.classList.remove("empty");
    ui.combatLog.replaceChildren(...logs.map((entry) => {
      const row = el("div", `log-entry ${entry.kind}`);
      row.append(el("span", "log-time", entry.time), el("span", "", entry.message));
      return row;
    }));
  }
  function renderCharacters() {
    const list = ui.characterList;
    if (!state.characters.length) {
      list.className = "character-list empty";
      list.textContent = "No characters found.";
      return;
    }
    list.className = "character-list";
    list.replaceChildren(...state.characters.map((item) => {
      const sheet = sheetFromItem(item);
      const privateStats = sheet && state.role !== "GM" && sheet.playersSeeStats === false;
      const meta = privateStats ? "Stats hidden"
        : sheet ? `Lv ${sheet.type === "npc" ? "—" : sheet.level} · HP ${sheet.hp}/${sheet.maxHp} · AC ${sheet.ac}` : "No sheet";
      const button = el("button", `character-choice${item.id === selectedCharacterId ? " active" : ""}`);
      button.type = "button";
      button.setAttribute("aria-pressed", String(item.id === selectedCharacterId));
      button.append(el("span", "character-choice-name", tokenName(item, sheet)), el("span", "character-choice-meta", meta));
      button.addEventListener("click", () => {
        rememberCharacter(item.id);
        state.token = item;
        renderCharacters();
        renderCharacter();
      });
      return button;
    }));
  }
  const hpLabel = (sheet) => {
    const r = sheet.hp / Math.max(1, sheet.maxHp);
    return sheet.hp <= 0 ? "Down" : r <= 0.25 ? "Critical" : r <= 0.5 ? "Bloodied" : r < 1 ? "Wounded" : "Healthy";
  };
  /** Six ability cells with score and derived modifier (D&D 5e). */
  function renderAbilityReadout(sheet) {
    if (!ui.characterAbilities) return;
    ui.characterAbilities.replaceChildren(...ABILITIES.map(({ key, label, name }) => {
      const score = sheet.stats[key];
      const mod = abilityModifier(score);
      const cell = el("div", `ability-cell${mod < 0 ? " negative" : ""}`);
      cell.title = `${name}: ${score} (${formatMod(mod)})`;
      cell.append(
        el("span", "ability-label", label),
        el("strong", "ability-score", String(score)),
        el("span", "ability-mod", formatMod(mod)),
      );
      return cell;
    }));
  }
  const statLabel = (key) => ABILITIES.find((a) => a.key === key)?.label ?? "";
  const attackDetail = (atk) => {
    const tags = [
      atk.attackStat ? statLabel(atk.attackStat) : null,
      atk.proficient ? "prof" : null,
      atk.damageStat ? `+${statLabel(atk.damageStat)} dmg` : null,
    ].filter(Boolean).join(" · ");
    const suffix = tags ? ` · ${tags}` : "";
    return atk.kind === "manual"
      ? `Manual · ${atk.damage}${atk.notes ? ` · ${atk.notes}` : ""}`
      : atk.kind === "heal" ? `Heal · ${atk.damage}${suffix}`
      : `${atk.toHit === null ? "Auto-hit" : formatMod(atk.toHit)} · ${atk.damage}${suffix}`;
  };
  function renderCharacter() {
    ui.selectionEmpty?.classList.toggle("hidden", Boolean(state.token));
    ui.selectionCard?.classList.toggle("hidden", !state.token);
    renderLibrarySaveRow();
    if (!state.token) return;
    const sheet = sheetFromItem(state.token);
    const isPrivate = Boolean(sheet && state.role !== "GM" && sheet.playersSeeStats === false);
    const locked = !sheet || isPrivate;
    if (ui.characterName) ui.characterName.textContent = tokenName(state.token, sheet);
    const tags = sheet ? [sheet.className, sheet.ancestry, sheet.background].filter(Boolean).join(" · ") : "";
    if (ui.characterMeta) ui.characterMeta.textContent = !sheet
      ? "No statblock yet — edit this token to add one."
      : isPrivate ? "This statblock is private."
      : [sheet.type === "npc" ? "NPC" : `Level ${sheet.level}`, tags || null, "Token statblock"].filter(Boolean).join(" · ");
    if (ui.damageSelf) ui.damageSelf.disabled = locked;
    if (ui.healSelf) ui.healSelf.disabled = locked;
    if (ui.hpAmount) ui.hpAmount.disabled = locked;
    ui.characterStats?.replaceChildren();
    ui.characterAbilities?.replaceChildren();
    ui.characterAbilities?.classList.add("hidden");
    ui.attacks?.replaceChildren();
    if (!sheet) {
      if (ui.hpFill) ui.hpFill.style.width = "0%";
      ui.attacks?.append(el("div", "empty", "No attacks. Use Edit sheet to add a statblock."));
      return;
    }
    if (isPrivate) {
      ui.characterStats?.append(el("span", "stat", `Health ${hpLabel(sheet)}`));
      if (ui.hpFill) ui.hpFill.style.width = "0%";
      ui.attacks?.append(el("div", "empty", "HP, AC, and actions are hidden by the GM."));
      return;
    }
    ui.characterStats?.append(
      el("span", "stat", sheet.type === "npc" ? "NPC" : `Level ${sheet.level}`),
      el("span", "stat", `HP ${sheet.hp}/${sheet.maxHp}${sheet.tempHp ? ` +${sheet.tempHp} temp` : ""}`),
      el("span", "stat", `AC ${sheet.ac}`),
      el("span", "stat", `INIT ${formatMod(sheet.initiativeBonus)}`),
      el("span", "stat", sheet.type === "npc" ? "PROF —" : `PROF ${formatMod(proficiencyBonus(sheet.level))}`),
      el("span", "stat", `SPD ${sheet.speed} ft`)
    );
    renderAbilityReadout(sheet);
    ui.characterAbilities?.classList.remove("hidden");
    if (ui.hpFill) {
      const pct = clamp((sheet.hp / Math.max(1, sheet.maxHp)) * 100, 0, 100);
      ui.hpFill.style.width = `${pct}%`;
      ui.hpFill.style.background = pct <= 0 ? "var(--red)" : pct < 25 ? "#f28b45" : "var(--green)";
    }
    if (!sheet.attacks.length) {
      ui.attacks?.append(el("div", "empty", "No attacks yet. Use Edit sheet to add an action."));
      return;
    }
    for (const atk of sheet.attacks) {
      const btn = el("button", "attack-button");
      btn.type = "button";
      const copy = el("span", "attack-copy");
      copy.append(el("span", "attack-name", atk.name), el("span", "attack-detail", attackDetail(atk)));
      btn.append(copy, el("span", "attack-kind", atk.kind));
      btn.addEventListener("click", () => {
        if (atk.kind === "manual") setLog(`${atk.name}: ${atk.notes || "Resolve this action manually."}`, "info");
        else beginTargeting(atk, sheet);
      });
      ui.attacks?.append(btn);
    }
  }
  // ---- library tab
  function setLibraryStatus(message, type = "") {
    if (!ui.libraryStatus) return;
    ui.libraryStatus.textContent = message || "";
    ui.libraryStatus.className = `status ${type}`.trim();
  }
  /** Mirrors the Characters-tab selection into the "save as" row. */
  function renderLibrarySaveRow() {
    const sheet = state.token ? sheetFromItem(state.token) : null;
    const canSave = Boolean(sheet) && (state.role === "GM" || sheet.playersSeeStats !== false);
    if (ui.librarySaveCurrent) {
      ui.librarySaveCurrent.disabled = !canSave;
      ui.librarySaveCurrent.title = canSave ? `Save ${sheet.name} (selected in Characters) to the library`
        : "Select a character with a visible statblock in the Characters tab first";
    }
    if (ui.libraryName && sheet && (!ui.libraryName.value.trim() || ui.libraryName.dataset.auto === "1")) {
      ui.libraryName.value = sheet.name;
      ui.libraryName.dataset.auto = "1";
    }
  }
  function renderLibraryList() {
    const list = ui.libraryList;
    if (!list) return;
    const entries = [...state.library.entries].sort((a, b) => a.sheet.name.localeCompare(b.sheet.name));
    if (!entries.length) {
      list.className = "library-list empty";
      list.textContent = "Library is empty. Save a character or add JSON to get started.";
      return;
    }
    list.className = "library-list";
    list.replaceChildren(...entries.map((entry) => {
      const row = el("div", "library-row");
      const n = entry.sheet.attacks.length;
      const copy = el("div", "library-copy");
      copy.append(
        el("strong", "library-name", entry.sheet.name),
        el("span", "library-meta",
          `Lv ${entry.sheet.type === "npc" ? "—" : entry.sheet.level}${entry.sheet.className ? ` ${entry.sheet.className}` : ""} · HP ${entry.sheet.maxHp} · AC ${entry.sheet.ac} · INIT ${formatMod(entry.sheet.initiativeBonus)} · ${n} action${n === 1 ? "" : "s"}`),
      );
      row.append(copy);
      const actions = el("div", "library-actions");
      const apply = el("button", "button small primary", "Apply");
      apply.type = "button";
      apply.title = "Give this statblock (at full health) to the tokens selected on the map";
      apply.addEventListener("click", () => applyLibraryEntry(entry).catch(() => setLibraryStatus("Could not apply that statblock.", "error")));
      const edit = el("button", "button small", "Edit");
      edit.type = "button";
      edit.title = "Edit this library entry";
      edit.addEventListener("click", () => openLibraryEntry(entry.id).catch(() => setLibraryStatus("Could not open the editor.", "error")));
      const remove = el("button", "button small quiet", "Remove");
      remove.type = "button";
      remove.title = `Remove ${entry.sheet.name} from the library`;
      remove.addEventListener("click", () => removeLibraryEntryUi(entry, row, remove));
      actions.append(apply, edit, remove);
      row.append(actions);
      return row;
    }));
  }
  async function reloadLibrary() {
    state.library = await loadLibrary();
    renderLibraryList();
  }
  async function saveCurrentToLibrary() {
    const sheet = state.token ? sheetFromItem(state.token) : null;
    if (!sheet || (state.role !== "GM" && sheet.playersSeeStats === false)) {
      return setLibraryStatus("Select a character with a visible statblock in the Characters tab first.", "warn");
    }
    const name = (ui.libraryName?.value.trim() || sheet.name).slice(0, 48);
    try {
      const { library, replaced } = upsertLibraryEntry(await loadLibrary(), { ...sheet, name });
      state.library = await storeLibrary(library);
      renderLibraryList();
      setLibraryStatus(replaced ? `Updated “${name}” in the library.` : `Saved “${name}” to the library.`, "ok");
    } catch (err) { setLibraryStatus(err.message || "Could not save to the library.", "error"); }
  }
  async function addJsonToLibrary(raw) {
    try {
      const sheet = parseSheetJson(raw);
      const { library, replaced } = upsertLibraryEntry(await loadLibrary(), sheet);
      state.library = await storeLibrary(library);
      renderLibraryList();
      if (ui.libraryJson) ui.libraryJson.value = "";
      setLibraryStatus(replaced ? `Updated “${sheet.name}” from JSON.` : `Added “${sheet.name}” from JSON.`, "ok");
    } catch (err) { setLibraryStatus(err.message || "Could not import that JSON.", "error"); }
  }
  async function removeLibraryEntryUi(entry, row, button) {
    // Two clicks to delete: the first arms the button for a few seconds.
    if (row.dataset.confirm !== "1") {
      row.dataset.confirm = "1";
      row.classList.add("confirm");
      button.textContent = "Really remove?";
      button.classList.replace("quiet", "danger");
      setTimeout(() => {
        if (!row.isConnected || row.dataset.confirm !== "1") return;
        row.dataset.confirm = "";
        row.classList.remove("confirm");
        button.textContent = "Remove";
        button.classList.replace("danger", "quiet");
      }, 4000);
      return;
    }
    try {
      state.library = await storeLibrary(removeLibraryEntry(await loadLibrary(), entry.id));
      renderLibraryList();
      setLibraryStatus(`Removed “${entry.sheet.name}” from the library.`, "ok");
    } catch (err) { setLibraryStatus(err.message || "Could not remove that entry.", "error"); }
  }
  async function applyLibraryEntry(entry) {
    const sel = await OBR.player.getSelection().catch(() => []);
    const tokens = (await OBR.scene.items.getItems((i) => sel.includes(i.id) && isToken(i)))
      .filter((t) => state.role === "GM" || sheetFromItem(t)?.playersSeeStats !== false);
    if (!tokens.length) {
      return setLibraryStatus("Select one or more tokens on the map first (tokens with private statblocks are skipped).", "warn");
    }
    const results = [];
    for (const token of tokens) {
      results.push(await mutateSheet(token.id, [{ op: "replace", sheet: sheetForToken(entry.sheet, token) }], {
        label: `Applied ${entry.sheet.name} to ${tokenName(token)}`,
      }));
    }
    const names = tokens.map((t) => sheetForToken(entry.sheet, t).name);
    const applied = results.filter((r) => r.status === "applied").length;
    const pending = results.filter((r) => r.status === "pending").length;
    if (applied) setLibraryStatus(`Applied ${entry.sheet.name} to ${names.join(", ")} at full health.`, "ok");
    else if (pending) setLibraryStatus(`Sent to the GM: ${entry.sheet.name} for ${names.join(", ")}.`, "warn");
    else setLibraryStatus("Could not apply that statblock.", "error");
  }
  function createInitInput(entry) {
    const input = el("input", "aa-init-input");
    input.type = "number"; input.step = "any"; input.min = "-99"; input.max = "999";
    input.value = String(entry.initiative);
    input.title = "Edit initiative (Enter to apply; decimals like 15.5 break ties)";
    input.setAttribute("aria-label", `${entry.name} initiative`);
    let canceled = false;
    const commit = async () => {
      if (canceled) return;
      const raw = input.value.trim();
      const parsed = raw ? Number(raw) : NaN;
      if (!Number.isFinite(parsed)) { input.value = String(entry.initiative); return; }
      const nextVal = clamp(Math.round(parsed * 100) / 100, -99, 999);
      if (nextVal === entry.initiative) { input.value = String(entry.initiative); return; }
      const res = await setInitiative(entry.id, nextVal);
      if (res.status === "pending") setLog(`${entry.name}: initiative change (${nextVal}) sent to GM.`);
      else if (res.status === "applied") setLog(`${entry.name}: initiative set to ${nextVal}.`);
      else { input.value = String(entry.initiative); setLog("Could not update initiative.", "miss"); }
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); input.blur(); }
      else if (e.key === "Escape") { canceled = true; input.value = String(entry.initiative); input.blur(); }
    });
    input.addEventListener("focus", () => { canceled = false; input.select(); });
    input.addEventListener("blur", () => { commit().finally(() => { if (state.deferredTurnRender) renderTurns(); }); });
    return input;
  }
  function renderTurns() {
    if (!ui.turnList) return;
    const gm = state.role === "GM";
    const current = state.order.find((e) => e.id === state.turn.currentId);
    if (ui.turnRound) ui.turnRound.textContent = state.turn.active ? `Round ${state.turn.round}` : "No combat running";
    if (ui.turnCurrent) ui.turnCurrent.textContent = state.turn.active
      ? (current ? `${current.name}'s turn` : "The active token is not visible here.")
      : state.order.length ? `${state.order.length} combatant${state.order.length === 1 ? "" : "s"} in order` : "Add tokens, then start.";
    if (ui.startCombat) ui.startCombat.disabled = !gm || !state.order.length || state.turn.active;
    if (ui.previousTurn) ui.previousTurn.disabled = !gm || !state.turn.active;
    if (ui.nextTurn) ui.nextTurn.disabled = !gm || !state.order.length || !state.turn.active;
    if (ui.endCombat) ui.endCombat.disabled = !gm || !state.turn.active;
    if (ui.clearOrder) ui.clearOrder.disabled = !gm || !state.order.length;
    const list = ui.turnList;
    if (document.activeElement?.classList?.contains("aa-init-input") && list.contains(document.activeElement)) {
      state.deferredTurnRender = true; return;
    }
    state.deferredTurnRender = false;
    if (!state.order.length) {
      ui.turnTableHead?.classList.add("hidden");
      list.className = "empty"; list.textContent = "No combatants yet."; return;
    }
    ui.turnTableHead?.classList.remove("hidden");
    list.classList.remove("empty");
    list.replaceChildren(...state.order.map((entry) => {
      const active = state.turn.active && state.turn.currentId === entry.id;
      const row = el("div", `turn-row${active ? " active" : ""}`);
      row.setAttribute("aria-current", active ? "step" : "false");
      const name = el("span", "turn-name", entry.name + (entry.hidden && gm ? " (hidden)" : ""));
      if (active) name.append(el("span", "turn-current", "Now"));
      const hp = entry.privateStats ? "Hidden" : entry.hp === null ? "—" : `${entry.hp}/${entry.maxHp}`;
      const ac = entry.privateStats ? "Hidden" : entry.ac === null ? "—" : String(entry.ac);
      row.append(createInitInput(entry), name, el("span", "turn-hp", hp), el("span", "turn-ac", ac));
      if (gm) {
        const rm = el("button", "aa-turn-remove", "×");
        rm.type = "button";
        rm.title = `Remove ${entry.name} from initiative`;
        rm.setAttribute("aria-label", `Remove ${entry.name}`);
        rm.addEventListener("click", async () => {
          const res = await removeFromInitiative([entry.id]);
          if (res.status === "applied") setLog(`Removed ${entry.name} from initiative.`);
          else if (res.status === "error") setLog("Could not remove combatant.", "miss");
        });
        row.append(rm);
      }
      return row;
    }));
  }
  function beginTargeting(attack, sheet) {
    if (!state.token || !sheet) return setLog("Select a token with a statblock first.");
    if (state.pendingAttack || state.pendingTarget) return setLog("Finish or cancel the current target selection first.");
    state.pendingAttack = { attack, attackerId: state.token.id, attackerName: sheet.name };
    if (ui.targetingText) ui.targetingText.textContent = `Choose a target for ${attack.name}.`;
    ui.targeting?.classList.remove("hidden");
    ui.acPrompt?.classList.add("hidden");
  }
  function cancelTargeting() {
    state.pendingAttack = null; state.pendingTarget = null;
    ui.targeting?.classList.add("hidden");
    ui.acPrompt?.classList.add("hidden");
  }
  const hpStatus = (res) => res?.status === "applied" ? "HP updated"
    : res?.status === "pending" ? "sent to GM"
    : res?.status === "error" ? "HP update failed" : "HP unchanged";
  function rollAttackOutcome(attack, ac, acLabel, rollStats) {
    const resolved = rollStats ?? { toHit: attack.toHit, damage: attack.damage };
    let outcome = "hit", rollText = "", amount = 0, damageText = "";
    if (attack.kind === "heal") {
      const roll = rollDamage(resolved.damage);
      amount = roll.total; damageText = `${roll.detail} = ${amount} healing`; outcome = "heal";
    } else {
      let crit = false, hit = true;
      if (resolved.toHit !== null) {
        const roll = rollD20();
        const total = roll.kept + resolved.toHit;
        crit = roll.kept === 20;
        const fumble = roll.kept === 1;
        hit = crit || (!fumble && total >= ac);
        outcome = crit ? "crit" : fumble ? "fumble" : hit ? "hit" : "miss";
        rollText = `d20 ${roll.kept} ${formatMod(resolved.toHit)} = ${total} vs AC ${acLabel}`;
      } else rollText = acLabel ? `Auto-hit vs AC ${acLabel}` : "Auto-hit";
      if (hit) {
        const roll = rollDamage(resolved.damage, crit);
        amount = roll.total; damageText = `${roll.detail} = ${amount} damage`;
      }
    }
    return { outcome, rollText, amount, damageText };
  }
  /** The attacker's live sheet, so attack/damage stats use its current scores. */
  function attackerSheetFor(pending) {
    const item = state.characters.find((c) => c.id === pending.attackerId)
      || (state.token?.id === pending.attackerId ? state.token : null);
    return item ? sheetFromItem(item) : null;
  }
  async function resolveAttack(pending, target, acOverride = null) {
    const { attack, attackerName } = pending;
    const sheet = sheetFromItem(target);
    const targetName = tokenName(target, sheet);
    const attackerSheet = attackerSheetFor(pending);
    const rolled = attackerSheet ? actionRoll(attackerSheet, attack)
      : { toHit: attack.toHit, damage: attack.damage };
    if (!sheet && acOverride === null && attack.kind === "attack" && rolled.toHit !== null) {
      state.pendingTarget = { pending, target };
      if (ui.targetAc) ui.targetAc.value = "10";
      ui.acPrompt?.classList.remove("hidden");
      return;
    }
    const ac = acOverride ?? sheet?.ac ?? 10;
    const isPrivate = state.role !== "GM" && sheet?.playersSeeStats === false;
    const acLabel = sheet ? (isPrivate ? "hidden" : String(ac)) : (acOverride !== null ? String(ac) : "");
    const { outcome, rollText, amount, damageText } = rollAttackOutcome(attack, ac, acLabel, rolled);
    playAttackVfx(target, outcome).catch((err) => warn("attack vfx failed", err));
    const label = `${attackerName} — ${attack.name} → ${targetName} (${outcome}${amount > 0 ? `, ${amount} ${attack.kind === "heal" ? "healing" : "damage"}` : ""})`;
    const update = sheet && amount > 0
      ? await mutateSheet(target.id, [{ op: attack.kind === "heal" ? "heal" : "damage", n: amount }], { label })
      : { status: "none" };
    const details = [rollText, damageText, sheet ? hpStatus(update) : "No statblock; adjust HP manually."].filter(Boolean).join(" · ");
    setLog(`${attackerName} — ${attack.name} → ${targetName}: ${outcome.toUpperCase()}${details ? ` · ${details}` : ""}`, outcome);
    try {
      const p = OBR?.broadcast?.sendMessage?.(CHANNEL,
        { type: "combat-event", event: { outcome, attackerName, targetName, attackName: attack.name, amount } },
        { destination: "ALL" });
      p?.catch?.(() => {});
    } catch {}
  }
  async function applyAcPrompt() {
    const next = state.pendingTarget;
    state.pendingTarget = null;
    ui.acPrompt?.classList.add("hidden");
    if (next && ui.targetAc) {
      await resolveAttack(next.pending, next.target, clamp(Number.parseInt(ui.targetAc.value, 10) || 0, 0, 60));
    }
  }
  async function changeOwnHp(op) {
    const sheet = sheetFromItem(state.token);
    const n = Math.max(0, Number.parseInt(ui.hpAmount?.value || "0", 10) || 0);
    if (!state.token || !sheet || !n) return;
    const res = await mutateSheet(state.token.id, [{ op, n }], { label: `${sheet.name}: ${op === "damage" ? "damage" : "heal"} ${n}` });
    setLog(`${op === "damage" ? "Damage" : "Heal"} ${n} on ${sheet.name} · ${hpStatus(res)}`, op === "damage" ? "miss" : "heal");
  }
  async function focusTurnToken(tokenId) {
    try {
      const entry = state.order.find((item) => item.id === tokenId);
      if (!entry || !OBR?.viewport?.animateToBounds || !OBR?.scene?.items?.getItemBounds) return;
      const bounds = await OBR.scene.items.getItemBounds([tokenId]);
      await OBR.viewport.animateToBounds(expandBounds(bounds, 5));
      // Selecting the active token supplies Owlbear's map highlight locally.
      await OBR.player.select([tokenId], true);
    } catch (err) { warn("Could not focus the active turn", err); }
  }
  function updateTurn(meta) {
    const previous = state.turn;
    state.turn = readTurn(meta);
    state.history = readHistory(meta);
    renderTurns();
    renderUndo();
    if (shouldFocusTurn(previous, state.turn)) focusTurnToken(state.turn.currentId);
  }
  /** Header Undo button: what the next press would take back for this client. */
  function renderUndo() {
    if (!ui.undo) return;
    const pick = pickUndoEntry(state.history, { by: state.playerId, any: state.role === "GM" });
    const label = pick ? `Undo: ${pick.entry.label}` : "Nothing to undo yet";
    ui.undo.disabled = !pick;
    ui.undo.title = `${label} (Ctrl+Z)`;
    ui.undo.setAttribute("aria-label", label);
  }
  /** Revert the newest step this client may take back: the last one, or its own last one for a player. */
  async function undoLastAction() {
    if (!pickUndoEntry(state.history, { by: state.playerId, any: state.role === "GM" })) return setLog("Nothing to undo.");
    try {
      const res = await requestUndo();
      // A GM's verdict comes back over the room channel (undo-result) and is logged there.
      if (res.status === "pending") setLog("Undo request sent to the GM.");
      else if (res.status === "failed") setLog("Could not undo.", "miss");
    } catch { setLog("Could not undo.", "miss"); }
  }
  /** The GM's verdict on an undo request, broadcast to everyone. */
  function handleUndoResult(data) {
    if (data.status === "undone") setLog(`Undid: ${data.label}`);
    else if (data.by === state.playerId) {
      setLog(data.status === "skipped" ? `Could not undo "${data.label}": it changed since.`
        : data.status === "none" ? "Nothing to undo." : "Could not undo.", "miss");
    }
  }
  async function refreshScene() {
    try {
      if (!(await OBR?.scene?.isReady?.())) return;
      const [items, selection = []] = await Promise.all([
        OBR.scene.items.getItems(() => true),
        OBR.player.getSelection().catch(() => []),
      ]);
      state.order = buildOrder(items, state.role);
      state.characters = buildCharacterList(items, state.role);
      const selected = items.filter((i) => selection.includes(i.id) && isToken(i));
      // Clicking a token on the map selects it in the Characters list (see pickFromSelection).
      const pick = pickFromSelection(selected.map((i) => i.id), state.selectionKey,
        { characterIds: state.characters.map((c) => c.id), pending: Boolean(state.pendingAttack) });
      state.selectionKey = pick.key;
      if (pick.id && pick.id !== selectedCharacterId) rememberCharacter(pick.id);
      const nextCharacterId = chooseCharacterId(state.characters, selectedCharacterId);
      if (nextCharacterId !== selectedCharacterId) rememberCharacter(nextCharacterId);
      const selectedCharacter = state.characters.find((item) => item.id === selectedCharacterId) || null;
      const targetPick = state.pendingAttack
        ? selected.find((i) => i.id !== state.pendingAttack.attackerId)
        : null;
      renderCharacters();
      if (state.pendingAttack && targetPick) {
        const atk = state.pendingAttack;
        state.pendingAttack = null;
        ui.targeting?.classList.add("hidden");
        resolveAttack(atk, targetPick).catch((err) => { warn("resolveAttack failed", err); setLog("Could not resolve that action.", "miss"); });
      } else {
        state.token = selectedCharacter;
        renderCharacter();
      }
      renderTurns();
    } catch (err) { warn("refreshScene failed", err); }
  }
  async function addSelected() {
    const sel = await OBR.player.getSelection().catch(() => []);
    const items = await OBR.scene.items.getItems((i) => sel.includes(i.id) && isToken(i));
    if (!items.length) return setLog("Select one or more tokens on the map first.");
    const res = await addToInitiative(items);
    if (res.status === "pending") setLog("Initiative request sent to the GM.");
    else if (res.status === "error") setLog("Could not update initiative.", "miss");
    else if (res.rolls?.length) res.rolls.forEach((r) => setLog(`${r.name}: initiative ${r.total} (d20 ${r.d20} ${formatMod(r.bonus)})`));
    else setLog("No new combatants were added.");
  }
  let domWired = false;
  function wireDom() {
    if (domWired) return; domWired = true;
    ui.editSheet?.addEventListener("click", () => {
      if (state.token) openStatblock(state.token.id).catch(() => setLog("Could not open the statblock."));
    });
    ui.damageSelf?.addEventListener("click", () => changeOwnHp("damage").catch(() => setLog("Could not update HP.")));
    ui.healSelf?.addEventListener("click", () => changeOwnHp("heal").catch(() => setLog("Could not update HP.")));
    ui.cancelTarget?.addEventListener("click", cancelTargeting);
    ui.confirmAc?.addEventListener("click", () => applyAcPrompt().catch(() => setLog("Could not resolve that attack.")));
    ui.targetAc?.addEventListener("keydown", (e) => { if (e.key === "Enter") applyAcPrompt().catch(() => {}); });
    ui.undo?.addEventListener("click", () => { undoLastAction(); });
    document.addEventListener("keydown", (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key?.toLowerCase() !== "z") return;
      const target = e.target;
      // Leave Ctrl+Z alone inside fields, where it is the browser's own text undo.
      if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? "")) return;
      e.preventDefault();
      undoLastAction();
    });
    document.querySelectorAll(".tab-button").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab-button").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === `tab-${btn.dataset.tab}`));
        // The editor popover may have changed the library while this tab was hidden.
        if (btn.dataset.tab === "library") reloadLibrary().catch(() => {});
      });
    });
    ui.libraryName?.addEventListener("input", () => { ui.libraryName.dataset.auto = "0"; });
    ui.librarySaveCurrent?.addEventListener("click", () => saveCurrentToLibrary().catch(() => setLibraryStatus("Could not save to the library.", "error")));
    ui.libraryAddJson?.addEventListener("click", () => addJsonToLibrary(ui.libraryJson?.value ?? "").catch(() => setLibraryStatus("Could not import that JSON.", "error")));
    ui.libraryImportFile?.addEventListener("click", () => ui.libraryFile?.click());
    ui.libraryFile?.addEventListener("change", async () => {
      const file = ui.libraryFile.files?.[0];
      ui.libraryFile.value = "";
      if (!file) return;
      try { await addJsonToLibrary(await file.text()); }
      catch { setLibraryStatus("Could not read that file.", "error"); }
    });
    ui.addSelected?.addEventListener("click", () => addSelected().catch(() => setLog("Could not add selected tokens.")));
    ui.startCombat?.addEventListener("click", () => applyTurnOp("start").catch(() => setLog("Could not start combat.")));
    ui.previousTurn?.addEventListener("click", () => applyTurnOp("previous").catch(() => setLog("Could not change turns.")));
    ui.nextTurn?.addEventListener("click", () => applyTurnOp("next").catch(() => setLog("Could not change turns.")));
    ui.endCombat?.addEventListener("click", () => applyTurnOp("end").catch(() => setLog("Could not end combat.")));
    ui.clearOrder?.addEventListener("click", async () => {
      if (state.role !== "GM") return;
      try {
        await applyTurnOp("end");
        if (state.order.length) await removeFromInitiative(state.order);
        setLog("Initiative cleared.");
      } catch { setLog("Could not clear initiative."); }
    });
  }
  wireDom();
  let obrSubscribed = false;
  OBR?.onReady?.(async () => {
    state.role = await getRole();
    state.playerId = await playerId();
    const meta = await OBR.scene.getMetadata().catch(() => ({}));
    state.turn = readTurn(meta);
    state.history = readHistory(meta);
    if (ui.connection) { ui.connection.textContent = state.role === "GM" ? "GM" : "Connected"; ui.connection.classList.add("ready"); }
    syncTheme();
    if (!obrSubscribed) {
      obrSubscribed = true;
      OBR.theme?.onChange?.(syncTheme);
      OBR.player?.onChange?.((p) => {
        state.role = p.role || state.role;
        if (ui.connection) ui.connection.textContent = state.role === "GM" ? "GM" : "Connected";
        refreshScene();
        renderUndo();
        reloadLibrary().catch(() => {});
      });
      OBR.broadcast?.onMessage?.(CHANNEL, ({ data }) => {
        if (data?.type === "library-changed") reloadLibrary().catch(() => {});
        else if (data?.type === "undo-result") handleUndoResult(data);
      });
      OBR.scene?.items?.onChange?.(refreshScene);
      OBR.scene?.onMetadataChange?.(updateTurn);
      OBR.scene?.onReadyChange?.(async (ready) => {
        if (ready) {
          const readyMeta = await OBR.scene.getMetadata().catch(() => ({}));
          state.turn = readTurn(readyMeta);
          state.history = readHistory(readyMeta);
          await refreshScene();
          renderUndo();
          if (state.turn.active && state.turn.currentId) await focusTurnToken(state.turn.currentId);
        } else {
          state.token = null; state.order = []; state.turn = { ...EMPTY_TURN }; state.selectionKey = null;
          state.history = { version: 1, entries: [] };
          cancelTargeting(); renderCharacter(); renderTurns(); renderUndo();
        }
      });
    }
    renderLog();
    renderUndo();
    await Promise.all([refreshScene(), reloadLibrary().catch(() => {})]);
    if (state.turn.active && state.turn.currentId) await focusTurnToken(state.turn.currentId);
  });
}
// ------------------------------- statblock editor page
function startEditorPage() {
  injectStyles("aa-editor-extra-styles", `
    .aa-tools { margin-top: 10px; border: 1px solid var(--border,rgba(127,127,127,0.28)); border-radius: 8px;
      padding: 8px 10px; background: var(--panel,rgba(127,127,127,0.08)); }
    .aa-tools summary { cursor: pointer; font-size: 12px; font-weight: 600; user-select: none; }
    .aa-tools-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .aa-btn-sm { font: inherit; font-size: 11px; font-weight: 600; padding: 4px 8px; border-radius: 6px;
      border: 1px solid var(--border,rgba(127,127,127,0.32)); background: rgba(127,127,127,0.14); color: inherit; cursor: pointer; }
    .aa-btn-sm:hover:not(:disabled) { background: rgba(127,127,127,0.24); }
    .aa-btn-sm:disabled { opacity: 0.45; cursor: not-allowed; }
    .aa-json-box { width: 100%; box-sizing: border-box; margin-top: 8px; padding: 6px 8px;
      font-family: ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size: 11px; line-height: 1.35;
      border-radius: 6px; border: 1px solid var(--border,rgba(127,127,127,0.32));
      background: rgba(0,0,0,0.18); color: inherit; resize: vertical; }
    body.light .aa-json-box { background: rgba(255,255,255,0.75); }
  `);
  const params = new URLSearchParams(location.search);
  const tokenId = params.get("token");
  // ?library=<entry id> edits a library entry instead of a token's sheet.
  const libraryId = params.get("library");
  const libraryMode = Boolean(libraryId);
  const ui = {
    name: $("sheet-name"), hp: $("sheet-hp"), maxHp: $("sheet-max-hp"), tempHp: $("sheet-temp-hp"),
    ac: $("sheet-ac"), initiative: $("sheet-initiative"), public: $("sheet-public"),
    level: $("sheet-level"), speed: $("sheet-speed"), className: $("sheet-class"),
    ancestry: $("sheet-ancestry"), background: $("sheet-background"), type: $("sheet-type"),
    levelRow: $("sheet-level-row"),
    stats: Object.fromEntries(ABILITY_KEYS.map((key) => [key, $(`stat-${key}`)])),
    statMods: Object.fromEntries(ABILITY_KEYS.map((key) => [key, $(`mod-${key}`)])),
    proficiency: $("proficiency-badge"),
    attacks: $("sheet-attacks"), addAttack: $("add-action"), save: $("save-sheet"), remove: $("remove-sheet"),
    close: $("close-editor"), status: $("editor-status"),
  };
  const controlEls = [ui.name, ui.hp, ui.maxHp, ui.tempHp, ui.ac, ui.initiative, ui.level, ui.speed,
    ui.className, ui.ancestry, ui.background, ui.type, ...Object.values(ui.stats), ui.public,
    ui.attacks, ui.addAttack, ui.save, ui.remove].filter(Boolean);
  const state = { originalSheet: null, hadSheet: false, toolsDisabled: false, saving: false, nextActionId: 1 };
  let jsonTools = null, jsonMounted = false;
  const setStatus = (msg, type = "") => { if (!ui.status) return; ui.status.textContent = msg; ui.status.className = `status ${type}`; };
  const disableEditor = () => {
    state.toolsDisabled = true;
    controlEls.forEach((n) => { n.disabled = true; });
    ui.attacks?.querySelectorAll("input, select, textarea, button").forEach((n) => { n.disabled = true; });
    if (jsonTools) { jsonTools.loadBtn.disabled = true; jsonTools.importBtn.disabled = true; }
  };
  const close = () => { try { const p = OBR?.popover?.close?.(STATBLOCK_POPOVER_ID); p?.catch?.(() => {}); } catch {} };
  function readNum(input, label, fallback, min, max) {
    const raw = input.value.trim();
    if (!raw) return fallback;
    if (!/^-?\d+$/.test(raw)) throw new Error(`${label} must be a whole number.`);
    return clamp(Number.parseInt(raw, 10), min, max);
  }
  /** Live-derived sheet numbers: ability modifiers and level-based proficiency. */
  function peekInt(input, fallback, min, max) {
    const raw = input?.value?.trim() ?? "";
    return /^-?\d+$/.test(raw) ? clamp(Number.parseInt(raw, 10), min, max) : fallback;
  }
  function refreshDerivedStats() {
    for (const key of ABILITY_KEYS) {
      const input = ui.stats[key];
      if (!input) continue;
      const mod = abilityModifier(peekInt(input, 10, 1, 30));
      const out = ui.statMods[key];
      if (!out) continue;
      out.textContent = formatMod(mod);
      out.classList.toggle("negative", mod < 0);
    }
    if (ui.proficiency) {
      if (ui.type && ui.type.checked) {
        ui.proficiency.textContent = "—";
        ui.proficiency.title = "NPCs have no level or proficiency bonus";
      } else {
        const level = peekInt(ui.level, 1, 1, 20);
        ui.proficiency.textContent = `Prof ${formatMod(proficiencyBonus(level))}`;
        ui.proficiency.title = `Proficiency bonus ${formatMod(proficiencyBonus(level))} at level ${level}`;
      }
    }
  }
  function makeActionSelect(options, value, className = "") {
    const select = el("select", className);
    for (const [optionValue, label] of options) {
      const option = el("option", "", label);
      option.value = optionValue;
      select.append(option);
    }
    select.value = value;
    return select;
  }
  function numberInput(value, min, max, placeholder = "") {
    const input = el("input");
    input.type = "number"; input.min = String(min); input.max = String(max); input.step = "1";
    input.value = value === null || value === undefined ? "" : String(value);
    input.placeholder = placeholder;
    return input;
  }
  function addDamagePart(container, term = { sign: 1, count: 1, sides: 6 }) {
    const isDice = term.sides !== undefined;
    const row = el("div", `damage-part ${isDice ? "dice" : "flat"}`);
    const sign = makeActionSelect([["1", "+"], ["-1", "−"]], String(term.sign ?? 1));
    sign.setAttribute("aria-label", "Sign");
    const kind = makeActionSelect([["dice", "Dice"], ["flat", "Bonus"]], isDice ? "dice" : "flat");
    kind.setAttribute("aria-label", "Damage part type");
    const diceInputs = el("span", "dice-inputs");
    const count = numberInput(term.count ?? 1, 1, 100);
    count.title = "Number of dice"; count.setAttribute("aria-label", "Number of dice");
    const sides = numberInput(term.sides ?? 6, 2, 1000);
    sides.title = "Sides per die"; sides.setAttribute("aria-label", "Die sides");
    diceInputs.append(count, sides);
    const flat = numberInput(term.value ?? 3, 0, 999999, "Bonus");
    flat.className = "flat-input"; flat.setAttribute("aria-label", "Flat damage bonus");
    const remove = el("button", "button small damage-remove", "×");
    remove.type = "button"; remove.title = "Remove damage part";
    remove.setAttribute("aria-label", "Remove damage part");
    kind.addEventListener("change", () => { row.classList.toggle("dice", kind.value === "dice"); row.classList.toggle("flat", kind.value === "flat"); });
    remove.addEventListener("click", () => row.remove());
    row.append(sign, kind, diceInputs, flat, remove);
    container.append(row);
    return row;
  }
  function makeActionCard(attack, index) {
    const card = el("article", "action-editor-card");
    card.dataset.attackId = attack.id || `attack-${index + 1}`;
    const heading = el("div", "action-editor-title");
    const title = el("strong", "", `Action ${index + 1}`);
    const remove = el("button", "button small quiet", "Remove");
    remove.type = "button";
    remove.addEventListener("click", () => {
      card.remove(); refreshActionTitles();
      if (!ui.attacks.querySelector(".action-editor-card")) ui.attacks.append(el("div", "empty", "No actions yet. Add an action to get started."));
    });
    heading.append(title, remove);

    const fields = el("div", "action-editor-fields");
    const name = el("input"); name.type = "text"; name.maxLength = 40; name.value = attack.name || ""; name.placeholder = "e.g. Longsword";
    name.addEventListener("input", () => { title.textContent = name.value.trim() || `Action ${index + 1}`; });
    fields.append(makeActionField("Name", name));
    const kind = makeActionSelect([["attack", "Attack"], ["heal", "Healing"], ["manual", "Other / manual"]], attack.kind || "attack");
    fields.append(makeActionField("Action type", kind));
    const toHit = numberInput(attack.toHit, -20, 40, "Auto-hit");
    const bonusField = makeActionField("Attack bonus (extra, blank = auto-hit)", toHit, "attack-bonus-field full");
    bonusField.classList.toggle("hidden", kind.value !== "attack");
    kind.addEventListener("change", () => bonusField.classList.toggle("hidden", kind.value !== "attack"));
    fields.append(bonusField);

    // Optional ability modifiers: attack stat (and proficiency) for the d20 roll,
    // damage stat for the damage roll. Blank keeps a manual/legacy flat value.
    const statOptions = [["", "None"], ...ABILITIES.map((a) => [a.key, `${a.label} (${a.name})`])];
    const attackStat = makeActionSelect(statOptions, attack.attackStat || "");
    attackStat.dataset.role = "attack-stat";
    attackStat.setAttribute("aria-label", "Attack ability");
    const damageStat = makeActionSelect(statOptions, attack.damageStat || "");
    damageStat.dataset.role = "damage-stat";
    damageStat.setAttribute("aria-label", "Damage ability");
    const statRow = el("div", "action-stat-row full");
    const attackStatField = makeActionField("Attack ability", attackStat);
    const damageStatField = makeActionField("Damage ability", damageStat);
    const profWrap = el("label", "action-field action-prof");
    const prof = el("input");
    prof.type = "checkbox";
    prof.checked = attack.proficient === true;
    prof.dataset.role = "proficient";
    profWrap.append(prof, document.createTextNode(" Add proficiency to attack"));
    statRow.append(attackStatField, damageStatField, profWrap);
    fields.append(statRow);
    const syncStatVisibility = () => {
      attackStatField.classList.toggle("hidden", kind.value !== "attack");
      profWrap.classList.toggle("hidden", kind.value !== "attack");
    };
    syncStatVisibility();
    kind.addEventListener("change", syncStatVisibility);

    const damageBuilder = el("div", "damage-builder");
    const damageHeading = el("div", "damage-builder-heading");
    const damageLabel = el("span", "", attack.kind === "heal" ? "Healing" : "Damage");
    const addPart = el("button", "button small quiet", "+ Add part");
    addPart.type = "button";
    const parts = el("div", "damage-parts");
    const terms = parseDice(attack.damage || "1d8") || [{ sign: 1, count: 1, sides: 8 }];
    terms.forEach((term) => addDamagePart(parts, term));
    addPart.addEventListener("click", () => addDamagePart(parts));
    damageHeading.append(damageLabel, addPart);
    damageBuilder.append(damageHeading, parts);
    fields.append(damageBuilder);
    kind.addEventListener("change", () => { damageLabel.textContent = kind.value === "heal" ? "Healing" : "Damage"; });

    const notes = el("textarea", "action-notes");
    notes.rows = 2; notes.maxLength = 160; notes.value = attack.notes || ""; notes.placeholder = "Special details, range, save DC, conditions…";
    fields.append(makeActionField("Notes (optional)", notes, "full"));
    card.append(heading, fields);
    return card;
  }
  function makeActionField(labelText, control, className = "") {
    const label = el("label", `action-field ${className}`, labelText);
    label.append(control);
    return label;
  }
  function refreshActionTitles() {
    [...ui.attacks.querySelectorAll(".action-editor-card")].forEach((card, index) => {
      const title = card.querySelector(".action-editor-title strong");
      const name = card.querySelector(".action-editor-fields input[type=text]");
      if (title && name) title.textContent = name.value.trim() || `Action ${index + 1}`;
    });
    if (ui.addAttack) ui.addAttack.disabled = state.toolsDisabled || ui.attacks.querySelectorAll(".action-editor-card").length >= 32;
  }
  function renderActionEditor(attacks) {
    ui.attacks.replaceChildren(...attacks.map((attack, index) => makeActionCard(attack, index)));
    if (!attacks.length) ui.attacks.append(el("div", "empty", "No actions yet. Add an action to get started."));
    refreshActionTitles();
    ui.attacks.querySelectorAll("input, select, textarea, button").forEach((node) => { node.disabled = state.toolsDisabled; });
  }
  function readDamageParts(card, actionName) {
    const rows = [...card.querySelectorAll(".damage-part")];
    if (!rows.length) throw new Error(`${actionName}: add at least one damage or healing part.`);
    const terms = rows.map((row) => {
      const sign = Number(row.querySelector("select[aria-label='Sign']")?.value || 1);
      const kind = row.querySelector("select[aria-label='Damage part type']")?.value;
      let term;
      if (kind === "dice") {
        const count = readNum(row.querySelector(".dice-inputs input:first-child"), `${actionName} dice count`, 1, 1, 100);
        const sides = readNum(row.querySelector(".dice-inputs input:last-child"), `${actionName} die sides`, 6, 2, 1000);
        term = `${count}d${sides}`;
      } else {
        term = String(readNum(row.querySelector(".flat-input"), `${actionName} bonus`, 0, 0, 999999));
      }
      return { sign, term };
    });
    return formatDamageParts(terms.map(({ sign, term }) => ({ sign, expression: term })));
  }
  function readActionEditor() {
    const cards = [...ui.attacks.querySelectorAll(".action-editor-card")];
    if (cards.length > 32) throw new Error("A sheet can have at most 32 actions.");
    return cards.map((card, index) => {
      const name = card.querySelector(".action-editor-fields input[type=text]")?.value.trim();
      if (!name) throw new Error(`Action ${index + 1}: enter a name.`);
      const kind = card.querySelector(".action-editor-fields select")?.value || "attack";
      const rawHit = card.querySelector(".attack-bonus-field input")?.value.trim() ?? "";
      let toHit = null;
      if (kind === "attack" && rawHit) {
        if (!/^-?\d+$/.test(rawHit)) throw new Error(`${name}: attack bonus must be a whole number or left blank for auto-hit.`);
        toHit = clamp(Number.parseInt(rawHit, 10), -20, 40);
      }
      const damage = readDamageParts(card, name);
      if (!parseDice(damage)) throw new Error(`${name}: check the damage/healing parts.`);
      const notes = card.querySelector(".action-notes")?.value.trim() || "";
      const attackStatSel = card.querySelector('[data-role="attack-stat"]');
      const damageStatSel = card.querySelector('[data-role="damage-stat"]');
      const profSel = card.querySelector('[data-role="proficient"]');
      return {
        id: card.dataset.attackId || `attack-${index + 1}`,
        name,
        kind,
        toHit: kind === "attack" ? toHit : null,
        attackStat: attackStatSel ? attackStatSel.value || null : null,
        damageStat: damageStatSel ? damageStatSel.value || null : null,
        proficient: kind === "attack" && profSel ? profSel.checked === true : false,
        damage,
        notes,
      };
    });
  }
  function readFormSheet(allowEmptyName = false) {
    const rawName = ui.name.value.trim();
    const name = rawName || (allowEmptyName ? "Unnamed" : "");
    if (!name) throw new Error("Enter a name for this token.");
    const maxHp = readNum(ui.maxHp, "Max HP", 10, 1, 9999);
    const pub = ui.public.checked;
    const stats = {};
    for (const key of ABILITY_KEYS) {
      stats[key] = readNum(ui.stats[key], `${key.toUpperCase()} score`, 10, 1, 30);
    }
    const isNpc = Boolean(ui.type?.checked);
    return normalizeSheet({
      name,
      type: isNpc ? "npc" : "pc",
      ...(isNpc ? {} : { level: readNum(ui.level, "Level", 1, 1, 20) }),
      className: ui.className?.value.trim() || "",
      ancestry: ui.ancestry?.value.trim() || "",
      background: ui.background?.value.trim() || "",
      speed: readNum(ui.speed, "Speed", 30, 0, 120),
      hp: readNum(ui.hp, "Current HP", maxHp, 0, 9999), maxHp,
      tempHp: readNum(ui.tempHp, "Temp HP", 0, 0, 999),
      ac: readNum(ui.ac, "AC", 10, 0, 60),
      initiativeBonus: readNum(ui.initiative, "Initiative bonus", 0, -20, 20),
      stats,
      playersSeeStats: pub, playersSeeHpBar: pub,
      attacks: readActionEditor(),
    });
  }
  function populateForm(sheet) {
    ui.name.value = sheet.name;
    const isNpc = sheet.type === "npc";
    if (ui.type) { ui.type.checked = isNpc; ui.type.dispatchEvent(new Event("change")); }
    if (ui.level) ui.level.value = sheet.level != null ? String(sheet.level) : "";
    if (ui.speed) ui.speed.value = String(sheet.speed);
    if (ui.className) ui.className.value = sheet.className;
    if (ui.ancestry) ui.ancestry.value = sheet.ancestry;
    if (ui.background) ui.background.value = sheet.background;
    for (const key of ABILITY_KEYS) {
      if (ui.stats[key]) ui.stats[key].value = String(sheet.stats[key]);
    }
    ui.hp.value = String(sheet.hp); ui.maxHp.value = String(sheet.maxHp);
    ui.tempHp.value = String(sheet.tempHp); ui.ac.value = String(sheet.ac);
    ui.initiative.value = String(sheet.initiativeBonus);
    ui.public.checked = sheet.playersSeeStats !== false;
    refreshDerivedStats();
    renderActionEditor(sheet.attacks);
    document.title = `${sheet.name} — Statblock`;
  }
  function showSheet(sheet, exists) { state.originalSheet = sheet; state.hadSheet = exists; populateForm(sheet); }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
  }
  function mountJsonTools() {
    if (jsonMounted) return; jsonMounted = true;
    const details = el("details", "aa-tools");
    const summary = el("summary", "", "JSON Import / Export & AI Prompt");
    const topRow = el("div", "aa-tools-row"), bottomRow = el("div", "aa-tools-row");
    const exportBtn = el("button", "aa-btn-sm", "Export JSON");
    const downloadBtn = el("button", "aa-btn-sm", "Download .json");
    const importBtn = el("button", "aa-btn-sm", "Import .json");
    const promptBtn = el("button", "aa-btn-sm", "AI Prompt");
    const loadBtn = el("button", "aa-btn-sm", "Load JSON into Editor");
    const clearBtn = el("button", "aa-btn-sm", "Clear");
    [exportBtn, downloadBtn, importBtn, promptBtn, loadBtn, clearBtn].forEach((b) => { b.type = "button"; });
    importBtn.disabled = state.toolsDisabled; loadBtn.disabled = state.toolsDisabled;
    const fileInput = document.createElement("input");
    fileInput.type = "file"; fileInput.accept = ".json,application/json"; fileInput.style.display = "none";
    const box = el("textarea", "aa-json-box");
    box.rows = 6; box.spellcheck = false;
    box.placeholder = "Paste character JSON here, or click Export JSON / AI Prompt...";
    const readExportable = () => {
      try { return readFormSheet(true); }
      catch (err) { setStatus(err.message || "Fix the form before exporting.", "error"); return null; }
    };
    const applyJson = (raw) => {
      if (state.toolsDisabled) return;
      try {
        populateForm(parseSheetJson(raw));
        setStatus("JSON loaded into editor. Tweak fields if needed, then click Save.", "ok");
      } catch (err) { setStatus(err.message || "Could not import JSON.", "error"); }
    };
    exportBtn.addEventListener("click", async () => {
      const sheet = readExportable(); if (!sheet) return;
      const json = exportSheetJson(sheet);
      box.value = json;
      const copied = await copyText(json);
      setStatus(copied ? "Exported JSON copied to clipboard." : "Exported JSON shown below (press Ctrl+C to copy).", "ok");
    });
    downloadBtn.addEventListener("click", () => {
      const sheet = readExportable(); if (!sheet) return;
      const json = exportSheetJson(sheet);
      const slug = sheet.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "character";
      const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url; a.download = `${slug}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(`Downloaded ${slug}.json.`, "ok");
    });
    importBtn.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (!file) return;
      try { const text = await file.text(); box.value = text; applyJson(text); }
      catch { setStatus("Could not read that file.", "error"); }
    });
    promptBtn.addEventListener("click", async () => {
      const hint = ui.name?.value?.trim();
      const prompt = buildAiPrompt(hint && hint !== "New Character" ? hint : "");
      box.value = prompt;
      const copied = await copyText(prompt);
      setStatus(copied ? "AI prompt copied! Paste into an AI, then paste its JSON back here."
        : "AI prompt shown below (press Ctrl+C to copy).", "ok");
    });
    loadBtn.addEventListener("click", () => applyJson(box.value));
    clearBtn.addEventListener("click", () => { box.value = ""; });
    topRow.append(exportBtn, downloadBtn, importBtn, promptBtn);
    bottomRow.append(loadBtn, clearBtn);
    details.append(summary, topRow, box, bottomRow, fileInput);
    if (ui.status?.parentElement) ui.status.insertAdjacentElement("afterend", details);
    else document.body.appendChild(details);
    jsonTools = { loadBtn, importBtn };
  }
  async function save() {
    if (state.saving) return;
    state.saving = true;
    try {
      const sheet = readFormSheet(false);
      if (libraryMode) {
        const { library, entry } = upsertLibraryEntry(await loadLibrary(), sheet, { replaceId: libraryId });
        await storeLibrary(library);
        state.originalSheet = entry.sheet;
        setStatus(`Saved “${entry.sheet.name}” to the library.`, "ok");
        signalLibraryChanged();
        return;
      }
      let ops;
      if (!state.hadSheet || !state.originalSheet) ops = [{ op: "replace", sheet }];
      else {
        ops = [];
        for (const f of ["name", "level", "className", "ancestry", "background", "speed",
          "maxHp", "hp", "tempHp", "ac", "initiativeBonus", "playersSeeStats", "playersSeeHpBar"]) {
          if (sheet[f] !== state.originalSheet[f]) ops.push({ op: "set", field: f, value: sheet[f] });
        }
        if (ABILITY_KEYS.some((key) => sheet.stats[key] !== state.originalSheet.stats[key])) {
          ops.push({ op: "set", field: "stats", value: sheet.stats });
        }
        if (formatActionLines(sheet.attacks) !== formatActionLines(state.originalSheet.attacks)) {
          ops.push({ op: "set", field: "attacks", value: sheet.attacks });
        }
      }
      if (!ops.length) return setStatus("No changes.", "ok");
      const res = await mutateSheet(tokenId, ops);
      if (res.status === "applied") { state.originalSheet = sheet; state.hadSheet = true; setStatus("Saved.", "ok"); }
      else if (res.status === "pending") setStatus("Sent to the GM. The scene will update when applied.", "warn");
      else setStatus(res.error ? "Could not save this statblock." : "No token was updated.", "error");
    } catch (err) { setStatus(err.message || "Could not save this statblock.", "error"); }
    finally { state.saving = false; }
  }
  async function remove() {
    if (libraryMode) {
      try {
        await storeLibrary(removeLibraryEntry(await loadLibrary(), libraryId));
        setStatus("Removed from the library.", "ok");
        signalLibraryChanged();
        disableEditor();
      } catch { setStatus("Could not remove this library entry.", "error"); }
      return;
    }
    const res = await mutateSheet(tokenId, [{ op: "remove" }]);
    if (res.status === "applied") { state.originalSheet = null; state.hadSheet = false; setStatus("Statblock removed.", "ok"); }
    else if (res.status === "pending") setStatus("Remove request sent to the GM.", "warn");
    else setStatus("Could not remove this statblock.", "error");
  }
  let domWired = false;
  if (!domWired) {
    domWired = true;
    for (const key of ABILITY_KEYS) {
      ui.stats[key]?.addEventListener("input", refreshDerivedStats);
      ui.stats[key]?.addEventListener("change", refreshDerivedStats);
    }
    ui.level?.addEventListener("input", refreshDerivedStats);
    ui.level?.addEventListener("change", refreshDerivedStats);
    const toggleLevelVisibility = () => {
      const isNpc = Boolean(ui.type?.checked);
      ui.levelRow?.classList.toggle("hidden", isNpc);
      refreshDerivedStats();
    };
    ui.type?.addEventListener("change", toggleLevelVisibility);
    ui.type?.addEventListener("input", toggleLevelVisibility);
    ui.addAttack?.addEventListener("click", () => {
      if (state.toolsDisabled) return;
      const count = ui.attacks.querySelectorAll(".action-editor-card").length;
      if (count >= 32) return setStatus("A sheet can have at most 32 actions.", "warn");
      ui.attacks.querySelector(".empty")?.remove();
      const card = makeActionCard({
        id: `new-action-${state.nextActionId++}`, name: "New action", kind: "attack", toHit: 0,
        attackStat: null, damageStat: null, proficient: false, damage: "1d8", notes: "",
      }, count);
      ui.attacks.append(card);
      refreshActionTitles();
      card.querySelector("input[type=text]")?.focus();
    });
    ui.save?.addEventListener("click", save);
    ui.remove?.addEventListener("click", () => remove().catch(() => setStatus("Could not remove this statblock.", "error")));
    ui.close?.addEventListener("click", close);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") save();
    });
  }
  OBR?.onReady?.(async () => {
    mountJsonTools();
    OBR.theme?.onChange?.(syncTheme);
    await syncTheme();
    if (libraryMode) {
      const entry = findLibraryEntry(await loadLibrary(), { id: libraryId });
      if (!entry) { setStatus("This library entry no longer exists.", "error"); return disableEditor(); }
      // Entries are templates: current/temp HP are decided when the entry is applied.
      for (const id of ["sheet-hp", "sheet-temp-hp"]) $(id)?.closest("label")?.classList.add("hidden");
      document.querySelector(".subtitle")?.replaceChildren("Library statblock · applied to tokens at full health");
      if (ui.remove) ui.remove.textContent = "Remove from library";
      showSheet(entry.sheet, true);
      return;
    }
    if (!tokenId) { setStatus("No token was supplied.", "error"); return disableEditor(); }
    const item = await getItem(tokenId);
    if (!item) { setStatus("Token not found in this scene.", "error"); return disableEditor(); }
    const sheet = sheetFromItem(item);
    const role = await getRole();
    if (sheet && sheet.playersSeeStats === false && role !== "GM") {
      setStatus("This statblock is private. Ask the GM to edit it.", "warn");
      return disableEditor();
    }
    const fresh = defaultSheet(item.name || item.text?.plainText);
    if (role === "GM") fresh.playersSeeStats = false;
    showSheet(sheet || fresh, Boolean(sheet));
  });
}
// ------------------------------- token health bars & persistent background page
/**
 * Look of the map HP bar. It borrows Owlbear's own label chrome — the slate
 * label surface, Roboto, a soft light edge — so the bar reads as native UI
 * rather than a pasted-on rectangle. The bar is three stacked attachments:
 * track, inset fill, and a centred "current/max" label.
 */
const HP_BAR_STYLE = Object.freeze({
  fontFamily: "Roboto", fontWeight: 500, lineHeight: 1.2, padding: 0,
  trackColor: "#3d4051", trackOpacity: 0.86,
  edgeColor: "#ffffff", edgeOpacity: 0.14, edgeWidth: 1,
  inset: 2,
  textColor: "#ffffff", textOpacity: 0.96,
  textOutlineColor: "#000000", textOutlineOpacity: 0.5, textOutlineWidth: 2,
});
const HP_FILL_COLORS = Object.freeze({ low: "#e5584f", hurt: "#f0a44a", fine: "#54c17b" });
/** Text-style keys mirrored on a text spec so sameBar() can compare them. */
const TEXT_STYLE_KEYS = Object.freeze([
  "fontFamily", "fontWeight", "fontSize", "lineHeight", "padding", "textAlign", "textAlignVertical",
  "fillColor", "fillOpacity", "strokeColor", "strokeOpacity", "strokeWidth",
]);
export function healthBarSpecs(item, sheet, sceneDpi = 150) {
  const imgW = item.image?.width || sceneDpi;
  const imgH = item.image?.height || sceneDpi;
  const itemDpi = item.grid?.dpi || sceneDpi;
  const scaleX = Math.abs(item.scale?.x ?? 1);
  const scaleY = Math.abs(item.scale?.y ?? 1);
  const offX = item.grid?.offset?.x ?? imgW / 2;
  const offY = item.grid?.offset?.y ?? imgH / 2;
  const tokenW = (imgW / itemDpi) * sceneDpi * scaleX;
  const centerX = item.position.x + ((imgW / 2 - offX) / itemDpi) * sceneDpi * (item.scale?.x ?? 1);
  const bottomY = item.position.y + ((imgH - offY) / itemDpi) * sceneDpi * scaleY;
  const width = clamp(tokenW * 0.8, 60, 240);
  const height = clamp(sceneDpi * 0.1, 12, 18);
  const x = centerX - width / 2, y = bottomY + 4;
  const ratio = clamp(sheet.hp / Math.max(1, sheet.maxHp), 0, 1);
  const { inset } = HP_BAR_STYLE;
  const fillW = Math.max(1, Math.round(Math.max(1, width - inset * 2) * ratio));
  const fillColor = ratio <= 0.25 ? HP_FILL_COLORS.low : ratio <= 0.5 ? HP_FILL_COLORS.hurt : HP_FILL_COLORS.fine;
  const visible = item.visible !== false;
  const common = { tokenId: item.id, height, visible };
  return [
    { ...common, id: `${item.id}-hp-bg`, kind: "shape", part: "bg", x, y, width,
      fillColor: HP_BAR_STYLE.trackColor, fillOpacity: HP_BAR_STYLE.trackOpacity,
      strokeColor: HP_BAR_STYLE.edgeColor, strokeOpacity: HP_BAR_STYLE.edgeOpacity,
      strokeWidth: HP_BAR_STYLE.edgeWidth, zIndex: 1 },
    { ...common, id: `${item.id}-hp-fill`, kind: "shape", part: "fill",
      x: x + inset, y: y + inset, width: fillW, height: height - inset * 2,
      fillColor, fillOpacity: ratio > 0 ? 1 : 0,
      strokeColor: "#000000", strokeOpacity: 0, strokeWidth: 0, zIndex: 2 },
    { ...common, id: `${item.id}-hp-text`, kind: "text", part: "text", x, y, width,
      plainText: `${sheet.hp}/${sheet.maxHp}`, zIndex: 3,
      fontFamily: HP_BAR_STYLE.fontFamily, fontWeight: HP_BAR_STYLE.fontWeight,
      fontSize: clamp(Math.round(height * 0.72), 9, 13),
      lineHeight: HP_BAR_STYLE.lineHeight, padding: HP_BAR_STYLE.padding,
      textAlign: "CENTER", textAlignVertical: "MIDDLE",
      fillColor: HP_BAR_STYLE.textColor, fillOpacity: HP_BAR_STYLE.textOpacity,
      strokeColor: HP_BAR_STYLE.textOutlineColor, strokeOpacity: HP_BAR_STYLE.textOutlineOpacity,
      strokeWidth: HP_BAR_STYLE.textOutlineWidth },
  ];
}
/** Turn a bar spec into an Owlbear item: a rectangle for shapes, a fixed-box PLAIN text for the label. */
function makeBarItem(spec) {
  const attach = (builder) => builder
    .id(spec.id).position({ x: spec.x, y: spec.y })
    .fillColor(spec.fillColor).fillOpacity(spec.fillOpacity)
    .strokeColor(spec.strokeColor).strokeOpacity(spec.strokeOpacity).strokeWidth(spec.strokeWidth)
    .layer("ATTACHMENT").zIndex(spec.zIndex).attachedTo(spec.tokenId)
    .disableAttachmentBehavior(["ROTATION", "COPY"]).locked(true).disableHit(true)
    .visible(spec.visible).metadata({ [OVERLAY_KEY]: { tokenId: spec.tokenId, part: spec.part } });
  if (spec.kind === "text") {
    if (!buildText) return null;
    // Text items anchor at their top-left and size to width/height, so the box
    // spans the whole bar and the label lands exactly over its middle.
    return attach(buildText())
      .name("HP text").textType("PLAIN").plainText(spec.plainText)
      .richText([{ type: "paragraph", children: [{ text: spec.plainText }] }])
      .width(spec.width).height(spec.height)
      .fontFamily(spec.fontFamily).fontWeight(spec.fontWeight).fontSize(spec.fontSize)
      .textAlign(spec.textAlign).textAlignVertical(spec.textAlignVertical)
      .lineHeight(spec.lineHeight).padding(spec.padding)
      .build();
  }
  if (!buildShape) return null;
  return attach(buildShape())
    .name(spec.part === "fill" ? "HP fill" : "HP bar").shapeType("RECTANGLE").width(spec.width).height(spec.height)
    .build();
}
const near = (a, b) => Math.abs((a ?? 0) - b) < 0.5;
function sameBar(item, spec) {
  if (item.visible !== spec.visible || !near(item.position?.x, spec.x) || !near(item.position?.y, spec.y)) return false;
  if (spec.kind === "text") {
    const t = item.text;
    return Boolean(t) && t.type === "PLAIN" && t.plainText === spec.plainText
      && near(t.width, spec.width) && near(t.height, spec.height)
      && TEXT_STYLE_KEYS.every((k) => t.style?.[k] === spec[k]);
  }
  return near(item.width, spec.width) && near(item.height, spec.height)
    && item.style?.fillColor === spec.fillColor
    && item.style?.fillOpacity === spec.fillOpacity
    && item.style?.strokeColor === spec.strokeColor
    && item.style?.strokeOpacity === spec.strokeOpacity
    && item.style?.strokeWidth === spec.strokeWidth;
}
function startBackgroundPage() {
  const state = { role: "PLAYER" };
  let syncingBars = false, resyncBars = false;
  function showCombatEvent(ev) {
    if (!ev || typeof ev !== "object") return;
    const who = ev.attackerName || "Someone";
    const tgt = ev.targetName || "a target";
    const atk = ev.attackName ? ` (${ev.attackName})` : "";
    const amt = Number(ev.amount) > 0 ? ` — ${ev.amount}` : "";
    const messages = {
      crit: `${who} scores a critical hit on ${tgt}${atk}${amt}!`,
      hit: `${who} hits ${tgt}${atk}${amt}.`,
      miss: `${who} misses ${tgt}${atk}.`,
      fumble: `${who} rolls a natural 1${atk}.`,
      heal: `${who} heals ${tgt}${amt}.`,
    };
    if (messages[ev.outcome]) notify(messages[ev.outcome], ev.outcome === "crit" || ev.outcome === "heal" ? "SUCCESS" : "INFO");
  }
  async function renderHealthBars() {
    if (!buildShape || !buildText || !(await OBR.scene.isReady().catch(() => false))) return;
    const [items, localItems, dpi] = await Promise.all([
      OBR.scene.items.getItems(() => true),
      OBR.scene.local.getItems((i) => Boolean(i.metadata?.[OVERLAY_KEY])),
      OBR.scene.grid.getDpi().catch(() => 150),
    ]);
    const desired = new Map();
    for (const item of items) {
      if (!isToken(item)) continue;
      const sheet = sheetFromItem(item);
      if (!sheet) continue;
      if (state.role !== "GM" && (item.visible === false || sheet.playersSeeStats === false)) continue;
      for (const spec of healthBarSpecs(item, sheet, dpi)) desired.set(spec.id, spec);
    }
    const existing = new Map(localItems.map((i) => [i.id, i]));
    const toDelete = localItems.filter((i) => !desired.has(i.id)).map((i) => i.id);
    const toAdd = [], toUpdate = new Map();
    for (const [id, spec] of desired) {
      const cur = existing.get(id);
      if (!cur) { const item = makeBarItem(spec); if (item) toAdd.push(item); }
      else if (!sameBar(cur, spec)) toUpdate.set(id, spec);
    }
    if (toDelete.length) await OBR.scene.local.deleteItems(toDelete);
    if (toAdd.length) await OBR.scene.local.addItems(toAdd);
    if (toUpdate.size) {
      await OBR.scene.local.updateItems([...toUpdate.keys()], (drafts) => {
        for (const d of drafts) {
          const s = toUpdate.get(d.id);
          if (!s) continue;
          d.position = { x: s.x, y: s.y };
          d.visible = s.visible;
          if (s.kind === "text") {
            const t = d.text || (d.text = { richText: [], plainText: "", type: "PLAIN", width: "AUTO", height: "AUTO", style: {} });
            t.type = "PLAIN"; t.plainText = s.plainText; t.width = s.width; t.height = s.height;
            t.richText = [{ type: "paragraph", children: [{ text: s.plainText }] }];
            t.style = t.style || {};
            for (const k of TEXT_STYLE_KEYS) t.style[k] = s[k];
          } else {
            d.width = s.width; d.height = s.height;
            d.style = d.style || {};
            d.style.fillColor = s.fillColor; d.style.fillOpacity = s.fillOpacity;
            d.style.strokeColor = s.strokeColor; d.style.strokeOpacity = s.strokeOpacity; d.style.strokeWidth = s.strokeWidth;
          }
        }
      });
    }
  }
  async function syncHealthBars() {
    if (syncingBars) { resyncBars = true; return; }
    syncingBars = true;
    try { do { resyncBars = false; await renderHealthBars(); } while (resyncBars); }
    catch (err) { warn("syncHealthBars failed", err); }
    syncingBars = false;
  }
  const syncScene = () => {
    syncHealthBars();
    if (state.role === "GM") OBR.scene.items.getItems(() => true).then((items) => repairTurn(items)).catch(() => {});
  };
  let subscribed = false;
  OBR?.onReady?.(async () => {
    state.role = await getRole();
    await registerContextMenus().catch((err) => warn("registerContextMenus failed", err));
    if (!subscribed) {
      subscribed = true;
      OBR.broadcast?.onMessage?.(CHANNEL, ({ data }) => {
        if (!data || typeof data !== "object") return;
        if (data.type === "combat-event") showCombatEvent(data.event);
        else if (data.type === "undo-result" && data.status === "undone") notify(`Undid: ${data.label}`, "INFO");
        else if (state.role === "GM" && data.type === "sheet-op") applySheetRequest(data).catch((e) => warn("sheet-op failed", e));
        else if (state.role === "GM" && data.type === "initiative-op") applyInitiativeRequest(data).catch((e) => warn("initiative-op failed", e));
        else if (state.role === "GM" && data.type === "undo") applyUndoRequest(data).catch((e) => warn("undo failed", e));
      });
      OBR.player?.onChange?.((p) => { state.role = p.role || "PLAYER"; syncScene(); });
      OBR.scene?.items?.onChange?.((items) => {
        syncHealthBars();
        if (state.role === "GM") repairTurn(items).catch((e) => warn("repairTurn failed", e));
      });
      OBR.scene?.onReadyChange?.((ready) => { if (ready) syncScene(); });
    }
    if (await OBR.scene.isReady().catch(() => false)) syncScene();
  });
}
// ------------------------------- bootstrap
if (typeof document !== "undefined") {
  if (!OBR) warn("Owlbear SDK not loaded; Arcane Arena will not start.");
  else {
    const pages = { panel: startPanelPage, editor: startEditorPage, background: startBackgroundPage };
    const app = document.body?.dataset?.app;
    const start = pages[app];
    if (start) start();
    else if (app) warn(`Unknown app "${app}"`);
  }
}

/**
 * Arcane Arena — character sheet model
 * Schema, normalization (for LLM/JSON imports) and HP math.
 */
import { ABILITIES, CONDITIONS, ID } from "./constants.mjs";
import { parseDice } from "./dice.mjs";

/** Ability modifier from a score (5e formula) */
export function abilityMod(score) {
  const s = Number(score);
  if (!Number.isFinite(s)) return 0;
  return Math.floor((s - 10) / 2);
}

/** Create an empty sheet */
export function defaultSheet(name = "New Character") {
  const abilities = {};
  for (const a of ABILITIES) abilities[a] = 10;
  const saves = {};
  for (const a of ABILITIES) saves[a] = null; // null = use ability mod
  return {
    version: 1,
    name,
    sheetType: "pc", // "pc" | "npc"
    maxHp: 10,
    hp: 10,
    tempHp: 0,
    ac: 12,
    speed: 30,
    initiativeBonus: 0,
    abilities,
    saves,
    attacks: [],
    conditions: [],
    showHpBar: true,
    playersSeeHpBar: true,
  };
}

/** Normalize a list of condition names against the known 5e list */
export function normalizeConditions(input) {
  const list = Array.isArray(input) ? input : typeof input === "string" ? input.split(/[,;]/) : [];
  const out = [];
  for (const raw of list) {
    const key = String(raw || "").trim().toLowerCase();
    const match = CONDITIONS.find((c) => c.toLowerCase() === key);
    if (match && !out.includes(match)) out.push(match);
  }
  return out.slice(0, CONDITIONS.length);
}

/** Coerce an arbitrary value into a finite integer with a fallback */
function toInt(value, fallback, { min = -99, max = 9999 } = {}) {
  if (typeof value === "string") {
    const cleaned = value.replace(/^[+-]/, (m) => (m === "-" ? "-" : "")).trim();
    const n = parseInt(cleaned, 10);
    if (Number.isFinite(n)) {
      return Math.min(max, Math.max(min, n));
    }
    return fallback;
  }
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback;
}

/** Accept STR/Str/str/Strength etc. and return the canonical key */
function normalizeAbilityKey(key) {
  const k = String(key).toLowerCase();
  const direct = k.slice(0, 3);
  if (ABILITIES.includes(direct)) return direct;
  const aliases = { strength: "str", dexterity: "dex", constitution: "con", intelligence: "int", wisdom: "wis", charisma: "cha" };
  return aliases[k] || null;
}

/** Normalize an abilities or saves object */
function normalizeAbilityMap(input, { nullMeansAbilityMod = false } = {}) {
  const out = {};
  for (const a of ABILITIES) out[a] = nullMeansAbilityMod ? null : 10;
  if (input && typeof input === "object") {
    for (const [rawKey, rawValue] of Object.entries(input)) {
      const key = normalizeAbilityKey(rawKey);
      if (!key) continue;
      if (rawValue === null || rawValue === undefined || rawValue === "") {
        out[key] = nullMeansAbilityMod ? null : 10;
      } else {
        const n = typeof rawValue === "number" ? rawValue : parseInt(String(rawValue).replace(/[^-\d]/g, ""), 10);
        out[key] = Number.isFinite(n) ? n : nullMeansAbilityMod ? null : 10;
      }
    }
  }
  return out;
}

/** Look up a value trying several key spellings, case-insensitively */
function getAny(obj, ...keys) {
  if (!obj || typeof obj !== "object") return undefined;
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) return obj[key];
  }
  const lower = {};
  for (const [k, v] of Object.entries(obj)) lower[k.toLowerCase()] = v;
  for (const key of keys) {
    const v = lower[key.toLowerCase()];
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
}

/**
 * Normalize one damage entry. Accepts:
 *   "2d6+3", {dice:"2d6", bonus:3, type:"fire"}, {formula:...}, numbers...
 * The dice part is always reduced to a pure "XdY" string; flat bonuses are
 * moved into `bonus` so crits double dice only.
 */
function normalizeDamageEntry(entry, fallbackType = "slashing") {
  if (entry === null || entry === undefined) return null;
  let rawDice = "";
  let extraBonus = 0;
  if (typeof entry === "string" || typeof entry === "number") {
    rawDice = typeof entry === "number" ? String(entry) : entry.trim();
  } else if (typeof entry === "object") {
    rawDice = String(entry.dice ?? entry.formula ?? entry.expression ?? entry.damage ?? "").trim();
    extraBonus = toInt(entry.bonus ?? entry.mod ?? 0, 0, { min: -50, max: 99 });
  } else {
    return null;
  }
  if (!rawDice && !extraBonus) return null;
  const parsed = parseDice(rawDice);
  if (parsed === null && rawDice) return null;
  const dice = parsed && parsed.count > 0 ? `${parsed.count}d${parsed.sides}` : "";
  const bonus = (parsed ? parsed.bonus : 0) + extraBonus;
  const type = normalizeDamageType(
    (typeof entry === "object" ? entry.type ?? entry.damageType ?? entry.dtype : undefined) ?? fallbackType
  );
  return { dice, bonus, type };
}

const KNOWN_DAMAGE_TYPES = [
  "slashing", "piercing", "bludgeoning", "fire", "cold", "lightning", "thunder",
  "poison", "acid", "radiant", "necrotic", "psychic", "force", "healing", "physical",
];

export function normalizeDamageType(type) {
  const t = String(type || "").toLowerCase().trim();
  if (!t) return "slashing";
  if (KNOWN_DAMAGE_TYPES.includes(t)) return t;
  const aliases = {
    slash: "slashing", pierce: "piercing", bludgeon: "bludgeoning", blunt: "bludgeoning",
    ice: "cold", frost: "cold", elec: "lightning", shock: "lightning", radiance: "radiant",
    holy: "radiant", shadow: "necrotic", necro: "necrotic", mind: "psychic",
    heal: "healing", heals: "healing", cure: "healing", magic: "force", arcane: "force",
  };
  return aliases[t] || "physical";
}

function normalizeSave(save) {
  if (!save || typeof save !== "object") return null;
  const ability = normalizeAbilityKey(save.ability ?? save.stat ?? save.save ?? "") || "dex";
  const dc = toInt(save.dc ?? save.DC ?? save.difficulty, 13, { min: 1, max: 40 });
  const halfOnSuccess = save.halfOnSuccess ?? save.half ?? save.halfDamage;
  return { ability, dc, halfOnSuccess: Boolean(halfOnSuccess) };
}

/**
 * Normalize a single attack from arbitrary (possibly LLM generated) JSON.
 * Accepted shape:
 * {
 *   name, toHit, kind ("attack"|"save"|"heal"),
 *   damage: "2d6+3" | [{dice,bonus,type}],
 *   damageType, range, notes,
 *   save: {ability, dc, halfOnSuccess}
 * }
 */
export function normalizeAttack(input, index = 0) {
  if (!input || typeof input !== "object") return null;
  const name = String(input.name ?? input.attackName ?? input.title ?? `Attack ${index + 1}`).slice(0, 40);
  let kind = String(input.kind ?? input.type ?? "").toLowerCase();
  if (kind === "weapon") kind = "attack";
  if (kind === "spell") kind = input.save ? "save" : "attack";
  if (!["attack", "save", "heal"].includes(kind)) {
    kind = input.save && typeof input.save === "object" ? "save" : input.heal === true || input.healing === true ? "heal" : "attack";
  }
  if (kind === "heal" && input.save) kind = "save";

  const rawDamage = input.damage ?? input.damageFormula ?? input.dice ?? input.formula;
  let damage = [];
  if (Array.isArray(rawDamage)) {
    damage = rawDamage.map((d) => normalizeDamageEntry(d, kind === "heal" ? "healing" : input.damageType)).filter(Boolean);
  } else {
    const entry = normalizeDamageEntry(rawDamage, kind === "heal" ? "healing" : input.damageType);
    if (entry) damage = [entry];
  }
  if (!damage.length && kind === "heal") {
    damage = [{ dice: "1d8", bonus: 0, type: "healing" }];
  }
  if (kind === "heal" && damage.length) {
    damage = damage.map((d) => ({ ...d, type: "healing" }));
  }

  const save = normalizeSave(input.save);
  // Auto-hit attacks (e.g. Magic Missile) skip the d20 entirely
  const autoHit = input.autoHit === true || input.toHit === null;
  let toHitValue = null;
  if (!autoHit) {
    toHitValue = toInt(input.toHit ?? input.attackBonus ?? input.hit ?? input.modifier ?? 0, 0, { min: -20, max: 40 });
  }

  return {
    id: String(input.id ?? `atk-${Date.now().toString(36)}-${index}-${Math.floor(Math.random() * 1e6).toString(36)}`).slice(0, 48),
    name,
    kind,
    toHit: kind === "attack" ? toHitValue : 0,
    damage,
    save: kind === "save" ? save : null,
    range: String(input.range ?? "").slice(0, 24),
    notes: String(input.notes ?? input.description ?? "").slice(0, 200),
  };
}

/** Get a save bonus for a sheet: explicit save override, else ability mod, else 0 */
export function saveBonus(sheet, abilityKey) {
  if (!sheet) return 0;
  const explicit = sheet.saves?.[abilityKey];
  if (Number.isFinite(explicit)) return explicit;
  const score = sheet.abilities?.[abilityKey];
  return Number.isFinite(score) ? abilityMod(score) : 0;
}

/**
 * Normalize a full sheet from arbitrary JSON (import / LLM output).
 * Throws a descriptive Error when the input is unusable.
 */
export function normalizeSheet(input) {
  if (!input || typeof input !== "object") {
    throw new Error("Sheet JSON must be an object");
  }
  // Accept either the raw shape or a wrapped { sheet: {...} } / { character: {...} }
  const source = input.sheet && typeof input.sheet === "object" ? input.sheet
    : input.character && typeof input.character === "object" ? input.character
    : input;

  const name = String(source.name ?? source.characterName ?? "Unnamed").slice(0, 48) || "Unnamed";
  const sheetType = String(source.sheetType ?? source.type ?? "").toLowerCase() === "npc" ? "npc" : "pc";

  const maxHp = toInt(source.maxHp ?? source.hpMax ?? source.max_hit_points ?? source.hitPoints?.max ?? 10, 10, { min: 1, max: 9999 });
  const rawHp = toInt(getAny(source, "hp", "currentHp") ?? source.hitPoints?.current ?? maxHp, maxHp, { min: 0, max: 9999 });
  const tempHp = toInt(getAny(source, "tempHp", "temp"), 0, { min: 0, max: 999 });

  const abilities = normalizeAbilityMap(source.abilities ?? source.abilityScores ?? source.stats ?? source.scores, {});
  const saves = normalizeAbilityMap(source.saves ?? source.savingThrows ?? source.saveBonuses, { nullMeansAbilityMod: true });

  const rawAttacks = source.attacks ?? source.actions ?? source.attackList ?? [];
  const attackList = Array.isArray(rawAttacks) ? rawAttacks : [];
  const attacks = attackList
    .map((a, i) => normalizeAttack(a, i))
    .filter(Boolean)
    .slice(0, 24);

  const sheet = {
    version: 1,
    name,
    sheetType,
    maxHp,
    hp: Math.min(rawHp, maxHp),
    tempHp,
    ac: toInt(source.ac ?? source.armorClass ?? 12, 12, { min: 0, max: 60 }),
    speed: toInt(source.speed ?? 30, 30, { min: 0, max: 400 }),
    initiativeBonus: toInt(source.initiativeBonus ?? source.initiative ?? 0, 0, { min: -10, max: 20 }),
    abilities,
    saves,
    attacks,
    conditions: normalizeConditions(source.conditions ?? source.status),
    showHpBar: source.showHpBar !== false && source.hpBar !== false,
    playersSeeHpBar: sheetType === "pc" ? source.playersSeeHpBar !== false : source.playersSeeHpBar === true,
  };
  return sheet;
}

/** Read a sheet from an item's metadata (or null) */
export function sheetFromItem(item) {
  if (!item || !item.metadata) return null;
  const raw = item.metadata[`${ID}/sheet`];
  if (!raw || typeof raw !== "object") return null;
  try {
    return normalizeSheet(raw);
  } catch {
    return null;
  }
}

/**
 * Apply damage to a sheet (mutates and returns a result summary).
 * Temporary HP absorbs first, per 5e rules.
 */
export function applyDamage(sheet, amount) {
  const dmg = Math.max(0, Math.trunc(amount));
  let remaining = dmg;
  let absorbedByTemp = 0;
  if (sheet.tempHp > 0) {
    absorbedByTemp = Math.min(sheet.tempHp, remaining);
    sheet.tempHp -= absorbedByTemp;
    remaining -= absorbedByTemp;
  }
  const hpBefore = sheet.hp;
  sheet.hp = Math.max(0, sheet.hp - remaining);
  const dealt = hpBefore - sheet.hp;
  return {
    total: dmg,
    absorbedByTemp,
    dealt,
    hp: sheet.hp,
    downed: hpBefore > 0 && sheet.hp <= 0,
  };
}

/** Heal a sheet (mutates). Returns the amount actually restored. */
export function applyHealing(sheet, amount) {
  const heal = Math.max(0, Math.trunc(amount));
  const before = sheet.hp;
  sheet.hp = Math.min(sheet.maxHp, sheet.hp + heal);
  return sheet.hp - before;
}

/** Add temporary HP (never stacks, takes the higher value, per 5e) */
export function applyTempHp(sheet, amount) {
  const temp = Math.max(0, Math.trunc(amount));
  sheet.tempHp = Math.max(sheet.tempHp, temp);
  return sheet.tempHp;
}

/** Coarse health descriptor for players who may not see exact numbers */
export function healthWord(sheet) {
  if (!sheet) return "";
  if (sheet.hp <= 0) return "Down";
  const pct = sheet.hp / Math.max(1, sheet.maxHp);
  if (pct <= 0.25) return "Critical";
  if (pct <= 0.5) return "Bloodied";
  if (pct < 1) return "Wounded";
  return "Healthy";
}

/** Short ability summary for the panel header */
export function sheetSummary(sheet) {
  if (!sheet) return "";
  return `AC ${sheet.ac} · HP ${sheet.hp}/${sheet.maxHp}${sheet.tempHp ? ` (+${sheet.tempHp} temp)` : ""}`;
}

/* ------------------------------------------------------------------ ops */
/**
 * Sheet OPS — the only way a sheet changes.
 *
 * Small, serializable, order-independent-enough mutations applied to the
 * LIVE sheet inside a read-modify-write (`store.mutateSheet`). No UI ever
 * writes a whole sheet it read earlier; it describes the change and the
 * change is applied to whatever the sheet is *now*. The same op list can be
 * forwarded to the GM when a player lacks permission.
 *
 *   { op:"set", path:"hp"|"abilities.str"|"saves.dex"|…, value }
 *   { op:"damage", n }  { op:"heal", n }  { op:"temp", n }
 *   { op:"condition", name, on:true|false }   (omit `on` to toggle)
 *   { op:"attack-add", attack }  { op:"attack-del", id }
 *   { op:"attack-set", id, field, value }     field: name|kind|toHit|range|notes|dice|bonus|type|save.ability|save.dc|save.halfOnSuccess
 *   { op:"replace", sheet }
 *
 * Returns { sheet, downed }. `sheet` is re-normalized (clamps, defaults).
 */
export function applySheetOps(sheet, ops) {
  let s = sheet;
  let downed = false;
  for (const op of ops || []) {
    if (!op || typeof op !== "object") continue;
    switch (op.op) {
      case "set": {
        const parts = String(op.path || "").split(".");
        if (!parts[0]) break;
        let target = s;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!target[parts[i]] || typeof target[parts[i]] !== "object") target[parts[i]] = {};
          target = target[parts[i]];
        }
        target[parts[parts.length - 1]] = op.value;
        break;
      }
      case "damage":
        downed = applyDamage(s, op.n).downed || downed;
        break;
      case "heal":
        applyHealing(s, op.n);
        break;
      case "temp":
        applyTempHp(s, op.n);
        break;
      case "condition": {
        const list = Array.isArray(s.conditions) ? s.conditions : [];
        const has = list.includes(op.name);
        const want = op.on === undefined ? !has : Boolean(op.on);
        s.conditions = want ? (has ? list : [...list, op.name]) : list.filter((c) => c !== op.name);
        break;
      }
      case "attack-add": {
        const list = Array.isArray(s.attacks) ? s.attacks : [];
        const attack = normalizeAttack(op.attack || { name: "New attack" }, list.length);
        if (attack) s.attacks = [...list, attack];
        break;
      }
      case "attack-del":
        s.attacks = (s.attacks || []).filter((a) => a.id !== op.id);
        break;
      case "attack-set": {
        const a = (s.attacks || []).find((x) => x.id === op.id);
        if (!a) break;
        const f = op.field;
        if (f === "dice" || f === "bonus" || f === "type") {
          const d = { dice: "", bonus: 0, type: "slashing", ...(a.damage?.[0] || {}) };
          d[f] = op.value;
          a.damage = [d, ...(a.damage || []).slice(1)];
        } else if (f === "save.ability" || f === "save.dc" || f === "save.halfOnSuccess") {
          a.save = { ability: "dex", dc: 13, halfOnSuccess: true, ...(a.save || {}) };
          a.save[f.slice(5)] = op.value;
        } else if (f === "kind") {
          a.kind = op.value;
          if (op.value === "save" && !a.save) a.save = { ability: "dex", dc: 13, halfOnSuccess: true };
          if (op.value === "attack" && (a.toHit === null || a.toHit === undefined)) a.toHit = 0;
        } else if (f === "toHit") {
          a.toHit = op.value; // null = auto-hit
        } else if (f === "name" || f === "range" || f === "notes") {
          a[f] = op.value;
        }
        break;
      }
      case "replace":
        if (op.sheet && typeof op.sheet === "object") s = normalizeSheet(op.sheet);
        break;
      default:
        break;
    }
  }
  const out = normalizeSheet(s);
  // normalizeSheet derives playersSeeHpBar defaults from sheetType; keep an explicit choice
  if (typeof s.playersSeeHpBar === "boolean") out.playersSeeHpBar = s.playersSeeHpBar;
  return { sheet: out, downed };
}

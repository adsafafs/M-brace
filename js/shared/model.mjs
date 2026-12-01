/** Character-sheet shape and the HP rules used by every UI surface. */
import { SHEET_KEY } from "./constants.mjs";
import { parseDice } from "./dice.mjs";

const integer = (value, fallback, min, max) => {
  const number = typeof value === "string" && value.trim() === "" ? NaN : Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.trunc(number))) : fallback;
};

export function defaultSheet(name = "New Character") {
  return {
    version: 1,
    name: String(name || "New Character").slice(0, 48),
    maxHp: 10,
    hp: 10,
    tempHp: 0,
    ac: 10,
    initiativeBonus: 0,
    playersSeeStats: true,
    attacks: [],
  };
}

function damagePart(value) {
  if (typeof value === "number" || typeof value === "string") return String(value).trim();
  if (!value || typeof value !== "object") return "";
  const formula = String(value.dice ?? value.formula ?? value.expression ?? value.damage ?? "").trim();
  const bonus = integer(value.bonus ?? value.mod ?? 0, 0, -999, 999);
  if (!formula) return String(bonus);
  return `${formula}${bonus > 0 ? "+" : ""}${bonus || ""}`;
}

function damageExpression(value) {
  const parts = (Array.isArray(value) ? value : [value])
    .map(damagePart)
    .filter(Boolean);
  return parts.join("+").replace(/\+\-/g, "-") || "1";
}

export function normalizeAttack(input, index = 0) {
  if (!input || typeof input !== "object") return null;

  const oldKind = String(input.kind ?? input.type ?? "attack").toLowerCase();
  const kind = oldKind === "heal" ? "heal" : oldKind === "save" || oldKind === "manual" ? "manual" : "attack";
  const rawDamage = input.damage ?? input.damageFormula ?? input.dice ?? input.formula;
  const damage = damageExpression(rawDamage ?? (kind === "heal" ? "1d8" : "1"));
  if (!parseDice(damage)) return null;

  let notes = String(input.notes ?? input.description ?? "").slice(0, 160);
  if (oldKind === "save" && input.save && !notes) {
    const save = input.save;
    const ability = String(save.ability ?? "dex").toUpperCase();
    const dc = integer(save.dc, 13, 1, 40);
    notes = `${ability} save DC ${dc}${save.halfOnSuccess ? "; half damage on success" : ""}`;
  }

  const rawHit = input.toHit === null || input.autoHit === true
    ? null
    : input.toHit ?? input.attackBonus ?? input.hit ?? input.modifier ?? 0;
  const autoHit = rawHit === null;
  const toHit = kind === "attack" && !autoHit
    ? integer(rawHit, 0, -20, 40)
    : null;

  return {
    ...input,
    id: String(input.id ?? `attack-${index + 1}`).slice(0, 48),
    name: String(input.name ?? input.attackName ?? input.title ?? `Attack ${index + 1}`).slice(0, 40),
    kind,
    toHit,
    damage,
    notes,
  };
}

/** Convert current and older sheet metadata to the small, stable core shape. */
export function normalizeSheet(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A character sheet must be an object");
  }
  const source = input.sheet && typeof input.sheet === "object"
    ? input.sheet
    : input.character && typeof input.character === "object"
      ? input.character
      : input;

  const maxHp = integer(source.maxHp ?? source.hpMax ?? source.hitPoints?.max, 10, 1, 9999);
  const hp = integer(source.hp ?? source.currentHp ?? source.hitPoints?.current, maxHp, 0, 9999);
  const attackList = Array.isArray(source.attacks) ? source.attacks : Array.isArray(source.actions) ? source.actions : [];
  const visibility = source.playersSeeStats ?? source.playersSeeHpBar;
  const playersSeeStats = typeof visibility === "boolean"
    ? visibility
    : String(source.sheetType || "").toLowerCase() !== "npc";

  // Keep extra keys from older sheets so simplifying the addon never erases
  // data the new editor does not use (for example abilities or conditions).
  return {
    ...source,
    version: 1,
    name: String(source.name ?? source.characterName ?? "Unnamed").slice(0, 48) || "Unnamed",
    maxHp,
    hp: Math.min(hp, maxHp),
    tempHp: integer(source.tempHp ?? source.temp, 0, 0, 999),
    ac: integer(source.ac ?? source.armorClass, 10, 0, 60),
    initiativeBonus: integer(source.initiativeBonus ?? source.initiative, 0, -20, 20),
    playersSeeStats,
    playersSeeHpBar: playersSeeStats,
    attacks: attackList.map(normalizeAttack).filter(Boolean).slice(0, 32),
  };
}

export function sheetFromItem(item) {
  const raw = item?.metadata?.[SHEET_KEY];
  if (!raw || typeof raw !== "object") return null;
  try {
    return normalizeSheet(raw);
  } catch {
    return null;
  }
}

/** Temporary HP absorbs damage first; current HP never falls below zero. */
export function applyDamage(sheet, amount) {
  const damage = integer(amount, 0, 0, 999999);
  const hpBefore = sheet.hp;
  const tempBefore = sheet.tempHp;
  const absorbed = Math.min(tempBefore, damage);
  sheet.tempHp -= absorbed;
  sheet.hp = Math.max(0, hpBefore - (damage - absorbed));
  return {
    total: damage,
    absorbed,
    dealt: hpBefore - sheet.hp,
    hpBefore,
    hpAfter: sheet.hp,
    tempBefore,
    tempAfter: sheet.tempHp,
    downed: hpBefore > 0 && sheet.hp === 0,
  };
}

export function applyHealing(sheet, amount) {
  const before = sheet.hp;
  sheet.hp = Math.min(sheet.maxHp, before + integer(amount, 0, 0, 999999));
  return sheet.hp - before;
}

/** Apply a short list of serializable changes to the latest sheet value. */
export function applySheetOps(current, ops) {
  let sheet = normalizeSheet(current);
  for (const operation of Array.isArray(ops) ? ops : []) {
    if (!operation || typeof operation !== "object") continue;
    if (operation.op === "replace" && operation.sheet && typeof operation.sheet === "object") {
      sheet = normalizeSheet({ ...sheet, ...operation.sheet });
    } else if (operation.op === "damage") {
      applyDamage(sheet, operation.n);
    } else if (operation.op === "heal") {
      applyHealing(sheet, operation.n);
    } else if (operation.op === "set" && ["name", "maxHp", "hp", "tempHp", "ac", "initiativeBonus", "playersSeeStats", "playersSeeHpBar", "attacks"].includes(operation.field)) {
      sheet = normalizeSheet({ ...sheet, [operation.field]: operation.value });
    }
  }
  return sheet;
}

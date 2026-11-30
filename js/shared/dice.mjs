/**
 * Arcane Arena — dice engine
 * Parser + cryptographically seeded roller for D&D 5e dice expressions.
 */

/** Random integer in [1, sides] using crypto RNG with Math.random fallback */
export function rollDie(sides) {
  if (sides <= 1) return sides;
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    // Rejection sampling for a uniform distribution
    const range = sides;
    const maxUint = 0xffffffff;
    const limit = maxUint - (maxUint % range);
    const buf = new Uint32Array(1);
    let value;
    do {
      crypto.getRandomValues(buf);
      value = buf[0];
    } while (value >= limit);
    return (value % range) + 1;
  }
  return Math.floor(Math.random() * sides) + 1;
}

/**
 * Parse a dice expression like "2d6+3", "d8", "1d10-1", "5".
 * @returns {{count:number, sides:number, bonus:number}|null}
 */
export function parseDice(expression) {
  if (typeof expression === "number" && Number.isFinite(expression)) {
    return { count: 0, sides: 0, bonus: Math.trunc(expression) };
  }
  if (typeof expression !== "string") return null;
  const cleaned = expression.replace(/\s+/g, "").toLowerCase();
  if (!cleaned) return null;
  // Optional dice part ("2d6", "d8") + optional signed-or-unsigned flat number
  const match = cleaned.match(/^([+-]?\d*d\d+)?([+-]?\d+)?$/);
  if (!match) return null;
  if (!match[1] && !match[2]) return null;
  let count = 0;
  let sides = 0;
  let bonus = 0;
  const dicePart = match[1];
  const bonusPart = match[2];
  if (dicePart) {
    const negative = dicePart.startsWith("-");
    const body = dicePart.replace(/^[+-]/, "");
    const [c, s] = body.split("d");
    count = c === "" || c === undefined ? 1 : parseInt(c, 10);
    sides = parseInt(s, 10);
    if (!Number.isFinite(count) || !Number.isFinite(sides)) return null;
    if (count < 0 || sides < 0) return null;
    if (negative) {
      count = -count;
    }
    if (count > 100 || sides > 1000) return null; // sanity cap
  }
  if (bonusPart) {
    bonus = parseInt(bonusPart, 10);
    if (!Number.isFinite(bonus)) return null;
  }
  return { count, sides, bonus };
}

/** Human readable form of a parsed expression */
export function formatDice(parsed) {
  if (!parsed) return "0";
  if (parsed.count === 0 && parsed.sides === 0) return String(parsed.bonus);
  let out = parsed.count === 1 && parsed.count > 0 ? `d${parsed.sides}` : `${parsed.count}d${parsed.sides}`;
  if (parsed.bonus > 0) out += `+${parsed.bonus}`;
  if (parsed.bonus < 0) out += String(parsed.bonus);
  return out;
}

/**
 * Roll a dice expression.
 * @returns {{total:number, rolls:number[], bonus:number, expression:string, detail:string}}
 */
export function rollExpression(expression) {
  const parsed = parseDice(expression);
  if (!parsed) {
    return { total: 0, rolls: [], bonus: 0, expression: String(expression), detail: String(expression) };
  }
  const rolls = [];
  let total = parsed.bonus;
  for (let i = 0; i < Math.abs(parsed.count); i++) {
    const r = rollDie(parsed.sides);
    rolls.push(r);
    total += parsed.count >= 0 ? r : -r;
  }
  const expressionStr = formatDice(parsed);
  const detail = rolls.length
    ? `${expressionStr} [${rolls.join(", ")}${parsed.bonus ? (parsed.bonus > 0 ? "+" : "") + parsed.bonus : ""}]`
    : expressionStr;
  return { total, rolls, bonus: parsed.bonus, expression: expressionStr, detail };
}

/**
 * Roll damage, doubling the dice on a crit (standard 5e: roll the dice twice).
 * @param {string} expression
 * @param {boolean} crit
 * @param {boolean} [maximize=false] alternative crit rule (max dice + extra roll)
 */
export function rollDamage(expression, crit, maximize = false) {
  const parsed = parseDice(expression);
  if (!parsed) {
    return { total: 0, rolls: [], bonus: 0, expression: String(expression), detail: String(expression), crit };
  }
  let count = Math.abs(parsed.count);
  if (crit) {
    count = maximize ? count : count * 2;
  }
  const rolls = [];
  let total = parsed.bonus;
  for (let i = 0; i < count; i++) {
    const r = maximize && crit ? parsed.sides : rollDie(parsed.sides);
    rolls.push(r);
    total += r;
  }
  if (maximize && crit && count === 0 && parsed.count > 0) {
    // maximize with at least the normal dice
    for (let i = 0; i < parsed.count; i++) {
      rolls.push(parsed.sides);
      total += parsed.sides;
    }
  }
  const detail = rolls.length
    ? `[${rolls.join(", ")}${parsed.bonus ? (parsed.bonus > 0 ? "+" : "") + parsed.bonus : ""}]`
    : `${parsed.bonus >= 0 ? "" : ""}${parsed.bonus}`;
  return {
    total: Math.max(0, total),
    rolls,
    bonus: parsed.bonus,
    expression: formatDice(parsed),
    detail,
    crit: Boolean(crit),
  };
}

/**
 * Roll a d20 with an optional mode.
 * @param {"normal"|"advantage"|"disadvantage"} mode
 * @returns {{kept:number, dropped:number|null, mode:string, rolls:number[]}}
 */
export function rollD20(mode = "normal") {
  const first = rollDie(20);
  if (mode === "normal") {
    return { kept: first, dropped: null, mode, rolls: [first] };
  }
  const second = rollDie(20);
  const kept = mode === "advantage" ? Math.max(first, second) : Math.min(first, second);
  return {
    kept,
    dropped: kept === first ? second : first,
    mode,
    rolls: [first, second],
  };
}

/** Format a modifier like 5 -> "+5", -2 -> "-2" */
export function formatMod(value) {
  const n = Math.trunc(Number(value) || 0);
  return n >= 0 ? `+${n}` : String(n);
}

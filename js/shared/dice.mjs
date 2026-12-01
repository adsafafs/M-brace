/** Small dice parser and roller. Accepts expressions such as 2d6+1d4+3. */

export function parseDice(expression) {
  const text = String(expression ?? "").replace(/\s+/g, "").toLowerCase();
  if (!text || text.length > 80) return null;

  const terms = [];
  let diceCount = 0;
  let index = 0;
  while (index < text.length) {
    if (terms.length >= 12) return null;
    let sign = 1;
    if (text[index] === "+" || text[index] === "-") {
      sign = text[index] === "-" ? -1 : 1;
      index += 1;
    } else if (index !== 0) {
      return null;
    }

    const match = /^(?:(\d*)d(\d+)|(\d+))/i.exec(text.slice(index));
    if (!match) return null;
    index += match[0].length;

    if (match[3] !== undefined) {
      const value = Number(match[3]);
      if (!Number.isSafeInteger(value) || value > 999999) return null;
      terms.push({ sign, value });
      continue;
    }

    const count = match[1] === "" ? 1 : Number(match[1]);
    const sides = Number(match[2]);
    if (!Number.isInteger(count) || count < 1 || count > 100) return null;
    if (!Number.isInteger(sides) || sides < 2 || sides > 1000) return null;
    diceCount += count;
    if (diceCount > 200) return null;
    terms.push({ sign, count, sides });
  }

  return terms.length ? terms : null;
}

export function rollDie(sides) {
  return Math.floor(Math.random() * sides) + 1;
}

export function rollD20(mode = "normal") {
  const rolls = [rollDie(20)];
  if (mode !== "normal") rolls.push(rollDie(20));
  const kept = mode === "advantage" ? Math.max(...rolls) : mode === "disadvantage" ? Math.min(...rolls) : rolls[0];
  return { kept, rolls, mode };
}

/** On a critical hit, roll every damage die twice; flat bonuses stay once. */
export function rollDamage(expression, critical = false) {
  const terms = parseDice(expression);
  if (!terms) throw new Error(`Invalid dice expression: ${expression}`);

  let total = 0;
  const details = [];
  for (const term of terms) {
    if (term.sides === undefined) {
      total += term.sign * term.value;
      details.push(`${term.sign < 0 ? "-" : "+"}${term.value}`);
      continue;
    }

    const count = term.count * (critical ? 2 : 1);
    const rolls = Array.from({ length: count }, () => rollDie(term.sides));
    total += term.sign * rolls.reduce((sum, roll) => sum + roll, 0);
    const sign = term.sign < 0 ? "-" : "+";
    details.push(`${sign}${count}d${term.sides} [${rolls.join(",")}]`);
  }

  return {
    total: Math.max(0, total),
    detail: details.join(" ").replace(/^\+/, "") || "0",
  };
}

export function formatMod(value) {
  const number = Math.trunc(Number(value) || 0);
  return number >= 0 ? `+${number}` : String(number);
}

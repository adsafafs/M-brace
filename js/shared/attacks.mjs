import { formatMod, parseDice } from "./dice.mjs";

/** Parse the statblock's compact, one-action-per-line editor format. */
export function parseActionLines(text) {
  const attacks = [];
  for (const [index, source] of String(text || "").split(/\r?\n/).entries()) {
    const line = source.trim();
    if (!line || line.startsWith("#")) continue;

    const columns = line.split("|").map((part) => part.trim());
    const name = columns[0];
    const kind = String(columns[1] || "attack").toLowerCase();
    const modifier = columns[2] || "";
    const damage = columns[3] || (kind === "attack" ? "" : modifier);
    const notes = columns.slice(4).join(" | ");
    if (!name || !["attack", "heal", "manual"].includes(kind)) {
      throw new Error(`Line ${index + 1}: use attack, heal, or manual.`);
    }
    if (!parseDice(damage)) throw new Error(`Line ${index + 1}: invalid damage dice.`);

    let toHit = null;
    if (kind === "attack" && modifier.toLowerCase() !== "auto") {
      if (!/^[+-]?\d+$/.test(modifier)) throw new Error(`Line ${index + 1}: enter a hit bonus or "auto".`);
      toHit = Math.max(-20, Math.min(40, Number.parseInt(modifier, 10)));
    }
    attacks.push({
      id: `attack-${attacks.length + 1}`,
      name: name.slice(0, 40),
      kind,
      toHit,
      damage: damage.trim(),
      notes: notes.slice(0, 160),
    });
    if (attacks.length > 32) throw new Error("A sheet can have at most 32 actions.");
  }
  return attacks;
}

export function formatActionLines(attacks) {
  return (attacks || []).map((attack) => {
    const modifier = attack.kind === "attack" ? (attack.toHit === null ? "auto" : formatMod(attack.toHit)) : "";
    const name = String(attack.name || "Action").replace(/\|/g, "/");
    const extra = [attack.notes, attack.range ? `Range: ${attack.range}` : ""].filter(Boolean).join("; ");
    const notes = String(extra).replace(/\|/g, "/");
    return `${name} | ${attack.kind} | ${modifier} | ${attack.damage} | ${notes}`;
  }).join("\n");
}

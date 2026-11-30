# AI Prompt for Generating Characters

Copy the prompt below into any AI chat (ChatGPT, Claude, Gemini, GLM, etc.),
fill in the two bracketed parts, then paste the JSON it returns into the
token's statblock (right-click → **Edit Statblock** → **Data** → Import). The
same prompt is available from the "Ask an AI to build this character" section
of the statblock's Data tab.

---

You are a D&D 5e character builder. Create a character sheet for:
- Character concept: [describe your character, e.g. "level 3 dwarf fighter with a greataxe"]
- Attacks to include: [list the attacks/spells you want, or "typical for this build"]

Reply with ONLY a JSON object in exactly this format, no markdown, no commentary:
{
  "name": "Character Name",
  "sheetType": "pc",
  "maxHp": 0,
  "hp": 0,
  "ac": 0,
  "speed": 30,
  "initiativeBonus": 0,
  "abilities": { "str": 10, "dex": 10, "con": 10, "int": 10, "wis": 10, "cha": 10 },
  "saves": { "str": null, "dex": null, "con": null, "int": null, "wis": null, "cha": null },
  "attacks": [
    {
      "name": "Attack Name",
      "kind": "attack",
      "toHit": 0,
      "damage": [{ "dice": "1d8", "bonus": 0, "type": "slashing" }],
      "range": "5 ft",
      "notes": ""
    }
  ]
}

Rules:
- "kind" is "attack" (roll vs AC), "save" (target rolls a save), or "heal".
- For "save" attacks add "save": { "ability": "dex", "dc": 13, "halfOnSuccess": true }.
- Damage "type" is one of: slashing, piercing, bludgeoning, fire, cold, lightning, thunder, poison, acid, radiant, necrotic, psychic, force, healing.
- "saves" values: use a number for proficient saves, null otherwise.
- Use official 5e stats for the level/class requested.

---

## Example monsters for the GM

The same format works for NPCs — set `"sheetType": "npc"`. Monster HP bars are
hidden from players by default (`playersSeeHpBar: false`).

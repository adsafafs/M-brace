# Token sheet format

The statblock editor writes a compact object to token metadata. The editor itself
uses one action per line; the equivalent data shape is:

```json
{
  "name": "Thorin Oakenshield",
  "type": "pc",
  "level": 5,
  "className": "Fighter",
  "ancestry": "Mountain Dwarf",
  "background": "Soldier",
  "speed": 25,
  "hp": 44,
  "maxHp": 44,
  "tempHp": 0,
  "ac": 18,
  "initiativeBonus": 2,
  "stats": { "str": 18, "dex": 14, "con": 16, "int": 10, "wis": 12, "cha": 8 },
  "playersSeeStats": true,
  "attacks": [
    { "name": "Greatsword", "kind": "attack", "toHit": 5, "attackStat": "str", "damageStat": "str", "proficient": true, "damage": "2d6+3" },
    { "name": "Second Wind", "kind": "heal", "damage": "1d10+3" },
    { "name": "Fireball", "kind": "manual", "damage": "8d6", "notes": "DEX save DC 15; half on success" }
  ]
}
```

## Editor action lines

Use this format in the **Attacks and actions** box:

```text
Name | kind | hit bonus | damage dice | attack stat | damage stat | proficient | note
```

- `attack`: `Longsword | attack | +5 | 1d8+3 | str | str | true`
- `heal`: `Healing Word | heal | | 1d4+3`
- `manual`: `Fireball | manual | | 8d6 | | | DEX save DC 15; half on success`
- Use `auto` as the hit bonus when an attack does not roll a d20.
- `attack stat` / `damage stat` are ability keys (`str`, `dex`, `con`, `int`, `wis`, `cha`) or blank for none.
- `proficient` is `true` to add the proficiency bonus to the attack roll (attack kind only).
- Blank lines and lines beginning with `#` are ignored.

Damage supports one or more dice terms and a flat modifier: `2d6+3`,
`1d8+1d4+2`, or `4`. Critical hits roll each dice term twice; flat modifiers
are rolled once. Damage types and ranges are deliberately not modeled.

## Fields

| Field | Meaning |
| --- | --- |
| `name` | Name shown in the panel and turn order. |
| `type` | `"pc"` (default) or `"npc"`. PCs have a level and proficiency bonus; NPCs have neither. |
| `level` | Character level, 1-20 (pc only). Drives the derived proficiency bonus (`+2` at 1-4, up to `+6` at 17-20). NPCs have no level. |
| `className`, `ancestry`, `background` | Optional free-text tags (max 40 chars) shown in the panel; omitted from exports when empty. |
| `speed` | Movement in feet per round, 0-120. |
| `stats` | The six ability scores, `str`, `dex`, `con`, `int`, `wis`, `cha`, each 1-30. Defaults to 10. |
| `hp`, `maxHp` | Current and maximum hit points. Current HP is clamped to max HP. |
| `tempHp` | Temporary HP. Damage consumes this first. |
| `ac` | Armor Class used for attack rolls. |
| `initiativeBonus` | Added to the d20 when the token is added to initiative. |
| `playersSeeStats` | When false, non-GM clients see only a coarse health label in the addon UI, not HP, AC, or actions. |
| `attacks` | Up to 32 actions. `kind` is `attack`, `heal`, or `manual`. Each attack can set `attackStat` (ability key for the d20 roll), `damageStat` (ability key for damage), `proficient` (true adds proficiency to the attack roll; pc type only, NPCs never add proficiency), plus the flat `toHit` bonus. |

Ability modifiers are derived, never stored: `floor((score - 10) / 2)` (`18 -> +4`,
`8 -> -1`). The editor shows them live and also shows the level's proficiency
bonus. Ability scores accept full names or short keys in JSON (`Strength`,
`STR`, `str`); older sheets using an `abilities` object are read the same way.

## Library entries

The **Library** tab keeps reusable sheets in the current user's Owlbear player
metadata under `rodeo.arcanearena.combat/library`:

```json
{ "version": 1, "entries": [ { "id": "lib-…", "sheet": { "…": "same shape as above" } } ] }
```

Entries are templates: `hp` is always stored equal to `maxHp` and `tempHp` is 0.
Applying an entry writes that sheet through the normal GM write path with `hp`
set to `maxHp`; the token keeps its own name as the sheet name (the entry's name
is used only for unnamed tokens). Up to 64 entries are kept and saving under an
existing name replaces that entry. **Add from JSON** accepts the same JSON that
the editor's **Export JSON** and **AI Prompt** produce.

New sheets default to visible stats; older `playersSeeHpBar` settings are
honored. Unused legacy sheet keys are kept rather than deleted, and old
saving-throw actions are shown as manual actions so the addon does not silently
invent a roll for rules it no longer implements. The visibility option only
controls this addon's UI; token metadata is not encrypted or access-controlled.

# Token sheet format

The statblock editor writes a compact object to token metadata. The editor itself
uses one action per line; the equivalent data shape is:

```json
{
  "name": "Thorin Oakenshield",
  "hp": 44,
  "maxHp": 44,
  "tempHp": 0,
  "ac": 18,
  "initiativeBonus": 2,
  "playersSeeStats": true,
  "attacks": [
    { "name": "Greatsword", "kind": "attack", "toHit": 5, "damage": "2d6+3" },
    { "name": "Second Wind", "kind": "heal", "damage": "1d10+3" },
    { "name": "Fireball", "kind": "manual", "damage": "8d6", "notes": "DEX save DC 15; half on success" }
  ]
}
```

## Editor action lines

Use this format in the **Attacks and actions** box:

```text
Name | kind | hit bonus | damage dice | note
```

- `attack`: `Longsword | attack | +5 | 1d8+3`
- `heal`: `Healing Word | heal | | 1d4+3`
- `manual`: `Fireball | manual | | 8d6 | DEX save DC 15; half on success`
- Use `auto` as the hit bonus when an attack does not roll a d20.
- Blank lines and lines beginning with `#` are ignored.

Damage supports one or more dice terms and a flat modifier: `2d6+3`,
`1d8+1d4+2`, or `4`. Critical hits roll each dice term twice; flat modifiers
are rolled once. Damage types and ranges are deliberately not modeled.

## Fields

| Field | Meaning |
| --- | --- |
| `name` | Name shown in the panel and turn order. |
| `hp`, `maxHp` | Current and maximum hit points. Current HP is clamped to max HP. |
| `tempHp` | Temporary HP. Damage consumes this first. |
| `ac` | Armor Class used for attack rolls. |
| `initiativeBonus` | Added to the d20 when the token is added to initiative. |
| `playersSeeStats` | When false, non-GM clients see only a coarse health label in the addon UI, not HP, AC, or actions. |
| `attacks` | Up to 32 actions. `kind` is `attack`, `heal`, or `manual`. |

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

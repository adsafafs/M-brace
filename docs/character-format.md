# Character JSON Format

Arcane Arena stores D&D 5e characters as JSON. You can write these by hand,
export them from a token, or ask an AI assistant to generate them (see
`docs/llm-prompt.md` or the copy button in the extension's Sheet tab).

Import: select a token on the map, open the **Sheet** tab, paste the JSON into
the box and press **Import to selected token**.

## Full schema

```json
{
  "name": "Thorin Oakenshield",
  "sheetType": "pc",
  "maxHp": 44,
  "hp": 44,
  "tempHp": 0,
  "ac": 18,
  "speed": 25,
  "initiativeBonus": 2,
  "abilities": { "str": 16, "dex": 10, "con": 14, "int": 10, "wis": 12, "cha": 8 },
  "saves": { "str": 5, "dex": 2, "con": 5, "int": 2, "wis": 4, "cha": -1 },
  "showHpBar": true,
  "playersSeeHpBar": true,
  "attacks": [ ... ]
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `name` | string | Shown on the HP bar and in combat logs |
| `sheetType` | `"pc"` or `"npc"` | NPC sheets hide their HP bar from players by default |
| `maxHp`, `hp`, `tempHp` | number | Current HP is clamped to `maxHp` |
| `ac` | number | Used as the defense when players attack this token |
| `speed` | number | Display only |
| `initiativeBonus` | number | Display only |
| `abilities` | object | 3-letter keys `str dex con int wis cha` (also accepts `STR`, `Strength`, ...) |
| `saves` | object | Optional per-ability override; `null` (or missing) = use the ability modifier |
| `showHpBar` | boolean | Draw the HP bar for me |
| `playersSeeHpBar` | boolean | Let other players see this token's HP bar (GM always sees it) |
| `attacks` | array | See below |

## Attack schema

There are three kinds of attack:

1. **`attack`** — rolls `d20 + toHit` against the target's AC.
2. **`save`** — the target rolls a saving throw against your DC.
3. **`heal`** — restores HP instead of dealing damage.

```json
{
  "name": "Greatsword",
  "kind": "attack",
  "toHit": 5,
  "damage": [{ "dice": "2d6", "bonus": 3, "type": "slashing" }],
  "fx": "slash",
  "range": "5 ft",
  "notes": "Versatile 1d10 two-handed"
}
```

```json
{
  "name": "Fireball",
  "kind": "save",
  "save": { "ability": "dex", "dc": 15, "halfOnSuccess": true },
  "damage": [{ "dice": "8d6", "bonus": 0, "type": "fire" }],
  "fx": "fire",
  "range": "150 ft",
  "notes": "20-ft radius"
}
```

```json
{
  "name": "Healing Word",
  "kind": "heal",
  "damage": [{ "dice": "1d4", "bonus": 3, "type": "healing" }],
  "fx": "heal",
  "range": "60 ft"
}
```

### Shorthand forms (also accepted)

Damage can be a plain string, and single attacks may omit fields:

```json
{ "name": "Bite", "toHit": 4, "damage": "1d6+2", "damageType": "piercing" }
```

- `damage`: `"2d6+3"` or `[{ "dice": "2d6", "bonus": 3, "type": "fire" }]`
- `toHit`: number or string like `"+5"`; `null` or `"autoHit": true` means no attack roll
- `save`: `{ "ability": "dex", "dc": 15, "halfOnSuccess": true }` — `ability` also
  accepts full names like `"dexterity"`
- `range`: free text; ranges like `80/320 ft` or `>= 15 ft` trigger the ranged
  projectile animation

### Reference values

- Damage types: `slashing piercing bludgeoning fire cold lightning thunder poison
  acid radiant necrotic psychic force healing`
- FX kinds: `slash pierce blunt fire frost lightning poison holy arcane heal`

## Rules used by the engine

- Attack rolls: nat 20 = critical (damage dice doubled, bonuses not), nat 1 =
  automatic fumble/miss, otherwise hit if `d20 + toHit >= AC`.
- Advantage/disadvantage: two d20s, keep highest/lowest; both are shown.
- Saving throws: rolled automatically for the target using its `saves` entry
  (falling back to the ability modifier). Success halves damage when
  `halfOnSuccess` is true.
- Damage: temporary HP absorbs first; HP floors at 0; reaching 0 triggers the
  DOWNED effect.
- Healing: capped at `maxHp`.

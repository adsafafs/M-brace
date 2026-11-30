# Arcane Arena — 5e Combat for Owlbear Rodeo

A D&D 5e combat addon for [Owlbear Rodeo](https://www.owlbear.rodeo).
Players press attack buttons, click a target, and the roll resolves against the
target's sheet: hits, crits, saves and heals are logged, big moments get a
room-wide toast, and HP bars drop automatically.

Built for the current Owlbear Rodeo extension platform (manifest v1, SDK 3.x).
No build step, no external CDN — the SDK is vendored in `js/vendor/`.

## Features

**One-click combat**

- Attack buttons for every move on your sheet — click one, then click a target
  token on the map to strike
- Room-wide toast banners for **CRIT**, **FUMBLE** and **DOWNED** moments
- A combat log on every client that records each roll in full

**D&D 5e rules**

- d20 + to-hit vs AC, advantage / disadvantage (both dice shown)
- Crits double the damage dice; nat 1s fumble automatically
- Saving-throw spells: the target's save is rolled for it (DEX save vs DC 15,
  half damage on a success, and so on)
- Healing attacks that raise HP, temp-HP absorption, HP floors at 0
- Auto-apply damage to token HP — or switch to roll-only mode per table

**Sheets and data**

- Simple character sheet on every token: HP, AC, abilities, saves, speed,
  initiative
- HP bars drawn under every sheet token (color-coded; GM sees all, players see
  what they're allowed to)
- Preset attack library (weapons, cantrips, spells, heals, monster attacks)
- Custom attack builder with all three kinds (attack / save / heal)
- Quick NPC templates: one click attaches a ready monster (Goblin, Orc,
  Skeleton, Wolf, Ogre, ...) to a token
- **JSON import/export** designed for AI workflows: ask any LLM to build your
  character, paste the JSON, done. A ready-made prompt is built into the panel
  (Sheet tab → "Ask an AI to build the character for you")

## Install

Host this repo with GitHub Pages, then add it in Owlbear Rodeo:

1. Fork / push this repo to your GitHub account
2. Repo **Settings → Pages → Deploy from a branch → `main` / `/ (root)`**
3. In Owlbear Rodeo: profile icon → **Add Extension** → paste
   `https://<your-username>.github.io/arcane-arena/manifest.json`

Full walkthrough: [`docs/installation.md`](docs/installation.md).

## Quick start at the table

1. **GM**: drop a monster token, select it, open Arcane Arena → Library →
   Quick NPC → "+" on a template (or Sheet → Import a monster JSON).
2. **Players**: select your token, Sheet tab → import your character JSON
   (generate one with the built-in AI prompt), then Combat tab.
3. Click an attack → click a target on the map. That's it.

Advantage/disadvantage is a toggle at the top of the Combat tab. The Combat Log
records every roll. The Setup tab has auto-apply, HP bar resync and the
install link.

## Character JSON

```json
{
  "name": "Thorin Oakenshield",
  "sheetType": "pc",
  "maxHp": 44, "hp": 44, "ac": 18, "speed": 25, "initiativeBonus": 2,
  "abilities": { "str": 16, "dex": 10, "con": 14, "int": 10, "wis": 12, "cha": 8 },
  "saves": { "str": 5, "dex": 2, "con": 5, "int": 2, "wis": 4, "cha": -1 },
  "attacks": [
    { "name": "Greatsword", "kind": "attack", "toHit": 5,
      "damage": [{ "dice": "2d6", "bonus": 3, "type": "slashing" }],
      "range": "5 ft" },
    { "name": "Fireball", "kind": "save",
      "save": { "ability": "dex", "dc": 15, "halfOnSuccess": true },
      "damage": [{ "dice": "8d6", "type": "fire" }] },
    { "name": "Healing Word", "kind": "heal",
      "damage": [{ "dice": "1d4", "bonus": 3, "type": "healing" }] }
  ]
}
```

Schema, shorthand forms and rules details: [`docs/character-format.md`](docs/character-format.md).
Ready-to-use AI prompt: [`docs/llm-prompt.md`](docs/llm-prompt.md).
Examples: [`examples/`](examples/).

## How it works (for the curious)

- `index.html` — the action popover UI (the panel you play from)
- `background.html` — a persistent engine page every client runs:
  toast notifications, HP bar maintenance, GM-fallback damage application
- HP bars are **local scene items** (per client), so they need no scene
  permissions
- Dice roll locally on each player's device; only results travel over the
  room's broadcast channel (16 KB messages, no server involved)
- Character sheets live in token metadata under
  `rodeo.arcanearena.combat/sheet`, so they save with the scene
- If a player lacks permission to edit a monster token, their attack result is
  forwarded to the GM's client, which applies the HP change instead
- The SDK is bundled once into `js/vendor/obr-sdk.mjs`
  (`@owlbear-rodeo/sdk` 3.1.0, MIT license) — no runtime CDN dependency

## Project layout

```
manifest.json            Extension manifest (OBR manifest v1)
index.html               Combat panel (action popover)
background.html          Persistent engine page
js/
  panel.mjs              Panel UI logic + 5e resolution
  background.mjs         Engine: broadcasts, toasts, bars, GM fallback
  bars.mjs               HP bars (local attachment items)
  shared/                Dice engine, sheet model, presets, constants
  vendor/obr-sdk.mjs     Vendored Owlbear Rodeo SDK (esbuild bundle)
css/panel.css            Panel styling (dark + light themes)
icons/                   Toolbar + logo SVGs
docs/                    Install guide, JSON format, AI prompt
examples/                Sample character JSONs
```

## Development

Plain ES modules — open the folder in any static server and it runs:

```bash
python3 -m http.server 8080
# dev install link: http://localhost:8080/manifest.json
```

To refresh the vendored SDK:

```bash
npm install @owlbear-rodeo/sdk
npx esbuild node_modules/@owlbear-rodeo/sdk/lib/index.js \
  --bundle --minify --format=esm --target=es2020 \
  --outfile=js/vendor/obr-sdk.mjs
```

The repository also includes a GitHub Action
(`.github/workflows/build-vendor-sdk.yml`) that builds this file automatically
from the pinned npm versions — you normally never need to build it by hand.

## License

MIT — see [LICENSE](LICENSE). The vendored `@owlbear-rodeo/sdk` is MIT
licensed by Owlbear Rodeo. D&D 5e rules references are used under the Open
Game License concepts of systems compatibility; this project is not affiliated
with or endorsed by Owlbear Rodeo or Wizards of the Coast.

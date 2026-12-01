# Arcane Arena — 5e Combat for Owlbear Rodeo

A D&D 5e combat addon for [Owlbear Rodeo](https://www.owlbear.rodeo).
Right-click a token to edit its statblock or add it to initiative; run turns
with the camera sliding to whoever acts next; press attack buttons and click a
target to resolve the roll against its sheet — HP bars (with temp HP and an AC
badge) update on every client automatically.

Built for the current Owlbear Rodeo extension platform (manifest v1, SDK 3.x).
No build step, no external CDN — the SDK is vendored in `js/vendor/`.

## Features

**Statblocks on the token (context menu)**

- Right-click any token → an inline **Hit points** widget (−/+ right in the
  menu), **Edit Statblock** (shortcut `E`) and **Add to Initiative** (`I`)
- The statblock popover is the one place a token is edited: a sticky HP strip
  with damage/heal buttons, AC / HP / temp / initiative at a glance, then
  **Stats** (speed, abilities, saves, conditions, visibility), **Attacks**
  (editable rows + a 5e preset library) and **Data** (monster templates, JSON
  import/export, AI prompt)
- Players can edit too — if they lack edit rights on a token, the change is
  relayed to the GM's client and applied there
- Every edit is written straight to the token's metadata (see `docs/architecture.md`), so it travels with the scene

**Turns and initiative**

- Right-click → **Add to Initiative** (shortcut `I`) rolls d20 + bonus for the
  selected tokens; the **Turns** tab shows the order with HP/AC (or just
  "Bloodied"/"Down" for creatures the GM keeps private)
- Start / Next / Previous / End, editable initiative values, "Roll all",
  click-to-focus — hidden monsters stay hidden from players but still get
  their turn
- When the turn changes, every client gets a toast, a gold ring under the
  active token, and a smooth camera slide to it at the current zoom (both
  are per-player toggles in Setup)

**One-click combat**

- Attack buttons for every move on your sheet — click one, then click a target
  token on the map to strike
- Room-wide toast banners for **CRIT**, **FUMBLE** and **DOWNED** moments
- Every hit, miss, crit, fumble, save and heal pops up as a notification for the
  whole table (toggle in Setup); the Combat Log is the precise ledger behind it —
  monospace, timestamped, round-tagged, every die and modifier, HP before → after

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
- HP bars drawn under every sheet token — color-coded health, a blue temp-HP
  segment and an AC badge (GM sees all, players see what they're allowed to)
- Preset attack library (weapons, cantrips, spells, heals, monster attacks)
  and ready monster templates (Goblin, Orc, Skeleton, Wolf, Ogre, ...) inside
  the statblock
- **JSON import/export** designed for AI workflows: ask any LLM to build your
  character, paste the JSON, done. The ready-made prompt is in the statblock's
  Data tab
- The panel itself stays small: **Combat** (your attacks + log), **Turns**
  (initiative), **Setup**

## Install

Host this repo with GitHub Pages, then add it in Owlbear Rodeo:

1. Fork / push this repo to your GitHub account
2. Repo **Settings → Pages → Deploy from a branch → `main` / `/ (root)`**
3. In Owlbear Rodeo: profile icon → **Add Extension** → paste
   `https://<your-username>.github.io/arcane-arena/manifest.json`

Full walkthrough: [`docs/installation.md`](docs/installation.md).

## Quick start at the table

1. **GM**: drop a monster token, right-click it → **Add Statblock** → Data
   tab → pick a monster template → Apply.
2. **Players**: right-click your token → **Add Statblock**, fill it in or
   Data tab → import your character JSON (generate one with the AI prompt).
3. Select everyone, right-click → **Add to Initiative**, then Turns tab →
   **Start combat**. The camera slides to whoever is up.
4. Combat tab: click an attack → click a target on the map. That's it.

Advantage/disadvantage is a toggle at the top of the Combat tab. The Combat Log
records every roll. The Setup tab has camera-follow, turn notifications,
auto-apply, HP bar resync and the install link.

## Character JSON

```json
{
  "name": "Thorin Oakenshield",
  "sheetType": "pc",
  "maxHp": 44, "hp": 44, "ac": 18, "speed": 25, "initiativeBonus": 2,
  "abilities": { "str": 16, "dex": 10, "con": 14, "int": 10, "wis": 12, "cha": 8 },
  "saves": { "str": 5, "dex": 2, "con": 5, "int": 2, "wis": 4, "cha": -1 },
  "conditions": [],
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
- `background.html` — a persistent engine page every client runs: token
  context menus, the turn engine (ring, camera, toasts), HP bar maintenance,
  GM-fallback writes
- `statblock.html` — the popover editor opened from the context menu
- HP bars and the active-turn ring are **local scene items** (per client), so
  they need no scene permissions
- Initiative lives on each token (`rodeo.arcanearena.combat/initiative`), the
  turn pointer in scene metadata (`rodeo.arcanearena.combat/turn`); turn
  advancement is always computed on the GM's client so hidden creatures are
  never skipped
- Dice roll locally on each player's device; only results travel over the
  room's broadcast channel (16 KB messages, no server involved)
- Character sheets live in token metadata under
  `rodeo.arcanearena.combat/sheet`, so they save with the scene
- If a player lacks permission to edit a token, their write (HP change,
  statblock edit, initiative) is forwarded to the GM's client, which applies it
- The SDK is bundled once into `js/vendor/obr-sdk.mjs`
  (`@owlbear-rodeo/sdk` 3.1.0, MIT license) — no runtime CDN dependency

## Project layout

```
manifest.json            Extension manifest (OBR manifest v1)
index.html               Combat panel (action popover)
statblock.html           Statblock editor (context-menu popover)
quickhp.html             Quick HP widget (context-menu embed)
background.html          Persistent engine page
js/
  panel.mjs              Panel UI logic + 5e resolution + Turns tab
  statblock.mjs          Statblock editor logic (stats / attacks / data)
  quickhp.mjs            Quick HP widget embedded in the context menu
  background.mjs         Engine: menus, turns, broadcasts, bars, GM fallback
  menus.mjs              Token context menus
  initiative.mjs         Turn order model + ops
  turns.mjs              Active-turn ring, camera follow, turn toasts
  store.mjs              Verified metadata writes with GM fallback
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

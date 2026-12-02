# Arcane Arena

A small D&D 5e combat helper for Owlbear Rodeo. It keeps token sheets, HP,
simple attacks, initiative and a personal statblock library in one place—without
shared map overlays, background polling or a build system.

## What it does

- Add or edit a token sheet from its right-click menu.
- Treat only CHARACTER- and MOUNT-layer images as characters (plus anything that already has a sheet) — the scene map, props and drawings never show up in the list, turn order, HP bars or targeting.
- Track level, class/ancestry/background, speed, the six D&D ability scores, HP, temporary HP, AC and initiative bonus, with an optional UI toggle to hide exact stats from players.
- Show a small HP bar under each token that has a sheet, with current/max in the middle; it follows Owlbear's own label styling and players only see it for public sheets.
- Keep a personal **Library** of reusable statblocks: save the current character or paste JSON, edit entries later, then apply one to any selected tokens at full health.
- Roll an attack against a target's AC, apply damage, or apply healing.
- Flash a brief ring under the target of every resolved action — red for a hit (larger on a crit), grey for a miss, green for healing — shown on every screen through Owlbear's interaction API; nothing is written to the scene.
- Add selected tokens to initiative and advance the turn order.
- Store sheet data on the token, so it travels with the scene.

Saving-throw actions remain visible as **manual** actions. Resolve those at the
table; the addon does not try to implement every 5e rule.

## Install

Host this repository with GitHub Pages, then add the manifest URL in Owlbear
Rodeo (**profile → Add Extension**):

```text
https://<your-github-username>.github.io/M-brace/manifest.json
```

See [`docs/installation.md`](docs/installation.md) for the full walkthrough.
Every participant should install the extension. The GM's client applies token
changes requested by players, so the GM needs to be in the room with the
extension loaded.

## At the table

1. Right-click a token → **Add Statblock**. Choose **PC** (has level and proficiency bonus) or **NPC** (no level, no proficiency bonus). Fill in ability scores (modifiers are derived), speed, HP, AC and initiative bonus, choose whether players can see its numbers, then save.
2. In the character editor, click **Add action**. Choose Attack, Healing, or
   Other / manual; enter a name, attack bonus if relevant, and build damage from
   dice and flat-bonus parts. Add special details in Notes—no action-line syntax
   is needed.
3. Select tokens, choose **Add selected** in the Turns tab (or right-click →
   **Add to Initiative**), then the GM presses **Start**.
4. In the Characters tab, choose an attacker and click an action, then click its
   target on the map. If the target has no sheet, enter its AC; its HP must be
   tracked manually. Choosing a different character (or pressing **Cancel**)
   abandons the target selection.
5. To reuse a statblock, open the **Library** tab: **Save current character**
   (or paste JSON under **Add from JSON**). Select one or more tokens on the
   map and click **Apply** next to an entry — each token gets that sheet at
   full health under its own name. **Edit** tweaks an entry in the familiar
   statblock form.

A natural 20 is a critical hit and doubles damage dice, not flat bonuses. A
natural 1 misses. Damage reduces temporary HP first and cannot take HP below
zero. Healing stops at max HP.

See [`docs/character-format.md`](docs/character-format.md) for the compact
sheet format and [`examples/`](examples/) for sample sheets.

## How it stays small

- **One source file:** all first-party runtime logic is in
  `js/arcane-arena.mjs`, grouped by topic and page. The HTML files hold the
  panel/editor markup, `css/panel.css` holds presentation, and
  `js/vendor/obr-sdk.mjs` is the third-party Owlbear SDK.
- **One source of truth:** sheet and initiative metadata live on scene tokens;
  the active turn lives in scene metadata; the statblock library lives in each
  user's own player metadata.
- **One write authority:** the GM client applies sheet and initiative changes.
  Player clients send small, validated requests instead of racing to write the
  same token.
- **No polling loop:** the panel redraws on Owlbear scene, selection and
  metadata change events.
- **Small rules surface:** attack rolls, damage, healing and turn order only.
  Saving throws are manual; no status-condition engine or hidden overlay
  system is maintained.

The trade-off is intentional: no room-wide shared library (each user keeps a
small personal one, up to 64 entries), automated AI import flow, room-wide
combat log or advanced settings. The HP bar is a local attachment drawn by each
client from the token's sheet—never written to the shared scene. On turn
changes, each client pans to and locally highlights the active token.

## Development

The first-party runtime is one ES module, `js/arcane-arena.mjs`; the Owlbear
SDK is vendored in `js/vendor/obr-sdk.mjs`.

```sh
python3 -m http.server 8080
node --test
```

The local server is only for static-file checks; Owlbear APIs work inside an
Owlbear room. There are no runtime CDN requests or application dependencies.

## License

MIT — see [LICENSE](LICENSE). The vendored `@owlbear-rodeo/sdk` is MIT licensed
by Owlbear Rodeo. This project is not affiliated with or endorsed by Owlbear
Rodeo or Wizards of the Coast.

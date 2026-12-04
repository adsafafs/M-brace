# I should at least write README by myself...

You like dnd, i like dnd. I like slasher campaigns.
What i dont like is having to spend 50 seconds for each melee attack because of stuff like:
**Uhh 16, whats your ac again? 15, great, ive hit. Hold on i should roll my damage dice.**
We all love rolling dices and stuff, but some mundane actions are making us tired of it.
What if, we made video-game like addon to solve this problem.
Presenting: M-BRACE

## OOH I SURE LOVE TURNING MY TTRPG INTO SHITTY MOBILE GAME

Basically you can now create simplified character sheet, add characters to the initiative list, make turns and attack.

The juice about the attacks is... They are fucking automatic!!!!

Thats right: Choose the attack, click on the target, and woila! Attack is performed automatically.
Oh jeez, why hasnt anybody thought of that earlier.
Anyways Thats all you really need to know, everything else is obvious.

Actual Human out, the rest is written by clankers ->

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
6. Misclicked? Press **↶ Undo** in the panel header (or `Ctrl+Z`) to take back
   the last few things that happened: an attack's damage or healing, a manual
   HP change, an initiative or turn change, a statblock edit, apply or removal.
   The GM can undo anyone's last action; a player can undo their own last one.
   Press again to go further back. HP is given back exactly as that action
   changed it, even if other hits landed in between; a statblock change is only
   undone while nothing else has touched that token since, and is skipped
   otherwise.

A natural 20 is a critical hit and doubles damage dice, not flat bonuses. A
natural 1 misses. Damage reduces temporary HP first and cannot take HP below
zero. Healing stops at max HP.

See [`docs/character-format.md`](docs/character-format.md) for the compact
sheet format and [`examples/`](examples/) for sample sheets.



## Development

The first-party runtime is one ES module, `js/arcane-arena.mjs`; the Owlbear
SDK is vendored in `js/vendor/obr-sdk.mjs`.

```sh
python3 -m http.server 8080
node --test
```

The local server is only for static-file checks; Owlbear APIs work inside an
Owlbear room. There are no runtime CDN requests or application dependencies.
`tests/core.test.mjs` covers the pure rules; `tests/undo-flow.test.mjs` swaps
the vendored SDK for an in-memory fake (`tests/fake-obr.mjs`) and drives the
GM write path — sheet ops, initiative, turns and undo — without a browser.

## License

MIT — see [LICENSE](LICENSE). The vendored `@owlbear-rodeo/sdk` is MIT licensed
by Owlbear Rodeo. This project is not affiliated with or endorsed by Owlbear
Rodeo or Wizards of the Coast.

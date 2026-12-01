# Architecture: one truth, immediate mode

Arcane Arena is written like a game loop, not like an event-driven app.

## The only state is the scene

| What | Where it lives |
|---|---|
| A creature's sheet (HP, AC, attacks, conditions…) | `item.metadata["…/sheet"]` on its token |
| Initiative value | `item.metadata["…/initiative"]` on its token |
| Turn pointer (active, round, current token) | scene metadata `…/turn` |
| Table settings (auto-apply) | scene metadata `…/settings` |
| Personal prefs (camera follow, toasts) | player metadata `…/prefs` |

No module keeps its own copy of any of these. There are no "dirty" flags, no
"last written" snapshots, no caches of bounds/DPI/role.

## Display = f(truth), every tick

Anything that only *shows* data re-reads the truth and redraws on a fixed
interval **and** immediately on a change event:

| Surface | Interval | Code |
|---|---|---|
| HP bars, AC badges, turn ring (map overlays) | 500 ms | `js/bars.mjs` — reconciler: want vs have → add/update/delete |
| Statblock popover | 500 ms | `js/statblock.mjs` — renders every field; skips only the input that has focus |
| Quick-HP widget | 500 ms | `js/quickhp.mjs` |
| Panel character card + turn order | 1 s | `js/panel.mjs` `syncFromScene()` |

If a tick is missed, hangs, or the host does something odd, the next tick
draws the truth. Overlay item ids are deterministic (`…/bar/<tokenId>/<part>`)
so duplicates can't exist and nothing needs to be remembered to find them.

## Writes = small ops on the live item

A sheet changes **only** through `store.mutateSheet(tokenId, ops)`:

```js
mutateSheet(id, [{ op: "damage", n: 7 }]);
mutateSheet(id, [{ op: "set", path: "abilities.str", value: 18 }]);
mutateSheet(id, [{ op: "attack-set", id: atk, field: "dice", value: "2d6" }]);
```

`mutateSheet` does a read-modify-write **inside** `OBR.scene.items.updateItems`,
so the op is applied to whatever the sheet is *right now* — never to a copy
the UI read earlier. Two clients editing different fields at the same time
both win. The full op vocabulary is documented in `shared/model.mjs →
applySheetOps`.

Every op carries an id and the item remembers the last 48. Applying the same
op twice is a no-op, which makes the permission fallback safe: when a player
can't write the item, the ops are broadcast as `gm-mutate` and the GM's
background page applies them — and if the player's write had actually landed,
the GM's copy is skipped instead of dealing damage twice.

## Events are for things that happen, not things that are

Broadcast messages carry *moments*: a hit, a crit, "it's your turn". They
trigger a toast or a camera slide and are then forgotten. Nothing reconstructs
state from a message; if you missed it, the next tick shows the state anyway.

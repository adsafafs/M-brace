# Architecture

The first-party runtime is one file: `js/arcane-arena.mjs`. Its section
headings separate constants, dice, sheet rules, action formatting, turn order,
scene writes, initiative, context menus, and the three page entry points. Each
HTML page sets `body[data-app]` and loads this module; only the matching entry
point starts. The HTML keeps the page structure, `css/panel.css` keeps the
presentation, and `js/vendor/obr-sdk.mjs` is the vendored third-party SDK.

## Data

| Data | Location |
| --- | --- |
| Token sheet and attacks | `item.metadata["rodeo.arcanearena.combat/sheet"]` |
| Initiative | `item.metadata["rodeo.arcanearena.combat/initiative"]` |
| Active turn and round | Scene metadata `rodeo.arcanearena.combat/turn` |
| Undo history | Scene metadata `rodeo.arcanearena.combat/history` (last 20 steps, 8 kB cap) |
| Statblock library | Player metadata `rodeo.arcanearena.combat/library` (one per user) |

The token is the source of truth for its own data. UI code reads it on Owlbear
change events; it does not maintain a second copy or poll on a timer.

A *token* is defined once, in `isToken()`: an unattached image on the
`CHARACTER` or `MOUNT` layer (the same layers the context menu filters on), or
any image that already carries a sheet so older sheets stay reachable. The
character list, turn order, HP bars, attack targeting, "Add selected" and
Library **Apply**, and the GM-side write guards for sheet and initiative ops all
use it, so the scene map, props and drawings are never mistaken for characters.

## Writes

The **Sheet store** section in `js/arcane-arena.mjs` is the only sheet write
path. A GM applies a small operation to the latest item inside
`OBR.scene.items.updateItems`. A player sends the same operation to the GM over
the room broadcast channel. Request IDs make a repeated message harmless. The
statblock editor sends only fields that changed, so an HP hit arriving while
the editor is open does not overwrite unrelated edits.

The **Statblock library** section owns the user's reusable sheets. It reads and
writes only the current player's metadata (`OBR.player.getMetadata` /
`setMetadata`), so it needs no GM arbitration; the editor's `?library=<id>`
mode edits an entry through the same functions and broadcasts a
`library-changed` note so the panel list refreshes. Applying an entry is not a
second write path: it is a `replace` op sent through the sheet store above,
with the entry's `hp` set to `maxHp` and the token's own name.

The **Initiative and turns** section owns initiative writes and the scene's
turn pointer. The GM client repairs the pointer if the active token leaves the
order or is deleted.

## Undo

The **undo history** section keeps the last few actions in scene metadata, so
every client sees the same steps and the GM can take them back. Each
GM-applied write records one step beside it: an HP change stores the
before/after `hp` and `tempHp`, a statblock edit stores the previous sheet and
a signature of the result, an initiative or turn change stores the before/after
values. Requests that changed nothing leave no step, and a failed history write
is only warned about — it never fails the action. Old steps are dropped beyond
20 entries or 8 kB, which keeps the history well inside the 16 kB Owlbear
documents for metadata.

**↶ Undo** in the panel header (or `Ctrl+Z`) asks the GM to revert a step: the
newest one for a GM, the requester's own newest one for a player. A player's
request travels over the room channel like a sheet op; the GM's verdict is
broadcast so every client can log it and announce it. A step is only applied
while its data is still as the step left it. An HP step gives back exactly what
it took, so it still works when other hits landed in between; a statblock step
is skipped rather than applied over later changes; a step whose token has left
the scene is skipped. A spent or skipped step is dropped so it never blocks the
ones behind it. Undo is not itself recorded, and there is no redo.

## Scope

The rules code only handles d20 attacks, simple damage expressions, HP, healing
and turn order. Ability modifiers and proficiency bonus are derived from the
sheet's scores and level (`abilityModifier`, `proficiencyBonus`); they are never
stored as independent values, so exports and JSON imports cannot drift. Saving throws are manual actions. When the active turn changes,
each client pans to and selects the active token for a local map highlight. The
extension does not create persisted shared map overlays, run background intervals, use
external libraries, or require an application build step. The only vendor file
is the Owlbear SDK.

Target selection is per-attacker and lives only in the panel: clicking an
action stores the pending attack locally, the next single-token map click is
its target, and nothing about it is written to the scene. The prompt is
dropped by **Cancel**, by choosing a different character in the list, or by the
attacker's token leaving the scene — every change of the active character goes
through one function (`rememberCharacter`, guarded by the pure
`characterSwitchCancelsTargeting`), so a prompt can never outlive the attacker
it was started from. Re-choosing the same character keeps it.

Resolved actions also flash a short-lived ring under the target (see the
**attack vfx** section): a `CIRCLE` shape on the `DRAWING` layer — so it sits
under the token — driven by `OBR.interaction.startItemInteraction`, which
renders it on every client with interpolation and never writes it to the scene.
`attackVfxSpec()` / `vfxScaleAt()` are the pure geometry and easing; the
animation is a ~0.5 s self-terminating timer, not an interval. Hidden targets
get no ring, because interactions are shown to everyone.

The one map decoration is the HP bar: the background page draws three local
attachments under every token with a sheet—a track, an inset fill and a
centred `current/max` text item in Owlbear's label style. They live in
`scene.local`, so each client owns its own copy and nothing is written to the
shared scene. `healthBarSpecs()` is the pure function that turns a token and
sheet into those specs; `renderHealthBars()` diffs them against the existing
local items and only updates what changed.

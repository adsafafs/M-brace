# Architecture

The extension intentionally has only a few moving parts.

## Data

| Data | Location |
| --- | --- |
| Token sheet and attacks | `item.metadata["rodeo.arcanearena.combat/sheet"]` |
| Initiative | `item.metadata["rodeo.arcanearena.combat/initiative"]` |
| Active turn and round | Scene metadata `rodeo.arcanearena.combat/turn` |

The token is the source of truth for its own data. UI code reads it on Owlbear
change events; it does not maintain a second copy or poll on a timer.

## Writes

`js/store.mjs` is the only sheet write path. A GM applies a small operation to
the latest item inside `OBR.scene.items.updateItems`. A player sends the same
operation to the GM over the room broadcast channel. Request IDs make a repeated
message harmless. The statblock editor sends only fields that changed, so an
HP hit arriving while the editor is open does not overwrite unrelated edits.

Initiative and turn control are in `js/initiative.mjs`. The GM client owns
initiative writes and the scene's turn pointer. It repairs the pointer if the
active token leaves the order or is deleted.

## Scope

The rules module only handles d20 attacks, simple damage expressions, HP,
healing and turn order. Saving throws are manual actions. There are no
client-local map overlays, camera animation, background intervals, external
libraries or application build step. The only vendor file is the Owlbear SDK.

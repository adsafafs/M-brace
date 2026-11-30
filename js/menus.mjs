/**
 * Arcane Arena — token context menus (registered from the background page)
 *  - Edit / Add Statblock  → opens the statblock popover
 *  - Add / Remove Initiative → toggles the token in the turn order
 */
import OBR from "./vendor/obr-sdk.mjs";
import { ID, SHEET_KEY, INITIATIVE_KEY, STATBLOCK_POPOVER_ID } from "./shared/constants.mjs";
import { addToInitiative, removeFromInitiative } from "./initiative.mjs";

/** Resolve a file next to this module regardless of where the site is hosted */
const asset = (path) => new URL(path, import.meta.url).href;

export const STATBLOCK_URL = asset("../statblock.html");

/** Open the statblock popover for one token */
export async function openStatblock(tokenId, anchorElementId = null) {
  const url = `${STATBLOCK_URL}?token=${encodeURIComponent(tokenId)}`;
  const popover = {
    id: STATBLOCK_POPOVER_ID,
    url,
    width: 380,
    height: 640,
  };
  if (anchorElementId) {
    popover.anchorElementId = anchorElementId;
    popover.anchorReference = "ELEMENT";
    popover.anchorOrigin = { horizontal: "RIGHT", vertical: "TOP" };
    popover.transformOrigin = { horizontal: "LEFT", vertical: "TOP" };
  }
  await OBR.popover.open(popover);
}

/** Layer filter shared by every menu item: tokens on the character/mount layers */
const TOKEN_LAYERS = [
  { key: "layer", value: "CHARACTER", coordinator: "||" },
  { key: "layer", value: "MOUNT" },
];

export async function registerContextMenus() {
  // Inline HP widget — rendered inside the context menu itself
  await OBR.contextMenu.create({
    id: `${ID}/menu/quickhp`,
    icons: [
      {
        icon: asset("../icons/action.svg"),
        label: "Hit points",
        filter: {
          every: [...TOKEN_LAYERS, { key: ["metadata", SHEET_KEY], value: undefined, operator: "!=" }],
        },
      },
    ],
    embed: { url: asset("../quickhp.html"), height: 64 },
  });

  await OBR.contextMenu.create({
    id: `${ID}/menu/statblock`,
    shortcut: "E",
    icons: [
      {
        icon: asset("../icons/statblock.svg"),
        label: "Edit Statblock",
        filter: {
          max: 1,
          every: [...TOKEN_LAYERS, { key: ["metadata", SHEET_KEY], value: undefined, operator: "!=" }],
        },
      },
      {
        icon: asset("../icons/statblock.svg"),
        label: "Add Statblock",
        filter: {
          max: 1,
          every: [...TOKEN_LAYERS, { key: ["metadata", SHEET_KEY], value: undefined }],
        },
      },
    ],
    onClick: (context, elementId) => {
      const token = context.items[0];
      if (!token) return;
      openStatblock(token.id, elementId).catch(() => {});
    },
  });

  await OBR.contextMenu.create({
    id: `${ID}/menu/initiative`,
    shortcut: "I",
    icons: [
      {
        icon: asset("../icons/initiative.svg"),
        label: "Add to Initiative",
        filter: {
          every: [...TOKEN_LAYERS, { key: ["metadata", INITIATIVE_KEY], value: undefined }],
        },
      },
      {
        icon: asset("../icons/initiative-remove.svg"),
        label: "Remove from Initiative",
        filter: {
          every: [...TOKEN_LAYERS, { key: ["metadata", INITIATIVE_KEY], value: undefined, operator: "!=" }],
        },
      },
    ],
    onClick: async (context) => {
      const items = context.items;
      if (!items.length) return;
      const allIn = items.every((i) => Boolean(i.metadata?.[INITIATIVE_KEY]));
      try {
        if (allIn) {
          await removeFromInitiative(items.map((i) => i.id));
          OBR.notification.show(`Removed ${items.length} from initiative.`, "DEFAULT").catch(() => {});
        } else {
          const rolls = await addToInitiative(items.filter((i) => !i.metadata?.[INITIATIVE_KEY]));
          const text = rolls.map((r) => `${r.name} ${r.total} (d20 ${r.d20}${r.bonus ? ` ${r.bonus > 0 ? "+" : ""}${r.bonus}` : ""})`).join(", ");
          OBR.notification.show(`Initiative: ${text}`, "INFO").catch(() => {});
        }
      } catch {
        OBR.notification.show("Could not update initiative.", "ERROR").catch(() => {});
      }
    },
  });
}

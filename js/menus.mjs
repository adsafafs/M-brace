/** The two context-menu actions used by the addon. */
import OBR from "./vendor/obr-sdk.mjs";
import { ID, SHEET_KEY, INITIATIVE_KEY, STATBLOCK_POPOVER_ID } from "./shared/constants.mjs";
import { addToInitiative, removeFromInitiative } from "./initiative.mjs";

const asset = (path) => new URL(path, import.meta.url).href;
export const STATBLOCK_URL = asset("../statblock.html");

export async function openStatblock(tokenId, anchorElementId = null) {
  const popover = {
    id: STATBLOCK_POPOVER_ID,
    url: `${STATBLOCK_URL}?token=${encodeURIComponent(tokenId)}`,
    width: 360,
    height: 590,
  };
  if (anchorElementId) {
    popover.anchorElementId = anchorElementId;
    popover.anchorReference = "ELEMENT";
    popover.anchorOrigin = { horizontal: "RIGHT", vertical: "TOP" };
    popover.transformOrigin = { horizontal: "LEFT", vertical: "TOP" };
  }
  await OBR.popover.open(popover);
}

const tokenFilter = [
  { key: "layer", value: "CHARACTER", coordinator: "||" },
  { key: "layer", value: "MOUNT" },
];

function notify(text, variant = "DEFAULT") {
  OBR.notification.show(text, variant).catch(() => {});
}

export async function registerContextMenus() {
  await OBR.contextMenu.create({
    id: `${ID}/menu/sheet`,
    shortcut: "E",
    icons: [
      {
        icon: asset("../icons/statblock.svg"),
        label: "Edit Statblock",
        filter: { max: 1, every: [...tokenFilter, { key: ["metadata", SHEET_KEY], value: undefined, operator: "!=" }] },
      },
      {
        icon: asset("../icons/statblock.svg"),
        label: "Add Statblock",
        filter: { max: 1, every: [...tokenFilter, { key: ["metadata", SHEET_KEY], value: undefined }] },
      },
    ],
    onClick: (context, elementId) => {
      const token = context.items[0];
      if (token) openStatblock(token.id, elementId).catch(() => notify("Could not open the statblock.", "ERROR"));
    },
  });

  await OBR.contextMenu.create({
    id: `${ID}/menu/initiative`,
    shortcut: "I",
    icons: [
      {
        icon: asset("../icons/initiative.svg"),
        label: "Add to Initiative",
        filter: { every: [...tokenFilter, { key: ["metadata", INITIATIVE_KEY], value: undefined }] },
      },
      {
        icon: asset("../icons/initiative-remove.svg"),
        label: "Remove from Initiative",
        filter: { every: [...tokenFilter, { key: ["metadata", INITIATIVE_KEY], value: undefined, operator: "!=" }] },
      },
    ],
    onClick: async (context) => {
      const items = context.items || [];
      if (!items.length) return;
      const allInOrder = items.every((item) => Boolean(item.metadata?.[INITIATIVE_KEY]));
      try {
        if (allInOrder) {
          const result = await removeFromInitiative(items.map((item) => item.id));
          if (result.status === "pending") notify("Remove request sent to the GM.");
          else if (result.status === "applied") notify(`Removed ${items.length} from initiative.`);
          else notify("Could not update initiative.", "ERROR");
        } else {
          const result = await addToInitiative(items.filter((item) => !item.metadata?.[INITIATIVE_KEY]).map((item) => item.id));
          if (result.status === "pending") notify("Initiative request sent to the GM.");
          else if (result.rolls?.length) {
            const summary = result.rolls.map((roll) => `${roll.name} ${roll.total}`).join(", ");
            notify(`Initiative: ${summary}`, "INFO");
          } else if (result.status !== "applied") notify("Could not update initiative.", "ERROR");
        }
      } catch {
        notify("Could not update initiative.", "ERROR");
      }
    },
  });
}

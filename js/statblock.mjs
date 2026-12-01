/** A deliberately small editor: token stats plus one text list of actions. */
import OBR from "./vendor/obr-sdk.mjs";
import { STATBLOCK_POPOVER_ID } from "./shared/constants.mjs";
import { defaultSheet, normalizeSheet, sheetFromItem } from "./shared/model.mjs";
import { formatActionLines, parseActionLines } from "./shared/attacks.mjs";
import { getItem, mutateSheet } from "./store.mjs";

const $ = (id) => document.getElementById(id);
const tokenId = new URLSearchParams(location.search).get("token");
const fields = ["sheet-name", "sheet-hp", "sheet-max-hp", "sheet-temp-hp", "sheet-ac", "sheet-initiative", "sheet-public", "sheet-attacks"];
let originalSheet = null;
let hadSheet = false;

function setStatus(message, type = "") {
  const status = $("editor-status");
  status.textContent = message;
  status.className = `status ${type}`;
}

function disableEditor() {
  [...fields, "save-sheet", "remove-sheet"].forEach((id) => { $(id).disabled = true; });
}

function readNumber(id, label, fallback, min, max) {
  const raw = $(id).value.trim();
  if (!raw) return fallback;
  if (!/^-?\d+$/.test(raw)) throw new Error(`${label} must be a whole number.`);
  return Math.max(min, Math.min(max, Number.parseInt(raw, 10)));
}

function showSheet(sheet, exists) {
  originalSheet = sheet;
  hadSheet = exists;
  $("sheet-name").value = sheet.name;
  $("sheet-hp").value = String(sheet.hp);
  $("sheet-max-hp").value = String(sheet.maxHp);
  $("sheet-temp-hp").value = String(sheet.tempHp);
  $("sheet-ac").value = String(sheet.ac);
  $("sheet-initiative").value = String(sheet.initiativeBonus);
  $("sheet-public").checked = sheet.playersSeeStats !== false;
  $("sheet-attacks").value = formatActionLines(sheet.attacks);
  document.title = `${sheet.name} — Statblock`;
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function save() {
  try {
    const name = $("sheet-name").value.trim();
    if (!name) throw new Error("Enter a name for this token.");
    const maxHp = readNumber("sheet-max-hp", "Max HP", 10, 1, 9999);
    const sheet = normalizeSheet({
      name,
      hp: readNumber("sheet-hp", "Current HP", maxHp, 0, 9999),
      maxHp,
      tempHp: readNumber("sheet-temp-hp", "Temp HP", 0, 0, 999),
      ac: readNumber("sheet-ac", "AC", 10, 0, 60),
      initiativeBonus: readNumber("sheet-initiative", "Initiative bonus", 0, -20, 20),
      playersSeeStats: $("sheet-public").checked,
      playersSeeHpBar: $("sheet-public").checked,
      attacks: parseActionLines($("sheet-attacks").value),
    });

    const ops = hadSheet ? [] : [{ op: "replace", sheet }];
    if (hadSheet) {
      // Send only changed fields. An HP hit that lands while this form is open
      // will not be overwritten when the user edits an unrelated field.
      for (const field of ["name", "maxHp", "hp", "tempHp", "ac", "initiativeBonus", "playersSeeStats", "playersSeeHpBar"]) {
        if (!same(sheet[field], originalSheet[field])) ops.push({ op: "set", field, value: sheet[field] });
      }
      if (formatActionLines(sheet.attacks) !== formatActionLines(originalSheet.attacks)) {
        ops.push({ op: "set", field: "attacks", value: sheet.attacks });
      }
    }
    if (!ops.length) {
      setStatus("No changes.", "ok");
      return;
    }

    const result = await mutateSheet(tokenId, ops);
    if (result.status === "applied") {
      originalSheet = sheet;
      hadSheet = true;
      setStatus("Saved.", "ok");
    } else if (result.status === "pending") {
      setStatus("Sent to the GM. The scene will update when applied.", "warn");
    } else {
      setStatus(result.error ? "Could not save this statblock." : "No token was updated.", "error");
    }
  } catch (error) {
    setStatus(error.message || "Could not save this statblock.", "error");
  }
}

async function remove() {
  const result = await mutateSheet(tokenId, [{ op: "remove" }]);
  if (result.status === "applied") {
    originalSheet = null;
    hadSheet = false;
    setStatus("Statblock removed.", "ok");
  } else if (result.status === "pending") setStatus("Remove request sent to the GM.", "warn");
  else setStatus("Could not remove this statblock.", "error");
}

function close() {
  OBR.popover.close(STATBLOCK_POPOVER_ID).catch(() => {});
}

async function applyTheme() {
  const value = await OBR.theme.getTheme().catch(() => null);
  if (value) document.body.classList.toggle("light", value.mode === "LIGHT");
}

OBR.onReady(async () => {
  $("save-sheet").addEventListener("click", () => save());
  $("remove-sheet").addEventListener("click", () => remove().catch(() => setStatus("Could not remove this statblock.", "error")));
  $("close-editor").addEventListener("click", close);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") save();
  });
  OBR.theme.onChange(() => applyTheme());
  await applyTheme();

  if (!tokenId) {
    setStatus("No token was supplied.", "error");
    disableEditor();
    return;
  }
  const item = await getItem(tokenId);
  if (!item) {
    setStatus("Token not found in this scene.", "error");
    disableEditor();
    return;
  }
  const sheet = sheetFromItem(item);
  const role = await OBR.player.getRole().catch(() => "PLAYER");
  if (sheet && sheet.playersSeeStats === false && role !== "GM") {
    setStatus("This statblock is private. Ask the GM to edit it.", "warn");
    disableEditor();
    return;
  }
  const fresh = defaultSheet(item.name || item.text?.plainText);
  if (role === "GM") fresh.playersSeeStats = false;
  showSheet(sheet || fresh, Boolean(sheet));
});

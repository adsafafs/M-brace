/**
 * Arcane Arena — quick HP widget embedded in the token context menu
 * Shows HP for the current selection with −/+ buttons. Works on several
 * selected tokens at once.
 */
import OBR from "./vendor/obr-sdk.mjs";
import { SHEET_KEY } from "./shared/constants.mjs";
import { applyDamage, applyHealing, sheetFromItem } from "./shared/model.mjs";
import { writeSheet } from "./store.mjs";
import { openStatblock } from "./menus.mjs";

const $ = (id) => document.getElementById(id);
let targets = [];

function render() {
  const withSheet = targets.filter((t) => t.sheet);
  if (!withSheet.length) {
    $("qh-name").textContent = "No statblock";
    $("qh-hp").textContent = "";
    $("qh-fill").style.width = "0%";
    return;
  }
  if (withSheet.length === 1) {
    const s = withSheet[0].sheet;
    $("qh-name").textContent = s.name;
    $("qh-hp").textContent = `${s.hp}/${s.maxHp}${s.tempHp ? ` +${s.tempHp}` : ""}  ·  AC ${s.ac}`;
    const pct = Math.max(0, Math.min(1, s.hp / Math.max(1, s.maxHp)));
    const fill = $("qh-fill");
    fill.style.width = `${pct * 100}%`;
    fill.style.background = pct <= 0 ? "var(--red)" : pct < 0.25 ? "#f4511e" : pct < 0.5 ? "#ffb300" : "linear-gradient(90deg, #66bb6a, #43a047)";
  } else {
    $("qh-name").textContent = `${withSheet.length} tokens`;
    $("qh-hp").textContent = withSheet.map((t) => `${t.sheet.name} ${t.sheet.hp}/${t.sheet.maxHp}`).join("  ·  ");
    $("qh-fill").style.width = "0%";
  }
}

async function refresh(items = null) {
  try {
    const selection = (await OBR.player.getSelection()) || [];
    const all = items || (await OBR.scene.items.getItems((i) => selection.includes(i.id)));
    targets = all.filter((i) => selection.includes(i.id)).map((item) => ({ item, sheet: sheetFromItem(item) }));
  } catch {
    targets = [];
  }
  render();
}

async function delta(kind) {
  const n = Math.max(0, parseInt($("qh-amount").value, 10) || 0);
  if (!n) return;
  for (const t of targets) {
    if (!t.sheet) continue;
    const sheet = { ...t.sheet };
    if (kind === "damage") applyDamage(sheet, n);
    else applyHealing(sheet, n);
    t.sheet = sheet;
    await writeSheet(t.item.id, sheet);
  }
  render();
}

OBR.onReady(async () => {
  try {
    const theme = await OBR.theme.getTheme();
    document.body.classList.toggle("light", theme.mode === "LIGHT");
  } catch {
    /* dark */
  }
  $("qh-dmg").addEventListener("click", () => delta("damage"));
  $("qh-heal").addEventListener("click", () => delta("heal"));
  $("qh-amount").addEventListener("keydown", (e) => {
    if (e.key === "Enter") delta(e.shiftKey ? "heal" : "damage");
  });
  $("qh-open").addEventListener("click", () => {
    const t = targets[0];
    if (t) openStatblock(t.item.id).catch(() => {});
  });
  await refresh();
  OBR.player.onChange(() => refresh().catch(() => {}));
  OBR.scene.items.onChange((items) => {
    if (items.some((i) => i.metadata?.[SHEET_KEY])) refresh(items).catch(() => {});
  });
});

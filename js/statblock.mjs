/**
 * Arcane Arena — statblock editor (popover opened from the token context menu)
 * Edits the sheet stored on one token. Autosaves; players without edit
 * permission are proxied through the GM's background page.
 */
import OBR from "./vendor/obr-sdk.mjs";
import { ABILITIES, CONDITIONS, DAMAGE_TYPE_COLORS, INITIATIVE_KEY, STATBLOCK_POPOVER_ID } from "./shared/constants.mjs";
import {
  abilityMod,
  applyDamage,
  applyHealing,
  defaultSheet,
  healthWord,
  normalizeSheet,
  sheetFromItem,
} from "./shared/model.mjs";
import { formatMod } from "./shared/dice.mjs";
import { getItem, removeSheet, writeSheet } from "./store.mjs";
import { removeFromInitiative, rollInitiative, setInitiative } from "./initiative.mjs";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const tokenId = params.get("token");

const state = {
  role: "PLAYER",
  item: null,
  sheet: null,
  isNew: false,
  lastWritten: "",
  saveTimer: null,
  externalPending: false,
};

/* ------------------------------------------------------------------ status */
let statusTimer = null;
function setStatus(text, kind = "ok") {
  const el = $("sb-status");
  el.textContent = text;
  el.className = `sb-status ${kind}`;
  clearTimeout(statusTimer);
  if (text) statusTimer = setTimeout(() => (el.textContent = ""), 4000);
}

function resultText(result) {
  if (result === "applied") return ["Saved", "ok"];
  if (result === "fallback") return ["Sent to GM to apply", "warn"];
  return ["No permission to edit this token", "err"];
}

/* ------------------------------------------------------------- form build */
function buildStaticForm() {
  const abil = $("sb-abilities");
  const saves = $("sb-saves");
  for (const a of ABILITIES) {
    const label = document.createElement("label");
    label.innerHTML = `${a.toUpperCase()} <span class="sb-mod" id="sb-mod-${a}"></span>`;
    const input = document.createElement("input");
    input.type = "number";
    input.id = `sb-${a}`;
    label.appendChild(input);
    abil.appendChild(label);

    const sl = document.createElement("label");
    sl.textContent = a.toUpperCase();
    const si = document.createElement("input");
    si.type = "number";
    si.id = `sb-save-${a}`;
    sl.appendChild(si);
    saves.appendChild(sl);
  }
  const chips = $("sb-conditions");
  for (const c of CONDITIONS) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip-toggle";
    chip.dataset.condition = c;
    chip.textContent = c;
    chip.addEventListener("click", () => {
      chip.classList.toggle("on");
      scheduleSave();
    });
    chips.appendChild(chip);
  }
}

const DAMAGE_TYPES = Object.keys(DAMAGE_TYPE_COLORS);

function attackRow(attack = null) {
  const row = document.createElement("div");
  row.className = "sb-attack";
  row.dataset.id = attack?.id || "";
  const first = attack?.damage?.[0];
  row.innerHTML = `
    <div class="sb-attack-line">
      <input class="a-name" type="text" placeholder="Attack name" maxlength="40" />
      <select class="a-kind"><option value="attack">Attack</option><option value="save">Save</option><option value="heal">Heal</option></select>
      <input class="a-tohit" type="number" placeholder="+hit" title="To hit" />
      <button type="button" class="btn-small btn-danger a-del" title="Delete">✕</button>
    </div>
    <div class="sb-attack-line">
      <input class="a-dice" type="text" placeholder="2d6" title="Damage dice" />
      <input class="a-bonus" type="number" placeholder="+0" title="Flat bonus" />
      <select class="a-type"></select>
      <input class="a-range" type="text" placeholder="5 ft" title="Range" />
    </div>
    <div class="sb-attack-line a-save-line hidden">
      <select class="a-save-ability">${ABILITIES.map((a) => `<option value="${a}">${a.toUpperCase()} save</option>`).join("")}</select>
      <input class="a-save-dc" type="number" placeholder="DC" title="Save DC" />
      <select class="a-save-half"><option value="yes">Half on save</option><option value="no">No dmg on save</option></select>
    </div>`;
  const typeSel = row.querySelector(".a-type");
  for (const t of DAMAGE_TYPES) {
    const opt = document.createElement("option");
    opt.value = t;
    opt.textContent = t;
    typeSel.appendChild(opt);
  }
  row.querySelector(".a-name").value = attack?.name || "";
  row.querySelector(".a-kind").value = attack?.kind || "attack";
  row.querySelector(".a-tohit").value = attack && attack.toHit !== null ? attack.toHit : 0;
  row.querySelector(".a-dice").value = first?.dice || "";
  row.querySelector(".a-bonus").value = first?.bonus || 0;
  typeSel.value = attack?.kind === "heal" ? "healing" : first?.type || "slashing";
  row.querySelector(".a-range").value = attack?.range || "";
  if (attack?.save) {
    row.querySelector(".a-save-ability").value = attack.save.ability;
    row.querySelector(".a-save-dc").value = attack.save.dc;
    row.querySelector(".a-save-half").value = attack.save.halfOnSuccess ? "yes" : "no";
  }
  const syncKind = () => {
    const kind = row.querySelector(".a-kind").value;
    row.querySelector(".a-tohit").classList.toggle("hidden", kind !== "attack");
    row.querySelector(".a-save-line").classList.toggle("hidden", kind !== "save");
  };
  row.querySelector(".a-kind").addEventListener("change", syncKind);
  row.querySelector(".a-del").addEventListener("click", () => {
    row.remove();
    scheduleSave();
  });
  syncKind();
  return row;
}

function readAttacks() {
  const out = [];
  for (const row of $("sb-attacks").querySelectorAll(".sb-attack")) {
    const kind = row.querySelector(".a-kind").value;
    const attack = {
      id: row.dataset.id || undefined,
      name: row.querySelector(".a-name").value.trim() || "Attack",
      kind,
      toHit: kind === "attack" ? parseInt(row.querySelector(".a-tohit").value, 10) || 0 : 0,
      damage: [
        {
          dice: row.querySelector(".a-dice").value.trim(),
          bonus: parseInt(row.querySelector(".a-bonus").value, 10) || 0,
          type: kind === "heal" ? "healing" : row.querySelector(".a-type").value,
        },
      ],
      range: row.querySelector(".a-range").value.trim(),
    };
    if (kind === "save") {
      attack.save = {
        ability: row.querySelector(".a-save-ability").value,
        dc: parseInt(row.querySelector(".a-save-dc").value, 10) || 13,
        halfOnSuccess: row.querySelector(".a-save-half").value === "yes",
      };
    }
    out.push(attack);
  }
  return out;
}

/* ----------------------------------------------------------- populate/read */
function renderHp(sheet) {
  $("sb-hp-now").textContent = sheet.hp;
  $("sb-hp-max-view").textContent = sheet.maxHp;
  const temp = $("sb-temp-view");
  temp.classList.toggle("hidden", !sheet.tempHp);
  temp.textContent = sheet.tempHp ? `+${sheet.tempHp} temp` : "";
  const pct = Math.max(0, Math.min(1, sheet.hp / Math.max(1, sheet.maxHp)));
  const fill = $("sb-hpbar");
  fill.style.width = `${pct * 100}%`;
  fill.style.background = pct <= 0 ? "var(--red)" : pct < 0.25 ? "#f4511e" : pct < 0.5 ? "#ffb300" : "linear-gradient(90deg, #66bb6a, #43a047)";
  $("sb-health-word").textContent = healthWord(sheet);
}

function renderMods() {
  for (const a of ABILITIES) {
    const score = parseInt($(`sb-${a}`).value, 10);
    $(`sb-mod-${a}`).textContent = Number.isFinite(score) ? formatMod(abilityMod(score)) : "";
  }
}

function renderInitiative() {
  const entry = state.item?.metadata?.[INITIATIVE_KEY];
  const input = $("sb-initiative");
  if (entry && Number.isFinite(entry.initiative)) {
    input.value = entry.initiative;
    $("sb-init-hint").textContent = "In the turn order";
    $("sb-leave-init").classList.remove("hidden");
  } else {
    input.value = "";
    $("sb-init-hint").textContent = "Not in the turn order";
    $("sb-leave-init").classList.add("hidden");
  }
}

function populate(sheet) {
  $("sb-name").value = sheet.name;
  $("sb-type").value = sheet.sheetType;
  $("sb-hp").value = sheet.hp;
  $("sb-maxhp").value = sheet.maxHp;
  $("sb-temphp").value = sheet.tempHp;
  $("sb-ac").value = sheet.ac;
  $("sb-speed").value = sheet.speed;
  $("sb-init").value = sheet.initiativeBonus;
  for (const a of ABILITIES) {
    $(`sb-${a}`).value = sheet.abilities[a];
    $(`sb-save-${a}`).value = sheet.saves[a] ?? "";
  }
  for (const chip of $("sb-conditions").querySelectorAll(".chip-toggle")) {
    chip.classList.toggle("on", sheet.conditions.includes(chip.dataset.condition));
  }
  const list = $("sb-attacks");
  list.innerHTML = "";
  for (const attack of sheet.attacks) list.appendChild(attackRow(attack));
  $("sb-showbar").checked = sheet.showHpBar !== false;
  $("sb-playersbar").checked = sheet.playersSeeHpBar !== false;
  renderHp(sheet);
  renderMods();
  renderInitiative();
  document.title = `${sheet.name} — Statblock`;
}

function readForm() {
  const raw = {
    name: $("sb-name").value.trim() || "Unnamed",
    sheetType: $("sb-type").value,
    hp: parseInt($("sb-hp").value, 10),
    maxHp: parseInt($("sb-maxhp").value, 10),
    tempHp: parseInt($("sb-temphp").value, 10) || 0,
    ac: parseInt($("sb-ac").value, 10),
    speed: parseInt($("sb-speed").value, 10),
    initiativeBonus: parseInt($("sb-init").value, 10) || 0,
    abilities: {},
    saves: {},
    conditions: [...$("sb-conditions").querySelectorAll(".chip-toggle.on")].map((c) => c.dataset.condition),
    attacks: readAttacks(),
    showHpBar: $("sb-showbar").checked,
    playersSeeHpBar: $("sb-playersbar").checked,
  };
  for (const a of ABILITIES) {
    raw.abilities[a] = parseInt($(`sb-${a}`).value, 10) || 10;
    const v = $(`sb-save-${a}`).value;
    raw.saves[a] = v === "" ? null : parseInt(v, 10) || 0;
  }
  if (!Number.isFinite(raw.maxHp)) raw.maxHp = state.sheet?.maxHp ?? 10;
  if (!Number.isFinite(raw.hp)) raw.hp = raw.maxHp;
  if (!Number.isFinite(raw.ac)) raw.ac = state.sheet?.ac ?? 12;
  if (!Number.isFinite(raw.speed)) raw.speed = state.sheet?.speed ?? 30;
  // normalizeSheet derives playersSeeHpBar defaults from sheetType; preserve the explicit choice
  const sheet = normalizeSheet(raw);
  sheet.playersSeeHpBar = raw.playersSeeHpBar;
  return sheet;
}

/* -------------------------------------------------------------------- save */
async function save(sheet = null) {
  if (!state.item) return;
  const next = sheet || readForm();
  state.sheet = next;
  const json = JSON.stringify(next);
  state.lastWritten = json;
  renderHp(next);
  renderMods();
  const result = await writeSheet(state.item.id, next);
  const [text, kind] = resultText(result);
  setStatus(text, kind);
  if (result !== "none") state.isNew = false;
}

function scheduleSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => save().catch(() => setStatus("Save failed", "err")), 450);
}

/* ------------------------------------------------------------- HP buttons */
function amount() {
  return Math.max(0, parseInt($("sb-amount").value, 10) || 0);
}

async function hpDelta(kind) {
  const sheet = readForm();
  const n = amount();
  if (!n) return;
  if (kind === "damage") applyDamage(sheet, n);
  else applyHealing(sheet, n);
  $("sb-hp").value = sheet.hp;
  $("sb-temphp").value = sheet.tempHp;
  await save(sheet);
}

/* ------------------------------------------------------------- initiative */
async function rollInit() {
  const sheet = readForm();
  const roll = rollInitiative(sheet);
  const result = await setInitiative(state.item, roll.total);
  $("sb-initiative").value = roll.total;
  const [text, kind] = resultText(result);
  setStatus(`Initiative ${roll.total} (d20 ${roll.d20} ${formatMod(roll.bonus)}) — ${text}`, kind);
}

async function initiativeInput() {
  const v = $("sb-initiative").value.trim();
  if (v === "") {
    await removeFromInitiative([state.item.id]);
    setStatus("Removed from turn order", "ok");
    return;
  }
  const result = await setInitiative(state.item, parseInt(v, 10));
  const [text, kind] = resultText(result);
  setStatus(`Initiative set — ${text}`, kind);
}

/* --------------------------------------------------------------- external */
function anyInputFocused() {
  const el = document.activeElement;
  return el && (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA");
}

async function reloadFromScene(items = null) {
  const item = items ? items.find((i) => i.id === tokenId) : await getItem(tokenId);
  if (!item) {
    setStatus("Token was removed", "err");
    setTimeout(() => OBR.popover.close(STATBLOCK_POPOVER_ID).catch(() => {}), 1200);
    return;
  }
  state.item = item;
  const sheet = sheetFromItem(item);
  if (!sheet) {
    if (!state.isNew) renderInitiative();
    return;
  }
  const json = JSON.stringify(sheet);
  if (json === state.lastWritten) {
    renderInitiative();
    return;
  }
  if (anyInputFocused()) {
    state.externalPending = true;
    renderInitiative();
    return;
  }
  state.sheet = sheet;
  state.lastWritten = json;
  populate(sheet);
}

/* ------------------------------------------------------------------- init */
async function applyTheme() {
  try {
    const theme = await OBR.theme.getTheme();
    document.body.classList.toggle("light", theme.mode === "LIGHT");
  } catch {
    /* dark */
  }
}

function wire() {
  const form = document.querySelector(".sb-main");
  form.addEventListener("input", (e) => {
    if (e.target.id === "sb-initiative" || e.target.id === "sb-amount") return;
    if (e.target.closest(".sb-attack")) {
      scheduleSave();
      return;
    }
    renderMods();
    scheduleSave();
  });
  form.addEventListener("change", (e) => {
    if (e.target.id === "sb-initiative" || e.target.id === "sb-amount") return;
    scheduleSave();
  });
  form.addEventListener("focusout", () => {
    if (state.externalPending && !anyInputFocused()) {
      state.externalPending = false;
      reloadFromScene().catch(() => {});
    }
  });
  $("sb-name").addEventListener("input", scheduleSave);
  $("sb-type").addEventListener("change", scheduleSave);
  $("sb-dmg").addEventListener("click", () => hpDelta("damage").catch(() => {}));
  $("sb-heal").addEventListener("click", () => hpDelta("heal").catch(() => {}));
  $("sb-amount").addEventListener("keydown", (e) => {
    if (e.key === "Enter") hpDelta(e.shiftKey ? "heal" : "damage").catch(() => {});
  });
  $("sb-roll-init").addEventListener("click", () => rollInit().catch(() => {}));
  $("sb-leave-init").addEventListener("click", async () => {
    await removeFromInitiative([state.item.id]);
    $("sb-initiative").value = "";
    setStatus("Removed from turn order", "ok");
  });
  $("sb-initiative").addEventListener("change", () => initiativeInput().catch(() => {}));
  $("sb-add-attack").addEventListener("click", () => {
    const row = attackRow(null);
    $("sb-attacks").appendChild(row);
    row.querySelector(".a-name").focus();
  });
  $("sb-save").addEventListener("click", () => {
    clearTimeout(state.saveTimer);
    save().catch(() => setStatus("Save failed", "err"));
  });
  $("sb-remove").addEventListener("click", async () => {
    if (!state.item) return;
    await removeSheet(state.item.id);
    await removeFromInitiative([state.item.id]).catch(() => {});
    OBR.popover.close(STATBLOCK_POPOVER_ID).catch(() => {});
  });
  $("sb-close").addEventListener("click", () => {
    clearTimeout(state.saveTimer);
    const finish = () => OBR.popover.close(STATBLOCK_POPOVER_ID).catch(() => {});
    if (state.item && !state.isNew) save().then(finish, finish);
    else finish();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") $("sb-close").click();
  });
}

OBR.onReady(async () => {
  buildStaticForm();
  await applyTheme();
  OBR.theme.onChange(() => applyTheme());
  try {
    state.role = await OBR.player.getRole();
  } catch {
    state.role = "PLAYER";
  }
  wire();

  if (!tokenId) {
    setStatus("No token given", "err");
    return;
  }
  const item = await getItem(tokenId);
  if (!item) {
    setStatus("Token not found in this scene", "err");
    return;
  }
  state.item = item;
  let sheet = sheetFromItem(item);
  if (!sheet) {
    sheet = defaultSheet(item.name || item.text?.plainText || "New Character");
    sheet.sheetType = state.role === "GM" ? "npc" : "pc";
    sheet.playersSeeHpBar = sheet.sheetType === "pc";
    state.isNew = true;
    setStatus("New statblock — it will be saved to this token", "warn");
  }
  state.sheet = sheet;
  state.lastWritten = state.isNew ? "" : JSON.stringify(sheet);
  populate(sheet);
  if (state.isNew) scheduleSave();

  OBR.scene.items.onChange((items) => {
    reloadFromScene(items).catch(() => {});
  });
});

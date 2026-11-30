/**
 * Arcane Arena — statblock editor (popover opened from the token context menu)
 * The single place where a token's sheet is edited: stats, attacks, data.
 * Autosaves; players without edit permission are proxied through the GM.
 */
import OBR from "./vendor/obr-sdk.mjs";
import { ABILITIES, CONDITIONS, DAMAGE_TYPE_COLORS, INITIATIVE_KEY, STATBLOCK_POPOVER_ID } from "./shared/constants.mjs";
import {
  abilityMod,
  applyDamage,
  applyHealing,
  defaultSheet,
  healthWord,
  normalizeAttack,
  normalizeSheet,
  sheetFromItem,
} from "./shared/model.mjs";
import { formatMod } from "./shared/dice.mjs";
import { PRESET_ATTACKS, PRESET_NPCS } from "./shared/presets.mjs";
import { LLM_PROMPT } from "./shared/prompt.mjs";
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
  if (text) statusTimer = setTimeout(() => (el.textContent = ""), 3500);
}

function setIoStatus(text, ok = true) {
  const el = $("io-status");
  el.textContent = text;
  el.className = `io-status ${ok ? "ok" : "err"}`;
  if (text) setTimeout(() => el.textContent === text && (el.textContent = ""), 6000);
}

function resultText(result) {
  if (result === "applied") return ["Saved", "ok"];
  if (result === "fallback") return ["Sent to GM", "warn"];
  return ["No permission", "err"];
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
  // Library + templates
  const preset = $("sb-preset");
  PRESET_ATTACKS.forEach((p, i) => {
    const opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = `${p.name} — ${p.damage}${p.damageType ? ` ${p.damageType}` : ""}`;
    preset.appendChild(opt);
  });
  const tpl = $("sb-template");
  PRESET_NPCS.forEach((n, i) => {
    const opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = `${n.name} — HP ${n.maxHp} · AC ${n.ac}`;
    tpl.appendChild(opt);
  });
  $("llm-prompt").textContent = LLM_PROMPT;

  // Tabs
  document.querySelectorAll(".sb-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".sb-tab").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".sbtab").forEach((t) => t.classList.remove("active"));
      btn.classList.add("active");
      $(`sbtab-${btn.dataset.sbtab}`).classList.add("active");
    });
  });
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
  temp.textContent = sheet.tempHp ? `+${sheet.tempHp}` : "";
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
  const inOrder = entry && Number.isFinite(entry.initiative);
  if (document.activeElement !== input) input.value = inOrder ? entry.initiative : "";
  $("sb-leave-init").classList.toggle("hidden", !inOrder);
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
  const sheet = normalizeSheet(raw);
  sheet.playersSeeHpBar = raw.playersSeeHpBar;
  return sheet;
}

/* -------------------------------------------------------------------- save */
async function save(sheet = null) {
  if (!state.item) return;
  const next = sheet || readForm();
  state.sheet = next;
  state.lastWritten = JSON.stringify(next);
  renderHp(next);
  renderMods();
  const result = await writeSheet(state.item.id, next);
  const [text, kind] = resultText(result);
  setStatus(text, kind);
  if (result !== "none") state.isNew = false;
  return result;
}

function scheduleSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => save().catch(() => setStatus("Save failed", "err")), 450);
}

/** Replace the whole sheet (import / template) and refresh the form */
async function replaceSheet(sheet, label) {
  state.sheet = sheet;
  populate(sheet);
  const result = await save(sheet);
  const [text, kind] = resultText(result);
  setIoStatus(`${label} — ${text}`, kind !== "err");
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
  $("sb-leave-init").classList.remove("hidden");
  const [text, kind] = resultText(result);
  setStatus(`Init ${roll.total} (d20 ${roll.d20} ${formatMod(roll.bonus)}) — ${text}`, kind);
}

async function initiativeInput() {
  const v = $("sb-initiative").value.trim();
  if (v === "") {
    await removeFromInitiative([state.item.id]);
    $("sb-leave-init").classList.add("hidden");
    setStatus("Left the turn order", "ok");
    return;
  }
  const result = await setInitiative(state.item, parseInt(v, 10));
  $("sb-leave-init").classList.remove("hidden");
  const [text, kind] = resultText(result);
  setStatus(`Initiative set — ${text}`, kind);
}

/* --------------------------------------------------------- import/export */
function exportObject(sheet) {
  return {
    name: sheet.name,
    sheetType: sheet.sheetType,
    maxHp: sheet.maxHp,
    hp: sheet.hp,
    tempHp: sheet.tempHp,
    ac: sheet.ac,
    speed: sheet.speed,
    initiativeBonus: sheet.initiativeBonus,
    abilities: sheet.abilities,
    saves: sheet.saves,
    conditions: sheet.conditions || [],
    showHpBar: sheet.showHpBar,
    playersSeeHpBar: sheet.playersSeeHpBar,
    attacks: sheet.attacks.map((a) => ({
      name: a.name,
      kind: a.kind,
      ...(a.toHit !== null && a.kind === "attack" ? { toHit: a.toHit } : {}),
      ...(a.save ? { save: a.save } : {}),
      damage: a.damage.map((d) => ({ dice: d.dice, bonus: d.bonus, type: d.type })),
      range: a.range,
      notes: a.notes,
    })),
  };
}

function exportJson() {
  const sheet = readForm();
  $("io-text").value = JSON.stringify(exportObject(sheet), null, 2);
  setIoStatus(`Exported "${sheet.name}" — copy or download it.`, true);
}

async function importJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    setIoStatus(`Invalid JSON: ${err.message}`, false);
    return;
  }
  let sheet;
  try {
    sheet = normalizeSheet(data);
  } catch (err) {
    setIoStatus(`Not a valid character: ${err.message}`, false);
    return;
  }
  await replaceSheet(sheet, `Imported "${sheet.name}" (${sheet.attacks.length} attacks)`);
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
  renderInitiative();
  const sheet = sheetFromItem(item);
  if (!sheet) return;
  const json = JSON.stringify(sheet);
  if (json === state.lastWritten) return;
  if (anyInputFocused()) {
    state.externalPending = true;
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
  const NO_AUTOSAVE = new Set(["sb-initiative", "sb-amount", "io-text", "io-file"]);
  const onEdit = (e) => {
    if (NO_AUTOSAVE.has(e.target.id)) return;
    if (!e.target.closest(".sb-attack")) renderMods();
    scheduleSave();
  };
  document.body.addEventListener("input", onEdit);
  document.body.addEventListener("change", onEdit);
  document.body.addEventListener("focusout", () => {
    if (state.externalPending && !anyInputFocused()) {
      state.externalPending = false;
      reloadFromScene().catch(() => {});
    }
  });

  // HP strip
  $("sb-dmg").addEventListener("click", () => hpDelta("damage").catch(() => {}));
  $("sb-heal").addEventListener("click", () => hpDelta("heal").catch(() => {}));
  $("sb-amount").addEventListener("keydown", (e) => {
    if (e.key === "Enter") hpDelta(e.shiftKey ? "heal" : "damage").catch(() => {});
  });
  document.querySelectorAll(".sb-hp-quick button").forEach((b) => {
    b.addEventListener("click", () => {
      $("sb-amount").value = b.dataset.amt;
      $("sb-amount").focus();
    });
  });

  // Initiative
  $("sb-roll-init").addEventListener("click", () => rollInit().catch(() => {}));
  $("sb-initiative").addEventListener("change", () => initiativeInput().catch(() => {}));
  $("sb-leave-init").addEventListener("click", async () => {
    await removeFromInitiative([state.item.id]);
    $("sb-initiative").value = "";
    $("sb-leave-init").classList.add("hidden");
    setStatus("Left the turn order", "ok");
  });

  // Attacks
  $("sb-add-attack").addEventListener("click", () => {
    const row = attackRow(null);
    $("sb-attacks").appendChild(row);
    row.querySelector(".a-name").focus();
  });
  $("sb-preset-add").addEventListener("click", () => {
    const preset = PRESET_ATTACKS[parseInt($("sb-preset").value, 10)];
    if (!preset) return;
    const attack = normalizeAttack(preset, $("sb-attacks").children.length);
    $("sb-attacks").appendChild(attackRow(attack));
    scheduleSave();
  });

  // Data
  $("sb-template-apply").addEventListener("click", async () => {
    const npc = PRESET_NPCS[parseInt($("sb-template").value, 10)];
    if (!npc) return;
    const sheet = normalizeSheet({ ...npc, sheetType: "npc" });
    await replaceSheet(sheet, `Applied template "${sheet.name}"`);
  });
  $("io-import").addEventListener("click", () => importJson($("io-text").value));
  $("io-export").addEventListener("click", exportJson);
  $("io-copy").addEventListener("click", async () => {
    if (!$("io-text").value) exportJson();
    try {
      await navigator.clipboard.writeText($("io-text").value);
      setIoStatus("Copied to clipboard.", true);
    } catch {
      setIoStatus("Clipboard blocked — select the text manually.", false);
    }
  });
  $("io-download").addEventListener("click", () => {
    if (!$("io-text").value) exportJson();
    const blob = new Blob([$("io-text").value], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(state.sheet?.name || "character").replace(/\s+/g, "_")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });
  $("io-file").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      $("io-text").value = String(reader.result);
      importJson(String(reader.result));
    };
    reader.readAsText(file);
  });
  $("copy-prompt").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(LLM_PROMPT);
      setIoStatus("AI prompt copied — paste it into any chatbot.", true);
    } catch {
      setIoStatus("Clipboard blocked — copy the text below manually.", false);
    }
  });

  // Lifecycle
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
    setStatus("Token not found", "err");
    return;
  }
  state.item = item;
  let sheet = sheetFromItem(item);
  if (!sheet) {
    sheet = defaultSheet(item.name || item.text?.plainText || "New Character");
    sheet.sheetType = state.role === "GM" ? "npc" : "pc";
    sheet.playersSeeHpBar = sheet.sheetType === "pc";
    state.isNew = true;
    setStatus("New statblock", "warn");
  }
  state.sheet = sheet;
  state.lastWritten = state.isNew ? "" : JSON.stringify(sheet);
  populate(sheet);
  if (state.isNew) scheduleSave();

  OBR.scene.items.onChange((items) => {
    reloadFromScene(items).catch(() => {});
  });
});

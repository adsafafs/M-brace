/**
 * Arcane Arena — statblock editor (context-menu popover)
 *
 * IMMEDIATE MODE. There is no model object in this file.
 *   - The token's metadata in the scene is the only state.
 *   - Every tick (and on every scene change) the whole form is rendered
 *     from that truth. The one exception is the single input that currently
 *     has keyboard focus — the user's keystrokes win there until they leave.
 *   - Every edit is an OP (`set hp 7`, `damage 3`, `attack-set <id> dice 2d6`)
 *     applied to the LIVE item through store.mutateSheet. Nothing here ever
 *     reads the form and writes a sheet back.
 * If a tick is missed, the next one draws the truth. There is nothing to
 * get out of sync because there is nothing else.
 */
import OBR from "./vendor/obr-sdk.mjs";
import { ABILITIES, CONDITIONS, DAMAGE_TYPE_COLORS, INITIATIVE_KEY, STATBLOCK_POPOVER_ID } from "./shared/constants.mjs";
import { abilityMod, defaultSheet, healthWord, normalizeSheet, sheetFromItem } from "./shared/model.mjs";
import { formatMod } from "./shared/dice.mjs";
import { PRESET_ATTACKS, PRESET_NPCS } from "./shared/presets.mjs";
import { LLM_PROMPT } from "./shared/prompt.mjs";
import { getItem, mutateSheet, removeSheet } from "./store.mjs";
import { removeFromInitiative, rollInitiative, setInitiative } from "./initiative.mjs";

const $ = (id) => document.getElementById(id);
const tokenId = new URLSearchParams(location.search).get("token");
const TICK_MS = 500;
const TYPE_DEBOUNCE_MS = 250;

let role = "PLAYER";

/* ---------------------------------------------------------------- status */
let statusTimer = null;
function setStatus(text, kind = "ok") {
  const el = $("sb-status");
  el.textContent = text;
  el.className = `sb-status ${kind}`;
  clearTimeout(statusTimer);
  if (text) statusTimer = setTimeout(() => (el.textContent = ""), 2500);
}
function setIoStatus(text, ok = true) {
  const el = $("io-status");
  el.textContent = text;
  el.className = `io-status ${ok ? "ok" : "err"}`;
  if (text) setTimeout(() => el.textContent === text && (el.textContent = ""), 6000);
}
function statusOf(result) {
  const s = typeof result === "string" ? result : result?.status;
  if (s === "applied") return ["Saved", "ok"];
  if (s === "fallback") return ["Sent to GM", "warn"];
  return ["No permission", "err"];
}

/* ------------------------------------------------------------------ write */
/** Apply ops to the live sheet; the next tick shows the result. */
async function write(ops, label = null) {
  const result = await mutateSheet(tokenId, ops);
  const [text, kind] = statusOf(result);
  setStatus(label ? `${label} — ${text}` : text, kind);
  tick(); // don't wait for the interval
  return result;
}

/* Typing: coalesce keystrokes per field, flush on change/blur/close */
const pendingWrites = new Map(); // key -> { timer, ops }
function queueWrite(key, ops) {
  const prev = pendingWrites.get(key);
  if (prev) clearTimeout(prev.timer);
  const timer = setTimeout(() => flushWrite(key), TYPE_DEBOUNCE_MS);
  pendingWrites.set(key, { timer, ops });
}
function flushWrite(key) {
  const p = pendingWrites.get(key);
  if (!p) return;
  clearTimeout(p.timer);
  pendingWrites.delete(key);
  write(p.ops).catch(() => {});
}
function flushAll() {
  for (const key of [...pendingWrites.keys()]) flushWrite(key);
}

/* ---------------------------------------------------------- field table */
const int = (v) => (v === "" || v === null || v === undefined ? NaN : parseInt(v, 10));
const FIELDS = {
  "sb-name": { path: "name", parse: (v) => String(v) },
  "sb-type": { path: "sheetType", parse: (v) => String(v) },
  "sb-hp": { path: "hp", parse: int },
  "sb-maxhp": { path: "maxHp", parse: int },
  "sb-temphp": { path: "tempHp", parse: (v) => (v === "" ? 0 : int(v)) },
  "sb-ac": { path: "ac", parse: int },
  "sb-speed": { path: "speed", parse: int },
  "sb-init": { path: "initiativeBonus", parse: (v) => (v === "" ? 0 : int(v)) },
  "sb-showbar": { path: "showHpBar", checkbox: true },
  "sb-playersbar": { path: "playersSeeHpBar", checkbox: true },
};
for (const a of ABILITIES) {
  FIELDS[`sb-${a}`] = { path: `abilities.${a}`, parse: int };
  FIELDS[`sb-save-${a}`] = { path: `saves.${a}`, parse: (v) => (v === "" ? null : int(v)), nullable: true };
}
const ATTACK_FIELDS = {
  "a-name": { field: "name", parse: (v) => String(v) },
  "a-kind": { field: "kind", parse: (v) => String(v) },
  "a-tohit": { field: "toHit", parse: (v) => (v === "" ? null : int(v)), nullable: true },
  "a-dice": { field: "dice", parse: (v) => String(v).trim() },
  "a-bonus": { field: "bonus", parse: (v) => (v === "" ? 0 : int(v)) },
  "a-type": { field: "type", parse: (v) => String(v) },
  "a-range": { field: "range", parse: (v) => String(v) },
  "a-save-ability": { field: "save.ability", parse: (v) => String(v) },
  "a-save-dc": { field: "save.dc", parse: int },
  "a-save-half": { field: "save.halfOnSuccess", parse: (v) => v === "yes" },
};

function valueOf(sheet, path) {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), sheet);
}
function attackValue(attack, field) {
  const d = attack.damage?.[0] || {};
  switch (field) {
    case "dice":
      return d.dice || "";
    case "bonus":
      return d.bonus || 0;
    case "type":
      return attack.kind === "heal" ? "healing" : d.type || "slashing";
    case "toHit":
      return attack.toHit === null || attack.toHit === undefined ? "" : attack.toHit;
    case "save.ability":
      return attack.save?.ability || "dex";
    case "save.dc":
      return attack.save?.dc ?? 13;
    case "save.halfOnSuccess":
      return attack.save?.halfOnSuccess === false ? "no" : "yes";
    default:
      return attack[field] ?? "";
  }
}

/* --------------------------------------------------------------- render */
/** Set an input's value from truth unless the user is typing in it. */
function show(el, value) {
  if (!el || document.activeElement === el) return;
  const v = value === null || value === undefined ? "" : String(value);
  if (el.type === "checkbox") {
    if (el.checked !== Boolean(value)) el.checked = Boolean(value);
  } else if (el.value !== v) {
    el.value = v;
  }
}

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

function renderAttacks(sheet) {
  const list = $("sb-attacks");
  const rows = new Map([...list.querySelectorAll(".sb-attack")].map((r) => [r.dataset.id, r]));
  let prev = null;
  for (const attack of sheet.attacks) {
    let row = rows.get(attack.id);
    if (!row) {
      row = attackRow(attack.id);
    }
    rows.delete(attack.id);
    // keep DOM order == sheet order without touching rows that are already in place
    const expectedPrev = prev;
    if (row.previousElementSibling !== expectedPrev || row.parentElement !== list) {
      if (expectedPrev) expectedPrev.after(row);
      else list.prepend(row);
    }
    prev = row;
    for (const [cls, spec] of Object.entries(ATTACK_FIELDS)) show(row.querySelector(`.${cls}`), attackValue(attack, spec.field));
    const kind = attack.kind;
    row.querySelector(".a-tohit").classList.toggle("hidden", kind !== "attack");
    row.querySelector(".a-save-line").classList.toggle("hidden", kind !== "save");
  }
  for (const stale of rows.values()) stale.remove();
}

function renderInitiative(item) {
  const entry = item?.metadata?.[INITIATIVE_KEY];
  const inOrder = Boolean(entry) && Number.isFinite(entry.initiative);
  show($("sb-initiative"), inOrder ? entry.initiative : "");
  $("sb-leave-init").classList.toggle("hidden", !inOrder);
}

function render(item) {
  const sheet = sheetFromItem(item);
  if (!sheet) return;
  for (const [id, spec] of Object.entries(FIELDS)) show($(id), valueOf(sheet, spec.path));
  for (const a of ABILITIES) $(`sb-mod-${a}`).textContent = formatMod(abilityMod(sheet.abilities[a]));
  for (const chip of $("sb-conditions").querySelectorAll(".chip-toggle")) {
    chip.classList.toggle("on", sheet.conditions.includes(chip.dataset.condition));
  }
  renderHp(sheet);
  renderAttacks(sheet);
  renderInitiative(item);
  const title = `${sheet.name} — Statblock`;
  if (document.title !== title) document.title = title;
}

/* ------------------------------------------------------------------ tick */
let ticking = false;
async function tick() {
  if (ticking || !tokenId) return;
  ticking = true;
  try {
    const item = await getItem(tokenId);
    if (!item) {
      setStatus("Token was removed", "err");
      setTimeout(() => OBR.popover.close(STATBLOCK_POPOVER_ID).catch(() => {}), 1200);
      return;
    }
    render(item);
  } catch {
    /* next tick */
  } finally {
    ticking = false;
  }
}

/* ------------------------------------------------------------ static DOM */
const DAMAGE_TYPES = Object.keys(DAMAGE_TYPE_COLORS);

function attackRow(id) {
  const row = document.createElement("div");
  row.className = "sb-attack";
  row.dataset.id = id;
  row.innerHTML = `
    <div class="sb-attack-line">
      <input class="a-name" type="text" placeholder="Attack name" maxlength="40" />
      <select class="a-kind"><option value="attack">Attack</option><option value="save">Save</option><option value="heal">Heal</option></select>
      <input class="a-tohit" type="number" placeholder="+hit" title="To hit (empty = auto-hit)" />
      <button type="button" class="btn-small btn-danger a-del" title="Delete">✕</button>
    </div>
    <div class="sb-attack-line">
      <input class="a-dice" type="text" placeholder="2d6" title="Damage dice" />
      <input class="a-bonus" type="number" placeholder="+0" title="Flat bonus" />
      <select class="a-type">${DAMAGE_TYPES.map((t) => `<option value="${t}">${t}</option>`).join("")}</select>
      <input class="a-range" type="text" placeholder="5 ft" title="Range" />
    </div>
    <div class="sb-attack-line a-save-line hidden">
      <select class="a-save-ability">${ABILITIES.map((a) => `<option value="${a}">${a.toUpperCase()} save</option>`).join("")}</select>
      <input class="a-save-dc" type="number" placeholder="DC" title="Save DC" />
      <select class="a-save-half"><option value="yes">Half on save</option><option value="no">No dmg on save</option></select>
    </div>`;
  row.querySelector(".a-del").addEventListener("click", () => write([{ op: "attack-del", id }]).catch(() => {}));
  return row;
}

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
    si.placeholder = "auto";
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
      const on = !chip.classList.contains("on");
      chip.classList.toggle("on", on); // optimistic; the tick corrects it if the write failed
      write([{ op: "condition", name: c, on }]).catch(() => {});
    });
    chips.appendChild(chip);
  }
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

  document.querySelectorAll(".sb-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".sb-tab").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".sbtab").forEach((t) => t.classList.remove("active"));
      btn.classList.add("active");
      $(`sbtab-${btn.dataset.sbtab}`).classList.add("active");
    });
  });
}

/* ------------------------------------------------------------- editing */
/** Turn a DOM edit into an op (or null if the value isn't writable yet, e.g. "-" while typing) */
function opFor(target) {
  const spec = FIELDS[target.id];
  if (spec) {
    if (spec.checkbox) return { key: target.id, op: { op: "set", path: spec.path, value: target.checked } };
    const value = spec.parse(target.value);
    if (typeof value === "number" && !Number.isFinite(value)) return null;
    if (value === null && !spec.nullable) return null;
    return { key: target.id, op: { op: "set", path: spec.path, value } };
  }
  const row = target.closest(".sb-attack");
  if (row) {
    const cls = [...target.classList].find((c) => ATTACK_FIELDS[c]);
    const aspec = cls && ATTACK_FIELDS[cls];
    if (!aspec) return null;
    const value = aspec.parse(target.value);
    if (typeof value === "number" && !Number.isFinite(value)) return null;
    if (value === null && !aspec.nullable) return null;
    return { key: `${row.dataset.id}/${aspec.field}`, op: { op: "attack-set", id: row.dataset.id, field: aspec.field, value } };
  }
  return null;
}

function wire() {
  // Typing → debounced op; committing (change/blur) → flush now
  document.body.addEventListener("input", (e) => {
    const r = opFor(e.target);
    if (!r) return;
    if (e.target.tagName === "SELECT" || e.target.type === "checkbox") return; // handled by change
    queueWrite(r.key, [r.op]);
  });
  document.body.addEventListener("change", (e) => {
    const r = opFor(e.target);
    if (!r) return;
    queueWrite(r.key, [r.op]);
    flushWrite(r.key);
  });
  document.body.addEventListener("focusout", (e) => {
    const r = opFor(e.target);
    if (r) flushWrite(r.key);
  });

  // HP strip
  const amount = () => Math.max(0, parseInt($("sb-amount").value, 10) || 0);
  const hpDelta = (kind) => {
    const n = amount();
    if (!n) return;
    write([{ op: kind, n }]).catch(() => {});
  };
  $("sb-dmg").addEventListener("click", () => hpDelta("damage"));
  $("sb-heal").addEventListener("click", () => hpDelta("heal"));
  $("sb-amount").addEventListener("keydown", (e) => {
    if (e.key === "Enter") hpDelta(e.shiftKey ? "heal" : "damage");
  });
  document.querySelectorAll(".sb-hp-quick button").forEach((b) => {
    b.addEventListener("click", () => {
      $("sb-amount").value = b.dataset.amt;
      $("sb-amount").focus();
    });
  });

  // Initiative (lives in its own metadata key; same truth, same tick)
  $("sb-roll-init").addEventListener("click", async () => {
    const item = await getItem(tokenId);
    const sheet = sheetFromItem(item);
    if (!sheet) return;
    const roll = rollInitiative(sheet);
    const result = await setInitiative(item, roll.total);
    const [text, kind] = statusOf(result);
    setStatus(`Init ${roll.total} (d20 ${roll.d20} ${formatMod(roll.bonus)}) — ${text}`, kind);
    tick();
  });
  $("sb-initiative").addEventListener("change", async () => {
    const v = $("sb-initiative").value.trim();
    const item = await getItem(tokenId);
    if (!item) return;
    const result = v === "" ? await removeFromInitiative([tokenId]) : await setInitiative(item, parseInt(v, 10));
    const [text, kind] = statusOf(result);
    setStatus(v === "" ? "Left the turn order" : `Initiative set — ${text}`, kind);
    tick();
  });
  $("sb-leave-init").addEventListener("click", async () => {
    await removeFromInitiative([tokenId]);
    setStatus("Left the turn order", "ok");
    tick();
  });

  // Attacks
  $("sb-add-attack").addEventListener("click", async () => {
    await write([{ op: "attack-add", attack: { name: "New attack", kind: "attack", toHit: 0, damage: "1d6" } }]);
    const rows = $("sb-attacks").querySelectorAll(".sb-attack");
    rows[rows.length - 1]?.querySelector(".a-name")?.select();
  });
  $("sb-preset-add").addEventListener("click", () => {
    const preset = PRESET_ATTACKS[parseInt($("sb-preset").value, 10)];
    if (preset) write([{ op: "attack-add", attack: preset }], `Added ${preset.name}`).catch(() => {});
  });

  // Data
  $("sb-template-apply").addEventListener("click", async () => {
    const npc = PRESET_NPCS[parseInt($("sb-template").value, 10)];
    if (!npc) return;
    const r = await write([{ op: "replace", sheet: { ...npc, sheetType: "npc" } }]);
    setIoStatus(`Applied template "${npc.name}" — ${statusOf(r)[0]}`, r.status !== "none");
  });
  const importJson = async (text) => {
    let sheet;
    try {
      sheet = normalizeSheet(JSON.parse(text));
    } catch (err) {
      setIoStatus(`Not a valid character: ${err.message}`, false);
      return;
    }
    const r = await write([{ op: "replace", sheet }]);
    setIoStatus(`Imported "${sheet.name}" (${sheet.attacks.length} attacks) — ${statusOf(r)[0]}`, r.status !== "none");
  };
  const exportJson = async () => {
    const sheet = sheetFromItem(await getItem(tokenId));
    if (!sheet) return "";
    const out = {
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
    const text = JSON.stringify(out, null, 2);
    $("io-text").value = text;
    setIoStatus(`Exported "${sheet.name}" — copy or download it.`, true);
    return text;
  };
  $("io-import").addEventListener("click", () => importJson($("io-text").value));
  $("io-export").addEventListener("click", exportJson);
  $("io-copy").addEventListener("click", async () => {
    const text = $("io-text").value || (await exportJson());
    try {
      await navigator.clipboard.writeText(text);
      setIoStatus("Copied to clipboard.", true);
    } catch {
      setIoStatus("Clipboard blocked — select the text manually.", false);
    }
  });
  $("io-download").addEventListener("click", async () => {
    const text = $("io-text").value || (await exportJson());
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${($("sb-name").value || "character").replace(/\s+/g, "_")}.json`;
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
    await removeSheet(tokenId);
    await removeFromInitiative([tokenId]).catch(() => {});
    OBR.popover.close(STATBLOCK_POPOVER_ID).catch(() => {});
  });
  const close = () => {
    flushAll();
    OBR.popover.close(STATBLOCK_POPOVER_ID).catch(() => {});
  };
  $("sb-close").addEventListener("click", close);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });
  window.addEventListener("pagehide", flushAll);
}

/* ------------------------------------------------------------------ init */
async function applyTheme() {
  try {
    const theme = await OBR.theme.getTheme();
    document.body.classList.toggle("light", theme.mode === "LIGHT");
  } catch {
    /* dark */
  }
}

OBR.onReady(async () => {
  buildStaticForm();
  await applyTheme();
  OBR.theme.onChange(() => applyTheme());
  try {
    role = await OBR.player.getRole();
  } catch {
    role = "PLAYER";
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
  // A token without a sheet gets one immediately; from here on everything is an op on truth.
  if (!sheetFromItem(item)) {
    const fresh = defaultSheet(item.name || item.text?.plainText || "New Character");
    fresh.sheetType = role === "GM" ? "npc" : "pc";
    fresh.playersSeeHpBar = fresh.sheetType === "pc";
    const r = await mutateSheet(tokenId, [], { create: fresh });
    setStatus(`New statblock — ${statusOf(r)[0]}`, r.status === "applied" ? "warn" : statusOf(r)[1]);
  }

  await tick();
  setInterval(tick, TICK_MS);
  OBR.scene.items.onChange(() => tick());
});

/**
 * Arcane Arena — combat panel (action popover UI)
 * Player-facing UI: your attacks + targeting, the turn order, and setup.
 * Editing a token's statblock lives on the token (right-click → Edit Statblock).
 */
import OBR, { isImage } from "./vendor/obr-sdk.mjs";
import {
  SHEET_KEY,
  SETTINGS_KEY,
  CHANNEL,
  ABILITIES,
  DAMAGE_TYPE_COLORS,
  DEFAULT_SETTINGS,
  PREFS_KEY,
  DEFAULT_PREFS,
  INITIATIVE_KEY,
} from "./shared/constants.mjs";
import { rollD20, rollDamage, formatMod, parseDice, formatDice } from "./shared/dice.mjs";
import { normalizeSheet, sheetFromItem, applyDamage, applyHealing, saveBonus, healthWord } from "./shared/model.mjs";
import {
  readTurn,
  buildOrder,
  addToInitiative,
  rerollInitiative,
  setInitiative,
  removeFromInitiative,
  turnOp,
  canControlTurn,
} from "./initiative.mjs";
import { openStatblock } from "./menus.mjs";
import { focusToken } from "./turns.mjs";

/* ------------------------------------------------------------------ state */
const state = {
  role: "PLAYER",
  ready: false,
  settings: { ...DEFAULT_SETTINGS },
  prefs: { ...DEFAULT_PREFS },
  playerId: null,
  turn: readTurn(null),
  order: [],
  activeTokenId: null,
  activeSheet: null,
  rollMode: "normal",
  pendingAttack: null,
  pendingTarget: null, // for the AC prompt
  log: [],
};

const $ = (id) => document.getElementById(id);
const el = {
  badge: $("conn-badge"),
  charEmpty: $("char-empty"),
  charMain: $("char-main"),
  charName: $("char-name"),
  charSub: $("char-sub"),
  chipAc: $("chip-ac"),
  chipHp: $("chip-hp"),
  chipInit: $("chip-init"),
  hpFill: $("hpbar-fill"),
  attacks: $("attacks-list"),
  log: $("log"),
  targeting: $("targeting"),
  targetingText: $("targeting-text"),
  acPrompt: $("ac-prompt"),
  acInput: $("ac-input"),
  acLabel: $("ac-prompt-label"),
  installLink: $("install-link"),
  turnRound: $("turn-round"),
  turnWho: $("turn-who"),
  turnList: $("turn-list"),
};

/* ---------------------------------------------------------- combat log
 * The log is the technical record: every die, every modifier, every HP
 * delta. The exciting part (hits, crits, downs) is shown as notifications
 * to the whole table by background.mjs, so nothing here needs to shout.
 */
function stamp() {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function addLog(text, kind = "info") {
  logLine(kind, [text]);
}

/** cells: array of strings, rendered as separated columns on one line */
function logLine(kind, cells) {
  const round = state.turn?.active ? `R${state.turn.round}` : "--";
  state.log.unshift({ kind, time: stamp(), round, cells: cells.filter(Boolean) });
  if (state.log.length > 120) state.log.pop();
  renderLog();
}

function renderLog() {
  el.log.innerHTML = "";
  for (const entry of state.log) {
    const div = document.createElement("div");
    div.className = `log-entry ${entry.kind}`;
    const meta = document.createElement("span");
    meta.className = "log-meta";
    meta.textContent = `${entry.time} ${entry.round}`;
    div.appendChild(meta);
    entry.cells.forEach((cell, i) => {
      if (i > 0) {
        const sep = document.createElement("span");
        sep.className = "log-sep";
        sep.textContent = "│";
        div.appendChild(sep);
      }
      const c = document.createElement("span");
      c.className = "log-cell" + (i === 0 ? " log-who" : "");
      c.textContent = cell;
      div.appendChild(c);
    });
    el.log.appendChild(div);
  }
}

/** Format one damage/heal component: "1d6+2 [3+2] = 5 slashing" */
function dmgCell(d, roll) {
  const expr = `${d.dice}${d.bonus ? (d.bonus > 0 ? "+" : "") + d.bonus : ""}`;
  return `${expr} ${roll.detail} = ${roll.total}${d.type ? " " + d.type : ""}`;
}

/** "Boar HP 10→5/10 (temp 3→0)" or the reason it was not applied */
function hpCell(name, result) {
  if (!result) return "HP not applied";
  if (result.status === "fallback") return `${name}: GM applies`;
  if (result.status !== "applied" || !result.before || !result.after) return "HP not applied";
  const { before, after } = result;
  const temp = before.tempHp !== after.tempHp ? ` (temp ${before.tempHp}→${after.tempHp})` : "";
  return `${name} HP ${before.hp}→${after.hp}/${after.maxHp}${temp}`;
}

/** Broadcast a combat event to every client (including this one) */
function emitCombat(event) {
  return OBR.broadcast.sendMessage(CHANNEL, { type: "combat-event", event }, { destination: "ALL" }).catch(() => {});
}

function hpColorOf(pct) {
  if (pct <= 0) return "var(--red)";
  if (pct < 0.25) return "#f4511e";
  if (pct < 0.5) return "#ffb300";
  return "linear-gradient(90deg, #66bb6a, #43a047)";
}

/** Whether the current player may read the target's numbers */
function targetIsHidden(sheet) {
  return state.role !== "GM" && sheet && sheet.playersSeeHpBar === false;
}

/* ------------------------------------------------------------- char card */
function renderCharCard() {
  const sheet = state.activeSheet;
  if (!sheet) {
    el.charEmpty.classList.add("hidden");
    el.charMain.classList.add("hidden");
    el.charEmpty.classList.remove("hidden");
    return;
  }
  el.charEmpty.classList.add("hidden");
  el.charMain.classList.remove("hidden");
  el.charName.textContent = sheet.name;
  el.chipAc.textContent = `AC ${sheet.ac}`;
  const hpText = `HP ${sheet.hp}/${sheet.maxHp}${sheet.tempHp ? ` +${sheet.tempHp}` : ""}`;
  el.chipHp.textContent = hpText;
  el.chipInit.textContent = `INIT ${formatMod(sheet.initiativeBonus)}`;
  const pct = Math.max(0, Math.min(1, sheet.hp / sheet.maxHp));
  el.hpFill.style.width = `${pct * 100}%`;
  el.hpFill.style.background = hpColorOf(pct);
  const saveBits = ABILITIES.map((a) => `${a.toUpperCase()} ${sheet.abilities[a]}`).join("  ");
  const conds = sheet.conditions?.length ? `  ·  ${sheet.conditions.join(", ")}` : "";
  el.charSub.textContent = `${sheet.sheetType === "npc" ? "NPC" : "PC"}  ·  ${saveBits}${conds}`;
}

/* ------------------------------------------------------------- attacks UI */
function attackSubtitle(attack) {
  const bits = [];
  if (attack.kind === "attack" && attack.toHit !== null) bits.push(formatMod(attack.toHit));
  if (attack.save) bits.push(`${attack.save.ability.toUpperCase()} DC ${attack.save.dc}`);
  if (attack.kind === "heal") bits.push("heal");
  const dmg = attack.damage
    .map((d) => formatDice(parseDice(`${d.dice}${d.bonus ? (d.bonus > 0 ? "+" : "") + d.bonus : ""}`)))
    .join(" + ");
  if (dmg) bits.push(dmg);
  if (attack.range) bits.push(attack.range);
  return bits.join("  ·  ");
}

function renderAttacks() {
  el.attacks.innerHTML = "";
  const sheet = state.activeSheet;
  if (!sheet || !sheet.attacks.length) {
    const empty = document.createElement("div");
    empty.className = "char-empty";
    empty.textContent = sheet
      ? "No attacks yet — press Edit ✎ (or right-click the token) to add some."
      : "Select your token on the map to see its attacks.";
    el.attacks.appendChild(empty);
    return;
  }
  for (const attack of sheet.attacks) {
    const btn = document.createElement("button");
    btn.className = "attack-btn";
    const color =
      attack.kind === "heal" ? DAMAGE_TYPE_COLORS.healing : DAMAGE_TYPE_COLORS[attack.damage[0]?.type] || "var(--accent)";
    btn.style.borderLeftColor = color;
    const dot = document.createElement("span");
    dot.className = "attack-type-dot";
    dot.style.background = color;
    const info = document.createElement("span");
    info.className = "attack-info";
    const name = document.createElement("span");
    name.className = "attack-name";
    name.textContent = attack.name;
    const sub = document.createElement("span");
    sub.className = "attack-sub";
    sub.textContent = attackSubtitle(attack);
    info.append(name, sub);
    const stat = document.createElement("span");
    stat.className = "attack-stat";
    stat.textContent =
      attack.kind === "heal"
        ? "HEAL"
        : attack.save
          ? `DC ${attack.save.dc}`
          : attack.toHit !== null
            ? formatMod(attack.toHit)
            : "AUTO";
    btn.append(dot, info, stat);
    btn.addEventListener("click", () => beginTargeting(attack));
    el.attacks.appendChild(btn);
  }
}

/* -------------------------------------------------------------- turns UI */
function myToken(c) {
  return state.role === "GM" || (c.ownerId && c.ownerId === state.playerId);
}

function renderTurns() {
  const { turn, order } = state;
  const current = order.find((c) => c.id === turn.currentId);
  if (turn.active) {
    el.turnRound.textContent = `Round ${turn.round}`;
    el.turnWho.textContent = current ? `${current.name}'s turn` : "GM is taking a turn";
  } else {
    el.turnRound.textContent = "No combat running";
    el.turnWho.textContent = order.length ? `${order.length} in the order — press Start.` : "Add tokens, then press Start.";
  }
  const control = canControlTurn(state.role, state.playerId, turn, order);
  $("t-start").classList.toggle("hidden", turn.active);
  $("t-prev").classList.toggle("hidden", !turn.active);
  $("t-next").classList.toggle("hidden", !turn.active);
  $("t-end").classList.toggle("hidden", !turn.active);
  $("t-start").disabled = state.role !== "GM" || !order.length;
  $("t-next").disabled = !control;
  $("t-prev").disabled = state.role !== "GM";
  $("t-end").disabled = state.role !== "GM";
  $("t-clear").classList.toggle("hidden", state.role !== "GM");
  $("t-roll").textContent = state.role === "GM" ? "Roll all" : "Roll mine";

  el.turnList.innerHTML = "";
  if (!order.length) {
    const empty = document.createElement("div");
    empty.className = "char-empty";
    empty.textContent = "Nobody in the turn order yet. Select tokens and press “Add selected”, or right-click a token.";
    el.turnList.appendChild(empty);
    return;
  }
  order.forEach((c, index) => {
    const row = document.createElement("div");
    row.className = `turn-row${c.id === turn.currentId && turn.active ? " active" : ""}${c.sheet && c.sheet.hp <= 0 ? " down" : ""}`;
    const editable = myToken(c);

    const init = document.createElement("input");
    init.type = "number";
    init.className = "turn-init";
    init.value = c.initiative;
    init.title = editable ? "Initiative (edit to reorder)" : "Initiative";
    init.disabled = !editable;
    init.addEventListener("change", async () => {
      const v = parseInt(init.value, 10);
      if (!Number.isFinite(v)) return;
      await setInitiative(c.item, v);
    });

    const info = document.createElement("button");
    info.className = "turn-info";
    info.title = "Focus camera";
    const name = document.createElement("span");
    name.className = "turn-name";
    name.textContent = `${index + 1}. ${c.name}${c.hidden ? " (hidden)" : ""}`;
    const sub = document.createElement("span");
    sub.className = "turn-sub";
    sub.textContent = turnSubtitle(c);
    info.append(name, sub);
    info.addEventListener("click", async () => {
      try {
        await OBR.player.select([c.id]);
      } catch {
        /* selection not permitted */
      }
      focusToken(c.id).catch(() => {});
    });

    const del = document.createElement("button");
    del.className = "btn-small btn-danger";
    del.textContent = "✕";
    del.title = "Remove from order";
    del.disabled = !editable;
    del.addEventListener("click", () => removeFromInitiative([c.id]).catch(() => {}));

    row.append(init, info, del);
    el.turnList.appendChild(row);
  });
}

function turnSubtitle(c) {
  const bits = [];
  const sheet = c.sheet;
  if (!sheet) return "no statblock";
  const seeNumbers = state.role === "GM" || sheet.playersSeeHpBar !== false;
  if (seeNumbers) {
    bits.push(`HP ${sheet.hp}/${sheet.maxHp}${sheet.tempHp ? ` +${sheet.tempHp}` : ""}`);
    bits.push(`AC ${sheet.ac}`);
  } else {
    bits.push(healthWord(sheet));
  }
  if (sheet.conditions?.length) bits.push(sheet.conditions.join(", "));
  return bits.join("  ·  ");
}

async function refreshOrder(items = null) {
  try {
    const all = items || (await OBR.scene.items.getItems((i) => Boolean(i.metadata?.[INITIATIVE_KEY])));
    state.order = buildOrder(all, state.role);
  } catch {
    state.order = [];
  }
  renderTurns();
}

async function selectedTokens() {
  const selection = await OBR.player.getSelection();
  if (!selection || !selection.length) return [];
  const items = await OBR.scene.items.getItems((i) => selection.includes(i.id));
  return items.filter((i) => isImage(i) && !i.attachedTo);
}

function wireTurns() {
  $("t-start").addEventListener("click", () => turnOp("start"));
  $("t-next").addEventListener("click", () => turnOp("next"));
  $("t-prev").addEventListener("click", () => turnOp("prev"));
  $("t-end").addEventListener("click", () => turnOp("end"));
  $("t-add").addEventListener("click", async () => {
    const tokens = (await selectedTokens()).filter((t) => !t.metadata?.[INITIATIVE_KEY]);
    if (!tokens.length) {
      addLog("Select one or more tokens on the map first (that aren't already in the order).", "info");
      return;
    }
    const rolls = await addToInitiative(tokens);
    for (const r of rolls) logLine("info", [`${r.name} › Initiative`, `d20[${r.d20}] ${formatMod(r.bonus)} = ${r.total}`]);
  });
  $("t-roll").addEventListener("click", async () => {
    const mine = state.order.filter((c) => myToken(c));
    if (!mine.length) {
      addLog("Nothing to roll — add your token to the order first.", "info");
      return;
    }
    const rolls = await rerollInitiative(mine.map((c) => c.item));
    for (const r of rolls) logLine("info", [`${r.name} › Initiative`, `d20[${r.d20}] ${formatMod(r.bonus)} = ${r.total}`]);
  });
  $("t-clear").addEventListener("click", async () => {
    if (!state.order.length) return;
    await turnOp("end");
    await removeFromInitiative(state.order.map((c) => c.id));
    addLog("Turn order cleared.", "info");
  });
}

/* ------------------------------------------------------------- targeting */
function beginTargeting(attack) {
  if (!state.activeSheet) {
    addLog("Select your character token first.", "info");
    return;
  }
  state.pendingAttack = { attack };
  state.pendingTarget = null;
  el.acPrompt.classList.add("hidden");
  el.targeting.classList.remove("hidden");
  el.targetingText.textContent =
    attack.kind === "heal"
      ? `Pick who to heal with ${attack.name}: click their token`
      : `Pick a target for ${attack.name}: click a token on the map`;
}

function cancelTargeting() {
  state.pendingAttack = null;
  state.pendingTarget = null;
  el.targeting.classList.add("hidden");
  el.acPrompt.classList.add("hidden");
}

/* ------------------------------------------------------------- resolution */
async function getAttackerInfo() {
  const items = await OBR.scene.items.getItems((i) => i.id === state.activeTokenId);
  const item = items[0];
  if (!item) return { name: state.activeSheet?.name || "Someone" };
  return { name: state.activeSheet?.name || item.name || "Someone" };
}

/**
 * Apply damage/healing to the target's sheet.
 * The numbers reported back (before/after/downed) come from the live draft
 * inside updateItems — never from the snapshot the panel picked the target
 * with, which can lag behind edits made in the statblock or quick-HP widget.
 * Returns { status: "applied" | "fallback" | "none", before, after, downed }.
 */
async function applyToTarget(targetId, { damage = 0, healing = 0 }) {
  let ok = false;
  let before = null;
  let after = null;
  let downed = false;
  try {
    await OBR.scene.items.updateItems(
      (i) => i.id === targetId,
      (drafts) => {
        for (const draft of drafts) {
          const raw = draft.metadata?.[SHEET_KEY];
          if (!raw || typeof raw !== "object") continue;
          const sheet = normalizeSheet(raw);
          before = { hp: sheet.hp, tempHp: sheet.tempHp, maxHp: sheet.maxHp };
          if (damage) downed = applyDamage(sheet, damage).downed;
          if (healing) applyHealing(sheet, healing);
          after = { hp: sheet.hp, tempHp: sheet.tempHp, maxHp: sheet.maxHp };
          draft.metadata[SHEET_KEY] = sheet;
          ok = true;
        }
      }
    );
  } catch {
    ok = false;
  }
  if (ok && after) {
    // Verify the write actually landed (players may lack update permission)
    try {
      const items = await OBR.scene.items.getItems((i) => i.id === targetId);
      const raw = items[0]?.metadata?.[SHEET_KEY];
      if (!raw || typeof raw !== "object") ok = false;
      else if (normalizeSheet(raw).hp !== after.hp) ok = false;
    } catch {
      /* keep ok */
    }
  }
  if (!ok && state.role !== "GM") {
    // Ask the GM's background page to apply it
    await OBR.broadcast.sendMessage(CHANNEL, { type: "gm-apply", targetId, damage, healing });
    return { status: "fallback", before, after: null, downed: false };
  }
  return { status: ok ? "applied" : "none", before, after, downed: ok && downed };
}

async function resolveAttack(attack, targetItem, acOverride = null) {
  const attacker = await getAttackerInfo();
  const targetSheet = sheetFromItem(targetItem);
  const targetName = targetSheet?.name || targetItem.name || "target";

  // --- healing ---
  if (attack.kind === "heal") {
    let amount = 0;
    const parts = [];
    for (const d of attack.damage) {
      const roll = rollDamage(`${d.dice}${d.bonus ? (d.bonus > 0 ? "+" : "") + d.bonus : ""}`, false);
      amount += roll.total;
      parts.push(dmgCell(d, roll));
    }
    let result = null;
    if (state.settings.autoApplyDamage && targetSheet) {
      result = await applyToTarget(targetItem.id, { healing: amount });
    }
    await emitCombat({ outcome: "heal", attackerName: attacker.name, attackName: attack.name, targetName, amount });
    logLine("heal", [
      `${attacker.name} › ${attack.name} → ${targetName}`,
      parts.join(" + ") || `${amount}`,
      `HEAL ${amount}`,
      hpCell(targetName, result),
    ]);
    return;
  }

  // --- saving throw spells ---
  if (attack.kind === "save" && attack.save) {
    const save = attack.save;
    const bonus = targetSheet ? saveBonus(targetSheet, save.ability) : 0;
    const roll = rollD20("normal");
    const saveTotal = roll.kept + bonus;
    const passed = saveTotal >= save.dc;
    let amount = 0;
    const parts = [];
    for (const d of attack.damage) {
      const dmgRoll = rollDamage(`${d.dice}${d.bonus ? (d.bonus > 0 ? "+" : "") + d.bonus : ""}`, false);
      amount += dmgRoll.total;
      parts.push(dmgCell(d, dmgRoll));
    }
    let finalAmount = amount;
    if (passed && save.halfOnSuccess) finalAmount = Math.floor(amount / 2);
    if (passed && !save.halfOnSuccess) finalAmount = 0;

    let result = null;
    if (state.settings.autoApplyDamage && targetSheet && finalAmount > 0) {
      result = await applyToTarget(targetItem.id, { damage: finalAmount });
    }
    const downed = Boolean(result?.downed);

    await emitCombat({
      outcome: passed ? "save-pass" : "save-fail",
      attackerName: attacker.name,
      attackName: attack.name,
      targetName,
      amount: finalAmount,
      downed,
    });
    const verdict = passed ? (save.halfOnSuccess ? "PASS (½ dmg)" : "PASS (no dmg)") : "FAIL";
    logLine(passed ? "miss" : "hit", [
      `${attacker.name} › ${attack.name} → ${targetName}`,
      `${save.ability.toUpperCase()} save d20[${roll.kept}] ${formatMod(bonus)} = ${saveTotal} vs DC ${save.dc}`,
      verdict,
      parts.length ? `${parts.join(" + ")}${finalAmount !== amount ? ` → ${finalAmount}` : ""}` : "",
      finalAmount > 0 ? hpCell(targetName, result) : "",
      downed ? "DOWN" : "",
    ]);
    return;
  }

  // --- attack roll (or auto-hit) ---
  const ac = acOverride ?? targetSheet?.ac ?? null;
  if (ac === null) {
    // Ask the player for the target's AC (remember the attack for the confirm step)
    state.pendingTarget = { item: targetItem, sheet: targetSheet, attack };
    el.acLabel.textContent = `AC of ${targetName}?`;
    el.acInput.value = "13";
    el.acPrompt.classList.remove("hidden");
    return;
  }

  const hidden = targetIsHidden(targetSheet);
  const autoHit = attack.toHit === null;
  let d20 = null;
  let attackTotal = 0;
  let crit = false;
  let fumble = false;
  let hit = false;

  if (autoHit) {
    hit = true;
  } else {
    d20 = rollD20(state.rollMode);
    attackTotal = d20.kept + (attack.toHit || 0);
    crit = d20.kept === 20;
    fumble = d20.kept === 1;
    hit = crit || (!fumble && attackTotal >= ac);
  }

  let amount = 0;
  const parts = [];
  if (hit) {
    for (const d of attack.damage) {
      const roll = rollDamage(`${d.dice}${d.bonus ? (d.bonus > 0 ? "+" : "") + d.bonus : ""}`, crit);
      amount += roll.total;
      parts.push(dmgCell(d, roll));
    }
  }

  let result = null;
  if (hit && amount > 0 && state.settings.autoApplyDamage && targetSheet) {
    result = await applyToTarget(targetItem.id, { damage: amount });
  }
  const downed = Boolean(result?.downed);

  const outcome = crit ? "crit" : fumble ? "fumble" : hit ? "hit" : "miss";

  await emitCombat({ outcome, attackerName: attacker.name, attackName: attack.name, targetName, amount, downed });

  // Technical log line (never leaks a hidden AC number to players)
  const acText = hidden && state.role !== "GM" ? "??" : ac;
  const mode = state.rollMode === "advantage" ? " adv" : state.rollMode === "disadvantage" ? " dis" : "";
  const rollCell = autoHit
    ? `auto-hit vs AC ${acText}`
    : `d20[${d20.rolls.join(",")}]${mode} ${formatMod(attack.toHit || 0)} = ${attackTotal} vs AC ${acText}`;
  const resultCell = crit ? "CRIT" : fumble ? "NAT 1" : hit ? "HIT" : "MISS";
  logLine(outcome, [
    `${attacker.name} › ${attack.name} → ${targetName}`,
    rollCell,
    resultCell,
    hit ? `${parts.join(" + ")}${parts.length > 1 ? ` = ${amount}` : ""}` : "",
    hit && amount > 0 ? hpCell(targetName, result) : "",
    downed ? "DOWN" : "",
  ]);
}

/* ---------------------------------------------------------- active token */
function setActiveToken(tokenId, sheet) {
  state.activeTokenId = tokenId;
  state.activeSheet = sheet;
  renderCharCard();
  renderAttacks();
}

async function selectedImageItem() {
  const selection = await OBR.player.getSelection();
  if (!selection || selection.length !== 1) return null;
  const items = await OBR.scene.items.getItems((i) => selection.includes(i.id));
  return items.find((i) => isImage(i) && !i.attachedTo) || null;
}

async function handleSelectionChange() {
  const item = await selectedImageItem();
  if (state.pendingAttack && item && item.id !== state.activeTokenId) {
    const attack = state.pendingAttack.attack;
    state.pendingAttack = null;
    el.targeting.classList.add("hidden");
    await resolveAttack(attack, item);
    return;
  }
  if (item && item.id !== state.activeTokenId) {
    const sheet = sheetFromItem(item);
    if (sheet) {
      setActiveToken(item.id, sheet);
      return;
    }
    // Selected a sheetless token: keep current active, hint at the context menu
    addLog(`"${item.name || "Token"}" has no statblock — right-click it → Add Statblock.`, "info");
  }
}

/* ------------------------------------------------------------------ theme */
async function applyTheme() {
  try {
    const theme = await OBR.theme.getTheme();
    document.body.classList.toggle("light", theme.mode === "LIGHT");
  } catch {
    /* keep dark */
  }
}

/* ---------------------------------------------------------------- settings */
async function loadSettings() {
  try {
    const meta = await OBR.scene.getMetadata();
    const stored = meta?.[SETTINGS_KEY];
    if (stored && typeof stored === "object") {
      state.settings = { ...DEFAULT_SETTINGS, ...stored };
    }
  } catch {
    /* defaults */
  }
  try {
    const meta = await OBR.player.getMetadata();
    const stored = meta?.[PREFS_KEY];
    if (stored && typeof stored === "object") {
      state.prefs = { ...DEFAULT_PREFS, ...stored };
    }
  } catch {
    /* defaults */
  }
  $("s-autoapply").checked = state.settings.autoApplyDamage;
  $("s-follow").checked = state.prefs.followTurns !== false;
  $("s-toasts").checked = state.prefs.turnToasts !== false;
  $("s-hits").checked = state.prefs.combatToasts !== false;
}

async function savePrefs() {
  state.prefs = {
    followTurns: $("s-follow").checked,
    turnToasts: $("s-toasts").checked,
    combatToasts: $("s-hits").checked,
  };
  try {
    await OBR.player.setMetadata({ [PREFS_KEY]: state.prefs });
  } catch {
    /* non-fatal */
  }
}

/* ------------------------------------------------------------------- init */
function wireUi() {
  // Tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      btn.classList.add("active");
      $(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  // Roll mode
  document.querySelectorAll("#roll-mode button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#roll-mode button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.rollMode = btn.dataset.mode;
    });
  });

  // Targeting
  $("cancel-targeting").addEventListener("click", cancelTargeting);
  $("ac-confirm").addEventListener("click", async () => {
    const ac = Math.max(1, Math.min(40, parseInt(el.acInput.value, 10) || 13));
    const pending = state.pendingTarget;
    el.acPrompt.classList.add("hidden");
    state.pendingTarget = null;
    state.pendingAttack = null;
    if (pending?.attack && pending.item) {
      await resolveAttack(pending.attack, pending.item, ac);
    }
  });

  // Statblock editing lives on the token; the card just links to it
  $("edit-statblock").addEventListener("click", () => {
    if (!state.activeTokenId) return;
    openStatblock(state.activeTokenId).catch(() => addLog("Could not open the statblock editor.", "info"));
  });

  // Settings
  $("s-follow").addEventListener("change", savePrefs);
  $("s-toasts").addEventListener("change", savePrefs);
  $("s-hits").addEventListener("change", savePrefs);
  $("s-autoapply").addEventListener("change", async () => {
    state.settings.autoApplyDamage = $("s-autoapply").checked;
    try {
      await OBR.scene.setMetadata({ [SETTINGS_KEY]: state.settings });
    } catch {
      addLog("Could not save table settings (GM only).", "info");
    }
  });
  $("s-resync").addEventListener("click", async () => {
    await OBR.broadcast.sendMessage(CHANNEL, { type: "resync-bars" });
    addLog("HP bars resynced.", "info");
  });

  // Install link
  el.installLink.value = `${location.origin}/manifest.json`;
}

OBR.onReady(async () => {
  state.role = await OBR.player.getRole();
  state.ready = true;
  el.badge.textContent = state.role === "GM" ? "GM" : "connected";
  el.badge.classList.add("ok");

  await applyTheme();
  OBR.theme.onChange(() => applyTheme());
  try {
    state.playerId = await OBR.player.getId();
  } catch {
    state.playerId = null;
  }
  await loadSettings();
  wireUi();
  wireTurns();
  try {
    state.turn = readTurn(await OBR.scene.getMetadata());
  } catch {
    state.turn = readTurn(null);
  }
  await refreshOrder();
  addLog("Arcane Arena ready. Select your character token to begin.", "info");

  // React to selection changes (targeting + active character)
  OBR.player.onChange((player) => {
    if (player.role !== state.role) {
      state.role = player.role;
      el.badge.textContent = state.role === "GM" ? "GM" : "connected";
      refreshOrder().catch(() => {});
    }
    handleSelectionChange().catch(() => {});
  });

  // Display state (character card, turn order) is re-read from the scene on
  // a fixed interval and on every change event — no dirty flags to get wrong.
  let syncing = false;
  async function syncFromScene() {
    if (syncing) return;
    syncing = true;
    try {
      if (!(await OBR.scene.isReady())) return;
      const wanted = (i) => Boolean(i.metadata?.[INITIATIVE_KEY]) || i.id === state.activeTokenId;
      const items = await OBR.scene.items.getItems(wanted);
      state.order = buildOrder(items.filter((i) => i.metadata?.[INITIATIVE_KEY]), state.role);
      if (state.activeTokenId) {
        const item = items.find((i) => i.id === state.activeTokenId);
        if (!item) {
          state.activeTokenId = null;
          state.activeSheet = null;
        } else {
          const sheet = sheetFromItem(item);
          if (JSON.stringify(sheet) !== JSON.stringify(state.activeSheet)) state.activeSheet = sheet;
        }
      }
      renderCharCard();
      renderAttacks();
      renderTurns();
    } catch {
      /* scene switching — next pass will catch up */
    } finally {
      syncing = false;
    }
  }
  OBR.scene.items.onChange(() => syncFromScene());
  setInterval(syncFromScene, 1000);

  // Shared settings can be changed by the GM
  OBR.scene.onMetadataChange((meta) => {
    const stored = meta?.[SETTINGS_KEY];
    if (stored && typeof stored === "object") {
      state.settings = { ...DEFAULT_SETTINGS, ...stored };
      $("s-autoapply").checked = state.settings.autoApplyDamage;
    }
    state.turn = readTurn(meta);
    renderTurns();
  });

  // Scene switches: reload the turn order
  OBR.scene.onReadyChange(async (ready) => {
    if (!ready) return;
    try {
      state.turn = readTurn(await OBR.scene.getMetadata());
    } catch {
      state.turn = readTurn(null);
    }
    await refreshOrder();
  });

  // Initial selection
  await handleSelectionChange();
});

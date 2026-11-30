/**
 * Arcane Arena — combat panel (action popover UI)
 * Player-facing UI: attacks, targeting, sheets, library, import/export, settings.
 */
import OBR, { isImage } from "./vendor/obr-sdk.mjs";
import {
  SHEET_KEY,
  SETTINGS_KEY,
  CHANNEL,
  ABILITIES,
  ROLL_MODES,
  DAMAGE_TYPE_COLORS,
  DEFAULT_SETTINGS,
  PREFS_KEY,
  DEFAULT_PREFS,
  INITIATIVE_KEY,
} from "./shared/constants.mjs";
import { rollD20, rollDamage, formatMod, parseDice, formatDice } from "./shared/dice.mjs";
import {
  defaultSheet,
  normalizeSheet,
  sheetFromItem,
  applyDamage,
  applyHealing,
  saveBonus,
  normalizeAttack,
  healthWord,
} from "./shared/model.mjs";
import { PRESET_ATTACKS, PRESET_NPCS } from "./shared/presets.mjs";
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
import { writeSheet } from "./store.mjs";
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
  editIndex: null,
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
  manage: $("manage-attacks"),
  libCharName: $("lib-char-name"),
  presets: $("preset-list"),
  npcs: $("npc-list"),
  ioText: $("io-text"),
  ioStatus: $("io-status"),
  sheetEditor: $("sheet-editor"),
  sheetNoToken: $("sheet-no-token"),
  installLink: $("install-link"),
  turnRound: $("turn-round"),
  turnWho: $("turn-who"),
  turnList: $("turn-list"),
};

/* ------------------------------------------------------------------ utils */
function setIoStatus(message, ok = true) {
  el.ioStatus.textContent = message;
  el.ioStatus.className = `io-status ${ok ? "ok" : "err"}`;
  if (message) {
    setTimeout(() => {
      if (el.ioStatus.textContent === message) el.ioStatus.textContent = "";
    }, 6000);
  }
}

function addLog(text, kind = "info") {
  state.log.unshift({ text, kind });
  if (state.log.length > 80) state.log.pop();
  renderLog();
}

function renderLog() {
  el.log.innerHTML = "";
  for (const entry of state.log) {
    const div = document.createElement("div");
    div.className = `log-entry ${entry.kind}`;
    div.textContent = entry.text;
    el.log.appendChild(div);
  }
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
    el.libCharName.textContent = "—";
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
  el.libCharName.textContent = sheet.name;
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
      ? "No attacks yet — add some in the Library tab."
      : "Select a character token to see its attacks.";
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

/* ---------------------------------------------------------- manage attacks */
function renderManage() {
  el.manage.innerHTML = "";
  const sheet = state.activeSheet;
  if (!sheet || !sheet.attacks.length) {
    const empty = document.createElement("div");
    empty.className = "char-empty";
    empty.textContent = "Nothing to manage yet.";
    el.manage.appendChild(empty);
    return;
  }
  sheet.attacks.forEach((attack, index) => {
    const row = document.createElement("div");
    row.className = "manage-row";
    const info = document.createElement("span");
    info.className = "attack-info";
    const name = document.createElement("span");
    name.className = "attack-name";
    name.textContent = attack.name;
    const sub = document.createElement("span");
    sub.className = "attack-sub";
    sub.textContent = attackSubtitle(attack);
    info.append(name, sub);
    const edit = document.createElement("button");
    edit.className = "btn-small";
    edit.textContent = "Edit";
    edit.addEventListener("click", () => loadAttackIntoBuilder(index));
    const del = document.createElement("button");
    del.className = "btn-small btn-danger";
    del.textContent = "Del";
    del.addEventListener("click", async () => {
      sheet.attacks.splice(index, 1);
      await persistSheet(sheet);
      addLog(`Removed attack "${attack.name}".`, "info");
    });
    row.append(info, edit, del);
    el.manage.appendChild(row);
  });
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
    for (const r of rolls) addLog(`Initiative — ${r.name}: ${r.total} (d20 ${r.d20} ${formatMod(r.bonus)})`, "info");
  });
  $("t-roll").addEventListener("click", async () => {
    const mine = state.order.filter((c) => myToken(c));
    if (!mine.length) {
      addLog("Nothing to roll — add your token to the order first.", "info");
      return;
    }
    const rolls = await rerollInitiative(mine.map((c) => c.item));
    for (const r of rolls) addLog(`Initiative — ${r.name}: ${r.total} (d20 ${r.d20} ${formatMod(r.bonus)})`, "info");
  });
  $("t-clear").addEventListener("click", async () => {
    if (!state.order.length) return;
    await turnOp("end");
    await removeFromInitiative(state.order.map((c) => c.id));
    addLog("Turn order cleared.", "info");
  });
}

/* ------------------------------------------------------------ library UI */
function renderLibrary() {
  // Presets
  el.presets.innerHTML = "";
  for (const preset of PRESET_ATTACKS) {
    const item = document.createElement("div");
    item.className = "preset-item";
    const label = document.createElement("div");
    const name = document.createElement("div");
    name.className = "preset-name";
    name.textContent = preset.name;
    const sub = document.createElement("span");
    sub.className = "preset-sub";
    sub.textContent = preset.damage + (preset.damageType ? ` ${preset.damageType}` : "");
    label.append(name, sub);
    const add = document.createElement("button");
    add.className = "btn-small";
    add.textContent = "+";
    add.title = "Add to active character";
    add.addEventListener("click", async () => {
      const sheet = state.activeSheet;
      if (!sheet) {
        setIoStatus("Select a character token first.", false);
        return;
      }
      sheet.attacks.push(normalizeAttack(preset, sheet.attacks.length));
      await persistSheet(sheet);
      addLog(`Added "${preset.name}" to ${sheet.name}.`, "info");
    });
    item.append(label, add);
    el.presets.appendChild(item);
  }

  // NPC templates
  el.npcs.innerHTML = "";
  for (const npc of PRESET_NPCS) {
    const item = document.createElement("div");
    item.className = "preset-item";
    const label = document.createElement("div");
    const name = document.createElement("div");
    name.className = "preset-name";
    name.textContent = npc.name;
    const sub = document.createElement("span");
    sub.className = "preset-sub";
    sub.textContent = `HP ${npc.maxHp} · AC ${npc.ac}`;
    label.append(name, sub);
    const add = document.createElement("button");
    add.className = "btn-small";
    add.textContent = "+";
    add.title = "Attach this NPC sheet to the selected token";
    add.addEventListener("click", async () => {
      const target = await selectedImageItem();
      if (!target) {
        setIoStatus("Select a token on the map first.", false);
        return;
      }
      const sheet = normalizeSheet({ ...npc, sheetType: "npc" });
      await attachSheetTo(target.id, sheet);
      setActiveToken(target.id, sheet);
      addLog(`Attached "${sheet.name}" NPC sheet to the selected token.`, "info");
    });
    item.append(label, add);
    el.npcs.appendChild(item);
  }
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

async function applyToTarget(targetId, { damage = 0, healing = 0 }, sheetBefore = null) {
  // Returns "applied" | "fallback" | "none"
  let ok = false;
  try {
    await OBR.scene.items.updateItems(
      (i) => i.id === targetId,
      (drafts) => {
        for (const draft of drafts) {
          const raw = draft.metadata?.[SHEET_KEY];
          if (!raw || typeof raw !== "object") continue;
          const sheet = normalizeSheet(raw);
          if (damage) applyDamage(sheet, damage);
          if (healing) applyHealing(sheet, healing);
          draft.metadata[SHEET_KEY] = sheet;
          ok = true;
        }
      }
    );
  } catch {
    ok = false;
  }
  if (ok && sheetBefore) {
    // Verify the write actually landed (players may lack update permission)
    try {
      const after = await OBR.scene.items.getItems((i) => i.id === targetId);
      const raw = after[0]?.metadata?.[SHEET_KEY];
      if (!raw || typeof raw !== "object") return "none";
      const sheet = normalizeSheet(raw);
      const expectedHp = healing
        ? Math.min(sheetBefore.maxHp, sheetBefore.hp + healing)
        : Math.max(0, sheetBefore.hp - Math.max(0, damage - sheetBefore.tempHp));
      if (sheet.hp !== expectedHp) ok = false;
    } catch {
      /* keep ok */
    }
  }
  if (!ok && state.role !== "GM") {
    // Ask the GM's background page to apply it
    await OBR.broadcast.sendMessage(CHANNEL, { type: "gm-apply", targetId, damage, healing });
    return "fallback";
  }
  return ok ? "applied" : "none";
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
      parts.push(roll.detail);
    }
    let applyResult = "none";
    if (state.settings.autoApplyDamage && targetSheet) {
      const before = { ...targetSheet };
      applyResult = await applyToTarget(targetItem.id, { healing: amount }, before);
    }
    await OBR.broadcast.sendMessage(CHANNEL, {
      type: "combat-event",
      event: {
        outcome: "heal",
        attackerName: attacker.name,
        targetName,
        amount,
      },
    });
    addLog(
      `${attacker.name} heals ${targetName} for ${amount}${parts.length ? ` (${parts.join(" + ")})` : ""}${
        applyResult === "fallback" ? " — GM applies" : applyResult === "none" ? " — no sheet to track" : ""
      }`,
      "heal"
    );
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
      parts.push(dmgRoll.detail);
    }
    let finalAmount = amount;
    if (passed && save.halfOnSuccess) finalAmount = Math.floor(amount / 2);
    if (passed && !save.halfOnSuccess) finalAmount = 0;

    let downed = false;
    let applyResult = "none";
    if (state.settings.autoApplyDamage && targetSheet && finalAmount > 0) {
      const before = { ...targetSheet };
      applyResult = await applyToTarget(targetItem.id, { damage: finalAmount }, before);
      downed = before.hp > 0 && before.hp - Math.max(0, finalAmount - before.tempHp) <= 0;
    }

    await OBR.broadcast.sendMessage(CHANNEL, {
      type: "combat-event",
      event: {
        outcome: passed ? "save-pass" : "save-fail",
        attackerName: attacker.name,
        targetName,
        amount: finalAmount,
        downed,
      },
    });
    addLog(
      `${attacker.name} — ${attack.name}: ${targetName} rolls ${save.ability.toUpperCase()} save ${saveTotal} vs DC ${save.dc} — ${
        passed ? "SAVES" : "FAILS"
      } (${finalAmount} damage)${applyResult === "fallback" ? " — GM applies" : ""}`,
      passed ? "info" : "hit"
    );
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
      parts.push(roll.detail);
    }
  }

  let downed = false;
  let applyResult = "none";
  if (hit && amount > 0 && state.settings.autoApplyDamage && targetSheet) {
    const before = { ...targetSheet };
    applyResult = await applyToTarget(targetItem.id, { damage: amount }, before);
    downed = before.hp > 0 && before.hp - Math.max(0, amount - before.tempHp) <= 0;
  }

  const outcome = crit ? "crit" : fumble ? "fumble" : hit ? "hit" : "miss";

  await OBR.broadcast.sendMessage(CHANNEL, {
    type: "combat-event",
    event: {
      outcome,
      attackerName: attacker.name,
      targetName,
      amount,
      downed,
    },
  });

  // Log line (never leaks the hidden AC number to players)
  const rollText = autoHit
    ? "auto-hit"
    : `d20 ${d20.rolls.join("/")}${state.rollMode !== "normal" ? ` (${state.rollMode === "advantage" ? "adv" : "dis"})` : ""} ${formatMod(attack.toHit || 0)} = ${attackTotal} vs AC ${hidden && state.role !== "GM" ? "??" : ac}`;
  if (outcome === "crit") {
    addLog(`CRIT! ${attacker.name} — ${attack.name} → ${targetName}: ${amount} damage! ${rollText} ${parts.join(" + ")}`, "crit");
  } else if (outcome === "fumble") {
    addLog(`FUMBLE! ${attacker.name} — ${attack.name} rolls a natural 1 vs ${targetName}.`, "fumble");
  } else if (outcome === "hit") {
    addLog(`${attacker.name} — ${attack.name} hits ${targetName}: ${amount} damage. ${rollText} ${parts.join(" + ")}`, "hit");
  } else {
    addLog(`${attacker.name} — ${attack.name} misses ${targetName}. ${rollText}`, "miss");
  }
  if (applyResult === "fallback") addLog("HP will be applied by the GM (you lack edit permission).", "info");
  if (downed) addLog(`${targetName} is DOWNED!`, "crit");
}

/* --------------------------------------------------------- sheet persist */
async function attachSheetTo(tokenId, sheet) {
  const result = await writeSheet(tokenId, sheet);
  if (result === "fallback") addLog("Sheet sent to the GM to apply (you lack edit permission on that token).", "info");
  else if (result === "none") addLog("Could not write the sheet to that token.", "info");
}

async function persistSheet(sheet) {
  if (!state.activeTokenId) return;
  await attachSheetTo(state.activeTokenId, sheet);
  state.activeSheet = sheet;
  renderCharCard();
  renderAttacks();
  renderManage();
}

/* ---------------------------------------------------------- active token */
function setActiveToken(tokenId, sheet) {
  state.activeTokenId = tokenId;
  state.activeSheet = sheet;
  renderCharCard();
  renderAttacks();
  renderManage();
  populateSheetForm();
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
    // Selected a sheetless token: keep current active, hint at Sheet tab
    if (state.role === "GM") {
      addLog(`Token "${item.name || "unnamed"}" has no sheet — attach one in the Sheet or Library tab.`, "info");
    }
  }
}

/* ------------------------------------------------------------- sheet form */
function populateSheetForm() {
  const sheet = state.activeSheet;
  const has = Boolean(state.activeTokenId);
  el.sheetEditor.classList.toggle("hidden", !has);
  el.sheetNoToken.classList.toggle("hidden", has);
  if (!sheet || !has) return;
  $("f-name").value = sheet.name;
  $("f-sheetType").value = sheet.sheetType;
  $("f-maxHp").value = sheet.maxHp;
  $("f-hp").value = sheet.hp;
  $("f-tempHp").value = sheet.tempHp;
  $("f-ac").value = sheet.ac;
  $("f-speed").value = sheet.speed;
  $("f-initiativeBonus").value = sheet.initiativeBonus;
  for (const a of ABILITIES) $(`f-${a}`).value = sheet.abilities[a];
  for (const a of ABILITIES) $(`f-save-${a}`).value = sheet.saves[a] ?? "";
  $("f-showHpBar").checked = sheet.showHpBar !== false;
  $("f-playersSeeHpBar").checked = sheet.playersSeeHpBar !== false;
}

function readSheetForm() {
  const sheet = state.activeSheet ? { ...state.activeSheet } : defaultSheet();
  sheet.name = $("f-name").value.trim() || "Unnamed";
  sheet.sheetType = $("f-sheetType").value === "npc" ? "npc" : "pc";
  sheet.maxHp = Math.max(1, parseInt($("f-maxHp").value, 10) || 1);
  sheet.hp = Math.max(0, Math.min(sheet.maxHp, parseInt($("f-hp").value, 10) || 0));
  sheet.tempHp = Math.max(0, parseInt($("f-tempHp").value, 10) || 0);
  sheet.ac = parseInt($("f-ac").value, 10) || 10;
  sheet.speed = parseInt($("f-speed").value, 10) || 30;
  sheet.initiativeBonus = parseInt($("f-initiativeBonus").value, 10) || 0;
  for (const a of ABILITIES) sheet.abilities[a] = parseInt($(`f-${a}`).value, 10) || 10;
  for (const a of ABILITIES) {
    const v = $(`f-save-${a}`).value;
    sheet.saves[a] = v === "" ? null : parseInt(v, 10) || 0;
  }
  sheet.showHpBar = $("f-showHpBar").checked;
  sheet.playersSeeHpBar = $("f-playersSeeHpBar").checked;
  return sheet;
}

/* ------------------------------------------------------- attack builder */
function loadAttackIntoBuilder(index) {
  const sheet = state.activeSheet;
  if (!sheet) return;
  const attack = sheet.attacks[index];
  if (!attack) return;
  state.editIndex = index;
  $("c-name").value = attack.name;
  $("c-kind").value = attack.kind;
  $("c-toHit").value = attack.toHit ?? 0;
  if (attack.save) {
    $("c-save-ability").value = attack.save.ability;
    $("c-save-dc").value = attack.save.dc;
    $("c-save-half").value = attack.save.halfOnSuccess ? "yes" : "no";
  }
  const first = attack.damage[0];
  $("c-damage").value = first ? first.dice : "";
  $("c-bonus").value = first ? first.bonus || 0 : 0;
  $("c-damageType").value = attack.kind === "heal" ? "healing" : first ? first.type : "slashing";
  $("c-range").value = attack.range || "";
  $("c-notes").value = attack.notes || "";
  updateBuilderVisibility();
  $("c-add").textContent = "Save attack";
  $("c-cancel").classList.remove("hidden");
  document.querySelector("#tab-library").scrollIntoView({ behavior: "smooth" });
}

function updateBuilderVisibility() {
  const kind = $("c-kind").value;
  document.querySelector(".c-tohit").classList.toggle("hidden", kind !== "attack");
  const showSave = kind === "save";
  document.querySelector(".c-save-ability").classList.toggle("hidden", !showSave);
  document.querySelector(".c-save-dc").classList.toggle("hidden", !showSave);
  document.querySelector(".c-save-half").classList.toggle("hidden", !showSave);
}

function resetBuilder() {
  state.editIndex = null;
  ["c-name", "c-damage", "c-range", "c-notes"].forEach((id) => ($(id).value = ""));
  $("c-toHit").value = "0";
  $("c-bonus").value = "0";
  $("c-kind").value = "attack";
  $("c-damageType").value = "slashing";
  updateBuilderVisibility();
  $("c-add").textContent = "Add attack";
  $("c-cancel").classList.add("hidden");
}

async function submitBuilder() {
  const sheet = state.activeSheet;
  if (!sheet) {
    setIoStatus("Select a character token first.", false);
    return;
  }
  const kind = $("c-kind").value;
  const raw = {
    name: $("c-name").value.trim() || "Custom Attack",
    kind,
    toHit: kind === "attack" ? parseInt($("c-toHit").value, 10) || 0 : 0,
    damage: [
      {
        dice: $("c-damage").value.trim() || (kind === "heal" ? "1d8" : "1d6"),
        bonus: parseInt($("c-bonus").value, 10) || 0,
        type: kind === "heal" ? "healing" : $("c-damageType").value,
      },
    ],
    range: $("c-range").value.trim(),
    notes: $("c-notes").value.trim(),
  };
  if (kind === "save") {
    raw.save = {
      ability: $("c-save-ability").value,
      dc: parseInt($("c-save-dc").value, 10) || 13,
      halfOnSuccess: $("c-save-half").value === "yes",
    };
  }
  const attack = normalizeAttack(raw, state.editIndex ?? sheet.attacks.length);
  if (state.editIndex !== null) {
    sheet.attacks[state.editIndex] = attack;
  } else {
    sheet.attacks.push(attack);
  }
  await persistSheet(sheet);
  addLog(`${state.editIndex !== null ? "Updated" : "Added"} attack "${attack.name}".`, "info");
  resetBuilder();
}

/* ----------------------------------------------------------- import/export */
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
  const target = await selectedImageItem();
  if (!target) {
    setIoStatus("Select a token on the map first, then import.", false);
    return;
  }
  await attachSheetTo(target.id, sheet);
  setActiveToken(target.id, sheet);
  setIoStatus(`Imported "${sheet.name}" (${sheet.attacks.length} attacks) onto the selected token.`, true);
  addLog(`Imported character "${sheet.name}".`, "info");
}

function exportJson() {
  if (!state.activeSheet) {
    setIoStatus("No active character to export.", false);
    return;
  }
  const sheet = state.activeSheet;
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
  el.ioText.value = JSON.stringify(out, null, 2);
  setIoStatus(`Exported "${sheet.name}" — copy or download it.`, true);
}

/* ------------------------------------------------------------- LLM prompt */
const LLM_PROMPT = `You are a D&D 5e character builder. Create a character sheet for:
- Character concept: [describe your character, e.g. "level 3 dwarf fighter with a greataxe"]
- Attacks to include: [list the attacks/spells you want, or "typical for this build"]

Reply with ONLY a JSON object in exactly this format, no markdown, no commentary:
{
  "name": "Character Name",
  "sheetType": "pc",
  "maxHp": 0,
  "hp": 0,
  "ac": 0,
  "speed": 30,
  "initiativeBonus": 0,
  "abilities": { "str": 10, "dex": 10, "con": 10, "int": 10, "wis": 10, "cha": 10 },
  "saves": { "str": null, "dex": null, "con": null, "int": null, "wis": null, "cha": null },
  "attacks": [
    {
      "name": "Attack Name",
      "kind": "attack",
      "toHit": 0,
      "damage": [{ "dice": "1d8", "bonus": 0, "type": "slashing" }],
      "range": "5 ft",
      "notes": ""
    }
  ]
}

Rules:
- "kind" is "attack" (roll vs AC), "save" (target rolls a save), or "heal".
- For "save" attacks add "save": { "ability": "dex", "dc": 13, "halfOnSuccess": true }.
- Damage "type" is one of: slashing, piercing, bludgeoning, fire, cold, lightning, thunder, poison, acid, radiant, necrotic, psychic, force, healing.
- "saves" values: use a number for proficient saves, null otherwise.
- Use official 5e stats for the level/class requested.`;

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
}

async function savePrefs() {
  state.prefs = {
    followTurns: $("s-follow").checked,
    turnToasts: $("s-toasts").checked,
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

  // Sheet form
  $("open-statblock").addEventListener("click", () => {
    if (!state.activeTokenId) return;
    openStatblock(state.activeTokenId).catch(() => addLog("Could not open the statblock editor.", "info"));
  });
  $("save-sheet").addEventListener("click", async () => {
    const sheet = readSheetForm();
    await persistSheet(sheet);
    addLog(`Saved sheet for ${sheet.name}.`, "info");
  });
  $("delete-sheet").addEventListener("click", async () => {
    if (!state.activeTokenId) return;
    try {
      await OBR.scene.items.updateItems(
        (i) => i.id === state.activeTokenId,
        (drafts) => {
          for (const draft of drafts) {
            delete draft.metadata[SHEET_KEY];
          }
        }
      );
    } catch {
      /* ignore */
    }
    addLog("Removed sheet from active token.", "info");
    state.activeSheet = null;
    renderCharCard();
    renderAttacks();
    renderManage();
    populateSheetForm();
  });

  // Import / export
  $("io-import").addEventListener("click", () => importJson(el.ioText.value));
  $("io-export").addEventListener("click", exportJson);
  $("io-download").addEventListener("click", () => {
    if (!el.ioText.value) exportJson();
    const blob = new Blob([el.ioText.value], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(state.activeSheet?.name || "character").replace(/\s+/g, "_")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });
  $("io-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(el.ioText.value);
      setIoStatus("Copied to clipboard.", true);
    } catch {
      setIoStatus("Clipboard blocked — select the text manually.", false);
    }
  });
  $("io-file").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      el.ioText.value = String(reader.result);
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
  $("llm-prompt").textContent = LLM_PROMPT;

  // Library
  $("c-kind").addEventListener("change", updateBuilderVisibility);
  $("c-add").addEventListener("click", submitBuilder);
  $("c-cancel").addEventListener("click", resetBuilder);

  // Settings
  $("s-follow").addEventListener("change", savePrefs);
  $("s-toasts").addEventListener("change", savePrefs);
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

  // Damage type select
  const dtSelect = $("c-damageType");
  for (const [type, color] of Object.entries(DAMAGE_TYPE_COLORS)) {
    const opt = document.createElement("option");
    opt.value = type;
    opt.textContent = type;
    opt.style.color = color;
    dtSelect.appendChild(opt);
  }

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
  renderLibrary();
  resetBuilder();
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

  // React to scene changes (HP updated elsewhere, tokens added/removed)
  let sceneTimer = null;
  OBR.scene.items.onChange((items) => {
    refreshOrder(items).catch(() => {});
    clearTimeout(sceneTimer);
    sceneTimer = setTimeout(async () => {
      if (!state.activeTokenId) return;
      try {
        const items = await OBR.scene.items.getItems((i) => i.id === state.activeTokenId);
        const item = items[0];
        if (!item) {
          state.activeTokenId = null;
          state.activeSheet = null;
          renderCharCard();
          renderAttacks();
          renderManage();
          populateSheetForm();
          return;
        }
        const sheet = sheetFromItem(item);
        const hpChanged = sheet && state.activeSheet && sheet.hp !== state.activeSheet.hp;
        state.activeSheet = sheet;
        renderCharCard();
        renderAttacks();
        renderManage();
        if (hpChanged) populateSheetForm();
      } catch {
        /* scene switching */
      }
    }, 120);
  });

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

/** Main panel: select a token, resolve a simple attack, or advance initiative. */
import OBR, { isImage } from "./vendor/obr-sdk.mjs";
import { CHANNEL } from "./shared/constants.mjs";
import { formatMod, rollD20, rollDamage } from "./shared/dice.mjs";
import { sheetFromItem } from "./shared/model.mjs";
import { mutateSheet } from "./store.mjs";
import { addToInitiative, applyTurnOp, buildOrder, readTurn, removeFromInitiative, tokenName } from "./initiative.mjs";
import { openStatblock } from "./menus.mjs";

const $ = (id) => document.getElementById(id);
const ui = {
  connection: $("connection"),
  empty: $("selection-empty"),
  card: $("selection-card"),
  name: $("character-name"),
  meta: $("character-meta"),
  stats: $("character-stats"),
  hpFill: $("hp-fill"),
  hpAmount: $("hp-amount"),
  attacks: $("attacks"),
  targeting: $("targeting"),
  targetingText: $("targeting-text"),
  acPrompt: $("ac-prompt"),
  acInput: $("target-ac"),
  log: $("combat-log"),
  round: $("turn-round"),
  current: $("turn-current"),
  turnList: $("turn-list"),
};

const state = {
  role: "PLAYER",
  activeId: null,
  activeItem: null,
  sheet: null,
  order: [],
  turn: readTurn(null),
  pendingAttack: null,
  pendingTarget: null,
  log: [],
};

let syncing = false;
let syncAgain = false;

function theme() {
  OBR.theme.getTheme().then((value) => {
    document.body.classList.toggle("light", value.mode === "LIGHT");
  }).catch(() => {});
}

function setLog(message, kind = "info") {
  state.log.unshift({ message, kind, time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) });
  state.log.length = Math.min(state.log.length, 45);
  renderLog();
}

function renderLog() {
  ui.log.replaceChildren();
  if (!state.log.length) {
    ui.log.classList.add("empty");
    ui.log.textContent = "No rolls yet.";
    return;
  }
  ui.log.classList.remove("empty");
  for (const entry of state.log) {
    const row = document.createElement("div");
    row.className = `log-entry ${entry.kind}`;
    const time = document.createElement("span");
    time.className = "log-time";
    time.textContent = entry.time;
    const text = document.createElement("span");
    text.textContent = entry.message;
    row.append(time, text);
    ui.log.append(row);
  }
}

function stat(label, value) {
  const chip = document.createElement("span");
  chip.className = "stat";
  chip.textContent = `${label} ${value}`;
  return chip;
}

function healthLabel(sheet) {
  const ratio = sheet.hp / Math.max(1, sheet.maxHp);
  if (sheet.hp <= 0) return "Down";
  if (ratio <= 0.25) return "Critical";
  if (ratio <= 0.5) return "Bloodied";
  return sheet.hp < sheet.maxHp ? "Wounded" : "Healthy";
}

function renderCharacter() {
  if (!state.activeId) {
    ui.empty.classList.remove("hidden");
    ui.card.classList.add("hidden");
    return;
  }

  ui.empty.classList.add("hidden");
  ui.card.classList.remove("hidden");
  ui.name.textContent = tokenName(state.activeItem, state.sheet);
  ui.stats.replaceChildren();
  ui.attacks.replaceChildren();

  const hasSheet = Boolean(state.sheet);
  const privateSheet = hasSheet && state.role !== "GM" && state.sheet.playersSeeStats === false;
  ui.meta.textContent = !hasSheet ? "No statblock yet — edit this token to add one." : privateSheet ? "This statblock is private." : "Token statblock";
  $("damage-self").disabled = !hasSheet || privateSheet;
  $("heal-self").disabled = !hasSheet || privateSheet;
  ui.hpAmount.disabled = !hasSheet || privateSheet;

  if (!hasSheet) {
    ui.hpFill.style.width = "0%";
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No attacks. Use Edit sheet to add a statblock.";
    ui.attacks.append(empty);
    return;
  }

  const sheet = state.sheet;
  if (privateSheet) {
    ui.stats.append(stat("Health", healthLabel(sheet)));
    ui.hpFill.style.width = "0%";
    const hidden = document.createElement("div");
    hidden.className = "empty";
    hidden.textContent = "HP, AC, and actions are hidden by the GM.";
    ui.attacks.append(hidden);
    return;
  }
  ui.stats.append(
    stat("HP", `${sheet.hp}/${sheet.maxHp}${sheet.tempHp ? ` +${sheet.tempHp} temp` : ""}`),
    stat("AC", sheet.ac),
    stat("INIT", formatMod(sheet.initiativeBonus))
  );
  const percent = Math.max(0, Math.min(100, sheet.hp / Math.max(1, sheet.maxHp) * 100));
  ui.hpFill.style.width = `${percent}%`;
  ui.hpFill.style.background = percent <= 0 ? "var(--red)" : percent < 25 ? "#f28b45" : "var(--green)";

  if (!sheet.attacks.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No attacks yet. Use Edit sheet to add an action.";
    ui.attacks.append(empty);
    return;
  }

  for (const attack of sheet.attacks) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "attack-button";
    const copy = document.createElement("span");
    copy.className = "attack-copy";
    const name = document.createElement("span");
    name.className = "attack-name";
    name.textContent = attack.name;
    const detail = document.createElement("span");
    detail.className = "attack-detail";
    detail.textContent = attack.kind === "manual"
      ? `Manual · ${attack.damage}${attack.notes ? ` · ${attack.notes}` : ""}`
      : attack.kind === "heal"
        ? `Heal · ${attack.damage}`
        : `${attack.toHit === null ? "Auto-hit" : formatMod(attack.toHit)} · ${attack.damage}`;
    copy.append(name, detail);
    const kind = document.createElement("span");
    kind.className = "attack-kind";
    kind.textContent = attack.kind;
    button.append(copy, kind);
    button.addEventListener("click", () => {
      if (attack.kind === "manual") {
        setLog(`${attack.name}: ${attack.notes || "Resolve this action manually."}`, "info");
      } else {
        beginTargeting(attack);
      }
    });
    ui.attacks.append(button);
  }
}

function renderTurns() {
  const gm = state.role === "GM";
  const current = state.order.find((entry) => entry.id === state.turn.currentId);
  ui.round.textContent = state.turn.active ? `Round ${state.turn.round}` : "No combat running";
  ui.current.textContent = state.turn.active
    ? (current ? `${current.name}'s turn` : "The active token is not visible here.")
    : state.order.length ? `${state.order.length} combatant${state.order.length === 1 ? "" : "s"} in order` : "Add tokens, then start.";

  $("start-combat").disabled = !gm || !state.order.length || state.turn.active;
  $("previous-turn").disabled = !gm || !state.turn.active;
  $("next-turn").disabled = !gm || !state.order.length || !state.turn.active;
  $("end-combat").disabled = !gm || !state.turn.active;
  $("clear-order").disabled = !gm || !state.order.length;

  ui.turnList.replaceChildren();
  if (!state.order.length) {
    ui.turnList.classList.add("empty");
    ui.turnList.textContent = "No combatants yet.";
    return;
  }
  ui.turnList.classList.remove("empty");
  state.order.forEach((entry, index) => {
    const row = document.createElement("div");
    row.className = `turn-row${state.turn.active && state.turn.currentId === entry.id ? " active" : ""}`;
    const number = document.createElement("span");
    number.className = "turn-number";
    number.textContent = String(index + 1);
    const name = document.createElement("span");
    name.className = "turn-name";
    name.textContent = entry.name + (entry.hidden && gm ? " (hidden)" : "");
    if (state.turn.active && state.turn.currentId === entry.id) {
      const currentLabel = document.createElement("span");
      currentLabel.className = "turn-current";
      currentLabel.textContent = "Now";
      name.append(currentLabel);
    }
    const initiative = document.createElement("span");
    initiative.className = "turn-initiative";
    initiative.textContent = String(entry.initiative);
    row.append(number, name, initiative);
    ui.turnList.append(row);
  });
}

function refreshSelectionFrom(items, selection) {
  const selected = items.filter((item) => selection.includes(item.id) && isImage(item) && !item.attachedTo);
  if (state.pendingAttack && selected.length === 1 && selected[0].id !== state.pendingAttack.attackerId) {
    const target = selected[0];
    const pending = state.pendingAttack;
    state.pendingAttack = null;
    ui.targeting.classList.add("hidden");
    state.activeId = target.id;
    state.activeItem = target;
    state.sheet = sheetFromItem(target);
    renderCharacter();
    resolveAttack(pending, target).catch(() => setLog("Could not resolve that action.", "miss"));
    return;
  }

  if (selected.length === 1) {
    state.activeId = selected[0].id;
    state.activeItem = selected[0];
    state.sheet = sheetFromItem(selected[0]);
  } else if (selection.length === 0) {
    state.activeId = null;
    state.activeItem = null;
    state.sheet = null;
  } else {
    state.activeId = null;
    state.activeItem = null;
    state.sheet = null;
  }
  renderCharacter();
}

async function refreshScene() {
  if (syncing) {
    syncAgain = true;
    return;
  }
  syncing = true;
  do {
    syncAgain = false;
    try {
      if (!(await OBR.scene.isReady())) continue;
      const [items, selection] = await Promise.all([
        OBR.scene.items.getItems(() => true),
        OBR.player.getSelection().catch(() => []),
      ]);
      state.order = buildOrder(items, state.role);
      refreshSelectionFrom(items, selection || []);
      renderTurns();
    } catch {
      // A scene can change while a pass is running; the next event retries.
    }
  } while (syncAgain);
  syncing = false;
}

function beginTargeting(attack) {
  if (!state.activeId || !state.sheet) {
    setLog("Select a token with a statblock first.");
    return;
  }
  if (state.pendingAttack || state.pendingTarget) {
    setLog("Finish or cancel the current target selection first.");
    return;
  }
  state.pendingAttack = {
    attack,
    attackerId: state.activeId,
    attackerName: state.sheet.name,
  };
  ui.targetingText.textContent = `Choose a target for ${attack.name}.`;
  ui.targeting.classList.remove("hidden");
  ui.acPrompt.classList.add("hidden");
}

function cancelTargeting() {
  state.pendingAttack = null;
  state.pendingTarget = null;
  ui.targeting.classList.add("hidden");
  ui.acPrompt.classList.add("hidden");
}

function broadcastCombat(event) {
  OBR.broadcast.sendMessage(CHANNEL, { type: "combat-event", event }, { destination: "ALL" }).catch(() => {});
}

function hpUpdateText(result) {
  if (result?.status === "applied") return "HP updated";
  if (result?.status === "pending") return "sent to GM";
  if (result?.status === "error") return "HP update failed";
  return "HP unchanged";
}

async function resolveAttack(pending, target, acOverride = null) {
  const attack = pending.attack;
  const sheet = sheetFromItem(target);
  const targetName = tokenName(target, sheet);
  if (!sheet && acOverride === null && attack.kind === "attack" && attack.toHit !== null) {
    state.pendingTarget = { pending, target };
    $("target-ac").value = "10";
    ui.acPrompt.classList.remove("hidden");
    return;
  }

  let outcome = "hit";
  let rollText = "";
  let amount = 0;
  let damageText = "";
  if (attack.kind === "heal") {
    const roll = rollDamage(attack.damage);
    amount = roll.total;
    damageText = `${roll.detail} = ${amount} healing`;
  } else {
    const ac = acOverride ?? sheet?.ac ?? 10;
    const acLabel = state.role !== "GM" && sheet?.playersSeeStats === false ? "hidden" : String(ac);
    let critical = false;
    let hit = true;
    if (attack.toHit !== null) {
      const roll = rollD20();
      const total = roll.kept + attack.toHit;
      critical = roll.kept === 20;
      const fumble = roll.kept === 1;
      hit = critical || (!fumble && total >= ac);
      outcome = critical ? "crit" : fumble ? "fumble" : hit ? "hit" : "miss";
      rollText = `d20 ${roll.kept} ${formatMod(attack.toHit)} = ${total} vs AC ${acLabel}`;
    } else {
      rollText = sheet ? `Auto-hit vs AC ${acLabel}` : "Auto-hit";
    }
    if (hit) {
      const roll = rollDamage(attack.damage, critical);
      amount = roll.total;
      damageText = `${roll.detail} = ${amount} damage`;
    }
  }

  let update = { status: "none" };
  if (sheet && amount > 0) {
    update = await mutateSheet(target.id, [{ op: attack.kind === "heal" ? "heal" : "damage", n: amount }]);
  }
  const action = attack.kind === "heal" ? "heal" : outcome === "crit" ? "crit" : outcome === "fumble" ? "fumble" : outcome === "miss" ? "miss" : "hit";
  const details = [rollText, damageText, sheet ? hpUpdateText(update) : "No statblock; adjust HP manually."].filter(Boolean).join(" · ");
  setLog(`${pending.attackerName} — ${attack.name} → ${targetName}: ${outcome.toUpperCase()}${details ? ` · ${details}` : ""}`, action);
  broadcastCombat({
    outcome: action,
    attackerName: pending.attackerName,
    targetName,
    attackName: attack.name,
    amount,
  });
}

async function applyAcPrompt() {
  const pending = state.pendingTarget;
  state.pendingTarget = null;
  ui.acPrompt.classList.add("hidden");
  if (!pending) return;
  const ac = Math.max(0, Math.min(60, Number.parseInt(ui.acInput.value, 10) || 0));
  await resolveAttack(pending.pending, pending.target, ac);
}

async function changeOwnHp(kind) {
  if (!state.activeId || !state.sheet) return;
  const amount = Math.max(0, Number.parseInt(ui.hpAmount.value, 10) || 0);
  if (!amount) return;
  const result = await mutateSheet(state.activeId, [{ op: kind, n: amount }]);
  setLog(`${kind === "damage" ? "Damage" : "Heal"} ${amount} on ${state.sheet.name} · ${hpUpdateText(result)}`, kind === "damage" ? "miss" : "heal");
}

function connectTabs() {
  document.querySelectorAll(".tab-button").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".tab-button").forEach((tab) => tab.classList.toggle("active", tab === button));
      document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.id === `tab-${button.dataset.tab}`));
    });
  });
}

async function addSelected() {
  const selection = await OBR.player.getSelection().catch(() => []);
  const selected = await OBR.scene.items.getItems((item) => selection.includes(item.id) && isImage(item) && !item.attachedTo);
  if (!selected.length) {
    setLog("Select one or more tokens on the map first.");
    return;
  }
  const result = await addToInitiative(selected.map((item) => item.id));
  if (result.status === "pending") {
    setLog("Initiative request sent to the GM.");
  } else if (result.status === "error") {
    setLog("Could not update initiative.", "miss");
  } else if (result.rolls?.length) {
    for (const roll of result.rolls) {
      setLog(`${roll.name}: initiative ${roll.total} (d20 ${roll.d20} ${formatMod(roll.bonus)})`);
    }
  } else {
    setLog("No new combatants were added.");
  }
}

async function clearOrder() {
  if (state.role !== "GM") return;
  await applyTurnOp("end");
  const ids = state.order.map((entry) => entry.id);
  if (ids.length) await removeFromInitiative(ids);
  setLog("Initiative cleared.");
}

function connectTurnControls() {
  $("add-selected").addEventListener("click", () => addSelected().catch(() => setLog("Could not add selected tokens.")));
  $("start-combat").addEventListener("click", () => applyTurnOp("start").catch(() => setLog("Could not start combat.")));
  $("previous-turn").addEventListener("click", () => applyTurnOp("previous").catch(() => setLog("Could not change turns.")));
  $("next-turn").addEventListener("click", () => applyTurnOp("next").catch(() => setLog("Could not change turns.")));
  $("end-combat").addEventListener("click", () => applyTurnOp("end").catch(() => setLog("Could not end combat.")));
  $("clear-order").addEventListener("click", () => clearOrder().catch(() => setLog("Could not clear initiative.")));
}

OBR.onReady(async () => {
  state.role = await OBR.player.getRole().catch(() => "PLAYER");
  state.turn = readTurn(await OBR.scene.getMetadata().catch(() => ({})));
  ui.connection.textContent = state.role === "GM" ? "GM" : "Connected";
  ui.connection.classList.add("ready");
  theme();
  OBR.theme.onChange(theme);

  $("edit-sheet").addEventListener("click", () => {
    if (state.activeId) openStatblock(state.activeId).catch(() => setLog("Could not open the statblock."));
  });
  $("damage-self").addEventListener("click", () => changeOwnHp("damage").catch(() => setLog("Could not update HP.")));
  $("heal-self").addEventListener("click", () => changeOwnHp("heal").catch(() => setLog("Could not update HP.")));
  $("cancel-target").addEventListener("click", cancelTargeting);
  $("confirm-ac").addEventListener("click", () => applyAcPrompt().catch(() => setLog("Could not resolve that attack.")));
  $("target-ac").addEventListener("keydown", (event) => {
    if (event.key === "Enter") applyAcPrompt().catch(() => {});
  });
  connectTabs();
  connectTurnControls();

  OBR.player.onChange((player) => {
    state.role = player.role || state.role;
    ui.connection.textContent = state.role === "GM" ? "GM" : "Connected";
    refreshScene().catch(() => {});
  });
  OBR.scene.items.onChange(() => refreshScene().catch(() => {}));
  OBR.scene.onMetadataChange((metadata) => {
    state.turn = readTurn(metadata);
    renderTurns();
  });
  OBR.scene.onReadyChange(async (ready) => {
    if (ready) {
      state.turn = readTurn(await OBR.scene.getMetadata().catch(() => ({})));
      await refreshScene();
    } else {
      state.activeId = null;
      state.activeItem = null;
      state.sheet = null;
      state.order = [];
      state.turn = readTurn(null);
      cancelTargeting();
      renderCharacter();
      renderTurns();
    }
  });

  renderLog();
  await refreshScene();
});

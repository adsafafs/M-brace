/**
 * Arcane Arena — shared constants
 * D&D 5e combat addon for Owlbear Rodeo
 */

/** Base plugin id used for all metadata keys and channels */
export const ID = "rodeo.arcanearena.combat";

/** Metadata key used to store a character sheet on a scene item */
export const SHEET_KEY = `${ID}/sheet`;

/** Broadcast channel for combat events (toasts, GM-fallback applies) */
export const CHANNEL = `${ID}/events`;

/** Scene metadata key for shared (table-wide) settings */
export const SETTINGS_KEY = `${ID}/settings`;

/** Item metadata key: initiative entry for a token ({ initiative, tiebreak }) */
export const INITIATIVE_KEY = `${ID}/initiative`;

/** Scene metadata key: the turn pointer ({ active, round, currentId }) */
export const TURN_KEY = `${ID}/turn`;

/** Player metadata key for personal preferences (camera follow, turn toasts) */
export const PREFS_KEY = `${ID}/prefs`;

/** Popover id used for the statblock editor */
export const STATBLOCK_POPOVER_ID = `${ID}/popover/statblock`;

/** Default shared settings */
export const DEFAULT_SETTINGS = {
  autoApplyDamage: true,
};

/** Default personal preferences */
export const DEFAULT_PREFS = {
  followTurns: true,
  turnToasts: true,
  combatToasts: true,
};

/** 5e conditions (plus Concentrating, which tables track the same way) */
export const CONDITIONS = [
  "Blinded",
  "Charmed",
  "Deafened",
  "Frightened",
  "Grappled",
  "Incapacitated",
  "Invisible",
  "Paralyzed",
  "Petrified",
  "Poisoned",
  "Prone",
  "Restrained",
  "Stunned",
  "Unconscious",
  "Concentrating",
];

/** The six D&D abilities in display order */
export const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"];

export const ABILITY_LABELS = {
  str: "STR",
  dex: "DEX",
  con: "CON",
  int: "INT",
  wis: "WIS",
  cha: "CHA",
};

/** Accent colors per damage type (attack buttons, damage type picker) */
export const DAMAGE_TYPE_COLORS = {
  slashing: "#ff5d5d",
  piercing: "#ff8b3d",
  bludgeoning: "#d9a066",
  fire: "#ff7043",
  cold: "#6ec6ff",
  lightning: "#ffe066",
  thunder: "#ffe066",
  poison: "#9ccc65",
  acid: "#c0ca33",
  radiant: "#ffd54f",
  necrotic: "#b39ddb",
  psychic: "#f48fb1",
  force: "#90caf9",
  healing: "#69f0ae",
  physical: "#ff5d5d",
};

/** Roll modes for the d20 attack roll */
export const ROLL_MODES = ["normal", "advantage", "disadvantage"];

export const ROLL_MODE_LABELS = {
  normal: "Normal",
  advantage: "Advantage",
  disadvantage: "Disadvantage",
};

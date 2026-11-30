/**
 * Arcane Arena — shared constants
 * D&D 5e combat addon for Owlbear Rodeo
 */

/** Base plugin id used for all metadata keys and channels */
export const ID = "rodeo.arcanearena.combat";

/** Metadata key used to store a character sheet on a scene item */
export const SHEET_KEY = `${ID}/sheet`;

/** Broadcast channel for combat events (FX, sounds, GM-fallback applies) */
export const CHANNEL = `${ID}/events`;

/** Scene metadata key for shared (table-wide) settings */
export const SETTINGS_KEY = `${ID}/settings`;

/** Player metadata key for personal settings (sound, shake) */
export const PLAYER_SETTINGS_KEY = `${ID}/settings`;

/** Default shared settings */
export const DEFAULT_SETTINGS = {
  autoApplyDamage: true,
};

/** Default personal settings */
export const DEFAULT_PLAYER_SETTINGS = {
  sound: true,
  volume: 0.5,
  shake: true,
};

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

/** Impact FX kinds an attack can use */
export const FX_KINDS = [
  "slash",
  "pierce",
  "blunt",
  "fire",
  "frost",
  "lightning",
  "poison",
  "holy",
  "arcane",
  "heal",
];

export const FX_LABELS = {
  slash: "Slash (sword)",
  pierce: "Pierce (arrow/dagger)",
  blunt: "Blunt (hammer/fist)",
  fire: "Fire burst",
  frost: "Frost hex",
  lightning: "Lightning zap",
  poison: "Poison cloud",
  holy: "Holy light",
  arcane: "Arcane runes",
  heal: "Healing glow",
};

/** Map a damage type to an FX kind when the attack doesn't specify one */
export const DAMAGE_TYPE_FX = {
  slashing: "slash",
  piercing: "pierce",
  bludgeoning: "blunt",
  fire: "fire",
  cold: "frost",
  lightning: "lightning",
  thunder: "lightning",
  poison: "poison",
  acid: "poison",
  radiant: "holy",
  necrotic: "arcane",
  psychic: "arcane",
  force: "arcane",
  healing: "heal",
};

/** Colors used for damage popups and effects per damage type */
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

export const FX_COLORS = {
  slash: "#ff5d5d",
  pierce: "#ff8b3d",
  blunt: "#d9a066",
  fire: "#ff7043",
  frost: "#6ec6ff",
  lightning: "#ffe066",
  poison: "#9ccc65",
  holy: "#ffd54f",
  arcane: "#b39ddb",
  heal: "#69f0ae",
};

/** Popup style presets */
export const POPUP = {
  critColor: "#ffd700",
  critStroke: "#7a4b00",
  missColor: "#bdbdbd",
  fumbleColor: "#ff1744",
  healColor: "#69f0ae",
  downedColor: "#ff1744",
  saveColor: "#4fc3f7",
};

/** Roll modes for the d20 attack roll */
export const ROLL_MODES = ["normal", "advantage", "disadvantage"];

export const ROLL_MODE_LABELS = {
  normal: "Normal",
  advantage: "Advantage",
  disadvantage: "Disadvantage",
};

/** Rough size of one scene unit cluster — used to scale FX to token size */
export const FX_BASE_SIZE = 140;

/** How long (ms) each FX animation lives */
export const FX_DURATIONS = {
  popup: 1250,
  impact: 550,
  projectile: 380,
  flash: 320,
};

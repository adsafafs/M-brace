/**
 * Arcane Arena — WebAudio sound engine
 * All sounds are synthesized (no asset files). Runs in the background page.
 */

let ctx = null;
let master = null;
let settings = { sound: true, volume: 0.5 };

export function configureAudio(next) {
  settings = { ...settings, ...next };
  if (master) {
    master.gain.value = settings.sound ? settings.volume : 0;
  }
}

/** Lazily create the AudioContext (must survive autoplay restrictions) */
function getCtx() {
  if (!settings.sound) return null;
  if (!ctx) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = settings.volume;
      master.connect(ctx.destination);
    } catch {
      return null;
    }
  }
  // Browsers suspend the context until a user gesture; try to resume.
  if (ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }
  if (ctx.state === "suspended") return null;
  return ctx;
}

/** Public test entry — also unlocks the context after a real user gesture */
export function testSound() {
  playFx("heal");
}

/** Simple tone helper */
function tone(c, { freq = 440, endFreq = null, type = "sine", start = 0, dur = 0.2, gain = 0.5, attack = 0.005 }) {
  const t0 = c.currentTime + start;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(gain, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g).connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

/** Noise burst helper (white noise through a filter) */
function noise(c, { start = 0, dur = 0.2, gain = 0.4, type = "highpass", freq = 1000, endFreq = null, q = 0.8 }) {
  const t0 = c.currentTime + start;
  const length = Math.max(1, Math.floor(c.sampleRate * dur));
  const buffer = c.createBuffer(1, length, c.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  const src = c.createBufferSource();
  src.buffer = buffer;
  const filter = c.createBiquadFilter();
  filter.type = type;
  filter.frequency.setValueAtTime(freq, t0);
  if (endFreq) filter.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
  filter.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(gain, t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter).connect(g).connect(master);
  src.start(t0);
  src.stop(t0 + dur + 0.05);
}

const SOUNDS = {
  /** melee whoosh before impact */
  whoosh(c) {
    noise(c, { dur: 0.22, gain: 0.25, type: "bandpass", freq: 500, endFreq: 1600, q: 1.2 });
  },
  slash(c) {
    noise(c, { dur: 0.12, gain: 0.5, type: "highpass", freq: 2400 });
    tone(c, { freq: 1900, endFreq: 900, type: "triangle", dur: 0.1, gain: 0.18 });
  },
  pierce(c) {
    noise(c, { dur: 0.1, gain: 0.4, type: "highpass", freq: 3200 });
    tone(c, { freq: 700, endFreq: 260, type: "sawtooth", dur: 0.12, gain: 0.22 });
  },
  blunt(c) {
    tone(c, { freq: 120, endFreq: 45, type: "sine", dur: 0.22, gain: 0.9 });
    noise(c, { dur: 0.1, gain: 0.3, type: "lowpass", freq: 700 });
  },
  fire(c) {
    noise(c, { dur: 0.5, gain: 0.45, type: "lowpass", freq: 900, endFreq: 200 });
    tone(c, { freq: 90, endFreq: 40, type: "sawtooth", dur: 0.4, gain: 0.25 });
  },
  frost(c) {
    tone(c, { freq: 1318, type: "sine", dur: 0.4, gain: 0.22 });
    tone(c, { freq: 1760, type: "sine", start: 0.08, dur: 0.45, gain: 0.18 });
    tone(c, { freq: 2637, type: "sine", start: 0.16, dur: 0.4, gain: 0.12 });
  },
  lightning(c) {
    tone(c, { freq: 240, endFreq: 60, type: "sawtooth", dur: 0.25, gain: 0.35 });
    noise(c, { dur: 0.18, gain: 0.5, type: "highpass", freq: 1500 });
  },
  poison(c) {
    tone(c, { freq: 220, endFreq: 110, type: "sine", dur: 0.3, gain: 0.3 });
    tone(c, { freq: 330, endFreq: 160, type: "sine", start: 0.1, dur: 0.3, gain: 0.2 });
  },
  holy(c) {
    tone(c, { freq: 523, type: "sine", dur: 0.5, gain: 0.2 });
    tone(c, { freq: 659, type: "sine", start: 0.05, dur: 0.5, gain: 0.18 });
    tone(c, { freq: 784, type: "sine", start: 0.1, dur: 0.55, gain: 0.16 });
  },
  arcane(c) {
    tone(c, { freq: 660, endFreq: 880, type: "square", dur: 0.14, gain: 0.14 });
    tone(c, { freq: 880, endFreq: 1174, type: "square", start: 0.1, dur: 0.16, gain: 0.12 });
  },
  heal(c) {
    tone(c, { freq: 523, type: "sine", dur: 0.22, gain: 0.25 });
    tone(c, { freq: 659, type: "sine", start: 0.09, dur: 0.22, gain: 0.25 });
    tone(c, { freq: 784, type: "sine", start: 0.18, dur: 0.26, gain: 0.25 });
    tone(c, { freq: 1046, type: "sine", start: 0.27, dur: 0.4, gain: 0.2 });
  },
  hit(c) {
    tone(c, { freq: 200, endFreq: 80, type: "triangle", dur: 0.16, gain: 0.5 });
  },
  crit(c) {
    // fanfare + boom
    tone(c, { freq: 523, type: "square", dur: 0.09, gain: 0.16 });
    tone(c, { freq: 659, type: "square", start: 0.07, dur: 0.09, gain: 0.16 });
    tone(c, { freq: 784, type: "square", start: 0.14, dur: 0.09, gain: 0.16 });
    tone(c, { freq: 1046, type: "square", start: 0.21, dur: 0.3, gain: 0.2 });
    tone(c, { freq: 70, endFreq: 40, type: "sine", start: 0.2, dur: 0.5, gain: 0.8 });
  },
  miss(c) {
    noise(c, { dur: 0.16, gain: 0.18, type: "bandpass", freq: 700, endFreq: 300, q: 1.5 });
  },
  fumble(c) {
    tone(c, { freq: 220, endFreq: 180, type: "sawtooth", dur: 0.18, gain: 0.25 });
    tone(c, { freq: 175, endFreq: 120, type: "sawtooth", start: 0.16, dur: 0.3, gain: 0.25 });
  },
  downed(c) {
    tone(c, { freq: 98, type: "sine", dur: 0.7, gain: 0.6 });
    tone(c, { freq: 117, type: "sine", start: 0.05, dur: 0.65, gain: 0.3 });
    tone(c, { freq: 147, type: "sine", start: 0.1, dur: 0.6, gain: 0.25 });
  },
  save(c) {
    tone(c, { freq: 880, type: "triangle", dur: 0.15, gain: 0.2 });
    tone(c, { freq: 1100, type: "triangle", start: 0.1, dur: 0.2, gain: 0.2 });
  },
};

/**
 * Play a named sound effect.
 * @param {keyof typeof SOUNDS} name
 */
export function playFx(name) {
  if (!settings.sound) return;
  const c = getCtx();
  if (!c) return;
  const fn = SOUNDS[name];
  if (!fn) return;
  try {
    fn(c);
  } catch {
    /* never let audio kill the engine */
  }
}

/**
 * Play the full sound sequence for a combat event.
 * @param {{outcome:"hit"|"miss"|"crit"|"fumble"|"save"|"heal"|"downed", fx:string, ranged?:boolean}} event
 */
export function playCombatSounds(event) {
  if (!settings.sound) return;
  if (event.ranged) {
    playFx("whoosh");
    setTimeout(() => playFx(event.outcome === "crit" ? "crit" : event.fx || "hit"), 260);
  } else if (event.outcome === "crit") {
    playFx(event.fx || "slash");
    setTimeout(() => playFx("crit"), 60);
  } else if (event.outcome === "hit") {
    playFx(event.fx || "hit");
  } else if (event.outcome === "heal") {
    playFx("heal");
  } else if (event.outcome === "miss") {
    playFx("miss");
  } else if (event.outcome === "fumble") {
    playFx("fumble");
  } else if (event.outcome === "save") {
    playFx(event.fx || "hit");
  }
  if (event.outcome === "downed") {
    setTimeout(() => playFx("downed"), 420);
  }
}

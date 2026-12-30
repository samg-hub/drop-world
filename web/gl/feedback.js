// Drop World — feedback overlay (race expansion, worker 10: HUD/feedback/audio).
//
// Blood is the brain; this module is only a painter + two pure helpers.
// It reads scene buffer v2 (128 f32, see work/race/CONTRACT.md), owning
// indices 80 vignette, 81 popup_id, 82 popup_t, 83 shake_amp, and reading
// (never writing) moisture/state/time/hurt (14/19/21/25), race split/medal
// (42/43/44/45), obstacle/heat/danger/rain (48/49/50/53/56) and
// combo/score/golden/power-ups (62..70). Every read is length-guarded, so
// the old 40-float buffer still renders (vignette falls back to moisture).
//
//   import { createFeedback, shakeOffset, audioState } from "./gl/feedback.js";
//   const feedback = createFeedback(hudCanvas);        // same canvas as hud.js
//   hud.draw(scene, w, h, dpr);
//   feedback.draw(scene, w, h, dpr);                   // after hud: no clear
//   const sh = shakeOffset(scene, scene[21]);          // metres + radians
//   camX += sh.x; camY += sh.y;                        // coordinator applies
//   DropAudio.setIntensity?.(audioState(scene));       // {danger,race,combo}
//
// Layout (never fights the race clock, which owns top-center):
//   vignette   full-screen radial, centre always clear
//   combo      left-center pill (joystick is bottom-left, compass top-right)
//   power-ups  chip column under the combo pill, left edge
//   popups     lower-center (y ~ 0.68h), lifted to 0.44h while hud.js shows
//              its lower-third zone card so the two never overlap
// All in-game text is English. popup_t counts DOWN from POPUP_DURATION[id]
// (the Blood patch in work/race/10-feedback.md is the authority; keep the
// two tables in sync).

const I = {
  vel_x: 2, vel_y: 3, cam_speed: 10, moisture: 14, zone: 18, state: 19,
  state_t: 20, time_s: 21, msg_id: 22, msg_t: 23, hurt_t: 25,
  countdown_t: 40, race_time_s: 41, split_idx: 42, split_delta_s: 43,
  medal: 44, race_phase: 45,
  obstacle_hit_t: 48, obstacle_near: 49, heat_t: 50, danger_level: 53,
  rain_t: 56,
  combo: 62, combo_t: 63, score: 64, golden_count: 65,
  shield_t: 66, speed_t: 67, magnet_t: 68, slowmo_t: 69, flask_charges: 70,
  vignette: 80, popup_id: 81, popup_t: 82, shake_amp: 83,
  cur_strength: 94, riding: 95,
};

export const POPUP = {
  NONE: 0, COMBO: 1, GOLDEN: 2, POWERUP: 3, SPLIT: 4,
  DANGER: 5, MEDAL: 6, HIT: 7, RAIN: 8,
};
// Seconds each popup lives; popup_t counts down from this (Blood table).
export const POPUP_DURATION = [0, 1.6, 2.0, 2.0, 2.4, 2.2, 3.2, 1.2, 2.2];
// DropAudio event names this worker adds (recipes in 10-feedback.md).
export const AUDIO_EVENTS = ["countdown", "go", "combo", "golden",
  "powerup", "hit", "rain", "medal"];

const FONT = "'Avenir Next','Segoe UI',system-ui,-apple-system,'Helvetica Neue',Arial,sans-serif";
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const clamp01 = (v) => clamp(v || 0, 0, 1);
// Length- and NaN-guarded scene read; old 40-float buffers yield `fallback`.
const at = (s, i, fallback = 0) =>
  s && s.length > i && Number.isFinite(s[i]) ? s[i] : fallback;

// Moisture danger curve, mirrored in Blood fb_vignette_target():
// 0 at >=35% moisture, 1 at 0%, squared so it only bites when truly dry.
function moistureDanger(moisture) {
  const t = clamp01((35 - moisture) / 35);
  return t * t;
}
// Effective vignette 0..1: Blood's smoothed value, with the moisture curve
// as a floor so a lagging/zero field (or old buffer) still warns in time.
function vignetteLevel(scene) {
  const blood = clamp01(at(scene, I.vignette));
  const dry = moistureDanger(at(scene, I.moisture, 100));
  const danger = clamp01(at(scene, I.danger_level));
  const heat = clamp01(at(scene, I.heat_t));
  return clamp01(Math.max(blood, dry * 0.92, danger * 0.8, heat * 0.45));
}
function shakeAmp(scene) {
  const blood = clamp01(at(scene, I.shake_amp));
  if (blood > 0) return blood;
  // Fallbacks for buffers without index 83: fresh hit / hurt flash.
  return clamp01(Math.max(at(scene, I.obstacle_hit_t) / 0.6,
    at(scene, I.hurt_t) / 0.5) * 0.85);
}

// Screen-shake for the coordinator's camera. Pure + deterministic (sum of
// incommensurate sines, no Math.random jitter): same scene+time, same
// offset, so replays/screenshots are stable. x/y are metres to add to the
// camera eye (and, at half strength, the look target); rot is radians of
// roll if the coordinator builds an up-vector. Peak |x| ~0.30 m at amp 1.
// Honour prefers-reduced-motion by scaling the result toward 0 host-side.
export function shakeOffset(scene, time) {
  const amp = shakeAmp(scene);
  if (amp <= 0.001 || !Number.isFinite(time)) return { x: 0, y: 0, rot: 0 };
  const t = time;
  const x = Math.sin(t * 61.7) * 0.62 + Math.sin(t * 97.3 + 1.7) * 0.38;
  const y = Math.sin(t * 73.9 + 0.6) * 0.62 + Math.sin(t * 113.1 + 4.1) * 0.38;
  const rot = Math.sin(t * 53.3 + 2.3) * 0.7 + Math.sin(t * 89.7) * 0.3;
  const a = amp * amp * (3 - 2 * amp); // smoothstep: gentle tail, firm peak
  return { x: x * 0.30 * a, y: y * 0.22 * a, rot: rot * 0.035 * a };
}

// Audio intensity for DropAudio.setIntensity(): all 0..1, smoothed host-side
// (setTargetAtTime), so this stays a pure function of the scene.
//   danger: drying/heat/danger — duck music, close the pad filter, heartbeat
//   race:   countdown anticipation, then speed while racing — lift tempo
//   combo:  chain height while its window is open — brighter/denser plucks
//   flow:   riding the (now faster) river current — the pad brightens with
//           the current even outside a race/combo, via the combo channel
//           the host already maps to filter cutoff; also returned as its
//           own field for hosts that want a dedicated water layer.
export function audioState(scene) {
  const state = Math.round(at(scene, I.state));
  if (state !== 1) return { danger: 0, race: 0, combo: 0, flow: 0 };
  const danger = vignetteLevel(scene);
  const speed = Math.hypot(at(scene, I.vel_x), at(scene, I.vel_y));
  // Rescaled for the faster current: full lift now needs ~7.5 m/s, so
  // ordinary running no longer saturates the mix.
  const speedNorm = clamp01(speed / 7.5);
  const riding = at(scene, I.riding) > 0.5;
  const flow = clamp01((riding ? 0.45 * clamp01(at(scene, I.cur_strength)) : 0)
    + 0.55 * speedNorm);
  let race = 0;
  if (scene && scene.length > I.race_phase) {
    const phase = Math.round(at(scene, I.race_phase));
    const countdown = at(scene, I.countdown_t, -1);
    if (countdown > 0 || phase === 0) {
      race = 0.55 + 0.45 * clamp01(1 - Math.max(countdown, 0) / 3);
    } else if (phase === 1) {
      race = 0.35 + 0.65 * Math.max(speedNorm, flow);
    } else if (phase === 2) {
      race = 0.2;
    }
  }
  const combo = Math.round(at(scene, I.combo));
  const chain = combo >= 2
    ? clamp01((combo - 1) / 8) * clamp01(at(scene, I.combo_t) / 1.0)
    : 0;
  return { danger, race: clamp01(race),
           combo: Math.max(chain, flow * 0.5), flow };
}

const MEDAL_NAME = ["", "BRONZE MEDAL!", "SILVER MEDAL!", "GOLD MEDAL!"];
const MEDAL_COLOR = ["", "#e0a370", "#e8f2f8", "#ffd166"];
const POWERUPS = [
  { idx: I.shield_t, name: "SHIELD", color: "#7fd4ff", kind: "shield" },
  { idx: I.speed_t, name: "SPEED", color: "#ffd166", kind: "speed" },
  { idx: I.magnet_t, name: "MAGNET", color: "#ff9db1", kind: "magnet" },
  { idx: I.slowmo_t, name: "SLOW-MO", color: "#c4b5fd", kind: "clock" },
  { idx: I.flask_charges, name: "FLASK", color: "#8fe3b0", kind: "flask" },
];

function fmtDelta(s) { // signed split delta vs par, e.g. -1.23S / +0.45S
  const sign = s < 0 ? "-" : "+";
  return sign + Math.abs(s).toFixed(2) + "S VS PAR";
}
function fmtRaceTime(s) { // m:ss.t for the medal sub-line
  s = Math.max(0, s || 0);
  const m = Math.floor(s / 60), sec = s - m * 60;
  return m + ":" + (sec < 10 ? "0" : "") + sec.toFixed(1);
}

// opts.clear: set true only if this module owns its canvas outright. On the
// shared hudCanvas hud.js already cleared + resized, so we must not.
export function createFeedback(canvas, opts = {}) {
  const ctx = canvas.getContext("2d", { alpha: true });
  const reduced = typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Popup bookkeeping: popup_t counts down; age = duration - popup_t.
  // firstSeenDur covers joining mid-popup (duration unknown -> table value).
  let seenPopupId = 0, seenPopupDur = 0;
  let lastCombo = 0, comboPopAt = -10;
  let comboWindowMax = 0;                 // normalises the combo timer bar
  const chipMax = [0, 0, 0, 0, 0];        // per-power-up full-timer memory
  let gradW = 0, gradH = 0, gradVig = null, gradHeat = null;

  function rr(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function text(str, x, y, size, weight, color, align = "center", spacing = 0) {
    ctx.font = weight + " " + size + "px " + FONT;
    ctx.direction = "ltr"; ctx.textAlign = align; ctx.textBaseline = "middle";
    if ("letterSpacing" in ctx) ctx.letterSpacing = spacing + "px";
    ctx.fillStyle = "rgba(6,24,44,0.55)";
    ctx.fillText(str, x, y + Math.max(size * 0.06, 1));
    ctx.fillStyle = color; ctx.fillText(str, x, y);
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
  }
  function pill(x, y, w, h, alpha, border) {
    ctx.save(); ctx.globalAlpha = alpha;
    rr(x, y + 4, w, h, h / 2); ctx.fillStyle = "rgba(4,20,38,0.35)"; ctx.fill();
    const g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, "rgba(22,62,98,0.78)");
    g.addColorStop(1, "rgba(7,28,52,0.86)");
    rr(x, y, w, h, h / 2); ctx.fillStyle = g; ctx.fill();
    rr(x + 0.75, y + 0.75, w - 1.5, h - 1.5, h / 2);
    ctx.strokeStyle = border; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.restore();
  }

  // -- danger vignette ------------------------------------------------------
  function vignette(scene, w, h) {
    const level = vignetteLevel(scene);
    if (level <= 0.01) return;
    const t = at(scene, I.time_s);
    // Pulse quickens as danger grows (1.6 Hz -> 3.4 Hz); steady if the
    // player prefers reduced motion. Centre stays clear: gradient is
    // transparent inside 52% of the radius.
    const pulse = reduced ? 0.85
      : 0.78 + 0.22 * Math.sin(t * (10 + 11 * level));
    if (w !== gradW || h !== gradH) {
      gradW = w; gradH = h;
      const r = Math.hypot(w, h) * 0.62;
      gradVig = ctx.createRadialGradient(w / 2, h / 2, r * 0.52, w / 2, h / 2, r);
      gradVig.addColorStop(0, "rgba(120,10,5,0)");
      gradVig.addColorStop(0.62, "rgba(140,18,6,0.34)");
      gradVig.addColorStop(1, "rgba(90,4,2,0.88)");
      gradHeat = ctx.createRadialGradient(w / 2, h * 0.42, r * 0.55, w / 2, h / 2, r);
      gradHeat.addColorStop(0, "rgba(255,140,30,0)");
      gradHeat.addColorStop(1, "rgba(255,110,20,0.55)");
    }
    ctx.save();
    ctx.globalAlpha = clamp01(level * pulse);
    ctx.fillStyle = gradVig; ctx.fillRect(0, 0, w, h);
    const heat = clamp01(at(scene, I.heat_t));
    if (heat > 0.03) { // desert glare tint layered over the dry red
      ctx.globalAlpha = heat * 0.5 * pulse;
      ctx.fillStyle = gradHeat; ctx.fillRect(0, 0, w, h);
    }
    // Dry cracks creeping from the corners at critical moisture.
    if (level > 0.62) {
      ctx.globalAlpha = (level - 0.62) / 0.38 * 0.5 * pulse;
      ctx.strokeStyle = "rgba(255,190,150,0.9)";
      ctx.lineWidth = 1.2; ctx.lineCap = "round";
      const u = Math.min(w, h);
      for (const [cx, cy, sx, sy] of [[0, 0, 1, 1], [w, 0, -1, 1],
                                      [0, h, 1, -1], [w, h, -1, -1]]) {
        ctx.beginPath(); ctx.moveTo(cx, cy);
        let px = cx, py = cy;
        for (let k = 1; k <= 4; k++) {
          px += sx * u * 0.045 * (1 + 0.3 * Math.sin(k * 2.7 + cx));
          py += sy * u * 0.038 * (1 + 0.3 * Math.cos(k * 3.1 + cy));
          ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // -- current speed streaks -------------------------------------------------
  // Short radial streaks at the screen edges when moving fast or riding a
  // strong current: the faster river now *feels* fast. Centre stays clear,
  // deterministic phases (no Math.random), off for reduced motion.
  function flowStreaks(scene, w, h) {
    if (reduced) return;
    const speed = Math.hypot(at(scene, I.vel_x), at(scene, I.vel_y));
    const riding = at(scene, I.riding) > 0.5;
    const strength = clamp01(at(scene, I.cur_strength));
    const intensity = clamp01(clamp01((speed - 3.2) / 4.5) * 0.75
      + (riding ? strength * 0.5 : 0));
    if (intensity < 0.06) return;
    const t = at(scene, I.time_s), u = Math.min(w, h);
    const cx = w / 2, cy = h * 0.46;
    ctx.save(); ctx.lineCap = "round";
    for (let i = 0; i < 14; i++) {
      const ang = i / 14 * 6.2831853 + 0.37 * Math.sin(i * 2.39);
      const phase = (t * (0.55 + intensity * 0.9) + i * 0.618) % 1;
      const r0 = u * (0.34 + phase * 0.30);
      const len = (16 + 44 * intensity) * (0.5 + phase * 0.5);
      const dx = Math.cos(ang), dy = Math.sin(ang) * 0.82;
      ctx.beginPath();
      ctx.moveTo(cx + dx * r0, cy + dy * r0);
      ctx.lineTo(cx + dx * (r0 + len), cy + dy * (r0 + len));
      ctx.strokeStyle = "rgba(190,235,255," +
        ((1 - phase) * intensity * 0.38).toFixed(3) + ")";
      ctx.lineWidth = 1.6 + 1.8 * intensity;
      ctx.stroke();
    }
    ctx.restore();
  }

  // -- obstacle near-miss warning --------------------------------------------
  // Amber corner brackets that tighten and brighten as obstacle_near rises:
  // a distinct "something is close" cue, separate from the red dry vignette.
  function nearWarning(scene, w, h) {
    const near = clamp01(at(scene, I.obstacle_near));
    if (near < 0.08) return;
    const t = at(scene, I.time_s), u = Math.min(w, h);
    const pulse = reduced ? 0.85 : 0.72 + 0.28 * Math.sin(t * (7 + 7 * near));
    const inset = 10 + (1 - near) * 8, len = clamp(u * 0.09, 28, 54);
    ctx.save();
    ctx.strokeStyle = "rgba(255,178,84," + (0.30 + 0.65 * near * pulse) + ")";
    ctx.lineWidth = 3 + 3 * near; ctx.lineCap = "round";
    for (const [cx, cy, sx, sy] of [[inset, inset, 1, 1],
        [w - inset, inset, -1, 1], [inset, h - inset, 1, -1],
        [w - inset, h - inset, -1, -1]]) {
      ctx.beginPath();
      ctx.moveTo(cx + sx * len, cy); ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + sy * len);
      ctx.stroke();
    }
    ctx.restore();
  }

  // -- combo counter + score (left-center) ----------------------------------
  function combo(scene, w, h) {
    const n = Math.round(at(scene, I.combo));
    const t = at(scene, I.time_s);
    if (n !== lastCombo) {
      if (n > lastCombo && n >= 2) comboPopAt = t;
      lastCombo = n;
      comboWindowMax = Math.max(comboWindowMax, at(scene, I.combo_t));
    }
    const left = at(scene, I.combo_t);
    if (left > comboWindowMax) comboWindowMax = left;
    if (n < 2 || left <= 0) { if (n < 2) comboWindowMax = 0; return; }
    const u = Math.min(w, h);
    const margin = clamp(w / 30, 10, 28);
    const pw = clamp(u * 0.30, 104, 148), ph = clamp(u * 0.16, 52, 72);
    const x = margin, y = h * 0.40;
    const age = t - comboPopAt;
    const pop = reduced || age > 0.35 ? 1
      : 1 + 0.16 * Math.sin(clamp01(age / 0.35) * Math.PI);
    const heat = clamp01((n - 2) / 8); // gold -> hot orange as chain grows
    const border = "rgba(255," + Math.round(209 - 90 * heat) + ",102,0.9)";
    ctx.save();
    ctx.translate(x + pw / 2, y + ph / 2); ctx.scale(pop, pop);
    ctx.translate(-pw / 2, -ph / 2);
    pill(0, 0, pw, ph, 0.97, border);
    text("COMBO", pw / 2, ph * 0.26, clamp(u * 0.032, 10, 14), 800,
      "#ffd166", "center", 3);
    text("x" + n, pw / 2, ph * 0.62, clamp(u * 0.075, 22, 34), 800,
      "#ffffff", "center", 1);
    // Window bar: drains with combo_t, flashes in the last second.
    const frac = comboWindowMax > 0 ? clamp01(left / comboWindowMax) : 0;
    const bw = pw - 24;
    rr(12, ph - 9, bw, 4, 2); ctx.fillStyle = "rgba(255,255,255,0.18)"; ctx.fill();
    if (frac > 0) {
      rr(12, ph - 9, Math.max(bw * frac, 4), 4, 2);
      ctx.fillStyle = left < 1 && Math.sin(t * 14) > 0 ? "#ff6b57" : "#8cdbff";
      ctx.fill();
    }
    ctx.restore();
    const score = Math.round(at(scene, I.score));
    if (score > 0) {
      text("SCORE " + score, x + pw / 2, y + ph + 16,
        clamp(u * 0.034, 11, 15), 700, "#cde8f8", "center", 1.5);
    }
  }

  // -- power-up timer chips (column under the combo pill) -------------------
  function chipIcon(kind, cx, cy, r, color) {
    ctx.save();
    ctx.strokeStyle = color; ctx.fillStyle = color;
    ctx.lineWidth = Math.max(r * 0.22, 1.6);
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.beginPath();
    if (kind === "shield") {
      ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r * 0.85, cy - r * 0.55);
      ctx.lineTo(cx + r * 0.85, cy + r * 0.25);
      ctx.quadraticCurveTo(cx + r * 0.85, cy + r * 0.8, cx, cy + r);
      ctx.quadraticCurveTo(cx - r * 0.85, cy + r * 0.8, cx - r * 0.85, cy + r * 0.25);
      ctx.lineTo(cx - r * 0.85, cy - r * 0.55); ctx.closePath(); ctx.stroke();
    } else if (kind === "speed") {
      for (const off of [-r * 0.55, r * 0.15]) {
        ctx.moveTo(cx + off - r * 0.35, cy - r * 0.8);
        ctx.lineTo(cx + off + r * 0.45, cy);
        ctx.lineTo(cx + off - r * 0.35, cy + r * 0.8);
      }
      ctx.stroke();
    } else if (kind === "magnet") {
      ctx.arc(cx, cy - r * 0.1, r * 0.72, Math.PI, 0, false);
      ctx.moveTo(cx - r * 0.72, cy - r * 0.1); ctx.lineTo(cx - r * 0.72, cy + r * 0.85);
      ctx.moveTo(cx + r * 0.72, cy - r * 0.1); ctx.lineTo(cx + r * 0.72, cy + r * 0.85);
      ctx.stroke();
    } else if (kind === "clock") {
      ctx.arc(cx, cy, r * 0.9, 0, 6.2831853); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx, cy); ctx.lineTo(cx, cy - r * 0.6);
      ctx.moveTo(cx, cy); ctx.lineTo(cx + r * 0.45, cy + r * 0.2); ctx.stroke();
    } else { // flask
      ctx.moveTo(cx - r * 0.32, cy - r); ctx.lineTo(cx + r * 0.32, cy - r);
      ctx.lineTo(cx + r * 0.32, cy - r * 0.35);
      ctx.lineTo(cx + r * 0.8, cy + r * 0.75);
      ctx.quadraticCurveTo(cx + r * 0.85, cy + r, cx + r * 0.5, cy + r);
      ctx.lineTo(cx - r * 0.5, cy + r);
      ctx.quadraticCurveTo(cx - r * 0.85, cy + r, cx - r * 0.8, cy + r * 0.75);
      ctx.lineTo(cx - r * 0.32, cy - r * 0.35); ctx.closePath(); ctx.stroke();
    }
    ctx.restore();
  }
  function chips(scene, w, h) {
    const u = Math.min(w, h);
    const margin = clamp(w / 30, 10, 28);
    const pw = clamp(u * 0.34, 118, 160), ph = clamp(u * 0.085, 30, 40);
    // Start below combo pill + score line, whether or not combo is showing,
    // so chips never jump when a combo starts/ends.
    let y = h * 0.40 + clamp(u * 0.16, 52, 72) + 30;
    const size = clamp(u * 0.034, 11, 15);
    for (let k = 0; k < POWERUPS.length; k++) {
      const p = POWERUPS[k];
      const v = at(scene, p.idx);
      const isFlask = p.kind === "flask"; // charges, not seconds
      if (v <= 0.001) { chipMax[k] = 0; continue; }
      if (!isFlask && v > chipMax[k]) chipMax[k] = v;
      const urgent = !isFlask && v < 2;
      const blink = urgent && Math.sin(at(scene, I.time_s) * 12) > 0;
      pill(margin, y, pw, ph, blink ? 0.75 : 0.95,
        urgent ? "rgba(255,120,90,0.95)" : "rgba(205,238,255,0.55)");
      chipIcon(p.kind, margin + ph * 0.55, y + ph / 2, ph * 0.30, p.color);
      text(p.name, margin + ph * 1.05, y + ph / 2, size, 800, "#ffffff", "left", 1);
      const label = isFlask ? "x" + Math.round(v) : v.toFixed(1) + "S";
      text(label, margin + pw - 10, y + ph / 2, size, 800, p.color, "right", 0);
      if (!isFlask && chipMax[k] > 0) { // depletion bar along the chip foot
        const bw = pw - 20, frac = clamp01(v / chipMax[k]);
        rr(margin + 10, y + ph - 6, bw, 3, 1.5);
        ctx.fillStyle = "rgba(255,255,255,0.16)"; ctx.fill();
        rr(margin + 10, y + ph - 6, Math.max(bw * frac, 3), 3, 1.5);
        ctx.fillStyle = p.color; ctx.fill();
      }
      y += ph + 7;
      if (y + ph > h * 0.78) break; // never reach the joystick zone
    }
  }

  // -- popups (lower-center) -------------------------------------------------
  function popupContent(scene, id) {
    const comboN = Math.round(at(scene, I.combo));
    const golden = Math.round(at(scene, I.golden_count));
    switch (id) {
      case POPUP.COMBO:
        return { title: "COMBO x" + Math.max(comboN, 2),
                 sub: "KEEP IT FLOWING", color: "#ffd166" };
      case POPUP.GOLDEN:
        return { title: "GOLDEN DEW!",
                 sub: golden > 0 ? "GOLDEN x" + golden : "SWEET AND SHINY",
                 color: "#ffe27a" };
      case POPUP.POWERUP: {
        // Name the strongest active power-up; generic if timers already ran out.
        let best = null, bestV = 0;
        for (const p of POWERUPS) {
          const v = at(scene, p.idx);
          if (v > bestV) { bestV = v; best = p; }
        }
        return { title: best ? best.name + "!" : "POWER-UP!",
                 sub: "FEEL THE FLOW", color: best ? best.color : "#8cdbff" };
      }
      case POPUP.SPLIT: {
        const d = at(scene, I.split_delta_s);
        return { title: "SPLIT " + Math.max(1, Math.round(at(scene, I.split_idx))),
                 sub: fmtDelta(d), color: d <= 0 ? "#8fe3b0" : "#ff9d7a" };
      }
      case POPUP.DANGER:
        return { title: "DANGER!",
                 sub: at(scene, I.moisture, 100) < 25
                   ? "FIND WATER NOW" : "WATCH OUT",
                 color: "#ff8a70" };
      case POPUP.MEDAL: {
        const m = clamp(Math.round(at(scene, I.medal)), 1, 3);
        const rt = at(scene, I.race_time_s);
        return { title: MEDAL_NAME[m],
                 sub: rt > 0 ? "TIME " + fmtRaceTime(rt) : "YOU MADE IT HOME",
                 color: MEDAL_COLOR[m], big: true };
      }
      case POPUP.HIT:
        return { title: "OUCH!", sub: "KEEP FLOWING", color: "#ffb199" };
      case POPUP.RAIN:
        return { title: "RAIN!", sub: "SWEET RELIEF", color: "#8cdbff" };
      default:
        return null;
    }
  }
  function popup(scene, w, h) {
    const id = Math.round(at(scene, I.popup_id));
    const tLeft = at(scene, I.popup_t);
    // Split (4) and medal (6) banners are owned by race.js; avoid duplicates.
    if (id < 1 || id > 8 || id === 4 || id === 6 || tLeft <= 0) { seenPopupId = 0; return; }
    if (id !== seenPopupId || tLeft > seenPopupDur) {
      seenPopupId = id;
      seenPopupDur = Math.max(tLeft, POPUP_DURATION[id] || 1.6);
    }
    const content = popupContent(scene, id);
    if (!content) return;
    const age = Math.max(0, seenPopupDur - tLeft);
    const fade = clamp01(tLeft / 0.35) * clamp01(age / 0.08 + 0.2);
    // Pop-in scale (ease-out-back), gentle rise, no motion if reduced.
    const k = clamp01(age / 0.28);
    const back = 1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2);
    const scale = reduced ? 1 : 0.7 + 0.3 * back;
    const rise = reduced ? 0 : (1 - clamp01(age / 0.4)) * 14;
    const u = Math.min(w, h);
    const titleS = clamp(u * (content.big ? 0.085 : 0.062), 20,
      content.big ? 40 : 32);
    const subS = clamp(u * 0.036, 12, 17);
    ctx.font = "800 " + titleS + "px " + FONT;
    const need = Math.max(ctx.measureText(content.title).width + titleS * 0.4,
      content.sub.length * subS * 0.72) + 56;
    const pw = Math.min(need, w - 32), ph = titleS + subS + 30;
    // hud.js zone card owns the lower third for ~3s after a zone change;
    // lift above it instead of stacking. Race clock stays top-center.
    const zoneCard = (at(scene, I.msg_t) > 0 &&
        Math.round(at(scene, I.msg_id)) >= 1 &&
        Math.round(at(scene, I.msg_id)) <= 5) ||
      (at(scene, I.state_t) >= 0 && at(scene, I.state_t) < 3.2 &&
        Math.round(at(scene, I.state)) === 1);
    const cy = (zoneCard ? h * 0.44 : h * 0.68) + rise;
    ctx.save();
    ctx.translate(w / 2, cy); ctx.scale(scale, scale);
    pill(-pw / 2, -ph / 2, pw, ph, 0.97 * fade, content.color);
    ctx.globalAlpha = fade;
    text(content.title, 0, -subS * 0.55, titleS, 800, content.color,
      "center", 2);
    text(content.sub, 0, titleS * 0.62, subS, 700, "#e8f4fc", "center", 2);
    ctx.restore();
  }

  // phase: undefined = everything (call after hud.draw on the shared canvas);
  // "under" = vignette only (call before hud.draw so panels stay untinted);
  // "over" = combo/chips/popups only (call after hud.draw).
  function draw(scene, w, h, dpr, phase) {
    if (!scene || !(w > 0) || !(h > 0)) return;
    dpr = dpr > 0 ? dpr : 1;
    if (opts.clear) {
      const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw; canvas.height = bh;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
    } else {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const state = Math.round(at(scene, I.state));
    if (state === 0) return;                    // intro: hud owns the screen
    if (phase !== "over" && state !== 2) vignette(scene, w, h);
    if (phase === "under") return;
    if (state === 1) {
      flowStreaks(scene, w, h); nearWarning(scene, w, h);
      combo(scene, w, h); chips(scene, w, h);
    }
    // Popups while playing; medal banner may land on the ending screen.
    if (state === 1 || (state === 2 &&
        Math.round(at(scene, I.popup_id)) === POPUP.MEDAL)) {
      popup(scene, w, h);
    }
  }
  return { draw, shakeOffset, audioState };
}
export default createFeedback;

// Drop World — Race-to-the-Sea overlay (race worker 1/10).
//
// Blood is the brain; this module is only a painter + local best/ghost
// keeper. It reads scene indices 40-47 (work/race/CONTRACT.md) plus x/y/
// state from the original 40, and draws on its OWN 2D canvas stacked above
// the HUD canvas (pointer-events: none; input stays the host's job).
// It must not share the HUD canvas: hud.draw() clears and resizes it.
//
//   import { createRace } from "./gl/race.js";
//   const race = createRace(raceCanvas, { onEvent: (name, data) => {} });
//   race.draw(scene, cssW, cssH, devicePixelRatio);   // after hud.draw()
//
// scene: array-like of >= 48 floats (128 in the merged build). Shorter
// buffers (pre-merge builds) draw nothing, so this is safe to wire early.
// w/h are CSS pixels; the backing store is resized to w*dpr x h*dpr only
// when it changes, and all drawing happens in CSS-pixel space (as hud.js).
//
// Ghost choice: a vertical progress strip on the left edge (spawn at the
// bottom, sea at the top, zone ticks, player dot, hollow ghost dot) rather
// than a projected 3D ghost droplet. The strip is readable for the whole
// race, needs no view/proj plumbing, and shows ahead/behind at a glance;
// the pill also prints the ghost gap in metres. Recording is x/y at 10 Hz
// keyed by race_time; only a finished run that beats the stored best (and
// that this session actually saw start) replaces the ghost.

// ---- scene indices (CONTRACT.md) -----------------------------------------
const I = {
  x: 0, y: 1, state: 19, time_s: 21,
  countdown_t: 40, race_time_s: 41, split_idx: 42, split_delta_s: 43,
  medal: 44, race_phase: 45, par_time_s: 46,
};

// ---- race constants (mirror work/race/01-race.md Blood tables) -----------
export const RACE_PAR_TOTAL_S = 300;
export const RACE_SPLIT_Y = [-60, -140, -220, -300, -345, -352];
export const RACE_SPLIT_PAR_S = [45, 115, 185, 255, 292, 300];
export const RACE_SPLIT_NAME = ["DESERT", "FOREST", "HILLS", "BEACH",
  "SHORELINE", "THE SEA"];
export const RACE_MEDAL_MAX_S = [Infinity, 390, 300, 255]; // by medal 0..3
const MEDAL_NAME = ["", "BRONZE", "SILVER", "GOLD"];
const MEDAL_COLOR = ["", "#e09a5a", "#dfe9f2", "#ffd166"];
const BEST_KEY = "dropworld.race.best.v1";
const GHOST_HZ = 10;
const GHOST_MAX_SAMPLES = 9000; // 15 min at 10 Hz; recording stops there

const FONT = "'Avenir Next','Segoe UI',system-ui,-apple-system,'Helvetica Neue',Arial,sans-serif";
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

// M:SS.t (tenths) for the race clock / best; M:SS for par targets.
export function formatRaceTime(totalS, tenths = true) {
  const t = Math.max(0, totalS || 0);
  const m = Math.floor(t / 60), s = t - m * 60;
  const ss = Math.floor(s);
  let out = m + ":" + (ss < 10 ? "0" : "") + ss;
  if (tenths) out += "." + Math.floor((s - ss) * 10);
  return out;
}
function fmtDelta(d) { // signed seconds, 1 decimal: -4.9S / +12.0S
  return (d < 0 ? "-" : "+") + Math.abs(d).toFixed(1) + "S";
}

export function createRace(canvas, opts = {}) {
  const ctx = canvas.getContext("2d", { alpha: true });
  const onEvent = typeof opts.onEvent === "function" ? opts.onEvent : null;
  const emit = (name, data) => { if (onEvent) onEvent(name, data); };

  // -- persistent best + ghost (localStorage, guarded) ---------------------
  let best = null; // {time, medal, ghost:[x0,y0,x1,y1,...]} at GHOST_HZ
  try {
    const raw = localStorage.getItem(BEST_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.time > 0 && Array.isArray(parsed.ghost))
        best = parsed;
    }
  } catch (e) { best = null; }
  function saveBest(time, medal, ghost, splits) {
    best = { time, medal, ghost };
    if (Array.isArray(splits) && splits.length) best.splits = splits;
    try { localStorage.setItem(BEST_KEY, JSON.stringify(best)); }
    catch (e) { /* private mode / quota: keep the in-memory best */ }
  }

  // -- per-run state --------------------------------------------------------
  let prevPhase = -1, prevSplit = 0, prevCountN = 0;
  let goUntil = 0;                 // wall-clock ms, GO! flash
  let splitPopup = null;           // {idx, delta, until}
  let recording = [], nextSampleT = 0, sawRaceStart = false;
  let finishHandled = false, finishIsBest = false;
  // Wave-2 race depth: this run's split deltas/times (pips + PB compare)
  // and the ghost-gap closing rate (m/s, EMA).
  let splitDeltas = [], splitTimes = [];
  let ghostGapPrev = null, ghostGapT = 0, ghostRate = 0;

  function resetRun() {
    recording = []; nextSampleT = 0; sawRaceStart = false;
    finishHandled = false; finishIsBest = false; splitPopup = null;
    splitDeltas = []; splitTimes = [];
    ghostGapPrev = null; ghostRate = 0;
  }

  // Ghost position at race time t (linear between 10 Hz samples), or null.
  function ghostAt(t) {
    if (!best || best.ghost.length < 2) return null;
    const f = clamp(t * GHOST_HZ, 0, best.ghost.length / 2 - 1);
    const i = Math.floor(f), k = f - i;
    const a = i * 2, b = Math.min(a + 2, best.ghost.length - 2);
    return [best.ghost[a] + (best.ghost[b] - best.ghost[a]) * k,
            best.ghost[a + 1] + (best.ghost[b + 1] - best.ghost[a + 1]) * k];
  }

  // -- primitives (hud.js glass style) --------------------------------------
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
  function circle(x, y, r) { ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2831853); }
  function text(str, x, y, size, weight, color, align, spacing, alpha = 1) {
    ctx.save(); ctx.globalAlpha = alpha;
    ctx.font = weight + " " + size + "px " + FONT;
    ctx.direction = "ltr"; ctx.textAlign = align || "center";
    ctx.textBaseline = "middle";
    if ("letterSpacing" in ctx) ctx.letterSpacing = (spacing || 0) + "px";
    ctx.fillStyle = "rgba(6,24,44,0.55)";
    ctx.fillText(str, x, y + Math.max(size * 0.06, 1));
    ctx.fillStyle = color; ctx.fillText(str, x, y);
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
    ctx.restore();
  }
  function pill(cx, y, w, h, alpha, border) {
    ctx.save(); ctx.globalAlpha = alpha;
    rr(cx - w / 2, y + 4, w, h, h / 2);
    ctx.fillStyle = "rgba(4,20,38,0.35)"; ctx.fill();
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, "rgba(22,62,98,0.72)");
    g.addColorStop(1, "rgba(7,28,52,0.82)");
    rr(cx - w / 2, y, w, h, h / 2); ctx.fillStyle = g; ctx.fill();
    rr(cx - w / 2 + 0.75, y + 0.75, w - 1.5, h - 1.5, h / 2);
    ctx.strokeStyle = border || "rgba(205,238,255,0.55)";
    ctx.lineWidth = 1.5; ctx.stroke();
    ctx.restore();
  }

  // -- sections -------------------------------------------------------------
  function clockGeom(w, h, u) {
    const margin = clamp(w / 30, 10, 28);
    const topBarH = clamp(u * 0.18, 48, 84) + clamp(h / 40, 18, 30) * 2.6;
    const pw = clamp(w * 0.44, 168, 250), ph = clamp(u * 0.13, 46, 62);
    return { cx: margin + 58 + pw / 2, y: topBarH + clamp(w / 45, 8, 16), pw, ph };
  }
  // Race clock pill, top-left under the HUD top bar (compass owns top-right).
  function clockPill(S, w, h, u, ghost) {
    const { cx, y, pw, ph } = clockGeom(w, h, u);
    pill(cx, y, pw, ph, 0.97);
    const big = clamp(pw / 8.2, 19, 28), small = clamp(pw / 17, 10, 14);
    text("RACE", cx - pw / 2 + 14, y + ph * 0.34, small, 800, "#ffd166",
      "left", 2);
    text(formatRaceTime(S[I.race_time_s]), cx + pw / 2 - 14, y + ph * 0.36,
      big, 800, "#ffffff", "right", 1);
    let line2;
    if (ghost) {
      const gapM = Math.round(ghost[1] - S[I.y]); // + = player ahead (north)
      line2 = "BEST " + formatRaceTime(best.time) + "  ·  GHOST " +
        (gapM >= 0 ? "+" : "") + gapM + "M";
      // Closing-rate trend: ▲ gaining on the ghost, ▼ losing ground.
      if (Math.abs(ghostRate) > 0.25)
        line2 += (ghostRate > 0 ? "  ▲" : "  ▼") +
          Math.abs(ghostRate).toFixed(1);
    } else if (best) {
      line2 = "BEST " + formatRaceTime(best.time) +
        "  ·  PAR " + formatRaceTime(S[I.par_time_s] || RACE_PAR_TOTAL_S, false);
    } else {
      line2 = "PAR " + formatRaceTime(S[I.par_time_s] || RACE_PAR_TOTAL_S, false) +
        "  ·  GOLD " + formatRaceTime(RACE_MEDAL_MAX_S[3], false);
    }
    text(line2, cx, y + ph * 0.74,
      line2.length > 30 ? small * 0.88 : small, 700, "#afe2fc", "center", 1);
  }

  // Next-split chip under the clock: metres to the next split line and the
  // live delta against interpolated par pace at the current position, so
  // the player knows whether they are gaining before the split banner.
  // Skipped when it would collide with the feedback combo pill (short
  // landscape viewports).
  function nextSplitChip(S, w, h, u) {
    const split = clamp(Math.round(S[I.split_idx]), 0, 6);
    if (split >= 6) return;
    const { cx, y, pw, ph } = clockGeom(w, h, u);
    const ch = clamp(u * 0.07, 26, 34), cy = y + ph + 6;
    if (cy + ch > h * 0.40 - 8) return;
    const nextY = RACE_SPLIT_Y[split];
    const prevY = split === 0 ? 0 : RACE_SPLIT_Y[split - 1];
    const prevPar = split === 0 ? 0 : RACE_SPLIT_PAR_S[split - 1];
    const frac = clamp((prevY - S[I.y]) / (prevY - nextY), 0, 1);
    const parAt = prevPar + frac * (RACE_SPLIT_PAR_S[split] - prevPar);
    const live = S[I.race_time_s] - parAt;
    const distM = Math.max(0, Math.round(S[I.y] - nextY));
    pill(cx, cy, pw, ch, 0.94,
      live <= 0 ? "rgba(125,255,154,0.65)" : "rgba(255,170,90,0.65)");
    text("NEXT " + RACE_SPLIT_NAME[split] + " " + distM + "M  ·  " +
      fmtDelta(live), cx, cy + ch / 2 + 0.5, clamp(pw / 17, 10, 14), 800,
      live <= 0 ? "#7dff9a" : "#ffb35c", "center", 1);
  }

  // Vertical progress strip, left edge: spawn bottom, sea top.
  function progressStrip(S, w, h, u, ghost) {
    const x = clamp(w / 30, 10, 28) + 7;
    const yTop = h * 0.30, yBot = h * 0.66;
    const mapY = (wy) => yBot + (clamp(wy, -352, 0) / -352) * (yTop - yBot);
    ctx.save();
    rr(x - 7, yTop - 16, 14, yBot - yTop + 32, 7);
    ctx.fillStyle = "rgba(7,28,52,0.55)"; ctx.fill();
    ctx.strokeStyle = "rgba(205,238,255,0.35)"; ctx.lineWidth = 1; ctx.stroke();
    // Track + zone-boundary ticks (split lines).
    ctx.beginPath(); ctx.moveTo(x, yBot); ctx.lineTo(x, yTop);
    ctx.strokeStyle = "rgba(140,219,255,0.5)"; ctx.lineWidth = 3;
    ctx.lineCap = "round"; ctx.stroke();
    ctx.fillStyle = "rgba(255,209,102,0.9)";
    for (let i = 0; i < RACE_SPLIT_Y.length - 1; i++)
      ctx.fillRect(x - 5, mapY(RACE_SPLIT_Y[i]) - 1, 10, 2);
    // Split-history pips at each segment midpoint: green = split taken
    // ahead of par, orange = behind, hollow = still to come.
    for (let i = 0; i < RACE_SPLIT_Y.length; i++) {
      const prevY = i === 0 ? 0 : RACE_SPLIT_Y[i - 1];
      const midY = mapY((prevY + RACE_SPLIT_Y[i]) / 2);
      circle(x, midY, 4);
      if (splitDeltas[i] !== undefined) {
        ctx.fillStyle = splitDeltas[i] <= 0 ? "#7dff9a" : "#ffb35c";
        ctx.fill();
        ctx.strokeStyle = "rgba(6,28,50,0.7)"; ctx.lineWidth = 1; ctx.stroke();
      } else {
        ctx.fillStyle = "rgba(10,40,66,0.85)"; ctx.fill();
        ctx.strokeStyle = "rgba(205,238,255,0.45)"; ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }
    // Sea cap.
    circle(x, yTop, 5); ctx.fillStyle = "#40d2ff"; ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.lineWidth = 1.2; ctx.stroke();
    // Ghost dot (hollow) under the player dot.
    if (ghost) {
      circle(x, mapY(ghost[1]), 6);
      ctx.fillStyle = "rgba(230,240,248,0.28)"; ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 2; ctx.stroke();
    }
    circle(x, mapY(S[I.y]), 6.5);
    const g = ctx.createRadialGradient(x - 2, mapY(S[I.y]) - 2, 1, x,
      mapY(S[I.y]), 7);
    g.addColorStop(0, "#eaf9ff"); g.addColorStop(0.45, "#6ecdfa");
    g.addColorStop(1, "#1d7fd6");
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.restore();
  }

  function countdown(S, w, h, u, now) {
    const t = S[I.countdown_t];
    const n = clamp(Math.floor(t) + 1, 1, 3); // 3,2,1 each a full second
    if (n !== prevCountN) { prevCountN = n; emit("race_count", { n }); }
    const frac = clamp(t - Math.floor(t), 0, 1); // 1 -> 0 within the second
    const pop = 1 + 0.35 * Math.pow(frac, 3);
    const alpha = clamp(frac / 0.18, 0, 1);
    ctx.save();
    const scrim = ctx.createRadialGradient(w / 2, h * 0.42, u * 0.08,
      w / 2, h * 0.42, u * 0.62);
    scrim.addColorStop(0, "rgba(5,22,42,0.42)");
    scrim.addColorStop(1, "rgba(5,22,42,0)");
    ctx.fillStyle = scrim; ctx.fillRect(0, 0, w, h);
    // Ring draining with the current second.
    circle(w / 2, h * 0.42, u * 0.21);
    ctx.strokeStyle = "rgba(255,255,255,0.22)"; ctx.lineWidth = 3; ctx.stroke();
    ctx.beginPath();
    ctx.arc(w / 2, h * 0.42, u * 0.21, -Math.PI / 2,
      -Math.PI / 2 + frac * 6.2831853);
    ctx.strokeStyle = "#ffd166"; ctx.lineWidth = 4; ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();
    text("RACE TO THE SEA", w / 2, h * 0.42 - u * 0.30,
      clamp(w / 30, 13, 22), 800, "#ffd68c", "center", 3, alpha);
    text(String(n), w / 2, h * 0.42 + u * 0.02,
      clamp(u * 0.30, 72, 190) * pop, 800, "#ffffff", "center", 0, alpha);
    text(best ? "BEST " + formatRaceTime(best.time) + "  ·  BEAT THE GHOST"
              : "PAR " + formatRaceTime(RACE_PAR_TOTAL_S, false) +
                "  ·  GOLD " + formatRaceTime(RACE_MEDAL_MAX_S[3], false),
      w / 2, h * 0.42 + u * 0.30, clamp(w / 34, 12, 19), 700, "#b4e2fc",
      "center", 2, alpha);
  }

  function goFlash(w, h, u, now) {
    const k = clamp((goUntil - now) / 800, 0, 1); // 1 -> 0
    const size = clamp(u * 0.24, 56, 150) * (1 + 0.25 * (1 - k));
    text("GO!", w / 2, h * 0.42, size, 800, "#7dff9a", "center", 2,
      Math.min(1, k / 0.35));
  }

  function splitBanner(w, h, u, now) {
    if (!splitPopup || now > splitPopup.until) return;
    const left = (splitPopup.until - now) / 3200; // 1 -> 0
    const alpha = Math.min(clamp((1 - left) / 0.08, 0, 1), clamp(left / 0.18, 0, 1));
    const idx = splitPopup.idx, d = splitPopup.delta;
    const pb = splitPopup.pbDelta;
    const pw = clamp(w * 0.72, 240, 380);
    let ph = clamp(u * 0.15, 54, 74);
    if (pb !== null && pb !== undefined) ph += clamp(pw / 24, 11, 15) * 1.35;
    const cx = w / 2, y = h * 0.27;
    pill(cx, y, pw, ph, 0.97 * alpha,
      d <= 0 ? "rgba(125,255,154," + 0.75 * alpha + ")"
             : "rgba(255,170,90," + 0.75 * alpha + ")");
    const big = clamp(pw / 13, 17, 26), small = clamp(pw / 24, 11, 15);
    text("SPLIT " + (idx + 1) + "/6 · " + RACE_SPLIT_NAME[idx], cx,
      y + ph * 0.32, small, 800, "#ffd166", "center", 2, alpha);
    const hasPb = pb !== null && pb !== undefined;
    text(fmtDelta(d) + (d <= 0 ? "  AHEAD OF PAR" : "  BEHIND PAR"), cx,
      y + (hasPb ? ph * 0.52 : ph * 0.68), big, 800,
      d <= 0 ? "#7dff9a" : "#ffb35c", "center", 1, alpha);
    // Personal-best split comparison (best run's split time, persisted).
    if (hasPb)
      text(fmtDelta(pb) + "  VS PB SPLIT", cx,
        y + ph - small * 0.85, small, 800,
        pb <= 0 ? "#8cdbff" : "#ffd1a8", "center", 1.5, alpha);
  }

  // Medal ribbon over the HUD ending panel (drawn after hud, top centre).
  function medalBanner(S, w, h, u) {
    const medal = clamp(Math.round(S[I.medal]), 0, 3);
    const t = S[I.race_time_s];
    const label = medal > 0 ? MEDAL_NAME[medal] + " MEDAL" : "FINISHED";
    const pw = clamp(w * 0.78, 260, 420), ph = clamp(u * 0.14, 50, 68);
    const cx = w / 2, y = clamp(h * 0.012, 6, 14);
    pill(cx, y, pw, ph, 0.98,
      medal > 0 ? MEDAL_COLOR[medal] : "rgba(205,238,255,0.55)");
    // Medallion: ribbons + disc.
    const mx = cx - pw / 2 + ph * 0.62, my = y + ph / 2, mr = ph * 0.30;
    ctx.save();
    ctx.fillStyle = "#2a7fff";
    ctx.beginPath();
    ctx.moveTo(mx - mr * 0.55, my - mr * 0.4);
    ctx.lineTo(mx - mr * 0.1, my - mr * 0.4);
    ctx.lineTo(mx - mr * 0.75, my + mr * 1.25);
    ctx.lineTo(mx - mr * 1.05, my + mr * 0.9);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#ffbe3c";
    ctx.beginPath();
    ctx.moveTo(mx + mr * 0.55, my - mr * 0.4);
    ctx.lineTo(mx + mr * 0.1, my - mr * 0.4);
    ctx.lineTo(mx + mr * 0.75, my + mr * 1.25);
    ctx.lineTo(mx + mr * 1.05, my + mr * 0.9);
    ctx.closePath(); ctx.fill();
    const g = ctx.createRadialGradient(mx - mr * 0.35, my - mr * 0.4,
      mr * 0.15, mx, my, mr);
    const base = medal > 0 ? MEDAL_COLOR[medal] : "#9fc6de";
    g.addColorStop(0, "#ffffff"); g.addColorStop(0.4, base);
    g.addColorStop(1, "rgba(90,60,10,0.9)");
    circle(mx, my, mr); ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.lineWidth = 1.5; ctx.stroke();
    circle(mx, my, mr * 0.68);
    ctx.strokeStyle = "rgba(90,60,10,0.45)"; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.restore();
    const big = clamp(pw / 15, 17, 26), small = clamp(pw / 26, 11, 15);
    text(label + "  ·  " + formatRaceTime(t), cx + ph * 0.45,
      y + ph * 0.34, big, 800,
      medal > 0 ? MEDAL_COLOR[medal] : "#ffffff", "center", 1);
    text(finishIsBest ? "NEW BEST TIME!"
        : best ? "BEST " + formatRaceTime(best.time) +
            "  ·  " + fmtDelta(t - best.time)
        : "PAR " + formatRaceTime(RACE_PAR_TOTAL_S, false),
      cx + ph * 0.45, y + ph * 0.72, small, 700, "#afe2fc", "center", 1);
  }

  function introBest(w, h, u) {
    if (!best) return;
    const pw = clamp(w * 0.66, 230, 360), ph = clamp(u * 0.09, 34, 46);
    pill(w / 2, clamp(h * 0.012, 6, 14), pw, ph, 0.95);
    text("BEST " + formatRaceTime(best.time) +
      (best.medal > 0 ? "  ·  " + MEDAL_NAME[clamp(best.medal, 0, 3)] : "") +
      "  ·  GOLD " + formatRaceTime(RACE_MEDAL_MAX_S[3], false),
      w / 2, clamp(h * 0.012, 6, 14) + ph / 2, clamp(pw / 22, 11, 16),
      800, "#ffd166", "center", 1);
  }

  // -- entry ----------------------------------------------------------------
  function draw(scene, w, h, dpr) {
    if (!scene || !(w > 0) || !(h > 0)) return;
    dpr = dpr > 0 ? dpr : 1;
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw; canvas.height = bh;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (typeof scene.length !== "number" || scene.length < 48) return;
    const S = scene, u = Math.min(w, h), now = performance.now();
    const state = Math.round(S[I.state]);
    const phase = clamp(Math.round(S[I.race_phase]), 0, 2);
    const split = clamp(Math.round(S[I.split_idx]), 0, 6);
    const raceT = S[I.race_time_s];

    // Transitions / bookkeeping (independent of what is drawn).
    if (phase === 0 && prevPhase !== 0) resetRun();
    if (phase === 1 && prevPhase === 0) {
      sawRaceStart = true; goUntil = now + 800; prevCountN = 0;
      emit("race_go", {});
    }
    if (phase === 1 && raceT < 1 && prevPhase !== 1) sawRaceStart = true;
    if (split > prevSplit && prevSplit >= 0 && sawRaceStart &&
        split - prevSplit === 1 && raceT > 2 && phase !== 0) {
      const idx = split - 1;
      splitDeltas[idx] = S[I.split_delta_s];
      splitTimes[idx] = raceT;
      const pbDelta = best && Array.isArray(best.splits) &&
        Number.isFinite(best.splits[idx]) ? raceT - best.splits[idx] : null;
      splitPopup = { idx, delta: S[I.split_delta_s], pbDelta,
                     until: now + 3200 };
      emit("race_split", { idx, delta: S[I.split_delta_s], pbDelta });
    }
    if (phase === 1 && sawRaceStart) {
      while (raceT >= nextSampleT &&
             recording.length / 2 < GHOST_MAX_SAMPLES) {
        recording.push(Math.round(S[I.x] * 100) / 100,
                       Math.round(S[I.y] * 100) / 100);
        nextSampleT += 1 / GHOST_HZ;
      }
      if (recording.length / 2 >= GHOST_MAX_SAMPLES) nextSampleT = Infinity;
    }
    if (phase === 2 && !finishHandled) {
      finishHandled = true;
      const medal = clamp(Math.round(S[I.medal]), 0, 3);
      // Only a run this session saw start, long enough to be real, can
      // become the best/ghost (QA teleports to the ending never save).
      if (sawRaceStart && raceT >= 60 && recording.length >= 200 &&
          (!best || raceT < best.time)) {
        saveBest(raceT, medal, recording.slice(), splitTimes.slice());
        finishIsBest = true;
      }
      emit("race_finish", { time: raceT, medal, isBest: finishIsBest });
      if (medal > 0) emit("race_medal", { medal, time: raceT });
    }
    prevPhase = phase; prevSplit = split;

    if (state === 0) { introBest(w, h, u); return; }
    if (state === 2 || phase === 2) { medalBanner(S, w, h, u); return; }
    // Playing (1) and paused (3): clock + strip; countdown/GO/split on top.
    const ghost = phase === 1 ? ghostAt(raceT) : null;
    // Ghost closing rate: sample the gap a few times a second, EMA-smooth.
    if (ghost && state === 1) {
      const gap = ghost[1] - S[I.y], dt = raceT - ghostGapT;
      if (ghostGapPrev !== null && dt > 0.2 && dt < 2) {
        const inst = clamp((gap - ghostGapPrev) / dt, -3, 3);
        ghostRate += (inst - ghostRate) * 0.35;
        ghostGapPrev = gap; ghostGapT = raceT;
      } else if (ghostGapPrev === null) {
        ghostGapPrev = gap; ghostGapT = raceT;
      }
    } else { ghostGapPrev = null; ghostRate = 0; }
    clockPill(S, w, h, u, ghost);
    if (phase === 1 && state === 1) nextSplitChip(S, w, h, u);
    progressStrip(S, w, h, u, ghost);
    if (state === 1 && phase === 0) countdown(S, w, h, u, now);
    else if (state === 1 && now < goUntil) goFlash(w, h, u, now);
    if (state === 1) splitBanner(w, h, u, now);
  }

  return {
    draw,
    getBest: () => best ? { time: best.time, medal: best.medal } : null,
    clearBest: () => {
      best = null;
      try { localStorage.removeItem(BEST_KEY); } catch (e) { /* ignore */ }
    },
  };
}
export default createRace;

// Drop World — HUD / story / controls overlay (WebGL2 rewrite, worker E).
//
// Blood is the brain; this module is only a painter. It reads the 40-float
// scene buffer from GL-CONTRACT.md and draws on a 2D canvas overlay stacked
// above the WebGL canvas (pointer-events: none on the overlay; input is the
// host's job and uses the same touch zones drawn here).
//
//   import { createHud } from "./gl/hud.js";
//   const hud = createHud(overlayCanvas);
//   hud.draw(scene, cssW, cssH, devicePixelRatio);   // every frame
//
// scene: Float32Array/array-like of 40 floats (contract indices), or an
// object with the contract field names. w/h are CSS pixels; the backing
// store is resized to w*dpr x h*dpr only when it changes, and all drawing
// happens in CSS-pixel space so text stays crisp at any DPR.
//
// Layout/semantics mirror main.blood (draw_hud / draw_compass /
// draw_controls / draw_intro / draw_zone_card / draw_ending / paused):
//   joystick base 23%w,84%h r=min(w,h)*0.145 · jump 82%w,84%h
//   r=min(w,h)*0.105 · pause 93%w,5.5%h · top bar inset below host corners
//   compass disc top-right below the bar, north-up, route to next puddle/sea
// All in-game text is English, copied verbatim from main.blood.

// ---- scene indices (GL-CONTRACT.md) --------------------------------------
const I = {
  x: 0, y: 1, vel_x: 2, vel_y: 3, yaw: 6, jump_z: 11, moisture: 14,
  dew_count: 15, dew_mask_lo: 16, dew_mask_hi: 17, zone: 18, state: 19,
  state_t: 20, time_s: 21, msg_id: 22, msg_t: 23, respawns: 30,
  finished_s: 31, joy_active: 32, joy_dx: 33, joy_dy: 34,
  // Water-current fields (128-float scene; guarded by length below).
  cur_strength: 94, riding: 95,
};
const FIELD = ["x", "y", "vel_x", "vel_y", "heading_x", "heading_y", "yaw",
  "pitch", "cam_yaw", "cam_pitch", "cam_speed", "jump_z", "wob", "lean",
  "moisture", "dew_count", "dew_mask_lo", "dew_mask_hi", "zone", "state",
  "state_t", "time_s", "msg_id", "msg_t", "splash_t", "hurt_t", "grow_t",
  "dew_anim_t", "dew_from_x", "dew_from_y", "respawns", "finished_s",
  "joy_active", "joy_dx_norm", "joy_dy_norm", "moving", "shade",
  "ground_kind", "walk", "check_idx"];

// ---- exact strings from main.blood ---------------------------------------
const ZONE_NAME = ["PLAIN", "DESERT", "FOREST", "HILLS", "BEACH", "SEA"];
const ZONE_CARD_NAME = ["THE GREEN PLAIN", "THE HOT DESERT", "THE SHADE FOREST",
  "THE WINDY HILLS", "THE QUIET BEACH", "THE SEA"];
const ZONE_CARD_HINT = ["FOLLOW THE DRY RIVER NORTH", "SHADE AND DEW KEEP YOU WET",
  "REST UNDER THE TREES", "CLIMB TOWARD THE SALT AIR",
  "ALMOST THERE, LITTLE DROP", "YOU MADE IT HOME"];
// hud_msg_text(id) -> [line1, line2]; checkpoint ids 10..14 built dynamically.
const MSG = {
  1: ["DESERT", "FIND SHADE AND DEW"],
  2: ["FOREST", "SHADE SLOWS THE DRYING"],
  3: ["HILLS", "WATCH YOUR STEP"],
  4: ["BEACH", "ALMOST THERE"],
  5: ["SEA", "YOU MADE IT"],
  90: ["YOU DRIED OUT", "BACK TO THE LAST PUDDLE"],
};
const INTRO_BODY = ["A LITTLE DROP WOKE UP", "FAR FROM THE SEA.",
  "THE RIVERBED IS DRY,", "BUT THE SEA CALLS", "FROM THE NORTH.",
  "FOLLOW THE RIVER.", "SIP DEW, REST IN PUDDLES,", "AND DO NOT DRY OUT!"];
const PUDDLE_Y = [-55, -135, -215, -295, -338];

const FONT = "'Avenir Next','Segoe UI',system-ui,-apple-system,'Helvetica Neue',Arial,sans-serif";
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const riverX = (y) => 18 * Math.sin(y * 0.018) + 10 * Math.sin(y * 0.007 + 1.7);

export function createHud(canvas) {
  const ctx = canvas.getContext("2d", { alpha: true });
  // Cached formatted strings / gradients: rebuilt only when inputs change,
  // so the steady-state frame allocates (almost) nothing.
  let cTimerS = -1, cTimer = "00:00", cPct = -1, cPctT = "100%",
    cDew = -1, cDewT = "DEW 0/36", cSeaM = -2, cSeaT = "", cMsgId = -1,
    cMsg1 = "", cMsg2 = "", cGradH = 0, gradPanel = null, gradScrim = null,
    cBarKey = -1, cBarCol = "#34a4f5";
  // Wave-2 HUD state: smoothed speed/flow gauge + moisture trend (EMA, so
  // neither readout jitters frame to frame).
  let smoothSpeed = 0, gaugeAlpha = 0, prevHudT = -1;
  let moistPrev = -1, moistRate = 0, cEtaKey = "", cEtaT = "";
  let cDistM = -1, cDistT = "";
  function updateTrends(S) {
    const t = S[I.time_s], dt = prevHudT >= 0 ? t - prevHudT : 0;
    const speed = Math.hypot(S[I.vel_x] || 0, S[I.vel_y] || 0);
    if (dt > 0.001 && dt < 0.5) {
      const k = dt / (dt + 0.18); // ~0.18 s smoothing for the gauge
      smoothSpeed += (speed - smoothSpeed) * k;
      const m = clamp(S[I.moisture], 0, 100);
      if (moistPrev >= 0) {
        const inst = clamp((m - moistPrev) / dt, -6, 25);
        moistRate += (inst - moistRate) * (dt / (dt + 1.1));
      }
      moistPrev = m;
    } else if (dt >= 0.5 || dt < 0) { // respawn / pause jump: reseed
      smoothSpeed = speed; moistPrev = clamp(S[I.moisture], 0, 100);
      moistRate = 0;
    }
    prevHudT = t;
  }

  // -- primitives -----------------------------------------------------------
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
  // Frosted-glass panel: soft drop shadow, deep-sea gradient, hairline
  // border, top sheen. `alpha` fades the whole panel (toasts/cards).
  function panel(x, y, w, h, rad, alpha, border) {
    ctx.save();
    ctx.globalAlpha = alpha;
    rr(x, y + 5, w, h, rad); ctx.fillStyle = "rgba(4,20,38,0.35)"; ctx.fill();
    rr(x, y, w, h, rad); ctx.fillStyle = gradPanel; ctx.fill();
    ctx.save(); rr(x, y, w, h, rad); ctx.clip();
    const sheen = ctx.createLinearGradient(x, y, x + w * 0.7, y + h);
    sheen.addColorStop(0, "rgba(190,230,255,0.20)");
    sheen.addColorStop(0.45, "rgba(190,230,255,0.04)");
    sheen.addColorStop(1, "rgba(190,230,255,0)");
    ctx.fillStyle = sheen; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.fillRect(x + rad, y + 0.75, w - rad * 2, 1);
    ctx.restore();
    rr(x + 0.75, y + 0.75, w - 1.5, h - 1.5, rad);
    ctx.strokeStyle = border || "rgba(205,238,255,0.55)";
    ctx.lineWidth = 1.5; ctx.stroke();
    ctx.restore();
  }
  function disc(x, y, r, alpha, fill) {
    ctx.save(); ctx.globalAlpha = alpha;
    circle(x, y + 4, r); ctx.fillStyle = "rgba(4,20,38,0.30)"; ctx.fill();
    const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.15, x, y, r);
    g.addColorStop(0, "rgba(140,205,245,0.34)");
    g.addColorStop(0.55, fill);
    g.addColorStop(1, "rgba(6,28,50,0.62)");
    circle(x, y, r); ctx.fillStyle = g; ctx.fill();
    circle(x, y, r - 0.75);
    ctx.strokeStyle = "rgba(230,248,255,0.72)"; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.restore();
  }
  // Glossy droplet icon (tip up), centred on (x, y), half-height r.
  function drop(x, y, r, color, eyes) {
    const g = ctx.createRadialGradient(x - r * 0.3, y + r * 0.15, r * 0.1, x, y + r * 0.2, r * 1.25);
    g.addColorStop(0, "#dff4ff"); g.addColorStop(0.35, color);
    g.addColorStop(1, "rgba(10,70,140,0.95)");
    ctx.beginPath();
    ctx.moveTo(x, y - r * 1.25);
    ctx.bezierCurveTo(x + r * 0.72, y - r * 0.35, x + r * 0.82, y + r * 0.1, x + r * 0.82, y + r * 0.38);
    ctx.arc(x, y + r * 0.38, r * 0.82, 0, Math.PI, false);
    ctx.bezierCurveTo(x - r * 0.82, y + r * 0.1, x - r * 0.72, y - r * 0.35, x, y - r * 1.25);
    ctx.fillStyle = g; ctx.fill();
    ctx.beginPath();
    ctx.ellipse(x - r * 0.32, y + r * 0.18, r * 0.16, r * 0.3, -0.5, 0, 6.2831853);
    ctx.fillStyle = "rgba(255,255,255,0.75)"; ctx.fill();
    if (eyes) {
      ctx.fillStyle = "#0c2642";
      circle(x - r * 0.3, y + r * 0.42, Math.max(r * 0.11, 1.4)); ctx.fill();
      circle(x + r * 0.3, y + r * 0.42, Math.max(r * 0.11, 1.4)); ctx.fill();
      ctx.strokeStyle = "#0c2642"; ctx.lineWidth = Math.max(r * 0.07, 1.2);
      ctx.lineCap = "round"; ctx.beginPath();
      ctx.arc(x, y + r * 0.5, r * 0.3, 0.35, Math.PI - 0.35); ctx.stroke();
    }
  }
  function text(str, x, y, size, weight, color, align, spacing) {
    ctx.font = weight + " " + size + "px " + FONT;
    ctx.direction = "ltr"; ctx.textAlign = align || "center"; ctx.textBaseline = "middle";
    if ("letterSpacing" in ctx) ctx.letterSpacing = (spacing || 0) + "px";
    ctx.fillStyle = "rgba(6,24,44,0.55)";
    ctx.fillText(str, x, y + Math.max(size * 0.06, 1));
    ctx.fillStyle = color; ctx.fillText(str, x, y);
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
  }
  // Largest size <= size whose text fits maxW (panel titles/body).
  function fit(str, size, weight, maxW, spacing) {
    ctx.font = weight + " " + size + "px " + FONT;
    const w = ctx.measureText(str).width + (spacing || 0) * str.length;
    return w > maxW ? Math.max(9, size * maxW / w) : size;
  }
  function hairline(cx, y, halfW, alpha) {
    const g = ctx.createLinearGradient(cx - halfW, y, cx + halfW, y);
    g.addColorStop(0, "rgba(140,219,255,0)");
    g.addColorStop(0.5, "rgba(140,219,255," + (0.85 * alpha) + ")");
    g.addColorStop(1, "rgba(140,219,255,0)");
    ctx.fillStyle = g; ctx.fillRect(cx - halfW, y - 0.75, halfW * 2, 1.5);
    circle(cx, y, 3); ctx.fillStyle = "rgba(190,235,255," + alpha + ")"; ctx.fill();
  }
  function tapPill(cx, y, str, size, stateT, maxW) {
    const s = fit(str, size, 800, maxW - 44, 2);
    ctx.font = "800 " + s + "px " + FONT;
    const w = ctx.measureText(str).width + 2 * str.length + 46, h = s * 2.15;
    const pulse = 0.5 + 0.5 * Math.sin(stateT * 3.6);
    rr(cx - w / 2, y, w, h, h / 2);
    const g = ctx.createLinearGradient(cx, y, cx, y + h);
    g.addColorStop(0, "rgba(255,222,150," + (0.92 + pulse * 0.08) + ")");
    g.addColorStop(1, "rgba(240,165,55,0.95)");
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = "rgba(255,248,225,0.9)"; ctx.lineWidth = 1.5; ctx.stroke();
    text(str, cx, y + h / 2 + 0.5, s, 800, "#4a2c05", "center", 2);
    return h;
  }
  function moistureColor(m, t) {
    // hud_moisture_color: blue >=50 -> orange -> red, white pulse below 25.
    const key = Math.round(m) * 8 + (m < 25 ? Math.round((0.5 + 0.5 * Math.sin(t * 9.4248)) * 7) : 0);
    if (key === cBarKey) return cBarCol;
    cBarKey = key;
    let r, g, b;
    if (m >= 50) { const k = (m - 50) / 50; r = 245 + (52 - 245) * k; g = 140 + (164 - 140) * k; b = 32 + (245 - 32) * k; }
    else { const k = m / 50; r = 232 + (245 - 232) * k; g = 48 + (140 - 48) * k; b = 40 + (32 - 40) * k; }
    if (m < 25) {
      const p = (0.5 + 0.5 * Math.sin(t * 9.4248)) * 0.38;
      r += (255 - r) * p; g += (255 - g) * p; b += (255 - b) * p;
    }
    return cBarCol = "rgb(" + (r | 0) + "," + (g | 0) + "," + (b | 0) + ")";
  }
  function fmtClock(totalS) { // fmt_time: MM:SS, capped 99:59
    const s = clamp(Math.floor(totalS) || 0, 0, 5999);
    if (s === cTimerS) return cTimer;
    cTimerS = s;
    const mm = (s / 60) | 0, ss = s - mm * 60;
    return cTimer = (mm < 10 ? "0" : "") + mm + ":" + (ss < 10 ? "0" : "") + ss;
  }

  // -- sections -------------------------------------------------------------
  function topBar(S, w, h, u) {
    const margin = clamp(w / 30, 10, 28), pad = clamp(w / 36, 9, 20);
    const top = clamp(u * 0.18, 48, 84);            // rhud_host_clear
    const barH = clamp(h / 40, 18, 30), gap = clamp(w / 60, 6, 12);
    const small = clamp(w / 46, 11, 16), big = clamp(w / 34, 15, 23);
    const x0 = margin, x1 = w - margin, panelH = pad * 2 + barH + gap + small * 1.25;
    panel(x0, top, x1 - x0, panelH, clamp(u * 0.035, 14, 22), 0.96);
    // Row 1: droplet + moisture capsule | timer.
    const m = clamp(S[I.moisture], 0, 100), col = moistureColor(m, S[I.time_s]);
    const barY = top + pad, iconR = Math.max(barH * 0.62, 9);
    drop(x0 + pad + iconR * 0.8, barY + barH / 2, iconR * 0.72, col, false);
    const barX = x0 + pad + iconR * 1.7, barX1 = x0 + (x1 - x0) * 0.58;
    rr(barX, barY, barX1 - barX, barH, barH / 2);
    ctx.fillStyle = "rgba(6,26,46,0.65)"; ctx.fill();
    ctx.save(); rr(barX, barY, barX1 - barX, barH, barH / 2); ctx.clip();
    if (m > 0.5) {
      const fw = (barX1 - barX) * m / 100;
      const g = ctx.createLinearGradient(barX, barY, barX, barY + barH);
      g.addColorStop(0, "rgba(255,255,255,0.55)");
      g.addColorStop(0.35, col); g.addColorStop(1, col);
      rr(barX, barY, Math.max(fw, barH), barH, barH / 2);
      ctx.fillStyle = g; ctx.fill();
      // moving gloss stripes inside the liquid
      ctx.fillStyle = "rgba(255,255,255,0.16)";
      const off = (S[I.time_s] * 26) % 34;
      for (let sx = barX - 34 + off; sx < barX + fw; sx += 34) {
        ctx.beginPath();
        ctx.moveTo(sx, barY + barH); ctx.lineTo(sx + 12, barY);
        ctx.lineTo(sx + 20, barY); ctx.lineTo(sx + 8, barY + barH);
        ctx.closePath(); ctx.fill();
      }
    }
    ctx.restore();
    rr(barX + 0.75, barY + 0.75, barX1 - barX - 1.5, barH - 1.5, barH / 2);
    ctx.strokeStyle = m < 25
      ? "rgba(255," + (90 + 120 * (0.5 + 0.5 * Math.sin(S[I.time_s] * 9.4248)) | 0) + ",80,0.95)"
      : "rgba(205,238,255,0.65)";
    ctx.lineWidth = 1.5; ctx.stroke();
    const pct = Math.round(m);
    if (pct !== cPct) { cPct = pct; cPctT = pct + "%"; }
    text(cPctT, (barX + barX1) / 2, barY + barH / 2 + 0.5,
      clamp(barH * 0.52, 10, 15), 800, "#ffffff");
    // Moisture trend: estimated seconds until dry at the current drain
    // rate, or a refill marker while soaking. Hidden when stable/full.
    if (barX1 - barX > 168) {
      let etaKey = "", etaCol = "#ffe1b3";
      if (moistRate < -0.12 && m > 1) {
        const eta = Math.ceil(m / -moistRate);
        if (eta < 180) etaKey = "DRY ~" + eta + "S";
      } else if (moistRate > 0.8 && m < 99) {
        etaKey = "+REFILL"; etaCol = "#bff3ff";
      }
      if (etaKey !== cEtaKey) { cEtaKey = etaKey; cEtaT = etaKey; }
      if (cEtaT) text(cEtaT, barX1 - 9, barY + barH / 2 + 0.5,
        clamp(barH * 0.42, 9, 12), 800, etaCol, "right", 0.5);
    }
    ctx.fillStyle = "rgba(255,255,255,0.18)";
    ctx.fillRect(barX1 + pad, top + pad, 1, panelH - pad * 2);
    text(fmtClock(S[I.time_s]), x1 - pad, barY + barH / 2 + 0.5, big, 800,
      "#ffffff", "right", 1);
    // Row 2: dew count, zone name, distance to the sea.
    const row2 = barY + barH + gap + small * 0.62;
    const dew = clamp(Math.round(S[I.dew_count]), 0, 36);
    if (dew !== cDew) { cDew = dew; cDewT = "DEW " + dew + "/36"; }
    drop(x0 + pad + small * 0.42, row2, small * 0.5, "#6ecdfa", false);
    text(cDewT, x0 + pad + small * 1.15, row2, small, 700, "#ffffff", "left", 1);
    ctx.font = "700 " + small + "px " + FONT;
    const zoneX = x0 + pad + small * 1.15 + ctx.measureText(cDewT).width + cDewT.length + pad;
    text(ZONE_NAME[clamp(Math.round(S[I.zone]), 0, 5)], zoneX, row2, small,
      700, "#afe2fc", "left", 2);
    const seaM = S[I.y] + 352 <= 0 ? 0 : Math.ceil(S[I.y] + 352);
    if (seaM !== cSeaM) { cSeaM = seaM; cSeaT = seaM <= 0 ? "THE SEA!" : "SEA " + seaM + "M"; }
    text(cSeaT, x1 - pad, row2, small, 700, "#afe2fc", "right", 1);
    return top + panelH;
  }

  function compass(S, w, h, u, barBottom) {
    const margin = clamp(w / 30, 10, 28);
    const r = clamp(u * 0.115, 36, 66);
    const cx = w - margin - r, cy = barBottom + clamp(w / 45, 8, 16) + r;
    const scale = r / 55; // px per metre, 55 m view radius (as Blood)
    // Next objective: first puddle ahead, else the sea (compass_target).
    let tx = riverX(-360), ty = -360, kind = 1;
    for (let i = 0; i < 5; i++) {
      if (PUDDLE_Y[i] < S[I.y] - 1) { tx = riverX(PUDDLE_Y[i]); ty = PUDDLE_Y[i]; kind = 0; break; }
    }
    disc(cx, cy, r, 0.96, "rgba(8,34,52,0.55)");
    ctx.save(); circle(cx, cy, r - 1.5); ctx.clip();
    // Sea band at the north edge when in view.
    const seaY = cy + (-345 - S[I.y]) * scale;
    if (seaY < cy + r) {
      const g = ctx.createLinearGradient(0, cy - r, 0, Math.max(seaY, cy - r + 1));
      g.addColorStop(0, "#1a60a4"); g.addColorStop(1, "#48a4d8");
      ctx.fillStyle = g; ctx.fillRect(cx - r, cy - r, r * 2, seaY - (cy - r));
      ctx.fillStyle = "rgba(235,250,255,0.9)";
      ctx.fillRect(cx - r, seaY - 1, r * 2, 2);
    }
    // Riverbed polyline (sandy bank + blue flow).
    for (let pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= 28; i++) {
        const wy = S[I.y] + 52 - i * 4;
        if (wy <= -346 || wy >= 30) { started = false; continue; }
        const px = cx + (riverX(wy) - S[I.x]) * scale, py = cy + (wy - S[I.y]) * scale;
        if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = pass === 0 ? "rgba(203,188,150,0.85)" : "rgba(96,172,216,0.95)";
      ctx.lineWidth = pass === 0 ? Math.max(4.4 * scale, 3) : Math.max(1.6 * scale, 1.2);
      ctx.lineJoin = ctx.lineCap = "round"; ctx.stroke();
    }
    // Marching-dash route to the objective, clamped to the disc.
    let ox = (tx - S[I.x]) * scale, oy = (ty - S[I.y]) * scale;
    const od = Math.hypot(ox, oy), lim = r - 12;
    if (od > lim && od > 0) { ox *= lim / od; oy *= lim / od; }
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + ox, cy + oy);
    ctx.strokeStyle = kind === 1 ? "rgba(140,225,255,0.95)" : "rgba(255,214,130,0.95)";
    ctx.lineWidth = 2.4; ctx.lineCap = "round";
    ctx.setLineDash([5, 6]); ctx.lineDashOffset = -S[I.time_s] * 22; ctx.stroke();
    ctx.setLineDash([]);
    // Uncollected dew nearby (mask lo = bits 0..17, hi = bits 18..35).
    ctx.fillStyle = "rgba(170,240,255,0.95)";
    const dewR = Math.max(r / 34, 1.8);
    for (let k = 0; k < 36; k++) {
      const mask = k < 18 ? S[I.dew_mask_lo] : S[I.dew_mask_hi];
      if (Math.floor(mask / Math.pow(2, k < 18 ? k : k - 18)) % 2 !== 0) continue;
      const dy = -12 - 9.5 * k;
      const dx = riverX(dy) + (k % 2 === 0 ? 1 : -1) * (3 + k % 4);
      const mx = cx + (dx - S[I.x]) * scale, my = cy + (dy - S[I.y]) * scale;
      if (Math.hypot(mx - cx, my - cy) < r - dewR - 1) { circle(mx, my, dewR); ctx.fill(); }
    }
    // Puddles; the next one halo-ringed and pulsing at the route's end.
    const pulse = 0.5 + 0.5 * Math.sin(S[I.time_s] * 4);
    for (let i = 0; i < 5; i++) {
      const py = PUDDLE_Y[i];
      if (kind === 0 && py === ty) continue;
      const mx = cx + (riverX(py) - S[I.x]) * scale, my = cy + (py - S[I.y]) * scale;
      if (Math.hypot(mx - cx, my - cy) < r - 4) {
        circle(mx, my, Math.max(r / 20, 2.6));
        ctx.fillStyle = "rgba(96,168,220,0.9)"; ctx.fill();
      }
    }
    const dotR = Math.max(r / 13, 4.5);
    circle(cx + ox, cy + oy, dotR + 4 + pulse * 4);
    ctx.strokeStyle = "rgba(255,230,170," + (0.55 - pulse * 0.25) + ")";
    ctx.lineWidth = 2; ctx.stroke();
    circle(cx + ox, cy + oy, dotR);
    ctx.fillStyle = kind === 1 ? "#40d2ff" : "#34a4f5"; ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.lineWidth = 1.2; ctx.stroke();
    circle(cx + ox - dotR / 3, cy + oy - dotR / 3, dotR / 3);
    ctx.fillStyle = "rgba(225,248,255,0.95)"; ctx.fill();
    // Objective distance tag pinned to the route dot (metres to the next
    // puddle, or to the sea), clamped inside the disc.
    {
      const distM = Math.round(Math.hypot(tx - S[I.x], ty - S[I.y]));
      if (distM !== cDistM) { cDistM = distM; cDistT = distM + "M"; }
      const tagS = clamp(r / 5.2, 9, 12), tagW = cDistT.length * tagS * 0.72 + 12;
      const tagX = clamp(cx + ox, cx - r + tagW / 2 + 3, cx + r - tagW / 2 - 3);
      let tagY = cy + oy - dotR - tagS * 0.95;
      if (tagY < cy - r + tagS) tagY = cy + oy + dotR + tagS * 0.95;
      rr(tagX - tagW / 2, tagY - tagS * 0.72, tagW, tagS * 1.44, tagS * 0.72);
      ctx.fillStyle = "rgba(6,28,50,0.78)"; ctx.fill();
      ctx.strokeStyle = kind === 1 ? "rgba(140,225,255,0.8)"
        : "rgba(255,214,130,0.8)";
      ctx.lineWidth = 1; ctx.stroke();
      text(cDistT, tagX, tagY + 0.5, tagS, 800, "#ffffff");
    }
    // Player arrow at centre, rotated by yaw (north-up map).
    const dirX = Math.sin(S[I.yaw]), dirY = -Math.cos(S[I.yaw]);
    const perX = Math.cos(S[I.yaw]), perY = Math.sin(S[I.yaw]);
    for (let pass = 0; pass < 2; pass++) {
      const grow = pass === 0 ? 2.6 : 0, lift = pass === 0 ? 1.8 : 0;
      ctx.beginPath();
      ctx.moveTo(cx + dirX * (r * 0.26 + grow), cy + dirY * (r * 0.26 + grow) + lift);
      ctx.lineTo(cx - dirX * (r * 0.16 + grow) + perX * (r * 0.15 + grow),
        cy - dirY * (r * 0.16 + grow) + perY * (r * 0.15 + grow) + lift);
      ctx.lineTo(cx - dirX * (r * 0.16 + grow) - perX * (r * 0.15 + grow),
        cy - dirY * (r * 0.16 + grow) - perY * (r * 0.15 + grow) + lift);
      ctx.closePath();
      ctx.fillStyle = pass === 0 ? "rgba(6,28,48,0.8)" : "#ffffff"; ctx.fill();
    }
    circle(cx, cy, Math.max(r / 18, 2.4)); ctx.fillStyle = "#34a4f5"; ctx.fill();
    ctx.restore();
    // Cardinal ticks + N/E/S/W, double ring on top.
    ctx.lineCap = "round";
    for (let k = 0; k < 12; k++) {
      const a = k / 12 * 6.2831853 - Math.PI / 2, card = k % 3 === 0;
      const outer = r - 5, inner = outer - (card ? r / 7 : r / 11);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
      ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
      ctx.strokeStyle = card ? "rgba(255,255,255,0.55)" : "rgba(255,255,255,0.22)";
      ctx.lineWidth = card ? 2 : 1.2; ctx.stroke();
    }
    const ls = clamp(r / 4.4, 10, 15), inset = r / 5.2;
    text("N", cx, cy - r + inset, ls, 800, "#ffd166");
    text("S", cx, cy + r - inset, ls, 700, "#cde8f8");
    text("E", cx + r - inset, cy, ls, 700, "#cde8f8");
    text("W", cx - r + inset, cy, ls, 700, "#cde8f8");
    circle(cx, cy, r - 3.5);
    ctx.strokeStyle = "rgba(255,255,255,0.16)"; ctx.lineWidth = 1; ctx.stroke();
    // Off-screen direction arrow toward the same target.
    const rel = Math.atan2(tx - S[I.x], -(ty - S[I.y])) - S[I.yaw];
    const relW = Math.atan2(Math.sin(rel), Math.cos(rel));
    const dist = Math.hypot(tx - S[I.x], ty - S[I.y]);
    if (Math.abs(relW) > 0.52 && dist > 6) {
      const size = u * 0.035, ring = u * 0.37 + Math.sin(S[I.time_s] * 5) * u * 0.008;
      const dX = Math.sin(relW), dY = -Math.cos(relW);
      const pX = Math.cos(relW), pY = Math.sin(relW);
      const ax = clamp(w / 2 + dX * ring, size + u * 0.03, w - size - u * 0.03);
      const ay = clamp(h * 0.44 + dY * ring, size + u * 0.14, h * 0.76);
      for (let pass = 0; pass < 2; pass++) {
        const s = pass === 0 ? size * 1.3 : size;
        ctx.beginPath();
        ctx.moveTo(ax + dX * s, ay + dY * s);
        ctx.lineTo(ax - dX * s * 0.7 + pX * s * 0.62, ay - dY * s * 0.7 + pY * s * 0.62);
        ctx.lineTo(ax - dX * s * 0.7 - pX * s * 0.62, ay - dY * s * 0.7 - pY * s * 0.62);
        ctx.closePath();
        ctx.fillStyle = pass === 0 ? "rgba(16,40,60,0.85)"
          : kind === 1 ? "#40d2ff" : "#ffbe3c";
        ctx.fill();
      }
    }
    return cy + r;
  }

  function controls(S, w, h, u) {
    // Virtual joystick, bottom left (base 23%w,84%h, r = min*0.145).
    const bx = w * 0.23, by = h * 0.84, r = u * 0.145;
    const active = S[I.joy_active] > 0.5;
    disc(bx, by, r, active ? 0.98 : 0.82, "rgba(10,46,54,0.42)");
    circle(bx, by, r * 0.72);
    ctx.strokeStyle = "rgba(255,255,255,0.18)"; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.lineCap = "round";
    for (let k = 0; k < 4; k++) {
      const a = k / 4 * 6.2831853 - Math.PI / 2;
      const outer = r - 7, inner = outer - Math.max(r / 7, 5);
      ctx.beginPath();
      ctx.moveTo(bx + Math.cos(a) * inner, by + Math.sin(a) * inner);
      ctx.lineTo(bx + Math.cos(a) * outer, by + Math.sin(a) * outer);
      ctx.strokeStyle = "rgba(255,255,255,0.32)"; ctx.lineWidth = 2.4; ctx.stroke();
    }
    // Knob: scene norm = (touch-base)/radius; clamp travel to r-knobR.
    const knobR = r * 0.42;
    let kx = bx, ky = by;
    if (active) {
      let dx = S[I.joy_dx] * r, dy = S[I.joy_dy] * r;
      const mag = Math.hypot(dx, dy), maxD = r - knobR;
      if (mag > maxD && mag > 0) { dx *= maxD / mag; dy *= maxD / mag; }
      kx += dx; ky += dy;
    }
    circle(kx, ky + 3, knobR); ctx.fillStyle = "rgba(4,20,38,0.35)"; ctx.fill();
    const kg = ctx.createRadialGradient(kx - knobR * 0.35, ky - knobR * 0.4, knobR * 0.1, kx, ky, knobR);
    kg.addColorStop(0, "#eaf9ff"); kg.addColorStop(0.4, "#8cdbff");
    kg.addColorStop(1, active ? "#1d7fd6" : "#3d8fc4");
    circle(kx, ky, knobR); ctx.fillStyle = kg; ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.8)"; ctx.lineWidth = 1.5; ctx.stroke();
    drop(kx, ky + knobR * 0.08, knobR * 0.42, "rgba(20,90,160,0.55)", false);
    // Jump button, bottom right (82%w,84%h, r = min*0.105).
    const jx = w * 0.82, jy = h * 0.84, jr = u * 0.105;
    const pressed = S[I.jump_z] > 0.02, jrD = pressed ? jr * 0.94 : jr;
    disc(jx, jy, jrD, pressed ? 1 : 0.82,
      pressed ? "rgba(38,132,205,0.72)" : "rgba(10,46,54,0.42)");
    circle(jx, jy, jrD * 0.76);
    ctx.strokeStyle = pressed ? "rgba(255,255,255,0.34)" : "rgba(255,255,255,0.18)";
    ctx.lineWidth = 1.2; ctx.stroke();
    const cs = Math.max(jr * 0.42, 7), cyy = jy - jr * 0.08;
    ctx.beginPath();
    ctx.moveTo(jx - cs * 0.72, cyy + cs * 0.42);
    ctx.lineTo(jx, cyy - cs * 0.55);
    ctx.lineTo(jx + cs * 0.72, cyy + cs * 0.42);
    ctx.strokeStyle = "#ffffff"; ctx.lineWidth = Math.max(jr * 0.13, 3.4);
    ctx.lineCap = ctx.lineJoin = "round"; ctx.stroke();
    text("JUMP", jx, jy + jr + clamp(u * 0.022, 9, 14),
      clamp(w / 42, 10, 15), 800, "#ffffff", "center", 2);
    // Pause button, top right (93%w,5.5%h); play triangle while paused.
    const pcx = w * 0.93, pcy = h * 0.055, pr = clamp(u * 0.05, 20, 30);
    disc(pcx, pcy, pr, 0.95, "rgba(10,40,60,0.5)");
    ctx.fillStyle = "#ffffff";
    if (Math.round(S[I.state]) === 3) {
      ctx.beginPath();
      ctx.moveTo(pcx - pr * 0.28, pcy - pr * 0.42);
      ctx.lineTo(pcx + pr * 0.48, pcy);
      ctx.lineTo(pcx - pr * 0.28, pcy + pr * 0.42);
      ctx.closePath(); ctx.fill();
    } else {
      const bw = Math.max(pr / 4.6, 3.4), bh = pr * 1.05;
      rr(pcx - bw * 1.55, pcy - bh / 2, bw, bh, bw / 2); ctx.fill();
      rr(pcx + bw * 0.55, pcy - bh / 2, bw, bh, bw / 2); ctx.fill();
    }
  }

  // Flow / speed gauge, bottom-centre between the touch controls. Shows
  // smoothed ground speed plus a 5-chevron current-strength meter while
  // riding the river (rapids read hotter); plain SPEED on land. Fades in
  // only while moving or in the current, so it never clutters rest.
  function flowGauge(S, w, h, u) {
    const hasCur = S.length > I.riding;
    const strength = hasCur ? clamp(S[I.cur_strength] || 0, 0, 1) : 0;
    const riding = hasCur && S[I.riding] > 0.5;
    const target = (riding || strength > 0.08 || smoothSpeed > 0.6) ? 1 : 0;
    gaugeAlpha += (target - gaugeAlpha) * 0.14;
    if (gaugeAlpha < 0.02) return;
    const pw = clamp(u * 0.32, 116, 168), ph = clamp(u * 0.11, 38, 48);
    const cx = w / 2, cy = Math.min(h * 0.905, h - ph / 2 - 6);
    const label = riding
      ? (strength > 0.66 ? "RAPIDS" : strength > 0.33 ? "CURRENT" : "FLOW")
      : "SPEED";
    const hot = riding && strength > 0.66;
    panel(cx - pw / 2, cy - ph / 2, pw, ph, ph / 2, 0.94 * gaugeAlpha,
      hot ? "rgba(255,190,90," + 0.85 * gaugeAlpha + ")"
          : "rgba(140,225,255," + 0.7 * gaugeAlpha + ")");
    ctx.save(); ctx.globalAlpha = gaugeAlpha;
    const size = clamp(pw / 11, 11, 15);
    text(label, cx - pw / 2 + 14, cy - ph * 0.18, size * 0.82, 800,
      hot ? "#ffd166" : "#afe2fc", "left", 1.5);
    text(smoothSpeed.toFixed(1) + " M/S", cx + pw / 2 - 14, cy - ph * 0.18,
      size, 800, "#ffffff", "right", 0.5);
    // Chevron meter: current strength while riding, speed fraction on land.
    const fill = Math.round((riding ? strength
      : clamp(smoothSpeed / 8, 0, 1)) * 5);
    const cw = pw / 9, chY = cy + ph * 0.24, chH = ph * 0.16;
    ctx.lineCap = ctx.lineJoin = "round";
    for (let k = 0; k < 5; k++) {
      const x = cx + (k - 2) * cw * 1.35;
      ctx.beginPath();
      ctx.moveTo(x - cw * 0.42, chY + chH);
      ctx.lineTo(x, chY - chH);
      ctx.lineTo(x + cw * 0.42, chY + chH);
      ctx.strokeStyle = k < fill
        ? (hot ? "#ffb35c" : "#6ecdfa") : "rgba(255,255,255,0.20)";
      ctx.lineWidth = Math.max(ph * 0.07, 2.4); ctx.stroke();
    }
    ctx.restore();
  }

  function toast(S, w, compassBottom) {
    const id = Math.round(S[I.msg_id]);
    if (S[I.msg_t] <= 0 || id === 0) return;
    if (id !== cMsgId) {
      cMsgId = id;
      if (id >= 10 && id <= 14) { cMsg1 = "CHECKPOINT " + (id - 9) + "/5"; cMsg2 = "MOISTURE RESTORED"; }
      else if (MSG[id]) { cMsg1 = MSG[id][0]; cMsg2 = MSG[id][1]; }
      else { cMsg1 = ""; cMsg2 = ""; }
    }
    if (!cMsg1) return;
    const fade = clamp(S[I.msg_t] / 0.4, 0, 1);
    const big = clamp(w / 34, 15, 23), small = clamp(w / 46, 11, 16);
    const pad = clamp(w / 36, 9, 20);
    ctx.font = "800 " + big + "px " + FONT;
    const need = Math.max(ctx.measureText(cMsg1).width + cMsg1.length * 2,
      ctx.measureText(cMsg2).width * small / big + cMsg2.length * 1.5) + pad * 3;
    const tw = Math.min(need, w - 24), th = pad * 1.5 + big + small * 1.5;
    const tx = (w - tw) / 2, ty = compassBottom + clamp(w / 60, 6, 12) + (1 - fade) * 10;
    panel(tx, ty, tw, th, clamp(th * 0.32, 12, 20), 0.97 * fade,
      "rgba(255,209,102," + (0.35 + 0.55 * fade) + ")");
    ctx.save(); ctx.globalAlpha = fade;
    text(cMsg1, w / 2, ty + pad * 0.75 + big * 0.55, big, 800, "#ffffff", "center", 2);
    text(cMsg2, w / 2, ty + pad * 0.75 + big + small * 0.95, small, 700, "#afe2fc", "center", 1.5);
    ctx.restore();
  }

  // Lower-third cinematic zone card. Blood keys it to state_t in [0,3.2)
  // (reset on zone entry, when msg_id=zone and msg_t=2.8 are also set);
  // the msg_t>0 zone-entry case is honoured too so either signal shows it.
  function zoneCard(S, w, h, u) {
    const id = Math.round(S[I.msg_id]);
    let fade = 0;
    if (S[I.state_t] >= 0 && S[I.state_t] < 3.2)
      fade = Math.min(clamp(S[I.state_t] / 0.35, 0, 1), clamp((3.2 - S[I.state_t]) / 0.6, 0, 1));
    if (S[I.msg_t] > 0 && id >= 1 && id <= 5)
      fade = Math.max(fade, clamp(S[I.msg_t] / 0.4, 0, 1) * clamp((3.2 - (2.8 - S[I.msg_t])) / 0.6, 0, 1));
    if (fade <= 0.01) return;
    const zone = clamp(Math.round(S[I.zone]), 0, 5);
    const margin = clamp(w / 16, 14, 40), pad = clamp(w / 24, 12, 24);
    const pw = Math.min(w - margin * 2, 640), x0 = (w - pw) / 2;
    const labelS = clamp(w / 52, 10, 14);
    const nameS = fit(ZONE_CARD_NAME[zone], clamp(w / 17, 24, 44), 800, pw - pad * 2, 3);
    const hintS = fit(ZONE_CARD_HINT[zone], clamp(w / 42, 12, 17), 700, pw - pad * 2, 2);
    const ph = pad * 2 + labelS + nameS * 1.35 + hintS * 1.6;
    const y0 = h * 0.60 + (1 - clamp(S[I.state_t] / 0.35, 0, 1)) * 12;
    panel(x0, y0, pw, ph, clamp(u * 0.04, 16, 26), 0.94 * fade,
      "rgba(255,209,102," + (0.3 + 0.6 * fade) + ")");
    ctx.save(); ctx.globalAlpha = fade;
    let y = y0 + pad + labelS * 0.55;
    text("ZONE " + (zone + 1) + " / 6", w / 2, y, labelS, 800, "#ffd166", "center", 3);
    y += labelS * 0.7 + nameS * 0.68;
    text(ZONE_CARD_NAME[zone], w / 2, y, nameS, 800, "#ffffff", "center", 3);
    y += nameS * 0.72;
    hairline(w / 2, y, pw * 0.30, fade);
    y += hintS * 0.95;
    text(ZONE_CARD_HINT[zone], w / 2, y, hintS, 700, "#b4e2fc", "center", 2);
    ctx.restore();
  }

  function storyPanel(w, h, contentH, border) {
    ctx.fillStyle = gradScrim; ctx.fillRect(0, 0, w, h);
    const margin = clamp(w / 16, 14, 40), pad = clamp(w / 16, 16, 38);
    const pw = Math.min(w - margin * 2, 620), x0 = (w - pw) / 2;
    const ph = Math.min(contentH + pad * 2, h - 24);
    const y0 = Math.max(12, Math.min(clamp(Math.min(w, h) * 0.18, 48, 84),
      (h - ph) / 2));
    panel(x0, y0, pw, ph, clamp(Math.min(w, h) * 0.05, 20, 32), 0.98, border);
    // gold corner studs (story_panel)
    ctx.fillStyle = "#ffd166";
    const s = 4.5, inset = 18;
    circle(x0 + inset, y0 + inset, s); ctx.fill();
    circle(x0 + pw - inset, y0 + inset, s); ctx.fill();
    circle(x0 + inset, y0 + ph - inset, s); ctx.fill();
    circle(x0 + pw - inset, y0 + ph - inset, s); ctx.fill();
    return { x0, y0, pw, ph, pad, cx: w / 2 };
  }

  function intro(S, w, h, u) {
    const titleS0 = clamp(w / 15, 30, 58), subS0 = clamp(w / 40, 13, 19);
    const bodyS0 = clamp(w / 42, 13, 18), hintS0 = clamp(w / 46, 11, 15);
    const iconR = clamp(Math.min(w * 0.058, h / 28), 16, 46);
    const gap = clamp(h / 60, 10, 20), lineH = bodyS0 * 1.55;
    const contentH = iconR * 2.3 + gap + titleS0 * 1.15 + subS0 * 1.5 + gap
      + lineH * 8 + gap + hintS0 * 2.9 + gap + subS0 * 2.3;
    const P = storyPanel(w, h, contentH, "rgba(205,238,255,0.6)");
    const inner = P.pw - P.pad * 2;
    let y = P.y0 + P.pad;
    drop(P.cx, y + iconR * 1.05, iconR * 0.92, "#40affa", true);
    y += iconR * 2.3 + gap * 0.6;
    const titleS = fit("DROP WORLD", titleS0, 800, inner, 4);
    text("DROP WORLD", P.cx, y + titleS * 0.55, titleS, 800, "#f4faff", "center", 4);
    y += titleS * 1.18;
    const subS = fit("JOURNEY TO THE SEA", subS0, 800, inner, 3);
    text("JOURNEY TO THE SEA", P.cx, y + subS * 0.55, subS, 800, "#ffd68c", "center", 3);
    y += subS * 1.5 + gap * 0.4;
    hairline(P.cx, y, P.pw * 0.34, 0.9);
    y += gap * 0.75;
    const bodyS = fit("SIP DEW, REST IN PUDDLES,", bodyS0, 600, inner, 1);
    for (let i = 0; i < 8; i++) {
      text(INTRO_BODY[i], P.cx, y + bodyS * 0.55, bodyS, 600, "#e8f4fc", "center", 1);
      y += lineH * bodyS / bodyS0;
    }
    y += gap * 0.35;
    hairline(P.cx, y, P.pw * 0.34, 0.9);
    y += gap * 0.75;
    const hintS = fit("RIGHT THUMB: LOOK AROUND", hintS0, 700, inner, 1.5);
    text("LEFT THUMB: WALK", P.cx, y + hintS * 0.55, hintS, 700, "#aad6f0", "center", 1.5);
    y += hintS * 1.5;
    text("RIGHT THUMB: LOOK AROUND", P.cx, y + hintS * 0.55, hintS, 700, "#aad6f0", "center", 1.5);
    y += hintS * 1.5 + gap * 0.6;
    tapPill(P.cx, y, "TAP TO START", subS0, S[I.state_t], inner);
  }

  function ending(S, w, h, u) {
    const titleS0 = clamp(w / 16, 28, 52), subS0 = clamp(w / 42, 12, 17);
    const statS = clamp(w / 40, 13, 19), rowH = statS * 1.9;
    const iconR = clamp(Math.min(w * 0.058, h / 28), 16, 46);
    const gap = clamp(h / 60, 10, 20), waveH = clamp(w / 24, 14, 28);
    const contentH = iconR * 2.3 + gap + titleS0 * 2.3 + subS0 * 1.6 + gap
      + rowH * 4 + gap + waveH + gap + subS0 * 2.3;
    const P = storyPanel(w, h, contentH, "rgba(255,226,170,0.75)");
    const inner = P.pw - P.pad * 2;
    let y = P.y0 + P.pad;
    drop(P.cx, y + iconR * 1.05, iconR * 0.92, "#40befa", true);
    y += iconR * 2.3 + gap * 0.6;
    const titleS = fit("YOU REACHED", titleS0, 800, inner, 3);
    text("YOU REACHED", P.cx, y + titleS * 0.55, titleS, 800, "#ffffff", "center", 3);
    y += titleS * 1.15;
    text("THE SEA!", P.cx, y + titleS * 0.55, titleS, 800, "#ffffff", "center", 3);
    y += titleS * 1.2;
    const subS = fit("THE LITTLE DROP IS HOME.", subS0, 800, inner, 2);
    text("THE LITTLE DROP IS HOME.", P.cx, y + subS * 0.55, subS, 800, "#ffd68c", "center", 2);
    y += subS * 1.6 + gap * 0.3;
    hairline(P.cx, y, P.pw * 0.34, 0.9);
    y += gap * 0.7;
    // Stats: TIME m:ss (finished_s, fallback time_s) / DEW DROPS /
    // RESPAWNS / MOISTURE LEFT n% — labels & formats as draw_ending.
    const totalS = S[I.finished_s] > 0 ? S[I.finished_s] : S[I.time_s];
    const mins = Math.floor(Math.max(totalS, 0) / 60);
    const secs = Math.floor(Math.max(totalS, 0)) - mins * 60;
    const rows = [
      ["TIME", mins + ":" + (secs < 10 ? "0" : "") + secs],
      ["DEW DROPS", String(clamp(Math.round(S[I.dew_count]), 0, 36))],
      ["RESPAWNS", String(Math.max(Math.round(S[I.respawns]), 0))],
      ["MOISTURE LEFT", clamp(Math.round(S[I.moisture]), 0, 100) + "%"],
    ];
    for (let i = 0; i < 4; i++) {
      text(rows[i][0], P.x0 + P.pad, y + statS * 0.55, statS, 700, "#a0cdeb", "left", 2);
      text(rows[i][1], P.x0 + P.pw - P.pad, y + statS * 0.55, statS, 800, "#ffffff", "right", 1);
      y += rowH;
      if (i < 3) {
        ctx.fillStyle = "rgba(255,255,255,0.14)";
        ctx.fillRect(P.x0 + P.pad, y - rowH * 0.32, inner, 1);
      }
    }
    y += gap * 0.3;
    // Animated wave line (rhud_wave_line, phase = state_t).
    ctx.beginPath();
    for (let x = P.x0 + P.pad; x <= P.x0 + P.pw - P.pad; x += 4) {
      const wy = y + waveH / 3 + Math.sin(x * 0.045 + S[I.state_t] * 2.4) * waveH * 0.22;
      if (x === P.x0 + P.pad) ctx.moveTo(x, wy); else ctx.lineTo(x, wy);
    }
    ctx.strokeStyle = "rgba(96,190,250,0.9)";
    ctx.lineWidth = Math.max(waveH / 6, 2.4); ctx.lineCap = "round"; ctx.stroke();
    y += waveH + gap * 0.7;
    tapPill(P.cx, y, "TAP TO PLAY AGAIN", subS0, S[I.state_t], inner);
  }

  function paused(w, h, u) {
    ctx.fillStyle = "rgba(6,24,44,0.42)"; ctx.fillRect(0, 0, w, h);
    const r = u / 3;
    disc(w / 2, h / 2, r, 0.9, "rgba(8,32,56,0.55)");
    const big = clamp(w / 18, 26, 48), small = clamp(w / 44, 12, 17);
    text("PAUSED", w / 2, h / 2 - small * 0.9, fit("PAUSED", big, 800, r * 1.7, 4),
      800, "#ffffff", "center", 4);
    text("TAP TO CONTINUE", w / 2, h / 2 + big * 0.62,
      fit("TAP TO CONTINUE", small, 700, r * 1.7, 2), 700, "#bee6ff", "center", 2);
  }

  // -- entry ----------------------------------------------------------------
  const objScene = new Float32Array(40); // reused when scene is an object
  function draw(scene, w, h, dpr) {
    if (!scene || !(w > 0) || !(h > 0)) return;
    dpr = dpr > 0 ? dpr : 1;
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw; canvas.height = bh;
    }
    let S = scene;
    if (typeof scene.length !== "number") { // object form -> contract order
      for (let i = 0; i < 40; i++) objScene[i] = +scene[FIELD[i]] || 0;
      S = objScene;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (bh !== cGradH) { // height-keyed cached gradients
      cGradH = bh;
      gradPanel = ctx.createLinearGradient(0, 0, 0, h);
      gradPanel.addColorStop(0, "rgba(22,62,98,0.66)");
      gradPanel.addColorStop(0.5, "rgba(12,42,72,0.70)");
      gradPanel.addColorStop(1, "rgba(7,28,52,0.78)");
      gradScrim = ctx.createRadialGradient(w / 2, h * 0.42, Math.min(w, h) * 0.2,
        w / 2, h * 0.5, Math.max(w, h) * 0.75);
      gradScrim.addColorStop(0, "rgba(8,32,56,0.18)");
      gradScrim.addColorStop(1, "rgba(5,22,42,0.58)");
    }
    const u = Math.min(w, h), state = Math.round(S[I.state]);
    if (state === 0) { intro(S, w, h, u); return; }
    if (state === 2) { ending(S, w, h, u); return; }
    // Playing (1) and paused (3) share HUD + compass + controls.
    if (state === 1) updateTrends(S);
    const barBottom = topBar(S, w, h, u);
    const compassBottom = compass(S, w, h, u, barBottom);
    controls(S, w, h, u);
    if (state === 1) {
      flowGauge(S, w, h, u);
      toast(S, w, compassBottom); zoneCard(S, w, h, u);
    }
    if (state === 3) paused(w, h, u);
  }
  return { draw };
}
export default createHud;

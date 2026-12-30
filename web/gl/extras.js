// Drop World — extras / delight wave (self-initialising, injects own CSS+DOM).
// Owns ONLY this file. Reads window.__dwState {st,zone,dew,chk,resp,px,py,time}
// (st:0 intro,1 playing,2 finished,3 paused; zone 0..5) and the dw:state /
// dw:finish events from the coordinator hook. No network calls. English only.
// Buttons live in the top-right column (photo at top:226px) so the joystick
// (bottom-left) and jump button (bottom-right) are never blocked.

const VERSION = "1.1";
const PAR_S = 300; // par time: finish in 5:00 or faster
const reducedMotion = () =>
  window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const ZONES = [
  { name: "Green Plain",  tip: "Follow the dry river north, little drop." },
  { name: "Dry Desert",   tip: "Shade and dew keep you wet out here." },
  { name: "Pine Forest",  tip: "Rest under the trees — shade slows the drying." },
  { name: "Rocky Hills",  tip: "Climb toward the salt air, and watch your step." },
  { name: "Sandy Beach",  tip: "Almost there — can you hear the waves?" },
  { name: "The Sea",      tip: "You made it home." },
];

const TIPS = [
  "Tip: sip dew and rest in puddles to stay wet.",
  "Tip: shade slows down drying in the desert.",
  "Tip: follow the dry riverbed — it leads to the sea.",
  "Tip: five secret spots hide off the river path. Can you find them?",
  "Tip: tap the camera button for photo mode and a souvenir screenshot.",
  "Tip: finish in 5:00 or faster to beat par.",
  "Tip: jump to hop over rocks and dry, cracked ground.",
  "Tip: there may be a rainbow hiding in the arrow keys…",
];

// Hidden spots, deliberately off the river line (river |x| <= 28, north = -y).
const SECRETS = [
  { id: "dewdrop-hollow",  name: "Dewdrop Hollow",  zone: "Green Plain",  x: 24,  y: -30,  r: 6 },
  { id: "sunbaked-spiral", name: "Sunbaked Spiral", zone: "Dry Desert",   x: -26, y: -100, r: 6 },
  { id: "whispering-pines",name: "Whispering Pines",zone: "Pine Forest",  x: 28,  y: -180, r: 6 },
  { id: "windy-lookout",   name: "Windy Lookout",   zone: "Rocky Hills",  x: -28, y: -260, r: 6 },
  { id: "shell-cove",      name: "Shell Cove",      zone: "Sandy Beach",  x: 22,  y: -322, r: 6 },
];

const RESPAWN_CHEERS = {
  1: "Ouch — back to the last puddle. Shake it off, little drop!",
  3: "Three splashes down, still rolling. The sea believes in you.",
  5: "Five respawns and counting — every drop finds its way eventually.",
  8: "Eight! Stubborn little droplet. Shade and dew are your friends.",
  12: "Twelve respawns — that's not failure, that's a very scenic route.",
  20: "Twenty respawns. Legendary persistence. The sea is getting closer.",
};

// ---- tiny storage helpers (own dw_ keys; DropMeta used opportunistically) --
function loadJSON(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; }
  catch { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}
function metaUnlock(id) {
  try { if (window.DropMeta && window.DropMeta.unlock) window.DropMeta.unlock(id); } catch { /* optional */ }
}

function todayKey() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") +
    "-" + String(d.getDate()).padStart(2, "0");
}
function loadGoals() {
  const g = loadJSON("dw_extras_goals_v1", null);
  if (!g || g.date !== todayKey())
    return { date: todayKey(), finished: false, dewBest: 0, beatPar: false };
  return g;
}

function greeting() {
  const h = new Date().getHours();
  if (h < 5)  return "Up late, little droplet? The sea is still awake.";
  if (h < 12) return "Good morning, little droplet!";
  if (h < 17) return "Good afternoon, little droplet!";
  if (h < 21) return "Good evening, little droplet!";
  return "Good night, little droplet — mind the dry patches.";
}

const fmtTime = (s) => Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");

// Wave 2: a date-seeded droplet fortune for the intro card — the same
// fortune all day, a new one tomorrow (distinct from the tips ticker).
const FORTUNES = [
  "A puddle you almost skipped holds today's luck.",
  "The desert wind is secretly rooting for you.",
  "Someone will ask how you got so fast. Smile mysteriously.",
  "Shade today, glory at the shoreline.",
  "Your next respawn is just a scenic detour in disguise.",
  "The river remembers every drop that believed.",
  "A secret spot is closer than it looks. Wander a little.",
  "Dew gathered early makes the hills feel smaller.",
  "The sea has already saved you a wave.",
  "Slow through the pines, swift across the sand.",
  "Today favours brave little jumps.",
  "Your reflection in the water looks determined.",
];
function dailyFortune() {
  const key = todayKey();
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return FORTUNES[h % FORTUNES.length];
}

// Wave 2: photo-mode filters, cycled from the photo bar and baked
// into the captured PNG (CSS for preview, ctx.filter for the file).
const PHOTO_FILTERS = [
  { name: "Original", css: "none" },
  { name: "Vivid", css: "saturate(1.55) contrast(1.12)" },
  { name: "Golden", css: "sepia(.45) saturate(1.35) hue-rotate(-12deg) brightness(1.05)" },
  { name: "Mono", css: "grayscale(1) contrast(1.15)" },
];

function init() {
  if (window.__dwExtras) return;
  window.__dwExtras = true;

  // ---- CSS ---------------------------------------------------------------
  const style = document.createElement("style");
  style.textContent = `
  .dwx-glass{background:var(--glass-bg,linear-gradient(145deg,rgba(255,255,255,.26),rgba(10,40,66,.5)));
    border:1px solid var(--glass-border,rgba(190,230,255,.55));color:#fff;
    box-shadow:var(--glass-shadow,0 6px 18px rgba(4,28,24,.35));
    text-shadow:0 1px 3px rgba(0,40,80,.55);
    font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
  #dwx-photo-btn{position:fixed;z-index:15;top:226px;width:44px;height:44px;border-radius:50%;
    left:calc(var(--game-left,0px) + var(--game-w,100vw) - 56px);
    font-size:19px;padding:0;cursor:pointer;display:flex;align-items:center;justify-content:center;
    touch-action:manipulation;-webkit-tap-highlight-color:transparent;transition:transform .12s}
  #dwx-photo-btn:active{transform:scale(.94)}
  #dwx-photo-btn:focus-visible,#dwx-photo-bar button:focus-visible{outline:3px solid #ffd166;outline-offset:2px}
  #dwx-photo-bar{position:fixed;z-index:16;left:50%;transform:translateX(-50%);
    bottom:calc(18px + env(safe-area-inset-bottom));display:none;gap:10px;padding:8px;border-radius:999px}
  body.dwx-photo #dwx-photo-bar{display:flex}
  #dwx-photo-bar button{border:1px solid rgba(190,230,255,.55);border-radius:999px;cursor:pointer;
    background:rgba(10,40,66,.55);color:#fff;font:inherit;font-size:14px;font-weight:700;
    padding:9px 18px;touch-action:manipulation}
  body.dwx-photo #hud,body.dwx-photo .ctl,body.dwx-photo #hudCanvas,
  body.dwx-photo #fxCanvas,body.dwx-photo #raceCanvas,body.dwx-photo #dwx-photo-btn,
  body.dwx-photo .dwx-intro-only,body.dwx-photo #dwx-toasts{opacity:0 !important;pointer-events:none !important}
  #hudCanvas,#fxCanvas,#raceCanvas{transition:opacity .25s}
  #dwx-toasts{position:fixed;z-index:18;top:calc(112px + env(safe-area-inset-top));left:50%;
    transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:8px;
    pointer-events:none;width:min(92vw,440px)}
  .dwx-toast{border-radius:16px;padding:9px 16px;font-size:14px;font-weight:600;text-align:center;
    opacity:0;transform:translateY(-8px);transition:opacity .3s,transform .3s;max-width:100%;box-sizing:border-box}
  .dwx-toast.show{opacity:1;transform:none}
  .dwx-toast.zone{padding:12px 22px}
  .dwx-toast.zone b{display:block;font-size:19px;letter-spacing:.02em}
  .dwx-toast.zone span{font-size:13px;font-weight:500;opacity:.94}
  #dwx-confetti{position:fixed;inset:0;z-index:17;pointer-events:none}
  .dwx-intro-only{transition:opacity .4s}
  body:not(.dwx-intro) .dwx-intro-only{opacity:0;pointer-events:none !important}
  #dwx-greeting{position:fixed;z-index:12;top:calc(60px + env(safe-area-inset-top));left:50%;
    transform:translateX(-50%);border-radius:999px;padding:7px 16px;font-size:13.5px;font-weight:600;
    white-space:nowrap;max-width:94vw;overflow:hidden;text-overflow:ellipsis;pointer-events:none}
  #dwx-ticker{position:fixed;z-index:12;bottom:calc(36px + env(safe-area-inset-bottom));left:50%;
    transform:translateX(-50%);border-radius:999px;padding:8px 18px;font-size:13px;font-weight:500;
    text-align:center;width:max-content;max-width:min(92vw,520px);box-sizing:border-box;pointer-events:none}
  #dwx-ticker span{display:inline-block;transition:opacity .45s}
  #dwx-ticker span.fade{opacity:0}
  #dwx-card{position:fixed;z-index:12;top:calc(104px + env(safe-area-inset-top));
    left:calc(var(--game-left,0px) + 12px);width:196px;max-width:52vw;border-radius:18px;
    padding:11px 13px;font-size:12.5px;line-height:1.45;pointer-events:none;box-sizing:border-box}
  #dwx-card h3{margin:0 0 6px;font-size:12px;letter-spacing:.09em;text-transform:uppercase;opacity:.92}
  #dwx-card h3:not(:first-child){margin-top:10px}
  #dwx-card .row{display:flex;gap:7px;align-items:baseline}
  #dwx-card .box{flex:none;width:15px;height:15px;border-radius:5px;border:1.5px solid rgba(255,255,255,.75);
    display:inline-flex;align-items:center;justify-content:center;font-size:11px;transform:translateY(2px)}
  #dwx-card .done .box{background:#2fae5f;border-color:#bff0d2}
  #dwx-card .done{opacity:.85}
  #dwx-card .prog{opacity:.85;font-variant-numeric:tabular-nums}
  #dwx-card .secret{opacity:.95}
  #dwx-card .secret.locked{opacity:.62}
  #dwx-card .fortune{font-style:italic;opacity:.95}
  #dwx-photo-bar{flex-wrap:wrap;justify-content:center;max-width:94vw;box-sizing:border-box}
  #game{transition:filter .3s}
  #dwx-footer{position:fixed;z-index:11;bottom:calc(10px + env(safe-area-inset-bottom));left:50%;
    transform:translateX(-50%);font-size:11px;font-weight:500;color:rgba(255,255,255,.92);
    text-shadow:0 1px 4px rgba(0,40,80,.7);white-space:nowrap;pointer-events:none}
  @keyframes dwx-rainbow{from{filter:hue-rotate(0deg) saturate(1.6)}to{filter:hue-rotate(360deg) saturate(1.6)}}
  #game.dwx-rainbow{animation:dwx-rainbow 2.4s linear infinite}
  @media (prefers-reduced-motion:reduce){
    .dwx-toast,#dwx-ticker span,#dwx-photo-btn{transition:none}
    #game.dwx-rainbow{animation:none;filter:hue-rotate(90deg) saturate(1.6)}}
  @media (max-width:560px){#dwx-card{width:168px;font-size:11.5px;padding:9px 11px;
    top:calc(100px + env(safe-area-inset-top))}#dwx-greeting{font-size:12.5px}}`;
  document.head.appendChild(style);

  // ---- DOM ----------------------------------------------------------------
  const el = (tag, id, cls, html) => {
    const n = document.createElement(tag);
    if (id) n.id = id;
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    document.body.appendChild(n);
    return n;
  };

  const photoBtn = el("button", "dwx-photo-btn", "dwx-glass", "📷");
  photoBtn.type = "button";
  photoBtn.setAttribute("aria-label", "Photo mode");
  photoBtn.title = "Photo mode";

  const photoBar = el("div", "dwx-photo-bar", "dwx-glass",
    `<button type="button" id="dwx-filter">🎨 Original</button>` +
    `<button type="button" id="dwx-capture">📸 Capture</button>` +
    `<button type="button" id="dwx-photo-exit">✕ Exit</button>`);

  const toasts = el("div", "dwx-toasts");
  toasts.setAttribute("aria-live", "polite");

  const greetingEl = el("div", "dwx-greeting", "dwx-glass dwx-intro-only", greeting());
  const ticker = el("div", "dwx-ticker", "dwx-glass dwx-intro-only", "<span></span>");
  const tickerText = ticker.querySelector("span");
  const card = el("div", "dwx-card", "dwx-glass dwx-intro-only");
  el("div", "dwx-footer", "dwx-intro-only",
    `Drop World v${VERSION} · Journey to the Sea · Made with Blood + WebGL2 💧`);

  // ---- toasts --------------------------------------------------------------
  function toast(html, cls, ms) {
    while (toasts.children.length >= 3) toasts.firstChild.remove();
    const t = document.createElement("div");
    t.className = "dwx-toast dwx-glass" + (cls ? " " + cls : "");
    t.innerHTML = html;
    toasts.appendChild(t);
    requestAnimationFrame(() => t.classList.add("show"));
    setTimeout(() => { t.classList.remove("show"); setTimeout(() => t.remove(), 350); },
      ms || 3600);
  }

  // ---- photo mode + screenshot ---------------------------------------------
  // Wave 2: cycleable photo filters, remembered between visits.
  let filterIdx = Math.min(PHOTO_FILTERS.length - 1,
    Math.max(0, loadJSON("dw_extras_filter_v1", 0) | 0));
  const filterBtn = photoBar.querySelector("#dwx-filter");
  function applyFilter() {
    const canvas = document.getElementById("game");
    if (canvas) canvas.style.filter =
      document.body.classList.contains("dwx-photo")
        ? PHOTO_FILTERS[filterIdx].css : "";
    filterBtn.textContent = "🎨 " + PHOTO_FILTERS[filterIdx].name;
  }
  filterBtn.addEventListener("click", () => {
    filterIdx = (filterIdx + 1) % PHOTO_FILTERS.length;
    saveJSON("dw_extras_filter_v1", filterIdx);
    applyFilter();
  });
  function setPhoto(on) {
    document.body.classList.toggle("dwx-photo", on);
    applyFilter(); // filter previews in photo mode, clears on exit
    if (on) toast("Photo mode — frame your shot, then tap Capture.", "", 2600);
  }
  photoBtn.addEventListener("click", () => setPhoto(true));
  photoBar.querySelector("#dwx-photo-exit").addEventListener("click", () => setPhoto(false));

  function downloadBlob(blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "drop-world-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-") + ".png";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  // preserveDrawingBuffer may be false, so ask for the blob inside a
  // requestAnimationFrame callback (same frame the game just drew), then
  // sanity-check the pixels: a cleared buffer comes back blank/transparent.
  function capture() {
    const canvas = document.getElementById("game");
    if (!canvas || !canvas.toBlob) {
      toast("Sorry — screenshots are not supported in this browser.");
      return;
    }
    requestAnimationFrame(() => {
      try {
        canvas.toBlob((blob) => {
          if (!blob) {
            toast("That shot came out blank — try Capture again in a moment.");
            return;
          }
          const img = new Image();
          img.onload = () => {
            let blank = false;
            try {
              const c = document.createElement("canvas");
              c.width = c.height = 16;
              const ctx = c.getContext("2d");
              ctx.drawImage(img, 0, 0, 16, 16);
              const d = ctx.getImageData(0, 0, 16, 16).data;
              blank = true;
              for (let i = 0; i < d.length; i += 4)
                if (d[i + 3] > 8 && (d[i] > 8 || d[i + 1] > 8 || d[i + 2] > 8)) { blank = false; break; }
            } catch { /* tainted/unreadable: trust the blob */ }
            URL.revokeObjectURL(img.src);
            if (blank) {
              toast("That shot came out blank — try Capture again in a moment.");
              return;
            }
            // Wave 2: bake the chosen filter + a caption banner
            // (zone, run time, date) into the souvenir PNG.
            try {
              const W = img.naturalWidth, H = img.naturalHeight;
              const out = document.createElement("canvas");
              out.width = W; out.height = H;
              const octx = out.getContext("2d");
              octx.filter = PHOTO_FILTERS[filterIdx].css;
              octx.drawImage(img, 0, 0, W, H);
              octx.filter = "none";
              const bh = Math.max(52, Math.round(H * 0.085));
              const grad = octx.createLinearGradient(0, H - bh, 0, H);
              grad.addColorStop(0, "rgba(6,32,54,0)");
              grad.addColorStop(0.35, "rgba(6,32,54,.72)");
              grad.addColorStop(1, "rgba(6,32,54,.92)");
              octx.fillStyle = grad;
              octx.fillRect(0, H - bh, W, bh);
              const fs = Math.max(15, Math.round(bh * 0.34));
              octx.font = "800 " + fs + "px system-ui,-apple-system,'Segoe UI',sans-serif";
              octx.fillStyle = "#ffffff";
              octx.textBaseline = "middle";
              octx.fillText("💧 Drop World — Journey to the Sea",
                Math.round(fs * 0.9), H - bh / 2);
              const s = window.__dwState || {};
              const zoneName = (ZONES[s.zone] || {}).name || "";
              const stamp = [zoneName,
                typeof s.time === "number" && s.time > 0 ? fmtTime(s.time) : "",
                todayKey()].filter(Boolean).join(" · ");
              octx.font = "600 " + Math.round(fs * 0.85) +
                "px system-ui,-apple-system,'Segoe UI',sans-serif";
              octx.textAlign = "right";
              octx.fillText(stamp, W - Math.round(fs * 0.9), H - bh / 2);
              octx.textAlign = "left";
              out.toBlob((stamped) => {
                downloadBlob(stamped || blob);
                toast("📸 Saved! A little souvenir from the journey.");
              }, "image/png");
            } catch {
              downloadBlob(blob);
              toast("📸 Saved! A little souvenir from the journey.");
            }
          };
          img.onerror = () => { downloadBlob(blob); toast("📸 Saved!"); };
          img.src = URL.createObjectURL(blob);
        }, "image/png");
      } catch {
        toast("Sorry — the screenshot could not be taken here.");
      }
    });
  }
  photoBar.querySelector("#dwx-capture").addEventListener("click", capture);

  // ---- confetti -------------------------------------------------------------
  function confetti() {
    if (reducedMotion()) { toast("🎉 You made it to the sea, little drop!"); return; }
    const cv = el("canvas", "dwx-confetti");
    const ctx = cv.getContext("2d");
    const W = cv.width = innerWidth, H = cv.height = innerHeight;
    const colors = ["#34a4f5", "#8cdbff", "#ffd166", "#2fae5f", "#ff7bac", "#ffffff"];
    const parts = Array.from({ length: 160 }, () => ({
      x: Math.random() * W, y: -20 - Math.random() * H * 0.35,
      vx: (Math.random() - 0.5) * 2.2, vy: 2 + Math.random() * 3.4,
      s: 5 + Math.random() * 7, rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.25, round: Math.random() < 0.35,
      c: colors[(Math.random() * colors.length) | 0],
    }));
    const t0 = performance.now();
    (function frame(now) {
      const t = (now - t0) / 1000;
      ctx.clearRect(0, 0, W, H);
      for (const p of parts) {
        p.x += p.vx + Math.sin(t * 3 + p.rot * 4) * 0.8;
        p.y += p.vy; p.vy += 0.035; p.rot += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y); ctx.rotate(p.rot);
        ctx.globalAlpha = Math.max(0, Math.min(1, (3.2 - t) / 0.8));
        ctx.fillStyle = p.c;
        if (p.round) { ctx.beginPath(); ctx.arc(0, 0, p.s / 2, 0, 6.2832); ctx.fill(); }
        else ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
        ctx.restore();
      }
      if (t < 3.2) requestAnimationFrame(frame); else cv.remove();
    })(t0);
  }

  // ---- goals + secret collection card ---------------------------------------
  let goals = loadGoals();
  let found = new Set(loadJSON("dw_extras_secrets_v1", []));
  function renderCard() {
    const row = (done, label, prog) =>
      `<div class="row${done ? " done" : ""}"><span class="box">${done ? "✓" : ""}</span>` +
      `<span>${label}${prog ? ` <span class="prog">${prog}</span>` : ""}</span></div>`;
    card.innerHTML =
      `<h3>Today's goals</h3>` +
      row(goals.finished, "Reach the sea once") +
      row(goals.dewBest >= 20, "Collect 20 dew in a run", Math.min(goals.dewBest, 20) + "/20") +
      row(goals.beatPar, `Beat par (${fmtTime(PAR_S)})`) +
      `<h3>Secret spots ${found.size}/${SECRETS.length}</h3>` +
      SECRETS.map((s) => found.has(s.id)
        ? `<div class="row secret"><span class="box">★</span><span>${s.name}</span></div>`
        : `<div class="row secret locked"><span class="box">?</span><span>??? · ${s.zone}</span></div>`
      ).join("") +
      `<h3>Today's droplet fortune</h3>` +
      `<div class="fortune">🔮 ${dailyFortune()}</div>`;
  }
  renderCard();

  function saveGoals() { saveJSON("dw_extras_goals_v1", goals); renderCard(); }

  // ---- tips ticker (intro only) ---------------------------------------------
  let tipIdx = (Math.random() * TIPS.length) | 0;
  tickerText.textContent = TIPS[tipIdx];
  setInterval(() => {
    if (!document.body.classList.contains("dwx-intro")) return;
    tipIdx = (tipIdx + 1) % TIPS.length;
    if (reducedMotion()) { tickerText.textContent = TIPS[tipIdx]; return; }
    tickerText.classList.add("fade");
    setTimeout(() => { tickerText.textContent = TIPS[tipIdx]; tickerText.classList.remove("fade"); }, 460);
  }, 4500);

  // ---- Konami-ish rainbow easter egg -----------------------------------------
  const SEQ = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown",
               "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight"];
  let seqPos = 0, seqTimer = 0, rainbowTimer = 0;
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && document.body.classList.contains("dwx-photo")) setPhoto(false);
    if (e.repeat || !SEQ.includes(e.key)) return;
    seqPos = e.key === SEQ[seqPos] ? seqPos + 1 : (e.key === SEQ[0] ? 1 : 0);
    clearTimeout(seqTimer);
    seqTimer = setTimeout(() => { seqPos = 0; }, 3000);
    if (seqPos === SEQ.length) {
      seqPos = 0;
      const canvas = document.getElementById("game");
      if (canvas) {
        canvas.classList.add("dwx-rainbow");
        clearTimeout(rainbowTimer);
        rainbowTimer = setTimeout(() => canvas.classList.remove("dwx-rainbow"), 30000);
      }
      metaUnlock("rainbow-drop");
      toast("🌈 Rainbow droplet unlocked — 30 seconds of pure colour!");
    }
  });

  // ---- state watching ---------------------------------------------------------
  let prev = null; // last seen {st, zone, resp}
  // Wave 2 run tracking: respawns at the current zone's start (for
  // flawless-zone praise) and whether the halfway split was shown.
  let respAtZoneStart = 0, halfwayShown = false;
  function onState(s) {
    if (!s || typeof s.st !== "number") return;
    document.body.classList.toggle("dwx-intro", s.st === 0);
    document.body.classList.toggle("dwx-finished", s.st === 2);
    // Card + greeting + ticker + footer show on intro and on the finish card.
    card.classList.toggle("dwx-intro-only", s.st !== 2);
    if (s.st === 2) card.style.opacity = "1"; else card.style.opacity = "";

    if (prev) {
      if (s.st === 1 && s.zone !== prev.zone && ZONES[s.zone]) {
        const z = ZONES[s.zone];
        toast(`<b>${z.name}</b><span>${z.tip}</span>`, "zone", 4200);
        // Wave 2: flawless zone — crossed a whole zone, no respawn.
        if (s.zone > prev.zone && typeof s.resp === "number" &&
            s.resp === respAtZoneStart && ZONES[prev.zone]) {
          const cleared = ZONES[prev.zone].name;
          setTimeout(() => toast(
            `✨ Flawless! You crossed the ${cleared} without drying out.`),
            1100);
        }
        if (s.zone < prev.zone) halfwayShown = false; // run restarted
        respAtZoneStart = typeof s.resp === "number" ? s.resp : 0;
      }
      if (typeof s.resp === "number" && s.resp > prev.resp && RESPAWN_CHEERS[s.resp])
        toast(RESPAWN_CHEERS[s.resp]);
    }
    if (s.st === 1 && (!prev || prev.st !== 1)) {
      // Fresh run: reset wave-2 trackers.
      halfwayShown = false;
      respAtZoneStart = typeof s.resp === "number" ? s.resp : 0;
    }
    // Wave 2: halfway split vs par pace, once per run (Rocky Hills).
    if (s.st === 1 && !halfwayShown && s.zone >= 3 &&
        typeof s.time === "number" && s.time > 0) {
      halfwayShown = true;
      const diff = Math.round(PAR_S / 2 - s.time);
      setTimeout(() => toast(diff >= 0
        ? `⏱ Halfway at ${fmtTime(s.time)} — ${diff}s ahead of par pace. Keep flowing!`
        : `⏱ Halfway at ${fmtTime(s.time)} — ${-diff}s behind par pace. The sea still believes.`),
        1600);
    }

    if (typeof s.dew === "number" && s.dew > goals.dewBest) {
      goals = loadGoals(); // re-check the date in case midnight passed
      if (s.dew > goals.dewBest) { goals.dewBest = s.dew; saveGoals(); }
    }

    if (s.st === 1 && typeof s.px === "number" && typeof s.py === "number") {
      for (const spot of SECRETS) {
        if (found.has(spot.id)) continue;
        const dx = s.px - spot.x, dy = s.py - spot.y;
        if (dx * dx + dy * dy <= spot.r * spot.r) {
          found.add(spot.id);
          saveJSON("dw_extras_secrets_v1", [...found]);
          metaUnlock("secret-" + spot.id);
          renderCard();
          toast(found.size === SECRETS.length
            ? `★ Secret spot found: <b>${spot.name}</b> — that's all ${SECRETS.length}! Explorer droplet!`
            : `★ Secret spot found: <b>${spot.name}</b> (${found.size}/${SECRETS.length})`, "", 4600);
        }
      }
    }
    prev = { st: s.st, zone: s.zone, resp: s.resp };
  }

  window.addEventListener("dw:state", (e) => onState(e.detail || window.__dwState));
  window.addEventListener("dw:finish", (e) => {
    const s = e.detail || window.__dwState || {};
    goals = loadGoals();
    goals.finished = true;
    if (typeof s.dew === "number") goals.dewBest = Math.max(goals.dewBest, s.dew);
    if (typeof s.time === "number" && s.time > 0 && s.time <= PAR_S) goals.beatPar = true;
    saveGoals();
    metaUnlock("reach-the-sea");
    confetti();
    const done = [goals.finished, goals.dewBest >= 20, goals.beatPar].filter(Boolean).length;
    if (done === 3) setTimeout(() => toast("🏆 All of today's goals complete. Superb droplet!"), 1400);
  });

  // Poll too: px/py move every frame but dw:state only fires on packed change.
  setInterval(() => onState(window.__dwState), 250);
  onState(window.__dwState || { st: 0, zone: 0, dew: 0, resp: 0 });
}

if (document.readyState === "loading")
  document.addEventListener("DOMContentLoaded", init, { once: true });
else init();

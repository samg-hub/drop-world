// Drop World — accessibility, settings, and extra input (growth wave).
//
// Self-initialising ES module: importing it injects its own CSS/DOM.
//   import "./gl/access.js";
// Owns only this file. Reads the coordinator state hook
// (window.__dwState + 'dw:state' / 'dw:finish' events) when present and
// degrades gracefully before it exists. All text English, no network.
//
// Settings persist in localStorage "dw_access_v1" and are exposed as
// window.__dwQuality / window.__dwSensitivity, body classes, CSS vars,
// and 'dw:quality' / 'dw:sensitivity' / 'dw:access' events for other
// modules (renderer, joystick, camera) to consume.

const STORE_KEY = "dw_access_v1";
const QUALITIES = ["auto", "high", "balanced", "battery"];
const COLORBLIND = ["none", "protanopia", "deuteranopia", "tritanopia"];

const prefersReduced = () =>
  !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
const prefersContrast = () =>
  !!(window.matchMedia && window.matchMedia("(prefers-contrast: more)").matches);

const DEFAULTS = {
  quality: "auto",
  colorblind: "none",
  highContrast: false,
  reducedMotion: false,
  largeHud: false,
  haptics: true,
  fps: false,
  sensitivity: 1,
};

function loadSettings() {
  const s = { ...DEFAULTS, reducedMotion: prefersReduced(), highContrast: prefersContrast() };
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (raw && typeof raw === "object") {
      if (QUALITIES.includes(raw.quality)) s.quality = raw.quality;
      if (COLORBLIND.includes(raw.colorblind)) s.colorblind = raw.colorblind;
      for (const k of ["highContrast", "reducedMotion", "largeHud", "haptics", "fps"])
        if (typeof raw[k] === "boolean") s[k] = raw[k];
      if (Number.isFinite(raw.sensitivity))
        s.sensitivity = Math.min(2, Math.max(0.5, raw.sensitivity));
    }
  } catch (_) { /* storage unavailable: session-only settings */ }
  return s;
}

const settings = loadSettings();
let els = null;          // injected DOM refs
let wakeLock = null;     // WakeLockSentinel | null
let wakeWanted = false;  // true while st === 1 (playing)
let lastChk = null, lastResp = null, lastSt = null;

function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch (_) {}
}
function emit(name, detail) {
  try { window.dispatchEvent(new CustomEvent(name, { detail })); } catch (_) {}
}

// ---------------------------------------------------------------- CSS ----
const CSS = `
#dw-access-btn{position:fixed;top:172px;right:12px;z-index:15;width:44px;height:44px;
  border-radius:50%;padding:0;font-size:21px;line-height:1;color:#fff;font-family:inherit;
  border:1px solid var(--glass-border,rgba(190,230,255,.55));
  background:var(--glass-bg,linear-gradient(145deg,rgba(255,255,255,.26),rgba(10,32,54,.55)));
  box-shadow:var(--glass-shadow,0 6px 18px rgba(4,28,24,.35));cursor:pointer;
  display:flex;align-items:center;justify-content:center;touch-action:manipulation;
  -webkit-tap-highlight-color:transparent}
#dw-access-btn:active{transform:scale(.94)}
#dw-access-btn:focus-visible,#dw-access-drawer :focus-visible,#dw-help :focus-visible{
  outline:3px solid #ffd166;outline-offset:2px}
#dw-access-drawer{position:fixed;top:224px;right:12px;z-index:15;width:min(302px,calc(100vw - 24px));
  max-height:calc(100dvh - 238px);overflow-y:auto;overscroll-behavior:contain;touch-action:pan-y;
  box-sizing:border-box;padding:14px 16px 12px;border-radius:18px;color:#fff;
  font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:left;
  border:1px solid var(--glass-border,rgba(190,230,255,.55));
  background:linear-gradient(160deg,rgba(24,64,96,.92),rgba(8,30,52,.94));
  box-shadow:0 14px 38px rgba(2,20,36,.55);display:none}
#dw-access-drawer.open{display:block}
#dw-access-drawer h2{margin:0 28px 2px 0;font-size:16px;letter-spacing:.01em}
#dw-access-drawer .dw-sub{margin:0 0 10px;font-size:12px;opacity:.82}
#dw-access-close{position:absolute;top:8px;right:8px;width:32px;height:32px;border-radius:50%;
  border:1px solid rgba(255,255,255,.4);background:rgba(255,255,255,.12);color:#fff;
  font-size:16px;cursor:pointer;font-family:inherit}
.dw-row{display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:8px 0;border-top:1px solid rgba(255,255,255,.14)}
.dw-row label{flex:1;cursor:pointer}
.dw-row .dw-note{display:block;font-size:11.5px;opacity:.78;margin-top:1px}
.dw-row select{max-width:138px;padding:6px 8px;border-radius:9px;font:inherit;font-size:13px;
  color:#fff;background:rgba(10,40,66,.9);border:1px solid rgba(255,255,255,.45);cursor:pointer}
.dw-row input[type="checkbox"]{width:22px;height:22px;flex:none;accent-color:#34a4f5;cursor:pointer}
.dw-row input[type="range"]{width:128px;accent-color:#34a4f5;cursor:pointer}
.dw-val{font-variant-numeric:tabular-nums;font-size:12.5px;min-width:38px;text-align:right}
#dw-gamepad-status{font-size:12px;opacity:.85;padding:8px 0 2px;border-top:1px solid rgba(255,255,255,.14)}
#dw-access-reset{margin-top:10px;width:100%;padding:8px;border-radius:10px;font:inherit;font-size:13px;
  font-weight:600;color:#fff;background:rgba(255,255,255,.13);
  border:1px solid rgba(255,255,255,.4);cursor:pointer}
#dw-help{position:fixed;inset:0;z-index:16;display:none;align-items:center;justify-content:center;
  padding:20px;box-sizing:border-box;background:rgba(4,22,38,.55)}
#dw-help.open{display:flex}
#dw-help .dw-card{position:relative;width:min(380px,92vw);max-height:88dvh;overflow-y:auto;
  box-sizing:border-box;padding:18px 20px 14px;border-radius:20px;color:#fff;
  font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:left;
  border:1px solid var(--glass-border,rgba(190,230,255,.55));
  background:linear-gradient(160deg,rgba(24,64,96,.95),rgba(8,30,52,.96));
  box-shadow:0 18px 44px rgba(2,20,36,.6)}
#dw-help h2{margin:0 28px 10px 0;font-size:17px}
#dw-help table{width:100%;border-collapse:collapse}
#dw-help td{padding:5px 0;border-top:1px solid rgba(255,255,255,.14);vertical-align:top}
#dw-help td:first-child{width:118px;font-weight:700;white-space:nowrap;padding-right:10px}
#dw-help kbd{display:inline-block;padding:1px 7px;border-radius:6px;font:600 12px ui-monospace,monospace;
  background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.4);border-bottom-width:2px}
#dw-help-close{position:absolute;top:10px;right:10px;width:32px;height:32px;border-radius:50%;
  border:1px solid rgba(255,255,255,.4);background:rgba(255,255,255,.12);color:#fff;
  font-size:16px;cursor:pointer;font-family:inherit}
#dw-fps{position:fixed;left:12px;top:64px;z-index:14;display:none;pointer-events:none;
  padding:4px 9px;border-radius:8px;background:rgba(0,0,0,.62);color:#b6ffb6;
  font:600 12px/1.4 ui-monospace,SFMono-Regular,monospace;font-variant-numeric:tabular-nums}
#dw-fps.on{display:block}
#dw-access-toast{position:fixed;left:50%;bottom:calc(18px + env(safe-area-inset-bottom));
  transform:translateX(-50%) translateY(8px);z-index:17;max-width:min(420px,90vw);
  padding:9px 16px;border-radius:999px;color:#fff;text-align:center;pointer-events:none;
  font:600 13.5px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  border:1px solid var(--glass-border,rgba(190,230,255,.55));
  background:linear-gradient(160deg,rgba(24,64,96,.94),rgba(8,30,52,.95));
  box-shadow:0 10px 28px rgba(2,20,36,.5);opacity:0;transition:opacity .25s,transform .25s}
#dw-access-toast.show{opacity:1;transform:translateX(-50%) translateY(0)}
/* Larger HUD text: scale the DOM UI (canvas HUD reads --dw-hud-scale). */
body.dw-large-hud{--dw-hud-scale:1.28}
body.dw-large-hud #hud .title{font-size:20px;padding:10px 18px}
body.dw-large-hud #hud .hint{font-size:16px}
body.dw-large-hud .ctl{font-size:18px}
body.dw-large-hud #restartBtn{font-size:21px;padding:15px 32px}
body.dw-large-hud #dw-access-drawer,body.dw-large-hud #dw-help .dw-card{font-size:16px}
body.dw-large-hud #dw-fps{font-size:15px}
/* High contrast: solid dark DOM surfaces, bright borders, no translucency. */
body.dw-high-contrast .ctl,body.dw-high-contrast #hud .title,
body.dw-high-contrast #dw-access-btn,body.dw-high-contrast #dw-access-drawer,
body.dw-high-contrast #dw-help .dw-card,body.dw-high-contrast #dw-access-toast{
  background:#04182c;border:2px solid #fff;color:#fff;
  -webkit-backdrop-filter:none;backdrop-filter:none;text-shadow:none}
body.dw-high-contrast #dw-access-drawer .dw-sub,
body.dw-high-contrast #dw-access-drawer .dw-note,
body.dw-high-contrast #dw-gamepad-status{opacity:1}
/* Reduced motion: still every CSS animation/transition in the DOM layer. */
body.dw-reduced-motion *,body.dw-reduced-motion *::before,body.dw-reduced-motion *::after{
  animation:none!important;transition:none!important;scroll-behavior:auto!important}
`;

// ------------------------------------------------------- apply settings --
function applyFilter() {
  const game = document.getElementById("game");
  if (!game) return;
  const parts = [];
  if (settings.colorblind !== "none") parts.push(`url(#dw-cb-${settings.colorblind})`);
  if (settings.highContrast) parts.push("contrast(1.35) saturate(1.25)");
  game.style.filter = parts.join(" ");
}

function applyAll(source) {
  const b = document.body;
  if (!b) return;
  for (const q of QUALITIES) b.classList.toggle(`dw-q-${q}`, settings.quality === q);
  for (const c of COLORBLIND) b.classList.toggle(`dw-cb-${c}`, settings.colorblind === c);
  b.classList.toggle("dw-high-contrast", settings.highContrast);
  b.classList.toggle("dw-reduced-motion", settings.reducedMotion);
  b.classList.toggle("dw-large-hud", settings.largeHud);
  window.__dwQuality = settings.quality;
  window.__dwSensitivity = settings.sensitivity;
  document.documentElement.style.setProperty("--dw-sensitivity", String(settings.sensitivity));
  document.documentElement.style.setProperty("--dw-hud-scale", settings.largeHud ? "1.28" : "1");
  applyFilter();
  setFpsMeter(settings.fps);
  emit("dw:access", { ...settings, source: source || "apply" });
}

function update(key, value) {
  settings[key] = value;
  save();
  applyAll(key);
  if (key === "quality") emit("dw:quality", { quality: value });
  if (key === "sensitivity") emit("dw:sensitivity", { value });
  if (key === "reducedMotion") emit("dw:reduced-motion", { reduced: value });
}

// ---------------------------------------------------------------- toast --
let toastTimer = 0;
function toast(msg) {
  if (!els) return;
  els.toast.textContent = msg;
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2600);
}

// --------------------------------------------------------------- haptics --
function vibrate(pattern) {
  if (!settings.haptics) return;
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (_) {}
}

// -------------------------------------------------------------- wake lock --
async function requestWakeLock() {
  if (!wakeWanted || wakeLock || document.hidden) return;
  try {
    if (!navigator.wakeLock) return;
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => { wakeLock = null; });
  } catch (_) { wakeLock = null; /* denied / unsupported: play on */ }
}
async function releaseWakeLock() {
  const lock = wakeLock;
  wakeLock = null;
  try { if (lock) await lock.release(); } catch (_) {}
}
function onState(st) {
  wakeWanted = st === 1;
  if (wakeWanted) requestWakeLock();
  else releaseWakeLock(); // finished (2), paused (3), intro (0)
}

// ------------------------------------------------------------------- FPS --
let fpsRaf = 0, fpsFrames = 0, fpsSince = 0, fpsLast = 0;
function fpsLoop(ts) {
  if (!settings.fps || !els) { fpsRaf = 0; return; }
  if (fpsLast) {
    fpsFrames++;
    if (ts - fpsSince >= 500) {
      const fps = Math.round((fpsFrames * 1000) / (ts - fpsSince));
      const ms = ((ts - fpsSince) / Math.max(1, fpsFrames)).toFixed(1);
      els.fps.textContent = `${fps} FPS · ${ms} ms`;
      els.fps.style.color = fps >= 50 ? "#b6ffb6" : fps >= 30 ? "#ffe28a" : "#ffb0a0";
      fpsFrames = 0; fpsSince = ts;
    }
  } else { fpsSince = ts; }
  fpsLast = ts;
  fpsRaf = requestAnimationFrame(fpsLoop);
}
function setFpsMeter(on) {
  if (!els) return;
  els.fps.classList.toggle("on", !!on);
  if (on && !fpsRaf) { fpsFrames = 0; fpsLast = 0; fpsRaf = requestAnimationFrame(fpsLoop); }
  if (!on && fpsRaf) { cancelAnimationFrame(fpsRaf); fpsRaf = 0; }
}

// --------------------------------------------------------------- gamepad --
// Poll the first connected pad and translate it into the keyboard events
// the host already handles (arrows move the droplet, Space jumps), so no
// host change is needed. Only press/release transitions are dispatched.
const padPressed = new Set();
let padRaf = 0, padIndex = null;

function sendKey(code, key, down) {
  window.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup",
    { code, key, bubbles: true, cancelable: true }));
}
function setPadKey(code, key, down) {
  const id = code;
  if (down && !padPressed.has(id)) { padPressed.add(id); sendKey(code, key, true); }
  if (!down && padPressed.has(id)) { padPressed.delete(id); sendKey(code, key, false); }
}
function releasePadKeys() {
  const keys = { ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight", ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown", Space: " ", KeyP: "p", KeyR: "r" };
  for (const code of [...padPressed]) setPadKey(code, keys[code] || code, false);
}
function pollGamepad() {
  padRaf = 0;
  if (padIndex === null) return;
  const pad = (navigator.getGamepads ? navigator.getGamepads() : [])[padIndex];
  if (!pad || !pad.connected) { releasePadKeys(); return; }
  // Sensitivity shrinks/grows the stick dead zone (0.5x..2x -> 0.6..0.22).
  const dead = Math.min(0.6, Math.max(0.22, 0.45 / settings.sensitivity));
  const ax = pad.axes[0] || 0, ay = pad.axes[1] || 0;
  const btn = (i) => !!(pad.buttons[i] && pad.buttons[i].pressed);
  setPadKey("ArrowLeft", "ArrowLeft", ax < -dead || btn(14));
  setPadKey("ArrowRight", "ArrowRight", ax > dead || btn(15));
  setPadKey("ArrowUp", "ArrowUp", ay < -dead || btn(12));
  setPadKey("ArrowDown", "ArrowDown", ay > dead || btn(13));
  setPadKey("Space", " ", btn(0) || btn(1));        // A / B (cross / circle)
  setPadKey("KeyP", "p", btn(9));                    // Start / Options
  setPadKey("KeyR", "r", btn(8));                    // Back / Share
  padRaf = requestAnimationFrame(pollGamepad);
}
function padStatus(text) { if (els) els.padStatus.textContent = text; }

// ------------------------------------------------------------------- DOM --
function buildDom() {
  const style = document.createElement("style");
  style.id = "dw-access-css";
  style.textContent = CSS;
  document.head.appendChild(style);

  // Colour-vision simulation matrices (standard Machado-style values),
  // referenced from #game via CSS filter: url(#dw-cb-...).
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("style", "position:absolute;width:0;height:0;overflow:hidden");
  svg.innerHTML = `<defs>
    <filter id="dw-cb-protanopia"><feColorMatrix type="matrix" values="
      0.567 0.433 0 0 0  0.558 0.442 0 0 0  0 0.242 0.758 0 0  0 0 0 1 0"/></filter>
    <filter id="dw-cb-deuteranopia"><feColorMatrix type="matrix" values="
      0.625 0.375 0 0 0  0.7 0.3 0 0 0  0 0.3 0.7 0 0  0 0 0 1 0"/></filter>
    <filter id="dw-cb-tritanopia"><feColorMatrix type="matrix" values="
      0.95 0.05 0 0 0  0 0.433 0.567 0 0  0 0.475 0.525 0 0  0 0 0 1 0"/></filter>
  </defs>`;
  document.body.appendChild(svg);

  const btn = document.createElement("button");
  btn.id = "dw-access-btn";
  btn.type = "button";
  btn.textContent = "⚙";
  btn.title = "Accessibility and settings";
  btn.setAttribute("aria-label", "Accessibility and settings");
  btn.setAttribute("aria-haspopup", "dialog");
  btn.setAttribute("aria-expanded", "false");
  btn.setAttribute("aria-controls", "dw-access-drawer");

  const drawer = document.createElement("section");
  drawer.id = "dw-access-drawer";
  drawer.setAttribute("role", "dialog");
  drawer.setAttribute("aria-label", "Accessibility and settings");
  drawer.innerHTML = `
    <button id="dw-access-close" type="button" aria-label="Close settings">✕</button>
    <h2>Accessibility &amp; settings</h2>
    <p class="dw-sub">Saved on this device. Press <b>H</b> for keyboard help.</p>
    <div class="dw-row">
      <label for="dw-quality">Quality
        <span class="dw-note">Auto adapts; Battery saver is lightest.</span></label>
      <select id="dw-quality">
        <option value="auto">Auto</option>
        <option value="high">High</option>
        <option value="balanced">Balanced</option>
        <option value="battery">Battery saver</option>
      </select>
    </div>
    <div class="dw-row">
      <label for="dw-colorblind">Colour vision
        <span class="dw-note">Simulates / shifts the game colours.</span></label>
      <select id="dw-colorblind">
        <option value="none">None</option>
        <option value="protanopia">Protanopia</option>
        <option value="deuteranopia">Deuteranopia</option>
        <option value="tritanopia">Tritanopia</option>
      </select>
    </div>
    <div class="dw-row">
      <label for="dw-contrast">High contrast
        <span class="dw-note">Stronger colours and solid panels.</span></label>
      <input id="dw-contrast" type="checkbox">
    </div>
    <div class="dw-row">
      <label for="dw-motion">Reduced motion
        <span class="dw-note">Stops interface animation.</span></label>
      <input id="dw-motion" type="checkbox">
    </div>
    <div class="dw-row">
      <label for="dw-largehud">Larger HUD text
        <span class="dw-note">Scales menus and on-screen text.</span></label>
      <input id="dw-largehud" type="checkbox">
    </div>
    <div class="dw-row">
      <label for="dw-haptics">Haptics
        <span class="dw-note">Vibrate at checkpoints and the sea.</span></label>
      <input id="dw-haptics" type="checkbox">
    </div>
    <div class="dw-row">
      <label for="dw-fps-toggle">FPS meter
        <span class="dw-note">Small frame-rate readout, top-left.</span></label>
      <input id="dw-fps-toggle" type="checkbox">
    </div>
    <div class="dw-row">
      <label for="dw-sensitivity">Sensitivity
        <span class="dw-note">For joystick / camera tuning; also sets the gamepad dead zone.</span></label>
      <input id="dw-sensitivity" type="range" min="0.5" max="2" step="0.05">
      <span class="dw-val" id="dw-sensitivity-val"></span>
    </div>
    <div id="dw-gamepad-status">Gamepad: not connected — press a pad button to pair.</div>
    <button id="dw-access-reset" type="button">Reset to defaults</button>`;

  const help = document.createElement("div");
  help.id = "dw-help";
  help.setAttribute("role", "dialog");
  help.setAttribute("aria-modal", "true");
  help.setAttribute("aria-label", "Keyboard shortcuts");
  help.innerHTML = `
    <div class="dw-card">
      <button id="dw-help-close" type="button" aria-label="Close help">✕</button>
      <h2>Keyboard shortcuts</h2>
      <table>
        <tr><td><kbd>←</kbd><kbd>→</kbd><kbd>↑</kbd><kbd>↓</kbd> / <kbd>WASD</kbd></td>
            <td>Move the droplet</td></tr>
        <tr><td><kbd>Space</kbd></td><td>Jump</td></tr>
        <tr><td><kbd>M</kbd></td><td>Mute / unmute sound</td></tr>
        <tr><td><kbd>F</kbd></td><td>Fullscreen on / off</td></tr>
        <tr><td><kbd>P</kbd> or <kbd>Esc</kbd></td><td>Pause / resume</td></tr>
        <tr><td><kbd>R</kbd></td><td>Restart (when the restart button is shown)</td></tr>
        <tr><td><kbd>H</kbd></td><td>This help overlay</td></tr>
        <tr><td>Gamepad</td><td>Left stick / D-pad moves, A or B jumps,
            Start pauses, Back restarts</td></tr>
      </table>
    </div>`;

  const fps = document.createElement("div");
  fps.id = "dw-fps";
  fps.setAttribute("aria-hidden", "true");
  fps.textContent = "-- FPS";

  const toastEl = document.createElement("div");
  toastEl.id = "dw-access-toast";
  toastEl.setAttribute("role", "status");
  toastEl.setAttribute("aria-live", "polite");

  document.body.append(btn, drawer, help, fps, toastEl);
  els = {
    btn, drawer, help, fps, toast: toastEl,
    quality: drawer.querySelector("#dw-quality"),
    colorblind: drawer.querySelector("#dw-colorblind"),
    contrast: drawer.querySelector("#dw-contrast"),
    motion: drawer.querySelector("#dw-motion"),
    largeHud: drawer.querySelector("#dw-largehud"),
    haptics: drawer.querySelector("#dw-haptics"),
    fpsToggle: drawer.querySelector("#dw-fps-toggle"),
    sensitivity: drawer.querySelector("#dw-sensitivity"),
    sensitivityVal: drawer.querySelector("#dw-sensitivity-val"),
    padStatus: drawer.querySelector("#dw-gamepad-status"),
  };
  syncControls();
  wire();
}

function syncControls() {
  if (!els) return;
  els.quality.value = settings.quality;
  els.colorblind.value = settings.colorblind;
  els.contrast.checked = settings.highContrast;
  els.motion.checked = settings.reducedMotion;
  els.largeHud.checked = settings.largeHud;
  els.haptics.checked = settings.haptics;
  els.fpsToggle.checked = settings.fps;
  els.sensitivity.value = String(settings.sensitivity);
  els.sensitivityVal.textContent = `${settings.sensitivity.toFixed(2)}×`;
}

function setDrawer(open) {
  els.drawer.classList.toggle("open", open);
  els.btn.setAttribute("aria-expanded", String(open));
  if (open) els.quality.focus({ preventScroll: true });
  else els.btn.focus({ preventScroll: true });
}
function setHelp(open) {
  els.help.classList.toggle("open", open);
  if (open) els.help.querySelector("#dw-help-close").focus({ preventScroll: true });
}

function toggleFullscreen() {
  try {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (document.documentElement.requestFullscreen)
      document.documentElement.requestFullscreen().catch(() => {});
  } catch (_) {}
}

function wire() {
  const stop = (e) => e.stopPropagation();
  for (const el of [els.btn, els.drawer, els.help]) {
    el.addEventListener("pointerdown", stop);
    el.addEventListener("touchstart", stop, { passive: true });
  }
  els.btn.addEventListener("click", (e) => {
    e.stopPropagation();
    setDrawer(!els.drawer.classList.contains("open"));
  });
  els.drawer.querySelector("#dw-access-close")
    .addEventListener("click", () => setDrawer(false));
  els.help.querySelector("#dw-help-close")
    .addEventListener("click", () => setHelp(false));
  els.help.addEventListener("click", (e) => { if (e.target === els.help) setHelp(false); });

  els.quality.addEventListener("change", () => {
    update("quality", els.quality.value);
    toast(`Quality: ${els.quality.selectedOptions[0].textContent}`);
  });
  els.colorblind.addEventListener("change", () => update("colorblind", els.colorblind.value));
  els.contrast.addEventListener("change", () => update("highContrast", els.contrast.checked));
  els.motion.addEventListener("change", () => update("reducedMotion", els.motion.checked));
  els.largeHud.addEventListener("change", () => update("largeHud", els.largeHud.checked));
  els.haptics.addEventListener("change", () => {
    update("haptics", els.haptics.checked);
    if (els.haptics.checked) vibrate(30); // confirm it works, right now
  });
  els.fpsToggle.addEventListener("change", () => update("fps", els.fpsToggle.checked));
  els.sensitivity.addEventListener("input", () => {
    update("sensitivity", parseFloat(els.sensitivity.value));
    els.sensitivityVal.textContent = `${settings.sensitivity.toFixed(2)}×`;
  });
  els.drawer.querySelector("#dw-access-reset").addEventListener("click", () => {
    Object.assign(settings, DEFAULTS,
      { reducedMotion: prefersReduced(), highContrast: prefersContrast() });
    save(); syncControls(); applyAll("reset");
    emit("dw:quality", { quality: settings.quality });
    emit("dw:sensitivity", { value: settings.sensitivity });
    toast("Settings reset to defaults");
  });

  // H = help, F = fullscreen. M / P / R already belong to the host, so
  // they are only documented in the overlay, never re-dispatched here
  // (that would double-toggle mute / pause). Escape closes our panels
  // instead of pausing while one is open.
  window.addEventListener("keydown", (e) => {
    const t = e.target;
    const typing = t && (t.tagName === "INPUT" || t.tagName === "SELECT" ||
      t.tagName === "TEXTAREA" || t.isContentEditable);
    if (e.key === "Escape" && (els.help.classList.contains("open") ||
        els.drawer.classList.contains("open"))) {
      e.preventDefault(); e.stopPropagation();
      setHelp(false);
      if (els.drawer.classList.contains("open")) setDrawer(false);
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    if (e.code === "KeyH") { e.preventDefault(); setHelp(!els.help.classList.contains("open")); }
    else if (e.code === "KeyF") { e.preventDefault(); toggleFullscreen(); }
  }, true);

  window.addEventListener("gamepadconnected", (e) => {
    padIndex = e.gamepad.index;
    const name = (e.gamepad.id || "Gamepad").slice(0, 48);
    padStatus(`Gamepad: connected — ${name}`);
    toast("🎮 Gamepad connected — stick moves, A jumps");
    vibrate(40);
    if (!padRaf) padRaf = requestAnimationFrame(pollGamepad);
  });
  window.addEventListener("gamepaddisconnected", (e) => {
    if (e.gamepad.index !== padIndex) return;
    padIndex = null;
    releasePadKeys();
    padStatus("Gamepad: not connected — press a pad button to pair.");
    toast("Gamepad disconnected");
  });
  window.addEventListener("blur", releasePadKeys);

  // Coordinator state hook: haptics + wake lock follow the game state.
  window.addEventListener("dw:state", (e) => {
    const s = e.detail || window.__dwState || {};
    if (typeof s.chk === "number") {
      if (lastChk !== null && s.chk !== lastChk && s.st === 1) vibrate(45); // checkpoint
      lastChk = s.chk;
    }
    if (typeof s.resp === "number") {
      if (lastResp !== null && s.resp > lastResp) vibrate([35, 40, 35]); // respawn
      lastResp = s.resp;
    }
    if (typeof s.st === "number" && s.st !== lastSt) { lastSt = s.st; onState(s.st); }
  });
  window.addEventListener("dw:finish", () => {
    vibrate([80, 50, 140]);
    wakeWanted = false;
    releaseWakeLock();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { releaseWakeLock(); releasePadKeys(); }
    else if (wakeWanted) requestWakeLock();
  });

  // A pad may already be connected before this module loads.
  try {
    const pads = navigator.getGamepads ? [...navigator.getGamepads()] : [];
    const pad = pads.find((p) => p && p.connected);
    if (pad) {
      padIndex = pad.index;
      padStatus(`Gamepad: connected — ${(pad.id || "Gamepad").slice(0, 48)}`);
      padRaf = requestAnimationFrame(pollGamepad);
    }
  } catch (_) {}

  if (window.__dwState && typeof window.__dwState.st === "number") {
    lastSt = window.__dwState.st;
    onState(lastSt);
  }
}

// ------------------------------------------------------------------ init --
function init() {
  if (els || !document.body) return;
  buildDom();
  applyAll("init");
  // #game may be (re)created after us; re-assert the filter once shortly.
  setTimeout(applyFilter, 600);
}

const api = {
  get settings() { return { ...settings }; },
  open: () => els && setDrawer(true),
  close: () => els && setDrawer(false),
  toggleHelp: () => els && setHelp(!els.help.classList.contains("open")),
  toast, vibrate,
};
window.DropAccess = api;
export default api;

if (document.readyState === "loading")
  document.addEventListener("DOMContentLoaded", init, { once: true });
else init();

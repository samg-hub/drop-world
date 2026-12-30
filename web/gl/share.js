// Drop World — Share / viral growth module (self-initializing).
//
// Coordinator integration: import "./gl/share.js";  (no other wiring needed)
// Injects its own CSS + DOM: a Share button in the top-right column
// (right:12px; top:118px), a centered glass share sheet, an incoming
// challenge banner for ?challenge=SECONDS&from=best links, and a toast.
// Reads best/last/streak from window.DropMeta / localStorage "dw_meta_v1"
// when present, listens for 'dw:finish' / 'dw:state', and uses
// window.__dwInstallPrompt for PWA install when the host provides one.
// English only. No external network calls (social buttons are plain
// intent links opened by the player's own tap).

(function initDropShare() {
  "use strict";
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__dwShareInit) return;
  window.__dwShareInit = true;

  // ---------------------------------------------------------------- helpers
  var GAME_TITLE = "Drop World: Journey to the Sea";
  var PAR_SECONDS = 300; // fallback challenge target before any finish
  var MEDALS = [
    { max: 255, name: "Gold", color: "#ffd166" },
    { max: 300, name: "Silver", color: "#dfe9f2" },
    { max: 390, name: "Bronze", color: "#e09a5a" }
  ];

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function num(v) {
    var n = typeof v === "string" ? parseFloat(v) : v;
    return (typeof n === "number" && isFinite(n) && n > 0) ? n : null;
  }
  function fmtTime(sec) { // M:SS.t
    if (!num(sec)) return "--:--";
    // Integer-tenths arithmetic (261.4 must read 4:21.4, not 4:21.3).
    var tt = Math.round(Math.max(0, sec) * 10);
    var m = Math.floor(tt / 600), rem = tt - m * 600;
    var ss = Math.floor(rem / 10);
    return m + ":" + (ss < 10 ? "0" : "") + ss + "." + (rem - ss * 10);
  }
  function fmtGap(sec) { // 4.2s / 1:05.0
    var a = Math.abs(sec);
    return a < 60 ? a.toFixed(1) + "s" : fmtTime(a);
  }
  function medalFor(sec) {
    if (!num(sec)) return null;
    for (var i = 0; i < MEDALS.length; i++) if (sec <= MEDALS[i].max) return MEDALS[i];
    return { max: Infinity, name: "Finisher", color: "#8cdbff" };
  }
  function baseUrl() {
    try {
      var u = new URL(window.location.href);
      u.search = ""; u.hash = "";
      return u.toString();
    } catch (e) {
      return String(window.location.href).split(/[?#]/)[0];
    }
  }
  // Wave 2: tiered challenge difficulty. The chosen tier scales the
  // target everywhere (link, code, texts, card) and persists locally.
  var TIERS = [
    { id: "gentle", name: "Gentle", factor: 1.15 },
    { id: "even", name: "Even", factor: 1 },
    { id: "spicy", name: "Spicy", factor: 0.9 }
  ];
  function currentTier() {
    for (var i = 0; i < TIERS.length; i++) {
      if (TIERS[i].id === state.tier) return TIERS[i];
    }
    return TIERS[1];
  }
  function challengeSeconds() {
    var base = state.best || state.last || PAR_SECONDS;
    return Math.round(base * currentTier().factor * 10) / 10;
  }
  function challengeUrl() {
    var sec = Math.round(challengeSeconds() * 10) / 10;
    return baseUrl() + "?challenge=" + sec + "&from=best";
  }

  // ------------------------------------------------------------ meta / state
  var state = {
    best: null, last: null, streak: null, medalName: null,
    challenge: null, challengeFrom: null, finishedThisSession: false,
    tier: "even"
  };
  try {
    var savedTier = window.localStorage.getItem("dw_share_tier_v1");
    if (savedTier === "gentle" || savedTier === "even" || savedTier === "spicy") {
      state.tier = savedTier;
    }
  } catch (e) { /* private mode: default tier */ }

  function pickNum(obj, keys, depth) {
    if (!obj || typeof obj !== "object" || depth > 3) return null;
    var i, v;
    for (i = 0; i < keys.length; i++) {
      v = obj[keys[i]];
      if (num(v)) return num(v);
      if (v && typeof v === "object") { // e.g. bestRun: {time: 123}
        var inner = pickNum(v, ["time", "sec", "seconds", "value", "best"], depth + 1);
        if (inner) return inner;
      }
    }
    var nest = ["stats", "profile", "daily", "progress", "meta"];
    for (i = 0; i < nest.length; i++) {
      v = pickNum(obj[nest[i]], keys, depth + 1);
      if (v) return v;
    }
    return null;
  }
  function pickStr(obj, keys) {
    if (!obj || typeof obj !== "object") return null;
    for (var i = 0; i < keys.length; i++) {
      if (typeof obj[keys[i]] === "string" && obj[keys[i]]) return obj[keys[i]];
    }
    return null;
  }

  function readMeta() {
    var meta = null;
    try {
      if (window.DropMeta && typeof window.DropMeta.get === "function") {
        meta = window.DropMeta.get();
      }
    } catch (e) { meta = null; }
    if (!meta || typeof meta !== "object") {
      try {
        var raw = window.localStorage.getItem("dw_meta_v1");
        if (raw) meta = JSON.parse(raw);
      } catch (e) { meta = null; }
    }
    if (meta && typeof meta === "object") {
      var best = pickNum(meta, ["best", "bestTime", "best_time", "bestSec",
        "bestSeconds", "bestRun", "fastest", "record"], 0);
      var last = pickNum(meta, ["last", "lastTime", "last_time", "lastSec",
        "lastRun", "latest", "recent"], 0);
      var streak = pickNum(meta, ["streak", "currentStreak", "dailyStreak",
        "streakDays", "dayStreak"], 0);
      if (best) state.best = state.best ? Math.min(state.best, best) : best;
      if (last && !state.finishedThisSession) state.last = last;
      if (streak) state.streak = Math.round(streak);
      var medal = pickStr(meta, ["medal", "bestMedal", "medalName"]);
      if (medal) state.medalName = medal;
    }
    // Pre-meta fallback: the race module's own stored best, if any.
    if (!state.best) {
      try {
        var raceRaw = window.localStorage.getItem("dropworld.race.best.v1");
        if (raceRaw) {
          var race = JSON.parse(raceRaw);
          if (race && num(race.time)) state.best = num(race.time);
        }
      } catch (e) { /* private mode: share still works without a best */ }
    }
    return state;
  }

  function parseChallenge() {
    try {
      var q = new URLSearchParams(window.location.search);
      var c = num(parseFloat(q.get("challenge")));
      // Sanity window: a real run is well under an hour, never a few seconds.
      if (c && c >= 20 && c <= 3600) {
        state.challenge = c;
        var from = q.get("from");
        state.challengeFrom = from ? String(from).slice(0, 24) : null;
      }
    } catch (e) { /* malformed query: no banner */ }
  }

  // ------------------------------------------------------------- share texts
  function resultLine() {
    if (state.last && state.best && Math.abs(state.last - state.best) < 0.05) {
      return "I reached the sea in " + fmtTime(state.last) +
        " - a new personal best!";
    }
    if (state.last) return "I reached the sea in " + fmtTime(state.last) + "!";
    if (state.best) return "My best journey to the sea is " + fmtTime(state.best) + ".";
    return "Guide a little droplet across plain, desert and forest to the ocean.";
  }
  function shareText() {
    var medal = medalFor(state.last || state.best);
    var bits = ["\uD83D\uDCA7 " + GAME_TITLE, resultLine()];
    if (medal && (state.last || state.best)) bits.push(medal.name + " medal pace.");
    if (state.challenge && state.last) {
      bits.push(state.last < state.challenge
        ? "Challenge beaten by " + fmtGap(state.challenge - state.last) + "!"
        : "So close to the " + fmtTime(state.challenge) + " challenge.");
    }
    bits.push("Think you can beat " + fmtTime(challengeSeconds()) + "?");
    return bits.join(" ");
  }
  function dailyText() {
    var d = new Date();
    var iso = d.getFullYear() + "-" +
      String(d.getMonth() + 1).padStart(2, "0") + "-" +
      String(d.getDate()).padStart(2, "0");
    var lines = ["\uD83D\uDCA7 Drop World Daily - " + iso, resultLine()];
    if (state.streak) {
      lines.push("\uD83D\uDD25 " + state.streak + "-day streak");
    }
    lines.push("Beat my " + fmtTime(challengeSeconds()) + ": " + challengeUrl());
    return lines.join("\n");
  }
  // Short copyable code (QR-like fallback): encodes the challenge target
  // plus a checksum so a friend can read/type it anywhere.
  function codeChecksum(body) {
    var sum = 0, seed = "DW" + body + baseUrl();
    for (var i = 0; i < seed.length; i++) sum = (sum * 31 + seed.charCodeAt(i)) >>> 0;
    var check = (sum % 1296).toString(36).toUpperCase();
    while (check.length < 2) check = "0" + check;
    return check;
  }
  function shareCode() {
    var sec = Math.round(challengeSeconds() * 10);
    var body = sec.toString(36).toUpperCase();
    while (body.length < 4) body = "0" + body;
    return "DW-" + body + "-" + codeChecksum(body);
  }
  // Wave 2: decode a pasted share code back into a live challenge.
  // Returns the target seconds, or null when malformed / bad checksum.
  function decodeShareCode(raw) {
    var m = /DW-([0-9A-Z]{4,})-([0-9A-Z]{2})/.exec(
      String(raw || "").toUpperCase());
    if (!m) return null;
    if (codeChecksum(m[1]) !== m[2]) return null;
    var sec = parseInt(m[1], 36) / 10;
    return (sec >= 20 && sec <= 3600) ? sec : null;
  }
  // Wave 2: Markdown snippet for Discord, forums and READMEs.
  function markdownText() {
    var lines = ["**" + GAME_TITLE + "** \uD83D\uDCA7", "> " + resultLine()];
    var facts = [];
    if (state.best) facts.push("Best **" + fmtTime(state.best) + "**");
    if (state.last) facts.push("Last run **" + fmtTime(state.last) + "**");
    if (state.streak) facts.push("\uD83D\uDD25 " + state.streak + "-day streak");
    facts.push(currentTier().name + " challenge");
    lines.push("- " + facts.join(" \u00B7 "));
    lines.push("[Beat " + fmtTime(challengeSeconds()) + "](" +
      challengeUrl() + ")");
    return lines.join("\n");
  }

  // ------------------------------------------------------------------- CSS
  var CSS = [
    ".dw-share-btn{position:fixed;right:12px;top:118px;z-index:15;width:44px;height:44px;",
    "border-radius:50%;display:flex;align-items:center;justify-content:center;cursor:pointer;",
    "color:#fff;font-family:inherit;padding:0;touch-action:manipulation;user-select:none;",
    "-webkit-user-select:none;-webkit-tap-highlight-color:transparent;",
    "border:1px solid var(--glass-border,rgba(190,230,255,.55));",
    "background:var(--glass-bg,linear-gradient(145deg,rgba(255,255,255,.26),rgba(10,40,66,.5)));",
    "box-shadow:var(--glass-shadow,0 6px 18px rgba(4,28,24,.35));",
    "-webkit-backdrop-filter:blur(10px) saturate(1.4);backdrop-filter:blur(10px) saturate(1.4);",
    "transition:transform .12s,background .18s}",
    ".dw-share-btn:active{transform:scale(.93);",
    "background:linear-gradient(145deg,rgba(140,219,255,.75),rgba(24,116,214,.7))}",
    ".dw-share-btn:focus-visible,.dw-share-x:focus-visible,.dw-share-item:focus-visible,",
    ".dw-share-banner button:focus-visible{outline:3px solid #ffd166;outline-offset:2px}",
    ".dw-share-btn svg{width:20px;height:20px;fill:none;stroke:#fff;stroke-width:2;",
    "stroke-linecap:round;stroke-linejoin:round;filter:drop-shadow(0 1px 2px rgba(0,40,80,.6))}",
    ".dw-share-badge{position:absolute;top:-3px;right:-3px;min-width:16px;height:16px;",
    "padding:0 4px;border-radius:99px;background:#ffd166;color:#5a3c00;font-size:10px;",
    "font-weight:800;line-height:16px;text-align:center;display:none;",
    "box-shadow:0 2px 6px rgba(0,0,0,.35)}",
    ".dw-share-btn.has-badge .dw-share-badge{display:block}",
    "@keyframes dwSharePulse{0%,100%{box-shadow:0 0 0 0 rgba(255,209,102,.0)}",
    "50%{box-shadow:0 0 0 9px rgba(255,209,102,.45)}}",
    ".dw-share-btn.pulse{animation:dwSharePulse 1s ease-in-out 3}",
    // incoming-challenge banner, top-centre below the HUD pill
    ".dw-share-banner{position:fixed;z-index:16;top:calc(64px + env(safe-area-inset-top));",
    "left:50%;transform:translateX(-50%);width:min(430px,calc(100vw - 24px));box-sizing:border-box;",
    "display:none;align-items:center;gap:10px;padding:10px 12px;border-radius:18px;color:#fff;",
    "font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;",
    "border:1px solid var(--glass-border,rgba(190,230,255,.55));",
    "background:linear-gradient(150deg,rgba(255,209,102,.34),rgba(10,40,66,.62) 60%);",
    "box-shadow:var(--glass-shadow,0 6px 18px rgba(4,28,24,.35));",
    "-webkit-backdrop-filter:blur(10px) saturate(1.4);backdrop-filter:blur(10px) saturate(1.4);",
    "text-shadow:0 1px 3px rgba(0,40,80,.55)}",
    ".dw-share-banner.show{display:flex}",
    ".dw-share-banner.won{background:linear-gradient(150deg,rgba(110,231,160,.42),rgba(8,60,40,.62) 62%)}",
    ".dw-share-banner.lost{background:linear-gradient(150deg,rgba(255,150,120,.36),rgba(50,30,60,.62) 62%)}",
    ".dw-share-banner .dw-b-ico{font-size:22px;flex:none}",
    ".dw-share-banner .dw-b-txt{flex:1;min-width:0;font-size:13.5px;line-height:1.4}",
    ".dw-share-banner .dw-b-txt b{font-size:14.5px}",
    ".dw-share-banner button{flex:none;border:1px solid rgba(255,255,255,.55);cursor:pointer;",
    "background:rgba(255,255,255,.18);color:#fff;border-radius:999px;font-family:inherit;",
    "font-size:12.5px;font-weight:700;padding:7px 12px;min-height:36px;touch-action:manipulation}",
    ".dw-share-banner .dw-b-close{width:32px;height:32px;min-height:32px;padding:0;border-radius:50%}",
    // share sheet overlay + panel
    ".dw-share-overlay{position:fixed;inset:0;z-index:18;display:none;align-items:center;",
    "justify-content:center;padding:14px;box-sizing:border-box;background:rgba(4,22,38,.46)}",
    ".dw-share-overlay.open{display:flex}",
    ".dw-share-panel{width:min(380px,100%);max-height:calc(100dvh - 28px);overflow-y:auto;",
    "overscroll-behavior:contain;touch-action:pan-y;-webkit-overflow-scrolling:touch;",
    "box-sizing:border-box;border-radius:24px;padding:18px;color:#fff;",
    "font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;",
    "border:1px solid var(--glass-border,rgba(190,230,255,.55));",
    "background:linear-gradient(160deg,rgba(255,255,255,.24),rgba(10,32,54,.66) 58%,rgba(10,32,54,.78));",
    "box-shadow:var(--glass-shadow,0 10px 30px rgba(4,28,24,.45));",
    "-webkit-backdrop-filter:blur(14px) saturate(1.4);backdrop-filter:blur(14px) saturate(1.4)}",
    ".dw-share-head{display:flex;align-items:flex-start;gap:10px}",
    ".dw-share-title{flex:1;font-size:19px;font-weight:800;line-height:1.25;",
    "text-shadow:0 2px 8px rgba(0,40,80,.5)}",
    ".dw-share-sub{font-size:13px;opacity:.92;line-height:1.45;margin-top:3px}",
    ".dw-share-x{flex:none;width:36px;height:36px;border-radius:50%;cursor:pointer;color:#fff;",
    "border:1px solid rgba(255,255,255,.5);background:rgba(255,255,255,.16);font-size:16px;",
    "font-family:inherit;touch-action:manipulation}",
    ".dw-share-stats{display:flex;gap:8px;margin:14px 0 4px}",
    ".dw-share-stat{flex:1;text-align:center;padding:9px 4px;border-radius:14px;",
    "background:rgba(255,255,255,.13);border:1px solid rgba(255,255,255,.28)}",
    ".dw-share-stat .k{font-size:10.5px;font-weight:700;letter-spacing:.08em;opacity:.85}",
    ".dw-share-stat .v{font-size:16px;font-weight:800;margin-top:2px;white-space:nowrap}",
    ".dw-share-grid{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin-top:12px}",
    ".dw-share-item{display:flex;align-items:center;justify-content:center;gap:7px;",
    "min-height:48px;padding:10px 8px;border-radius:15px;cursor:pointer;color:#fff;",
    "font-family:inherit;font-size:13.5px;font-weight:700;text-align:center;line-height:1.25;",
    "border:1px solid rgba(190,230,255,.5);touch-action:manipulation;",
    "background:linear-gradient(145deg,rgba(255,255,255,.22),rgba(16,70,120,.42));",
    "transition:transform .12s,background .18s}",
    ".dw-share-item:active{transform:scale(.97);",
    "background:linear-gradient(145deg,rgba(140,219,255,.7),rgba(24,116,214,.65))}",
    ".dw-share-item.wide{grid-column:1/-1}",
    ".dw-share-item.primary{background:linear-gradient(145deg,rgba(140,219,255,.85),rgba(24,116,214,.8));",
    "border-color:rgba(255,255,255,.75);font-size:15px;min-height:54px}",
    ".dw-share-item:disabled{opacity:.45;cursor:default}",
    ".dw-share-note{font-size:12px;line-height:1.55;opacity:.92;margin-top:12px;",
    "padding:10px 12px;border-radius:13px;background:rgba(4,24,44,.38);",
    "border:1px solid rgba(255,255,255,.22);display:none}",
    ".dw-share-note.show{display:block}",
    ".dw-share-code{display:flex;align-items:center;gap:12px;margin-top:12px;",
    "padding:10px 12px;border-radius:15px;background:rgba(255,255,255,.12);",
    "border:1px dashed rgba(255,255,255,.45)}",
    ".dw-share-code canvas{flex:none;width:56px;height:56px;border-radius:8px;background:#fff}",
    ".dw-share-code .dw-c-txt{flex:1;min-width:0}",
    ".dw-share-code .dw-c-k{font-size:10.5px;font-weight:700;letter-spacing:.08em;opacity:.85}",
    ".dw-share-code .dw-c-v{font:800 17px ui-monospace,SFMono-Regular,Menlo,monospace;",
    "letter-spacing:.06em;margin:2px 0}",
    ".dw-share-code .dw-c-s{font-size:11.5px;opacity:.88;line-height:1.4}",
    ".dw-share-code button{flex:none;border:1px solid rgba(255,255,255,.55);cursor:pointer;",
    "background:rgba(255,255,255,.18);color:#fff;border-radius:999px;font-family:inherit;",
    "font-size:12.5px;font-weight:700;padding:8px 13px;min-height:38px;touch-action:manipulation}",
    ".dw-share-tiers{grid-column:1/-1;display:flex;gap:6px;padding:5px;border-radius:15px;",
    "background:rgba(4,24,44,.38);border:1px solid rgba(255,255,255,.22)}",
    ".dw-share-tier{flex:1;border:0;border-radius:11px;cursor:pointer;color:#fff;",
    "background:transparent;font-family:inherit;font-size:12.5px;font-weight:700;",
    "padding:8px 2px;min-height:40px;touch-action:manipulation;line-height:1.3}",
    ".dw-share-tier small{display:block;font-size:11px;font-weight:600;opacity:.85}",
    ".dw-share-tier[aria-pressed='true']{background:linear-gradient(145deg,",
    "rgba(140,219,255,.85),rgba(24,116,214,.8));box-shadow:0 3px 10px rgba(4,28,24,.35)}",
    ".dw-share-tier:focus-visible,.dw-share-codein input:focus-visible,",
    ".dw-share-codein button:focus-visible{outline:3px solid #ffd166;outline-offset:2px}",
    ".dw-share-codein{display:flex;gap:8px;margin-top:10px}",
    ".dw-share-codein input{flex:1;min-width:0;box-sizing:border-box;border-radius:13px;",
    "border:1px solid rgba(190,230,255,.5);background:rgba(4,24,44,.5);color:#fff;",
    "font:700 14px ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.05em;",
    "padding:10px 12px;text-transform:uppercase}",
    ".dw-share-codein input::placeholder{color:rgba(255,255,255,.55);",
    "text-transform:none;letter-spacing:0;font-family:inherit;font-weight:600}",
    ".dw-share-codein button{flex:none;border:1px solid rgba(255,255,255,.55);cursor:pointer;",
    "background:linear-gradient(145deg,rgba(140,219,255,.8),rgba(24,116,214,.75));color:#fff;",
    "border-radius:13px;font-family:inherit;font-size:13px;font-weight:800;",
    "padding:10px 16px;min-height:44px;touch-action:manipulation}",
    ".dw-share-offline{font-size:12px;line-height:1.5;margin-top:10px;text-align:center;",
    "opacity:.92;font-weight:600}",
    ".dw-share-status{min-height:18px;font-size:12.5px;text-align:center;margin-top:11px;",
    "color:#bfeaff;font-weight:600}",
    ".dw-share-toast{position:fixed;z-index:19;left:50%;bottom:calc(96px + env(safe-area-inset-bottom));",
    "transform:translate(-50%,14px);max-width:calc(100vw - 32px);box-sizing:border-box;",
    "padding:10px 16px;border-radius:999px;color:#fff;font-size:13.5px;font-weight:700;",
    "text-align:center;pointer-events:none;opacity:0;transition:opacity .25s,transform .25s;",
    "font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;",
    "border:1px solid var(--glass-border,rgba(190,230,255,.55));",
    "background:linear-gradient(145deg,rgba(40,110,170,.88),rgba(10,40,66,.92));",
    "box-shadow:0 8px 22px rgba(4,28,24,.45)}",
    ".dw-share-toast.show{opacity:1;transform:translate(-50%,0)}",
    "@media (pointer:coarse){.dw-share-btn,.dw-share-banner,.dw-share-panel{",
    "-webkit-backdrop-filter:none;backdrop-filter:none}",
    ".dw-share-panel{background:linear-gradient(160deg,rgba(38,92,140,.96),rgba(10,32,54,.97))}}",
    "@media (prefers-reduced-motion:reduce){.dw-share-btn.pulse{animation:none}",
    ".dw-share-btn,.dw-share-item,.dw-share-toast{transition:none}}",
    "@media (prefers-reduced-transparency:reduce){.dw-share-btn,.dw-share-banner,.dw-share-panel{",
    "-webkit-backdrop-filter:none;backdrop-filter:none;background:rgba(10,38,64,.94)}}"
  ].join("");

  // ------------------------------------------------------------------- DOM
  var els = {};
  var lastFocus = null;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function item(label, cls, onClick) {
    var b = el("button", "dw-share-item" + (cls ? " " + cls : ""), label);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  function build() {
    var style = el("style");
    style.id = "dw-share-style";
    style.textContent = CSS;
    document.head.appendChild(style);

    // Share button: top-right column, clear of joystick / jump controls.
    var btn = el("button", "dw-share-btn");
    btn.type = "button";
    btn.setAttribute("aria-label", "Share Drop World");
    btn.setAttribute("aria-haspopup", "dialog");
    btn.title = "Share";
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/>' +
      '<circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>' +
      '<span class="dw-share-badge" aria-hidden="true">!</span>';
    btn.addEventListener("click", openSheet);
    document.body.appendChild(btn);
    els.btn = btn;

    // Incoming challenge banner.
    var banner = el("div", "dw-share-banner");
    banner.setAttribute("role", "status");
    var bIco = el("span", "dw-b-ico", "\uD83C\uDFC1");
    var bTxt = el("div", "dw-b-txt");
    var bShare = el("button", null, "Share result");
    bShare.type = "button";
    bShare.style.display = "none";
    bShare.addEventListener("click", openSheet);
    var bClose = el("button", "dw-b-close", "\u00D7");
    bClose.type = "button";
    bClose.setAttribute("aria-label", "Dismiss challenge banner");
    bClose.addEventListener("click", function () {
      banner.classList.remove("show");
      try { window.sessionStorage.setItem("dw_share_banner_dismissed", "1"); }
      catch (e) { /* ignore */ }
    });
    banner.appendChild(bIco); banner.appendChild(bTxt);
    banner.appendChild(bShare); banner.appendChild(bClose);
    document.body.appendChild(banner);
    els.banner = banner; els.bannerTxt = bTxt; els.bannerShare = bShare;

    // Share sheet.
    var overlay = el("div", "dw-share-overlay");
    var panel = el("div", "dw-share-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "Share Drop World");

    var head = el("div", "dw-share-head");
    var headTxt = el("div");
    headTxt.style.flex = "1";
    els.title = el("div", "dw-share-title", "Share the journey");
    els.sub = el("div", "dw-share-sub", resultLine());
    headTxt.appendChild(els.title); headTxt.appendChild(els.sub);
    var x = el("button", "dw-share-x", "\u00D7");
    x.type = "button";
    x.setAttribute("aria-label", "Close share panel");
    x.addEventListener("click", closeSheet);
    head.appendChild(headTxt); head.appendChild(x);
    panel.appendChild(head);

    var stats = el("div", "dw-share-stats");
    els.statBest = statBox(stats, "BEST");
    els.statLast = statBox(stats, "LAST RUN");
    els.statMedal = statBox(stats, "MEDAL");
    panel.appendChild(stats);

    var grid = el("div", "dw-share-grid");
    els.nativeBtn = item("Share\u2026", "primary wide", nativeShare);
    grid.appendChild(els.nativeBtn);
    els.copyLinkBtn = item("Copy link", "", function () {
      copyText(baseUrl(), "Link copied - send it to a friend!");
    });
    grid.appendChild(els.copyLinkBtn);
    els.challengeBtn = item("Copy challenge link", "", function () {
      copyText(challengeUrl(),
        "Challenge copied - beat " + fmtTime(challengeSeconds()) + "!");
    });
    grid.appendChild(els.challengeBtn);
    // Wave 2: challenge difficulty tiers (Gentle / Even / Spicy).
    var tierRow = el("div", "dw-share-tiers");
    tierRow.setAttribute("role", "group");
    tierRow.setAttribute("aria-label", "Challenge difficulty");
    els.tierBtns = TIERS.map(function (tier) {
      var b = el("button", "dw-share-tier");
      b.type = "button";
      b.setAttribute("aria-pressed", tier.id === state.tier ? "true" : "false");
      b.addEventListener("click", function () {
        state.tier = tier.id;
        try { window.localStorage.setItem("dw_share_tier_v1", tier.id); }
        catch (e) { /* private mode */ }
        refresh();
        setStatus(tier.name + " challenge: beat " +
          fmtTime(challengeSeconds()) + ".");
      });
      tierRow.appendChild(b);
      return b;
    });
    grid.appendChild(tierRow);
    grid.appendChild(item("Download share card", "", downloadCard));
    els.cardShareBtn = item("Share card image", "", shareCardImage);
    grid.appendChild(els.cardShareBtn);
    grid.appendChild(item("Share on X", "", function () { intentShare("x"); }));
    grid.appendChild(item("WhatsApp", "", function () { intentShare("whatsapp"); }));
    grid.appendChild(item("Telegram", "", function () { intentShare("telegram"); }));
    els.dailyBtn = item("Copy daily result", "", function () {
      copyText(dailyText(), state.streak
        ? "Daily result copied - " + state.streak + "-day streak!"
        : "Daily result copied!");
    });
    grid.appendChild(els.dailyBtn);
    // Wave 2: Markdown snippet + email intent.
    grid.appendChild(item("Copy Markdown", "", function () {
      copyText(markdownText(), "Markdown copied - paste it anywhere!");
    }));
    grid.appendChild(item("Share by email", "", emailShare));
    els.installBtn = item("Install app", "wide", installApp);
    grid.appendChild(els.installBtn);
    panel.appendChild(grid);

    els.installNote = el("div", "dw-share-note");
    panel.appendChild(els.installNote);
    // Wave 2: live offline-readiness indicator under the install button.
    els.offlineNote = el("div", "dw-share-offline", "");
    els.offlineNote.setAttribute("aria-live", "polite");
    panel.appendChild(els.offlineNote);

    // QR-like fallback: decorative code pattern + copyable short text code.
    var codeBox = el("div", "dw-share-code");
    els.codeCanvas = document.createElement("canvas");
    els.codeCanvas.width = 112; els.codeCanvas.height = 112;
    els.codeCanvas.setAttribute("aria-hidden", "true");
    var codeTxt = el("div", "dw-c-txt");
    codeTxt.appendChild(el("div", "dw-c-k", "SHARE CODE"));
    els.codeVal = el("div", "dw-c-v", shareCode());
    codeTxt.appendChild(els.codeVal);
    els.codeSub = el("div", "dw-c-s", "");
    codeTxt.appendChild(els.codeSub);
    var codeCopy = el("button", null, "Copy");
    codeCopy.type = "button";
    codeCopy.addEventListener("click", function () {
      copyText(shareCode() + " - beat " + fmtTime(challengeSeconds()) +
        " in Drop World: " + challengeUrl(), "Share code copied!");
    });
    codeBox.appendChild(els.codeCanvas);
    codeBox.appendChild(codeTxt);
    codeBox.appendChild(codeCopy);
    panel.appendChild(codeBox);

    // Wave 2: paste a friend's share code to accept their challenge.
    var codeIn = el("div", "dw-share-codein");
    els.codeInput = document.createElement("input");
    els.codeInput.type = "text";
    els.codeInput.placeholder = "Got a code? Paste DW-XXXX-XX";
    els.codeInput.setAttribute("aria-label", "Paste a share code");
    els.codeInput.setAttribute("autocomplete", "off");
    els.codeInput.setAttribute("spellcheck", "false");
    var applyBtn = el("button", null, "Accept");
    applyBtn.type = "button";
    applyBtn.addEventListener("click", applyShareCode);
    els.codeInput.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); applyShareCode(); }
    });
    codeIn.appendChild(els.codeInput);
    codeIn.appendChild(applyBtn);
    panel.appendChild(codeIn);

    els.status = el("div", "dw-share-status");
    els.status.setAttribute("aria-live", "polite");
    panel.appendChild(els.status);

    overlay.appendChild(panel);
    overlay.addEventListener("click", function (ev) {
      if (ev.target === overlay) closeSheet();
    });
    document.body.appendChild(overlay);
    els.overlay = overlay; els.panel = panel;

    els.toast = el("div", "dw-share-toast");
    els.toast.setAttribute("aria-live", "polite");
    document.body.appendChild(els.toast);
  }
  function statBox(parent, label) {
    var box = el("div", "dw-share-stat");
    box.appendChild(el("div", "k", label));
    var v = el("div", "v", "--");
    box.appendChild(v);
    parent.appendChild(box);
    return v;
  }

  // -------------------------------------------------------------- feedback
  var toastTimer = 0;
  function toast(msg) {
    if (window.DropMeta && typeof window.DropMeta.toast === "function" &&
        !els.overlay.classList.contains("open")) {
      try { window.DropMeta.toast(msg); return; } catch (e) { /* fall through */ }
    }
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.classList.add("show");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      els.toast.classList.remove("show");
    }, 2600);
  }
  function setStatus(msg) { if (els.status) els.status.textContent = msg || ""; }

  function copyText(text, okMsg) {
    function done() { setStatus(okMsg); toast(okMsg); }
    function fallback() {
      try {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, text.length);
        var ok = document.execCommand("copy");
        document.body.removeChild(ta);
        if (ok) { done(); return; }
      } catch (e) { /* show the text for manual copying below */ }
      setStatus("Copy this: " + text);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else fallback();
  }

  // ------------------------------------------------------------- sheet logic
  function refresh() {
    readMeta();
    if (!els.overlay) return;
    var medal = medalFor(state.last || state.best);
    els.sub.textContent = resultLine();
    els.statBest.textContent = state.best ? fmtTime(state.best) : "--:--";
    els.statLast.textContent = state.last ? fmtTime(state.last) : "--:--";
    els.statMedal.textContent = medal && (state.last || state.best)
      ? medal.name : (state.medalName || "--");
    els.statMedal.style.color = medal ? medal.color : "";
    els.challengeBtn.textContent =
      "Copy challenge (" + fmtTime(challengeSeconds()) + ")";
    els.dailyBtn.textContent = state.streak
      ? "Copy daily (" + state.streak + "-day streak)"
      : "Copy daily result";
    els.nativeBtn.textContent = navigator.share ? "Share\u2026" : "Share (copy text)";
    els.codeVal.textContent = shareCode();
    els.codeSub.textContent = "Beat " + fmtTime(challengeSeconds()) +
      " - type or paste this code anywhere.";
    drawCodePattern();
    if (els.tierBtns) {
      var base = state.best || state.last || PAR_SECONDS;
      els.tierBtns.forEach(function (b, i) {
        b.innerHTML = "";
        b.appendChild(document.createTextNode(TIERS[i].name));
        var small = el("small", null,
          "beat " + fmtTime(Math.round(base * TIERS[i].factor * 10) / 10));
        b.appendChild(small);
        b.setAttribute("aria-pressed",
          TIERS[i].id === state.tier ? "true" : "false");
      });
    }
    updateInstallBtn();
    updateOfflineStatus();
    els.btn.classList.toggle("has-badge",
      !!(state.challenge && !state.finishedThisSession));
  }

  function openSheet() {
    refresh();
    lastFocus = document.activeElement;
    setStatus("");
    els.overlay.classList.add("open");
    els.btn.classList.remove("pulse");
    var first = els.panel.querySelector(".dw-share-x");
    if (first) first.focus();
  }
  function closeSheet() {
    els.overlay.classList.remove("open");
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function sheetOpen() {
    return !!(els.overlay && els.overlay.classList.contains("open"));
  }

  // -------------------------------------------------------------- share acts
  function nativeShare() {
    var payload = { title: GAME_TITLE, text: shareText(), url: challengeUrl() };
    if (navigator.share) {
      navigator.share(payload).then(function () {
        setStatus("Shared - good luck to your challenger!");
      }, function (err) {
        if (err && err.name === "AbortError") setStatus("");
        else copyText(payload.text + " " + payload.url, "Share text copied!");
      });
    } else {
      copyText(payload.text + " " + payload.url, "Share text copied!");
    }
  }

  function intentShare(net) {
    var text = shareText(), url = challengeUrl(), href = null;
    if (net === "x") {
      href = "https://twitter.com/intent/tweet?text=" +
        encodeURIComponent(text) + "&url=" + encodeURIComponent(url);
    } else if (net === "whatsapp") {
      href = "https://wa.me/?text=" + encodeURIComponent(text + " " + url);
    } else if (net === "telegram") {
      href = "https://t.me/share/url?url=" + encodeURIComponent(url) +
        "&text=" + encodeURIComponent(text);
    }
    if (!href) return;
    var win = window.open(href, "_blank", "noopener,noreferrer");
    if (!win) copyText(text + " " + url, "Popup blocked - share text copied!");
    else setStatus("Opening " +
      (net === "x" ? "X" : net === "whatsapp" ? "WhatsApp" : "Telegram") + "\u2026");
  }

  // Wave 2: email intent (subject + body pre-filled, player's mail app).
  function emailShare() {
    var href = "mailto:?subject=" +
      encodeURIComponent(GAME_TITLE + " - beat " +
        fmtTime(challengeSeconds()) + "!") +
      "&body=" + encodeURIComponent(shareText() + "\n\n" + challengeUrl());
    setStatus("Opening your mail app\u2026");
    window.location.href = href;
  }

  // Wave 2: accept a pasted share code as the live challenge target.
  function applyShareCode() {
    var sec = decodeShareCode(els.codeInput.value);
    if (!sec) {
      setStatus("That code did not check out - copy it exactly and retry.");
      els.codeInput.focus();
      els.codeInput.select();
      return;
    }
    state.challenge = sec;
    state.challengeFrom = "code";
    state.finishedThisSession = false;
    try {
      window.sessionStorage.removeItem("dw_share_banner_dismissed");
      var u = new URL(window.location.href);
      u.searchParams.set("challenge", String(sec));
      u.searchParams.set("from", "code");
      window.history.replaceState(null, "", u.toString());
    } catch (e) { /* banner still shows without the URL update */ }
    els.codeInput.value = "";
    showChallengeBanner();
    refresh();
    setStatus("Challenge accepted - beat " + fmtTime(sec) + ". Good luck!");
    toast("Challenge accepted: beat " + fmtTime(sec) + "!");
  }

  // Wave 2: tell the player whether offline play is actually ready,
  // based on the service worker controlling this page + its caches.
  var offlineToken = 0;
  function updateOfflineStatus() {
    if (!els.offlineNote) return;
    var token = ++offlineToken;
    function show(msg) {
      if (token === offlineToken && els.offlineNote) {
        els.offlineNote.textContent = msg;
      }
    }
    if (!("serviceWorker" in navigator)) {
      show("Offline play is not supported in this browser.");
      return;
    }
    if (!navigator.serviceWorker.controller) {
      show("\u23F3 Preparing offline play - keep this tab open a moment.");
      return;
    }
    if (window.caches && caches.keys) {
      caches.keys().then(function (keys) {
        show(keys.length
          ? "\u2713 Offline ready - the journey works without a connection."
          : "\u23F3 Preparing offline play - keep this tab open a moment.");
      }, function () {
        show("\u2713 Offline ready - the journey works without a connection.");
      });
    } else {
      show("\u2713 Offline ready - the journey works without a connection.");
    }
  }

  // ------------------------------------------------------ share-card image
  function drawDroplet(ctx, cx, cy, r) {
    var g = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.3, r * 0.1,
      cx, cy, r * 1.25);
    g.addColorStop(0, "#eaf9ff"); g.addColorStop(0.3, "#8cdbff");
    g.addColorStop(0.65, "#34a4f5"); g.addColorStop(1, "#1463b8");
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 1.45);
    ctx.bezierCurveTo(cx + r * 0.95, cy - r * 0.35, cx + r, cy + r * 0.25,
      cx + r, cy + r * 0.55);
    ctx.bezierCurveTo(cx + r, cy + r * 1.25, cx + r * 0.55, cy + r * 1.6,
      cx, cy + r * 1.6);
    ctx.bezierCurveTo(cx - r * 0.55, cy + r * 1.6, cx - r, cy + r * 1.25,
      cx - r, cy + r * 0.55);
    ctx.bezierCurveTo(cx - r, cy + r * 0.25, cx - r * 0.95, cy - r * 0.35,
      cx, cy - r * 1.45);
    ctx.closePath();
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.65)";
    ctx.lineWidth = 3;
    ctx.stroke();
    // highlight + happy face
    ctx.beginPath();
    ctx.ellipse(cx - r * 0.38, cy + r * 0.1, r * 0.16, r * 0.3, -0.5, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,.75)";
    ctx.fill();
    ctx.fillStyle = "#0b3556";
    [-0.32, 0.32].forEach(function (dx) {
      ctx.beginPath();
      ctx.arc(cx + dx * r, cy + r * 0.55, r * 0.09, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.72, r * 0.3, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.strokeStyle = "#0b3556";
    ctx.lineWidth = r * 0.07;
    ctx.lineCap = "round";
    ctx.stroke();
  }

  function makeCardCanvas() {
    readMeta();
    var W = 1200, H = 630;
    var c = document.createElement("canvas");
    c.width = W; c.height = H;
    var ctx = c.getContext("2d");
    var font = "'Avenir Next','Segoe UI',system-ui,-apple-system,Arial,sans-serif";

    // sky -> sea gradient
    var sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#5f9fd4"); sky.addColorStop(0.42, "#cfe6e4");
    sky.addColorStop(0.62, "#7fae62"); sky.addColorStop(0.8, "#2e7fa8");
    sky.addColorStop(1, "#1463b8");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // sun glow
    var sun = ctx.createRadialGradient(150, 70, 10, 150, 70, 340);
    sun.addColorStop(0, "rgba(255,246,205,.95)");
    sun.addColorStop(0.45, "rgba(255,238,190,.35)");
    sun.addColorStop(1, "rgba(255,238,190,0)");
    ctx.fillStyle = sun;
    ctx.fillRect(0, 0, W, H);

    // distant hills + meadow band
    ctx.fillStyle = "rgba(112,152,128,.65)";
    ctx.beginPath(); ctx.ellipse(180, 420, 520, 120, 0, Math.PI, 0); ctx.fill();
    ctx.fillStyle = "rgba(96,140,122,.6)";
    ctx.beginPath(); ctx.ellipse(1050, 430, 540, 130, 0, Math.PI, 0); ctx.fill();
    ctx.fillStyle = "rgba(77,125,66,.85)";
    ctx.beginPath(); ctx.ellipse(600, 560, 760, 150, 0, Math.PI, 0); ctx.fill();

    // sea waves along the bottom
    ctx.strokeStyle = "rgba(255,255,255,.55)";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    for (var row = 0; row < 3; row++) {
      var y = 548 + row * 30;
      for (var x = -20 + row * 46; x < W; x += 118) {
        ctx.beginPath();
        ctx.arc(x + 30, y, 30, Math.PI * 1.08, Math.PI * 1.92);
        ctx.stroke();
      }
    }
    // bubbles
    ctx.fillStyle = "rgba(255,255,255,.5)";
    [[1010, 120, 10], [1065, 175, 7], [965, 200, 6], [1105, 90, 5],
     [120, 300, 7], [75, 240, 5]].forEach(function (b) {
      ctx.beginPath(); ctx.arc(b[0], b[1], b[2], 0, Math.PI * 2); ctx.fill();
    });

    // hero droplet, left of centre
    ctx.save();
    ctx.shadowColor = "rgba(0,40,80,.4)";
    ctx.shadowBlur = 34; ctx.shadowOffsetY = 16;
    drawDroplet(ctx, 255, 255, 105);
    ctx.restore();

    // glass text panel
    var px = 445, py = 92, pw = 665, ph = 446;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(px, py, pw, ph, 34);
    else ctx.rect(px, py, pw, ph);
    var glass = ctx.createLinearGradient(px, py, px + pw, py + ph);
    glass.addColorStop(0, "rgba(255,255,255,.30)");
    glass.addColorStop(0.55, "rgba(10,40,66,.48)");
    glass.addColorStop(1, "rgba(10,32,54,.62)");
    ctx.fillStyle = glass;
    ctx.fill();
    ctx.strokeStyle = "rgba(190,230,255,.7)";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.fillStyle = "#ffffff";
    ctx.shadowColor = "rgba(0,40,80,.55)";
    ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
    ctx.font = "800 58px " + font;
    ctx.fillText("Drop World", px + 44, py + 82);
    ctx.font = "600 30px " + font;
    ctx.fillStyle = "#dff3ff";
    ctx.fillText("Journey to the Sea", px + 46, py + 126);

    var headline = state.last || state.best;
    var medal = medalFor(headline);
    ctx.fillStyle = "#ffffff";
    if (headline) {
      ctx.font = "700 27px " + font;
      ctx.fillText(state.last ? "I reached the sea in" : "My best journey",
        px + 46, py + 196);
      ctx.font = "800 104px " + font;
      ctx.fillText(fmtTime(headline), px + 42, py + 300);
    } else {
      ctx.font = "700 34px " + font;
      ctx.fillText("Can you guide the droplet", px + 46, py + 216);
      ctx.fillText("all the way to the ocean?", px + 46, py + 264);
    }

    // medal pill + best/last line
    var lineY = py + 356;
    if (medal && headline) {
      ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
      var label = medal.name.toUpperCase() + " MEDAL";
      ctx.font = "800 25px " + font;
      var tw = ctx.measureText(label).width + 44;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(px + 44, lineY - 36, tw, 48, 24);
      else ctx.rect(px + 44, lineY - 36, tw, 48);
      ctx.fillStyle = medal.color;
      ctx.fill();
      ctx.fillStyle = "#173a52";
      ctx.fillText(label, px + 66, lineY - 3);
      ctx.fillStyle = "#ffffff";
      ctx.shadowColor = "rgba(0,40,80,.55)";
      ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
    }
    ctx.font = "600 26px " + font;
    var sub = [];
    if (state.best) sub.push("Best " + fmtTime(state.best));
    if (state.last && state.best &&
        Math.abs(state.last - state.best) > 0.05) {
      sub.push("Last " + fmtTime(state.last));
    }
    if (state.streak) sub.push(state.streak + "-day streak");
    if (sub.length) ctx.fillText(sub.join("   \u00B7   "), px + 46, py + 412);

    // challenge + URL footer
    ctx.shadowBlur = 6;
    ctx.font = "700 27px " + font;
    ctx.fillStyle = "#ffe9a8";
    ctx.fillText("Beat " + fmtTime(challengeSeconds()) + " if you can!",
      56, H - 62);
    ctx.font = "600 24px " + font;
    ctx.fillStyle = "rgba(255,255,255,.95)";
    var shown = baseUrl().replace(/^https?:\/\//, "").replace(/\/$/, "");
    if (shown.length > 52) shown = shown.slice(0, 52) + "\u2026";
    ctx.fillText(shown, 56, H - 26);
    ctx.textAlign = "right";
    ctx.fillText(shareCode(), W - 48, H - 26);
    ctx.textAlign = "left";
    return c;
  }

  function cardBlob(cb) {
    var c = makeCardCanvas();
    if (c.toBlob) c.toBlob(function (b) { cb(b, c); }, "image/png");
    else cb(null, c);
  }
  function downloadCard() {
    cardBlob(function (blob, c) {
      var name = "drop-world-" +
        fmtTime(state.last || state.best || 0).replace(/[:.]/g, "-") + ".png";
      var a = document.createElement("a");
      a.download = name;
      if (blob && window.URL && URL.createObjectURL) {
        a.href = URL.createObjectURL(blob);
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
      } else {
        a.href = c.toDataURL("image/png");
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      setStatus("Share card saved (1200\u00D7630 PNG).");
      toast("Share card downloaded!");
    });
  }
  function shareCardImage() {
    cardBlob(function (blob) {
      var file = null;
      try {
        if (blob && typeof File !== "undefined") {
          file = new File([blob], "drop-world.png", { type: "image/png" });
        }
      } catch (e) { file = null; }
      if (file && navigator.share && navigator.canShare &&
          navigator.canShare({ files: [file] })) {
        navigator.share({
          title: GAME_TITLE, text: shareText(), url: challengeUrl(),
          files: [file]
        }).then(function () { setStatus("Card shared!"); },
          function (err) {
            if (!err || err.name !== "AbortError") downloadCard();
          });
      } else {
        setStatus("Image sharing is not supported here - downloading instead.");
        downloadCard();
      }
    });
  }

  // ------------------------------------------------------------ install app
  function isStandalone() {
    return (window.matchMedia &&
      window.matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true;
  }
  function platform() {
    var ua = navigator.userAgent || "";
    if (/iPad|iPhone|iPod/.test(ua) ||
        (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
    if (/Android/.test(ua)) return "android";
    if (/Macintosh|Mac OS/.test(ua)) return "mac";
    if (/Windows/.test(ua)) return "windows";
    return "other";
  }
  function installInstructions() {
    switch (platform()) {
      case "ios":
        return "On iPhone/iPad: tap the Share button in Safari, then " +
          "\u201CAdd to Home Screen\u201D, then Add. Drop World will " +
          "open full-screen like an app.";
      case "android":
        return "On Android: open the browser menu (\u22EE) and tap " +
          "\u201CInstall app\u201D or \u201CAdd to Home screen\u201D, " +
          "then confirm. Drop World will open full-screen like an app.";
      case "mac":
        return "On a Mac: in Safari choose File \u2192 Add to Dock, or in " +
          "Chrome/Edge click the install icon in the address bar.";
      case "windows":
        return "On Windows: in Chrome or Edge, click the install icon in " +
          "the address bar (or menu \u2192 Install Drop World).";
      default:
        return "Open your browser menu and choose \u201CInstall app\u201D " +
          "or \u201CAdd to Home screen\u201D to keep Drop World one tap away.";
    }
  }
  function updateInstallBtn() {
    if (!els.installBtn) return;
    if (isStandalone()) {
      els.installBtn.textContent = "Installed - enjoy the journey";
      els.installBtn.disabled = true;
    } else {
      els.installBtn.disabled = false;
      els.installBtn.textContent = window.__dwInstallPrompt
        ? "Install app" : "Add to Home Screen";
    }
  }
  function installApp() {
    var promptEvent = window.__dwInstallPrompt;
    if (promptEvent && typeof promptEvent.prompt === "function") {
      try {
        var shown = promptEvent.prompt();
        var choice = promptEvent.userChoice ||
          (shown && shown.then ? shown : null);
        if (choice && choice.then) {
          choice.then(function (res) {
            var outcome = res && res.outcome ? res.outcome : "dismissed";
            setStatus(outcome === "accepted"
              ? "Installing Drop World - see you on the home screen!"
              : "No problem - the game plays great in the browser too.");
            if (outcome === "accepted") window.__dwInstallPrompt = null;
            updateInstallBtn();
          }, function () { showInstallNote(); });
        } else {
          setStatus("Follow the install prompt to add Drop World.");
        }
        return;
      } catch (e) { /* fall through to instructions */ }
    }
    showInstallNote();
  }
  function showInstallNote() {
    els.installNote.textContent = installInstructions();
    els.installNote.classList.add("show");
    setStatus("Add Drop World to your home screen:");
  }
  // Capture the browser's install prompt if the host has not already.
  window.addEventListener("beforeinstallprompt", function (ev) {
    if (!window.__dwInstallPrompt) {
      ev.preventDefault();
      window.__dwInstallPrompt = ev;
    }
    updateInstallBtn();
  });
  window.addEventListener("appinstalled", function () {
    window.__dwInstallPrompt = null;
    updateInstallBtn();
    toast("Drop World installed - welcome aboard!");
  });

  // --------------------------------------------------- code pattern (decor)
  function drawCodePattern() {
    var c = els.codeCanvas;
    if (!c) return;
    var ctx = c.getContext("2d");
    var code = shareCode(), seed = 0, i;
    for (i = 0; i < code.length; i++) seed = (seed * 33 + code.charCodeAt(i)) >>> 0;
    function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 112, 112);
    ctx.fillStyle = "#0b3556";
    var cell = 8, n = 14;
    for (var y = 0; y < n; y++) {
      for (var x = 0; x < n; x++) {
        var corner = (x < 4 && y < 4) || (x > n - 5 && y < 4) || (x < 4 && y > n - 5);
        if (!corner && rnd() > 0.52) ctx.fillRect(x * cell, y * cell, cell, cell);
      }
    }
    // finder squares, QR-style
    [[0, 0], [n - 4, 0], [0, n - 4]].forEach(function (p) {
      ctx.fillStyle = "#0b3556";
      ctx.fillRect(p[0] * cell, p[1] * cell, cell * 4, cell * 4);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect((p[0] + 1) * cell, (p[1] + 1) * cell, cell * 2, cell * 2);
      ctx.fillStyle = "#1463b8";
      ctx.fillRect((p[0] + 1.5) * cell, (p[1] + 1.5) * cell, cell, cell);
    });
  }

  // -------------------------------------------------------- challenge banner
  function showChallengeBanner() {
    if (!state.challenge || !els.banner) return;
    var dismissed = false;
    try {
      dismissed = window.sessionStorage.getItem("dw_share_banner_dismissed") === "1";
    } catch (e) { dismissed = false; }
    if (dismissed) return;
    var who = state.challengeFrom === "best"
      ? "A friend's best is"
      : state.challengeFrom === "code"
        ? "A friend's share code says:"
        : "Challenge target:";
    els.bannerTxt.innerHTML = "";
    var b = el("b", null, "Beat " + fmtTime(state.challenge) + "!");
    els.bannerTxt.appendChild(b);
    els.bannerTxt.appendChild(document.createTextNode(
      " " + who + " " + fmtTime(state.challenge) +
      " to the sea. Reach the ocean faster to win."));
    els.banner.classList.remove("won", "lost");
    els.banner.classList.add("show");
    els.bannerShare.style.display = "none";
  }

  function onFinish(detail) {
    var t = null;
    if (detail && typeof detail === "object") {
      t = num(detail.time) || num(detail.sec) || num(detail.seconds);
    }
    if (!t && window.__dwState) t = num(window.__dwState.time);
    state.finishedThisSession = true;
    if (t) {
      state.last = t;
      if (!state.best || t < state.best) state.best = t;
    }
    // Let meta.js record the run first, then re-read streak/best.
    window.setTimeout(refresh, 350);
    refresh();
    els.btn.classList.remove("pulse");
    void els.btn.offsetWidth; // restart the pulse animation
    els.btn.classList.add("pulse");
    els.btn.classList.remove("has-badge");

    if (state.challenge && t) {
      var won = t < state.challenge;
      var tie = Math.abs(t - state.challenge) < 0.05;
      els.bannerTxt.innerHTML = "";
      var head = el("b", null, tie ? "Dead heat!"
        : won ? "Challenge beaten!" : "So close!");
      els.bannerTxt.appendChild(head);
      els.bannerTxt.appendChild(document.createTextNode(
        " You reached the sea in " + fmtTime(t) + " vs the " +
        fmtTime(state.challenge) + " target" +
        (tie ? " - exactly matched."
          : won ? " - faster by " + fmtGap(state.challenge - t) + "!"
          : " - just " + fmtGap(t - state.challenge) + " away. Try again!")));
      els.banner.classList.remove("won", "lost");
      els.banner.classList.add("show", won || tie ? "won" : "lost");
      els.bannerShare.style.display = "";
      toast(won ? "Challenge beaten - share your win!"
        : tie ? "Dead heat - share the result!"
        : "Challenge missed by " + fmtGap(t - state.challenge));
    } else if (t) {
      toast("You reached the sea in " + fmtTime(t) + " - tap Share to brag!");
    }
  }

  // ------------------------------------------------------------------ init
  function init() {
    parseChallenge();
    readMeta();
    build();
    refresh();
    showChallengeBanner();

    window.addEventListener("dw:finish", function (ev) { onFinish(ev.detail); });
    window.addEventListener("dw:state", function (ev) {
      var d = ev.detail || window.__dwState;
      if (d && d.st === 2 && !state.finishedThisSession) onFinish(d);
      else if (sheetOpen()) refresh();
    });
    window.addEventListener("storage", function (ev) {
      if (ev.key === "dw_meta_v1") refresh();
    });
    if ("serviceWorker" in navigator && navigator.serviceWorker.addEventListener) {
      navigator.serviceWorker.addEventListener("controllerchange",
        updateOfflineStatus);
    }
    document.addEventListener("keydown", function (ev) {
      if (!sheetOpen()) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeSheet();
      } else if (ev.key === "Tab") {
        // Simple focus trap inside the sheet.
        var focusables = els.panel.querySelectorAll("button:not(:disabled)");
        if (!focusables.length) return;
        var first = focusables[0], last = focusables[focusables.length - 1];
        if (ev.shiftKey && document.activeElement === first) {
          ev.preventDefault(); last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault(); first.focus();
        }
      }
    }, true);

    // Public handle for the coordinator / other growth modules.
    window.DropShare = {
      open: openSheet,
      close: closeSheet,
      refresh: refresh,
      shareText: shareText,
      dailyText: dailyText,
      challengeUrl: challengeUrl,
      shareCode: shareCode,
      decodeShareCode: decodeShareCode,
      markdownText: markdownText,
      state: state
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();

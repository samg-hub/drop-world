// Drop World — META UI (growth wave, agent META UI).
//
// Self-initialising on import: injects its own CSS + DOM, English only,
// glass style matching the game, z-index 14-19 (below the loader at 20).
// The menu button sits in the top-right column (below the in-canvas pause
// zone / compass and clear of the sound+fullscreen rail), so it never
// blocks the bottom-left joystick or the bottom-right jump button.
//
//   import "./gl/meta.js";            // coordinator wiring, nothing else
//
// Host contract (work/growth/CONTRACT.md):
//   window.__dwState = {st, zone, dew, chk, resp, px, py, time}
//     st: 0 intro, 1 playing, 2 finished, 3 paused; zone 0..5
//   window events: 'dw:state' (detail = __dwState), 'dw:finish'
// Everything degrades gracefully if the state hook is absent: the panel,
// tutorial, skins, settings and stored progress still work, and other
// modules can drive records through the public API.
//
// Public API — window.DropMeta:
//   get()              -> live progress object (mutate, then save())
//   save(next?)        -> persist to localStorage "dw_meta_v1"
//                         (pass an object to replace the stored progress)
//   unlock(id)         -> unlock an achievement by id; true if newly
//                         unlocked (shows a toast, may unlock a skin)
//   addRun(sec, medal) -> record a finished run: finishes +1, best time,
//                         local top-10 leaderboard, daily-challenge check,
//                         achievement/skin checks. medal: "gold" | "silver"
//                         | "bronze" | "none" | 3 | 2 | 1 | 0 (derived from
//                         sec when omitted). Returns the leaderboard entry.
//   toast(msg, icon?)  -> glass toast, top centre
//   level() / weekly() / form() -> XP level, weekly challenge, form guide
//   exportCode() / importCode(code) -> portable progress save code
//   open(tab?) / close() / checkAchievements() / daily()  (extras)
//
// Run timing: elapsed is measured from the st 0->1 transition to the
// finish (dw:finish or st -> 2, whichever arrives first; de-duplicated),
// excluding any paused (st 3) intervals observed in between. A finish
// whose start was never seen still counts as a finish, but no time is
// recorded for it — the leaderboard only holds honestly timed runs.
// Medal thresholds mirror race.js: gold <= 255s, silver <= 300s,
// bronze <= 390s.
//
// Storage schema (dw_meta_v1):
//   { v, bestZone, skin, tutorialSeen, knownSkins[],
//     stats: {runs, finishes, bestTime, totalDew, bestRunDew, respawns,
//             cleanFinish, playDays[], lastRunAt},
//     achievements: {id: unlockedAtMs},
//     leaderboard: [{sec, medal, date, at}]  (top 10, fastest first),
//     daily: {date, done, streak, lastDone, bestSec, bestDew},
//     name, seenLevel, weekly{key,finishes,dew,bestSec,done}, weeklyDone,
//     history[] (last 20 finishes), zoneVisits[6], zoneFirstAt[6],
//     targetSec, targetHits, bestImprovement, lastPbDelta, playSeconds }

(function () {
  "use strict";
  if (typeof window === "undefined") return;
  if (window.__dwMetaInit) return;
  window.__dwMetaInit = true;

  var KEY = "dw_meta_v1";
  var MEDAL_MAX = { gold: 255, silver: 300, bronze: 390 };
  var MEDAL_ICON = { gold: "🥇", silver: "🥈", bronze: "🥉", none: "💧" };

  var ZONES = [
    { icon: "🌿", name: "The Green Plain", hint: "Follow the dry river north" },
    { icon: "🏜️", name: "The Hot Desert", hint: "Shade and dew keep you wet" },
    { icon: "🌲", name: "The Shade Forest", hint: "Rest under the trees" },
    { icon: "⛰️", name: "The Windy Hills", hint: "Climb toward the salt air" },
    { icon: "🏖️", name: "The Quiet Beach", hint: "Almost there, little drop" },
    { icon: "🌊", name: "The Sea", hint: "You made it home" },
  ];

  // 12 achievements. test(d) reads stored stats; prog(d) -> [cur, target]
  // for the progress label, or null for one-off badges.
  var ACHIEVEMENTS = [
    { id: "first-splash", icon: "💦", name: "First Splash",
      desc: "Start your first journey",
      test: function (d) { return d.stats.runs >= 1; },
      prog: function (d) { return [Math.min(d.stats.runs, 1), 1]; } },
    { id: "desert-walker", icon: "🏜️", name: "Desert Walker",
      desc: "Reach the Hot Desert",
      test: function (d) { return d.bestZone >= 1; },
      prog: function (d) { return [Math.max(0, Math.min(d.bestZone, 1)), 1]; } },
    { id: "shade-seeker", icon: "🌲", name: "Shade Seeker",
      desc: "Reach the Shade Forest",
      test: function (d) { return d.bestZone >= 2; },
      prog: function (d) { return [Math.max(0, Math.min(d.bestZone, 2)), 2]; } },
    { id: "hill-climber", icon: "⛰️", name: "Hill Climber",
      desc: "Reach the Windy Hills",
      test: function (d) { return d.bestZone >= 3; },
      prog: function (d) { return [Math.max(0, Math.min(d.bestZone, 3)), 3]; } },
    { id: "beachcomber", icon: "🐚", name: "Beachcomber",
      desc: "Reach the Quiet Beach",
      test: function (d) { return d.bestZone >= 4; },
      prog: function (d) { return [Math.max(0, Math.min(d.bestZone, 4)), 4]; } },
    { id: "home-to-sea", icon: "🌊", name: "Home to the Sea",
      desc: "Finish the journey and reach the sea",
      test: function (d) { return d.stats.finishes >= 1 || d.bestZone >= 5; },
      prog: function (d) { return [Math.min(d.stats.finishes, 1), 1]; } },
    { id: "dew-collector", icon: "💧", name: "Dew Collector",
      desc: "Collect 25 dew in total",
      test: function (d) { return d.stats.totalDew >= 25; },
      prog: function (d) { return [Math.min(d.stats.totalDew, 25), 25]; } },
    { id: "dew-master", icon: "✨", name: "Dew Master",
      desc: "Collect 100 dew in total, or 30 in one journey",
      test: function (d) {
        return d.stats.totalDew >= 100 || d.stats.bestRunDew >= 30; },
      prog: function (d) { return [Math.min(d.stats.totalDew, 100), 100]; } },
    { id: "sure-footed", icon: "🪶", name: "Sure-Footed",
      desc: "Finish a journey with no respawns",
      test: function (d) { return !!d.stats.cleanFinish; },
      prog: function () { return null; } },
    { id: "swift-current", icon: "🏃", name: "Swift Current",
      desc: "Finish in under 5:00",
      test: function (d) {
        return d.stats.bestTime != null && d.stats.bestTime <= 300; },
      prog: function () { return null; } },
    { id: "golden-drop", icon: "🥇", name: "Golden Drop",
      desc: "Finish in under 4:15 (gold time)",
      test: function (d) {
        return d.stats.bestTime != null && d.stats.bestTime <= 255; },
      prog: function () { return null; } },
    { id: "seasoned-traveler", icon: "🧭", name: "Seasoned Traveler",
      desc: "Finish 5 journeys",
      test: function (d) { return d.stats.finishes >= 5; },
      prog: function (d) { return [Math.min(d.stats.finishes, 5), 5]; } },
  ];

  // 8 droplet skins, unlocked by achievements / runs. Applying one sets a
  // tasteful CSS filter (hue tint) on the #game canvas and stores the choice.
  function achCount(d) { return Object.keys(d.achievements).length; }
  var SKINS = [
    { id: "classic", name: "Clear Drop", req: "Always available", filter: "",
      test: function () { return true; } },
    { id: "mint", name: "Mint Mist", req: "Unlock 1 achievement",
      filter: "hue-rotate(40deg) saturate(1.2)",
      test: function (d) { return achCount(d) >= 1; } },
    { id: "lagoon", name: "Lagoon Blue", req: "Start 3 runs",
      filter: "hue-rotate(-20deg) saturate(1.35) brightness(1.03)",
      test: function (d) { return d.stats.runs >= 3; } },
    { id: "coral", name: "Sunset Coral", req: "Unlock 3 achievements",
      filter: "hue-rotate(-60deg) saturate(1.3) brightness(1.04)",
      test: function (d) { return achCount(d) >= 3; } },
    { id: "violet", name: "Violet Rain", req: "Start 8 runs",
      filter: "hue-rotate(75deg) saturate(1.25)",
      test: function (d) { return d.stats.runs >= 8; } },
    { id: "golden", name: "Golden Hour", req: "Unlock 6 achievements",
      filter: "sepia(0.45) hue-rotate(-18deg) saturate(1.6) brightness(1.08)",
      test: function (d) { return achCount(d) >= 6; } },
    { id: "moonlight", name: "Moonlight", req: "Finish 3 runs",
      filter: "grayscale(0.55) brightness(1.12) contrast(1.05)",
      test: function (d) { return d.stats.finishes >= 3; } },
    { id: "aurora", name: "Aurora", req: "Unlock 10 achievements",
      filter: "hue-rotate(110deg) saturate(1.5) brightness(1.05)",
      test: function (d) { return achCount(d) >= 10; } },
  ];

  var TABS = [
    ["play", "🗺️ Play"], ["badges", "🏅 Badges"], ["skins", "💧 Skins"],
    ["stats", "📊 Stats"], ["times", "🏆 Times"], ["daily", "📅 Daily"],
    ["help", "❓ Help"], ["settings", "⚙️ Settings"],
  ];

  var TUTORIAL = [
    { icon: "🕹️", title: "Move north",
      body: "Drag the joystick (bottom left) or use W A S D. " +
            "Follow the dry riverbed toward the sea in the north." },
    { icon: "💧", title: "Stay wet",
      body: "Sun dries you out. Sip dew drops, rest in puddles and " +
            "shade, and do not dry out on the way." },
    { icon: "🌊", title: "Reach the sea",
      body: "Jump with the button (bottom right) or Space. Pause with " +
            "P or Esc. The menu button (top right) holds your map, " +
            "badges, skins and the daily challenge." },
  ];

  // ---- small helpers ------------------------------------------------------
  function num(v, fallback) {
    var n = typeof v === "number" ? v : parseFloat(v);
    return isFinite(n) ? n : (fallback || 0);
  }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function dateStr(d) {
    d = d || new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" +
           pad2(d.getDate());
  }
  function today() { return dateStr(new Date()); }
  function yesterday() {
    var d = new Date(); d.setDate(d.getDate() - 1); return dateStr(d);
  }
  function fmtTime(sec) { // m:ss.t
    if (sec == null || !isFinite(sec)) return "—";
    var t = Math.max(0, sec), m = Math.floor(t / 60), s = t - m * 60;
    return m + ":" + pad2(Math.floor(s)) + "." + Math.floor((s % 1) * 10);
  }
  function fmtClock(sec) { // m:ss, for targets
    if (sec == null || !isFinite(sec)) return "—";
    var t = Math.round(Math.max(0, sec));
    return Math.floor(t / 60) + ":" + pad2(t % 60);
  }
  function fmtDate(iso) {
    if (!iso || typeof iso !== "string") return "";
    var p = iso.split("-");
    if (p.length !== 3) return iso;
    var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return (+p[2]) + " " + (months[(+p[1]) - 1] || "") + " " + p[0];
  }
  function medalFor(sec) {
    if (sec <= MEDAL_MAX.gold) return "gold";
    if (sec <= MEDAL_MAX.silver) return "silver";
    if (sec <= MEDAL_MAX.bronze) return "bronze";
    return "none";
  }
  function normMedal(m, sec) {
    if (typeof m === "number")
      return ["none", "bronze", "silver", "gold"][clamp(Math.round(m), 0, 3)];
    if (typeof m === "string" && MEDAL_ICON[m.toLowerCase()])
      return m.toLowerCase();
    return medalFor(sec);
  }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ---- storage -------------------------------------------------------------
  function defaults() {
    return {
      v: 1, bestZone: -1, skin: "classic", tutorialSeen: false,
      knownSkins: ["classic"],
      stats: { runs: 0, finishes: 0, bestTime: null, totalDew: 0,
               bestRunDew: 0, respawns: 0, cleanFinish: false,
               playDays: [], lastRunAt: 0 },
      achievements: {}, leaderboard: [],
      daily: { date: "", done: false, streak: 0, lastDone: "",
               bestSec: null, bestDew: 0 },
      name: "Little Drop", seenLevel: 0,
      weekly: { key: "", finishes: 0, dew: 0, bestSec: null, done: false },
      weeklyDone: 0, history: [],
      zoneVisits: [0, 0, 0, 0, 0, 0], zoneFirstAt: [0, 0, 0, 0, 0, 0],
      targetSec: null, targetHits: 0, bestImprovement: 0,
      lastPbDelta: null, playSeconds: 0,
    };
  }
  function sanitize(raw) {
    var d = defaults();
    if (!raw || typeof raw !== "object") return d;
    d.bestZone = clamp(Math.round(num(raw.bestZone, -1)), -1, 5);
    if (typeof raw.skin === "string") d.skin = raw.skin;
    d.tutorialSeen = !!raw.tutorialSeen;
    if (Array.isArray(raw.knownSkins))
      d.knownSkins = raw.knownSkins.filter(function (s) {
        return typeof s === "string"; });
    var s = raw.stats || {};
    d.stats.runs = Math.max(0, Math.round(num(s.runs)));
    d.stats.finishes = Math.max(0, Math.round(num(s.finishes)));
    d.stats.bestTime = (s.bestTime != null && num(s.bestTime) > 0)
      ? num(s.bestTime) : null;
    d.stats.totalDew = Math.max(0, Math.round(num(s.totalDew)));
    d.stats.bestRunDew = Math.max(0, Math.round(num(s.bestRunDew)));
    d.stats.respawns = Math.max(0, Math.round(num(s.respawns)));
    d.stats.cleanFinish = !!s.cleanFinish;
    d.stats.lastRunAt = num(s.lastRunAt);
    if (Array.isArray(s.playDays))
      d.stats.playDays = s.playDays.filter(function (x) {
        return typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x);
      }).slice(-366);
    if (raw.achievements && typeof raw.achievements === "object")
      for (var k in raw.achievements)
        if (Object.prototype.hasOwnProperty.call(raw.achievements, k))
          d.achievements[k] = num(raw.achievements[k]) || Date.now();
    if (Array.isArray(raw.leaderboard))
      d.leaderboard = raw.leaderboard.filter(function (e) {
        return e && num(e.sec) > 0;
      }).map(function (e) {
        return { sec: num(e.sec), medal: normMedal(e.medal, num(e.sec)),
                 date: typeof e.date === "string" ? e.date.slice(0, 10) : "",
                 at: num(e.at) };
      }).sort(function (a, b) { return a.sec - b.sec; }).slice(0, 10);
    var dy = raw.daily || {};
    d.daily.date = typeof dy.date === "string" ? dy.date : "";
    d.daily.done = !!dy.done;
    d.daily.streak = Math.max(0, Math.round(num(dy.streak)));
    d.daily.lastDone = typeof dy.lastDone === "string" ? dy.lastDone : "";
    d.daily.bestSec = (dy.bestSec != null && num(dy.bestSec) > 0)
      ? num(dy.bestSec) : null;
    d.daily.bestDew = Math.max(0, Math.round(num(dy.bestDew)));
    if (typeof raw.name === "string" && raw.name.trim())
      d.name = raw.name.trim().slice(0, 24);
    d.seenLevel = Math.max(0, Math.round(num(raw.seenLevel)));
    var wk = raw.weekly || {};
    d.weekly.key = typeof wk.key === "string" ? wk.key.slice(0, 12) : "";
    d.weekly.finishes = Math.max(0, Math.round(num(wk.finishes)));
    d.weekly.dew = Math.max(0, Math.round(num(wk.dew)));
    d.weekly.bestSec = (wk.bestSec != null && num(wk.bestSec) > 0)
      ? num(wk.bestSec) : null;
    d.weekly.done = !!wk.done;
    d.weeklyDone = Math.max(0, Math.round(num(raw.weeklyDone)));
    if (Array.isArray(raw.history))
      d.history = raw.history.filter(function (e) {
        return e && num(e.sec) > 0;
      }).map(function (e) {
        var medal = normMedal(e.medal, num(e.sec));
        var dew = Math.max(0, Math.round(num(e.dew)));
        var resp = Math.max(0, Math.round(num(e.respawns)));
        return { sec: num(e.sec), medal: medal, dew: dew, respawns: resp,
                 grade: ["S","A","B","C","D"].indexOf(e.grade) >= 0
                   ? e.grade : gradeFor(medal, dew, resp),
                 date: typeof e.date === "string" ? e.date.slice(0, 10) : "",
                 at: num(e.at) };
      }).slice(-20);
    if (Array.isArray(raw.zoneVisits))
      d.zoneVisits = d.zoneVisits.map(function (_, i) {
        return Math.max(0, Math.round(num(raw.zoneVisits[i]))); });
    if (Array.isArray(raw.zoneFirstAt))
      d.zoneFirstAt = d.zoneFirstAt.map(function (_, i) {
        return Math.max(0, num(raw.zoneFirstAt[i])); });
    d.targetSec = (raw.targetSec != null && num(raw.targetSec) > 0)
      ? num(raw.targetSec) : null;
    d.targetHits = Math.max(0, Math.round(num(raw.targetHits)));
    d.bestImprovement = Math.max(0, num(raw.bestImprovement));
    d.lastPbDelta = (raw.lastPbDelta != null && isFinite(num(raw.lastPbDelta, NaN)))
      ? num(raw.lastPbDelta) : null;
    d.playSeconds = Math.max(0, Math.round(num(raw.playSeconds)));
    if (!SKINS.some(function (sk) { return sk.id === d.skin; }))
      d.skin = "classic";
    return d;
  }
  var data = defaults();
  try {
    var rawStored = window.localStorage.getItem(KEY);
    if (rawStored) data = sanitize(JSON.parse(rawStored));
  } catch (e) { /* private mode / corrupt: keep defaults */ }

  try { if (!data.seenLevel) data.seenLevel = levelInfo(xpFor(data)).level; }
  catch (e) { /* level toast baseline is best-effort */ }
  function save(next) {
    if (next && typeof next === "object") {
      data = sanitize(next);
      applySkin();
      if (ui.open) render();
    }
    try { window.localStorage.setItem(KEY, JSON.stringify(data)); }
    catch (e) { /* quota / private mode: keep in-memory progress */ }
    return data;
  }

  // ---- daily challenge (date-seeded, deterministic) ------------------------
  function dailyFor(date) {
    var h = 2166136261; // FNV-1a over the date string
    for (var i = 0; i < date.length; i++) {
      h ^= date.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h = h >>> 0;
    return {
      date: date,
      targetSec: 255 + 15 * (h % 7),        // 4:15 .. 5:45
      dewGoal: 10 + ((h >> 3) % 15),        // 10 .. 24 dew
    };
  }
  function dailyState() {
    var t = today(), challenge = dailyFor(t);
    var done = data.daily.date === t && data.daily.done;
    var streak = (data.daily.lastDone === t ||
                  data.daily.lastDone === yesterday())
      ? data.daily.streak : 0;
    return { challenge: challenge, done: done, streak: streak,
             bestSec: data.daily.date === t ? data.daily.bestSec : null,
             bestDew: data.daily.date === t ? data.daily.bestDew : 0 };
  }


  // ---- wave 2: XP levels, weekly challenge, journal analytics -------------
  var TITLES = ["Puddle Pupil", "Dew Gatherer", "River Runner",
    "Current Rider", "Hill Hopper", "Salt-Air Seeker", "Sea Dreamer",
    "Ocean Soul", "Tide Whisperer", "Legend of the River"];
  function xpFor(d) {
    return d.stats.runs * 10 + d.stats.finishes * 100 +
      d.stats.totalDew * 2 + achCount(d) * 40 +
      Math.max(0, d.bestZone + 1) * 30 + d.stats.playDays.length * 15 +
      (d.weeklyDone || 0) * 150;
  }
  function levelInfo(xp) {
    xp = Math.max(0, Math.round(num(xp)));
    var level = 1;
    while (75 * (level + 1) * level <= xp) level += 1;
    var floorXp = 75 * level * (level - 1);
    var nextXp = 75 * (level + 1) * level;
    return { xp: xp, level: level,
             title: TITLES[Math.min(level - 1, TITLES.length - 1)],
             floorXp: floorXp, nextXp: nextXp,
             pct: clamp((xp - floorXp) / (nextXp - floorXp) * 100, 0, 100) };
  }
  function checkLevel(silent) {
    try {
      var info = levelInfo(xpFor(data));
      if (data.seenLevel && info.level > data.seenLevel && !silent)
        toast("Level up! Level " + info.level + " — " + info.title +
              ". Well done, " + data.name + "!", "⭐");
      if (info.level !== data.seenLevel) { data.seenLevel = info.level; save(); }
      return info;
    } catch (e) { return levelInfo(0); }
  }
  function isoWeekKey(d) {
    var date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    var day = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() + 4 - day);
    var yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
    var week = Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
    return date.getUTCFullYear() + "-W" + pad2(week);
  }
  function weeklyFor(key) {
    var h = 2166136261;
    for (var i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i); h = Math.imul(h, 16777619);
    }
    h = h >>> 0;
    var type = h % 3;
    if (type === 0) return { key: key, type: "finishes",
      target: 3 + ((h >>> 2) % 3),
      label: "Finish " + (3 + ((h >>> 2) % 3)) + " journeys this week" };
    if (type === 1) return { key: key, type: "dew",
      target: 60 + 15 * ((h >>> 2) % 5),
      label: "Collect " + (60 + 15 * ((h >>> 2) % 5)) +
             " dew in finished journeys this week" };
    var secs = [360, 330, 300][(h >>> 2) % 3];
    return { key: key, type: "speed", target: secs,
      label: "Finish in " + fmtClock(secs) + " or faster this week" };
  }
  function ensureWeekly() {
    var key = isoWeekKey(new Date());
    if (data.weekly.key !== key) {
      data.weekly = { key: key, finishes: 0, dew: 0, bestSec: null,
                      done: false };
      save();
    }
    return weeklyFor(key);
  }
  function weeklyProgress() {
    var c = ensureWeekly(), w = data.weekly, value, pct, text;
    if (c.type === "finishes") {
      value = w.finishes; pct = value / c.target * 100;
      text = value + " / " + c.target + " finishes";
    } else if (c.type === "dew") {
      value = w.dew; pct = value / c.target * 100;
      text = value + " / " + c.target + " dew";
    } else {
      value = w.bestSec;
      pct = w.bestSec ? c.target / w.bestSec * 100 : 0;
      text = w.bestSec ? "Best this week: " + fmtTime(w.bestSec)
                       : "No finish yet this week";
    }
    return { challenge: c, done: !!w.done, value: value,
             pct: clamp(pct, 0, 100), text: text };
  }
  function checkWeekly(silent) {
    try {
      var p = weeklyProgress();
      if (p.done || p.pct < 100) return false;
      data.weekly.done = true;
      data.weeklyDone += 1;
      save();
      if (!silent)
        toast("Weekly challenge complete! +150 XP — " + p.challenge.label,
              "🗓️");
      return true;
    } catch (e) { return false; }
  }
  function gradeFor(medal, dew, respawns) {
    var pts = { gold: 40, silver: 30, bronze: 20, none: 10 }[medal] || 10;
    pts += Math.min(Math.max(0, num(dew)), 30);
    pts += respawns === 0 ? 20 : respawns <= 2 ? 10 : 0;
    return pts >= 75 ? "S" : pts >= 60 ? "A" : pts >= 45 ? "B"
         : pts >= 30 ? "C" : "D";
  }
  function formGuide() {
    var h = data.history.slice(-5);
    if (!h.length) return null;
    var avg = h.reduce(function (a, e) { return a + e.sec; }, 0) / h.length;
    var variance = h.reduce(function (a, e) {
      return a + (e.sec - avg) * (e.sec - avg); }, 0) / h.length;
    var spread = avg > 0 ? Math.sqrt(variance) / avg : 0;
    return { count: h.length, avg: avg,
             best: Math.min.apply(null, h.map(function (e) { return e.sec; })),
             trend: h.length > 1 ? h[0].sec - h[h.length - 1].sec : 0,
             consistency: spread < 0.08 ? "Very steady"
               : spread < 0.18 ? "Steady" : "Adventurous" };
  }
  function fmtDuration(sec) {
    sec = Math.max(0, Math.round(num(sec)));
    if (sec < 3600) return Math.floor(sec / 60) + "m";
    return Math.floor(sec / 3600) + "h " +
           pad2(Math.floor(sec % 3600 / 60)) + "m";
  }
  function masteryStars(i) {
    var v = data.zoneVisits[i] || 0;
    var stars = v >= 6 ? 3 : v >= 3 ? 2 : v >= 1 ? 1 : 0;
    return "★★★".slice(0, stars) + "☆☆☆".slice(0, 3 - stars);
  }
  function exportCode() {
    try {
      return "DW1." + btoa(unescape(encodeURIComponent(JSON.stringify(data))));
    } catch (e) { return ""; }
  }
  function importCode(code) {
    try {
      code = String(code || "").trim();
      if (code.indexOf("DW1.") !== 0) return false;
      var parsed = JSON.parse(decodeURIComponent(escape(atob(code.slice(4)))));
      if (!parsed || typeof parsed !== "object" || !parsed.stats) return false;
      data = sanitize(parsed);
      data.seenLevel = levelInfo(xpFor(data)).level;
      save(); applySkin(); updateBadge();
      if (ui.open) render();
      return true;
    } catch (e) { return false; }
  }

  // ---- achievements / skins -------------------------------------------------
  function skinById(id) {
    for (var i = 0; i < SKINS.length; i++)
      if (SKINS[i].id === id) return SKINS[i];
    return SKINS[0];
  }
  function achById(id) {
    for (var i = 0; i < ACHIEVEMENTS.length; i++)
      if (ACHIEVEMENTS[i].id === id) return ACHIEVEMENTS[i];
    return null;
  }
  function checkSkins(silent) {
    var changed = false;
    SKINS.forEach(function (sk) {
      if (sk.test(data) && data.knownSkins.indexOf(sk.id) < 0) {
        data.knownSkins.push(sk.id);
        changed = true;
        if (!silent && sk.id !== "classic")
          toast("New skin unlocked: " + sk.name, "💧");
      }
    });
    if (changed) save();
    return changed;
  }
  function unlock(id, opts) {
    if (!id || data.achievements[id]) return false;
    data.achievements[id] = Date.now();
    save();
    var ach = achById(id);
    if (!opts || !opts.silent)
      toast("Achievement unlocked: " + (ach ? ach.name : id),
            ach ? ach.icon : "🏅");
    checkSkins(opts && opts.silent);
    checkLevel(opts && opts.silent);
    updateBadge();
    if (ui.open) render();
    return true;
  }
  function checkAchievements(silent) {
    var any = false;
    ACHIEVEMENTS.forEach(function (ach) {
      if (!data.achievements[ach.id] && ach.test(data))
        if (unlock(ach.id, { silent: !!silent })) any = true;
    });
    checkSkins(silent);
    return any;
  }
  function applySkin() {
    var sk = skinById(data.skin);
    if (!sk.test(data)) { data.skin = "classic"; sk = SKINS[0]; }
    var canvas = document.getElementById
      ? document.getElementById("game") : null;
    if (canvas && canvas.style) {
      canvas.style.filter = sk.filter || "";
      if (canvas.dataset) canvas.dataset.dwSkin = sk.id;
    }
    return sk;
  }

  // ---- recording runs --------------------------------------------------------
  function addRun(sec, medal, opts) {
    sec = num(sec);
    if (!(sec > 0) || sec > 7200) return null;
    opts = opts || {};
    var prevBest = data.stats.bestTime;
    var pbGain = 0, targetHit = false;
    var entry = { sec: Math.round(sec * 10) / 10,
                  medal: normMedal(medal, sec),
                  date: today(), at: Date.now() };
    data.leaderboard.push(entry);
    data.leaderboard.sort(function (a, b) { return a.sec - b.sec; });
    data.leaderboard = data.leaderboard.slice(0, 10);
    data.stats.finishes += 1;
    data.stats.lastRunAt = entry.at;
    if (data.stats.bestTime == null || entry.sec < data.stats.bestTime)
      data.stats.bestTime = entry.sec;
    var dewRun = Math.max(0, Math.round(num(
      opts.dew != null ? opts.dew
        : (lastState ? lastState.dew : 0))));
    if (dewRun > data.stats.bestRunDew) data.stats.bestRunDew = dewRun;
    var respRun = Math.max(0, Math.round(num(opts.respawns)));
    data.history.push({ sec: entry.sec, medal: entry.medal, dew: dewRun,
      respawns: respRun, grade: gradeFor(entry.medal, dewRun, respRun),
      date: entry.date, at: entry.at });
    if (data.history.length > 20) data.history = data.history.slice(-20);
    ensureWeekly();
    data.weekly.finishes += 1;
    data.weekly.dew += dewRun;
    if (data.weekly.bestSec == null || entry.sec < data.weekly.bestSec)
      data.weekly.bestSec = entry.sec;
    if (prevBest != null) {
      data.lastPbDelta = Math.round((entry.sec - prevBest) * 10) / 10;
      if (entry.sec < prevBest) {
        pbGain = Math.round((prevBest - entry.sec) * 10) / 10;
        if (pbGain > data.bestImprovement) data.bestImprovement = pbGain;
      }
    } else data.lastPbDelta = null;
    if (data.targetSec != null && entry.sec <= data.targetSec) {
      data.targetHits += 1; targetHit = true;
    }
    // Daily challenge: finish today within target time + dew goal.
    var t = today(), challenge = dailyFor(t);
    if (data.daily.date !== t) {
      data.daily.date = t; data.daily.done = false;
      data.daily.bestSec = null; data.daily.bestDew = 0;
    }
    if (data.daily.bestSec == null || entry.sec < data.daily.bestSec)
      data.daily.bestSec = entry.sec;
    if (dewRun > data.daily.bestDew) data.daily.bestDew = dewRun;
    var dailyJustDone = false;
    if (!data.daily.done && entry.sec <= challenge.targetSec &&
        dewRun >= challenge.dewGoal) {
      data.daily.done = true;
      data.daily.streak =
        (data.daily.lastDone === yesterday()) ? data.daily.streak + 1 : 1;
      data.daily.lastDone = t;
      dailyJustDone = true;
    }
    save();
    if (dailyJustDone)
      toast("Daily challenge complete! Streak: " + data.daily.streak +
            (data.daily.streak === 1 ? " day" : " days"), "📅");
    if (pbGain > 0)
      toast("New personal best — " + fmtTime(pbGain) + " faster!", "🚀");
    if (targetHit)
      toast("Target pledge beaten: " + fmtClock(data.targetSec) +
            " (hit " + data.targetHits + "x)", "🎯");
    checkWeekly(false);
    checkAchievements(false);
    checkLevel(false);
    updateBadge();
    if (ui.open) render();
    return entry;
  }

  // ---- live state tracking ---------------------------------------------------
  var lastState = null, prevSt = null, prevDew = null, prevResp = null;
  var prevZone = null;
  var run = null; // {sawStart, activeMs, lastResume, dewPeak, respStart}
  function markPlayDay() {
    var t = today();
    if (data.stats.playDays.indexOf(t) < 0) {
      data.stats.playDays.push(t);
      if (data.stats.playDays.length > 366)
        data.stats.playDays = data.stats.playDays.slice(-366);
      return true;
    }
    return false;
  }
  function finishRun(s) {
    if (!run) return;
    var r = run; run = null;
    var dewRun = Math.max(r.dewPeak, Math.round(num(s && s.dew)));
    var respNow = (s && s.resp != null) ? Math.round(num(s.resp))
                                        : (prevResp || r.respStart);
    var respRun = Math.max(0, respNow - r.respStart);
    if (dewRun > data.stats.bestRunDew) data.stats.bestRunDew = dewRun;
    if (respRun === 0) data.stats.cleanFinish = true;
    var elapsed = (r.activeMs +
      (r.lastResume ? Date.now() - r.lastResume : 0)) / 1000;
    if (r.sawStart && elapsed > 10 && elapsed < 7200) {
      var entry = addRun(elapsed, medalFor(elapsed),
                         { dew: dewRun, respawns: respRun });
      if (entry)
        toast("Journey complete — " + fmtTime(entry.sec) + " · " +
              entry.medal.charAt(0).toUpperCase() + entry.medal.slice(1),
              MEDAL_ICON[entry.medal]);
    } else {
      // Start never seen (or implausibly fast): count the finish,
      // but record no time.
      data.stats.finishes += 1;
      data.stats.lastRunAt = Date.now();
      ensureWeekly(); data.weekly.finishes += 1;
      save();
      checkWeekly(false);
      checkAchievements(false);
      checkLevel(false);
    }
    updateBadge();
  }
  function onState(detail) {
    var s = detail || window.__dwState;
    if (!s || typeof s !== "object") return;
    var st = Math.round(num(s.st, -1));
    var zone = clamp(Math.round(num(s.zone, -1)), -1, 5);
    var dew = Math.max(0, Math.round(num(s.dew)));
    var resp = Math.max(0, Math.round(num(s.resp)));
    var dirty = false;
    lastState = { st: st, zone: zone, dew: dew, chk: num(s.chk),
                  resp: resp, px: num(s.px), py: num(s.py),
                  time: num(s.time) };
    if (st === 1 && markPlayDay()) dirty = true;
    if (zone > data.bestZone) { data.bestZone = zone; dirty = true; }
    if (zone >= 0 && (st === 1 || st === 2) &&
        (zone !== prevZone || ((prevSt === 0 || prevSt === 2) && st === 1))) {
      data.zoneVisits[zone] += 1;
      if (!data.zoneFirstAt[zone]) data.zoneFirstAt[zone] = Date.now();
      dirty = true;
    }
    if (prevDew != null && dew > prevDew && (st === 1 || st === 2)) {
      data.stats.totalDew += dew - prevDew; dirty = true;
    }
    if (prevResp != null && resp > prevResp && (st === 1 || st === 3)) {
      data.stats.respawns += resp - prevResp; dirty = true;
    }
    if (run && dew > run.dewPeak) run.dewPeak = dew;
    if (dew > data.stats.bestRunDew && st === 1) {
      data.stats.bestRunDew = dew; dirty = true;
    }
    if ((prevSt === 0 || prevSt === 2) && st === 1) {
      // Race start: count the run and start the clock.
      run = { sawStart: true, activeMs: 0, lastResume: Date.now(),
              dewPeak: dew, respStart: resp };
      data.stats.runs += 1;
      markPlayDay();
      dirty = true;
    } else if (prevSt === null && st === 1 && !run) {
      // Joined mid-run: track, but do not time or count this run.
      run = { sawStart: false, activeMs: 0, lastResume: Date.now(),
              dewPeak: dew, respStart: resp };
    }
    if (prevSt === 1 && st === 3 && run && run.lastResume) {
      run.activeMs += Date.now() - run.lastResume;
      run.lastResume = null;
    }
    if (prevSt === 3 && st === 1 && run && !run.lastResume)
      run.lastResume = Date.now();
    if (dirty) save();
    if (st === 2 && prevSt !== 2) finishRun(lastState);
    prevSt = st; prevDew = dew; prevResp = resp; prevZone = zone;
    checkAchievements(false);
    checkLevel(false);
    updateBadge();
  }

  // ---- CSS -------------------------------------------------------------------
  var CSS = [
    ".dwm-btn{position:fixed;z-index:14;width:48px;height:48px;border-radius:50%;",
    "left:min(calc(var(--game-left,0px) + var(--game-w,100vw) + 12px),calc(100vw - 60px));",
    "top:calc(var(--rail-top,118px) + 108px);",
    "border:1px solid var(--glass-border,rgba(190,230,255,.55));",
    "background:var(--glass-bg,linear-gradient(145deg,rgba(255,255,255,.26),rgba(10,40,66,.5)));",
    "box-shadow:var(--glass-shadow,0 6px 18px rgba(4,28,24,.35));color:#fff;",
    "font:700 20px/1 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;",
    "cursor:pointer;display:flex;align-items:center;justify-content:center;",
    "touch-action:manipulation;-webkit-tap-highlight-color:transparent;",
    "transition:transform .12s,background .18s}",
    ".dwm-btn:active{transform:scale(.93)}",
    ".dwm-btn:focus-visible,.dwm-panel button:focus-visible{outline:3px solid #ffd166;outline-offset:2px}",
    ".dwm-dot{position:absolute;top:2px;right:2px;width:12px;height:12px;border-radius:50%;",
    "background:#ffd166;border:2px solid rgba(10,40,66,.8);display:none}",
    ".dwm-dot.on{display:block}",
    ".dwm-backdrop{position:fixed;inset:0;z-index:15;background:rgba(6,24,40,.45);",
    "display:none;align-items:center;justify-content:center;",
    "padding:calc(10px + env(safe-area-inset-top)) 10px calc(10px + env(safe-area-inset-bottom))}",
    ".dwm-backdrop.open{display:flex}",
    ".dwm-panel{width:min(560px,100%);max-height:min(88dvh,780px);display:flex;flex-direction:column;",
    "border-radius:24px;color:#fff;direction:ltr;text-align:left;",
    "font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;",
    "background:linear-gradient(160deg,rgba(255,255,255,.24),rgba(10,40,66,.74) 45%,rgba(8,30,52,.86));",
    "border:1px solid var(--glass-border,rgba(190,230,255,.55));",
    "box-shadow:var(--glass-shadow,0 18px 44px rgba(4,28,24,.45));",
    "-webkit-backdrop-filter:blur(14px) saturate(1.4);backdrop-filter:blur(14px) saturate(1.4);",
    "text-shadow:0 1px 3px rgba(0,40,80,.5);overflow:hidden}",
    ".dwm-head{display:flex;align-items:center;gap:10px;padding:16px 18px 10px}",
    ".dwm-head h2{margin:0;font-size:20px;flex:1;letter-spacing:-.01em}",
    ".dwm-head .dwm-sub{font-size:12.5px;opacity:.85;font-weight:400}",
    ".dwm-close{width:40px;height:40px;border-radius:50%;flex:none;cursor:pointer;color:#fff;",
    "border:1px solid rgba(190,230,255,.55);background:rgba(255,255,255,.14);font-size:17px}",
    ".dwm-tabs{display:flex;gap:6px;padding:4px 14px 10px;overflow-x:auto;scrollbar-width:none;",
    "touch-action:pan-x;-webkit-overflow-scrolling:touch}",
    ".dwm-tabs::-webkit-scrollbar{display:none}",
    ".dwm-tab{flex:none;border:1px solid rgba(190,230,255,.45);cursor:pointer;color:#fff;",
    "background:rgba(255,255,255,.10);border-radius:999px;padding:8px 13px;",
    "font:600 13.5px system-ui,sans-serif;touch-action:manipulation}",
    ".dwm-tab.active{background:linear-gradient(145deg,rgba(140,219,255,.8),rgba(24,116,214,.75));",
    "border-color:rgba(255,255,255,.7)}",
    ".dwm-body{overflow-y:auto;padding:6px 18px 20px;touch-action:pan-y;",
    "-webkit-overflow-scrolling:touch;overscroll-behavior:contain;font-size:14.5px;line-height:1.5}",
    ".dwm-body h3{margin:16px 0 8px;font-size:15px;letter-spacing:.02em}",
    ".dwm-body h3:first-child{margin-top:4px}",
    ".dwm-muted{opacity:.82;font-size:13px}",
    ".dwm-bar{height:10px;border-radius:99px;background:rgba(255,255,255,.22);overflow:hidden;",
    "box-shadow:inset 0 1px 3px rgba(0,40,80,.4);margin:8px 0 4px}",
    ".dwm-bar i{display:block;height:100%;border-radius:99px;",
    "background:linear-gradient(90deg,#8cdbff,#fff,#34a4f5)}",
    ".dwm-zone{display:flex;gap:12px;align-items:center;padding:10px 12px;margin:8px 0;",
    "border-radius:16px;background:rgba(255,255,255,.10);border:1px solid rgba(190,230,255,.35)}",
    ".dwm-zone.locked{opacity:.55}",
    ".dwm-zone.best{border-color:#ffd166;background:rgba(255,209,102,.14)}",
    ".dwm-zone .ic{font-size:26px;width:38px;text-align:center;flex:none}",
    ".dwm-zone .nm{font-weight:700}",
    ".dwm-zone .st{margin-left:auto;font-size:12px;font-weight:700;white-space:nowrap;",
    "padding:4px 9px;border-radius:999px;background:rgba(255,255,255,.16)}",
    ".dwm-zone.best .st{background:rgba(255,209,102,.85);color:#4a3200;text-shadow:none}",
    ".dwm-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(152px,1fr));gap:10px}",
    ".dwm-card{border-radius:16px;padding:12px;background:rgba(255,255,255,.10);",
    "border:1px solid rgba(190,230,255,.35)}",
    ".dwm-card.locked{opacity:.58}",
    ".dwm-card .ic{font-size:26px}",
    ".dwm-card .nm{font-weight:700;margin:4px 0 2px}",
    ".dwm-card .ds{font-size:12.5px;opacity:.85;line-height:1.4}",
    ".dwm-card .pr{font-size:12px;font-weight:700;color:#afe2fc;margin-top:6px}",
    ".dwm-stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(118px,1fr));gap:10px}",
    ".dwm-stat{border-radius:16px;padding:12px;text-align:center;",
    "background:rgba(255,255,255,.10);border:1px solid rgba(190,230,255,.35)}",
    ".dwm-stat .v{font-size:22px;font-weight:800}",
    ".dwm-stat .k{font-size:12px;opacity:.85;margin-top:2px}",
    ".dwm-skin{cursor:pointer;text-align:center;color:#fff;font:inherit;width:100%}",
    ".dwm-skin.selected{border-color:#ffd166;background:rgba(255,209,102,.16)}",
    ".dwm-drop{width:44px;height:44px;margin:2px auto 8px;",
    "background:radial-gradient(circle at 32% 28%,#eaf9ff 0%,#8cdbff 26%,#34a4f5 58%,#1463b8 100%);",
    "border-radius:0 50% 50% 50%;transform:rotate(-45deg);",
    "box-shadow:inset -6px -6px 12px rgba(0,60,130,.4),inset 3px 3px 8px rgba(255,255,255,.55)}",
    ".dwm-row{display:flex;align-items:center;gap:12px;padding:10px 12px;margin:8px 0;",
    "border-radius:14px;background:rgba(255,255,255,.10);border:1px solid rgba(190,230,255,.3)}",
    ".dwm-row.latest{border-color:#ffd166}",
    ".dwm-row .rank{font-weight:800;width:26px;text-align:center;flex:none}",
    ".dwm-row .tm{font-size:18px;font-weight:800}",
    ".dwm-row .dt{margin-left:auto;font-size:12.5px;opacity:.85;white-space:nowrap}",
    ".dwm-big{display:flex;gap:10px;flex-wrap:wrap}",
    ".dwm-big .dwm-stat{flex:1;min-width:120px}",
    ".dwm-kbd{display:inline-block;padding:2px 8px;border-radius:7px;font-weight:700;font-size:12.5px;",
    "background:rgba(255,255,255,.18);border:1px solid rgba(190,230,255,.5);",
    "box-shadow:0 2px 0 rgba(0,40,80,.35)}",
    ".dwm-help td{padding:7px 8px 7px 0;vertical-align:top}",
    ".dwm-help{border-collapse:collapse;width:100%}",
    ".dwm-action{display:block;width:100%;margin:10px 0;padding:13px;border-radius:14px;",
    "border:1px solid rgba(190,230,255,.55);cursor:pointer;color:#fff;",
    "background:linear-gradient(145deg,rgba(140,219,255,.55),rgba(24,116,214,.5));",
    "font:700 15px system-ui,sans-serif;touch-action:manipulation}",
    ".dwm-action.danger{background:linear-gradient(145deg,rgba(255,140,140,.5),rgba(190,40,60,.55))}",
    ".dwm-action.confirm{background:linear-gradient(145deg,rgba(255,90,90,.85),rgba(170,20,45,.85))}",
    ".dwm-toasts{position:fixed;z-index:19;left:50%;transform:translateX(-50%);",
    "top:calc(12px + env(safe-area-inset-top));display:flex;flex-direction:column;",
    "align-items:center;gap:8px;pointer-events:none;width:min(92vw,440px)}",
    ".dwm-toast{display:flex;gap:9px;align-items:center;max-width:100%;",
    "padding:11px 16px;border-radius:999px;color:#fff;font:600 14px/1.35 system-ui,sans-serif;",
    "background:linear-gradient(160deg,rgba(255,255,255,.28),rgba(10,40,66,.78));",
    "border:1px solid var(--glass-border,rgba(190,230,255,.6));",
    "box-shadow:0 10px 26px rgba(4,28,24,.4);text-shadow:0 1px 3px rgba(0,40,80,.55);",
    "opacity:0;transform:translateY(-8px);transition:opacity .3s,transform .3s;text-align:center}",
    ".dwm-toast.show{opacity:1;transform:none}",
    ".dwm-tut-backdrop{position:fixed;inset:0;z-index:17;background:rgba(6,24,40,.5);",
    "display:none;align-items:center;justify-content:center;padding:16px}",
    ".dwm-tut-backdrop.open{display:flex}",
    ".dwm-tut{width:min(400px,100%);border-radius:26px;padding:26px 24px 20px;text-align:center;",
    "color:#fff;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;",
    "background:linear-gradient(160deg,rgba(255,255,255,.26),rgba(10,40,66,.78) 50%,rgba(8,30,52,.88));",
    "border:1px solid var(--glass-border,rgba(190,230,255,.55));",
    "box-shadow:var(--glass-shadow,0 18px 44px rgba(4,28,24,.45));",
    "-webkit-backdrop-filter:blur(14px) saturate(1.4);backdrop-filter:blur(14px) saturate(1.4);",
    "text-shadow:0 1px 3px rgba(0,40,80,.5)}",
    ".dwm-tut .ic{font-size:44px}",
    ".dwm-tut h2{margin:10px 0 6px;font-size:21px}",
    ".dwm-tut p{margin:0 0 16px;font-size:14.5px;line-height:1.55;opacity:.94}",
    ".dwm-dots{display:flex;gap:7px;justify-content:center;margin:0 0 16px}",
    ".dwm-dots i{width:9px;height:9px;border-radius:50%;background:rgba(255,255,255,.35)}",
    ".dwm-dots i.on{background:#ffd166}",
    ".dwm-tut-btns{display:flex;gap:10px}",
    ".dwm-tut-btns button{flex:1;padding:13px;border-radius:14px;cursor:pointer;color:#fff;",
    "border:1px solid rgba(190,230,255,.55);background:rgba(255,255,255,.14);",
    "font:700 15px system-ui,sans-serif;touch-action:manipulation}",
    ".dwm-tut-btns .primary{background:linear-gradient(145deg,rgba(140,219,255,.8),rgba(24,116,214,.75))}",
    ".dwm-input,.dwm-textarea{width:100%;box-sizing:border-box;border-radius:12px;padding:11px 12px;",
    "border:1px solid rgba(190,230,255,.55);background:rgba(6,30,52,.55);color:#fff;",
    "font:600 14px system-ui,sans-serif;margin:6px 0}",
    ".dwm-textarea{font:500 11px ui-monospace,monospace;word-break:break-all;resize:vertical}",
    ".dwm-cal{display:grid;grid-template-columns:repeat(7,1fr);gap:5px;margin:10px 0 4px}",
    ".dwm-cal i{font-style:normal;text-align:center;font-size:11.5px;font-weight:700;padding:6px 0;",
    "border-radius:8px;background:rgba(255,255,255,.10);opacity:.55}",
    ".dwm-cal i.played{background:linear-gradient(145deg,rgba(140,219,255,.75),rgba(24,116,214,.7));opacity:1}",
    ".dwm-cal i.today{outline:2px solid #ffd166;outline-offset:-2px;opacity:1}",
    ".dwm-grade{display:inline-block;min-width:26px;text-align:center;font-weight:900;",
    "padding:3px 6px;border-radius:8px;background:rgba(255,209,102,.85);color:#4a3200;text-shadow:none}",
    ".dwm-stars{color:#ffd166;letter-spacing:2px;font-size:12px}",
    ".dwm-presets{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}",
    ".dwm-presets button{flex:1;min-width:86px;padding:10px 6px;border-radius:12px;cursor:pointer;color:#fff;",
    "border:1px solid rgba(190,230,255,.5);background:rgba(255,255,255,.12);font:700 13px system-ui,sans-serif}",
    "@media (pointer:coarse){.dwm-panel,.dwm-tut{-webkit-backdrop-filter:none;backdrop-filter:none;",
    "background:linear-gradient(160deg,rgba(30,70,105,.96),rgba(8,30,52,.97))}}",
    "@media (max-width:480px){.dwm-body{padding:6px 14px 18px}",
    ".dwm-grid{grid-template-columns:repeat(auto-fill,minmax(138px,1fr))}",
    ".dwm-head h2{font-size:18px}}",
    "@media (prefers-reduced-motion:reduce){.dwm-btn,.dwm-toast{transition:none}}",
  ].join("\n");

  // ---- DOM -------------------------------------------------------------------
  var ui = { built: false, open: false, tab: "play", tutStep: 0,
             tutOpen: false, wePaused: false, resetArmed: false,
             resetTimer: null };
  var els = {};
  var toastQueue = [];

  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function toast(msg, icon) {
    if (!ui.built) { toastQueue.push([msg, icon]); return; }
    var box = els.toasts;
    while (box.children && box.children.length >= 3)
      box.removeChild(box.children[0]);
    var t = el("div", "dwm-toast");
    var ic = el("span", "", esc(icon || "💧"));
    var tx = el("span");
    tx.textContent = String(msg == null ? "" : msg);
    t.appendChild(ic); t.appendChild(tx);
    box.appendChild(t);
    requestAnimationFrame(function () { t.classList.add("show"); });
    setTimeout(function () {
      t.classList.remove("show");
      setTimeout(function () {
        if (t.parentNode) t.parentNode.removeChild(t);
      }, 350);
    }, 3600);
  }
  function updateBadge() {
    if (!ui.built || !els.dot) return;
    var ds = dailyState();
    els.dot.classList.toggle("on", !ds.done);
    if (els.btn)
      els.btn.title = ds.done
        ? "Drop World menu — daily challenge done"
        : "Drop World menu — daily challenge waiting";
  }

  // ---- panel content ---------------------------------------------------------
  function progressBar(pct) {
    return '<div class="dwm-bar"><i style="width:' +
      clamp(Math.round(pct), 0, 100) + '%"></i></div>';
  }
  function xpHtml() {
    var info = levelInfo(xpFor(data));
    return "<h3>⭐ Level " + info.level + " — " + esc(info.title) + "</h3>" +
      "<p>Hello, <b>" + esc(data.name) + "</b>! <b>" + info.xp +
      " XP</b> earned from runs, finishes, dew, badges, lands, play " +
      "days and weekly challenges.</p>" + progressBar(info.pct) +
      '<p class="dwm-muted">' + (info.nextXp - info.xp) +
      " XP to Level " + (info.level + 1) + ".</p>";
  }
  function playHtml() {
    var cur = lastState && lastState.st === 1 ? lastState.zone : -1;
    var pct = data.stats.finishes > 0 ? 100
      : (data.bestZone < 0 ? 0 : (data.bestZone + 1) / 6 * 100);
    var ds = dailyState();
    var h = xpHtml() + "<h3>Journey to the Sea</h3>" +
      "<p>A little drop woke up far from the sea. Follow the dry " +
      "riverbed north through six lands, sip dew, rest in puddles " +
      "and shade — and do not dry out.</p>" +
      '<p class="dwm-muted">' +
      (data.stats.bestTime != null
        ? "Best journey: <b>" + fmtTime(data.stats.bestTime) + "</b> · "
        : "") +
      "Badges: <b>" + achCount(data) + "/" + ACHIEVEMENTS.length +
      "</b> · Daily challenge: <b>" +
      (ds.done ? "done today ✓" : "waiting") + "</b></p>" +
      "<h3>World map</h3>" + progressBar(pct) +
      '<p class="dwm-muted">Furthest land reached: ' +
      (data.bestZone < 0 ? "none yet — start your first journey!"
        : esc(ZONES[data.bestZone].name)) + "</p>";
    ZONES.forEach(function (z, i) {
      var cls = i === data.bestZone ? " best"
              : (i > data.bestZone ? " locked" : "");
      var state = i === cur ? "You are here"
                : i === data.bestZone ? "Best reached"
                : i < data.bestZone ? "Reached ✓" : "Not reached yet";
      h += '<div class="dwm-zone' + cls + '"><div class="ic">' + z.icon +
        '</div><div><div class="nm">' + (i + 1) + ". " + esc(z.name) +
        '</div><div class="dwm-muted">' + esc(z.hint) +
        '<br><span class="dwm-stars" title="Zone mastery">' +
        masteryStars(i) + "</span> " + (data.zoneVisits[i] || 0) +
        ((data.zoneVisits[i] || 0) === 1 ? " visit" : " visits") +
        (data.zoneFirstAt[i] ? " · first " +
          fmtDate(dateStr(new Date(data.zoneFirstAt[i]))) : "") +
        '</div></div><div class="st">' + state + "</div></div>";
    });
    h += "<h3>How to play</h3><p>🕹️ Move with the joystick or " +
      "<b>W A S D</b> · ⤒ Jump with the button or <b>Space</b> · " +
      "⏸ Pause with <b>P</b> or <b>Esc</b>. Full controls are in the " +
      "Help tab.</p>";
    return h;
  }
  function badgesHtml() {
    var n = achCount(data);
    var h = "<h3>Achievements — " + n + " of " + ACHIEVEMENTS.length +
      " unlocked</h3>" + progressBar(n / ACHIEVEMENTS.length * 100) +
      '<div class="dwm-grid" style="margin-top:12px">';
    ACHIEVEMENTS.forEach(function (ach) {
      var at = data.achievements[ach.id];
      var p = ach.prog ? ach.prog(data) : null;
      h += '<div class="dwm-card' + (at ? "" : " locked") +
        '"><div class="ic">' + (at ? ach.icon : "🔒") +
        '</div><div class="nm">' + esc(ach.name) +
        '</div><div class="ds">' + esc(ach.desc) + "</div>" +
        (at ? '<div class="pr">Unlocked ' +
              fmtDate(dateStr(new Date(at))) + "</div>"
            : (p ? '<div class="pr">' + p[0] + " / " + p[1] + "</div>"
                 : '<div class="pr">Locked</div>')) +
        "</div>";
    });
    return h + "</div>";
  }
  function skinsHtml() {
    var current = skinById(data.skin);
    var h = "<h3>Droplet skins</h3><p class=\"dwm-muted\">Current: <b>" +
      esc(current.name) + "</b>. A skin tints the whole journey, like " +
      "looking through coloured water. Earn skins with achievements " +
      "and runs, then tap one to wear it.</p>" +
      '<div class="dwm-grid" style="margin-top:12px">';
    SKINS.forEach(function (sk) {
      var unlocked = sk.test(data);
      h += '<button type="button" class="dwm-card dwm-skin' +
        (sk.id === data.skin ? " selected" : "") +
        (unlocked ? "" : " locked") + '" data-action="skin" data-id="' +
        sk.id + '" aria-pressed="' + (sk.id === data.skin) + '">' +
        '<div class="dwm-drop" style="filter:' + esc(sk.filter) +
        '"></div><div class="nm">' + esc(sk.name) + "</div>" +
        '<div class="ds">' + (unlocked
          ? (sk.id === data.skin ? "Wearing now ✓" : "Tap to wear")
          : "🔒 " + esc(sk.req)) + "</div></button>";
    });
    return h + "</div>";
  }
  function calendarHtml() {
    var cells = "", t = today();
    for (var back = 27; back >= 0; back--) {
      var d = new Date(); d.setDate(d.getDate() - back);
      var key = dateStr(d);
      var played = data.stats.playDays.indexOf(key) >= 0;
      cells += '<i class="' + (played ? "played" : "") +
        (key === t ? " today" : "") + '" title="' + fmtDate(key) +
        (played ? " — played" : "") + '">' + d.getDate() + "</i>";
    }
    return "<h3>Last 28 days</h3>" +
      '<p class="dwm-muted">Blue days are days you played; today is ' +
      'ringed in gold.</p><div class="dwm-cal">' + cells + "</div>";
  }
  function statsHtml() {
    var s = data.stats;
    var rate = s.runs > 0 ? Math.round(s.finishes / s.runs * 100) + "%"
                           : "—";
    var lvl = levelInfo(xpFor(data)), form = formGuide();
    var lastDay = s.playDays.length
      ? fmtDate(s.playDays[s.playDays.length - 1]) : "—";
    var cells = [
      [s.runs, "Runs started"], [s.finishes, "Journeys finished"],
      [rate, "Finish rate"], [fmtTime(s.bestTime), "Best time"],
      [s.totalDew, "Total dew"], [s.bestRunDew, "Best dew in a run"],
      [s.respawns, "Respawns"], [s.playDays.length, "Play days"],
      [data.bestZone < 0 ? "—" : ZONES[data.bestZone].name.replace(/^The /, ""),
       "Furthest land"],
      [achCount(data) + "/" + ACHIEVEMENTS.length, "Achievements"],
      [SKINS.filter(function (sk) { return sk.test(data); }).length +
       "/" + SKINS.length, "Skins unlocked"],
      [dailyState().streak, "Daily streak"],
      [lvl.level, "Level · " + lvl.title], [lvl.xp, "Total XP"],
      [fmtDuration(data.playSeconds), "Play time"],
      [form ? fmtTime(form.avg) : "—", "Avg finish (last 5)"],
      [data.weeklyDone, "Weekly challenges done"],
      [data.bestImprovement ? fmtTime(data.bestImprovement) : "—",
       "Biggest PB gain"],
    ];
    var h = "<h3>Your journey so far</h3><div class=\"dwm-stats\">";
    cells.forEach(function (c) {
      h += '<div class="dwm-stat"><div class="v">' + esc(c[0]) +
        '</div><div class="k">' + esc(c[1]) + "</div></div>";
    });
    h += "</div>" + calendarHtml() +
      "<p class=\"dwm-muted\" style=\"margin-top:12px\">Last " +
      "played: " + lastDay + ". Progress is saved on this device.</p>";
    return h;
  }
  function formHtml() {
    var f = formGuide();
    if (!f) return "";
    var trend = f.count < 2 ? "Finish another journey to see your trend."
      : f.trend > 0 ? "Trending " + fmtTime(f.trend) +
          " faster across those finishes. 🚀"
      : f.trend < 0 ? "Trending " + fmtTime(-f.trend) +
          " slower — a calm run still counts. 💧"
      : "Perfectly even pace.";
    return "<h3>Form guide — last " + f.count +
      (f.count === 1 ? " finish" : " finishes") + "</h3><p>Average <b>" +
      fmtTime(f.avg) + "</b> · Best of them <b>" + fmtTime(f.best) +
      "</b> · Consistency: <b>" + f.consistency + "</b>" +
      (data.lastPbDelta != null ? " · Last finish vs personal best: <b>" +
        (data.lastPbDelta <= 0 ? fmtTime(-data.lastPbDelta) + " faster"
                               : fmtTime(data.lastPbDelta) + " slower") +
        "</b>" : "") + ".<br>" + trend + "</p>";
  }
  function targetHtml() {
    var h = "<h3>🎯 Target pledge</h3><p>" +
      (data.targetSec != null
        ? "Your pledged target: finish in <b>" + fmtClock(data.targetSec) +
          "</b> or faster. Beaten <b>" + data.targetHits + "x</b> so far."
        : "Pledge a target time and we will celebrate every finish " +
          "that beats it.") + "</p>" +
      '<div class="dwm-presets">' +
      [390, 345, 300, 255].map(function (sec) {
        return '<button type="button" data-action="target" data-id="' +
          sec + '">' + fmtClock(sec) + "</button>";
      }).join("") +
      '<button type="button" data-action="target" data-id="-1">' +
      "Best − 0:10</button>" +
      '<button type="button" data-action="target" data-id="0">' +
      "Clear</button></div>";
    return h;
  }
  function journalHtml() {
    if (!data.history.length) return "";
    var h = "<h3>Run journal</h3>" +
      '<p class="dwm-muted">Your last ' + data.history.length +
      " finished journeys, newest first. Grades reward speed, dew " +
      "and a clean run (S is best).</p>";
    data.history.slice().reverse().slice(0, 10).forEach(function (e) {
      h += '<div class="dwm-row"><span class="dwm-grade">' + e.grade +
        '</span><div><div class="tm">' + fmtTime(e.sec) + " " +
        MEDAL_ICON[e.medal] + '</div><div class="dwm-muted">' + e.dew +
        " dew · " + e.respawns +
        (e.respawns === 1 ? " respawn" : " respawns") +
        (e.respawns === 0 ? " · clean ✓" : "") +
        '</div></div><div class="dt">' + fmtDate(e.date) + "</div></div>";
    });
    return h;
  }
  function timesHtml() {
    var h = "<h3>Fastest journeys</h3>" +
      '<p class="dwm-muted">Your local top 10, timed from the start ' +
      "of the journey to the sea. 🥇 Gold ≤ " + fmtClock(MEDAL_MAX.gold) +
      " · 🥈 Silver ≤ " + fmtClock(MEDAL_MAX.silver) +
      " · 🥉 Bronze ≤ " + fmtClock(MEDAL_MAX.bronze) + ".</p>";
    if (!data.leaderboard.length)
      h += "<p>No finished journeys yet. Reach the sea and " +
        "your time will be recorded here. 🌊</p>";
    data.leaderboard.forEach(function (e, i) {
      h += '<div class="dwm-row' +
        (e.at === data.stats.lastRunAt ? " latest" : "") +
        '"><div class="rank">' + (i + 1) + '</div><div>' +
        MEDAL_ICON[e.medal] + '</div><div class="tm">' + fmtTime(e.sec) +
        '</div><div class="dwm-muted">' +
        (e.medal === "none" ? "Finished"
          : e.medal.charAt(0).toUpperCase() + e.medal.slice(1)) +
        '</div><div class="dt">' + fmtDate(e.date) + "</div></div>";
    });
    return h + formHtml() + targetHtml() + journalHtml();
  }
  function weeklyHtml() {
    var p = weeklyProgress();
    return "<h3>🗓️ Weekly challenge — " + esc(p.challenge.key) + "</h3>" +
      "<p>" + esc(p.challenge.label) +
      ". Worth <b>+150 XP</b>; a fresh one arrives every Monday. " +
      "Completed so far: <b>" + data.weeklyDone + "</b>.</p>" +
      progressBar(p.pct) + '<p class="dwm-muted">' +
      (p.done ? "✅ Complete this week — lovely work, " + esc(data.name) + "!"
              : esc(p.text)) + "</p>";
  }
  function dailyHtml() {
    var ds = dailyState(), c = ds.challenge;
    var h = "<h3>Daily challenge — " + fmtDate(c.date) + "</h3>" +
      "<p>Finish a journey today in <b>" + fmtClock(c.targetSec) +
      "</b> or faster while collecting at least <b>" + c.dewGoal +
      " dew</b>. A new challenge arrives every day.</p>" +
      '<div class="dwm-big">' +
      '<div class="dwm-stat"><div class="v">' + fmtClock(c.targetSec) +
      '</div><div class="k">Target time</div></div>' +
      '<div class="dwm-stat"><div class="v">' + c.dewGoal +
      ' 💧</div><div class="k">Dew goal</div></div>' +
      '<div class="dwm-stat"><div class="v">' + ds.streak +
      ' 🔥</div><div class="k">Day streak</div></div></div>';
    if (ds.done)
      h += "<p>✅ <b>Complete!</b> Come back tomorrow for the next " +
        "challenge and keep the streak alive.</p>";
    else if (ds.bestSec != null)
      h += "<p>Today's best finish: <b>" + fmtTime(ds.bestSec) +
        "</b> with <b>" + ds.bestDew + " dew</b>. " +
        (ds.bestSec <= c.targetSec
          ? "Time target met — now gather more dew!"
          : ds.bestDew >= c.dewGoal
            ? "Dew goal met — now go faster!"
            : "Both targets still to beat. You can do it, little drop!") +
        "</p>";
    else
      h += "<p>Not attempted yet today. The sea is waiting. 🌊</p>";
    return h + weeklyHtml();
  }
  function helpHtml() {
    var rows = [
      ["🕹️ Move", "Drag the joystick (bottom left), or " +
        '<span class="dwm-kbd">W</span> <span class="dwm-kbd">A</span> ' +
        '<span class="dwm-kbd">S</span> <span class="dwm-kbd">D</span>'],
      ["⤒ Jump", "Jump button (bottom right), or " +
        '<span class="dwm-kbd">Space</span>'],
      ["🎥 Camera", "Drag on the right side of the screen, or the " +
        "arrow keys"],
      ["⏸ Pause", '<span class="dwm-kbd">P</span> or ' +
        '<span class="dwm-kbd">Esc</span>, or tap the pause icon ' +
        "(top right). Opening this menu also pauses the journey; " +
        "closing it resumes."],
      ["🔊 Sound", "Speaker button, or " +
        '<span class="dwm-kbd">M</span>'],
      ["🔄 Restart", "After finishing, tap “Journey again” or press " +
        '<span class="dwm-kbd">R</span>'],
    ];
    var h = "<h3>Controls</h3><table class=\"dwm-help\">";
    rows.forEach(function (r) {
      h += "<tr><td style=\"white-space:nowrap\"><b>" + r[0] +
        "</b></td><td>" + r[1] + "</td></tr>";
    });
    h += "</table><h3>Survival tips</h3>" +
      "<p>☀️ The sun dries you out — watch your moisture. " +
      "💧 Dew drops and puddles refill it, and 🌲 shade slows the " +
      "drying. 🏺 Puddles are checkpoints: dry out and you return " +
      "to the last one. Follow the dry riverbed north, zone by " +
      "zone, until you reach the sea.</p>" +
      '<button type="button" class="dwm-action" data-action="tutorial">' +
      "▶ Replay the tutorial</button>";
    return h;
  }
  function settingsHtml() {
    var muted = false;
    try { muted = window.localStorage.getItem("dropWorldMuted") === "1"; }
    catch (e) { /* ignore */ }
    return "<h3>Your droplet</h3>" +
      '<p class="dwm-muted">Name your droplet; greetings and ' +
      "celebrations will use it.</p>" +
      '<input class="dwm-input" id="dwm-name-input" maxlength="24" ' +
      'value="' + esc(data.name) + '" aria-label="Droplet name">' +
      '<button type="button" class="dwm-action" data-action="name-save">' +
      "💧 Save droplet name</button>" +
      "<h3>Settings</h3>" +
      "<p>🔊 <b>Sound</b> is controlled by the speaker button on the " +
      "side of the screen, or the <span class=\"dwm-kbd\">M</span> " +
      "key. You can also switch it here:</p>" +
      '<button type="button" class="dwm-action" data-action="sound">' +
      (muted ? "🔇 Sound: Off — tap to turn on"
             : "🔊 Sound: On — tap to turn off") + "</button>" +
      '<button type="button" class="dwm-action" data-action="tutorial">' +
      "▶ Replay the tutorial</button>" +
      "<h3>Move your progress</h3>" +
      '<p class="dwm-muted">Copy this save code to keep a backup or ' +
      "move progress to another device. Paste a code below to import " +
      "it (this replaces current progress).</p>" +
      '<textarea class="dwm-textarea" id="dwm-export" rows="3" ' +
      'readonly aria-label="Export save code">' + esc(exportCode()) +
      "</textarea>" +
      '<button type="button" class="dwm-action" data-action="export-copy">' +
      "📋 Copy save code</button>" +
      '<textarea class="dwm-textarea" id="dwm-import" rows="3" ' +
      'placeholder="Paste a DW1. save code here" ' +
      'aria-label="Import save code"></textarea>' +
      '<button type="button" class="dwm-action" data-action="import">' +
      "⬇️ Import save code</button>" +
      "<h3>Progress</h3>" +
      '<p class="dwm-muted">Achievements, skins, stats, times and ' +
      "your daily streak are saved on this device only.</p>" +
      '<button type="button" class="dwm-action danger' +
      (ui.resetArmed ? " confirm" : "") + '" data-action="reset">' +
      (ui.resetArmed
        ? "⚠️ Tap again to erase all progress"
        : "🗑️ Reset all progress") + "</button>";
  }
  var RENDER = { play: playHtml, badges: badgesHtml, skins: skinsHtml,
                 stats: statsHtml, times: timesHtml, daily: dailyHtml,
                 help: helpHtml, settings: settingsHtml };

  function render() {
    if (!ui.built) return;
    els.tabs.innerHTML = TABS.map(function (t) {
      return '<button type="button" role="tab" class="dwm-tab' +
        (t[0] === ui.tab ? " active" : "") + '" data-action="tab" ' +
        'data-id="' + t[0] + '" aria-selected="' + (t[0] === ui.tab) +
        '">' + t[1] + "</button>";
    }).join("");
    els.body.innerHTML = (RENDER[ui.tab] || playHtml)();
  }

  // ---- open / close / tutorial ----------------------------------------------
  function sendPauseKey() {
    try {
      window.dispatchEvent(new KeyboardEvent("keydown",
        { code: "KeyP", key: "p", bubbles: true }));
    } catch (e) { /* older browser: menu simply does not auto-pause */ }
  }
  function openPanel(tab) {
    if (!ui.built) return;
    if (tab && RENDER[tab]) ui.tab = tab;
    if (ui.open) { render(); return; }
    ui.open = true;
    ui.resetArmed = false;
    render();
    els.body.scrollTop = 0;
    els.backdrop.classList.add("open");
    els.btn.setAttribute("aria-expanded", "true");
    // Auto-pause only when the host state hook says we are playing;
    // closePanel resumes only if still paused, so a manual pause
    // behind the panel is never undone by mistake.
    var st = window.__dwState ? Math.round(num(window.__dwState.st, -1))
                              : (lastState ? lastState.st : -1);
    ui.wePaused = false;
    if (st === 1) { sendPauseKey(); ui.wePaused = true; }
    if (els.closeBtn && els.closeBtn.focus) els.closeBtn.focus();
  }
  function closePanel() {
    if (!ui.built || !ui.open) return;
    ui.open = false;
    els.backdrop.classList.remove("open");
    els.btn.setAttribute("aria-expanded", "false");
    if (ui.wePaused) {
      var st = window.__dwState ? Math.round(num(window.__dwState.st, -1))
                                : (lastState ? lastState.st : -1);
      if (st === 3) sendPauseKey();
      ui.wePaused = false;
    }
    if (els.btn && els.btn.focus) els.btn.focus();
  }
  function showTutorial() {
    if (!ui.built) return;
    ui.tutStep = 0;
    ui.tutOpen = true;
    renderTutorial();
    els.tutBackdrop.classList.add("open");
  }
  function hideTutorial(markSeen) {
    if (!ui.built) return;
    ui.tutOpen = false;
    els.tutBackdrop.classList.remove("open");
    if (markSeen && !data.tutorialSeen) {
      data.tutorialSeen = true;
      save();
    }
  }
  function renderTutorial() {
    var step = TUTORIAL[ui.tutStep];
    var last = ui.tutStep === TUTORIAL.length - 1;
    els.tut.innerHTML =
      '<div class="ic">' + step.icon + "</div><h2>" + esc(step.title) +
      "</h2><p>" + esc(step.body) + '</p><div class="dwm-dots">' +
      TUTORIAL.map(function (_, i) {
        return '<i class="' + (i === ui.tutStep ? "on" : "") + '"></i>';
      }).join("") + '</div><div class="dwm-tut-btns">' +
      '<button type="button" data-action="tut-skip">Skip</button>' +
      (ui.tutStep > 0
        ? '<button type="button" data-action="tut-back">Back</button>'
        : "") +
      '<button type="button" class="primary" data-action="tut-next">' +
      (last ? "Start playing 💧" : "Next") + "</button></div>";
  }

  function onAction(action, id) {
    if (action === "tab") {
      ui.tab = id; ui.resetArmed = false; render(); els.body.scrollTop = 0;
    }
    else if (action === "close") closePanel();
    else if (action === "skin") {
      var sk = skinById(id);
      if (!sk.test(data)) {
        toast("Locked — " + sk.req.toLowerCase() + " to unlock " +
              sk.name, "🔒");
        return;
      }
      data.skin = sk.id;
      save();
      applySkin();
      render();
      toast("Skin applied: " + sk.name, "💧");
    } else if (action === "sound") {
      if (window.DropAudio &&
          typeof window.DropAudio.toggleMute === "function") {
        var muted = window.DropAudio.toggleMute();
        toast(muted ? "Sound off" : "Sound on", muted ? "🔇" : "🔊");
      } else {
        toast("Use the speaker button or the M key for sound", "🔊");
      }
      render();
    } else if (action === "tutorial") {
      closePanel();
      showTutorial();
    } else if (action === "reset") {
      if (!ui.resetArmed) {
        ui.resetArmed = true;
        render();
        clearTimeout(ui.resetTimer);
        ui.resetTimer = setTimeout(function () {
          ui.resetArmed = false;
          if (ui.open && ui.tab === "settings") render();
        }, 4000);
        return;
      }
      clearTimeout(ui.resetTimer);
      ui.resetArmed = false;
      var seen = data.tutorialSeen;
      data = defaults();
      data.tutorialSeen = seen; // do not re-show the tutorial after reset
      run = null;
      save();
      applySkin();
      updateBadge();
      render();
      toast("Progress reset — a fresh little drop", "💧");
    } else if (action === "target") {
      var pick = Math.round(num(id));
      if (pick === 0) {
        data.targetSec = null; save(); render();
        toast("Target pledge cleared", "🎯");
      } else if (pick === -1) {
        if (data.stats.bestTime == null) {
          toast("Finish a journey first, then pledge to beat it", "🎯");
          return;
        }
        data.targetSec = Math.max(60, Math.round(data.stats.bestTime - 10));
        save(); render();
        toast("Target pledged: " + fmtClock(data.targetSec), "🎯");
      } else if (pick > 0) {
        data.targetSec = pick; save(); render();
        toast("Target pledged: finish in " + fmtClock(pick), "🎯");
      }
    } else if (action === "name-save") {
      var nameInput = document.getElementById("dwm-name-input");
      var newName = nameInput ? String(nameInput.value || "").trim()
                                  .slice(0, 24) : "";
      if (!newName) { toast("Give your droplet a name first", "💧"); return; }
      data.name = newName; save(); render();
      toast("Hello, " + newName + "! Name saved.", "💧");
    } else if (action === "export-copy") {
      var code = exportCode(), box = document.getElementById("dwm-export");
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(code).then(function () {
            toast("Save code copied", "📋");
          }, function () { toast("Copy failed — select the code manually", "📋"); });
        } else if (box) {
          box.select();
          document.execCommand("copy");
          toast("Save code copied", "📋");
        }
      } catch (e) {
        if (box) box.select();
        toast("Select the code and copy it manually", "📋");
      }
    } else if (action === "import") {
      var importBox = document.getElementById("dwm-import");
      if (importCode(importBox ? importBox.value : ""))
        toast("Progress imported — welcome back, " + data.name + "!", "⬇️");
      else
        toast("That save code did not work — check it and try again", "⚠️");
    } else if (action === "tut-skip") hideTutorial(true);
    else if (action === "tut-back") {
      ui.tutStep = Math.max(0, ui.tutStep - 1); renderTutorial();
    } else if (action === "tut-next") {
      if (ui.tutStep >= TUTORIAL.length - 1) hideTutorial(true);
      else { ui.tutStep += 1; renderTutorial(); }
    }
  }

  // ---- build -------------------------------------------------------------------
  function build() {
    if (ui.built || !document.body) return;
    var style = el("style");
    style.id = "dw-meta-style";
    style.textContent = CSS;
    (document.head || document.body).appendChild(style);

    els.btn = el("button", "dwm-btn", "☰");
    els.btn.type = "button";
    els.btn.setAttribute("aria-label", "Open Drop World menu");
    els.btn.setAttribute("aria-haspopup", "dialog");
    els.btn.setAttribute("aria-expanded", "false");
    els.dot = el("span", "dwm-dot");
    els.btn.appendChild(els.dot);
    els.btn.addEventListener("click", function (e) {
      e.stopPropagation();
      if (ui.open) closePanel(); else openPanel();
    });
    els.btn.addEventListener("pointerdown", function (e) {
      e.stopPropagation();
    });

    els.backdrop = el("div", "dwm-backdrop");
    var panel = el("div", "dwm-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "Drop World menu");
    var head = el("div", "dwm-head",
      "<h2>💧 Drop World <span class=\"dwm-sub\">Journey to the Sea" +
      "</span></h2>");
    els.closeBtn = el("button", "dwm-close", "✕");
    els.closeBtn.type = "button";
    els.closeBtn.setAttribute("aria-label", "Close menu");
    els.closeBtn.setAttribute("data-action", "close");
    head.appendChild(els.closeBtn);
    els.tabs = el("div", "dwm-tabs");
    els.tabs.setAttribute("role", "tablist");
    els.body = el("div", "dwm-body");
    panel.appendChild(head);
    panel.appendChild(els.tabs);
    panel.appendChild(els.body);
    els.backdrop.appendChild(panel);
    els.panel = panel;

    els.tutBackdrop = el("div", "dwm-tut-backdrop");
    els.tut = el("div", "dwm-tut");
    els.tut.setAttribute("role", "dialog");
    els.tut.setAttribute("aria-modal", "true");
    els.tut.setAttribute("aria-label", "How to play Drop World");
    els.tutBackdrop.appendChild(els.tut);

    els.toasts = el("div", "dwm-toasts");
    els.toasts.setAttribute("role", "status");
    els.toasts.setAttribute("aria-live", "polite");

    document.body.appendChild(els.btn);
    document.body.appendChild(els.backdrop);
    document.body.appendChild(els.tutBackdrop);
    document.body.appendChild(els.toasts);
    ui.built = true;

    // Delegated clicks for tabs / skins / settings / tutorial.
    [panel, els.tut].forEach(function (root) {
      root.addEventListener("click", function (e) {
        var t = e.target;
        var hit = t && t.closest ? t.closest("[data-action]") : null;
        if (!hit) return;
        e.stopPropagation();
        onAction(hit.getAttribute("data-action"),
                 hit.getAttribute("data-id"));
      });
      root.addEventListener("pointerdown", function (e) {
        e.stopPropagation();
      });
      // The host preventDefaults document touchmove; keep panel
      // scrolling (and tab swiping) alive by stopping it here.
      root.addEventListener("touchmove", function (e) {
        e.stopPropagation();
      }, { passive: true });
    });
    els.backdrop.addEventListener("click", function (e) {
      if (e.target === els.backdrop) closePanel();
    });
    els.tutBackdrop.addEventListener("click", function (e) {
      if (e.target === els.tutBackdrop) hideTutorial(true);
    });

    // Esc closes the tutorial / panel without also toggling the game's
    // pause; game keys are swallowed while a panel is open (capture
    // phase, before the host's window keydown handler).
    window.addEventListener("keydown", function (e) {
      if (!ui.open && !ui.tutOpen) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (ui.tutOpen) hideTutorial(true);
        else closePanel();
        return;
      }
      var k = (e.key || "").toLowerCase();
      if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft",
           "arrowright", "p", "r", "m", " "].indexOf(k) >= 0 ||
          e.code === "Space")
        e.stopPropagation();
    }, true);

    applySkin();
    // The canvas may be (re)created after import; re-apply shortly after.
    setTimeout(applySkin, 600);
    setTimeout(applySkin, 2000);
    checkAchievements(true); // silent catch-up for stored progress
    checkSkins(true);
    try { ensureWeekly(); checkWeekly(true); checkLevel(true); }
    catch (e) { /* weekly/level catch-up is best-effort */ }
    var playAcc = 0;
    setInterval(function () {
      try {
        if (lastState && lastState.st === 1) {
          data.playSeconds += 5; playAcc += 5;
          if (playAcc >= 30) { playAcc = 0; save(); }
        }
      } catch (e) { /* playtime tracking is best-effort */ }
    }, 5000);
    try {
      var flushPlaytime = function () {
        if (playAcc > 0) { playAcc = 0; save(); } };
      document.addEventListener("visibilitychange", flushPlaytime);
      window.addEventListener("beforeunload", flushPlaytime);
    } catch (e) { /* flush hooks are best-effort */ }
    updateBadge();
    var queued = toastQueue; toastQueue = [];
    queued.forEach(function (q) { toast(q[0], q[1]); });
    if (!data.tutorialSeen)
      setTimeout(function () {
        if (!ui.open && !data.tutorialSeen) showTutorial();
      }, 700);
  }

  window.addEventListener("dw:state", function (e) {
    onState(e && e.detail);
  });
  window.addEventListener("dw:finish", function (e) {
    var s = (e && e.detail) || window.__dwState || lastState;
    if (s) {
      // Fold the final dew/respawn counts in before recording.
      var dew = Math.max(0, Math.round(num(s.dew)));
      if (prevDew != null && dew > prevDew)
        data.stats.totalDew += dew - prevDew;
      prevDew = dew;
      prevResp = Math.max(0, Math.round(num(s.resp)));
      lastState = { st: 2, zone: clamp(Math.round(num(s.zone, 5)), -1, 5),
                    dew: dew, chk: num(s.chk), resp: prevResp,
                    px: num(s.px), py: num(s.py), time: num(s.time) };
      if (lastState.zone > data.bestZone) data.bestZone = lastState.zone;
    }
    finishRun(lastState);
    prevSt = 2;
    if (lastState) prevZone = lastState.zone;
    checkAchievements(false);
    updateBadge();
  });

  // Public API (available immediately, before DOM build).
  window.DropMeta = {
    get: function () { return data; },
    save: save,
    unlock: function (id) { return unlock(id); },
    addRun: function (sec, medal) { return addRun(sec, medal); },
    toast: toast,
    open: openPanel,
    close: closePanel,
    checkAchievements: function () { return checkAchievements(false); },
    daily: dailyState,
    level: function () { return levelInfo(xpFor(data)); },
    weekly: weeklyProgress,
    form: formGuide,
    exportCode: exportCode,
    importCode: importCode,
    achievements: ACHIEVEMENTS,
    skins: SKINS,
  };

  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", build);
  else build();
})();

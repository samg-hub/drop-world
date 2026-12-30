<div align="center">

# 💧 Drop World: Race to the Sea 🌊

**A little droplet wakes on a dry plain, and the sun is already evaporating it.
Race the clock, dodge the boulders, outrun the sun sprite — and fight your
way home to the ocean before you dry out.**

### ▶️ [Play now — free, in your browser](https://drop-world.pages.dev)

![Drop World — the race begins on the green plain](https://drop-world.pages.dev/images/hero.jpg)

[![Live demo](https://img.shields.io/badge/▶_play-live_demo-2ea44f)](https://drop-world.pages.dev)
![Blood](https://img.shields.io/badge/Blood-brain-8b0000)
![WebGL2](https://img.shields.io/badge/WebGL2-GPU%20painter-2a7fff)
![WebAssembly](https://img.shields.io/badge/WebAssembly-wasm-654ff0)
![Size](https://img.shields.io/badge/game-~1.2%20MB-blue)
![Procedural](https://img.shields.io/badge/assets-100%25%20procedural-2ea44f)
![Tests](https://img.shields.io/badge/Blood%20tests-149%2F149-2ea44f)

*No downloads, no model/texture/audio files — the whole game is under a
megabyte and everything you see and hear is generated at load.*

</div>

---

## 🏁 The race

This is no longer a stroll. Every run is a **race to the sea**:

1. **3 · 2 · 1 · GO** — a countdown locks the droplet, then the race clock starts.
2. **Par is 5:00.** Split times pop at every zone boundary, showing exactly
   how far ahead of — or behind — par you are.
3. **Your moisture is always draining** under the sun, fastest in the desert.
   Shade, river water, dew and rain refill you; heat zones, hot sand and
   thorns drain you faster. Dry out and you wake at the last puddle
   checkpoint, dew kept — but the clock never stops.
4. **Medals:** 🥇 gold **≤ 4:15** · 🥈 silver **≤ 5:00** · 🥉 bronze **≤ 6:30**.
5. **Beat yourself:** your best time and a **ghost of your best run** on the
   progress rail are saved locally, so every run races the last one.

A full run takes **3–7 minutes** through six zones and ~355 m of world.
Reaching the water is earned — and the ending screen grades you on time,
dew, respawns and moisture left.

## 🗺️ The six zones — and what tries to stop you

| Zone | The struggle |
|---|---|
| 🌿 **1. The Green Plain** | Learn to flow: windmill gates, first dew trails, gentle gusts. Follow the dry river north. |
| 🏜️ **2. The Hot Desert** | Fastest evaporation, rolling boulders, hot-sand patches, dust devils — and the **sun sprite** hunts you here. Shade and dew keep you wet. |
| 🌲 **3. The Shade Forest** | Swinging logs, narrow log bridges, river whirlpools, thirsty beetles. Rest under the trees. |
| ⛰️ **4. The Rocky Hills** | Slope chutes, slick rocks, falling rocks with warning shadows, swooping birds. |
| 🏖️ **5. The Sandy Beach** | Sail gates, thorn bushes, mud that slows you, more swooping birds — the sea is in sight. |
| 🌅 **6. The Sea** | Waves, foam and the sunset glitter path. Merge with the ocean and take your medal. |

<div align="center">

| 🌿 Green plain — the race clock is running | 🏜️ Hot desert — find shade and dew |
|:---:|:---:|
| ![Green plain with race HUD](https://drop-world.pages.dev/images/plain.jpg) | ![Hot desert](https://drop-world.pages.dev/images/desert.jpg) |
| 🌲 Shade forest — rest under the trees | ⛰️ Rocky hills |
| ![Shade forest](https://drop-world.pages.dev/images/forest.jpg) | ![Rocky hills](https://drop-world.pages.dev/images/hills.jpg) |
| 🏖️ Sandy beach | 🌅 The sea at sunset |
| ![Sandy beach](https://drop-world.pages.dev/images/beach.jpg) | ![The sea](https://drop-world.pages.dev/images/sea.jpg) |

![Ending — gold medal](https://drop-world.pages.dev/images/ending.jpg)

*…and the droplet becomes the ocean. Gold medal, 3:34.*

</div>

## 🎮 How to play

| Action | Touch | Keyboard |
|---|---|---|
| Move | Left joystick | `WASD` |
| Camera | Drag right side | Arrow keys |
| Jump | Jump button | `Space` |
| Pause | Pause button | `P` |

- Gentle joystick pressure = a slow creep; full pressure = flow. The droplet
  has real momentum — it glides, swings through turns and settles like water.
- **Jump** clears rolling boulders, swinging logs and thorn bushes.
- **Fall in the river and the current takes you.** The water carries the
  droplet downstream toward the sea by itself — hands off and you still
  move. Steer across the flow with the joystick, paddle to boost or fight
  it, and jump out onto a bank when you want off. Calm pools at the puddle
  checkpoints run slow; narrow hills rapids run fast. Riding the current
  is the fastest race line, but it steers you at whirlpools and rocks.
- A **compass, guide arrow and progress rail** always point toward the sea;
  the ghost marker on the rail is your best run.
- **36 dew drops** refill moisture and build your combo; **6 golden dew**
  hide in hard spots. Each zone has a star to earn.
- Forgiving by design: damage is capped, no hazard can kill you alone,
  respawns keep your dew. The clock is the real opponent.

## ✨ Features

### 💧 A fluid droplet
Jelly spring physics with squash & stretch, momentum glide, turn swing, a
fading wet trail, satellite droplets shed at speed, splash crowns, ripple
rings in water, liquid-bridge dew absorption — and a body that shrinks as it
dries and swells in the river. Transparent, with refraction, fresnel rim and
a ground caustic.

### 🌊 Ride the current
Drop into the river and you are carried: bobbing on the surface with a
foam wake, stretched by the flow, moisture refilling as you ride. The
current follows every bend, slackens in checkpoint pools, races through
narrow rapids and surges at the beach mouth into the sea. It runs fast:
about 4.2 m/s on the plain, 5.6 in the forest, 7.4 through the hills
rapids and past 9 m/s at the mouth — paddle hard and you can touch
11.5 m/s. Foam streaks, whitecaps, a V-wake and rooster-tail spray show
which way — and how fast — it is running, and the HUD flow gauge reads
your speed live.

### 🚧 Obstacles & hazards
**13 moving obstacles** — rolling boulders in desert and hills, swinging
logs in the forest, windmill and sail gates — plus sun-ray heat zones,
hot-sand patches, thorn bushes, falling rocks telegraphed by warning
shadows, and river whirlpools. Every obstacle can be jumped or timed;
there is always a way through.

### 🌦️ Wind & weather
Gusts shove you sideways at the worst moment, rain showers restore
moisture if you stand in them, and desert dust devils toss you off line.

### 🛝 Terrain challenges
Slope chutes that launch you downhill, narrow log bridges over the river,
mushroom jump pads, mud that drags, and slick rocks that glide.

### ✨ Combos, golden dew & power-ups
Chain dew pickups to raise your **combo multiplier** and score. Grab
**power-ups**: shade shield, speed splash, dew magnet, moisture flask and
slow-motion. Combo and power-up popups, danger vignette as you dry out, and
camera shake sell every close call.

### 🐝 Creatures & living detail
A **sun sprite** hunts you across the desert, **thirsty beetles** patrol the
forest, **birds swoop** over hills and beach. Around them: butterflies,
circling birds, leaping fish, fireflies, swaying flowers, shells and reeds.

### 🎨 Procedural realism, 🎵 procedural audio
Layered shaded clouds, sunset over the sea, textured terrain, a transparent
river over a pebble bed, waves with foam and a sun-glitter path, desert heat
mirage. Music and effects — countdown, GO, combos, golden dew, medals,
rain — are synthesized live with WebAudio. **Zero model, texture or audio
files.**

### 📱 Web only, phone-first
Adaptive GPU render scale, fixed 60 Hz simulation, touch + keyboard.
Add `?perf=1` to see FPS, internal resolution and Blood frame cost
(~0.1 ms/frame — the GPU does the painting).

## 🧠 Architecture: Blood brain, GPU painter

The first version shaded ~1M pixels per frame on the CPU inside
WebAssembly — beautiful, and laggy on a real phone (50–95 ms/frame).
Researching how the best [Blood](https://github.com/anomalyco/blood) games
are built (Apogee, Patch Six, …) showed the pattern: **Blood simulates,
the GPU paints.**

```text
┌─────────────────────────────┐   128-number scene buffer    ┌──────────────────────┐
│  Blood (wasm)               │ ───────────────────────────▶ │  Browser (WebGL2)    │
│  logic · fluid physics      │   drop_game_scene()          │  sky · terrain       │
│  camera · moisture · dew    │   ~0.01–0.1 ms / frame       │  water · droplet     │
│  race · obstacles · weather │                              │  props · particles   │
│  fixed 60 Hz timestep       │                              │  critters · HUD      │
└─────────────────────────────┘                              └──────────────────────┘
```

- `main.blood` — the whole game brain in Blood (~14,700 lines), compiled to
  WebAssembly. It shades **zero pixels**.
- `web/gl/` — WebGL2 renderer modules: `terrain.js` (sky & procedural
  ground), `water.js` (river, sea, transparent droplet), `props.js`
  (instanced pines, cacti, rocks, palms, particles), `hud.js` (glass HUD),
  `common.js` (math, world, atmosphere), and the race-expansion modules
  `race.js`, `obstacles.js`, `hazards.js`, `weather.js`, `challenge.js`,
  `combos.js`, `powerups.js`, `critters.js`, `life.js`, `feedback.js`.
- `web/index.html` — thin browser host: canvas, touch/keyboard, audio, UX.
- If WebGL2 is unavailable, the old software renderer is the fallback
  (`?soft=1` forces it).

### 📦 Size breakdown (what the player downloads)

| Part | Size |
|---|---|
| Blood brain (`drop_world.wasm`) | ~452 KB |
| WebGL2 renderer (`web/gl/`) | ~688 KB |
| Page & host (`index.html`) | ~65 KB |
| **Total game** | **~1.2 MB** |

README screenshots (~450 KB) are hosted on the live site for this page only
and are never loaded by the game.

## 🤖 Built by agents in parallel

The game was built by **20 AI agents working in parallel**, each owning one
piece — terrain, river & sea, droplet, camera, dew, hazards, evaporation,
checkpoints, HUD, compass/minimap, story, particles, sky, props, audio,
web UX, Android (since deprecated), performance, QA and balance — merged
fast by a coordinator who judged every merge by screenshot. Later passes
added realistic graphics (12 agents), ten self-directed realism stages, a
fluid droplet, and the WebGL2 rewrite. Then **10 more agents** turned the
journey into a race: race mode, moving obstacles, hazards, weather, terrain
challenges, combos, power-ups, creatures, living detail and race
feedback/audio.

A second wave of **50 more improvements** (150 total, counted in
[docs/IMPROVEMENTS.md](docs/IMPROVEMENTS.md)) sped the river up by roughly
80% and added a flow gauge, split/PB race depth, XP levels, a weekly
challenge, run journal, challenge tiers, photo filters, a screen-reader
announcer, dragonflies, lily pads and synchronized fireflies.

## 🛠️ Build & run

Requires [Blood](https://github.com/anomalyco/blood) (`~/.blood/bin/blood`).

```sh
# tests (149/149, incl. an automated full playthrough to the sea)
~/.blood/bin/blood test && ~/.blood/bin/blood check && ~/.blood/bin/blood lint

# build the web version (Blood -> WebAssembly + web/dist)
./web/build-web.sh

# deploy to Cloudflare Pages (project: drop-world)
python3 web/deploy.py
```

Then open <https://drop-world.pages.dev> — add `?perf=1` for the FPS overlay.

## 📁 Project structure

```text
main.blood          game brain: logic, fluid physics, camera (Blood)
package.blood       Blood package manifest
web/
  index.html        browser host: canvas, input, audio, UX
  gl/               WebGL2 renderer modules (terrain, water, props, race, …)
  build-web.sh      Blood -> wasm, assemble web/dist
  deploy.py         deploy to Cloudflare Pages
docs/images/        README screenshots (also hosted on the live site)
tools/              preview renderer
host/ · android/    deprecated Android host (archive only, web is the game)
```

## 📜 License & credits

Made with [Blood](https://github.com/anomalyco/blood) by Anomaly, WebGL2 and
WebAudio — and a droplet that refused to evaporate. 💧

<div align="center">

**[▶️ Race to the sea](https://drop-world.pages.dev)** · Par 5:00 · Gold ≤ 4:15 · How fast can you flow?

</div>


## Install & share (PWA)

Drop World is an installable Progressive Web App: open https://drop-world.pages.dev, tap **Share → Install app** (or your browser's "Add to Home Screen"), and it plays offline from your home screen with its own icon and shortcuts (Play / Daily Challenge).

- **Challenge a friend:** finish a run, open Share, and copy your challenge link (`?challenge=SECONDS`) — they see your target time and get a beat-it verdict at the sea.
- **Daily challenge:** a date-seeded target time + dew goal every day, with a streak counter (menu ☰ → Daily).
- **Progress:** 12 achievements, 8 unlockable droplet skins, local top-10 leaderboard, stats and a world map live in the ☰ menu; settings (quality, colour-vision, haptics, gamepad) are under ⚙.
- **Growth docs:** [50 ideas](docs/IDEAS.md) and [100 implemented improvements](docs/IMPROVEMENTS.md).

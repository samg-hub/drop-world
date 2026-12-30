<div align="center">

# 💧 Drop World: Journey to the Sea 🌊

**A little droplet wakes on a dry plain. The sun is evaporating it.
Follow the river, gather the dew, and find your way home to the ocean.**

### ▶️ [Play now](https://drop-world.pages.dev)

![Drop World](https://drop-world.pages.dev/images/hero.jpg)

![Blood](https://img.shields.io/badge/Blood-brain-8b0000)
![WebGL2](https://img.shields.io/badge/WebGL2-GPU%20painter-2a7fff)
![WebAssembly](https://img.shields.io/badge/WebAssembly-wasm-654ff0)
![Procedural](https://img.shields.io/badge/assets-100%25%20procedural-2ea44f)
![Tests](https://img.shields.io/badge/Blood%20tests-79%2F79-2ea44f)

</div>

---

## 🌍 The journey

One run takes **3–6 minutes** through six zones. Your moisture is always
draining under the sun — faster in the desert — so rest in shade, follow
the riverbed, drink the dew and sleep in puddle checkpoints. Dry out and
you wake at the last puddle, dew kept. A compass and a guide arrow always
point toward the sea.

| 🌿 Green plain | 🏜️ Cactus desert |
|:---:|:---:|
| ![Plain](https://drop-world.pages.dev/images/plain.jpg) | ![Desert](https://drop-world.pages.dev/images/desert.jpg) |
| 🌲 Pine forest | ⛰️ Rocky hills |
| ![Forest](https://drop-world.pages.dev/images/forest.jpg) | ![Hills](https://drop-world.pages.dev/images/hills.jpg) |
| 🏖️ Sandy beach | 🌅 The sea |
| ![Beach](https://drop-world.pages.dev/images/beach.jpg) | ![Sea](https://drop-world.pages.dev/images/sea.jpg) |

<div align="center">

![Ending](https://drop-world.pages.dev/images/ending.jpg)

*…and the droplet becomes the ocean.*

</div>

## 🎮 Controls

| Action | Touch | Keyboard |
|---|---|---|
| Move | Left joystick | `WASD` |
| Camera | Drag right side | Arrow keys |
| Jump | Jump button | `Space` |
| Pause | Pause button | `P` |

Gentle joystick pressure = a slow creep; full pressure = flow.

## ✨ Features

- 💧 **A fluid droplet** — jelly spring physics, squash & stretch, momentum
  glide, wet trail, satellite droplets, splash crowns, ripple rings, and a
  body that shrinks as it dries and swells in water.
- 🎨 **Procedural realism** — layered clouds, sunset over the sea, textured
  terrain, transparent river over a pebble bed, waves with foam and a sun
  glitter path, heat mirage in the desert. **Zero model/texture/audio files**:
  everything is generated at load.
- 🎵 **Procedural audio** — WebAudio music and effects, synthesized live.
- 🧭 **Forgiving adventure** — 36 dew drops, 5 puddle checkpoints, compass,
  minimap, story cards per zone, celebration ending with your stats.
- 🏁 **Race to the Sea** — 3-2-1-GO countdown, race clock, split times
  against par (5:00), gold/silver/bronze medals, best time + ghost of your
  best run saved locally. Reaching the water is earned.
- 🚧 **Obstacles & hazards** — rolling boulders, swinging logs, windmill
  and sail gates, sun-ray heat zones, hot sand, thorn bushes, falling
  rocks with warning shadows, river whirlpools.
- 🌦️ **Wind & weather** — gusts that push you sideways, rain showers that
  restore moisture, desert dust devils.
- 🛝 **Terrain challenges** — slope chutes, narrow log bridges, jump pads,
  mud that slows you, slick rocks that glide.
- ✨ **Combos & power-ups** — dew combo multiplier and score, 6 golden dew,
  zone stars; shade shield, speed splash, dew magnet, moisture flask and
  slow-motion pickups.
- 🐝 **Critters** — a sun sprite that hunts you in the desert, thirsty
  beetles in the forest, swooping birds over hills and beach.
- 🦋 **Living detail** — butterflies, circling birds, leaping fish,
  fireflies, swaying flowers, shells and reeds everywhere.
- 📱 **Web only, phone-first** — adaptive GPU render scale, `?perf=1`
  shows FPS, internal resolution and Blood frame cost.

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
│  fixed 60 Hz timestep       │                              │  props · particles   │
└─────────────────────────────┘                              └──────────────────────┘
```

- `main.blood` — the whole game brain in Blood (~14,700 lines), compiled to
  WebAssembly. It shades **zero pixels**.
- `web/gl/` — WebGL2 renderer modules: `terrain.js` (sky & procedural
  ground), `water.js` (river, sea, transparent droplet), `props.js`
  (instanced pines, cacti, rocks, palms, particles), `hud.js` (glass HUD),
  `common.js` (math, world, atmosphere), plus the race-expansion modules:
  `race.js`, `obstacles.js`, `hazards.js`, `weather.js`, `challenge.js`,
  `combos.js`, `powerups.js`, `critters.js`, `life.js`, `feedback.js`.
- `web/index.html` — thin browser host: canvas, touch/keyboard, audio, UX.
- If WebGL2 is unavailable, the old software renderer is the fallback
  (`?soft=1` forces it).

## 🤖 Built by 20 agents in parallel

The game was built by **20 AI agents working in parallel**, each owning one
piece — terrain, river & sea, droplet, camera, dew, hazards, evaporation,
checkpoints, HUD, compass/minimap, story, particles, sky, props, audio,
web UX, Android (since deprecated), performance, QA and balance — merged
fast by a coordinator who judged every merge by screenshot. Later passes
added realistic graphics (12 agents), ten self-directed realism stages, a
fluid droplet, and the WebGL2 rewrite. A later pass by **10 more agents**
added the race mode, obstacles, hazards, weather, terrain challenges,
combos, power-ups, critters, living detail and race feedback/audio.


## 🛠️ Build & run

Requires [Blood](https://github.com/anomalyco/blood) (`~/.blood/bin/blood`).

```sh
# tests (145/145, incl. an automated full playthrough to the sea)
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
  gl/               WebGL2 renderer modules
  build-web.sh      Blood -> wasm, assemble web/dist
  deploy.py         deploy to Cloudflare Pages
docs/images/        README screenshots (also hosted on the live site)
tools/              preview renderer
host/ · android/    deprecated Android host (archive only, web is the game)
```

## 📜 License & credits

Made with [Blood](https://github.com/anomalyco/blood) by Anomaly, WebGL2 and
WebAudio — and a droplet that refused to evaporate. 💧


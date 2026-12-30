<div align="center">

# 💧 Drop World: Journey to the Sea 🌊

### سفر قطره تا دریا

**A little droplet wakes on a dry plain. The sun is evaporating it.
Follow the river, gather the dew, and find your way home to the ocean.**

قطره‌ای کوچک در دشت خشک بیدار می‌شود؛ خورشید دارد تبخیرش می‌کند.
رودخانه را دنبال کن، شبنم جمع کن و راهت را تا دریا پیدا کن.

### ▶️ [Play now — همین حالا بازی کن](https://drop-world.pages.dev)

![Drop World](https://drop-world.pages.dev/images/hero.jpg)

![Blood](https://img.shields.io/badge/Blood-brain-8b0000)
![WebGL2](https://img.shields.io/badge/WebGL2-GPU%20painter-2a7fff)
![WebAssembly](https://img.shields.io/badge/WebAssembly-wasm-654ff0)
![Procedural](https://img.shields.io/badge/assets-100%25%20procedural-2ea44f)
![Tests](https://img.shields.io/badge/Blood%20tests-79%2F79-2ea44f)

</div>

---

## 🌍 The journey — سفر

One run takes **3–6 minutes** through six zones. Your moisture is always
draining under the sun — faster in the desert — so rest in shade, follow
the riverbed, drink the dew and sleep in puddle checkpoints. Dry out and
you wake at the last puddle, dew kept. A compass and a guide arrow always
point toward the sea.

یک دور کامل **۳ تا ۶ دقیقه** طول می‌کشد و از شش منطقه می‌گذرد. رطوبتت زیر
آفتاب همیشه در حال کم شدن است — در بیابان سریع‌تر — پس در سایه استراحت کن،
بستر رودخانه را دنبال کن، شبنم بنوش و در گودال‌های چک‌پوینت بخواب. اگر
خشک شوی، در آخرین گودال بیدار می‌شوی و شبنم‌هایت می‌مانند. قطب‌نما و فلش
راهنما همیشه مسیر دریا را نشان می‌دهند.

| 🌿 Green plain — دشت سبز | 🏜️ Cactus desert — بیابان کاکتوس‌ها |
|:---:|:---:|
| ![Plain](https://drop-world.pages.dev/images/plain.jpg) | ![Desert](https://drop-world.pages.dev/images/desert.jpg) |
| 🌲 Pine forest — جنگل کاج | ⛰️ Rocky hills — تپه‌های سنگی |
| ![Forest](https://drop-world.pages.dev/images/forest.jpg) | ![Hills](https://drop-world.pages.dev/images/hills.jpg) |
| 🏖️ Sandy beach — ساحل شنی | 🌅 The sea — دریا |
| ![Beach](https://drop-world.pages.dev/images/beach.jpg) | ![Sea](https://drop-world.pages.dev/images/sea.jpg) |

<div align="center">

![Ending](https://drop-world.pages.dev/images/ending.jpg)

*…and the droplet becomes the ocean. — و قطره، اقیانوس می‌شود.*

</div>

## 🎮 Controls — کنترل‌ها

| Action | Touch | Keyboard |
|---|---|---|
| Move — حرکت | Left joystick — جوی‌استیک پایین چپ | `WASD` |
| Camera — دوربین | Drag right side — کشیدن سمت راست | Arrow keys — جهت‌نماها |
| Jump — پرش | Jump button — دکمه پرش | `Space` |
| Pause — توقف | Pause button — دکمه توقف | `P` |

Gentle joystick pressure = a slow creep; full pressure = flow.
فشار کم جوی‌استیک یعنی خزیدن آرام، فشار کامل یعنی جریان.

## ✨ Features — ویژگی‌ها

- 💧 **A fluid droplet** — jelly spring physics, squash & stretch, momentum
  glide, wet trail, satellite droplets, splash crowns, ripple rings, and a
  body that shrinks as it dries and swells in water.
  قطره‌ای سیال با فیزیک ژله‌ای، رد خیس، پاشش و موج.
- 🎨 **Procedural realism** — layered clouds, sunset over the sea, textured
  terrain, transparent river over a pebble bed, waves with foam and a sun
  glitter path, heat mirage in the desert. **Zero model/texture/audio files**:
  everything is generated at load.
  واقع‌گرایی رویه‌ای، بدون حتی یک فایل مدل، بافت یا صدا.
- 🎵 **Procedural audio** — WebAudio music and effects, synthesized live.
- 🧭 **Forgiving adventure** — 36 dew drops, 5 puddle checkpoints, compass,
  minimap, story cards per zone, celebration ending with your stats.
- 📱 **Web only, phone-first** — adaptive GPU render scale, `?perf=1`
  shows FPS, internal resolution and Blood frame cost.

## 🧠 Architecture: Blood brain, GPU painter

The first version shaded ~1M pixels per frame on the CPU inside
WebAssembly — beautiful, and laggy on a real phone (50–95 ms/frame).
Researching how the best [Blood](https://github.com/anomalyco/blood) games
are built (Apogee, Patch Six, …) showed the pattern: **Blood simulates,
the GPU paints.**

نسخه اول حدود یک میلیون پیکسل را در هر فریم با CPU داخل WebAssembly سایه
می‌زد — زیبا، ولی روی گوشی واقعی لگی. تحقیق درباره بازی‌های خوب Blood
الگو را نشان داد: **Blood مغز است، GPU نقاش.**

```text
┌─────────────────────────────┐   40-number scene buffer    ┌──────────────────────┐
│  Blood (wasm)               │ ───────────────────────────▶ │  Browser (WebGL2)    │
│  logic · fluid physics      │   drop_game_scene()          │  sky · terrain       │
│  camera · moisture · dew    │   ~0.01–0.1 ms / frame       │  water · droplet     │
│  fixed 60 Hz timestep       │                              │  props · particles   │
└─────────────────────────────┘                              └──────────────────────┘
```

- `main.blood` — the whole game brain in Blood (~10,500 lines), compiled to
  WebAssembly. It shades **zero pixels**.
- `web/gl/` — WebGL2 renderer modules: `terrain.js` (sky & procedural
  ground), `water.js` (river, sea, transparent droplet), `props.js`
  (instanced pines, cacti, rocks, palms, particles), `hud.js` (glass HUD),
  `common.js` (math, world, atmosphere).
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
fluid droplet, and the WebGL2 rewrite.

این بازی را **۲۰ ایجنت هوش مصنوعی به‌صورت موازی** ساختند؛ هرکدام یک بخش —
زمین، رودخانه و دریا، قطره، دوربین، شبنم، موانع، تبخیر، چک‌پوینت، HUD،
قطب‌نما، داستان، ذرات، آسمان، پروپس، صدا، UX وب، اندروید، پرفورمنس، QA
و بالانس — و هماهنگ‌کننده تن‌تن مرج کرد و هر مرج را با اسکرین‌شات قضاوت کرد.

## 🛠️ Build & run — ساخت و اجرا

Requires [Blood](https://github.com/anomalyco/blood) (`~/.blood/bin/blood`).

```sh
# tests (79/79, incl. an automated full playthrough to the sea)
~/.blood/bin/blood test && ~/.blood/bin/blood check && ~/.blood/bin/blood lint

# build the web version (Blood -> WebAssembly + web/dist)
./web/build-web.sh

# deploy to Cloudflare Pages (project: drop-world)
python3 web/deploy.py
```

Then open <https://drop-world.pages.dev> — add `?perf=1` for the FPS overlay.

## 📁 Project structure — ساختار پروژه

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

ساخته‌شده با Blood و WebGL2 — و قطره‌ای که حاضر نشد تبخیر شود.

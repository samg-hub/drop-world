#!/bin/sh
# Build Drop World for the web: compile the same main.blood to WebAssembly
# and assemble web/dist (index.html + drop_world.wasm) for Cloudflare Pages.
# Web is the only supported target; Android/APK is deprecated (see README).
set -eu
cd "$(dirname "$0")"
BLOOD="${BLOOD:-$HOME/.blood/bin/blood}"
# The web package mirrors the game source without the Android host glue
# (native_host.c / -lm / -ldl cannot link for wasm); keep it in sync.
cp ../main.blood blood/main.blood
# --opt 3 explicit (measured 2026-12-30: byte-identical to the current
# default build, but pinned so a toolchain default change cannot
# silently de-optimise the game).
(cd blood && "$BLOOD" build drop_world --target wasm32-unknown-unknown --emit cdylib --opt 3 -o ../drop_world.wasm)
# Optional Binaryen pass: WASM_OPT=/path/to/wasm-opt ./build-web.sh
# Measured 2026-12-30 (binaryen 134, -O3 --enable-simd ...): no frame
# time gain and +11 KB, so it is NOT applied by default.
if [ -n "${WASM_OPT:-}" ]; then
  "$WASM_OPT" -O3 --enable-simd --enable-bulk-memory --enable-sign-ext \
    --enable-mutable-globals --enable-nontrapping-float-to-int \
    --enable-multivalue drop_world.wasm -o drop_world.opt.wasm
  mv drop_world.opt.wasm drop_world.wasm
  echo "wasm-opt applied via $WASM_OPT"
fi
mkdir -p dist
cp index.html drop_world.wasm dist/
# PWA + SEO shell: manifest, service worker, icons, robots, sitemap
cp manifest.webmanifest sw.js robots.txt sitemap.xml dist/
rm -rf dist/icons && cp -r icons dist/icons
rm -rf dist/gl && cp -r gl dist/gl
# README screenshots are hosted on the live site (GitHub snapshot push is UTF-8 only)
mkdir -p dist/images && cp ../docs/images/*.jpg dist/images/ 2>/dev/null || true
echo "web build ok: dist/index.html + dist/gl + dist/drop_world.wasm ($(wc -c < dist/drop_world.wasm) bytes)"

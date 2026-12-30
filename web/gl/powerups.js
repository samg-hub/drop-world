// Drop World — power-up pickups + active-effect rings (race worker 07).
//
// export createPowerups(gl, C) -> { draw(ctx), counts(), dispose() }
//   ctx = { scene, view, proj, camPos, time, quality }
//     scene : Float32Array(128) scene v2. Read here: 0 x, 1 y, 11 jump_z,
//             19 state, 21 time_s, and MY indices 66 shield_t, 67 speed_t,
//             68 magnet_t, 69 slowmo_t, 70 flask_charges. A 40-float legacy
//             scene is tolerated (timers read as 0, pickups still drawn).
//     view/proj : column-major mat4; camPos [X, Y-up, Z] (X=game x, Z=game y)
//     quality : 0|1|2 (or 'low'|'medium'|'high')
//   C = web/gl/common.js (riverX, terrainHeight, compileProgram,
//   atmosphereAt). Every helper has a contract-faithful local fallback.
//
// Placement (IDENTICAL to Blood power_pos in work/race/07-powerups.md):
// 25 pickups = 5 per playable zone (zones 0..4), every zone holding all
// five types, rotated by zone so the order varies: idx = zone*5 + slot,
// type = (slot - zone + 5) % 5. y interpolates the zone's [top, bottom] span
// at (slot + 0.5) / 5; x = riverX(y) + sign * (6.5 + ((idx*7) % 3) * 1.5),
// sign alternating by idx parity — a bank-side detour reward, never
// blocking the river corridor. Types: 0 shade shield, 1 speed splash,
// 2 dew magnet, 3 moisture flask, 4 slow-motion.
//
// Taken state: scene v2 allocates no power-up mask index to this worker
// (66-70 are timers/charges only), so taken pickups are tracked locally by
// replaying the Blood pickup rule on the droplet's scene path: segment
// (prev -> current droplet pos) within PICKUP_R = 1.8 m of a pickup centre
// while state == 1 marks it taken (no respawn). The local mask resets when
// time_s runs backwards or state returns to 0 (intro / new run). If the
// coordinator later supplies an authoritative mask as ctx.powerMask
// (number, bit per idx) it overrides the local tracking.
//
// Rendering: ONE instanced-quad program, <= 3 draw calls (pickup orbs,
// pickup ground rings, droplet effect rings). Orb icons are procedural
// fragment-shader glyphs (shield / splash chevrons / magnet / flask /
// clock) on a camera-facing billboard with bob, pulse and glow halo.
// Active effects draw nested progress rings around the droplet (arc =
// remaining fraction), a flask flash ring on charge gain, and a faint
// dashed 6.5 m ring while the dew magnet is active (its attraction radius).
// No per-frame allocations in draw(); instance data is preallocated and
// only re-uploaded when taken state or the ring set changes.

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

export const POWERUP_COUNT = 25;
export const PICKUP_R = 1.8;          // metres, matches Blood
export const MAGNET_R = 6.5;          // dew attraction radius while active
export const POWERUP_TYPES = [
  { name: 'shade shield',   duration: 12, color: [0.18, 0.84, 0.56] },
  { name: 'speed splash',   duration: 6,  color: [1.00, 0.69, 0.18] },
  { name: 'dew magnet',     duration: 10, color: [1.00, 0.36, 0.45] },
  { name: 'moisture flask', duration: 0,  color: [0.22, 0.71, 1.00] }, // instant
  { name: 'slow-motion',    duration: 5,  color: [0.60, 0.48, 1.00] },
];
// Zone [top, bottom] game-y spans for pickup placement (zones 0..4).
const ZONE_SPAN = [[-8, -52], [-68, -132], [-148, -212], [-228, -292], [-306, -340]];

const fallbackRiverX = (y) => 18 * Math.sin(y * 0.018) + 10 * Math.sin(y * 0.007 + 1.7);

// Pure placement, identical to Blood power_pos(idx). Returns {type, x, y}.
export function powerupPos(idx, riverX = fallbackRiverX) {
  const i = clamp(idx | 0, 0, POWERUP_COUNT - 1);
  const zone = Math.floor(i / 5), slot = i % 5;
  const type = (slot - zone + 5) % 5;
  const [top, bottom] = ZONE_SPAN[zone];
  const y = top + (bottom - top) * ((slot + 0.5) / 5);
  const sign = i % 2 === 0 ? 1 : -1;
  const offset = sign * (6.5 + ((i * 7) % 3) * 1.5);
  return { type, x: riverX(y) + offset, y };
}

function makeAdapters(C) {
  C = C || {};
  const wrap = (fn, fallback) => (...args) => {
    if (typeof fn === 'function') {
      try { const v = fn(...args); if (finite(v)) return v; } catch (e) { /* fall back */ }
    }
    return fallback(...args);
  };
  const riverX = wrap(C.riverX || C.river_x, fallbackRiverX);
  const terrainHeight = wrap(C.terrainHeight || C.heightAt, () => 0);
  const atmoScratch = { fog: [0.74, 0.84, 0.90], zenith: [0, 0, 0], horizon: [0, 0, 0], sun: [0, 0, 0], density: 0.005 };
  function atmosphere(gameY, time) {
    try {
      if (typeof C.atmosphereAt === 'function') {
        const a = C.atmosphereAt(gameY, atmoScratch, time) || atmoScratch;
        if (a.fog && finite(a.fog[0]) && finite(a.density) && a.density > 0) return a;
      }
    } catch (e) { /* fall through */ }
    return atmoScratch;
  }
  function compile(gl, vs, fs) {
    if (typeof C.compileProgram === 'function') {
      try {
        const p = C.compileProgram(gl, vs, fs);
        if (p && gl.getProgramParameter(p, gl.LINK_STATUS)) return p;
      } catch (e) { /* own compiler below */ }
    }
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.warn('[powerups] shader:', gl.getShaderInfoLog(s));
      }
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.warn('[powerups] link:', gl.getProgramInfoLog(p));
    }
    return p;
  }
  return { riverX, terrainHeight, atmosphere, compile };
}

const VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;      // quad corner in [-1,1]^2
layout(location=1) in vec4 aData;        // x, groundH, z(=game y), type
layout(location=2) in vec2 aMisc;        // kind, value (taken 0/1 | ring fraction)
uniform mat4 uView, uProj;
uniform vec3 uCamPos;
uniform float uTime;
uniform float uGlow;                     // quality gate for halo/sparkle
out vec2 vUv;        // quad-local [-1,1]^2
out vec3 vWorld;
out float vType, vKind, vValue, vPhase;
void main() {
  vUv = aCorner;
  vType = aData.w; vKind = aMisc.x; vValue = aMisc.y;
  vPhase = aData.x * 0.37 + aData.z * 0.61;
  vec3 center = vec3(aData.x, aData.y, aData.z);
  vec3 world;
  float cull = 1.0;
  if (aMisc.x < 0.5) {
    // Pickup orb: camera-facing billboard, bobbing above the bank.
    float bob = sin(uTime * 2.0 + vPhase * 6.2831) * 0.14;
    center.y += 1.08 + bob;
    float pulse = 1.0 + 0.05 * sin(uTime * 2.6 + vPhase * 12.566);
    vec3 right = vec3(uView[0][0], uView[1][0], uView[2][0]);
    vec3 up    = vec3(uView[0][1], uView[1][1], uView[2][1]);
    world = center + (right * aCorner.x + up * aCorner.y) * (0.78 * pulse);
    if (aMisc.y > 0.5) cull = 0.0;                       // taken
  } else if (aMisc.x < 1.5) {
    // Pickup ground ring: flat pulsing ring under the orb.
    center.y += 0.10;
    float r = 0.95 + 0.10 * sin(uTime * 2.0 + vPhase * 6.2831);
    world = center + vec3(aCorner.x, 0.0, aCorner.y) * r;
    if (aMisc.y > 0.5) cull = 0.0;
  } else {
    // Droplet effect ring: flat quad. Packed channels (see uploadRings):
    // aData.w = ring radius in metres, aMisc.y = type + remaining fraction.
    vType = floor(aMisc.y);
    vValue = fract(aMisc.y);
    world = center + vec3(aCorner.x, 0.0, aCorner.y) * aData.w;
  }
  float dist = length(world - uCamPos);
  if (dist > 95.0) cull = 0.0;
  world = mix(center, world, cull);
  vWorld = world;
  gl_Position = uProj * uView * vec4(world, 1.0);
  if (cull < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // clip away
}`;

const FS = `#version 300 es
precision highp float;
in vec2 vUv;
in vec3 vWorld;
in float vType, vKind, vValue, vPhase;
uniform vec3 uCamPos, uFogColor;
uniform float uFogDensity, uTime, uGlow;
out vec4 fragColor;

vec3 typeColor(float t) {
  if (t < 0.5) return vec3(0.18, 0.84, 0.56);  // shield: leaf green
  if (t < 1.5) return vec3(1.00, 0.69, 0.18);  // speed: amber
  if (t < 2.5) return vec3(1.00, 0.36, 0.45);  // magnet: rose
  if (t < 3.5) return vec3(0.22, 0.71, 1.00);  // flask: blue
  return vec3(0.60, 0.48, 1.00);               // slow-motion: violet
}
float band(float d, float w) { return 1.0 - smoothstep(w, w + 0.035, abs(d)); }

// White glyph mask in orb-local coords p (orb radius ~0.62).
float glyph(float t, vec2 p) {
  if (t < 0.5) {
    // Shield: rounded-top shield outline with a leaf vein.
    float w = 0.30 * (1.0 - 0.55 * smoothstep(0.05, -0.42, p.y));
    float body = (1.0 - smoothstep(w, w + 0.03, abs(p.x)))
               * smoothstep(-0.46, -0.40, p.y) * (1.0 - smoothstep(0.34, 0.40, p.y));
    float inner = (1.0 - smoothstep(w - 0.11, w - 0.08, abs(p.x)))
                * smoothstep(-0.35, -0.30, p.y) * (1.0 - smoothstep(0.24, 0.29, p.y));
    float vein = band(p.x + 0.25 * p.y, 0.035) * smoothstep(-0.32, -0.26, p.y)
               * (1.0 - smoothstep(0.20, 0.26, p.y));
    return clamp(body - inner + vein, 0.0, 1.0);
  }
  if (t < 1.5) {
    // Speed splash: two rightward chevrons.
    float c1 = band(abs(p.y) - (0.34 - (p.x + 0.30)), 0.075)
             * smoothstep(-0.34, -0.28, p.x) * (1.0 - smoothstep(0.02, 0.08, p.x));
    float c2 = band(abs(p.y) - (0.34 - (p.x - 0.02)), 0.075)
             * smoothstep(-0.02, 0.04, p.x) * (1.0 - smoothstep(0.34, 0.40, p.x));
    return clamp(c1 + c2, 0.0, 1.0);
  }
  if (t < 2.5) {
    // Magnet: horseshoe — top arc band plus two legs with pale tips.
    float r = length(p - vec2(0.0, 0.02));
    float arc = band(r - 0.30, 0.105) * smoothstep(-0.10, -0.02, p.y);
    float legL = band(p.x + 0.30, 0.105) * smoothstep(-0.42, -0.36, p.y)
               * (1.0 - smoothstep(-0.02, 0.04, p.y));
    float legR = band(p.x - 0.30, 0.105) * smoothstep(-0.42, -0.36, p.y)
               * (1.0 - smoothstep(-0.02, 0.04, p.y));
    return clamp(arc + legL + legR, 0.0, 1.0);
  }
  if (t < 3.5) {
    // Flask: neck, shoulders, round body; liquid line inside.
    float neck = band(p.x, 0.085) * smoothstep(0.18, 0.24, p.y)
               * (1.0 - smoothstep(0.40, 0.45, p.y));
    float body = 1.0 - smoothstep(0.30, 0.34, length(p - vec2(0.0, -0.12)));
    float hole = 1.0 - smoothstep(0.20, 0.24, length(p - vec2(0.0, -0.12)));
    float liquid = hole * (1.0 - smoothstep(-0.16, -0.10, p.y));
    return clamp(neck + body - hole + liquid * 0.9, 0.0, 1.0);
  }
  // Slow-motion: clock ring with two hands.
  float r = length(p);
  float ring = band(r - 0.34, 0.055);
  float handH = band(p.x, 0.045) * smoothstep(-0.03, 0.03, p.y)
              * (1.0 - smoothstep(0.22, 0.28, p.y));
  float handM = band(p.y + 0.55 * p.x, 0.045) * smoothstep(-0.03, 0.03, p.x)
              * (1.0 - smoothstep(0.20, 0.26, p.x));
  float hub = 1.0 - smoothstep(0.055, 0.085, r);
  return clamp(ring + handH + handM + hub, 0.0, 1.0);
}

void main() {
  vec3 col = typeColor(vType);
  vec4 outCol;
  if (vKind < 0.5) {
    // Orb + glow halo + glyph.
    float r = length(vUv);
    float halo = pow(max(0.0, 1.0 - r), 2.4) * (0.30 + 0.10 * sin(uTime * 2.6 + vPhase * 12.566)) * uGlow;
    float orb = 1.0 - smoothstep(0.60, 0.645, r);
    float rim = band(r - 0.60, 0.035);
    vec3 orbCol = mix(col * 0.72, col * 1.18, clamp(0.55 - vUv.y * 0.7, 0.0, 1.0));
    orbCol = mix(orbCol, vec3(1.0), rim * 0.55);
    float gl = glyph(vType, vUv);
    orbCol = mix(orbCol, vec3(1.0), gl * 0.92);
    float spec = pow(max(0.0, 1.0 - length(vUv - vec2(-0.22, 0.26)) * 2.6), 2.0);
    orbCol += spec * 0.35 * orb;
    float alpha = clamp(halo + orb, 0.0, 1.0);
    if (alpha < 0.004) discard;
    outCol = vec4(mix(col, orbCol, orb), alpha * 0.96);
  } else if (vKind < 1.5) {
    // Ground ring under a pickup.
    float r = length(vUv);
    float ring = band(r - 0.82, 0.07);
    float fill = (1.0 - smoothstep(0.0, 0.85, r)) * 0.10;
    float alpha = ring * 0.55 + fill;
    if (alpha < 0.004) discard;
    outCol = vec4(col, alpha);
  } else if (vKind < 2.5) {
    // Droplet effect ring: arc shows remaining fraction (vValue 0..1),
    // drawn from north clockwise; faint full ring underneath.
    float r = length(vUv);
    float ang = atan(vUv.x, -vUv.y) / 6.2831853 + 0.5; // 0 at north, cw
    float arc = step(ang, clamp(vValue, 0.0, 1.0));
    float ring = band(r - 0.88, 0.055);
    float alpha = ring * (0.16 + 0.72 * arc);
    if (alpha < 0.004) discard;
    outCol = vec4(mix(col, vec3(1.0), 0.18 * arc), alpha);
  } else {
    // Magnet attraction ring: wide, faint, dashed, slowly rotating.
    float r = length(vUv);
    float ang = atan(vUv.y, vUv.x) + uTime * 0.35;
    float dash = smoothstep(0.15, 0.35, 0.5 + 0.5 * sin(ang * 14.0));
    float ring = band(r - 0.94, 0.018);
    float alpha = ring * dash * 0.34;
    if (alpha < 0.004) discard;
    outCol = vec4(col, alpha);
  }
  float dist = length(vWorld - uCamPos);
  float fogF = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  outCol.rgb = mix(outCol.rgb, uFogColor, clamp(fogF, 0.0, 0.85));
  fragColor = outCol;
}`;

export function createPowerups(gl, C) {
  const A = makeAdapters(C);
  const prog = A.compile(gl, VS, FS);
  const u = {};
  for (const n of ['uView', 'uProj', 'uCamPos', 'uTime', 'uGlow', 'uFogColor', 'uFogDensity']) {
    u[n] = gl.getUniformLocation(prog, n);
  }

  // Static pickup table (positions never change; ground height sampled once).
  const pickups = [];
  for (let i = 0; i < POWERUP_COUNT; i++) {
    const p = powerupPos(i, A.riverX);
    pickups.push({ type: p.type, x: p.x, y: p.y, h: A.terrainHeight(p.x, p.y) });
  }

  // Instanced quad geometry shared by all three draws.
  const quadBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);

  function makeLayer(capacity) {
    const vao = gl.createVertexArray();
    const dataBuf = gl.createBuffer();
    const miscBuf = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, dataBuf);
    gl.bufferData(gl.ARRAY_BUFFER, capacity * 4 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, miscBuf);
    gl.bufferData(gl.ARRAY_BUFFER, capacity * 2 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);
    return { vao, dataBuf, miscBuf, capacity };
  }
  const orbLayer = makeLayer(POWERUP_COUNT);
  const ringLayer = makeLayer(8); // <=4 effect rings + flask flash + magnet ring

  const orbData = new Float32Array(POWERUP_COUNT * 4);
  const orbMisc = new Float32Array(POWERUP_COUNT * 2);
  const groundMisc = new Float32Array(POWERUP_COUNT * 2);
  for (let i = 0; i < POWERUP_COUNT; i++) {
    const p = pickups[i];
    orbData.set([p.x, p.h, p.y, p.type], i * 4);
    orbMisc.set([0, 0], i * 2);
    groundMisc.set([1, 0], i * 2);
  }
  // Ground rings reuse orbData with kind=1 misc; separate VAO for misc swap.
  const groundLayer = makeLayer(POWERUP_COUNT);
  gl.bindBuffer(gl.ARRAY_BUFFER, orbLayer.dataBuf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, orbData);
  gl.bindBuffer(gl.ARRAY_BUFFER, groundLayer.dataBuf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, orbData);

  const ringData = new Float32Array(8 * 4);
  const ringMisc = new Float32Array(8 * 2);

  // Local taken tracking (see header). takenMask bit i = pickup i gone.
  let takenMask = 0;
  let takenDirty = true;
  let prevX = null, prevY = null, prevTime = null;
  let prevFlask = 0, flaskFlashUntil = -1;
  let lastDrawCalls = 0;

  function segDist2(ax, ay, bx, by, px, py) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = clamp(t, 0, 1);
    const ex = ax + dx * t - px, ey = ay + dy * t - py;
    return ex * ex + ey * ey;
  }

  function updateTaken(scene, ctx) {
    const x = scene[0], y = scene[1], state = scene[19] | 0, time = scene[21];
    if (ctx && finite(ctx.powerMask)) {
      const m = ctx.powerMask >>> 0;
      if (m !== takenMask) { takenMask = m; takenDirty = true; }
      prevX = x; prevY = y; prevTime = time;
      return;
    }
    // New run / intro: pickups all come back (Blood reset_game clears mask).
    if (state === 0 || (prevTime !== null && time < prevTime - 0.5)) {
      if (takenMask !== 0) { takenMask = 0; takenDirty = true; }
      prevFlask = 0; flaskFlashUntil = -1;
    }
    if (state === 1 && prevX !== null) {
      // Only pickups near the droplet can be newly taken; 25 checks is cheap.
      for (let i = 0; i < POWERUP_COUNT; i++) {
        if (takenMask & (1 << i)) continue;
        const p = pickups[i];
        if (Math.abs(p.y - y) > 3 || Math.abs(p.x - x) > 3) continue;
        if (segDist2(prevX, prevY, x, y, p.x, p.y) <= PICKUP_R * PICKUP_R) {
          takenMask |= (1 << i);
          takenDirty = true;
        }
      }
    }
    prevX = x; prevY = y; prevTime = time;
  }

  function draw(ctx) {
    const scene = ctx.scene, view = ctx.view, proj = ctx.proj;
    const camPos = ctx.camPos || [scene[0], 6, scene[1] + 9];
    const time = finite(ctx.time) ? ctx.time : (finite(scene[21]) ? scene[21] : 0);
    const q = typeof ctx.quality === 'string'
      ? (ctx.quality === 'low' ? 0 : ctx.quality === 'high' ? 2 : 1)
      : clamp(ctx.quality | 0, 0, 2);
    updateTaken(scene, ctx);

    const at = (i) => (scene.length > i && finite(scene[i]) ? scene[i] : 0);
    const shieldT = at(66), speedT = at(67), magnetT = at(68), slowmoT = at(69);
    const flask = at(70);
    if (flask > prevFlask) flaskFlashUntil = time + 0.8;
    prevFlask = flask;

    const px = scene[0], py = scene[1];
    const groundH = A.terrainHeight(px, py);
    const lift = Math.max(0, at(11)); // jump_z: rings ride under the droplet

    // Build droplet ring instances (nested radii, staggered heights).
    let rings = 0;
    const addRing = (type, fraction, radius, height, kind) => {
      if (rings >= 8) return;
      ringData.set([px, groundH + height + lift * 0.55, py, type], rings * 4);
      ringMisc.set([kind, fraction], rings * 2);
      ringRadii[rings] = radius;
      rings++;
    };
    const timers = [shieldT, speedT, magnetT, 0, slowmoT];
    let nest = 0;
    for (let t = 0; t < 5; t++) {
      if (t === 3 || timers[t] <= 0) continue;
      addRing(t, timers[t] / POWERUP_TYPES[t].duration,
        0.95 + nest * 0.17, 0.12 + nest * 0.05, 2);
      nest++;
    }
    if (time < flaskFlashUntil) {
      const f = clamp((flaskFlashUntil - time) / 0.8, 0, 1);
      addRing(3, f, 0.95 + nest * 0.17 + (1 - f) * 0.9, 0.14, 2);
    }
    if (magnetT > 0) addRing(2, 1, MAGNET_R, 0.09, 3);

    const atmo = A.atmosphere(py, time);
    gl.useProgram(prog);
    gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniformMatrix4fv(u.uProj, false, proj);
    gl.uniform3f(u.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform1f(u.uTime, time);
    gl.uniform1f(u.uGlow, q === 0 ? 0.45 : 1.0);
    gl.uniform3f(u.uFogColor, atmo.fog[0], atmo.fog[1], atmo.fog[2]);
    gl.uniform1f(u.uFogDensity, atmo.density);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.CULL_FACE);
    let calls = 0;

    if (takenDirty) {
      for (let i = 0; i < POWERUP_COUNT; i++) {
        const taken = (takenMask & (1 << i)) ? 1 : 0;
        orbMisc[i * 2 + 1] = taken;
        groundMisc[i * 2 + 1] = taken;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, orbLayer.miscBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, orbMisc);
      gl.bindBuffer(gl.ARRAY_BUFFER, groundLayer.miscBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, groundMisc);
      takenDirty = false;
    }
    // Ground rings first (under orbs), then orbs, then droplet rings.
    gl.bindVertexArray(groundLayer.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, POWERUP_COUNT); calls++;
    gl.bindVertexArray(orbLayer.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, POWERUP_COUNT); calls++;
    if (rings > 0) {
      uploadRings(rings);
      gl.bindVertexArray(ringLayer.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, rings); calls++;
    }

    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.useProgram(null);
    lastDrawCalls = calls;
  }

  // Ring packing: pickups use aData=(x,h,z,type), misc=(kind,taken). Rings
  // need a radius too, so uploadRings repacks ring instances as
  // aData=(x,h,z,radius), misc=(kind, type + remainingFraction); the
  // shader ring branch decodes floor/fract. Exact in float32 for type<5.
  const ringRadii = new Float32Array(8);
  const ringDataPacked = new Float32Array(8 * 4);
  const ringMiscPacked = new Float32Array(8 * 2);
  function uploadRings(rings) {
    for (let i = 0; i < rings; i++) {
      ringDataPacked.set([ringData[i * 4], ringData[i * 4 + 1],
        ringData[i * 4 + 2], ringRadii[i]], i * 4);
      const type = ringData[i * 4 + 3];
      const kind = ringMisc[i * 2], frac = clamp(ringMisc[i * 2 + 1], 0, 1);
      ringMiscPacked.set([kind, type + frac], i * 2); // decode: floor=type
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, ringLayer.dataBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, ringDataPacked.subarray(0, rings * 4));
    gl.bindBuffer(gl.ARRAY_BUFFER, ringLayer.miscBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, ringMiscPacked.subarray(0, rings * 2));
  }

  function counts() {
    let taken = 0;
    for (let i = 0; i < POWERUP_COUNT; i++) if (takenMask & (1 << i)) taken++;
    return { pickups: POWERUP_COUNT, taken, remaining: POWERUP_COUNT - taken, drawCalls: lastDrawCalls };
  }
  function dispose() {
    for (const l of [orbLayer, groundLayer, ringLayer]) {
      gl.deleteVertexArray(l.vao);
      gl.deleteBuffer(l.dataBuf);
      gl.deleteBuffer(l.miscBuf);
    }
    gl.deleteBuffer(quadBuf);
    gl.deleteProgram(prog);
  }
  return { draw, counts, dispose };
}

export default createPowerups;

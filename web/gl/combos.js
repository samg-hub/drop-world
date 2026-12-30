// Drop World — collectibles & combos (race worker 6/10).
//
// export createCombos(gl, C) -> { draw(ctx), counts(), dispose() }
//   ctx = { scene, view, proj, camPos, time, quality }
//     scene : Float32Array, scene buffer v2 (work/race/CONTRACT.md).
//             This module reads 0 x, 1 y, 15 dew_count, 16/17 dew_mask,
//             18 zone, 19 state, 21 time_s, and its own indices
//             62 combo, 63 combo_t, 64 score, 65 golden_count.
//             Optional coordinator-allocated 84 golden_mask (bits 0..5);
//             without it, collected golden dew is inferred locally from
//             golden_count transitions + player position (see below).
//     view/proj : column-major mat4 arrays; camPos : [X, Y-up, Z] world
//             (X = game x, Z = game y, Y = up)
//     quality : 'low'|'medium'|'high' or 0|1|2 (fraction 0..1 also accepted)
//   C (web/gl/common.js) is assumed to provide riverX(y),
//   terrainHeight(x,y), atmosphereAt(y,out,time), compileProgram(gl,vs,fs),
//   SUN_DIR. Each is adapted defensively with a contract-faithful fallback,
//   matching web/gl/props.js, so this module also runs standalone.
//
// Rendering (<= 4 draw calls, no per-frame allocations):
//   1. Golden dew cores: 6 instanced teardrop spheres, gold fresnel shell,
//      bobbing hover, distance-culled in the vertex shader.
//   2. Golden ground rings: 6 instanced flat annuli pulsing on the terrain,
//      so the rare drop reads from far away even at low quality.
//   3. Golden halos: 6 instanced additive billboards with a rotating
//      four-point sparkle (skipped at low quality).
//   4. Combo ring: one annulus arc under the droplet while combo >= 2;
//      arc fraction = combo_t / comboWindow(combo), colour cyan -> gold
//      with the multiplier, red pulse under 1.5 s. This is the in-world
//      decay readout; the HUD popup (popup_id 1/2) is hud.js territory.
//
// Golden placement is a fixed table, identical in Blood (golden_pos in
// work/race/06-combos.md): x = riverX(y) + offset, offsets 10.5..13 m off
// the river line, in the lateral hazard/prop band normal dew never enters
// (normal dew offsets are 3..6 m). One per zone, two in the hills.
//
// Pure helpers (comboMultiplier, comboWindow, zoneDewCounts, zoneStars,
// totalStars, ...) are exported for hud.js: zone dew is derived from the
// dew_mask scene indices, so the finish screen needs no extra indices
// beyond 62..65 (plus optional 84 for the golden mask).

// ------------------------------------------------------------------ tables
// [gameY, offsetFromRiverX] per golden drop, k = 0..5. Keep in sync with
// golden_pos() in the Blood patch (work/race/06-combos.md).
export const GOLDEN_DEW = [
  [-44.0, 11.0],   // plain: east bank, opposite dew k3/k4 weave
  [-112.0, -12.0], // desert: west, deep in the cactus band
  [-186.0, 12.5],  // forest: east, among the pines
  [-258.0, -13.0], // hills: west, off the rock corridor
  [-292.0, 11.5],  // hills: east, last hard detour before the beach
  [-330.0, -10.5], // beach: west, final optional detour
];
export const GOLDEN_COUNT = 6;
export const GOLDEN_RADIUS = 1.4;      // pickup radius (normal dew: 1.6)
export const GOLDEN_BASE_SCORE = 50;   // x multiplier (normal dew: 10)
export const DEW_BASE_SCORE = 10;
export const COMBO_MULT_CAP = 8;
export const COMBO_GRACE_S = 2.0;      // rescue window after a halving decay
// Combo milestones that refund moisture: [combo, moisture]. Mirrors
// combo_milestone_moisture() in Blood.
export const COMBO_MILESTONES = [[3, 6], [5, 10], [8, 14], [12, 18], [16, 22], [20, 26]];
// Normal dew per zone (k 0..5 plain, 6..13 desert, 14..21 forest,
// 22..30 hills, 31..35 beach) and golden dew per zone.
export const ZONE_DEW_TOTALS = [6, 8, 8, 9, 5];
export const ZONE_GOLDEN_TOTALS = [1, 1, 1, 2, 1];
// Total-score star thresholds at the finish (1/2/3 stars).
export const TOTAL_STAR_SCORE = [500, 1800, 3500];
// Zone star fractions of (zone dew + 2 * zone golden) points.
export const ZONE_STAR_FRACTIONS = [0.40, 0.65, 0.90];

// Scene indices read here (v2 contract).
export const COMBO_SCENE = {
  X: 0, Y: 1, DEW_COUNT: 15, DEW_MASK_LO: 16, DEW_MASK_HI: 17,
  ZONE: 18, STATE: 19, TIME: 21,
  COMBO: 62, COMBO_T: 63, SCORE: 64, GOLDEN_COUNT: 65,
  GOLDEN_MASK: 84, // optional, coordinator-allocated from the reserved pool
};

// ------------------------------------------------------------ pure helpers
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

export function comboMultiplier(combo) {
  return clamp(Math.floor(combo) || 0, 0, COMBO_MULT_CAP);
}
// Seconds to collect the next drop before the chain decays. Generous early
// (dew spacing is 10.5..17.4 m, i.e. 2.3..3.8 s at full speed), tightening
// to a 3.5 s floor. Mirrors combo_window() in Blood.
export function comboWindow(combo) {
  const c = Math.max(1, Math.floor(combo) || 1);
  return Math.max(3.5, 6.5 - 0.25 * (c - 1));
}
export function milestoneMoisture(combo) {
  for (const [at, amount] of COMBO_MILESTONES) if (combo === at) return amount;
  return 0;
}
export function zoneAtY(y) {
  return y > -60 ? 0 : y > -140 ? 1 : y > -220 ? 2 : y > -300 ? 3 : y > -345 ? 4 : 5;
}
export function dewPos(k, riverX) {
  const y = -12 - 9.5 * k;
  return [riverX(y) + (k % 2 === 0 ? 1 : -1) * (3 + (k % 4)), y];
}
export function goldenPos(k, riverX) {
  const [y, offset] = GOLDEN_DEW[clamp(k | 0, 0, GOLDEN_COUNT - 1)];
  return [riverX(y) + offset, y];
}
// Collected normal dew per zone, derived from scene dew_mask lo/hi
// (bits 0..17 / 18..35, exact in f32). Returns into out[5] if given.
export function zoneDewCounts(scene, out = [0, 0, 0, 0, 0]) {
  out.fill(0);
  if (!scene) return out;
  const lo = scene[COMBO_SCENE.DEW_MASK_LO] || 0;
  const hi = scene[COMBO_SCENE.DEW_MASK_HI] || 0;
  for (let k = 0; k < 36; k++) {
    const mask = k < 18 ? lo : hi;
    const bit = k < 18 ? k : k - 18;
    if (Math.floor(mask / 2 ** bit) % 2 === 1) out[zoneAtY(-12 - 9.5 * k)]++;
  }
  return out;
}
// Collected golden dew per zone from a golden_mask (bits 0..5).
export function zoneGoldenCounts(goldenMask, out = [0, 0, 0, 0, 0]) {
  out.fill(0);
  for (let k = 0; k < GOLDEN_COUNT; k++) {
    if (Math.floor((goldenMask || 0) / 2 ** k) % 2 === 1) {
      out[zoneAtY(GOLDEN_DEW[k][0])]++;
    }
  }
  return out;
}
// 0..3 stars for one zone from its dew + golden points fraction.
// Mirrors combo_zone_stars() in Blood.
export function zoneStarsFor(zone, dewCollected, goldenCollected) {
  const z = clamp(zone | 0, 0, 4);
  const total = ZONE_DEW_TOTALS[z] + 2 * ZONE_GOLDEN_TOTALS[z];
  const points = dewCollected + 2 * goldenCollected;
  let stars = 0;
  for (const f of ZONE_STAR_FRACTIONS) if (points >= f * total) stars++;
  return stars;
}
// All five zone star ratings from a scene snapshot (+ golden mask).
export function zoneStars(scene, goldenMask, out = [0, 0, 0, 0, 0]) {
  const dew = zoneDewCounts(scene, _zoneScratchA);
  const gold = zoneGoldenCounts(goldenMask, _zoneScratchB);
  for (let z = 0; z < 5; z++) out[z] = zoneStarsFor(z, dew[z], gold[z]);
  return out;
}
const _zoneScratchA = [0, 0, 0, 0, 0];
const _zoneScratchB = [0, 0, 0, 0, 0];
// 0..3 finish stars from total score (scene 64). Mirrors
// combo_total_stars() in Blood.
export function totalStars(score) {
  let stars = 0;
  for (const t of TOTAL_STAR_SCORE) if ((score || 0) >= t) stars++;
  return stars;
}

// ---------------------------------------------------------------- adapters
function fallbackRiverX(y) { return 18 * Math.sin(y * 0.018) + 10 * Math.sin(y * 0.007 + 1.7); }
function fallbackHeight(x, y) {
  const d = Math.abs(x - fallbackRiverX(y));
  let h = 0.55 * Math.sin(x * 0.11 + y * 0.05) + 0.4 * Math.sin(y * 0.13 - x * 0.04);
  const zone = zoneAtY(y);
  if (zone === 3) h *= 2.4;
  if (zone === 2) h *= 1.4;
  h *= clamp((d - 4) / 6, 0, 1);
  const side = Math.max(0, Math.abs(x) - 35);
  h += side * side * 0.012;
  if (y < -340) h -= (-340 - y) * 0.16;
  return h;
}

function makeAdapters(C) {
  C = C || {};
  const dead = {};
  const wrap = (name, fn, fallback, validate) => (...args) => {
    if (!dead[name] && typeof fn === 'function') {
      try {
        const v = fn(...args);
        if (validate(v)) return v;
      } catch (e) { dead[name] = true; }
    }
    return fallback(...args);
  };
  const riverX = wrap('riverX', C.riverX || C.river_x, fallbackRiverX, finite);
  const terrainHeight = wrap('terrainHeight',
    C.terrainHeight || C.heightAt || C.terrainH || C.height,
    fallbackHeight, finite);

  let sun = [-0.55, 0.62, -0.45];
  const rawSun = C.SUN_DIR || C.sunDir || C.SUN;
  if (rawSun && finite(rawSun[0]) && finite(rawSun[1]) && finite(rawSun[2])) {
    sun = [rawSun[0], rawSun[1], rawSun[2]];
  }
  const sl = Math.hypot(sun[0], sun[1], sun[2]) || 1;
  sun = [sun[0] / sl, sun[1] / sl, sun[2] / sl];

  const zoneFog = [
    [0.74, 0.85, 0.92], [0.93, 0.82, 0.62], [0.62, 0.80, 0.74],
    [0.70, 0.78, 0.86], [0.82, 0.88, 0.88], [0.66, 0.84, 0.92],
  ];
  const atmoScratch = { fog: [0, 0, 0], zenith: [0, 0, 0], horizon: [0, 0, 0], sun: [0, 0, 0], density: 0 };
  function atmosphere(zone, gameY, time) {
    try {
      if (typeof C.atmosphereAt === 'function') {
        const a = C.atmosphereAt(gameY, atmoScratch, time) || atmoScratch;
        if (a.fog && finite(a.fog[0]) && finite(a.density) && a.density > 0) {
          return { fog: a.fog, density: a.density };
        }
      }
    } catch (e) { /* fall through to palette */ }
    return { fog: zoneFog[clamp(zone | 0, 0, 5)], density: 0.0052 };
  }

  function ownCompile(gl, vsSrc, fsSrc) {
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.warn('[combos] shader:', gl.getShaderInfoLog(s));
      }
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.warn('[combos] link:', gl.getProgramInfoLog(p));
    }
    return p;
  }
  const compileProgram = (gl, vs, fs) => {
    if (typeof C.compileProgram === 'function') {
      try { return C.compileProgram(gl, vs, fs); } catch (e) { /* fallback */ }
    }
    return ownCompile(gl, vs, fs);
  };

  return { riverX, terrainHeight, atmosphere, compileProgram, sun };
}

function qualityTier(q) {
  if (q === undefined || q === null) return 2;
  if (typeof q === 'string') {
    const s = q.toLowerCase();
    return s.startsWith('l') ? 0 : s.startsWith('m') ? 1 : 2;
  }
  if (typeof q === 'number' && Number.isFinite(q)) {
    if (q > 0 && q < 1) return q < 0.4 ? 0 : q < 0.75 ? 1 : 2;
    return clamp(Math.round(q), 0, 2);
  }
  return 2;
}

// ----------------------------------------------------------------- shaders
// Shared instance layout for golden dew:
//   aInst  = (worldX, groundY, worldZ, visible 0/1)
//   aInst2 = (phase, radius, seed, 0)
const CORE_VS = /* glsl */`#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPos;    // unit sphere, normal == position
  layout(location = 1) in vec4 aInst;
  layout(location = 2) in vec4 aInst2;
  uniform mat4 uView;
  uniform mat4 uProj;
  uniform vec3 uCamPos;
  uniform float uTime;
  out vec3 vWorld;
  out vec3 vNormal;
  out vec3 vLocal;
  out float vSeed;
  void main() {
    float phase = aInst2.x;
    float dist = distance(uCamPos.xz, aInst.xz);
    float vis = aInst.w * (1.0 - smoothstep(58.0, 72.0, dist));
    vec3 p = aPos;
    // Teardrop taper, matching the normal dew silhouette in water.js,
    // with a slow breathing squash so the gold reads as liquid, not metal.
    float ty = smoothstep(0.02, 1.0, p.y);
    float taper = 1.0 - 0.52 * pow(ty, 1.55);
    p.xz *= taper;
    p.y *= p.y > 0.0 ? 1.27 : 0.94;
    p.xz *= 1.0 + 0.05 * sin(uTime * 2.6 + phase * 2.39);
    float bob = 0.10 + 0.07 * (0.5 + 0.5 * sin(uTime * 2.2 + phase * 2.39));
    float r = aInst2.y * vis;
    vec3 world = aInst.xyz + vec3(p.x * r, p.y * r + bob * vis + r * 0.72, p.z * r);
    vWorld = world;
    vNormal = normalize(vec3(aPos.x / max(taper, 0.25), aPos.y,
                             aPos.z / max(taper, 0.25)));
    vLocal = aPos;
    vSeed = aInst2.z;
    gl_Position = uProj * uView * vec4(world, 1.0);
  }`;

const CORE_FS = /* glsl */`#version 300 es
  precision highp float;
  uniform vec3 uCamPos;
  uniform vec3 uSunDir;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uTime;
  in vec3 vWorld;
  in vec3 vNormal;
  in vec3 vLocal;
  in float vSeed;
  out vec4 fragColor;
  void main() {
    vec3 n = normalize(vNormal);
    vec3 v = normalize(uCamPos - vWorld);
    float fres = pow(1.0 - max(dot(n, v), 0.0), 2.2);
    float diff = 0.45 + 0.55 * max(dot(n, uSunDir), 0.0);
    // Deep amber base -> bright gold body -> pale rim. The slow inner
    // shimmer keeps it liquid; alpha stays high so it occludes like dew.
    vec3 deep = vec3(0.55, 0.30, 0.04);
    vec3 gold = vec3(1.00, 0.72, 0.18);
    vec3 pale = vec3(1.00, 0.93, 0.62);
    float shimmer = 0.5 + 0.5 * sin(uTime * 3.1 + vSeed * 17.0 + vLocal.y * 4.0);
    vec3 col = mix(deep, gold, clamp(diff * 0.75 + vLocal.y * 0.25 + 0.18, 0.0, 1.0));
    col = mix(col, pale, fres * 0.75);
    col += gold * shimmer * 0.10;
    vec3 h = normalize(uSunDir + v);
    col += pale * pow(max(dot(n, h), 0.0), 90.0) * 1.4;
    float dist = distance(uCamPos, vWorld);
    float fogF = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
    col = mix(col, uFogColor, clamp(fogF, 0.0, 1.0));
    fragColor = vec4(col, 0.96);
  }`;

// Flat annulus quad, instanced for golden ground rings and reused
// (single instance, arc uniforms) for the combo ring under the droplet.
//   aPos = quad corner (-1..1, 0, -1..1); aInst/aInst2 as above.
const RING_VS = /* glsl */`#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPos;
  layout(location = 1) in vec4 aInst;
  layout(location = 2) in vec4 aInst2;
  uniform mat4 uView;
  uniform mat4 uProj;
  uniform vec3 uCamPos;
  uniform float uTime;
  uniform float uRingScale;   // outer radius in metres
  out vec2 vLocal;
  out float vPhase;
  out float vDist;
  void main() {
    float dist = distance(uCamPos.xz, aInst.xz);
    float vis = aInst.w * (1.0 - smoothstep(58.0, 72.0, dist));
    float pulse = 1.0 + 0.16 * sin(uTime * 2.4 + aInst2.x * 2.39);
    vec3 world = aInst.xyz + vec3(aPos.x, 0.0, aPos.z) * uRingScale * pulse * vis;
    world.y += 0.05;
    vLocal = aPos.xz;
    vPhase = aInst2.x;
    vDist = dist;
    gl_Position = uProj * uView * vec4(world, 1.0);
  }`;

const RING_FS = /* glsl */`#version 300 es
  precision highp float;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uTime;
  uniform vec3 uColor;
  uniform float uAlpha;
  uniform float uArc;         // 0..1 fraction of the ring drawn (1 = full)
  in vec2 vLocal;
  in float vPhase;
  in float vDist;
  out vec4 fragColor;
  void main() {
    float r = length(vLocal);
    // Annulus band with soft edges; expanding echo ring inside it.
    float band = smoothstep(0.62, 0.78, r) * (1.0 - smoothstep(0.88, 1.0, r));
    float echoR = fract(uTime * 0.45 + vPhase * 0.37);
    float echo = (1.0 - smoothstep(0.0, 0.10, abs(r - echoR * 0.85)))
               * (1.0 - echoR) * 0.5;
    // Arc cut for the combo timer: angle measured from north (-Z local),
    // sweeping clockwise as seen from above; full ring when uArc >= 1.
    float ang = atan(vLocal.x, -vLocal.y) / 6.28318 + 0.5;
    float arcMask = uArc >= 0.999 ? 1.0
      : 1.0 - smoothstep(uArc - 0.012, uArc + 0.012, ang);
    float a = (band + echo) * arcMask * uAlpha;
    if (a < 0.004) discard;
    float fogF = 1.0 - exp(-uFogDensity * uFogDensity * vDist * vDist);
    vec3 col = mix(uColor, uFogColor, clamp(fogF, 0.0, 1.0));
    fragColor = vec4(col, a);
  }`;

// Additive billboard halo with rotating four-point sparkle.
const HALO_VS = /* glsl */`#version 300 es
  precision highp float;
  layout(location = 0) in vec2 aCorner;  // -1..1
  layout(location = 1) in vec4 aInst;
  layout(location = 2) in vec4 aInst2;
  uniform mat4 uView;
  uniform mat4 uProj;
  uniform vec3 uCamPos;
  uniform float uTime;
  out vec2 vLocal;
  out float vPhase;
  out float vFade;
  void main() {
    float phase = aInst2.x;
    float dist = distance(uCamPos.xz, aInst.xz);
    float vis = aInst.w * (1.0 - smoothstep(52.0, 68.0, dist));
    float bob = 0.10 + 0.07 * (0.5 + 0.5 * sin(uTime * 2.2 + phase * 2.39));
    vec3 center = aInst.xyz + vec3(0.0, bob + aInst2.y * 0.95, 0.0);
    // Billboard axes from the view matrix rows.
    vec3 right = vec3(uView[0][0], uView[1][0], uView[2][0]);
    vec3 up = vec3(uView[0][1], uView[1][1], uView[2][1]);
    float size = 1.05 * vis * (1.0 + 0.10 * sin(uTime * 2.6 + phase * 2.39));
    vec3 world = center + (right * aCorner.x + up * aCorner.y) * size;
    vLocal = aCorner;
    vPhase = phase;
    vFade = vis;
    gl_Position = uProj * uView * vec4(world, 1.0);
  }`;

const HALO_FS = /* glsl */`#version 300 es
  precision highp float;
  uniform float uTime;
  in vec2 vLocal;
  in float vPhase;
  in float vFade;
  out vec4 fragColor;
  void main() {
    float r = length(vLocal);
    if (r > 1.0) discard;
    float glow = pow(max(1.0 - r, 0.0), 2.6) * 0.55;
    // Four-point sparkle, slowly rotating, twinkling per drop.
    float rot = uTime * 0.35 + vPhase * 1.7;
    vec2 q = mat2(cos(rot), -sin(rot), sin(rot), cos(rot)) * vLocal;
    float cross_ = pow(max(1.0 - abs(q.x), 0.0), 14.0) * pow(max(1.0 - abs(q.y), 0.0), 2.0)
                 + pow(max(1.0 - abs(q.y), 0.0), 14.0) * pow(max(1.0 - abs(q.x), 0.0), 2.0);
    float twinkle = 0.55 + 0.45 * sin(uTime * 3.4 + vPhase * 4.1);
    float a = (glow + cross_ * 0.8 * twinkle) * vFade;
    if (a < 0.004) discard;
    vec3 col = mix(vec3(1.0, 0.66, 0.14), vec3(1.0, 0.92, 0.58), clamp(a * 1.6, 0.0, 1.0));
    fragColor = vec4(col * a, a);   // premultiplied for additive blending
  }`;

// ---------------------------------------------------------------- geometry
function sphereGeometry(segX, segY) {
  const pos = [];
  const idx = [];
  for (let j = 0; j <= segY; j++) {
    const phi = (j / segY) * Math.PI;
    const y = Math.cos(phi);
    const rr = Math.sin(phi);
    for (let i = 0; i <= segX; i++) {
      const th = (i / segX) * Math.PI * 2;
      pos.push(rr * Math.cos(th), y, rr * Math.sin(th));
    }
  }
  const cols = segX + 1;
  for (let j = 0; j < segY; j++) {
    for (let i = 0; i < segX; i++) {
      const a = j * cols + i;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  return { pos: new Float32Array(pos), index: new Uint16Array(idx) };
}

// -------------------------------------------------------------------- main
export function createCombos(gl, C) {
  const A = makeAdapters(C);
  const coreProg = A.compileProgram(gl, CORE_VS, CORE_FS);
  const ringProg = A.compileProgram(gl, RING_VS, RING_FS);
  const haloProg = A.compileProgram(gl, HALO_VS, HALO_FS);
  const locs = (prog, names) => {
    const o = {};
    for (const n of names) o[n] = gl.getUniformLocation(prog, n);
    return o;
  };
  const uCore = locs(coreProg, ['uView', 'uProj', 'uCamPos', 'uTime', 'uSunDir', 'uFogColor', 'uFogDensity']);
  const uRing = locs(ringProg, ['uView', 'uProj', 'uCamPos', 'uTime', 'uRingScale', 'uFogColor', 'uFogDensity', 'uColor', 'uAlpha', 'uArc']);
  const uHalo = locs(haloProg, ['uView', 'uProj', 'uCamPos', 'uTime']);

  // Golden instance data (static except the visible flag in aInst.w).
  const inst = new Float32Array(GOLDEN_COUNT * 4);   // x, groundY, z, visible
  const inst2 = new Float32Array(GOLDEN_COUNT * 4);  // phase, radius, seed, 0
  const goldenWorld = [];                            // [x, gameY] for fallback tracking
  for (let k = 0; k < GOLDEN_COUNT; k++) {
    const [x, y] = goldenPos(k, A.riverX);
    goldenWorld.push([x, y]);
    inst.set([x, A.terrainHeight(x, y), y, 1], k * 4);
    inst2.set([k * 1.7, 0.30, (k * 0.61803) % 1, 0], k * 4);
  }
  // Combo-ring single instance, rewritten per frame (no allocation).
  const comboInst = new Float32Array(4);
  const comboInst2 = new Float32Array([0, 0.3, 0, 0]);

  function makeVAO(attribs, index) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buffers = [];
    for (const a of attribs) {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, a.data, a.dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
      gl.enableVertexAttribArray(a.loc);
      gl.vertexAttribPointer(a.loc, a.size, gl.FLOAT, false, 0, 0);
      if (a.divisor) gl.vertexAttribDivisor(a.loc, a.divisor);
      buffers.push(b);
      a.buffer = b;
    }
    let indexCount = 0;
    if (index) {
      const ib = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
      buffers.push(ib);
      indexCount = index.length;
    }
    gl.bindVertexArray(null);
    return { vao, buffers, indexCount };
  }

  const sphere = sphereGeometry(18, 13);
  const coreAttribs = [
    { loc: 0, size: 3, data: sphere.pos },
    { loc: 1, size: 4, data: inst, divisor: 1, dynamic: true },
    { loc: 2, size: 4, data: inst2, divisor: 1 },
  ];
  const coreVAO = makeVAO(coreAttribs, sphere.index);
  const quadPos = new Float32Array([-1, 0, -1, 1, 0, -1, -1, 0, 1, 1, 0, 1]);
  const quadIndex = new Uint16Array([0, 2, 1, 1, 2, 3]);
  const ringAttribs = [
    { loc: 0, size: 3, data: quadPos },
    { loc: 1, size: 4, data: inst, divisor: 1, dynamic: true },
    { loc: 2, size: 4, data: inst2, divisor: 1 },
  ];
  const ringVAO = makeVAO(ringAttribs, quadIndex);
  const comboRingAttribs = [
    { loc: 0, size: 3, data: quadPos },
    { loc: 1, size: 4, data: comboInst, divisor: 1, dynamic: true },
    { loc: 2, size: 4, data: comboInst2, divisor: 1 },
  ];
  const comboRingVAO = makeVAO(comboRingAttribs, quadIndex);
  const cornerPos = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
  const haloAttribs = [
    { loc: 0, size: 2, data: cornerPos },
    { loc: 1, size: 4, data: inst, divisor: 1, dynamic: true },
    { loc: 2, size: 4, data: inst2, divisor: 1 },
  ];
  const haloVAO = makeVAO(haloAttribs, quadIndex);
  const instBuffers = [coreAttribs[1].buffer, ringAttribs[1].buffer, haloAttribs[1].buffer];

  // Collected-state tracking. Preferred: scene[84] golden_mask from Blood.
  // Fallback (scene shorter than 85, e.g. pre-merge): infer from
  // golden_count increases — mark the unmarked drop nearest the player
  // (the pickup radius is 1.4 m, so the true drop is the nearest by far);
  // a count decrease (new run) clears the mask.
  let goldenMask = 0;
  let lastGoldenCount = 0;
  let maskDirty = true;
  let lastDrawCalls = 0;

  function syncGoldenMask(scene) {
    if (!scene) return;
    if (scene.length > COMBO_SCENE.GOLDEN_MASK && finite(scene[COMBO_SCENE.GOLDEN_MASK])) {
      const m = Math.floor(scene[COMBO_SCENE.GOLDEN_MASK]) & 63;
      if (m !== goldenMask) { goldenMask = m; maskDirty = true; }
      lastGoldenCount = scene[COMBO_SCENE.GOLDEN_COUNT] || 0;
      return;
    }
    const count = clamp(Math.round(scene[COMBO_SCENE.GOLDEN_COUNT] || 0), 0, GOLDEN_COUNT);
    const state = scene[COMBO_SCENE.STATE] | 0;
    if (count < lastGoldenCount || (state === 0 && goldenMask !== 0)) {
      goldenMask = 0;
      maskDirty = true;
    } else if (count > lastGoldenCount) {
      const px = scene[COMBO_SCENE.X] || 0;
      const py = scene[COMBO_SCENE.Y] || 0;
      for (let n = lastGoldenCount; n < count; n++) {
        let best = -1;
        let bestD = Infinity;
        for (let k = 0; k < GOLDEN_COUNT; k++) {
          if (goldenMask & (1 << k)) continue;
          const dx = px - goldenWorld[k][0];
          const dy = py - goldenWorld[k][1];
          const d = dx * dx + dy * dy;
          if (d < bestD) { bestD = d; best = k; }
        }
        if (best >= 0) { goldenMask |= 1 << best; maskDirty = true; }
      }
    }
    lastGoldenCount = count;
  }

  function uploadMask() {
    for (let k = 0; k < GOLDEN_COUNT; k++) {
      inst[k * 4 + 3] = (goldenMask & (1 << k)) ? 0 : 1;
    }
    for (const b of instBuffers) {
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, inst);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    maskDirty = false;
  }

  const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  function draw(ctx = {}) {
    const scene = ctx.scene || null;
    const time = finite(ctx.time) ? ctx.time
      : scene && finite(scene[COMBO_SCENE.TIME]) ? scene[COMBO_SCENE.TIME]
      : performance.now() / 1000;
    const view = ctx.view || IDENTITY;
    const proj = ctx.proj || IDENTITY;
    let camPos = ctx.camPos;
    if (!camPos || !finite(camPos[0]) || !finite(camPos[2])) {
      const px = scene ? scene[0] : 0;
      const py = scene ? scene[1] : 0;
      camPos = [px, A.terrainHeight(px, py) + 4.4, py + 8.5];
    }
    const tier = qualityTier(ctx.quality);
    const zone = scene && finite(scene[COMBO_SCENE.ZONE])
      ? clamp(scene[COMBO_SCENE.ZONE] | 0, 0, 5)
      : clamp(zoneAtY(camPos[2]), 0, 5);
    const gameY = scene && finite(scene[COMBO_SCENE.Y]) ? scene[COMBO_SCENE.Y] : camPos[2];
    const atmo = A.atmosphere(zone, gameY, time);
    const fog = atmo.fog;
    const fogDensity = atmo.density;
    let calls = 0;

    syncGoldenMask(scene);
    if (maskDirty) uploadMask();

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    // 1) Golden cores (near-opaque, depth-writing like normal dew).
    gl.useProgram(coreProg);
    gl.uniformMatrix4fv(uCore.uView, false, view);
    gl.uniformMatrix4fv(uCore.uProj, false, proj);
    gl.uniform3f(uCore.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform1f(uCore.uTime, time);
    gl.uniform3f(uCore.uSunDir, A.sun[0], A.sun[1], A.sun[2]);
    gl.uniform3f(uCore.uFogColor, fog[0], fog[1], fog[2]);
    gl.uniform1f(uCore.uFogDensity, fogDensity);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(coreVAO.vao);
    gl.drawElementsInstanced(gl.TRIANGLES, coreVAO.indexCount, gl.UNSIGNED_SHORT, 0, GOLDEN_COUNT);
    calls++;

    // 2) Golden ground rings + 4) combo ring share the ring program.
    gl.useProgram(ringProg);
    gl.uniformMatrix4fv(uRing.uView, false, view);
    gl.uniformMatrix4fv(uRing.uProj, false, proj);
    gl.uniform3f(uRing.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform1f(uRing.uTime, time);
    gl.uniform3f(uRing.uFogColor, fog[0], fog[1], fog[2]);
    gl.uniform1f(uRing.uFogDensity, fogDensity);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(-2, -2);

    gl.uniform1f(uRing.uRingScale, 0.95);
    gl.uniform3f(uRing.uColor, 1.0, 0.74, 0.22);
    gl.uniform1f(uRing.uAlpha, 0.75);
    gl.uniform1f(uRing.uArc, 1.0);
    gl.bindVertexArray(ringVAO.vao);
    gl.drawElementsInstanced(gl.TRIANGLES, ringVAO.indexCount, gl.UNSIGNED_SHORT, 0, GOLDEN_COUNT);
    calls++;

    const combo = scene && finite(scene[COMBO_SCENE.COMBO]) ? scene[COMBO_SCENE.COMBO] : 0;
    const comboT = scene && finite(scene[COMBO_SCENE.COMBO_T]) ? scene[COMBO_SCENE.COMBO_T] : 0;
    const state = scene && finite(scene[COMBO_SCENE.STATE]) ? scene[COMBO_SCENE.STATE] | 0 : 1;
    if (combo >= 2 && comboT > 0 && state === 1) {
      const px = scene[COMBO_SCENE.X];
      const py = scene[COMBO_SCENE.Y];
      comboInst[0] = px;
      comboInst[1] = A.terrainHeight(px, py);
      comboInst[2] = py;
      comboInst[3] = 1;
      gl.bindBuffer(gl.ARRAY_BUFFER, comboRingAttribs[1].buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, comboInst);
      const mult = comboMultiplier(combo);
      const frac = clamp(comboT / comboWindow(combo), 0, 1);
      // Cyan at x2 -> gold at x8; urgent red pulse in the last 1.5 s.
      const heat = clamp((mult - 2) / 6, 0, 1);
      let r = 0.35 + 0.65 * heat;
      let g = 0.85 - 0.11 * heat;
      let b = 1.0 - 0.78 * heat;
      let alpha = 0.85;
      if (comboT < 1.5) {
        const pulse = 0.5 + 0.5 * Math.sin(time * 14.0);
        r = 1.0; g = 0.25 + 0.2 * pulse; b = 0.18;
        alpha = 0.65 + 0.35 * pulse;
      }
      gl.uniform1f(uRing.uRingScale, 0.85 + 0.05 * mult);
      gl.uniform3f(uRing.uColor, r, g, b);
      gl.uniform1f(uRing.uAlpha, alpha);
      gl.uniform1f(uRing.uArc, Math.max(frac, 0.02));
      gl.bindVertexArray(comboRingVAO.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, comboRingVAO.indexCount, gl.UNSIGNED_SHORT, 0, 1);
      calls++;
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);

    // 3) Additive halos (medium/high quality only).
    if (tier >= 1) {
      gl.useProgram(haloProg);
      gl.uniformMatrix4fv(uHalo.uView, false, view);
      gl.uniformMatrix4fv(uHalo.uProj, false, proj);
      gl.uniform3f(uHalo.uCamPos, camPos[0], camPos[1], camPos[2]);
      gl.uniform1f(uHalo.uTime, time);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.bindVertexArray(haloVAO.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, haloVAO.indexCount, gl.UNSIGNED_SHORT, 0, GOLDEN_COUNT);
      calls++;
    }

    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.useProgram(null);
    lastDrawCalls = calls;
  }

  function counts() {
    let visible = 0;
    for (let k = 0; k < GOLDEN_COUNT; k++) if (!(goldenMask & (1 << k))) visible++;
    return { goldenVisible: visible, goldenMask, drawCalls: lastDrawCalls };
  }

  function dispose() {
    for (const v of [coreVAO, ringVAO, comboRingVAO, haloVAO]) {
      gl.deleteVertexArray(v.vao);
      for (const b of v.buffers) gl.deleteBuffer(b);
    }
    gl.deleteProgram(coreProg);
    gl.deleteProgram(ringProg);
    gl.deleteProgram(haloProg);
  }

  return { draw, counts, dispose };
}

export default createCombos;

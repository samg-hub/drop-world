// Drop World — hazards painter (race worker 3/10, scene indices 50-53).
//
// export createHazards(gl, C) -> { draw(ctx), dispose() }
//   ctx = { scene, view, proj, camPos, time, quality }
//     scene[50] heat_t 0..1, [51] whirlpool_t 0..1,
//     scene[52] rock_warn_x (999 = no warning), [53] danger_level 0..1.
//     All four are read defensively: a pre-merge 40-float scene still draws
//     every hazard from the deterministic formulas below (time = scene[21]).
//   Draw AFTER terrain/props/water (whirlpool swirl sits on the river
//   surface, heat decals on the ground), BEFORE the 2D HUD. 3 draw calls:
//   normal-alpha decals, additive heat glow, instanced solids (thorn
//   bushes + falling rocks share one program, two draws => 4 worst case).
//
// Placement is IDENTICAL to the Blood patch in work/race/03-hazards.md
// (pure functions of river_x(y), cell hashes and time_s; no state):
//   heat (sun-ray)  desert k=0..4: cy=-72-16k, cx=riverX(cy)+(k even?+9.5:-9.5), r=6
//                   beach  k=0..2: cy=-308-14k, cx=riverX(cy)+(k even?-8.5:+8.5), r=5.5
//                   => patch edge stays >=3 m from the river centreline.
//   hot sand        11 m cells, Blood hash2(tx+31337, ty+555557), desert+beach,
//                   r=3.2, centre >=10.6 m from riverX(cy) (existing module 06).
//   thorn bush      9 m cells, Blood hash2(tx+424243, ty+987643), forest only,
//                   centre >=7.5 m from riverX(cy), sting radius 0.7 (+0.45 body).
//   falling rock    hills k=0..5: cy=-232-12k, cx=riverX(cy)+(k even?+2.6:-2.6),
//                   period 9 s, offset 1.3+3.7k; warn lt in [7,8.45), fall
//                   [8.45,9), impact/rest [0,0.9), lt=mod(time+offset,9).
//   whirlpool       cy in [-92,-150,-198,-248,-318], cx=riverX(cy)+(k even?+1.1:-1.1),
//                   pull radius 3.4, spin sign k even ? +1 : -1.
// hash2 below replicates Blood's u64 hash2 exactly via BigInt, so cell
// placement matches the sim bit for bit (cactus cells stay with props.js;
// only the new thorn/hot-sand cells are drawn here).

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const fallbackRiverX = (y) => 18 * Math.sin(y * 0.018) + 10 * Math.sin(y * 0.007 + 1.7);

function makeAdapters(C) {
  C = C || {};
  const dead = {};
  const wrap = (name, fn, fallback) => (...args) => {
    if (!dead[name] && typeof fn === 'function') {
      try {
        const v = fn(...args);
        if (finite(v)) return v;
      } catch (e) { dead[name] = true; }
    }
    return fallback(...args);
  };
  const riverX = wrap('riverX', C.riverX || C.river_x, fallbackRiverX);
  const terrainHeight = wrap('terrainHeight',
    C.terrainHeight || C.heightAt || C.terrainH || C.height, () => 0);
  let sun = [-0.55, 0.62, -0.45];
  const rawSun = C.SUN_DIR || C.sunDir || C.SUN;
  if (rawSun && finite(rawSun[0]) && finite(rawSun[1]) && finite(rawSun[2])) {
    sun = [rawSun[0], rawSun[1], rawSun[2]];
  }
  const sl = Math.hypot(sun[0], sun[1], sun[2]) || 1;
  sun = [sun[0] / sl, sun[1] / sl, sun[2] / sl];
  const atmoScratch = { fog: [0, 0, 0], zenith: [0, 0, 0], horizon: [0, 0, 0], sun: [0, 0, 0], density: 0 };
  function atmosphere(gameY, time) {
    try {
      if (typeof C.atmosphereAt === 'function') {
        const a = C.atmosphereAt(gameY, atmoScratch, time) || atmoScratch;
        if (a.fog && finite(a.fog[0]) && finite(a.density) && a.density > 0) return a;
      }
    } catch (e) { /* fall through */ }
    atmoScratch.fog = [0.82, 0.86, 0.88];
    atmoScratch.density = 0.0052;
    return atmoScratch;
  }
  function compileProgram(gl, vsSrc, fsSrc) {
    const fn = C.compileProgram || C.compile;
    if (typeof fn === 'function' && !dead.compile) {
      try {
        let p = fn(gl, vsSrc, fsSrc);
        if (p && p.program) p = p.program;
        if (p && gl.isProgram(p) && gl.getProgramParameter(p, gl.LINK_STATUS)) return p;
      } catch (e) { /* own compiler below */ }
      dead.compile = true;
    }
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.warn('[hazards] shader:', gl.getShaderInfoLog(s));
      }
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.warn('[hazards] link:', gl.getProgramInfoLog(p));
    }
    return p;
  }
  return { riverX, terrainHeight, sun, atmosphere, compileProgram };
}

// ------------------------------------------------- deterministic placement
const MASK64 = (1n << 64n) - 1n;
// Exact mirror of Blood hash2(tx, ty) -> u64 (wrap arithmetic).
export function bloodHash2(tx, ty) {
  const a = BigInt(tx + 1000003) & MASK64;
  const b = BigInt(ty + 2000003) & MASK64;
  const h = (a * 374761393n + b * 668265263n) & MASK64;
  const h2 = ((h ^ (h >> 13n)) * 1274126177n) & MASK64;
  return (h2 ^ (h2 >> 16n)) & MASK64;
}
const cellJitter = (h) => [
  Number((h >> 8n) % 100n) / 100,
  Number((h >> 16n) % 100n) / 100,
  Number((h >> 24n) % 100n),
];

// Site tables; riverX is injected so the painter uses common.js's curve.
export function heatSite(k, riverX = fallbackRiverX) {
  if (k < 5) {
    const cy = -72 - 16 * k;
    return { cx: riverX(cy) + (k % 2 === 0 ? 9.5 : -9.5), cy, r: 6.0, k };
  }
  const j = k - 5;
  const cy = -308 - 14 * j;
  return { cx: riverX(cy) + (j % 2 === 0 ? -8.5 : 8.5), cy, r: 5.5, k };
}
export const WHIRL_Y = [-92, -150, -198, -248, -318];
export function whirlSite(k, riverX = fallbackRiverX) {
  const cy = WHIRL_Y[k];
  return { cx: riverX(cy) + (k % 2 === 0 ? 1.1 : -1.1), cy, r: 3.4, k, spin: k % 2 === 0 ? 1 : -1 };
}
export const ROCK_PERIOD = 9.0;
export function rockSite(k, riverX = fallbackRiverX) {
  const cy = -232 - 12 * k;
  return { cx: riverX(cy) + (k % 2 === 0 ? 2.6 : -2.6), cy, r: 1.7, k, offset: 1.3 + 3.7 * k };
}
export const rockLocalT = (time, k) => {
  const t = (time + 1.3 + 3.7 * k) % ROCK_PERIOD;
  return t < 0 ? t + ROCK_PERIOD : t;
};
// Existing module-06 hot-sand cell, extended to the beach (see .md patch).
export function hotSandCell(tx, ty, riverX = fallbackRiverX) {
  const h = bloodHash2(tx + 31337, ty + 555557);
  const [jx, jy, roll] = cellJitter(h);
  const cx = tx * 11 + 3.5 + jx * 4;
  const cy = ty * 11 + 3.5 + jy * 4;
  const inDesert = cy > -136.8 && cy < -63.2;
  const inBeach = cy > -341.8 && cy < -303.2;
  if ((!inDesert && !inBeach) || roll >= 34) return null;
  if (Math.abs(cx) > 84 || Math.abs(cx - riverX(cy)) < 10.6) return null;
  return { cx, cy, r: 3.2 };
}
export function thornCell(tx, ty, riverX = fallbackRiverX) {
  const h = bloodHash2(tx + 424243, ty + 987643);
  const [jx, jy, roll] = cellJitter(h);
  const cx = tx * 9 + 2.5 + jx * 4;
  const cy = ty * 9 + 2.5 + jy * 4;
  if (cy > -143 || cy < -218 || roll >= 30) return null;
  if (Math.abs(cx) > 84 || Math.abs(cx - riverX(cy)) < 7.5) return null;
  return { cx, cy, r: 0.7, seed: Number(h % 9973n) / 9973 };
}

// ------------------------------------------------------------------ shaders
const DECAL_VS = `#version 300 es
layout(location=0) in vec3 aPos;    // world (X=x, Y=up, Z=game y)
layout(location=1) in vec2 aLocal;  // disc coords, |(x,y)| <= 1
layout(location=2) in vec4 aInfo;   // kind, offset/seed, period/spin, radius m
uniform mat4 uView; uniform mat4 uProj;
out vec2 vLocal; out vec4 vInfo; out vec3 vWorld;
void main(){
  vLocal = aLocal; vInfo = aInfo; vWorld = aPos;
  gl_Position = uProj * uView * vec4(aPos, 1.0);
}`;

// kinds: 0 heat glow (additive pass), 1 hot sand, 2 rock warning, 3 whirlpool
const DECAL_FS = `#version 300 es
precision highp float;
in vec2 vLocal; in vec4 vInfo; in vec3 vWorld;
uniform float uTime; uniform vec3 uCamPos;
uniform vec3 uFogColor; uniform float uFogDensity;
uniform float uHeatT; uniform float uDanger;
out vec4 frag;
float hash(vec2 p){ p = fract(p * vec2(234.34, 435.345)); p += dot(p, p + 34.23); return fract(p.x * p.y); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1,0)), f.x),
             mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
}
void main(){
  float kind = vInfo.x;
  float r = length(vLocal);
  if (r > 1.0) discard;
  float seed = vInfo.y;
  vec3 col = vec3(0.0);
  float alpha = 0.0;
  if (kind < 0.5) {
    // Sun-ray heat: warm core, shimmer rings crawling outward, sparkle.
    float fall = pow(max(1.0 - r * r, 0.0), 1.4);
    float rings = 0.5 + 0.5 * sin(r * 16.0 - uTime * 3.4 + seed * 17.0
                                  + noise(vLocal * 3.0 + seed) * 5.0);
    float sparkle = smoothstep(0.86, 1.0, noise(vLocal * 9.0 + vec2(0.0, -uTime * 0.9) + seed * 31.0));
    col = mix(vec3(1.0, 0.45, 0.10), vec3(1.0, 0.82, 0.38), fall);
    alpha = fall * (0.16 + 0.13 * rings + 0.20 * sparkle) * (0.75 + 0.65 * uHeatT);
  } else if (kind < 1.5) {
    // Hot sand: baked orange disc, cracked crust, ember pulse.
    float fall = pow(max(1.0 - r * r, 0.0), 0.65);
    vec2 p = vLocal * vInfo.w + seed * 13.7;
    float crack = smoothstep(0.46, 0.5, abs(noise(p * 1.6) - 0.5))
                * smoothstep(0.46, 0.5, abs(noise(p * 3.1 + 7.0) - 0.5));
    float ember = smoothstep(0.90, 1.0, noise(p * 5.0))
                * (0.5 + 0.5 * sin(uTime * 2.6 + seed * 23.0));
    col = mix(vec3(0.72, 0.34, 0.10), vec3(0.95, 0.55, 0.16), fall);
    col = mix(col, vec3(0.42, 0.20, 0.08), crack * 0.7);
    col += vec3(1.0, 0.45, 0.08) * ember * 0.8;
    alpha = fall * 0.62;
  } else if (kind < 2.5) {
    // Falling-rock telegraph: shrinking red ring + growing shadow, then a
    // dust flash on impact. lt matches Blood rock_local_t exactly.
    float lt = mod(uTime + seed, vInfo.z);
    float warnP = clamp((lt - 7.0) / 1.45, 0.0, 1.0);
    float ringR = mix(0.98, 0.60, warnP);
    float ring = smoothstep(0.09, 0.03, abs(r - ringR));
    float pulse = 0.75 + 0.25 * sin(uTime * (6.0 + 7.0 * warnP));
    if (lt >= 7.0) {
      col = mix(vec3(0.10, 0.08, 0.07), vec3(0.92, 0.16, 0.08), ring);
      alpha = max(ring * 0.9 * pulse * (0.8 + 0.4 * uDanger),
                  (1.0 - r * r) * (0.10 + 0.38 * warnP));
    } else if (lt < 0.55) {
      float dustR = 0.25 + lt * 1.5;
      float dust = smoothstep(0.28, 0.0, abs(r - dustR)) * (1.0 - lt / 0.55);
      col = vec3(0.78, 0.68, 0.52);
      alpha = dust * 0.55;
    } else {
      discard;
    }
  } else {
    // Whirlpool: rotating spiral foam arms over a dark core.
    float spin = vInfo.z;
    float ang = atan(vLocal.y, vLocal.x);
    float spiral = 0.5 + 0.5 * sin(ang * 3.0 * spin + r * 11.0 - uTime * 4.6);
    float foam = smoothstep(0.58, 0.96, spiral) * smoothstep(1.0, 0.25, r);
    float core = smoothstep(0.34, 0.0, r);
    col = mix(vec3(0.05, 0.32, 0.42), vec3(0.92, 0.98, 1.0), foam);
    col = mix(col, vec3(0.02, 0.16, 0.24), core * 0.85);
    alpha = clamp((1.0 - r * r) * 0.42 + foam * 0.75, 0.0, 0.92);
  }
  float dist = length(vWorld - uCamPos);
  float fogF = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  col = mix(col, uFogColor, clamp(fogF, 0.0, 1.0));
  alpha *= 1.0 - clamp(fogF, 0.0, 0.85);
  if (alpha < 0.004) discard;
  frag = vec4(col, alpha);
}`;

const SOLID_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec3 aCol;
layout(location=3) in vec4 aInst;   // x, y(up), z, scale
layout(location=4) in vec4 aInst2;  // rot, tint, phase, unused
uniform mat4 uView; uniform mat4 uProj; uniform float uTime;
out vec3 vCol; out vec3 vNorm; out vec3 vWorld;
void main(){
  float c = cos(aInst2.x), s = sin(aInst2.x);
  vec3 p = aPos * aInst.w;
  // Thorn bushes tremble very slightly; rocks (phase >= 10) stay rigid.
  if (aInst2.z < 10.0) p.x += sin(uTime * 1.7 + aInst2.z * 19.0) * 0.012 * max(p.y, 0.0);
  p = vec3(c * p.x - s * p.z, p.y, s * p.x + c * p.z);
  vec3 n = vec3(c * aNorm.x - s * aNorm.z, aNorm.y, s * aNorm.x + c * aNorm.z);
  vWorld = aInst.xyz + p;
  vNorm = n;
  vCol = aCol * (0.88 + 0.24 * aInst2.y);
  gl_Position = uProj * uView * vec4(vWorld, 1.0);
}`;

const SOLID_FS = `#version 300 es
precision highp float;
in vec3 vCol; in vec3 vNorm; in vec3 vWorld;
uniform vec3 uCamPos; uniform vec3 uSunDir;
uniform vec3 uFogColor; uniform float uFogDensity;
out vec4 frag;
void main(){
  vec3 n = normalize(vNorm);
  float diff = max(dot(n, uSunDir), 0.0);
  vec3 col = vCol * (0.42 + 0.75 * diff);
  float dist = length(vWorld - uCamPos);
  float fogF = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  col = mix(col, uFogColor, clamp(fogF, 0.0, 1.0));
  frag = vec4(col, 1.0);
}`;

// ------------------------------------------------------------- geometry
// Merged decal discs, terrain-following rings (flat for whirlpools).
// Vertex: pos3, local2, info4 = 9 floats. Group A (normal alpha) is built
// first, group B (additive heat) second; draw ranges are returned.
const DECAL_CAP_DISCS = 64;
function buildDecals(A, px, py, radius, seg) {
  const rings = [0, 0.38, 0.72, 1.0];
  const vertsPerDisc = seg * (1 + 2 * (rings.length - 1)) * 3;
  const data = new Float32Array(DECAL_CAP_DISCS * vertsPerDisc * 9);
  let v = 0; // vertex cursor
  const discs = { normal: [], heat: [] };
  const addDisc = (cx, cy, r, kind, seed, period, flatY) => {
    if (v + vertsPerDisc > DECAL_CAP_DISCS * vertsPerDisc) return;
    const ringPts = rings.map((rr) => {
      const pts = [];
      const n = rr === 0 ? 1 : seg;
      for (let i = 0; i < n; i++) {
        const a = (i / seg) * Math.PI * 2;
        const lx = Math.cos(a) * rr, ly = Math.sin(a) * rr;
        const wx = cx + lx * r, wy = cy + ly * r;
        const up = flatY !== null ? flatY : A.terrainHeight(wx, wy) + 0.055;
        pts.push([wx, up, wy, lx, ly]);
      }
      return pts;
    });
    const push = (p) => {
      const o = v * 9;
      data[o] = p[0]; data[o + 1] = p[1]; data[o + 2] = p[2];
      data[o + 3] = p[3]; data[o + 4] = p[4];
      data[o + 5] = kind; data[o + 6] = seed; data[o + 7] = period; data[o + 8] = r;
      v++;
    };
    const c = ringPts[0][0];
    for (let i = 0; i < seg; i++) {
      push(c); push(ringPts[1][i]); push(ringPts[1][(i + 1) % seg]);
    }
    for (let band = 1; band < rings.length - 1; band++) {
      for (let i = 0; i < seg; i++) {
        const j = (i + 1) % seg;
        push(ringPts[band][i]); push(ringPts[band + 1][i]); push(ringPts[band + 1][j]);
        push(ringPts[band][i]); push(ringPts[band + 1][j]); push(ringPts[band][j]);
      }
    }
  };
  const near = (cx, cy, r) => Math.hypot(cx - px, cy - py) < radius + r;
  // Group A: hot sand, rock warnings, whirlpools.
  const tx0 = Math.floor((px - radius) / 11), tx1 = Math.floor((px + radius) / 11);
  const ty0 = Math.floor((py - radius) / 11), ty1 = Math.floor((py + radius) / 11);
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const cell = hotSandCell(tx, ty, A.riverX);
      if (cell && near(cell.cx, cell.cy, cell.r)) {
        discs.normal.push([cell.cx, cell.cy, cell.r, 1, (tx * 7 + ty * 13) % 10, 0, null]);
      }
    }
  }
  for (let k = 0; k < 6; k++) {
    const s = rockSite(k, A.riverX);
    if (near(s.cx, s.cy, s.r)) discs.normal.push([s.cx, s.cy, s.r, 2, s.offset, ROCK_PERIOD, null]);
  }
  for (let k = 0; k < WHIRL_Y.length; k++) {
    const s = whirlSite(k, A.riverX);
    if (near(s.cx, s.cy, s.r)) {
      const flatY = A.terrainHeight(s.cx, s.cy) + 0.17;
      discs.normal.push([s.cx, s.cy, s.r, 3, k, s.spin, flatY]);
    }
  }
  const normalStart = v;
  for (const d of discs.normal) addDisc(...d);
  const normalCount = v - normalStart;
  // Group B: additive heat glow.
  const heatStart = v;
  for (let k = 0; k < 8; k++) {
    const s = heatSite(k, A.riverX);
    if (near(s.cx, s.cy, s.r)) addDisc(s.cx, s.cy, s.r, 0, k * 1.37, 0, null);
  }
  return { data, normalStart, normalCount, heatStart, heatCount: v - heatStart };
}

// Thorn bush: tilted 5-sided cones (dark green, pale thorn tips) + berries.
function bushMesh() {
  const pos = [], norm = [], col = [];
  const tri = (a, b, c, ca, cb, cc) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (const [p, cc2] of [[a, ca], [b, cb], [c, cc]]) {
      pos.push(p[0], p[1], p[2]); norm.push(nx, ny, nz); col.push(cc2[0], cc2[1], cc2[2]);
    }
  };
  const cone = (bx, bz, r, h, tilt, dir, baseCol) => {
    const tip = [bx + Math.cos(dir) * tilt * h, h, bz + Math.sin(dir) * tilt * h];
    const tipCol = [0.92, 0.88, 0.70]; // pale thorn tip
    for (let i = 0; i < 5; i++) {
      const a0 = (i / 5) * Math.PI * 2 + dir;
      const a1 = ((i + 1) / 5) * Math.PI * 2 + dir;
      tri([bx + Math.cos(a0) * r, 0, bz + Math.sin(a0) * r],
          [bx + Math.cos(a1) * r, 0, bz + Math.sin(a1) * r],
          tip, baseCol, baseCol, tipCol);
    }
  };
  const greens = [[0.16, 0.34, 0.14], [0.20, 0.42, 0.16], [0.13, 0.28, 0.12], [0.24, 0.38, 0.15]];
  cone(0, 0, 0.52, 1.05, 0.06, 0.4, greens[0]);
  for (let i = 0; i < 6; i++) {
    const dir = (i / 6) * Math.PI * 2 + 0.35;
    cone(Math.cos(dir) * 0.34, Math.sin(dir) * 0.34, 0.34, 0.78, 0.42, dir, greens[i % 4]);
  }
  // Red berries: tiny octahedra dotted on the canopy.
  const berry = [0.78, 0.16, 0.14];
  for (let i = 0; i < 7; i++) {
    const a = i * 2.39996, rr = 0.30 + 0.22 * ((i * 37) % 10) / 10;
    const cx = Math.cos(a) * rr, cy = 0.45 + 0.4 * ((i * 53) % 10) / 10, cz = Math.sin(a) * rr;
    const s = 0.055;
    const top = [cx, cy + s, cz], bot = [cx, cy - s, cz];
    for (let j = 0; j < 4; j++) {
      const a0 = (j / 4) * Math.PI * 2, a1 = ((j + 1) / 4) * Math.PI * 2;
      const p0 = [cx + Math.cos(a0) * s, cy, cz + Math.sin(a0) * s];
      const p1 = [cx + Math.cos(a1) * s, cy, cz + Math.sin(a1) * s];
      tri(p0, p1, top, berry, berry, berry);
      tri(p1, p0, bot, berry, berry, berry);
    }
  }
  return { pos: new Float32Array(pos), norm: new Float32Array(norm), col: new Float32Array(col) };
}

// Falling rock: jittered icosahedron, flat-shaded gray-brown.
function rockMesh() {
  const t = (1 + Math.sqrt(5)) / 2;
  let verts = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
               [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
               [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  verts = verts.map((v, i) => {
    const l = Math.hypot(...v);
    const j = 0.82 + 0.30 * (((i * 2654435761) >>> 8) % 100) / 100;
    return v.map((c) => (c / l) * 0.72 * j);
  });
  const faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
                 [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
                 [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
                 [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const pos = [], norm = [], col = [];
  faces.forEach((f, fi) => {
    const [a, b, c] = f.map((i) => verts[i]);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const shade = 0.42 + 0.22 * (((fi * 40503) >>> 4) % 100) / 100;
    const cc = [shade * 1.06, shade * 0.94, shade * 0.82];
    for (const p of [a, b, c]) {
      pos.push(p[0], p[1], p[2]); norm.push(nx, ny, nz); col.push(cc[0], cc[1], cc[2]);
    }
  });
  return { pos: new Float32Array(pos), norm: new Float32Array(norm), col: new Float32Array(col) };
}

function qualityTier(q) {
  if (typeof q === 'string') return q === 'low' ? 0 : q === 'medium' ? 1 : 2;
  if (finite(q)) {
    if (q > 0 && q < 1) return q < 0.4 ? 0 : q < 0.75 ? 1 : 2;
    return clamp(Math.round(q), 0, 2);
  }
  return 2;
}
const QUALITY = [
  { radius: 44, seg: 20 },
  { radius: 56, seg: 24 },
  { radius: 68, seg: 28 },
];

// ------------------------------------------------------------------- main
export function createHazards(gl, C) {
  const A = makeAdapters(C);
  const decalProg = A.compileProgram(gl, DECAL_VS, DECAL_FS);
  const solidProg = A.compileProgram(gl, SOLID_VS, SOLID_FS);
  const locs = (prog, names) => {
    const o = {};
    for (const n of names) o[n] = gl.getUniformLocation(prog, n);
    return o;
  };
  const uDecal = locs(decalProg, ['uView', 'uProj', 'uTime', 'uCamPos',
    'uFogColor', 'uFogDensity', 'uHeatT', 'uDanger']);
  const uSolid = locs(solidProg, ['uView', 'uProj', 'uTime', 'uCamPos',
    'uSunDir', 'uFogColor', 'uFogDensity']);

  const decalVao = gl.createVertexArray();
  const decalBuf = gl.createBuffer();
  gl.bindVertexArray(decalVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, decalBuf);
  // Worst case seg=28: 28 * (1 + 2*3) * 3 = 588 verts/disc, 9 floats each.
  gl.bufferData(gl.ARRAY_BUFFER, DECAL_CAP_DISCS * 588 * 9 * 4, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 36, 12);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 36, 20);
  gl.bindVertexArray(null);

  const INST_CAP = 160;
  const instBuf = gl.createBuffer();
  const makeSolidVao = (mesh) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buffers = [];
    [[mesh.pos, 0], [mesh.norm, 1], [mesh.col, 2]].forEach(([data, location]) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 0, 0);
      buffers.push(b);
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, INST_CAP * 8 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 32, 0);
    gl.vertexAttribDivisor(3, 1);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 32, 16);
    gl.vertexAttribDivisor(4, 1);
    gl.bindVertexArray(null);
    return { vao, buffers, verts: mesh.pos.length / 3 };
  };
  const bush = makeSolidVao(bushMesh());
  const rock = makeSolidVao(rockMesh());
  const instData = new Float32Array(INST_CAP * 8);

  let builtCellX = null, builtCellY = null, builtTier = -1;
  let decalRanges = { normalStart: 0, normalCount: 0, heatStart: 0, heatCount: 0 };
  let bushInstances = []; // [x, up, z, scale, rot, tint, phase]

  function rebuild(px, py, tier) {
    const { radius, seg } = QUALITY[tier];
    const built = buildDecals(A, px, py, radius, seg);
    gl.bindBuffer(gl.ARRAY_BUFFER, decalBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, built.data.subarray(0, (built.heatStart + built.heatCount) * 9));
    decalRanges = built;
    bushInstances = [];
    const tx0 = Math.floor((px - radius) / 9), tx1 = Math.floor((px + radius) / 9);
    const ty0 = Math.floor((py - radius) / 9), ty1 = Math.floor((py + radius) / 9);
    for (let ty = ty0; ty <= ty1 && bushInstances.length < INST_CAP - 8; ty++) {
      for (let tx = tx0; tx <= tx1 && bushInstances.length < INST_CAP - 8; tx++) {
        const cell = thornCell(tx, ty, A.riverX);
        if (!cell || Math.hypot(cell.cx - px, cell.cy - py) > radius) continue;
        bushInstances.push([
          cell.cx, A.terrainHeight(cell.cx, cell.cy) - 0.04, cell.cy,
          0.95 + cell.seed * 0.5, cell.seed * Math.PI * 2, cell.seed, cell.seed,
        ]);
      }
    }
  }

  function draw(ctx = {}) {
    const scene = ctx.scene || [];
    const px = finite(scene[0]) ? scene[0] : 0;
    const py = finite(scene[1]) ? scene[1] : 0;
    const time = finite(ctx.time) ? ctx.time : (finite(scene[21]) ? scene[21] : 0);
    const heatT = scene.length > 50 && finite(scene[50]) ? clamp(scene[50], 0, 1) : 0;
    const danger = scene.length > 53 && finite(scene[53]) ? clamp(scene[53], 0, 1) : 0;
    const tier = qualityTier(ctx.quality);
    const camPos = ctx.camPos || [px, A.terrainHeight(px, py) + 4.4, py + 8.5];
    if (!ctx.view || !ctx.proj) return;

    const cellX = Math.floor(px / 6), cellY = Math.floor(py / 6);
    if (cellX !== builtCellX || cellY !== builtCellY || tier !== builtTier) {
      rebuild(px, py, tier);
      builtCellX = cellX; builtCellY = cellY; builtTier = tier;
    }
    const atmo = A.atmosphere(py, time);

    const prevVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    const prevBlend = gl.isEnabled(gl.BLEND);
    const prevDepthTest = gl.isEnabled(gl.DEPTH_TEST);
    const prevCull = gl.isEnabled(gl.CULL_FACE);
    const prevDepthMask = gl.getParameter(gl.DEPTH_WRITEMASK);
    const prevPolyOff = gl.isEnabled(gl.POLYGON_OFFSET_FILL);
    const prevBlendSrc = gl.getParameter(gl.BLEND_SRC_RGB);
    const prevBlendDst = gl.getParameter(gl.BLEND_DST_RGB);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);

    // --- decals: normal alpha, then additive heat glow ---
    gl.useProgram(decalProg);
    gl.uniformMatrix4fv(uDecal.uView, false, ctx.view);
    gl.uniformMatrix4fv(uDecal.uProj, false, ctx.proj);
    gl.uniform1f(uDecal.uTime, time);
    gl.uniform3fv(uDecal.uCamPos, camPos);
    gl.uniform3fv(uDecal.uFogColor, atmo.fog);
    gl.uniform1f(uDecal.uFogDensity, atmo.density);
    gl.uniform1f(uDecal.uHeatT, heatT);
    gl.uniform1f(uDecal.uDanger, danger);
    gl.bindVertexArray(decalVao);
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(-1, -2);
    if (decalRanges.normalCount > 0) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.TRIANGLES, decalRanges.normalStart, decalRanges.normalCount);
    }
    if (decalRanges.heatCount > 0) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.drawArrays(gl.TRIANGLES, decalRanges.heatStart, decalRanges.heatCount);
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.depthMask(true);

    // --- solids: thorn bushes, then falling rocks ---
    gl.useProgram(solidProg);
    gl.uniformMatrix4fv(uSolid.uView, false, ctx.view);
    gl.uniformMatrix4fv(uSolid.uProj, false, ctx.proj);
    gl.uniform1f(uSolid.uTime, time);
    gl.uniform3fv(uSolid.uCamPos, camPos);
    gl.uniform3fv(uSolid.uSunDir, A.sun);
    gl.uniform3fv(uSolid.uFogColor, atmo.fog);
    gl.uniform1f(uSolid.uFogDensity, atmo.density);
    gl.disable(gl.BLEND);

    const uploadInstances = (list) => {
      const n = Math.min(list.length, INST_CAP);
      for (let i = 0; i < n; i++) {
        const o = i * 8, s = list[i];
        instData[o] = s[0]; instData[o + 1] = s[1]; instData[o + 2] = s[2];
        instData[o + 3] = s[3]; instData[o + 4] = s[4]; instData[o + 5] = s[5];
        instData[o + 6] = s[6]; instData[o + 7] = 0;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, instData.subarray(0, n * 8));
      return n;
    };

    if (bushInstances.length > 0) {
      const n = uploadInstances(bushInstances);
      gl.bindVertexArray(bush.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, bush.verts, n);
    }
    // Rocks: looming during warn, accelerating fall, sink after impact.
    const rockInstances = [];
    for (let k = 0; k < 6; k++) {
      const s = rockSite(k, A.riverX);
      if (Math.hypot(s.cx - px, s.cy - py) > QUALITY[tier].radius + 4) continue;
      const lt = rockLocalT(time, k);
      const groundY = A.terrainHeight(s.cx, s.cy);
      let h = -1, scale = 1.15;
      if (lt >= 7.0 && lt < 8.45) {
        const p = (lt - 7.0) / 1.45;
        h = 10.5 - 1.5 * p + Math.sin(time * 31 + k) * 0.05 * p; // trembling loom
        scale = 0.7 + 0.45 * p;
      } else if (lt >= 8.45) {
        const p = (lt - 8.45) / 0.55;
        h = 9.0 * (1 - p) * (1 - p) + 0.55 * p;
      } else if (lt < 0.9) {
        h = 0.55 - lt * 0.55;
        scale = 1.15 * (1 - lt / 0.9) + 0.15;
      }
      if (h >= 0) {
        rockInstances.push([s.cx, groundY + h, s.cy, scale, k * 1.7 + lt * 0.6, 0.5, 10 + k]);
      }
    }
    if (rockInstances.length > 0) {
      const n = uploadInstances(rockInstances);
      gl.bindVertexArray(rock.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, rock.verts, n);
    }

    gl.bindVertexArray(prevVao);
    if (prevBlend) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
    gl.blendFunc(prevBlendSrc, prevBlendDst);
    if (prevDepthTest) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST);
    if (prevCull) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE);
    gl.depthMask(prevDepthMask);
    if (prevPolyOff) gl.enable(gl.POLYGON_OFFSET_FILL);
  }

  function dispose() {
    gl.deleteProgram(decalProg);
    gl.deleteProgram(solidProg);
    gl.deleteVertexArray(decalVao);
    gl.deleteVertexArray(bush.vao);
    gl.deleteVertexArray(rock.vao);
    gl.deleteBuffer(decalBuf);
    gl.deleteBuffer(instBuf);
    for (const b of [...bush.buffers, ...rock.buffers]) gl.deleteBuffer(b);
  }

  return { draw, dispose };
}

export default createHazards;

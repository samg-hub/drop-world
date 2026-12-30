// Drop World — WebGL2 props + particles (Worker D).
//
// export createProps(gl, C) -> { draw(ctx), counts(), dispose() }
//   ctx = { scene, view, proj, camPos, time, quality }
//     scene : Float32Array(40) per GL-CONTRACT (0 x, 1 y, 18 zone, 19 state,
//             20 state_t, 21 time_s, 24 splash_t)
//     view/proj : column-major mat4 arrays; camPos : [X, Y-up, Z] world
//             (X = game x, Z = game y, Y = up)
//     quality : 'low'|'medium'|'high' or 0|1|2 (fraction 0..1 also accepted)
//   C (web/gl/common.js) is assumed to provide:
//     mat4, riverX(y), zoneAt(y), terrainHeight(x,y),
//     compileProgram(gl, vs, fs), SUN_DIR [x,y,z], atmosphereAt(y)/fogColor
//   Every one of those is adapted defensively: if a helper is missing, has a
//   different signature, or throws, a contract-faithful local fallback is
//   used instead, so this module also runs standalone.
//
// Rendering: 10 procedural low-poly archetypes (pine, round tree, bush,
// grass, flower, cactus, rock, palm, shell+starfish, reed), each ONE
// instanced draw; + 1 instanced blob-shadow draw + 1 ambient-particle draw
// + 1 burst-particle draw (splash / ending fountain) = <= 13 draw calls,
// fewer when a type has no instances in range. Instance buffers are rebuilt
// only when the camera crosses into a new 6 m placement cell (or quality
// changes). Placement is a deterministic per-cell hash: the same cell always
// yields the same props, at any quality (lower quality = nested subset).
// Props avoid the river corridor |x-riverX(y)| < 5.5, the 5 puddles and the
// 36 dew spots. Sway, edge-of-range shrink (pop hiding), fog, particle
// motion are all in the vertex shaders; no per-frame allocations in draw().

// ---------------------------------------------------------------- adapters
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

function fallbackRiverX(y) { return 18 * Math.sin(y * 0.018) + 10 * Math.sin(y * 0.007 + 1.7); }
function fallbackZoneAt(y) {
  return y > -60 ? 0 : y > -140 ? 1 : y > -220 ? 2 : y > -300 ? 3 : y > -345 ? 4 : 5;
}
// Contract-shaped stand-in height, used only if common.js has no height fn.
function fallbackHeight(x, y) {
  const d = Math.abs(x - fallbackRiverX(y));
  let h = 0.55 * Math.sin(x * 0.11 + y * 0.05) + 0.4 * Math.sin(y * 0.13 - x * 0.04);
  const zone = fallbackZoneAt(y);
  if (zone === 3) h *= 2.4;
  if (zone === 2) h *= 1.4;
  h *= clamp((d - 4) / 6, 0, 1);                       // flat near river
  const side = Math.max(0, Math.abs(x) - 35);
  h += side * side * 0.012;                             // rising valley sides
  if (y < -340) h -= (-340 - y) * 0.16;                 // beach / sea slope
  return h;
}

function makeAdapters(C) {
  C = C || {};
  const dead = {}; // helpers that threw once -> permanent fallback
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
  const zoneAt = wrap('zoneAt', C.zoneAt || C.zone_at, fallbackZoneAt,
    (v) => finite(v) && v >= 0 && v <= 5);
  const terrainHeight = wrap('terrainHeight',
    C.terrainHeight || C.heightAt || C.terrainH || C.height,
    fallbackHeight, finite);

  let sun = [-0.45, 0.78, -0.38];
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
  // Returns {fog:[r,g,b], density} — prefers common.js atmosphereAt(gameY)
  // (exp2 density ~0.004-0.006, matching terrain), then fogColorAt, then a
  // plain fogColor array/fn, then the local zone palette.
  function atmosphere(zone, gameY, time) {
    try {
      if (typeof C.atmosphereAt === 'function') {
        const a = C.atmosphereAt(gameY, atmoScratch, time) || atmoScratch;
        if (a.fog && finite(a.fog[0]) && finite(a.density) && a.density > 0) {
          return { fog: a.fog, density: a.density };
        }
      }
      if (typeof C.fogColorAt === 'function') {
        const v = C.fogColorAt(gameY, [0, 0, 0], time);
        if (v && finite(v[0]) && finite(v[1]) && finite(v[2])) return { fog: v, density: 0.0052 };
      }
      const f = C.fogColor || C.FOG_COLOR || C.fog;
      const v = typeof f === 'function' ? (f(zone) ?? f()) : f;
      if (v && finite(v[0]) && finite(v[1]) && finite(v[2])) return { fog: v, density: 0.0052 };
      if (v && finite(v.r) && finite(v.g) && finite(v.b)) return { fog: [v.r, v.g, v.b], density: 0.0052 };
    } catch (e) { /* fall through to palette */ }
    return { fog: zoneFog[clamp(zone | 0, 0, 5)], density: 0.0052 };
  }

  function ownCompile(gl, vsSrc, fsSrc) {
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.warn('[props] shader:', gl.getShaderInfoLog(s));
      }
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.warn('[props] link:', gl.getProgramInfoLog(p));
    }
    return p;
  }
  function compileProgram(gl, vsSrc, fsSrc) {
    const fn = C.compileProgram || C.compile;
    if (typeof fn === 'function' && !dead.compile) {
      for (const args of [[gl, vsSrc, fsSrc], [vsSrc, fsSrc]]) {
        try {
          let p = fn(...args);
          if (p && p.program) p = p.program;
          if (p && typeof gl.isProgram === 'function' && gl.isProgram(p) &&
              gl.getProgramParameter(p, gl.LINK_STATUS)) return p;
        } catch (e) { /* try next signature, then own compiler */ }
      }
      dead.compile = true;
    }
    return ownCompile(gl, vsSrc, fsSrc);
  }
  return { riverX, zoneAt, terrainHeight, sun, atmosphere, compileProgram };
}

// ------------------------------------------------------------- hash / rng
function hash2(a, b, salt) {
  let h = (a * 374761393 + b * 668265263 + salt * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function cellRng(cx, cz, salt) {
  let s = (Math.imul(cx, 374761393) ^ Math.imul(cz, 668265263) ^
           Math.imul(salt + 1, 2246822519)) | 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------- geometry builder
// Vertex: pos3, normal3 (flat), color3, sway1. Non-indexed triangles.
const hex = (h) => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function builder() {
  const pos = [], norm = [], col = [], sway = [];
  const B = { pos, norm, col, sway };
  B.tri = (a, b, c, color, sa = 0, sb = sa, sc = sa) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (const [p, s] of [[a, sa], [b, sb], [c, sc]]) {
      pos.push(p[0], p[1], p[2]); norm.push(nx, ny, nz);
      col.push(color[0], color[1], color[2]); sway.push(s);
    }
  };
  B.quad = (a, b, c, d, color, sa = 0, sb = sa, sc = sa, sd = sa) => {
    B.tri(a, b, c, color, sa, sb, sc); B.tri(a, c, d, color, sa, sc, sd);
  };
  // Tapered cylinder between two points; optional alternating segment color.
  B.cyl = (p0, p1, r0, r1, seg, color, colorAlt, s0 = 0, s1 = s0, capTop = false) => {
    const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const dl = Math.hypot(...d) || 1; d[0] /= dl; d[1] /= dl; d[2] /= dl;
    const ref = Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    let u = [d[1] * ref[2] - d[2] * ref[1], d[2] * ref[0] - d[0] * ref[2], d[0] * ref[1] - d[1] * ref[0]];
    const ul = Math.hypot(...u) || 1; u = u.map((v) => v / ul);
    const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
    const ring = (p, r, i) => {
      const a = (i / seg) * Math.PI * 2, ca = Math.cos(a) * r, sa = Math.sin(a) * r;
      return [p[0] + u[0] * ca + v[0] * sa, p[1] + u[1] * ca + v[1] * sa, p[2] + u[2] * ca + v[2] * sa];
    };
    for (let i = 0; i < seg; i++) {
      const c = colorAlt && i % 2 ? colorAlt : color;
      B.quad(ring(p0, r0, i), ring(p0, r0, i + 1), ring(p1, r1, i + 1), ring(p1, r1, i), c, s0, s0, s1, s1);
      if (capTop) B.tri(p1, ring(p1, r1, i + 1), ring(p1, r1, i), c, s1);
    }
  };
  // Low-poly sphere/ellipsoid, flat shaded, optional radial jitter + top tint.
  B.sphere = (cx, cy, cz, rx, ry, rz, seg, rings, color, colorTop, swayV = 0, jitter = 0, seed = 1) => {
    const pt = (i, j) => { // i around, j 0(top)..rings(bottom)
      const phi = (j / rings) * Math.PI, th = ((i % seg) / seg) * Math.PI * 2;
      let r = 1;
      if (jitter && j > 0 && j < rings) r += (hash2(i % seg, j, seed) - 0.5) * 2 * jitter;
      return [cx + Math.sin(phi) * Math.cos(th) * rx * r,
              cy + Math.cos(phi) * ry * (jitter ? 1 + (r - 1) * 0.5 : 1),
              cz + Math.sin(phi) * Math.sin(th) * rz * r];
    };
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < seg; i++) {
        const a = pt(i, j), b = pt(i + 1, j), c = pt(i + 1, j + 1), d = pt(i, j + 1);
        let cc = color;
        if (colorTop) {
          const t = clamp(((a[1] + c[1]) / 2 - cy) / (ry || 1), 0, 1);
          cc = mixc(color, colorTop, t * 0.85);
        }
        if (j === 0) B.tri(a, c, d, cc, swayV);
        else if (j === rings - 1) B.tri(a, b, c, cc, swayV);
        else B.quad(a, b, c, d, cc, swayV);
      }
    }
  };
  // Grass blade / leaf: two triangles with a centre fold.
  B.blade = (x, z, h, w, angle, lean, color, colorTip) => {
    const dx = Math.cos(angle), dz = Math.sin(angle), px = -dz * w, pz = dx * w;
    const baseL = [x + px, 0, z + pz], baseR = [x - px, 0, z - pz];
    const mid = [x + dx * lean * 0.4, h * 0.55, z + dz * lean * 0.4];
    const tip = [x + dx * lean, h, z + dz * lean];
    B.tri(baseL, mid, tip, colorTip || color, 0, 0.5, 1);
    B.tri(baseR, tip, mid, color, 0, 1, 0.5);
  };
  B.octa = (cx, cy, cz, r, color, swayV = 0) => {
    const t = [cx, cy + r, cz], b = [cx, cy - r, cz];
    const ring = [[cx + r, cy, cz], [cx, cy, cz + r], [cx - r, cy, cz], [cx, cy, cz - r]];
    for (let i = 0; i < 4; i++) {
      B.tri(t, ring[i], ring[(i + 1) % 4], color, swayV);
      B.tri(b, ring[(i + 1) % 4], ring[i], color, swayV);
    }
  };
  return B;
}

// ------------------------------------------------------------ archetypes
const TRUNK = hex(0x6b4a2f), TRUNK_D = hex(0x54381f);

function pineMesh() {
  const B = builder();
  B.cyl([0, -0.1, 0], [0, 1.7, 0], 0.24, 0.15, 7, TRUNK, TRUNK_D, 0, 0.05);
  const tiers = [ // [baseY, radius, height, color]
    [1.15, 1.75, 2.0, hex(0x1e5c33)], [2.25, 1.42, 1.9, hex(0x256b3a)],
    [3.3, 1.08, 1.8, hex(0x2d7a42)], [4.3, 0.72, 1.9, hex(0x37904c)],
  ];
  tiers.forEach(([y, r, h, c], ti) => {
    const seg = 7, swayB = 0.12 + ti * 0.16;
    const ringPts = [[r, y], [r * 0.8, y + h * 0.36], [r * 0.45, y + h * 0.7], [0.03, y + h]];
    for (let band = 0; band < 3; band++) {
      const [r0, y0] = ringPts[band], [r1, y1] = ringPts[band + 1];
      const cc = mixc(c, hex(0x54b364), band * 0.16);
      for (let i = 0; i < seg; i++) {
        const pt = (rr, yy, ii) => {
          const a = ((ii % seg) / seg) * Math.PI * 2 + ti * 0.4;
          const jr = rr * (1 + (hash2(ii % seg, ti * 3 + band, 7) - 0.5) * 0.16);
          return [Math.cos(a) * jr, yy, Math.sin(a) * jr];
        };
        B.quad(pt(r0, y0, i), pt(r0, y0, i + 1), pt(r1, y1, i + 1), pt(r1, y1, i),
          cc, swayB + band * 0.1, swayB + band * 0.1, swayB + (band + 1) * 0.1, swayB + (band + 1) * 0.1);
      }
    }
  });
  return B;
}

function roundTreeMesh() {
  const B = builder();
  B.cyl([0, -0.1, 0], [0.08, 2.1, 0], 0.3, 0.19, 7, TRUNK, TRUNK_D, 0, 0.06);
  B.cyl([0.05, 1.7, 0], [-0.85, 2.9, 0.25], 0.13, 0.07, 5, TRUNK, null, 0.05, 0.18);
  B.cyl([0.08, 1.9, 0], [0.9, 3.05, -0.2], 0.12, 0.07, 5, TRUNK, null, 0.05, 0.18);
  const leaf = hex(0x3d8a3a), leafTop = hex(0x74c254);
  B.sphere(0, 3.55, 0, 1.62, 1.35, 1.55, 7, 4, leaf, leafTop, 0.22, 0.1, 3);
  B.sphere(-1.05, 2.95, 0.3, 1.0, 0.85, 0.95, 6, 4, mixc(leaf, hex(0x2c6e30), 0.4), leafTop, 0.26, 0.1, 4);
  B.sphere(1.05, 3.15, -0.25, 1.05, 0.9, 1.0, 6, 4, mixc(leaf, hex(0x55a844), 0.35), leafTop, 0.26, 0.1, 5);
  return B;
}

function bushMesh() {
  const B = builder();
  const leaf = hex(0x35793a), top = hex(0x69b84e);
  B.sphere(0, 0.52, 0, 0.78, 0.58, 0.72, 6, 3, leaf, top, 0.3, 0.12, 11);
  B.sphere(0.52, 0.38, 0.28, 0.5, 0.4, 0.46, 6, 3, mixc(leaf, top, 0.25), top, 0.36, 0.12, 12);
  B.sphere(-0.5, 0.34, -0.22, 0.44, 0.36, 0.42, 6, 3, mixc(leaf, hex(0x265c2c), 0.35), top, 0.36, 0.12, 13);
  const berry = hex(0xd94f6a);
  [[0.35, 0.85, 0.45], [-0.45, 0.72, 0.4], [0.05, 1.02, -0.35], [0.72, 0.55, -0.1]]
    .forEach((p) => B.octa(p[0], p[1], p[2], 0.055, berry, 0.4));
  return B;
}

function grassMesh() {
  const B = builder();
  const greens = [hex(0x4da344), hex(0x63b84e), hex(0x3c8f3e), hex(0x86c95a)];
  for (let i = 0; i < 9; i++) {
    const a = hash2(i, 1, 21) * Math.PI * 2, r = hash2(i, 2, 21) * 0.34;
    B.blade(Math.cos(a) * r, Math.sin(a) * r,
      0.55 + hash2(i, 3, 21) * 0.55, 0.075, a + hash2(i, 4, 21),
      0.16 + hash2(i, 5, 21) * 0.3, greens[i % 4], hex(0xa8dd72));
  }
  return B;
}

function flowerMesh() {
  const B = builder();
  const stem = hex(0x3f8a3c);
  B.cyl([0, 0, 0], [0.04, 0.58, 0], 0.028, 0.02, 5, stem, null, 0, 0.7);
  B.blade(0, 0, 0.3, 0.07, 0.6, 0.24, stem, hex(0x63b84e));
  B.blade(0, 0, 0.24, 0.06, 3.6, 0.2, stem, hex(0x63b84e));
  const petal = hex(0xf28bb4), petalAlt = hex(0xf7b1cd);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
    const inner = [0.04 + dx * 0.05, 0.62, dz * 0.05];
    const outer = [0.04 + dx * 0.3, 0.56, dz * 0.3];
    const left = [0.04 + dx * 0.17 - dz * 0.1, 0.63, dz * 0.17 + dx * 0.1];
    const right = [0.04 + dx * 0.17 + dz * 0.1, 0.63, dz * 0.17 - dx * 0.1];
    B.quad(inner, left, outer, right, i % 2 ? petalAlt : petal, 0.85);
  }
  B.sphere(0.04, 0.64, 0, 0.095, 0.075, 0.095, 6, 3, hex(0xffc93e), hex(0xffe27a), 0.85);
  return B;
}

function cactusMesh() {
  const B = builder();
  const green = hex(0x3e8a52), greenAlt = hex(0x357a46), top = hex(0x5cab6a);
  B.cyl([0, -0.05, 0], [0, 2.25, 0], 0.36, 0.32, 8, green, greenAlt, 0, 0.1);
  B.sphere(0, 2.25, 0, 0.32, 0.3, 0.32, 8, 3, green, top, 0.12);
  const arm = (side, y, h) => {
    B.cyl([side * 0.3, y, 0], [side * 0.78, y + 0.08, 0], 0.17, 0.16, 6, green, greenAlt, 0.05, 0.08);
    B.cyl([side * 0.78, y, 0], [side * 0.78, y + h, 0], 0.17, 0.15, 6, green, greenAlt, 0.08, 0.14);
    B.sphere(side * 0.78, y + h, 0, 0.15, 0.14, 0.15, 6, 3, green, top, 0.15);
  };
  arm(1, 1.15, 0.95); arm(-1, 1.5, 0.7);
  B.octa(0, 2.62, 0, 0.11, hex(0xf27ba7), 0.16);
  B.octa(0, 2.68, 0, 0.05, hex(0xffd23e), 0.16);
  return B;
}

function rockMesh() {
  const B = builder();
  // Warm-grey boulder, mossy top (tint shifts it to sandstone in the desert).
  B.sphere(0, 0.42, 0, 1.0, 0.78, 0.86, 8, 5, hex(0x8a8578), hex(0x6f9a52), 0, 0.22, 31);
  B.sphere(0.72, 0.2, 0.42, 0.42, 0.32, 0.38, 6, 4, hex(0x7d786c), hex(0x8a8578), 0, 0.2, 32);
  return B;
}

function palmMesh() {
  const B = builder();
  const trunkC = hex(0x9a7a52), trunkAlt = hex(0x82643f);
  let p = [0, -0.1, 0];
  for (let i = 0; i < 4; i++) {
    const q = [0.16 * (i + 1) * (i + 1) * 0.32, 1.25 * (i + 1), 0.05 * i];
    B.cyl(p, q, 0.26 - i * 0.03, 0.23 - i * 0.03, 7, trunkC, trunkAlt, i * 0.04, (i + 1) * 0.04);
    p = q;
  }
  const crown = p, leaf = hex(0x3f9e4d), leafAlt = hex(0x2f843e);
  for (let f = 0; f < 8; f++) {
    const a = (f / 8) * Math.PI * 2 + 0.35, dx = Math.cos(a), dz = Math.sin(a);
    const L = 2.25 + (f % 3) * 0.3;
    let prevL = null, prevR = null;
    for (let s = 0; s <= 3; s++) {
      const t = s / 3;
      const cx = crown[0] + dx * L * t, cz = crown[2] + dz * L * t;
      const cy = crown[1] + 0.8 * t - 1.45 * t * t;
      const w = 0.52 * (1 - t * 0.8) + 0.03;
      const curL = [cx - dz * w, cy, cz + dx * w], curR = [cx + dz * w, cy, cz - dx * w];
      if (prevL) {
        B.quad(prevL, prevR, curR, curL, s % 2 ? leafAlt : leaf,
          0.25 + (t - 1 / 3) * 0.75, 0.25 + (t - 1 / 3) * 0.75, 0.25 + t * 0.75, 0.25 + t * 0.75);
      }
      prevL = curL; prevR = curR;
    }
  }
  [[0.22, -0.28, 0.1], [-0.18, -0.3, 0.22], [0.02, -0.34, -0.24]].forEach((o) =>
    B.sphere(crown[0] + o[0], crown[1] + o[1], crown[2] + o[2], 0.17, 0.17, 0.17, 6, 3,
      hex(0x7a5a34), hex(0x96703f), 0.2));
  return B;
}

function shellStarMesh() {
  const B = builder();
  // Starfish: five flattened tapered arms + centre.
  const star = hex(0xf08a4b), starTop = hex(0xf7b267);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
    const tip = [dx * 0.46, 0.045, dz * 0.46];
    const bl = [-dz * 0.15, 0.01, dx * 0.15], br = [dz * 0.15, 0.01, -dx * 0.15];
    const mid = [dx * 0.16, 0.13, dz * 0.16];
    B.tri(bl, mid, tip, star); B.tri(br, tip, mid, starTop);
    B.tri([0, 0.14, 0], bl, mid, starTop); B.tri([0, 0.14, 0], mid, br, star);
  }
  B.sphere(0, 0.07, 0, 0.16, 0.09, 0.16, 6, 3, star, starTop);
  // Scallop shell beside it: ribbed fan, cream/pink.
  const ox = 0.62, oz = 0.3, hinge = [ox, 0.03, oz];
  for (let i = 0; i < 6; i++) {
    const a0 = -1.15 + (i / 6) * 2.3, a1 = -1.15 + ((i + 1) / 6) * 2.3;
    const p0 = [ox + Math.sin(a0) * 0.36, 0.05 + Math.cos(a0 * 1.4) * 0.05, oz - Math.cos(a0) * 0.36];
    const p1 = [ox + Math.sin(a1) * 0.36, 0.05 + Math.cos(a1 * 1.4) * 0.05, oz - Math.cos(a1) * 0.36];
    B.tri(hinge, p1, p0, i % 2 ? hex(0xf6d9c8) : hex(0xefa8b8));
  }
  return B;
}

function reedMesh() {
  const B = builder();
  const stem = hex(0x4a9450), stemAlt = hex(0x6db35e);
  for (let i = 0; i < 5; i++) {
    const a = hash2(i, 1, 41) * Math.PI * 2, r = 0.1 + hash2(i, 2, 41) * 0.24;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const h = 1.25 + hash2(i, 3, 41) * 0.65, lean = (hash2(i, 4, 41) - 0.5) * 0.3;
    B.cyl([x, -0.05, z], [x + lean, h, z + lean * 0.5], 0.032, 0.018, 5,
      i % 2 ? stemAlt : stem, null, 0, 0.9);
    if (i < 2) { // cattail head
      B.cyl([x + lean * 0.82, h - 0.34, z + lean * 0.41],
            [x + lean * 0.97, h - 0.02, z + lean * 0.48],
            0.07, 0.062, 6, hex(0x7a4a26), hex(0x8f5a30), 0.75, 0.95, true);
    }
  }
  for (let i = 0; i < 4; i++) {
    const a = hash2(i, 7, 41) * Math.PI * 2;
    B.blade(Math.cos(a) * 0.2, Math.sin(a) * 0.2, 0.75 + hash2(i, 8, 41) * 0.4,
      0.05, a, 0.3, stem, stemAlt);
  }
  return B;
}

function shadowDiscMesh() {
  const B = builder(), seg = 14, c = [0, 0, 0];
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    B.tri(c, [Math.cos(a1), 0, Math.sin(a1)], [Math.cos(a0), 0, Math.sin(a0)], [0, 0, 0]);
  }
  return B;
}

// ---------------------------------------------------------------- shaders
const PROP_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec3 aColor;
layout(location=3) in float aSway;
layout(location=4) in vec3 iPos;
layout(location=5) in vec4 iData; // scale, rotY, tint(-1 cool..1 dry), phase
uniform mat4 uView; uniform mat4 uProj;
uniform vec3 uCamPos; uniform float uTime; uniform float uCullR;
out vec3 vColor; out vec3 vNorm; out vec3 vWorld;
void main(){
  float d = distance(iPos.xz, uCamPos.xz);
  float shrink = (1.0 - smoothstep(uCullR - 15.0, uCullR, d)) * smoothstep(0.5, 2.8, d);
  float scale = iData.x * max(shrink, 0.0001);
  float c = cos(iData.y), s = sin(iData.y);
  vec3 p = aPos * scale;
  p = vec3(p.x * c - p.z * s, p.y, p.x * s + p.z * c);
  vec3 n = vec3(aNorm.x * c - aNorm.z * s, aNorm.y, aNorm.x * s + aNorm.z * c);
  float swayAmt = aSway * scale * 0.055 * shrink;
  float ph = iData.w + iPos.x * 0.16 + iPos.z * 0.12;
  p.x += (sin(uTime * 1.35 + ph) + 0.45 * sin(uTime * 2.4 + ph * 1.7)) * swayAmt;
  p.z += cos(uTime * 1.1 + ph * 1.3) * swayAmt * 0.6;
  vec3 world = iPos + p;
  vWorld = world; vNorm = n;
  vec3 col = aColor;
  float warm = max(iData.z, 0.0), cool = max(-iData.z, 0.0);
  col = mix(col, vec3(col.r * 1.3 + 0.10, col.g * 0.92, col.b * 0.45), warm * 0.62);
  col = mix(col, vec3(col.r * 0.75, col.g * 1.05, col.b * 1.1), cool * 0.4);
  col *= 0.88 + 0.24 * fract(iData.w * 0.731);
  vColor = col;
  gl_Position = uProj * uView * vec4(world, 1.0);
}`;

const PROP_FS = `#version 300 es
precision highp float;
in vec3 vColor; in vec3 vNorm; in vec3 vWorld;
uniform vec3 uSunDir; uniform vec3 uFogColor; uniform vec3 uCamPos;
uniform float uFogDensity;
out vec4 fragColor;
void main(){
  vec3 N = normalize(vNorm);
  if (!gl_FrontFacing) N = -N;
  float wrap = clamp((dot(N, uSunDir) + 0.45) / 1.45, 0.0, 1.0);
  float diff = pow(wrap, 1.6);
  float hemi = 0.5 + 0.5 * N.y;
  vec3 col = vColor * (0.34 + 0.30 * hemi + 0.72 * diff);
  vec3 V = normalize(uCamPos - vWorld);
  float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  col += rim * vec3(0.10, 0.14, 0.16);
  float dist = distance(uCamPos, vWorld);
  float fogF = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  col = mix(col, uFogColor, fogF);
  fragColor = vec4(col, 1.0);
}`;

const SHADOW_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=4) in vec3 iPos;
layout(location=5) in vec4 iData; // radiusX, radiusZ, alpha, rotY
uniform mat4 uView; uniform mat4 uProj;
uniform vec3 uCamPos; uniform float uCullR;
out vec2 vLocal; out float vAlpha; out vec3 vWorld;
void main(){
  float d = distance(iPos.xz, uCamPos.xz);
  float shrink = (1.0 - smoothstep(uCullR - 15.0, uCullR, d)) * smoothstep(0.5, 2.8, d);
  float c = cos(iData.w), s = sin(iData.w);
  vec2 p = aPos.xz * iData.xy * shrink;
  p = vec2(p.x * c - p.y * s, p.x * s + p.y * c);
  vec3 world = vec3(iPos.x + p.x, iPos.y, iPos.z + p.y);
  vLocal = aPos.xz; vAlpha = iData.z * shrink; vWorld = world;
  gl_Position = uProj * uView * vec4(world, 1.0);
}`;

const SHADOW_FS = `#version 300 es
precision highp float;
in vec2 vLocal; in float vAlpha; in vec3 vWorld;
uniform vec3 uFogColor; uniform vec3 uCamPos; uniform float uFogDensity;
out vec4 fragColor;
void main(){
  float r = length(vLocal);
  float dist = distance(uCamPos, vWorld);
  float fogF = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  float a = vAlpha * (1.0 - smoothstep(0.3, 1.0, r)) * (1.0 - fogF * 0.75);
  if (a < 0.004) discard;
  vec3 col = mix(vec3(0.04, 0.08, 0.06), uFogColor, fogF);
  fragColor = vec4(col, a);
}`;

const PARTICLE_VS = `#version 300 es
layout(location=0) in vec4 aSeed; // 4 deterministic randoms in [0,1)
uniform mat4 uView; uniform mat4 uProj;
uniform vec3 uCamPos; uniform float uTime;
uniform float uMode;      // 0 ambient, 1 splash, 2 celebration fountain
uniform vec3 uOrigin;     // burst origin (player, world)
uniform float uBurstT;    // splash progress 0..1 (mode 1)
uniform float uIntensity; // burst alpha scale
uniform vec3 uColorA; uniform vec3 uColorB;
uniform vec2 uWind; uniform float uFall; uniform float uSize;
uniform float uAlpha; uniform float uTwinkle; uniform float uFlutter;
uniform vec3 uBox; uniform float uViewportH; uniform float uProjF;
out vec3 vColor; out float vAlpha;
vec3 palette(float t){
  vec3 c1 = vec3(0.35, 0.75, 1.0), c2 = vec3(0.45, 1.0, 0.9);
  vec3 c3 = vec3(1.0, 0.55, 0.8), c4 = vec3(1.0, 0.82, 0.3);
  if (t < 0.25) return c1;
  if (t < 0.5) return c2;
  if (t < 0.75) return c3;
  return c4;
}
void main(){
  vec3 world; vec3 col; float alpha; float size = uSize;
  if (uMode < 0.5) {
    // Ambient: world-wrapped box around the camera, GPU drift + fall.
    vec3 base = aSeed.xyz * uBox;
    vec2 drift = uWind * uTime * (0.55 + aSeed.w * 0.8);
    vec2 xz = mod(base.xz + drift - uCamPos.xz, uBox.xz) - uBox.xz * 0.5;
    float yy = mod(base.y - uFall * uTime * (0.7 + aSeed.w * 0.6), uBox.y);
    world = vec3(uCamPos.x + xz.x, uCamPos.y - uBox.y * 0.34 + yy, uCamPos.z + xz.y);
    world.x += sin(uTime * (0.9 + aSeed.w) + aSeed.x * 40.0) * uFlutter;
    world.z += cos(uTime * (0.7 + aSeed.w) + aSeed.z * 40.0) * uFlutter;
    col = mix(uColorA, uColorB, aSeed.w);
    float edge = max(abs(xz.x) / (uBox.x * 0.5), abs(xz.y) / (uBox.z * 0.5));
    alpha = uAlpha * (1.0 - smoothstep(0.7, 1.0, edge));
    alpha *= smoothstep(0.7, 2.4, distance(world, uCamPos));
    float tw = 0.5 + 0.5 * sin(uTime * (2.0 + aSeed.w * 3.0) + aSeed.x * 80.0);
    alpha *= mix(1.0, 0.25 + 0.75 * tw * tw, uTwinkle);
    size *= 0.7 + aSeed.y * 0.7;
  } else if (uMode < 1.5) {
    // Splash burst: single ballistic arc driven by splash progress.
    float p = clamp((uBurstT - aSeed.w * 0.18) / 0.82, 0.0, 1.0);
    float t = p * 0.55;
    float ang = aSeed.x * 6.28318;
    float radial = 0.5 + aSeed.y * 2.0;
    float vy = 2.0 + aSeed.z * 2.8 + step(0.85, aSeed.w) * 1.2;
    world = uOrigin + vec3(cos(ang) * radial * t,
                           vy * t - 4.9 * t * t,
                           sin(ang) * radial * t);
    col = mix(vec3(1.0), vec3(0.45, 0.8, 1.0), aSeed.y);
    alpha = uIntensity * 0.8 * (1.0 - p) * smoothstep(0.0, 0.06, p + 0.001);
    size = 0.032 + aSeed.z * 0.04;
  } else {
    // Ending celebration: five looping fountains around the droplet.
    float cycle = fract(uTime * 0.36 + aSeed.x);
    float t = cycle * 1.35;
    float fi = floor(aSeed.w * 5.0);
    float fang = fi / 5.0 * 6.28318 + 0.6;
    vec3 org = uOrigin + vec3(cos(fang) * 2.1, 0.0, sin(fang) * 2.1);
    float ang = aSeed.y * 6.28318;
    float radial = 0.3 + aSeed.z * 1.5;
    float vy = 3.9 + aSeed.y * 2.1;
    world = org + vec3(cos(ang) * radial * t,
                       vy * t - 3.3 * t * t,
                       sin(ang) * radial * t);
    world.x += sin(uTime * 2.0 + aSeed.x * 60.0) * 0.08 * cycle;
    col = palette(fract(aSeed.w * 7.31));
    alpha = uIntensity * 0.85 * sin(3.14159 * cycle);
    size = 0.04 + aSeed.z * 0.045;
  }
  vColor = col; vAlpha = alpha;
  vec4 mv = uView * vec4(world, 1.0);
  gl_Position = uProj * mv;
  float px = size * uProjF * uViewportH * 0.5 / max(-mv.z, 0.1);
  gl_PointSize = clamp(px, 1.0, 30.0);
  if (alpha < 0.004 || mv.z > -0.1) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const PARTICLE_FS = `#version 300 es
precision highp float;
in vec3 vColor; in float vAlpha;
uniform float uShape; // 0 soft disc, 1 diamond (leaves)
out vec4 fragColor;
void main(){
  vec2 pc = gl_PointCoord - 0.5;
  float d = uShape > 0.5 ? (abs(pc.x) + abs(pc.y)) : length(pc);
  float a = vAlpha * (1.0 - smoothstep(0.14, 0.5, d));
  if (a < 0.004) discard;
  fragColor = vec4(vColor, a);
}`;

// ------------------------------------------------------------- placement
// density/tint indexed by zone [plain, desert, forest, hills, beach, sea]:
// expected instances per 6x6 m cell. tint: +1 dry/warm, -1 lush/cool.
const TYPES = [
  { name: 'pine',  make: pineMesh,      cap: 1100, scale: [0.8, 1.35],  shadow: 1.9,  sink: 0.06, large: true,
    density: [0.04, 0, 1.15, 0.55, 0, 0],        tint: [0, 0.6, -0.1, 0.1, 0.3, 0.2] },
  { name: 'round', make: roundTreeMesh, cap: 400,  scale: [0.8, 1.25],  shadow: 1.7,  sink: 0.06, large: true,
    density: [0.20, 0.02, 0.28, 0.08, 0.03, 0],  tint: [-0.1, 0.95, -0.15, 0, 0.2, 0.2] },
  { name: 'bush',  make: bushMesh,      cap: 800,  scale: [0.7, 1.45],  shadow: 0.95, sink: 0.04, large: false,
    density: [0.50, 0.20, 0.75, 0.38, 0.12, 0],  tint: [-0.1, 0.9, -0.2, 0, 0.25, 0.2] },
  { name: 'grass', make: grassMesh,     cap: 2200, scale: [1.0, 1.9],   shadow: 0,    sink: 0.02, large: false,
    density: [2.4, 0.45, 1.5, 0.95, 0.45, 0.05], tint: [-0.1, 0.95, -0.2, 0.05, 0.4, 0.2] },
  { name: 'flower', make: flowerMesh,   cap: 850,  scale: [1.15, 1.75], shadow: 0,    sink: 0.02, large: false,
    density: [0.85, 0.04, 0.40, 0.22, 0.08, 0],  tint: [0, 0.3, 0, 0, 0.1, 0] },
  { name: 'cactus', make: cactusMesh,   cap: 300,  scale: [0.75, 1.3],  shadow: 0.85, sink: 0.05, large: true,
    density: [0, 0.24, 0, 0, 0, 0],              tint: [0, 0.25, 0, 0, 0, 0] },
  { name: 'rock',  make: rockMesh,      cap: 900,  scale: [0.5, 1.55],  shadow: 1.05, sink: 0.16, large: false,
    density: [0.10, 0.55, 0.16, 0.85, 0.28, 0.10], tint: [0, 0.85, -0.1, 0.05, 0.45, 0.3] },
  { name: 'palm',  make: palmMesh,      cap: 350,  scale: [0.85, 1.3],  shadow: 1.5,  sink: 0.06, large: true,
    density: [0, 0, 0, 0, 0.30, 0],              tint: [0, 0, 0, 0, 0.1, 0] },
  { name: 'shell', make: shellStarMesh, cap: 800,  scale: [1.05, 1.95], shadow: 0,    sink: 0.01, large: false,
    density: [0, 0, 0, 0, 0.9, 0.4],           tint: [0, 0, 0, 0, 0, 0.1] },
  { name: 'reed',  make: reedMesh,      cap: 200,  scale: [0.8, 1.35],  shadow: 0,    sink: 0.04, large: false,
    density: [0, 0, 0, 0, 0, 0],                 tint: [-0.1, 0.55, -0.15, 0, 0.15, 0.1] },
];
const REED_IDX = TYPES.length - 1;
const REED_CHANCE = [0.55, 0.18, 0.7, 0.5, 0.6, 0.2]; // per 3 m of riverbank
const CELL = 6;
const QUALITY = [ // [cullRadius, densityScale, ambientParticles, burstParticles]
  { radius: 52, density: 0.5, ambient: 320, burst: 300 },
  { radius: 70, density: 0.78, ambient: 600, burst: 420 },
  { radius: 88, density: 1.0, ambient: 950, burst: 540 },
];
const PUDDLE_Y = [-55, -135, -215, -295, -338];
// Ambient particle preset per zone.
const AMBIENT = [
  { a: hex(0xfff3b0), b: hex(0xb8e986), wind: [0.35, 0.12], fall: -0.14, size: 0.055, alpha: 0.5, twinkle: 0.85, flutter: 0.25, shape: 0, additive: true },  // plain pollen
  { a: hex(0xe8c890), b: hex(0xc9a05e), wind: [2.3, 0.55], fall: 0.22, size: 0.09, alpha: 0.34, twinkle: 0.15, flutter: 0.4, shape: 0, additive: false }, // desert dust
  { a: hex(0x7ec850), b: hex(0xe8a83e), wind: [0.5, 0.2], fall: 0.85, size: 0.115, alpha: 0.8, twinkle: 0, flutter: 0.55, shape: 1, additive: false },   // forest leaves
  { a: hex(0xdfeaf5), b: hex(0xa8c8e0), wind: [0.85, 0.1], fall: 0.1, size: 0.09, alpha: 0.17, twinkle: 0.3, flutter: 0.3, shape: 0, additive: true },   // hills mist
  { a: hex(0xffffff), b: hex(0x9fe8f0), wind: [0.9, -0.35], fall: -0.2, size: 0.06, alpha: 0.55, twinkle: 0.9, flutter: 0.3, shape: 0, additive: true }, // beach spray
  { a: hex(0xe8fbff), b: hex(0x7fd8f0), wind: [0.6, -0.2], fall: -0.1, size: 0.06, alpha: 0.6, twinkle: 0.95, flutter: 0.25, shape: 0, additive: true }, // sea sparkle
];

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

// ------------------------------------------------------------------ main
export function createProps(gl, C) {
  const A = makeAdapters(C);
  const propProg = A.compileProgram(gl, PROP_VS, PROP_FS);
  const shadowProg = A.compileProgram(gl, SHADOW_VS, SHADOW_FS);
  const particleProg = A.compileProgram(gl, PARTICLE_VS, PARTICLE_FS);
  const locs = (prog, names) => {
    const o = {};
    for (const n of names) o[n] = gl.getUniformLocation(prog, n);
    return o;
  };
  const uProp = locs(propProg, ['uView', 'uProj', 'uCamPos', 'uTime', 'uCullR', 'uSunDir', 'uFogColor', 'uFogDensity']);
  const uShadow = locs(shadowProg, ['uView', 'uProj', 'uCamPos', 'uCullR', 'uFogColor', 'uFogDensity']);
  const uPart = locs(particleProg, ['uView', 'uProj', 'uCamPos', 'uTime', 'uMode', 'uOrigin',
    'uBurstT', 'uIntensity', 'uColorA', 'uColorB', 'uWind', 'uFall', 'uSize', 'uAlpha',
    'uTwinkle', 'uFlutter', 'uBox', 'uViewportH', 'uProjF', 'uShape']);

  // Dew / puddle keep-out spots (contract formulas).
  const dewSpots = [];
  for (let k = 0; k < 36; k++) {
    const y = -12 - 9.5 * k;
    dewSpots.push([A.riverX(y) + (k % 2 === 0 ? 1 : -1) * (3 + (k % 4)), y]);
  }
  const puddleSpots = PUDDLE_Y.map((y) => [A.riverX(y), y]);

  function makeInstanced(mesh, cap) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = (data, itemSize, location, divisor) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, itemSize, gl.FLOAT, false, 0, 0);
      if (divisor) gl.vertexAttribDivisor(location, divisor);
      return b;
    };
    const buffers = [
      buf(new Float32Array(mesh.pos), 3, 0, 0),
      buf(new Float32Array(mesh.norm), 3, 1, 0),
      buf(new Float32Array(mesh.col), 3, 2, 0),
      buf(new Float32Array(mesh.sway), 1, 3, 0),
    ];
    const instBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, cap * 7 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 3, gl.FLOAT, false, 28, 0);
    gl.vertexAttribDivisor(4, 1);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 4, gl.FLOAT, false, 28, 12);
    gl.vertexAttribDivisor(5, 1);
    gl.bindVertexArray(null);
    return {
      vao, instBuf, buffers, cap,
      verts: mesh.pos.length / 3,
      data: new Float32Array(cap * 7), count: 0, overflow: 0,
    };
  }

  const layers = TYPES.map((t) => ({ def: t, ...makeInstanced(t.make(), t.cap) }));
  const shadowLayer = makeInstanced(shadowDiscMesh(), 2600);

  // Particle seeds (shared by ambient + burst; burst uses a prefix).
  const particleCap = 950;
  const seeds = new Float32Array(particleCap * 4);
  for (let i = 0; i < particleCap; i++) {
    seeds[i * 4] = hash2(i, 1, 99); seeds[i * 4 + 1] = hash2(i, 2, 99);
    seeds[i * 4 + 2] = hash2(i, 3, 99); seeds[i * 4 + 3] = hash2(i, 4, 99);
  }
  const particleVao = gl.createVertexArray();
  gl.bindVertexArray(particleVao);
  const seedBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
  gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  let builtCellX = null, builtCellZ = null, builtTier = -1;
  let rebuilds = 0, lastDrawCalls = 0, curTier = 2, curRadius = QUALITY[2].radius;
  const shadowRot = Math.atan2(A.sun[2], A.sun[0]);

  function keepOut(x, z, riverClear) {
    if (Math.abs(x - A.riverX(z)) < riverClear) return true;
    for (const [px, py] of puddleSpots) {
      const dx = x - px, dz = z - py;
      if (dx * dx + dz * dz < 27) return true; // radius ~5.2
    }
    if (z < 2 && z > -352) {
      const k0 = Math.round((-12 - z) / 9.5);
      for (let k = k0 - 1; k <= k0 + 1; k++) {
        if (k < 0 || k > 35) continue;
        const dx = x - dewSpots[k][0], dz = z - dewSpots[k][1];
        if (dx * dx + dz * dz < 2.6) return true; // radius ~1.6
      }
    }
    return false;
  }

  function pushInstance(layer, x, y, z, scale, rot, tint, phase) {
    if (layer.count >= layer.cap) { layer.overflow++; return; }
    const o = layer.count * 7, d = layer.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = z;
    d[o + 3] = scale; d[o + 4] = rot; d[o + 5] = tint; d[o + 6] = phase;
    layer.count++;
  }

  function place(layer, x, z, scale, rot, tint, phase, centerX, centerZ) {
    const def = layer.def;
    const h = A.terrainHeight(x, z);
    if (def.large || def.name === 'rock') {
      const sx = (A.terrainHeight(x + 1.3, z) - A.terrainHeight(x - 1.3, z)) / 2.6;
      const sz = (A.terrainHeight(x, z + 1.3) - A.terrainHeight(x, z - 1.3)) / 2.6;
      const slope = Math.hypot(sx, sz);
      if (slope > (def.large ? 1.05 : 1.7)) return;
    }
    pushInstance(layer, x, h - def.sink * scale, z, scale, rot, tint, phase);
    if (def.shadow > 0) {
      const off = def.shadow * scale * 0.42;
      pushInstance(shadowLayer,
        x - A.sun[0] * off, h + 0.07, z - A.sun[2] * off,
        def.shadow * scale * 1.18, shadowRot, 0, 0);
      // shadow iData is (radiusX, radiusZ, alpha, rot): patch the slot just
      // written (pushInstance wrote scale/rot/tint/phase into those fields).
      if (shadowLayer.count > 0) {
        const o = (shadowLayer.count - 1) * 7;
        shadowLayer.data[o + 3] = def.shadow * scale * 1.18;
        shadowLayer.data[o + 4] = def.shadow * scale * 0.92;
        shadowLayer.data[o + 5] = def.large ? 0.36 : 0.3;
        shadowLayer.data[o + 6] = shadowRot;
      }
    }
    void centerX; void centerZ;
  }

  function rebuild(centerX, centerZ, tier) {
    rebuilds++;
    const q = QUALITY[tier];
    curTier = tier; curRadius = q.radius;
    const genR = q.radius + 8, genR2 = genR * genR;
    for (const layer of layers) { layer.count = 0; layer.overflow = 0; }
    shadowLayer.count = 0; shadowLayer.overflow = 0;

    const cx0 = Math.floor((centerX - genR) / CELL), cx1 = Math.floor((centerX + genR) / CELL);
    const cz0 = Math.floor((centerZ - genR) / CELL), cz1 = Math.floor((centerZ + genR) / CELL);
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let ti = 0; ti < TYPES.length; ti++) {
          const def = TYPES[ti];
          const maxDensity = Math.max(...def.density);
          if (maxDensity <= 0) continue;
          const attempts = Math.max(1, Math.ceil(maxDensity));
          const rng = cellRng(cx, cz, ti * 13 + 3);
          for (let a = 0; a < attempts; a++) {
            const rAccept = rng(), jx = rng(), jz = rng(), rScale = rng();
            const rRot = rng(), rTint = rng(), rPhase = rng();
            const x = (cx + jx) * CELL, z = (cz + jz) * CELL;
            const zone = clamp(A.zoneAt(z) | 0, 0, 5);
            const expected = def.density[zone];
            if (expected <= 0) continue;
            const taper = Math.abs(x) > 42 ? Math.max(0.14, 1 - (Math.abs(x) - 42) / 48) : 1;
            if (rAccept >= (expected / attempts) * q.density * taper) continue;
            const dx = x - centerX, dz = z - centerZ;
            if (dx * dx + dz * dz > genR2) continue;
            if (Math.abs(x) > 84 || z > 30 || z < -351.5) continue;
            if (def.shadow > 0 && dx * dx + dz * dz < 10.24) continue; // camera clearing
            if (def.large && Math.abs(x) > 64) continue; // bare upper valley walls
            if (keepOut(x, z, 5.5)) continue;
            const scale = def.scale[0] + rScale * (def.scale[1] - def.scale[0]);
            const tint = clamp(def.tint[zone] + (rTint - 0.5) * 0.5, -1, 1);
            place(layers[ti], x, z, scale, rRot * Math.PI * 2, tint, rPhase * 6.28318, centerX, centerZ);
          }
        }
      }
    }

    // Reeds: dedicated riverbank scan, just outside the 5.5 m corridor.
    {
      const layer = layers[REED_IDX], def = TYPES[REED_IDX];
      const y0 = Math.floor((centerZ - genR) / 3), y1 = Math.ceil((centerZ + genR) / 3);
      for (let yi = y0; yi <= y1; yi++) {
        const rng = cellRng(yi, 777, 5);
        const rAccept = rng(), rSide = rng(), rOff = rng(), rJit = rng();
        const rScale = rng(), rRot = rng(), rTint = rng(), rPhase = rng();
        const z = yi * 3 + rJit * 2.2;
        const zone = clamp(A.zoneAt(z) | 0, 0, 5);
        if (rAccept >= REED_CHANCE[zone] * q.density) continue;
        const x = A.riverX(z) + (rSide < 0.5 ? -1 : 1) * (5.7 + rOff * 1.9);
        const dx = x - centerX, dz = z - centerZ;
        if (dx * dx + dz * dz > genR2 || Math.abs(x) > 84 || z > 30 || z < -351.5) continue;
        if (keepOut(x, z, 5.5)) continue;
        const scale = def.scale[0] + rScale * (def.scale[1] - def.scale[0]);
        const tint = clamp(def.tint[zone] + (rTint - 0.5) * 0.5, -1, 1);
        place(layer, x, z, scale, rRot * Math.PI * 2, tint, rPhase * 6.28318, centerX, centerZ);
      }
    }

    for (const layer of [...layers, shadowLayer]) {
      gl.bindBuffer(gl.ARRAY_BUFFER, layer.instBuf);
      if (layer.count > 0) {
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, layer.data.subarray(0, layer.count * 7));
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  function draw(ctx = {}) {
    const scene = ctx.scene || null;
    const time = finite(ctx.time) ? ctx.time
      : scene && finite(scene[21]) ? scene[21] : performance.now() / 1000;
    const view = ctx.view || IDENTITY, proj = ctx.proj || IDENTITY;
    let camPos = ctx.camPos;
    if (!camPos || !finite(camPos[0]) || !finite(camPos[2])) {
      const px = scene ? scene[0] : 0, py = scene ? scene[1] : 0;
      camPos = [px, A.terrainHeight(px, py) + 4.4, py + 8.5];
    }
    const tier = qualityTier(ctx.quality);
    const cellX = Math.floor(camPos[0] / CELL), cellZ = Math.floor(camPos[2] / CELL);
    if (cellX !== builtCellX || cellZ !== builtCellZ || tier !== builtTier) {
      builtCellX = cellX; builtCellZ = cellZ; builtTier = tier;
      rebuild((cellX + 0.5) * CELL, (cellZ + 0.5) * CELL, tier);
    }
    const zone = scene && finite(scene[18])
      ? clamp(scene[18] | 0, 0, 5) : clamp(A.zoneAt(camPos[2]) | 0, 0, 5);
    const gameY = scene && finite(scene[1]) ? scene[1] : camPos[2];
    const atmo = A.atmosphere(zone, gameY, time);
    const fog = atmo.fog, fogDensity = atmo.density;
    let calls = 0;

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    // 1) Blob shadows on the terrain.
    if (shadowLayer.count > 0) {
      gl.useProgram(shadowProg);
      gl.uniformMatrix4fv(uShadow.uView, false, view);
      gl.uniformMatrix4fv(uShadow.uProj, false, proj);
      gl.uniform3f(uShadow.uCamPos, camPos[0], camPos[1], camPos[2]);
      gl.uniform1f(uShadow.uCullR, curRadius);
      gl.uniform3f(uShadow.uFogColor, fog[0], fog[1], fog[2]);
      gl.uniform1f(uShadow.uFogDensity, fogDensity);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-2, -2);
      gl.bindVertexArray(shadowLayer.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, shadowLayer.verts, shadowLayer.count);
      calls++;
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // 2) Opaque instanced props, one draw per archetype present.
    gl.useProgram(propProg);
    gl.uniformMatrix4fv(uProp.uView, false, view);
    gl.uniformMatrix4fv(uProp.uProj, false, proj);
    gl.uniform3f(uProp.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform1f(uProp.uTime, time);
    gl.uniform1f(uProp.uCullR, curRadius);
    gl.uniform3f(uProp.uSunDir, A.sun[0], A.sun[1], A.sun[2]);
    gl.uniform3f(uProp.uFogColor, fog[0], fog[1], fog[2]);
    gl.uniform1f(uProp.uFogDensity, fogDensity);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    for (const layer of layers) {
      if (layer.count === 0) continue;
      gl.bindVertexArray(layer.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, layer.verts, layer.count);
      calls++;
    }

    // 3) Particles: ambient by zone, then splash / celebration burst.
    const state = scene && finite(scene[19]) ? scene[19] | 0 : 1;
    const splashT = scene && finite(scene[24]) ? scene[24] : 0;
    const q = QUALITY[curTier];
    gl.useProgram(particleProg);
    gl.uniformMatrix4fv(uPart.uView, false, view);
    gl.uniformMatrix4fv(uPart.uProj, false, proj);
    gl.uniform3f(uPart.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform1f(uPart.uTime, time);
    gl.uniform1f(uPart.uViewportH, gl.drawingBufferHeight || 720);
    gl.uniform1f(uPart.uProjF, finite(proj[5]) && proj[5] > 0 ? proj[5] : 1.4);
    gl.bindVertexArray(particleVao);
    gl.enable(gl.BLEND);
    gl.depthMask(false);

    const amb = AMBIENT[zone];
    gl.uniform1f(uPart.uMode, 0);
    gl.uniform3f(uPart.uColorA, amb.a[0], amb.a[1], amb.a[2]);
    gl.uniform3f(uPart.uColorB, amb.b[0], amb.b[1], amb.b[2]);
    gl.uniform2f(uPart.uWind, amb.wind[0], amb.wind[1]);
    gl.uniform1f(uPart.uFall, amb.fall);
    gl.uniform1f(uPart.uSize, amb.size);
    gl.uniform1f(uPart.uAlpha, amb.alpha);
    gl.uniform1f(uPart.uTwinkle, amb.twinkle);
    gl.uniform1f(uPart.uFlutter, amb.flutter);
    gl.uniform1f(uPart.uShape, amb.shape);
    gl.uniform3f(uPart.uBox, 46, 13, 46);
    gl.blendFunc(gl.SRC_ALPHA, amb.additive ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.POINTS, 0, q.ambient);
    calls++;

    if (state === 2 || splashT > 0.03) {
      const px = scene ? scene[0] : camPos[0], py = scene ? scene[1] : camPos[2];
      const groundY = A.terrainHeight(px, py);
      if (state === 2) {
        const stateT = scene && finite(scene[20]) ? scene[20] : 1;
        gl.uniform1f(uPart.uMode, 2);
        gl.uniform3f(uPart.uOrigin, px, Math.max(groundY + 0.3, 0.15), py);
        gl.uniform1f(uPart.uIntensity, clamp(stateT / 0.9, 0, 1));
        gl.uniform1f(uPart.uShape, 0);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.POINTS, 0, q.burst);
      } else {
        gl.uniform1f(uPart.uMode, 1);
        gl.uniform3f(uPart.uOrigin, px, groundY + 0.15, py);
        gl.uniform1f(uPart.uBurstT, clamp(1 - splashT / 0.55, 0, 1));
        gl.uniform1f(uPart.uIntensity, clamp(splashT / 0.4, 0, 1));
        gl.uniform1f(uPart.uShape, 0);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.drawArrays(gl.POINTS, 0, Math.min(140, q.burst));
      }
      calls++;
    }

    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.useProgram(null);
    lastDrawCalls = calls;
  }

  function counts() {
    const instances = {};
    let total = 0, triangles = 0, overflow = 0;
    for (const layer of layers) {
      instances[layer.def.name] = layer.count;
      total += layer.count;
      triangles += layer.count * (layer.verts / 3);
      overflow += layer.overflow;
    }
    return {
      instances, totalInstances: total, shadowInstances: shadowLayer.count,
      triangles: Math.round(triangles), overflow,
      drawCalls: lastDrawCalls, rebuilds,
      qualityTier: curTier, cullRadius: curRadius,
    };
  }

  function dispose() {
    for (const layer of [...layers, shadowLayer]) {
      gl.deleteVertexArray(layer.vao);
      gl.deleteBuffer(layer.instBuf);
      for (const b of layer.buffers) gl.deleteBuffer(b);
    }
    gl.deleteVertexArray(particleVao);
    gl.deleteBuffer(seedBuf);
    gl.deleteProgram(propProg);
    gl.deleteProgram(shadowProg);
    gl.deleteProgram(particleProg);
  }

  return { draw, counts, dispose };
}

export default createProps;

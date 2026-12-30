// Drop World — ambient life + corridor detail (Race worker 9/10, DETAIL & LIFE).
//
// export createLife(gl, C) -> { draw(ctx), counts(), dispose() }
//   ctx = { scene, view, proj, camPos, time, quality }
//     scene : Float32Array, v2 indices used here: 0 x, 1 y, 18 zone,
//             19 state, 21 time_s, 36 shade, 78 ambient_life (0..1).
//             Optional, read only if present: 54 wind_x, 55 wind_y,
//             56 rain_t (other workers; absence = calm/dry).
//             A 40-float scene still works: ambient_life is then derived
//             locally with the same formula as the Blood patch
//             (work/race/09-life.md), so this module can land before or
//             after the 128-float scene buffer.
//     view/proj : column-major mat4; camPos : [X, Y-up, Z] world
//             (X = game x, Z = game y, Y = up)
//     quality : 'low'|'medium'|'high' or 0|1|2 (fraction 0..1 accepted)
//   C is web/gl/common.js. Only compileProgram / riverX / zoneAt /
//   terrainHeight / atmosphereAt / SUN_DIR are used, each with a local
//   fallback so the module also runs standalone.
//
// What it draws (all procedural, no gameplay effect, no collision):
//   * Butterflies wandering over plain/forest (sparse hills/beach) flowers.
//   * Birds circling high (gull-white at beach/sea, darker inland), with
//     flap/glide cycles and banking turns.
//   * Fish leaping in the river and the sea, with expanding splash rings.
//   * Fireflies hovering in forest shade (additive points, blinking).
//   * Drifting pollen / dust motes in a camera-wrapped box (zone-tinted,
//     deliberately fainter than props.js ambient particles).
//   * A close-in detail layer hugging the river corridor: swaying flower
//     and grass tufts, mushroom clusters (forest), shells + pebbles
//     (beach), stone clusters (desert/hills/beach), cattail reeds on the
//     banks. This complements props.js (wide-area scatter, radius ~88 m)
//     with denser small detail within ~26 m of the river; different hash
//     salt, so instances never coincide with props.js instances.
//
// Placement is a deterministic per-cell hash (same cell -> same life, at
// any quality; lower quality is a nested subset). Instance buffers are
// rebuilt only when the camera crosses a placement cell (4 m detail,
// 6 m critters) or quality changes. All motion (wander, circling, leap
// arcs, wing flap, sway, blink, drift) is computed in vertex shaders
// from anchor + phase + time: zero per-frame CPU work beyond uniforms,
// zero allocations in draw(). Critter/firefly instance order is shuffled
// deterministically at rebuild so ambient_life can scale the drawn
// prefix without spatial bias.
//
// Wave 2 additions: dragonflies darting over the banks, lily pads with
// lotus blooms at the water edge, grass/reeds bending away from the
// droplet as it passes, butterflies periodically perching with folded
// wings, and fireflies blinking in travelling synchronised waves.
//
// Draw calls: <= 13 (7 detail archetypes + 4 critter kinds + 2 point
// passes), typically 7-10 because archetypes are zone-gated.

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const TAU = Math.PI * 2;

// ------------------------------------------------------------- adapters
function fallbackRiverX(y) { return 18 * Math.sin(y * 0.018) + 10 * Math.sin(y * 0.007 + 1.7); }
function fallbackZoneAt(y) {
  return y > -60 ? 0 : y > -140 ? 1 : y > -220 ? 2 : y > -300 ? 3 : y > -345 ? 4 : 5;
}
function fallbackHeight(x, y) {
  const d = Math.abs(x - fallbackRiverX(y));
  let h = 0.4 * Math.sin(x * 0.11 + y * 0.05) + 0.3 * Math.sin(y * 0.13 - x * 0.04);
  h *= clamp((d - 4) / 6, 0, 1);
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
  const zoneAt = wrap('zoneAt', C.zoneAt || C.zone_at, fallbackZoneAt,
    (v) => finite(v) && v >= 0 && v <= 5);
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
    [0.74, 0.84, 0.90], [0.90, 0.80, 0.64], [0.60, 0.74, 0.68],
    [0.70, 0.80, 0.88], [0.76, 0.88, 0.92], [0.76, 0.88, 0.92],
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
        console.warn('[life] shader:', gl.getShaderInfoLog(s));
      }
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.warn('[life] link:', gl.getProgramInfoLog(p));
    }
    return p;
  }
  function compileProgram(gl, vsSrc, fsSrc) {
    const fn = C.compileProgram || C.compile;
    if (typeof fn === 'function' && !dead.compile) {
      try {
        let p = fn(gl, vsSrc, fsSrc);
        if (p && p.program) p = p.program;
        if (p && typeof gl.isProgram === 'function' && gl.isProgram(p) &&
            gl.getProgramParameter(p, gl.LINK_STATUS)) return p;
      } catch (e) { /* fall through to own compiler */ }
      dead.compile = true;
    }
    return ownCompile(gl, vsSrc, fsSrc);
  }
  return { riverX, zoneAt, terrainHeight, sun, atmosphere, compileProgram };
}

// ------------------------------------------------------------- hash / rng
// Salt differs from props.js so detail never stacks on a props instance.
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

// Mirror of the Blood patch target (work/race/09-life.md). Used only when
// scene[78] is absent (40-float scene); Blood is authoritative otherwise.
const LIFE_BASE = [0.95, 0.35, 0.90, 0.60, 0.80, 0.70]; // by zone
function ambientLifeFallback(zone, shade, time) {
  let v = LIFE_BASE[clamp(zone | 0, 0, 5)];
  if (zone === 2) v += 0.15 * clamp(shade, 0, 1); // forest shade teems
  v += 0.08 * Math.sin(time * 0.05);              // slow breathing
  return clamp(v, 0, 1);
}

// ------------------------------------------------------- geometry builder
// Vertex: pos3, normal3 (flat), color3, aux1.
//   detail meshes: aux = sway weight (0 root .. 1 tip)
//   critter meshes: aux = part id (-1 left wing, +1 right wing, 0 body,
//                   2/3 splash rings, 4 fish tail)
const hex = (h) => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function builder() {
  const pos = [], norm = [], col = [], aux = [];
  const B = { pos, norm, col, aux };
  B.tri = (a, b, c, color, aa = 0, ab = aa, ac = aa) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (const [p, s] of [[a, aa], [b, ab], [c, ac]]) {
      pos.push(p[0], p[1], p[2]); norm.push(nx, ny, nz);
      col.push(color[0], color[1], color[2]); aux.push(s);
    }
  };
  B.quad = (a, b, c, d, color, aa = 0, ab = aa, ac = aa, ad = aa) => {
    B.tri(a, b, c, color, aa, ab, ac); B.tri(a, c, d, color, aa, ac, ad);
  };
  B.cyl = (p0, p1, r0, r1, seg, color, colorAlt, s0 = 0, s1 = s0, capTop = false) => {
    const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const dl = Math.hypot(d[0], d[1], d[2]) || 1; d[0] /= dl; d[1] /= dl; d[2] /= dl;
    const ref = Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    let u = [d[1] * ref[2] - d[2] * ref[1], d[2] * ref[0] - d[0] * ref[2], d[0] * ref[1] - d[1] * ref[0]];
    const ul = Math.hypot(u[0], u[1], u[2]) || 1; u = u.map((v) => v / ul);
    const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
    const ring = (p, r, i) => {
      const a = (i / seg) * TAU, ca = Math.cos(a) * r, sa = Math.sin(a) * r;
      return [p[0] + u[0] * ca + v[0] * sa, p[1] + u[1] * ca + v[1] * sa, p[2] + u[2] * ca + v[2] * sa];
    };
    for (let i = 0; i < seg; i++) {
      const c = colorAlt && i % 2 ? colorAlt : color;
      B.quad(ring(p0, r0, i), ring(p0, r0, i + 1), ring(p1, r1, i + 1), ring(p1, r1, i), c, s0, s0, s1, s1);
      if (capTop) B.tri(p1, ring(p1, r1, i + 1), ring(p1, r1, i), c, s1);
    }
  };
  B.sphere = (cx, cy, cz, rx, ry, rz, seg, rings, color, colorTop, swayV = 0, jitter = 0, seed = 1) => {
    const pt = (i, j) => {
      const phi = (j / rings) * Math.PI, th = ((i % seg) / seg) * TAU;
      let r = 1;
      if (jitter && j > 0 && j < rings) r += (hash2(i % seg, j, seed) - 0.5) * 2 * jitter;
      return [cx + Math.sin(phi) * Math.cos(th) * rx * r,
              cy + Math.cos(phi) * ry,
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
  // Grass blade / leaf: two triangles with a centre fold, sway by height.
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
  B.pyramid = (cx, cy, cz, r, h, color, swayV = 0) => {
    const ring = [[cx + r, cy, cz], [cx, cy, cz + r], [cx - r, cy, cz], [cx, cy, cz - r]];
    for (let i = 0; i < 4; i++) B.tri([cx, cy + h, cz], ring[i], ring[(i + 1) % 4], color, swayV);
  };
  return B;
}

// ------------------------------------------------------ detail archetypes
function grassTuftMesh() {
  const B = builder();
  const greens = [hex(0x4da344), hex(0x63b84e), hex(0x3c8f3e), hex(0x86c95a)];
  for (let i = 0; i < 8; i++) {
    const a = hash2(i, 1, 41) * TAU, r = hash2(i, 2, 41) * 0.3;
    B.blade(Math.cos(a) * r, Math.sin(a) * r,
      0.45 + hash2(i, 3, 41) * 0.5, 0.07, a + hash2(i, 4, 41),
      0.14 + hash2(i, 5, 41) * 0.28, greens[i % 4], hex(0xa8dd72));
  }
  return B;
}

function flowerTuftMesh() {
  const B = builder();
  const stem = hex(0x3f8a3c);
  for (let i = 0; i < 4; i++) {
    const a = hash2(i, 1, 43) * TAU, r = hash2(i, 2, 43) * 0.32;
    B.blade(Math.cos(a) * r, Math.sin(a) * r, 0.4 + hash2(i, 3, 43) * 0.3,
      0.065, a, 0.18, stem, hex(0x74c254));
  }
  const petals = [hex(0xf28bb4), hex(0xffd23e), hex(0xffffff)];
  const heads = [[0, 0.52, 0], [0.34, 0.42, 0.18], [-0.3, 0.46, -0.14]];
  heads.forEach(([hx, hy, hz], hi) => {
    B.cyl([hx * 0.4, 0, hz * 0.4], [hx, hy, hz], 0.022, 0.016, 3, stem, null, 0, 0.8);
    const petal = petals[hi % 3];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * TAU + hi * 0.7, dx = Math.cos(a), dz = Math.sin(a);
      B.quad([hx + dx * 0.04, hy + 0.03, hz + dz * 0.04],
             [hx + dx * 0.13 - dz * 0.07, hy + 0.045, hz + dz * 0.13 + dx * 0.07],
             [hx + dx * 0.22, hy - 0.01, hz + dz * 0.22],
             [hx + dx * 0.13 + dz * 0.07, hy + 0.045, hz + dz * 0.13 - dx * 0.07],
             petal, 0.9);
    }
    B.pyramid(hx, hy + 0.02, hz, 0.06, 0.07, hex(0xffc93e), 0.9);
  });
  return B;
}

function mushroomMesh() {
  const B = builder();
  const stemC = hex(0xf2e6cf), stemD = hex(0xdcc9a8);
  const caps = [hex(0xc94f42), hex(0xd98a4a), hex(0xb85c48)];
  const shrooms = [[0, 0, 1], [0.42, 0.2, 0.62], [-0.38, -0.12, 0.45]];
  shrooms.forEach(([x, z, s], i) => {
    B.cyl([x, -0.02, z], [x, 0.34 * s, z], 0.11 * s, 0.085 * s, 5, stemC, stemD, 0, 0.25);
    // Cap: two-slope cone (apex -> mid ring -> rim), lighter toward the top.
    const capTop = mixc(caps[i], hex(0xffffff), 0.18);
    const seg = 6;
    const ringPt = (k, r, y) => {
      const a = (k / seg) * TAU + i * 0.5;
      return [x + Math.cos(a) * r * s, y * s, z + Math.sin(a) * r * s];
    };
    for (let k = 0; k < seg; k++) {
      B.tri([x, 0.56 * s, z], ringPt(k, 0.2, 0.46), ringPt(k + 1, 0.2, 0.46), capTop, 0.3);
      B.quad(ringPt(k, 0.2, 0.46), ringPt(k, 0.36, 0.32), ringPt(k + 1, 0.36, 0.32),
        ringPt(k + 1, 0.2, 0.46), caps[i], 0.3);
    }
    if (i === 0) { // cream spots on the big cap
      B.pyramid(x + 0.14, 0.47, z + 0.08, 0.05, 0.035, hex(0xfff6e0), 0.3);
      B.pyramid(x - 0.16, 0.44, z - 0.1, 0.042, 0.03, hex(0xfff6e0), 0.3);
      B.pyramid(x + 0.02, 0.5, z - 0.16, 0.036, 0.028, hex(0xfff6e0), 0.3);
    }
  });
  B.blade(0.55, -0.3, 0.3, 0.06, 1.2, 0.16, hex(0x3c8f3e), hex(0x74c254));
  B.blade(-0.55, 0.28, 0.26, 0.06, 4.0, 0.14, hex(0x35793a), hex(0x63b84e));
  return B;
}

function shellMesh() {
  const B = builder();
  // Scallop: flattened fan of triangles with rib shading.
  const scallop = (cx, cz, r, rot, cA, cB) => {
    const seg = 7;
    for (let i = 0; i < seg; i++) {
      const a0 = rot - 1.15 + (i / seg) * 2.3, a1 = rot - 1.15 + ((i + 1) / seg) * 2.3;
      const p = (a, rr) => [cx + Math.cos(a) * rr, 0.035 + 0.05 * (1 - rr / r), cz + Math.sin(a) * rr];
      B.tri([cx, 0.085, cz], p(a0, r), p(a1, r), i % 2 ? cB : cA, 0);
    }
  };
  scallop(0, 0, 0.34, 0.6, hex(0xf7d9c4), hex(0xeeb9a0));
  scallop(0.48, 0.3, 0.24, 2.8, hex(0xf3c6d3), hex(0xe5a3ba));
  // Spiral shell: shrinking spheres along a curl.
  let sx = -0.45, sz = 0.32;
  for (let i = 0; i < 4; i++) {
    const r = 0.16 - i * 0.032;
    B.sphere(sx, r * 0.75, sz, r, r * 0.8, r, 5, 2,
      i % 2 ? hex(0xf2e3ce) : hex(0xe0b48f), hex(0xfff2df), 0);
    sx += 0.11; sz -= 0.07;
  }
  // Pebbles.
  B.sphere(0.3, 0.03, -0.38, 0.17, 0.07, 0.13, 5, 2, hex(0xb8b2a6), hex(0xd8d2c4), 0, 0.08, 51);
  B.sphere(-0.28, 0.025, -0.3, 0.12, 0.055, 0.1, 5, 2, hex(0x9aa5a8), hex(0xc4ccce), 0, 0.08, 52);
  return B;
}

function stoneMesh() {
  const B = builder();
  const rock = hex(0x8d9299), rockTop = hex(0xb9c0b8);
  B.sphere(0, 0.1, 0, 0.42, 0.3, 0.36, 5, 2, rock, rockTop, 0, 0.16, 61);
  B.sphere(0.48, 0.05, 0.22, 0.26, 0.18, 0.22, 5, 2, mixc(rock, hex(0xa89880), 0.4), rockTop, 0, 0.16, 62);
  B.sphere(-0.44, 0.04, -0.18, 0.2, 0.13, 0.18, 5, 2, mixc(rock, hex(0x6f7a72), 0.35), hex(0x9fb89a), 0, 0.16, 63);
  B.octa(0.18, 0.05, -0.42, 0.09, hex(0xa8a294), 0);
  B.octa(-0.15, 0.04, 0.45, 0.07, hex(0x969ca2), 0);
  return B;
}

function reedMesh() {
  const B = builder();
  const greens = [hex(0x4a9a4e), hex(0x63b84e), hex(0x3c8f5e)];
  for (let i = 0; i < 6; i++) {
    const a = hash2(i, 1, 67) * TAU, r = hash2(i, 2, 67) * 0.3;
    B.blade(Math.cos(a) * r, Math.sin(a) * r,
      1.15 + hash2(i, 3, 67) * 0.75, 0.055, a + hash2(i, 4, 67),
      0.2 + hash2(i, 5, 67) * 0.3, greens[i % 3], hex(0xa8dd72));
  }
  // Two cattails: slim stem + brown sausage tip.
  for (const [x, z, h] of [[0.16, 0.1, 1.5], [-0.2, -0.08, 1.28]]) {
    B.cyl([x, 0, z], [x, h, z], 0.02, 0.014, 4, hex(0x4a9a4e), null, 0, 0.85);
    B.cyl([x, h - 0.34, z], [x, h, z], 0.055, 0.045, 6, hex(0x7a4a26), hex(0x8f5a30), 0.8, 1, true);
  }
  return B;
}

// ------------------------------------------------------- critter meshes
// Local frame: x = right (wing span), y = up, z = back (head at -z).
function butterflyMesh() {
  const B = builder();
  const body = hex(0x3a2e3f);
  // Abdomen + thorax + head as stretched octahedra (part 0).
  const seg = (cz, r, len) => {
    const ring = [[r, 0, cz], [0, r * 0.85, cz], [-r, 0, cz], [0, -r * 0.85, cz]];
    for (let i = 0; i < 4; i++) {
      B.tri([0, 0, cz - len], ring[(i + 1) % 4], ring[i], body, 0);
      B.tri([0, 0, cz + len], ring[i], ring[(i + 1) % 4], body, 0);
    }
  };
  seg(0.1, 0.045, 0.17);   // abdomen (toward +z tail)
  seg(-0.1, 0.06, 0.1);    // thorax
  B.octa(0, 0.01, -0.24, 0.05, body, 0); // head
  // Wings: fore + hind quad per side. Vertex color is a shading mask
  // (1 = full palette color, darker toward the rim); shader tints by
  // instance palette. Part = -1 left, +1 right.
  for (const side of [-1, 1]) {
    const rootF = [side * 0.04, 0.03, -0.14], rootB = [side * 0.04, 0.03, 0.08];
    const foreTip = [side * 0.42, 0.05, -0.34], foreMid = [side * 0.4, 0.04, -0.02];
    const hindTip = [side * 0.34, 0.04, 0.3], hindMid = [side * 0.36, 0.04, 0.06];
    const full = [1, 1, 1], rim = [0.55, 0.55, 0.6];
    B.tri(rootF, foreMid, foreTip, full, side);
    // Rim triangles use darker mask via a second quad strip approximation:
    B.quad(rootF, rootB, hindMid, foreMid, [0.92, 0.92, 0.95], side);
    B.tri(rootB, hindTip, hindMid, full, side);
    B.tri(foreMid, hindMid, hindTip, rim, side);
    B.tri(foreTip, foreMid, hindTip, rim, side);
  }
  return B;
}

function birdMesh() {
  const B = builder();
  const body = hex(0xe8ecec), shade = hex(0xb9c2c6), dark = hex(0x5a666e);
  // Body: diamond rings from beak to tail.
  const ringAt = (z, rx, ry, cy) => [[rx, cy, z], [0, cy + ry, z], [-rx, cy, z], [0, cy - ry, z]];
  const rings = [
    ringAt(-0.42, 0.02, 0.02, 0.03),  // beak base
    ringAt(-0.26, 0.11, 0.11, 0.04),  // head/chest
    ringAt(0.02, 0.15, 0.14, 0.0),    // belly
    ringAt(0.34, 0.07, 0.06, 0.02),   // tail base
  ];
  const ringCols = [shade, body, body];
  for (let r = 0; r < 3; r++) {
    for (let i = 0; i < 4; i++) {
      B.quad(rings[r][i], rings[r][(i + 1) % 4], rings[r + 1][(i + 1) % 4], rings[r + 1][i],
        i === 3 ? hex(0xffffff) : ringCols[r], 0); // pale belly
    }
  }
  B.tri([0, 0.02, -0.58], rings[0][1], rings[0][0], hex(0xf2a03c), 0); // beak
  B.tri([0, 0.02, -0.58], rings[0][2], rings[0][1], hex(0xf2a03c), 0);
  // Tail fan.
  B.quad([-0.05, 0.03, 0.34], [0.05, 0.03, 0.34], [0.17, 0.05, 0.62], [-0.17, 0.05, 0.62], shade, 0);
  // Wings: inner + outer tapered quads, dark tips. Part = side.
  for (const side of [-1, 1]) {
    const rootF = [side * 0.1, 0.08, -0.16], rootB = [side * 0.1, 0.08, 0.16];
    const midF = [side * 0.62, 0.1, -0.2], midB = [side * 0.62, 0.1, 0.14];
    const tip = [side * 1.18, 0.12, 0.02];
    B.quad(rootF, midF, midB, rootB, body, side);
    B.tri(midF, tip, midB, dark, side);
  }
  return B;
}

function fishMesh() {
  const B = builder();
  const back = hex(0x9fc6c9), flank = hex(0xd9ecec), belly = hex(0xffffff);
  // Body: vertical diamond rings, head at -z, tail at +z.
  const ringAt = (z, rx, ry) => [[rx, 0, z], [0, ry, z], [-rx, 0, z], [0, -ry, z]];
  const rings = [
    ringAt(-0.34, 0.015, 0.03),
    ringAt(-0.18, 0.07, 0.13),
    ringAt(0.05, 0.085, 0.16),
    ringAt(0.26, 0.04, 0.09),
    ringAt(0.38, 0.015, 0.035),
  ];
  const cols = [flank, back, flank, back];
  for (let r = 0; r < 4; r++) {
    for (let i = 0; i < 4; i++) {
      B.quad(rings[r][i], rings[r][(i + 1) % 4], rings[r + 1][(i + 1) % 4], rings[r + 1][i],
        i === 3 ? belly : cols[r], 0);
    }
  }
  // Dorsal fin + tail fin (part 4 = tail, wiggles in shader).
  B.tri([0, 0.13, -0.05], [0, 0.26, 0.1], [0, 0.1, 0.16], hex(0x6fa8ad), 0);
  B.tri([0, 0, 0.38], [0, 0.17, 0.58], [0, 0.02, 0.52], hex(0x6fa8ad), 4);
  B.tri([0, 0, 0.38], [0, 0.02, 0.52], [0, -0.17, 0.58], hex(0x5d969c), 4);
  // Splash rings: flat annuli at unit radius, parts 2 and 3. The shader
  // pins them to the water surface and expands/fades them per leap.
  for (const [part, shadeC] of [[2, hex(0xffffff)], [3, hex(0xcfeef2)]]) {
    const seg = 14;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * TAU, a1 = ((i + 1) / seg) * TAU;
      const p = (a, r) => [Math.cos(a) * r, 0, Math.sin(a) * r];
      B.quad(p(a0, 0.82), p(a0, 1), p(a1, 1), p(a1, 0.82), shadeC, part);
    }
  }
  return B;
}

function lilyPadMesh() {
  const B = builder();
  // Pad: fan disc with a wedge notch, rim lifted a touch, two greens.
  const seg = 9, greens = [hex(0x3e9a4e), hex(0x55b45e)];
  const rim = (a, r) => [Math.cos(a) * r, 0.045, Math.sin(a) * r];
  for (let i = 0; i < seg; i++) {
    const a0 = 0.55 + (i / seg) * (TAU - 1.1), a1 = 0.55 + ((i + 1) / seg) * (TAU - 1.1);
    B.tri([0, 0.015, 0], rim(a0, 0.52), rim(a1, 0.52), greens[i % 2], 0.12);
    B.tri(rim(a0, 0.52), rim(a0, 0.58), rim(a1, 0.58), greens[(i + 1) % 2], 0.12);
    B.tri(rim(a0, 0.52), rim(a1, 0.58), rim(a1, 0.52), greens[(i + 1) % 2], 0.12);
  }
  // Lotus bloom: pink petals around a gold heart, off-centre.
  const [fx, fz] = [0.2, 0.14];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU, dx = Math.cos(a), dz = Math.sin(a);
    B.quad([fx + dx * 0.03, 0.07, fz + dz * 0.03],
           [fx + dx * 0.11 - dz * 0.055, 0.13, fz + dz * 0.11 + dx * 0.055],
           [fx + dx * 0.19, 0.08, fz + dz * 0.19],
           [fx + dx * 0.11 + dz * 0.055, 0.13, fz + dz * 0.11 - dx * 0.055],
           i % 2 ? hex(0xf6a8c8) : hex(0xf28bb4), 0.2);
  }
  B.pyramid(fx, 0.09, fz, 0.05, 0.07, hex(0xffc93e), 0.2);
  B.sphere(-0.3, 0.07, -0.22, 0.055, 0.085, 0.055, 5, 2,
    hex(0xf2c4d8), hex(0xffffff), 0.2); // closed bud
  return B;
}

function dragonflyMesh() {
  const B = builder();
  const teal = hex(0x1f9a9a), blue = hex(0x2a6fd4), dark = hex(0x24303a);
  // Long segmented abdomen (tail +z), thorax, head with big eyes.
  B.cyl([0, 0, 0.02], [0, 0.015, 0.62], 0.034, 0.011, 5, teal, blue, 0, 0);
  B.sphere(0, 0.01, -0.06, 0.065, 0.07, 0.11, 5, 2, blue, teal, 0);
  B.sphere(0, 0.02, -0.2, 0.055, 0.05, 0.055, 5, 2, dark, dark, 0);
  B.sphere(0.045, 0.045, -0.22, 0.038, 0.038, 0.038, 4, 2, hex(0x3a5a4a), hex(0x7fd8b0), 0);
  B.sphere(-0.045, 0.045, -0.22, 0.038, 0.038, 0.038, 4, 2, hex(0x3a5a4a), hex(0x7fd8b0), 0);
  // Four glassy wings (part = side); shader makes them translucent.
  for (const side of [-1, 1]) {
    const wing = [0.9, 0.97, 1.0];
    B.quad([side * 0.04, 0.06, -0.14], [side * 0.58, 0.09, -0.3],
           [side * 0.6, 0.08, -0.14], [side * 0.04, 0.06, -0.02], wing, side);
    B.quad([side * 0.04, 0.055, 0.0], [side * 0.52, 0.07, 0.02],
           [side * 0.5, 0.06, 0.2], [side * 0.04, 0.05, 0.1], wing, side);
  }
  return B;
}

// ---------------------------------------------------------------- shaders
const DETAIL_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec3 aColor;
layout(location=3) in float aSway;
layout(location=4) in vec3 iPos;
layout(location=5) in vec4 iData; // scale, rotY, tint(-1 cool..1 dry), phase
uniform mat4 uView; uniform mat4 uProj;
uniform vec3 uCamPos; uniform float uTime; uniform float uCullR;
uniform vec2 uWind; uniform float uLifeScale; uniform vec2 uPlayer;
out vec3 vColor; out vec3 vNorm; out vec3 vWorld;
void main(){
  float d = distance(iPos.xz, uCamPos.xz);
  float shrink = (1.0 - smoothstep(uCullR - 12.0, uCullR, d)) * smoothstep(0.45, 2.0, d);
  float scale = iData.x * uLifeScale * max(shrink, 0.0001);
  float c = cos(iData.y), s = sin(iData.y);
  vec3 p = aPos * scale;
  p = vec3(p.x * c - p.z * s, p.y, p.x * s + p.z * c);
  vec3 n = vec3(aNorm.x * c - aNorm.z * s, aNorm.y, aNorm.x * s + aNorm.z * c);
  float ph = iData.w + iPos.x * 0.21 + iPos.z * 0.17;
  float gust = 0.7 + 0.5 * sin(uTime * 0.6 + iPos.z * 0.08 + iPos.x * 0.05);
  vec2 swayDir = vec2(0.8, 0.35) + uWind * 0.6;
  float swayAmt = aSway * aSway * scale * 0.09 * gust * shrink;
  p.x += (sin(uTime * 1.6 + ph) + 0.4 * sin(uTime * 2.9 + ph * 1.7)) * swayAmt * swayDir.x;
  p.z += (cos(uTime * 1.3 + ph * 1.3) + 0.4 * sin(uTime * 2.2 + ph)) * swayAmt * swayDir.y;
  // Droplet proximity: flexible detail (grass, reeds, flowers; aSway
  // weighted) leans away and dips as the droplet brushes past, then
  // springs back via the sway above. One uniform, no CPU work.
  vec2 away = iPos.xz - uPlayer;
  float pd = length(away);
  float bend = (1.0 - smoothstep(0.35, 1.7, pd)) * aSway * shrink;
  if (bend > 0.001 && pd > 0.001) {
    vec2 dir = away / pd;
    p.x += dir.x * bend * 0.38 * scale;
    p.z += dir.y * bend * 0.38 * scale;
    p.y -= bend * 0.10 * scale;
  }
  vec3 world = iPos + p;
  vWorld = world; vNorm = n;
  vec3 col = aColor;
  float warm = max(iData.z, 0.0), cool = max(-iData.z, 0.0);
  col = mix(col, vec3(col.r * 1.28 + 0.09, col.g * 0.94, col.b * 0.5), warm * 0.6);
  col = mix(col, vec3(col.r * 0.78, col.g * 1.06, col.b * 1.08), cool * 0.4);
  col *= 0.9 + 0.2 * fract(iData.w * 0.731);
  vColor = col;
  gl_Position = uProj * uView * vec4(world, 1.0);
}`;

const DETAIL_FS = `#version 300 es
precision highp float;
in vec3 vColor; in vec3 vNorm; in vec3 vWorld;
uniform vec3 uSunDir; uniform vec3 uFogColor; uniform vec3 uCamPos;
uniform float uFogDensity;
out vec4 fragColor;
void main(){
  vec3 N = normalize(vNorm);
  if (!gl_FrontFacing) N = -N;
  float wrap = clamp((dot(N, uSunDir) + 0.5) / 1.5, 0.0, 1.0);
  float diff = pow(wrap, 1.5);
  float hemi = 0.5 + 0.5 * N.y;
  vec3 col = vColor * (0.36 + 0.30 * hemi + 0.70 * diff);
  float dist = distance(uCamPos, vWorld);
  float fogF = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  col = mix(col, uFogColor, fogF);
  fragColor = vec4(col, 1.0);
}`;

// One critter program, three kinds (uKind 0 butterfly, 1 bird, 2 fish).
// iPos = anchor (wander centre / circle centre / leap centre at water
// level), iData = scale, phase, tint, aux (wander R / circle R / heading).
const CRITTER_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec3 aColor;
layout(location=3) in float aPart;
layout(location=4) in vec3 iPos;
layout(location=5) in vec4 iData;
uniform mat4 uView; uniform mat4 uProj;
uniform vec3 uCamPos; uniform float uTime; uniform float uKind;
out vec3 vColor; out vec3 vNorm; out vec3 vWorld; out float vAlpha;

vec3 butterflyPalette(float t){
  float i = floor(fract(t) * 5.0);
  if (i < 0.5) return vec3(0.98, 0.55, 0.18); // orange
  if (i < 1.5) return vec3(0.30, 0.55, 0.98); // blue
  if (i < 2.5) return vec3(0.97, 0.50, 0.72); // pink
  if (i < 3.5) return vec3(0.99, 0.85, 0.25); // yellow
  return vec3(0.72, 0.55, 0.98);              // violet
}

void main(){
  float t = uTime;
  float scale = iData.x;
  float ph = iData.y;
  float tint = iData.z;
  float aux = iData.w;
  vec3 p = aPos * scale;
  vec3 n = aNorm;
  vec3 pos; vec3 fwd; float alpha = 1.0; float bank = 0.0;
  vec3 col = aColor;

  if (uKind < 0.5) {
    // ---- butterfly: lissajous wander around the anchor flower patch
    float R = aux;
    vec3 off = vec3(
      sin(t * 0.53 + ph) * R + sin(t * 1.31 + ph * 2.7) * 0.55,
      0.55 + sin(t * 2.3 + ph * 3.1) * 0.32 + sin(t * 5.7 + ph) * 0.07,
      cos(t * 0.41 + ph * 1.3) * R * 0.85 + cos(t * 1.13 + ph) * 0.5);
    vec3 vel = vec3(
      cos(t * 0.53 + ph) * R * 0.53 + cos(t * 1.31 + ph * 2.7) * 0.72,
      0.0,
      -sin(t * 0.41 + ph * 1.3) * R * 0.35 - sin(t * 1.13 + ph) * 0.57);
    // Perching: every ~48 s the butterfly settles onto the flowers for
    // a few seconds — wander collapses, body drops to flower height,
    // wings fold upright with a slow breathing sway.
    float perch = smoothstep(0.68, 0.92, sin(t * 0.13 + ph * 3.7));
    off.xz *= 1.0 - 0.88 * perch;
    off.y = mix(off.y, -0.38, perch);
    pos = iPos + off;
    fwd = normalize(vel + vec3(0.001, 0.0, -0.001));
    // Wing flap with occasional glides.
    float glide = 0.30 + 0.70 * smoothstep(-0.4, 0.5, sin(t * 0.37 + ph * 2.0));
    float flap = sin(t * 17.0 + ph * 7.0) * 1.05 * glide + 0.18;
    flap = mix(flap, 1.22 + sin(t * 1.7 + ph) * 0.06, perch);
    if (abs(aPart) > 0.5) {
      // Rotate the wing around the body (z) axis: tips rise/fall together.
      float ca = cos(flap);
      p = vec3(aPos.x * scale * ca, aPos.y * scale + abs(aPos.x * scale) * sin(flap), p.z);
      n = vec3(n.x * ca, abs(n.x) * sin(flap) + n.y * ca, n.z);
      col = butterflyPalette(tint) * aColor;
    }
    bank = clamp(-vel.x * 0.12, -0.4, 0.4);
  } else if (uKind < 1.5) {
    // ---- bird: slow circle high above, banking into the turn
    float dir = fract(ph * 0.613) < 0.5 ? 1.0 : -1.0;
    float speed = (0.10 + 0.08 * fract(ph * 0.371)) * dir; // rad/s
    float a = ph + t * speed;
    float R = aux;
    pos = iPos + vec3(cos(a) * R, sin(t * 0.45 + ph * 2.0) * 1.3, sin(a) * R);
    fwd = normalize(vec3(-sin(a) * dir, 0.06 * cos(t * 0.45 + ph * 2.0), cos(a) * dir));
    float glide = 0.12 + 0.88 * smoothstep(0.1, 0.75, sin(t * 0.23 + ph * 3.0));
    float flap = sin(t * 3.4 + ph * 5.0) * 0.62 * glide + 0.10;
    if (abs(aPart) > 0.5) {
      float ca = cos(flap);
      p = vec3(aPos.x * scale * ca, aPos.y * scale + abs(aPos.x * scale) * sin(flap), p.z);
      n = vec3(n.x * ca, abs(n.x) * sin(flap) + n.y * ca, n.z);
    }
    bank = dir * 0.38;
    // tint: 0 gull-white .. 1 dark inland silhouette
    col = aColor * mix(vec3(1.0), vec3(0.42, 0.46, 0.52), tint);
  } else if (uKind < 2.5) {
    // ---- fish: periodic leap arc out of the water + splash rings
    float period = 5.0 + 4.0 * fract(ph * 0.371);
    float cyc = fract(t / period + ph);
    float leapT = cyc * period;          // seconds into the cycle
    float p01 = leapT / 0.95;            // leap progress (0.95 s airborne)
    vec3 fwdXZ = vec3(sin(aux), 0.0, -cos(aux)); // aux = heading angle
    if (aPart > 1.5 && aPart < 3.5) {
      // Splash ring pinned to the surface, expanding and fading.
      float delay = aPart > 2.5 ? 0.45 : 0.05;
      float rp = clamp((leapT - delay) / 1.5, 0.0, 1.0);
      float rr = (0.35 + rp * 2.1) * scale;
      pos = iPos + vec3(0.0, 0.04, 0.0);
      vec3 world = pos + vec3(aPos.x * rr, 0.0, aPos.z * rr);
      alpha = (1.0 - rp) * 0.45 * step(0.001, rp) * step(rp, 0.999);
      vColor = col; vNorm = vec3(0.0, 1.0, 0.0); vWorld = world; vAlpha = alpha;
      gl_Position = uProj * uView * vec4(world, 1.0);
      if (alpha < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    float air = step(0.0, p01) * step(p01, 1.0);
    float arc = sin(clamp(p01, 0.0, 1.0) * 3.14159);
    pos = iPos + fwdXZ * ((clamp(p01, 0.0, 1.0) - 0.5) * 2.3 * scale)
        + vec3(0.0, arc * 1.15 * scale - 0.12, 0.0);
    float pitch = atan(cos(clamp(p01, 0.0, 1.0) * 3.14159) * 3.61, 2.3);
    fwd = normalize(fwdXZ * cos(pitch) + vec3(0.0, sin(pitch), 0.0));
    if (aPart > 3.5) p.x += sin(t * 13.0 + ph * 9.0) * 0.10 * scale; // tail wiggle
    p *= air; // hidden underwater between leaps
    // tint: 0 silver-teal .. 1 warm orange
    col = aColor * mix(vec3(0.85, 1.05, 1.05), vec3(1.25, 0.72, 0.42), tint);
  } else {
    // ---- dragonfly: dart-and-hover patrol over the riverbank.
    // A slow gate shrinks the patrol radius to a hover, then releases
    // it into a fast dart; wings beat too fast to resolve (small,
    // rapid flap reads as a glassy blur) and stay translucent.
    float R = aux * (0.22 + 0.78 * smoothstep(-0.25, 0.65, sin(t * 0.31 + ph * 2.3)));
    vec3 off = vec3(
      sin(t * 0.9 + ph) * R + sin(t * 2.7 + ph * 2.0) * 0.35,
      sin(t * 3.1 + ph * 3.0) * 0.14 + sin(t * 7.3 + ph) * 0.03,
      cos(t * 0.73 + ph * 1.4) * R * 0.8 + cos(t * 2.3 + ph) * 0.3);
    vec3 vel = vec3(
      cos(t * 0.9 + ph) * R * 0.9 + cos(t * 2.7 + ph * 2.0) * 0.95,
      0.0,
      -sin(t * 0.73 + ph * 1.4) * R * 0.58 - sin(t * 2.3 + ph) * 0.69);
    pos = iPos + off;
    fwd = normalize(vel + vec3(0.001, 0.0, -0.001));
    float flap = sin(t * 52.0 + ph * 9.0) * 0.38 + 0.12;
    if (abs(aPart) > 0.5) {
      float ca = cos(flap);
      p = vec3(aPos.x * scale * ca, aPos.y * scale + abs(aPos.x * scale) * sin(flap), p.z);
      n = vec3(n.x * ca, abs(n.x) * sin(flap) + n.y * ca, n.z);
      col = vec3(0.82, 0.94, 1.0);
      alpha = 0.38;
    } else {
      // tint: mostly teal/blue, a few ember-red individuals.
      col = aColor * mix(vec3(0.55, 1.15, 1.1), vec3(1.35, 0.5, 0.38),
                         step(0.78, tint));
      alpha = 0.96;
    }
    bank = clamp(-vel.x * 0.10, -0.45, 0.45);
  }

  // Basis from forward: right = fwd x up, up2 = back x right.
  vec3 right = normalize(cross(fwd, vec3(0.0, 1.0, 0.0)) + vec3(0.0001, 0.0, 0.0));
  vec3 up2 = cross(-fwd, right);
  // Bank roll around the forward axis.
  if (bank != 0.0) {
    float cb = cos(bank), sb = sin(bank);
    vec3 r2 = right * cb + up2 * sb;
    up2 = up2 * cb - right * sb;
    right = r2;
  }
  vec3 world = pos + right * p.x + up2 * p.y - fwd * p.z;
  vec3 wn = right * n.x + up2 * n.y - fwd * n.z;
  vColor = col; vNorm = wn; vWorld = world; vAlpha = alpha;
  gl_Position = uProj * uView * vec4(world, 1.0);
}`;

const CRITTER_FS = `#version 300 es
precision highp float;
in vec3 vColor; in vec3 vNorm; in vec3 vWorld; in float vAlpha;
uniform vec3 uSunDir; uniform vec3 uFogColor; uniform vec3 uCamPos;
uniform float uFogDensity;
out vec4 fragColor;
void main(){
  vec3 N = normalize(vNorm);
  if (!gl_FrontFacing) N = -N;
  float wrap = clamp((dot(N, uSunDir) + 0.65) / 1.65, 0.0, 1.0);
  float hemi = 0.5 + 0.5 * N.y;
  vec3 col = vColor * (0.42 + 0.30 * hemi + 0.62 * pow(wrap, 1.4));
  float dist = distance(uCamPos, vWorld);
  float fogF = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  col = mix(col, uFogColor, fogF);
  fragColor = vec4(col, vAlpha);
}`;

// Points: mode 0 = anchored fireflies (aData.xyz = world anchor, w = seed),
// mode 1 = camera-wrapped pollen/dust motes (aData = 4 seeds).
const POINT_VS = `#version 300 es
layout(location=0) in vec4 aData;
uniform mat4 uView; uniform mat4 uProj;
uniform vec3 uCamPos; uniform float uTime; uniform float uMode;
uniform float uAlpha; uniform vec3 uColorA; uniform vec3 uColorB;
uniform vec2 uWind; uniform vec3 uBox;
uniform float uViewportH; uniform float uProjF;
out vec3 vColor; out float vAlpha;
void main(){
  vec3 world; vec3 col; float alpha; float size;
  if (uMode < 0.5) {
    float seed = aData.w;
    float t = uTime;
    world = aData.xyz + vec3(
      sin(t * (0.35 + seed * 0.4) + seed * 43.0) * 0.85,
      sin(t * (0.55 + seed * 0.5) + seed * 71.0) * 0.38,
      cos(t * (0.30 + seed * 0.4) + seed * 29.0) * 0.85);
    // Synchronised wave: blink phase is tied to world position (seed
    // only nudges it), so a pulse of light travels through the forest
    // instead of every firefly twinkling independently.
    float wave = (world.x + world.z) * 0.32;
    float blink = pow(0.5 + 0.5 * sin(t * (1.1 + seed * 0.35) + wave + seed * 9.0), 6.0);
    alpha = uAlpha * (0.12 + 0.88 * blink);
    alpha *= smoothstep(0.8, 2.6, distance(world, uCamPos));
    alpha *= 1.0 - smoothstep(34.0, 46.0, distance(world.xz, uCamPos.xz));
    col = mix(uColorA, uColorB, fract(seed * 7.31));
    size = 0.055 + seed * 0.05;
  } else {
    vec3 base = aData.xyz * uBox;
    vec2 drift = uWind * uTime * (0.5 + aData.w * 0.9);
    vec2 xz = mod(base.xz + drift - uCamPos.xz, uBox.xz) - uBox.xz * 0.5;
    float yy = mod(base.y - uTime * 0.06 * (0.5 + aData.w), uBox.y);
    world = vec3(uCamPos.x + xz.x, uCamPos.y - uBox.y * 0.36 + yy, uCamPos.z + xz.y);
    world.x += sin(uTime * (0.7 + aData.w) + aData.x * 40.0) * 0.35;
    world.z += cos(uTime * (0.6 + aData.w) + aData.z * 40.0) * 0.35;
    float edge = max(abs(xz.x) / (uBox.x * 0.5), abs(xz.y) / (uBox.z * 0.5));
    alpha = uAlpha * (1.0 - smoothstep(0.65, 1.0, edge));
    alpha *= smoothstep(0.7, 2.4, distance(world, uCamPos));
    float tw = 0.5 + 0.5 * sin(uTime * (1.6 + aData.w * 2.4) + aData.x * 80.0);
    alpha *= 0.45 + 0.55 * tw;
    col = mix(uColorA, uColorB, aData.w);
    size = 0.035 + aData.y * 0.04;
  }
  vColor = col; vAlpha = alpha;
  vec4 mv = uView * vec4(world, 1.0);
  gl_Position = uProj * mv;
  float px = size * uProjF * uViewportH * 0.5 / max(-mv.z, 0.1);
  gl_PointSize = clamp(px, 1.0, 26.0);
  if (alpha < 0.004 || mv.z > -0.1) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const POINT_FS = `#version 300 es
precision highp float;
in vec3 vColor; in float vAlpha;
out vec4 fragColor;
void main(){
  vec2 pc = gl_PointCoord - 0.5;
  float d = length(pc);
  float a = vAlpha * (1.0 - smoothstep(0.05, 0.5, d));
  if (a < 0.004) discard;
  fragColor = vec4(vColor, a);
}`;

// ------------------------------------------------------------- placement
// Detail density/tint by zone [plain, desert, forest, hills, beach, sea]:
// expected instances per 4x4 m cell at corridor centre, before the
// corridor falloff. tint: +1 dry/warm, -1 lush/cool.
const DETAIL_TYPES = [
  { name: 'grassTuft', make: grassTuftMesh, cap: 950, attempts: 3, scale: [0.9, 1.7],
    density: [2.2, 0.45, 1.5, 1.0, 0.45, 0], tint: [-0.1, 0.95, -0.2, 0.05, 0.4, 0.2], minRiver: 4.0 },
  { name: 'flowerTuft', make: flowerTuftMesh, cap: 550, attempts: 2, scale: [0.95, 1.55],
    density: [1.15, 0.05, 0.65, 0.4, 0.12, 0], tint: [0, 0.3, -0.05, 0, 0.1, 0], minRiver: 4.0 },
  { name: 'mushroom', make: mushroomMesh, cap: 240, attempts: 1, scale: [0.8, 1.5],
    density: [0.02, 0, 0.55, 0.08, 0, 0], tint: [0, 0, -0.15, 0, 0, 0], minRiver: 4.4 },
  { name: 'shell', make: shellMesh, cap: 380, attempts: 2, scale: [0.85, 1.6],
    density: [0, 0, 0, 0, 1.3, 0.25], tint: [0, 0, 0, 0, 0.05, 0.1], minRiver: 0 },
  { name: 'stone', make: stoneMesh, cap: 420, attempts: 1, scale: [0.7, 1.6],
    density: [0.12, 0.6, 0.2, 0.85, 0.4, 0.05], tint: [0, 0.85, -0.1, 0.05, 0.4, 0.3], minRiver: 4.2 },
  { name: 'reed', make: reedMesh, cap: 280, attempts: 1, scale: [0.85, 1.4],
    density: [0, 0, 0, 0, 0, 0], tint: [-0.1, 0.5, -0.15, 0, 0.15, 0.1], minRiver: 0 },
  { name: 'lilyPad', make: lilyPadMesh, cap: 140, attempts: 1, scale: [0.8, 1.5],
    density: [0, 0, 0, 0, 0, 0], tint: [-0.1, 0.3, -0.15, 0, 0.1, 0], minRiver: 0 },
];
const REED_IDX = 5;
const LILY_IDX = 6;
// Lily-pad chance per 3.5 m of river, by zone (calm vegetated water).
const LILY_CHANCE = [0.55, 0.03, 0.65, 0.3, 0.18, 0];
// Dragonfly patrol chance per 9 m of river, by zone.
const DRAGONFLY_P = [0.5, 0.05, 0.55, 0.3, 0.35, 0];
const REED_CHANCE = [0.6, 0.22, 0.75, 0.55, 0.65, 0.25]; // per 3 m of bank
const DETAIL_CELL = 4;
const CRITTER_CELL = 6;
const QUALITY = [
  { radius: 34, density: 0.45, motes: 180 },
  { radius: 48, density: 0.75, motes: 320 },
  { radius: 62, density: 1.0, motes: 480 },
];
const PUDDLE_Y = [-55, -135, -215, -295, -338];
// Butterfly anchor probability per 6 m cell, by zone.
const BUTTERFLY_P = [0.55, 0.03, 0.45, 0.18, 0.12, 0];
// Fish leap anchor probability per 7 m of river, by zone.
const FISH_P = [0.55, 0.25, 0.6, 0.45, 0.65, 0.7];
// Bird circle probability per 56 m cell, by zone.
const BIRD_P = [0.7, 0.35, 0.55, 0.8, 0.95, 1.0];
// Mote preset per zone: [colorA, colorB, windX, windZ, alpha]
const MOTES = [
  [hex(0xfff3b0), hex(0xd8f0a0), 0.4, 0.15, 0.20],   // plain pollen
  [hex(0xe8c890), hex(0xc9a05e), 2.6, 0.7, 0.26],    // desert dust
  [hex(0xcfe89a), hex(0xffe9a8), 0.45, 0.2, 0.18],   // forest motes
  [hex(0xdfeaf5), hex(0xa8c8e0), 1.0, 0.15, 0.13],   // hills mist flecks
  [hex(0xffffff), hex(0x9fe8f0), 1.1, -0.4, 0.20],   // beach spray
  [hex(0xe8fbff), hex(0x7fd8f0), 0.8, -0.3, 0.20],   // sea sparkle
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
export function createLife(gl, C) {
  const A = makeAdapters(C);
  const detailProg = A.compileProgram(gl, DETAIL_VS, DETAIL_FS);
  const critterProg = A.compileProgram(gl, CRITTER_VS, CRITTER_FS);
  const pointProg = A.compileProgram(gl, POINT_VS, POINT_FS);
  const locs = (prog, names) => {
    const o = {};
    for (const n of names) o[n] = gl.getUniformLocation(prog, n);
    return o;
  };
  const uDetail = locs(detailProg, ['uView', 'uProj', 'uCamPos', 'uTime', 'uCullR',
    'uWind', 'uLifeScale', 'uPlayer', 'uSunDir', 'uFogColor', 'uFogDensity']);
  const uCritter = locs(critterProg, ['uView', 'uProj', 'uCamPos', 'uTime', 'uKind',
    'uSunDir', 'uFogColor', 'uFogDensity']);
  const uPoint = locs(pointProg, ['uView', 'uProj', 'uCamPos', 'uTime', 'uMode',
    'uAlpha', 'uColorA', 'uColorB', 'uWind', 'uBox', 'uViewportH', 'uProjF']);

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
      buf(new Float32Array(mesh.aux), 1, 3, 0),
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

  const detailLayers = DETAIL_TYPES.map((t) => ({ def: t, ...makeInstanced(t.make(), t.cap) }));
  const butterflyLayer = makeInstanced(butterflyMesh(), 56);
  const birdLayer = makeInstanced(birdMesh(), 28);
  const fishLayer = makeInstanced(fishMesh(), 44);
  const dragonflyLayer = makeInstanced(dragonflyMesh(), 24);

  // Firefly anchors (world xyz + seed), rebuilt with critters.
  const FIREFLY_CAP = 240;
  const fireflyData = new Float32Array(FIREFLY_CAP * 4);
  let fireflyCount = 0;
  const fireflyVao = gl.createVertexArray();
  gl.bindVertexArray(fireflyVao);
  const fireflyBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, fireflyBuf);
  gl.bufferData(gl.ARRAY_BUFFER, FIREFLY_CAP * 16, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  // Mote seeds (static).
  const MOTE_CAP = 480;
  const moteSeeds = new Float32Array(MOTE_CAP * 4);
  for (let i = 0; i < MOTE_CAP; i++) {
    moteSeeds[i * 4] = hash2(i, 1, 71); moteSeeds[i * 4 + 1] = hash2(i, 2, 71);
    moteSeeds[i * 4 + 2] = hash2(i, 3, 71); moteSeeds[i * 4 + 3] = hash2(i, 4, 71);
  }
  const moteVao = gl.createVertexArray();
  gl.bindVertexArray(moteVao);
  const moteBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, moteBuf);
  gl.bufferData(gl.ARRAY_BUFFER, moteSeeds, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  let builtDetailCell = null, builtCritterCell = null, builtTier = -1;
  let rebuilds = 0, lastDrawCalls = 0, curTier = 2, curRadius = QUALITY[2].radius;

  function keepOut(x, z) {
    for (const [px, py] of puddleSpots) {
      const dx = x - px, dz = z - py;
      if (dx * dx + dz * dz < 20) return true; // radius ~4.5
    }
    if (z < 2 && z > -352) {
      const k0 = Math.round((-12 - z) / 9.5);
      for (let k = k0 - 1; k <= k0 + 1; k++) {
        if (k < 0 || k > 35) continue;
        const dx = x - dewSpots[k][0], dz = z - dewSpots[k][1];
        if (dx * dx + dz * dz < 2.0) return true; // radius ~1.4
      }
    }
    return false;
  }

  function pushInstance(layer, x, y, z, scale, rotOrPhase, tint, aux) {
    if (layer.count >= layer.cap) { layer.overflow++; return; }
    const o = layer.count * 7, d = layer.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = z;
    d[o + 3] = scale; d[o + 4] = rotOrPhase; d[o + 5] = tint; d[o + 6] = aux;
    layer.count++;
  }

  // Deterministic shuffle so a drawn prefix (ambient_life scaling) is a
  // spatially unbiased subset.
  function shuffleInstances(layer, seedA, seedB) {
    const rng = cellRng(seedA, seedB, 97);
    const d = layer.data;
    for (let i = layer.count - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      if (j === i) continue;
      for (let k = 0; k < 7; k++) {
        const tmp = d[i * 7 + k]; d[i * 7 + k] = d[j * 7 + k]; d[j * 7 + k] = tmp;
      }
    }
  }
  function shuffleFireflies(seedA, seedB) {
    const rng = cellRng(seedA, seedB, 101);
    for (let i = fireflyCount - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      if (j === i) continue;
      for (let k = 0; k < 4; k++) {
        const tmp = fireflyData[i * 4 + k];
        fireflyData[i * 4 + k] = fireflyData[j * 4 + k];
        fireflyData[j * 4 + k] = tmp;
      }
    }
  }

  function upload(layer) {
    gl.bindBuffer(gl.ARRAY_BUFFER, layer.instBuf);
    if (layer.count > 0) {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, layer.data.subarray(0, layer.count * 7));
    }
  }

  // Corridor falloff: full density near the river banks, fading to a
  // sparse tail by ~30 m out (props.js covers the wide valley).
  function corridorFactorD(d) {
    if (d < 9) return 1;
    if (d > 30) return 0.08;
    const t = (d - 9) / 21;
    return 1 - 0.92 * t * t * (3 - 2 * t);
  }

  function rebuildDetail(centerX, centerZ, tier) {
    const q = QUALITY[tier];
    curRadius = q.radius;
    const genR = q.radius + 6, genR2 = genR * genR;
    for (const layer of detailLayers) { layer.count = 0; layer.overflow = 0; }

    const cx0 = Math.floor((centerX - genR) / DETAIL_CELL), cx1 = Math.floor((centerX + genR) / DETAIL_CELL);
    const cz0 = Math.floor((centerZ - genR) / DETAIL_CELL), cz1 = Math.floor((centerZ + genR) / DETAIL_CELL);
    for (let cz = cz0; cz <= cz1; cz++) {
      // River x at the row centre: corridor falloff uses this approximation
      // (error < 0.8 m); the exact river distance is checked after accept.
      const rowRiverX = A.riverX((cz + 0.5) * DETAIL_CELL);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let ti = 0; ti < DETAIL_TYPES.length; ti++) {
          const def = DETAIL_TYPES[ti];
          if (ti === REED_IDX || ti === LILY_IDX) continue; // dedicated scans below
          const maxDensity = Math.max(...def.density);
          if (maxDensity <= 0) continue;
          const rng = cellRng(cx, cz, ti * 17 + 103);
          for (let a = 0; a < def.attempts; a++) {
            const rAccept = rng(), jx = rng(), jz = rng(), rScale = rng();
            const rRot = rng(), rTint = rng(), rPhase = rng();
            const x = (cx + jx) * DETAIL_CELL, z = (cz + jz) * DETAIL_CELL;
            const zone = clamp(A.zoneAt(z) | 0, 0, 5);
            const expected = def.density[zone];
            if (expected <= 0) continue;
            const dx = x - centerX, dz = z - centerZ;
            if (dx * dx + dz * dz > genR2) continue;
            if (Math.abs(x) > 84 || z > 30 || z < -352) continue;
            if (rAccept >= (expected / def.attempts) * q.density *
                corridorFactorD(Math.abs(x - rowRiverX))) continue;
            if (Math.abs(x - A.riverX(z)) < def.minRiver) continue;
            if (keepOut(x, z)) continue;
            const h = A.terrainHeight(x, z);
            if (def.name === 'shell' && h < -0.55) continue; // not underwater
            if (h < -1.2) continue;
            const scale = def.scale[0] + rScale * (def.scale[1] - def.scale[0]);
            const tint = clamp(def.tint[zone] + (rTint - 0.5) * 0.5, -1, 1);
            pushInstance(detailLayers[ti], x, h - 0.02, z, scale,
              rRot * TAU, tint, rPhase * TAU);
          }
        }
      }
    }

    // Reeds: riverbank scan, just outside the playable water edge.
    {
      const layer = detailLayers[REED_IDX], def = DETAIL_TYPES[REED_IDX];
      const y0 = Math.floor((centerZ - genR) / 3), y1 = Math.ceil((centerZ + genR) / 3);
      for (let yi = y0; yi <= y1; yi++) {
        const rng = cellRng(yi, 881, 7);
        const rAccept = rng(), rSide = rng(), rOff = rng(), rJit = rng();
        const rScale = rng(), rRot = rng(), rTint = rng(), rPhase = rng();
        const z = yi * 3 + rJit * 2.2;
        const zone = clamp(A.zoneAt(z) | 0, 0, 5);
        if (rAccept >= REED_CHANCE[zone] * q.density) continue;
        const x = A.riverX(z) + (rSide < 0.5 ? -1 : 1) * (4.1 + rOff * 2.0);
        const dx = x - centerX, dz = z - centerZ;
        if (dx * dx + dz * dz > genR2 || Math.abs(x) > 84 || z > 30 || z < -350) continue;
        if (keepOut(x, z)) continue;
        const scale = def.scale[0] + rScale * (def.scale[1] - def.scale[0]);
        const tint = clamp(def.tint[zone] + (rTint - 0.5) * 0.5, -1, 1);
        pushInstance(layer, x, A.terrainHeight(x, z) - 0.05, z, scale,
          rRot * TAU, tint, rPhase * TAU);
      }
    }

    // Lily pads: floating at the calm water edge, inside the reed line.
    {
      const layer = detailLayers[LILY_IDX], def = DETAIL_TYPES[LILY_IDX];
      const y0 = Math.floor((centerZ - genR) / 3.5), y1 = Math.ceil((centerZ + genR) / 3.5);
      for (let yi = y0; yi <= y1; yi++) {
        const rng = cellRng(yi, 991, 13);
        const rAccept = rng(), rSide = rng(), rOff = rng(), rJit = rng();
        const rScale = rng(), rRot = rng(), rTint = rng(), rPhase = rng();
        const z = yi * 3.5 + rJit * 2.6;
        const zone = clamp(A.zoneAt(z) | 0, 0, 5);
        if (rAccept >= LILY_CHANCE[zone] * q.density) continue;
        const x = A.riverX(z) + (rSide < 0.5 ? -1 : 1) * (2.7 + rOff * 1.1);
        const dx = x - centerX, dz = z - centerZ;
        if (dx * dx + dz * dz > genR2 || Math.abs(x) > 84 || z > 26 || z < -345) continue;
        const scale = def.scale[0] + rScale * (def.scale[1] - def.scale[0]);
        const tint = clamp(def.tint[zone] + (rTint - 0.5) * 0.5, -1, 1);
        pushInstance(layer, x, -0.42, z, scale, rRot * TAU, tint, rPhase * TAU);
      }
    }

    for (const layer of detailLayers) upload(layer);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  function rebuildCritters(centerX, centerZ, tier) {
    const q = QUALITY[tier];
    for (const layer of [butterflyLayer, birdLayer, fishLayer, dragonflyLayer]) {
      layer.count = 0; layer.overflow = 0;
    }
    fireflyCount = 0;

    // Butterflies + fireflies share a 6 m cell scan near the corridor.
    {
      const R = 44, R2 = R * R;
      const cx0 = Math.floor((centerX - R) / CRITTER_CELL), cx1 = Math.floor((centerX + R) / CRITTER_CELL);
      const cz0 = Math.floor((centerZ - R) / CRITTER_CELL), cz1 = Math.floor((centerZ + R) / CRITTER_CELL);
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          // Butterfly anchor over flowers: bank-to-meadow band.
          {
            const rng = cellRng(cx, cz, 211);
            const rAccept = rng(), jx = rng(), jz = rng(), rScale = rng();
            const rPhase = rng(), rTint = rng(), rAux = rng();
            const x = (cx + jx) * CRITTER_CELL, z = (cz + jz) * CRITTER_CELL;
            const zone = clamp(A.zoneAt(z) | 0, 0, 5);
            const dx = x - centerX, dz = z - centerZ;
            const riverD = Math.abs(x - A.riverX(z));
            if (dx * dx + dz * dz <= R2 && riverD > 4.5 && riverD < 24 &&
                z <= 28 && z > -348 &&
                rAccept < BUTTERFLY_P[zone] * (0.35 + 0.65 * q.density)) {
              pushInstance(butterflyLayer, x, A.terrainHeight(x, z) + 0.85, z,
                0.7 + rScale * 0.4, rPhase * TAU, rTint, 1.6 + rAux * 1.7);
            }
          }
          // Fireflies: forest shade only (plus a whisper at the forest
          // edges via zone of the anchor cell), low over the ground.
          {
            const rng = cellRng(cx, cz, 223);
            for (let a = 0; a < 3; a++) {
              const rAccept = rng(), jx = rng(), jz = rng(), rH = rng(), rSeed = rng();
              const x = (cx + jx) * CRITTER_CELL, z = (cz + jz) * CRITTER_CELL;
              const zone = clamp(A.zoneAt(z) | 0, 0, 5);
              if (zone !== 2) continue;
              const dx = x - centerX, dz = z - centerZ;
              const riverD = Math.abs(x - A.riverX(z));
              if (dx * dx + dz * dz > R2 || riverD < 3.8 || riverD > 22) continue;
              if (rAccept >= 0.85 * q.density) continue;
              if (fireflyCount >= FIREFLY_CAP) break;
              const o = fireflyCount * 4;
              fireflyData[o] = x;
              fireflyData[o + 1] = A.terrainHeight(x, z) + 0.5 + rH * 1.7;
              fireflyData[o + 2] = z;
              fireflyData[o + 3] = rSeed;
              fireflyCount++;
            }
          }
        }
      }
    }

    // Fish: leap anchors along the river; in the sea, a loose grid.
    {
      const R = 58;
      const y0 = Math.floor((centerZ - R) / 7), y1 = Math.ceil((centerZ + R) / 7);
      for (let yi = y0; yi <= y1; yi++) {
        const rng = cellRng(yi, 337, 11);
        const rAccept = rng(), rOff = rng(), rJit = rng(), rScale = rng();
        const rPhase = rng(), rTint = rng(), rHead = rng();
        const z = yi * 7 + rJit * 5.0;
        const zone = clamp(A.zoneAt(z) | 0, 0, 5);
        if (z > 24) continue;
        if (rAccept >= FISH_P[zone] * (0.4 + 0.6 * q.density)) continue;
        let x, waterY;
        if (zone === 5 || z < -348) {
          x = (rOff - 0.5) * 110; // open-sea leaps, world-anchored like the rest
          if (Math.abs(x - centerX) > 65) continue;
          waterY = -0.62;
        } else {
          x = A.riverX(z) + (rOff - 0.5) * 4.2;
          waterY = -0.48;
        }
        if (Math.abs(x) > 86) continue;
        // Heading mostly downstream-to-sea (north, -z) with jitter;
        // sea fish head any way.
        const heading = zone === 5 ? rHead * TAU : (rHead - 0.5) * 1.1;
        pushInstance(fishLayer, x, waterY, z,
          0.7 + rScale * 0.55, rPhase * TAU, rTint, heading);
      }
    }

    // Dragonflies: patrol anchors just off the banks, low over the water.
    {
      const R = 52;
      const y0 = Math.floor((centerZ - R) / 9), y1 = Math.ceil((centerZ + R) / 9);
      for (let yi = y0; yi <= y1; yi++) {
        const rng = cellRng(yi, 401, 17);
        const rAccept = rng(), rSide = rng(), rOff = rng(), rJit = rng();
        const rScale = rng(), rPhase = rng(), rTint = rng(), rAux = rng(), rH = rng();
        const z = yi * 9 + rJit * 6.0;
        const zone = clamp(A.zoneAt(z) | 0, 0, 5);
        if (z > 24 || z < -348) continue;
        if (rAccept >= DRAGONFLY_P[zone] * (0.4 + 0.6 * q.density)) continue;
        const x = A.riverX(z) + (rSide < 0.5 ? -1 : 1) * (3.2 + rOff * 2.6);
        if (Math.abs(x) > 84 || Math.abs(x - centerX) > R + 8) continue;
        const y = Math.max(A.terrainHeight(x, z), -0.48) + 0.85 + rH * 0.8;
        pushInstance(dragonflyLayer, x, y, z,
          0.8 + rScale * 0.45, rPhase * TAU, rTint, 1.2 + rAux * 1.6);
      }
    }

    // Birds: big 56 m cells, high circles; visible from far, so the scan
    // reaches well past the detail radius.
    {
      const CELL = 56, R = 150, R2 = R * R;
      const cx0 = Math.floor((centerX - R) / CELL), cx1 = Math.floor((centerX + R) / CELL);
      const cz0 = Math.floor((centerZ - R) / CELL), cz1 = Math.floor((centerZ + R) / CELL);
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const rng = cellRng(cx, cz, 349);
          const rAccept = rng(), jx = rng(), jz = rng(), rScale = rng();
          const rPhase = rng(), rTint = rng(), rAux = rng(), rH = rng();
          const x = (cx + jx) * CELL, z = (cz + jz) * CELL;
          const zone = clamp(A.zoneAt(z) | 0, 0, 5);
          const dx = x - centerX, dz = z - centerZ;
          if (dx * dx + dz * dz > R2 || z > 60 || z < -460) continue;
          if (rAccept >= BIRD_P[zone] * (0.45 + 0.55 * q.density)) continue;
          const ground = clamp(A.terrainHeight(clamp(x, -80, 80), clamp(z, -400, 28)), -2, 14);
          // Gull-pale at beach/sea, darker inland (tint 0..1).
          const tint = zone >= 4 ? rTint * 0.25 : 0.45 + rTint * 0.55;
          pushInstance(birdLayer, x, ground + 17 + rH * 13, z,
            1.15 + rScale * 0.9, rPhase * TAU, tint, 11 + rAux * 16);
        }
      }
    }

    const seedA = Math.floor(centerX / CRITTER_CELL), seedB = Math.floor(centerZ / CRITTER_CELL);
    shuffleInstances(butterflyLayer, seedA, seedB);
    shuffleInstances(birdLayer, seedA + 31, seedB);
    shuffleInstances(fishLayer, seedA, seedB + 57);
    shuffleInstances(dragonflyLayer, seedA + 71, seedB + 3);
    shuffleFireflies(seedA + 13, seedB + 7);

    for (const layer of [butterflyLayer, birdLayer, fishLayer, dragonflyLayer]) upload(layer);
    gl.bindBuffer(gl.ARRAY_BUFFER, fireflyBuf);
    if (fireflyCount > 0) {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, fireflyData.subarray(0, fireflyCount * 4));
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  function draw(ctx = {}) {
    const scene = ctx.scene || null;
    const sceneLen = scene && typeof scene.length === 'number' ? scene.length : 0;
    const at = (i) => (sceneLen > i && finite(scene[i]) ? scene[i] : null);
    const time = finite(ctx.time) ? ctx.time
      : at(21) !== null ? scene[21] : performance.now() / 1000;
    const view = ctx.view || IDENTITY, proj = ctx.proj || IDENTITY;
    let camPos = ctx.camPos;
    if (!camPos || !finite(camPos[0]) || !finite(camPos[2])) {
      const px = at(0) !== null ? scene[0] : 0, py = at(1) !== null ? scene[1] : 0;
      camPos = [px, A.terrainHeight(px, py) + 4.4, py + 8.5];
    }
    const tier = qualityTier(ctx.quality);
    const detailCell = Math.floor(camPos[0] / DETAIL_CELL) + ':' + Math.floor(camPos[2] / DETAIL_CELL);
    const critterCell = Math.floor(camPos[0] / CRITTER_CELL) + ':' + Math.floor(camPos[2] / CRITTER_CELL);
    if (tier !== builtTier) { builtDetailCell = null; builtCritterCell = null; builtTier = tier; curTier = tier; }
    if (detailCell !== builtDetailCell) {
      builtDetailCell = detailCell; rebuilds++;
      rebuildDetail(camPos[0], camPos[2], tier);
    }
    if (critterCell !== builtCritterCell) {
      builtCritterCell = critterCell; rebuilds++;
      rebuildCritters(camPos[0], camPos[2], tier);
    }

    const zone = at(18) !== null
      ? clamp(scene[18] | 0, 0, 5) : clamp(A.zoneAt(camPos[2]) | 0, 0, 5);
    const gameY = at(1) !== null ? scene[1] : camPos[2];
    const shade = at(36) !== null ? clamp(scene[36], 0, 1) : 0;
    const ambient = at(78) !== null
      ? clamp(scene[78], 0, 1)
      : ambientLifeFallback(zone, shade, time);
    const rain = at(56) !== null ? clamp(scene[56], 0, 1) : 0;
    const windX = at(54) !== null ? clamp(scene[54], -3, 3) : 0;
    const windY = at(55) !== null ? clamp(scene[55], -3, 3) : 0;

    const atmo = A.atmosphere(zone, gameY, time);
    const fog = atmo.fog, fogDensity = atmo.density;
    let calls = 0;

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // 1) Corridor detail (opaque). Slight scale breathing with
    //    ambient_life keeps the layer feeling alive without popping.
    gl.useProgram(detailProg);
    gl.uniformMatrix4fv(uDetail.uView, false, view);
    gl.uniformMatrix4fv(uDetail.uProj, false, proj);
    gl.uniform3f(uDetail.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform1f(uDetail.uTime, time);
    gl.uniform1f(uDetail.uCullR, curRadius);
    gl.uniform2f(uDetail.uWind, windX, windY);
    gl.uniform1f(uDetail.uLifeScale, 0.88 + 0.12 * ambient);
    // Droplet world XZ for the proximity bend (far away when unknown).
    gl.uniform2f(uDetail.uPlayer,
      at(0) !== null ? scene[0] : 9999, at(1) !== null ? scene[1] : 9999);
    gl.uniform3f(uDetail.uSunDir, A.sun[0], A.sun[1], A.sun[2]);
    gl.uniform3f(uDetail.uFogColor, fog[0], fog[1], fog[2]);
    gl.uniform1f(uDetail.uFogDensity, fogDensity);
    for (const layer of detailLayers) {
      if (layer.count === 0) continue;
      gl.bindVertexArray(layer.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, layer.verts, layer.count);
      calls++;
    }

    // 2) Critters. Drawn prefix scales with ambient_life (never fully
    //    empty in dry weather); rain grounds butterflies.
    const lifeFrac = 0.25 + 0.75 * ambient;
    const critterPasses = [
      [butterflyLayer, 0, lifeFrac * (1 - 0.85 * rain)],
      [birdLayer, 1, 0.4 + 0.6 * ambient],
      [fishLayer, 2, lifeFrac],
      [dragonflyLayer, 3, lifeFrac * (1 - 0.9 * rain)],
    ];
    gl.useProgram(critterProg);
    gl.uniformMatrix4fv(uCritter.uView, false, view);
    gl.uniformMatrix4fv(uCritter.uProj, false, proj);
    gl.uniform3f(uCritter.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform1f(uCritter.uTime, time);
    gl.uniform3f(uCritter.uSunDir, A.sun[0], A.sun[1], A.sun[2]);
    gl.uniform3f(uCritter.uFogColor, fog[0], fog[1], fog[2]);
    gl.uniform1f(uCritter.uFogDensity, fogDensity);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    for (const [layer, kind, frac] of critterPasses) {
      const n = Math.min(layer.count, Math.ceil(layer.count * clamp(frac, 0, 1)));
      if (n === 0) continue;
      gl.uniform1f(uCritter.uKind, kind);
      gl.bindVertexArray(layer.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, layer.verts, n);
      calls++;
    }

    // 3) Glow points: fireflies (forest shade) + pollen/dust motes.
    gl.useProgram(pointProg);
    gl.uniformMatrix4fv(uPoint.uView, false, view);
    gl.uniformMatrix4fv(uPoint.uProj, false, proj);
    gl.uniform3f(uPoint.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform1f(uPoint.uTime, time);
    gl.uniform1f(uPoint.uViewportH, gl.drawingBufferHeight || 720);
    gl.uniform1f(uPoint.uProjF, finite(proj[5]) && proj[5] > 0 ? proj[5] : 1.4);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE); // additive glow
    gl.depthMask(false);

    const fireflyAlpha = ambient * (1 - 0.8 * rain) * (0.35 + 0.65 * shade);
    const fireflyN = Math.min(fireflyCount,
      Math.ceil(fireflyCount * clamp(0.2 + 0.8 * ambient, 0, 1)));
    if (fireflyN > 0 && fireflyAlpha > 0.02) {
      gl.uniform1f(uPoint.uMode, 0);
      gl.uniform1f(uPoint.uAlpha, 0.85 * fireflyAlpha);
      gl.uniform3f(uPoint.uColorA, 0.75, 1.0, 0.35);
      gl.uniform3f(uPoint.uColorB, 1.0, 0.85, 0.30);
      gl.uniform2f(uPoint.uWind, 0, 0);
      gl.uniform3f(uPoint.uBox, 1, 1, 1);
      gl.bindVertexArray(fireflyVao);
      gl.drawArrays(gl.POINTS, 0, fireflyN);
      calls++;
    }

    const mote = MOTES[zone];
    const moteAlpha = mote[4] * (0.35 + 0.65 * ambient) * (1 - 0.6 * rain);
    if (moteAlpha > 0.01) {
      gl.uniform1f(uPoint.uMode, 1);
      gl.uniform1f(uPoint.uAlpha, moteAlpha);
      gl.uniform3f(uPoint.uColorA, mote[0][0], mote[0][1], mote[0][2]);
      gl.uniform3f(uPoint.uColorB, mote[1][0], mote[1][1], mote[1][2]);
      gl.uniform2f(uPoint.uWind, mote[2] + windX * 1.5, mote[3] + windY * 1.5);
      gl.uniform3f(uPoint.uBox, 38, 11, 38);
      gl.bindVertexArray(moteVao);
      gl.drawArrays(gl.POINTS, 0, QUALITY[curTier].motes);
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
    for (const layer of detailLayers) {
      instances[layer.def.name] = layer.count;
      total += layer.count;
      triangles += layer.count * (layer.verts / 3);
      overflow += layer.overflow;
    }
    const critters = {
      butterflies: butterflyLayer.count,
      birds: birdLayer.count,
      fish: fishLayer.count,
      dragonflies: dragonflyLayer.count,
      fireflies: fireflyCount,
    };
    triangles += butterflyLayer.count * (butterflyLayer.verts / 3)
      + birdLayer.count * (birdLayer.verts / 3)
      + fishLayer.count * (fishLayer.verts / 3)
      + dragonflyLayer.count * (dragonflyLayer.verts / 3);
    overflow += butterflyLayer.overflow + birdLayer.overflow + fishLayer.overflow
      + dragonflyLayer.overflow;
    return {
      instances, critters, totalInstances: total,
      triangles: Math.round(triangles), overflow,
      drawCalls: lastDrawCalls, rebuilds,
      qualityTier: curTier, cullRadius: curRadius,
    };
  }

  function dispose() {
    for (const layer of [...detailLayers, butterflyLayer, birdLayer, fishLayer, dragonflyLayer]) {
      gl.deleteVertexArray(layer.vao);
      gl.deleteBuffer(layer.instBuf);
      for (const b of layer.buffers) gl.deleteBuffer(b);
    }
    gl.deleteVertexArray(fireflyVao);
    gl.deleteBuffer(fireflyBuf);
    gl.deleteVertexArray(moteVao);
    gl.deleteBuffer(moteBuf);
    gl.deleteProgram(detailProg);
    gl.deleteProgram(critterProg);
    gl.deleteProgram(pointProg);
  }

  return { draw, counts, dispose };
}

export default createLife;

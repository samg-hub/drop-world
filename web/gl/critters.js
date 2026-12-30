// Drop World — critters / enemies (race worker 08).
//
// export createCritters(gl, C) -> { draw(ctx), counts(), dispose() }
//   ctx = { scene, view, proj, camPos, time, quality }
//   scene indices used: 0 x, 1 y, 11 jump_z, 18 zone, 21 time_s,
//     36 shade, 56 rain_t (if present), 71 sun_sprite_x, 72 sun_sprite_y,
//     73 beetle_x, 74 beetle_y, 75 bird_x, 76 bird_y, 77 threat_t.
//   73-76 are the NEAREST beetle/bird (Blood collision truth / HUD use);
//   this module draws every beetle/bird by recomputing the deterministic
//   tables below, which are identical to work/race/08-critters.md (Blood).
//   The sun sprite is stateful (it chases), so its position comes from
//   scene[71..72] only; (-999,-999) means inactive/hidden.
//   Time MUST be scene[21] (sim time) when present so render and Blood
//   collision agree; ctx.time is only a fallback for standalone use.
//
// Draw order (coordinator): terrain -> props -> critters -> water -> HUD.
//   Inside: ground telegraphs/shadows/aura (blend, no depth write),
//   opaque bodies, then the additive sun glow billboard. 3 draw calls.
// World mapping: X = game x, Z = game y, Y = up (see common.js).

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const TAU = Math.PI * 2;

// ------------------------------------------------- shared deterministic data
// IDENTICAL to the Blood tables in work/race/08-critters.md. Change both.
// Beetle: [centerY, riverOffset, patrolAmp, periodS, phase01] (forest).
export const BEETLES = [
  [-152, -2.0, 6.0, 13.0, 0.00],
  [-166,  2.5, 7.0, 15.0, 0.37],
  [-180, -1.0, 5.5, 12.0, 0.71],
  [-194,  3.0, 7.5, 16.0, 0.19],
  [-207, -3.0, 6.5, 14.0, 0.53],
  [-216,  1.0, 5.0, 12.5, 0.86],
];
// Bird: [centerY, dir(+1 eastbound/-1 westbound), periodS, phase01].
// First three hills, last two beach.
export const BIRDS = [
  [-238,  1, 15.0, 0.00],
  [-264, -1, 17.0, 0.42],
  [-288,  1, 14.0, 0.73],
  [-312, -1, 13.0, 0.25],
  [-334,  1, 15.5, 0.61],
];
export const CRITTER = {
  sunAuraR: 4.5,      // heat-aura drain radius (Blood)
  sunStandR: 2.2,     // sun hover standoff from droplet
  beetleHitR: 0.95,
  birdHitR: 1.15,
  birdSwoopFrac: 0.42,
  birdSpan: 18,       // swoop crosses riverX(cy) +/- 18 m
};

const riverX = (y) => 18 * Math.sin(y * 0.018) + 10 * Math.sin(y * 0.007 + 1.7);
const fract = (v) => v - Math.floor(v);

// Beetle ground position at sim time t. Pure function of t.
export function beetlePos(k, t, out = [0, 0]) {
  const [cy, off, amp, period, phase] = BEETLES[clamp(k | 0, 0, BEETLES.length - 1)];
  const w = TAU / period;
  out[0] = riverX(cy) + off + amp * Math.sin(w * t + phase * TAU);
  out[1] = cy + 1.1 * Math.sin((TAU / (period * 1.7)) * t + phase * 4.0);
  return out;
}

// Bird ground position + altitude at sim time t. Pure function of t.
// out = [x, y, alt, swoop01] where swoop01 is 0..1 during the low pass,
// -1 during the high return leg. Blood hit test: alt < 1.6, dist < 1.15.
export function birdPos(k, t, out = [0, 0, 0, 0]) {
  const [cy, dir, period, phase] = BIRDS[clamp(k | 0, 0, BIRDS.length - 1)];
  const cx = riverX(cy);
  const u = fract(t / period + phase);
  if (u < CRITTER.birdSwoopFrac) {
    const s = u / CRITTER.birdSwoopFrac;
    const sn = Math.sin(Math.PI * s);
    out[0] = cx + dir * (-CRITTER.birdSpan + 2 * CRITTER.birdSpan * s);
    out[1] = cy + 2.8 * sn;
    const d = 1 - sn;
    out[2] = 0.85 + 6.4 * d * d * (0.35 + 0.65 * d); // polynomial: Blood-identical
    out[3] = s;
  } else {
    const v = (u - CRITTER.birdSwoopFrac) / (1 - CRITTER.birdSwoopFrac);
    const sv = v * v * (3 - 2 * v); // smooth return, no teleport at joins
    const sn = Math.sin(Math.PI * v);
    out[0] = cx + dir * (CRITTER.birdSpan - 2 * CRITTER.birdSpan * sv);
    out[1] = cy - 6.0 * sn;
    out[2] = 7.25 + 2.5 * sn;
    out[3] = -1;
  }
  return out;
}

// ------------------------------------------------------------------ shaders
const SOLID_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 aColor;
uniform mat4 uView; uniform mat4 uProj;
out vec4 vColor; out vec3 vWorld;
void main(){
  vColor = aColor; vWorld = aPos;
  gl_Position = uProj * uView * vec4(aPos, 1.0);
}`;
const SOLID_FS = `#version 300 es
precision highp float;
in vec4 vColor; in vec3 vWorld;
uniform vec3 uCamPos; uniform vec3 uFogColor; uniform float uFogDensity;
out vec4 fragColor;
void main(){
  float dist = distance(uCamPos, vWorld);
  float fogF = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  vec3 col = mix(vColor.rgb, uFogColor, fogF);
  float a = vColor.a * (1.0 - fogF * 0.55);
  if (a < 0.004) discard;
  fragColor = vec4(col, a);
}`;

// Sun sprite: camera-facing quad, face + rotating rays drawn in SDF.
const SUN_VS = `#version 300 es
layout(location=0) in vec2 aCorner;
uniform mat4 uView; uniform mat4 uProj;
uniform vec3 uCenter; uniform vec3 uRight; uniform vec3 uUp;
uniform float uSize;
out vec2 vUv;
void main(){
  vUv = aCorner;
  vec3 world = uCenter + (uRight * aCorner.x + uUp * aCorner.y) * uSize;
  gl_Position = uProj * uView * vec4(world, 1.0);
}`;
const SUN_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform float uTime; uniform float uAlpha; uniform float uThreat;
out vec4 fragColor;
float disc(vec2 p, float r){ return 1.0 - smoothstep(r - 0.03, r + 0.03, length(p)); }
void main(){
  vec2 p = vUv;                       // -1..1 across the quad
  float r = length(p);
  float ang = atan(p.y, p.x);
  // Rotating triangular rays, longer/brighter as threat rises.
  float rayWave = 0.5 + 0.5 * sin(ang * 12.0 + uTime * 0.9);
  float rayLen = 0.62 + 0.30 * pow(rayWave, 3.0) * (0.7 + 0.5 * uThreat);
  float rays = (1.0 - smoothstep(rayLen - 0.10, rayLen, r)) * step(0.34, r);
  // Soft outer glow.
  float glow = exp(-r * r * 3.2) * 0.55;
  // Core body.
  float core = disc(p, 0.46);
  vec3 col = vec3(1.0, 0.62, 0.16) * rays
           + vec3(1.0, 0.72, 0.25) * glow
           + mix(vec3(1.0, 0.80, 0.30), vec3(1.0, 0.62, 0.18), uThreat) * core;
  float a = clamp(rays * 0.85 + glow + core, 0.0, 1.0);
  // Face, in core space (disc radius 0.46). Blink every ~3.7 s.
  vec2 f = p / 0.46;
  float blink = smoothstep(0.965, 1.0, fract(uTime / 3.7));
  float eyeH = mix(0.10, 0.015, blink);
  float eyes = disc(vec2((f.x + 0.34) * 1.0, (f.y - 0.12) / max(eyeH / 0.10, 0.15)), 0.10)
             + disc(vec2((f.x - 0.34) * 1.0, (f.y - 0.12) / max(eyeH / 0.10, 0.15)), 0.10);
  float cheeks = disc(f - vec2(-0.52, -0.18), 0.16) + disc(f - vec2(0.52, -0.18), 0.16);
  // Mouth: small o when calm, open grin when the aura is biting.
  float mouthR = mix(0.10, 0.20, uThreat);
  float mouth = disc(vec2(f.x, (f.y + 0.30) * 1.25), mouthR) * core;
  // Angled brows appear with threat (readable intent, still cute).
  float browL = (1.0 - smoothstep(0.035, 0.07, abs(f.y - 0.34 + (f.x + 0.34) * 0.55 * uThreat)))
              * step(abs(f.x + 0.34), 0.20) * uThreat;
  float browR = (1.0 - smoothstep(0.035, 0.07, abs(f.y - 0.34 - (f.x - 0.34) * 0.55 * uThreat)))
              * step(abs(f.x - 0.34), 0.20) * uThreat;
  col = mix(col, vec3(0.45, 0.20, 0.05), clamp(eyes, 0.0, 1.0) * 0.9 * core);
  col = mix(col, vec3(1.0, 0.45, 0.25), clamp(cheeks, 0.0, 1.0) * 0.45 * core);
  col = mix(col, vec3(0.50, 0.16, 0.04), mouth * 0.85);
  col = mix(col, vec3(0.45, 0.20, 0.05), clamp(browL + browR, 0.0, 1.0) * 0.8 * core);
  fragColor = vec4(col, a * uAlpha);
}`;

// ------------------------------------------------------------------- module
export function createCritters(gl, C) {
  C = C || {};
  const terrainHeight = typeof C.terrainHeight === 'function'
    ? (x, y) => { const h = C.terrainHeight(x, y); return finite(h) ? h : 0; }
    : () => 0;
  const compile = typeof C.compileProgram === 'function'
    ? (vs, fs) => C.compileProgram(gl, vs, fs)
    : (vs, fs) => {
        const sh = (type, src) => {
          const s = gl.createShader(type);
          gl.shaderSource(s, src); gl.compileShader(s);
          if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
            console.warn('[critters] shader:', gl.getShaderInfoLog(s));
          }
          return s;
        };
        const p = gl.createProgram();
        gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
        gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
        gl.linkProgram(p);
        return p;
      };
  const sunDir = (C.SUN_DIR && finite(C.SUN_DIR[0])) ? C.SUN_DIR : [-0.55, 0.62, -0.45];
  const atmoScratch = { fog: [0.76, 0.86, 0.9], zenith: [0, 0, 0], horizon: [0, 0, 0], sun: [0, 0, 0], density: 0.005 };
  function atmosphere(gameY, time) {
    if (typeof C.atmosphereAt === 'function') {
      try {
        const a = C.atmosphereAt(gameY, atmoScratch, time) || atmoScratch;
        if (a.fog && finite(a.fog[0]) && finite(a.density)) return a;
      } catch (e) { /* fall through */ }
    }
    return atmoScratch;
  }

  const solidProg = compile(SOLID_VS, SOLID_FS);
  const sunProg = compile(SUN_VS, SUN_FS);
  const locs = (prog, names) => {
    const o = {};
    for (const n of names) o[n] = gl.getUniformLocation(prog, n);
    return o;
  };
  const uSolid = locs(solidProg, ['uView', 'uProj', 'uCamPos', 'uFogColor', 'uFogDensity']);
  const uSun = locs(sunProg, ['uView', 'uProj', 'uCenter', 'uRight', 'uUp', 'uSize', 'uTime', 'uAlpha', 'uThreat']);

  // Two dynamic triangle buffers: ground (transparent) + solid (opaque).
  // Vertex: pos3 + color4. Preallocated; draw() allocates nothing.
  function makeLayer(maxVerts) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, maxVerts * 7 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
    return { vao, buf, data: new Float32Array(maxVerts * 7), verts: 0, maxVerts };
  }
  const ground = makeLayer(8192);
  const solid = makeLayer(24576);

  // Sun billboard quad (two triangles, corners -1..1).
  const sunVao = gl.createVertexArray();
  gl.bindVertexArray(sunVao);
  const sunBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, sunBuf);
  gl.bufferData(gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  // ---------------------------------------------------------- geometry kit
  function push(layer, x, y, z, r, g, b, a) {
    if (layer.verts >= layer.maxVerts) return;
    const o = layer.verts * 7, d = layer.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = z;
    d[o + 3] = r; d[o + 4] = g; d[o + 5] = b; d[o + 6] = a;
    layer.verts++;
  }
  const tri = (layer, A, B, Cc, col) => {
    push(layer, A[0], A[1], A[2], col[0], col[1], col[2], col[3]);
    push(layer, B[0], B[1], B[2], col[0], col[1], col[2], col[3]);
    push(layer, Cc[0], Cc[1], Cc[2], col[0], col[1], col[2], col[3]);
  };
  const quad = (layer, A, B, Cc, D, col) => { tri(layer, A, B, Cc, col); tri(layer, A, Cc, D, col); };
  const shade = (col, f) => [col[0] * f, col[1] * f, col[2] * f, col[3]];
  // Diffuse factor for a world normal (wrap lighting, matches props.js).
  const lit = (nx, ny, nz) => {
    const l = Math.hypot(nx, ny, nz) || 1;
    const wrap = clamp(((nx * sunDir[0] + ny * sunDir[1] + nz * sunDir[2]) / l + 0.45) / 1.45, 0, 1);
    return 0.42 + 0.30 * (0.5 + 0.5 * ny / l) + 0.55 * Math.pow(wrap, 1.6);
  };

  // Local frame: right (a), up (b), forward (c) around origin O.
  // fwd is a unit [fx, fz] in world XZ; right = (-fz, fx) in XZ.
  function frame(O, fwd) {
    const rx = -fwd[1], rz = fwd[0];
    return (a, b, c) => [
      O[0] + rx * a + fwd[0] * c,
      O[1] + b,
      O[2] + rz * a + fwd[1] * c,
    ];
  }
  // Ellipsoid in a local frame, flat-shaded, optional top color.
  function ellipsoid(layer, F, center, radii, seg, rings, col, colTop) {
    const pt = (i, j) => {
      const phi = (j / rings) * Math.PI, th = ((i % seg) / seg) * TAU;
      return F(
        center[0] + Math.sin(phi) * Math.cos(th) * radii[0],
        center[1] + Math.cos(phi) * radii[1],
        center[2] + Math.sin(phi) * Math.sin(th) * radii[2]);
    };
    const centerWorldY = F(0, center[1], 0)[1];
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < seg; i++) {
        const A = pt(i, j), B = pt(i + 1, j), Cc = pt(i + 1, j + 1), D = pt(i, j + 1);
        // Face normal from the quad corners.
        const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
        const vx = D[0] - A[0], vy = D[1] - A[1], vz = D[2] - A[2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        if (ny < 0 && j < rings / 2) { nx = -nx; ny = -ny; nz = -nz; }
        let c = col;
        if (colTop) {
          const t = clamp(((A[1] + Cc[1]) / 2 - centerWorldY) / (radii[1] || 1), 0, 1);
          c = [col[0] + (colTop[0] - col[0]) * t, col[1] + (colTop[1] - col[1]) * t,
               col[2] + (colTop[2] - col[2]) * t, col[3]];
        }
        const sc = shade(c, lit(nx, ny, nz));
        if (j === 0) tri(layer, A, Cc, D, sc);
        else if (j === rings - 1) tri(layer, A, B, Cc, sc);
        else quad(layer, A, B, Cc, D, sc);
      }
    }
  }
  // Cone in a local frame: base center + apex (beaks, horns, tails).
  function cone(layer, F, base, apex, radius, seg, col) {
    const A = F(apex[0], apex[1], apex[2]);
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * TAU, a1 = ((i + 1) / seg) * TAU;
      const P0 = F(base[0] + Math.cos(a0) * radius, base[1] + Math.sin(a0) * radius * 0.8, base[2]);
      const P1 = F(base[0] + Math.cos(a1) * radius, base[1] + Math.sin(a1) * radius * 0.8, base[2]);
      tri(layer, P0, P1, A, shade(col, 0.75 + 0.35 * Math.cos(a0)));
    }
  }
  // Flat ground disc/ring hugging terrainHeight. inner=0 -> filled disc.
  function groundDisc(cx, cy, rOut, rIn, seg, col, squash = 1, rot = 0) {
    const cr = Math.cos(rot), sr = Math.sin(rot);
    const pt = (r, i) => {
      const a = (i / seg) * TAU;
      const lx = Math.cos(a) * r, lz = Math.sin(a) * r * squash;
      const x = cx + lx * cr - lz * sr, y = cy + lx * sr + lz * cr;
      return [x, terrainHeight(x, y) + 0.07, y];
    };
    for (let i = 0; i < seg; i++) {
      if (rIn <= 0) {
        tri(ground, [cx, terrainHeight(cx, cy) + 0.07, cy], pt(rOut, i + 1), pt(rOut, i), col);
      } else {
        quad(ground, pt(rIn, i), pt(rIn, i + 1), pt(rOut, i + 1), pt(rOut, i), col);
      }
    }
  }

  // ------------------------------------------------------------ critters
  const SHELL = [0.16, 0.30, 0.42, 1];       // iridescent teal-blue
  const SHELL_TOP = [0.25, 0.55, 0.55, 1];
  const BELLY = [0.23, 0.16, 0.10, 1];
  const LEG = [0.12, 0.09, 0.06, 1];
  const HORN = [0.85, 0.62, 0.25, 1];

  function drawBeetle(k, t, px, py, seg) {
    const p = beetlePos(k, t, _p1);
    const dx = p[0] - px, dy = p[1] - py;
    if (dx * dx + dy * dy > 70 * 70) return;
    const q = beetlePos(k, t + 0.08, _p2);
    let fx = q[0] - p[0], fz = q[1] - p[1];
    const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
    const gy = terrainHeight(p[0], p[1]);
    const scuttle = Math.abs(Math.sin(t * 9 + k * 2.1)) * 0.03;
    const O = [p[0], gy + 0.30 + scuttle, p[1]];
    const F = frame(O, [fx, fz]);
    // Blob shadow + thirst ring when the droplet is close (warning).
    groundDisc(p[0], p[1], 0.85, 0, seg, [0.03, 0.08, 0.05, 0.34], 0.8, Math.atan2(fz, fx));
    const distP = Math.hypot(dx, dy);
    if (distP < 6) {
      const warn = clamp(1 - distP / 6, 0, 1);
      const pulse = 0.65 + 0.35 * Math.sin(t * 6 + k);
      groundDisc(p[0], p[1], CRITTER.beetleHitR + 0.12, CRITTER.beetleHitR - 0.05, seg,
        [0.95, 0.55, 0.15, 0.18 + 0.5 * warn * pulse]);
    }
    // Shell (two-tone), head, horn, eyes.
    ellipsoid(solid, F, [0, 0.02, -0.05], [0.52, 0.34, 0.68], seg, 5, SHELL, SHELL_TOP);
    ellipsoid(solid, F, [0, -0.04, 0.62], [0.30, 0.24, 0.30], seg - 2, 4, BELLY, SHELL);
    cone(solid, F, [0, 0.10, 0.78], [0, 0.42, 1.12], 0.09, 6, HORN);
    ellipsoid(solid, F, [-0.17, 0.10, 0.80], [0.07, 0.07, 0.07], 6, 3, [0.05, 0.04, 0.04, 1]);
    ellipsoid(solid, F, [0.17, 0.10, 0.80], [0.07, 0.07, 0.07], 6, 3, [0.05, 0.04, 0.04, 1]);
    // Shell centre stripe.
    quad(solid, F(-0.05, 0.35, -0.62), F(0.05, 0.35, -0.62), F(0.05, 0.30, 0.38), F(-0.05, 0.30, 0.38),
      shade(HORN, 0.9));
    // Six scuttling legs (thin quads, alternating tripod gait).
    for (let s = -1; s <= 1; s += 2) {
      for (let i = 0; i < 3; i++) {
        const c0 = 0.38 - i * 0.36;
        const swing = Math.sin(t * 11 + k * 2.1 + i * 2.1 + (s > 0 ? Math.PI : 0)) * 0.16;
        quad(solid,
          F(s * 0.40, -0.10, c0 - 0.05), F(s * 0.40, -0.10, c0 + 0.05),
          F(s * 0.82, -0.30, c0 + swing + 0.05), F(s * 0.82, -0.30, c0 + swing - 0.05),
          shade(LEG, 0.9));
      }
      // Antennae reaching toward the droplet side (thirsty!).
      const wig = Math.sin(t * 7 + k + s) * 0.08;
      quad(solid,
        F(s * 0.12, 0.14, 0.82), F(s * 0.16, 0.14, 0.82),
        F(s * 0.34 + wig, 0.34, 1.22), F(s * 0.30 + wig, 0.34, 1.22),
        shade(LEG, 1.1));
    }
  }

  function drawBird(k, t, px, py, seg) {
    const p = birdPos(k, t, _p3);
    const dx = p[0] - px, dy = p[1] - py;
    if (dx * dx + dy * dy > 85 * 85) return;
    const q = birdPos(k, t + 0.08, _p4);
    let fx = q[0] - p[0], fz = q[1] - p[1];
    const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
    const alt = p[2], swoop = p[3];
    const gy = terrainHeight(p[0], p[1]);
    const gull = k >= 3; // beach birds are white gulls, hills birds slate
    const body = gull ? [0.96, 0.97, 0.98, 1] : [0.38, 0.48, 0.62, 1];
    const wing = gull ? [0.78, 0.82, 0.86, 1] : [0.28, 0.36, 0.50, 1];
    const wingTip = gull ? [0.25, 0.27, 0.30, 1] : [0.85, 0.88, 0.92, 1];
    const beak = gull ? [0.98, 0.62, 0.12, 1] : [0.20, 0.18, 0.16, 1];

    // Shadow telegraph: centred on the true hit position (fair), growing
    // darker/sharper as the bird dives; red-orange ring = exact hit radius
    // once the bird is low enough to matter (alt < 3.2).
    const dive = clamp(1 - (alt - 0.85) / 6.4, 0, 1);
    const shR = 1.7 - 0.85 * dive;
    groundDisc(p[0], p[1], shR, 0, seg, [0.03, 0.06, 0.09, 0.16 + 0.34 * dive], 0.72,
      Math.atan2(fz, fx));
    if (swoop >= 0 && alt < 3.2) {
      const urgency = clamp((3.2 - alt) / 2.35, 0, 1);
      const pulse = 0.7 + 0.3 * Math.sin(t * 10);
      groundDisc(p[0], p[1], CRITTER.birdHitR + 0.10, CRITTER.birdHitR - 0.08, seg,
        [0.95, 0.30, 0.12, (0.25 + 0.6 * urgency) * pulse]);
      groundDisc(p[0], p[1], CRITTER.birdHitR - 0.08, 0, seg,
        [0.95, 0.35, 0.15, 0.10 + 0.16 * urgency]);
    }

    const O = [p[0], gy + alt, p[1]];
    const F = frame(O, [fx, fz]);
    // Banking into the return curve; pitch down while diving.
    const bank = swoop >= 0 ? 0.12 * BIRDS[k][1] : 0.45 * BIRDS[k][1];
    const flapAmp = 0.12 + 0.75 * clamp((alt - 1.6) / 5, 0, 1); // glide when low
    const flap = Math.sin(t * 10.5 + k * 1.7) * flapAmp;
    // Body, head, beak, tail fan.
    ellipsoid(solid, F, [0, 0, 0], [0.30, 0.26, 0.58], seg, 5, body, wing);
    ellipsoid(solid, F, [0, 0.10, 0.55], [0.20, 0.19, 0.22], seg - 2, 4, body, body);
    cone(solid, F, [0, 0.06, 0.72], [0, 0.02, 1.05], 0.07, 6, beak);
    ellipsoid(solid, F, [-0.13, 0.16, 0.66], [0.045, 0.045, 0.045], 6, 3, [0.05, 0.05, 0.06, 1]);
    ellipsoid(solid, F, [0.13, 0.16, 0.66], [0.045, 0.045, 0.045], 6, 3, [0.05, 0.05, 0.06, 1]);
    quad(solid, F(-0.10, 0.02, -0.50), F(0.10, 0.02, -0.50),
      F(0.34, 0.10, -1.02), F(-0.34, 0.10, -1.02), shade(wing, 0.95));
    // Wings: root -> mid -> tip, flapping around the body axis + bank.
    for (let s = -1; s <= 1; s += 2) {
      const lift = Math.sin(flap) * s * bank * 0.4;
      const midY = 0.08 + Math.sin(flap) * 0.55 + lift;
      const tipY = 0.10 + Math.sin(flap - 0.35) * 1.05 + lift * 1.8;
      const rootF = F(s * 0.18, 0.10, 0.28), rootB = F(s * 0.18, 0.06, -0.30);
      const midF = F(s * 0.85, midY, 0.16), midB = F(s * 0.85, midY - 0.04, -0.34);
      const tip = F(s * 1.55, tipY, -0.18);
      quad(solid, rootF, midF, midB, rootB, shade(wing, 1.05));
      tri(solid, midF, tip, midB, shade(wingTip, 1.0));
      // Underside (visible from below during the swoop).
      quad(solid, rootB, midB, midF, rootF, shade(body, 0.82));
      tri(solid, midB, tip, midF, shade(body, 0.78));
    }
  }

  function drawSunGround(sx, sy, px, py, t, seg, motes, camRight, camUp) {
    const distP = Math.hypot(sx - px, sy - py);
    const biting = clamp(1 - distP / CRITTER.sunAuraR, 0, 1);
    const pulse = 0.7 + 0.3 * Math.sin(t * 5.2);
    // Heat aura: exact drain radius ring + faint fill, brighter when the
    // droplet is inside it. Inner ring marks the hover standoff.
    groundDisc(sx, sy, CRITTER.sunAuraR, CRITTER.sunAuraR - 0.28, seg + 10,
      [1.0, 0.48, 0.10, (0.16 + 0.5 * biting) * pulse]);
    groundDisc(sx, sy, CRITTER.sunAuraR - 0.28, 0, seg + 6,
      [1.0, 0.55, 0.15, 0.05 + 0.13 * biting]);
    groundDisc(sx, sy, CRITTER.sunStandR + 0.10, CRITTER.sunStandR - 0.06, seg,
      [1.0, 0.75, 0.25, 0.20 + 0.3 * biting]);
    groundDisc(sx, sy, 0.9, 0, seg, [0.25, 0.10, 0.03, 0.28]); // blob shadow
    // Rising heat motes inside the aura (deterministic hash placement).
    for (let i = 0; i < motes; i++) {
      const h1 = fract(Math.sin(i * 127.1 + 311.7) * 43758.5453);
      const h2 = fract(Math.sin(i * 269.5 + 183.3) * 28001.8384);
      const rise = fract(t * (0.25 + h2 * 0.3) + h1);
      const ang = h1 * TAU + t * 0.6;
      const rad = (0.6 + h2 * 3.2) * (1 - rise * 0.35);
      const mx = sx + Math.cos(ang) * rad, my = sy + Math.sin(ang) * rad;
      const mz = terrainHeight(mx, my) + 0.25 + rise * 2.4;
      const s = 0.07 + h2 * 0.08;
      const a = (0.10 + 0.45 * biting) * (1 - rise) * pulse;
      const col = [1.0, 0.62, 0.20, a];
      const c = [mx, mz, my];
      const A = [c[0] - camRight[0] * s - camUp[0] * s, c[1] - camRight[1] * s - camUp[1] * s, c[2] - camRight[2] * s - camUp[2] * s];
      const B = [c[0] + camRight[0] * s - camUp[0] * s, c[1] + camRight[1] * s - camUp[1] * s, c[2] + camRight[2] * s - camUp[2] * s];
      const Cc = [c[0] + camRight[0] * s + camUp[0] * s, c[1] + camRight[1] * s + camUp[1] * s, c[2] + camRight[2] * s + camUp[2] * s];
      const D = [c[0] - camRight[0] * s + camUp[0] * s, c[1] - camRight[1] * s + camUp[1] * s, c[2] - camRight[2] * s + camUp[2] * s];
      quad(ground, A, B, Cc, D, col);
    }
    return biting;
  }

  const _p1 = [0, 0], _p2 = [0, 0], _p3 = [0, 0, 0, 0], _p4 = [0, 0, 0, 0];
  const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  let lastDrawCalls = 0, lastVerts = 0;

  function qualityTier(q) {
    if (typeof q === 'string') {
      const s = q.toLowerCase();
      return s.startsWith('l') ? 0 : s.startsWith('m') ? 1 : 2;
    }
    if (finite(q)) {
      if (q > 0 && q < 1) return q < 0.4 ? 0 : q < 0.75 ? 1 : 2;
      return clamp(Math.round(q), 0, 2);
    }
    return 2;
  }

  function draw(ctx = {}) {
    const scene = ctx.scene || null;
    // Sim time wins: beetle/bird positions must match Blood collision.
    const t = scene && finite(scene[21]) ? scene[21]
      : finite(ctx.time) ? ctx.time : performance.now() / 1000;
    const view = ctx.view || IDENTITY, proj = ctx.proj || IDENTITY;
    const px = scene && finite(scene[0]) ? scene[0] : 0;
    const py = scene && finite(scene[1]) ? scene[1] : 0;
    let camPos = ctx.camPos;
    if (!camPos || !finite(camPos[0]) || !finite(camPos[2])) {
      camPos = [px, terrainHeight(px, py) + 4.4, py + 8.5];
    }
    const tier = qualityTier(ctx.quality);
    const seg = [10, 14, 18][tier];
    const motes = [0, 12, 20][tier];
    const atmo = atmosphere(py, t);
    const fog = atmo.fog, fogDensity = finite(atmo.density) ? atmo.density : 0.005;
    const threat = scene && scene.length > 77 && finite(scene[77]) ? clamp(scene[77], 0, 1) : 0;
    const rain = scene && scene.length > 56 && finite(scene[56]) ? clamp(scene[56], 0, 1) : 0;
    // Camera right/up from the view rotation (rows of the inverse).
    const camRight = [view[0], view[4], view[8]];
    const camUp = [view[1], view[5], view[9]];

    ground.verts = 0; solid.verts = 0;
    for (let k = 0; k < BEETLES.length; k++) drawBeetle(k, t, px, py, seg);
    for (let k = 0; k < BIRDS.length; k++) drawBird(k, t, px, py, seg);

    // Sun sprite (stateful; Blood owns the position).
    let sunOn = false, sunX = 0, sunY = 0, sunBiting = 0, sunAlpha = 0;
    if (scene && scene.length > 72 && finite(scene[71]) && finite(scene[72])
        && Math.abs(scene[71]) < 200 && Math.abs(scene[72]) < 400) {
      sunX = scene[71]; sunY = scene[72];
      const distP = Math.hypot(sunX - px, sunY - py);
      // Fade out as it retreats far away or rain drives it off.
      sunAlpha = clamp(1.05 - distP / 16, 0, 1) * (1 - rain * 0.85); // spawn ~14 m fades in
      sunOn = sunAlpha > 0.02 && distP < 80;
      if (sunOn) sunBiting = drawSunGround(sunX, sunY, px, py, t, seg, motes, camRight, camUp);
    }

    let calls = 0;
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.useProgram(solidProg);
    gl.uniformMatrix4fv(uSolid.uView, false, view);
    gl.uniformMatrix4fv(uSolid.uProj, false, proj);
    gl.uniform3f(uSolid.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform3f(uSolid.uFogColor, fog[0], fog[1], fog[2]);
    gl.uniform1f(uSolid.uFogDensity, fogDensity);

    // 1) Ground telegraphs / shadows / aura.
    if (ground.verts > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, ground.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, ground.data.subarray(0, ground.verts * 7));
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-2, -2);
      gl.bindVertexArray(ground.vao);
      gl.drawArrays(gl.TRIANGLES, 0, ground.verts);
      calls++;
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    // 2) Opaque bodies.
    if (solid.verts > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, solid.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, solid.data.subarray(0, solid.verts * 7));
      gl.bindVertexArray(solid.vao);
      gl.drawArrays(gl.TRIANGLES, 0, solid.verts);
      calls++;
    }
    // 3) Sun glow billboard (additive, depth-tested, no depth write).
    if (sunOn) {
      const bob = Math.sin(t * 1.7) * 0.32;
      const cy = terrainHeight(sunX, sunY) + 2.7 + bob;
      const size = 1.55 + 0.35 * Math.max(threat, sunBiting)
        + 0.06 * Math.sin(t * 5.2);
      gl.useProgram(sunProg);
      gl.uniformMatrix4fv(uSun.uView, false, view);
      gl.uniformMatrix4fv(uSun.uProj, false, proj);
      gl.uniform3f(uSun.uCenter, sunX, cy, sunY);
      gl.uniform3f(uSun.uRight, camRight[0], camRight[1], camRight[2]);
      gl.uniform3f(uSun.uUp, camUp[0], camUp[1], camUp[2]);
      gl.uniform1f(uSun.uSize, size);
      gl.uniform1f(uSun.uTime, t);
      gl.uniform1f(uSun.uAlpha, sunAlpha);
      gl.uniform1f(uSun.uThreat, Math.max(threat, sunBiting));
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.depthMask(false);
      gl.bindVertexArray(sunVao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      calls++;
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(null);
    gl.useProgram(null);
    lastDrawCalls = calls;
    lastVerts = ground.verts + solid.verts;
  }

  function counts() {
    return { drawCalls: lastDrawCalls, verts: lastVerts,
             groundVerts: ground.verts, solidVerts: solid.verts };
  }
  function dispose() {
    for (const layer of [ground, solid]) {
      gl.deleteVertexArray(layer.vao);
      gl.deleteBuffer(layer.buf);
    }
    gl.deleteVertexArray(sunVao);
    gl.deleteBuffer(sunBuf);
    gl.deleteProgram(solidProg);
    gl.deleteProgram(sunProg);
  }
  return { draw, counts, dispose };
}

export default createCritters;

// Drop World - terrain challenge (race worker 05): slope-slide chutes in
// the hills, narrow log bridges over river segments, mushroom / leaf jump
// pads, forest mud patches and slick wet rocks by the river.
//
// export createChallenge(gl, C) -> { draw(ctx), dispose(), counts() }
//   ctx = { scene, view, proj, camPos, time, quality }
//   scene indices read here (race contract): 0 x, 1 y, 21 time_s,
//   58 surface_factor, 59 mud_t, 60 pad_t, 61 slide_x. A pre-race 40-float
//   scene is tolerated: missing indices read as neutral (1 / 0 / 0 / 0).
//
// Placement is deterministic and IDENTICAL to the Blood patch in
// work/race/05-challenge.md (same tables / formulas, river_x based):
//   bridges k=0..4  y in [-90,-162,-238,-282,-322], half-length 8,
//                   centre x = riverX(y) + sign*(0.9+0.1*(k%3)),
//                   sign = +1 even k, -1 odd k; log half-width 0.85.
//   pads    k=0..7  y = -38-38k, x = riverX(y) + sign*(4.4+0.3*(k%3)),
//                   sign = +1 even k, -1 odd k; radius 1.35.
//                   Even k = mushroom, odd k = leaf.
//   mud     k=0..5  y = -148-13k (forest), x = riverX(y) - sign*(5.5+0.5*(k%3))
//                   with sign = +1 even k, -1 odd k (so k=0 sits west),
//                   ellipse rx = 3.4+0.3*(k%2), ry = 2.6.
//   slick   k=0..6  y = -66-37k, x = riverX(y) + sign*3.9,
//                   sign = +1 even k, -1 odd k; ellipse rx 2.2, ry 3.0.
//   chutes  k=0..3  y = -236-18k (hills), x = riverX(y) + sign*9,
//                   sign = +1 even k, -1 odd k; ellipse rx 6, ry 7.5,
//                   downhill dir = normalize(-sign*0.45, -1) (north,
//                   drifting back toward the river).
// Every feature leaves the river centre line or a bank >= 3 m wide clear:
// mud/slick/chutes sit off-centre, pads are optional bank detours, and a
// bridge segment can always be walked around on either bank.
//
// Rendering: all geometry is built once in world space (X = game x,
// Z = game y, Y = up) into two buffers - opaque (logs, pads, rocks) and
// blended (mud sheen, slick sheen, slide streaks, pad rings) - so draw()
// is 2 draw calls with no per-frame allocation. Per-vertex kind/phase/uv
// drive shader detail: wood grain, mud bubbles, wet specular, scrolling
// slide streaks, pad pulse and the pad squash while scene[60] pad_t > 0.
import * as DefaultCommon from './common.js';

// ------------------------------------------------------------ placement
export const BRIDGE_Y = [-90, -162, -238, -282, -322];
export const BRIDGE_HALF_LEN = 8;
export const BRIDGE_HALF_WIDTH = 0.85;
export const PAD_RADIUS = 1.35;
export const MUD_RY = 2.6;
export const SLICK_RX = 2.2;
export const SLICK_RY = 3.0;
export const CHUTE_RX = 6;
export const CHUTE_RY = 7.5;

const signOf = (k) => (k % 2 === 0 ? 1 : -1);
export const bridgeOff = (k) => signOf(k) * (0.9 + 0.1 * (k % 3));
export const padPos = (riverX, k) => {
  const y = -38 - 38 * k;
  return [riverX(y) + signOf(k) * (4.4 + 0.3 * (k % 3)), y];
};
export const mudPos = (riverX, k) => {
  const y = -148 - 13 * k;
  return [riverX(y) - signOf(k) * (5.5 + 0.5 * (k % 3)), y, 3.4 + 0.3 * (k % 2), MUD_RY];
};
export const slickPos = (riverX, k) => {
  const y = -66 - 37 * k;
  return [riverX(y) + signOf(k) * 3.9, y];
};
export const chutePos = (riverX, k) => {
  const y = -236 - 18 * k;
  const s = signOf(k);
  const dl = Math.hypot(s * 0.45, 1);
  return [riverX(y) + s * 9, y, (-s * 0.45) / dl, -1 / dl];
};

// Vertex kinds (aKind): shader detail + specular selector.
const KIND = { WOOD: 0, PAD: 1, ROCK: 2, MUD: 3, SLICK: 4, STREAK: 5, RING: 6 };

const VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
layout(location=3) in vec3 aKind; // kind, phase, alpha
layout(location=4) in vec2 aUv;
uniform mat4 uVP;
uniform vec3 uCamPos;
uniform vec2 uPlayer;   // game x, y
uniform float uTime, uPadT, uMudT, uSlideX, uQuality, uPadBaseY;
out vec3 vWorld, vNormal, vColor;
out vec3 vKind;
out vec2 vUv;
out float vDist, vNear;
void main(){
  vec3 pos = aPos;
  float kind = aKind.x;
  float dPlayer = distance(pos.xz, uPlayer);
  vNear = smoothstep(3.2, 0.6, dPlayer);
  // Jump pad: gentle idle breathing, hard squash while pad_t runs and the
  // droplet is on/near this pad (the launch frame reads as a spring).
  if (kind == 1.0) {
    float breathe = 1.0 + 0.05 * sin(uTime * 2.4 + aKind.y * 6.28318);
    float squash = 1.0 - 0.55 * clamp(uPadT / 0.9, 0.0, 1.0) * vNear;
    pos.y = uPadBaseY + (pos.y - uPadBaseY) * breathe * squash;
  }
  // Mud bubbles swell slowly; amplitude is tiny so the patch never lifts
  // visibly off the terrain it conforms to.
  if (kind == 3.0) pos.y += 0.012 * sin(uTime * 1.3 + aKind.y * 17.0 + aUv.x * 9.0);
  vWorld = pos;
  vNormal = aNormal;
  vColor = aColor;
  vKind = aKind;
  vUv = aUv;
  vDist = distance(pos, uCamPos);
  gl_Position = uVP * vec4(pos, 1.0);
  // Beyond the fog the whole feature set is invisible anyway; collapse
  // far vertices instead of paying fill for them (boundary sits in fog).
  if (vDist > 130.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vWorld, vNormal, vColor;
in vec3 vKind;
in vec2 vUv;
in float vDist, vNear;
out vec4 fragColor;
uniform vec3 uCamPos, uSunDir, uSunColor, uFog;
uniform float uTime, uDensity, uPadT, uMudT, uSlideX, uQuality, uAlphaPass;
float hash(vec2 p){ p = fract(p * vec2(234.34, 435.345)); p += dot(p, p + 34.23); return fract(p.x * p.y); }
void main(){
  float kind = vKind.x;
  float alpha = vKind.z;
  vec3 albedo = vColor;
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCamPos - vWorld);
  float specAmt = 0.0, specPow = 42.0;

  if (kind == 0.0) {            // log wood: long grain + wet darkening low down
    float grain = 0.82 + 0.18 * sin(vUv.x * 46.0 + hash(vec2(floor(vUv.x * 7.0), vKind.y)) * 5.0);
    albedo *= grain * (0.9 + 0.1 * sin(vUv.y * 90.0));
    float wet = smoothstep(0.28, -0.1, vWorld.y);
    albedo *= 1.0 - 0.35 * wet;
    specAmt = 0.18 * wet;
  } else if (kind == 1.0) {     // mushroom cap / leaf pad
    albedo *= 0.92 + 0.08 * sin(vUv.x * 20.0 + vKind.y * 9.0);
    specAmt = 0.10;
  } else if (kind == 2.0) {     // slick rock body
    albedo *= 0.85 + 0.3 * hash(floor(vWorld.xz * 3.0));
    specAmt = 0.35; specPow = 60.0;
  } else if (kind == 3.0) {     // mud: glossy, bubble speckle, player ripple
    float bub = step(0.93, hash(floor(vUv * 14.0) + vKind.y));
    albedo = mix(albedo, albedo * 1.7 + vec3(0.05, 0.04, 0.02), bub * 0.6);
    albedo *= 0.9 + 0.2 * hash(floor(vUv * 5.0));
    specAmt = 0.55; specPow = 70.0;
    float ripple = sin(vNear * 22.0 - uTime * 7.0) * 0.5 + 0.5;
    albedo += vec3(0.10, 0.07, 0.03) * ripple * vNear * clamp(uMudT / 0.8, 0.0, 1.0);
  } else if (kind == 4.0) {     // slick sheen sheet over the rocks
    specAmt = 0.9; specPow = 90.0;
    alpha *= 0.35 + 0.4 * pow(max(dot(reflect(-V, N), uSunDir), 0.0), 3.0);
  } else if (kind == 5.0) {     // slide streak: dashes flow downhill
    float speed = 0.55 + 1.6 * clamp(abs(uSlideX) / 1.2, 0.0, 1.0) * vNear;
    float dash = fract(vUv.y * 2.6 - uTime * speed + vKind.y);
    float body = smoothstep(0.0, 0.25, dash) * smoothstep(0.85, 0.45, dash);
    float edge = sin(vUv.x * 3.14159);
    alpha *= body * edge * edge * (0.35 + 0.65 * vNear);
    if (uQuality < 0.5) alpha *= 0.6;
  } else if (kind == 6.0) {     // pad ring: pulsing invitation
    float pulse = 0.65 + 0.35 * sin(uTime * 3.2 + vKind.y * 6.28318);
    alpha *= pulse * (0.45 + 0.55 * vNear);
    albedo += vec3(0.25, 0.22, 0.05) * clamp(uPadT / 0.9, 0.0, 1.0) * vNear;
  }
  if (uAlphaPass > 0.5 && alpha < 0.004) discard;

  float wrap = clamp((dot(N, uSunDir) + 0.45) / 1.45, 0.0, 1.0);
  wrap = wrap * wrap * (3.0 - 2.0 * wrap);
  vec3 hemi = mix(vec3(0.34, 0.31, 0.26), vec3(0.54, 0.64, 0.78), N.y * 0.5 + 0.5);
  vec3 col = albedo * (hemi * 0.85 + uSunColor * wrap * 0.98);
  vec3 H = normalize(V + uSunDir);
  col += uSunColor * pow(max(dot(N, H), 0.0), specPow) * specAmt;
  float fogF = 1.0 - exp(-uDensity * uDensity * vDist * vDist);
  col = mix(col, uFog, clamp(fogF, 0.0, 1.0));
  fragColor = vec4(col, alpha);
}`;

// ---------------------------------------------------------- geometry kit
// Vertex: pos3, normal3, color3, kind3 (kind, phase, alpha), uv2 = 14 f32.
function builder() {
  const data = [];
  const B = { data };
  B.tri = (a, b, c, color, kind, phase = 0, alpha = 1, ua = [0, 0], ub = [0, 0], uc = [0, 0]) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    const pts = [[a, ua], [b, ub], [c, uc]];
    const alphas = Array.isArray(alpha) ? alpha : [alpha, alpha, alpha];
    pts.forEach(([p, uv], i) => {
      data.push(p[0], p[1], p[2], nx, ny, nz,
        color[0], color[1], color[2], kind, phase, alphas[i], uv[0], uv[1]);
    });
  };
  B.quad = (a, b, c, d, color, kind, phase = 0, alpha = 1,
    ua = [0, 0], ub = [1, 0], uc = [1, 1], ud = [0, 1]) => {
    const al = Array.isArray(alpha) ? alpha : [alpha, alpha, alpha, alpha];
    B.tri(a, b, c, color, kind, phase, [al[0], al[1], al[2]], ua, ub, uc);
    B.tri(a, c, d, color, kind, phase, [al[0], al[2], al[3]], ua, uc, ud);
  };
  // Tapered cylinder between two points (logs, posts, mushroom stems).
  B.cyl = (p0, p1, r0, r1, seg, color, kind, phase = 0, capTop = false) => {
    const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const dl = Math.hypot(d[0], d[1], d[2]) || 1;
    d[0] /= dl; d[1] /= dl; d[2] /= dl;
    const ref = Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    let u = [d[1] * ref[2] - d[2] * ref[1], d[2] * ref[0] - d[0] * ref[2], d[0] * ref[1] - d[1] * ref[0]];
    const ul = Math.hypot(u[0], u[1], u[2]) || 1; u = u.map((v) => v / ul);
    const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
    const ring = (p, r, i) => {
      const a = (i / seg) * Math.PI * 2, ca = Math.cos(a) * r, sa = Math.sin(a) * r;
      return [p[0] + u[0] * ca + v[0] * sa, p[1] + u[1] * ca + v[1] * sa, p[2] + u[2] * ca + v[2] * sa];
    };
    for (let i = 0; i < seg; i++) {
      B.quad(ring(p0, r0, i), ring(p0, r0, i + 1), ring(p1, r1, i + 1), ring(p1, r1, i),
        color, kind, phase, 1, [i / seg, 0], [(i + 1) / seg, 0], [(i + 1) / seg, dl], [i / seg, dl]);
      if (capTop) B.tri(p1, ring(p1, r1, i + 1), ring(p1, r1, i), color, kind, phase);
    }
  };
  // Flattened ellipsoid (mushroom caps, slick rocks); topTint blends upward.
  B.ellipsoid = (cx, cy, cz, rx, ry, rz, seg, rings, color, kind, phase = 0, topColor = null) => {
    const pt = (i, j) => {
      const phi = (j / rings) * Math.PI, th = ((i % seg) / seg) * Math.PI * 2;
      return [cx + Math.sin(phi) * Math.cos(th) * rx,
        cy + Math.cos(phi) * ry,
        cz + Math.sin(phi) * Math.sin(th) * rz];
    };
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < seg; i++) {
        const a = pt(i, j), b = pt(i + 1, j), c = pt(i + 1, j + 1), d = pt(i, j + 1);
        let col = color;
        if (topColor) {
          const t = Math.max(0, Math.min(1, ((a[1] + c[1]) / 2 - cy) / (ry || 1)));
          col = [color[0] + (topColor[0] - color[0]) * t * 0.85,
            color[1] + (topColor[1] - color[1]) * t * 0.85,
            color[2] + (topColor[2] - color[2]) * t * 0.85];
        }
        const ua = [i / seg, j / rings], ub = [(i + 1) / seg, j / rings];
        const uc = [(i + 1) / seg, (j + 1) / rings], ud = [i / seg, (j + 1) / rings];
        if (j === 0) B.tri(a, c, d, col, kind, phase, 1, ua, uc, ud);
        else if (j === rings - 1) B.tri(a, b, c, col, kind, phase, 1, ua, ub, uc);
        else B.quad(a, b, c, d, col, kind, phase, 1, ua, ub, uc, ud);
      }
    }
  };
  // Terrain-conforming ellipse sheet (mud, slick sheen): concentric rings,
  // alpha fades to 0 at the rim so the patch melts into the ground.
  B.ellipseSheet = (cx, cz, rx, rz, rot, heightAt, lift, color, kind, phase, alpha) => {
    const SEG = 20, RINGS = 3;
    const pt = (i, ring) => {
      const a = (i / SEG) * Math.PI * 2, r = ring / RINGS;
      const lx = Math.cos(a) * rx * r, lz = Math.sin(a) * rz * r;
      const x = cx + lx * Math.cos(rot) - lz * Math.sin(rot);
      const z = cz + lx * Math.sin(rot) + lz * Math.cos(rot);
      return { p: [x, heightAt(x, z) + lift, z], uv: [Math.cos(a) * r * 0.5 + 0.5, Math.sin(a) * r * 0.5 + 0.5], r };
    };
    const alphaAt = (r) => alpha * (r >= 1 ? 0 : 1 - Math.max(0, r - 0.72) / 0.28);
    for (let ring = 0; ring < RINGS; ring++) {
      for (let i = 0; i < SEG; i++) {
        const a = pt(i, ring), b = pt(i + 1, ring), c = pt(i + 1, ring + 1), d = pt(i, ring + 1);
        if (ring === 0) {
          B.tri(a.p, c.p, d.p, color, kind, phase,
            [alphaAt(a.r), alphaAt(c.r), alphaAt(d.r)], a.uv, c.uv, d.uv);
        } else {
          B.quad(a.p, b.p, c.p, d.p, color, kind, phase,
            [alphaAt(a.r), alphaAt(b.r), alphaAt(c.r), alphaAt(d.r)],
            a.uv, b.uv, c.uv, d.uv);
        }
      }
    }
  };
  // Flat annulus on the terrain (pad invitation ring).
  B.ring = (cx, cz, r0, r1, heightAt, lift, color, kind, phase, alpha) => {
    const SEG = 28;
    for (let i = 0; i < SEG; i++) {
      const a0 = (i / SEG) * Math.PI * 2, a1 = ((i + 1) / SEG) * Math.PI * 2;
      const p = (a, r) => {
        const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
        return [x, heightAt(x, z) + lift, z];
      };
      B.quad(p(a0, r0), p(a1, r0), p(a1, r1), p(a0, r1), color, kind, phase, alpha,
        [i / SEG, 0], [(i + 1) / SEG, 0], [(i + 1) / SEG, 1], [i / SEG, 1]);
    }
  };
  return B;
}

const hex = (h) => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];

export function createChallenge(gl, common) {
  const C = common ? { ...DefaultCommon, ...common } : DefaultCommon;
  const riverX = C.riverX || DefaultCommon.riverX;
  const heightAt = C.terrainHeight || DefaultCommon.terrainHeight;

  const opaque = builder();
  const blended = builder();

  // ---- log bridges: three lashed logs following the river curve, plank
  // strips across the deck, posts into the water, rope rails on the outer
  // edge only (the inner edge stays fall-off-able, that is the challenge).
  for (let k = 0; k < BRIDGE_Y.length; k++) {
    const yc = BRIDGE_Y[k], off = bridgeOff(k);
    const deckY = (dy) => 0.06 + 0.30 * (1 - (dy / BRIDGE_HALF_LEN) ** 2);
    const centre = (dy) => [riverX(yc + dy) + off, deckY(dy), yc + dy];
    const STEPS = 10;
    for (const lat of [-0.55, 0, 0.55]) {
      for (let s = 0; s < STEPS; s++) {
        const d0 = -BRIDGE_HALF_LEN + (s / STEPS) * BRIDGE_HALF_LEN * 2;
        const d1 = -BRIDGE_HALF_LEN + ((s + 1) / STEPS) * BRIDGE_HALF_LEN * 2;
        const a = centre(d0), b = centre(d1);
        opaque.cyl([a[0] + lat, a[1] - 0.16, a[2]], [b[0] + lat, b[1] - 0.16, b[2]],
          0.30, 0.30, 7, hex(lat === 0 ? 0x7a5a38 : 0x6b4e30), KIND.WOOD, k);
      }
    }
    // Planks + posts + outer rope rail.
    for (let s = 0; s <= 10; s++) {
      const dy = -BRIDGE_HALF_LEN + s * 1.6;
      const c = centre(dy);
      const w = BRIDGE_HALF_WIDTH + 0.12, t = 0.09;
      opaque.quad(
        [c[0] - w, c[1] + 0.02, c[2] - 0.55], [c[0] - w, c[1] + 0.02, c[2] + 0.55],
        [c[0] + w, c[1] + 0.02, c[2] + 0.55], [c[0] + w, c[1] + 0.02, c[2] - 0.55],
        hex(s % 2 ? 0x8a6a42 : 0x7d5f3a), KIND.WOOD, k, 1,
        [0, dy], [0, dy + 1.1], [1, dy + 1.1], [1, dy]);
      opaque.quad( // plank front edge (thickness)
        [c[0] - w, c[1] + 0.02 - t, c[2] + 0.55], [c[0] + w, c[1] + 0.02 - t, c[2] + 0.55],
        [c[0] + w, c[1] + 0.02, c[2] + 0.55], [c[0] - w, c[1] + 0.02, c[2] + 0.55],
        hex(0x5f452a), KIND.WOOD, k);
      if (s % 2 === 0) {
        for (const lat of [-0.7, 0.7]) {
          opaque.cyl([c[0] + lat, -0.75, c[2]], [c[0] + lat, c[1] - 0.05, c[2]],
            0.11, 0.11, 6, hex(0x59422a), KIND.WOOD, k);
        }
      }
    }
    const railSide = off >= 0 ? 1 : -1;
    let prevTop = null;
    for (let s = 0; s <= 5; s++) {
      const dy = -BRIDGE_HALF_LEN + s * 3.2;
      const c = centre(dy);
      const px = c[0] + railSide * (BRIDGE_HALF_WIDTH + 0.05);
      opaque.cyl([px, c[1], c[2]], [px, c[1] + 0.62, c[2]], 0.055, 0.045, 5,
        hex(0x6b4e30), KIND.WOOD, k, true);
      const top = [px, c[1] + 0.60, c[2]];
      if (prevTop) {
        const mid = [(prevTop[0] + top[0]) / 2, (prevTop[1] + top[1]) / 2 - 0.10, (prevTop[2] + top[2]) / 2];
        opaque.cyl(prevTop, mid, 0.035, 0.035, 5, hex(0xb59a68), KIND.WOOD, k);
        opaque.cyl(mid, top, 0.035, 0.035, 5, hex(0xb59a68), KIND.WOOD, k);
      }
      prevTop = top;
    }
    // End ramps down toward the waterline so entry/exit read clearly.
    for (const end of [-1, 1]) {
      const c = centre(end * BRIDGE_HALF_LEN);
      const toe = [riverX(yc + end * (BRIDGE_HALF_LEN + 1.6)) + off, -0.28,
        yc + end * (BRIDGE_HALF_LEN + 1.6)];
      const w = BRIDGE_HALF_WIDTH;
      if (end > 0) {
        opaque.quad([c[0] - w, c[1], c[2]], [toe[0] - w, toe[1], toe[2]],
          [toe[0] + w, toe[1], toe[2]], [c[0] + w, c[1], c[2]],
          hex(0x83643e), KIND.WOOD, k);
      } else {
        opaque.quad([c[0] - w, c[1], c[2]], [c[0] + w, c[1], c[2]],
          [toe[0] + w, toe[1], toe[2]], [toe[0] - w, toe[1], toe[2]],
          hex(0x83643e), KIND.WOOD, k);
      }
    }
  }

  // ---- jump pads: mushroom (even k) / big leaf (odd k) + ground ring.
  const padBases = []; // [x, y, groundY] for the squash uniform
  for (let k = 0; k < 8; k++) {
    const [x, y] = padPos(riverX, k);
    const gy = heightAt(x, y);
    padBases.push([x, y, gy]);
    if (k % 2 === 0) {
      opaque.cyl([x, gy - 0.1, y], [x, gy + 0.42, y], 0.34, 0.26, 9,
        hex(0xe8dcc4), KIND.PAD, k);
      opaque.ellipsoid(x, gy + 0.52, y, 1.25, 0.42, 1.25, 14, 5,
        hex(0xb8433a), KIND.PAD, k, hex(0xd95f4b));
      // Cap spots: small pale discs sitting on the cap dome.
      for (let s = 0; s < 6; s++) {
        const a = s * 2.4 + k, r = 0.45 + (s % 3) * 0.28;
        const sx = x + Math.cos(a) * r, sz = y + Math.sin(a) * r;
        const sy = gy + 0.52 + 0.42 * Math.sqrt(Math.max(0, 1 - (r / 1.25) ** 2)) + 0.015;
        opaque.ellipsoid(sx, sy, sz, 0.16, 0.035, 0.16, 8, 2, hex(0xf6ead2), KIND.PAD, k);
      }
    } else {
      // Leaf: flattened ellipsoid tilted north (launch direction), stem,
      // and a pale centre vein strip.
      opaque.cyl([x, gy - 0.1, y + 0.5], [x, gy + 0.30, y + 0.1], 0.09, 0.06, 6,
        hex(0x4a7a3a), KIND.PAD, k);
      opaque.ellipsoid(x, gy + 0.38, y - 0.15, 1.15, 0.20, 1.45, 14, 5,
        hex(0x3f8f4f), KIND.PAD, k, hex(0x63b96a));
      opaque.quad([x - 0.07, gy + 0.60, y + 1.05], [x + 0.07, gy + 0.60, y + 1.05],
        [x + 0.03, gy + 0.52, y - 1.45], [x - 0.03, gy + 0.52, y - 1.45],
        hex(0xa8d88a), KIND.PAD, k);
    }
    blended.ring(x, y, PAD_RADIUS + 0.15, PAD_RADIUS + 0.42, heightAt, 0.06,
      hex(0xffd76a), KIND.RING, k, 0.55);
  }

  // ---- mud patches (forest): conforming glossy sheet + rim mounds.
  for (let k = 0; k < 6; k++) {
    const [x, y, rx, ry] = mudPos(riverX, k);
    blended.ellipseSheet(x, y, rx, ry, k * 0.7, heightAt, 0.045,
      hex(0x4a3520), KIND.MUD, k, 0.94);
    for (let s = 0; s < 5; s++) {
      const a = s * 1.7 + k * 2.1;
      const mx = x + Math.cos(a) * rx * 0.82, mz = y + Math.sin(a) * ry * 0.82;
      opaque.ellipsoid(mx, heightAt(mx, mz) + 0.02, mz, 0.42, 0.13, 0.42, 8, 3,
        hex(0x5a4028), KIND.MUD, k);
    }
  }

  // ---- slick wet rocks: cluster of flattened blue-grey boulders on the
  // bank plus a specular sheen sheet over the whole slick ellipse.
  for (let k = 0; k < 7; k++) {
    const [x, y] = slickPos(riverX, k);
    const rocks = [[0, 0, 1.5, 0.34, 1.9], [-0.9, -1.4, 0.9, 0.26, 1.1],
      [0.85, 1.5, 1.0, 0.28, 1.2], [0.4, -2.2, 0.7, 0.2, 0.8], [-0.5, 2.3, 0.75, 0.22, 0.9]];
    for (const [ox, oz, rx, ry, rz] of rocks) {
      const gx = x + ox, gz = y + oz;
      opaque.ellipsoid(gx, heightAt(gx, gz) + ry * 0.35, gz, rx, ry, rz, 11, 4,
        hex(0x5d6a72), KIND.ROCK, k, hex(0x8fa3ad));
    }
    blended.ellipseSheet(x, y, SLICK_RX, SLICK_RY, 0, heightAt, 0.30,
      hex(0xbfd9e2), KIND.SLICK, k, 0.5);
  }

  // ---- slide streaks: pale worn lines down each hills chute, aligned to
  // the downhill direction, conforming to the terrain.
  for (let k = 0; k < 4; k++) {
    const [x, y, dx, dy] = chutePos(riverX, k);
    const px = -dy, py = dx; // perpendicular
    for (let s = -2; s <= 2; s++) {
      const lat = s * 1.9 + (s % 2) * 0.4;
      const len = CHUTE_RY * 2 * (1 - Math.abs(s) * 0.13);
      const SEG = 8, wHalf = 0.34;
      for (let i = 0; i < SEG; i++) {
        const t0 = -len / 2 + (i / SEG) * len, t1 = -len / 2 + ((i + 1) / SEG) * len;
        const pt = (t, side) => {
          const gx = x + dx * t + px * (lat + side * wHalf);
          const gz = y + dy * t + py * (lat + side * wHalf);
          return [gx, heightAt(gx, gz) + 0.055, gz];
        };
        blended.quad(pt(t0, -1), pt(t0, 1), pt(t1, 1), pt(t1, -1),
          hex(0xd8e2c8), KIND.STREAK, k + s * 0.37, 0.5,
          [0, t0 / 3], [1, t0 / 3], [1, t1 / 3], [0, t1 / 3]);
      }
    }
    // Chevron at the chute mouth pointing downhill.
    const mx = x - dx * (CHUTE_RY - 0.8), mz = y - dy * (CHUTE_RY - 0.8);
    const tip = [mx + dx * 1.5, 0, mz + dy * 1.5];
    tip[1] = heightAt(tip[0], tip[2]) + 0.07;
    for (const side of [-1, 1]) {
      const bx = mx + px * side * 1.5, bz = mz + py * side * 1.5;
      const base = [bx, heightAt(bx, bz) + 0.07, bz];
      const inner = [mx + dx * 0.4, 0, mz + dy * 0.4];
      inner[1] = heightAt(inner[0], inner[2]) + 0.07;
      blended.tri(base, tip, inner, hex(0xeef2da), KIND.STREAK, k, 0.65,
        [0, 0], [0.5, 1], [0.5, 0.3]);
    }
  }

  // ------------------------------------------------------------- GL setup
  const prog = C.compileProgram(gl, VS, FS);
  const U = C.getUniforms(gl, prog, ['uVP', 'uCamPos', 'uPlayer', 'uTime',
    'uPadT', 'uMudT', 'uSlideX', 'uQuality', 'uPadBaseY', 'uSunDir', 'uSunColor', 'uFog',
    'uDensity', 'uAlphaPass']);

  function makeLayer(data) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    const stride = 14 * 4;
    const attribs = [[0, 3, 0], [1, 3, 12], [2, 3, 24], [3, 3, 36], [4, 2, 48]];
    for (const [loc, size, off] of attribs) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off);
    }
    gl.bindVertexArray(null);
    return { vao, buf, verts: data.length / 14 };
  }
  const opaqueLayer = makeLayer(opaque.data);
  const blendedLayer = makeLayer(blended.data);

  const atmo = { fog: [0, 0, 0], zenith: [0, 0, 0], horizon: [0, 0, 0], sun: [0, 0, 0], density: 0 };
  const vp = new Float32Array(16);
  const finite = (v) => typeof v === 'number' && Number.isFinite(v);

  function draw(ctx = {}) {
    const scene = ctx.scene || null;
    const time = finite(ctx.time) ? ctx.time
      : scene && finite(scene[21]) ? scene[21] : 0;
    const px = scene && finite(scene[0]) ? scene[0] : 0;
    const py = scene && finite(scene[1]) ? scene[1] : 0;
    // Race indices 58-61; absent on a 40-float scene -> neutral values.
    const mudT = scene && finite(scene[59]) ? scene[59] : 0;
    const padT = scene && finite(scene[60]) ? scene[60] : 0;
    const slideX = scene && finite(scene[61]) ? scene[61] : 0;
    const camPos = ctx.camPos && finite(ctx.camPos[0]) ? ctx.camPos
      : [px, heightAt(px, py) + 4.4, py + 8.5];
    const quality = ctx.quality === 'low' || ctx.quality === 0 ? 0
      : ctx.quality === 'high' || (typeof ctx.quality === 'number' && ctx.quality >= 2) ? 2 : 1;
    C.atmosphereAt(py, atmo, time);
    C.mat4Multiply(vp, ctx.proj, ctx.view);

    gl.useProgram(prog);
    gl.uniformMatrix4fv(U.uVP, false, vp);
    gl.uniform3f(U.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform2f(U.uPlayer, px, py);
    gl.uniform1f(U.uTime, time);
    gl.uniform1f(U.uPadT, padT);
    gl.uniform1f(U.uMudT, mudT);
    gl.uniform1f(U.uSlideX, slideX);
    gl.uniform1f(U.uQuality, quality);
    let padBaseY = heightAt(px, py);
    let padBest = 1e9;
    for (const [bx, by, bgy] of padBases) {
      const d2 = (bx - px) ** 2 + (by - py) ** 2;
      if (d2 < padBest) { padBest = d2; padBaseY = bgy; }
    }
    gl.uniform1f(U.uPadBaseY, padBaseY);
    gl.uniform3fv(U.uSunDir, C.SUN_DIR);
    gl.uniform3fv(U.uSunColor, atmo.sun);
    gl.uniform3fv(U.uFog, atmo.fog);
    gl.uniform1f(U.uDensity, atmo.density);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    // Opaque: logs, pads, rocks.
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.uniform1f(U.uAlphaPass, 0);
    gl.bindVertexArray(opaqueLayer.vao);
    gl.drawArrays(gl.TRIANGLES, 0, opaqueLayer.verts);
    // Blended: mud, slick sheen, streaks, rings (depth-tested, no write).
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(-2, -2);
    gl.uniform1f(U.uAlphaPass, 1);
    gl.bindVertexArray(blendedLayer.vao);
    gl.drawArrays(gl.TRIANGLES, 0, blendedLayer.verts);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.useProgram(null);
  }

  function counts() {
    return {
      opaqueVerts: opaqueLayer.verts,
      blendedVerts: blendedLayer.verts,
      triangles: Math.round((opaqueLayer.verts + blendedLayer.verts) / 3),
      drawCalls: 2,
    };
  }

  function dispose() {
    gl.deleteProgram(prog);
    for (const layer of [opaqueLayer, blendedLayer]) {
      gl.deleteVertexArray(layer.vao);
      gl.deleteBuffer(layer.buf);
    }
  }

  return { draw, dispose, counts };
}

export default createChallenge;

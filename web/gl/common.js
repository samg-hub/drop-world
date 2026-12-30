// Drop World — shared WebGL2 helpers (see work/GL-CONTRACT.md).
// World: game x east [-90,90], game y south(+)/north(-), sea at y<-352.
// 3D mapping: X=x, Z=y (north=-Z), Y=up. Matrices are column-major Float32Array(16).
// Colors are authored as display (sRGB-ish) triples; no color management is assumed.

// ---------------------------------------------------------------- scalars
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const fract = (v) => v - Math.floor(v);
// Works with edge0 > edge1 too (reversed ramp), which zone bands rely on.
export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
// Smooth band over game-y: 1 between bottom..top, feathered at both ends.
export const band = (y, top, bottom, feather) =>
  smoothstep(top + feather, top - feather, y) *
  (1 - smoothstep(bottom + feather, bottom - feather, y));

// ------------------------------------------------------------------- noise
export function hash2(x, y) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
  return (h >>> 0) / 4294967296;
}
export function valueNoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return lerp(lerp(a, b, u), lerp(c, d, u), v); // 0..1
}
export function fbm(x, y, octaves = 4) {
  let sum = 0, amp = 0.5, norm = 0, fx = x, fy = y;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise(fx, fy);
    norm += amp;
    // rotate+scale to hide lattice axes
    const nx = fx * 1.62 - fy * 1.21 + 13.7;
    const ny = fx * 1.21 + fy * 1.62 - 7.3;
    fx = nx; fy = ny; amp *= 0.5;
  }
  return sum / norm; // 0..1
}

// -------------------------------------------------------------- world shape
export const SEA_GAME_Y = -352;
export const WATER_LEVEL = -0.5; // approx river surface (bed+0.075); sea sits ~-0.63
export const RIVER_HALF_WIDTH = 3.5;

export const riverX = (y) => 18 * Math.sin(y * 0.018) + 10 * Math.sin(y * 0.007 + 1.7);

// 0 plain, 1 desert, 2 forest, 3 hills, 4 beach, 5 sea
export function zoneAt(y) {
  if (y > -60) return 0;
  if (y > -140) return 1;
  if (y > -220) return 2;
  if (y > -300) return 3;
  if (y > -345) return 4;
  return 5;
}
export const ZONE_NAMES = ['plain', 'desert', 'forest', 'hills', 'beach', 'sea'];

// Smooth zone weights (for blending, no seams). Writes into out[6] if given.
export function zoneWeights(y, out = new Float32Array(6)) {
  out[0] = smoothstep(-78, -44, y);
  out[1] = band(y, -60, -140, 18);
  out[2] = band(y, -140, -220, 18);
  out[3] = band(y, -220, -300, 18);
  out[4] = band(y, -300, -352, 18);
  out[5] = smoothstep(-336, -360, y);
  return out;
}

// Visual-only terrain height h(x,y). Flattened near the river with a shallow
// channel bed (~-0.55, water surface ~-0.48 sits in it), rising valley walls
// for |x|>35, extra relief in the hills, beach flattening then a slope down
// under the sea. Droplet/props/dew sit on this.
export function terrainHeight(x, y) {
  const d = Math.abs(x - riverX(y));
  const wDesert = band(y, -60, -140, 18);
  const wForest = band(y, -140, -220, 18);
  const wHills = band(y, -220, -300, 18);
  const wBeach = smoothstep(-292, -314, y); // 1 once well into beach/sea
  const flat = smoothstep(5, 15, d);        // 0 in/near river, 1 away

  let amp = 0.65 + 0.45 * wDesert + 0.5 * wForest + 2.4 * wHills;
  amp *= 1 - 0.8 * wBeach;
  let h = (fbm(x * 0.04 + 7.3, y * 0.04 - 2.1, 3) - 0.5) * 2.3 * amp;
  h += (fbm(x * 0.16 - 3.1, y * 0.16 + 5.7, 2) - 0.5) * 0.35 * (0.4 + 0.6 * flat);
  h *= 0.12 + 0.88 * flat; // banks stay ~0

  // Desert dune ridges, hills get broad extra relief.
  if (wDesert > 0.001) {
    const ridge = 0.5 + 0.5 * Math.sin(x * 0.16 + y * 0.045 + fbm(x * 0.03, y * 0.03, 2) * 5.0);
    h += wDesert * flat * Math.pow(ridge, 1.6) * 2.0;
  }
  if (wHills > 0.001) h += wHills * flat * (fbm(x * 0.018 - 4.2, y * 0.018 + 9.1, 3) - 0.5) * 9.0;

  // Beach: settle to a gentle sand level (before side walls / sea slope).
  if (wBeach > 0.001) {
    const sand = 0.12 + (fbm(x * 0.05 + 1.9, y * 0.05 - 6.4, 2) - 0.5) * 0.14;
    h = lerp(h, sand, wBeach * 0.9);
  }

  // Valley walls + far horizon mountains; coast opens up near the sea.
  const ax = Math.abs(x);
  if (ax > 30) {
    const side = smoothstep(38, 92, ax);
    h += side * side * (12 + fbm(x * 0.025 + 3.3, y * 0.025 - 1.2, 2) * 12) * (1 - 0.72 * wBeach);
    if (ax > 86) h += smoothstep(90, 195, ax) * 24 * (1 - 0.55 * wBeach);
  }
  // Backdrop hills south of spawn so looking back is not a void.
  if (y > 24) h += smoothstep(28, 95, y) * (7 + fbm(x * 0.03 - 8.8, y * 0.03 + 2.2, 2) * 7);

  // River channel: flat bed (~-0.55) out to |d|<2.6 so the water ribbon
  // (surface ~bed+0.075) reads ~6m wide, banks rising to ~0 by |d|=4.5.
  // Shallower at the mouth; slight levee bank alongside.
  if (d < 8) {
    const mouth = 1 - 0.35 * wBeach;
    h -= 0.52 * (1 - smoothstep(1.8, 6.0, d)) * mouth;
    const dl = (d - 4.9) / 1.3;
    if (dl > -3 && dl < 3) h += 0.10 * Math.exp(-dl * dl) * (1 - wBeach);
  }

  // Sea floor slope: shoreline (h≈WATER_LEVEL) lands near y≈-350.
  const t = Math.max(0, -348 - y);
  if (t > 0) h -= t * 0.15 + t * t * 0.008;
  return Math.max(h, -16);
}

// -------------------------------------------------------------------- mat4
export function mat4Identity(out = new Float32Array(16)) {
  out.fill(0); out[0] = out[5] = out[10] = out[15] = 1; return out;
}
export function mat4Perspective(out, fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  out.fill(0);
  out[0] = f / aspect; out[5] = f;
  out[10] = (far + near) * nf; out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}
export function mat4LookAt(out, eye, center, up) {
  let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
  let len = Math.hypot(zx, zy, zz) || 1; zx /= len; zy /= len; zz /= len;
  let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1; xx /= len; xy /= len; xz /= len;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
}
// out = a * b (apply b first). Safe when out aliases a or b.
export function mat4Multiply(out, a, b) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
  for (let i = 0; i < 4; i++) {
    const b0 = b[i * 4], b1 = b[i * 4 + 1], b2 = b[i * 4 + 2], b3 = b[i * 4 + 3];
    out[i * 4]     = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
    out[i * 4 + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
    out[i * 4 + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
    out[i * 4 + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
  }
  return out;
}
export const perspective = mat4Perspective;
export const lookAt = mat4LookAt;
export const multiply = mat4Multiply;

// ------------------------------------------------------- palette / atmosphere
const norm3 = (x, y, z) => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; };
// Toward the sun: west-northwest, ~38° up — golden afternoon, ahead-left when
// travelling north so the valley is lit and the glow sits over the sea.
export const SUN_DIR = norm3(-0.55, 0.62, -0.45);
export const SUN_COLOR = [1.0, 0.88, 0.72];

// Atmosphere stops by game-y; blended smoothly so zones melt into each other.
export const PALETTE = [
  { y: 20,   fog: [0.74, 0.84, 0.90], zenith: [0.16, 0.40, 0.72], horizon: [0.80, 0.88, 0.92], sun: [1.00, 0.88, 0.72], density: 0.0046 }, // plain
  { y: -100, fog: [0.90, 0.80, 0.64], zenith: [0.20, 0.45, 0.74], horizon: [0.92, 0.82, 0.66], sun: [1.00, 0.84, 0.62], density: 0.0058 }, // desert
  { y: -180, fog: [0.60, 0.74, 0.68], zenith: [0.13, 0.38, 0.62], horizon: [0.72, 0.84, 0.78], sun: [0.98, 0.90, 0.72], density: 0.0054 }, // forest
  { y: -260, fog: [0.70, 0.80, 0.88], zenith: [0.15, 0.38, 0.70], horizon: [0.82, 0.88, 0.92], sun: [1.00, 0.87, 0.70], density: 0.0048 }, // hills
  { y: -330, fog: [0.76, 0.88, 0.92], zenith: [0.14, 0.44, 0.76], horizon: [0.86, 0.92, 0.94], sun: [1.00, 0.90, 0.76], density: 0.0038 }, // beach/sea
];

// Fill out={fog,zenith,horizon,sun:[r,g,b],density} for game-y (allocates if
// out omitted — pass a scratch object in the hot path). time is accepted for
// future day-cycle use; the sun stays fixed so lighting/shadows stay coherent.
export function atmosphereAt(y, out, _time = 0) {
  if (!out) out = { fog: [0, 0, 0], zenith: [0, 0, 0], horizon: [0, 0, 0], sun: [0, 0, 0], density: 0 };
  let a = PALETTE[0], b = PALETTE[PALETTE.length - 1];
  if (y >= a.y) { b = a; }
  else if (y <= b.y) { a = b; }
  else {
    for (let i = 0; i < PALETTE.length - 1; i++) {
      if (y <= PALETTE[i].y && y >= PALETTE[i + 1].y) { a = PALETTE[i]; b = PALETTE[i + 1]; break; }
    }
  }
  const t = a === b ? 0 : smoothstep(a.y, b.y, y);
  for (const k of ['fog', 'zenith', 'horizon', 'sun']) {
    out[k][0] = lerp(a[k][0], b[k][0], t);
    out[k][1] = lerp(a[k][1], b[k][1], t);
    out[k][2] = lerp(a[k][2], b[k][2], t);
  }
  out.density = lerp(a.density, b.density, t);
  return out;
}
export function fogColorAt(y, out = [0, 0, 0], time = 0) {
  const atmo = atmosphereAt(y, _fogScratch, time);
  out[0] = atmo.fog[0]; out[1] = atmo.fog[1]; out[2] = atmo.fog[2];
  return out;
}
const _fogScratch = { fog: [0, 0, 0], zenith: [0, 0, 0], horizon: [0, 0, 0], sun: [0, 0, 0], density: 0 };
// Fog color by zone index 0..5 (allocates; prefer atmosphereAt/fogColorAt).
const ZONE_CENTER_Y = [-30, -100, -180, -260, -322, -360];
export function fogColor(zone) {
  return fogColorAt(ZONE_CENTER_Y[clamp(zone | 0, 0, 5)], [0, 0, 0]);
}
// Aliases sibling modules may probe for.
export const sunDir = SUN_DIR;
export const SUN_DIRECTION = SUN_DIR;
export const heightAt = terrainHeight;
export const river_x = riverX;
export const zone_at = zoneAt;

// ------------------------------------------------------------ shader helpers
export function compileShader(gl, type, source) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`shader compile failed: ${log}\n${source}`);
  }
  return sh;
}
export function compileProgram(gl, vsSource, fsSource) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`program link failed: ${log}`);
  }
  return prog;
}
export function getUniforms(gl, prog, names) {
  const out = {};
  for (const n of names) out[n] = gl.getUniformLocation(prog, n);
  return out;
}

// GLSL (ES 3.00) snippets other modules can paste in: hash/noise/fbm, zone
// bands and the river curve, matching the JS above.
export const GLSL_COMMON = /* glsl */`
float dwHash(vec2 p){ p = fract(p * vec2(234.34, 435.345)); p += dot(p, p + 34.23); return fract(p.x * p.y); }
float dwNoise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = dwHash(i), b = dwHash(i + vec2(1, 0)), c = dwHash(i + vec2(0, 1)), d = dwHash(i + vec2(1, 1));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float dwFbm(vec2 p){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++){ s += a * dwNoise(p); p = mat2(1.62, 1.21, -1.21, 1.62) * p + vec2(13.7, -7.3); a *= 0.5; }
  return s / 0.9375;
}
float dwBand(float y, float top, float bottom, float feather){
  return smoothstep(top + feather, top - feather, y) * (1.0 - smoothstep(bottom + feather, bottom - feather, y));
}
float dwRiverX(float y){ return 18.0 * sin(y * 0.018) + 10.0 * sin(y * 0.007 + 1.7); }
`;

// Scene buffer indices (contract), for convenience.
export const SCENE = {
  X: 0, Y: 1, VEL_X: 2, VEL_Y: 3, HEADING_X: 4, HEADING_Y: 5, YAW: 6, PITCH: 7,
  CAM_YAW: 8, CAM_PITCH: 9, CAM_SPEED: 10, JUMP_Z: 11, WOB: 12, LEAN: 13,
  MOISTURE: 14, DEW_COUNT: 15, DEW_MASK_LO: 16, DEW_MASK_HI: 17, ZONE: 18,
  STATE: 19, STATE_T: 20, TIME: 21, MSG_ID: 22, MSG_T: 23, SPLASH_T: 24,
  HURT_T: 25, GROW_T: 26, DEW_ANIM_T: 27, DEW_FROM_X: 28, DEW_FROM_Y: 29,
  RESPAWNS: 30, FINISHED_S: 31, JOY_ACTIVE: 32, JOY_DX: 33, JOY_DY: 34,
  MOVING: 35, SHADE: 36, GROUND_KIND: 37, WALK: 38, CHECK_IDX: 39,
};

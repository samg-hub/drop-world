// Drop World — moving obstacles (race worker 02).
//
// export createObstacles(gl, C) -> { draw(ctx), counts(), dispose() }
//   ctx = { scene, view, proj, camPos, time, quality }
//     scene : Float32Array(128) v2 (0 x, 1 y, 18 zone, 21 time_s,
//             48 obstacle_hit_t, 49 obstacle_near)
//     view/proj : column-major mat4; camPos : [X, Y-up, Z] world
//             (X = game x, Z = game y, Y = up)
//   C is web/gl/common.js (riverX, terrainHeight, SUN_DIR, atmosphereAt,
//   compileProgram). Small local fallbacks keep the module standalone.
//
// DETERMINISM (contract): every obstacle pose is a pure function of
// time_s and the fixed OBSTACLES table below. The identical table and
// formulas live in the Blood patch (work/race/02-obstacles.md), which owns
// collision. draw() therefore prefers scene[21] (Blood time_s) over
// ctx.time so render and collision can never drift apart.
//
// Kinds: 0 boulder (desert/hills, rolls east-west across the corridor),
//        1 log     (forest, vine-slung log swinging north-south),
//        2 gate    (plain windmill / beach sail gate, low sweeper arms
//                   rotating in the ground plane; sails are decorative).
// Pose formulas (t = time_s, cx0 = riverX(y0)):
//   boulder: centre (cx0 + amp*sin(omega*t+phase), y0), disc radius.
//   log:     centre (cx0 + off, y0 + amp*sin(omega*t+phase)),
//            segment centre +/- (1.7, 0), capsule radius.
//   gate:    hub (cx0 + off, y0), theta = omega*t + phase,
//            segment hub +/- amp*(cos theta, sin theta), capsule radius,
//            plus a static hub disc (r 1.0 plain / 0.55 beach).
// Jump clears an obstacle while jump_z > clearZ (jump apex ~0.91 m).
//
// Rendering: CPU-built flat-shaded low-poly triangles into preallocated
// buffers (no per-frame allocation), 2 draw calls (blob shadows +
// telegraph ground strips, then opaque meshes). Same wrap-diffuse /
// hemisphere / rim / exp2-fog shading as props.js.

// ------------------------------------------------------------------ table
// [kind, y0, amp, omega, phase, radius, off, clearZ]
//   amp    boulder/log swing amplitude, gate arm half-length (m)
//   omega  angular speed (rad/s); phase in radians
//   radius collision disc/capsule radius (m)
//   off    log centre / gate hub offset from riverX(y0) (m), 0 = boulder
//   clearZ jump_z above which the obstacle is cleared (m)
// Anchors keep >= 7 m from puddle checkpoints (-55/-135/-215/-295/-338)
// and off the dew line; spacing 18-34 m, difficulty ramps by zone.
export const OBSTACLES = [
  // plain: slow windmill sweepers (tutorial)
  [2, -28, 5.4, 0.50, 0.7, 0.34, 4.6, 0.48],
  [2, -46, 5.4, 0.58, 2.4, 0.34, -4.6, 0.48],
  // desert: rolling boulders
  [0, -80, 6.8, 0.62, 1.3, 0.78, 0.0, 0.58],
  [0, -104, 7.2, 0.70, 3.9, 0.82, 0.0, 0.62],
  [0, -128, 7.4, 0.76, 5.5, 0.85, 0.0, 0.64],
  // forest: swinging logs
  [1, -160, 2.4, 0.85, 0.4, 0.36, 2.9, 0.50],
  [1, -184, 2.65, 0.95, 2.8, 0.36, -3.1, 0.50],
  [1, -208, 2.9, 1.05, 5.0, 0.36, 3.3, 0.50],
  // hills: bigger, faster boulders
  [0, -242, 7.0, 0.74, 2.1, 0.90, 0.0, 0.68],
  [0, -264, 7.4, 0.80, 4.6, 0.95, 0.0, 0.72],
  [0, -288, 7.6, 0.86, 0.9, 1.00, 0.0, 0.75],
  // beach: faster sail gates
  [2, -312, 5.6, 0.72, 1.9, 0.34, -4.8, 0.48],
  [2, -330, 5.6, 0.80, 4.2, 0.34, 4.8, 0.48],
];
export const LOG_HALF_LEN = 1.7;
export const DROPLET_R = 0.45;

// Pose of one row at time t. (ax,ay)-(bx,by) is the collision segment
// (a == b for a boulder disc); (cx,cy) is centre/hub. Pure function.
export function obstaclePose(row, t, riverX) {
  const [kind, y0, amp, omega, phase, , off] = row;
  const cx0 = riverX(y0);
  const s = Math.sin(omega * t + phase);
  if (kind === 0) {
    const cx = cx0 + amp * s;
    return { ax: cx, ay: y0, bx: cx, by: y0, cx, cy: y0, theta: 0 };
  }
  if (kind === 1) {
    const cx = cx0 + off, cy = y0 + amp * s;
    return { ax: cx - LOG_HALF_LEN, ay: cy, bx: cx + LOG_HALF_LEN, by: cy, cx, cy, theta: 0 };
  }
  const theta = omega * t + phase;
  const dx = amp * Math.cos(theta), dy = amp * Math.sin(theta);
  const cx = cx0 + off;
  return { ax: cx - dx, ay: y0 - dy, bx: cx + dx, by: y0 + dy, cx, cy: y0, theta };
}

// Velocity of the obstacle surface at closest point (qx,qy). Pure function.
export function obstacleVelocity(row, t, qx, qy, riverX) {
  const [kind, y0, amp, omega, phase] = row;
  const c = Math.cos(omega * t + phase);
  if (kind === 0) return [amp * omega * c, 0];
  if (kind === 1) return [0, amp * omega * c];
  const hubx = riverX(y0) + row[6];
  return [-omega * (qy - y0), omega * (qx - hubx)];
}

// Signed clearance (m) from droplet centre to the collision surface:
// segment distance - (radius + DROPLET_R); gates also test the hub disc.
export function obstacleClearance(row, t, px, py, riverX) {
  const p = obstaclePose(row, t, riverX);
  const vx = p.bx - p.ax, vy = p.by - p.ay;
  const len2 = vx * vx + vy * vy;
  let u = len2 > 0 ? ((px - p.ax) * vx + (py - p.ay) * vy) / len2 : 0;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  const qx = p.ax + vx * u, qy = p.ay + vy * u;
  let clear = Math.hypot(px - qx, py - qy) - (row[5] + DROPLET_R);
  if (row[0] === 2) {
    const hubR = row[1] > -60 ? 1.0 : 0.55;
    clear = Math.min(clear, Math.hypot(px - p.cx, py - p.cy) - (hubR + DROPLET_R));
  }
  return clear;
}

// ---------------------------------------------------------------- adapters
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const hex = (h) => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const WARN_RED = hex(0xd83a26);

function fallbackRiverX(y) { return 18 * Math.sin(y * 0.018) + 10 * Math.sin(y * 0.007 + 1.7); }

function makeAdapters(C) {
  C = C || {};
  const riverX = typeof C.riverX === 'function' ? C.riverX : fallbackRiverX;
  const terrainHeight = typeof C.terrainHeight === 'function'
    ? C.terrainHeight : () => 0;
  let sun = [-0.55, 0.62, -0.45];
  const rawSun = C.SUN_DIR || C.sunDir;
  if (rawSun && finite(rawSun[0]) && finite(rawSun[1]) && finite(rawSun[2])) {
    sun = [rawSun[0], rawSun[1], rawSun[2]];
  }
  const sl = Math.hypot(sun[0], sun[1], sun[2]) || 1;
  sun = [sun[0] / sl, sun[1] / sl, sun[2] / sl];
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
  function compileProgram(gl, vsSrc, fsSrc) {
    if (typeof C.compileProgram === 'function') {
      try { return C.compileProgram(gl, vsSrc, fsSrc); } catch (e) { /* own below */ }
    }
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.warn('[obstacles] shader:', gl.getShaderInfoLog(s));
      }
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.warn('[obstacles] link:', gl.getProgramInfoLog(p));
    }
    return p;
  }
  return { riverX, terrainHeight, sun, atmosphere, compileProgram };
}

// ----------------------------------------------------------------- shaders
const VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec3 aColor;
uniform mat4 uView; uniform mat4 uProj;
out vec3 vColor; out vec3 vNorm; out vec3 vWorld;
void main(){
  vColor = aColor; vNorm = aNorm; vWorld = aPos;
  gl_Position = uProj * uView * vec4(aPos, 1.0);
}`;

const FS = `#version 300 es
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
layout(location=1) in float aAlpha;
uniform mat4 uView; uniform mat4 uProj;
out float vAlpha; out vec3 vWorld;
void main(){
  vAlpha = aAlpha; vWorld = aPos;
  gl_Position = uProj * uView * vec4(aPos, 1.0);
}`;

const SHADOW_FS = `#version 300 es
precision highp float;
in float vAlpha; in vec3 vWorld;
uniform vec3 uFogColor; uniform vec3 uCamPos; uniform float uFogDensity;
out vec4 fragColor;
void main(){
  float dist = distance(uCamPos, vWorld);
  float fogF = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  float a = vAlpha * (1.0 - fogF * 0.75);
  if (a < 0.004) discard;
  vec3 col = mix(vec3(0.04, 0.08, 0.06), uFogColor, fogF);
  fragColor = vec4(col, a);
}`;

// -------------------------------------------------------------------- main
const VERT_CAP = 16384;   // opaque verts (pos3+norm3+color3)
const SHADOW_CAP = 4096;  // shadow/telegraph verts (pos3+alpha1)
const CULL_R = [58, 78, 98]; // by quality tier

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

export function createObstacles(gl, C) {
  const A = makeAdapters(C);
  const prog = A.compileProgram(gl, VS, FS);
  const shadowProg = A.compileProgram(gl, SHADOW_VS, SHADOW_FS);
  const locs = (p, names) => {
    const o = {};
    for (const n of names) o[n] = gl.getUniformLocation(p, n);
    return o;
  };
  const u = locs(prog, ['uView', 'uProj', 'uSunDir', 'uFogColor', 'uCamPos', 'uFogDensity']);
  const uS = locs(shadowProg, ['uView', 'uProj', 'uFogColor', 'uCamPos', 'uFogDensity']);

  const verts = new Float32Array(VERT_CAP * 9);
  const sverts = new Float32Array(SHADOW_CAP * 4);
  let vCount = 0, sCount = 0, overflow = 0, lastDrawCalls = 0, lastVisible = 0;

  function makeVao(data, attribs) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
    let offset = 0;
    const stride = attribs.reduce((s, n) => s + n, 0) * 4;
    attribs.forEach((n, loc) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride, offset);
      offset += n * 4;
    });
    gl.bindVertexArray(null);
    return { vao, buf };
  }
  const mesh = makeVao(verts, [3, 3, 3]);
  const shadowMesh = makeVao(sverts, [3, 1]);

  // ---------------------------------------------------------- CPU builder
  // World coords: [x, up, z] with z = game y. Flat shading throughout.
  function tri(a, b, c, color) {
    if (vCount + 3 > VERT_CAP) { overflow += 3; return; }
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (const p of [a, b, c]) {
      const o = vCount * 9;
      verts[o] = p[0]; verts[o + 1] = p[1]; verts[o + 2] = p[2];
      verts[o + 3] = nx; verts[o + 4] = ny; verts[o + 5] = nz;
      verts[o + 6] = color[0]; verts[o + 7] = color[1]; verts[o + 8] = color[2];
      vCount++;
    }
  }
  const quad = (a, b, c, d, color) => { tri(a, b, c, color); tri(a, c, d, color); };

  // Oriented box: centre + three half-extent axis vectors.
  function box(c, u, v, w, color, colorTop) {
    const P = (su, sv, sw) => [
      c[0] + u[0] * su + v[0] * sv + w[0] * sw,
      c[1] + u[1] * su + v[1] * sv + w[1] * sw,
      c[2] + u[2] * su + v[2] * sv + w[2] * sw];
    const top = colorTop || color;
    quad(P(-1, 1, -1), P(1, 1, -1), P(1, 1, 1), P(-1, 1, 1), top);
    quad(P(-1, -1, 1), P(1, -1, 1), P(1, -1, -1), P(-1, -1, -1), color);
    quad(P(-1, -1, -1), P(1, -1, -1), P(1, 1, -1), P(-1, 1, -1), color);
    quad(P(1, -1, 1), P(-1, -1, 1), P(-1, 1, 1), P(1, 1, 1), color);
    quad(P(-1, -1, 1), P(-1, -1, -1), P(-1, 1, -1), P(-1, 1, 1), color);
    quad(P(1, -1, -1), P(1, -1, 1), P(1, 1, 1), P(1, 1, -1), color);
  }

  // Tapered cylinder p0->p1, optional alternating segment colour + caps.
  function cyl(p0, p1, r0, r1, seg, color, colorAlt, capColor) {
    const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const dl = Math.hypot(d[0], d[1], d[2]) || 1;
    d[0] /= dl; d[1] /= dl; d[2] /= dl;
    const ref = Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    let uu = [d[1] * ref[2] - d[2] * ref[1], d[2] * ref[0] - d[0] * ref[2], d[0] * ref[1] - d[1] * ref[0]];
    const ul = Math.hypot(uu[0], uu[1], uu[2]) || 1;
    uu = [uu[0] / ul, uu[1] / ul, uu[2] / ul];
    const vv = [d[1] * uu[2] - d[2] * uu[1], d[2] * uu[0] - d[0] * uu[2], d[0] * uu[1] - d[1] * uu[0]];
    const ring = (p, r, i) => {
      const a = (i / seg) * Math.PI * 2, ca = Math.cos(a) * r, sa = Math.sin(a) * r;
      return [p[0] + uu[0] * ca + vv[0] * sa,
              p[1] + uu[1] * ca + vv[1] * sa,
              p[2] + uu[2] * ca + vv[2] * sa];
    };
    for (let i = 0; i < seg; i++) {
      const c = colorAlt && i % 2 ? colorAlt : color;
      quad(ring(p0, r0, i), ring(p0, r0, i + 1), ring(p1, r1, i + 1), ring(p1, r1, i), c);
      if (capColor) {
        tri(p1, ring(p1, r1, i + 1), ring(p1, r1, i), capColor);
        tri(p0, ring(p0, r0, i), ring(p0, r0, i + 1), capColor);
      }
    }
  }

  // Low-poly sphere/ellipsoid. rotZ rolls it in the x/up plane (boulders);
  // jitter is a deterministic per-vertex radial wobble (rock facets).
  function sphere(c, rx, ry, rz, seg, rings, color, colorTop, rotZ = 0, jitter = 0, seed = 1) {
    const cr = Math.cos(rotZ), sr = Math.sin(rotZ);
    const pt = (i, j) => {
      const phi = (j / rings) * Math.PI, th = ((i % seg) / seg) * Math.PI * 2;
      let r = 1;
      if (jitter && j > 0 && j < rings) {
        let h = Math.imul((i % seg) + seed * 57, 374761393) ^ Math.imul(j + seed * 131, 668265263);
        h ^= h << 13; h ^= h >>> 17;
        r += (((h >>> 0) / 4294967296) - 0.5) * 2 * jitter;
      }
      const lx = Math.sin(phi) * Math.cos(th) * rx * r;
      const ly = Math.cos(phi) * ry * r;
      const lz = Math.sin(phi) * Math.sin(th) * rz * r;
      return [c[0] + lx * cr - ly * sr, c[1] + lx * sr + ly * cr, c[2] + lz];
    };
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < seg; i++) {
        const a = pt(i, j), b = pt(i + 1, j), cc = pt(i + 1, j + 1), d = pt(i, j + 1);
        let col = color;
        if (colorTop) {
          const t = clamp(((a[1] + cc[1]) / 2 - c[1]) / (ry || 1), 0, 1);
          col = mixc(color, colorTop, t * 0.85);
        }
        if (j === 0) tri(a, cc, d, col);
        else if (j === rings - 1) tri(a, b, cc, col);
        else quad(a, b, cc, d, col);
      }
    }
  }

  function cone(c, r, h, seg, color) {
    const apex = [c[0], c[1] + h, c[2]];
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      tri(apex,
        [c[0] + Math.cos(a1) * r, c[1], c[2] + Math.sin(a1) * r],
        [c[0] + Math.cos(a0) * r, c[1], c[2] + Math.sin(a0) * r], color);
    }
  }

  // ------------------------------------------------------- shadow builder
  function stri(a, b, c, aa, ab, ac) {
    if (sCount + 3 > SHADOW_CAP) { overflow += 3; return; }
    for (const [p, al] of [[a, aa], [b, ab], [c, ac]]) {
      const o = sCount * 4;
      sverts[o] = p[0]; sverts[o + 1] = p[1]; sverts[o + 2] = p[2]; sverts[o + 3] = al;
      sCount++;
    }
  }
  // Soft blob ellipse on the ground; axes u/v are world XZ unit vectors.
  function blob(cx, cz, rx, rz, alpha, ux = 1, uz = 0) {
    const y = A.terrainHeight(cx, cz) + 0.05;
    const vx = -uz, vz = ux;
    const seg = 14;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const P = (a) => [cx + ux * Math.cos(a) * rx + vx * Math.sin(a) * rz, y,
                        cz + uz * Math.cos(a) * rx + vz * Math.sin(a) * rz];
      stri([cx, y, cz], P(a1), P(a0), alpha, 0, 0);
    }
  }
  // Faint telegraph strip following the terrain through XZ points.
  function groundStrip(points, halfWidth, alpha) {
    for (let i = 0; i + 1 < points.length; i++) {
      const [x0, z0] = points[i], [x1, z1] = points[i + 1];
      let dx = x1 - x0, dz = z1 - z0;
      const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      const px = -dz * halfWidth, pz = dx * halfWidth;
      const P = (x, z) => [x, A.terrainHeight(x, z) + 0.04, z];
      const a = P(x0 + px, z0 + pz), b = P(x0 - px, z0 - pz);
      const c = P(x1 - px, z1 - pz), d = P(x1 + px, z1 + pz);
      stri(a, b, c, alpha, alpha, alpha);
      stri(a, c, d, alpha, alpha, alpha);
    }
  }
  // Faint swept-disc ring (gate telegraph), terrain-following.
  function groundRing(cx, cz, rIn, rOut, alpha) {
    const seg = 28;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const P = (a, r) => {
        const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
        return [x, A.terrainHeight(x, z) + 0.04, z];
      };
      const a = P(a0, rIn), b = P(a1, rIn), c = P(a1, rOut), d = P(a0, rOut);
      stri(a, b, c, alpha, alpha, alpha);
      stri(a, c, d, alpha, alpha, alpha);
    }
  }

  // ------------------------------------------------------------ archetypes
  const WOOD = hex(0x7a5230), WOOD_D = hex(0x5d3d22), BARK = hex(0x6b4a2f);
  const CREAM = hex(0xf3e6c8), RED = hex(0xc73e2a), LEAF = hex(0x2d7a42);
  const LEAF_L = hex(0x54b364), VINE = hex(0x3a5f2e);

  function buildBoulder(row, pose, idx, tint) {
    const [, y0, amp, , , r] = row;
    const cx0 = A.riverX(y0);
    const hills = y0 < -220;
    // Telegraph groove along the roll path.
    const pts = [];
    for (let i = 0; i <= 10; i++) pts.push([cx0 - amp + (2 * amp * i) / 10, y0]);
    groundStrip(pts, r * 1.05, 0.16);
    const ground = A.terrainHeight(pose.cx, y0);
    const c = [pose.cx, ground + r * 0.80, y0];
    const roll = -(pose.cx - cx0) / r;
    const base = mixc(hills ? hex(0x8a8f7d) : hex(0xb98a5e), WARN_RED, tint);
    const top = mixc(hills ? hex(0x7d9b62) : hex(0xd9b47e), WARN_RED, tint);
    sphere(c, r, r * 0.96, r, 11, 8, base, top, roll, 0.13, idx + 3);
    // Painted studs so the roll reads at speed (rotate with the rock).
    const cr = Math.cos(roll), sr = Math.sin(roll);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      const lx = Math.cos(a) * r * 0.98, ly = Math.sin(a) * r * 0.94;
      const p = [c[0] + lx * cr - ly * sr, c[1] + lx * sr + ly * cr, c[2]];
      sphere(p, 0.14, 0.14, 0.14, 6, 4, k % 2 ? CREAM : RED, null);
    }
    blob(pose.cx + r * 0.35, y0 + r * 0.28, r * 1.3, r * 1.05, 0.34);
  }

  function buildLog(row, pose, tint, time) {
    const [, y0, amp, , , r, off] = row;
    const cx0 = A.riverX(y0);
    const cx = cx0 + off;
    // Telegraph groove along the swing path.
    groundStrip([[cx, y0 - amp], [cx, y0 + amp]], LOG_HALF_LEN + 0.25, 0.13);
    const postL = cx0 - 7.6, postR = cx0 + 7.6;
    const gL = A.terrainHeight(postL, y0), gR = A.terrainHeight(postR, y0);
    const beamY = Math.max(gL, gR) + 3.35;
    // Posts (tree trunks + canopy) and the branch beam between them.
    for (const [px, g] of [[postL, gL], [postR, gR]]) {
      cyl([px, g - 0.15, y0], [px, beamY + 0.25, y0], 0.36, 0.24, 8, BARK, WOOD_D);
      sphere([px, beamY + 1.05, y0], 1.55, 1.25, 1.55, 9, 6, LEAF, LEAF_L);
      sphere([px + (px < cx0 ? 0.8 : -0.8), beamY + 0.55, y0 + 0.4], 1.0, 0.85, 1.0, 8, 5, LEAF, LEAF_L);
      blob(px + 0.4, y0 + 0.3, 1.7, 1.4, 0.30);
    }
    const sag = 0.16 + 0.10 * Math.abs(Math.sin(row[3] * time + row[4]));
    cyl([postL, beamY, y0], [cx, beamY - sag, y0], 0.20, 0.17, 7, BARK, WOOD_D);
    cyl([cx, beamY - sag, y0], [postR, beamY, y0], 0.17, 0.20, 7, BARK, WOOD_D);
    // The swinging log itself (collision segment pose.a..pose.b).
    const logY = beamY - 2.85;
    const cy = pose.cy;
    const logCol = mixc(WOOD, WARN_RED, tint);
    cyl([pose.ax, logY, cy], [pose.bx, logY, cy], r, r, 9, logCol, WOOD_D, hex(0xc9a06a));
    // Warning bands near the ends.
    for (const s of [-1, 1]) {
      cyl([cx + s * (LOG_HALF_LEN - 0.42), logY, cy],
          [cx + s * (LOG_HALF_LEN - 0.14), logY, cy], r + 0.015, r + 0.015, 9,
          s < 0 ? RED : CREAM, null);
    }
    // Vines from the beam to the log, leaf blobs riding on top.
    for (const s of [-1, 1]) {
      cyl([cx + s * 1.25, beamY - sag - 0.05, y0],
          [cx + s * 1.25, logY + r * 0.8, cy], 0.035, 0.035, 5, VINE, null);
    }
    const bob = Math.sin(time * 2.1 + row[4]) * 0.04;
    sphere([cx - 0.9, logY + r + 0.22 + bob, cy], 0.46, 0.36, 0.46, 8, 5, LEAF, LEAF_L);
    sphere([cx + 0.15, logY + r + 0.30 - bob, cy + 0.1], 0.54, 0.42, 0.54, 8, 5, LEAF, LEAF_L);
    sphere([cx + 1.05, logY + r + 0.20 + bob, cy - 0.08], 0.40, 0.32, 0.40, 8, 5, LEAF, LEAF_L);
    blob(cx + 0.3, cy + 0.25, LOG_HALF_LEN + 0.35, 0.8, 0.32);
  }

  function buildGate(row, pose, tint) {
    const [, y0, armLen] = row;
    const hubx = pose.cx;
    const beach = y0 < -300;
    const ground = A.terrainHeight(hubx, y0);
    const theta = pose.theta;
    const dir = [Math.cos(theta), Math.sin(theta)]; // game (x, y) == world (x, z)
    // Telegraph: swept disc ring + arm shadow.
    groundRing(hubx, y0, armLen - 0.55, armLen + 0.10, 0.13);
    groundRing(hubx, y0, 0.2, armLen - 0.55, 0.045);
    blob(hubx, y0, armLen, 0.55, 0.26, dir[0], dir[1]);

    // Low sweeper arms (the collision segment pose.a..pose.b).
    const armY = ground + 0.40;
    const armCol = mixc(mixc(WOOD, RED, 0.30), WARN_RED, tint);
    const along = [dir[0] * armLen, 0, dir[1] * armLen];
    const perp = [-dir[1] * 0.22, 0, dir[0] * 0.22];
    box([hubx, armY, y0], along, [0, 0.22, 0], perp, armCol, mixc(WOOD_D, WARN_RED, tint));
    for (const s of [-1, 1]) {
      // Red/cream tip paddles: the part that reaches across the river.
      const tc = [hubx + dir[0] * s * (armLen - 0.45), armY + 0.02, y0 + dir[1] * s * (armLen - 0.45)];
      box(tc, [dir[0] * 0.45, 0, dir[1] * 0.45], [0, 0.32, 0],
          [-dir[1] * 0.26, 0, dir[0] * 0.26], s < 0 ? RED : CREAM);
      // Diagonal brace from the post to each arm.
      cyl([hubx, ground + (beach ? 1.55 : 1.8), y0],
          [hubx + dir[0] * s * armLen * 0.55, armY + 0.14, y0 + dir[1] * s * armLen * 0.55],
          0.045, 0.045, 5, WOOD_D, null);
    }

    if (!beach) {
      // Plain windmill: tapered tower, cap, rotating sails (decorative).
      cyl([hubx, ground - 0.2, y0], [hubx, ground + 0.45, y0], 1.05, 0.95, 10, hex(0x9a8f7d), hex(0x857a68));
      cyl([hubx, ground + 0.4, y0], [hubx, ground + 3.55, y0], 0.82, 0.54, 10, CREAM, hex(0xe2d2ae));
      cone([hubx, ground + 3.55, y0], 0.88, 0.95, 10, hex(0xb85c38));
      const hubTop = [hubx, ground + 3.15, y0 + 0.72]; // south face, toward spawn
      cyl([hubx, ground + 3.15, y0 + 0.2], hubTop, 0.13, 0.13, 7, WOOD_D, null);
      for (let k = 0; k < 4; k++) {
        const a = theta + (k * Math.PI) / 2;
        const d = [Math.cos(a), Math.sin(a), 0], p = [-Math.sin(a), Math.cos(a), 0];
        const at = (alongD, perpD) => [
          hubTop[0] + d[0] * alongD + p[0] * perpD,
          hubTop[1] + d[1] * alongD + p[1] * perpD,
          hubTop[2] + 0.05];
        box(at(1.15, 0), [d[0] * 1.2, d[1] * 1.2, 0], [p[0] * 0.07, p[1] * 0.07, 0],
            [0, 0, 0.07], WOOD);
        quad(at(0.55, 0.12), at(2.28, 0.12), at(2.28, 0.82), at(0.55, 0.82), CREAM);
        quad(at(1.95, 0.12), at(2.28, 0.12), at(2.28, 0.82), at(1.95, 0.82), RED);
      }
      blob(hubx + 0.5, y0 + 0.4, 1.6, 1.35, 0.32);
    } else {
      // Beach sail gate: driftwood post, triangular sail over one arm,
      // shell strings on the other.
      cyl([hubx, ground - 0.15, y0], [hubx + 0.18, ground + 2.55, y0], 0.32, 0.20, 8,
          hex(0xa08b6d), hex(0x87755c));
      const top = [hubx + 0.18, ground + 2.5, y0];
      const tip = [hubx + dir[0] * (armLen - 0.3), armY + 0.25, y0 + dir[1] * (armLen - 0.3)];
      const base = [hubx, armY + 0.25, y0];
      tri(top, tip, base, mixc(CREAM, WARN_RED, tint * 0.5));
      const mid = [(top[0] + tip[0]) / 2, (top[1] + tip[1]) / 2, (top[2] + tip[2]) / 2];
      tri(top, mid, [(top[0] + base[0]) / 2, (top[1] + base[1]) / 2, (top[2] + base[2]) / 2], RED);
      cyl(top, tip, 0.035, 0.035, 5, WOOD_D, null);
      for (let k = 1; k <= 4; k++) {
        const f = k / 5;
        const sx = hubx - dir[0] * armLen * f, sz = y0 - dir[1] * armLen * f;
        sphere([sx, armY - 0.28 - 0.1 * Math.sin(f * 9), sz], 0.11, 0.09, 0.11, 6, 4,
               k % 2 ? hex(0xf6e3d3) : hex(0xe8a0a8), null);
      }
      blob(hubx + 0.35, y0 + 0.3, 0.95, 0.8, 0.30);
    }
  }

  // ------------------------------------------------------------------ draw
  const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  function draw(ctx = {}) {
    const scene = ctx.scene || null;
    // Blood time_s is authoritative for pose parity with collision.
    const time = scene && finite(scene[21]) ? scene[21]
      : finite(ctx.time) ? ctx.time : 0;
    const view = ctx.view || IDENTITY, proj = ctx.proj || IDENTITY;
    const px = scene && finite(scene[0]) ? scene[0] : 0;
    const py = scene && finite(scene[1]) ? scene[1] : 0;
    const hitT = scene && finite(scene[48]) ? scene[48] : 0;
    let camPos = ctx.camPos;
    if (!camPos || !finite(camPos[0]) || !finite(camPos[2])) {
      camPos = [px, A.terrainHeight(px, py) + 4.4, py + 8.5];
    }
    const cullR = CULL_R[qualityTier(ctx.quality)];
    const gameY = scene && finite(scene[1]) ? scene[1] : camPos[2];
    const atmo = A.atmosphere(gameY, time);
    const fog = atmo.fog, fogDensity = atmo.density;

    vCount = 0; sCount = 0; overflow = 0; lastVisible = 0;
    for (let i = 0; i < OBSTACLES.length; i++) {
      const row = OBSTACLES[i];
      const anchorX = A.riverX(row[1]);
      const dx = anchorX - camPos[0], dz = row[1] - camPos[2];
      if (dx * dx + dz * dz > (cullR + 14) * (cullR + 14)) continue;
      lastVisible++;
      const pose = obstaclePose(row, time, A.riverX);
      // Telegraph tint: gentle pulse inside the near-warning range,
      // strong flash on the obstacle that just hit (scene[48]).
      const clear = obstacleClearance(row, time, px, py, A.riverX);
      const near = clamp(1 - clear / 4.5, 0, 1);
      let tint = near * 0.16 * (0.5 + 0.5 * Math.sin(time * 6.0));
      if (hitT > 0 && clear < 1.2) tint = Math.max(tint, (hitT / 0.6) * 0.55);
      if (row[0] === 0) buildBoulder(row, pose, i, tint);
      else if (row[0] === 1) buildLog(row, pose, tint, time);
      else buildGate(row, pose, tint);
    }

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    let calls = 0;

    // 1) Blob shadows + telegraph strips on the terrain.
    if (sCount > 0) {
      gl.useProgram(shadowProg);
      gl.uniformMatrix4fv(uS.uView, false, view);
      gl.uniformMatrix4fv(uS.uProj, false, proj);
      gl.uniform3f(uS.uCamPos, camPos[0], camPos[1], camPos[2]);
      gl.uniform3f(uS.uFogColor, fog[0], fog[1], fog[2]);
      gl.uniform1f(uS.uFogDensity, fogDensity);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-2, -2);
      gl.bindVertexArray(shadowMesh.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, shadowMesh.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, sverts.subarray(0, sCount * 4));
      gl.drawArrays(gl.TRIANGLES, 0, sCount);
      calls++;
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // 2) Opaque obstacle meshes.
    if (vCount > 0) {
      gl.useProgram(prog);
      gl.uniformMatrix4fv(u.uView, false, view);
      gl.uniformMatrix4fv(u.uProj, false, proj);
      gl.uniform3f(u.uCamPos, camPos[0], camPos[1], camPos[2]);
      gl.uniform3f(u.uSunDir, A.sun[0], A.sun[1], A.sun[2]);
      gl.uniform3f(u.uFogColor, fog[0], fog[1], fog[2]);
      gl.uniform1f(u.uFogDensity, fogDensity);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(mesh.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts.subarray(0, vCount * 9));
      gl.drawArrays(gl.TRIANGLES, 0, vCount);
      calls++;
    }

    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.useProgram(null);
    lastDrawCalls = calls;
  }

  function counts() {
    return {
      obstacles: OBSTACLES.length, visible: lastVisible,
      vertices: vCount, triangles: Math.round(vCount / 3),
      shadowVertices: sCount, overflow, drawCalls: lastDrawCalls,
    };
  }

  function dispose() {
    gl.deleteVertexArray(mesh.vao);
    gl.deleteBuffer(mesh.buf);
    gl.deleteVertexArray(shadowMesh.vao);
    gl.deleteBuffer(shadowMesh.buf);
    gl.deleteProgram(prog);
    gl.deleteProgram(shadowProg);
  }

  return { draw, counts, dispose };
}

export default createObstacles;

// water.js — Drop World WebGL2 water + droplet painter (Worker C).
//
//   import { createWater } from './gl/water.js';
//   const water = createWater(gl, common);        // common = web/gl/common.js namespace
//   water.draw(ctx);                             // ctx = {scene, view, proj, camPos, time, quality}
//   water.draw(ctx, sceneTex);                   // optional: colour texture of the already-drawn
//                                                // scene (terrain/sky) -> true refraction w/ inversion
//   water.dispose();                             // optional teardown
//
// Draws, in order: wet trail, dew contact shadows, droplet caustic shadow +
// splash/ripple rings, river ribbon, puddles, sea, 36 instanced dew drops,
// satellite/splash/absorb particles (one instanced draw), hero droplet
// (back faces, then front faces).  ~10 draw calls, 3 shader programs.
// No per-frame allocations in the hot path: all dynamic data (trail ribbon,
// particle instances, dew visibility) lives in preallocated typed arrays and
// is uploaded with bufferSubData.
//
// World mapping (GL-CONTRACT.md): X = game x, Z = game y (north = -Z), Y = up.
// view/proj are column-major Float32Array(16). camPos is [x, up, z] (an
// {x,y,z} object is also accepted). scene is the 40-float Blood buffer.
// quality is 0..3 (anything else -> 2).
//
// Wave-2 speed-feel items 1-6 (this file): (1) true m/s ambient flow speed
// from scene[92..95] / zone table, (2) cross-channel shear profile,
// (3) whitecaps above 6 m/s, (4) bow wave + V-wake arms, (5) rooster-tail
// spray while riding fast, (6) beyond-cap hero deformation up to 11.5 m/s.
//
// common is consumed defensively because its exact export shapes are owned by
// another worker: riverX/river_x, terrainHeight/heightAt/height, zoneAt,
// compileProgram(gl,vs,fs)|(vs,fs), SUN_DIR/sunDir (direction TO the sun),
// fogColor(zone) -> [r,g,b] in 0..1 or 0..255. Every one has a contract-
// faithful fallback, so this module also runs standalone.

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// Deterministic hash in [0,1) for particle/dew variation (no Math.random state).
const hash1 = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

function pickFn(C, names) {
  if (!C) return null;
  for (const n of names) if (typeof C[n] === 'function') return C[n].bind(C);
  return null;
}

function adaptCommon(C) {
  const riverFn = pickFn(C, ['riverX', 'river_x', 'riverCenterX']);
  const heightFn = pickFn(C, ['terrainHeight', 'heightAt', 'terrainH', 'height', 'groundHeight']);
  const zoneFn = pickFn(C, ['zoneAt', 'zone_at', 'zoneFromY']);
  const fogFn = pickFn(C, ['fogColor', 'fogColour', 'zoneFogColor']);

  const riverX = riverFn
    ? (y) => riverFn(y)
    : (y) => 18 * Math.sin(y * 0.018) + 10 * Math.sin(y * 0.007 + 1.7);

  const terrainHeight = heightFn
    ? (x, y) => { const h = heightFn(x, y); return Number.isFinite(h) ? h : 0; }
    : (x, y) => {
        // Contract-shaped fallback: flat near river, rising sides, beach slope.
        const d = Math.abs(x - riverX(y));
        let h = smooth(8, 40, d) * 2.2 + smooth(35, 90, Math.abs(x)) * 6;
        if (y < -300 && y > -345) h += smooth(10, 45, d) * 1.5; // hills relief
        if (y < -340) h -= (-340 - y) * 0.14;                    // beach -> sea bed
        return h * smooth(6, 14, d) + (y < -340 ? -(-340 - y) * 0.14 * (1 - smooth(6, 14, d)) : 0);
      };

  const zoneAt = zoneFn
    ? (y) => zoneFn(y)
    : (y) => (y > -60 ? 0 : y > -140 ? 1 : y > -220 ? 2 : y > -300 ? 3 : y > -345 ? 4 : 5);

  // Direction TO the sun. Default: north-west and high, so the sea/river
  // glitter path faces the player travelling north and shadows fall SE.
  let sun = (C && (C.SUN_DIR || C.sunDir || C.SUN_DIRECTION)) || [-0.46, 0.74, -0.49];
  if (sun && typeof sun === 'object' && !Array.isArray(sun) && !ArrayBuffer.isView(sun)) {
    sun = [sun.x || 0, sun.y || 0, sun.z || 0];
  }
  let sx = +sun[0] || 0, sy = +sun[1] || 0, sz = +sun[2] || 0;
  if (sy < 0) { sx = -sx; sy = -sy; sz = -sz; } // was direction FROM the sun
  const sl = Math.hypot(sx, sy, sz) || 1;
  const SUN = [sx / sl, Math.max(sy / sl, 0.12), sz / sl];

  const fogColor = (zone) => {
    let c = null;
    if (fogFn) { try { c = fogFn(zone); } catch (_) { c = null; } }
    if (c && typeof c === 'object' && !Array.isArray(c) && !ArrayBuffer.isView(c)) c = [c.r, c.g, c.b];
    if (c && c.length >= 3 && Number.isFinite(+c[0])) {
      let r = +c[0], g = +c[1], b = +c[2];
      if (r > 1.5 || g > 1.5 || b > 1.5) { r /= 255; g /= 255; b /= 255; }
      return [clamp(r, 0, 1), clamp(g, 0, 1), clamp(b, 0, 1)];
    }
    return [0.72, 0.84, 0.92]; // pale horizon blue
  };

  const compileProgram = (gl, vsSrc, fsSrc) => {
    const fn = C && typeof C.compileProgram === 'function' ? C.compileProgram.bind(C) : null;
    if (fn) {
      for (const args of [[gl, vsSrc, fsSrc], [vsSrc, fsSrc]]) {
        try {
          let p = fn(...args);
          if (p && p.program) p = p.program;
          if (p && gl.isProgram(p)) return p;
        } catch (_) { /* try next signature, then own compiler */ }
      }
    }
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s); gl.deleteShader(s);
        throw new Error('water.js shader: ' + log);
      }
      return s;
    };
    const vs = sh(gl.VERTEX_SHADER, vsSrc), fs = sh(gl.FRAGMENT_SHADER, fsSrc);
    const p = gl.createProgram();
    gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p);
    gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(p); gl.deleteProgram(p);
      throw new Error('water.js link: ' + log);
    }
    return p;
  };

  const atmosphereAt = pickFn(C, ['atmosphereAt']);
  return { riverX, terrainHeight, zoneAt, fogColor, SUN, compileProgram, atmosphereAt };
}

// ---- small GL helpers -------------------------------------------------------

function makeProgram(gl, C, vsSrc, fsSrc) {
  const prog = C.compileProgram(gl, vsSrc, fsSrc);
  const u = Object.create(null);
  const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(prog, i);
    if (info) u[info.name] = gl.getUniformLocation(prog, info.name);
  }
  return { prog, u };
}
const u1f = (gl, P, name, v) => { const l = P.u[name]; if (l) gl.uniform1f(l, v); };
const u2f = (gl, P, name, a, b) => { const l = P.u[name]; if (l) gl.uniform2f(l, a, b); };
const u3f = (gl, P, name, a, b, c) => { const l = P.u[name]; if (l) gl.uniform3f(l, a, b, c); };
const u4f = (gl, P, name, a, b, c, d) => { const l = P.u[name]; if (l) gl.uniform4f(l, a, b, c, d); };
const uMat = (gl, P, name, m) => { const l = P.u[name]; if (l) gl.uniformMatrix4fv(l, false, m); };

// attribs: [{loc, size, data(Float32Array)|null, capacity(floats), divisor, dynamic}]
function makeVAO(gl, attribs, indexData) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buffers = [];
  const byLoc = Object.create(null);
  for (const a of attribs) {
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    if (a.data) gl.bufferData(gl.ARRAY_BUFFER, a.data, a.dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    else gl.bufferData(gl.ARRAY_BUFFER, a.capacity * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(a.loc);
    gl.vertexAttribPointer(a.loc, a.size, gl.FLOAT, false, 0, 0);
    if (a.divisor) gl.vertexAttribDivisor(a.loc, a.divisor);
    buffers.push(buf); byLoc[a.loc] = buf;
  }
  let indexCount = 0;
  if (indexData) {
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indexData, gl.STATIC_DRAW);
    buffers.push(ib); indexCount = indexData.length;
  }
  gl.bindVertexArray(null);
  return { vao, buffers, byLoc, indexCount };
}

function gridIndices(cols, rows) {
  const idx = new Uint16Array((cols - 1) * (rows - 1) * 6);
  let o = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c, b = a + 1, d = a + cols, e = d + 1;
      idx[o++] = a; idx[o++] = d; idx[o++] = b;
      idx[o++] = b; idx[o++] = d; idx[o++] = e;
    }
  }
  return idx;
}

function sphereGeometry(segX, segY) {
  const cols = segX + 1, rows = segY + 1;
  const pos = new Float32Array(cols * rows * 3);
  let o = 0;
  for (let j = 0; j < rows; j++) {
    const phi = (j / segY) * Math.PI;           // 0 at top pole
    const y = Math.cos(phi), r = Math.sin(phi);
    for (let i = 0; i < cols; i++) {
      const th = (i / segX) * TAU;
      pos[o++] = r * Math.cos(th); pos[o++] = y; pos[o++] = r * Math.sin(th);
    }
  }
  return { pos, index: gridIndices(cols, rows) }; // normal == position (unit sphere)
}

// Contract placements ---------------------------------------------------------
const DEW_COUNT = 36;
const PUDDLE_Y = [-55, -135, -215, -295, -338];
const PUDDLE_R = 4;
function dewPos(C, k, out) {
  const y = -12 - 9.5 * k;
  const sign = (k % 2 === 0) ? 1 : -1;
  out[0] = C.riverX(y) + sign * (3 + (k % 4));
  out[1] = y;
  return out;
}

// ---- shaders ----------------------------------------------------------------

const GLSL_COMMON = /* glsl */`
  float hash21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float vnoise(vec2 p){
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i), b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
  float fbm(vec2 p){
    float v = 0.0, a = 0.5;
    for(int i = 0; i < 3; i++){ v += a * vnoise(p); p = p * 2.03 + vec2(17.3, 9.1); a *= 0.5; }
    return v;
  }
  // Sky colour for a view/reflection direction: horizon haze -> zenith blue,
  // warm glow around the sun. Matches a clear-day gradient sky.
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  vec3 skyGradient(vec3 d, vec3 sunDir, vec3 fog){
    float h = clamp(d.y, -1.0, 1.0);
    vec3 zen = uZenith;
    vec3 mid = mix(uHorizon, uZenith, 0.45);
    vec3 col = mix(uHorizon, mid, smoothstep(-0.02, 0.22, h));
    col = mix(col, zen, smoothstep(0.18, 0.75, h));
    col = mix(col, fog * 0.92, smoothstep(-0.02, -0.45, h)); // below horizon: hazy ground bounce
    float s = max(dot(d, sunDir), 0.0);
    col += vec3(1.0, 0.82, 0.55) * (pow(s, 90.0) * 0.55 + pow(s, 8.0) * 0.10);
    return col;
  }
  float fogFactor(float dist, float density){
    return 1.0 - exp(-density * density * dist * dist);
  }
`;

// Water surface: one program for river (kind 0), sea (kind 1), puddles (kind 2).
// aData = (u, v, kind, phase): river u=-1..1 across, v=game y;
// sea u=world x, v=world z; puddle u,v = disc coords in -1..1.
const WATER_VS = /* glsl */`#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPos;
  layout(location = 1) in vec4 aData;
  uniform mat4 uVP;
  uniform float uTime;
  uniform float uQuality;
  out vec3 vWorld;
  out vec4 vData;
  void main(){
    vec3 pos = aPos;
    float kind = aData.z;
    if(kind > 0.5 && kind < 1.5){
      // Sea: 3 travelling swells, damped in the surf zone near the shore.
      float offshore = smoothstep(0.0, 46.0, -338.0 - pos.z);
      float amp = (0.10 + 0.16 * offshore) * (uQuality < 0.5 ? 0.6 : 1.0);
      float t = uTime;
      pos.y += amp * ( sin(pos.z * 0.16 + pos.x * 0.045 + t * 1.25)
                     + 0.6 * sin(pos.z * 0.31 - pos.x * 0.11 + t * 1.9)
                     + 0.35 * sin((pos.x + pos.z) * 0.53 + t * 2.7) ) * 0.55;
    } else if(kind < 0.5){
      // River: small standing ripple, pinned at the banks.
      pos.y += sin(aData.y * 2.3 - uTime * 3.4 + aData.x * 4.0) * 0.014 * (1.0 - abs(aData.x));
    } else {
      pos.y += sin(uTime * 1.7 + aData.w * 2.4 + length(aData.xy) * 9.0) * 0.006;
    }
    vWorld = pos;
    vData = aData;
    gl_Position = uVP * vec4(pos, 1.0);
  }
`;

const WATER_FS = /* glsl */`#version 300 es
  precision highp float;
  in vec3 vWorld;
  in vec4 vData;
  uniform vec3 uCam;
  uniform vec3 uSun;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uTime;
  uniform float uQuality;
  uniform vec2 uPlayerXZ;      // droplet game x,y
  uniform float uPlayerRipple; // 0..1 strength (droplet in this water)
  uniform float uCurrent;      // 0..1 current strength (speed / 9.2)
  uniform float uCurrentSpeed; // wave-2 #1: current speed in m/s
  uniform vec2 uCurrentDir;    // wave-2 #4: downstream dir, game xz
  out vec4 fragColor;
  ${GLSL_COMMON}

  // Analytic gradient of a sum of directional waves -> normal perturbation.
  vec2 waveGrad(vec2 p, float t, float scale){
    vec2 g = vec2(0.0);
    // (dir, freq, speed, amp) x5, dirs pre-normalised-ish
    g += vec2( 0.20, 1.00) * cos(dot(p, vec2( 0.20, 1.00)) * 1.9 * scale + t * 1.6) * 0.055;
    g += vec2(-0.55, 0.84) * cos(dot(p, vec2(-0.55, 0.84)) * 3.1 * scale + t * 2.3) * 0.038;
    g += vec2( 0.83, 0.55) * cos(dot(p, vec2( 0.83, 0.55)) * 5.3 * scale + t * 3.1) * 0.024;
    g += vec2(-0.97, 0.24) * cos(dot(p, vec2(-0.97, 0.24)) * 8.9 * scale + t * 4.2) * 0.014;
    g += vec2( 0.44,-0.90) * cos(dot(p, vec2( 0.44,-0.90)) * 14.0 * scale + t * 5.6) * 0.008;
    return g;
  }

  void main(){
    float kind = vData.z;
    float t = uTime;
    vec3 V = normalize(uCam - vWorld);
    float dist = length(uCam - vWorld);

    vec3 deep, shallow;
    float alpha;
    float reflScale = 1.0;
    float edgeFade = 1.0;
    vec2 grad = vec2(0.0);
    float foam = 0.0;
    float sparkle = 0.0;

    if(kind < 0.5){
      // ---- river ------------------------------------------------------
      reflScale = 0.85;
      float u = vData.x;            // -1..1 across (banks at |u| ~ 0.76)
      float y = vData.y;            // game y along the channel
      float au = abs(u);
      // Wave-2 #1+#2: scroll rate follows the real current speed in m/s
      // (plain ~4.2, hills rapids ~7.4, mouth ~9.2), sheared across the
      // channel so the deep core races while the bank edges lag, matching
      // the Blood cross-channel profile. Streak phase speed is then
      // ~1.55*run/0.42 m/s at the core: roughly the true water speed.
      float core = clamp(1.0 - au * au, 0.0, 1.0);
      float shear = 0.30 + 0.70 * core;
      float run = (0.55 + uCurrentSpeed * 0.22) * shear;
      vec2 flow = vec2(u * 3.4, y * 0.42 + t * 1.55 * run);
      grad = waveGrad(vec2(u * 3.5, y + t * 2.6 * run), t, 0.85);
      float streak = fbm(vec2(u * 7.0, y * 0.55 + t * 2.1 * run));
      grad.x += (streak - 0.5) * 0.10;
      if(uQuality > 1.5){
        float e = 0.35;
        float n0 = fbm(flow * 2.2);
        grad += vec2(fbm(flow * 2.2 + vec2(e, 0.0)) - n0,
                     fbm(flow * 2.2 + vec2(0.0, e)) - n0) * 0.55;
      }
      // Zone tint along the channel: plain teal -> desert turquoise ->
      // forest green-blue -> hills steel -> beach aqua.
      vec3 tint = vec3(0.05, 0.42, 0.52);
      tint = mix(tint, vec3(0.04, 0.55, 0.55), (1.0 - smoothstep(-78.0, -52.0, y)) * smoothstep(-152.0, -128.0, y));
      tint = mix(tint, vec3(0.03, 0.40, 0.38), (1.0 - smoothstep(-158.0, -132.0, y)) * smoothstep(-232.0, -208.0, y));
      tint = mix(tint, vec3(0.05, 0.36, 0.52), (1.0 - smoothstep(-238.0, -212.0, y)) * smoothstep(-314.0, -292.0, y));
      tint = mix(tint, vec3(0.06, 0.58, 0.62), 1.0 - smoothstep(-326.0, -296.0, y));
      deep = tint * 0.55;
      shallow = tint * 1.35 + vec3(0.10, 0.14, 0.10);
      float depthT = 1.0 - smoothstep(0.15, 0.78, au);   // 1 mid-channel
      alpha = mix(0.38, 0.84, depthT);
      alpha *= 1.0 - smoothstep(0.79, 1.0, au);           // feather into bank
      edgeFade = 1.0 - smoothstep(0.86, 1.0, au);
      // Foam lace at both banks + sparse mid-stream streaks.
      float lace = fbm(vec2(u * 9.0, y * 1.15 + t * 2.4));
      float bank = smoothstep(0.62, 0.86, au);
      foam = bank * smoothstep(0.54, 0.88, lace + bank * 0.30);
      foam += smoothstep(0.84, 0.97, fbm(vec2(u * 5.0 + 7.0, y * 0.8 + t * 1.9 * run))) * (0.18 + 0.30 * uCurrent) * depthT;
      // Long foam streak lines mid-channel: the current's handwriting,
      // stretched downstream and scrolling toward the sea.
      float line = fbm(vec2(u * 11.0 + 3.0, y * 0.22 + t * (0.5 + uCurrentSpeed * 0.30) * shear));
      foam += smoothstep(0.72, 0.95, line) * (0.10 + 0.28 * uCurrent) * depthT;
      foam *= 1.0 - smoothstep(0.86, 0.99, au);
      // Glitter cells racing downstream.
      sparkle = pow(hash21(floor(vec2(u * 26.0, y * 3.2 + t * 7.0 * run))), 18.0);
      // Wave-2 #3: broken whitecaps only once the water truly rushes
      // (>6 m/s: hills rapids and the sea mouth, never the calm plain).
      float capAmt = smoothstep(6.0, 9.2, uCurrentSpeed);
      if(capAmt > 0.01 && uQuality > 0.5){
        float caps = fbm(vec2(u * 8.0 + 13.0,
                              y * 0.9 + t * (2.6 + uCurrentSpeed * 0.35) * shear));
        foam += capAmt * smoothstep(0.60, 0.92, caps) * 0.55 * depthT
              * (1.0 - smoothstep(0.80, 0.97, au));
      }
      // Wave-2 #4: bow wave + V-wake arms trailing the droplet while it
      // rides fast water; arms lengthen and narrow as speed rises.
      if(uPlayerRipple > 0.01 && uCurrentSpeed > 3.0){
        vec2 rel = vWorld.xz - uPlayerXZ;
        float along = dot(rel, uCurrentDir);       // + downstream (ahead)
        float lat = abs(dot(rel, vec2(-uCurrentDir.y, uCurrentDir.x)));
        float behind = -along;
        float wakeAmt = clamp((uCurrentSpeed - 3.0) / 6.0, 0.0, 1.0);
        float armLat = 0.34 + behind * mix(0.42, 0.22, wakeAmt);
        float arm = (1.0 - smoothstep(0.0, 0.16 + behind * 0.05,
                                      abs(lat - armLat)))
                  * smoothstep(0.0, 0.45, behind)
                  * (1.0 - smoothstep(2.5 + uCurrentSpeed * 0.55,
                                      4.0 + uCurrentSpeed * 0.85, behind));
        float bow = exp(-pow((along - 0.55) * 3.0, 2.0)) * exp(-lat * lat * 2.0);
        foam += (arm * 0.70 + bow * 0.45) * wakeAmt * uPlayerRipple;
        grad += uCurrentDir * arm * 0.05 * wakeAmt;
      }
      // Ripple rings around the droplet when it is in the river.
      if(uPlayerRipple > 0.01){
        float pd = length(vWorld.xz - uPlayerXZ);
        float ring = sin(pd * 9.0 - t * 5.0) * exp(-pd * 0.55) * uPlayerRipple;
        grad += normalize(vWorld.xz - uPlayerXZ + 0.001) * ring * 0.10;
        foam += max(ring, 0.0) * 0.25;
      }
    } else if(kind < 1.5){
      // ---- sea --------------------------------------------------------
      vec2 p = vWorld.xz;
      float shoreZ = -352.0 + 2.4 * sin(p.x * 0.045) + 1.4 * sin(p.x * 0.013 + 2.0);
      float d = shoreZ - p.y;                 // >0 offshore, <0 up the beach
      grad = waveGrad(p, t, 0.62);
      if(uQuality > 1.5){
        vec2 fp = p * 0.35 + vec2(t * 0.22, t * 0.55); // detail drifting shoreward
        float e = 0.30;
        float n0 = fbm(fp);
        grad += vec2(fbm(fp + vec2(e, 0.0)) - n0, fbm(fp + vec2(0.0, e)) - n0) * 0.85;
      }
      float depthT = smoothstep(0.0, 34.0, d);
      deep = vec3(0.015, 0.20, 0.42);
      shallow = vec3(0.10, 0.62, 0.66);
      alpha = mix(0.52, 0.97, depthT);
      alpha *= smoothstep(-8.0, -1.5, d);     // wash fades out up the sand
      edgeFade = smoothstep(-8.0, -1.5, d);
      // Surf: foam bands travelling toward the beach, breaking near shore.
      float band = sin(d * 0.52 - t * 1.7 + fbm(p * 0.16) * 3.2);
      float surfZone = (1.0 - smoothstep(6.0, 26.0, d)) * smoothstep(-7.0, 0.0, d);
      foam = surfZone * smoothstep(0.45, 0.95, band) * 0.60;
      foam += (1.0 - smoothstep(0.0, 3.2, abs(d - 0.6))) *
              smoothstep(0.35, 0.8, fbm(vec2(p.x * 0.55, d * 1.4 - t * 1.2))) * 0.9;
      foam += smoothstep(0.80, 0.97, fbm(p * 0.30 + vec2(0.0, t * 0.7))) * 0.22 * depthT;
      sparkle = pow(hash21(floor(p * 2.6 + vec2(0.0, t * 2.2))), 22.0);
      if(uPlayerRipple > 0.01){
        float pd = length(p - uPlayerXZ);
        float ring = sin(pd * 7.0 - t * 4.4) * exp(-pd * 0.4) * uPlayerRipple;
        grad += normalize(p - uPlayerXZ + 0.001) * ring * 0.09;
        foam += max(ring, 0.0) * 0.3;
      }
    } else {
      // ---- puddle -----------------------------------------------------
      reflScale = 0.55;
      vec2 lp = vData.xy;                     // disc coords -1..1
      float r = length(lp);
      float phase = vData.w;
      grad = waveGrad(vWorld.xz * 1.4 + phase * 13.0, t, 0.9) * 0.55;
      // Expanding ripple rings from the centre + one off-centre drip source.
      vec2 drip = vec2(sin(phase * 7.0) * 0.4, cos(phase * 5.0) * 0.4);
      float rd = length(lp - drip);
      float ring1 = sin(r * 26.0 - t * 2.6 + phase * 9.0) * (1.0 - r);
      float ring2 = sin(rd * 34.0 - t * 3.4 + phase * 4.0) * exp(-rd * 2.2);
      grad += (r > 0.001 ? lp / r : vec2(0.0)) * ring1 * 0.045;
      grad += (rd > 0.001 ? (lp - drip) / rd : vec2(0.0)) * ring2 * 0.05;
      deep = vec3(0.03, 0.24, 0.40);
      shallow = vec3(0.14, 0.46, 0.56);
      alpha = 0.58 * (1.0 - smoothstep(0.60, 1.0, r));
      edgeFade = 1.0 - smoothstep(0.85, 1.0, r);
      foam = pow(0.5 + 0.5 * sin(r * 40.0 - t * 3.0 + phase * 7.0), 10.0) * (1.0 - r) * 0.13;
      foam += smoothstep(0.90, 1.0, r) * 0.12; // pale wet rim
      sparkle = pow(hash21(floor(vWorld.xz * 6.0 + phase)), 20.0) * 0.7;
      if(uPlayerRipple > 0.01){
        float pd = length(vWorld.xz - uPlayerXZ);
        float ring = sin(pd * 11.0 - t * 6.0) * exp(-pd * 0.8) * uPlayerRipple;
        grad += normalize(vWorld.xz - uPlayerXZ + 0.001) * ring * 0.12;
        foam += max(ring, 0.0) * 0.35;
      }
    }

    vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));
    float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
    vec3 base = mix(shallow, deep, clamp(alpha, 0.0, 1.0));
    // Sunlit water body: slight translucency glow looking toward the sun.
    float towardSun = pow(max(dot(normalize(vec3(V.x, 0.0, V.z)), normalize(vec3(-uSun.x, 0.0, -uSun.z))), 0.0), 3.0);
    base += shallow * towardSun * 0.22;
    vec3 refl = skyGradient(reflect(-V, N), uSun, uFogColor);
    vec3 col = mix(base, refl, clamp((fres * 1.35 + 0.04) * reflScale, 0.0, 0.88));
    // Sun glitter path: sharp Blinn lobe broken up by sparkle cells.
    vec3 H = normalize(V + uSun);
    float ndh = max(dot(N, H), 0.0);
    col += vec3(1.0, 0.88, 0.66) * (pow(ndh, 340.0) * (1.6 + sparkle * 5.0) + pow(ndh, 42.0) * 0.16);
    col = mix(col, vec3(0.96, 0.99, 1.0), clamp(foam, 0.0, 1.0) * 0.88);
    alpha = clamp(alpha + foam * 0.55 + fres * 0.25, 0.0, 1.0) * edgeFade;

    float f = fogFactor(dist, uFogDensity);
    col = mix(col, uFogColor, f);
    alpha = mix(alpha, 1.0, f * (kind > 0.5 && kind < 1.5 ? 1.0 : 0.35)); // sea -> horizon
    if(alpha < 0.004) discard;
    fragColor = vec4(col, alpha);
  }
`;

// Ground decals: wet trail (kind 0, world-space ribbon), droplet caustic
// shadow (1), splash/ripple ring (2), instanced dew shadows (3).
// aData = (u, v, alpha, seed); aInst = (x, y, z, scale) for kind 3.
const BLOB_VS = /* glsl */`#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPos;
  layout(location = 1) in vec4 aData;
  layout(location = 2) in vec4 aInst;
  uniform mat4 uVP;
  uniform float uKind;
  uniform vec3 uCenter;
  uniform vec2 uScale;
  uniform float uRot;
  uniform float uAlpha;
  out vec2 vUv;
  out float vAlpha;
  out vec3 vWorld;
  void main(){
    vec3 world;
    if(uKind < 0.5){
      world = aPos;                 // trail ribbon already in world space
      vUv = aData.xy;
      vAlpha = aData.z;
    } else {
      vec3 center = uKind > 2.5 ? aInst.xyz : uCenter;
      vec2 scale = uKind > 2.5 ? vec2(aInst.w) : uScale;
      float rot = uKind > 2.5 ? 0.0 : uRot;
      vec2 lp = aPos.xz * scale;
      float c = cos(rot), s = sin(rot);
      world = center + vec3(lp.x * c - lp.y * s, 0.0, lp.x * s + lp.y * c);
      vUv = aPos.xz;
      vAlpha = uAlpha;
    }
    vWorld = world;
    gl_Position = uVP * vec4(world, 1.0);
  }
`;

const BLOB_FS = /* glsl */`#version 300 es
  precision highp float;
  in vec2 vUv;
  in float vAlpha;
  in vec3 vWorld;
  uniform float uKind;
  uniform float uTime;
  uniform float uCaustic;   // 0..1 caustic strength (moisture x contact)
  uniform vec3 uCam;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  out vec4 fragColor;
  ${GLSL_COMMON}
  void main(){
    vec3 col;
    float alpha;
    if(uKind < 0.5){
      // Wet trail: dark damp streak, glossy centre line catching the sky.
      float across = 1.0 - vUv.x * vUv.x;
      float grain = fbm(vWorld.xz * 3.1);
      col = mix(vec3(0.10, 0.13, 0.12), vec3(0.16, 0.30, 0.36), pow(across, 3.0) * 0.7);
      alpha = vAlpha * across * (0.30 + 0.22 * grain);
    } else if(uKind < 1.5){
      // Droplet shadow: soft dark body lobe + tip lobe, with a living
      // caustic web of focused sunlight on the sun-opposite side (+u).
      float r = length(vUv);
      float body = 1.0 - smoothstep(0.35, 1.0, r);
      float tip = 1.0 - smoothstep(0.0, 0.55, length(vUv - vec2(0.72, 0.0)));
      float shadow = clamp(body * 0.85 + tip * 0.45, 0.0, 1.0);
      vec2 cp = vUv * 4.2 + vec2(uTime * 0.55, uTime * 0.34);
      float web = pow(abs(sin(cp.x + sin(cp.y * 1.7 + uTime * 0.8) * 1.6) *
                          sin(cp.y + sin(cp.x * 1.3 - uTime * 0.6) * 1.6)), 3.0);
      float causticZone = smoothstep(-0.25, 0.75, vUv.x) * (1.0 - smoothstep(0.55, 1.0, r));
      float caustic = web * causticZone * uCaustic;
      col = mix(vec3(0.04, 0.09, 0.14), vec3(1.0, 0.96, 0.82), clamp(caustic * 1.25, 0.0, 1.0));
      alpha = vAlpha * clamp(shadow * 0.80 + caustic * 0.55, 0.0, 1.0);
    } else if(uKind < 2.5){
      // Expanding foam ring (splash landing / wading ripple).
      float r = length(vUv);
      float band = (1.0 - smoothstep(0.0, 0.16, abs(r - 0.84))) *
                   (0.55 + 0.45 * fbm(vec2(atan(vUv.y, vUv.x + 0.0001) * 2.2, uTime * 0.7)));
      col = vec3(0.90, 0.98, 1.0);
      alpha = vAlpha * band;
    } else {
      // Dew contact shadow + tiny caustic glint.
      float r = length(vUv);
      float body = 1.0 - smoothstep(0.15, 1.0, r);
      float glint = pow(max(0.0, 1.0 - length(vUv - vec2(0.38, 0.18)) * 2.4), 3.0) * uCaustic;
      col = mix(vec3(0.06, 0.12, 0.16), vec3(1.0, 0.97, 0.85), glint);
      alpha = vAlpha * clamp(body * 0.5 + glint * 0.8, 0.0, 1.0);
    }
    float f = fogFactor(length(uCam - vWorld), uFogDensity);
    col = mix(col, uFogColor, f * 0.7);
    alpha *= 1.0 - f * 0.6;
    if(alpha < 0.004) discard;
    fragColor = vec4(col, alpha);
  }
`;

// Glossy water bodies: dew (mode 0, instanced), hero droplet (mode 1),
// particles (mode 2, instanced: satellites + splash + absorb beads).
// aInst = (x, y, z, radius); aInst2 = (phase, alpha/visible, stretchY, seed).
const SPHERE_VS = /* glsl */`#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPos;    // unit sphere, normal == position
  layout(location = 1) in vec4 aInst;
  layout(location = 2) in vec4 aInst2;
  uniform mat4 uVP;
  uniform float uMode;
  uniform float uTime;
  // Hero-only deformation uniforms.
  uniform vec3 uCenter;
  uniform float uRadius;
  uniform vec4 uDeform;    // wobbleAmp, lean, stretchY, stretchXZ
  uniform vec3 uLeanDir;   // world xz direction lean shears toward
  uniform vec3 uVelDir;    // world xz velocity dir, w unused -> xyz, speed in uFlow
  uniform float uFlow;     // 0..1 speed factor
  uniform float uWalk;     // walk phase for surface ripple travel
  out vec3 vWorld;
  out vec3 vNormal;
  out vec3 vLocal;
  out float vAlpha;
  out float vSeed;
  out float vPhase;

  // Sphere -> teardrop: tapered, lifted tip; flattened contact patch below.
  vec3 teardrop(vec3 p, float tipAmt, out float taper){
    float ty = smoothstep(0.02, 1.0, p.y);
    taper = 1.0 - tipAmt * pow(ty, 1.55);
    p.xz *= taper;
    p.y *= p.y > 0.0 ? (1.0 + tipAmt * 0.52) : 0.94;
    if(p.y < -0.74) p.y = -0.74 + (p.y + 0.74) * 0.38;
    return p;
  }

  void main(){
    vec3 p = aPos;
    vec3 n = aPos;
    vec3 world;
    vLocal = aPos;
    if(uMode < 0.5){
      // ---- dew drop ---------------------------------------------------
      float phase = aInst2.x;
      float visible = aInst2.y;
      float taper;
      p = teardrop(p, 0.52, taper);
      p.y *= aInst2.z;                       // squash
      p.xz *= 1.0 + 0.05 * sin(uTime * 2.6 + phase * 2.39); // breathing
      float bob = 0.012 + 0.042 * (0.5 + 0.5 * sin(uTime * 2.2 + phase * 2.39));
      float r = aInst.w * visible;
      world = aInst.xyz + vec3(p.x * r, p.y * r + bob * visible, p.z * r);
      n = normalize(vec3(n.x / max(taper, 0.25), n.y, n.z / max(taper, 0.25)));
      vAlpha = visible;
      vSeed = aInst2.w;
      vPhase = phase;
    } else if(uMode < 1.5){
      // ---- hero droplet ----------------------------------------------
      float taper;
      p = teardrop(p, 0.54, taper);
      n = normalize(vec3(n.x / max(taper, 0.22), n.y * 0.82, n.z / max(taper, 0.22)));
      // Flow elongation along velocity, volume-preserving squeeze across.
      if(uFlow > 0.001){
        vec2 vd = normalize(uVelDir.xz + vec2(0.0001));
        float along = dot(p.xz, vd);
        vec2 perp = p.xz - vd * along;
        p.xz = vd * along * (1.0 + uFlow * 0.20) + perp * (1.0 - uFlow * 0.09);
      }
      // Jelly surface ripple travelling up the body.
      float ripple = sin(aPos.y * 7.0 - uTime * (8.0 + uFlow * 6.0) + uWalk * 1.3
                         + atan(aPos.z, aPos.x + 0.0001) * 2.0);
      p += n * ripple * uDeform.x;
      // Squash & stretch (volume preserved by caller: stretchXZ ~ 1/sqrt(stretchY)).
      p.y *= uDeform.z;
      p.xz *= uDeform.w;
      // Lean shear: base planted, tip lags/swings sideways.
      float shear = pow(clamp(p.y * 0.62 + 0.38, 0.0, 1.0), 1.6);
      p.xz += uLeanDir.xz * (uDeform.y * shear * 0.55);
      p.xz += uVelDir.xz * (uFlow * shear * 0.10); // tip streams backward at speed
      world = uCenter + p * uRadius;
      vAlpha = 1.0;
      vSeed = 0.0;
      vPhase = 0.0;
    } else {
      // ---- particle bead ---------------------------------------------
      float taper;
      p = teardrop(p, 0.42, taper);
      p.y *= aInst2.z;
      world = aInst.xyz + p * aInst.w;
      n = normalize(vec3(n.x / max(taper, 0.3), n.y, n.z / max(taper, 0.3)));
      vAlpha = aInst2.y;
      vSeed = aInst2.w;
      vPhase = aInst2.x;
    }
    vWorld = world;
    vNormal = n;
    gl_Position = uVP * vec4(world, 1.0);
  }
`;

const SPHERE_FS = /* glsl */`#version 300 es
  precision highp float;
  in vec3 vWorld;
  in vec3 vNormal;
  in vec3 vLocal;
  in float vAlpha;
  in float vSeed;
  in float vPhase;
  uniform vec3 uCam;
  uniform vec3 uSun;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uTime;
  uniform float uMode;
  uniform float uPass;        // hero: 0 front faces, 1 back faces
  uniform float uMoist;       // 0..1
  uniform float uHurt;        // 0..1
  uniform float uDetail;      // normal detail strength (hero)
  uniform sampler2D uSceneTex;
  uniform float uHasSceneTex;
  uniform vec2 uResolution;
  uniform vec2 uHeroScreen;   // hero centre in UV space, for refraction inversion
  out vec4 fragColor;
  ${GLSL_COMMON}
  void main(){
    if(vAlpha < 0.004) discard;
    vec3 N = normalize(vNormal);
    if(!gl_FrontFacing) N = -N;
    vec3 V = normalize(uCam - vWorld);
    float ndv = max(dot(N, V), 0.0);
    // Living surface: fine normal shimmer so highlights crawl like liquid.
    if(uDetail > 0.001){
      vec3 shimmer = vec3(sin(vWorld.y * 24.0 + uTime * 6.0 + vWorld.x * 9.0),
                          sin(vWorld.x * 20.0 - uTime * 5.0 + vWorld.z * 11.0),
                          sin(vWorld.z * 22.0 + uTime * 4.4 + vWorld.y * 8.0));
      N = normalize(N + shimmer * uDetail);
      ndv = max(dot(N, V), 0.0);
    }
    float fres = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
    float thick = pow(ndv, 0.65);            // 1 through the middle, 0 at rim

    // Refracted body colour.
    vec3 body;
    if(uHasSceneTex > 0.5 && uMode > 0.5 && uMode < 1.5 && uPass < 0.5){
      // Real refraction: sample the rendered scene, inverted through the
      // droplet like a lens, wobbled by the surface normal.
      vec2 uv = gl_FragCoord.xy / uResolution;
      vec2 inv = uHeroScreen + (uHeroScreen - uv) * 0.62;
      vec2 sampleUv = mix(uv, inv, thick * 0.85) + N.xy * 0.028 * thick;
      body = texture(uSceneTex, clamp(sampleUv, 0.001, 0.999)).rgb;
      // Beer-Lambert tint: red is absorbed fastest through the thick middle.
      vec3 absorb = exp(-vec3(1.95, 0.68, 0.30) * thick * (0.40 + 0.90 * uMoist));
      body *= absorb * 1.05;
      body = mix(body, vec3(0.03, 0.32, 0.66), thick * 0.50 * uMoist);
    } else {
      vec3 refr = refract(-V, N, 0.752);     // air -> water
      vec3 env = skyGradient(refr, uSun, uFogColor);
      vec3 deep = mix(vec3(0.16, 0.28, 0.38), vec3(0.0, 0.16, 0.46), uMoist);
      vec3 lite = mix(vec3(0.36, 0.50, 0.60), vec3(0.10, 0.45, 0.82), uMoist);
      vec3 absorb = exp(-vec3(1.5, 0.55, 0.25) * thick * uMoist);
      body = mix(lite, deep, 0.35 + thick * 0.65) * (0.55 + 0.45 * absorb);
      body = mix(body, env, 0.14 + 0.18 * (1.0 - thick));
      // Internal glow: light scattering through the lower body.
      body += vec3(0.06, 0.26, 0.38) * pow(clamp(-vLocal.y * 0.5 + 0.5, 0.0, 1.0), 2.0) * 0.30 * uMoist;
    }
    if(uHurt > 0.01) body = mix(body, vec3(0.85, 0.45, 0.42), uHurt * 0.35);

    // Sky reflection, dominant at the rim.
    vec3 refl = skyGradient(reflect(-V, N), uSun, uFogColor);
    vec3 col = mix(body, refl, clamp(fres * 0.55, 0.0, 0.55));
    if(uPass > 0.5) col = mix(col, vec3(0.02, 0.20, 0.42), 0.45); // inner volume reads deep

    // Sun highlight: tight core + soft sheen; dew adds a timed twinkle.
    vec3 H = normalize(V + uSun);
    float ndh = max(dot(N, H), 0.0);
    float gloss = 0.30 + 0.70 * uMoist;
    col += vec3(1.0, 0.92, 0.78) * (pow(ndh, 420.0) * 2.4 + pow(ndh, 48.0) * 0.22) * gloss;
    if(uMode < 0.5){
      float twinkle = pow(0.5 + 0.5 * sin(uTime * (2.2 + vSeed * 1.7) + vPhase * 17.0), 24.0);
      col += vec3(1.0, 0.98, 0.90) * twinkle * pow(ndh, 24.0) * 1.8;
    }
    // Bright meniscus rim so the silhouette reads against any ground.
    col += vec3(0.55, 0.82, 1.0) * pow(1.0 - ndv, 3.0) * 0.22;

    float alpha;
    if(uMode > 0.5 && uMode < 1.5){
      alpha = uPass > 0.5 ? 0.20 + 0.24 * fres
                          : mix(0.88, 0.98, fres) * (0.92 + 0.08 * uMoist);
      if(uHasSceneTex > 0.5 && uPass < 0.5) alpha = max(alpha, 0.90);
    } else if(uMode < 0.5){
      alpha = (0.64 + 0.32 * fres) * vAlpha;
    } else {
      alpha = (0.55 + 0.38 * fres) * vAlpha;
    }
    float dist = length(uCam - vWorld);
    float f = fogFactor(dist, uFogDensity);
    col = mix(col, uFogColor, f);
    fragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  }
`;

// ---- factory ----------------------------------------------------------------

const TRAIL_CAP = 56;        // ribbon points
const ZONE_CURRENT = [4.2, 4.8, 5.6, 7.4, 6.2, 6.0]; // wave-2 #1, m/s by zone
const PARTICLE_CAP = 110;    // instanced beads (satellites + splash + absorb)

export function createWater(gl, common) {
  const C = adaptCommon(common);
  const SUN = C.SUN;

  const waterProg = makeProgram(gl, C, WATER_VS, WATER_FS);
  const blobProg = makeProgram(gl, C, BLOB_VS, BLOB_FS);
  const sphereProg = makeProgram(gl, C, SPHERE_VS, SPHERE_FS);

  // Sea level: terrain height at the contract shoreline (y=-352), averaged
  // across x so the waterline meets the beach where the contract says it does,
  // whatever profile terrainHeight actually implements.
  let seaLevel = 0;
  {
    let sum = 0, n = 0;
    for (let x = -40; x <= 40; x += 8) { sum += C.terrainHeight(x, -352); n++; }
    seaLevel = sum / n + 0.03;
  }

  // -- river ribbon: static geometry for the whole channel, drawn in a
  //    camera-centred index range. Width tucks past the 3.5 half-width banks
  //    and drops at the edges so it intersects the bank instead of floating.
  const RIVER_COLS = 9, RIVER_Y0 = 34, RIVER_Y1 = -358, RIVER_STEP = 2;
  const riverRows = Math.floor((RIVER_Y0 - RIVER_Y1) / RIVER_STEP) + 1;
  const riverRowY = new Float32Array(riverRows);
  const riverVAO = (() => {
    const pos = new Float32Array(riverRows * RIVER_COLS * 3);
    const data = new Float32Array(riverRows * RIVER_COLS * 4);
    let po = 0, dof = 0;
    for (let r = 0; r < riverRows; r++) {
      const y = RIVER_Y0 - r * RIVER_STEP;
      riverRowY[r] = y;
      const cx = C.riverX(y);
      const dxdy = (C.riverX(y + 1.5) - C.riverX(y - 1.5)) / 3;
      const inv = 1 / Math.hypot(1, dxdy);
      const px = inv, pz = -dxdy * inv;              // bank-to-bank direction
      const half = 4.65 + 0.28 * Math.sin(y * 0.16 + 1.3);
      let waterY = C.terrainHeight(cx, y) + 0.075;
      waterY = lerp(waterY, seaLevel + 0.02, smooth(334, 352, -y));
      for (let c = 0; c < RIVER_COLS; c++) {
        const u = (c / (RIVER_COLS - 1)) * 2 - 1;
        const off = u * half;
        pos[po++] = cx + px * off;
        pos[po++] = waterY - smooth(0.70, 1.0, Math.abs(u)) * 0.42;
        pos[po++] = y + pz * off;
        data[dof++] = u; data[dof++] = y; data[dof++] = 0; data[dof++] = 0;
      }
    }
    return makeVAO(gl, [
      { loc: 0, size: 3, data: pos },
      { loc: 1, size: 4, data },
    ], gridIndices(RIVER_COLS, riverRows));
  })();

  // -- sea plane: rows bunch near the shore, stretch to the horizon.
  const seaVAO = (() => {
    const cols = 49, rows = 42;
    const pos = new Float32Array(cols * rows * 3);
    const data = new Float32Array(cols * rows * 4);
    let po = 0, dof = 0;
    for (let r = 0; r < rows; r++) {
      const t = r / (rows - 1);
      const z = -334 - 420 * Math.pow(t, 1.65);
      for (let c = 0; c < cols; c++) {
        const x = -260 + (c / (cols - 1)) * 520;
        pos[po++] = x; pos[po++] = seaLevel; pos[po++] = z;
        data[dof++] = x; data[dof++] = z; data[dof++] = 1; data[dof++] = 0;
      }
    }
    return makeVAO(gl, [
      { loc: 0, size: 3, data: pos },
      { loc: 1, size: 4, data },
    ], gridIndices(cols, rows));
  })();

  // -- puddles: 5 terrain-conforming discs merged into one draw.
  const puddleVAO = (() => {
    const seg = 40, rings = [0, 0.34, 0.62, 0.86, 1.0];
    const vertsPer = seg * rings.length;
    const pos = new Float32Array(PUDDLE_Y.length * vertsPer * 3);
    const data = new Float32Array(PUDDLE_Y.length * vertsPer * 4);
    const idx = [];
    let po = 0, dof = 0, base = 0;
    for (let k = 0; k < PUDDLE_Y.length; k++) {
      const cy = PUDDLE_Y[k], cx = C.riverX(cy);
      const surfY = C.terrainHeight(cx, cy) + 0.07; // flat water surface
      for (let ri = 0; ri < rings.length; ri++) {
        for (let s = 0; s < seg; s++) {
          const a = (s / seg) * TAU;
          const lx = Math.cos(a) * rings[ri], lz = Math.sin(a) * rings[ri];
          const wx = cx + lx * PUDDLE_R, wz = cy + lz * PUDDLE_R;
          pos[po++] = wx;
          pos[po++] = surfY - smooth(0.86, 1.0, rings[ri]) * 0.16; // tuck edge under bank
          pos[po++] = wz;
          data[dof++] = lx; data[dof++] = lz; data[dof++] = 2; data[dof++] = k;
        }
      }
      for (let ri = 0; ri < rings.length - 1; ri++) {
        for (let s = 0; s < seg; s++) {
          const a = base + ri * seg + s, b = base + ri * seg + (s + 1) % seg;
          const d = a + seg, e = b + seg;
          idx.push(a, d, b, b, d, e);
        }
      }
      base += vertsPer;
    }
    return makeVAO(gl, [
      { loc: 0, size: 3, data: pos },
      { loc: 1, size: 4, data },
    ], new Uint16Array(idx));
  })();

  // -- unit quad for shadow / rings / dew shadows.
  const quadVAO = (() => {
    const pos = new Float32Array([-1, 0, -1, 1, 0, -1, -1, 0, 1, 1, 0, 1]);
    const data = new Float32Array([-1, -1, 1, 0, 1, -1, 1, 0, -1, 1, 1, 0, 1, 1, 1, 0]);
    return makeVAO(gl, [
      { loc: 0, size: 3, data: pos },
      { loc: 1, size: 4, data },
    ], new Uint16Array([0, 2, 1, 1, 2, 3]));
  })();

  // -- dew: instanced low-poly spheres + instanced contact shadows.
  const dewBase = new Float32Array(DEW_COUNT * 4);   // x, groundY, z, radius
  const dewState = new Float32Array(DEW_COUNT * 4);  // phase, visible, squash, seed
  const dewShadowInst = new Float32Array(DEW_COUNT * 4);
  {
    const tmp = [0, 0];
    for (let k = 0; k < DEW_COUNT; k++) {
      dewPos(C, k, tmp);
      const g = C.terrainHeight(tmp[0], tmp[1]);
      const r = 0.165 + hash1(k * 3.7) * 0.035;
      dewBase.set([tmp[0], g + r * 0.72, tmp[1], r], k * 4);
      dewState.set([k, 1, 0.92 + hash1(k * 9.1) * 0.14, hash1(k * 5.3)], k * 4);
      dewShadowInst.set([tmp[0] + 0.07, g + 0.03, tmp[1] + 0.07, 0.30], k * 4);
    }
  }
  const loSphere = sphereGeometry(18, 13);
  const hiSphere = sphereGeometry(44, 32);
  const dewVAO = makeVAO(gl, [
    { loc: 0, size: 3, data: loSphere.pos },
    { loc: 1, size: 4, data: dewBase, divisor: 1 },
    { loc: 2, size: 4, data: dewState, divisor: 1, dynamic: true },
  ], loSphere.index);
  const dewShadowVAO = (() => {
    const pos = new Float32Array([-1, 0, -1, 1, 0, -1, -1, 0, 1, 1, 0, 1]);
    const data = new Float32Array([-1, -1, 1, 0, 1, -1, 1, 0, -1, 1, 1, 0, 1, 1, 1, 0]);
    return makeVAO(gl, [
      { loc: 0, size: 3, data: pos },
      { loc: 1, size: 4, data },
      { loc: 2, size: 4, data: dewShadowInst, divisor: 1, dynamic: true },
    ], new Uint16Array([0, 2, 1, 1, 2, 3]));
  })();
  const heroVAO = makeVAO(gl, [
    { loc: 0, size: 3, data: hiSphere.pos },
  ], hiSphere.index);

  // -- particles: dynamic instanced beads.
  const particleInst = new Float32Array(PARTICLE_CAP * 4);
  const particleMisc = new Float32Array(PARTICLE_CAP * 4);
  const particleVAO = makeVAO(gl, [
    { loc: 0, size: 3, data: loSphere.pos },
    { loc: 1, size: 4, capacity: PARTICLE_CAP * 4, divisor: 1, dynamic: true },
    { loc: 2, size: 4, capacity: PARTICLE_CAP * 4, divisor: 1, dynamic: true },
  ], loSphere.index);

  // -- wet trail: dynamic ribbon, triangle strip, interleaved via two buffers.
  const trailPos = new Float32Array(TRAIL_CAP * 2 * 3);
  const trailData = new Float32Array(TRAIL_CAP * 2 * 4);
  const trailVAO = makeVAO(gl, [
    { loc: 0, size: 3, capacity: TRAIL_CAP * 2 * 3, dynamic: true },
    { loc: 1, size: 4, capacity: TRAIL_CAP * 2 * 4, dynamic: true },
  ], null);
  // Ring buffer of trail points: x, groundY, z, birthTime.
  const trailPts = new Float32Array(TRAIL_CAP * 4);
  let trailHead = 0, trailCount = 0; // head = next write slot

  // Scratch / state (preallocated; draw() allocates nothing sizeable).
  const vp = new Float32Array(16);
  let lastMaskLo = -1, lastMaskHi = -1;
  let prevTime = -1, prevJump = 0, jumpVel = 0;
  let lastPlayerX = 1e9, lastPlayerY = 1e9;

  function multiplyVP(proj, view) {
    // vp = proj * view, column-major.
    for (let c = 0; c < 4; c++) {
      const v0 = view[c * 4], v1 = view[c * 4 + 1], v2 = view[c * 4 + 2], v3 = view[c * 4 + 3];
      vp[c * 4]     = proj[0] * v0 + proj[4] * v1 + proj[8] * v2 + proj[12] * v3;
      vp[c * 4 + 1] = proj[1] * v0 + proj[5] * v1 + proj[9] * v2 + proj[13] * v3;
      vp[c * 4 + 2] = proj[2] * v0 + proj[6] * v1 + proj[10] * v2 + proj[14] * v3;
      vp[c * 4 + 3] = proj[3] * v0 + proj[7] * v1 + proj[11] * v2 + proj[15] * v3;
    }
  }

  function updateDewVisibility(maskLo, maskHi) {
    if (maskLo === lastMaskLo && maskHi === lastMaskHi) return;
    lastMaskLo = maskLo; lastMaskHi = maskHi;
    for (let k = 0; k < DEW_COUNT; k++) {
      // Masks arrive as floats holding 18 bits each; exact in f32/f64.
      const mask = k < 18 ? maskLo : maskHi;
      const bit = Math.pow(2, k < 18 ? k : k - 18);
      const collected = Math.floor(mask / bit) % 2 === 1;
      dewState[k * 4 + 1] = collected ? 0 : 1;
      dewShadowInst[k * 4 + 3] = collected ? 0 : 0.30;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, dewVAO.byLoc[2]);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, dewState);
    gl.bindBuffer(gl.ARRAY_BUFFER, dewShadowVAO.byLoc[2]);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, dewShadowInst);
  }

  function draw(ctx, sceneTex) {
    if (!sceneTex && ctx) sceneTex = ctx.sceneTex;
    const scene = (ctx && ctx.scene) || EMPTY_SCENE;
    const px = scene[0] || 0, py = scene[1] || 0;
    const vx = scene[2] || 0, vy = scene[3] || 0;
    const hx = scene[4] || 0, hy = scene[5] || -1;
    const jump = Math.max(scene[11] || 0, 0);
    const wob = scene[12] || 0, lean = scene[13] || 0;
    const moist = clamp((scene[14] === undefined ? 100 : scene[14]) / 100, 0, 1);
    const zone = scene[18] === undefined ? C.zoneAt(py) : scene[18];
    const state = scene[19] || 0;
    const time = (ctx && Number.isFinite(ctx.time)) ? ctx.time : (scene[21] || 0);
    const splashT = scene[24] || 0;
    const hurt = clamp((scene[25] || 0) / 0.35, 0, 1);
    const growT = scene[26] || 0;
    const dewAnimT = scene[27] || 0;
    const groundKind = scene[37] || 0;
    const curX = scene[92] || 0, curY = scene[93] || 0;
    const curStrength = clamp(scene[94] || 0, 0, 1);
    const riding = (scene[95] || 0) > 0.5;
    const walk = scene[38] || 0;
    let quality = ctx ? ctx.quality : 2;
    quality = Number.isFinite(quality) ? clamp(Math.round(quality), 0, 3) : 2;

    const dt = prevTime >= 0 ? clamp(time - prevTime, 0, 0.1) : 0.016;
    if (dt > 0.0001) jumpVel = lerp(jumpVel, (jump - prevJump) / dt, 0.55);
    prevTime = time; prevJump = jump;

    // Teleport / respawn: drop the trail so it does not streak across the map.
    if (Math.hypot(px - lastPlayerX, py - lastPlayerY) > 9) { trailCount = 0; trailHead = 0; }
    lastPlayerX = px; lastPlayerY = py;

    const speed = Math.hypot(vx, vy);
    const flow = clamp(speed / 4.6, 0, 1);
    // Wave-2 #6: rush factor for speeds beyond the old 4.6 m/s flow cap,
    // up to the 11.5 m/s rapids-plus-paddle ceiling.
    const rush = clamp((speed - 4.6) / 6.9, 0, 1);
    // Wave-2 #1: true current speed. Riding: magnitude of scene[92..93].
    // Otherwise mirror the Blood zone table (plain 4.2, desert 4.8,
    // forest 5.6, hills rapids 7.4, beach 6.2, sea 6.0) plus riffle and
    // the mouth surge, so the river races correctly seen from the bank
    // instead of the old fixed 0.25 strength.
    const zoneIdx = clamp(Math.round(zone) || 0, 0, 5);
    const ambientCurrent = clamp(
      ZONE_CURRENT[zoneIdx] + 0.8 * Math.sin(py * 0.09 + 1.3)
        + 2.0 * smooth(330, 346, -py), 2.8, 9.2);
    const curSpeed = riding ? Math.hypot(curX, curY) : ambientCurrent;
    let curDirX = 0, curDirZ = -1;
    if (Math.hypot(curX, curY) > 0.05) {
      const cl = Math.hypot(curX, curY);
      curDirX = curX / cl; curDirZ = curY / cl;
    } else {
      const dxdy = (C.riverX(py + 1.5) - C.riverX(py - 1.5)) / 3;
      const inv = 1 / Math.hypot(1, dxdy);
      curDirX = -dxdy * inv; curDirZ = -inv;
    }
    const inWater = groundKind === 6 || groundKind === 7 || zone === 5 || py < -352 || riding;
    const groundH = C.terrainHeight(px, py);
    const surfH = py < -348 ? Math.max(groundH, seaLevel) : groundH;

    // Camera position (accept [x,up,z] or {x,y,z}; derive from yaw if absent).
    let camX, camY, camZ;
    const cp = ctx && ctx.camPos;
    if (cp && (Array.isArray(cp) || ArrayBuffer.isView(cp))) { camX = cp[0]; camY = cp[1]; camZ = cp[2]; }
    else if (cp && typeof cp === 'object') { camX = cp.x; camY = cp.y; camZ = cp.z; }
    else {
      const yaw = scene[6] || 0;
      camX = px - Math.sin(yaw) * 8.5; camZ = py + Math.cos(yaw) * 8.5; camY = surfH + 4.4;
    }

    if (ctx && ctx.proj && ctx.view) multiplyVP(ctx.proj, ctx.view);
    else vp.set(IDENTITY);

    let fogDensity = (ctx && Number.isFinite(ctx.fogDensity)) ? ctx.fogDensity : 0.005;
    let fogOverride = null;
    // Atmosphere from common (zone-blended fog/density/sky) when available.
    let zenith = null, horizon = null;
    if (C.atmosphereAt) {
      try {
        const at = C.atmosphereAt(py, ATMO_SCRATCH);
        if (at && at.fog) {
          if (!(ctx && ctx.fogColor)) fogOverride = at.fog;
          if (!(ctx && Number.isFinite(ctx.fogDensity)) && Number.isFinite(at.density)) fogDensity = at.density;
          zenith = at.zenith; horizon = at.horizon;
        }
      } catch (_) { /* fall through to fogColor(zone) */ }
    }
    let fog = (ctx && ctx.fogColor) || fogOverride;
    if (fog && fog.length >= 3) {
      const s = (fog[0] > 1.5 || fog[1] > 1.5 || fog[2] > 1.5) ? 1 / 255 : 1;
      fog = [fog[0] * s, fog[1] * s, fog[2] * s];
    } else fog = C.fogColor(zone);

    // ---- hero droplet pose -------------------------------------------------
    const growPulse = growT > 0 ? Math.sin(clamp(1 - growT / 0.55, 0, 1) * Math.PI) * 0.15 : 0;
    const sizeScale = (0.74 + 0.26 * moist) * (1 + growPulse + (inWater ? 0.055 : 0));
    const R = 0.5 * sizeScale;
    const airborne = jump > 0.12;
    const moving = speed > 0.25;
    const bounce = Math.sin(walk * 2);
    const bob = airborne ? 0 : (moving ? bounce * 0.035 : bounce * 0.014)
      + (state === 2 ? Math.abs(Math.sin(time * 5)) * 0.04 : 0)
      + (zone === 5 ? Math.sin(time * 1.6 + px * 0.2) * 0.07 : 0)
      // Riding the current: bobbing on the surface, livelier in rapids.
      + (riding && !airborne ? Math.sin(time * (4.6 + curStrength * 3.4) + px * 0.7) * (0.035 + curStrength * 0.055) : 0);
    const sink = zone === 5 ? R * 0.42 : (riding ? 0.055 + curStrength * 0.03 : (inWater ? 0.05 : 0));
    const landT = jump <= 0.001 && splashT > 0 && splashT <= 0.45 ? clamp(splashT / 0.4, 0, 1) : 0;
    const walkSquash = airborne ? 0 : bounce * (moving ? 0.055 : 0.018);
    const airStretch = airborne ? clamp(jumpVel / 5.4, -1, 1) * 0.13 : 0;
    const breath = (!moving && !airborne) ? Math.sin(time * 2.2) * 0.016 : 0;
    const restFlat = (!airborne && speed < 0.25) ? 0.07 : 0;
    let stretchY = 1 - walkSquash * 0.7 - landT * landT * 0.20 + airStretch
      + landT * Math.sin((0.4 - splashT) * 24) * 0.04 + breath + wob * 0.85
      + flow * 0.05 + rush * 0.06 + (riding ? curStrength * 0.07 : 0) - restFlat;
    stretchY = clamp(stretchY, 0.70, 1.30 + rush * 0.08); // #6 headroom at speed
    const stretchXZ = clamp(1 / Math.sqrt(stretchY), 0.82, 1.22);
    // Flattened base sits at ~-0.70R*stretchY, so the centre tracks squash.
    const centerY = surfH + R * (0.70 * stretchY + 0.05) + jump + bob - sink;
    const wobAmp = 0.006 + flow * 0.016 + rush * 0.020 + (airborne ? 0.016 : 0)
      + landT * 0.035 + hurt * 0.02 + Math.abs(wob) * 0.05;
    // Lean shears toward the player's right vector; velocity streams the tip.
    const rightX = -hy, rightZ = hx;
    const velDirX = speed > 0.05 ? vx / speed : hx, velDirZ = speed > 0.05 ? vy / speed : hy;

    // Hero centre in screen UV for the refraction-inversion sample.
    let heroU = 0.5, heroV = 0.5;
    {
      const cw = vp[3] * px + vp[7] * centerY + vp[11] * py + vp[15];
      if (Math.abs(cw) > 1e-5) {
        heroU = 0.5 + 0.5 * (vp[0] * px + vp[4] * centerY + vp[8] * py + vp[12]) / cw;
        heroV = 0.5 + 0.5 * (vp[1] * px + vp[5] * centerY + vp[9] * py + vp[13]) / cw;
      }
    }

    // ---- wet trail bookkeeping --------------------------------------------
    if (!inWater && jump < 0.15 && speed > 0.35 && moist > 0.08) {
      let add = trailCount === 0;
      if (!add) {
        const li = ((trailHead - 1 + TRAIL_CAP) % TRAIL_CAP) * 4;
        add = Math.hypot(px - trailPts[li], py - trailPts[li + 2]) > 0.34;
      }
      if (add) {
        trailPts.set([px, groundH + 0.035, py, time], trailHead * 4);
        trailHead = (trailHead + 1) % TRAIL_CAP;
        if (trailCount < TRAIL_CAP) trailCount++;
      }
    }
    let trailVerts = 0;
    if (trailCount >= 2) {
      // Oldest -> newest; drop points older than ~7 s by fading alpha to 0.
      let prevX = 0, prevZ = 0, havePrev = false;
      for (let i = 0; i < trailCount; i++) {
        const idx = ((trailHead - trailCount + i + TRAIL_CAP * 2) % TRAIL_CAP) * 4;
        const tx = trailPts[idx], ty = trailPts[idx + 1], tz = trailPts[idx + 2];
        const age = time - trailPts[idx + 3];
        const fade = clamp(1 - age / 7, 0, 1);
        // Direction from neighbours (use previous point; head uses velocity).
        let dx = havePrev ? tx - prevX : vx, dz = havePrev ? tz - prevZ : vy;
        const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
        const halfW = 0.30 * sizeScale * (0.45 + 0.55 * fade);
        const alpha = fade * fade * (0.25 + 0.75 * moist);
        const vo = trailVerts * 3, dof = trailVerts * 4;
        trailPos[vo] = tx - dz * halfW; trailPos[vo + 1] = ty; trailPos[vo + 2] = tz + dx * halfW;
        trailPos[vo + 3] = tx + dz * halfW; trailPos[vo + 4] = ty; trailPos[vo + 5] = tz - dx * halfW;
        trailData[dof] = -1; trailData[dof + 1] = i / trailCount; trailData[dof + 2] = alpha; trailData[dof + 3] = 0;
        trailData[dof + 4] = 1; trailData[dof + 5] = i / trailCount; trailData[dof + 6] = alpha; trailData[dof + 7] = 0;
        trailVerts += 2;
        prevX = tx; prevZ = tz; havePrev = true;
      }
    }

    // ---- particles: satellites, splash, absorb beads -----------------------
    let pCount = 0;
    const addBead = (x, y, z, r, alpha, stretch, seed) => {
      if (pCount >= PARTICLE_CAP || r <= 0.004 || alpha <= 0.01) return;
      particleInst.set([x, y, z, r], pCount * 4);
      particleMisc.set([seed * 6.28, alpha, stretch, seed], pCount * 4);
      pCount++;
    };
    if (speed > 1.55 && quality > 0) {
      // Droplets shed behind the body at speed, cycling backward and shrinking.
      const n = Math.min(quality >= 2 ? 14 : 8, Math.floor((speed - 1.3) * 4.5));
      for (let i = 0; i < n; i++) {
        const cyc = (time * (0.75 + flow * 0.6) + i * 0.618) % 1;
        const back = 0.45 + cyc * (1.1 + flow * 1.3);
        const lat = Math.sin(i * 2.39 + time * 3.1) * 0.26 * (0.4 + cyc);
        const bx = px - velDirX * back - velDirZ * lat;
        const bz = py - velDirZ * back + velDirX * lat;
        const by = surfH + 0.16 + Math.sin(cyc * Math.PI) * (0.30 + flow * 0.30) + jump * (1 - cyc);
        addBead(bx, by, bz, 0.055 * (1 - cyc * 0.65) * sizeScale,
          (1 - cyc) * 0.85 * flow, 1.15, hash1(i * 7.7));
      }
    }
    if (riding && !airborne && curSpeed > 4.8 && quality > 0) {
      // Wave-2 #5: rooster-tail spray kicked up behind the droplet,
      // count/throw/height scaling with current speed (none on the
      // plain, a plume in the rapids and at the mouth). Reuses the
      // capped instanced bead pool: at most 26 extra beads.
      const over = curSpeed - 4.8;
      const n = Math.min(quality >= 2 ? 26 : 14, Math.floor(over * 6));
      for (let i = 0; i < n; i++) {
        const cyc = (time * (1.1 + curSpeed * 0.12) + i * 0.618) % 1;
        const back = 0.35 + cyc * (0.8 + curSpeed * 0.22);
        const lat = Math.sin(i * 2.39 + time * 4.2) * 0.30 * (0.3 + cyc);
        const bx = px - curDirX * back - curDirZ * lat;
        const bz = py - curDirZ * back + curDirX * lat;
        const by = surfH + 0.14 + Math.sin(cyc * Math.PI) * (0.22 + over * 0.14);
        addBead(bx, by, bz, 0.045 * (1 - cyc * 0.55) * sizeScale,
          (1 - cyc) * 0.80, 1.30 - cyc * 0.3, hash1(i * 13.7));
      }
    }
    if (splashT > 0.01 && jump <= 0.05) {
      const dur = splashT > 0.45 ? 1.0 : 0.4;         // finish splash is 1 s
      const p = clamp(1 - splashT / dur, 0, 1);
      const big = state === 2 ? 1.9 : 1.0;
      const n = quality >= 2 ? 38 : quality === 1 ? 24 : 14;
      for (let i = 0; i < n; i++) {
        const a = i * 2.39996 + hash1(i * 3.1) * 0.7;  // golden-angle ring
        const h1 = hash1(i * 11.3), h2 = hash1(i * 17.9);
        const rad = (0.22 + p * (0.65 + h1 * 0.95)) * big * sizeScale;
        const by = surfH + 0.05 + Math.sin(p * Math.PI) * (0.22 + h2 * 0.55) * big;
        addBead(px + Math.cos(a) * rad, by, py + Math.sin(a) * rad,
          (0.035 + h1 * 0.05) * (1 - p * 0.45) * sizeScale,
          (1 - p) * 0.95, 1.25 - p * 0.4, h2);
      }
    }
    if (dewAnimT > 0.001) {
      // Collected dew streams into the body: bead + liquid bridge beads.
      const p = clamp(1 - dewAnimT / 0.45, 0, 1);
      const ease = p * p * (3 - 2 * p);
      const fx = scene[28] || px, fy = scene[29] || py;
      const bx = lerp(fx, px, ease), bz = lerp(fy, py, ease);
      const by = lerp(C.terrainHeight(fx, fy) + 0.18, centerY, ease) + Math.sin(p * Math.PI) * 0.42;
      for (let b = 3; b >= 1; b--) {
        const bf = b / 4;
        addBead(lerp(bx, px, bf), lerp(by, centerY, bf), lerp(bz, py, bf),
          0.085 * (1 - bf * 0.55) * (1 - p * 0.3), 0.55 * p + 0.2, 1.1, 0.37 + b * 0.13);
      }
      addBead(bx, by, bz, 0.17 * (1 - p * 0.42), 0.95, 1.18, 0.73);
    }

    // ---- GL state ----------------------------------------------------------
    const prevProg = gl.getParameter(gl.CURRENT_PROGRAM);
    const prevVAO = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    const prevBlend = gl.isEnabled(gl.BLEND);
    const prevDepthTest = gl.isEnabled(gl.DEPTH_TEST);
    const prevCull = gl.isEnabled(gl.CULL_FACE);
    const prevDepthMask = gl.getParameter(gl.DEPTH_WRITEMASK);
    const prevActiveTex = gl.getParameter(gl.ACTIVE_TEXTURE);
    const prevPolyOff = gl.isEnabled(gl.POLYGON_OFFSET_FILL);
    const prevCullMode = gl.getParameter(gl.CULL_FACE_MODE);
    const prevBlendSrc = gl.getParameter(gl.BLEND_SRC_RGB);
    const prevBlendDst = gl.getParameter(gl.BLEND_DST_RGB);
    const prevPolyFactor = gl.getParameter(gl.POLYGON_OFFSET_FACTOR);
    const prevPolyUnits = gl.getParameter(gl.POLYGON_OFFSET_UNITS);
    try {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-2, -2);

      updateDewVisibility(scene[16] || 0, scene[17] || 0);

      const setCommon = (P) => {
        uMat(gl, P, 'uVP', vp);
        u1f(gl, P, 'uTime', time);
        u3f(gl, P, 'uCam', camX, camY, camZ);
        u3f(gl, P, 'uFogColor', fog[0], fog[1], fog[2]);
        u1f(gl, P, 'uFogDensity', fogDensity);
        const zn = zenith || DEFAULT_ZENITH, hz = horizon || fog;
        u3f(gl, P, 'uZenith', zn[0], zn[1], zn[2]);
        u3f(gl, P, 'uHorizon', hz[0], hz[1], hz[2]);
      };

      // -- ground decals ----------------------------------------------------
      gl.useProgram(blobProg.prog);
      setCommon(blobProg);
      if (trailVerts >= 4) {
        gl.bindVertexArray(trailVAO.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, trailVAO.byLoc[0]);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, trailPos.subarray(0, trailVerts * 3));
        gl.bindBuffer(gl.ARRAY_BUFFER, trailVAO.byLoc[1]);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, trailData.subarray(0, trailVerts * 4));
        u1f(gl, blobProg, 'uKind', 0);
        u1f(gl, blobProg, 'uCaustic', 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, trailVerts);
      }
      // Dew contact shadows (skip when every dew is far away).
      if (py > -370) {
        gl.bindVertexArray(dewShadowVAO.vao);
        u1f(gl, blobProg, 'uKind', 3);
        u1f(gl, blobProg, 'uAlpha', 0.85);
        u1f(gl, blobProg, 'uCaustic', 0.75);
        gl.drawElementsInstanced(gl.TRIANGLES, dewShadowVAO.indexCount, gl.UNSIGNED_SHORT, 0, DEW_COUNT);
      }
      // -- water surfaces -----------------------------------------------------
      gl.useProgram(waterProg.prog);
      setCommon(waterProg);
      u3f(gl, waterProg, 'uSun', SUN[0], SUN[1], SUN[2]);
      u1f(gl, waterProg, 'uQuality', quality);
      u2f(gl, waterProg, 'uPlayerXZ', px, py);
      u1f(gl, waterProg, 'uPlayerRipple', inWater && !airborne ? 0.45 + 0.55 * Math.max(flow, curStrength) : 0);
      u1f(gl, waterProg, 'uCurrent', clamp(curSpeed / 9.2, 0, 1)); // #1
      u1f(gl, waterProg, 'uCurrentSpeed', curSpeed);
      u2f(gl, waterProg, 'uCurrentDir', curDirX, curDirZ);
      {
        // River: only the rows around the camera (plus the player's stretch).
        const yHi = Math.min(RIVER_Y0, Math.max(camZ, py) + 58);
        const yLo = Math.max(RIVER_Y1, Math.min(camZ, py) - 195);
        let r0 = 0, r1 = riverRows - 1;
        while (r0 < riverRows - 1 && riverRowY[r0] > yHi) r0++;
        while (r1 > 0 && riverRowY[r1] < yLo) r1--;
        if (r1 > r0) {
          const perRow = (RIVER_COLS - 1) * 6;
          gl.bindVertexArray(riverVAO.vao);
          gl.drawElements(gl.TRIANGLES, (r1 - r0) * perRow, gl.UNSIGNED_SHORT, r0 * perRow * 2);
        }
      }
      gl.bindVertexArray(puddleVAO.vao);
      gl.drawElements(gl.TRIANGLES, puddleVAO.indexCount, gl.UNSIGNED_SHORT, 0);
      if (camZ < -135 || py < -150) {
        gl.bindVertexArray(seaVAO.vao);
        gl.drawElements(gl.TRIANGLES, seaVAO.indexCount, gl.UNSIGNED_SHORT, 0);
      }

      // Droplet shadow + rings over the water surface (contact grounding).
      gl.useProgram(blobProg.prog);
      setCommon(blobProg);
      // Droplet caustic shadow, offset away from the sun, softening with jump.
      {
        const shadowScale = clamp(1 - jump * 0.38, 0.42, 1);
        const sdx = -SUN[0], sdz = -SUN[2];
        const sdl = Math.hypot(sdx, sdz) || 1;
        const off = (0.34 + jump * 0.55) * sizeScale;
        gl.bindVertexArray(quadVAO.vao);
        u1f(gl, blobProg, 'uKind', 1);
        u3f(gl, blobProg, 'uCenter', px + (sdx / sdl) * off, surfH + 0.045, py + (sdz / sdl) * off);
        u2f(gl, blobProg, 'uScale', R * 1.85 * (1 + jump * 0.30), R * 1.45 * (1 + jump * 0.30));
        u1f(gl, blobProg, 'uRot', Math.atan2(sdz, sdx));
        u1f(gl, blobProg, 'uAlpha', 0.92 * shadowScale * (1.05 - 0.25 * moist));
        u1f(gl, blobProg, 'uCaustic', moist * shadowScale);
        gl.drawElements(gl.TRIANGLES, quadVAO.indexCount, gl.UNSIGNED_SHORT, 0);
        // Splash landing ring + wading ripple ring.
        if (splashT > 0.01 && jump <= 0.05) {
          const dur = splashT > 0.45 ? 1.0 : 0.4;
          const p = clamp(1 - splashT / dur, 0, 1);
          const rr = R * (0.9 + p * 2.1) * (state === 2 ? 1.8 : 1);
          u1f(gl, blobProg, 'uKind', 2);
          u3f(gl, blobProg, 'uCenter', px, surfH + 0.06, py);
          u2f(gl, blobProg, 'uScale', rr, rr);
          u1f(gl, blobProg, 'uRot', 0);
          u1f(gl, blobProg, 'uAlpha', (1 - p) * 0.75);
          gl.drawElements(gl.TRIANGLES, quadVAO.indexCount, gl.UNSIGNED_SHORT, 0);
        } else if (inWater && !airborne && zone !== 5) {
          // Wake ring trailing the droplet; quicker and wider in rapids.
          const phase = (time * (0.55 + curStrength * 0.8)) % 1;
          const rr = R * (1.1 + phase * (2.0 + curStrength * 1.4));
          u1f(gl, blobProg, 'uKind', 2);
          u3f(gl, blobProg, 'uCenter', px, surfH + 0.09, py);
          u2f(gl, blobProg, 'uScale', rr, rr);
          u1f(gl, blobProg, 'uRot', 0);
          u1f(gl, blobProg, 'uAlpha', (1 - phase) * (0.22 + 0.4 * Math.max(flow, curStrength)));
          gl.drawElements(gl.TRIANGLES, quadVAO.indexCount, gl.UNSIGNED_SHORT, 0);
        }
      }


      // -- glossy bodies -------------------------------------------------------
      gl.useProgram(sphereProg.prog);
      setCommon(sphereProg);
      u3f(gl, sphereProg, 'uSun', SUN[0], SUN[1], SUN[2]);
      u1f(gl, sphereProg, 'uMoist', moist);
      u1f(gl, sphereProg, 'uHurt', hurt);
      u1f(gl, sphereProg, 'uPass', 0);
      const hasTex = sceneTex && gl.isTexture(sceneTex);
      u1f(gl, sphereProg, 'uHasSceneTex', hasTex ? 1 : 0);
      if (hasTex) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, sceneTex);
        const loc = sphereProg.u.uSceneTex;
        if (loc) gl.uniform1i(loc, 0);
        u2f(gl, sphereProg, 'uResolution', gl.drawingBufferWidth, gl.drawingBufferHeight);
        u2f(gl, sphereProg, 'uHeroScreen', heroU, heroV);
      }
      // Dew drops.
      u1f(gl, sphereProg, 'uMode', 0);
      u1f(gl, sphereProg, 'uDetail', 0.012);
      gl.bindVertexArray(dewVAO.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, dewVAO.indexCount, gl.UNSIGNED_SHORT, 0, DEW_COUNT);
      // Particles.
      if (pCount > 0) {
        gl.bindVertexArray(particleVAO.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, particleVAO.byLoc[1]);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, particleInst.subarray(0, pCount * 4));
        gl.bindBuffer(gl.ARRAY_BUFFER, particleVAO.byLoc[2]);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, particleMisc.subarray(0, pCount * 4));
        u1f(gl, sphereProg, 'uMode', 2);
        gl.drawElementsInstanced(gl.TRIANGLES, particleVAO.indexCount, gl.UNSIGNED_SHORT, 0, pCount);
      }
      // Hero droplet: back faces first for inner volume, then front faces.
      u1f(gl, sphereProg, 'uMode', 1);
      u1f(gl, sphereProg, 'uDetail', quality >= 1 ? 0.020 + wobAmp * 0.35 : 0);
      u3f(gl, sphereProg, 'uCenter', px, centerY, py);
      u1f(gl, sphereProg, 'uRadius', R);
      u4f(gl, sphereProg, 'uDeform', wobAmp, clamp(lean, -0.85, 0.85), stretchY, stretchXZ);
      u3f(gl, sphereProg, 'uLeanDir', rightX, 0, rightZ);
      u3f(gl, sphereProg, 'uVelDir', -velDirX, 0, -velDirZ); // tip streams backward
      u1f(gl, sphereProg, 'uFlow', flow + rush * 0.55); // #6 elongation/tip-stream past the old cap
      u1f(gl, sphereProg, 'uWalk', walk);
      gl.bindVertexArray(heroVAO.vao);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.FRONT);
      u1f(gl, sphereProg, 'uPass', 1);
      gl.drawElements(gl.TRIANGLES, heroVAO.indexCount, gl.UNSIGNED_SHORT, 0);
      gl.cullFace(gl.BACK);
      u1f(gl, sphereProg, 'uPass', 0);
      gl.drawElements(gl.TRIANGLES, heroVAO.indexCount, gl.UNSIGNED_SHORT, 0);
    } finally {
      gl.useProgram(prevProg);
      gl.bindVertexArray(prevVAO);
      if (prevBlend) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
      if (prevDepthTest) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST);
      if (prevCull) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE);
      gl.depthMask(prevDepthMask);
      if (prevPolyOff) gl.enable(gl.POLYGON_OFFSET_FILL); else gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(prevPolyFactor, prevPolyUnits);
      gl.cullFace(prevCullMode);
      gl.blendFunc(prevBlendSrc, prevBlendDst);
      gl.activeTexture(prevActiveTex);
    }
  }

  function dispose() {
    for (const P of [waterProg, blobProg, sphereProg]) gl.deleteProgram(P.prog);
    for (const V of [riverVAO, seaVAO, puddleVAO, quadVAO, dewVAO, dewShadowVAO, heroVAO, particleVAO, trailVAO]) {
      for (const b of V.buffers) gl.deleteBuffer(b);
      gl.deleteVertexArray(V.vao);
    }
  }

  return { draw, dispose, seaLevel };
}

const ATMO_SCRATCH = { fog: [0, 0, 0], zenith: [0, 0, 0], horizon: [0, 0, 0], sun: [0, 0, 0], density: 0 };
const DEFAULT_ZENITH = [0.16, 0.42, 0.78];
const EMPTY_SCENE = new Float32Array(40);
EMPTY_SCENE[14] = 100; EMPTY_SCENE[5] = -1;
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

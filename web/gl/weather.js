// Drop World — wind & weather painter (race worker 4, scene indices 54-57).
// createWeather(gl, C) -> { draw(ctx), dispose() }
//   ctx = { scene, view, proj, camPos:[x,y,z], time, quality }
// Reads scene[54]=wind_x, [55]=wind_y (applied push, m/s, game axes),
// [56]=rain_t 0..1, [57]=dust_t 0..1 (strongest dust-devil strength).
// If the scene buffer is still the old 40 floats, the same deterministic
// schedule as the Blood patch (work/race/04-weather.md) is mirrored here so
// the module works before the coordinator merge. Dust-devil positions are
// always computed from that shared formula (no scene slots for them).
// Draw AFTER terrain/props/water, BEFORE the 2D HUD: streaks, rain, splash
// rings, dust-devil cones + motes, then a translucent cloud/dust overlay.
import * as DefaultCommon from './common.js';

// ------------------------------------------------- shared schedule (Blood)
// Zone wind amplitude (m/s before gust/grip): plain, desert, forest, hills,
// beach, sea. Desert/beach gusts are the strong ones; forest is sheltered.
export const WIND_AMP = [0.55, 1.35, 0.35, 0.85, 1.15, 0.0];
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
// Deterministic sin-noise gust envelope 0.30..1.00, calm for the first 6 s.
export function gustAt(t) {
  const s = 0.5 + 0.5 * Math.sin(t * 0.31 + 2.1 * Math.sin(t * 0.083));
  return (0.30 + 0.70 * s * Math.sqrt(s)) * smooth(6, 14, t);
}
// Applied wind target (grip: 0.45 idle, 0.85 grounded, 1.15 airborne).
// Max magnitude is desert/airborne ~1.66 m/s, well under droplet speed 4.6.
export function windAt(t, zone, grip = 0.85) {
  const amp = WIND_AMP[Math.min(5, Math.max(0, zone | 0))] * gustAt(t) * grip;
  return [amp * Math.sin(t * 0.13 + 1.7), amp * 0.38 * Math.cos(t * 0.097 + 0.4)];
}
// Periodic showers: plain every 48 s (rain phase 30..42), forest every 42 s
// (phase 14..27), 2.5 s fade in/out. No rain in desert/hills/beach/sea.
export function rainAt(t, zone) {
  if (zone === 0) {
    const ph = t - 48 * Math.floor(t / 48);
    return smooth(30, 32.5, ph) * (1 - smooth(39.5, 42, ph));
  }
  if (zone === 2) {
    const ph = t - 42 * Math.floor(t / 42);
    return smooth(14, 16.5, ph) * (1 - smooth(24.5, 27, ph));
  }
  return 0;
}
// Two desert dust devils, 36 s cycle offset by 18 s, active phase 4..30.
// Centre sweeps y -72..-128 and crosses the river corridor in x.
export function devilAt(t, k, riverX) {
  const ph = (t + k * 18) - 36 * Math.floor((t + k * 18) / 36);
  const strength = smooth(4, 7, ph) * (1 - smooth(27, 30, ph)) * (k === 0 ? 1 : 0.7);
  const y = -100 + 28 * Math.sin(t * 0.055 + k * 3.14159265);
  const x = riverX(y) + 10 * Math.sin(t * 0.17 + k * 2.4 + 1.0);
  return { x, y, strength };
}

// ------------------------------------------------------------------ shaders
const PART_VS = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec4 aSeed;
uniform mat4 uView, uProj;
uniform vec3 uCamPos, uCenter;
uniform vec2 uWind;
uniform float uTime, uMode, uIntensity, uGroundY;
out vec2 vUv;
out float vAlpha;
void main(){
  vUv = aCorner;
  vec3 world = uCenter;
  float alpha = uIntensity;
  vec3 camRight = vec3(uView[0][0], uView[1][0], uView[2][0]);
  vec3 camUp = vec3(uView[0][1], uView[1][1], uView[2][1]);
  if (uMode < 0.5) {
    // Wind streaks: elongated quads streaming along the applied wind.
    vec3 dir = normalize(vec3(uWind.x, 0.0, uWind.y) + vec3(0.001, 0.0, 0.0));
    vec3 perp = vec3(-dir.z, 0.0, dir.x);
    float speed = 2.5 + length(uWind) * 4.0;
    float along = mod(aSeed.x * 36.0 + uTime * speed * (0.7 + aSeed.w * 0.6), 36.0) - 18.0;
    vec3 pos = uCenter + dir * along + perp * (aSeed.y * 30.0 - 15.0)
             + vec3(0.0, 0.3 + aSeed.z * 4.5, 0.0);
    float len = 0.7 + length(uWind) * 0.9 + aSeed.w * 0.5;
    world = pos + dir * aCorner.x * len * 0.5 + vec3(0.0, 1.0, 0.0) * aCorner.y * 0.02;
    alpha *= 1.0 - abs(along) / 18.0;
  } else if (uMode < 1.5) {
    // Rain lines: fast fall in a box around the droplet, slanted by wind.
    float fall = 9.0 + aSeed.w * 3.0;
    float yOff = mod(aSeed.z * 11.0 - uTime * fall, 11.0);
    vec3 pos = uCenter + vec3((aSeed.x - 0.5) * 26.0, yOff, (aSeed.y - 0.5) * 26.0);
    vec3 dir = normalize(vec3(uWind.x * 0.35, -1.0, uWind.y * 0.35));
    vec3 side = normalize(cross(dir, vec3(1.0, 0.0, 0.0)));
    world = pos + dir * aCorner.x * (0.25 + aSeed.w * 0.15) + side * aCorner.y * 0.012;
    alpha *= 0.35 + 0.65 * smoothstep(0.0, 1.5, yOff);
  } else if (uMode < 2.5) {
    // Splash rings: flat expanding rings on the ground around the droplet.
    float cyc = fract(uTime * (0.9 + aSeed.w * 0.7) + aSeed.x * 7.0);
    vec3 pos = vec3(uCenter.x + (aSeed.x - 0.5) * 22.0,
                    uGroundY + 0.05 + aSeed.z * 0.04,
                    uCenter.z + (aSeed.y - 0.5) * 22.0);
    float r = 0.06 + cyc * 0.30;
    world = pos + vec3(aCorner.x * r, 0.0, aCorner.y * r);
    alpha *= 1.0 - cyc;
  } else {
    // Dust motes orbiting a devil centre (uCenter), rising and widening.
    float h = fract(aSeed.z + uTime * 0.14 * (0.7 + aSeed.w));
    float ang = aSeed.x * 6.2831853 + uTime * (2.2 + aSeed.w * 1.6);
    float rad = (0.5 + h * 1.9) * (0.55 + aSeed.y * 0.7);
    vec3 pos = uCenter + vec3(cos(ang) * rad, h * 6.8, sin(ang) * rad);
    float size = 0.10 + h * 0.35;
    world = pos + camRight * aCorner.x * size + camUp * aCorner.y * size;
    alpha *= (1.0 - h) * 0.8;
  }
  float dist = length(world - uCamPos);
  vAlpha = alpha * exp(-dist * 0.012);
  gl_Position = uProj * uView * vec4(world, 1.0);
}`;
const PART_FS = `#version 300 es
precision highp float;
in vec2 vUv;
in float vAlpha;
uniform vec3 uColor;
uniform float uMode, uAlpha;
out vec4 fragColor;
void main(){
  float soft;
  if (uMode > 1.5 && uMode < 2.5) {
    soft = smoothstep(0.20, 0.0, abs(length(vUv) - 0.80)); // ring
  } else if (uMode > 2.5) {
    soft = smoothstep(1.0, 0.15, length(vUv));             // round mote
  } else {
    soft = (1.0 - abs(vUv.x)) * (1.0 - abs(vUv.y));        // streak / drop
  }
  float a = vAlpha * uAlpha * soft;
  if (a < 0.003) discard;
  fragColor = vec4(uColor, a);
}`;

const CONE_VS = `#version 300 es
layout(location=0) in vec3 aPos;   // x,z = unit circle, y = height 0..1
layout(location=1) in vec2 aUv;
uniform mat4 uView, uProj;
uniform vec3 uCenter;
uniform float uTime, uStrength;
out vec2 vUv;
out vec3 vWorld, vNormal;
void main(){
  vUv = aUv;
  float h = aPos.y;
  float twist = uTime * 2.6 - h * 3.2;
  float c = cos(twist), s = sin(twist);
  vec2 circ = mat2(c, s, -s, c) * aPos.xz;
  float radius = mix(0.55, 2.3, pow(h, 1.25)) * (0.7 + 0.3 * uStrength);
  vec2 sway = vec2(sin(uTime * 1.3 + h * 2.0), cos(uTime * 1.1 + h * 1.7)) * h * h * 0.7;
  vec3 world = uCenter + vec3(circ.x * radius + sway.x, h * 7.2, circ.y * radius + sway.y);
  vWorld = world;
  vNormal = vec3(circ.x, 0.25, circ.y);
  gl_Position = uProj * uView * vec4(world, 1.0);
}`;
const CONE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
in vec3 vWorld, vNormal;
uniform vec3 uCamPos;
uniform float uTime, uStrength;
out vec4 fragColor;
void main(){
  float bands = 0.5 + 0.5 * sin(vUv.x * 37.699 - uTime * 7.0 + vUv.y * 14.0);
  vec3 viewDir = normalize(uCamPos - vWorld);
  float fres = abs(dot(normalize(vNormal), viewDir));
  float edge = mix(0.45, 1.0, pow(1.0 - fres, 1.5));
  float a = uStrength * (0.10 + 0.17 * bands) * (1.0 - vUv.y * 0.55) * edge;
  a *= smoothstep(0.0, 0.08, vUv.y);
  if (a < 0.003) discard;
  vec3 col = mix(vec3(0.78, 0.62, 0.40), vec3(0.90, 0.78, 0.56), vUv.y);
  fragColor = vec4(col, a);
}`;

const OVERLAY_VS = `#version 300 es
layout(location=0) in vec2 aNdc;
out vec2 vNdc;
void main(){ vNdc = aNdc; gl_Position = vec4(aNdc, 0.99999, 1.0); }`;
const OVERLAY_FS = `#version 300 es
precision highp float;
in vec2 vNdc;
uniform float uTime, uRain, uDustNear;
out vec4 fragColor;
void main(){
  // Slow drifting cloud masses, darker toward the top of the frame.
  float cloud = 0.5 + 0.28 * sin(vNdc.x * 3.1 + uTime * 0.05 + sin(vNdc.y * 2.3 - uTime * 0.03) * 1.6)
                      + 0.22 * sin(vNdc.x * 6.7 - uTime * 0.08 + vNdc.y * 4.1);
  float rainA = uRain * (0.08 + 0.15 * smoothstep(-0.4, 1.0, vNdc.y)) * (0.7 + 0.45 * cloud);
  float dustA = uDustNear * 0.17 * (0.8 + 0.3 * cloud);
  float a = min(rainA + dustA, 0.30);
  if (a < 0.003) discard;
  vec3 col = mix(vec3(0.16, 0.22, 0.30), vec3(0.55, 0.42, 0.26),
                 dustA / max(rainA + dustA, 0.001));
  fragColor = vec4(col, a);
}`;

const COUNTS = [ // per quality tier 0/1/2
  { wind: 40, rain: 160, splash: 30, motes: 60 },
  { wind: 70, rain: 300, splash: 55, motes: 110 },
  { wind: 110, rain: 460, splash: 80, motes: 160 },
];
function qualityTier(q) {
  if (q === undefined || q === null) return 1;
  if (typeof q === 'string') {
    const s = q.toLowerCase();
    return s.startsWith('l') ? 0 : s.startsWith('m') ? 1 : 2;
  }
  if (typeof q === 'number' && Number.isFinite(q)) {
    if (q > 0 && q < 1) return q < 0.4 ? 0 : q < 0.75 ? 1 : 2;
    return Math.min(2, Math.max(0, Math.round(q)));
  }
  return 1;
}
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

export function createWeather(gl, C) {
  const M = C || DefaultCommon;
  const clamp = M.clamp || DefaultCommon.clamp;
  const riverX = M.riverX || DefaultCommon.riverX;
  const terrainHeight = M.terrainHeight || DefaultCommon.terrainHeight;
  const zoneAt = M.zoneAt || DefaultCommon.zoneAt;
  const hash2 = M.hash2 || DefaultCommon.hash2;
  const compile = M.compileProgram || DefaultCommon.compileProgram;
  const getU = M.getUniforms || DefaultCommon.getUniforms;

  const partProg = compile(gl, PART_VS, PART_FS);
  const coneProg = compile(gl, CONE_VS, CONE_FS);
  const overlayProg = compile(gl, OVERLAY_VS, OVERLAY_FS);
  const uPart = getU(gl, partProg, ['uView', 'uProj', 'uCamPos', 'uCenter', 'uWind',
    'uTime', 'uMode', 'uIntensity', 'uGroundY', 'uColor', 'uAlpha']);
  const uCone = getU(gl, coneProg, ['uView', 'uProj', 'uCenter', 'uCamPos', 'uTime', 'uStrength']);
  const uOver = getU(gl, overlayProg, ['uTime', 'uRain', 'uDustNear']);

  // Instanced particle quads: static corner strip + per-instance seeds.
  const CAP = 512;
  const partVao = gl.createVertexArray();
  gl.bindVertexArray(partVao);
  const cornerBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
  gl.bufferData(gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const seeds = new Float32Array(CAP * 4);
  for (let i = 0; i < CAP; i++) {
    seeds[i * 4] = hash2(i, 11); seeds[i * 4 + 1] = hash2(i, 23);
    seeds[i * 4 + 2] = hash2(i, 37); seeds[i * 4 + 3] = hash2(i, 53);
  }
  const seedBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
  gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(1, 1);
  gl.bindVertexArray(null);

  // Dust-devil cone: open cylinder, radius/twist shaped in the shader.
  const SEG = 28, RINGS = 9;
  const conePos = [], coneUv = [], coneIdx = [];
  for (let r = 0; r < RINGS; r++) {
    const h = r / (RINGS - 1);
    for (let sIdx = 0; sIdx <= SEG; sIdx++) {
      const a = (sIdx / SEG) * Math.PI * 2;
      conePos.push(Math.cos(a), h, Math.sin(a));
      coneUv.push(sIdx / SEG, h);
    }
  }
  for (let r = 0; r < RINGS - 1; r++) {
    for (let sIdx = 0; sIdx < SEG; sIdx++) {
      const a = r * (SEG + 1) + sIdx, b = a + SEG + 1;
      coneIdx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const coneVao = gl.createVertexArray();
  gl.bindVertexArray(coneVao);
  const conePosBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, conePosBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(conePos), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
  const coneUvBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, coneUvBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(coneUv), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
  const coneIdxBuf = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, coneIdxBuf);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(coneIdx), gl.STATIC_DRAW);
  gl.bindVertexArray(null);

  const overlayVao = gl.createVertexArray();
  gl.bindVertexArray(overlayVao);
  const overlayBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, overlayBuf);
  gl.bufferData(gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  let lastDrawCalls = 0;

  function draw(ctx = {}) {
    const scene = ctx.scene || null;
    const time = finite(ctx.time) ? ctx.time
      : scene && finite(scene[21]) ? scene[21] : 0;
    const view = ctx.view || IDENTITY, proj = ctx.proj || IDENTITY;
    const px = scene && finite(scene[0]) ? scene[0] : 0;
    const py = scene && finite(scene[1]) ? scene[1] : 0;
    const zone = scene && finite(scene[18])
      ? clamp(scene[18] | 0, 0, 5) : clamp(zoneAt(py) | 0, 0, 5);
    const state = scene && finite(scene[19]) ? scene[19] | 0 : 1;
    const groundY = terrainHeight(px, py);
    let camPos = ctx.camPos;
    if (!camPos || !finite(camPos[0]) || !finite(camPos[2])) {
      camPos = [px, groundY + 4.4, py + 8.5];
    }

    // Authoritative values from Blood once scene v2 lands; mirror otherwise.
    let windX, windY, rain, dust;
    if (scene && scene.length >= 58 && finite(scene[54])) {
      windX = scene[54]; windY = scene[55];
      rain = clamp(scene[56] || 0, 0, 1);
      dust = clamp(scene[57] || 0, 0, 1);
    } else if (state === 1) {
      [windX, windY] = windAt(time, zone, 0.85);
      rain = rainAt(time, zone);
      dust = Math.max(devilAt(time, 0, riverX).strength,
                      devilAt(time, 1, riverX).strength);
    } else {
      windX = 0; windY = 0; rain = 0; dust = 0;
    }
    const windMag = Math.hypot(windX, windY);
    const devils = [devilAt(time, 0, riverX), devilAt(time, 1, riverX)];
    let dustNear = 0;
    for (const d of devils) {
      const dist = Math.hypot(px - d.x, py - d.y);
      dustNear = Math.max(dustNear, d.strength * clamp(1 - dist / 4.5, 0, 1));
    }
    const counts = COUNTS[qualityTier(ctx.quality)];
    let calls = 0;

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);

    // 1) Particles: wind streaks, rain, splash rings, dust motes.
    gl.useProgram(partProg);
    gl.uniformMatrix4fv(uPart.uView, false, view);
    gl.uniformMatrix4fv(uPart.uProj, false, proj);
    gl.uniform3f(uPart.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform2f(uPart.uWind, windX, windY);
    gl.uniform1f(uPart.uTime, time);
    gl.uniform1f(uPart.uGroundY, groundY);
    gl.bindVertexArray(partVao);
    const part = (mode, count, cx, cy, cz, intensity, color, alpha) => {
      if (count <= 0 || intensity <= 0.01) return;
      gl.uniform1f(uPart.uMode, mode);
      gl.uniform3f(uPart.uCenter, cx, cy, cz);
      gl.uniform1f(uPart.uIntensity, intensity);
      gl.uniform3f(uPart.uColor, color[0], color[1], color[2]);
      gl.uniform1f(uPart.uAlpha, alpha);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.min(count, CAP));
      calls++;
    };
    // Streaks tint sandy in desert/beach, near-white elsewhere.
    const streakCol = (zone === 1 || zone === 4) ? [0.96, 0.86, 0.64] : [0.92, 0.97, 1.0];
    part(0, counts.wind, px, groundY, py,
      clamp(windMag / 1.1, 0, 1), streakCol, 0.34);
    part(1, counts.rain, px, groundY, py, rain, [0.72, 0.84, 0.96], 0.55);
    part(2, counts.splash, px, groundY, py, rain, [0.85, 0.93, 1.0], 0.50);
    for (const d of devils) {
      if (d.strength <= 0.02) continue;
      part(3, counts.motes, d.x, terrainHeight(d.x, d.y), d.y,
        d.strength, [0.88, 0.74, 0.52], 0.42);
    }

    // 2) Dust-devil cones (only while a devil is alive; dust_t gates alpha).
    if (dust > 0.02) {
      gl.useProgram(coneProg);
      gl.uniformMatrix4fv(uCone.uView, false, view);
      gl.uniformMatrix4fv(uCone.uProj, false, proj);
      gl.uniform3f(uCone.uCamPos, camPos[0], camPos[1], camPos[2]);
      gl.uniform1f(uCone.uTime, time);
      gl.bindVertexArray(coneVao);
      for (const d of devils) {
        if (d.strength <= 0.02) continue;
        gl.uniform3f(uCone.uCenter, d.x, terrainHeight(d.x, d.y), d.y);
        gl.uniform1f(uCone.uStrength, d.strength);
        gl.drawElements(gl.TRIANGLES, coneIdx.length, gl.UNSIGNED_SHORT, 0);
        calls++;
      }
    }

    // 3) Cloud-darkening / dust-obscure overlay (screen space, depth off).
    if (rain > 0.02 || dustNear > 0.02) {
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(overlayProg);
      gl.uniform1f(uOver.uTime, time);
      gl.uniform1f(uOver.uRain, rain);
      gl.uniform1f(uOver.uDustNear, dustNear);
      gl.bindVertexArray(overlayVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      calls++;
      gl.enable(gl.DEPTH_TEST);
    }

    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.useProgram(null);
    lastDrawCalls = calls;
  }

  function dispose() {
    for (const p of [partProg, coneProg, overlayProg]) gl.deleteProgram(p);
    for (const v of [partVao, coneVao, overlayVao]) gl.deleteVertexArray(v);
    for (const b of [cornerBuf, seedBuf, conePosBuf, coneUvBuf, coneIdxBuf, overlayBuf]) {
      gl.deleteBuffer(b);
    }
  }

  return { draw, dispose, drawCalls: () => lastDrawCalls };
}

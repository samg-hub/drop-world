// Drop World — sky + terrain (see work/GL-CONTRACT.md).
// Two draw calls per frame: a fullscreen sky (gradient, sun, layered clouds,
// hazed mountain ridges) and one warped-grid terrain mesh that follows the
// camera (dense near the droplet, reaching ~200m to the horizon), textured
// procedurally in the fragment shader by zone/slope/river distance.
// createTerrain(gl, common) -> { draw(ctx), dispose() }
// ctx = { scene, view, proj, camPos:[x,y,z], time, quality }
// quality: 0|'low', 1|'medium' (default), 2|'high' — grid resolution tier.
import * as DefaultCommon from './common.js';

const TIERS = [
  { n: 88, radius: 170 },
  { n: 128, radius: 198 },
  { n: 168, radius: 224 },
];
const SNAP = 4; // grid recenters in 4m steps; heights are world-sampled so
                // the ground itself never swims, only tessellation shifts.

// Tileable fbm noise texture (RGBA = 4 independent channels), generated once.
function makeNoiseTexture(gl, C) {
  const S = 256;
  const data = new Uint8Array(S * S * 4);
  const periods = [4, 8, 16, 6];
  const tileNoise = (x, y, period, seed) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const w = (i) => ((i % period) + period) % period;
    const h = (i, j) => C.hash2(w(i) + seed * 131, w(j) - seed * 57);
    const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const tileFbm = (u, v, period, seed) => {
    let sum = 0, amp = 0.5, norm = 0, p = period, fx = u * period, fy = v * period;
    for (let i = 0; i < 4; i++) {
      sum += amp * tileNoise(fx, fy, p, seed + i * 7);
      norm += amp; fx *= 2; fy *= 2; p *= 2; amp *= 0.5;
    }
    return sum / norm;
  };
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      for (let ch = 0; ch < 4; ch++) {
        const v = tileFbm(x / S, y / S, periods[ch], ch * 17 + 3);
        data[i + ch] = Math.round(C.clamp((v - 0.5) * 1.3 + 0.5, 0, 1) * 255);
      }
    }
  }
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.generateMipmap(gl.TEXTURE_2D);
  return tex;
}

const SKY_VS = `#version 300 es
layout(location=0) in vec2 aNdc;
out vec2 vNdc;
void main(){ vNdc = aNdc; gl_Position = vec4(aNdc, 0.99999, 1.0); }`;

const SKY_FS = `#version 300 es
precision highp float;
in vec2 vNdc;
out vec4 fragColor;
uniform vec3 uRight, uUp, uFwd, uCamPos, uSunDir, uSunColor;
uniform vec3 uZenith, uHorizon, uFog;
uniform float uTanHalf, uAspect, uTime;
uniform sampler2D uNoise;

float fbmTex(vec2 uv){
  float a = texture(uNoise, uv).r;
  float b = texture(uNoise, mat2(0.80, 0.60, -0.60, 0.80) * uv * 2.13 + 0.37).g;
  float c = texture(uNoise, mat2(0.60, -0.80, 0.80, 0.60) * uv * 4.71 + 0.71).b;
  return a * 0.60 + b * 0.32 + c * 0.08;
}
float ridge(vec2 az, float seed, float scale){
  float n = texture(uNoise, az * scale + seed).r * 0.65
          + texture(uNoise, az * scale * 2.7 + seed * 1.7).g * 0.35;
  return n;
}

void main(){
  vec3 dir = normalize(uFwd + uRight * (vNdc.x * uTanHalf * uAspect)
                             + uUp * (vNdc.y * uTanHalf));
  float up = clamp(dir.y, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(up, 0.40));
  col = mix(col, uFog * 0.94, smoothstep(0.0, -0.12, dir.y)); // below horizon

  float cosSun = dot(dir, uSunDir);
  float sunAmt = max(cosSun, 0.0);
  // Warm haze pooled around the sun's azimuth near the horizon.
  vec2 az = normalize(dir.xz + vec2(1e-5));
  vec2 sunAz = normalize(uSunDir.xz);
  float azAmt = pow(max(dot(az, sunAz), 0.0), 3.0) * exp(-max(dir.y, 0.0) * 5.0);
  col += uSunColor * azAmt * 0.22;
  col += uSunColor * (pow(sunAmt, 10.0) * 0.16 + pow(sunAmt, 90.0) * 0.38);
  col += uSunColor * smoothstep(0.99945, 0.99975, cosSun) * 1.7; // disc

  // Distant mountain ridges (far snowy, near darker), hazed into the fog.
  float hFar = 0.010 + 0.115 * pow(ridge(az, 0.37, 0.55), 1.6);
  float mFar = smoothstep(hFar, hFar - 0.004, dir.y);
  if (mFar > 0.001) {
    float shade = 0.82 + 0.36 * texture(uNoise, az * 3.1 + 0.19).b;
    vec3 mcol = mix(uFog, vec3(0.40, 0.51, 0.66) * shade, 0.58);
    float snow = smoothstep(0.050, 0.090, dir.y) * smoothstep(hFar * 0.52, hFar * 0.82, dir.y);
    mcol = mix(mcol, vec3(0.92, 0.95, 1.0), snow * 0.85);
    mcol = mix(mcol, uFog, smoothstep(0.045, 0.0, dir.y) * 0.55);
    col = mix(col, mcol, mFar);
  }
  float hNear = 0.003 + 0.042 * pow(ridge(az, 0.73, 0.95), 1.8);
  float mNear = smoothstep(hNear, hNear - 0.003, dir.y);
  if (mNear > 0.001) {
    float shade = 0.80 + 0.40 * texture(uNoise, az * 4.3 + 0.53).a;
    vec3 mcol = mix(uFog, vec3(0.28, 0.40, 0.48) * shade, 0.66);
    mcol = mix(mcol, uFog, smoothstep(0.030, 0.0, dir.y) * 0.5);
    col = mix(col, mcol, mNear);
  }

  // Layered clouds projected on a high plane, drifting slowly.
  if (dir.y > 0.006) {
    vec2 cuv = (uCamPos.xz + dir.xz * (150.0 / max(dir.y, 0.02))) * 0.00115
             + vec2(uTime * 0.0014, uTime * 0.00055);
    float base = fbmTex(cuv);
    float mask = smoothstep(0.32, 0.62, texture(uNoise, cuv * 0.23 + 0.57).a);
    float cov = smoothstep(0.50, 0.72, base) * (0.25 + 0.75 * mask);
    if (cov > 0.001) {
      float towardSun = fbmTex(cuv + uSunDir.xz * 0.045);
      float lit = clamp(0.38 + (base - towardSun) * 2.4 + dir.y * 0.35, 0.0, 1.0);
      vec3 cloudCol = mix(vec3(0.68, 0.73, 0.82), vec3(1.05, 1.01, 0.96), lit);
      cloudCol += uSunColor * pow(sunAmt, 6.0) * 0.22; // silver lining
      float alpha = cov * 0.90 * smoothstep(0.006, 0.07, dir.y);
      col = mix(col, cloudCol, alpha);
    }
    // Thin stretched cirrus above.
    float cir = texture(uNoise, vec2(cuv.x * 0.35 + cuv.y * 0.9, cuv.y * 2.8) + 0.31).a;
    float cirAmt = smoothstep(0.68, 0.92, cir) * 0.14 * smoothstep(0.04, 0.28, dir.y);
    col = mix(col, vec3(1.0, 0.99, 0.97), cirAmt * (1.0 - cov));
  }

  col = mix(col, uFog, smoothstep(0.055, -0.01, dir.y) * 0.38); // horizon haze
  fragColor = vec4(col, 1.0);
}`;

const TERRAIN_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
uniform mat4 uVP;
out vec3 vWorld;
out vec3 vNormal;
void main(){
  vWorld = aPos;
  vNormal = aNormal;
  gl_Position = uVP * vec4(aPos, 1.0);
}`;

function terrainFs(C) {
  return `#version 300 es
precision highp float;
in vec3 vWorld;
in vec3 vNormal;
out vec4 fragColor;
uniform vec3 uCamPos, uSunDir, uSunColor, uFog;
uniform float uTime, uDensity;
uniform sampler2D uNoise;
${C.GLSL_COMMON}
void main(){
  vec3 N = normalize(vNormal);
  vec3 toCam = uCamPos - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 1e-4);
  vec2 xz = vWorld.xz;
  float gy = vWorld.z;

  vec4 n1 = texture(uNoise, xz * 0.011);            // large patches
  vec4 n2 = texture(uNoise, xz * 0.085 + 0.37);     // mid detail
  vec4 n3 = texture(uNoise, xz * 1.5 + 0.71);      // micro grain
  float detailFade = exp(-dist * 0.014);

  float wPlain  = smoothstep(-78.0, -44.0, gy);
  float wDesert = dwBand(gy, -60.0, -140.0, 18.0);
  float wForest = dwBand(gy, -140.0, -220.0, 18.0);
  float wHills  = dwBand(gy, -220.0, -300.0, 18.0);
  float wBeach  = dwBand(gy, -300.0, -352.0, 18.0) + smoothstep(-336.0, -360.0, gy);
  float wSum = max(wPlain + wDesert + wForest + wHills + wBeach, 1e-4);

  // Zone albedos.
  vec3 grass = mix(vec3(0.10, 0.24, 0.08), vec3(0.27, 0.42, 0.15), n1.r) * (0.9 + 0.2 * n2.r);
  grass = mix(grass, vec3(0.45, 0.42, 0.20), smoothstep(0.66, 0.86, n1.g) * 0.35); // dry patches
  vec3 sand = mix(vec3(0.64, 0.51, 0.34), vec3(0.77, 0.63, 0.43), n2.r);
  float ripple = sin(dot(xz, vec2(0.83, 0.55)) * 5.2 + n2.g * 7.0);
  sand *= 1.0 + ripple * 0.045 * detailFade;                                        // dune ripples
  vec3 forestFloor = mix(vec3(0.09, 0.19, 0.07), vec3(0.24, 0.20, 0.11), smoothstep(0.35, 0.8, n1.b));    // moss / litter
  forestFloor *= 0.85 + 0.3 * n2.b;
  vec3 hillsGrass = mix(vec3(0.13, 0.28, 0.11), vec3(0.32, 0.43, 0.20), n1.a) * (0.9 + 0.2 * n2.a);
  vec3 beachSand = mix(vec3(0.72, 0.62, 0.45), vec3(0.82, 0.73, 0.56), n2.a);

  vec3 albedo = (grass * wPlain + sand * wDesert + forestFloor * wForest
               + hillsGrass * wHills + beachSand * wBeach) / wSum;

  // Rock by slope/height, with sedimentary strata.
  float slope = 1.0 - N.y;
  float rockMix = clamp(smoothstep(0.14, 0.34, slope) + smoothstep(12.0, 20.0, vWorld.y) * 0.65, 0.0, 1.0);
  float strata = 0.5 + 0.5 * sin(vWorld.y * 1.9 + n2.r * 4.0);
  vec3 rock = mix(vec3(0.31, 0.29, 0.27), vec3(0.50, 0.47, 0.43), strata * 0.6 + n2.g * 0.4);
  albedo = mix(albedo, rock, rockMix);
  // Snow on high, gentle ground (valley walls / horizon peaks).
  float snow = smoothstep(30.0, 38.0, vWorld.y + n1.r * 4.0) * smoothstep(0.34, 0.12, slope);
  albedo = mix(albedo, vec3(0.86, 0.90, 0.97), snow * 0.9);

  // River: wet dark bed, damp banks, and a faint worn path along the bank.
  float dRiver = abs(vWorld.x - dwRiverX(gy));
  float wet = smoothstep(4.35, 3.4, dRiver);
  vec3 bed = mix(vec3(0.27, 0.24, 0.18), vec3(0.38, 0.34, 0.26), n2.b); // wet gravel/mud
  albedo = mix(albedo, bed, wet * 0.85 * (1.0 - 0.88 * clamp(wBeach, 0.0, 1.0)));
  float path = exp(-pow((dRiver - 4.8) / 1.15, 2.0)) * (wPlain + wForest + wHills * 0.7) / wSum;
  albedo = mix(albedo, vec3(0.43, 0.35, 0.23), path * 0.45 * (0.6 + 0.4 * n2.b));
  // Wet sand near the shoreline.
  float wetSand = clamp(wBeach, 0.0, 1.0) * smoothstep(-0.22, -0.55, vWorld.y);
  albedo = mix(albedo, vec3(0.55, 0.46, 0.33), wetSand * 0.7);

  // Underwater ground (river bed + sea floor) seen through the water layer.
  float uwMask = max(smoothstep(4.2, 3.2, dRiver), smoothstep(-340.0, -350.0, gy));
  float depth = ${C.WATER_LEVEL.toFixed(3)} - vWorld.y;
  float uw = smoothstep(-0.28, 0.4, depth) * uwMask; // softens the waterline
  albedo = mix(albedo, vec3(0.15, 0.33, 0.35) * (0.7 + 0.45 * n1.r), uw * 0.78);

  // Micro detail + grass-tip speckle (fades with distance to avoid shimmer).
  albedo *= 0.93 + 0.14 * mix(0.5, n3.r, detailFade);
  float tips = step(0.79, n3.g) * clamp(wPlain + wForest, 0.0, 1.0) * detailFade;
  albedo += tips * vec3(0.03, 0.05, 0.015);

  // Lighting: wrap diffuse + hemisphere ambient.
  float wrap = clamp((dot(N, uSunDir) + 0.45) / 1.45, 0.0, 1.0);
  wrap = wrap * wrap * (3.0 - 2.0 * wrap);
  vec3 hemi = mix(vec3(0.34, 0.31, 0.26), vec3(0.54, 0.64, 0.78), N.y * 0.5 + 0.5);
  hemi *= 1.0 - 0.28 * clamp(wForest, 0.0, 1.0); // forest shade
  albedo = mix(albedo, vec3(dot(albedo, vec3(0.3333))), 0.08);
  vec3 col = albedo * (hemi * 0.85 + uSunColor * wrap * 0.98);
  col *= 1.0 - 0.14 * wet * smoothstep(0.1, -0.4, vWorld.y); // channel AO

  // Specular: wet ground sheen + faint sand glint.
  vec3 H = normalize(V + uSunDir);
  float specAmt = wet * 0.45 + wetSand * 0.35 + clamp(wDesert + wBeach, 0.0, 1.0) * 0.05;
  col += uSunColor * pow(max(dot(N, H), 0.0), 70.0) * specAmt;

  // Fog (exp2) with warm sun-scatter and low-altitude haze.
  float fogF = 1.0 - exp(-uDensity * uDensity * dist * dist);
  fogF += (1.0 - fogF) * smoothstep(6.0, -2.0, vWorld.y) * smoothstep(40.0, 170.0, dist) * 0.16;
  vec2 sunAz = normalize(uSunDir.xz);
  float scatter = pow(max(dot(normalize(-V.xz + vec2(1e-5)), sunAz), 0.0), 3.0);
  vec3 fogCol = mix(uFog, uSunColor * vec3(1.0, 0.84, 0.68), scatter * 0.30);
  col = mix(col, fogCol, clamp(fogF, 0.0, 1.0));

  fragColor = vec4(col, 1.0);
}`;
}

export function createTerrain(gl, common) {
  const C = common ? { ...DefaultCommon, ...common } : DefaultCommon;
  const noiseTex = makeNoiseTexture(gl, C);
  const skyProg = C.compileProgram(gl, SKY_VS, SKY_FS);
  const terrProg = C.compileProgram(gl, TERRAIN_VS, terrainFs(C));
  const skyU = C.getUniforms(gl, skyProg,
    ['uRight', 'uUp', 'uFwd', 'uCamPos', 'uSunDir', 'uSunColor', 'uZenith', 'uHorizon', 'uFog', 'uTanHalf', 'uAspect', 'uTime', 'uNoise']);
  const terrU = C.getUniforms(gl, terrProg,
    ['uVP', 'uCamPos', 'uSunDir', 'uSunColor', 'uFog', 'uTime', 'uDensity', 'uNoise']);

  // Fullscreen triangle for the sky.
  const skyVao = gl.createVertexArray();
  gl.bindVertexArray(skyVao);
  const skyBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, skyBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  // Terrain grid (rebuilt per quality tier / recenter).
  const terrVao = gl.createVertexArray();
  const vertBuf = gl.createBuffer();
  const idxBuf = gl.createBuffer();
  let tier = -1, gridN = 0, offsets = null, verts = null, heights = null;
  let centerX = Infinity, centerZ = Infinity;

  function buildGrid(t) {
    tier = t;
    const { n, radius } = TIERS[t];
    gridN = n;
    offsets = new Float32Array(n + 1);
    for (let i = 0; i <= n; i++) {
      const s = (i / n) * 2 - 1;
      offsets[i] = Math.sign(s) * Math.pow(Math.abs(s), 1.6) * radius;
    }
    verts = new Float32Array((n + 1) * (n + 1) * 6);
    heights = new Float32Array((n + 1) * (n + 1));
    const idx = new Uint32Array(n * n * 6);
    let k = 0;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
        idx[k++] = a; idx[k++] = c; idx[k++] = b;
        idx[k++] = b; idx[k++] = c; idx[k++] = d;
      }
    }
    gl.bindVertexArray(terrVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertBuf);
    gl.bufferData(gl.ARRAY_BUFFER, verts.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    centerX = Infinity; centerZ = Infinity; // force refill
  }

  function refill(cx, cz) {
    const n = gridN, stride = n + 1;
    for (let j = 0; j <= n; j++) {
      const wz = cz + offsets[j];
      for (let i = 0; i <= n; i++) {
        heights[j * stride + i] = C.terrainHeight(cx + offsets[i], wz);
      }
    }
    for (let j = 0; j <= n; j++) {
      const wz = cz + offsets[j];
      const jm = Math.max(j - 1, 0), jp = Math.min(j + 1, n);
      for (let i = 0; i <= n; i++) {
        const im = Math.max(i - 1, 0), ip = Math.min(i + 1, n);
        const dhdx = (heights[j * stride + ip] - heights[j * stride + im]) / (offsets[ip] - offsets[im]);
        const dhdz = (heights[jp * stride + i] - heights[jm * stride + i]) / (offsets[jp] - offsets[jm]);
        const inv = 1 / Math.hypot(dhdx, 1, dhdz);
        const o = (j * stride + i) * 6;
        verts[o] = cx + offsets[i];
        verts[o + 1] = heights[j * stride + i];
        verts[o + 2] = wz;
        verts[o + 3] = -dhdx * inv;
        verts[o + 4] = inv;
        verts[o + 5] = -dhdz * inv;
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, vertBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts);
    centerX = cx; centerZ = cz;
  }

  const atmo = { fog: [0, 0, 0], zenith: [0, 0, 0], horizon: [0, 0, 0], sun: [0, 0, 0], density: 0 };
  const vp = new Float32Array(16);

  function tierOf(q) {
    if (q === 'low' || q === 0) return 0;
    if (q === 'high' || (typeof q === 'number' && q >= 2)) return 2;
    return 1; // 'medium', 1, undefined, resolution scales in (0,2)
  }

  function draw(ctx) {
    const scene = ctx.scene;
    const camPos = ctx.camPos || [scene[0], C.terrainHeight(scene[0], scene[1]) + 4.4, scene[1] + 8.5];
    const time = ctx.time !== undefined ? ctx.time : (scene ? scene[21] : 0);
    const playerY = scene ? scene[1] : camPos[2];
    C.atmosphereAt(playerY, atmo, time);

    const t = tierOf(ctx.quality);
    if (t !== tier) buildGrid(t);
    // Center the grid a little ahead of the camera, snapped to SNAP metres.
    let fx = -ctx.view[2], fz = -ctx.view[10];
    const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
    const cx = Math.round((camPos[0] + fx * 24) / SNAP) * SNAP;
    const cz = Math.round((camPos[2] + fz * 24) / SNAP) * SNAP;
    if (cx !== centerX || cz !== centerZ) refill(cx, cz);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, noiseTex);

    // --- sky (depth off, drawn first; terrain overdraws it) ---
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(skyProg);
    const v = ctx.view, p = ctx.proj;
    gl.uniform3f(skyU.uRight, v[0], v[4], v[8]);
    gl.uniform3f(skyU.uUp, v[1], v[5], v[9]);
    gl.uniform3f(skyU.uFwd, -v[2], -v[6], -v[10]);
    gl.uniform3f(skyU.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform3fv(skyU.uSunDir, C.SUN_DIR);
    gl.uniform3fv(skyU.uSunColor, atmo.sun);
    gl.uniform3fv(skyU.uZenith, atmo.zenith);
    gl.uniform3fv(skyU.uHorizon, atmo.horizon);
    gl.uniform3fv(skyU.uFog, atmo.fog);
    gl.uniform1f(skyU.uTanHalf, 1 / p[5]);
    gl.uniform1f(skyU.uAspect, p[5] / p[0]);
    gl.uniform1f(skyU.uTime, time);
    gl.uniform1i(skyU.uNoise, 0);
    gl.bindVertexArray(skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // --- terrain ---
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.useProgram(terrProg);
    C.mat4Multiply(vp, ctx.proj, ctx.view);
    gl.uniformMatrix4fv(terrU.uVP, false, vp);
    gl.uniform3f(terrU.uCamPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform3fv(terrU.uSunDir, C.SUN_DIR);
    gl.uniform3fv(terrU.uSunColor, atmo.sun);
    gl.uniform3fv(terrU.uFog, atmo.fog);
    gl.uniform1f(terrU.uTime, time);
    gl.uniform1f(terrU.uDensity, atmo.density);
    gl.uniform1i(terrU.uNoise, 0);
    gl.bindVertexArray(terrVao);
    gl.drawElements(gl.TRIANGLES, gridN * gridN * 6, gl.UNSIGNED_INT, 0);

    gl.bindVertexArray(null);
    gl.disable(gl.CULL_FACE); // leave depth test/mask on, culling off
  }

  function dispose() {
    gl.deleteProgram(skyProg);
    gl.deleteProgram(terrProg);
    gl.deleteTexture(noiseTex);
    gl.deleteBuffer(skyBuf);
    gl.deleteBuffer(vertBuf);
    gl.deleteBuffer(idxBuf);
    gl.deleteVertexArray(skyVao);
    gl.deleteVertexArray(terrVao);
  }

  return { draw, dispose };
}

export default createTerrain;

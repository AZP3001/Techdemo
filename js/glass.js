// 04 Glass — a wall of moving light and type behind frosted glass. The lens (cursor, pen, finger or controller) is clear
// glass: it magnifies the wall, splits its light into colours at the rim, and wipes a window in the frost that slowly
// fogs back up. Wall, frost and lens are drawn on the GPU at full device resolution; the cards on top are liquid glass.
import * as THREE from 'three';
import { makeRenderer, fit, trackPointers, firstContact, reduced, damp, clamp, effect, SURFACES, CAUSTIC } from './common.js';
import { setGain } from './liquidglass.js';

const STAMPS = 16;
const QUAD = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

// Where the lens has been: wiped to 1, fogging back to 0
const FOG = /* glsl */ `
uniform sampler2D uPrev; uniform vec2 uSize; uniform float uFade; uniform int uCount; uniform vec4 uStamps[${STAMPS}];
varying vec2 vUv;
void main(){
  float c = max(texture2D(uPrev, vUv).r - uFade, 0.0);
  vec2 sp = vec2(vUv.x, 1.0 - vUv.y)*uSize;
  for (int i = 0; i < ${STAMPS}; i++) {
    if (i >= uCount) break;
    c = max(c, 1.0 - smoothstep(uStamps[i].z*0.55, uStamps[i].z, length(sp - uStamps[i].xy)));
  }
  gl_FragColor = vec4(c, 0.0, 0.0, 1.0);
}`;

const WALL = /* glsl */ `
uniform sampler2D uFog, uRow0, uRow1, uRow2;
uniform vec2 uRes, uSize, uLens;
uniform vec3 uRowY, uRowH, uRowW, uRowX;
uniform float uOff, uLensR, uTime, uPress, uPx, uLod, uFrost, uGain;
varying vec2 vUv;
${CAUSTIC}
const vec3 INK = vec3(0.063, 0.071, 0.086);
float row(sampler2D t, vec2 sp, float y, float h, float w, float x, float lod){
  float v = (sp.y - y)/h + 0.5;
  return textureLod(t, vec2((sp.x + x)/w, 1.0 - v), lod).a*step(0.0, v)*step(v, 1.0);
}
float words(vec2 sp, float lod){
  return max(max(row(uRow0, sp, uRowY.x, uRowH.x, uRowW.x, uRowX.x, lod), 0.7*row(uRow1, sp, uRowY.y, uRowH.y, uRowW.y, uRowX.y, lod)),
             row(uRow2, sp, uRowY.z, uRowH.z, uRowW.z, uRowX.z, lod));
}
vec3 base(vec2 sp){ return mix(vec3(0.83, 0.865, 0.9), vec3(0.93, 0.945, 0.96), clamp(sp.y/uSize.y, 0.0, 1.0)); }
// The wall seen through frost: soft light, blurred type, a little haze
vec3 frosted(vec2 sp){
  vec3 col = base(sp)*(0.95 + causticK(sp/190.0, uTime*0.4, 0.9, 2.5)*0.22);
  float w = 0.0;
  for (int i = 0; i < 6; i++) { float a = float(i)*2.39996; w += words(sp + vec2(cos(a), sin(a))*(5.0 + float(i)*2.5), uLod + 3.2); }
  return mix(mix(col, INK, w/6.0*0.55), vec3(0.97, 0.975, 0.98), 0.12);
}
// The wall itself, sharp. Each colour channel is sampled at its own position, so lenses can disperse it.
float sharpCh(vec2 sp, float s, float b, float ink){
  return mix(b*(0.95 + causticK(sp*s/190.0, uTime*0.4, 1.8, 7.0)*0.3), ink, words(sp, uLod));
}
vec3 sharp(vec2 r, vec2 g, vec2 b){
  vec3 c = base(g);
  return vec3(sharpCh(r, 1.0, c.r, INK.r), sharpCh(g, 1.007, c.g, INK.g), sharpCh(b, 1.014, c.b, INK.b));
}
void main(){
  vec2 sp = vec2(vUv.x, 1.0 - vUv.y)*uRes + vec2(0.0, uOff); // section CSS px, y down
  float clear = max(1.0 - uFrost, smoothstep(0.0, 1.0, texture2D(uFog, vec2(sp.x/uSize.x, 1.0 - sp.y/uSize.y)).r));
  vec3 col = vec3(0.0);
  if (clear < 0.999) col = frosted(sp);
  if (clear > 0.001) col = mix(col, sharp(sp, sp, sp), clear);

  // the lens throws a soft shadow with a caustic core and a rainbow rim (light from the top left)
  vec2 d = sp - uLens;
  float R = uLensR, r = length(d)/R;
  vec2 q = (d - vec2(0.45, 0.6)*R)/R;
  float qr = length(q);
  col *= 1.0 - 0.24*smoothstep(1.15, 0.25, qr) - 0.12*exp(-pow((r - 1.0)*7.0, 2.0))*step(1.0, r);
  float ct = uTime*0.64;
  col += vec3(causticK(q*2.0, ct, 1.8, 7.0), causticK(q*2.07, ct, 1.8, 7.0), causticK(q*2.14, ct, 1.8, 7.0))*smoothstep(0.85, 0.1, qr)*(0.4 + 0.7*uPress);
  float e = qr - 0.92;
  col += 0.18*vec3(exp(-pow((e + 0.04)*18.0, 2.0)), exp(-pow(e*18.0, 2.0)), exp(-pow((e - 0.04)*18.0, 2.0)));

  // the lens: a clear glass dome. It magnifies the centre, gathers a wider view into the rim, and bends each
  // wavelength a little differently there. The rim is anti-aliased to one device pixel.
  float aa = 1.5/(R*uPx);
  if (r < 1.0 + aa) {
    float k = 1.0/(1.0 + (0.34 + 0.3*uPress)*uGain);
    float m = mix(k, 1.0 + 0.32*uGain, r*r*r);
    float spread = 0.035*uGain*r*r;
    vec3 lc = sharp(uLens + d*m*(1.0 - spread), uLens + d*m, uLens + d*m*(1.0 + spread));
    vec2 L = normalize(vec2(-0.55, -0.65));
    float lit = dot(d/max(length(d), 1e-3), L), rim = pow(r, 7.0);
    lc = mix(lc, vec3(1.0), rim*(0.2 + 0.5*max(lit, 0.0)));                 // light caught by the rim
    lc *= 1.0 - rim*0.32*max(-lit, 0.0);                                      // and its shaded side
    lc += 0.32*exp(-pow(length(d/R - L*0.52)*3.4, 2.0));                      // soft-box reflection
    lc += 0.55*exp(-pow(length(d/R - L*0.66)*15.0, 2.0));                     // sharp glint
    lc += 0.1*exp(-pow(length(d/R + L*0.45)*3.0, 2.0));                       // light focused inside
    lc += 0.45*exp(-pow((r - 0.985)*R*uPx*0.55, 2.0))*(0.45 + 0.55*max(lit, 0.0)); // crisp edge line
    col = mix(col, lc, 1.0 - smoothstep(1.0 - aa, 1.0, r));
  }
  gl_FragColor = vec4(col, 1.0);
}`;

// One line of giant type that tiles seamlessly sideways: the canvas is exactly one phrase wide.
function rowTexture(text, font, k) {
  const c = document.createElement('canvas'), ctx = c.getContext('2d');
  ctx.font = font.css;
  const w = ctx.measureText(text).width, h = font.size * 1.3;
  c.width = Math.ceil(w * k); c.height = Math.ceil(h * k);
  ctx.scale(c.width / w, k);
  ctx.font = font.css;
  ctx.fillText(text, 0, h * 0.78);
  const t = new THREE.CanvasTexture(c);
  Object.assign(t, { wrapS: THREE.RepeatWrapping, anisotropy: 8 });
  return { t, w, h };
}

export function glass(section) {
  // Cards: tilt toward the pointer, specular sheen follows it, pen pressure pushes the pane in.
  for (const card of section.querySelectorAll('.card')) {
    card.addEventListener('pointermove', e => {
      const r = card.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      card.style.setProperty('--mx', `${x * 100}%`);
      card.style.setProperty('--my', `${y * 100}%`);
      card.style.setProperty('--rx', `${(0.5 - y) * 14}deg`);
      card.style.setProperty('--ry', `${(x - 0.5) * 18}deg`);
      card.style.setProperty('--p', e.buttons ? e.pressure || 0.5 : 0);
    });
    card.addEventListener('pointerdown', e => effect('press', 0.5, e.pointerType)); // pressing into the pane
    card.addEventListener('pointerleave', () => { for (const p of ['--rx', '--ry', '--p']) card.style.removeProperty(p); });
  }

  // Controls: refraction strength for every pane and the lens; frosted vs clear glass
  const range = section.querySelector('#refraction'), frost = section.querySelector('#frost');
  let gain = 1;
  range.addEventListener('input', () => {
    gain = +range.value;
    setGain(gain);
    range.style.setProperty('--fill', `${(range.value / range.max) * 100}%`);
  });
  frost.addEventListener('change', () => document.documentElement.classList.toggle('clear-glass', !frost.checked));

  const canvas = section.querySelector('.glass-light');
  const renderer = makeRenderer(canvas, { antialias: false });
  const camera = new THREE.Camera();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  const scene = new THREE.Scene();
  scene.add(quad);
  const stamps = Array.from({ length: STAMPS }, () => new THREE.Vector4());
  const fogMat = new THREE.ShaderMaterial({
    vertexShader: QUAD, fragmentShader: FOG,
    uniforms: { uPrev: { value: null }, uSize: { value: new THREE.Vector2() }, uFade: { value: 0 }, uCount: { value: 0 }, uStamps: { value: stamps } },
  });
  const u = {
    uFog: { value: null }, uRow0: { value: null }, uRow1: { value: null }, uRow2: { value: null },
    uRes: { value: new THREE.Vector2() }, uSize: { value: new THREE.Vector2() }, uLens: { value: new THREE.Vector2() },
    uRowY: { value: new THREE.Vector3() }, uRowH: { value: new THREE.Vector3() }, uRowW: { value: new THREE.Vector3() }, uRowX: { value: new THREE.Vector3() },
    uOff: { value: 0 }, uLensR: { value: 110 }, uTime: { value: 0 }, uPress: { value: 0 }, uPx: { value: 1 }, uLod: { value: 0 }, uFrost: { value: 1 }, uGain: { value: 1 },
  };
  const wallMat = new THREE.ShaderMaterial({ vertexShader: QUAD, fragmentShader: WALL, uniforms: u });

  let W = 0, H = 0, fogA, fogB, rows = [], texK = 2, dirty = true;
  document.fonts?.ready.then(() => (dirty = true));
  function layout() {
    W = section.clientWidth; H = section.clientHeight;
    const big = { size: clamp(W * 0.16, 80, 240) }, mono = { size: clamp(W * 0.04, 26, 56) };
    big.css = `italic ${big.size}px "Instrument Serif", Georgia, serif`;
    mono.css = `${mono.size}px "JetBrains Mono", ui-monospace, monospace`;
    const specs = [['Refraction — Dispersion — ', big], ['Transmission · Index 1.50 · Abbe 30 · Fresnel · ', mono], ['Caustics — Reflection — ', big]];
    // 2 texels per CSS px, unless that would exceed a texture width every device supports
    const m = document.createElement('canvas').getContext('2d');
    const widest = Math.max(...specs.map(([t, f]) => ((m.font = f.css), m.measureText(t).width)));
    texK = Math.min(2, 4096 / widest);
    rows.forEach(r => r.t.dispose());
    rows = specs.map(([t, f]) => rowTexture(t, f, texK));
    rows.forEach((r, i) => (u[`uRow${i}`].value = r.t));
    u.uRowY.value.set(H * 0.17, H * 0.5, H * 0.83);
    u.uRowH.value.set(rows[0].h, rows[1].h, rows[2].h);
    u.uRowW.value.set(rows[0].w, rows[1].w, rows[2].w);
    fogA?.dispose(); fogB?.dispose();
    const opts = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
    fogA = new THREE.WebGLRenderTarget(Math.ceil(W / 4), Math.ceil(H / 4), opts);
    fogB = fogA.clone();
    fogMat.uniforms.uSize.value.set(W, H);
    u.uSize.value.set(W, H);
  }

  const contacts = trackPointers(section, { surface: SURFACES.glass }); // the lens wiping glass: an even, faint squeak
  let x = 0, y = 0, s = 0, init = false, lx = null, ly = null, seen = -99, hx = 0, hy = 0;
  return {
    frame(t, dt) {
      if (fit(renderer) || dirty || section.clientWidth !== W || section.clientHeight !== H) { layout(); dirty = false; }
      const r = section.getBoundingClientRect(), c = firstContact(contacts);
      // follow the pointer; stay put for a few seconds after it leaves (a lifted finger), then drift on a slow
      // figure-eight through whatever is on screen
      if (c) { seen = t; hx = c.nx * W; hy = c.ny * H; }
      const top = clamp(-r.top, 0, Math.max(0, H - innerHeight)), held = t - seen < 3.5;
      const tx = held ? hx : W * (0.5 + (reduced ? 0.22 : 0.3 * Math.sin(t * 0.31))),
        ty = held ? hy : top + innerHeight * (0.5 + (reduced ? 0.1 : 0.22 * Math.sin(t * 0.62)));
      if (!init) { x = tx; y = ty; init = true; }
      x = damp(x, tx, held ? 14 : 2, dt);
      y = damp(y, ty, held ? 14 : 2, dt);
      s = damp(s, c?.down ? c.pressure : 0, 10, dt);
      const R = clamp(Math.min(W, innerHeight) * 0.15, 80, 135) * (1 + s * 0.15);

      // wipe the frost along the lens' path since the last frame
      let n = 0;
      if (lx !== null) {
        const steps = Math.min(STAMPS, Math.max(1, Math.ceil(Math.hypot(x - lx, y - ly) / (R * 0.25))));
        for (let i = 1; i <= steps; i++) stamps[n++].set(lx + ((x - lx) * i) / steps, ly + ((y - ly) * i) / steps, R * 0.95, 1);
      }
      lx = x; ly = y;
      fogMat.uniforms.uCount.value = n;
      fogMat.uniforms.uFade.value = dt / 3.2; // fogs back up in about three seconds
      fogMat.uniforms.uPrev.value = fogA.texture;
      quad.material = fogMat;
      renderer.setRenderTarget(fogB);
      renderer.render(scene, camera);
      [fogA, fogB] = [fogB, fogA];
      renderer.setRenderTarget(null);

      const px = renderer.getPixelRatio();
      u.uFog.value = fogA.texture;
      u.uRes.value.set(canvas.clientWidth, canvas.clientHeight);
      u.uOff.value = canvas.getBoundingClientRect().top - r.top;
      u.uLens.value.set(x, y);
      u.uLensR.value = R;
      u.uPress.value = s;
      u.uPx.value = px;
      u.uLod.value = Math.max(0, Math.log2(texK / px));
      u.uGain.value = gain;
      u.uFrost.value = damp(u.uFrost.value, frost.checked ? 1 : 0, 6, dt);
      u.uTime.value += dt * (reduced ? 0.1 : 1);
      const shift = clamp(-r.top / innerHeight, -1, 3), drift = reduced ? 0 : u.uTime.value;
      u.uRowX.value.set(drift * 16 + shift * 0.3 * W, -drift * 11 - shift * 0.25 * W, drift * 9 + shift * 0.2 * W);
      quad.material = wallMat;
      renderer.render(scene, camera);
    },
  };
}

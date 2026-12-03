// 02 Liquid — a real liquid made of thousands of particles (MLS-MPM, solved in a worker: js/mpm-worker.js).
// Tilt or shake your phone and it sloshes, because gravity is your phone's gravity; push it around with a finger,
// pen or mouse. Each frame the particles are splatted into a smooth density field, and that field is shaded as clear
// water: it refracts the floor (with dispersion), deepens in colour where it is thick, mirrors a studio softbox,
// draws a meniscus at its edge, throws caustics, and turns white where it moves fast and thin.
import * as THREE from 'three';
import { makeRenderer, fit, trackPointers, reduced, clamp, damp, effect, SURFACES, CAUSTIC } from './common.js';
import { pad, rumble } from './pad.js';

const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const BLOB = 2.2;                         // splat radius, in grid cells
const NORM = 1 / (4 * BLOB * BLOB * 0.476); // makes the field ≈ 1 inside water at rest density (4 particles a cell)

// one soft blob per particle: density, and momentum (for foam)
const SPLAT_V = /* glsl */ `
attribute vec4 state; uniform vec2 uGrid; uniform float uSize; varying vec2 vVel;
void main(){ vVel = state.zw; gl_Position = vec4(state.xy/uGrid*2.0 - 1.0, 0.0, 1.0); gl_PointSize = uSize; }`;
const SPLAT_F = /* glsl */ `
varying vec2 vVel;
void main(){
  float r = length(gl_PointCoord - 0.5)*2.0;
  if (r > 1.0) discard;
  float w = exp(-3.5*r*r)*(1.0 - r)*${NORM.toFixed(5)};
  gl_FragColor = vec4(w, vVel*w, 0.0);
}`;

const VIEW = /* glsl */ `
uniform sampler2D uD, uFloor; uniform vec2 uTexel, uRes; uniform float uTime;
varying vec2 vUv;
${CAUSTIC}
float D(vec2 p){ return texture2D(uD, p).r; }
void main(){
  // a little blur (5 taps) on top of the blobs: a surface, not grains
  vec2 e = uTexel;
  float d = 0.4*D(vUv) + 0.15*(D(vUv + vec2(e.x, 0.0)) + D(vUv - vec2(e.x, 0.0)) + D(vUv + vec2(0.0, e.y)) + D(vUv - vec2(0.0, e.y)));
  vec4 s = texture2D(uD, vUv);
  // slope from the field at three scales (fine edge, body, swell), so single particles never show as bumps
  vec2 g = vec2(0.0);
  for (int i = 1; i <= 3; i++) {
    vec2 k = e*float(i*i + 1);
    g += vec2(D(vUv + vec2(k.x, 0.0)) - D(vUv - vec2(k.x, 0.0)), D(vUv + vec2(0.0, k.y)) - D(vUv - vec2(0.0, k.y)))/float(i*i + 1);
  }
  g *= 0.9*smoothstep(1.5, 0.45, d); // deep inside, the water is still: only its skin bends light
  float mask = smoothstep(0.3, 0.42, d);
  float thick = clamp(d, 0.0, 2.5);
  // the surface bulges at its edges like a meniscus: slope from the field's gradient, steep where it is thin
  vec3 n = normalize(vec3(-g*3.2, 1.0));
  vec2 off = n.xy*(0.018 + 0.012*thick)*vec2(uRes.y/uRes.x, 1.0);
  vec3 dry = texture2D(uFloor, vUv).rgb;
  vec3 seen = vec3(texture2D(uFloor, vUv + off*0.92).r, texture2D(uFloor, vUv + off).g, texture2D(uFloor, vUv + off*1.1).b);
  // light through water: a faint cyan that deepens with thickness (red is absorbed first)
  vec3 col = seen*exp(-thick*vec3(0.34, 0.11, 0.07));
  vec2 fp = (vUv + off)*uRes/170.0;
  col *= 0.93 + 0.22*causticK(fp, uTime*0.5, 1.3, 3.0)*smoothstep(0.4, 1.0, thick);
  col *= 1.0 + clamp(dot(n.xy, vec2(-0.5, 0.7))*1.6, -0.25, 0.4); // slopes facing the light are brighter
  // reflections: fresnel-weighted sky, a softbox streak, a sharp glint
  vec3 r = reflect(vec3(0.0, 0.0, -1.0), n);
  float fres = 0.03 + 0.97*pow(1.0 - n.z, 4.0);
  col = mix(col, vec3(0.93, 0.95, 0.98), clamp(fres*1.3, 0.0, 0.85));
  vec2 rb = r.xy - vec2(-0.3, 0.42);
  col += (1.0 - smoothstep(0.12, 0.2, abs(rb.x)))*(1.0 - smoothstep(0.05, 0.11, abs(rb.y)))*0.5;
  col += pow(max(dot(r, normalize(vec3(-0.4, 0.55, 0.73))), 0.0), 260.0)*1.2;
  // meniscus: a thin dark line where the water meets the floor, the way a real edge catches the light
  col *= 1.0 - 0.22*smoothstep(0.42, 0.33, d)*mask;
  // white water: fast and thin (spray, breaking crests)
  float speed = length(s.gb)/max(s.r, 0.05);
  col = mix(col, vec3(0.97, 0.98, 1.0), smoothstep(1.4, 3.2, speed)*smoothstep(1.2, 0.35, d)*0.85);
  // the water's shadow and focused light on the floor around it
  vec3 outside = dry*(1.0 - 0.07*smoothstep(0.05, 0.3, D(vUv + vec2(-0.004, 0.006))));
  gl_FragColor = vec4(mix(outside, col, mask), 1.0);
}`;

export function liquid(section) {
  const canvas = section.querySelector('canvas');
  const renderer = makeRenderer(canvas, { antialias: false });
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadScene = new THREE.Scene(), splatScene = new THREE.Scene();
  const view = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: VIEW, depthTest: false,
    uniforms: { uD: { value: null }, uFloor: { value: null }, uTexel: { value: new THREE.Vector2() }, uRes: { value: new THREE.Vector2() }, uTime: { value: 0 } } });
  quadScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), view));
  const splat = new THREE.ShaderMaterial({ vertexShader: SPLAT_V, fragmentShader: SPLAT_F, transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    uniforms: { uGrid: { value: new THREE.Vector2(1, 1) }, uSize: { value: 8 } } });
  const geo = new THREE.BufferGeometry();
  const points = new THREE.Points(geo, splat);
  points.frustumCulled = false;
  splatScene.add(points);
  let field = null;

  // the simulation, off the main thread
  const worker = new Worker(new URL('./mpm-worker.js', import.meta.url));
  const coarse = matchMedia('(pointer: coarse)').matches || innerWidth < 820;
  const COUNT = coarse ? 4000 : 7000;
  let gw = 0, gh = 0, n = 0, busy = false, state = null, spare = null, aspect0 = 0, impact = 0, base = 0.1, lastSlam = 0;
  let occ = new Uint16Array(1); // particles per cell, rebuilt each frame: is there water under this finger?
  worker.onmessage = ({ data }) => {
    if (data.count !== undefined) { n = data.count; busy = false; return; }
    busy = false;
    spare = state; state = data.out;
    impact = data.impact;
    geo.setAttribute('state', new THREE.BufferAttribute(state, 4));
    geo.setDrawRange(0, n);
    occ.fill(0);
    for (let p = 0; p < n; p++) occ[(state[p * 4 + 1] | 0) * gw + (state[p * 4] | 0)]++;
  };
  function layout() {
    const w = canvas.clientWidth, h = canvas.clientHeight, a = w / h;
    view.uniforms.uRes.value.set(w, h);
    view.uniforms.uFloor.value?.dispose();
    view.uniforms.uFloor.value = drawFloor(w, h);
    const pr = renderer.getPixelRatio(), fw = Math.round(w * pr * 0.5), fh = Math.round(h * pr * 0.5);
    field?.dispose();
    field = new THREE.WebGLRenderTarget(fw, fh, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
    view.uniforms.uTexel.value.set(1 / fw, 1 / fh);
    if (!aspect0 || Math.abs(a / aspect0 - 1) > 0.15) { // a new tank only when the shape really changes (not for a phone's URL bar)
      aspect0 = a;
      const cells = COUNT * 0.66;
      gw = Math.round(Math.sqrt(cells * a)); gh = Math.round(cells / gw);
      occ = new Uint16Array(gw * gh);
      state = spare = null; busy = true;
      worker.postMessage({ init: { w: gw, h: gh, count: COUNT, fill: 0.4 } });
    }
    splat.uniforms.uGrid.value.set(gw, gh);
    splat.uniforms.uSize.value = (2 * BLOB * fw) / gw;
  }
  const wetAt = (gx, gy) => { let k = 0; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) k += occ[clamp((gy | 0) + j, 0, gh - 1) * gw + clamp((gx | 0) + i, 0, gw - 1)] || 0; return k / 100; };

  // gravity: the phone's own (tilt and shake slosh the water), else arrow keys, the right stick, or a slow rocking
  const G = 0.3, grav = { x: 0, y: -G };
  let motion = null, keys = { x: 0, y: 0 }, idle = 0, shake = 0;
  addEventListener('devicemotion', e => {
    const a = e.accelerationIncludingGravity;
    if (a?.x == null) return;
    const ang = ((screen.orientation?.angle ?? window.orientation ?? 0) * Math.PI) / 180, c = Math.cos(ang), s = Math.sin(ang);
    const x = -a.x, y = -a.y; // gravity is the opposite of what the sensor feels holding the phone up
    motion = { x: (x * c + y * s) / 9.81, y: (-x * s + y * c) / 9.81 };
  });
  section.addEventListener('keydown', e => {
    const k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (k) { keys = { x: k[0], y: k[1] }; e.preventDefault(); }
    if (e.key === ' ') { shake = 1; e.preventDefault(); }
    if (e.key === 'r' || e.key === 'R') { aspect0 = 0; layout(); }
  });
  section.addEventListener('keyup', () => (keys = { x: 0, y: 0 }));

  // hands in the water: each contact stirs and displaces it, and you feel water only where there is water
  const prev = new Map();
  const toGrid = c => [c.nx * gw, (1 - c.ny) * gh];
  const contacts = trackPointers(section, {
    surface: c => { const [x, y] = toGrid(c); return wetAt(x, y) > 0.3 ? SURFACES.water : SURFACES.glass; },
    down: c => {
      if (c.ui) return;
      const [x, y] = toGrid(c), wet = wetAt(x, y);
      effect(wet > 0.3 ? 'plip' : 'press', 0.3 + c.pressure * 0.5, c.type);
    },
  });

  return {
    frame(t, dt) {
      if (fit(renderer) || !field) layout();
      if (!field) return;
      // gravity for this frame
      const auto = !motion && !keys.x && !keys.y && !(pad.orbit === section && (pad.rx || pad.ry));
      idle = contacts.size || !auto ? 0 : idle + dt;
      let tx = 0, ty = -1;
      if (motion) { tx = motion.x; ty = motion.y; }
      else if (keys.x || keys.y) { tx = keys.x * 0.8; ty = -1 + keys.y * 1.4; }
      else if (pad.orbit === section && (pad.rx || pad.ry)) { tx = pad.rx; ty = -1 - pad.ry * 1.4; }
      else if (!reduced && idle > 3) { tx = Math.sin(t * 0.6) * 0.32; } // left alone on a desktop, the tank rocks gently
      if (shake > 0) { ty += 2.2 * shake; tx += Math.sin(t * 40) * shake; shake = Math.max(0, shake - dt * 4); }
      grav.x = damp(grav.x, tx * G, motion ? 30 : 6, dt); grav.y = damp(grav.y, ty * G, motion ? 30 : 6, dt);
      if (pad.orbit === section && pad.hits[3]) shake = 1; // Y: shake the tank

      // pointers → stirring paddles (grid units; velocities per frame)
      const pointers = [];
      for (const c of contacts.values()) {
        const [x, y] = toGrid(c), p = prev.get(c.id);
        prev.set(c.id, { x, y, run: c.run });
        if (!c.down || c.ui || !p || p.run !== c.run) continue;
        const r = clamp(3 + c.pressure * 4 + (c.size || 0) / 6, 3, 9);
        pointers.push({ x, y, vx: clamp((x - p.x) / Math.max(dt * 60, 0.5), -6, 6), vy: clamp((y - p.y) / Math.max(dt * 60, 0.5), -6, 6), r, s: 0.18 + c.pressure * 0.2, push: 0.12 });
      }
      for (const id of prev.keys()) if (!contacts.has(id)) prev.delete(id);
      if (!busy && n) { busy = true; worker.postMessage({ gx: grav.x, gy: grav.y, pointers, buf: spare }, spare ? [spare.buffer] : []); spare = null; }

      // what the walls stopped this frame, felt as the water slams into them
      base = damp(base, Math.min(impact, base * 3), 1.5, dt);
      const slam = impact - base * 1.6;
      if (slam > 0.12 && t - lastSlam > 0.14) {
        lastSlam = t;
        const s = clamp(slam / 1.2, 0, 1), who = pad.connected && pad.orbit === section ? 'gamepad' : motion ? 'touch' : undefined;
        if (who === 'gamepad') rumble(0.2 + s * 0.7, 60 + s * 140);
        else if (who) effect(s > 0.5 ? 'splash' : 'plip', s, who);
      }

      if (!state) return;
      renderer.setRenderTarget(field);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(splatScene, camera);
      renderer.setRenderTarget(null);
      view.uniforms.uD.value = field.texture;
      view.uniforms.uTime.value = t;
      renderer.render(quadScene, camera);
    },
  };
}

// The pool floor: a tiled plate with oversized type, drawn to the viewport so the water bends real letterforms.
function drawFloor(w, h) {
  const k = Math.min(2048 / w, Math.min(devicePixelRatio, 2));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  const ctx = c.getContext('2d');
  ctx.scale(k, k);
  ctx.fillStyle = '#eef0f2'; ctx.fillRect(0, 0, w, h);
  const tile = Math.max(36, Math.min(w, h) / 14);
  ctx.strokeStyle = 'rgba(16,18,22,.13)'; ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = (w % tile) / 2; x < w; x += tile) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
  for (let y = (h % tile) / 2; y < h; y += tile) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
  ctx.stroke();
  const fs = Math.min(h * 0.42, w * 0.3);
  ctx.fillStyle = '#101216';
  ctx.font = `italic ${fs}px "Instrument Serif", Georgia, serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('Liquid', w / 2, h * (w < h ? 0.27 : 0.47));
  ctx.font = `${Math.max(10, tile * 0.24)}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.fillStyle = 'rgba(16,18,22,.55)';
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillText('MLS-MPM · ρ = Σ wᵢⱼ mₚ', tile * 0.6, tile * 1.1);
  ctx.textAlign = 'right';
  ctx.fillText('300 STEPS/S · WORKER', w - tile * 0.6, tile * 1.1);
  const tex = new THREE.CanvasTexture(c);
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

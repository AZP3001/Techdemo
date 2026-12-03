// 05 Ink — a real fluid: stable fluids on the GPU (semi-Lagrangian advection, pressure projection, vorticity
// confinement). Ink mode: pigments absorb light (Beer–Lambert), so colours mix like paint on white.
// Smoke mode: an incense stick burning in a dark room, its smoke lifted by its own buoyancy.
import * as THREE from 'three';
import { makeRenderer, fit, trackPointers, reduced, clamp, effect, SURFACES } from './common.js';
import { pad } from './pad.js';

const VERT = /* glsl */ `
uniform vec2 uTexel;
varying vec2 vUv, vL, vR, vT, vB;
void main(){
  vUv = uv;
  vL = uv - vec2(uTexel.x, 0.0); vR = uv + vec2(uTexel.x, 0.0);
  vT = uv + vec2(0.0, uTexel.y); vB = uv - vec2(0.0, uTexel.y);
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;
const HEAD = 'varying vec2 vUv, vL, vR, vT, vB;\n';
const FRAG = {
  curl: `uniform sampler2D uVel;
    void main(){ gl_FragColor = vec4(0.5*(texture2D(uVel, vR).y - texture2D(uVel, vL).y - texture2D(uVel, vT).x + texture2D(uVel, vB).x), 0.0, 0.0, 1.0); }`,
  // vorticity confinement: puts back the small swirls that numerical diffusion smears away
  vorticity: `uniform sampler2D uVel, uCurl; uniform float uCurlK, uDt;
    void main(){
      float L = texture2D(uCurl, vL).x, R = texture2D(uCurl, vR).x, T = texture2D(uCurl, vT).x, B = texture2D(uCurl, vB).x, C = texture2D(uCurl, vUv).x;
      vec2 f = 0.5*vec2(abs(T) - abs(B), abs(R) - abs(L));
      f = f/(length(f) + 1e-4)*uCurlK*C;
      f.y = -f.y;
      gl_FragColor = vec4(clamp(texture2D(uVel, vUv).xy + f*uDt, -1000.0, 1000.0), 0.0, 1.0);
    }`,
  // walls: velocity reflected at the edges, so nothing flows out of the frame
  divergence: `uniform sampler2D uVel;
    void main(){
      vec2 C = texture2D(uVel, vUv).xy;
      float L = vL.x < 0.0 ? -C.x : texture2D(uVel, vL).x, R = vR.x > 1.0 ? -C.x : texture2D(uVel, vR).x;
      float T = vT.y > 1.0 ? -C.y : texture2D(uVel, vT).y, B = vB.y < 0.0 ? -C.y : texture2D(uVel, vB).y;
      gl_FragColor = vec4(0.5*(R - L + T - B), 0.0, 0.0, 1.0);
    }`,
  scale: `uniform sampler2D uSrc; uniform float uK; void main(){ gl_FragColor = texture2D(uSrc, vUv)*uK; }`,
  pressure: `uniform sampler2D uP, uDiv;
    void main(){ gl_FragColor = vec4(0.25*(texture2D(uP, vL).x + texture2D(uP, vR).x + texture2D(uP, vT).x + texture2D(uP, vB).x - texture2D(uDiv, vUv).x), 0.0, 0.0, 1.0); }`,
  gradient: `uniform sampler2D uP, uVel;
    void main(){ gl_FragColor = vec4(texture2D(uVel, vUv).xy - vec2(texture2D(uP, vR).x - texture2D(uP, vL).x, texture2D(uP, vT).x - texture2D(uP, vB).x), 0.0, 1.0); }`,
  advect: `uniform sampler2D uVel, uSrc; uniform vec2 uSimTexel; uniform float uDt, uKeep;
    void main(){ gl_FragColor = uKeep*texture2D(uSrc, vUv - uDt*texture2D(uVel, vUv).xy*uSimTexel); }`,
  splat: `uniform sampler2D uSrc; uniform vec2 uPoint; uniform vec4 uValue; uniform float uRadius, uAspect;
    void main(){ vec2 p = vUv - uPoint; p.x *= uAspect; gl_FragColor = texture2D(uSrc, vUv) + exp(-dot(p, p)/uRadius)*uValue; }`,
  buoyancy: `uniform sampler2D uVel, uDye; uniform float uDt, uLift;
    void main(){ vec2 v = texture2D(uVel, vUv).xy; v.y += uDt*uLift*texture2D(uDye, vUv).a; gl_FragColor = vec4(v, 0.0, 1.0); }`,
  // Light through the fluid. Ink: paper × transmittance of the pigments. Smoke: light scattered by its density.
  // Both get a little relief from the density gradient, lit from the top left, so they read as volume.
  display: `uniform sampler2D uDye; uniform float uSmoke;
    void main(){
      vec4 d = texture2D(uDye, vUv);
      vec3 n = normalize(vec3(texture2D(uDye, vL).a - texture2D(uDye, vR).a, texture2D(uDye, vB).a - texture2D(uDye, vT).a, 0.25));
      float light = clamp(dot(n, normalize(vec3(-0.5, 0.6, 0.62))), 0.0, 1.0);
      vec3 col;
      if (uSmoke < 0.5) {
        vec3 paper = mix(vec3(0.952, 0.954, 0.948), vec3(0.982, 0.982, 0.976), vUv.y);
        col = paper*exp(-d.rgb*3.6); // dense enough to read on white
        col *= mix(1.0, 0.84 + 0.3*light, clamp(d.a*1.4, 0.0, 1.0));
      } else {
        vec3 room = mix(vec3(0.018, 0.021, 0.028), vec3(0.055, 0.063, 0.078), vUv.y);
        col = mix(room, vec3(0.84, 0.845, 0.86)*(0.4 + 0.7*light), 1.0 - exp(-d.a*1.7));
      }
      gl_FragColor = vec4(col, 1.0);
    }`,
};

// Pigments as absorbance per colour channel: what each one takes out of white light
const INKS = [[0.95, 0.55, 0.12], [0.86, 0.83, 0.8], [0.1, 0.92, 0.62], [0.95, 0.26, 0.5]];

export function fluid(section) {
  const canvas = section.querySelector('canvas');
  const renderer = makeRenderer(canvas, { antialias: false });
  const camera = new THREE.Camera();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  const scene = new THREE.Scene();
  scene.add(quad);
  const simTexel = new THREE.Vector2(), dyeTexel = new THREE.Vector2();
  const M = {};
  for (const [k, frag] of Object.entries(FRAG)) {
    M[k] = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: HEAD + frag, depthTest: false, depthWrite: false,
      uniforms: {
        uTexel: { value: k === 'display' ? dyeTexel : simTexel }, uVel: { value: null }, uCurl: { value: null }, uSrc: { value: null }, uP: { value: null },
        uDiv: { value: null }, uDye: { value: null }, uCurlK: { value: 0 }, uDt: { value: 1 / 60 }, uK: { value: 1 }, uSimTexel: { value: simTexel },
        uKeep: { value: 1 }, uPoint: { value: new THREE.Vector2() }, uValue: { value: new THREE.Vector4() }, uRadius: { value: 0.001 }, uAspect: { value: 1 },
        uLift: { value: 0 }, uSmoke: { value: 0 },
      },
    });
  }
  const opts = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
  const pair = (w, h) => {
    let a = new THREE.WebGLRenderTarget(w, h, opts), b = a.clone();
    return { get r() { return a; }, get w() { return b; }, swap() { [a, b] = [b, a]; }, dispose() { a.dispose(); b.dispose(); } };
  };
  const pass = (m, target) => { quad.material = m; renderer.setRenderTarget(target); renderer.render(scene, camera); };

  let vel, dye, prs, div, curl, aspect = 1, smoke = false;
  function layout() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    aspect = w / h;
    // velocity on a coarse grid (it is smooth), dye at near screen resolution (it carries the detail)
    const s = innerWidth < 700 ? 112 : 140, d = Math.min(innerWidth < 700 ? 512 : 760, Math.round(Math.min(w, h) * Math.min(devicePixelRatio, 2)));
    const size = n => (aspect >= 1 ? [Math.round(n * aspect), n] : [n, Math.round(n / aspect)]);
    const [sw, sh] = size(s), [dw, dh] = size(d);
    // a resize (or a drop in render quality) resamples the fluid into the new buffers instead of wiping it
    const carry = (from, to) => { if (!from) return; M.scale.uniforms.uSrc.value = from.r.texture; M.scale.uniforms.uK.value = 1; pass(M.scale, to.w); to.swap(); };
    const nv = pair(sw, sh), nd = pair(dw, dh);
    carry(vel, nv); carry(dye, nd);
    for (const t of [vel, dye, prs, div, curl]) t?.dispose();
    vel = nv; dye = nd; prs = pair(sw, sh);
    div = new THREE.WebGLRenderTarget(sw, sh, opts); curl = div.clone();
    simTexel.set(1 / sw, 1 / sh); dyeTexel.set(1 / dw, 1 / dh);
    M.splat.uniforms.uAspect.value = aspect;
  }

  function splat(t, x, y, value, radius) {
    const u = M.splat.uniforms;
    u.uSrc.value = t.r.texture; u.uPoint.value.set(x, y); u.uValue.value.set(...value); u.uRadius.value = radius;
    pass(M.splat, t.w); t.swap();
  }
  function step(dt) {
    const U = k => M[k].uniforms;
    U('curl').uVel.value = vel.r.texture; pass(M.curl, curl);
    U('vorticity').uVel.value = vel.r.texture; U('vorticity').uCurl.value = curl.texture;
    U('vorticity').uCurlK.value = smoke ? 26 : 18; U('vorticity').uDt.value = dt;
    pass(M.vorticity, vel.w); vel.swap();
    if (smoke) { U('buoyancy').uVel.value = vel.r.texture; U('buoyancy').uDye.value = dye.r.texture; U('buoyancy').uDt.value = dt; U('buoyancy').uLift.value = 70; pass(M.buoyancy, vel.w); vel.swap(); }
    U('divergence').uVel.value = vel.r.texture; pass(M.divergence, div);
    U('scale').uSrc.value = prs.r.texture; U('scale').uK.value = 0.8; pass(M.scale, prs.w); prs.swap();
    U('pressure').uDiv.value = div.texture;
    for (let i = 0; i < 20; i++) { U('pressure').uP.value = prs.r.texture; pass(M.pressure, prs.w); prs.swap(); }
    U('gradient').uP.value = prs.r.texture; U('gradient').uVel.value = vel.r.texture; pass(M.gradient, vel.w); vel.swap();
    const a = U('advect');
    a.uDt.value = dt;
    a.uVel.value = vel.r.texture; a.uSrc.value = vel.r.texture; a.uKeep.value = smoke ? 0.992 : 0.985; pass(M.advect, vel.w); vel.swap();
    a.uVel.value = vel.r.texture; a.uSrc.value = dye.r.texture; a.uKeep.value = smoke ? 0.994 : 0.9965; pass(M.advect, dye.w); dye.swap();
  }
  function clear() {
    for (const t of [vel, dye, prs]) { M.scale.uniforms.uSrc.value = t.r.texture; M.scale.uniforms.uK.value = 0; pass(M.scale, t.w); t.swap(); }
  }

  // Input: hovering stirs the water, pressing pours ink (pen pressure: more ink, a wider stream)
  let next = 0;
  const contacts = trackPointers(section, { // smoke and ink: silk
    surface: SURFACES.silk,
    down: c => {
      if (c.ui) return; // pressing a button is not pouring ink
      c.ink = INKS[next++ % INKS.length];
      pending.push([c.nx, 1 - c.ny, c.ink, 0.22 + c.pressure * 0.3]); // the first touch lets a drop fall in, even for the briefest tap
      effect('plip', 0.3 + c.pressure * 0.5, c.type);
    },
  });
  const last = new Map();
  const drip = (x, y, ink, amount) => splat(dye, x, y, [ink[0] * amount, ink[1] * amount, ink[2] * amount, amount], 0.0016);
  canvas.addEventListener('keydown', e => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    pending.push([0.25 + Math.random() * 0.5, 0.3 + Math.random() * 0.4, INKS[next++ % INKS.length], 0.6, true]);
  });
  const pending = [];
  section.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => {
    smoke = b.dataset.mode === 'smoke';
    section.querySelectorAll('[data-mode]').forEach(o => o.setAttribute('aria-pressed', o === b));
    section.classList.toggle('dark', smoke);
    M.display.uniforms.uSmoke.value = smoke ? 1 : 0;
    wipe = true;
  }));
  section.querySelector('[data-clear]')?.addEventListener('click', () => (wipe = true));
  let dirty = true, wipe = false;

  return {
    frame(t, dt) {
      if (fit(renderer) || dirty) { layout(); dirty = false; }
      if (wipe) { clear(); wipe = false; }
      for (const c of contacts.values()) {
        if (c.ui) continue;
        const x = c.nx, y = 1 - c.ny, p = last.get(c.id);
        if (p && p.run === c.run) {
          const dx = x - p.x, dy = y - p.y, dist = Math.hypot(dx * aspect, dy), push = c.down ? 0.8 + c.pressure : 0.45;
          if (dist > 1e-4) {
            const n = Math.min(4, Math.ceil(dist / 0.02));
            for (let i = 1; i <= n; i++) {
              const sx = p.x + (dx * i) / n, sy = p.y + (dy * i) / n;
              splat(vel, sx, sy, [dx * 5200 * push, dy * 5200 * push, 0, 0], 0.0007 + (c.down ? c.pressure * 0.001 : 0));
              if (c.down && c.ink && !smoke) drip(sx, sy, c.ink, (0.012 + Math.min(dist * 2, 0.06)) * (0.6 + c.pressure) / n);
              if (c.down && smoke) splat(dye, sx, sy, [0, 0, 0, 0.12 / n], 0.0009);
            }
          }
        }
        last.set(c.id, { x, y, run: c.run });
      }
      for (const id of last.keys()) if (!contacts.has(id)) last.delete(id);
      // controller: the right stick sends a current through the water from the cursor
      if (pad.orbit === section && (pad.rx || pad.ry)) {
        const r = section.getBoundingClientRect();
        splat(vel, (pad.x - r.left) / r.width, 1 - (pad.y - r.top) / r.height, [pad.rx * 300, -pad.ry * 300, 0, 0], 0.003);
      }
      while (pending.length) {
        const [x, y, ink, amount, swirl] = pending.pop();
        if (smoke) splat(dye, x, y, [0, 0, 0, amount], 0.0016);
        else drip(x, y, ink, amount);
        if (swirl) splat(vel, x, y, [(Math.random() - 0.5) * 400, (Math.random() - 0.5) * 400, 0, 0], 0.004);
      }
      // the incense stick: a thin, wavering column of smoke from the bottom of the room
      if (smoke && !reduced) {
        const x = 0.5 + Math.sin(t * 0.7) * 0.012 + Math.sin(t * 2.3) * 0.004;
        splat(dye, x, 0.06, [0, 0, 0, 0.11 * Math.min(dt * 60, 4)], 0.00009); // same smoke per second at any frame rate
        splat(vel, x, 0.06, [Math.sin(t * 1.9) * 18, 120, 0, 0], 0.00012);
      }
      const steps = clamp(Math.round(dt * 60), 1, 2);
      for (let i = 0; i < steps; i++) step(1 / 60);
      M.display.uniforms.uDye.value = dye.r.texture;
      pass(M.display, null);
    },
  };
}

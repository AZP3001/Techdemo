// 02 Liquid — a wave equation solved on the GPU; the surface refracts (with dispersion) and focuses light.
import * as THREE from 'three';
import { makeRenderer, fit, trackPointers, reduced, clamp, effect, SURFACES, CAUSTIC } from './common.js';

const MAX_DROPS = 24;
const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

const SIM = /* glsl */ `
uniform sampler2D uPrev; uniform vec2 uTexel; uniform float uAspect; uniform int uCount;
uniform vec4 uDrops[${MAX_DROPS}]; // xy uv, z radius (in uv.y units), w strength
varying vec2 vUv;
void main(){
  vec4 s = texture2D(uPrev, vUv);
  float avg = 0.25*(texture2D(uPrev, vUv + vec2(uTexel.x, 0.0)).r + texture2D(uPrev, vUv - vec2(uTexel.x, 0.0)).r
                  + texture2D(uPrev, vUv + vec2(0.0, uTexel.y)).r + texture2D(uPrev, vUv - vec2(0.0, uTexel.y)).r);
  s.g += (avg - s.r)*2.0;   // velocity pulled toward neighbours
  s.g *= 0.993;             // viscosity
  s.r += s.g;
  s.r *= 0.9995;
  for (int i = 0; i < ${MAX_DROPS}; i++) {
    if (i >= uCount) break;
    vec4 d = uDrops[i];
    float r = length((vUv - d.xy)*vec2(uAspect, 1.0))/d.z;
    if (r < 1.0) s.r += d.w*(0.5 + 0.5*cos(r*3.14159265));
  }
  gl_FragColor = s;
}`;

// Slopes and curvature per simulation cell. Stored in their own texture so the view can interpolate them:
// smooth shading at any zoom, no faceting between cells.
const NORMALS = /* glsl */ `
uniform sampler2D uH; uniform vec2 uTexel;
varying vec2 vUv;
float H(vec2 p){ return texture2D(uH, p).r; }
void main(){
  float h = H(vUv), hl = H(vUv - vec2(uTexel.x, 0.0)), hr = H(vUv + vec2(uTexel.x, 0.0));
  float hd = H(vUv - vec2(0.0, uTexel.y)), hu = H(vUv + vec2(0.0, uTexel.y));
  gl_FragColor = vec4(hr - hl, hu - hd, hl + hr + hd + hu - 4.0*h, h);
}`;

const VIEW = /* glsl */ `
uniform sampler2D uN, uFloor; uniform vec2 uRes; uniform float uTime, uAmbient, uAspect;
varying vec2 vUv;
${CAUSTIC}
void main(){
  vec4 s = texture2D(uN, vUv);
  vec2 g = s.xy;
  float lap = s.z;
  vec2 q = vUv*vec2(uAspect, 1.0)*7.0; // faint ambient swell so the surface is never dead flat
  g += uAmbient*0.0035*vec2(sin(q.x*1.3 + uTime*0.9) + sin(q.y*0.7 + q.x*0.4 - uTime*0.6),
                            cos(q.y*1.1 - uTime*0.8) + cos(q.x*0.6 - q.y*0.5 + uTime*0.5));
  vec3 n = normalize(vec3(-g*17.0, 1.0));

  // refraction, one sample per channel: shorter wavelengths bend further (dispersion)
  vec2 o = n.xy*vec2(1.0/uAspect, 1.0)*0.06;
  vec3 col = vec3(texture2D(uFloor, vUv + o*0.90).r, texture2D(uFloor, vUv + o).g, texture2D(uFloor, vUv + o*1.12).b);

  // caustics: sunlight netted on the pool floor (bent along with it), and ripples focusing light as they pass
  vec2 fp = (vUv + o)*uRes/230.0;
  col *= 0.95 + 0.16*causticK(fp, uTime*0.4, 1.2, 3.0);
  col *= 1.0 + clamp(-lap*80.0, -0.3, 0.75);
  col *= vec3(0.935, 0.975, 1.0); // water swallows a little red
  vec2 edge = min(vUv, 1.0 - vUv)*vec2(uAspect, 1.0);
  col *= mix(0.9, 1.0, smoothstep(0.0, 0.32, min(edge.x, edge.y))); // deeper toward the walls

  // reflection: Fresnel-weighted soft sky and a sharp sun glint
  vec3 r = reflect(vec3(0.0, 0.0, -1.0), n);
  float fres = 0.02 + 0.98*pow(1.0 - n.z, 5.0);
  col = mix(col, mix(vec3(0.62, 0.68, 0.76), vec3(0.98, 0.99, 1.0), smoothstep(-0.4, 0.6, r.y)), clamp(fres*1.6, 0.0, 1.0));
  vec3 l = normalize(vec3(-0.35, 0.5, 0.79));
  float sd = max(dot(r, l), 0.0);
  col += pow(sd, 900.0)*1.6 + pow(sd, 90.0)*0.12;
  // a studio softbox mirrored in the slopes of every ripple: the bright streaks real water shows indoors
  vec2 rb = r.xy - vec2(-0.22, 0.3);
  float box = (1.0 - smoothstep(0.1, 0.16, abs(rb.x)))*(1.0 - smoothstep(0.05, 0.1, abs(rb.y)));
  col += box*0.38;
  gl_FragColor = vec4(col, 1.0);
}`;

export function liquid(section) {
  const canvas = section.querySelector('canvas');
  const renderer = makeRenderer(canvas, { antialias: false });
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  const scene = new THREE.Scene();
  scene.add(quad);

  const drops = Array.from({ length: MAX_DROPS }, () => new THREE.Vector4());
  const sim = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: SIM,
    uniforms: { uPrev: { value: null }, uTexel: { value: new THREE.Vector2() }, uAspect: { value: 1 }, uCount: { value: 0 }, uDrops: { value: drops } },
  });
  const normals = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: NORMALS, uniforms: { uH: { value: null }, uTexel: sim.uniforms.uTexel } });
  const view = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: VIEW,
    uniforms: { uN: { value: null }, uFloor: { value: null }, uRes: { value: new THREE.Vector2() }, uTime: { value: 0 }, uAmbient: { value: 1 }, uAspect: { value: 1 } },
  });

  let a, b, nrm, aspect = 1;
  function layout() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    aspect = w / h;
    // one simulation cell per ~2.5 CSS px: ripples travel at a speed that feels physical on any screen
    const sw = Math.min(760, Math.ceil(w / 2.5)), sh = Math.max(2, Math.round(sw / aspect));
    a?.dispose(); b?.dispose(); nrm?.dispose();
    const opts = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
    a = new THREE.WebGLRenderTarget(sw, sh, opts);
    b = new THREE.WebGLRenderTarget(sw, sh, opts);
    nrm = new THREE.WebGLRenderTarget(sw, sh, opts);
    sim.uniforms.uTexel.value.set(1 / sw, 1 / sh);
    sim.uniforms.uAspect.value = view.uniforms.uAspect.value = aspect;
    view.uniforms.uRes.value.set(w, h);
    view.uniforms.uFloor.value?.dispose();
    view.uniforms.uFloor.value = drawFloor(w, h);
  }
  let dirty = true;
  document.fonts?.ready.then(() => (dirty = true));

  // queue of drops for the next simulation step
  let count = 0;
  const addDrop = (x, y, radius, strength) => { if (count < MAX_DROPS) drops[count++].set(x, 1 - y, radius, strength); };
  const splash = c => {
    if (c.ui) return;
    addDrop(c.nx, c.ny, clamp(0.025 + c.size / canvas.clientHeight, 0.025, 0.08), -(0.35 + c.pressure * 0.9));
    const s = Math.min(1, 0.15 + c.pressure * 0.6 + c.size / 60);
    effect(s > 0.6 ? 'splash' : 'plip', s, c.type);
  };
  const contacts = trackPointers(section, { surface: SURFACES.water, down: splash });
  const last = new Map();
  canvas.addEventListener('keydown', e => {
    if (e.key === ' ' || e.key === 'Enter') { rain = 1.2; e.preventDefault(); }
  });
  let rain = 0, idle = 0;

  return {
    frame(t, dt) {
      if (fit(renderer) || dirty) { layout(); dirty = false; }
      // wakes: interpolate along each contact's path since the last frame so fast strokes stay continuous
      for (const c of contacts.values()) {
        const p = last.get(c.id);
        if (p && p.run === c.run) { // a pen lifted and set down elsewhere starts a new run: no wake joins the two
          const dx = (c.nx - p.x) * aspect, dy = c.ny - p.y, dist = Math.hypot(dx, dy);
          const steps = Math.min(6, Math.ceil(dist / 0.012));
          const s = Math.min(dist * (c.down ? 7 : 3.5), c.down ? 0.5 : 0.12) * (c.down ? 0.6 + c.pressure : 1) / Math.max(steps, 1);
          for (let i = 1; i <= steps; i++) addDrop(p.x + (c.nx - p.x) * (i / steps), p.y + (c.ny - p.y) * (i / steps), c.down ? 0.022 : 0.016, -s);
        }
        last.set(c.id, { x: c.nx, y: c.ny, run: c.run });
      }
      for (const id of last.keys()) if (!contacts.has(id)) last.delete(id);

      // rain when nobody is touching (or on Space)
      idle = contacts.size ? 0 : idle + dt;
      rain = Math.max(0, rain - dt);
      const asked = rain > 0 && Math.random() < 0.5;
      if (asked || (!reduced && idle > 3 && Math.random() < dt * 1.6)) {
        const s = Math.random();
        if (asked) effect('drip', 0.25 + s * 0.6, undefined, true); // rain you asked for ticks as each drop lands (idle rain stays quiet)
        addDrop(Math.random(), Math.random(), 0.01 + s * 0.02, -(0.15 + s * 0.3));
      }

      // 2 steps at 60 Hz, scaled so 120 Hz screens don't run the water faster
      const steps = clamp(Math.round(dt * 120), 1, 4);
      renderer.setRenderTarget(null);
      quad.material = sim;
      for (let i = 0; i < steps; i++) {
        sim.uniforms.uCount.value = i === 0 ? count : 0;
        sim.uniforms.uPrev.value = a.texture;
        renderer.setRenderTarget(b);
        renderer.render(scene, camera);
        [a, b] = [b, a];
      }
      count = 0;
      quad.material = normals;
      normals.uniforms.uH.value = a.texture;
      renderer.setRenderTarget(nrm);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      quad.material = view;
      view.uniforms.uN.value = nrm.texture;
      view.uniforms.uTime.value = t;
      view.uniforms.uAmbient.value = reduced ? 0 : 1;
      renderer.render(scene, camera);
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
  ctx.fillText('∂²h/∂t² = c²∇²h', tile * 0.6, tile * 1.1);
  ctx.textAlign = 'right';
  ctx.fillText('HALF-FLOAT · 120 STEPS/S', w - tile * 0.6, tile * 1.1);
  const tex = new THREE.CanvasTexture(c);
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

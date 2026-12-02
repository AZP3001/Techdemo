// 04 Glass — liquid-glass cards that tilt and catch light under the pointer, a lens that refracts the live page and
// throws a caustic shadow onto a wall of moving light, and controls that change every pane on the page.
import * as THREE from 'three';
import { makeRenderer, fit, trackPointers, firstContact, reduced, damp, clamp, CAUSTIC } from './common.js';
import { liquidGlass, setGain, refractive } from './liquidglass.js';

const LIGHT = /* glsl */ `
uniform vec2 uRes, uLens; uniform float uLensR, uTime, uPress;
varying vec2 vUv;
${CAUSTIC}
void main(){
  vec2 px = vec2(vUv.x, 1.0 - vUv.y)*uRes; // CSS px, y down
  vec2 p = px/190.0;
  float t = uTime*0.4;
  vec3 c = vec3(caustic(p, t), caustic(p*1.007, t), caustic(p*1.014, t)); // each wavelength lands a little apart
  vec3 col = mix(vec3(0.83, 0.865, 0.9), vec3(0.93, 0.945, 0.96), vUv.y)*(0.95 + c*0.3);
  // the lens, lit from the top left: shadow, focused caustic core, rainbow at the rim
  vec2 d = (px - uLens - vec2(0.45, 0.6)*uLensR)/uLensR;
  float r = length(d);
  col *= 1.0 - 0.26*smoothstep(1.15, 0.25, r);
  vec3 f = vec3(caustic(d*2.0, t*1.6), caustic(d*2.07, t*1.6), caustic(d*2.14, t*1.6));
  col += f*smoothstep(0.85, 0.1, r)*(0.4 + 0.7*uPress);
  float e = r - 0.92;
  col += 0.2*vec3(exp(-pow((e + 0.04)*18.0, 2.0)), exp(-pow(e*18.0, 2.0)), exp(-pow((e - 0.04)*18.0, 2.0)));
  gl_FragColor = vec4(col, 1.0);
}`;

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
    card.addEventListener('pointerleave', () => { for (const p of ['--rx', '--ry', '--p']) card.style.removeProperty(p); });
  }

  // Controls: refraction strength for every pane on the page, frosted vs clear glass
  const range = section.querySelector('#refraction'), frost = section.querySelector('#frost');
  range.closest('label').hidden = !refractive;
  range.addEventListener('input', () => {
    setGain(+range.value);
    range.style.setProperty('--fill', `${(range.value / range.max) * 100}%`);
  });
  frost.addEventListener('change', () => document.documentElement.classList.toggle('clear-glass', !frost.checked));

  const lens = section.querySelector('.lens');
  const bend = liquidGlass(lens, { bevel: Infinity, strength: 70 });

  // Wall of light behind everything, rendered at half resolution: it is soft, and mostly seen through frosted glass
  const canvas = section.querySelector('.glass-light');
  const renderer = makeRenderer(canvas, { antialias: false });
  const u = { uRes: { value: new THREE.Vector2() }, uLens: { value: new THREE.Vector2() }, uLensR: { value: 110 }, uTime: { value: 0 }, uPress: { value: 0 } };
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: u, fragmentShader: LIGHT,
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  })));
  const camera = new THREE.Camera();

  const contacts = trackPointers(section);
  let x = 0, y = 0, s = 0, init = false;
  return {
    frame(t, dt) {
      const r = section.getBoundingClientRect(), c = firstContact(contacts);
      // follow the pointer; otherwise drift on a slow figure-eight
      const tx = c ? c.nx * r.width : r.width * (0.5 + (reduced ? 0.2 : 0.3 * Math.sin(t * 0.31))),
        ty = c ? c.ny * r.height : r.height * (0.32 + (reduced ? 0 : 0.12 * Math.sin(t * 0.62)));
      if (!init) { x = tx; y = ty; init = true; }
      x = damp(x, tx, c ? 14 : 2, dt);
      y = damp(y, ty, c ? 14 : 2, dt);
      s = damp(s, c?.down ? c.pressure : 0, 10, dt);
      const half = lens.offsetWidth / 2;
      lens.style.transform = `translate(${x - half}px, ${y - half}px) scale(${1 + s * 0.15})`;
      bend?.(70 + s * 90);
      section.style.setProperty('--shift', clamp(-r.top / innerHeight, -1, 1));

      fit(renderer, null, 0.5);
      u.uRes.value.set(canvas.clientWidth, canvas.clientHeight);
      u.uLens.value.set(x, y);
      u.uLensR.value = half * (1 + s * 0.15);
      u.uPress.value = s;
      u.uTime.value += dt * (reduced ? 0.1 : 1);
      renderer.render(scene, camera);
    },
  };
}

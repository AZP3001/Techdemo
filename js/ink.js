// 06 Input — draw with liquid glass. Every sample the hardware reports (pressure, tilt, twist, contact size,
// coalesced events) shapes a bead of glass that refracts the paper, casts a shadow and focuses light.
// Plus a live readout of pointer and gamepad state.
import * as THREE from 'three';
import { pad } from './pad.js';
import { clamp, makeRenderer, fit } from './common.js';

const deg = Math.PI / 180, LEVELS = 8;

// Pen orientation; derived from tiltX/tiltY where altitude/azimuth aren't exposed.
function orientation(e) {
  if (e.altitudeAngle !== undefined) return { alt: e.altitudeAngle, az: e.azimuthAngle };
  const tx = Math.tan(e.tiltX * deg), ty = Math.tan(e.tiltY * deg), m = Math.hypot(tx, ty);
  return { alt: m ? Math.atan(1 / m) : Math.PI / 2, az: m ? Math.atan2(ty, tx) : 0 };
}

// Bead height profiles at a few peak heights: wide strokes stand taller, like real beads of liquid.
const sprites = Array.from({ length: LEVELS }, (_, i) => {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d'), img = ctx.createImageData(64, 64), peak = 0.3 + (0.7 * i) / (LEVELS - 1);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const dx = (x + 0.5) / 32 - 1, dy = (y + 0.5) / 32 - 1, r2 = dx * dx + dy * dy, o = (y * 64 + x) * 4;
    img.data[o] = img.data[o + 1] = img.data[o + 2] = r2 < 1 ? (1 - r2) * peak * 255 : 0;
    img.data[o + 3] = 255 * clamp((1 - Math.sqrt(r2)) * 32, 0, 1);
  }
  ctx.putImageData(img, 0, 0);
  return c;
});

const GLASS = /* glsl */ `
uniform sampler2D uH, uT; uniform vec2 uRes;
varying vec2 vUv;
float H(vec2 p){ return texture2D(uH, p).r; }
vec3 paper(vec2 px){ // the sketchbook: warm white with a dot grid, refracted below
  float d = smoothstep(1.6, 0.6, length(fract(px/24.0) - 0.5)*24.0);
  return vec3(0.972, 0.975, 0.978) - d*0.12;
}
void main(){
  vec2 e = 1.0/uRes, px = vec2(vUv.x, 1.0 - vUv.y)*uRes;
  float h = H(vUv), hl = H(vUv - vec2(e.x, 0.0)), hr = H(vUv + vec2(e.x, 0.0)), hd = H(vUv - vec2(0.0, e.y)), hu = H(vUv + vec2(0.0, e.y));
  vec3 n = normalize(vec3(-(hr - hl)*9.0, -(hu - hd)*9.0, 1.0));
  float glass = smoothstep(0.0, 0.05, h);
  vec2 o = vec2(n.x, -n.y)*h*30.0; // refraction; red bends least, blue most
  vec3 col = vec3(paper(px + o*0.88).r, paper(px + o).g, paper(px + o*1.14).b);
  // soft shadow toward the bottom right, a caustic core where the bead focuses the light
  float sh = 0.25*(H(vUv + vec2(-4.0, 6.0)*e) + H(vUv + vec2(-6.0, 9.0)*e) + H(vUv + vec2(-9.0, 7.0)*e) + H(vUv + vec2(-5.0, 12.0)*e));
  col *= 1.0 - 0.2*smoothstep(0.0, 0.6, sh)*(1.0 - glass);
  col += 0.22*smoothstep(0.25, 0.8, H(vUv + vec2(-3.0, 4.0)*e))*glass;
  vec4 tn = texture2D(uT, vUv);
  col *= mix(vec3(1.0), tn.rgb, clamp(h*1.8, 0.0, 1.0)*tn.a)*mix(vec3(1.0), vec3(0.93, 0.97, 0.98), h); // glass is faintly green-blue where thick
  // studio reflections: one soft box top left, a darker room elsewhere, and a sharp glint
  vec3 r = reflect(vec3(0.0, 0.0, -1.0), n);
  float box = smoothstep(0.5, 0.95, dot(r, normalize(vec3(-0.5, 0.6, 0.62))));
  col = mix(col, mix(vec3(0.5, 0.53, 0.57), vec3(1.0), box), clamp(pow(1.0 - n.z, 1.4)*1.4, 0.0, 0.7)*glass);
  col += pow(max(dot(r, normalize(vec3(-0.45, 0.55, 0.7))), 0.0), 240.0)*1.3*glass;
  gl_FragColor = vec4(col, 1.0);
}`;

export function ink(section) {
  const canvas = section.querySelector('canvas.ink');
  const cursor = section.querySelector('.ink-cursor');
  const out = Object.fromEntries([...section.querySelectorAll('[data-out]')].map(el => [el.dataset.out, el]));
  const strokes = new Map();
  let last = null, changed = false, fingers = 0, samples = 0, rate = 0, rateT = 0, dirty = true;

  // Offscreen: bead heights (CSS px) and glass tint (half res); the GPU turns them into glass.
  const hc = document.createElement('canvas'), tc = document.createElement('canvas');
  const hx = hc.getContext('2d'), tx = tc.getContext('2d');
  const renderer = makeRenderer(canvas, { antialias: false });
  const u = { uH: { value: null }, uT: { value: null }, uRes: { value: new THREE.Vector2(1, 1) } };
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: u, fragmentShader: GLASS,
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  })));
  const camera = new THREE.Camera();

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || (w === hc.width && h === hc.height)) return;
    const keepH = hc.width ? copy(hc) : null, keepT = tc.width ? copy(tc) : null;
    hc.width = w; hc.height = h; tc.width = Math.ceil(w / 2); tc.height = Math.ceil(h / 2);
    hx.fillStyle = '#000'; hx.fillRect(0, 0, w, h);
    if (keepH) hx.drawImage(keepH, 0, 0);
    if (keepT) tx.drawImage(keepT, 0, 0);
    hx.globalCompositeOperation = 'lighten'; // overlapping stamps keep the highest surface
    for (const k of ['uH', 'uT']) u[k].value?.dispose();
    u.uH.value = new THREE.CanvasTexture(hc);
    u.uT.value = new THREE.CanvasTexture(tc);
    for (const k of ['uH', 'uT']) Object.assign(u[k].value, { minFilter: THREE.LinearFilter, generateMipmaps: false });
    u.uRes.value.set(w, h);
    dirty = true;
  }
  const copy = src => { const c = document.createElement('canvas'); c.width = src.width; c.height = src.height; c.getContext('2d').drawImage(src, 0, 0); return c; };

  // Nib for one sample, in CSS px
  function nib(e, prev) {
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let rx, ry, rot = 0;
    if (e.pointerType === 'pen') {
      const o = orientation(e);
      rx = 1.6 + Math.pow(e.pressure, 1.5) * 12;
      ry = rx * (0.3 + 0.7 * Math.sin(o.alt)); // a tilted pen lays its side down
      rot = o.az + (e.twist || 0) * deg;
    } else if (e.pointerType === 'touch') {
      rx = ry = clamp((e.width || 14) * 0.35, 3, 16) * (e.pressure && e.pressure !== 0.5 ? 0.5 + e.pressure : 1);
    } else if (e.pointerType === 'mouse' && prev) {
      const v = Math.hypot(x - prev.x, y - prev.y) / Math.max(1, e.timeStamp - prev.t); // px per ms
      rx = ry = prev.rx + (clamp(8 - v * 2.4, 2, 8) - prev.rx) * 0.25; // faster stroke, thinner bead
    } else rx = ry = 2 + (e.pressure || 0.5) * 10;
    return { x, y, rx, ry, rot, t: e.timeStamp };
  }

  function segment(s, a, b) {
    const d = Math.hypot(b.x - a.x, b.y - a.y), steps = Math.max(1, Math.ceil(d / Math.max(0.5, Math.min(a.ry, b.ry) * 0.3)));
    if (s.color) tx.fillStyle = s.color;
    for (let i = 1; i <= steps; i++) {
      const f = i / steps, x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f, rx = a.rx + (b.rx - a.rx) * f, ry = a.ry + (b.ry - a.ry) * f;
      const lvl = Math.round(clamp(rx / 14, 0, 1) * (LEVELS - 1)), cs = Math.cos(b.rot), sn = Math.sin(b.rot);
      hx.setTransform(cs, sn, -sn, cs, x, y);
      hx.drawImage(sprites[lvl], -rx, -ry, rx * 2, ry * 2);
      if (s.color) { tx.beginPath(); tx.ellipse(x / 2, y / 2, rx / 2, ry / 2, b.rot, 0, Math.PI * 2); tx.fill(); }
    }
    hx.setTransform(1, 0, 0, 1, 0, 0);
    dirty = true;
  }

  canvas.addEventListener('pointerdown', e => {
    resize();
    if (e.isTrusted) canvas.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') fingers++;
    // clear glass for pens and mice; each finger pours its own tinted glass
    const color = e.pointerType === 'touch' ? `oklch(0.66 0.16 ${(fingers * 67 + 230) % 360})` : e.pointerType === 'gamepad' ? '#4f6ef0' : null;
    const p = nib(e);
    strokes.set(e.pointerId, { color, p });
    segment(strokes.get(e.pointerId), p, p);
    last = e; changed = true;
  });
  canvas.addEventListener('pointermove', e => {
    last = e; changed = true;
    const list = e.getCoalescedEvents?.() || [];
    const evs = list.length ? list : [e];
    samples += evs.length;
    const s = strokes.get(e.pointerId);
    if (s) for (const ev of evs) { const p = nib(ev, s.p); segment(s, s.p, p); s.p = p; }
    // hover preview of the nib (mouse and hovering pens)
    if (e.pointerType !== 'touch') {
      const p = s?.p || nib(e.pointerType === 'pen' ? { ...pick(e), pressure: 0.35 } : e);
      cursor.style.cssText = `opacity:1;width:${p.rx * 2}px;height:${p.ry * 2}px;transform:translate(${p.x}px,${p.y}px) translate(-50%,-50%) rotate(${p.rot}rad)`;
    }
  });
  const end = e => { strokes.delete(e.pointerId); if (e.pointerType === 'touch') fingers = Math.max(0, fingers - 1); last = e; changed = true; };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => (cursor.style.opacity = 0));
  section.querySelector('.clear').addEventListener('click', () => {
    hx.globalCompositeOperation = 'source-over';
    hx.fillStyle = '#000'; hx.fillRect(0, 0, hc.width, hc.height);
    hx.globalCompositeOperation = 'lighten';
    tx.clearRect(0, 0, tc.width, tc.height);
    dirty = true;
  });

  const pick = e => ({ pointerType: e.pointerType, clientX: e.clientX, clientY: e.clientY, tiltX: e.tiltX, tiltY: e.tiltY, twist: e.twist, altitudeAngle: e.altitudeAngle, azimuthAngle: e.azimuthAngle, timeStamp: e.timeStamp });

  // Gamepad view, built for whatever layout the connected pad reports
  const gpView = section.querySelector('.gp');
  let gpBuilt = '';

  return {
    frame(t) {
      resize();
      fit(renderer);
      if (dirty) { u.uH.value.needsUpdate = u.uT.value.needsUpdate = true; dirty = false; }
      renderer.render(scene, camera);

      if (t - rateT >= 1) { rate = samples; samples = 0; rateT = t; changed = true; }
      if (changed && last) {
        changed = false;
        const o = orientation(last);
        out.type.textContent = last.pointerType || '—';
        out.pressure.textContent = last.pressure.toFixed(3);
        out.pressure.parentElement.style.setProperty('--v', last.pressure);
        out.tilt.textContent = `${last.tiltX ?? 0}° / ${last.tiltY ?? 0}°`;
        out.angles.textContent = `${(o.alt / deg).toFixed(0)}° / ${(((o.az / deg) + 360) % 360).toFixed(0)}°`;
        out.twist.textContent = `${last.twist ?? 0}°`;
        out.tangential.textContent = (last.tangentialPressure ?? 0).toFixed(2);
        out.contact.textContent = `${(last.width ?? 1).toFixed(1)} × ${(last.height ?? 1).toFixed(1)} px`;
        out.active.textContent = strokes.size;
        out.rate.textContent = `${rate} /s`;
        out.id.textContent = `#${last.pointerId}${last.isPrimary ? ' · primary' : ''}`;
      }
      const gp = pad.gp;
      out.gamepad.textContent = gp ? gp.id.replace(/\s*\(.*\)\s*/g, ' ').trim().slice(0, 48) : 'Press any button on a controller';
      gpView.hidden = !gp;
      if (!gp) return;
      const sig = gp.axes.length + ':' + gp.buttons.length;
      if (sig !== gpBuilt) {
        gpBuilt = sig;
        gpView.innerHTML = `<div class="gp-axes">${gp.axes.map((_, i) => `<span><i></i><b>A${i}</b></span>`).join('')}</div>` +
          `<div class="gp-buttons">${gp.buttons.map((_, i) => `<i title="Button ${i}">${i}</i>`).join('')}</div>`;
      }
      gpView.querySelectorAll('.gp-axes i').forEach((el, i) => el.style.setProperty('--v', gp.axes[i]));
      gpView.querySelectorAll('.gp-buttons i').forEach((el, i) => el.style.setProperty('--v', gp.buttons[i].value));
    },
  };
}

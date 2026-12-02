// 06 Input — draw with liquid glass. Every sample the hardware reports (pressure, tilt, twist, contact size,
// coalesced events) shapes a bead of glass that refracts the paper, casts a shadow and focuses light.
// Plus a live readout of pointer and gamepad state.
import * as THREE from 'three';
import { pad } from './pad.js';
import { clamp, damp, makeRenderer, fit, studioEnv, effect, feel, endFeel, SURFACES } from './common.js';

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

// The eraser: a soft-edged disc, so rubbed-out glass slopes away instead of breaking off in a cliff
const rubber = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d'), g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, '#000'); g.addColorStop(0.72, '#000'); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
  return c;
})();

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
  // Sobel slope over a 3×3 neighbourhood: smooth, round-looking beads instead of stair-stepped shading
  float h = H(vUv);
  float a = H(vUv + vec2(-e.x, e.y)), b = H(vUv + vec2(0.0, e.y)), c = H(vUv + e);
  float d = H(vUv - vec2(e.x, 0.0)), f = H(vUv + vec2(e.x, 0.0));
  float g0 = H(vUv - e), i0 = H(vUv - vec2(0.0, e.y)), j0 = H(vUv + vec2(e.x, -e.y));
  vec2 grad = vec2(c + 2.0*f + j0 - a - 2.0*d - g0, a + 2.0*b + c - g0 - 2.0*i0 - j0)*0.25;
  vec3 n = normalize(vec3(-grad*9.0, 1.0));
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
  const K = Math.min(devicePixelRatio, 2); // height map texels per CSS px: crisp bead edges on sharp screens
  let cw = 0, ch = 0;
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
    if (!w || (w === cw && h === ch)) return;
    cw = w; ch = h;
    const keepH = hc.width ? copy(hc) : null, keepT = tc.width ? copy(tc) : null;
    hc.width = Math.round(w * K); hc.height = Math.round(h * K); tc.width = Math.ceil(w / 2); tc.height = Math.ceil(h / 2);
    hx.fillStyle = '#000'; hx.fillRect(0, 0, hc.width, hc.height);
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
      hx.setTransform(cs * K, sn * K, -sn * K, cs * K, x * K, y * K);
      hx.drawImage(sprites[lvl], -rx, -ry, rx * 2, ry * 2);
      if (s.color) { tx.beginPath(); tx.ellipse(x / 2, y / 2, rx / 2, ry / 2, b.rot, 0, Math.PI * 2); tx.fill(); }
    }
    hx.setTransform(1, 0, 0, 1, 0, 0);
    dirty = true;
  }

  // rub out: flatten the glass and lift its tint (S Pen side button, a pen's eraser end, or the Erase toggle)
  function rub(a, b, pressure) {
    const r = 9 + pressure * 16, d = Math.hypot(b.x - a.x, b.y - a.y), steps = Math.max(1, Math.ceil(d / (r * 0.35)));
    hx.globalCompositeOperation = 'source-over';
    tx.globalCompositeOperation = 'destination-out';
    for (let i = 1; i <= steps; i++) {
      const x = a.x + ((b.x - a.x) * i) / steps, y = a.y + ((b.y - a.y) * i) / steps;
      hx.drawImage(rubber, (x - r) * K, (y - r) * K, r * 2 * K, r * 2 * K);
      tx.drawImage(rubber, (x - r) / 2, (y - r) / 2, r, r);
    }
    hx.globalCompositeOperation = 'lighten';
    tx.globalCompositeOperation = 'source-over';
    dirty = true;
  }
  const eraseBtn = section.querySelector('.erase');
  let eraseMode = false;
  eraseBtn?.addEventListener('click', () => { eraseMode = !eraseMode; eraseBtn.setAttribute('aria-pressed', eraseMode); });
  const erasing = e => eraseMode || (e.pointerType === 'pen' && (e.buttons & 34) !== 0); // 2: barrel button, 32: eraser end

  canvas.addEventListener('pointerdown', e => {
    resize();
    if (e.isTrusted) canvas.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') fingers++;
    // clear glass for pens and mice; each finger pours its own tinted glass
    const color = e.pointerType === 'touch' ? `oklch(0.66 0.16 ${(fingers * 67 + 230) % 360})` : e.pointerType === 'gamepad' ? '#4f6ef0' : null;
    const p = nib(e);
    const erase = erasing(e);
    strokes.set(e.pointerId, { color, p, erase });
    effect(erase ? 'grab' : 'press', 0.2 + e.pressure * 0.6, e.pointerType); // the nib touching down: harder pressed, harder felt
    if (erase) rub(p, p, e.pressure || 0.5); else segment(strokes.get(e.pointerId), p, p);
    last = e; changed = true;
  });
  canvas.addEventListener('pointermove', e => {
    last = e; changed = true;
    const list = e.getCoalescedEvents?.() || [];
    const evs = list.length ? list : [e];
    samples += evs.length;
    const s = strokes.get(e.pointerId);
    // paper under the nib: every coalesced sample counts toward the ridges; the grain bites harder with pressure
    if (s) feel(e.pointerId, evs.reduce((d, ev, i) => d + Math.hypot(ev.clientX - (i ? evs[i - 1].clientX : s.cx ?? ev.clientX), ev.clientY - (i ? evs[i - 1].clientY : s.cy ?? ev.clientY)), 0),
      Math.max(e.timeStamp - (s.ct ?? e.timeStamp - 16), 1), e.pressure || 0.5, s.erase ? SURFACES.rubber : SURFACES.paper, e.pointerType);
    if (s) { s.cx = e.clientX; s.cy = e.clientY; s.ct = e.timeStamp; }
    if (s) for (const ev of evs) {
      const p = nib(ev, s.p);
      if (s.erase) rub(s.p, p, ev.pressure || 0.5); else segment(s, s.p, p);
      s.p = p;
    }
    // hover preview of the nib (mouse and hovering pens)
    if (e.pointerType !== 'touch') {
      const p = s?.p || nib(e.pointerType === 'pen' ? { ...pick(e), pressure: 0.35 } : e);
      const er = erasing(e), size = er ? 18 + (e.pressure || 0.35) * 32 : 0;
      cursor.classList.toggle('erasing', er);
      cursor.style.cssText = `opacity:1;width:${er ? size : p.rx * 2}px;height:${er ? size : p.ry * 2}px;transform:translate(${p.x}px,${p.y}px) translate(-50%,-50%) rotate(${er ? 0 : p.rot}rad)`;
    }
  });
  const end = e => { if (strokes.has(e.pointerId)) effect('release', 0.3 + (last?.pressure || 0) * 0.4, e.pointerType); endFeel(e.pointerId); strokes.delete(e.pointerId); if (e.pointerType === 'touch') fingers = Math.max(0, fingers - 1); last = e; changed = true; };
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

  // The pen itself, in 3D: tilt, direction, twist, pressure and hover exactly as the hardware reports them.
  // Paper is the XZ plane (screen x → +X, screen y → +Z); the nib sits at the origin and the pen's cap points along
  // the reported azimuth (0 = toward 3 o'clock, clockwise). Built only once a pen shows up: no pen, no extra GPU work.
  const penCanvas = section.querySelector('.pen3d'), penNote = section.querySelector('.pen-note');
  let view = null, penSample = null, penAway = false, tilted = false, samplesSeen = 0;
  function buildPen() {
    const pr = makeRenderer(penCanvas, { alpha: true });
    pr.toneMapping = THREE.NeutralToneMapping;
    const ps = new THREE.Scene(), pc = new THREE.PerspectiveCamera(17, 1, 0.1, 40);
    ps.environment = studioEnv(pr);
    // you, looking at the screen from its bottom edge, 35° up; a long lens keeps angles true. Framed so every pose fits:
    // 20° to upright, any direction, lifted (worked out numerically, needs a canvas at least 1.24:1).
    pc.position.set(0, 6.59, 8.26);
    pc.lookAt(0, 0.54, -0.38);
    const flat = m => ((m.rotation.x = -Math.PI / 2), m);
    ps.add(flat(new THREE.Mesh(new THREE.CircleGeometry(1.2, 64), new THREE.MeshStandardMaterial({ color: 0xf1f1ee, roughness: 0.95 }))));
    const grey = new THREE.MeshBasicMaterial({ color: 0x8f959e }), blue = new THREE.MeshBasicMaterial({ color: 0x2343d8 });
    const compass = flat(new THREE.Mesh(new THREE.RingGeometry(1.02, 1.03, 120), grey));
    compass.position.y = 0.002;
    ps.add(compass);
    const top = flat(new THREE.Mesh(new THREE.CircleGeometry(0.035, 24), blue)); // the top of your screen
    top.position.set(0, 0.003, -1.1);
    ps.add(top);
    for (let k = 0; k < 24; k++) { // a compass rose: long ticks every 90°, short every 15°
      const long = k % 6 === 0, tick = flat(new THREE.Mesh(new THREE.PlaneGeometry(long ? 0.12 : 0.05, 0.008), grey)), a = (k / 24) * Math.PI * 2;
      tick.position.set(Math.cos(a) * (1.03 - (long ? 0.06 : 0.025)), 0.002, Math.sin(a) * (1.03 - (long ? 0.06 : 0.025)));
      tick.rotation.z = -a;
      ps.add(tick);
    }
    const shadowPivot = new THREE.Group(), shadow = flat(new THREE.Mesh(new THREE.PlaneGeometry(1, 0.07).translate(0.5, 0, 0), new THREE.MeshBasicMaterial({ color: 0x101216, transparent: true, opacity: 0.16, depthWrite: false })));
    shadow.position.y = 0.003;
    shadowPivot.add(shadow);
    ps.add(shadowPivot);
    const ring = flat(new THREE.Mesh(new THREE.RingGeometry(0.06, 0.085, 48), new THREE.MeshBasicMaterial({ color: 0x2343d8, transparent: true, opacity: 0, depthWrite: false })));
    ring.position.y = 0.004;
    ps.add(ring);
    // protractor arcs: direction measured on the paper from 3 o'clock, tilt measured up from the paper
    const arc = n => { const l = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3)), new THREE.LineBasicMaterial({ color: 0x2343d8, transparent: true, opacity: 0.75 })); l.frustumCulled = false; ps.add(l); return l; };
    const azArc = arc(64), altArc = arc(32);
    const pen = new THREE.Group();
    const body = new THREE.MeshPhysicalMaterial({ color: 0x1b1e24, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.12 });
    const metal = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.16 });
    const part = (geo, mat, y, x = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, 0); pen.add(m); return m; };
    part(new THREE.ConeGeometry(0.078, 0.26, 48).rotateX(Math.PI), new THREE.MeshStandardMaterial({ color: 0xe8e8e4, roughness: 0.55 }), 0.13); // nib cone
    part(new THREE.SphereGeometry(0.014, 16, 12), metal, 0.006);                                   // the tip
    part(new THREE.CylinderGeometry(0.086, 0.086, 1.42, 48), body, 0.26 + 0.71);                   // barrel
    part(new THREE.CylinderGeometry(0.088, 0.088, 0.05, 48), metal, 0.33);                         // grip band
    part(new THREE.CylinderGeometry(0.088, 0.088, 0.03, 48), metal, 1.6);                          // cap band
    part(new THREE.SphereGeometry(0.086, 40, 20, 0, Math.PI * 2, 0, Math.PI / 2), body, 1.68);     // rounded end
    part(new THREE.BoxGeometry(0.03, 0.17, 0.04), metal, 0.6, 0.087);                              // side button: shows the twist
    ps.add(pen);
    return { pr, ps, pc, pen, shadowPivot, shadow, ring, azArc, altArc };
  }
  const Y = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), q = new THREE.Quaternion(), qt = new THREE.Quaternion();
  // The pen is followed anywhere over the page, hovering or drawing, at the raw rate the hardware reports where the
  // browser allows (pointerrawupdate), so the model shows the newest sample every frame.
  const onPen = e => {
    if (e.pointerType !== 'pen') return;
    const o = orientation(e);
    penSample = { alt: o.alt, az: o.az, twist: e.twist || 0, pressure: e.pressure, touching: (e.buttons & 33) !== 0 };
    penAway = e.type === 'pointercancel' || (e.type === 'pointerleave' && !e.relatedTarget); // out of hover range
    tilted ||= Math.abs(o.alt - Math.PI / 2) > 0.01 || !!e.twist;
    samplesSeen++;
    if (view === null) try { view = buildPen(); penCanvas.hidden = false; } catch { view = false; } // no WebGL: stay hidden
    if (e.target !== canvas && section.contains(e.target)) { last = e; changed = true; } // the pad's own handlers cover it
  };
  for (const type of ['pointerrawupdate', 'pointermove', 'pointerdown', 'pointerup', 'pointerover', 'pointerleave', 'pointercancel'])
    addEventListener(type, onPen, { capture: true, passive: true });
  let gpBuilt = '';

  return {
    frame(t, dt = 1 / 60) {
      if (view && penSample) {
        // the pen model: nib at the centre, cap along the reported azimuth, raised by the reported altitude,
        // turned clockwise by the reported twist (seen from the cap). Lifted while hovering, sunk a hair under pressure.
        const { pr, ps, pc, pen, shadowPivot, shadow, ring, azArc, altArc } = view, p = penSample, hover = penAway || !p.touching;
        dir.set(Math.cos(p.alt) * Math.cos(p.az), Math.sin(p.alt), Math.cos(p.alt) * Math.sin(p.az));
        qt.setFromUnitVectors(Y, dir).premultiply(q.setFromAxisAngle(dir, -p.twist * (Math.PI / 180)));
        pen.quaternion.slerp(qt, 1 - Math.exp(-dt * 85)); // ~12 ms: steady, never behind your hand
        pen.position.y = damp(pen.position.y, hover ? (penAway ? 0.2 : 0.12) : -0.02 * p.pressure, 30, dt);
        shadowPivot.rotation.y = -p.az;
        shadow.scale.x = damp(shadow.scale.x, Math.cos(p.alt) * 1.72 + 0.02, 40, dt);
        shadow.material.opacity = hover ? 0.07 : 0.16;
        ring.material.opacity = damp(ring.material.opacity, hover ? 0 : p.pressure * 0.9, 30, dt);
        ring.scale.setScalar(1 + p.pressure * 2.4);
        const az = azArc.geometry.attributes.position, alt = altArc.geometry.attributes.position, A = ((p.az % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        for (let k = 0; k < 64; k++) { const a = (A * k) / 63; az.setXYZ(k, Math.cos(a) * 0.62, 0.005, Math.sin(a) * 0.62); }
        for (let k = 0; k < 32; k++) { const b = (p.alt * k) / 31, r = 0.5; alt.setXYZ(k, Math.cos(b) * Math.cos(p.az) * r, Math.sin(b) * r + pen.position.y, Math.cos(b) * Math.sin(p.az) * r); }
        az.needsUpdate = alt.needsUpdate = true;
        if (penNote) penNote.hidden = tilted || samplesSeen < 60; // after a while, say so if this pen never reports any tilt
        fit(pr, pc);
        pr.render(ps, pc);
      }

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

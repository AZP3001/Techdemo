// Shared helpers for the stages: renderer setup, sizing, studio lighting, unified pointer + touch tracking.
import * as THREE from 'three';
import { setSound, sfx, scrubAt } from './sound.js';

const mq = matchMedia('(prefers-reduced-motion: reduce)');
// Visitor settings, remembered between visits. motion: system | reduce | full; quality: auto | high | battery
export const prefs = { haptics: true, sound: false, quality: 'auto', motion: 'system' };
try { Object.assign(prefs, JSON.parse(localStorage.getItem('techdemo-prefs') || '{}')); } catch {} // storage can be blocked
export let reduced;
const applyMotion = () => {
  reduced = prefs.motion === 'reduce' || (prefs.motion === 'system' && mq.matches);
  document.documentElement.classList.toggle('reduce-motion', reduced);
};
applyMotion();
mq.addEventListener('change', applyMotion);
setSound(prefs.sound, false); // audio itself only starts inside the visitor's next gesture
export function setPref(key, value) {
  prefs[key] = value;
  if (key === 'sound') setSound(value);
  try { localStorage.setItem('techdemo-prefs', JSON.stringify(prefs)); } catch {}
  applyMotion();
}

export const quality = { scale: 1 }; // lowered by the main loop when frames run long
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const damp = (a, b, rate, dt) => a + (b - a) * (1 - Math.exp(-rate * dt));

export function makeRenderer(canvas, opts = {}) {
  // MSAA only where pixels are big enough to need it: at 2x and above it mostly costs memory (many stages, one phone)
  const r = new THREE.WebGLRenderer({ canvas, powerPreference: 'high-performance', ...opts, antialias: opts.antialias !== false && devicePixelRatio < 2 });
  r.outputColorSpace = THREE.SRGBColorSpace;
  return r;
}

// Match the drawing buffer to the canvas' CSS size × DPR × quality. Returns true when it changed.
export function fit(renderer, camera, scale = 1) {
  const c = renderer.domElement;
  const dpr = Math.min(devicePixelRatio, 2) * quality.scale * scale;
  const w = c.clientWidth, h = c.clientHeight;
  if (!w || !h || (Math.floor(w * dpr) === c.width && Math.floor(h * dpr) === c.height)) return false;
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  if (camera?.isPerspectiveCamera) { camera.aspect = w / h; camera.updateProjectionMatrix(); }
  return true;
}

// A photo studio made of soft boxes, baked into a prefiltered environment map: gives glass and chrome
// crisp highlights and dark edges without any image files.
export function studioEnv(renderer) {
  const s = new THREE.Scene();
  s.add(new THREE.Mesh(new THREE.BoxGeometry(24, 24, 24), new THREE.MeshBasicMaterial({ color: 0x4b5058, side: THREE.BackSide })));
  const box = (w, h, pos, power, tint) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(power) }));
    m.position.set(...pos);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  box(14, 3, [0, 10, 1], 5, '#ffffff');    // long overhead strip
  box(2.5, 10, [-10, 1, 4], 4, '#fff1e2'); // warm side strip
  box(2.5, 10, [10, 0, -3], 3.5, '#e4eeff'); // cool side strip
  box(8, 5, [0, 1, 11], 1.6, '#ffffff');   // frontal fill
  box(6, 6, [2, -10, -2], 0.6, '#ffffff'); // floor bounce
  const pm = new THREE.PMREMGenerator(renderer);
  const tex = pm.fromScene(s, 0.03).texture;
  pm.dispose();
  return tex;
}

// One stream of "contacts" for mouse, pen, the gamepad cursor (Pointer Events) and fingers (Touch Events).
// Touch listeners are passive, so the page still scrolls while effects keep following the finger.
// Contact: { id, type, nx, ny (0..1 in el), down, pressure (0..1), size (px radius, touch only), run, ui (started on a control) }
// run changes whenever a contact reappears after a pause (a pen lifted out of range and put down elsewhere):
// anything that joins positions into a stroke must not join across runs.
export function trackPointers(el, { down, up, surface } = {}) { // surface: a SURFACES entry, or a function of the contact
  const contacts = new Map();
  let penActive = false; // pointerdown fires before touchstart; skip the touch twin of a pen
  const put = (id, x, y, props) => {
    const r = el.getBoundingClientRect(), now = performance.now();
    const c = contacts.get(id) || { id, run: 0 };
    if (!c.t || now - c.t > 250) c.run++;
    c.t = now;
    if (props.down && c.px !== undefined && scrollY === c.sy)
      feel(id, Math.hypot(x - c.px, y - c.py), Math.max(now - c.lt, 1), props.pressure || 0.5, typeof surface === 'function' ? surface(c) : surface, props.type);
    c.lt = now;
    if (!props.down || c.px === undefined) c.sy = scrollY; // a drag that scrolls the page is scrolling, not a gesture to tick
    c.px = x; c.py = y;
    Object.assign(c, { nx: (x - r.left) / r.width, ny: (y - r.top) / r.height }, props);
    contacts.set(id, c);
    return c;
  };
  const CONTROLS = 'a, button, input, label, select, textarea';
  const fromPointer = e => ({ type: e.pointerType, down: e.buttons > 0, pressure: e.buttons > 0 ? e.pressure || 0.5 : 0, size: 0, ui: !!e.target.closest?.(CONTROLS) });

  el.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') return;
    if (e.pointerType === 'pen') penActive = true;
    // capture keeps drags alive outside the stage, but must not steal clicks from links and controls inside it
    if (e.isTrusted && !e.target.closest(CONTROLS)) el.setPointerCapture(e.pointerId);
    down?.(put(e.pointerId, e.clientX, e.clientY, fromPointer(e)));
  });
  el.addEventListener('pointermove', e => {
    if (e.pointerType !== 'touch') put(e.pointerId, e.clientX, e.clientY, fromPointer(e));
  });
  const release = e => {
    if (e.pointerType === 'touch') return;
    if (e.pointerType === 'pen') penActive = false;
    const c = contacts.get(e.pointerId);
    if (!c) return;
    c.down = false; c.pressure = 0;
    if (e.pointerType !== 'mouse') effect('release', 0.4, e.pointerType);
    endFeel(e.pointerId);
    up?.(c);
    if (e.pointerType !== 'mouse' || e.type === 'pointercancel') contacts.delete(e.pointerId);
  };
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch' && !contacts.get(e.pointerId)?.down) contacts.delete(e.pointerId); });

  const onTouch = e => {
    for (const t of e.changedTouches) {
      if (t.touchType === 'stylus' || penActive) continue;
      const id = 't' + t.identifier;
      if (e.type === 'touchend' || e.type === 'touchcancel') {
        const c = contacts.get(id);
        if (c) { contacts.delete(id); c.down = false; effect('release', 0.4); endFeel(id); up?.(c); }
        continue;
      }
      if (e.type === 'touchstart') contacts.delete(id); // a fresh finger starts a fresh drag
      const c = put(id, t.clientX, t.clientY, {
        type: 'touch', down: true, ui: !!t.target.closest?.(CONTROLS),
        pressure: t.force > 0 ? t.force : 0.5,
        size: Math.max(t.radiusX || 0, t.radiusY || 0),
      });
      if (e.type === 'touchstart') down?.(c);
    }
  };
  for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) el.addEventListener(t, onTouch, { passive: true });
  return contacts;
}

// Device tilt on phones and tablets, -1..1 per screen axis. iOS needs askTilt() from a tap first.
export const tilt = { x: 0, y: 0 };
addEventListener('deviceorientation', e => {
  if (e.gamma == null) return;
  const a = screen.orientation?.angle || 0;
  // shortcut: Euler angles mapped for upright use; a true gravity vector needs devicemotion, whose axes differ by platform
  const side = a === 90 ? e.beta : a === 270 ? -e.beta : e.gamma, fwd = a === 90 ? -e.gamma : a === 270 ? e.gamma : e.beta - 50;
  tilt.x = clamp(side / 35, -1, 1);
  tilt.y = clamp(fwd / 35, -1, 1);
});
let asked = false;
export function askTilt() {
  if (asked) return;
  asked = true;
  if (typeof window.DeviceOrientationEvent?.requestPermission === 'function') DeviceOrientationEvent.requestPermission().catch(() => {});
}

// ——— Haptics ——————————————————————————————————————————————————————————————————————————————————————————————
// Android's Vibration API can only switch the motor on and off, so every feel here is shaped in time. Pulse width is
// strength: a 3 ms pulse never spins a linear motor up to full force, a 16 ms one does. Pulse spacing is texture.
// Controllers can set motor strength directly; they get the same effects through a rumble hook from pad.js.
let rumbleHook = null, busyUntil = 0, busyLevel = 0, grains = null;
export const setRumble = f => (rumbleHook = f);
const gain = () => prefs.hapticGain ?? 1;
const w = ms => Math.max(1, Math.round(ms * gain()));
const total = p => p.reduce((a, b) => a + b, 0);

// Designed effects, each an envelope of pulses (ms on, ms off, …). s is how hard: 0 … 1.
const FX = {
  tick:    s => [w(3 + 3 * s)],                                   // a fine notch: slider steps, scroll
  click:   s => [w(8 + 8 * s)],                                   // buttons, links, toggles
  press:   s => [w(9 + 11 * s)],                                  // a finger or nib landing on a scene
  release: s => [w(4 + 3 * s)],                                   // lifting off: lighter than the press
  detent:  s => [w(11 + 7 * s)],                                  // a section settling into view
  pop:     s => [w(3 + 4 * s), 9, w(6 + 9 * s)],                  // a film snapping: two tiny pulses, the second sharper
  plip:    s => [w(7 + 7 * s), 26, w(3 + 2 * s)],                 // a drop landing in liquid
  grab:    s => [w(9 + 7 * s), 14, w(4)],                         // catching hold of something
  knock:   s => [w(9 + 19 * s)],                                  // two hard things meeting
  thud:    s => [w(20 + 18 * s), 16, w(8 + 7 * s), 22, w(4)],     // a heavy impact and its aftershock
  splash:  s => [w(12 + 18 * s), 10, w(9 + 10 * s), 14, w(6 + 6 * s), 18, w(4 + 3 * s), 24, w(2 + 2 * s)], // a burst that decays
  whoosh:  s => [3, 30, 4, 22, 6, 16, 8, 12, 10, 12, 8, 16, 6, 22, 4, 30, 3].map((v, i) => (i % 2 ? v : w(v * (0.6 + s)))), // swells and fades
};
// the same effects on a controller: [heavy motor, light motor, ms]
const PADFX = { tick: [0, 0.22, 18], click: [0, 0.45, 28], press: [0.15, 0.5, 40], release: [0, 0.28, 22], detent: [0.2, 0.4, 45], pop: [0, 0.75, 32],
  plip: [0.1, 0.45, 45], grab: [0.3, 0.5, 50], knock: [0.6, 0.6, 45], thud: [1, 0.6, 130], splash: [0.8, 0.9, 160], whoosh: [0.2, 0.5, 240] };

export function effect(name, s = 0.5, type, quiet = false) {
  s = clamp(s, 0, 1);
  if (!quiet) sfx(name, s); // every effect has a voice, mouse clicks included
  if (!prefs.haptics || type === 'mouse') return;
  if (type === 'gamepad') { const [a, b, ms] = PADFX[name]; return rumbleHook?.(a * (0.4 + 0.6 * s) * gain(), ms, 0, b * (0.4 + 0.6 * s) * gain()); }
  if (!navigator.vibrate) return;
  const now = performance.now(), level = FX[name](1)[0] * (0.5 + s);
  if (now < busyUntil && level < busyLevel) return; // a tick never cuts a thud short
  const p = FX[name](s);
  busyUntil = now + total(p); busyLevel = level; grains = null;
  navigator.vibrate(p);
}

// Surfaces for drags: grain spacing in px, grain width in ms, roughness (0 regular … 1 random, like fibre or sand)
export const SURFACES = {
  silk:   { name: 'silk', space: 10, width: 3.4, rough: 0.5 },    // smoke and ink
  air:    { name: 'air', space: 16, width: 2.8, rough: 0.6 },     // bubbles
  water:  { name: 'water', space: 12, width: 4, rough: 0.7 },
  sand:   { name: 'sand', space: 5, width: 3.6, rough: 1 },       // the particle field
  glass:  { name: 'glass', space: 18, width: 4.5, rough: 0.08 },  // smooth and even, a faint squeak
  paper:  { name: 'paper', space: 7, width: 4.5, rough: 0.85 },   // under a pen nib
  rubber: { name: 'rubber', space: 5, width: 6, rough: 0.5 },     // an eraser dragging
};
const strokes = new Map();
let lead = null, leadT = 0;
const AHEAD = 70; // ms of grain scheduled ahead: every input event reschedules, so stopping is felt within a frame
const spacing = sf => sf.space * (1 + sf.rough * (Math.random() - 0.5));
const inGrain = now => grains?.some(([a, b]) => now > a - 1 && now < b + 1);

// Texture for a drag. Grains sit at fixed distances along the path, like ridges on a real surface, so their rate
// follows speed by itself. The schedule keeps its phase across events (a pause to the next ridge, then the ridges
// after it), never cuts a grain in half, and goes silent the moment the movement stops.
export function feel(key, dist, dt, pressure = 0.5, sf = SURFACES.glass, type = 'touch') {
  if (dt <= 0 || !sf) return;
  const now = performance.now();
  let st = strokes.get(key);
  if (!st) strokes.set(key, (st = { acc: 0, next: spacing(sf), v: 0 }));
  st.v += ((dist / dt) * 1000 - st.v) * (1 - Math.exp(-dt / 28)); // speed, smoothed over ~30 ms
  st.acc += dist;
  while (st.acc >= st.next) { st.acc -= st.next; st.next = spacing(sf); }
  // one motor: the fastest moving finger plays it
  if (lead !== key && now - leadT < 80 && st.v < (strokes.get(lead)?.v ?? 0)) return;
  lead = key; leadT = now;
  scrubAt(sf.name, (st.v / 1400) * (0.5 + clamp(pressure, 0, 1))); // the sound of the surface, louder as you move faster
  if (!prefs.haptics || type === 'mouse') return;
  const press = 0.65 + clamp(pressure, 0, 1) * 0.7, fast = 1 + Math.min(st.v / 2000, 0.7);
  if (type === 'gamepad') { // controllers set strength directly: the light motor hums with speed, roughness adds the heavy one
    const k = clamp(st.v / 1600, 0, 1) * press * 0.6 * gain();
    return st.v > 18 && rumbleHook?.(sf.rough * k * 0.6, 70, 0, k);
  }
  if (!navigator.vibrate || now < busyUntil) return;
  if (st.v < 18) { if (grains && !inGrain(now)) { navigator.vibrate(0); grains = null; } return; } // still: silence, now
  if (inGrain(now)) return; // the next event reschedules
  const width = clamp(sf.width * press * fast * gain(), 2, 18), msPerPx = 1000 / st.v, pat = [0], win = [];
  let at = (st.next - st.acc) * msPerPx, gap = at;
  for (let k = 0; k < 24 && at < AHEAD; k++) {
    pat.push(Math.max(2, Math.round(gap)), Math.round(width));
    win.push([now + at, now + at + width]);
    const interval = Math.max(width + 2.5, spacing(sf) * msPerPx); // a gap the motor can still feel
    gap = interval - width;
    at += interval;
  }
  if (!win.length) { // the next ridge is further than the look-ahead: stop anything stale, the next event schedules it
    if (grains?.some(([a]) => a > now)) navigator.vibrate(0);
    grains = null;
    return;
  }
  grains = win;
  navigator.vibrate(pat);
}
export const endFeel = key => strokes.delete(key);

// The whole palette, for the Settings test button: effects one by one, then a drag that speeds up
export function showcase() {
  if (!navigator.vibrate) return false;
  const p = [];
  for (const [n, s] of [['tick', 0.5], ['click', 0.5], ['pop', 0.6], ['plip', 0.6], ['knock', 0.7], ['thud', 0.8], ['splash', 0.8]]) p.push(...FX[n](s), 260);
  for (let g = 70; g > 7; g *= 0.9) p.push(w(3), Math.round(g)); // ridges passing faster and faster
  p.push(w(3));
  busyUntil = performance.now() + total(p); busyLevel = 99;
  return navigator.vibrate(p);
}

export const firstContact = contacts => {
  for (const c of contacts.values()) if (c.down) return c;
  return contacts.values().next().value;
};

// Animated caustic network: bright where neighbouring Voronoi cells meet, domain-warped so lines curve like light under water.
// causticK(p, t, width, sharpness): small width / sharpness give the soft light seen through frosted glass.
export const CAUSTIC = /* glsl */ `
vec2 cHash(vec2 p){ return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3))))*43758.5453); }
float causticK(vec2 p, float t, float w, float e){
  p += 0.35*vec2(sin(p.y*1.7 + t*0.8), cos(p.x*1.3 - t*0.7));
  vec2 i = floor(p), f = fract(p);
  float d1 = 8.0, d2 = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 o = 0.5 + 0.42*sin(t + 6.2831*cHash(i + g));
    float d = length(g + o - f);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
  }
  return pow(clamp(1.0 - (d2 - d1)*w, 0.0, 1.0), e);
}
float caustic(vec2 p, float t){ return causticK(p, t, 1.8, 7.0); }`;

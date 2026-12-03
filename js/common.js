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
      const size = Math.max(t.radiusX || 0, t.radiusY || 0), was = contacts.get(id);
      // finger pressure: the screen's force where it measures one, else the contact patch, which grows as you press harder
      const pressure = t.force > 0 && t.force < 1 ? t.force : size && was?.size0 ? clamp(0.5 + (size / was.size0 - 1) * 1.6, 0.12, 1) : 0.5;
      const c = put(id, t.clientX, t.clientY, { type: 'touch', down: true, ui: !!t.target.closest?.(CONTROLS), pressure, size });
      c.size0 ??= size || undefined;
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
let rumbleHook = null, busyUntil = 0, busyLevel = 0;
export const setRumble = f => (rumbleHook = f);
const gain = () => prefs.hapticGain ?? 1;
const w = ms => Math.max(1, Math.round(ms * gain()));
const total = p => p.reduce((a, b) => a + b, 0);

// Designed effects, each an envelope of pulses (ms on, ms off, …). s is how hard: 0 … 1.
const rnd = (a, b) => a + Math.random() * (b - a);
const FX = {
  tick:    s => [w(3 + 3 * s)],                                   // a fine notch: slider steps, scroll, a dial
  click:   s => [w(8 + 8 * s)],                                   // buttons, links, toggles
  press:   s => [w(9 + 11 * s)],                                  // a finger or nib landing on a scene
  release: s => [w(3 + 3 * s)],                                   // lifting off: lighter than the press
  detent:  s => [w(11 + 7 * s)],                                  // a section settling into view
  drip:    s => [w(6 + 5 * s), 16, w(2 + s)],                     // one droplet landing: a crisp tap and its tiny ring
  pop:     s => [w(2 + 3 * s), 6, w(4 + 6 * s)],                  // a soap film snapping: two tiny snaps, the second sharper
  // a drop: the touch, then the little bloop of its air bubble ringing out and fading
  plip:    s => [w(12 + 10 * s), 18, w(6 + 3 * s), 6, w(5 + 2 * s), 7, w(4 + s), 8, w(3), 10, w(2.5), 13, w(2)],
  grab:    s => [w(9 + 7 * s), 14, w(4)],                         // catching hold of something
  knock:   s => [w(6 + 14 * s), 8, w(2 + s)],                     // ceramic: hard and short, with a faint ring
  thud:    s => [w(22 + 18 * s), 10, w(10 + 6 * s), 18, w(4)],    // a heavy impact and its aftershock
  // the hit, a chaotic burst that dies down, then droplets landing one by one
  splash:  s => {
    const p = [w(22 + 24 * s)];
    for (let k = 0; k < 7 + 7 * s; k++) p.push(Math.round(rnd(3, 7) + k * 1.5), w(rnd(3, 8) * (1 - k / 16) * (0.6 + s)));
    for (let k = 0; k < 3 + 5 * s; k++) p.push(Math.round(rnd(30, 80)), w(rnd(4, 7))); // droplets raining back, each one felt
    return p;
  },
  swell:   s => { const p = []; for (let k = 0; k < 16; k++) { const e = Math.sin((k / 15) * Math.PI); p.push(w(1 + e * (3 + 4 * s)), Math.round(9 - e * 4)); } return p; }, // a soft rise and fall: a film being blown
  whoosh:  s => { const p = []; for (let k = 0; k < 36; k++) { const e = Math.sin((k / 35) * Math.PI) ** 1.5; p.push(w(1 + e * (5 + 5 * s)), Math.round(11 - e * 6)); } return p; },
};
// the same effects on a controller: [heavy motor, light motor, ms]
const PADFX = { tick: [0, 0.22, 18], click: [0, 0.45, 28], press: [0.15, 0.5, 40], release: [0, 0.28, 22], detent: [0.2, 0.4, 45], drip: [0, 0.3, 16],
  pop: [0, 0.75, 32], plip: [0.1, 0.45, 70], grab: [0.3, 0.5, 50], knock: [0.6, 0.6, 45], thud: [1, 0.6, 130], splash: [0.8, 0.9, 220], swell: [0.1, 0.35, 180], whoosh: [0.2, 0.5, 300] };

export function effect(name, s = 0.5, type, quiet = false) {
  s = clamp(s, 0, 1);
  if (!quiet) sfx(name, s); // every effect has a voice, mouse clicks included
  if (!prefs.haptics || type === 'mouse') return;
  if (type === 'gamepad') { const [a, b, ms] = PADFX[name]; return rumbleHook?.(a * (0.4 + 0.6 * s) * gain(), ms, 0, b * (0.4 + 0.6 * s) * gain()); }
  if (!navigator.vibrate) return;
  const now = performance.now(), level = FX[name](1)[0] * (0.5 + s);
  if (now < busyUntil && level < busyLevel) return;                      // a tick never cuts a thud short
  if (name === 'drip' && stream && now - leadT < 60) return;            // nor does a droplet interrupt a drag you are feeling
  const p = FX[name](s);
  busyUntil = now + total(p); busyLevel = level; stream = null;
  navigator.vibrate(p);
}

// Surfaces for drags. A texture is a fast stream of short pulses (about a hundred and forty a second): fast enough to
// blend into continuous friction, while the share of time the motor is on (duty) is its strength. Speed and pressure
// drive the duty live; rough surfaces add random fibre catches; water surges with your wake; rubber and frost chatter (stick-slip).
//   period ms per pulse · duty [at the lightest touch, at full speed and pressure] · vRef px/s for full speed
export const SURFACES = {
  paper:  { name: 'paper',  period: 7,  duty: [0.24, 0.8],  vRef: 420,  rough: 0.45, fiber: 3.5 }, // fibres catching under the nib
  sand:   { name: 'sand',   period: 6,  duty: [0.2, 0.7],   vRef: 900,  rough: 0.8,  fiber: 2.2 }, // grains rolling under a finger
  rubber: { name: 'rubber', period: 9,  duty: [0.35, 0.9],  vRef: 380,  rough: 0.3,  chatter: 13 }, // an eraser dragging
  water:  { name: 'water',  period: 11, duty: [0.3, 0.92],  vRef: 650,  rough: 0.35, crest: 70, fiber: 25 }, // drag that grows with speed, surging as your wake's crests pass, bubbles catching
  silk:   { name: 'silk',   period: 12, duty: [0.15, 0.42], vRef: 1400, rough: 0.1 },             // smoke and ink: smooth
  air:    { name: 'air',    period: 16, duty: [0.12, 0.28], vRef: 1800, rough: 0.2 },             // among bubbles: barely there
  glass:  { name: 'glass',  period: 10, duty: [0.12, 0.38], vRef: 1600, rough: 0.05 },            // slippery and even
  squeak: { name: 'squeak', period: 7,  duty: [0.3, 0.85],  vRef: 700,  rough: 0.15, chatter: 22 }, // wiping frost off glass
};
const strokes = new Map();
let lead = null, leadT = 0, stream = null; // stream: the texture now playing { segs: [[on, off] absolute ms], end, sf, level, t }
const HORIZON = 110;
function phaseAt(now) { // where the playing stream is: [in a pulse?, until when]
  for (const [a, b] of stream?.segs || []) { if (now < a) return [false, a]; if (now < b) return [true, b]; }
  return null;
}

export function feel(key, dist, dt, pressure = 0.5, sf = SURFACES.glass, type = 'touch') {
  if (dt <= 0 || !sf) return;
  const now = performance.now();
  let st = strokes.get(key);
  if (!st) strokes.set(key, (st = { v: 0, p: pressure }));
  st.v += ((dist / dt) * 1000 - st.v) * (1 - Math.exp(-dt / 28)); // speed, smoothed over ~30 ms
  st.p += (pressure - st.p) * (1 - Math.exp(-dt / 40));            // pressure, smoothed a little more
  if (lead !== key && now - leadT < 80 && st.v < (strokes.get(lead)?.v ?? 0)) return; // one motor: the fastest finger plays it
  lead = key; leadT = now;
  const speed = clamp((st.v - 15) / (sf.vRef - 15), 0, 1.5);
  scrubAt(sf.name, speed * (0.5 + st.p)); // the sound of the surface, louder as you move faster
  if (!prefs.haptics || type === 'mouse') return;
  const level = Math.pow(Math.min(speed, 1), 0.7) * (0.35 + 0.65 * clamp(st.p, 0, 1));
  if (type === 'gamepad') { // controllers set strength directly: the light motor carries the texture, roughness adds the heavy one
    const k = level * 0.75 * gain();
    return level > 0.03 && rumbleHook?.(sf.rough * k * 0.7, 80, 0, k);
  }
  if (!navigator.vibrate || now < busyUntil) return;
  if (level < 0.03) { if (stream) { navigator.vibrate(0); stream = null; } return; } // still: silence, at once
  // keep the playing stream while it still fits; retune when it runs low, the feel moved, or the surface changed
  if (stream && stream.sf === sf && stream.end - now > 40 && Math.abs(stream.level - level) < 0.07 && now - stream.t < 45) return;
  weave(now, sf, level, st);
}

// Build the next ~110 ms of texture, picking up exactly where the playing stream is (finishing a pulse in progress,
// keeping its gap), so retuning is seamless. Rounding error is carried from pulse to pulse, so the average duty —
// the strength you feel — stays exact even in whole milliseconds.
function weave(now, sf, level, st) {
  const ph = phaseAt(now), pat = [], segs = [], g = gain();
  const duty = clamp(sf.duty[0] + (sf.duty[1] - sf.duty[0]) * level, 0.06, 0.95);
  let t = now, carry = 0, pending, first = true; // pending: silence owed before the next pulse (null: the new texture's own gap)
  if (ph?.[0]) { const r = Math.max(1, Math.round(ph[1] - now)); pat.push(r); segs.push([now, now + r]); t = now + r; pending = null; }
  else if (ph) { pat.push(0); pending = ph[1] - now; }
  else pending = 0; // nothing playing: start with a pulse
  while (t + (pending ?? 0) < now + HORIZON && pat.length < 94) {
    const per = sf.period * (1 + sf.rough * (Math.random() - 0.5) * 0.6), secs = (t + (pending ?? 0)) / 1000;
    let m = 1;
    if (sf.crest) m = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(secs * clamp(st.v / sf.crest, 2.5, 9) * Math.PI * 2)); // a crest every ~70 px you travel
    if (sf.chatter) m = (secs * sf.chatter * (0.6 + 0.8 * level)) % 1 < 0.55 ? 1 : 0.12;
    let on = per * duty * m * (1 + sf.rough * (Math.random() - 0.5) * 1.2) * g;
    if (sf.fiber && Math.random() < (st.v * per) / 1000 / sf.fiber) on += 1.5 + 2.5 * st.p; // a fibre or grain catching
    on = clamp(on, 0, per - 1.5);
    const off = per - on, exact = on + carry, oi = Math.round(exact);
    carry = exact - oi;
    if (pending === null) pending = off;
    else if (first && ph && !ph[0]) pending = Math.min(pending, off); // a denser new texture starts sooner
    first = false;
    if (oi < 1) { pending += per; continue; } // too faint for a pulse this cycle: the silence just lasts longer
    if (pat.length) { const gi = Math.max(1, Math.round(pending)); pat.push(gi); t += gi; }
    pat.push(oi); segs.push([t, t + oi]); t += oi;
    pending = off;
  }
  stream = { segs, end: t, sf, level, t: now };
  navigator.vibrate(pat);
}
export const endFeel = key => strokes.delete(key);

// The whole palette, for the Settings test button: effects one by one, then paper under a pen that speeds up
export function showcase() {
  if (!navigator.vibrate) return false;
  const p = [];
  for (const [n, s] of [['tick', 0.5], ['click', 0.5], ['drip', 0.6], ['plip', 0.6], ['pop', 0.6], ['knock', 0.7], ['thud', 0.8], ['splash', 0.8]]) p.push(...FX[n](s), 260);
  const paper = SURFACES.paper;
  for (let k = 0, t = 0; k < 120 && t < 1200; k++) { // a stroke from slow to fast: the duty rises, fibres catch
    const lv = Math.min(1, t / 1000), per = paper.period, on = Math.max(1, Math.round(per * (paper.duty[0] + (paper.duty[1] - paper.duty[0]) * lv) * (1 + (Math.random() - 0.5) * 0.5) * gain()));
    p.push(on, Math.max(1, per - on)); t += per;
  }
  busyUntil = performance.now() + total(p); busyLevel = 99; stream = null;
  return navigator.vibrate(p.slice(0, 98));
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

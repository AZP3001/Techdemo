// Shared helpers for the stages: renderer setup, sizing, studio lighting, unified pointer + touch tracking.
import * as THREE from 'three';

const mq = matchMedia('(prefers-reduced-motion: reduce)');
// Visitor settings, remembered between visits. motion: system | reduce | full; quality: auto | high | battery
export const prefs = { haptics: true, quality: 'auto', motion: 'system' };
try { Object.assign(prefs, JSON.parse(localStorage.getItem('techdemo-prefs') || '{}')); } catch {} // storage can be blocked
export let reduced;
const applyMotion = () => {
  reduced = prefs.motion === 'reduce' || (prefs.motion === 'system' && mq.matches);
  document.documentElement.classList.toggle('reduce-motion', reduced);
};
applyMotion();
mq.addEventListener('change', applyMotion);
export function setPref(key, value) {
  prefs[key] = value;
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
export function trackPointers(el, { down, up, grit = 0.3 } = {}) {
  const contacts = new Map();
  let penActive = false; // pointerdown fires before touchstart; skip the touch twin of a pen
  const put = (id, x, y, props) => {
    const r = el.getBoundingClientRect(), now = performance.now();
    const c = contacts.get(id) || { id, run: 0 };
    if (!c.t || now - c.t > 250) c.run++;
    c.t = now;
    if (props.down && (props.type === 'touch' || props.type === 'pen') && c.px !== undefined && scrollY === c.sy)
      texture((Math.hypot(x - c.px, y - c.py) / Math.max(now - c.lt, 4)) * 1000, grit * (0.6 + (props.pressure || 0.5) * 0.8));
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
    if (e.pointerType === 'pen') tap(0.08); // the release click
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
        if (c) { contacts.delete(id); c.down = false; tap(0.08); up?.(c); } // the release click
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

// Phone haptics (Android, Vibration API). Short pulses read as crisp clicks on modern linear motors; strength makes
// them longer, and heavy hits get a second, softer pulse like an aftershock. One click is let finish before the next.
let lastTap = 0, tapUntil = 0, lastGrain = 0;
export function tap(strength = 0.3) {
  if (!prefs.haptics || !navigator.vibrate) return;
  const now = performance.now(), s = clamp(strength, 0, 1);
  if (now - lastTap < 30 && s < 0.7) return;
  lastTap = now;
  const p = s > 0.7 ? [Math.round(22 + s * 18), 45, 12] : [Math.round(12 + s * 26)];
  tapUntil = now + p.reduce((a, b) => a + b, 0);
  navigator.vibrate(p);
}

// Texture: what Android's own keyboards and pen apps do during a drag — a stream of tiny low ticks. The faster you
// move, the denser the grain; grit (surface roughness × pressure) lengthens each tick. Each call replaces the
// stream, so refreshing it while you move feels continuous, and it fades out on its own a beat after you stop.
export function texture(speed, grit = 0.3) {
  if (!prefs.haptics || !navigator.vibrate || grit <= 0) return;
  const now = performance.now();
  if (now < tapUntil || now - lastGrain < 60) return; // never cut a click short; ~16 refreshes a second
  const rate = clamp(speed * 0.09, 0, 170);           // grains per second
  if (rate < 10) return;
  lastGrain = now;
  const on = Math.round(3 + clamp(grit, 0, 1) * 7), gap = Math.max(3, Math.round(1000 / rate) - on), p = [];
  for (let t = 0; t < 130; t += on + gap) p.push(on, gap);
  navigator.vibrate(p);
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

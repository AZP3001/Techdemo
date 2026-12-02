// Gamepad: the left stick drives a virtual cursor that fires real PointerEvents (pointerType "gamepad"),
// so every demo understands the controller without extra code. Stages read the right stick and triggers directly.
import { clamp, reduced, prefs } from './common.js';

export const pad = { connected: false, rx: 0, ry: 0, lt: 0, rt: 0, orbit: null, gp: null, x: 0, y: 0, a: false, hits: [] };

const cursor = document.querySelector('.pad-cursor');
const sections = [...document.querySelectorAll('main > section, body > footer')];
let x = innerWidth / 2, y = innerHeight / 2, wasDown = false, target = null, held = null, prev = [], idle = 99, lastBuzz = 0, lastStrength = 0;
const dz = v => (Math.abs(v) < 0.15 ? 0 : (v - Math.sign(v) * 0.15) / 0.85);

function fire(type, el, pressure) {
  el?.dispatchEvent(new PointerEvent(type, {
    bubbles: type !== 'pointerleave', cancelable: true, composed: true,
    clientX: x, clientY: y, pointerId: 77, pointerType: 'gamepad', isPrimary: true,
    pressure, buttons: pressure > 0 ? 1 : 0, button: type === 'pointermove' ? -1 : 0,
  }));
}

// Controller rumble: the heavy motor carries the weight, the light one the texture, and pads with impulse
// triggers (Xbox) feel it in the right trigger too. A new effect cancels the old one, so weaker effects
// don't cut a stronger one short.
export function rumble(strength, duration = 70, trigger = 0) {
  const act = pad.gp?.vibrationActuator, now = performance.now(), s = clamp(strength, 0, 1);
  if (!act?.playEffect || !prefs.haptics || s < 0.02 || (now < lastBuzz && s < lastStrength)) return;
  lastBuzz = now + duration; lastStrength = s;
  const fx = { duration, strongMagnitude: s, weakMagnitude: clamp(s * 0.8, 0, 1) };
  const kind = trigger && act.effects?.includes('trigger-rumble') ? 'trigger-rumble' : 'dual-rumble';
  if (kind === 'trigger-rumble') Object.assign(fx, { rightTrigger: clamp(trigger, 0, 1), leftTrigger: 0 });
  act.playEffect(kind, fx).catch(() => {});
}

// One haptic call for every input. Controller: rumble. Android: vibration scaled by strength. iPhone has no
// Vibration API, but toggling a native switch gives the system's own tap (iOS 18+); it only fires inside a gesture.
let iosSwitch = null;
export function haptic(strength, type, ms = 40) {
  if (!prefs.haptics) return;
  if (type === 'gamepad') return rumble(strength, ms);
  if (type !== 'touch' && type !== 'pen') return;
  if (navigator.vibrate) return navigator.vibrate(Math.round(4 + clamp(strength, 0, 1) * ms));
  if (!iosSwitch) {
    iosSwitch = document.createElement('label');
    iosSwitch.setAttribute('aria-hidden', 'true');
    iosSwitch.style.cssText = 'position:fixed;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none';
    iosSwitch.innerHTML = '<input type="checkbox" switch tabindex="-1">';
    document.body.append(iosSwitch);
  }
  iosSwitch.click();
}

export const current = () => sections.find(s => s.getBoundingClientRect().bottom > innerHeight * 0.5);
export function toggleFullscreen(el) {
  if (!document.fullscreenEnabled) return; // iPhone Safari only allows video fullscreen
  document.fullscreenElement ? document.exitFullscreen() : el?.requestFullscreen().catch(() => {});
}
function jump(dir) {
  const i = sections.indexOf(current());
  sections[clamp(i + dir, 0, sections.length - 1)]?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
  rumble(0.12, 30);
}

export function pollPad(dt) {
  const gp = [...(navigator.getGamepads?.() || [])].find(g => g?.connected) || null;
  pad.gp = gp;
  pad.connected = !!gp;
  document.documentElement.classList.toggle('has-pad', !!gp);
  if (!gp) { document.documentElement.classList.remove('pad'); return; }

  const ax = i => dz(gp.axes[i] || 0), val = i => gp.buttons[i]?.value || 0, hit = i => gp.buttons[i]?.pressed && !prev[i];
  const lx = ax(0), ly = ax(1);
  pad.a = !!gp.buttons[0]?.pressed;
  pad.hits = gp.buttons.map((b, i) => b.pressed && !prev[i]);
  pad.rx = ax(2); pad.ry = ax(3); pad.lt = val(6); pad.rt = val(7);

  const speed = 1100 * dt; // px/s at full tilt; squared response keeps small moves precise
  x = clamp(x + lx * Math.abs(lx) * speed, 0, innerWidth - 1);
  y = clamp(y + ly * Math.abs(ly) * speed, 0, innerHeight - 1);
  const pressure = Math.max(val(0), pad.rt);
  const down = pressure > 0.05;
  const busy = lx || ly || pad.rx || pad.ry || down || gp.buttons.some(b => b.pressed);
  idle = busy ? 0 : idle + dt;
  document.documentElement.classList.toggle('pad', idle < 5);
  cursor.style.transform = `translate(${x}px, ${y}px) scale(${1 - pressure * 0.35})`;
  pad.x = x; pad.y = y;

  const el = document.elementFromPoint(x, y);
  if (el !== target) { fire('pointerleave', target, 0); target = el; }
  pad.orbit = (held || el)?.closest('[data-orbit]') || null;
  // while pressed, events stay with the element the press began on (pointer capture, as for a mouse)
  if (lx || ly || down || wasDown) fire('pointermove', held || el, down ? pressure : 0);
  if (down && !wasDown) {
    held = el;
    fire('pointerdown', el, pressure);
    el?.closest('a, button, input, [tabindex]')?.focus({ preventScroll: true });
  }
  if (!down && wasDown) { fire('pointerup', held || el, 0); held = null; }
  if (hit(0)) (el?.closest('a, button, summary, label, input:not([type=range])') || null)?.click();
  // D-pad left/right nudges a focused slider
  const range = document.activeElement?.type === 'range' ? document.activeElement : null;
  if (range && (hit(14) || hit(15))) { hit(14) ? range.stepDown() : range.stepUp(); range.dispatchEvent(new Event('input', { bubbles: true })); }
  wasDown = down;

  // Right stick scrolls wherever it is not orbiting a 3D stage
  if (!pad.orbit && pad.ry) scrollBy(0, pad.ry * Math.abs(pad.ry) * 1600 * dt);
  if (hit(12) || hit(4)) jump(-1);
  if (hit(13) || hit(5)) jump(1);
  if (hit(9)) toggleFullscreen(current());
  prev = gp.buttons.map(b => b.pressed);
}

addEventListener('gamepadconnected', () => document.documentElement.classList.add('pad'));

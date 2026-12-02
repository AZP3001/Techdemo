// One render loop for the whole page, locked to 60 fps: stages start when they come near the viewport, only
// visible ones draw, and resolution drops if frames run long.
import { quality, prefs, setPref, effect, showcase } from './common.js';
import { pollPad, pad, current, toggleFullscreen } from './pad.js';
import { liquidGlass, droplet } from './liquidglass.js';
import { prism } from './prism.js';
import { liquid } from './liquid.js';
import { pool } from './pool.js';
import { bubbles } from './bubbles.js';
import { fluid } from './fluid.js';
import { glass } from './glass.js';
import { field } from './field.js';
import { ink } from './ink.js';

const demos = [];
const start = (el, init) => {
  try {
    el.demo = init(el);
    demos.push(el.demo);
    seen.observe(el);
  } catch (err) {
    console.warn(`${el.id}: falling back to static`, err);
    el.classList.add('fallback');
  }
};
const seen = new IntersectionObserver(es => es.forEach(e => e.target.demo && (e.target.demo.visible = e.isIntersecting)), { rootMargin: '120px' });
const inits = { prism, liquid, pool, bubbles, ink: fluid, glass, field, input: ink };
// build each stage about a screen ahead of arrival, so shader compiles never land mid-scroll
const near = new IntersectionObserver(es => es.forEach(e => {
  if (!e.isIntersecting) return;
  near.unobserve(e.target);
  start(e.target, inits[e.target.id]);
}), { rootMargin: '100% 0px' });
for (const id in inits) near.observe(document.getElementById(id));

// A fullscreen button on every scene, for phones and tablets without an F key (iPhone only allows video fullscreen)
if (document.fullscreenEnabled) for (const stage of document.querySelectorAll('main > section.stage')) {
  const b = Object.assign(document.createElement('button'), { className: 'fs glass', type: 'button', title: 'Fullscreen (F)' });
  b.setAttribute('aria-label', 'Fullscreen');
  b.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
  b.addEventListener('click', () => toggleFullscreen(stage));
  stage.append(b);
}
addEventListener('fullscreenchange', () => document.querySelectorAll('.fs').forEach(b => b.setAttribute('aria-label', document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen')));

// Every pane on the page is liquid glass (refractive rims in Chromium, frosted elsewhere)
for (const el of document.querySelectorAll('.glass')) liquidGlass(el, el.classList.contains('nav') ? { bevel: 16, strength: 26 } : { bevel: 30, strength: 52 });
const drop = droplet();
if (drop) demos.push(drop);

// Input chips in the header light up for every kind of input the page has seen.
const mark = type => document.querySelector(`[data-chip="${type}"]`)?.classList.add('on');
addEventListener('pointerdown', e => mark(e.pointerType), true);
addEventListener('pointermove', e => mark(e.pointerType), true);
addEventListener('keydown', () => mark('keyboard'), true);
addEventListener('gamepadconnected', () => mark('gamepad'));

// Current section in the nav
const links = new Map([...document.querySelectorAll('.nav a[href^="#"]')].map(a => [a.hash.slice(1), a]));
const navList = document.querySelector('.nav nav');
const navIO = new IntersectionObserver(es => es.forEach(e => {
  if (!e.isIntersecting) return;
  effect('detent', 0.5, undefined, true); // a section settling into view (felt, not heard)
  links.forEach((a, id) => (id === e.target.id ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')));
  const a = links.get(e.target.id); // on narrow screens the nav scrolls: keep the current section's link in view
  if (a && navList.scrollWidth > navList.clientWidth) navList.scrollTo({ left: a.offsetLeft - (navList.clientWidth - a.offsetWidth) / 2, behavior: 'smooth' });
}), { rootMargin: '-50% 0px -50% 0px' });
document.querySelectorAll('main > section').forEach(s => navIO.observe(s));

let tick = performance.now(), last = tick, slow = 0, owed = 0;
const pinned = new URLSearchParams(location.search).has('hq'); // ?hq keeps full resolution (recordings, screenshots)
// Quality: auto adapts, high pins full resolution, battery renders at 30 fps and 60% resolution
const applyQuality = () => (quality.scale = prefs.quality === 'battery' ? 0.6 : 1);
applyQuality();
requestAnimationFrame(function loop(now) {
  requestAnimationFrame(loop);
  const STEP = prefs.quality === 'battery' ? 1000 / 30 : 1000 / 60;
  // 60 fps on every display: on 90/120/144 Hz screens extra refreshes are skipped (2 ms slack absorbs timer jitter)
  owed += now - tick;
  tick = now;
  if (owed < STEP - 2) return;
  owed = Math.max(0, Math.min(owed - STEP, STEP));
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  pollPad(dt);
  // adaptive resolution: sustained long frames step the render scale down (never back up, to avoid flicker)
  slow = dt > 1 / 45 ? slow + 1 : Math.max(0, slow - 0.5);
  if (slow > 45 && quality.scale > 0.75 && !pinned && prefs.quality === 'auto') { quality.scale -= 0.15; slow = 0; } // floor 0.7: never visibly soft
  for (const d of demos) {
    if (!d.visible || d.broken) continue;
    try { d.frame(now / 1000, dt); } catch (err) { d.broken = true; console.warn('a scene stopped after an error; the rest keep running', err); } // one failing scene never takes the page down
  }
});
document.documentElement.classList.add('ready');

// Settings panel (a native popover): every choice applies at once and is remembered
const panel = document.getElementById('settings');
if (!panel?.togglePopover) { panel?.remove(); document.querySelector('.gear[popovertarget]')?.remove(); } // shortcut: no settings UI before popover support (Safari 17 / Chrome 114)
for (const input of panel?.querySelectorAll('input[name]') || []) {
  if (input.type === 'range') { input.value = prefs[input.name] ?? 1; input.style.setProperty('--fill', `${((input.value - input.min) / (input.max - input.min)) * 100}%`); }
  else input.checked = input.type === 'checkbox' ? prefs[input.name] : prefs[input.name] === input.value;
  input.addEventListener(input.type === 'range' ? 'input' : 'change', () => {
    setPref(input.name, input.type === 'range' ? +input.value : input.type === 'checkbox' ? input.checked : input.value);
    if (input.type === 'range') { input.style.setProperty('--fill', `${((input.value - input.min) / (input.max - input.min)) * 100}%`); effect('click', 0.6, pad.connected ? 'gamepad' : 'touch'); }
    if (input.name === 'quality') applyQuality();
    if (input.name === 'haptics' && input.checked) { effect('click', 0.6); effect('click', 0.6, 'gamepad'); } // a taste of what you turned on
    if (input.name === 'sound') syncSound();
  });
}

// Keyboard: 1–8 jump to a section (and focus its scene), F toggles fullscreen, ? opens settings
const stages = [...document.querySelectorAll('main > section')];
addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  const n = +e.key;
  if (n >= 1 && n <= stages.length) {
    stages[n - 1].scrollIntoView({ behavior: document.documentElement.classList.contains('reduce-motion') ? 'auto' : 'smooth' });
    stages[n - 1].querySelector('canvas[tabindex]')?.focus({ preventScroll: true });
  } else if (e.key === 'f' || e.key === 'F') toggleFullscreen(e.target.closest?.('main > section') || current());
  else if (e.key === '?') panel?.togglePopover?.();
  else return;
  e.preventDefault();
});

// Every control answers with a click; sliders tick once per step, like detents
addEventListener('click', e => { if (e.target.closest?.('a, button, label, summary, input:not([type=range])')) effect('click', 0.5); }, true);
addEventListener('input', e => { if (e.target.type === 'range' && e.target.name !== 'hapticGain') effect('tick', 0.6); }, true);

// Scrolling is a finely notched wheel: a soft tick every 64 px, so a fling ticks fast and slows with it
let notch = scrollY;
addEventListener('scroll', () => { if (Math.abs(scrollY - notch) > 64) { notch = scrollY; effect('tick', 0.25, undefined, true); } }, { passive: true }); // felt, not heard

// Test button in settings: says whether the browser supports, blocks or sends vibration
document.getElementById('buzz-test')?.addEventListener('click', () => {
  const out = document.getElementById('buzz-status');
  if (!navigator.vibrate) return (out.textContent = 'This browser has no vibration (iPhone, or a desktop).');
  const sent = showcase(); // tick, click, pop, plip, knock, thud, splash, then a drag speeding up
  out.textContent = sent
    ? 'Sent. Felt nothing? Your phone is muting it: leave Mute mode, raise Settings › Sounds and vibration › Vibration intensity, or turn off Do not disturb.'
    : 'Blocked by the browser. Tap the page once, then try again.';
});

// Sound: the speaker in the nav and the switch in Settings are the same setting
const speaker = document.querySelector('.snd');
function syncSound() {
  speaker?.setAttribute('aria-pressed', prefs.sound);
  const sw = panel?.querySelector('input[name=sound]');
  if (sw) sw.checked = prefs.sound;
}
speaker?.addEventListener('click', () => { setPref('sound', !prefs.sound); syncSound(); if (prefs.sound) effect('plip', 0.6, undefined); });
syncSound();

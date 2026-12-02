// One render loop for the whole page, locked to 60 fps: stages start when they come near the viewport, only
// visible ones draw, and resolution drops if frames run long.
import { quality } from './common.js';
import { pollPad } from './pad.js';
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
  links.forEach((a, id) => (id === e.target.id ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')));
  const a = links.get(e.target.id); // on narrow screens the nav scrolls: keep the current section's link in view
  if (a && navList.scrollWidth > navList.clientWidth) navList.scrollTo({ left: a.offsetLeft - (navList.clientWidth - a.offsetWidth) / 2, behavior: 'smooth' });
}), { rootMargin: '-50% 0px -50% 0px' });
document.querySelectorAll('main > section').forEach(s => navIO.observe(s));

let tick = performance.now(), last = tick, slow = 0, owed = 0;
const pinned = new URLSearchParams(location.search).has('hq'); // ?hq keeps full resolution (recordings, screenshots)
const STEP = 1000 / 60;
requestAnimationFrame(function loop(now) {
  requestAnimationFrame(loop);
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
  if (slow > 45 && quality.scale > 0.75 && !pinned) { quality.scale -= 0.15; slow = 0; } // floor 0.7: never visibly soft
  for (const d of demos) if (d.visible) d.frame(now / 1000, dt);
});
document.documentElement.classList.add('ready');

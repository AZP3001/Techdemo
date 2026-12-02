// One render loop for the whole page: only visible stages draw, resolution drops if frames run long.
import { quality } from './common.js';
import { pollPad } from './pad.js';
import { prism } from './prism.js';
import { liquid } from './liquid.js';
import { glass } from './glass.js';
import { field } from './field.js';
import { ink } from './ink.js';

const demos = [];
const io = new IntersectionObserver(es => es.forEach(e => (e.target.demo.visible = e.isIntersecting)), { rootMargin: '120px' });
for (const [id, init] of Object.entries({ prism, liquid, glass, field, input: ink })) {
  const el = document.getElementById(id);
  try {
    el.demo = init(el);
    demos.push(el.demo);
    io.observe(el);
  } catch (err) {
    console.warn(`${id}: falling back to static`, err);
    el.classList.add('fallback');
  }
}

// Input chips in the header light up for every kind of input the page has seen.
const mark = type => document.querySelector(`[data-chip="${type}"]`)?.classList.add('on');
addEventListener('pointerdown', e => mark(e.pointerType), true);
addEventListener('pointermove', e => mark(e.pointerType), true);
addEventListener('keydown', () => mark('keyboard'), true);
addEventListener('gamepadconnected', () => mark('gamepad'));

// Current section in the nav
const links = new Map([...document.querySelectorAll('.nav a[href^="#"]')].map(a => [a.hash.slice(1), a]));
const navIO = new IntersectionObserver(es => es.forEach(e => {
  if (e.isIntersecting) links.forEach((a, id) => (id === e.target.id ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')));
}), { rootMargin: '-50% 0px -50% 0px' });
document.querySelectorAll('main > section').forEach(s => navIO.observe(s));

let last = performance.now(), slow = 0;
requestAnimationFrame(function loop(now) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  pollPad(dt);
  // adaptive resolution: sustained long frames step the render scale down (never back up, to avoid flicker)
  slow = dt > 1 / 45 ? slow + 1 : Math.max(0, slow - 0.5);
  if (slow > 45 && quality.scale > 0.55) { quality.scale -= 0.15; slow = 0; }
  for (const d of demos) if (d.visible) d.frame(now / 1000, dt);
  requestAnimationFrame(loop);
});
document.documentElement.classList.add('ready');

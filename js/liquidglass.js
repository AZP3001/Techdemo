// Liquid glass for any element: the live page behind it is blurred, then bent by a displacement map shaped like a
// rounded glass bevel and sized to the element — once per colour channel, so every rim disperses light.
// Only Chromium renders SVG filters inside backdrop-filter; other browsers keep the plain frosted CSS glass.
import { reduced, damp } from './common.js';

const NS = 'http://www.w3.org/2000/svg';
export const refractive = 'userAgentData' in navigator;
const defs = document.querySelector('svg.defs');
const panes = new Set();
let count = 0, gain = 1;

// R/G = inward displacement of a rounded rect whose rim curves like a glass edge; bevel = rim width (Infinity: full dome)
function bevelMap(w, h, radius, bevel) {
  const s = 0.5, cw = Math.max(2, Math.round(w * s)), ch = Math.max(2, Math.round(h * s)); // smooth map: half resolution is plenty
  const c = document.createElement('canvas');
  c.width = cw; c.height = ch;
  const ctx = c.getContext('2d'), img = ctx.createImageData(cw, ch), d = img.data;
  const hx = w / 2, hy = h / 2, r = Math.min(radius, hx, hy), b = Math.min(bevel, hx, hy);
  for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
    const px = (i + 0.5) / s - hx, py = (j + 0.5) / s - hy;
    const qx = Math.abs(px) - (hx - r), qy = Math.abs(py) - (hy - r);
    let nx = 0, ny = 0, dist;
    if (qx > 0 && qy > 0) { const l = Math.hypot(qx, qy); dist = l - r; nx = qx / l; ny = qy / l; }
    else if (qx > qy) { dist = qx - r; nx = 1; } else { dist = qy - r; ny = 1; }
    const t = Math.min(1, Math.max(0, 1 + dist / b));            // 0 on the flat, 1 at the edge
    const k = 0.3 * t + 0.7 * (1 - Math.sqrt(1 - t * t));        // gentle magnification, steep at the rim
    const o = (j * cw + i) * 4;
    d[o] = 128 - Math.sign(px) * nx * k * 127;
    d[o + 1] = 128 - Math.sign(py) * ny * k * 127;
    d[o + 2] = 128; d[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL();
}

const channel = i => ['1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0', '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0', '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0'][i];

// Returns a setter for the refraction strength (px), or null where SVG backdrop filters don't render.
export function liquidGlass(el, { bevel = 22, strength = 34 } = {}) {
  if (!refractive || !defs) return null;
  const id = `lg${count++}`;
  const f = document.createElementNS(NS, 'filter');
  for (const [k, v] of Object.entries({ id, x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' })) f.setAttribute(k, v);
  f.innerHTML = '<feImage result="map" preserveAspectRatio="none"/>' +
    [0, 1, 2].map(i => `<feDisplacementMap in="SourceGraphic" in2="map" xChannelSelector="R" yChannelSelector="G" result="d${i}"/><feColorMatrix in="d${i}" type="matrix" values="${channel(i)}" result="c${i}"/>`).join('') +
    '<feComposite in="c0" in2="c1" operator="arithmetic" k2="1" k3="1" result="c01"/><feComposite in="c01" in2="c2" operator="arithmetic" k2="1" k3="1"/>';
  defs.append(f);
  const img = f.querySelector('feImage'), maps = [...f.querySelectorAll('feDisplacementMap')];
  let w = 0, h = 0, base = strength;
  const set = s => { base = s; maps.forEach((m, i) => m.setAttribute('scale', s * gain * (1 + i * 0.09))); };
  set(strength);
  panes.add(() => set(base));
  new ResizeObserver(() => {
    if (el.offsetWidth === w && el.offsetHeight === h) return;
    w = el.offsetWidth; h = el.offsetHeight;
    img.setAttribute('width', w); img.setAttribute('height', h);
    const br = getComputedStyle(el).borderTopLeftRadius; // percentages stay percentages in computed style
    img.setAttribute('href', bevelMap(w, h, br.endsWith('%') ? (parseFloat(br) / 100) * Math.min(w, h) : parseFloat(br) || 0, bevel));
  }).observe(el);
  el.style.setProperty('--refract', `url(#${id})`);
  el.classList.add('refract');
  return set;
}

// Page-wide refraction strength (the glass section's slider)
export function setGain(g) { gain = g; panes.forEach(update => update()); }

// A drop of liquid glass that rides the mouse: springy, stretched by speed, squashed on press.
export function droplet() {
  const el = document.querySelector('.droplet');
  const fine = matchMedia('(hover: hover) and (pointer: fine)');
  if (!el || !fine.matches) return null;
  liquidGlass(el, { bevel: Infinity, strength: 26 });
  let x = -100, y = -100, vx = 0, vy = 0, tx = -100, ty = -100, show = 0, want = 0, press = 0, squash = 1, last = '';
  addEventListener('pointermove', e => {
    tx = e.clientX; ty = e.clientY;
    // steps aside where something else is the glass cursor (the lens, the glass-ink nib) or over form controls
    want = e.pointerType === 'mouse' && !e.target.closest?.('#glass, canvas.ink, input, textarea, select') ? 1 : 0;
    if (show === 0 && want) { x = tx; y = ty; }
  }, { passive: true });
  addEventListener('pointerdown', e => { if (e.pointerType === 'mouse') press = 1; });
  addEventListener('pointerup', () => (press = 0));
  document.documentElement.addEventListener('pointerleave', () => (want = 0));
  return {
    visible: true,
    frame(t, dt) {
      if (reduced) { el.style.opacity = 0; return; }
      // critically under-damped spring: the drop overshoots a little and wobbles into place
      const k = 260, c = 20;
      vx += ((tx - x) * k - vx * c) * dt; vy += ((ty - y) * k - vy * c) * dt;
      x += vx * dt; y += vy * dt;
      show = damp(show, want, 10, dt);
      squash = damp(squash, 1 - press * 0.22, 18, dt);
      const v = Math.hypot(vx, vy), stretch = 1 + Math.min(v / 2600, 0.45);
      // only touch the DOM when something visibly changed: every write re-renders the refraction behind the drop
      const next = `${show.toFixed(2)}|translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${Math.atan2(vy, vx).toFixed(2)}rad) scale(${(stretch * squash).toFixed(3)}, ${(squash / stretch).toFixed(3)})`;
      if (next === last) return;
      last = next;
      [el.style.opacity, el.style.transform] = next.split('|');
    },
  };
}

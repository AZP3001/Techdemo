// 03 Glass — CSS glass cards that tilt and catch light under the pointer, and a liquid lens that refracts
// the live page behind it (SVG displacement map per colour channel, Chromium) with a frosted fallback elsewhere.
import { trackPointers, firstContact, reduced, damp, clamp } from './common.js';

const SIZE = 220;

// Displacement map of a glass dome: flat in the middle, bending light hard toward the rim.
function lensMap() {
  const c = document.createElement('canvas');
  c.width = c.height = SIZE;
  const ctx = c.getContext('2d'), img = ctx.createImageData(SIZE, SIZE);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const dx = (x + 0.5) / (SIZE / 2) - 1, dy = (y + 0.5) / (SIZE / 2) - 1, r = Math.hypot(dx, dy);
    const k = r < 1 ? Math.min(1, (r / Math.sqrt(1 - r * r + 0.02)) * 0.32) : 0;
    const i = (y * SIZE + x) * 4;
    img.data[i] = 128 - (dx / (r || 1)) * k * 127;
    img.data[i + 1] = 128 - (dy / (r || 1)) * k * 127;
    img.data[i + 2] = 128;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL();
}

export function glass(section) {
  // Cards: tilt toward the pointer, specular sheen follows it, pen pressure pushes the pane in.
  for (const card of section.querySelectorAll('.card')) {
    card.addEventListener('pointermove', e => {
      const r = card.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      card.style.setProperty('--mx', `${x * 100}%`);
      card.style.setProperty('--my', `${y * 100}%`);
      card.style.setProperty('--rx', `${(0.5 - y) * 14}deg`);
      card.style.setProperty('--ry', `${(x - 0.5) * 18}deg`);
      card.style.setProperty('--p', e.buttons ? e.pressure || 0.5 : 0);
    });
    card.addEventListener('pointerleave', () => { for (const p of ['--rx', '--ry', '--p']) card.style.removeProperty(p); });
  }

  const lens = section.querySelector('.lens');
  const svg = document.getElementById('lens-filter');
  const chromium = 'userAgentData' in navigator; // only Chromium renders SVG filters in backdrop-filter
  if (chromium) {
    svg.querySelector('feImage').setAttribute('href', lensMap());
    lens.classList.add('refract');
  }
  const maps = [...svg.querySelectorAll('feDisplacementMap')];

  const contacts = trackPointers(section);
  let x = 0, y = 0, s = 0, init = false;
  return {
    frame(t, dt) {
      const r = section.getBoundingClientRect(), c = firstContact(contacts);
      // follow the pointer; otherwise drift on a slow figure-eight
      const tx = c ? c.nx * r.width : r.width * (0.5 + (reduced ? 0.2 : 0.3 * Math.sin(t * 0.31))),
        ty = c ? c.ny * r.height : r.height * (0.32 + (reduced ? 0 : 0.12 * Math.sin(t * 0.62)));
      if (!init) { x = tx; y = ty; init = true; }
      x = damp(x, tx, c ? 14 : 2, dt);
      y = damp(y, ty, c ? 14 : 2, dt);
      s = damp(s, c?.down ? c.pressure : 0, 10, dt);
      lens.style.transform = `translate(${x - SIZE / 2}px, ${y - SIZE / 2}px) scale(${1 + s * 0.15})`;
      if (chromium) maps.forEach((m, i) => m.setAttribute('scale', (70 + s * 90) * (1 + i * 0.08)));
      section.style.setProperty('--shift', clamp(-r.top / innerHeight, -1, 1));
    },
  };
}

// 05 Input — a drawing surface that renders everything the hardware reports (pressure, tilt, twist,
// contact size, every coalesced sample) and a live readout of pointer and gamepad state.
import { pad } from './pad.js';
import { clamp } from './common.js';

const deg = Math.PI / 180;

// Pen orientation; derived from tiltX/tiltY where altitude/azimuth aren't exposed.
function orientation(e) {
  if (e.altitudeAngle !== undefined) return { alt: e.altitudeAngle, az: e.azimuthAngle };
  const tx = Math.tan(e.tiltX * deg), ty = Math.tan(e.tiltY * deg), m = Math.hypot(tx, ty);
  return { alt: m ? Math.atan(1 / m) : Math.PI / 2, az: m ? Math.atan2(ty, tx) : 0 };
}

export function ink(section) {
  const canvas = section.querySelector('canvas.ink');
  const ctx = canvas.getContext('2d');
  const cursor = section.querySelector('.ink-cursor');
  const out = Object.fromEntries([...section.querySelectorAll('[data-out]')].map(el => [el.dataset.out, el]));
  const strokes = new Map();
  let last = null, changed = false, fingers = 0, samples = 0, rate = 0, rateT = 0;

  new ResizeObserver(() => {
    const r = canvas.getBoundingClientRect(), k = Math.min(devicePixelRatio, 2);
    const w = Math.round(r.width * k), h = Math.round(r.height * k);
    if (!w || (w === canvas.width && h === canvas.height)) return;
    const keep = document.createElement('canvas');
    keep.width = canvas.width; keep.height = canvas.height;
    keep.getContext('2d').drawImage(canvas, 0, 0);
    canvas.width = w; canvas.height = h;
    ctx.drawImage(keep, 0, 0);
  }).observe(canvas);

  // Nib for one sample, in canvas pixels
  function nib(e, prev) {
    const r = canvas.getBoundingClientRect(), k = canvas.width / r.width;
    const x = (e.clientX - r.left) * k, y = (e.clientY - r.top) * k;
    let rx, ry, rot = 0;
    if (e.pointerType === 'pen') {
      const o = orientation(e);
      rx = (0.5 + Math.pow(e.pressure, 1.5) * 9) * k;
      ry = rx * (0.28 + 0.72 * Math.sin(o.alt)); // a tilted pen lays its side down
      rot = o.az + (e.twist || 0) * deg;
    } else if (e.pointerType === 'touch') {
      rx = ry = clamp((e.width || 12) * 0.3, 2.5, 14) * k * (e.pressure && e.pressure !== 0.5 ? 0.5 + e.pressure : 1);
    } else if (e.pointerType === 'mouse' && prev) {
      const v = Math.hypot(x - prev.x, y - prev.y) / k / Math.max(1, e.timeStamp - prev.t); // px per ms
      rx = ry = prev.rx + ((clamp(5.5 - v * 1.8, 1.2, 5.5) * k) - prev.rx) * 0.25; // faster stroke, thinner line
    } else rx = ry = (1.2 + (e.pressure || 0.5) * 8) * k;
    return { x, y, rx, ry, rot, t: e.timeStamp };
  }

  function segment(s, a, b) {
    ctx.fillStyle = s.color;
    const d = Math.hypot(b.x - a.x, b.y - a.y), steps = Math.max(1, Math.ceil(d / Math.max(0.5, Math.min(a.ry, b.ry) * 0.35)));
    for (let i = 1; i <= steps; i++) {
      const f = i / steps;
      ctx.beginPath();
      ctx.ellipse(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, a.rx + (b.rx - a.rx) * f, a.ry + (b.ry - a.ry) * f, b.rot, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  canvas.addEventListener('pointerdown', e => {
    if (e.isTrusted) canvas.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') fingers++;
    const color = e.pointerType === 'touch' ? `oklch(0.62 0.17 ${(fingers * 67 + 230) % 360})` : e.pointerType === 'gamepad' ? '#2343d8' : '#101216';
    const p = nib(e);
    strokes.set(e.pointerId, { color, p });
    segment(strokes.get(e.pointerId), p, p);
    last = e; changed = true;
  });
  canvas.addEventListener('pointermove', e => {
    last = e; changed = true;
    const list = e.getCoalescedEvents?.() || [];
    const evs = list.length ? list : [e];
    samples += evs.length;
    const s = strokes.get(e.pointerId);
    if (s) for (const ev of evs) { const p = nib(ev, s.p); segment(s, s.p, p); s.p = p; }
    // hover preview of the nib (mouse and hovering pens)
    if (e.pointerType !== 'touch') {
      const p = s?.p || nib(e.pointerType === 'pen' ? { ...pick(e), pressure: 0.35 } : e);
      const k = canvas.width / canvas.getBoundingClientRect().width;
      cursor.style.cssText = `opacity:1;width:${(p.rx * 2) / k}px;height:${(p.ry * 2) / k}px;transform:translate(${p.x / k}px,${p.y / k}px) translate(-50%,-50%) rotate(${p.rot}rad)`;
    }
  });
  const end = e => { strokes.delete(e.pointerId); if (e.pointerType === 'touch') fingers = Math.max(0, fingers - 1); last = e; changed = true; };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => (cursor.style.opacity = 0));
  section.querySelector('.clear').addEventListener('click', () => ctx.clearRect(0, 0, canvas.width, canvas.height));

  const pick = e => ({ pointerType: e.pointerType, clientX: e.clientX, clientY: e.clientY, tiltX: e.tiltX, tiltY: e.tiltY, twist: e.twist, altitudeAngle: e.altitudeAngle, azimuthAngle: e.azimuthAngle, timeStamp: e.timeStamp });

  // Gamepad view, built for whatever layout the connected pad reports
  const gpView = section.querySelector('.gp');
  let gpBuilt = '';

  return {
    frame(t) {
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

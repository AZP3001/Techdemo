// Sound: every interaction gets a voice, synthesised on the spot (no audio files) and placed in a small room (a
// generated reverb) at the stereo position of your finger. Water is physical: a drop's sound is the air bubble it
// traps ringing at its Minnaert frequency, rising in pitch as it shrinks (van den Doel's bubble model), so drips,
// plips, splashes and the gurgle of a hand dragged through water are all made of real bubbles. Hard things are modal:
// a few inharmonic partials, each with its own decay. Off until the visitor turns it on; browsers only start audio in a gesture.
let ctx = null, out, send, noise, scrubF, scrubF2, scrubG, scrubP, enabled = false, scrubKind = null, pan = 0, voices = 0;
const rnd = (a, b) => a + Math.random() * (b - a);

function room() { // a stereo impulse response: a few early reflections, then a dark, decaying tail (~1.4 s)
  const len = Math.round(ctx.sampleRate * 1.4), ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / ctx.sampleRate, k = 0.18 + 0.75 * Math.exp(-t * 6); // darker as it decays, like air absorbing highs
      lp += k * ((Math.random() * 2 - 1) - lp);
      d[i] = lp * Math.exp(-t * 4.2) * 0.6;
    }
    for (const e of [0.011, 0.019, 0.027, 0.041]) d[Math.round((e + ch * 0.003) * ctx.sampleRate)] += rnd(0.25, 0.5);
  }
  return ir;
}

function boot() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return ctx; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC({ latencyHint: 'interactive' });
  const comp = ctx.createDynamicsCompressor(); // stacked splashes never clip
  comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 4; comp.attack.value = 0.002; comp.release.value = 0.12;
  out = ctx.createGain();
  out.gain.value = 0.7;
  out.connect(comp).connect(ctx.destination);
  const verb = ctx.createConvolver(), wet = ctx.createGain();
  verb.buffer = room(); wet.gain.value = 0.3;
  send = ctx.createGain();
  send.connect(verb).connect(wet).connect(out);
  noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  // one looping noise for drags, through two filters (a body and an edge) shaped per surface
  const scrub = ctx.createBufferSource();
  scrub.buffer = noise; scrub.loop = true;
  scrubF = ctx.createBiquadFilter(); scrubF2 = ctx.createBiquadFilter(); scrubG = ctx.createGain(); scrubG.gain.value = 0;
  scrubP = ctx.createStereoPanner();
  scrub.connect(scrubF).connect(scrubF2).connect(scrubG).connect(scrubP);
  scrubP.connect(out); scrubP.connect(send);
  scrub.start();
  return ctx;
}
export function setSound(on, inGesture = true) {
  enabled = on;
  if (on && inGesture) boot();
  else if (!on && ctx) scrubG.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
}
for (const t of ['pointerdown', 'keydown', 'touchend']) addEventListener(t, () => enabled && boot(), { capture: true, passive: true });
// sounds come from where you touch
const aim = e => (pan = Math.max(-1, Math.min(1, (e.clientX / innerWidth) * 2 - 1)) * 0.55);
addEventListener('pointerdown', aim, { capture: true, passive: true });
addEventListener('pointermove', aim, { capture: true, passive: true });

const live = () => enabled && ctx && ctx.state === 'running';
// a voice: its own panner, dry to the mix and a share into the room
function voice(at, dur, wet = 1) {
  const g = ctx.createGain(), p = ctx.createStereoPanner(), r = ctx.createGain();
  p.pan.value = Math.max(-1, Math.min(1, pan + rnd(-0.08, 0.08)));
  r.gain.value = wet;
  g.connect(p); p.connect(out); p.connect(r).connect(send);
  voices++;
  setTimeout(() => { voices--; g.disconnect(); }, (at - ctx.currentTime + dur + 0.1) * 1000);
  return g;
}

// one air bubble of radius r (mm): rings at ~3.26/r kHz, damped by viscosity, heat and radiation, rising as it goes
function bubble(r, vol, delay = 0) {
  if (voices > 56) return;
  const at = ctx.currentTime + delay, f0 = 3260 / r, d = 0.043 * f0 + 0.0014 * f0 ** 1.5, dur = 6 / d;
  const o = ctx.createOscillator(), g = voice(at, dur, 0.8);
  o.frequency.setValueAtTime(f0, at);
  o.frequency.linearRampToValueAtTime(f0 * (1 + 0.1 * d * dur), at + dur); // σ = ξ·d, ξ ≈ 0.1
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(vol, at + 0.0015);
  g.gain.setTargetAtTime(0, at + 0.0015, 1 / d);
  o.connect(g);
  o.start(at); o.stop(at + dur + 0.02);
}
// a burst of filtered noise; f1 sweeps the filter
function hiss(dur, vol, type, f0, f1 = f0, q = 1, delay = 0, wet = 1) {
  const at = ctx.currentTime + delay, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = voice(at, dur, wet);
  s.buffer = noise; f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(f0, at);
  f.frequency.exponentialRampToValueAtTime(f1, at + dur);
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(vol, at + Math.min(0.002, dur / 4));
  g.gain.setTargetAtTime(0, at + Math.min(0.002, dur / 4), dur / 4);
  s.connect(f).connect(g);
  s.start(at, Math.random() * 1.5); s.stop(at + dur * 1.6 + 0.02);
}
// modal body: partials [freq, amp, decay s] struck at once (ceramic, plastic, a key)
function modes(list, vol, delay = 0, wet = 1) {
  const at = ctx.currentTime + delay, dur = Math.max(...list.map(m => m[2])) * 5, g = voice(at, dur, wet);
  for (const [f, a, tau] of list) {
    const o = ctx.createOscillator(), m = ctx.createGain();
    o.frequency.value = f;
    m.gain.setValueAtTime(0, at);
    m.gain.linearRampToValueAtTime(a * vol, at + 0.0008);
    m.gain.setTargetAtTime(0, at + 0.0008, tau);
    o.connect(m).connect(g);
    o.start(at); o.stop(at + tau * 6);
  }
  g.gain.value = 1;
}
// a falling sine: the body of a thump
function thump(f0, f1, dur, vol, delay = 0) {
  const at = ctx.currentTime + delay, o = ctx.createOscillator(), g = voice(at, dur, 0.5);
  o.frequency.setValueAtTime(f0, at);
  o.frequency.exponentialRampToValueAtTime(f1, at + dur);
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(vol, at + 0.003);
  g.gain.setTargetAtTime(0, at + 0.003, dur / 3.5);
  o.connect(g);
  o.start(at); o.stop(at + dur * 1.5);
}

const SFX = {
  tick:    s => hiss(0.004, 0.05 + 0.06 * s, 'bandpass', 5200, 4800, 2.5, 0, 0.3),                       // a fine notch
  click:   s => { hiss(0.005, 0.12 + 0.08 * s, 'bandpass', 3200, 2600, 3, 0, 0.4); modes([[1650, 1, 0.012], [3900, 0.4, 0.006]], 0.05 + 0.04 * s, 0, 0.4); },
  press:   s => { thump(210, 120, 0.06, 0.16 + 0.12 * s); hiss(0.008, 0.06, 'lowpass', 1600, 900, 0.7, 0, 0.3); },
  release: s => hiss(0.004, 0.04 + 0.05 * s, 'bandpass', 4200, 3600, 2, 0, 0.3),
  detent:  s => modes([[880, 1, 0.025], [2240, 0.35, 0.012]], 0.06 + 0.05 * s, 0, 0.5),
  // one droplet landing: a tiny bubble and the faint tap of the impact
  drip:    s => { bubble(rnd(1.1, 2.4), 0.05 + 0.1 * s); hiss(0.003, 0.03 * s, 'highpass', 4000, 4000, 0.7, 0, 0.3); },
  swell:   s => hiss(0.35, 0.06 + 0.05 * s, 'bandpass', 450, 1300, 0.8),                                   // breath into a film
  pop:     s => { hiss(0.005, 0.16 + 0.1 * s, 'highpass', 3500, 6000, 0.8); bubble(rnd(0.7, 1.1), 0.06 + 0.05 * s, 0.002); }, // a film snapping
  // a drop: the slap of the impact, then the trapped bubble ringing up — sometimes a second, smaller one
  plip:    s => {
    hiss(0.006, 0.05 + 0.06 * s, 'bandpass', 2200, 1200, 1.2, 0, 0.5);
    bubble(rnd(3.2, 5.5) - s, 0.22 + 0.16 * s, 0.004);
    if (Math.random() < 0.5) bubble(rnd(1.5, 2.6), 0.08, rnd(0.02, 0.07));
  },
  grab:    s => { thump(160, 110, 0.07, 0.14 + 0.08 * s); hiss(0.025, 0.05, 'lowpass', 900, 500, 0.7, 0, 0.3); },
  // glazed ceramic: inharmonic partials of a thick shell, each dying at its own rate
  knock:   s => { const f = rnd(620, 720); modes([[f, 1, 0.07], [f * 2.76, 0.45, 0.035], [f * 5.4, 0.22, 0.018], [f * 8.93, 0.1, 0.01]], 0.08 + 0.12 * s); hiss(0.003, 0.08 * s, 'highpass', 3000); },
  thud:    s => { thump(100, 42, 0.22, 0.3 + 0.2 * s); hiss(0.1, 0.08 + 0.08 * s, 'lowpass', 600, 250, 0.7); for (let k = 0; k < 4 + 6 * s; k++) bubble(rnd(1.5, 5), rnd(0.02, 0.06), rnd(0.02, 0.2)); },
  // a splash: the plunge, the crown of spray, a cloud of bubbles ringing in the water and droplets raining back
  splash:  s => {
    thump(140, 55, 0.14, 0.2 * (0.4 + s));
    hiss(0.18 + 0.25 * s, 0.1 + 0.16 * s, 'bandpass', 3200, 700, 0.8);
    hiss(0.08, 0.06 + 0.06 * s, 'highpass', 6000, 3000, 0.7, 0.01);
    for (let k = 0; k < 10 + 22 * s; k++) bubble(rnd(1, 6.5), rnd(0.03, 0.1) * (0.5 + s), 0.005 + Math.random() ** 2 * 0.35);
    for (let k = 0; k < 3 + 8 * s; k++) { const t = rnd(0.15, 0.7); bubble(rnd(0.9, 2.2), rnd(0.02, 0.05), t); hiss(0.003, 0.02, 'highpass', 4500, 4500, 0.7, t, 0.4); }
  },
  whoosh:  s => { hiss(0.24, 0.09 + 0.08 * s, 'bandpass', 300, 2400, 1.2); hiss(0.26, 0.07 + 0.06 * s, 'bandpass', 2400, 400, 1.2, 0.2); },
};
export function sfx(name, s = 0.5) { if (live()) SFX[name]?.(Math.min(1, Math.max(0, s))); }

// scrub colours per surface: body filter, its frequency at rest → at speed, Q, edge filter, loudness at full speed
const SCRUB = {
  squeak: ['bandpass', 2800, 3600, 9, 6000, 0.05], silk: ['lowpass', 500, 900, 0.7, 4000, 0.05], air: ['lowpass', 300, 500, 0.7, 3000, 0.035],
  water: ['bandpass', 380, 1100, 0.7, 2600, 0.16], sand: ['highpass', 2200, 3200, 0.7, 9000, 0.08], glass: ['bandpass', 3600, 4400, 7, 8000, 0.04],
  paper: ['bandpass', 2200, 3400, 0.9, 7000, 0.1], rubber: ['bandpass', 900, 1400, 1.2, 4000, 0.08],
};
let lastBubble = 0;
export function scrubAt(kind, level) {
  const p = SCRUB[kind];
  if (!live() || !p) return;
  const t = ctx.currentTime, l = Math.min(1, level);
  if (kind !== scrubKind) { scrubKind = kind; scrubF.type = p[0]; scrubF.Q.setTargetAtTime(p[3], t, 0.01); scrubF2.type = 'lowpass'; scrubF2.frequency.setTargetAtTime(p[4], t, 0.01); }
  scrubF.frequency.setTargetAtTime(p[1] + (p[2] - p[1]) * l, t, 0.03); // faster is brighter
  scrubP.pan.setTargetAtTime(pan, t, 0.05);
  scrubG.gain.cancelScheduledValues(t);
  scrubG.gain.setTargetAtTime(l * p[5], t, 0.015);
  scrubG.gain.setTargetAtTime(0, t + 0.07, 0.035); // fades unless the drag keeps feeding it
  // water churned by a hand gurgles: small bubbles, more and bigger the faster you move
  if (kind === 'water' && t - lastBubble > 0.012 && Math.random() < 0.15 + 0.6 * l) {
    lastBubble = t;
    bubble(rnd(0.9, 1.6 + 3 * l), 0.015 + 0.06 * l * Math.random());
  }
}

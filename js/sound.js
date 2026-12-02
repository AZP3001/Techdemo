// Sound: every interaction gets a voice, synthesised on the spot (no audio files). Effects mirror the haptic palette;
// drags get a continuous scrub whose loudness follows speed and whose colour is the surface: paper hiss, water swish,
// a faint glass squeak. Off until the visitor turns it on; browsers only start audio inside a gesture.
let ctx = null, out, noise, scrubF, scrubG, enabled = false, scrubKind = null;

function boot() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return ctx; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC({ latencyHint: 'interactive' });
  const comp = ctx.createDynamicsCompressor(); // stacked splashes never clip
  comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 5;
  out = ctx.createGain();
  out.gain.value = 0.55;
  out.connect(comp).connect(ctx.destination);
  noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const scrub = ctx.createBufferSource(); // one looping noise for drags, shaped per surface
  scrub.buffer = noise; scrub.loop = true;
  scrubF = ctx.createBiquadFilter(); scrubG = ctx.createGain(); scrubG.gain.value = 0;
  scrub.connect(scrubF).connect(scrubG).connect(out);
  scrub.start();
  return ctx;
}
export function setSound(on, inGesture = true) {
  enabled = on;
  if (on && inGesture) boot();
  else if (!on && ctx) scrubG.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
}
for (const t of ['pointerdown', 'keydown', 'touchend']) addEventListener(t, () => enabled && boot(), { capture: true, passive: true });

const live = () => enabled && ctx && ctx.state === 'running';
function env(g, at, peak, attack, decay) {
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
}
function tone(f0, f1, dur, vol, delay = 0, type = 'sine') {
  const o = ctx.createOscillator(), g = ctx.createGain(), at = ctx.currentTime + delay;
  o.type = type;
  o.frequency.setValueAtTime(f0, at);
  o.frequency.exponentialRampToValueAtTime(f1, at + dur);
  env(g, at, vol, 0.003, dur);
  o.connect(g).connect(out);
  o.start(at); o.stop(at + dur + 0.05);
}
function hiss(dur, vol, type, f0, f1 = f0, q = 1, delay = 0) {
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), at = ctx.currentTime + delay;
  s.buffer = noise; f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(f0, at);
  f.frequency.exponentialRampToValueAtTime(f1, at + dur);
  env(g, at, vol, 0.002, dur);
  s.connect(f).connect(g).connect(out);
  s.start(at, Math.random() * 0.9); s.stop(at + dur + 0.05);
}

const SFX = {
  tick:    s => hiss(0.006, 0.04 + 0.05 * s, 'highpass', 4200),
  click:   s => { tone(2100, 1500, 0.018, 0.07 + 0.06 * s); hiss(0.006, 0.05, 'highpass', 3000); },
  press:   s => { tone(240, 150, 0.06, 0.14 + 0.1 * s); hiss(0.012, 0.04, 'lowpass', 1800); },
  release: s => tone(1500, 1100, 0.012, 0.04 + 0.04 * s),
  drip:    s => tone(1800 + 900 * s, 2600 + 900 * s, 0.018, 0.03 + 0.04 * s),                            // a droplet: a tiny bright plink
  swell:   s => hiss(0.32, 0.05 + 0.05 * s, 'bandpass', 500, 1400, 0.8),                                  // breath into a film
  detent:  s => tone(950, 760, 0.03, 0.06 + 0.05 * s),
  pop:     s => { tone(650 + 400 * s, 2300, 0.024, 0.12 + 0.1 * s); hiss(0.01, 0.08, 'highpass', 2600); },  // a film snapping
  plip:    s => tone(320, 1100 + 600 * s, 0.07, 0.14 + 0.12 * s),                                        // a drop: pitch rises as its bubble rings
  grab:    s => { tone(170, 115, 0.06, 0.16 + 0.08 * s); hiss(0.02, 0.05, 'lowpass', 900); },
  knock:   s => { tone(560, 520, 0.07, 0.13 * (0.4 + s), 0, 'triangle'); tone(1380, 1300, 0.05, 0.06 * (0.4 + s)); }, // ceramic on ceramic
  thud:    s => { tone(95, 45, 0.18, 0.28 + 0.2 * s); hiss(0.12, 0.1 + 0.1 * s, 'lowpass', 700, 300); },
  splash:  s => {
    hiss(0.22 + 0.25 * s, 0.13 + 0.2 * s, 'bandpass', 2400, 700, 0.7);
    tone(110, 60, 0.1, 0.14 * s);
    for (let i = 0; i < 2 + 4 * s; i++) tone(300 + Math.random() * 300, 900 + Math.random() * 900, 0.05, 0.04 + 0.05 * s, 0.06 + Math.random() * 0.25); // droplets falling back
  },
  whoosh:  s => { hiss(0.22, 0.09 + 0.08 * s, 'bandpass', 300, 2400, 1.3); hiss(0.25, 0.07 + 0.06 * s, 'bandpass', 2400, 400, 1.3, 0.2); },
};
export function sfx(name, s = 0.5) { if (live()) SFX[name]?.(Math.min(1, Math.max(0, s))); }

// scrub colours per surface: filter, frequency, Q, loudness at full speed
const SCRUB = {
  squeak: ['bandpass', 3200, 9, 0.05], silk: ['lowpass', 650, 0.7, 0.05], air: ['lowpass', 380, 0.7, 0.035], water: ['bandpass', 850, 0.6, 0.11], sand: ['highpass', 2600, 0.7, 0.08],
  glass: ['bandpass', 3900, 7, 0.04], paper: ['bandpass', 2700, 0.9, 0.1], rubber: ['bandpass', 1100, 1.2, 0.08],
};
export function scrubAt(kind, level) {
  const p = SCRUB[kind];
  if (!live() || !p) return;
  const t = ctx.currentTime;
  if (kind !== scrubKind) { scrubKind = kind; scrubF.type = p[0]; scrubF.frequency.setTargetAtTime(p[1], t, 0.01); scrubF.Q.setTargetAtTime(p[2], t, 0.01); }
  scrubG.gain.cancelScheduledValues(t);
  scrubG.gain.setTargetAtTime(Math.min(1, level) * p[3], t, 0.012);
  scrubG.gain.setTargetAtTime(0, t + 0.07, 0.03); // fades unless the drag keeps feeding it
}

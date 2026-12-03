// Sound: real recordings (CC0, see sfx/CREDITS.txt) of pebbles plopping into a pond, drips, splashes in a lake,
// stirred water, glass and clicks, packed into one sprite. Nothing plays the same twice: every hit picks a different take, is pitch-shifted a little at random
// (harder = bigger = lower for water), darkened when soft (soft impacts lose their highs in real life), placed at the
// stereo position of your finger, and sent into a small generated room. Off until the visitor turns it on.
let ctx = null, out, send, noise, buf = null, enabled = false, pan = 0, voices = 0;
let scrubF, scrubG, scrubP, scrubKind = null, nextGrain = 0;
const SPRITE = {"drip":[[0.0,0.27937],[0.63937,0.07982],[0.73918,0.13469]],"plip":[[0.89388,0.07982],[0.9937,0.12971],[1.1434,0.06984],[1.23324,0.11474],[1.36798,0.12971]],"splashS":[[1.51769,0.37914],[1.91683,0.58367],[2.5205,0.35918],[2.89968,0.42404],[3.34372,0.52381]],"splashL":[[3.88753,1.6],[5.50753,1.6],[7.12753,1.59637],[8.7439,0.67347],[9.43737,0.90295]],"stir":[[10.36032,1.7],[12.08032,1.7],[13.80032,1.0],[14.82032,0.30501],[15.14533,0.5]],"click":[[16.38533,0.01161],[16.41694,0.0071],[16.44404,0.01098],[16.47501,0.00707]],"tick":[[16.50209,0.01327],[16.53535,0.02032],[16.57567,0.02973]],"clink":[[16.6254,0.12082],[16.76621,0.09519],[16.88141,0.06533],[16.96673,0.06451]],"hit":[[17.05125,0.06236],[17.13361,0.11252],[17.26612,0.20916],[17.49528,0.19583],[17.71111,0.15449]],"pop":[[17.8856,0.10825]]};
const rnd = (a, b) => a + Math.random() * (b - a);
const semis = n => 2 ** (n / 12);

function room() { // a stereo impulse response: a few early reflections, then a dark, decaying tail (~1.3 s)
  const len = Math.round(ctx.sampleRate * 1.3), ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / ctx.sampleRate, k = 0.16 + 0.7 * Math.exp(-t * 6);
      lp += k * ((Math.random() * 2 - 1) - lp);
      d[i] = lp * Math.exp(-t * 4.6) * 0.5;
    }
    for (const e of [0.009, 0.017, 0.026, 0.038]) d[Math.round((e + ch * 0.003) * ctx.sampleRate)] += rnd(0.2, 0.4);
  }
  return ir;
}
async function load() {
  const opus = new Audio().canPlayType('audio/ogg; codecs=opus');
  for (const f of opus ? ['sfx/sprite.ogg?v=3', 'sfx/sprite.wav?v=3'] : ['sfx/sprite.wav?v=3']) {
    try { buf = await ctx.decodeAudioData(await (await fetch(f)).arrayBuffer()); break; } catch {}
  }
}
function boot() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return ctx; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC({ latencyHint: 'interactive' });
  const comp = ctx.createDynamicsCompressor(); // stacked splashes never clip
  comp.threshold.value = -12; comp.knee.value = 10; comp.ratio.value = 4; comp.attack.value = 0.002; comp.release.value = 0.15;
  out = ctx.createGain(); out.gain.value = 0.9;
  out.connect(comp).connect(ctx.destination);
  const verb = ctx.createConvolver(), wet = ctx.createGain();
  verb.buffer = room(); wet.gain.value = 0.22;
  send = ctx.createGain();
  send.connect(verb).connect(wet).connect(out);
  noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  // drags over dry surfaces: one looping noise through a body filter, shaped per surface
  const scrub = ctx.createBufferSource(); scrub.buffer = noise; scrub.loop = true;
  scrubF = ctx.createBiquadFilter(); const edge = ctx.createBiquadFilter(); edge.type = 'lowpass'; edge.frequency.value = 7000;
  scrubG = ctx.createGain(); scrubG.gain.value = 0; scrubP = ctx.createStereoPanner();
  scrub.connect(scrubF).connect(edge).connect(scrubG).connect(scrubP);
  scrubP.connect(out); scrubP.connect(send);
  scrub.start();
  load();
  return ctx;
}
export function setSound(on, inGesture = true) {
  enabled = on;
  if (on && inGesture) boot();
  else if (!on && ctx) scrubG.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
}
for (const t of ['pointerdown', 'keydown', 'touchend']) addEventListener(t, () => enabled && boot(), { capture: true, passive: true });
const aim = e => (pan = Math.max(-1, Math.min(1, (e.clientX / innerWidth) * 2 - 1)) * 0.55); // sounds come from where you touch
addEventListener('pointerdown', aim, { capture: true, passive: true });
addEventListener('pointermove', aim, { capture: true, passive: true });
const live = () => enabled && ctx && ctx.state === 'running';

// one take of a recorded sound. rate: pitch (1 = as recorded), spread: random ± semitones, lp: brightness in Hz
const lastTake = {};
function play(kind, { gain = 0.5, rate = 1, spread = 1.5, lp = 18000, delay = 0, wet = 1, grain = 0 } = {}) {
  const takes = SPRITE[kind];
  if (!buf || !takes || voices > 48) return;
  let i = Math.floor(Math.random() * takes.length);
  if (takes.length > 1 && i === lastTake[kind]) i = (i + 1) % takes.length; // never the same take twice in a row
  lastTake[kind] = i;
  let [o, d] = takes[i];
  const at = ctx.currentTime + delay, r = rate * semis(rnd(-spread, spread));
  if (grain && d > grain) { o += Math.random() * (d - grain); d = grain; } // a random stretch of a longer take
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), p = ctx.createStereoPanner(), sg = ctx.createGain();
  s.buffer = buf; s.playbackRate.value = r;
  f.type = 'lowpass'; f.frequency.value = Math.min(lp, 18000); f.Q.value = 0.5;
  if (grain) { const len = d / r; g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(gain, at + len * 0.3); g.gain.setValueAtTime(gain, at + len * 0.6); g.gain.linearRampToValueAtTime(0, at + len); }
  else g.gain.value = gain;
  p.pan.value = Math.max(-1, Math.min(1, pan + rnd(-0.1, 0.1)));
  sg.gain.value = wet;
  s.connect(f).connect(g).connect(p); p.connect(out); p.connect(sg).connect(send);
  voices++;
  s.onended = () => { voices--; p.disconnect(); };
  s.start(at, o, d);
}
// breath and air stay synthesised: they are noise in real life too
function hiss(dur, vol, f0, f1, q = 1, delay = 0) {
  const at = ctx.currentTime + delay, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  s.buffer = noise; f.type = 'bandpass'; f.Q.value = q;
  f.frequency.setValueAtTime(f0, at); f.frequency.exponentialRampToValueAtTime(f1, at + dur);
  g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(vol, at + dur * 0.35); g.gain.linearRampToValueAtTime(0, at + dur);
  s.connect(f).connect(g); g.connect(out); g.connect(send);
  s.start(at, Math.random()); s.stop(at + dur + 0.02);
}

const bright = s => 2500 + 15000 * s; // a soft touch sounds darker than a hard one
const SFX = {
  tick:    s => play('tick', { gain: 0.12 + 0.18 * s, rate: 1.1, spread: 2, lp: bright(s), wet: 0.3 }),
  click:   s => play('click', { gain: 0.3 + 0.3 * s, spread: 1.5, lp: bright(0.4 + s), wet: 0.4 }),
  press:   s => play('click', { gain: 0.25 + 0.3 * s, rate: 0.55, spread: 1, lp: 1800 + 2500 * s, wet: 0.4 }),  // a fingertip landing: a soft, low tock
  release: s => play('click', { gain: 0.08 + 0.12 * s, rate: 1.4, spread: 1, lp: bright(s), wet: 0.3 }),
  detent:  s => play('tick', { gain: 0.2 + 0.2 * s, rate: 0.75, spread: 1, lp: bright(s), wet: 0.5 }),
  drip:    s => play(Math.random() < 0.5 ? 'drip' : 'plip', { gain: 0.15 + 0.3 * s, rate: 1.3 - 0.2 * s, spread: 3, lp: bright(0.3 + s) }), // small drops ring higher
  plip:    s => play('plip', { gain: 0.45 + 0.45 * s, rate: 1.08 - 0.25 * s, spread: 2, lp: bright(0.4 + s) }),          // a pebble's plop: harder = bigger = deeper
  pop:     s => play('pop', { gain: 0.4 + 0.4 * s, rate: 1.1 - 0.2 * s, spread: 3, lp: bright(0.5 + s) }),
  swell:   s => hiss(0.4, 0.05 + 0.04 * s, 450, 1300, 0.8),
  whoosh:  s => { hiss(0.3, 0.08 + 0.07 * s, 300, 2400, 1.1); hiss(0.3, 0.06 + 0.05 * s, 2400, 400, 1.1, 0.2); },
  grab:    s => play('hit', { gain: 0.2 + 0.2 * s, rate: 1.5, spread: 1.5, lp: 2500, wet: 0.4 }),               // a wet grip on a ball
  knock:   s => play('clink', { gain: 0.15 + 0.5 * s, rate: 0.8, spread: 1.5, lp: bright(0.2 + s) }),             // glazed balls and tiles
  thud:    s => {                                                                                                  // a ball plunging in hard
    play('splashL', { gain: 0.7 + 0.3 * s, rate: 0.85, spread: 1.5, lp: bright(0.5 + s) });
    for (let k = 0; k < 2 + 3 * s; k++) play('drip', { gain: rnd(0.05, 0.12), rate: rnd(1.1, 1.6), delay: rnd(0.3, 0.9) });
  },
  splash:  s => {                                                                                                  // bigger splashes are deeper and longer
    play(s < 0.55 ? 'splashS' : 'splashL', { gain: 0.35 + 0.5 * s, rate: 1.2 - 0.4 * s, spread: 1.5, lp: bright(0.3 + s) });
    for (let k = 0; k < 1 + 3 * s; k++) play('drop', { gain: rnd(0.04, 0.1) * (0.5 + s), rate: rnd(1.3, 1.9), delay: rnd(0.18, 0.6) }); // droplets falling back
  },
};
export function sfx(name, s = 0.5) { if (live()) SFX[name]?.(Math.min(1, Math.max(0, s))); }

// dry surfaces: body filter, its frequency at rest → at speed, Q, loudness at full speed
const SCRUB = {
  squeak: ['bandpass', 2800, 3600, 9, 0.05], silk: ['lowpass', 500, 900, 0.7, 0.05], air: ['lowpass', 300, 500, 0.7, 0.035],
  sand: ['highpass', 2200, 3200, 0.7, 0.08], glass: ['bandpass', 3600, 4400, 7, 0.04], paper: ['bandpass', 2200, 3400, 0.9, 0.1], rubber: ['bandpass', 900, 1400, 1.2, 0.08],
};
export function scrubAt(kind, level) {
  if (!live()) return;
  const t = ctx.currentTime, l = Math.min(1, level);
  scrubP.pan.setTargetAtTime(pan, t, 0.05);
  if (kind === 'water') { // a hand through water: overlapping grains of real stirred water, denser, louder, brighter the faster you go
    if (l < 0.04 || t < nextGrain) return;
    const len = rnd(0.28, 0.5);
    play('stir', { grain: len, gain: 0.12 + 0.6 * l, rate: 0.92 + 0.18 * l, spread: 1, lp: 1400 + 12000 * l * l, wet: 0.7 });
    nextGrain = t + len * rnd(0.35, 0.55) / (0.6 + 0.8 * l);
    return;
  }
  const p = SCRUB[kind];
  if (!p) return;
  if (kind !== scrubKind) { scrubKind = kind; scrubF.type = p[0]; scrubF.Q.setTargetAtTime(p[3], t, 0.01); }
  scrubF.frequency.setTargetAtTime(p[1] + (p[2] - p[1]) * l, t, 0.03);
  scrubG.gain.cancelScheduledValues(t);
  scrubG.gain.setTargetAtTime(l * p[4], t, 0.015);
  scrubG.gain.setTargetAtTime(0, t + 0.07, 0.035);
}

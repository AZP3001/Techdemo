# Techdemo

What a plain website can render, live: dispersive glass, GPU water, a ray-traced pool, soap films, real fluid ink and smoke, a liquid lens, a particle field and a pen/touch/gamepad lab. Every animation is locked to 60 fps, on any display.

**Live:** https://azp3001.github.io/Techdemo/ (GitHub Pages redeploys automatically on every push to `main`)

| Section | What it shows |
|---|---|
| 01 Prism | three.js glass with transmission + dispersion, casting a caustic shadow with a spectral rim; reaches for your pointer |
| 02 Liquid | wave equation on the GPU (60 steps/s, absorbing shores); touches, pen pressure and contact size make ripples, refraction and caustics |
| 03 Pool | a tiled pool, ray-traced per pixel, with real caustics; grab balls, drop them in, push them under, orbit |
| 04 Bubbles | iridescent soap films (thin-film interference) — pop, blow new ones, push them with the air, tilt your phone |
| 05 Ink | stable-fluids simulation: ink that absorbs light like real pigment, or incense smoke rising in a dark room |
| 06 Glass | a frosted wall of moving light and type; the clear lens magnifies it, splits colours at its rim and wipes the frost away (it fogs back up); liquid-glass cards on top |
| 07 Field | up to 100k pearlescent GPU points morphing sphere → trefoil knot → Lorenz attractor, parted by a pointer ray |
| 08 Input | draw with liquid glass (pressure, tilt, twist, contact size) + live readout of every pointer and gamepad value |

Every pane on the page — nav, cards, captions — is liquid glass: in Chromium its rim bends and splits the page behind it
(`js/liquidglass.js`), elsewhere it is frosted. A small glass droplet rides the mouse.

Every interaction has designed haptics (Android phones and controllers) and, when the speaker in the nav is on, its own synthesised sound — no audio files. Settings (gear or `?`) has quality, motion, haptics, intensity and sound; every scene has a fullscreen button. On the drawing pad, the S Pen's side button erases.

Works with mouse, pen, touch, keyboard and controller (left stick = cursor, A/RT = press, right stick = orbit/scroll, LB/RB = sections, with rumble). Honours reduced motion and high contrast.

No build step: open `index.html` through any static server, e.g. `python3 -m http.server`. Add `?hq` to the URL to keep full resolution even on slow devices (for recordings).

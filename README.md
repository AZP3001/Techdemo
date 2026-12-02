# Techdemo

What a plain website can render, live: dispersive glass, GPU water, a liquid lens, a particle field and a pen/touch/gamepad lab.

**Live:** https://azp3001.github.io/Techdemo/ (GitHub Pages redeploys automatically on every push to `main`)

| Section | What it shows |
|---|---|
| 01 Prism | three.js glass with transmission + dispersion, reaching for your pointer; pressure bends more light |
| 02 Liquid | wave equation on the GPU; touches, pen pressure and contact size make ripples, refraction and caustics |
| 03 Glass | CSS backdrop-filter panes and an SVG-displacement lens that refracts the live page (Chromium) |
| 04 Field | up to 100k GPU points morphing sphere → trefoil knot → Lorenz attractor, parted by a pointer ray |
| 05 Input | drawing surface + live readout of pressure, tilt, twist, contact size, sample rate and gamepad state |

Works with mouse, pen, touch, keyboard and controller (left stick = cursor, A/RT = press, right stick = orbit/scroll, LB/RB = sections, with rumble). Honours reduced motion and high contrast.

No build step: open `index.html` through any static server, e.g. `python3 -m http.server`.

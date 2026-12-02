# Techdemo

What a plain website can render, live: dispersive glass, GPU water, a liquid lens, a particle field and a pen/touch/gamepad lab.

**Live:** https://azp3001.github.io/Techdemo/ (GitHub Pages redeploys automatically on every push to `main`)

| Section | What it shows |
|---|---|
| 01 Prism | three.js glass with transmission + dispersion, casting a caustic shadow with a spectral rim; reaches for your pointer |
| 02 Liquid | wave equation on the GPU; touches, pen pressure and contact size make ripples, refraction and caustics |
| 03 Bubbles | iridescent soap films (thin-film interference) — pop, blow new ones, push them with the air, tilt your phone |
| 04 Glass | liquid-glass cards and a lens over a wall of moving caustic light; sliders for refraction and frost |
| 05 Field | up to 100k pearlescent GPU points morphing sphere → trefoil knot → Lorenz attractor, parted by a pointer ray |
| 06 Input | draw with liquid glass (pressure, tilt, twist, contact size) + live readout of every pointer and gamepad value |

Every pane on the page — nav, cards, captions — is liquid glass: in Chromium its rim bends and splits the page behind it
(`js/liquidglass.js`), elsewhere it is frosted. A small glass droplet rides the mouse.

Works with mouse, pen, touch, keyboard and controller (left stick = cursor, A/RT = press, right stick = orbit/scroll, LB/RB = sections, with rumble). Honours reduced motion and high contrast.

No build step: open `index.html` through any static server, e.g. `python3 -m http.server`.

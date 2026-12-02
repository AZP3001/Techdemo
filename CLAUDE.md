# Rules for this repo

- Work only on `main`. Never create, switch to, or push any other branch.
- Commit every finished change and push it straight to `main` (`git push origin main`). No pull requests.
- GitHub Pages deploys `main` automatically on every push (Settings → Pages → Deploy from branch `main` / root).
  Live site: https://azp3001.github.io/Techdemo/
- No build step: plain HTML, CSS and ES modules. Keep it that way.
  - `vendor/three.min.js` is three.js r187 bundled + minified once with
    `npx esbuild node_modules/three/build/three.module.js --bundle --minify --format=esm --legal-comments=eof`.
  - Fonts in `fonts/` are self-hosted (SIL OFL) so the site makes no third-party requests.
- Every demo must keep working with mouse, pen, touch, keyboard and gamepad, and honour `prefers-reduced-motion`.

// MLS-MPM liquid (Moving Least Squares Material Point Method, the method behind Grant Kot's liquid toys; this follows
// the fluid formulation in nialltl's "incremental MPM"): particles carry mass and an affine velocity field (APIC);
// every step they scatter momentum to a grid, the grid adds pressure (a stiff equation of state), viscosity, gravity
// and walls, and the particles gather their new velocity back. All in grid units: one cell = 1, ~4 particles a cell.
const REST = 4, STIFF = 10, POW = 4, VISC = 0.1, DT = 0.2, ITERS = 5;
let _, gw = 0, gh = 0, n = 0, px, pv, pc, mass, gm, gvx, gvy, impact = 0;

function init({ w, h, count, fill }) {
  gw = w; gh = h;
  const cells = gw * gh;
  gm = new Float32Array(cells); gvx = new Float32Array(cells); gvy = new Float32Array(cells);
  // a block of water across the floor, two particles per cell per axis, jittered so it settles naturally
  const rows = Math.max(4, Math.round(fill * (gh - 6))), cols = gw - 8;
  const spacing = Math.sqrt((rows * cols) / count) || 0.5;
  const nx = Math.floor(cols / spacing), ny = Math.floor(rows / spacing);
  n = nx * ny;
  px = new Float32Array(n * 2); pv = new Float32Array(n * 2); pc = new Float32Array(n * 4); mass = 1;
  for (let j = 0, k = 0; j < ny; j++) for (let i = 0; i < nx; i++, k++) {
    px[k * 2] = 4 + (i + 0.5 + (Math.random() - 0.5) * 0.3) * spacing;
    px[k * 2 + 1] = 3.5 + (j + 0.5 + (Math.random() - 0.5) * 0.3) * spacing;
  }
  return n;
}

// quadratic B-spline weights of a particle over its 3×3 neighbourhood
const wx = new Float32Array(3), wy = new Float32Array(3);
let cx = 0, cy = 0; // the particle's base cell, set by weights()
function weights(x, y) {
  cx = Math.floor(x); cy = Math.floor(y);
  const dx = x - cx - 0.5, dy = y - cy - 0.5;
  wx[0] = 0.5 * (0.5 - dx) ** 2; wx[1] = 0.75 - dx * dx; wx[2] = 0.5 * (0.5 + dx) ** 2;
  wy[0] = 0.5 * (0.5 - dy) ** 2; wy[1] = 0.75 - dy * dy; wy[2] = 0.5 * (0.5 + dy) ** 2;
}

function step(gx, gy, pointers) {
  gm.fill(0); gvx.fill(0); gvy.fill(0);
  // 1. particles → grid: mass and APIC momentum
  for (let p = 0; p < n; p++) {
    const x = px[p * 2], y = px[p * 2 + 1], _ = weights(x, y);
    const vx = pv[p * 2], vy = pv[p * 2 + 1], c00 = pc[p * 4], c01 = pc[p * 4 + 1], c10 = pc[p * 4 + 2], c11 = pc[p * 4 + 3];
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
      const w = wx[i] * wy[j] * mass, gxi = cx + i - 1, gyj = cy + j - 1, ddx = gxi - x + 0.5, ddy = gyj - y + 0.5, g = gyj * gw + gxi;
      gm[g] += w;
      gvx[g] += w * (vx + c00 * ddx + c01 * ddy);
      gvy[g] += w * (vy + c10 * ddx + c11 * ddy);
    }
  }
  // 2. density at each particle from the grid; pressure + viscosity become a momentum impulse on the grid
  for (let p = 0; p < n; p++) {
    const x = px[p * 2], y = px[p * 2 + 1], _ = weights(x, y);
    let rho = 0;
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) rho += gm[(cy + j - 1) * gw + cx + i - 1] * wx[i] * wy[j];
    const vol = mass / rho, pr = Math.max(-0.1, STIFF * ((rho / REST) ** POW - 1));
    const c01 = pc[p * 4 + 1], c10 = pc[p * 4 + 2], tr = c01 + c10;
    // stress = −p·I + μ·(strain with symmetric off-diagonals)
    const s00 = -pr + VISC * pc[p * 4], s01 = VISC * tr, s11 = -pr + VISC * pc[p * 4 + 3];
    const k = -vol * 4 * DT;
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
      const w = wx[i] * wy[j], gxi = cx + i - 1, gyj = cy + j - 1, ddx = gxi - x + 0.5, ddy = gyj - y + 0.5, g = gyj * gw + gxi;
      gvx[g] += k * (s00 * ddx + s01 * ddy) * w;
      gvy[g] += k * (s01 * ddx + s11 * ddy) * w;
    }
  }
  // 3. grid: momentum → velocity, gravity, hands in the water, walls (what the walls stop is what you feel)
  for (let gyj = 0; gyj < gh; gyj++) for (let gxi = 0; gxi < gw; gxi++) {
    const g = gyj * gw + gxi, m = gm[g];
    if (m <= 0) continue;
    let vx = gvx[g] / m + DT * gx, vy = gvy[g] / m + DT * gy;
    for (const q of pointers) { // a finger stirs: the water near it takes on its velocity, and is pushed out of its way
      const dx = gxi - q.x, dy = gyj - q.y, d2 = dx * dx + dy * dy;
      if (d2 < q.r * q.r) {
        const f = (1 - Math.sqrt(d2) / q.r) * q.s, d = Math.sqrt(d2) || 1;
        vx += (q.vx - vx) * f + (dx / d) * f * q.push;
        vy += (q.vy - vy) * f + (dy / d) * f * q.push;
      }
    }
    if ((gxi < 2 && vx < 0) || (gxi > gw - 3 && vx > 0)) { impact += m * vx * vx; vx = 0; }
    if ((gyj < 2 && vy < 0) || (gyj > gh - 3 && vy > 0)) { impact += m * vy * vy; vy = 0; }
    gvx[g] = vx; gvy[g] = vy;
  }
  // 4. grid → particles: new velocity and affine field; move; keep inside the tank
  for (let p = 0; p < n; p++) {
    const x = px[p * 2], y = px[p * 2 + 1], _ = weights(x, y);
    let vx = 0, vy = 0, b00 = 0, b01 = 0, b10 = 0, b11 = 0;
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
      const w = wx[i] * wy[j], gxi = cx + i - 1, gyj = cy + j - 1, g = gyj * gw + gxi, ddx = gxi - x + 0.5, ddy = gyj - y + 0.5;
      const ux = gvx[g] * w, uy = gvy[g] * w;
      vx += ux; vy += uy;
      b00 += ux * ddx; b01 += ux * ddy; b10 += uy * ddx; b11 += uy * ddy;
    }
    pc[p * 4] = b00 * 4; pc[p * 4 + 1] = b01 * 4; pc[p * 4 + 2] = b10 * 4; pc[p * 4 + 3] = b11 * 4;
    let nx = x + vx * DT, ny = y + vy * DT;
    nx = Math.min(Math.max(nx, 1), gw - 2); ny = Math.min(Math.max(ny, 1), gh - 2);
    // soft walls: a particle about to cross is slowed before it gets there (keeps the boundary from packing)
    const fx = nx + vx, fy = ny + vy;
    if (fx < 3) vx += 3 - fx; else if (fx > gw - 4) vx += gw - 4 - fx;
    if (fy < 3) vy += 3 - fy; else if (fy > gh - 4) vy += gh - 4 - fy;
    px[p * 2] = nx; px[p * 2 + 1] = ny; pv[p * 2] = vx; pv[p * 2 + 1] = vy;
  }
}

onmessage = ({ data }) => {
  if (data.init) { postMessage({ count: init(data.init) }); return; }
  const { gx, gy, pointers, iters = ITERS, buf } = data;
  impact = 0;
  const t0 = performance.now();
  for (let i = 0; i < iters; i++) step(gx, gy, pointers);
  // out: x, y, vx, vy per particle (grid units)
  const out = buf && buf.length === n * 4 ? buf : new Float32Array(n * 4);
  for (let p = 0; p < n; p++) { out[p * 4] = px[p * 2]; out[p * 4 + 1] = px[p * 2 + 1]; out[p * 4 + 2] = pv[p * 2]; out[p * 4 + 3] = pv[p * 2 + 1]; }
  postMessage({ out, impact: impact / Math.max(n, 1), ms: performance.now() - t0 }, [out.buffer]);
};

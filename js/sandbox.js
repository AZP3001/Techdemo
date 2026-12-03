// 03 Sandbox — terrain and water you shape by hand. Rock under a layer of loose sand; water flows over it with the
// virtual-pipe shallow-water model (Mei, Decaudin & Hu 2007): every cell pushes water through four pipes to its
// neighbours, driven by the difference in surface height. Running water picks up sand where it is fast and drops it
// where it slows (erosion), sand slides when it is piled steeper than its angle of repose, and fast water foams.
// All of it is simulated on the GPU and drawn as a diorama: sun shadows marched across the terrain, wet sand,
// caustics under the water, strata on the sides.
import * as THREE from 'three';
import { makeRenderer, fit, trackPointers, reduced, damp, clamp, effect, SURFACES, CAUSTIC } from './common.js';
import { pad, rumble } from './pad.js';

const N = matchMedia('(pointer: coarse)').matches || innerWidth < 820 ? 160 : 256; // cells across
const HS = 2 / N;                 // world units per cell (the map is 2 × 2)
const QUAD = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const TOOLS = ['water', 'sand', 'stone', 'dig'];

// state T: r rock, g sand, b water depth, a suspended sediment — all in cells. F: outflow to −x, +x, −y, +y.
// V: rg water velocity (cells / s), b foam, a wetness.
const HEAD = /* glsl */ `
uniform sampler2D uT, uF, uV; uniform vec2 uTexel; uniform float uDt;
varying vec2 vUv;
vec4 T(vec2 o){ return texture2D(uT, vUv + o*uTexel); }
vec4 F(vec2 o){ return texture2D(uF, vUv + o*uTexel); }
float H(vec4 t){ return t.r + t.g + t.b; }
float inside(vec2 o){ vec2 p = vUv + o*uTexel; return step(0.0, p.x)*step(p.x, 1.0)*step(0.0, p.y)*step(p.y, 1.0); }`;

// tools, the spring and rain
const TOOL = HEAD + /* glsl */ `
uniform vec4 uBrush; uniform float uTool; uniform vec4 uSpring; uniform float uRain, uTime;
void main(){
  vec4 t = T(vec2(0.0));
  float r = length((vUv - uBrush.xy))/uBrush.z;
  float k = uBrush.w*smoothstep(1.0, 0.0, r)*uDt;
  if (uTool < 0.5) t.b += k*7.0;
  else if (uTool < 1.5) t.g += k*3.0;
  else if (uTool < 2.5) t.r += k*3.0;
  else { float s = min(t.g, k*4.0); t.g -= s; t.r = max(0.5, t.r - (k*4.0 - s)*0.7); t.b = max(0.0, t.b - k*2.0); }
  t.b += uSpring.w*uDt*smoothstep(uSpring.z, 0.0, length(vUv - uSpring.xy));
  t.b += uRain*uDt*step(0.985, fract(sin(dot(floor(vUv/uTexel) + floor(uTime*30.0), vec2(12.9898, 78.233)))*43758.5453))*30.0;
  t.b = max(0.0, t.b - uDt*0.0015); // evaporation, so the world never floods for good
  gl_FragColor = t;
}`;

// pipes: outflow grows with the height difference, and is scaled so a cell never sends more water than it has
const FLUX = HEAD + /* glsl */ `
void main(){
  vec4 t = T(vec2(0.0)), f = F(vec2(0.0));
  float h = H(t), g = 9.81*1.8;
  vec4 dh = vec4(h - H(T(vec2(-1.0, 0.0))), h - H(T(vec2(1.0, 0.0))), h - H(T(vec2(0.0, -1.0))), h - H(T(vec2(0.0, 1.0))));
  f = max(vec4(0.0), f*0.998 + uDt*g*dh);
  f *= vec4(inside(vec2(-1.0, 0.0)), inside(vec2(1.0, 0.0)), inside(vec2(0.0, -1.0)), inside(vec2(0.0, 1.0))); // closed walls
  float out_ = f.x + f.y + f.z + f.w;
  if (out_ > 0.0) f *= min(1.0, t.b/(out_*uDt));
  gl_FragColor = f;
}`;

// water moves; its velocity (for erosion, foam and shading) comes from the flow through the cell.
// Compiled twice: once writing the state (OUT_V undefined), once writing velocity, foam and wetness.
const WATER = HEAD + /* glsl */ `
uniform sampler2D uVprev;
void main(){
  vec4 t = T(vec2(0.0)), f = F(vec2(0.0));
  float inX = F(vec2(-1.0, 0.0)).y, outX = F(vec2(1.0, 0.0)).x, inY = F(vec2(0.0, -1.0)).w, outY = F(vec2(0.0, 1.0)).z;
  float d0 = t.b;
  t.b = max(0.0, t.b + uDt*((inX + outX + inY + outY) - (f.x + f.y + f.z + f.w)));
  float d = max(0.5*(d0 + t.b), 0.05);
  vec2 v = vec2(inX - f.x + f.y - outX, inY - f.z + f.w - outY)*0.5/d;
  v = clamp(v*smoothstep(0.0, 0.05, t.b), -40.0, 40.0);
#ifdef OUT_V
  // foam: born where water runs fast, carried along, fading; sand stays dark a while after the water has gone
  vec4 pv = texture2D(uVprev, vUv - v*uDt*uTexel);
  float foam = pv.b*exp(-uDt*0.9) + uDt*smoothstep(4.0, 12.0, length(v))*3.0;
  float wet = t.b > 0.02 ? 1.0 : pv.a*exp(-uDt*0.08);
  gl_FragColor = vec4(v, min(foam, 1.2)*step(0.01, t.b), wet);
#else
  t.a = texture2D(uT, vUv - v*uDt*uTexel).a; // sediment rides the current (semi-Lagrangian)
  gl_FragColor = t;
#endif
}`;

// erosion and deposition: fast water on a slope can carry more sand than slow water on the flat
const ERODE = HEAD + /* glsl */ `
void main(){
  vec4 t = T(vec2(0.0));
  vec2 v = texture2D(uV, vUv).rg;
  vec2 grad = vec2(T(vec2(1.0, 0.0)).r + T(vec2(1.0, 0.0)).g - T(vec2(-1.0, 0.0)).r - T(vec2(-1.0, 0.0)).g,
                   T(vec2(0.0, 1.0)).r + T(vec2(0.0, 1.0)).g - T(vec2(0.0, -1.0)).r - T(vec2(0.0, -1.0)).g)*0.5;
  float slope = max(0.06, length(grad)/sqrt(1.0 + dot(grad, grad)));
  float cap = 0.012*length(v)*slope*min(t.b, 1.0);
  if (cap > t.a) { float e = min(t.g, (cap - t.a)*0.5*uDt*4.0); t.g -= e; t.a += e; }
  else { float s = (t.a - cap)*0.6*uDt*4.0; t.g += s; t.a -= s; }
  gl_FragColor = t;
}`;

// sand slides off anything steeper than its angle of repose (conservative: each cell gives what it can)
const SLIDE = HEAD + /* glsl */ `
float give(vec4 a, vec4 b){ return min(a.g*0.2, 0.25*max(0.0, (a.r + a.g) - (b.r + b.g) - 0.9)); }
void main(){
  vec4 t = T(vec2(0.0));
  float dg = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 o = i == 0 ? vec2(-1.0, 0.0) : i == 1 ? vec2(1.0, 0.0) : i == 2 ? vec2(0.0, -1.0) : vec2(0.0, 1.0);
    if (inside(o) < 0.5) continue;
    vec4 n = T(o);
    dg += give(n, t) - give(t, n);
  }
  t.g = max(0.0, t.g + dg*min(1.0, uDt*60.0));
  gl_FragColor = t;
}`;

// a small copy of the surface heights, read back for aiming the brush at the terrain
const PICK = HEAD + 'void main(){ vec4 t = T(vec2(0.0)); gl_FragColor = vec4(t.r + t.g, t.b, 0.0, 1.0); }';

// ——— drawing ——————————————————————————————————————————————————————————————————————————————————————————————
const DRAW_HEAD = /* glsl */ `
uniform sampler2D uT, uV; uniform vec2 uTexel; uniform float uHS, uTime; uniform vec3 uSun;
float Hg(vec2 uv){ vec4 t = texture2D(uT, uv); return (t.r + t.g)*uHS; }
float Hw(vec2 uv){ vec4 t = texture2D(uT, uv); return (t.r + t.g + t.b)*uHS; }`;
const TERRAIN_V = DRAW_HEAD + /* glsl */ `
attribute float side; uniform float uWater;
varying vec2 vUv2; varying vec3 vPos; varying float vSide;
void main(){
  vUv2 = uv; vSide = side;
  vec4 t = texture2D(uT, uv);
  float top = uWater > 0.5 ? Hw(uv) : Hg(uv), bottom = uWater > 0.5 ? Hg(uv) : -0.08;
  vec3 p = position;
  p.y = side > 1.5 ? bottom : top;
  if (uWater > 0.5 && t.b < 0.004 && side < 0.5) p.y -= 0.01; // dry cells: tuck the water sheet under the ground
  vPos = p;
  gl_Position = projectionMatrix*modelViewMatrix*vec4(p, 1.0);
}`;
const TERRAIN_F = DRAW_HEAD + CAUSTIC + /* glsl */ `
varying vec2 vUv2; varying vec3 vPos; varying float vSide;
float hash(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1)))*43758.5); }
float shadow(vec2 uv, float h){ // march toward the sun over the height field; soft where it only just clips
  vec2 dir = normalize(vec2(uSun.x, -uSun.z));
  float tanE = uSun.y/length(uSun.xz), stepUv = uTexel.x*2.5, s = 1.0;
  for (int i = 2; i <= 34; i++) {
    vec2 p = uv + dir*stepUv*float(i);
    if (p.x < 0.0 || p.y < 0.0 || p.x > 1.0 || p.y > 1.0) break;
    float d = Hg(p) - (h + 0.004 + stepUv*float(i)*2.0*tanE);
    s = min(s, clamp(1.0 - d*45.0/(1.0 + float(i)*0.08), 0.0, 1.0)); // penumbra widens with distance
  }
  return s;
}
void main(){
  vec4 t = texture2D(uT, vUv2), v = texture2D(uV, vUv2);
  vec3 L = normalize(uSun);
  if (vSide > 0.5) { // the block's sides: strata
    float y = vPos.y*60.0;
    vec3 c = mix(vec3(0.5, 0.47, 0.43), vec3(0.62, 0.58, 0.52), 0.5 + 0.5*sin(y*3.1 + sin(y*0.7)*2.0));
    c = mix(c, vec3(0.82, 0.72, 0.53), step(t.r*uHS, vPos.y)); // sand above the rock line
    c *= 0.62 + 0.25*smoothstep(-0.08, 0.2, vPos.y);
    gl_FragColor = vec4(c, 1.0);
    return;
  }
  vec2 e = uTexel;
  vec3 n = normalize(vec3(Hg(vUv2 - vec2(e.x, 0.0)) - Hg(vUv2 + vec2(e.x, 0.0)), 4.0*e.x, Hg(vUv2 + vec2(0.0, e.y)) - Hg(vUv2 - vec2(0.0, e.y))));
  float slope = 1.0 - n.y;
  // materials: grass on gentle rock, bare rock on steep, sand where sand lies; wet sand is darker
  float g = hash(floor(vUv2/uTexel));
  vec3 rock = mix(vec3(0.45, 0.43, 0.41), vec3(0.58, 0.55, 0.5), 0.5 + 0.5*sin(t.r*1.7 + g*0.6));
  vec3 grass = mix(vec3(0.38, 0.5, 0.27), vec3(0.47, 0.56, 0.3), g);
  vec3 ground = mix(grass, rock, smoothstep(0.12, 0.3, slope));
  vec3 sand = mix(vec3(0.8, 0.72, 0.57), vec3(0.75, 0.67, 0.52), g);
  vec3 c = mix(ground, sand, smoothstep(0.15, 0.7, t.g));
  c *= mix(1.0, 0.62, v.a*smoothstep(0.0, 0.2, t.g + 0.05));
  float sh = shadow(vUv2, Hg(vUv2));
  float diff = max(dot(n, L), 0.0)*sh;
  vec3 col = c*(diff*vec3(1.05, 0.98, 0.88)*1.15 + (0.35 + 0.25*n.y)*vec3(0.62, 0.7, 0.82));
  // light focused by the water above: caustics, fading with depth
  float depth = t.b*uHS;
  if (t.b > 0.01) col *= 1.0 + 0.6*causticK(vUv2*28.0, uTime*0.8, 1.4, 3.0)*exp(-depth*30.0)*smoothstep(0.0, 0.01, depth)*sh;
  gl_FragColor = vec4(col, 1.0);
}`;
const WATER_F = DRAW_HEAD + CAUSTIC + /* glsl */ `
varying vec2 vUv2; varying vec3 vPos; varying float vSide;
uniform vec3 uCam;
void main(){
  vec4 t = texture2D(uT, vUv2), v = texture2D(uV, vUv2);
  if (t.b < 0.004) discard;
  float depth = t.b*uHS;
  vec2 e = uTexel*1.5;
  vec3 n = normalize(vec3(Hw(vUv2 - vec2(e.x, 0.0)) - Hw(vUv2 + vec2(e.x, 0.0)), 4.0*e.x, Hw(vUv2 + vec2(0.0, e.y)) - Hw(vUv2 - vec2(0.0, e.y))));
  if (vSide > 0.5) n = normalize(vPos*vec3(1.0, 0.0, 1.0));
  vec3 V = normalize(uCam - vPos), L = normalize(uSun), R = reflect(-V, n);
  float fres = 0.02 + 0.98*pow(1.0 - max(dot(n, V), 0.0), 5.0);
  // colour by depth: clear and green-blue in the shallows, deep teal further down
  float a = 1.0 - exp(-depth*(vSide > 0.5 ? 40.0 : 55.0));
  vec3 body = mix(vec3(0.4, 0.72, 0.7), vec3(0.04, 0.26, 0.33), smoothstep(0.0, 0.06, depth));
  vec3 sky = mix(vec3(0.75, 0.82, 0.9), vec3(0.4, 0.56, 0.78), clamp(R.y, 0.0, 1.0));
  vec3 col = mix(body, sky, fres);
  col += pow(max(dot(R, L), 0.0), 300.0)*vec3(1.0, 0.95, 0.85)*2.5;
  // foam and white water
  float foam = clamp(v.b, 0.0, 1.0);
  float pattern = 0.45 + 0.75*causticK(vUv2*90.0, uTime*2.0, 2.2, 2.0); // bubbly cells, not stripes
  col = mix(col, vec3(0.95), foam*pattern*0.9);
  float alpha = clamp(max(a, fres*0.8) + foam*0.6, 0.0, 0.96)*smoothstep(0.0, 0.012, t.b*uHS*20.0);
  gl_FragColor = vec4(col, alpha);
}`;

function terrainData(seed) {
  // fractal noise mountains with a valley running across, a spring near the high end and a lake at the low end
  const rnd = mulberry(seed), perm = new Uint8Array(512), grad = [];
  for (let i = 0; i < 256; i++) perm[i] = i;
  for (let i = 255; i > 0; i--) { const j = (rnd() * (i + 1)) | 0; [perm[i], perm[j]] = [perm[j], perm[i]]; }
  for (let i = 0; i < 256; i++) { perm[i + 256] = perm[i]; const a = rnd() * Math.PI * 2; grad.push([Math.cos(a), Math.sin(a)]); }
  const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
  const noise = (x, y) => {
    const xi = Math.floor(x) & 255, yi = Math.floor(y) & 255, xf = x - Math.floor(x), yf = y - Math.floor(y);
    const g = (i, j, dx, dy) => { const v = grad[perm[perm[(xi + i) & 255] + ((yi + j) & 255)]]; return v[0] * dx + v[1] * dy; };
    const u = fade(xf), v = fade(yf);
    const a = g(0, 0, xf, yf) + u * (g(1, 0, xf - 1, yf) - g(0, 0, xf, yf)), b = g(0, 1, xf, yf - 1) + u * (g(1, 1, xf - 1, yf - 1) - g(0, 1, xf, yf - 1));
    return a + v * (b - a);
  };
  const fbm = (x, y, o, k = 0.5) => { let s = 0, a = 0.5, f = 1; for (let i = 0; i < o; i++) { s += a * noise(x * f, y * f); f *= 2; a *= k; } return s; };
  const data = new Float32Array(N * N * 4), top = N * 0.16;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = i / N, y = j / N;
    const ridge = 1 - Math.abs(fbm(x * 3 + 5, y * 3, 4)) * 2;
    let h = 0.55 + fbm(x * 2.2, y * 2.2, 5, 0.42) * 0.95 + ridge * ridge * 0.22;
    const vy = 0.5 + Math.sin(x * 5.5 + 1) * 0.13 + fbm(x * 2, 7, 2) * 0.2; // the valley's meandering line
    h -= 0.42 * Math.exp(-(((y - vy) / 0.13) ** 2));
    h += (1 - x) * 0.35;                                                      // high on the left, low on the right
    h = Math.max(0.05, h) * top;
    const k = (j * N + i) * 4;
    // loose sand collects low down (valley floors, beaches); the heights are bare rock and grass
    const sand = clamp((0.62 * top - h) / (0.22 * top), 0, 1) * (1.6 + fbm(x * 5, y * 5, 3) * 3) + Math.max(0, fbm(x * 9 + 3, y * 9, 2)) * 0.6;
    data[k] = h; data[k + 1] = Math.max(0, sand);
    data[k + 2] = Math.max(0, top * 0.36 - (h + sand)); // a lake wherever the land lies low
  }
  return data;
}
function mulberry(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

export function sandbox(section) {
  const canvas = section.querySelector('canvas');
  const renderer = makeRenderer(canvas);
  renderer.setClearColor(0xe9ecef, 1);
  const float = renderer.capabilities.isWebGL2 && renderer.extensions.has('EXT_color_buffer_float');
  const type = float ? THREE.FloatType : THREE.HalfFloatType;
  const rt = () => new THREE.WebGLRenderTarget(N, N, { type, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping });
  let tA = rt(), tB = rt(), fA = rt(), fB = rt(), vA = rt(), vB = rt();
  const pickRT = new THREE.WebGLRenderTarget(64, 64, { type: THREE.FloatType, depthBuffer: false });
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), quadScene = new THREE.Scene();
  quadScene.add(quad);
  const shared = { uT: { value: null }, uF: { value: null }, uV: { value: null }, uTexel: { value: new THREE.Vector2(1 / N, 1 / N) }, uDt: { value: 0.05 } };
  const mat = (frag, extra = {}) => new THREE.ShaderMaterial({ vertexShader: QUAD, fragmentShader: frag, uniforms: { ...shared, ...extra }, depthTest: false });
  const tool = mat(TOOL, { uBrush: { value: new THREE.Vector4() }, uTool: { value: 0 }, uSpring: { value: new THREE.Vector4(0.06, 0.5, 0.03, 0) }, uRain: { value: 0 }, uTime: { value: 0 } });
  const flux = mat(FLUX);
  const waterT = mat(WATER, { uVprev: { value: null } });
  const waterV = mat(WATER, { uVprev: { value: null } });
  waterV.defines = { OUT_V: '' };
  const erode = mat(ERODE), slide = mat(SLIDE), pick = mat(PICK);
  const copy = mat('uniform sampler2D uSrc; varying vec2 vUv; void main(){ gl_FragColor = texture2D(uSrc, vUv); }', { uSrc: { value: null } });
  const pass = (m, target) => { quad.material = m; renderer.setRenderTarget(target); renderer.render(quadScene, quadCam); };

  // the world: terrain block, its water, sides
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xe9ecef, 6, 14);
  const camera = new THREE.PerspectiveCamera(36, 1, 0.05, 50);
  const draw = { uT: shared.uT, uV: shared.uV, uTexel: shared.uTexel, uHS: { value: HS }, uTime: { value: 0 }, uSun: { value: new THREE.Vector3(-0.55, 0.62, -0.35) }, uCam: { value: camera.position }, uWater: { value: 0 } };
  const top = new THREE.PlaneGeometry(2, 2, N - 1, N - 1).rotateX(-Math.PI / 2);
  top.setAttribute('side', new THREE.Float32BufferAttribute(new Float32Array(top.attributes.position.count), 1));
  const skirt = skirtGeometry();
  const terrainMat = new THREE.ShaderMaterial({ vertexShader: TERRAIN_V, fragmentShader: TERRAIN_F, uniforms: { ...draw, uWater: { value: 0 } } });
  const waterMat = new THREE.ShaderMaterial({ vertexShader: TERRAIN_V, fragmentShader: WATER_F, uniforms: { ...draw, uWater: { value: 1 } }, transparent: true, depthWrite: false });
  scene.add(new THREE.Mesh(top, terrainMat), new THREE.Mesh(skirt, terrainMat));
  const waterMesh = new THREE.Mesh(top, waterMat), waterSides = new THREE.Mesh(skirt, waterMat);
  waterMesh.renderOrder = waterSides.renderOrder = 1;
  scene.add(waterMesh, waterSides);
  const base = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xdadde1 }));
  base.position.y = -0.081;
  scene.add(base);

  let seed = 7;
  function reset() {
    const tex = new THREE.DataTexture(terrainData(seed++), N, N, THREE.RGBAFormat, THREE.FloatType);
    tex.needsUpdate = true;
    copy.uniforms.uSrc.value = tex; pass(copy, tA);
    renderer.setClearColor(0, 0);
    for (const r of [fA, fB, vA, vB]) { renderer.setRenderTarget(r); renderer.clear(); }
    renderer.setClearColor(0xe9ecef, 1);
    renderer.setRenderTarget(null);
    tex.dispose();
    heights = null;
  }

  // reading heights back (small, every few frames) to aim the brush at the ground under the pointer
  let heights = null, pickAge = 99;
  const pickBuf = new Float32Array(64 * 64 * 4);
  const groundAt = (x, z) => { // world → height (world units), bilinear on the 64² copy
    if (!heights) return 0.1;
    const u = clamp((x + 1) / 2, 0, 1) * 63, v = clamp((1 - z) / 2, 0, 1) * 63, i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
    const s = (a, b) => { const k = (Math.min(63, b) * 64 + Math.min(63, a)) * 4; return heights[k] + heights[k + 1]; };
    return (s(i, j) * (1 - fu) * (1 - fv) + s(i + 1, j) * fu * (1 - fv) + s(i, j + 1) * (1 - fu) * fv + s(i + 1, j + 1) * fu * fv) * HS;
  };
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hit = new THREE.Vector3();
  function aim(nx, ny) { // march the view ray until it dips under the ground
    ndc.set(nx * 2 - 1, 1 - ny * 2);
    ray.setFromCamera(ndc, camera);
    const o = ray.ray.origin, d = ray.ray.direction;
    let prevT = 0;
    for (let t = 0.05; t < 12; t += 0.02) {
      const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
      if (Math.abs(x) <= 1 && Math.abs(z) <= 1 && y <= groundAt(x, z)) {
        let a = prevT, b = t; // refine
        for (let k = 0; k < 8; k++) { const m = (a + b) / 2; const yy = o.y + d.y * m; if (yy <= groundAt(o.x + d.x * m, o.z + d.z * m)) b = m; else a = m; }
        return hit.set(o.x + d.x * b, o.y + d.y * b, o.z + d.z * b);
      }
      prevT = t;
    }
    return null;
  }

  // tools: buttons, keys 1–4, X on a controller; a pen's barrel button or eraser always digs
  let current = 0, rain = 0;
  const buttons = [...section.querySelectorAll('[data-tool]')];
  const choose = i => { current = (i + TOOLS.length) % TOOLS.length; buttons.forEach((b, k) => b.setAttribute('aria-pressed', k === current)); };
  buttons.forEach((b, i) => b.addEventListener('click', () => choose(i)));
  section.querySelector('[data-rain]')?.addEventListener('click', e => { rain = rain ? 0 : 1; e.currentTarget.setAttribute('aria-pressed', !!rain); });
  section.querySelector('[data-reset]')?.addEventListener('click', () => reset());
  const SURF = [SURFACES.water, SURFACES.sand, SURFACES.rubber, SURFACES.sand];

  // camera: orbit with two fingers, the right mouse button, the right stick or arrow keys; pinch, wheel or triggers zoom
  let theta = 0.55, phi = 0.72, dist = 4.3, fitDist = 4.3, vTheta = 0, vPhi = 0;
  const keys = new Set();
  section.addEventListener('keydown', e => {
    if (e.target.closest('button')) return;
    if (/^[1-4]$/.test(e.key)) choose(+e.key - 1);
    else if (e.key === ' ') { rain = rain ? 0 : 1; e.preventDefault(); }
    else if (e.key === 'r' || e.key === 'R') reset();
    else if (e.key.startsWith('Arrow') || e.key === '+' || e.key === '-' || e.key === '=') { keys.add(e.key); e.preventDefault(); }
  });
  section.addEventListener('keyup', e => keys.delete(e.key));
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', e => { dist = clamp(dist * Math.exp(e.deltaY * 0.0012), 1.6, 7); e.preventDefault(); }, { passive: false });
  let orbitBy = null, ox = 0, oy = 0;
  canvas.addEventListener('pointerdown', e => { if (e.button === 2 || (e.button === 0 && e.shiftKey)) { orbitBy = e.pointerId; ox = e.clientX; oy = e.clientY; } });
  addEventListener('pointermove', e => { if (e.pointerId !== orbitBy) return; theta -= (e.clientX - ox) * 0.006; phi = clamp(phi + (e.clientY - oy) * 0.005, 0.2, 1.45); ox = e.clientX; oy = e.clientY; });
  addEventListener('pointerup', e => { if (e.pointerId === orbitBy) orbitBy = null; });
  // two fingers: orbit and pinch (and they never paint)
  let pinch = null;
  canvas.addEventListener('touchstart', e => { if (e.touches.length === 2) e.preventDefault(); }, { passive: false });
  canvas.addEventListener('touchmove', e => {
    if (e.touches.length !== 2) { pinch = null; return; }
    e.preventDefault();
    const [a, b] = e.touches, cx = (a.clientX + b.clientX) / 2, cy = (a.clientY + b.clientY) / 2, d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (pinch) { theta -= (cx - pinch.cx) * 0.006; phi = clamp(phi + (cy - pinch.cy) * 0.005, 0.2, 1.45); dist = clamp(dist * (pinch.d / d), 1.6, 7); }
    pinch = { cx, cy, d };
  }, { passive: false });
  canvas.addEventListener('touchend', () => (pinch = null));

  const erasing = new Set(); // pens pressed with the barrel button or the eraser end: they dig
  section.addEventListener('pointerdown', e => { if (e.pointerType === 'pen' && (e.buttons & 34)) erasing.add(e.pointerId); else erasing.delete(e.pointerId); }, true);
  const toolFor = c => (erasing.has(c.id) ? 3 : current);
  const contacts = trackPointers(section, {
    surface: c => (c.ui || c.id === orbitBy || pinch ? null : SURF[toolFor(c)]),
    down: c => { if (!c.ui && c.id !== orbitBy) effect(toolFor(c) === 0 ? 'plip' : 'press', 0.3 + c.pressure * 0.5, c.type); },
    up: c => erasing.delete(c.id),
  });


  reset();
  let simTime = 0;
  return {
    frame(t, dt) {
      if (fit(renderer, camera)) {
        const w = canvas.clientWidth, hh = canvas.clientHeight;
        if (w > hh) camera.setViewOffset(w, hh, -w * 0.17, 0, w, hh); else camera.setViewOffset(w, hh, 0, -hh * 0.27, w, hh);
        fitDist = clamp(4.3 / Math.min(1, (w / hh) * 1.5), 4.3, 7); // narrow screens step back so the whole block fits
      }
      // camera
      if (pad.orbit === section) { theta -= pad.rx * dt * 2.2; phi = clamp(phi - pad.ry * dt * 1.6, 0.2, 1.45); dist = clamp(dist * Math.exp((pad.lt - pad.rt) * dt * 1.4), 1.6, 7);
        if (pad.hits[2]) { choose(current + 1); rumble(0.2, 40); } if (pad.hits[3]) rain = rain ? 0 : 1; if (pad.hits[1]) { reset(); rumble(0.4, 80); } }
      if (keys.has('ArrowLeft')) theta += dt * 1.5; if (keys.has('ArrowRight')) theta -= dt * 1.5;
      if (keys.has('ArrowUp')) phi = clamp(phi + dt, 0.2, 1.45); if (keys.has('ArrowDown')) phi = clamp(phi - dt, 0.2, 1.45);
      if (keys.has('+') || keys.has('=')) dist = clamp(dist * Math.exp(-dt), 1.6, 7); if (keys.has('-')) dist = clamp(dist * Math.exp(dt), 1.6, 7);
      if (!reduced && !contacts.size && !orbitBy && !pinch && !keys.size && pad.orbit !== section) theta += dt * 0.04; // a slow turn when left alone
      camera.position.set(Math.cos(phi) * Math.sin(theta), Math.sin(phi), Math.cos(phi) * Math.cos(theta)).multiplyScalar(dist * fitDist / 4.3);
      camera.lookAt(0, 0.12, 0);

      // brush: the first painting contact, aimed at the ground
      tool.uniforms.uBrush.value.set(0, 0, 0.01, 0);
      for (const c of contacts.values()) {
        if (!c.down || c.ui || c.id === orbitBy || pinch || (c.type === 'gamepad' && !pad.a)) continue;
        const p = aim(c.nx, c.ny);
        if (!p) continue;
        const strength = 0.35 + c.pressure * 1.1, radius = 0.025 + c.pressure * 0.02 + (c.type === 'touch' ? 0.01 : 0);
        tool.uniforms.uBrush.value.set((p.x + 1) / 2, (1 - p.z) / 2, radius, strength);
        tool.uniforms.uTool.value = toolFor(c);
        break;
      }
      tool.uniforms.uSpring.value.w = 14; // the spring never stops: a river forms and finds its way down
      tool.uniforms.uRain.value = rain;

      // simulate: a fixed step, several per frame
      const steps = clamp(Math.round(dt * 60), 1, 3) * 3, h = 1 / 60 / 3 * 2.2;
      shared.uDt.value = h;
      for (let s = 0; s < steps; s++) {
        simTime += h;
        tool.uniforms.uTime.value = simTime;
        shared.uT.value = tA.texture; pass(tool, tB); [tA, tB] = [tB, tA];
        shared.uT.value = tA.texture; shared.uF.value = fA.texture; pass(flux, fB); [fA, fB] = [fB, fA];
        shared.uF.value = fA.texture; waterV.uniforms.uVprev.value = vA.texture; pass(waterV, vB);
        waterT.uniforms.uVprev.value = vA.texture; pass(waterT, tB); [tA, tB] = [tB, tA]; [vA, vB] = [vB, vA];
        shared.uT.value = tA.texture; shared.uV.value = vA.texture; pass(erode, tB); [tA, tB] = [tB, tA];
        shared.uT.value = tA.texture; pass(slide, tB); [tA, tB] = [tB, tA];
      }
      shared.uT.value = tA.texture; shared.uV.value = vA.texture;
      if (++pickAge > 6) { pickAge = 0; pass(pick, pickRT); renderer.readRenderTargetPixels(pickRT, 0, 0, 64, 64, pickBuf); heights = pickBuf; }

      draw.uTime.value = t;
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    },
  };
}

// the block's four sides: a strip per edge; side = 0 top edge (follows the surface), 2 bottom
function skirtGeometry() {
  const pos = [], uv = [], side = [], idx = [];
  const edge = (fx, fz) => {
    const start = pos.length / 3;
    for (let i = 0; i < N; i++) {
      const s = i / (N - 1), [x, z, u, v] = fx(s);
      pos.push(x, 0, z, x, 0, z); uv.push(u, v, u, v); side.push(1, 2);
      if (i) { const a = start + (i - 1) * 2; fz ? idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2) : idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    }
  };
  edge(s => [-1 + 2 * s, 1, s, 0], false);      // front (z = +1)
  edge(s => [-1 + 2 * s, -1, s, 1], true);      // back
  edge(s => [-1, -1 + 2 * s, 0, 1 - s], false); // left
  edge(s => [1, -1 + 2 * s, 1, 1 - s], true);   // right
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('side', new THREE.Float32BufferAttribute(side, 1));
  g.setIndex(idx);
  return g;
}

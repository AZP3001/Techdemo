// 03 Pool — a tank of water you can play in. The surface is a height field simulated on the GPU; every pixel of it
// traces its own rays (refracted down into the pool, reflected up to the sky), and the light the ripples focus is
// projected onto the tiles as real caustics. Grab a ball, drop it in, push it under.
import * as THREE from 'three';
import { makeRenderer, fit, trackPointers, firstContact, reduced, damp, clamp, effect, feel, SURFACES } from './common.js';
import { pad, rumble } from './pad.js';

const N = innerWidth < 700 ? 192 : 256; // simulation cells across the pool
const RIM = 0.22;                         // wall height above the water line
const PAPER = '#e8eaed';
const BALLS = [{ r: 0.24, tint: [0.93, 0.92, 0.89] }, { r: 0.17, tint: [0.8, 0.43, 0.3] }, { r: 0.12, tint: [0.2, 0.26, 0.44] }];
const QUAD = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

// Wave equation, plus the water each ball pushes aside as it moves (the change in its submerged depth per column)
const SIM = /* glsl */ `
uniform sampler2D uPrev; uniform vec2 uTexel; uniform vec4 uOld[3], uNew[3], uDrops[8]; uniform int uCount;
varying vec2 vUv;
float under(vec2 p, vec4 b){
  vec2 d = p - b.xz;
  float r2 = b.w*b.w - dot(d, d);
  if (r2 <= 0.0) return 0.0;
  float h = sqrt(r2);
  return max(0.0, min(b.y + h, 0.0) - (b.y - h));
}
void main(){
  vec4 s = texture2D(uPrev, vUv);
  vec4 l = texture2D(uPrev, vUv - vec2(uTexel.x, 0.0)), r = texture2D(uPrev, vUv + vec2(uTexel.x, 0.0));
  vec4 d = texture2D(uPrev, vUv - vec2(0.0, uTexel.y)), u = texture2D(uPrev, vUv + vec2(0.0, uTexel.y));
  s.g += (0.25*(l.r + r.r + d.r + u.r) - s.r)*2.0;
  s.g = mix(s.g, 0.25*(l.g + r.g + d.g + u.g), 0.1); // viscosity against grid-sized ripples
  s.g *= 0.992;
  s.r += s.g;
  s.r *= 0.999;
  vec2 p = vUv*2.0 - 1.0;
  for (int i = 0; i < 3; i++) s.r += (under(p, uOld[i]) - under(p, uNew[i]))*0.22;
  for (int i = 0; i < 8; i++) {
    if (i >= uCount) break;
    float q = length(p - uDrops[i].xy)/uDrops[i].z;
    if (q < 1.0) s.r += uDrops[i].w*(0.5 + 0.5*cos(q*3.14159265));
  }
  s.rg *= mix(0.88, 1.0, smoothstep(0.00015, 0.002, abs(s.r) + abs(s.g))); // invisible ripples are let go
  gl_FragColor = s;
}`;

const NORMALS = /* glsl */ `
uniform sampler2D uH; uniform vec2 uTexel;
varying vec2 vUv;
float H(vec2 p){ return texture2D(uH, p).r; }
void main(){
  float h = H(vUv), hl = H(vUv - vec2(uTexel.x, 0.0)), hr = H(vUv + vec2(uTexel.x, 0.0)), hd = H(vUv - vec2(0.0, uTexel.y)), hu = H(vUv + vec2(0.0, uTexel.y));
  gl_FragColor = vec4(hr - hl, hu - hd, hl + hr + hd + hu - 4.0*h, h);
}`;

// The scene, shared by every shader that draws or ray-traces it
const SCENE = /* glsl */ `
uniform vec3 uLight;
uniform vec4 uBalls[3];
uniform vec3 uTints[3];
uniform sampler2D uCaustics;
uniform float uTime;
// the faint, breeze-ruffled swell every real pool has: it nets the floor in moving caustics
vec2 swell(vec2 p){
  return 0.016*vec2(sin(p.x*9.0 + uTime*1.3) + 0.6*sin((p.x + p.y)*13.0 - uTime*1.7) + 0.4*sin(p.x*21.0 - p.y*7.0 + uTime*2.1),
                    sin(p.y*10.0 - uTime*1.1) + 0.6*sin((p.y - p.x)*12.0 + uTime*1.5) + 0.4*sin(p.y*19.0 + p.x*8.0 - uTime*2.3));
}
const float RIM = ${RIM.toFixed(3)};
const float IOR = 1.333;
vec2 hitBox(vec3 o, vec3 d, vec3 lo, vec3 hi){
  vec3 a = (lo - o)/d, b = (hi - o)/d, t1 = min(a, b), t2 = max(a, b);
  return vec2(max(max(t1.x, t1.y), t1.z), min(min(t2.x, t2.y), t2.z));
}
float hitBall(vec3 o, vec3 d, vec4 s){
  vec3 oc = o - s.xyz;
  float b = dot(oc, d), c = dot(oc, oc) - s.w*s.w, h = b*b - c;
  if (h < 0.0) return 1e6;
  float t = -b - sqrt(h);
  return t > 1e-4 ? t : 1e6;
}
vec3 sunInWater(){ return refract(-uLight, vec3(0.0, 1.0, 0.0), 1.0/IOR); }
// light reaching an underwater point: where its sunbeam lands on the floor, the caustics texture knows
float caustics(vec3 p){
  vec3 rl = sunInWater();
  return texture2D(uCaustics, 0.5 + 0.375*(p.xz + rl.xz*((-1.0 - p.y)/rl.y))).r;
}
float occlusion(vec3 p){
  float o = 1.0;
  for (int i = 0; i < 3; i++) { vec3 d = p - uBalls[i].xyz; o *= 1.0 - 0.55*clamp(uBalls[i].w*uBalls[i].w/dot(d, d), 0.0, 1.0); }
  return o;
}
float h21(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1)))*43758.5453); }
vec3 tiles(vec2 q, float face){
  vec2 c = q*5.0, g = abs(fract(c) - 0.5);
  float grout = smoothstep(0.455, 0.49, max(g.x, g.y));
  vec3 tile = mix(vec3(0.76, 0.88, 0.91), vec3(0.85, 0.93, 0.95), h21(floor(c) + face*13.0));
  return mix(tile, vec3(0.5, 0.6, 0.64), grout);
}
vec3 wall(vec3 p){
  vec3 n, col;
  if (abs(p.x) > 0.999) { n = vec3(-sign(p.x), 0.0, 0.0); col = tiles(p.zy, 1.0 + sign(p.x)); }
  else if (abs(p.z) > 0.999) { n = vec3(0.0, 0.0, -sign(p.z)); col = tiles(p.xy, 4.0 + sign(p.z)); }
  else { n = vec3(0.0, 1.0, 0.0); col = tiles(p.xz, 7.0); }
  float lit = p.y < 0.0 ? 0.4 + 2.6*caustics(p)*max(dot(-sunInWater(), n), 0.0) : 0.55 + 0.6*max(dot(uLight, n), 0.0);
  return col*lit*occlusion(p);
}
vec3 sky(vec3 d){
  vec3 c = mix(vec3(0.87, 0.9, 0.93), vec3(0.58, 0.7, 0.85), pow(clamp(d.y, 0.0, 1.0), 0.55));
  return c + vec3(1.0, 0.96, 0.88)*pow(max(dot(d, uLight), 0.0), 900.0)*8.0;
}
vec3 ball(vec3 p, int i){
  vec3 n = normalize(p - uBalls[i].xyz), base = uTints[i];
  if (p.y < 0.0) return base*(0.3 + 0.12*n.y + 2.8*caustics(p)*max(dot(n, -sunInWater()), 0.0));
  float diff = max(dot(n, uLight), 0.0), spec = pow(max(dot(reflect(-uLight, n), normalize(cameraPosition - p)), 0.0), 60.0);
  return base*(0.3 + 0.2*n.y + 0.8*diff) + 0.4*spec;
}
// what a ray leaving the water surface sees; rays going down are tinted by the water they cross
vec3 trace(vec3 o, vec3 d, bool down){
  float t = 1e6;
  int k = -1;
  for (int i = 0; i < 3; i++) { float h = hitBall(o, d, uBalls[i]); if (h < t) { t = h; k = i; } }
  vec3 col;
  if (k >= 0) col = ball(o + d*t, k);
  else {
    vec2 b = hitBox(o, d, vec3(-1.0), vec3(1.0, 2.0, 1.0));
    vec3 p = o + d*b.y;
    if (p.y < RIM) { col = wall(p); t = b.y; } else { col = sky(d); t = 0.0; }
  }
  if (down) col *= mix(vec3(1.0), vec3(0.38, 0.7, 0.8), 1.0 - exp(-t*0.8));
  return col;
}`;

const POS = 'varying vec3 vPos; void main(){ vPos = (modelMatrix*vec4(position, 1.0)).xyz; gl_Position = projectionMatrix*viewMatrix*vec4(vPos, 1.0); }';

const WATER_V = /* glsl */ `
uniform sampler2D uWater;
varying vec3 vPos;
void main(){
  vec3 p = position;
  p.y = texture2D(uWater, p.xz*0.5 + 0.5).w;
  vPos = p;
  gl_Position = projectionMatrix*viewMatrix*vec4(p, 1.0);
}`;
const WATER_F = /* glsl */ `
${SCENE}
uniform sampler2D uWater; uniform float uSlope;
varying vec3 vPos;
void main(){
  vec4 w = texture2D(uWater, vPos.xz*0.5 + 0.5);
  vec3 n = normalize(vec3(-w.xy*uSlope + swell(vPos.xz), 1.0).xzy);
  vec3 I = normalize(vPos - cameraPosition);
  float f = mix(0.03, 1.0, pow(1.0 - max(dot(-I, n), 0.0), 4.0));
  vec3 col = mix(trace(vPos, refract(I, n, 1.0/IOR), true), trace(vPos, reflect(I, n), false), f);
  gl_FragColor = vec4(col, 1.0);
}`;

// Caustics: each surface vertex follows its sunbeam to the floor; where the beams crowd together the floor brightens
const CAUSTIC_V = /* glsl */ `
${SCENE}
uniform sampler2D uWater; uniform float uSlope;
varying vec3 vOld, vNew; varying float vShade;
vec3 toFloor(vec3 o, vec3 r){ return o + r*((-1.0 - o.y)/r.y); }
void main(){
  vec4 w = texture2D(uWater, position.xy*0.5 + 0.5);
  vec3 n = normalize(vec3(-w.xy*uSlope + swell(position.xy), 1.0).xzy);
  vec3 surf = vec3(position.x, w.w, position.y), r = refract(-uLight, n, 1.0/IOR);
  vOld = toFloor(vec3(position.x, 0.0, position.y), sunInWater());
  vNew = toFloor(surf, r);
  vShade = 1.0;
  vec3 dir = normalize(vNew - surf);
  for (int i = 0; i < 3; i++) { // balls in the way cast soft shadows
    vec3 c = uBalls[i].xyz;
    vShade *= mix(0.12, 1.0, smoothstep(uBalls[i].w*0.7, uBalls[i].w*1.3, length(surf + dir*max(dot(c - surf, dir), 0.0) - c)));
  }
  vec3 back = surf + uLight*hitBox(surf, uLight, vec3(-1.0), vec3(1.0, RIM, 1.0)).y; // does the rim block the sun?
  vShade *= smoothstep(RIM - 0.06, RIM, back.y);
  gl_Position = vec4(0.75*vNew.xz, 0.0, 1.0);
}`;
const CAUSTIC_F = /* glsl */ `
varying vec3 vOld, vNew; varying float vShade;
void main(){
  float a0 = length(dFdx(vOld))*length(dFdy(vOld)), a1 = length(dFdx(vNew))*length(dFdy(vNew));
  gl_FragColor = vec4(0.2*vShade*a0/max(a1, 1e-9), 0.0, 0.0, 1.0);
}`;

export function pool(section) {
  const canvas = section.querySelector('canvas');
  const renderer = makeRenderer(canvas);
  renderer.setClearColor(PAPER);
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 60);
  const scene = new THREE.Scene();
  const quadCam = new THREE.Camera(), quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), quadScene = new THREE.Scene();
  quadScene.add(quad);

  const opts = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
  let simA = new THREE.WebGLRenderTarget(N, N, opts), simB = simA.clone();
  const normals = simA.clone(), caus = new THREE.WebGLRenderTarget(innerWidth < 700 ? 384 : 512, innerWidth < 700 ? 384 : 512, opts);
  const texel = new THREE.Vector2(1 / N, 1 / N);
  const zero = () => new THREE.Vector4(0, 0, 0, 0); // w is a radius here: Vector4 would default it to 1
  const old = BALLS.map(zero), now = BALLS.map(zero), drops = Array.from({ length: 8 }, zero);
  const simMat = new THREE.ShaderMaterial({ vertexShader: QUAD, fragmentShader: SIM, uniforms: { uPrev: { value: null }, uTexel: { value: texel }, uOld: { value: old }, uNew: { value: now }, uDrops: { value: drops }, uCount: { value: 0 } } });
  const normMat = new THREE.ShaderMaterial({ vertexShader: QUAD, fragmentShader: NORMALS, uniforms: { uH: { value: null }, uTexel: { value: texel } } });

  const shared = {
    uLight: { value: new THREE.Vector3(0.55, 0.78, -0.32).normalize() }, uBalls: { value: now }, uTints: { value: BALLS.map(b => new THREE.Vector3(...b.tint)) },
    uCaustics: { value: caus.texture }, uWater: { value: normals.texture }, uSlope: { value: N / 4 }, uTime: { value: 0 },
  };
  const causticScene = new THREE.Scene(), surfaceGeo = new THREE.PlaneGeometry(2, 2, N - 1, N - 1);
  const beams = new THREE.Mesh(surfaceGeo, new THREE.ShaderMaterial({ vertexShader: CAUSTIC_V, fragmentShader: CAUSTIC_F, uniforms: shared, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false }));
  beams.frustumCulled = false; // positions are computed in the shader
  causticScene.add(beams);
  const waterGeo = surfaceGeo.clone().rotateX(-Math.PI / 2);
  const surface = new THREE.Mesh(waterGeo, new THREE.ShaderMaterial({ vertexShader: WATER_V, fragmentShader: WATER_F, uniforms: shared }));
  surface.frustumCulled = false;
  scene.add(surface);
  // the pool's tiled inside: a box seen from within, its open top culled
  const tank = new THREE.Mesh(new THREE.BoxGeometry(2, 1 + RIM, 2), new THREE.ShaderMaterial({ vertexShader: POS, fragmentShader: `${SCENE}\nvarying vec3 vPos; void main(){ gl_FragColor = vec4(wall(vPos), 1.0); }`, uniforms: shared, side: THREE.BackSide }));
  tank.position.y = (RIM - 1) / 2;
  scene.add(tank);
  // stone deck around it, fading into the page
  const deckShape = new THREE.Shape([new THREE.Vector2(-7, -7), new THREE.Vector2(7, -7), new THREE.Vector2(7, 7), new THREE.Vector2(-7, 7)]);
  deckShape.holes.push(new THREE.Path([new THREE.Vector2(-1, -1), new THREE.Vector2(-1, 1), new THREE.Vector2(1, 1), new THREE.Vector2(1, -1)]));
  const deck = new THREE.Mesh(new THREE.ShapeGeometry(deckShape).rotateX(-Math.PI / 2).translate(0, RIM, 0), new THREE.ShaderMaterial({
    vertexShader: POS, uniforms: shared,
    fragmentShader: `${SCENE}
      varying vec3 vPos;
      void main(){
        vec2 q = abs(vPos.xz);
        float edge = max(q.x, q.y);                                   // 1 at the pool's lip
        vec2 g = abs(fract(vPos.xz*1.25 + 0.5) - 0.5);
        vec3 stone = mix(vec3(0.84, 0.82, 0.78), vec3(0.88, 0.86, 0.82), h21(floor(vPos.xz*1.25 + 0.5)));
        stone = mix(stone, vec3(0.78, 0.76, 0.72), smoothstep(0.482, 0.497, max(g.x, g.y)));
        stone = mix(vec3(0.95, 0.94, 0.92), stone, smoothstep(1.0, 1.14, edge));   // pale coping around the lip
        stone *= (0.62 + 0.45*uLight.y)*occlusion(vPos)*(0.9 + 0.1*smoothstep(1.0, 1.05, edge));
        gl_FragColor = vec4(mix(stone, vec3(0.91, 0.918, 0.929), smoothstep(1.9, 5.0, edge)), 1.0);
      }`,
  }));
  scene.add(deck);
  // Spray: droplets a splash throws up; each one that falls back makes its own little ripple
  const SPRAY = 420, sp = new Float32Array(SPRAY * 3), sv = new Float32Array(SPRAY * 3), sl = new Float32Array(SPRAY);
  const sprayGeo = new THREE.BufferGeometry();
  sprayGeo.setAttribute('position', new THREE.BufferAttribute(sp, 3).setUsage(THREE.DynamicDrawUsage));
  sprayGeo.setAttribute('life', new THREE.BufferAttribute(sl, 1).setUsage(THREE.DynamicDrawUsage));
  const spray = new THREE.Points(sprayGeo, new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 16 } }, transparent: true, depthWrite: false,
    vertexShader: 'attribute float life; uniform float uScale; varying float vL; void main(){ vL = life; vec4 mv = modelViewMatrix*vec4(position, 1.0); gl_Position = projectionMatrix*mv; gl_PointSize = life > 0.0 ? uScale*(0.55 + 0.45*life)/-mv.z : 0.0; }',
    // a bead of water: clear, with a bright glint toward the sun
    fragmentShader: 'varying float vL; void main(){ vec2 q = gl_PointCoord*2.0 - 1.0; float r = dot(q, q); if (r > 1.0) discard; vec3 c = mix(vec3(0.74, 0.88, 0.95), vec3(1.0), smoothstep(0.7, 0.0, length(q - vec2(-0.35, -0.35)))); gl_FragColor = vec4(c, (1.0 - r*r)*0.85); }',
  }));
  spray.frustumCulled = false;
  scene.add(spray);
  let sprayAt = 0;
  function throwSpray(x, z, r, speed, n) {
    for (let k = 0; k < n; k++) {
      const i = sprayAt++ % SPRAY, a = Math.random() * Math.PI * 2, out = 0.3 + Math.random() * 0.9;
      sp.set([x + Math.cos(a) * r, 0.01, z + Math.sin(a) * r], i * 3);
      sv.set([Math.cos(a) * out * speed * 0.35, (0.5 + Math.random()) * speed * 0.5, Math.sin(a) * out * speed * 0.35], i * 3);
      sl[i] = 1;
    }
  }
  function flySpray(dt) {
    let landed = 0;
    for (let i = 0; i < SPRAY; i++) {
      if (sl[i] <= 0) continue;
      sv[i * 3 + 1] -= 4.5 * dt;
      for (let k = 0; k < 3; k++) sp[i * 3 + k] += sv[i * 3 + k] * dt;
      sl[i] = Math.max(0.01, sl[i] - dt * 0.6);
      const x = sp[i * 3], y = sp[i * 3 + 1], z = sp[i * 3 + 2], inside = Math.abs(x) < 1 && Math.abs(z) < 1;
      if (y < (inside ? 0 : RIM) && sv[i * 3 + 1] < 0) { if (inside) { drop(x, z, 0.025, -0.0035); landed++; } sl[i] = 0; } // lands: a ripple, or gone on the deck
    }
    sprayGeo.attributes.position.needsUpdate = sprayGeo.attributes.life.needsUpdate = true;
    if (landed) effect('drip', Math.min(1, 0.2 + landed * 0.12), pad.connected ? 'gamepad' : who, true); // felt as they land, a tick per frame
  }

  const balls = BALLS.map((b, i) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), new THREE.ShaderMaterial({ vertexShader: POS, fragmentShader: `${SCENE}\nuniform int uIndex; varying vec3 vPos; void main(){ gl_FragColor = vec4(ball(vPos, uIndex), 1.0); }`, uniforms: { ...shared, uIndex: { value: i } } }));
    m.scale.setScalar(b.r);
    scene.add(m);
    const a = (i / BALLS.length) * Math.PI * 2 + 0.6;
    return { r: b.r, m, p: new THREE.Vector3(Math.cos(a) * 0.45, 0.02, Math.sin(a) * 0.45), v: new THREE.Vector3() };
  });

  // camera orbits the pool; on wide screens the pool sits right of the text, on tall ones below it
  let theta = 0.62, phi = 0.72, dist = 4, vTheta = 0, vPhi = 0;
  function layout() {
    const w = canvas.clientWidth, h = canvas.clientHeight, aspect = w / h;
    dist = clamp(4.1 / Math.min(1, aspect * 1.05), 4.1, 7.5);
    if (aspect > 1) camera.setViewOffset(w, h, -w * 0.16, 0, w, h); else camera.setViewOffset(w, h, 0, -h * 0.26, w, h); // below the caption
  }

  // Input: grab a ball (drag it, lift it, press harder to push it under), drag water to make waves, drag the deck to orbit
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hit = new THREE.Vector3(), sphere = new THREE.Sphere();
  const water = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), dragPlane = new THREE.Plane(), offset = new THREE.Vector3(), target = new THREE.Vector3();
  let dial = 0, mode = null, owner = null, grabbed = null, lastX = 0, lastY = 0, lastRun = -1, nDrops = 0, carryY = 0.3, who = 'mouse';
  const aim = (nx, ny) => { ndc.set(nx * 2 - 1, 1 - ny * 2); ray.setFromCamera(ndc, camera); };
  const pick = (assist = 1.15) => { // the controller gets a wider target: a thumbstick is not a mouse
    let best = null, bd = Infinity;
    for (const b of balls) { sphere.set(b.p, b.r * assist); if (ray.ray.intersectSphere(sphere, hit) && hit.distanceTo(ray.ray.origin) < bd) { bd = hit.distanceTo(ray.ray.origin); best = b; } }
    return best;
  };
  const drop = (x, z, radius, strength) => { if (nDrops < 8) drops[nDrops++].set(x, z, radius, strength); };
  const contacts = trackPointers(section, {
    surface: c => (c.id === owner && (grabbed || mode === 'orbit') ? null : SURFACES.water), // a held ball's drag, or the dial, is what you feel
    down: c => {
      // controller: A grabs (RT alone only pushes a held ball down)
      if (owner !== null || c.ui || (c.type === 'gamepad' && !pad.a)) return;
      aim(c.nx, c.ny);
      owner = c.id; lastX = c.nx; lastY = c.ny; lastRun = c.run; who = c.type;
      const pad_ = c.type === 'gamepad';
      grabbed = pick(pad_ ? 1.9 : 1.15);
      if (grabbed) {
        mode = 'ball';
        // with a controller the ball is carried level, just above the water: the stick steers it, triggers set depth
        carryY = Math.max(grabbed.p.y, 0.3);
        dragPlane.setFromNormalAndCoplanarPoint(pad_ ? water.normal : camera.getWorldDirection(target).negate(), grabbed.p);
        ray.ray.intersectPlane(dragPlane, hit);
        offset.copy(grabbed.p).sub(hit);
        if (pad_) offset.set(0, 0, 0);
        effect('grab', 0.6, c.type);
      } else if (ray.ray.intersectPlane(water, hit) && Math.abs(hit.x) < 1 && Math.abs(hit.z) < 1) {
        mode = 'water';
        drop(hit.x, hit.z, 0.06, -(0.012 + c.pressure * 0.02));
        throwSpray(hit.x, hit.z, 0.03, 1 + c.pressure * 1.2, 6 + Math.round(c.pressure * 8));
        effect('plip', 0.3 + c.pressure * 0.5, c.type);
      } else mode = pad_ ? null : 'orbit'; // the right stick orbits for controllers
    },
    up: c => { if (c.id === owner) { if (grabbed) effect('release', 0.5, c.type); owner = null; mode = null; grabbed = null; } }, // let go
  });
  // touches that land on a ball keep the page from scrolling, so balls can be dragged anywhere
  canvas.addEventListener('touchstart', e => {
    const r = canvas.getBoundingClientRect(), t = e.touches[0];
    aim((t.clientX - r.left) / r.width, (t.clientY - r.top) / r.height);
    if (pick()) e.preventDefault();
  }, { passive: false });
  canvas.addEventListener('keydown', e => {
    const k = { ArrowLeft: [-1.6, 0], ArrowRight: [1.6, 0], ArrowUp: [0, 0.9], ArrowDown: [0, -0.9] }[e.key];
    if (k) { vTheta += k[0]; vPhi += k[1]; e.preventDefault(); }
    if (e.key === ' ') { dropBall(); e.preventDefault(); }
    if (e.key === 'r' || e.key === 'R') { reset(); e.preventDefault(); }
    if (e.key === 'Enter') { drop(0, 0, 0.12, -0.05); e.preventDefault(); }
  });

  // put everything back: balls home, water still
  function reset() {
    balls.forEach((b, i) => { const a = (i / balls.length) * Math.PI * 2 + 0.6; b.p.set(Math.cos(a) * 0.45, 0.6 + i * 0.15, Math.sin(a) * 0.45); b.v.set(0, 0, 0); });
    renderer.setClearColor(0x000000, 0); // flat water is height 0, not the page colour
    for (const rt of [simA, simB]) { renderer.setRenderTarget(rt); renderer.clear(); }
    renderer.setRenderTarget(null);
    renderer.setClearColor(PAPER, 1);
  }
  function dropBall() {
    const b = balls.find(o => o !== grabbed && o.p.y < 0.2) || balls.find(o => o !== grabbed);
    b.p.set((Math.random() - 0.5) * 1.2, 0.9, (Math.random() - 0.5) * 1.2); b.v.set(0, 0, 0);
  }
  function physics(dt) {
    for (const b of balls) {
      if (b === grabbed) continue;
      const sub = clamp((b.r - b.p.y) / (2 * b.r), 0, 1); // fraction under water
      const wasAbove = b.p.y > 0;
      b.v.y += (-3.2 + (sub * 3.2) / 0.45) * dt;         // floats about 45% under
      b.v.multiplyScalar(Math.exp(-dt * (0.3 + 3.4 * sub)));
      b.p.addScaledVector(b.v, dt);
      for (const ax of ['x', 'z']) if (Math.abs(b.p[ax]) > 1 - b.r) {
        if (Math.abs(b.v[ax]) > 0.5) effect('knock', Math.min(1, Math.abs(b.v[ax]) * 0.35), pad.connected ? 'gamepad' : who); // against the tiles
        b.p[ax] = Math.sign(b.p[ax]) * (1 - b.r); b.v[ax] *= -0.45;
      }
      if (b.p.y < -1 + b.r) { b.p.y = -1 + b.r; b.v.y *= -0.3; }
      if (wasAbove && b.p.y <= 0 && b.v.y < -1.2) { // splash: felt, heard and thrown
        effect(b.v.y < -3 ? 'thud' : 'splash', Math.min(1, -b.v.y / 4), pad.connected ? 'gamepad' : who);
        throwSpray(b.p.x, b.p.z, b.r * 0.9, -b.v.y, Math.round(10 + 34 * Math.min(1, -b.v.y / 4) * (b.r / 0.2)));
      }
    }
    for (let i = 0; i < balls.length; i++) for (let j = i + 1; j < balls.length; j++) {
      const a = balls[i], b = balls[j], d = target.copy(b.p).sub(a.p), len = d.length(), min = a.r + b.r;
      if (len >= min || len === 0) continue;
      d.divideScalar(len);
      const wa = a === grabbed ? 0 : b === grabbed ? 1 : 0.5;  // a held ball doesn't give way
      a.p.addScaledVector(d, -(min - len) * wa);
      b.p.addScaledVector(d, (min - len) * (1 - wa));
      const rel = target.copy(b.v).sub(a.v).dot(d);
      if (rel < 0) {
        if (a !== grabbed) a.v.addScaledVector(d, rel * 0.8);
        if (b !== grabbed) b.v.addScaledVector(d, -rel * 0.8);
        if (rel < -0.4) effect('knock', Math.min(1, -rel * 0.45), pad.connected ? 'gamepad' : who); // balls knock together
      }
    }
  }
  const pass = (m, rt) => { quad.material = m; renderer.setRenderTarget(rt); renderer.render(quadScene, quadCam); };
  let dirty = true;

  return {
    frame(t, dt) {
      if (fit(renderer, camera) || dirty) { layout(); dirty = false; }
      const c = owner !== null ? contacts.get(owner) : firstContact(contacts);
      if (c && c.id === owner && c.down) {
        aim(c.nx, c.ny);
        if (c.type === 'gamepad' && grabbed && !pad.a) { owner = null; mode = null; grabbed = null; } // let go of A: it drops
        else if (mode === 'ball' && grabbed && ray.ray.intersectPlane(c.type === 'gamepad' ? dragPlane.set(water.normal, -carryY) : dragPlane, hit)) {
          target.copy(hit).add(offset);
          if (c.type === 'pen') target.y -= Math.max(0, c.pressure - 0.25) * 0.6; // lean on the pen to push it under
          if (c.type === 'gamepad') {                                                // RT pushes it under, LT lifts it
            carryY = damp(carryY, 0.3 + pad.lt * 0.5 - pad.rt * 1.15, 6, dt);
            target.y = carryY;
          }
          // you feel the water: a rumble that grows with how fast the ball is dragged through it
          const wet = clamp((grabbed.r - target.y) / (2 * grabbed.r), 0, 1), speed = target.distanceTo(grabbed.p) / Math.max(dt, 1 / 120);
          if (c.type !== 'gamepad') feel('pool', target.distanceTo(grabbed.p) * 260, dt * 1000, wet, wet > 0.05 ? SURFACES.water : SURFACES.glass, c.type); // the water drags back
          if (c.type === 'gamepad') rumble(Math.max(wet * 0.08, wet > 0.05 ? Math.min(0.6, wet * speed * 0.35) : 0), 60, pad.rt * 0.6);
          target.x = clamp(target.x, -1 + grabbed.r, 1 - grabbed.r);
          target.z = clamp(target.z, -1 + grabbed.r, 1 - grabbed.r);
          target.y = clamp(target.y, -1 + grabbed.r, 1.1);
          grabbed.v.copy(target).sub(grabbed.p).divideScalar(Math.max(dt, 1 / 120)).clampLength(0, 6);
          grabbed.p.copy(target);
        } else if (mode === 'water' && c.run === lastRun && ray.ray.intersectPlane(water, hit) && Math.abs(hit.x) < 1 && Math.abs(hit.z) < 1) {
          const moved = Math.hypot(c.nx - lastX, c.ny - lastY);
          if (moved > 0.002) drop(hit.x, hit.z, 0.05, -Math.min(moved * 0.5, 0.02) * (0.6 + c.pressure));
        } else if (mode === 'orbit' && c.run === lastRun && dt > 0) {
          vTheta = damp(vTheta, (-(c.nx - lastX) * 5) / dt, 30, dt);
          dial += Math.abs(c.nx - lastX) * 5 + Math.abs(c.ny - lastY) * 3;
          if (dial > 0.07) { dial = 0; effect('tick', 0.45, c.type, true); } // the camera turns in notches, like a dial
          vPhi = damp(vPhi, ((c.ny - lastY) * 3) / dt, 30, dt);
        }
        lastX = c.nx; lastY = c.ny; lastRun = c.run;
      }
      if (pad.orbit === section) {
        vTheta += pad.rx * dt * 6; vPhi -= pad.ry * dt * 4;
        if (pad.hits[2]) dropBall();                                    // X: drop a ball in from above
        if (pad.hits[1]) { reset(); rumble(0.3, 60); }                  // B: start over
        if (pad.hits[3]) { const r = section.getBoundingClientRect(); aim((pad.x - r.left) / r.width, (pad.y - r.top) / r.height); // Y: a big wave under the cursor
          if (ray.ray.intersectPlane(water, hit) && Math.abs(hit.x) < 1 && Math.abs(hit.z) < 1) { drop(hit.x, hit.z, 0.14, -0.06); rumble(0.5, 120); } }
      }
      if (mode !== 'orbit') { vTheta = damp(vTheta, 0, 4, dt); vPhi = damp(vPhi, 0, 4, dt); }
      theta += vTheta * dt;
      phi = clamp(phi + vPhi * dt, 0.28, 1.4);
      camera.position.set(Math.cos(phi) * Math.sin(theta), Math.sin(phi), Math.cos(phi) * Math.cos(theta)).multiplyScalar(dist).add(target.set(0, -0.3, 0));
      camera.lookAt(0, -0.3, 0);

      // simulate: balls move, water answers, one step per 60 Hz frame
      spray.material.uniforms.uScale.value = 15 * renderer.getPixelRatio() * Math.min(1.4, canvas.clientHeight / 800 + 0.3);
      flySpray(Math.min(dt, 1 / 30));
      const steps = clamp(Math.round(dt * 60), 1, 3);
      for (let s = 0; s < steps; s++) {
        balls.forEach((b, i) => old[i].copy(now[i]));
        physics(1 / 60);
        balls.forEach((b, i) => { now[i].set(b.p.x, b.p.y, b.p.z, b.r); if (s === 0 && old[i].w === 0) old[i].copy(now[i]); });
        simMat.uniforms.uPrev.value = simA.texture;
        simMat.uniforms.uCount.value = s === 0 ? nDrops : 0;
        pass(simMat, simB);
        [simA, simB] = [simB, simA];
      }
      nDrops = 0;
      normMat.uniforms.uH.value = simA.texture;
      pass(normMat, normals);
      // caustics: cleared to black, then every beam adds its light
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(caus);
      renderer.clear();
      renderer.autoClear = false;
      renderer.render(causticScene, quadCam);
      renderer.autoClear = true;
      renderer.setClearColor(PAPER, 1);
      renderer.setRenderTarget(null);
      shared.uTime.value += dt * (reduced ? 0 : 1);
      balls.forEach(b => b.m.position.copy(b.p));
      renderer.render(scene, camera);
    },
  };
}

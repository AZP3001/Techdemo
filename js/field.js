// 04 Field — up to 100k points placed by the GPU each frame, morphing between shapes and parted by a pointer ray.
import * as THREE from 'three';
import { makeRenderer, fit, trackPointers, firstContact, reduced, damp, clamp, effect, SURFACES } from './common.js';
import { pad } from './pad.js';

const VERT = /* glsl */ `
attribute vec3 aA, aB, aC; attribute float aR;
uniform float uTime, uMorph, uForce, uRadius, uSize;
uniform vec3 uRayO, uRayD;
varying float vFade, vR;
varying vec3 vCol;
vec3 shape(float i){ return i < 0.5 ? aA : (i < 1.5 ? aB : aC); }
void main(){
  float i0 = mod(floor(uMorph), 3.0);
  float f = smoothstep(0.0, 1.0, clamp(fract(uMorph)*1.8 - aR*0.8, 0.0, 1.0)); // staggered, so the shape pours over
  vec3 p = mix(shape(i0), shape(mod(i0 + 1.0, 3.0)), f);
  p += 0.022*vec3(sin(p.y*4.0 + uTime*0.7 + aR*6.28), sin(p.z*4.0 + uTime*0.8), sin(p.x*4.0 + uTime*0.6 + aR*3.0));
  // part the field around the pointer ray, like a magnet drawn through iron filings
  vec3 c = uRayO + uRayD*dot(p - uRayO, uRayD);
  vec3 d = p - c;
  float l = length(d) + 1e-4;
  p += d/l*uForce*exp(-l*l/(uRadius*uRadius));
  vec4 mv = modelViewMatrix*vec4(p, 1.0);
  gl_Position = projectionMatrix*mv;
  gl_PointSize = uSize*(0.55 + aR*0.9)/-mv.z;
  vFade = smoothstep(10.5, 5.0, -mv.z);
  vR = aR;
  // pearlescent: thin-film colour from the angle between the particle's outward direction and the eye
  vec4 wp = modelMatrix*vec4(p, 1.0);
  float ct = abs(dot(normalize(mat3(modelMatrix)*p), normalize(cameraPosition - wp.xyz)));
  vCol = 0.72 + 0.28*cos(6.2831*(ct*1.3 + aR*0.25 + vec3(0.0, 0.33, 0.67)));
}`;

const FRAG = /* glsl */ `
uniform vec3 uInk;
varying float vFade, vR;
varying vec3 vCol;
void main(){
  vec2 q = gl_PointCoord*2.0 - 1.0;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  float lit = 0.78 + 0.22*(-q.x - q.y)*0.7; // tiny lit bead, light from the top left
  gl_FragColor = vec4(mix(uInk, vCol, 0.35)*lit, smoothstep(1.0, 0.45, r2)*(0.25 + 0.6*vFade));
}`;

function shapes(n) {
  const A = new Float32Array(n * 3), B = new Float32Array(n * 3), C = new Float32Array(n * 3), R = new Float32Array(n);
  const g = () => (Math.random() + Math.random() + Math.random() - 1.5) * 0.8; // soft gaussian-ish jitter
  // Lorenz attractor, integrated once on the CPU
  let x = 0.1, y = 0, z = 0;
  for (let i = 0; i < 1500; i++) { const dt = 0.005; [x, y, z] = [x + 10 * (y - x) * dt, y + (x * (28 - z) - y) * dt, z + (x * y - (8 / 3) * z) * dt]; }
  for (let i = 0; i < n; i++) {
    // sphere shell (Fibonacci lattice)
    const sy = 1 - (2 * (i + 0.5)) / n, sr = Math.sqrt(1 - sy * sy), sa = i * 2.399963, rad = 1.15 + g() * 0.03;
    A.set([Math.cos(sa) * sr * rad, sy * rad, Math.sin(sa) * sr * rad], i * 3);
    // trefoil knot tube
    const t = Math.random() * Math.PI * 2, kr = 2 + Math.cos(3 * t);
    B.set([kr * Math.cos(2 * t) * 0.42 + g() * 0.09, kr * Math.sin(2 * t) * 0.42 + g() * 0.09, -Math.sin(3 * t) * 0.42 + g() * 0.09], i * 3);
    // Lorenz trajectory
    for (let s = 0; s < 3; s++) { const dt = 0.0035; [x, y, z] = [x + 10 * (y - x) * dt, y + (x * (28 - z) - y) * dt, z + (x * y - (8 / 3) * z) * dt]; }
    C.set([x / 17 + g() * 0.01, (z - 25) / 17 + g() * 0.01, y / 17], i * 3);
    R[i] = Math.random();
  }
  return { A, B, C, R };
}

export function field(section) {
  const canvas = section.querySelector('canvas');
  const renderer = makeRenderer(canvas);
  renderer.setClearColor('#0f1115');
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 50);
  camera.position.z = 6.5;

  const n = innerWidth < 700 ? 55000 : 100000;
  const { A, B, C, R } = shapes(n);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(A, 3));
  geo.setAttribute('aA', new THREE.BufferAttribute(A, 3));
  geo.setAttribute('aB', new THREE.BufferAttribute(B, 3));
  geo.setAttribute('aC', new THREE.BufferAttribute(C, 3));
  geo.setAttribute('aR', new THREE.BufferAttribute(R, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 3);
  const u = {
    uTime: { value: 0 }, uMorph: { value: 0 }, uForce: { value: 0 }, uRadius: { value: 0.45 }, uSize: { value: 18 },
    uRayO: { value: new THREE.Vector3(0, 0, 99) }, uRayD: { value: new THREE.Vector3(0, 0, -1) }, uInk: { value: new THREE.Color('#e9ecef') },
  };
  const points = new THREE.Points(geo, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: u, transparent: true, depthWrite: false }));
  scene.add(points);

  let target = 0, since = 0;
  const morph = () => { target = Math.floor(target) + 1; since = 0; };
  let start = null;
  const contacts = trackPointers(section, { // fine sand
    surface: SURFACES.sand,
    down: c => { start = { x: c.nx, y: c.ny }; effect('press', 0.2, c.type); },
    up: c => { if (start && Math.hypot(c.nx - start.x, c.ny - start.y) < 0.012) { morph(); effect('whoosh', 0.5, c.type); } start = null; },
  });
  canvas.addEventListener('keydown', e => {
    const k = { ArrowLeft: [0, -2.5], ArrowRight: [0, 2.5], ArrowUp: [-2, 0], ArrowDown: [2, 0] }[e.key];
    if (k) { velX += k[0]; velY += k[1]; e.preventDefault(); }
    if (e.key === ' ' || e.key === 'Enter') { morph(); e.preventDefault(); }
  });

  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), inv = new THREE.Matrix4();
  let rotX = 0.3, rotY = 0, velX = 0, velY = 0, drag = null, force = 0;

  return {
    frame(t, dt) {
      fit(renderer, camera);
      u.uSize.value = 11 * renderer.getPixelRatio() * Math.min(1, canvas.clientHeight / 800 + 0.3);
      const aspect = canvas.clientWidth / canvas.clientHeight;
      points.position.set(aspect > 1 ? Math.min(1.6, aspect * 0.75) : 0, aspect > 1 ? 0 : -1.05, 0);
      points.scale.setScalar(aspect > 1 ? 1 : 0.72);
      const c = firstContact(contacts);
      let f = 0;
      if (c) {
        ndc.set(c.nx * 2 - 1, 1 - c.ny * 2);
        ray.setFromCamera(ndc, camera);
        points.updateMatrixWorld();
        inv.copy(points.matrixWorld).invert();
        u.uRayO.value.copy(ray.ray.origin).applyMatrix4(inv);
        u.uRayD.value.copy(ray.ray.direction).transformDirection(inv);
        f = 0.22 + (c.down ? c.pressure * 0.7 : 0);
        if (c.down && drag && dt > 0) {
          velY = damp(velY, ((c.nx - drag.x) * 6) / dt, 25, dt);
          velX = damp(velX, ((c.ny - drag.y) * 4) / dt, 25, dt);
        }
        drag = c.down ? { x: c.nx, y: c.ny } : null;
      } else drag = null;
      if (pad.orbit === section) { velY += pad.rx * dt * 8; velX += pad.ry * dt * 8; f += pad.rt * 0.7 - pad.lt * 0.6; }
      if (!drag) { velX = damp(velX, 0, 1.6, dt); velY = damp(velY, 0, 1.1, dt); }
      force = damp(force, f, 6, dt);
      u.uForce.value = force;
      u.uRadius.value = 0.35 + Math.abs(force) * 0.4;

      rotY += velY * dt + (reduced ? 0 : dt * 0.08);
      rotX = clamp(rotX + velX * dt, -1.2, 1.2);
      points.rotation.set(rotX, rotY, 0);

      since += dt;
      if (!reduced && since > 11) morph();
      u.uMorph.value = damp(u.uMorph.value, target, reduced ? 6 : 1.3, dt);
      u.uTime.value += dt * (reduced ? 0.15 : 1);
      renderer.render(scene, camera);
    },
  };
}

// 01 Prism — a liquid glass body with real transmission and dispersion, floating over an op-art plate.
import * as THREE from 'three';
import { makeRenderer, fit, studioEnv, trackPointers, firstContact, reduced, damp, clamp, tilt, effect, SURFACES, CAUSTIC } from './common.js';
import { pad } from './pad.js';

const PAPER = '#e8eaed', INK = '#101216';

// Ashima 3D simplex noise (MIT, Ian McEwan / Stefan Gustavson)
const NOISE = /* glsl */ `
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  vec3 ns=0.142857142857*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
uniform float uTime, uHover, uPress;
uniform vec3 uPointer;
// Radial offset of a unit-sphere point: slow liquid noise + a bulge and ripples reaching for the pointer
float disp(vec3 d){
  float n = snoise(d*1.0 + vec3(0.0, 0.0, uTime*0.22))*0.11 + snoise(d*2.4 - uTime*0.17)*0.022;
  float c = clamp(dot(d, uPointer), -1.0, 1.0);
  float a = acos(c);
  float reach = 0.09*uHover + 0.34*uPress;
  return n + pow(max(c, 0.0), 5.0)*reach + sin(a*13.0 - uTime*5.0)*exp(-a*2.2)*0.03*(uHover + 2.0*uPress);
}
vec3 bodyAt(vec3 d){ return d*(1.0 + disp(d)); }
`;

export function prism(section) {
  const canvas = section.querySelector('canvas');
  const renderer = makeRenderer(canvas);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.setClearColor(PAPER);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 60);
  camera.position.z = 8;
  scene.environment = studioEnv(renderer);

  // Op-art plate behind the glass: refraction needs something to bend.
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ toneMapped: false }));
  plate.position.z = -3.5;
  scene.add(plate);

  const uniforms = { uTime: { value: 0 }, uHover: { value: 0 }, uPress: { value: 0 }, uPointer: { value: new THREE.Vector3(0, 0, 1) } };

  // The body throws light onto the plate (lit from the top left): a soft shadow, a caustic web focused inside it,
  // and a spectral rim where light refracted at its edge splits into colours.
  const cast = { uShadow: { value: new THREE.Vector3(0.7, 0.4, 0.2) }, uAspect: { value: 1 } };
  plate.material.onBeforeCompile = s => {
    Object.assign(s.uniforms, cast, { uTime: uniforms.uTime, uPress: uniforms.uPress });
    s.fragmentShader = s.fragmentShader
      .replace('void main() {', `uniform vec3 uShadow; uniform float uAspect, uTime, uPress;\n${CAUSTIC}\nvoid main() {`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec2 dq = (vMapUv - uShadow.xy)*vec2(uAspect, 1.0)/uShadow.z;
        float r = length(dq);
        if (r < 1.6) {
          diffuseColor.rgb *= 1.0 - 0.24*smoothstep(1.05, 0.3, r);
          vec2 cp = dq*2.4;
          float ct = uTime*0.55;
          vec3 c = vec3(caustic(cp, ct), caustic(cp*1.035, ct), caustic(cp*1.07, ct));
          diffuseColor.rgb += c*smoothstep(0.8, 0.1, r)*(0.35 + 0.6*uPress);
          float e = r - 0.92;
          diffuseColor.rgb += (0.13 + 0.2*uPress)*vec3(exp(-pow((e + 0.035)*22.0, 2.0)), exp(-pow(e*22.0, 2.0)), exp(-pow((e - 0.035)*22.0, 2.0)));
        }`);
  };
  const glass = new THREE.MeshPhysicalMaterial({
    roughness: 0.03, transmission: 1, thickness: 1.6, ior: 1.5, dispersion: 5,
    attenuationColor: new THREE.Color('#dfe8f2'), attenuationDistance: 4, specularIntensity: 1,
  });
  glass.onBeforeCompile = s => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader
      .replace('void main() {', NOISE + 'void main() {')
      .replace('#include <beginnormal_vertex>', `
        vec3 d0 = normalize(position);
        vec3 tg = normalize(cross(d0, abs(d0.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
        vec3 bt = cross(d0, tg);
        vec3 p0 = bodyAt(d0);
        vec3 objectNormal = normalize(cross(bodyAt(normalize(d0 + tg*0.01)) - p0, bodyAt(normalize(d0 + bt*0.01)) - p0));`)
      .replace('#include <begin_vertex>', 'vec3 transformed = p0;');
  };

  const group = new THREE.Group();
  scene.add(group);
  const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(1, innerWidth < 700 ? 28 : 44), glass);
  group.add(blob);

  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.62, 0.013, 12, 240), new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.1 }));
  ring.rotation.set(1.25, 0.2, 0);
  group.add(ring);

  const gemMat = glass.clone();
  gemMat.onBeforeCompile = () => {};
  Object.assign(gemMat, { flatShading: true, thickness: 0.45, dispersion: 9, attenuationDistance: Infinity });
  const gems = new THREE.Group();
  group.add(gems);
  for (let i = 0; i < 7; i++) {
    const g = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), gemMat);
    const a = (i / 7) * Math.PI * 2;
    g.position.set(Math.cos(a) * 2.05, Math.sin(i * 2.3) * 0.45, Math.sin(a) * 2.05);
    g.scale.y = 1.7;
    g.userData.spin = 0.4 + (i % 3) * 0.3;
    gems.add(g);
  }
  gems.rotation.x = 0.25;

  // Layout: where the glass sits, and the plate texture drawn to match the viewport.
  let focus = { u: 0.66, v: 0.5 }, base = 1, shadowR = 0.2;
  const O = 1.12; // plate overscan, so the camera can drift for parallax without showing its edge
  function layout() {
    const w = canvas.clientWidth, h = canvas.clientHeight, aspect = w / h, portrait = aspect < 0.9;
    focus = portrait ? { u: 0.5, v: 0.25 } : { u: 0.67, v: 0.5 };
    const block = portrait ? { w: 0.86, h: 0.28 } : { w: 0.44, h: 0.72 };
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const vh0 = 2 * tan * camera.position.z, vw0 = vh0 * aspect;
    const vhP = 2 * tan * (camera.position.z - plate.position.z);
    plate.scale.set(vhP * aspect * O, vhP * O, 1);
    group.position.set((focus.u - 0.5) * vw0, (0.5 - focus.v) * vh0, 0);
    base = 0.33 * Math.min(block.w * vw0, block.h * vh0);
    const R = (base * 1.1) / vh0; // shadow radius as a fraction of the screen height
    const toPlate = f => 0.5 + (f - 0.5) / O;
    shadowR = R / O;
    cast.uShadow.value.set(toPlate(focus.u + (0.42 * R) / aspect), toPlate(1 - focus.v - 0.55 * R), shadowR);
    cast.uAspect.value = aspect;

    const k = Math.min(2048 / (w * O), Math.min(devicePixelRatio, 2));
    const c = document.createElement('canvas');
    c.width = Math.round(w * k * O); c.height = Math.round(h * k * O);
    const ctx = c.getContext('2d');
    ctx.fillStyle = PAPER; ctx.fillRect(0, 0, c.width, c.height);
    const sw0 = w * k, sh0 = h * k; // the on-screen part of the plate, centred in the overscanned canvas
    ctx.translate((c.width - sw0) / 2, (c.height - sh0) / 2);
    const bx = (focus.u - block.w / 2) * sw0, by = (focus.v - block.h / 2) * sh0, bw = block.w * sw0, bh = block.h * sh0;
    const n = portrait ? 11 : 13, sw = bw / (n * 2 - 1);
    ctx.fillStyle = INK;
    for (let i = 0; i < n; i++) ctx.fillRect(bx + i * 2 * sw, by, sw, bh);
    // technical-drawing furniture: frame, ticks, aperture circle, captions
    const lw = Math.max(1, sw0 / 1600), m = sw * 0.9, fs = Math.max(10, sw0 / 120);
    ctx.strokeStyle = 'rgba(16,18,22,.4)'; ctx.lineWidth = lw;
    ctx.strokeRect(bx - m, by - m, bw + 2 * m, bh + 2 * m);
    for (let i = 0; i <= n * 2 - 1; i++) { ctx.beginPath(); ctx.moveTo(bx + i * sw, by - m); ctx.lineTo(bx + i * sw, by - m - (i % 2 ? sw * 0.25 : sw * 0.5)); ctx.stroke(); }
    ctx.beginPath(); ctx.arc(bx + bw / 2, by + bh / 2, Math.min(bw, bh) * 0.46, 0, Math.PI * 2); ctx.stroke();
    ctx.font = `${fs}px "JetBrains Mono", ui-monospace, monospace`; ctx.fillStyle = 'rgba(16,18,22,.62)';
    ctx.fillText('FIG. 01 — DISPERSION', bx - m, by + bh + m + fs * 1.7);
    ctx.textAlign = 'right';
    ctx.fillText('n = 1.50 · V ≈ 30 · λ 400–700 nm', bx + bw + m, by + bh + m + fs * 1.7);
    plate.material.map?.dispose();
    plate.material.map = new THREE.CanvasTexture(c);
    plate.material.map.colorSpace = THREE.SRGBColorSpace;
    plate.material.map.anisotropy = 4;
    plate.material.needsUpdate = true;
  }
  let dirty = true;
  document.fonts?.ready.then(() => (dirty = true));

  // Input
  const contacts = trackPointers(section, { surface: SURFACES.glass, down: c => effect('press', 0.4, c.type) });
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hit = new THREE.Vector3(), local = new THREE.Vector3(), sphere = new THREE.Sphere();
  let rotX = 0.15, rotY = 0, velX = 0, velY = 0, leanX = 0, leanY = 0, pulse = 0, drag = null, intro = reduced ? 1 : -0.25;
  canvas.addEventListener('keydown', e => {
    const k = { ArrowLeft: [0, -2.5], ArrowRight: [0, 2.5], ArrowUp: [-2, 0], ArrowDown: [2, 0] }[e.key];
    if (k) { velX += k[0]; velY += k[1]; e.preventDefault(); }
    if (e.key === ' ' || e.key === 'Enter') { pulse = 1; e.preventDefault(); }
  });

  return {
    frame(t, dt) {
      if (fit(renderer, camera) || dirty) { layout(); dirty = false; }
      const c = firstContact(contacts);
      let hover = 0, press = 0;
      if (c) {
        ndc.set(c.nx * 2 - 1, 1 - c.ny * 2);
        ray.setFromCamera(ndc, camera);
        sphere.set(group.position, group.scale.x * 1.3);
        if (ray.ray.intersectSphere(sphere, hit)) {
          blob.worldToLocal(local.copy(hit)).normalize();
          uniforms.uPointer.value.lerp(local, 1 - Math.exp(-14 * dt)).normalize();
          hover = 1;
        }
        leanY = damp(leanY, (c.nx - focus.u) * 0.6, 4, dt);
        leanX = damp(leanX, (c.ny - focus.v) * 0.5, 4, dt);
        if (c.down) {
          press = c.pressure;
          if (drag && dt > 0) {
            velY = damp(velY, ((c.nx - drag.x) * 7) / dt, 25, dt);
            velX = damp(velX, ((c.ny - drag.y) * 5) / dt, 25, dt);
          }
          drag = { x: c.nx, y: c.ny };
        } else drag = null;
      } else drag = null;
      if (pad.orbit === section) { velY += pad.rx * dt * 9; velX += pad.ry * dt * 9; press = Math.max(press, pad.rt); }
      if (!drag) { velX = damp(velX, 0, 1.6, dt); velY = damp(velY, 0, 1.1, dt); }
      pulse = damp(pulse, 0, 3, dt);
      // on arrival the glass pours itself into shape: an elastic swell, wobbling as it settles
      intro = Math.min(1, intro + dt / 2.4);
      const i = Math.max(intro, 0), grow = i >= 1 ? 1 : 1 + Math.pow(2, -10 * i) * Math.sin((i * 10 - 0.75) * 2.0944);
      group.scale.setScalar(base * Math.max(0.02, grow));
      cast.uShadow.value.z = shadowR * Math.max(0.02, grow); // the shadow grows with the glass
      pulse = Math.max(pulse, (1 - i) * 0.9);
      // parallax: the eye drifts with the pointer (or the phone's tilt), so the glass floats in front of the plate
      camera.position.x = damp(camera.position.x, (c && c.type !== 'touch' ? (c.nx - 0.5) * 0.5 : 0) + tilt.x * 0.35, 3, dt);
      camera.position.y = damp(camera.position.y, (c && c.type !== 'touch' ? (0.5 - c.ny) * 0.32 : 0) - tilt.y * 0.25, 3, dt);

      rotY += velY * dt + (reduced ? 0 : dt * 0.12);
      rotX = clamp(rotX + velX * dt, -1.1, 1.1);
      const scroll = clamp(-section.getBoundingClientRect().top / innerHeight, 0, 1);
      group.rotation.set(rotX + leanX + scroll * 0.9, rotY + leanY, 0);
      gems.rotation.y = -t * (reduced ? 0.02 : 0.22);
      for (const g of gems.children) g.rotation.y = t * g.userData.spin;
      ring.rotation.z = t * (reduced ? 0.02 : 0.15);

      uniforms.uTime.value += dt * (reduced ? 0.25 : 1);
      uniforms.uHover.value = damp(uniforms.uHover.value, hover, 5, dt);
      uniforms.uPress.value = damp(uniforms.uPress.value, Math.max(press, pulse), 7, dt);
      glass.dispersion = 3.5 + uniforms.uPress.value * 5;
      glass.thickness = 1.5 + uniforms.uPress.value * 0.8;
      renderer.render(scene, camera);
    },
  };
}

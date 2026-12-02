// 03 Bubbles — soap films: thin-film interference colours that swirl as the film drains. Pop them, blow new ones,
// push them around with the air your pointer drags along, and tilt your phone to make them rise sideways.
import * as THREE from 'three';
import { makeRenderer, fit, trackPointers, firstContact, reduced, damp, clamp } from './common.js';
import { pad, rumble } from './pad.js';

const SPRAY = 480;

// Film thickness: swirled bands, thicker toward the bottom where gravity drains the film. Tiles around the sphere.
function filmMap() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 128;
  const ctx = c.getContext('2d'), img = ctx.createImageData(256, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 256; x++) {
    const u = (x / 256) * Math.PI * 2, v = (y / 128) * Math.PI;
    const s = 0.5 + 0.22 * Math.sin(u * 3 + Math.sin(v * 5) * 2) + 0.18 * Math.sin(v * 7 + Math.cos(u * 2) * 3) + 0.25 * (v / Math.PI - 0.5);
    const o = (y * 256 + x) * 4;
    img.data[o] = img.data[o + 1] = img.data[o + 2] = clamp(s, 0, 1) * 255;
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

export function bubbles(section) {
  const canvas = section.querySelector('canvas');
  const renderer = makeRenderer(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 50);
  camera.position.z = 10;
  // Outdoor light for the films to mirror: bright overcast sky above, dark ground, one window to the left
  const sky = new THREE.Scene();
  sky.add(new THREE.Mesh(new THREE.SphereGeometry(20, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.0); }',
    fragmentShader: 'varying vec3 vP; void main(){ float y = normalize(vP).y; gl_FragColor = vec4(mix(vec3(0.01, 0.012, 0.016), vec3(1.5, 1.6, 1.8), smoothstep(-0.05, 0.75, y)), 1.0); }',
  })));
  const win = new THREE.Mesh(new THREE.PlaneGeometry(5, 7), new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 5, 5) }));
  win.position.set(-12, 3, 8); win.lookAt(0, 0, 0); sky.add(win);
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(sky, 0.01).texture;
  pm.dispose();

  // A dark room with one soft window, top left. Linear colours, so bubbles see exactly what's behind them.
  const room = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.0); }',
    fragmentShader: `varying vec2 vUv;
      void main(){
        vec2 p = (vUv - vec2(0.25, 0.92))*vec2(1.0, 1.5);
        gl_FragColor = vec4(mix(vec3(0.0025, 0.0032, 0.0048), vec3(0.03, 0.04, 0.055), exp(-dot(p, p)*2.6)), 1.0);
        #include <colorspace_fragment>
      }`,
  }));
  room.position.z = -6;
  scene.add(room);

  const uTime = { value: 0 };
  const film = new THREE.MeshPhysicalMaterial({
    roughness: 0.04, transmission: 1, thickness: 0, ior: 1.33, side: THREE.DoubleSide,
    iridescence: 1, iridescenceIOR: 1.33, iridescenceThicknessMinimum: 120, iridescenceThicknessMaximum: 820, iridescenceThicknessMap: filmMap(),
    specularIntensity: 1, envMapIntensity: 1.5,
  });
  film.onBeforeCompile = s => {
    s.uniforms.uTime = uTime;
    s.vertexShader = s.vertexShader.replace('void main() {', 'uniform float uTime;\nvoid main() {').replace('#include <begin_vertex>', `#include <begin_vertex>
      float ph = float(gl_InstanceID)*2.17; // each film wobbles on its own
      transformed *= 1.0 + 0.03*sin(position.y*3.0 + uTime*2.3 + ph)*sin(position.x*2.0 - uTime*1.7 + ph);`);
  };
  const n = innerWidth < 700 ? 14 : 24;
  const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 48, 32), film, n);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  scene.add(mesh);

  // Spray from popped films
  const sp = new Float32Array(SPRAY * 3), sv = new Float32Array(SPRAY * 3), sl = new Float32Array(SPRAY);
  const sprayGeo = new THREE.BufferGeometry();
  sprayGeo.setAttribute('position', new THREE.BufferAttribute(sp, 3).setUsage(THREE.DynamicDrawUsage));
  sprayGeo.setAttribute('life', new THREE.BufferAttribute(sl, 1).setUsage(THREE.DynamicDrawUsage));
  const spray = new THREE.Points(sprayGeo, new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 1 } }, transparent: true, depthWrite: false,
    vertexShader: 'attribute float life; uniform float uScale; varying float vL; void main(){ vL = life; vec4 mv = modelViewMatrix*vec4(position, 1.0); gl_Position = projectionMatrix*mv; gl_PointSize = life > 0.0 ? uScale*(0.4 + life)/-mv.z : 0.0; }',
    fragmentShader: 'varying float vL; void main(){ vec2 q = gl_PointCoord*2.0 - 1.0; if (dot(q, q) > 1.0) discard; gl_FragColor = vec4(0.86, 0.92, 0.98, vL*0.9); }',
  }));
  spray.frustumCulled = false;
  scene.add(spray);
  let sprayAt = 0;

  let W = 10, H = 6, ready = false;
  const B = Array.from({ length: n }, () => ({}));
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), axis = new THREE.Vector3(0.3, 1, 0.1).normalize(), v3 = new THREE.Vector3(), sc = new THREE.Vector3();
  let upX = 0; // sideways buoyancy from device tilt
  function spawn(b, x, y, small) {
    b.r = small ? 0.28 + Math.random() * 0.2 : 0.22 + Math.random() ** 2 * 0.75;
    b.x = x ?? (Math.random() - 0.5) * (W - 2 * b.r);
    b.y = y ?? -(H / 2 + b.r * 1.4);
    b.z = x === undefined ? (Math.random() - 0.5) * 3 : 0;
    Object.assign(b, { vx: 0, vy: 0, ph: Math.random() * 6.28, rot: Math.random() * 6.28, spin: (Math.random() - 0.5) * 0.5, grow: x === undefined && y === undefined ? 1 : 0, pop: -1 });
  }
  function pop(b, by) {
    if (b.pop >= 0) return;
    b.pop = 0;
    b.wait = 0.4 + Math.random() * 1.6;
    for (let k = 0; k < 28; k++) {
      const i = sprayAt++ % SPRAY;
      v3.randomDirection();
      sp.set([b.x + v3.x * b.r, b.y + v3.y * b.r, b.z + v3.z * b.r], i * 3);
      const s = 1.4 + Math.random() * 1.8;
      sv.set([v3.x * s + b.vx, v3.y * s + b.vy, v3.z * s], i * 3);
      sl[i] = 1;
    }
    if (by === 'gamepad') rumble(0.15 + b.r * 0.5, 50);
    else if (by === 'touch') navigator.vibrate?.(8);
  }

  // Input: tap a film to pop it, tap the air to blow a new one; dragging through films pops them
  const ndc = new THREE.Vector2(), ray = new THREE.Raycaster(), P = new THREE.Vector3(), lastP = new THREE.Vector3(0, 0, 1), hitV = new THREE.Vector3(), ball = new THREE.Sphere(), plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  const pv = { x: 0, y: 0 };
  const hitTest = c => {
    ndc.set(c.nx * 2 - 1, 1 - c.ny * 2);
    ray.setFromCamera(ndc, camera);
    let best = null, bestD = Infinity;
    for (const b of B) {
      if (b.pop >= 0 || b.grow < 1) continue;
      ball.center.set(b.x, b.y, b.z); ball.radius = b.r;
      if (ray.ray.intersectSphere(ball, hitV)) { const d = ray.ray.origin.distanceTo(hitV); if (d < bestD) { bestD = d; best = b; } }
    }
    return best;
  };
  let tiltAsked = false;
  const contacts = trackPointers(section, {
    down: c => {
      const b = hitTest(c);
      if (b) return pop(b, c.type);
      ray.ray.intersectPlane(plane, P);
      const spare = B.find(o => o.pop >= 0) || B.reduce((a, o) => (o.y > a.y ? o : a)); // reuse a popped or the highest film
      spawn(spare, P.x, P.y, true);
    },
    up: () => {
      if (tiltAsked) return;
      tiltAsked = true; // iOS asks for motion permission once, from a gesture
      if (typeof window.DeviceOrientationEvent?.requestPermission === 'function') DeviceOrientationEvent.requestPermission().catch(() => {});
    },
  });
  let tilt = 0;
  addEventListener('deviceorientation', e => {
    if (e.gamma == null) return;
    const a = screen.orientation?.angle || 0;
    // shortcut: left/right tilt only; a full gravity vector needs devicemotion, whose axes differ between platforms
    tilt = clamp(-(a === 90 ? e.beta : a === 270 ? -e.beta : e.gamma) / 35, -1.6, 1.6);
  });
  const gust = { x: 0, y: 0 };
  canvas.addEventListener('keydown', e => {
    const k = { ArrowLeft: [-3, 0], ArrowRight: [3, 0], ArrowUp: [0, 3], ArrowDown: [0, -3] }[e.key];
    if (k) { gust.x += k[0]; gust.y += k[1]; e.preventDefault(); }
    if (e.key === ' ' || e.key === 'Enter') {
      const live = B.filter(b => b.pop < 0 && b.grow >= 1 && Math.abs(b.y) < H / 2);
      if (live.length) pop(live[(Math.random() * live.length) | 0], 'keyboard');
      e.preventDefault();
    }
  });

  return {
    frame(t, dt) {
      if (fit(renderer, camera) || !ready) {
        H = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.position.z;
        W = H * camera.aspect;
        const far = H * (camera.position.z - room.position.z) / camera.position.z;
        room.scale.set(far * camera.aspect * 1.02, far * 1.02, 1);
        spray.material.uniforms.uScale.value = 40 * renderer.getPixelRatio() * Math.min(1, canvas.clientHeight / 900 + 0.3);
        if (!ready) for (const b of B) spawn(b, undefined, (Math.random() - 0.5) * H);
        ready = true;
      }
      const slow = reduced ? 0.3 : 1;
      uTime.value += dt * slow;
      upX = damp(upX, tilt, 3, dt);
      const c = firstContact(contacts);
      let press = 0;
      if (c) {
        ndc.set(c.nx * 2 - 1, 1 - c.ny * 2);
        ray.setFromCamera(ndc, camera);
        ray.ray.intersectPlane(plane, P);
        if (dt > 0 && lastP.z === 0) { pv.x = damp(pv.x, (P.x - lastP.x) / dt, 12, dt); pv.y = damp(pv.y, (P.y - lastP.y) / dt, 12, dt); }
        lastP.copy(P);
        press = c.down ? c.pressure : 0;
        if (c.down && Math.hypot(pv.x, pv.y) > 2) { const b = hitTest(c); if (b) pop(b, c.type); }
      } else { lastP.z = 1; pv.x = damp(pv.x, 0, 4, dt); pv.y = damp(pv.y, 0, 4, dt); }
      const wind = { x: gust.x + (pad.orbit === section ? pad.rx * 4 : 0), y: gust.y - (pad.orbit === section ? pad.ry * 4 : 0) };
      gust.x = damp(gust.x, 0, 2, dt); gust.y = damp(gust.y, 0, 2, dt);

      for (const b of B) {
        if (b.pop >= 0) {
          b.pop += dt;
          if (b.pop > 0.08 && (b.wait -= dt) <= 0) spawn(b);
          continue;
        }
        b.grow = Math.min(1, b.grow + dt * 1.4);
        // buoyancy along "up", a lazy sway, the air the pointer drags along, wind from keys or right stick
        b.vx += (upX * 0.3 + Math.sin(t * 0.6 + b.ph) * 0.22 * slow + wind.x) * dt;
        b.vy += (0.3 * (1 - Math.abs(upX) * 0.3) + Math.cos(t * 0.5 + b.ph * 1.3) * 0.1 * slow + wind.y) * dt;
        if (c) {
          const dx = b.x - P.x, dy = b.y - P.y, f = Math.exp(-(dx * dx + dy * dy) / (1.3 + b.r) ** 2);
          b.vx += (pv.x * 1.6 + dx * (1 + press * 6)) * f * dt;
          b.vy += (pv.y * 1.6 + dy * (1 + press * 6)) * f * dt;
        }
        const drag = Math.exp(-dt * 0.9);
        b.vx *= drag; b.vy *= drag;
        b.x += b.vx * dt * slow; b.y += b.vy * dt * slow;
        b.rot += b.spin * dt;
        const lim = W / 2 - b.r;
        if (Math.abs(b.x) > lim) { b.x = Math.sign(b.x) * lim; b.vx *= -0.4; }
        if (b.y > H / 2 + b.r * 1.5) spawn(b);
      }
      // films nudge each other apart instead of overlapping
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const a = B[i], b = B[j];
        if (a.pop >= 0 || b.pop >= 0) continue;
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, d = Math.hypot(dx, dy, dz) || 1e-3, min = (a.r * a.grow + b.r * b.grow) * 0.98;
        if (d >= min) continue;
        const push = ((min - d) / d) * 0.5;
        a.x -= dx * push; a.y -= dy * push; b.x += dx * push; b.y += dy * push;
        const rv = ((b.vx - a.vx) * dx + (b.vy - a.vy) * dy) / d;
        if (rv < 0) { const k = (rv * 0.6) / d; a.vx += dx * k; a.vy += dy * k; b.vx -= dx * k; b.vy -= dy * k; }
      }
      B.forEach((b, i) => {
        const s = b.pop >= 0 ? (b.pop < 0.08 ? b.r * (1 + b.pop * 2.5) : 0) : b.r * (0.25 + 0.75 * b.grow);
        q.setFromAxisAngle(axis, b.rot);
        mesh.setMatrixAt(i, m4.compose(v3.set(b.x, b.y, b.z), q, sc.setScalar(s || 1e-4)));
      });
      mesh.instanceMatrix.needsUpdate = true;

      for (let i = 0; i < SPRAY; i++) {
        if (sl[i] <= 0) continue;
        sv[i * 3 + 1] -= 5 * dt;
        for (let k = 0; k < 3; k++) { sv[i * 3 + k] *= Math.exp(-dt * 1.5); sp[i * 3 + k] += sv[i * 3 + k] * dt; }
        sl[i] -= dt * 1.7;
      }
      sprayGeo.attributes.position.needsUpdate = sprayGeo.attributes.life.needsUpdate = true;
      renderer.render(scene, camera);
    },
  };
}

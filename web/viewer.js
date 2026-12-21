import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

export function createViewer(host) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(devicePixelRatio);
  host.append(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 1, 5000);
  camera.up.set(0, 0, 1); // printer coordinates: Z up
  camera.position.set(220, -300, 220);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.zoomToCursor = true; // zoom in on the detail under the pointer, not the middle of the view
  scene.add(new THREE.HemisphereLight(0xffffff, 0x555566, 2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(1, -2, 3);
  scene.add(sun);
  const grid = new THREE.GridHelper(256, 16, 0x888888, 0x888888);
  grid.rotation.x = Math.PI / 2;
  grid.position.z = -0.05;
  grid.material.opacity = 0.35;
  grid.material.transparent = true;
  scene.add(grid);
  const extra = []; // more beds, for Print plates
  const model = new THREE.Group();
  scene.add(model);
  const draw = () => renderer.render(scene, camera);
  // Dragging the handle: a ray from the pointer meets the plane the handle sits in; only X moves.
  let handle = null, dragging = false;
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  const aim = (e) => { const r = renderer.domElement.getBoundingClientRect(); ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(ndc, camera); };
  const planeX = () => { const hit = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -handle.group.position.z), new THREE.Vector3()); return hit && hit.x; };
  const box = () => new THREE.Box3().setFromObject(model);
  renderer.domElement.addEventListener("pointerdown", (e) => {
    if (!handle) return;
    aim(e);
    if (!ray.intersectObject(handle.grip).length) return;
    e.stopImmediatePropagation(); // the orbit controls don't see this press
    dragging = true; controls.enabled = false;
    renderer.domElement.setPointerCapture(e.pointerId);
  }, { capture: true });
  renderer.domElement.addEventListener("pointermove", (e) => {
    if (!handle) return;
    aim(e);
    if (!dragging) { renderer.domElement.style.cursor = ray.intersectObject(handle.grip).length ? "grab" : ""; return; }
    const x = planeX();
    if (x === null) return;
    const b = box(), r = handle.r + 2.5;
    handle.group.position.x = Math.min(b.max.x - r, Math.max(b.min.x + r, x));
    handle.onDrag?.(handle.group.position.x - handle.x0);
    draw();
  });
  const release = (e) => {
    if (!dragging) return;
    dragging = false; controls.enabled = true;
    renderer.domElement.style.cursor = "";
    handle.onDrop?.(handle.group.position.x - handle.x0);
  };
  renderer.domElement.addEventListener("pointerup", release);
  renderer.domElement.addEventListener("pointercancel", release);
  controls.addEventListener("change", draw);
  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    draw();
  }).observe(host);

  return {
    show(parts, { keepView = false } = {}) {
      for (const mesh of model.children) { mesh.geometry.dispose(); mesh.material.dispose(); }
      model.clear();
      for (const p of parts) {
        const indexed = new THREE.BufferGeometry();
        indexed.setAttribute("position", p.positions instanceof Float32Array ? new THREE.BufferAttribute(p.positions, 3) : new THREE.Float32BufferAttribute(p.positions, 3));
        indexed.setIndex(ArrayBuffer.isView(p.triangles) ? new THREE.BufferAttribute(p.triangles, 1) : p.triangles);
        if (p.paint && p.palette) {
          const geometry = indexed.toNonIndexed();
          geometry.computeVertexNormals();
          indexed.dispose();
          // Painted figure: each triangle in its filament color.
          const shades = Object.fromEntries(Object.entries(p.palette).map(([s, c]) => [s, new THREE.Color(c)]));
          const rgb = new Float32Array(p.paint.length * 9);
          p.paint.forEach((s, t) => { const c = shades[s] || shades[1]; for (let k = 0; k < 3; k++) rgb.set([c.r, c.g, c.b], t * 9 + k * 3); });
          geometry.setAttribute("color", new THREE.BufferAttribute(rgb, 3));
          model.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65 })));
          continue;
        }
        // Flat shading keeps CAD edges crisp; the shader works it out, so the corners stay shared (a third of the memory).
        model.add(new THREE.Mesh(indexed, new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.65, flatShading: true })));
      }
      if (parts.length && !keepView) {
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3()).length();
        box.getCenter(controls.target);
        const distance = Math.max(size * 1.5, 60);
        camera.position.copy(controls.target).add(new THREE.Vector3(0.35, -0.75, 0.6).normalize().multiplyScalar(distance));
        controls.update();
      }
      draw();
    },
    /** Build plates to show under a print layout: [x, y] corners of beds w × d mm; null for the one bed in the middle. */
    setBeds(beds, [w, d] = [256, 256]) {
      for (const g of extra) { scene.remove(g); g.geometry.dispose(); g.material.dispose(); }
      extra.length = 0;
      grid.visible = !beds;
      for (const [x, y] of beds || []) {
        const g = new THREE.GridHelper(w, 16, 0x16a34a, 0x888888);
        g.rotation.x = Math.PI / 2;
        g.position.set(x + w / 2, y + d / 2, -0.05);
        g.material.opacity = 0.45; g.material.transparent = true;
        scene.add(g); extra.push(g);
      }
      draw();
    },
    /** A ring to drag along X over a point of the model (a hang hole): onDrag(dx) while moving, onDrop(dx) on release. */
    setHandle(h) {
      if (handle) { scene.remove(handle.group); handle.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); handle = null; }
      if (h) {
        const group = new THREE.Group();
        const ring = new THREE.Mesh(new THREE.TorusGeometry(h.r + 1, 0.6, 12, 48), new THREE.MeshBasicMaterial({ color: 0x16a34a, depthTest: false, transparent: true, opacity: 0.9 }));
        const grip = new THREE.Mesh(new THREE.CircleGeometry(h.r + 4, 32), new THREE.MeshBasicMaterial({ visible: false }));
        ring.renderOrder = 10;
        group.add(ring, grip);
        group.position.set(h.at[0], h.at[1], h.at[2] + 0.4);
        scene.add(group);
        handle = { ...h, group, grip, x0: h.at[0] };
      }
      draw();
    },
  };
}

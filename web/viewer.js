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
  const model = new THREE.Group();
  scene.add(model);
  const draw = () => renderer.render(scene, camera);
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
    show(parts) {
      for (const mesh of model.children) { mesh.geometry.dispose(); mesh.material.dispose(); }
      model.clear();
      for (const p of parts) {
        const indexed = new THREE.BufferGeometry();
        indexed.setAttribute("position", new THREE.Float32BufferAttribute(p.positions, 3));
        indexed.setIndex(p.triangles);
        const geometry = indexed.toNonIndexed(); // flat shading keeps CAD edges crisp
        geometry.computeVertexNormals();
        indexed.dispose();
        if (p.paint && p.palette) {
          // Painted figure: each triangle in its filament colour.
          const shades = Object.fromEntries(Object.entries(p.palette).map(([s, c]) => [s, new THREE.Color(c)]));
          const rgb = new Float32Array(p.paint.length * 9);
          p.paint.forEach((s, t) => { const c = shades[s] || shades[1]; for (let k = 0; k < 3; k++) rgb.set([c.r, c.g, c.b], t * 9 + k * 3); });
          geometry.setAttribute("color", new THREE.BufferAttribute(rgb, 3));
          model.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65 })));
          continue;
        }
        model.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.65 })));
      }
      if (parts.length) {
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3()).length();
        box.getCenter(controls.target);
        const distance = Math.max(size * 1.5, 60);
        camera.position.copy(controls.target).add(new THREE.Vector3(0.35, -0.75, 0.6).normalize().multiplyScalar(distance));
        controls.update();
      }
      draw();
    },
  };
}

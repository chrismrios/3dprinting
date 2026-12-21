// Small list thumbnails, all drawn the same way: one 3/4 view of the model (a design's four-view review render is
// too busy at this size). A thumbnail saved earlier is just an image; any other is drawn here once, one at a time, and saved on the server so no page has to download the model for it again.
import * as THREE from "three";
import { loadMesh } from "./meshbin.js";

let renderer;
const queue = [];
let busy = false;

/** An <img> for a project from /api/projects. */
export function thumbImage(p, className = "thumb", size = 0) {
  const base = `/api/projects/${p.id}/v/${p.latest}/`;
  const img = Object.assign(document.createElement("img"), { className, alt: "", loading: "lazy", decoding: "async" });
  // Sized here as well as in CSS: a phone holding an old style sheet must not show it full size.
  if (size) Object.assign(img.style, { width: size + "px", height: size + "px", flex: "none", objectFit: "contain" });
  if (!p.latest) return img;
  if (p.thumb) img.src = base + "thumb.png";
  else {
    queue.push({ img, base });
    drain();
  }
  return img;
}

async function drain() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      const { img, base } = queue.shift();
      try {
        const parts = await loadMesh(base + "thumb.bin"); // a light copy: a detailed belt in full is 100 MB
        img.src = draw(parts);
        const png = img.src.slice(img.src.indexOf(",") + 1);
        await fetch(base + "thumb.png", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ png }) });
      } catch { /* a thumbnail is never worth an error message */ }
      await new Promise((r) => setTimeout(r, 50)); // let the page breathe between models
    }
  } finally {
    busy = false;
  }
}

function draw(parts) {
  renderer ??= new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
  renderer.setSize(256, 256);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x555566, 2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(1, -2, 3);
  scene.add(sun);
  const group = new THREE.Group();
  for (const p of parts) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(p.positions, 3));
    g.setIndex(new THREE.BufferAttribute(p.triangles, 1));
    // Only a painted figure needs its triangles apart (a color each); the rest shade flat as they are.
    let flat = g;
    if (p.paint && p.palette) { flat = g.toNonIndexed(); g.dispose(); flat.computeVertexNormals(); }
    let material;
    if (p.paint && p.palette) {
      // Painted figure: each triangle in its filament color, as in the 3D view.
      const shades = Object.fromEntries(Object.entries(p.palette).map(([s, c]) => [s, new THREE.Color(c)]));
      const rgb = new Float32Array(p.paint.length * 9);
      p.paint.forEach((s, t) => { const c = shades[s] || shades[1]; for (let k = 0; k < 3; k++) rgb.set([c.r, c.g, c.b], t * 9 + k * 3); });
      flat.setAttribute("color", new THREE.BufferAttribute(rgb, 3));
      material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65 });
    } else material = new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.65, flatShading: true });
    group.add(new THREE.Mesh(flat, material));
  }
  scene.add(group);
  const box = new THREE.Box3().setFromObject(group), c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length();
  const cam = new THREE.PerspectiveCamera(35, 1, 0.1, 5000);
  cam.up.set(0, 0, 1);
  cam.position.copy(c).add(new THREE.Vector3(0.3, -0.8, 0.9).normalize().multiplyScalar(r * 1.6));
  cam.lookAt(c);
  renderer.render(scene, cam);
  const url = renderer.domElement.toDataURL("image/png");
  group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  return url;
}

// Phone-friendly model browser: gallery, 3D view, versions, rating.
import * as THREE from "three";
import { createViewer } from "./viewer.js";

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const api = async (path, method = "GET", body) => {
  const res = await fetch("/api/" + path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
};
let viewer, project, version;

// Models without a rendered preview get a thumbnail drawn here, one at a time.
let thumbRenderer;
const thumbQueue = [];
async function drawThumbs() {
  while (thumbQueue.length) {
    const { img, url } = thumbQueue.shift();
    const parts = await (await fetch(url)).json();
    thumbRenderer ??= new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
    thumbRenderer.setSize(300, 300);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x555566, 2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(1, -2, 3);
    scene.add(sun);
    const group = new THREE.Group();
    for (const p of parts) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(p.positions, 3));
      g.setIndex(p.triangles);
      const flat = g.toNonIndexed();
      flat.computeVertexNormals();
      group.add(new THREE.Mesh(flat, new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.65 })));
    }
    scene.add(group);
    const box = new THREE.Box3().setFromObject(group), c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length();
    const cam = new THREE.PerspectiveCamera(35, 1, 0.1, 5000);
    cam.up.set(0, 0, 1);
    cam.position.copy(c).add(new THREE.Vector3(0.3, -0.8, 0.9).normalize().multiplyScalar(r * 1.6));
    cam.lookAt(c);
    thumbRenderer.render(scene, cam);
    img.src = thumbRenderer.domElement.toDataURL();
    group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  }
}

async function showList() {
  $("#list").hidden = false;
  $("#detail").hidden = true;
  $("#back").hidden = true;
  $("#title").textContent = "Models";
  const list = await api("projects");
  $("#empty").hidden = list.length > 0;
  $("#grid").replaceChildren(...list.map((p) => {
    const base = `/api/projects/${p.id}/v/${p.latest}/`;
    const img = el("img", { className: "thumb", alt: "", loading: "lazy" });
    if (p.preview) img.src = base + "preview.png";
    else thumbQueue.push({ img, url: base + "mesh.json" });
    return el("a", { className: "card", href: `#${p.id}` }, img, el("div", {},
      el("b", { textContent: p.name }),
      el("span", { className: "dots" }, ...p.colours.map((c) => el("span", { style: `background:${c}` }))),
      el("span", { className: "muted", textContent: ` v${p.latest}${p.rating ? " · " + "★".repeat(p.rating) : ""}` })));
  }));
  drawThumbs();
}

async function showProject(id, n) {
  project = await api(`projects/${id}`);
  $("#list").hidden = true;
  $("#detail").hidden = false;
  $("#back").hidden = false;
  $("#title").textContent = project.name;
  viewer ??= createViewer($("#viewer"));
  await showVersion(project.versions.find((v) => v.n === n) || project.versions.at(-1));
}

async function showVersion(v) {
  version = v;
  const base = `/api/projects/${project.id}/v/${v.n}/`;
  $("#versions").replaceChildren(...project.versions.map((x) => el("button", {
    textContent: `v${x.n}${x.rating ? " ★" + x.rating : ""}`, className: x.n === v.n ? "on" : "", onclick: () => showVersion(x),
  })));
  $("#summary").textContent = v.feedback ? `Change: ${v.feedback}` : v.prompt || v.summary;
  $("#legend").replaceChildren(...[...new Set(v.parts.map((p) => p.color))].map((c) => el("span", { style: `background:${c}` })));
  $("#checks").replaceChildren(...v.checks.filter((c) => c.level !== "ok").map((c) => el("li", { className: c.level, textContent: c.text })));
  $("#stars").replaceChildren(...[1, 2, 3, 4, 5].map((i) => el("button", {
    textContent: i <= v.rating ? "★" : "☆",
    onclick: async () => {
      const meta = await api(`projects/${project.id}/v/${v.n}`, "PUT", { rating: i === v.rating ? 0 : i });
      project.versions[project.versions.findIndex((x) => x.n === meta.n)] = meta;
      showVersion(meta);
    },
  })));
  $("#chatLink").href = `/#${project.id}`;
  $("#dl3mf").href = base + "model.3mf";
  $("#dlStl").href = base + "model.stl";
  const parts = await (await fetch(base + "mesh.json")).json();
  if (version === v) viewer.show(parts);
}

$("#openBtn").onclick = async () => {
  try { await api(`projects/${project.id}/v/${version.n}/open`, "POST", {}); $("#openBtn").textContent = "Opened on PC ✓"; }
  catch (e) { alert(e.message); }
  setTimeout(() => ($("#openBtn").textContent = "Open in Bambu Studio on PC"), 3000);
};
$("#delBtn").onclick = async () => {
  if (!confirm(`Delete "${project.name}" and all its versions?`)) return;
  try { await api(`projects/${project.id}`, "DELETE"); location.hash = ""; } catch (e) { alert(e.message); }
};
$("#back").onclick = () => { location.hash = ""; };
const route = () => (location.hash.length > 1 ? showProject(location.hash.slice(1)) : showList()).catch((e) => alert(e.message));
addEventListener("hashchange", route);
route();

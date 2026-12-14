// Sculpted figures: a mesh from an image-to-3D service (or a file the user brings) made printable:
// stood upright, scaled, given a flat base and checked. The services only make the shape.
import earcut from "earcut";
import { MeshoptSimplifier } from "meshoptimizer";
import { parseSTL, weld, bounds, seat, checkPrintability, openEdges } from "./mesh.js";
import { area, inside } from "./polygons.js";
import { apiKey } from "./store.js";

await MeshoptSimplifier.ready;

// ---------- reading meshes ----------

/** glTF binary: every triangle primitive in the default scene, with node transforms applied. */
export function parseGLB(buf) {
  if (buf.toString("ascii", 0, 4) !== "glTF") throw new Error("not a GLB file");
  let json = null, bin = null;
  for (let o = 12; o + 8 <= buf.length; ) {
    const len = buf.readUInt32LE(o), type = buf.toString("ascii", o + 4, o + 8);
    if (type === "JSON") json = JSON.parse(buf.toString("utf8", o + 8, o + 8 + len));
    if (type === "BIN\0") bin = buf.subarray(o + 8, o + 8 + len);
    o += 8 + len;
  }
  if (!json || !bin) throw new Error("GLB file is missing its data");
  if ((json.extensionsRequired || []).some((e) => /draco|meshopt/i.test(e)))
    throw new Error("this GLB is compressed (Draco/meshopt); export it uncompressed, or as STL or OBJ");
  const read = (index) => {
    const acc = json.accessors[index], view = json.bufferViews[acc.bufferView];
    const size = { SCALAR: 1, VEC3: 3, VEC4: 4, VEC2: 2 }[acc.type];
    const C = { 5126: [Float32Array, 4], 5125: [Uint32Array, 4], 5123: [Uint16Array, 2], 5121: [Uint8Array, 1] }[acc.componentType];
    if (!C) throw new Error("unsupported GLB data type");
    const stride = view.byteStride || size * C[1], start = (view.byteOffset || 0) + (acc.byteOffset || 0), out = new Array(acc.count * size);
    for (let i = 0; i < acc.count; i++)
      for (let k = 0; k < size; k++) {
        const at = bin.byteOffset + start + i * stride + k * C[1];
        out[i * size + k] = C[0] === Float32Array ? buf.readFloatLE(at - buf.byteOffset) : C[1] === 4 ? buf.readUInt32LE(at - buf.byteOffset) : C[1] === 2 ? buf.readUInt16LE(at - buf.byteOffset) : buf.readUInt8(at - buf.byteOffset);
      }
    return out;
  };
  const mul = (a, b) => { const r = new Array(16).fill(0); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) r[j * 4 + i] += a[k * 4 + i] * b[j * 4 + k]; return r; };
  const local = (node) => {
    if (node.matrix) return node.matrix;
    const [x, y, z, w] = node.rotation || [0, 0, 0, 1], [sx, sy, sz] = node.scale || [1, 1, 1], [tx, ty, tz] = node.translation || [0, 0, 0];
    return [
      (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
      2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
      2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
      tx, ty, tz, 1,
    ];
  };
  const corners = [];
  const visit = (i, parent) => {
    const node = json.nodes[i], m = mul(parent, local(node));
    if (node.mesh !== undefined)
      for (const prim of json.meshes[node.mesh].primitives) {
        if ((prim.mode ?? 4) !== 4 || prim.attributes.POSITION === undefined) continue;
        const pos = read(prim.attributes.POSITION);
        const idx = prim.indices !== undefined ? read(prim.indices) : pos.map((_, k) => k).filter((k) => k < pos.length / 3);
        for (const v of idx) {
          const [x, y, z] = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
          corners.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
        }
      }
    for (const c of node.children || []) visit(c, m);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  const roots = scene ? scene.nodes : json.nodes.map((_, i) => i);
  for (const r of roots) visit(r, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  if (!corners.length) throw new Error("the GLB file has no triangles");
  return weld(corners);
}

export function parseOBJ(text) {
  const v = [], corners = [];
  for (const line of text.split("\n")) {
    const t = line.trim().split(/\s+/);
    if (t[0] === "v") v.push([+t[1], +t[2], +t[3]]);
    if (t[0] === "f") {
      const ids = t.slice(1).map((s) => { const k = parseInt(s, 10); return k < 0 ? v.length + k : k - 1; });
      for (let i = 1; i + 1 < ids.length; i++) for (const k of [ids[0], ids[i], ids[i + 1]]) corners.push(...v[k]);
    }
  }
  if (!corners.length) throw new Error("the OBJ file has no faces");
  return weld(corners);
}

/** Returns { positions, triangles, yUp } from STL, OBJ or GLB bytes. */
export function readMesh(buf, filename = "") {
  if (buf.toString("ascii", 0, 4) === "glTF") return { ...parseGLB(buf), yUp: true };
  if (/\.obj$/i.test(filename) || /^\s*(#|v |o |mtllib)/m.test(buf.toString("utf8", 0, 200))) return { ...parseOBJ(buf.toString("utf8")), yUp: true };
  return { ...parseSTL(buf), yUp: false };
}

// ---------- making it printable ----------

export const SCULPT_PARAMS = {
  heightMm: "height of the figure in mm, 10-250",
  rotateX: "tilt forward/back in degrees (-180..180), applied after standing it up",
  rotateY: "tilt sideways in degrees",
  rotateZ: "turn around the vertical axis in degrees",
  baseCutMm: "slice this much off the bottom to make a flat base, 0-30 (0.5-3 typical)",
  color: "colour of the figure as #rrggbb",
};
export function sculptParams(p = {}) {
  const num = (v, lo, hi, d) => (Number.isFinite(+v) && v !== "" && v !== null ? Math.min(hi, Math.max(lo, +v)) : d);
  return {
    heightMm: num(p.heightMm, 10, 250, 80),
    rotateX: num(p.rotateX, -180, 180, 0), rotateY: num(p.rotateY, -180, 180, 0), rotateZ: num(p.rotateZ, -180, 180, 0),
    baseCutMm: num(p.baseCutMm, 0, 30, 1),
    color: /^#[0-9a-f]{6}$/i.test(p.color) ? p.color.toLowerCase() : "#d8d8d8",
  };
}

/** Closes the small gaps generated meshes come with: each open loop gets a fan of triangles around its centre.
 *  Returns { mesh, filled }. */
export function fillHoles(mesh) {
  const T = mesh.triangles, P = [...mesh.positions], next = new Map(), have = new Set();
  for (let t = 0; t < T.length; t += 3) for (let k = 0; k < 3; k++) have.add(`${T[t + k]},${T[t + (k + 1) % 3]}`);
  // An edge a→b with no b→a is on the rim of a hole; walking b→a around the rim traces the hole.
  for (let t = 0; t < T.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = T[t + k], b = T[t + (k + 1) % 3];
      if (!have.has(`${b},${a}`)) next.set(b, a);
    }
  const triangles = [...T], used = new Set();
  let filled = 0;
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop = [];
    let v = start;
    while (v !== undefined && !used.has(v)) { used.add(v); loop.push(v); v = next.get(v); }
    if (v !== start || loop.length < 3 || loop.length > 2000) continue;
    const c = P.length / 3, mid = [0, 1, 2].map((k) => loop.reduce((s, i) => s + P[i * 3 + k], 0) / loop.length);
    P.push(...mid);
    for (let i = 0; i < loop.length; i++) triangles.push(loop[i], loop[(i + 1) % loop.length], c);
    filled++;
  }
  return { mesh: { positions: P, triangles }, filled };
}

/** Edge-collapse simplification (meshoptimizer): keeps the surface closed, unlike merging vertices on a grid. */
export function simplify(mesh, maxTriangles) {
  if (mesh.triangles.length / 3 <= maxTriangles) return mesh;
  const positions = Float32Array.from(mesh.positions);
  // Up to 2% of the model's size may move, which at 120 mm is well under a layer line in practice.
  const [indices] = MeshoptSimplifier.simplify(Uint32Array.from(mesh.triangles), positions, 3, maxTriangles * 3, 0.02, ["LockBorder"]);
  const [remap, count] = MeshoptSimplifier.compactMesh(indices);
  const out = new Array(count * 3);
  for (let v = 0; v < remap.length; v++)
    if (remap[v] !== 0xffffffff) for (let k = 0; k < 3; k++) out[remap[v] * 3 + k] = positions[v * 3 + k];
  return { positions: out, triangles: Array.from(indices) };
}

/** Keeps everything above z = cut and closes the opening with a flat face. Returns { mesh, closed }. */
export function cutBelow({ positions: P, triangles: T }, cut) {
  const corners = [], segments = [];
  const pt = (i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  const at = (a, b) => { const t = (cut - a[2]) / (b[2] - a[2]); return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), cut]; };
  for (let t = 0; t < T.length; t += 3) {
    const v = [pt(T[t]), pt(T[t + 1]), pt(T[t + 2])], up = v.map((p) => p[2] >= cut);
    const n = up.filter(Boolean).length;
    if (n === 3) { corners.push(...v.flat()); continue; }
    if (n === 0) continue;
    // Rotate so the odd vertex comes first, keeping the winding.
    let k = up.findIndex((u, i) => (n === 1 ? u : !u));
    const [a, b, c] = [v[k], v[(k + 1) % 3], v[(k + 2) % 3]];
    const ab = at(a, b), ac = at(a, c);
    if (n === 1) { corners.push(...a, ...ab, ...ac); segments.push([ac, ab]); }
    else { corners.push(...ab, ...b, ...c, ...ab, ...c, ...ac); segments.push([ab, ac]); }
  }
  // Chain the cut edges into loops and cap them, facing down.
  const key = (p) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`;
  const next = new Map();
  for (const [p, q] of segments) if (key(p) !== key(q)) next.set(key(p), q);
  const loops = [], used = new Set();
  let closed = true;
  for (const [p] of segments) {
    if (used.has(key(p)) || !next.has(key(p))) continue;
    const loop = [];
    let cur = p;
    while (!used.has(key(cur))) {
      used.add(key(cur));
      loop.push(cur);
      cur = next.get(key(cur));
      if (!cur) { closed = false; break; }
    }
    if (cur && key(cur) === key(loop[0]) && loop.length >= 3) loops.push(loop.map(([x, y]) => [x, y]));
    else closed = false;
  }
  // Nest by containment: a loop inside an odd number of others is a hole.
  const shapes = [];
  const depth = loops.map((l, i) => loops.filter((o, j) => j !== i && inside(l[0], o)).length);
  loops.forEach((outer, i) => {
    if (depth[i] % 2) return;
    const holes = loops.filter((h, j) => depth[j] === depth[i] + 1 && inside(h[0], outer));
    shapes.push([outer, ...holes]);
  });
  for (const rings of shapes) {
    const flat = [], starts = [];
    rings.forEach((r, i) => {
      const ring = (area(r) > 0) === (i === 0) ? r : [...r].reverse();
      if (i) starts.push(flat.length / 2);
      for (const [x, y] of ring) flat.push(x, y);
    });
    const tris = earcut(flat, starts, 2);
    for (let t = 0; t < tris.length; t += 3)
      for (const k of [tris[t], tris[t + 2], tris[t + 1]]) corners.push(flat[k * 2], flat[k * 2 + 1], cut);
  }
  return { mesh: weld(corners), closed };
}

const rad = (d) => (d * Math.PI) / 180;
function rotate(P, axis, deg) {
  if (!deg) return;
  const c = Math.cos(rad(deg)), s = Math.sin(rad(deg)), [i, j] = axis === "x" ? [1, 2] : axis === "y" ? [2, 0] : [0, 1];
  for (let v = 0; v < P.length; v += 3) {
    const a = P[v + i], b = P[v + j];
    P[v + i] = a * c - b * s;
    P[v + j] = a * s + b * c;
  }
}

/** source: { positions, triangles, yUp } as it came from the service or file. */
export function buildSculpt(src, input) {
  const params = sculptParams(input), notes = [];
  const { mesh: sealed, filled } = fillHoles(src);
  if (filled) notes.push({ level: "ok", text: `Closed ${filled} small gap${filled > 1 ? "s" : ""} in the generated surface` });
  let mesh = simplify(sealed, 250000);
  if (mesh.triangles.length !== sealed.triangles.length) notes.push({ level: "ok", text: `Simplified from ${sealed.triangles.length / 3} to ${mesh.triangles.length / 3} triangles` });
  const P = mesh.positions;
  if (src.yUp) for (let v = 0; v < P.length; v += 3) { const y = P[v + 1]; P[v + 1] = -P[v + 2]; P[v + 2] = y; }
  rotate(P, "x", params.rotateX);
  rotate(P, "y", params.rotateY);
  rotate(P, "z", params.rotateZ);
  const b = bounds([mesh]);
  if (!(b.size[2] > 0)) throw new Error("the model is flat or empty");
  // Height sets the size, but never past the build plate: a flat shape (a badge, a lying animal) would balloon sideways.
  const fit = Math.min(params.heightMm / b.size[2], 250 / Math.max(b.size[0], b.size[1]));
  if (fit < params.heightMm / b.size[2] - 1e-9) {
    const h = Math.round(b.size[2] * fit * 10) / 10;
    params.heightMm = h;
    notes.push({ level: "warn", text: `The shape is flat or wide, so it was scaled to fit the 250 mm plate and is only ${h} mm tall. If it should stand up, ask Claude in the chat to stand it up` });
  }
  for (let v = 0; v < P.length; v++) P[v] *= fit;
  if (params.baseCutMm > 0) {
    const z0 = bounds([mesh]).min[2];
    const { mesh: cut, closed } = cutBelow(mesh, z0 + params.baseCutMm);
    mesh = cut;
    notes.push(closed ? { level: "ok", text: `Flat base: ${params.baseCutMm} mm sliced off the bottom` }
      : { level: "warn", text: "The bottom was sliced flat, but the model has gaps so the base is not fully closed; Bambu Studio usually repairs this" });
  }
  const part = { name: "figure", slot: 1, color: params.color, supports: true, ...mesh };
  seat([part]);
  // Generated meshes often have small gaps; say so once, in plain words.
  const checks = checkPrintability([part]).filter((c) => !/^Not watertight/.test(c.text));
  if (openEdges(part)) checks.push({ level: "warn", text: "The mesh has small gaps (common for generated models); Bambu Studio offers to repair them when you open the file" });
  checks.push({ level: "warn", text: "Thin parts such as ears, tails or fingers can be fragile; check them in the sliced preview" });
  return { parts: [part], params, checks: [...checks, ...notes] };
}

// ---------- services ----------

async function fetchJson(url, init, signal) {
  const res = await fetch(url, { ...init, signal });
  const text = await res.text();
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}
const sleep = (ms, signal) => new Promise((r, j) => { const t = setTimeout(r, ms); signal?.addEventListener("abort", () => { clearTimeout(t); j(new Error("cancelled")); }); });
const dataUrl = (img) => `data:${img.mediaType};base64,${img.data}`;
/** The first .glb/.stl/.obj link anywhere in a service's reply. */
function findModelUrl(x) {
  if (typeof x === "string") return /^https?:\/\/.*\.(glb|stl|obj)(\?|$)/i.test(x) ? x : null;
  if (x && typeof x === "object") {
    if (typeof x.url === "string" && /gltf|glb|stl|obj|octet/i.test(`${x.url} ${x.content_type || ""} ${x.file_name || ""}`)) return x.url;
    for (const v of Object.values(x)) { const u = findModelUrl(v); if (u) return u; }
  }
  return null;
}
async function download(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`model download failed: ${res.status}`);
  return readMesh(Buffer.from(await res.arrayBuffer()), new URL(url).pathname);
}

/** One provider (fal.ai), four price tiers. Shape only: colours come from the AMS, so no textures are bought.
 *  price is fal.ai's list price per model in USD; extraViews is added when Best gets more than one photo. */
export const ENGINES = {
  test: { label: "Quick test · TRELLIS", price: 0.02, multi: "combine",
    note: "Rough shape, nearly free. Use it to check a photo works before paying for a better tier." },
  draft: { label: "Draft · Tripo H3.5", price: 0.3, multi: "first",
    note: "Clean, solid shape from one photo. Good default for toys and simple figures." },
  detailed: { label: "Detailed · Tripo H3.5", price: 0.45, multi: "first",
    note: "Same as Draft with Tripo's detailed geometry: sharper faces, fur and edges." },
  best: { label: "Best · Hunyuan 3D 3.6", price: 0.6, extraViews: 0.2, multi: "views",
    note: "Top quality. Extra photos are used as views: photo 1 front, then back, left, right." },
};
/** What a job will cost: one model, or one per photo when perPhoto is set on a single-photo tier. */
export function engineCost(engine, photos, perPhoto) {
  const e = ENGINES[engine];
  if (!e) return 0;
  const runs = perPhoto && e.multi !== "views" && photos > 1 ? photos : 1;
  return runs * (e.price + (e.multi === "views" && photos > 1 ? e.extraViews : 0));
}
const VIEWS = ["back", "left", "right"];

/** fal.ai queue API: submit, poll, fetch the result. */
async function fal(model, input, { signal, onStatus }) {
  const key = apiKey("fal");
  if (!key) throw new Error("add your fal.ai key in Settings first");
  const base = process.env.FAL_BASE_URL || "https://queue.fal.run";
  const headers = { Authorization: `Key ${key}`, "Content-Type": "application/json" };
  const sub = await fetchJson(`${base}/${model}`, { method: "POST", headers, body: JSON.stringify(input) }, signal);
  const status = sub.status_url || `${base}/${model}/requests/${sub.request_id}/status`;
  const result = sub.response_url || `${base}/${model}/requests/${sub.request_id}`;
  for (let i = 0; i < 400; i++) {
    const s = await fetchJson(status, { headers }, signal);
    onStatus?.(s.status === "IN_QUEUE" ? `Waiting in the queue${s.queue_position != null ? ` (position ${s.queue_position})` : ""}…` : "Generating the 3D shape…");
    if (s.status === "COMPLETED") break;
    if (s.status === "FAILED" || s.error) throw new Error(`fal.ai: ${s.error || "generation failed"}`);
    await sleep(+process.env.FAL_POLL_MS || 3000, signal);
  }
  const out = await fetchJson(result, { headers }, signal);
  const url = findModelUrl(out);
  if (!url) throw new Error("fal.ai returned no model file");
  return url;
}

/** The fal.ai request for each tier. Exported for the tests. */
export function falRequest(engine, images) {
  const [front, ...rest] = images.map(dataUrl);
  if (engine === "test") return rest.length ? ["fal-ai/trellis/multi", { image_urls: [front, ...rest] }] : ["fal-ai/trellis", { image_url: front }];
  if (engine === "draft" || engine === "detailed")
    return ["tripo3d/h3.5/image-to-3d", { image_url: front, texture: false, pbr: false, geometry_quality: engine === "detailed" ? "detailed" : "standard" }];
  if (engine === "best") {
    const input = { image_url: front, generate_type: "Geometry" };
    if (rest.length) input.view_images = rest.slice(0, VIEWS.length).map((image_url, i) => ({ view: VIEWS[i], image_url }));
    return ["hunyuan-3d/v3.6/image-to-3d", input];
  }
  throw new Error(`unknown 3D engine ${engine}`);
}

/** Makes a mesh from one or more photos of the same object. */
export async function generateShape(engine, images, opts) {
  if (!images.length) throw new Error("add at least one photo");
  const url = await fal(...falRequest(engine, images), opts);
  opts.onStatus?.("Downloading the model…");
  return download(url, opts.signal);
}

// Sculpted figures: a mesh from an image-to-3D service (or a file the user brings) made printable:
// stood upright, scaled, given a flat base and checked. The services only make the shape.
import earcut from "earcut";
import { MeshoptSimplifier } from "meshoptimizer";
import { decodeImage, sample, pointGrid, reduceColors, photoPaints, smoothBorders } from "./paint.js";
import { isSolid, ensureSolid, keepAbove } from "./solid.js";
export { photoPaints };
import { parseSTL, weld, bounds, seat, checkPrintability, openEdges, BED } from "./mesh.js";
import { area, inside } from "./polygons.js";
import { apiKey } from "./store.js";
import { keyhole } from "./sculpted.js";
import { flexify, flexiParams, FLEXI_PARAMS } from "./flexi.js";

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
    const scale = acc.normalized && C[0] !== Float32Array ? 1 / (2 ** (8 * C[1]) - 1) : 1;
    for (let i = 0; i < acc.count; i++)
      for (let k = 0; k < size; k++) {
        const at = bin.byteOffset + start + i * stride + k * C[1];
        out[i * size + k] = (C[0] === Float32Array ? buf.readFloatLE(at - buf.byteOffset) : C[1] === 4 ? buf.readUInt32LE(at - buf.byteOffset) : C[1] === 2 ? buf.readUInt16LE(at - buf.byteOffset) : buf.readUInt8(at - buf.byteOffset)) * scale;
      }
    return out;
  };
  // Color: a base color texture (PNG/JPEG), vertex colors, or a plain material color.
  const images = new Map();
  const texture = (i) => {
    if (!images.has(i)) {
      const tex = json.textures?.[i], img = json.images?.[tex?.source ?? tex?.extensions?.EXT_texture_webp?.source], view = json.bufferViews?.[img?.bufferView];
      let decoded = null;
      try { if (view) decoded = decodeImage(bin.subarray(view.byteOffset || 0, (view.byteOffset || 0) + view.byteLength), img.mimeType); } catch { decoded = null; }
      images.set(i, decoded);
    }
    return images.get(i);
  };
  const cornerColors = [];
  let colored = false, unreadable = false;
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
        const pbr = json.materials?.[prim.material]?.pbrMetallicRoughness || {};
        const factor = (pbr.baseColorFactor || [1, 1, 1, 1]).slice(0, 3).map((f) => f ** (1 / 2.2)); // linear → sRGB
        const texInfo = pbr.baseColorTexture, img = texInfo ? texture(texInfo.index) : null;
        const uv = img && prim.attributes[`TEXCOORD_${texInfo.texCoord || 0}`] !== undefined ? read(prim.attributes[`TEXCOORD_${texInfo.texCoord || 0}`]) : null;
        const vc = prim.attributes.COLOR_0 !== undefined ? read(prim.attributes.COLOR_0) : null, vcSize = vc ? vc.length / (pos.length / 3) : 0;
        if (texInfo && !img) unreadable = true;
        if (uv || vc || factor.some((f) => f < 0.99)) colored = true;
        for (const v of idx) {
          const [x, y, z] = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
          corners.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
          let c = uv ? sample(img, uv[v * 2], uv[v * 2 + 1]) : vc ? [0, 1, 2].map((k) => 255 * vc[v * vcSize + k] ** (1 / 2.2)) : [255, 255, 255];
          cornerColors.push(c[0] * factor[0], c[1] * factor[1], c[2] * factor[2]);
        }
      }
    for (const c of node.children || []) visit(c, m);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  const roots = scene ? scene.nodes : json.nodes.map((_, i) => i);
  for (const r of roots) visit(r, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  if (!corners.length) throw new Error("the GLB file has no triangles");
  const mesh = weld(corners);
  if (unreadable) mesh.colorNote = "The model's texture is in a format the app cannot read, so it has no color";
  if (!colored) return mesh;
  // Each welded vertex takes the average color of the corners that landed on it.
  const sum = new Float64Array(mesh.positions.length), count = new Uint32Array(mesh.positions.length / 3);
  mesh.triangles.forEach((v, i) => { for (let k = 0; k < 3; k++) sum[v * 3 + k] += cornerColors[i * 3 + k]; count[v]++; });
  mesh.colors = Array.from(sum, (s, i) => Math.round(s / count[Math.floor(i / 3)]));
  return mesh;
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
  heightMm: "size of the figure in mm, 10 up to the printer's plate: its height, or its longest side with sizeBy length",
  sizeBy: '"height" (a standing figure) or "length" (sized by its longest side: a lying snake, a plaque)',
  rotateX: "tilt forward/back in degrees (-180..180), applied after standing it up",
  rotateY: "tilt sideways in degrees",
  rotateZ: "turn around the vertical axis in degrees",
  baseCutMm: "slice this much off the bottom to make a flat base, 0-30 (0.5-3 typical); with plaque, how much more to trim off the back after the made-up part is cut away (to make it thinner)",
  color: "color of the figure as #rrggbb when it is printed in one color",
  colors: "how many AMS colors to paint from the model's own colors, 1-4 (only for models generated with color; 1 = plain)",
  plaque: '"off" (a standing figure), "front" (a plaque or wall art: laid face up, the made-up back cut flat, sized by its longest side) or "flip" (the same, if "front" put the wrong side up)',
  hangSlot: "with plaque: true for a keyhole slot on the back, to hang it on a nail like a picture frame",
  ...FLEXI_PARAMS,
  symmetry: '"off", "a" or "b": mirror one half of the figure onto the other so it is perfectly symmetrical; "a" and "b" keep opposite halves, so try the other one if the kept half is the worse side',
};
export function sculptParams(p = {}) {
  const num = (v, lo, hi, d) => (Number.isFinite(+v) && v !== "" && v !== null ? Math.min(hi, Math.max(lo, +v)) : d);
  return {
    heightMm: num(p.heightMm, 10, 340, 80),
    rotateX: num(p.rotateX, -180, 180, 0), rotateY: num(p.rotateY, -180, 180, 0), rotateZ: num(p.rotateZ, -180, 180, 0),
    baseCutMm: num(p.baseCutMm, 0, 30, 1),
    color: /^#[0-9a-f]{6}$/i.test(p.color) ? p.color.toLowerCase() : "#d8d8d8",
    colors: Math.round(num(p.colors, 1, 4, 1)),
    symmetry: ["a", "b"].includes(p.symmetry) ? p.symmetry : "off",
    plaque: ["front", "flip"].includes(p.plaque) ? p.plaque : "off",
    hangSlot: p.hangSlot !== false && p.hangSlot !== "false",
    sizeBy: p.sizeBy === "length" ? "length" : "height",
    ...flexiParams(p),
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

// ---------- plaques ----------

/** Rows of the rotation that lays a plaque face up: its thin direction becomes z, the carved side up, and its upright
 *  direction becomes y (the top of the plaque at the back of the bed). The carved side is the one whose surface varies
 *  most in height; a made-up back is flatter, or hollow. */
function plaqueTurn(P, T, flip) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < P.length; v++) { const k = v % 3; lo[k] = Math.min(lo[k], P[v]); hi[k] = Math.max(hi[k], P[v]); }
  const size = [0, 1, 2].map((k) => hi[k] - lo[k]);
  const t = size.indexOf(Math.min(...size)), u = t === 2 ? 1 : 2, r = 3 - t - u;
  // Each side's surface seen straight on, from every triangle (a flat back is a few big ones, with no points inside).
  const n = 160, { high: near, low: far } = heightFields(P, T, r, u, t, lo, size, n);
  // Fine detail: how far each cell's height differs from its neighbors' average (a recessed panel is one big, smooth
  // change; carving is many small ones).
  const detail = (a) => { let sum = 0, cnt = 0; for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) { const k = j * n + i, nb = [a[k - 1], a[k + 1], a[k - n], a[k + n]]; if (!Number.isFinite(a[k]) || !nb.every(Number.isFinite)) continue; sum += Math.abs(a[k] - nb.reduce((x, y) => x + y) / 4); cnt++; } return cnt ? sum / cnt : 0; };
  let s = detail(near) >= detail(far) ? 1 : -1;
  if (flip) s = -s;
  const unit = (k, m = 1) => [0, 1, 2].map((q) => (q === k ? m : 0));
  const ey = unit(u), ez = unit(t, s), ex = [ey[1] * ez[2] - ey[2] * ez[1], ey[2] * ez[0] - ey[0] * ez[2], ey[0] * ez[1] - ey[1] * ez[0]];
  return [ex, ey, ez];
}

/** Over an n × n grid across axes a and b, the highest and lowest surface along axis c, from every triangle. */
function heightFields(P, T, a, b, c, lo, size, n) {
  const high = new Float64Array(n * n).fill(-Infinity), low = new Float64Array(n * n).fill(Infinity);
  const sa = n / (size[a] || 1), sb = n / (size[b] || 1);
  for (let t = 0; t < T.length; t += 3) {
    const v = [T[t], T[t + 1], T[t + 2]].map((q) => [(P[q * 3 + a] - lo[a]) * sa, (P[q * 3 + b] - lo[b]) * sb, P[q * 3 + c]]);
    const x0 = Math.max(0, Math.floor(Math.min(v[0][0], v[1][0], v[2][0]))), x1 = Math.min(n - 1, Math.ceil(Math.max(v[0][0], v[1][0], v[2][0])));
    const y0 = Math.max(0, Math.floor(Math.min(v[0][1], v[1][1], v[2][1]))), y1 = Math.min(n - 1, Math.ceil(Math.max(v[0][1], v[1][1], v[2][1])));
    const d = (v[1][0] - v[0][0]) * (v[2][1] - v[0][1]) - (v[2][0] - v[0][0]) * (v[1][1] - v[0][1]);
    if (!d) continue;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const l1 = ((v[1][0] - px) * (v[2][1] - py) - (v[2][0] - px) * (v[1][1] - py)) / d, l2 = ((v[2][0] - px) * (v[0][1] - py) - (v[0][0] - px) * (v[2][1] - py)) / d, l3 = 1 - l1 - l2;
        if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
        const z = l1 * v[0][2] + l2 * v[1][2] + l3 * v[2][2], k = y * n + x;
        if (z > high[k]) high[k] = z;
        if (z < low[k]) low[k] = z;
      }
  }
  return { high, low };
}

/** Where to cut a face-up plaque's back: the height below which, inside the outline (its rim left out), all but a
 *  few spots are solid. */
function backCut({ positions: P, triangles: T }) {
  const b = bounds([{ positions: P }]), c = Math.max(0.5, Math.max(b.size[0], b.size[1]) / 300);
  const w = Math.ceil(b.size[0] / c) + 1, h = Math.ceil(b.size[1] / c) + 1, low = new Float64Array(w * h).fill(Infinity), high = new Float64Array(w * h).fill(-Infinity);
  // The lowest surface over each cell, from every triangle that covers it (big flat triangles included).
  for (let t = 0; t < T.length; t += 3) {
    const v = [T[t], T[t + 1], T[t + 2]].map((q) => [(P[q * 3] - b.min[0]) / c, (P[q * 3 + 1] - b.min[1]) / c, P[q * 3 + 2]]);
    const x0 = Math.max(0, Math.floor(Math.min(v[0][0], v[1][0], v[2][0]))), x1 = Math.min(w - 1, Math.ceil(Math.max(v[0][0], v[1][0], v[2][0])));
    const y0 = Math.max(0, Math.floor(Math.min(v[0][1], v[1][1], v[2][1]))), y1 = Math.min(h - 1, Math.ceil(Math.max(v[0][1], v[1][1], v[2][1])));
    const d = (v[1][0] - v[0][0]) * (v[2][1] - v[0][1]) - (v[2][0] - v[0][0]) * (v[1][1] - v[0][1]);
    if (!d) continue;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const l1 = ((v[1][0] - px) * (v[2][1] - py) - (v[2][0] - px) * (v[1][1] - py)) / d, l2 = ((v[2][0] - px) * (v[0][1] - py) - (v[0][0] - px) * (v[2][1] - py)) / d, l3 = 1 - l1 - l2;
        if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
        const z = l1 * v[0][2] + l2 * v[1][2] + l3 * v[2][2], k = y * w + x;
        if (z < low[k]) low[k] = z;
        if (z > high[k]) high[k] = z;
      }
  }
  // Inside cells: covered, with everything within 3 mm covered too, so the bevelled rim does not count.
  const r = Math.max(1, Math.round(3 / c)), lows = [], highs = [];
  for (let y = r; y < h - r; y++)
    for (let x = r; x < w - r; x++) {
      if (!Number.isFinite(low[y * w + x])) continue;
      if ([[-r, 0], [r, 0], [0, -r], [0, r], [-r, -r], [r, r], [-r, r], [r, -r]].every(([dx, dy]) => Number.isFinite(low[(y + dy) * w + x + dx]))) { lows.push(low[y * w + x]); highs.push(high[y * w + x]); }
    }
  lows.sort((a, b2) => a - b2);
  const thick = b.max[2] - b.min[2];
  // Never more than 60% of the thickness: what is left in front of the cut is the carving.
  const z = Math.min(lows.length ? lows[Math.floor(lows.length * 0.95)] : b.min[2], b.min[2] + thick * 0.6) + 0.2;
  // The front's deepest spots (the carving's background wall): trimming may go no closer than 2 mm below them.
  highs.sort((a, b2) => a - b2);
  const floor = highs.length ? highs[Math.floor(highs.length * 0.01)] - 2 : z;
  return { z, removed: z - b.min[2], left: b.max[2] - z, room: Math.max(0, floor - z) };
}

/** The keyhole slot cut into a face-up plaque's back, from its top surface's heights. */
function hangPlaque(part, notes) {
  const b = bounds([part]), P = part.positions.slice();
  for (let v = 0; v < P.length; v += 3) { P[v] -= b.min[0]; P[v + 1] -= b.min[1]; P[v + 2] -= b.min[2]; }
  const cell = 0.5, gw = Math.ceil(b.size[0] / cell), gh = Math.ceil(b.size[1] / cell), Z = new Float32Array(gw * gh), mask = new Uint8Array(gw * gh);
  const T = part.triangles;
  for (let t = 0; t < T.length; t += 3) {
    // Grid row 0 is the plaque's top (largest y), as the keyhole expects.
    const v = [T[t], T[t + 1], T[t + 2]].map((q) => [P[q * 3] / cell, gh - P[q * 3 + 1] / cell, P[q * 3 + 2]]);
    const x0 = Math.max(0, Math.floor(Math.min(v[0][0], v[1][0], v[2][0]))), x1 = Math.min(gw - 1, Math.ceil(Math.max(v[0][0], v[1][0], v[2][0])));
    const y0 = Math.max(0, Math.floor(Math.min(v[0][1], v[1][1], v[2][1]))), y1 = Math.min(gh - 1, Math.ceil(Math.max(v[0][1], v[1][1], v[2][1])));
    const d = (v[1][0] - v[0][0]) * (v[2][1] - v[0][1]) - (v[2][0] - v[0][0]) * (v[1][1] - v[0][1]);
    if (!d) continue;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const l1 = ((v[1][0] - px) * (v[2][1] - py) - (v[2][0] - px) * (v[1][1] - py)) / d, l2 = ((v[2][0] - px) * (v[0][1] - py) - (v[0][0] - px) * (v[2][1] - py)) / d, l3 = 1 - l1 - l2;
        if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
        const z = l1 * v[0][2] + l2 * v[1][2] + l3 * v[2][2], k = y * gw + x;
        if (z > Z[k]) Z[k] = z;
        mask[k] = 1;
      }
  }
  const [out] = keyhole([{ ...part, positions: P }], Z, mask, gw, gh, cell, notes);
  return out;
}

// ---------- symmetry ----------

/** The upright mirror plane a figure is most nearly symmetric about: { n, c, error } with n·p = c on the plane
 *  and error the typical mismatch as a fraction of the figure's size. */
export function findSymmetry(P) {
  const nv = P.length / 3, { size } = bounds([{ positions: P }]), diag = Math.hypot(...size), cell = diag / 50;
  const G = [], S = [];
  for (let i = 0, step = Math.max(1, Math.floor(nv / 60000)); i < nv; i += step) G.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
  for (let i = 0, step = Math.max(1, Math.floor(nv / 2000)); i < nv; i += step) S.push([P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
  const nearest = pointGrid(G, cell), cx = S.reduce((s, p) => s + p[0], 0) / S.length, cy = S.reduce((s, p) => s + p[1], 0) / S.length;
  const score = (deg, c) => {
    const nx = Math.cos(rad(deg)), ny = Math.sin(rad(deg));
    let sum = 0;
    for (const p of S) {
      const d = nx * p[0] + ny * p[1] - c, q = [p[0] - 2 * d * nx, p[1] - 2 * d * ny, p[2]], k = nearest(q[0], q[1], q[2]);
      sum += k < 0 ? 2 * cell : Math.min(2 * cell, Math.hypot(G[k * 3] - q[0], G[k * 3 + 1] - q[1], G[k * 3 + 2] - q[2]));
    }
    return sum / S.length;
  };
  let best = { deg: 0, c: cx, s: Infinity };
  for (let deg = 0; deg < 180; deg += 3) {
    const c = Math.cos(rad(deg)) * cx + Math.sin(rad(deg)) * cy, s = score(deg, c);
    if (s < best.s) best = { deg, c, s };
  }
  for (const [dDeg, dC] of [[1, diag * 0.01], [0.25, diag * 0.0025]])
    for (let moved = true; moved; ) {
      moved = false;
      for (const [a, b] of [[dDeg, 0], [-dDeg, 0], [0, dC], [0, -dC]]) {
        const s = score(best.deg + a, best.c + b);
        if (s < best.s - 1e-12) { best = { deg: best.deg + a, c: best.c + b, s }; moved = true; }
      }
    }
  return { n: [Math.cos(rad(best.deg)), Math.sin(rad(best.deg)), 0], c: best.c, error: best.s / diag };
}

const reflect = (p, n, c) => {
  const d = n[0] * p[0] + n[1] * p[1] + n[2] * p[2] - c;
  return Math.abs(d) < 1e-7 ? p : [p[0] - 2 * d * n[0], p[1] - 2 * d * n[1], p[2] - 2 * d * n[2]];
};

/** Keeps one side of the plane ("a": n·p ≥ c, "b": the other) and adds its mirror image, closing the seam. */
export function mirrorHalf({ positions: P, triangles: T }, n, c, keep) {
  const sgn = keep === "b" ? -1 : 1, corners = [];
  const pt = (i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  const side = (p) => sgn * (n[0] * p[0] + n[1] * p[1] + n[2] * p[2] - c);
  const at = (a, b, da, db) => { const t = da / (da - db); return a.map((v, k) => v + t * (b[k] - v)); };
  const half = [];
  for (let t = 0; t < T.length; t += 3) {
    const v = [pt(T[t]), pt(T[t + 1]), pt(T[t + 2])], d = v.map(side), up = d.map((x) => x >= 0), count = up.filter(Boolean).length;
    if (count === 3) { half.push(v); continue; }
    if (count === 0) continue;
    const k = up.findIndex((u) => (count === 1 ? u : !u));
    const [a, b, e] = [v[k], v[(k + 1) % 3], v[(k + 2) % 3]], [da, db, de] = [d[k], d[(k + 1) % 3], d[(k + 2) % 3]];
    const ab = at(a, b, da, db), ae = at(a, e, da, de);
    if (count === 1) half.push([a, ab, ae]);
    else half.push([ab, b, e], [ab, e, ae]);
  }
  for (const [a, b, e] of half) corners.push(...a, ...b, ...e);
  for (const [a, b, e] of half) corners.push(...reflect(a, n, c), ...reflect(e, n, c), ...reflect(b, n, c));
  const mesh = weld(corners), triangles = [];
  for (let t = 0; t < mesh.triangles.length; t += 3) {
    const [a, b, e] = mesh.triangles.slice(t, t + 3);
    if (a !== b && b !== e && a !== e) triangles.push(a, b, e);
  }
  return { positions: mesh.positions, triangles };
}

/** source: { positions, triangles, yUp, colors? } as it came from the service or file. */
export function buildSculpt(src, input) {
  const params = sculptParams(input), notes = [];
  const { mesh: sealed, filled } = fillHoles(src);
  if (filled) notes.push({ level: "ok", text: `Closed ${filled} small gap${filled > 1 ? "s" : ""} in the generated surface` });
  let mesh = simplify(sealed, 250000);
  if (mesh.triangles.length !== sealed.triangles.length) notes.push({ level: "ok", text: `Simplified from ${sealed.triangles.length / 3} to ${mesh.triangles.length / 3} triangles` });
  const paint = params.colors > 1 && src.colors;
  if (params.colors > 1 && !src.colors) notes.push({ level: "warn", text: src.colorNote || "This model was made without color, so it prints in one color. To color it, generate it again with Color on" });
  // The model's own colors sit on its original vertices; they are moved exactly as the mesh is.
  const CP = paint ? Float64Array.from(src.positions) : null;
  const yUp = (P) => { if (src.yUp) for (let v = 0; v < P.length; v += 3) { const y = P[v + 1]; P[v + 1] = -P[v + 2]; P[v + 2] = y; } };
  let turn = null;
  if (params.plaque !== "off") { const Q = Float64Array.from(mesh.positions); yUp(Q); turn = plaqueTurn(Q, mesh.triangles, params.plaque === "flip"); }
  const place = (P) => {
    yUp(P);
    if (turn) for (let v = 0; v < P.length; v += 3) { const p = [P[v], P[v + 1], P[v + 2]]; for (let k = 0; k < 3; k++) P[v + k] = p[0] * turn[k][0] + p[1] * turn[k][1] + p[2] * turn[k][2]; }
    rotate(P, "x", params.rotateX);
    rotate(P, "y", params.rotateY);
    rotate(P, "z", params.rotateZ);
  };
  place(mesh.positions);
  if (CP) place(CP);
  let plane = null;
  if (params.symmetry !== "off") {
    plane = findSymmetry(mesh.positions);
    mesh = mirrorHalf(mesh, plane.n, plane.c, params.symmetry);
    notes.push({ level: "ok", text: `Made symmetrical: kept side ${params.symmetry.toUpperCase()} and mirrored it (the halves differed by about ${(plane.error * 100).toFixed(1)}% of its size)` });
  }
  const P = mesh.positions;
  const b = bounds([mesh]);
  if (!(b.size[2] > 0)) throw new Error("the model is flat or empty");
  // Height sets the size, but never past the build plate: a flat shape (a badge, a lying animal) would balloon sideways.
  // A plaque is sized by its longest side; a figure by its height.
  const byLength = turn || params.sizeBy === "length";
  const along = byLength ? Math.max(b.size[0], b.size[1]) : b.size[2];
  const room = Math.min(BED.x, BED.y) - 6, fit = Math.min(params.heightMm / along, room / Math.max(b.size[0], b.size[1]), (BED.z - 2) / b.size[2]);
  if (!byLength && fit < params.heightMm / b.size[2] - 1e-9) {
    const h = Math.round(b.size[2] * fit * 10) / 10;
    params.heightMm = h;
    notes.push({ level: "warn", text: `The shape is flat or wide, so it was scaled to fit the ${BED.name}'s ${BED.x} × ${BED.y} mm plate and is only ${h} mm tall. For a lying figure (a snake), set Size by to Longest side; if it should stand up, ask Claude in the chat to stand it up` });
  }
  for (let v = 0; v < P.length; v++) P[v] *= fit;
  if (CP) for (let v = 0; v < CP.length; v++) CP[v] *= fit;
  if (plane) plane.c *= fit;
  // Watertight, always: a mesh that is not a closed solid gets its surface rebuilt (before the base cut, so the cut stays crisp).
  const solid = (m) => {
    const r = ensureSolid(m);
    if (!r.rebuilt) return m;
    notes.push({ level: "ok", text: `Rebuilt the surface as a closed solid (it had gaps or overlaps), to about ${r.voxel.toFixed(2)} mm detail` });
    const small = simplify(r.mesh, 250000);
    return isSolid(small) ? small : r.mesh;
  };
  mesh = solid(mesh);
  if (turn) {
    // The made-up back goes: cut where the plaque is solid right across, so the back is flat with the front intact.
    const cut = backCut(mesh), extra = Math.min(params.baseCutMm, cut.room);
    cut.z += extra; cut.removed += extra; cut.left -= extra;
    mesh = keepAbove(mesh, cut.z);
    notes.push({ level: "ok", text: `Laid face up as a plaque: the made-up back was cut flat, ${cut.removed.toFixed(1)} mm of it, leaving it ${cut.left.toFixed(1)} mm thick. If the wrong side is up, set Lay flat to the other side` });
  } else if (params.baseCutMm > 0) {
    const z0 = bounds([mesh]).min[2];
    // An exact plane cut keeps a closed solid closed; the open-edge cut can leave a long flat belly (a lying snake)
    // unsealed, and rebuilding that at coarse voxels hollowed the body out.
    let cutMesh = null;
    try { if (isSolid(mesh)) cutMesh = keepAbove(mesh, z0 + params.baseCutMm); } catch { cutMesh = null; }
    mesh = cutMesh && isSolid(cutMesh) ? cutMesh : cutBelow(mesh, z0 + params.baseCutMm).mesh;
    notes.push({ level: "ok", text: `Flat base: ${params.baseCutMm} mm sliced off the bottom` });
    if (!isSolid(mesh)) mesh = solid(mesh);
  }
  // Flexi: cut into linked segments with hidden joints. Supports only from the plate, never inside a joint.
  let flexed = false, layout = null;
  delete params.flexiLayout;
  if (params.flexi && !turn) {
    try {
      const f = flexify(mesh, params);
      mesh = f.mesh; flexed = true; layout = f.layout;
      if (CP) {
        const c = Math.cos((f.move.turnZ * Math.PI) / 180), sn = Math.sin((f.move.turnZ * Math.PI) / 180);
        for (let v = 0; v < CP.length; v += 3) {
          const x = CP[v] + f.move.shift[0], y = CP[v + 1] + f.move.shift[1];
          CP[v] = x * c - y * sn; CP[v + 1] = x * sn + y * c;
        }
      }
      notes.push(...f.notes);
    } catch (e) {
      notes.push({ level: "warn", text: `Flexi joints not added: ${e.message}` });
    }
  }
  let part = { name: "figure", slot: 1, color: params.color, supports: turn ? false : flexed ? "plate" : true, ...mesh };
  if (turn && params.hangSlot) part = hangPlaque(part, notes);
  const before = bounds([part]).min;
  seat([part]);
  if (layout) {
    // Where the joints sit on the plate, so the app can draw them and turn a click on the body into a joint place.
    const after = bounds([part]).min, dx = after[0] - before[0], dy = after[1] - before[1], r2 = (v) => Math.round(v * 100) / 100;
    params.flexiLayout = {
      length: r2(layout.length), origin: [r2(layout.origin[0] + dx), r2(layout.origin[1] + dy)], dir: layout.dir.map((v) => Math.round(v * 1e5) / 1e5),
      joints: layout.joints.map((j) => ({ at: Math.round(j.at * 1e4) / 1e4, size: r2(j.size), p: [r2(j.p[0] + dx), r2(j.p[1] + dy)], w: r2(j.w), h: r2(j.h) })),
    };
  }
  if (CP) {
    const after = bounds([part]).min, shift = [0, 1, 2].map((k) => after[k] - before[k]);
    for (let v = 0; v < CP.length; v++) CP[v] += shift[v % 3];
    if (plane) plane.c += plane.n[0] * shift[0] + plane.n[1] * shift[1];
    const { size } = bounds([part]), nearest = pointGrid(CP, Math.hypot(...size) / 150);
    const keep = params.symmetry === "b" ? -1 : 1, Q = part.positions, T = part.triangles, colors = [];
    for (let t = 0; t < T.length; t += 3) {
      let p = [0, 1, 2].map((k) => (Q[T[t] * 3 + k] + Q[T[t + 1] * 3 + k] + Q[T[t + 2] * 3 + k]) / 3);
      // The mirrored half takes its colors from the half it copies.
      if (plane && keep * (plane.n[0] * p[0] + plane.n[1] * p[1] - plane.c) < 0) p = reflect(p, plane.n, plane.c);
      const i = nearest(p[0], p[1], p[2], 3);
      colors.push(i < 0 ? [216, 216, 216] : [src.colors[i * 3], src.colors[i * 3 + 1], src.colors[i * 3 + 2]]);
    }
    const { paint: slots, palette } = reduceColors(part, colors, params.colors, { photo: src.photoPaints || [] });
    // Borders cut as smooth curves through the triangles, not along their jagged edges.
    const smooth = smoothBorders(part, slots, Object.keys(palette).map(Number));
    if (isSolid(smooth)) Object.assign(part, { positions: smooth.positions, triangles: smooth.triangles, paint: smooth.paint });
    else Object.assign(part, { paint: slots });
    Object.assign(part, { palette, color: palette[1] });
    notes.push({ level: "ok", text: `Painted in ${Object.keys(palette).length} color${Object.keys(palette).length > 1 ? "s" : ""}${src.photoPaints?.length ? ", matched to your photos" : " from the model's own colors"}: ${Object.values(palette).join(", ")}. Load matching spools in the AMS` });
  }
  const checks = checkPrintability([part]).filter((c) => !/watertight/.test(c.text));
  checks.push(isSolid(part) ? { level: "ok", text: "Watertight: checked as a closed, manifold solid" }
    : { level: "warn", text: "The mesh is not a closed solid; Bambu Studio offers to repair it when you open the file" });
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

/** One provider (fal.ai), four price tiers. Prices are fal.ai's list prices per model in USD: shape only, and
 *  with color (the textured model, which the app reduces to AMS colors). extraViews is added when Best gets
 *  more than one photo. */
export const ENGINES = {
  test: { label: "Quick test · TRELLIS", price: 0.02, colorPrice: 0.02, multi: "combine",
    note: "Rough shape, nearly free. Use it to check a photo works before paying for a better tier.",
    photos: "1–4, any angles (blended)", colorInfo: "Yes, no extra cost", bestFor: "Checking a photo works before paying more" },
  draft: { label: "Draft · Tripo H3.5", price: 0.3, colorPrice: 0.4, multi: "tripo",
    note: "Clean, solid shape. Uses your Front photo, plus Left side, Back and Right side photos in that order (a Back photo needs a Left side one too).",
    photos: "1–4: Front, then Left side, Back, Right side", colorInfo: "Yes, +$0.10", bestFor: "Clean, solid figures; the usual choice" },
  blend: { label: "Blend · TRELLIS.2", price: 0.3, colorPrice: 0.3, multi: "combine",
    note: "Blends all your photos into one shape, any angles, no order needed. Color costs nothing extra. Price is fal's estimate.",
    photos: "1–4, any angles, no order", colorInfo: "Yes, no extra cost", bestFor: "Several casual photos from different sides" },
  detailed: { label: "Detailed · Tripo H3.5", price: 0.45, colorPrice: 0.55, multi: "tripo",
    note: "Same as Draft with Tripo's detailed geometry: sharper faces, fur and edges.",
    photos: "1–4: Front, then Left side, Back, Right side", colorInfo: "Yes, +$0.10", bestFor: "Faces, fur and sharp edges" },
  best: { label: "Best · Hunyuan 3D 3.6", price: 0.5, colorPrice: 1.3, extraViews: 0, colorExtraViews: 0.4, multi: "views",
    note: "Top quality. Mark which side each photo shows; a straight front and a straight back photo help most.",
    photos: "1–4, each marked Front, Back, Left or Right", colorInfo: "Yes, +$0.80", bestFor: "The best shape and detail" },
};
/** What a job will cost: one model, or one per photo when perPhoto is set on a single-photo tier. */
export function engineCost(engine, photos, perPhoto, color, extraViews = photos - 1) {
  const e = ENGINES[engine];
  if (!e) return 0;
  const runs = perPhoto && e.multi !== "views" && photos > 1 ? photos : 1;
  const views = e.multi === "views" && extraViews > 0 ? (color ? e.colorExtraViews : e.extraViews) : 0;
  return runs * ((color ? e.colorPrice : e.price) + views);
}
const VIEWS = ["back", "left", "right"];

/** Best's photos: the front one, plus the others each tagged with the side it shows (photo.view: "front", "back",
 *  "left", "right" or "skip"). Untagged photos follow the old order: front, back, left, right. */
export function viewSet(images) {
  const tagged = images.map((img, i) => ({ img, view: img.view || (i === 0 ? "front" : VIEWS[i - 1] || "skip") }));
  const front = tagged.find((t) => t.view === "front") || tagged[0];
  const views = tagged.filter((t) => t !== front && VIEWS.includes(t.view));
  const seen = new Set();
  for (const { view } of views) {
    if (seen.has(view)) throw new Error(`two photos are marked "${view}"; each side can have one photo`);
    seen.add(view);
  }
  return { front: front.img, views: views.map(({ img, view }) => ({ img, view })) };
}

/** The fal.ai account's remaining credit in dollars (what fal itself reports), or null if unavailable. */
export async function falBalance() {
  const key = apiKey("fal");
  if (!key) return null;
  try {
    const res = await fetch(process.env.FAL_BALANCE_URL || "https://rest.alpha.fal.ai/billing/user_balance", { headers: { Authorization: `Key ${key}` }, signal: AbortSignal.timeout(8000) });
    const n = res.ok ? +(await res.text()) : NaN;
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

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
  return { url, requestId: sub.request_id || null };
}

/** The fal.ai request for each tier. Exported for the tests. */
export function falRequest(engine, images, color = false) {
  const [front, ...rest] = images.map(dataUrl);
  if (engine === "test") return rest.length ? ["fal-ai/trellis/multi", { image_urls: [front, ...rest] }] : ["fal-ai/trellis", { image_url: front }];
  if (engine === "draft" || engine === "detailed") {
    const { list } = tripoViews(images), opts = { texture: !!color, pbr: false, geometry_quality: engine === "detailed" ? "detailed" : "standard" };
    return list.length > 1 ? ["tripo3d/h3.5/multiview-to-3d", { image_urls: list.map(dataUrl), ...opts }] : ["tripo3d/h3.5/image-to-3d", { image_url: dataUrl(list[0]), ...opts }];
  }
  if (engine === "blend") return rest.length ? ["fal-ai/trellis-2/multi", { image_urls: [front, ...rest] }] : ["fal-ai/trellis-2", { image_url: front }];
  if (engine === "best") {
    const set = viewSet(images), image_url = dataUrl(set.front);
    const input = color ? { image_url, generate_type: "Normal", texture_format: "png", texture_resolution: "4k", enable_pbr: false } : { image_url, generate_type: "Geometry" };
    if (set.views.length) input.view_images = set.views.map(({ img, view }) => ({ view, image_url: dataUrl(img) }));
    return ["hunyuan-3d/v3.6/image-to-3d", input];
  }
  throw new Error(`unknown 3D engine ${engine}`);
}

/** Tripo multiview's photos: [front, left, back, right], filled in order with no gaps (fal rejects empty slots).
 *  Returns the photos to send and, when some marked photos cannot be used, which. */
export function tripoViews(images) {
  const { front, views } = viewSet(images), side = (v) => views.find((x) => x.view === v)?.img;
  const list = [front];
  for (const v of ["left", "back", "right"]) { const img = side(v); if (!img) break; list.push(img); }
  const unused = views.filter((x) => !list.includes(x.img)).map((x) => x.view);
  return { list, unused };
}

/** Makes a mesh from one or more photos of the same object. */
export async function generateShape(engine, images, opts) {
  if (!images.length) throw new Error("add at least one photo");
  const [model, input] = falRequest(engine, images, opts.color);
  const { url, requestId } = await fal(model, input, opts);
  opts.onStatus?.("Downloading the model…");
  const res = await fetch(url, { signal: opts.signal });
  if (!res.ok) throw new Error(`model download failed: ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer()), name = new URL(url).pathname.split("/").pop() || "model.glb";
  const mesh = readMesh(data, name);
  // The file exactly as fal made it (full detail, its own color texture), kept with the model: every later export
  // (print, game) is made from it on this PC, so the paid step never runs again for this model.
  mesh.original = { data, name, info: { service: "fal.ai", model, engine, requestId, color: !!opts.color, at: new Date().toISOString() } };
  return mesh;
}

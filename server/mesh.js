// Indexed triangle meshes: STL in/out, placement on the bed, printability checks.
import { printerOf, printerId } from "./printers.js";
// The build volume (mm) of the printer a model is made for: the printer in Settings (useBed), or a version's own
// printer while its project is written (withBed). Modules read BED's fields when they need them.
export const BED = { x: 256, y: 256, z: 256, name: "P2S", id: "p2s" };
export function useBed(id) { const p = printerOf(id); Object.assign(BED, p.bed, { name: p.name, id: printerId(id) }); return BED; }
export function withBed(id, fn) {
  if (!id || id === BED.id) return fn();
  const keep = { ...BED };
  useBed(id);
  try { return fn(); } finally { Object.assign(BED, keep); }
}

export function weld(corners) {
  const index = new Map(), positions = [], triangles = [];
  for (let i = 0; i + 2 < corners.length; i += 3) {
    const x = corners[i], y = corners[i + 1], z = corners[i + 2];
    const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let v = index.get(key);
    if (v === undefined) { v = positions.length / 3; index.set(key, v); positions.push(x, y, z); }
    triangles.push(v);
  }
  return { positions, triangles };
}

export function parseSTL(buf) {
  const count = buf.length >= 84 ? buf.readUInt32LE(80) : 0;
  const corners = [];
  if (buf.length === 84 + count * 50) {
    for (let t = 0; t < count; t++)
      for (let k = 0; k < 9; k++) corners.push(buf.readFloatLE(84 + t * 50 + 12 + k * 4));
  } else {
    for (const m of buf.toString("utf8").matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) corners.push(+m[1], +m[2], +m[3]);
  }
  if (!corners.length) throw new Error("STL contains no triangles");
  return weld(corners);
}

export function writeSTL(parts) {
  const count = parts.reduce((n, p) => n + p.triangles.length / 3, 0);
  const buf = Buffer.alloc(84 + count * 50);
  buf.writeUInt32LE(count, 80);
  let o = 84;
  for (const { positions: P, triangles: T } of parts)
    for (let i = 0; i < T.length; i += 3) {
      const v = [0, 1, 2].map((k) => P.slice(T[i + k] * 3, T[i + k] * 3 + 3));
      const [a, b, c] = v;
      const u = [0, 1, 2].map((k) => b[k] - a[k]), w = [0, 1, 2].map((k) => c[k] - a[k]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const len = Math.hypot(...n) || 1;
      for (const x of [...n.map((q) => q / len), ...a, ...b, ...c]) { buf.writeFloatLE(x, o); o += 4; }
      o += 2;
    }
  return buf;
}

export function bounds(parts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const { positions: P } of parts)
    for (let i = 0; i < P.length; i++) {
      const k = i % 3;
      if (P[i] < min[k]) min[k] = P[i];
      if (P[i] > max[k]) max[k] = P[i];
    }
  return { min, max, size: max.map((v, k) => v - min[k]) };
}

/** Centre in X/Y and rest the lowest point on z = 0. */
export function seat(parts) {
  const { min, max } = bounds(parts);
  const shift = [-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]];
  for (const p of parts) p.positions = p.positions.map((v, i) => +(v + shift[i % 3]).toFixed(5));
  return parts;
}

export function volume({ positions: P, triangles: T }) {
  let v = 0;
  for (let i = 0; i < T.length; i += 3) {
    const [a, b, c] = [T[i] * 3, T[i + 1] * 3, T[i + 2] * 3];
    v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1])
       - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c])
       + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  return v / 6;
}

export function openEdges({ triangles: T }) {
  const edges = new Map();
  for (let i = 0; i < T.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const a = T[i + k], b = T[i + ((k + 1) % 3)];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) || 0) + (a < b ? 1 : -1));
    }
  let open = 0;
  for (const n of edges.values()) if (n !== 0) open++;
  return open;
}

/** Bounding boxes of the connected shells in a mesh. */
function shells({ positions: P, triangles: T }) {
  const parent = Array.from({ length: P.length / 3 }, (_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let i = 0; i < T.length; i += 3) {
    parent[find(T[i + 1])] = find(T[i]);
    parent[find(T[i + 2])] = find(T[i]);
  }
  const boxes = new Map();
  for (let v = 0; v < parent.length; v++) {
    const r = find(v);
    if (!boxes.has(r)) boxes.set(r, { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
    const b = boxes.get(r);
    for (let k = 0; k < 3; k++) { b.min[k] = Math.min(b.min[k], P[v * 3 + k]); b.max[k] = Math.max(b.max[k], P[v * 3 + k]); }
  }
  return [...boxes.values()];
}

/** Height spans [slot, zMin, zMax] of each connected patch of one color on a painted part. */
function paintSpans({ positions: P, triangles: T, paint }) {
  const n = T.length / 3, edge = new Map(), parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let t = 0; t < n; t++)
    for (let k = 0; k < 3; k++) {
      const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)], key = a < b ? `${a},${b}` : `${b},${a}`, o = edge.get(key);
      if (o === undefined) edge.set(key, t); else if (paint[o] === paint[t]) parent[find(o)] = find(t);
    }
  const spans = new Map();
  for (let t = 0; t < n; t++) {
    const r = find(t), s = spans.get(r) || spans.set(r, [paint[t], Infinity, -Infinity]).get(r);
    for (let k = 0; k < 3; k++) { const z = P[T[t * 3 + k] * 3 + 2]; if (z < s[1]) s[1] = z; if (z > s[2]) s[2] = z; }
  }
  return [...spans.values()];
}
export const slotsOf = (p) => (p.paint ? [...new Set(p.paint)] : [p.slot]);

const LAYER = 0.2, PURGE_G = 0.45; // grams per swap with Bambu's default flush volumes

/** Estimated filament swaps: each 0.2 mm layer prints its colors in turn, starting with the last one used. */
export function colorChanges(parts) {
  const spans = parts.flatMap((p) => (p.paint ? paintSpans(p) : shells(p).map((b) => [p.slot, b.min[2], b.max[2]])));
  const top = Math.max(...spans.map((s) => s[2]));
  let swaps = 0, last = null;
  for (let z = LAYER / 2; z < top; z += LAYER) {
    const here = [...new Set(spans.filter(([, lo, hi]) => lo <= z && hi >= z).map(([slot]) => slot))];
    if (!here.length) continue;
    swaps += here.length - 1 + (last !== null && !here.includes(last) ? 1 : 0);
    last = here.includes(last) && here.length > 1 ? here.find((s) => s !== last) : here.at(-1);
  }
  return swaps;
}

/** level: "fail" blocks a good print, "warn" deserves a look. Expects seated parts. */
export function checkPrintability(parts) {
  const checks = [];
  const { size } = bounds(parts);
  const fits = size[0] <= BED.x && size[1] <= BED.y && size[2] <= BED.z;
  checks.push({ level: fits ? "ok" : "fail", text: `Size ${size.map((v) => v.toFixed(1)).join(" × ")} mm ${fits ? "fits" : "exceeds"} the ${BED.name}'s ${BED.x} × ${BED.y} × ${BED.z} mm build volume` });
  const open = parts.filter((p) => openEdges(p) > 0).map((p) => p.name);
  checks.push(open.length ? { level: "warn", text: `Not watertight: ${open.join(", ")}` } : { level: "ok", text: "All parts are watertight" });

  // Shells whose boxes never chain down to the bed would print in mid-air.
  const all = parts.flatMap(shells);
  const eps = 0.05;
  const supported = new Set(all.filter((b) => b.min[2] <= eps));
  const queue = [...supported];
  while (queue.length) {
    const a = queue.pop();
    for (const b of all)
      if (!supported.has(b) && [0, 1, 2].every((k) => a.min[k] <= b.max[k] + eps && b.min[k] <= a.max[k] + eps)) {
        supported.add(b);
        queue.push(b);
      }
  }
  const floating = all.length - supported.size;
  if (floating) checks.push({ level: "fail", text: `${floating} piece(s) float above the bed with nothing underneath` });
  if (Math.min(size[0], size[1]) < 2 || size[2] < 0.4) checks.push({ level: "warn", text: "Model is very small or thin. Check the units." });
  const colors = new Set(parts.flatMap(slotsOf)).size;
  checks.push({ level: "ok", text: `Uses ${colors} color${colors === 1 ? "" : "s"}` });
  if (colors > 1) {
    const swaps = colorChanges(parts);
    const purge = swaps * PURGE_G;
    checks.push({
      level: swaps > 150 ? "warn" : "ok",
      text: `About ${swaps} color changes, roughly ${Math.round(purge)} g of purged filament${swaps > 150 ? ". Colors share many layers; keeping accent colors to few layers or on top surfaces cuts this" : ""}`,
    });
  }
  return checks;
}

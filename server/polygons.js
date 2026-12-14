// 2D polygons -> watertight extruded solids.
import earcut from "earcut";

export const area = (p) => p.reduce((s, [x, y], i) => { const [a, b] = p[(i + 1) % p.length]; return s + x * b - a * y; }, 0) / 2;

export function inside([x, y], poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

export const circle = (cx, cy, r, n = 64) =>
  Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)]);

function box(p) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of p) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
}

/**
 * Loops whose orientation already says what they are (outer loops counter-clockwise, holes clockwise)
 * -> [{ outer, holes }]. Each hole goes to the smallest outer loop around it.
 */
export function nestOriented(loops) {
  const items = loops.map((p) => ({ p, a: area(p), b: box(p) })).filter((l) => Math.abs(l.a) > 1e-6);
  const outers = items.filter((l) => l.a > 0).sort((a, b) => a.a - b.a);
  const shapes = new Map(outers.map((o) => [o, { outer: o.p, holes: [] }]));
  for (const h of items.filter((l) => l.a < 0)) {
    const [x, y] = h.p[0];
    const owner = outers.find((o) => x >= o.b.x0 && x <= o.b.x1 && y >= o.b.y0 && y <= o.b.y1 && o.a > -h.a && inside(h.p[0], o.p));
    owner && shapes.get(owner).holes.push(h.p);
  }
  return [...shapes.values()];
}

/** Drops repeated points and points lying on a straight line; they only make degenerate triangles. */
function straighten(ring) {
  let pts = ring;
  for (let changed = true; changed && pts.length > 3; ) {
    changed = false;
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = out.length ? out.at(-1) : pts.at(-1), [bx, by] = pts[i], [cx, cy] = pts[(i + 1) % pts.length];
      const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const scale = Math.hypot(bx - ax, by - ay) * Math.hypot(cx - ax, cy - ay);
      if (Math.abs(cross) <= 1e-9 * scale || (bx === ax && by === ay)) changed = true;
      else out.push(pts[i]);
    }
    pts = out;
  }
  return pts;
}

const ANGLES = [0, 0.37, 1.13, 2.29, 0.81];

/**
 * True when the triangles join up exactly: each outline edge used once forwards, inner edges once each way.
 * Zero-area slivers are fine; earcut keeps one winding for all triangles, so none are flipped here.
 */
function coversExactly(flat, rings, tris) {
  const count = new Map();
  const n = flat.length / 2;
  const add = (a, b, v) => { const k = a * n + b; count.set(k, (count.get(k) || 0) + v); };
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]];
    add(a, b, 1); add(b, c, 1); add(c, a, 1);
  }
  let start = 0;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) add(start + i, start + ((i + 1) % ring.length), -1);
    start += ring.length;
  }
  for (const [k, v] of count) {
    if (v === 0) continue;
    const a = Math.floor(k / n), b = k % n;
    if (v !== 1 || count.get(b * n + a) !== 1) return false;
  }
  return true;
}
const oriented = (p, sign) => (Math.sign(area(p)) === sign ? p : [...p].reverse());

/** Appends prisms z0..z1 over the shapes to mesh. Outward-facing, watertight per shape. */
export function extrudeShapes(shapes, z0, z1, mesh = { positions: [], triangles: [] }) {
  const P = mesh.positions, T = mesh.triangles;
  for (const { outer, holes } of shapes) {
    let rings = [oriented(outer, 1), ...holes.map((h) => oriented(h, -1))].map(straighten).filter((r, i) => i === 0 || r.length >= 3);
    if (rings[0].length < 3) continue;
    // earcut silently skips points lying exactly on a straight line. The side walls must skip the same
    // points, or the top and the walls no longer share edges. Repeat until every point is used.
    let flat, holeStarts, tris;
    for (let attempt = 0; ; attempt++) {
      flat = [];
      holeStarts = [];
      for (const ring of rings) {
        if (flat.length) holeStarts.push(flat.length / 2);
        for (const [x, y] of ring) flat.push(x, y);
      }
      // earcut joins holes to the outline with straight cuts. On pixel outlines a cut can line up with real
      // edges or fold over, so check the result and, if needed, triangulate again in a rotated frame.
      for (const angle of ANGLES) {
        const c = Math.cos(angle), sn = Math.sin(angle);
        const turned = angle ? flat.map((v, i) => (i % 2 ? flat[i - 1] * sn + v * c : v * c - flat[i + 1] * sn)) : flat;
        tris = earcut(turned, holeStarts, 2);
        if (coversExactly(flat, rings, tris)) break;
      }
      const used = new Uint8Array(flat.length / 2);
      for (const t of tris) used[t] = 1;
      if (used.every(Boolean) || attempt === 4) break;
      let k = 0;
      rings = rings.map((ring) => ring.filter(() => used[k++])).filter((ring, i) => i === 0 || ring.length >= 3);
      if (rings[0].length < 3) { tris = []; break; }
    }
    if (!tris.length) continue;
    const n = flat.length / 2, base = P.length / 3;
    for (const z of [z0, z1]) for (let i = 0; i < n; i++) P.push(flat[2 * i], flat[2 * i + 1], z);
    for (let t = 0; t < tris.length; t += 3) {
      const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]];
      T.push(base + n + a, base + n + b, base + n + c, base + a, base + c, base + b);
    }
    let start = 0;
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const p = base + start + i, q = base + start + ((i + 1) % ring.length);
        T.push(p, q, q + n, p, q + n, p + n);
      }
      start += ring.length;
    }
  }
  return mesh;
}

// The Belt maker's art key: a raised rounded trapezoid on each plate, and the matching pocket in the back of an
// art piece, so the piece lands centred and the right way up (wider at the bottom).
import { wasm } from "./manifold.js";

const { Manifold, Mesh } = wasm;

// The art key: a rounded trapezoid, wider at the bottom, so an art piece only fits the right way up.
// 1.5 mm tall is enough to centre the art and stop it turning, and keeps the art's back (and the belt) thin.
export const KEY = { bottom: 24, top: 16, height: 16, depth: 1.5, round: 2, clear: 0.25, extra: 0.3 };

/** The art key's outline, centred on the origin with its wide side down (-y). grow widens it all round. */
export function keyOutline(grow = 0) {
  const { bottom, top, height, round } = KEY, n = 6, b = bottom / 2 + grow, t = top / 2 + grow, hh = height / 2 + grow;
  // Corners of the trapezoid, rounded by a small arc each.
  const corners = [[-b, -hh], [b, -hh], [t, hh], [-t, hh]], pts = [];
  for (let k = 0; k < 4; k++) {
    const [px, py] = corners[(k + 3) % 4], [x, y] = corners[k], [nx, ny] = corners[(k + 1) % 4];
    const d1 = Math.hypot(px - x, py - y), d2 = Math.hypot(nx - x, ny - y), r = Math.min(round, d1 / 3, d2 / 3);
    const a = [x + ((px - x) / d1) * r, y + ((py - y) / d1) * r], c = [x + ((nx - x) / d2) * r, y + ((ny - y) / d2) * r];
    for (let i = 0; i <= n; i++) { const s = i / n; pts.push([(1 - s) ** 2 * a[0] + 2 * (1 - s) * s * x + s * s * c[0], (1 - s) ** 2 * a[1] + 2 * (1 - s) * s * y + s * s * c[1]]); }
  }
  return pts;
}

const ccw = (pts) => { let a = 0; for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; a += x1 * y2 - x2 * y1; } return a < 0 ? pts.slice().reverse() : pts; };
const prism = (pts, h, z0 = 0) => Manifold.extrude([ccw(pts)], h).translate([0, 0, z0]);

/** How deep an art piece's back must be for the key pocket, with 1 mm of plastic left above it. */
export const KEY_BASE = KEY.depth + KEY.extra + 1;

/**
 * Magnets that let an art piece pop off and back on: one in the key (the plate's in the top of its key, the art's in
 * the ceiling of its key pocket) and, when both are wide enough, one each side of the key. magnet: {dia, thick} mm.
 */
export const magnetPocket = ({ dia, thick }) => ({ r: dia / 2 + 0.15, depth: thick + 0.2 });
/** How far each side magnet sits from the key's centre, and how wide a piece must be to hold the pair. */
export function sideMagnets(magnet) {
  const { r } = magnetPocket(magnet), x = KEY.bottom / 2 + 2 + r;
  return { x, minWidth: 2 * (x + r + 2) };
}
/** The art's back must hold the key pocket, a magnet above it and 1 mm of plastic over that. */
export const artBase = (magnet) => (magnet ? KEY.depth + KEY.extra + magnetPocket(magnet).depth + 1 : KEY_BASE);

/**
 * Cuts the Belt maker key pocket into the back (z = 0) of an art piece at (cx, cy), wide side down (-y), so the
 * piece drops onto a plate's key centred and the right way up; with magnet, the magnet pockets too (side: the pair
 * beside the key as well). Returns the new mesh and whether all of the pockets landed inside the piece (false when
 * the piece is too small or has a hole in its middle).
 */
export function keyPocket(part, cx = 0, cy = 0, magnet = null, side = false) {
  const mesh = new Mesh({ numProp: 3, vertProperties: Float32Array.from(part.positions), triVerts: Uint32Array.from(part.triangles) });
  mesh.merge();
  const body = new Manifold(mesh), depth = KEY.depth + KEY.extra;
  let cut = prism(keyOutline(KEY.clear), depth + 1, -1).translate([cx, cy, 0]);
  const ring = keyOutline(KEY.clear);
  let area = 0;
  for (let i = 0; i < ring.length; i++) { const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % ring.length]; area += (x1 * y2 - x2 * y1) / 2; }
  let full = Math.abs(area) * depth;
  if (magnet) {
    const { r, depth: md } = magnetPocket(magnet), disc = Math.PI * r * r * md;
    cut = cut.add(Manifold.cylinder(md + 0.01, r, r, 64).translate([cx, cy, depth - 0.01]));
    full += disc;
    if (side) for (const s of [-1, 1]) { cut = cut.add(Manifold.cylinder(md + 1, r, r, 64).translate([cx + s * sideMagnets(magnet).x, cy, -1])); full += disc; }
  }
  const out = body.subtract(cut), removed = body.volume() - out.volume();
  const g = out.getMesh(), positions = [];
  for (let v = 0; v < g.vertProperties.length; v += g.numProp) positions.push(g.vertProperties[v], g.vertProperties[v + 1], g.vertProperties[v + 2]);
  [body, cut, out].forEach((m) => m.delete());
  return { mesh: { ...part, positions, triangles: Array.from(g.triVerts) }, inside: removed > full * 0.98 };
}

/** The plate side: magnet pockets opening upward, in the top of the key and (side) beside it, at the key's place. */
export function plateMagnets(magnet, side, T) {
  const { r, depth: md } = magnetPocket(magnet);
  let m = Manifold.cylinder(md + 1, r, r, 64).translate([0, 0, T + KEY.depth - md]);
  if (side) for (const s of [-1, 1]) m = m.add(Manifold.cylinder(md + 1, r, r, 64).translate([s * sideMagnets(magnet).x, 0, T - md]));
  return m;
}

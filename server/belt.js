// Belt maker: a championship belt of flat plates joined by hinges on 1.75 mm filament pins.
// The belt lies flat in X (its length) and Y (its height). Its centre line curves up toward the ends (the sweep),
// and every joint is square to that curve, so the plates are slightly wedge-shaped and the belt drapes in a gentle
// arc. Each hinge has an odd number of knuckles, alternating between the two plates, with a pin hole closed at the
// top so the pin goes in from the belt's bottom edge and cannot drop out when it is worn or hung.
// Art pieces are printed separately and glued on: each plate carries a raised key in its middle, and the art
// piece has a matching pocket in its back (keyPocket), so it lands centred and straight even when it is bigger
// than the plate.
import Module from "manifold-3d";
import { checkPrintability, seat } from "./mesh.js";
import { assignFilaments } from "./colors.js";
import { platePlan } from "./threemf.js";

const wasm = await Module();
wasm.setup();
const { Manifold, Mesh } = wasm;

// Hinge, as proven on the test card: 0.4 mm around and between knuckles; pin holes 2.0 (snug) or 2.15 (looser).
const CLEAR = 0.4, GAP = 0.4, KNUCKLE = 9, CAP = 1.5;
export const HOLES = { snug: 2.0, loose: 2.15 };
// The art key: a rounded trapezoid, wider at the bottom, so an art piece only fits the right way up.
export const KEY = { bottom: 24, top: 16, height: 16, depth: 2.5, round: 2, clear: 0.25, extra: 0.4 };

const num = (v, d, lo, hi) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
const pick = (v, list, d) => (list.includes(v) ? v : d);

export function beltParams(o = {}) {
  return {
    lengthMm: num(o.lengthMm, 700, 250, 1400),
    sidePlates: Math.round(num(o.sidePlates, 3, 1, 8)),
    centerWidth: num(o.centerWidth, 200, 60, 240),
    centerHeight: num(o.centerHeight, 140, 40, 240),
    centerShape: pick(o.centerShape, ["classic", "shield", "rounded", "plain"], "classic"),
    sideHeight: num(o.sideHeight, 80, 30, 200),
    endHeight: num(o.endHeight, 60, 25, 200),
    sweep: num(o.sweep, 20, 0, 80),
    scallop: num(o.scallop, 3, 0, 12),
    thickness: num(o.thickness, 6, 5, 10),
    hinge: pick(o.hinge, ["snug", "loose"], "snug"),
    art: pick(o.art, ["all", "center", "none"], "all"),
    strapMm: num(o.strapMm, 25, 0, 50),
    color: /^#[0-9a-f]{6}$/i.test(o.color || "") ? o.color : "#C9A227",
  };
}
/** What each setting means, for Claude when the user asks for a change in words. */
export const BELT_PARAMS = {
  lengthMm: "total belt length end to end in mm (about 700 for a display or worn belt)",
  sidePlates: "number of hinged plates on each side of the center plate (1–8)",
  centerWidth: "center plate width in mm (max 240 to fit the printer)",
  centerHeight: "center plate height in mm, top to bottom (max 240)",
  centerShape: "center plate outline: classic (rounded oval bulges top and bottom), shield (pointed bottom), rounded (rounded rectangle), plain (same band as the side plates)",
  sideHeight: "belt height in mm next to the center plate",
  endHeight: "belt height in mm at the two ends (the belt tapers to this)",
  sweep: "how far the ends rise above the middle in mm when the belt lies flat (0 = straight)",
  scallop: "outward bulge of each side plate's top and bottom edge in mm (0 = straight edges)",
  thickness: "plate thickness in mm (6 was tested; the hinge knuckles are this thick)",
  hinge: "snug (2.0 mm pin holes, holds its position) or loose (2.15 mm, swings and drapes freely)",
  art: "which plates get a key for a glued-on art piece: all, center, or none",
  strapMm: "strap width in mm for the slots in the two end plates (0 = no slots)",
  color: "plate color as #rrggbb",
};

// ---------- the belt's outline ----------
function outline(p) {
  const half = p.lengthMm / 2, s = p.sweep;
  const c = (x) => [x, s * (x / half) ** 2];
  const normal = (x) => { const t = [1, (2 * s * x) / half ** 2], l = Math.hypot(...t); return [-t[1] / l, t[0] / l]; };
  const cw = p.centerWidth / 2;
  const h = (x) => { const a = Math.abs(x); return a <= cw ? p.sideHeight / 2 : p.sideHeight / 2 + ((a - cw) / (half - cw)) * (p.endHeight - p.sideHeight) / 2; };
  const edge = (x, side, bulge = 0) => { const [cx, cy] = c(x), n = normal(x), r = (h(x) + bulge) * side; return [cx + n[0] * r, cy + n[1] * r]; };
  // Joints: both sides of the center plate, then evenly along each side.
  const step = (half - cw) / p.sidePlates, xs = [];
  for (let i = 0; i < p.sidePlates; i++) xs.push(cw + i * step);
  return { c, normal, h, edge, joints: [...xs.map((x) => -x).reverse(), ...xs], half };
}

const ccw = (pts) => { let a = 0; for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; a += x1 * y2 - x2 * y1; } return a < 0 ? pts.slice().reverse() : pts; };

/** A plate's outline between two points along the belt (xa < xb); null for an open end. */
function plateOutline(o, p, xa, xb, scallop) {
  const n = 24, bottom = [], top = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, x = xa + (xb - xa) * t, b = scallop * Math.sin(Math.PI * t);
    bottom.push(o.edge(x, -1, b));
    top.push(o.edge(x, 1, b));
  }
  return [...bottom, ...top.reverse()];
}
/** The radius of the rounded end beyond the last joint (x0) of an end plate. */
const endRadius = (o, x0) => Math.min(o.h(o.half), (o.half - Math.abs(x0)) * 0.6);
/** An end plate: the band from its joint (x0) outward, closed by a half-round end. sign: -1 left, 1 right. */
function endOutline(o, x0, sign) {
  const n = 24, r = endRadius(o, x0), xr = sign * (o.half - r), bottom = [], top = [], cap = [];
  for (let i = 0; i <= n; i++) { const x = x0 + (xr - x0) * (i / n); bottom.push(o.edge(x, -1)); top.push(o.edge(x, 1)); }
  const [cx, cy] = o.c(xr), nr = o.normal(xr), tr = [nr[1] * sign, -nr[0] * sign], hh = o.h(xr);
  for (let i = 1; i < n; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / n, u = Math.sin(a) * hh, v = Math.cos(a) * r;
    cap.push([cx + nr[0] * u + tr[0] * v, cy + nr[1] * u + tr[1] * v]);
  }
  return [...bottom, ...cap, ...top.reverse()];
}
/** The center plate's own shape around the middle, kept clear of its two hinges. */
function centerShape(p, o) {
  const w = p.centerWidth / 2 - (p.thickness / 2 + CLEAR + 4), h = p.centerHeight / 2, [cx, cy] = o.c(0), n = 64, pts = [];
  if (p.centerShape === "plain" || h <= p.sideHeight / 2) return null;
  if (p.centerShape === "rounded") return roundedRect(cx, cy, 2 * w, 2 * h, Math.min(w, h) * 0.35);
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n, ca = Math.cos(a), sa = Math.sin(a);
    if (p.centerShape === "shield") {
      // A rounded top, then sides that curve in to a point at the bottom.
      if (sa >= 0) pts.push([cx + w * Math.sign(ca) * Math.abs(ca) ** 0.6, cy + h * 0.55 * sa ** 0.6]);
      else { const t = Math.abs(sa), s2 = Math.sign(ca) * (1 - t) ** 0.8 * Math.abs(ca) ** 0.2; pts.push([cx + w * s2, cy - h * t ** 0.9]); }
    } else {
      // Classic: a superellipse, fuller than an oval.
      const e = 2 / 2.6;
      pts.push([cx + w * Math.sign(ca) * Math.abs(ca) ** e, cy + h * Math.sign(sa) * Math.abs(sa) ** e]);
    }
  }
  return pts;
}
function roundedRect(cx, cy, w, h, r) {
  const pts = [], n = 8;
  for (const [sx, sy, a0] of [[1, 1, 0], [-1, 1, 90], [-1, -1, 180], [1, -1, 270]])
    for (let i = 0; i <= n; i++) { const a = ((a0 + (90 * i) / n) * Math.PI) / 180; pts.push([cx + sx * (w / 2 - r) + r * Math.cos(a), cy + sy * (h / 2 - r) + r * Math.sin(a)]); }
  return pts;
}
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

/** How deep an art piece's back must be for the key pocket, with 1 mm of plastic left above it. */
export const KEY_BASE = KEY.depth + KEY.extra + 1;

/**
 * Cuts the Belt maker key pocket into the back (z = 0) of an art piece at (cx, cy), wide side down (-y), so the
 * piece drops onto a plate's key centred and the right way up. Returns the new mesh and whether all of the pocket
 * landed inside the piece (false when the piece is too small or has a hole in its middle).
 */
export function keyPocket(part, cx = 0, cy = 0) {
  const mesh = new Mesh({ numProp: 3, vertProperties: Float32Array.from(part.positions), triVerts: Uint32Array.from(part.triangles) });
  mesh.merge();
  const body = new Manifold(mesh), depth = KEY.depth + KEY.extra;
  const cut = prism(keyOutline(KEY.clear), depth + 1, -1).translate([cx, cy, 0]);
  const out = body.subtract(cut), removed = body.volume() - out.volume();
  const g = out.getMesh(), positions = [];
  for (let v = 0; v < g.vertProperties.length; v += g.numProp) positions.push(g.vertProperties[v], g.vertProperties[v + 1], g.vertProperties[v + 2]);
  const ring = keyOutline(KEY.clear);
  let area = 0;
  for (let i = 0; i < ring.length; i++) { const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % ring.length]; area += (x1 * y2 - x2 * y1) / 2; }
  const full = Math.abs(area) * depth;
  [body, cut, out].forEach((m) => m.delete());
  return { mesh: { ...part, positions, triangles: Array.from(g.triVerts) }, inside: removed > full * 0.98 };
}

// ---------- solids ----------
const prism = (pts, h, z0 = 0) => Manifold.extrude([ccw(pts)], h).translate([0, 0, z0]);
/** A cylinder of radius r along the line from p0 in direction d (unit, in XY), from s0 to s1, axis at height z. */
function rod(p0, d, s0, s1, r, z) {
  const deg = (Math.atan2(d[1], d[0]) * 180) / Math.PI - 90;
  return Manifold.cylinder(s1 - s0, r, r, 48).rotate([-90, 0, 0]).translate([0, s0, z]).rotate([0, 0, deg]).translate([p0[0], p0[1], 0]);
}

/** One joint: where it is, how long, and which knuckle spans belong to the plate on its left (even) or right. */
function joint(o, x, T) {
  const bottom = o.edge(x, -1), top = o.edge(x, 1), d = o.normal(x), len = Math.hypot(top[0] - bottom[0], top[1] - bottom[1]);
  let k = Math.max(3, Math.round((len + GAP) / (KNUCKLE + GAP)));
  if (k % 2 === 0) k += 1;
  const seg = (len - (k - 1) * GAP) / k, spans = [...Array(k)].map((_, i) => [i * (seg + GAP), i * (seg + GAP) + seg]);
  return { x, bottom, d, len, spans, R: T / 2 };
}
/** Adds a plate's knuckles at one joint and cuts room for the other plate's, plus the pin hole (closed at the top). */
function hinge(plate, j, mine, hole) {
  let m = plate;
  const { bottom, d, len, spans, R } = j;
  spans.forEach(([s0, s1], i) => {
    if (i % 2 === mine) m = m.add(rod(bottom, d, s0, s1, R, R));
    else m = m.subtract(rod(bottom, d, s0 - GAP, s1 + GAP, R + CLEAR, R));
  });
  return m.subtract(rod(bottom, d, -1, len - CAP, hole / 2, R));
}

/** The belt: plates as separate parts, laid out a little apart along the belt, with the pins to cut. */
export function buildBelt(input = {}) {
  const p = beltParams(input), o = outline(p), T = p.thickness, hole = HOLES[p.hinge], notes = [];
  if (p.centerWidth > p.lengthMm - 2 * p.sidePlates * 30) throw new Error("the center plate leaves too little room for the side plates: make the belt longer or use fewer side plates");
  const joints = o.joints.map((x) => joint(o, x, T));
  const bounds = [-o.half, ...o.joints, o.half], count = bounds.length - 1, mid = (count - 1) / 2;
  const parts = [];
  for (let i = 0; i < count; i++) {
    const xa = bounds[i], xb = bounds[i + 1], center = i === mid, end = i === 0 || i === count - 1;
    let pts;
    if (end && count > 1) pts = i === 0 ? endOutline(o, xb, -1) : endOutline(o, xa, 1);
    else pts = plateOutline(o, p, xa, xb, center ? 0 : p.scallop);
    let m = prism(pts, T);
    if (center) { const s = centerShape(p, o); if (s) m = m.add(prism(s, T)); }
    if (i > 0) m = hinge(m, joints[i - 1], 1, hole);
    if (i < count - 1) m = hinge(m, joints[i], 0, hole);
    // The art key, square to the belt's curve at the plate's middle.
    const xm = center ? 0 : end ? (i === 0 ? (xb - o.half) / 2 : (xa + o.half) / 2) : (xa + xb) / 2;
    if (p.art === "all" || (p.art === "center" && center)) {
      const [cx, cy] = o.c(xm), n = o.normal(xm), deg = (Math.atan2(n[1], n[0]) * 180) / Math.PI - 90;
      m = m.add(prism(keyOutline(), KEY.depth, T).rotate([0, 0, deg]).translate([cx, cy, 0]));
    }
    // Strap slots through the two end plates, square to the belt, near the end.
    if (end && count > 1 && p.strapMm > 0) {
      const x0 = i === 0 ? xb : xa, xs = Math.sign(x0) * (o.half - endRadius(o, x0) - 6), [cx, cy] = o.c(xs), n = o.normal(xs), deg = (Math.atan2(n[1], n[0]) * 180) / Math.PI;
      const len = Math.min(p.strapMm + 2, 2 * o.h(xs) - 10);
      if (len < p.strapMm + 2) notes.push({ level: "warn", text: `The end plates are only tall enough for a ${Math.floor(len - 2)} mm strap` });
      m = m.subtract(prism(roundedRect(0, 0, len, 4, 1.9), T + 2, -1).rotate([0, 0, deg]).translate([cx, cy, 0]));
    }
    const name = center ? "center plate" : `${i < mid ? "left" : "right"} ${Math.round(Math.abs(i - mid))}`;
    parts.push({ name, m, order: i });
  }
  // Spread the plates a little apart along the belt (each prints on its own), keeping the belt's order.
  // Far enough that no two plates' boxes overlap (the joints lean with the sweep), so each is its own piece.
  const lean = Math.sin(Math.atan((2 * p.sweep) / o.half)) * Math.max(p.sideHeight, p.endHeight);
  const gap = T + lean + 10;
  const out = parts.map(({ name, m, order }) => {
    const shifted = m.translate([(order - mid) * gap, 0, 0]), g = shifted.getMesh();
    const positions = [];
    for (let v = 0; v < g.vertProperties.length; v += g.numProp) positions.push(g.vertProperties[v], g.vertProperties[v + 1], g.vertProperties[v + 2]);
    m.delete(); shifted.delete();
    return { name, color: p.color, positions, triangles: Array.from(g.triVerts) };
  });
  assignFilaments(out);
  seat(out);
  const plan = platePlan(out);
  const pins = joints.map((j) => Math.floor(j.len - CAP - 1));
  const checks = [...checkPrintability(out).filter((c) => !/build volume/.test(c.text)), ...notes];
  checks.unshift(plan.tooBig
    ? { level: "error", text: "A plate is bigger than the printer's 256 mm plate: make the center plate smaller" }
    : { level: "ok", text: `${out.length} plates, printed on ${plan.plates} build plate${plan.plates > 1 ? "s" : ""}` });
  checks.push({ level: "ok", text: `Pins: cut ${pins.length} pieces of 1.75 mm filament, ${pins.map((l) => `${l}`).join(", ")} mm, and push each in from the belt's bottom edge (the top of each hole is closed)` });
  if (p.art !== "none") checks.push({ level: "ok", text: `Art keys on ${p.art === "all" ? "every plate" : "the center plate"}: give each art piece a Belt key pocket (Raised art → More options) and it lands centred and straight` });
  const summary = `A ${Math.round(p.lengthMm)} mm belt: a ${p.centerWidth} × ${p.centerHeight} mm center plate and ${p.sidePlates} plate${p.sidePlates > 1 ? "s" : ""} each side, joined by ${p.hinge} hinges on filament pins.`;
  return { parts: out, params: { ...p, type: "belt" }, checks, summary, pins };
}

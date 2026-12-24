// Belt maker: a championship belt of flat plates joined by hinges on 1.75 mm filament pins.
// The belt lies flat in X (its length) and Y (its height). Its centre line curves up toward the ends (the sweep),
// and every joint is square to that curve, so the plates are slightly wedge-shaped and the belt drapes in a gentle
// arc. Each hinge has an odd number of knuckles, alternating between the two plates, with a pin hole closed at the
// top so the pin goes in from the belt's bottom edge and cannot drop out when it is worn or hung.
// Art pieces are printed separately and glued on: each plate carries a raised key in its middle, and the art
// piece has a matching pocket in its back (keyPocket), so it lands centred and straight even when it is bigger
// than the plate.
import { wasm } from "./manifold.js";
import { checkPrintability, seat, volume, BED } from "./mesh.js";
import { assignFilaments, rgb, hex, nearest } from "./colors.js";
import { buildRelief } from "./relief.js";
import { KEY, keyOutline, plateMagnets } from "./beltkey.js";
export { KEY, keyOutline, keyPocket, KEY_BASE } from "./beltkey.js";
import { platePlan } from "./threemf.js";

const { Manifold } = wasm;

// Hinge, as proven on the test card: 0.4 mm around and between knuckles; pin holes 2.0 (snug) or 2.15 (looser).
const CLEAR = 0.4, GAP = 0.4, KNUCKLE = 9, CAP = 1.5;
export const HOLES = { snug: 2.0, loose: 2.15 };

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
    color: isHex(o.color) ? o.color : "#111111",
    // The art: one theme for every picture prompt, the colors every piece keeps to (with the plates' color, the
    // 4 the AMS holds), one picture per plate or the same on both sides, and each piece's own settings.
    theme: String(o.theme ?? "").slice(0, 200),
    // Empty (the default): the art keeps the pictures' own colors, the most used ones, up to the AMS's 4 with the plates.
    palette: (Array.isArray(o.palette) ? o.palette : []).filter(isHex).slice(0, 3),
    artSides: o.artSides === "each" ? "each" : "same",
    artNozzle: String(o.artNozzle) === "0.2" ? "0.2" : "0.4",
    // What this model holds: the whole belt, only the plates, or only the art pieces (each its own print).
    build: pick(o.build, ["all", "plates", "art"], "all"),
    // Glued on, or held by magnets so each piece pops off and back on (the user's magnets, from Settings).
    artHold: o.artHold === "magnets" ? "magnets" : "glue",
    artMagnets: +o.artMagnets >= 3 ? 4 : 2, // per piece, beside the key: a pair, or two pairs where they fit
    magnet: { dia: num(o.magnet?.dia, 6, 2, 20), thick: num(o.magnet?.thick, 2, 0.5, 5) },
    pieces: Object.fromEntries(Object.entries(o.pieces && typeof o.pieces === "object" ? o.pieces : {})
      .filter(([k]) => SLOT.test(k)).map(([k, v]) => [k, {
        widthMm: v?.widthMm ? num(v.widthMm, 0, 15, 250) : 0, // 0: fit the plate
        style: pick(v?.style, ["flat", "auto", "raised"], "auto"),
        idea: String(v?.idea ?? "").slice(0, 300),
      }])),
  };
}
const isHex = (c) => /^#[0-9a-f]{6}$/i.test(c || "");
const SLOT = /^(center plate|side \d|left \d|right \d)$/;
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
  theme: "what the belt is for, used in every art prompt (league name, year)",
  palette: "[] (default) to take the art colors from the pictures; or up to 3 #rrggbb colors every art piece keeps to, besides the plate color",
  artNozzle: '"0.4" or "0.2": the nozzle the art pieces print with; 0.2 keeps detail down to 0.2 mm (the plates always print at 0.4)',
  build: '"all" (plates and art), "plates" (only the belt plates, 0.4 nozzle) or "art" (only the art pieces, at the art nozzle)',
  artMagnets: "magnets per art piece, beside its key: 2, or 4 (stronger, where the piece is big enough)",
  artHold: '"glue" (art glued on its key) or "magnets" (magnets in the key and the art, so it pops off and back on)',
  artSides: '"same" (one picture for each pair of side plates) or "each" (a picture per plate)',
  pieces: '{"center plate" | "side 1" | "left 1" …: {widthMm (0 = fit the plate), style: "flat" | "auto" (key parts stand out) | "raised", idea}}',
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
export function buildBelt(input = {}, art0 = {}) {
  const p = beltParams(input), o = outline(p), T = p.thickness, hole = HOLES[p.hinge], notes = [];
  if (p.centerWidth > p.lengthMm - 2 * p.sidePlates * 30) throw new Error("the center plate leaves too little room for the side plates: make the belt longer or use fewer side plates");
  const joints = o.joints.map((x) => joint(o, x, T));
  const bounds = [-o.half, ...o.joints, o.half], count = bounds.length - 1, mid = (count - 1) / 2;
  const parts = [], plates = [];
  for (let i = 0; i < count; i++) {
    const xa = bounds[i], xb = bounds[i + 1], center = i === mid, end = i === 0 || i === count - 1;
    let pts;
    if (end && count > 1) pts = i === 0 ? endOutline(o, xb, -1) : endOutline(o, xa, 1);
    else pts = plateOutline(o, p, xa, xb, center ? 0 : p.scallop);
    let m = prism(pts, T);
    if (center) { const s = centerShape(p, o); if (s) m = m.add(prism(s, T)); }
    if (i > 0) m = hinge(m, joints[i - 1], 1, hole);
    if (i < count - 1) m = hinge(m, joints[i], 0, hole);
    // An end plate's strap slot, near the end; its art keeps between the hinge and the slot.
    const strap = end && count > 1 && p.strapMm > 0;
    const xs = strap ? Math.sign(i === 0 ? xb : xa) * (o.half - endRadius(o, i === 0 ? xb : xa) - 6) : 0;
    const artFrom = i === 0 ? xb : xa, artTo = !end ? (i === 0 ? xa : xb) : strap ? xs - Math.sign(xs) * 2 : (i === 0 ? -o.half : o.half) * 0.75 + artFrom * 0.25;
    // The art key, square to the belt's curve in the middle of the room for art.
    const xm = center ? 0 : (artFrom + artTo) / 2;
    const [cx, cy] = o.c(xm), n = o.normal(xm), deg = (Math.atan2(n[1], n[0]) * 180) / Math.PI - 90;
    const keyed = p.art === "all" || (p.art === "center" && center);
    if (keyed) m = m.add(prism(keyOutline(), KEY.depth, T).rotate([0, 0, deg]).translate([cx, cy, 0]));
    // Strap slots through the two end plates, square to the belt, near the end.
    if (strap) {
      const [cx, cy] = o.c(xs), n = o.normal(xs), deg = (Math.atan2(n[1], n[0]) * 180) / Math.PI;
      const len = Math.min(p.strapMm + 2, 2 * o.h(xs) - 10);
      if (len < p.strapMm + 2) notes.push({ level: "warn", text: `The end plates are only tall enough for a ${Math.floor(len - 2)} mm strap` });
      m = m.subtract(prism(roundedRect(0, 0, len, 4, 1.9), T + 2, -1).rotate([0, 0, deg]).translate([cx, cy, 0]));
    }
    const name = center ? "center plate" : `${i < mid ? "left" : "right"} ${Math.round(Math.abs(i - mid))}`;
    parts.push({ name, m, order: i });
    // Room for art on this plate: its length along the belt (the end plates' strap slots left clear) and height.
    const w = center ? p.centerWidth : Math.abs(artTo - artFrom), h = center ? Math.max(p.centerHeight, p.sideHeight) : 2 * o.h(xm);
    plates.push({ name, key: keyed ? [cx, cy] : null, deg, w, h });
  }
  // Spread the plates a little apart along the belt (each prints on its own), keeping the belt's order.
  // Far enough that no two plates' boxes overlap (the joints lean with the sweep), so each is its own piece.
  const lean = Math.sin(Math.atan((2 * p.sweep) / o.half)) * Math.max(p.sideHeight, p.endHeight);
  const gap = T + lean + 10;
  const art = artPieces(p, plates, art0, -Math.max(p.centerHeight, p.sideHeight) / 2 - 4, notes);
  const out = parts.map(({ name, m: plate, order }) => {
    let m = plate;
    // Magnets: pockets opening upward in the top of the key (and beside it, as the art has them), under the art.
    const pl = plates[order];
    if (p.artHold === "magnets" && art.sides[name]?.length)
      m = m.subtract(plateMagnets(p.magnet, art.sides[name], T).rotate([0, 0, pl.deg]).translate([pl.key[0], pl.key[1], 0]));
    const dx = (order - mid) * gap, shifted = m.translate([dx, 0, 0]);
    const mesh = meshOf(shifted);
    m.delete(); shifted.delete();
    // assembled: [turn°, from x, from y, to x, to y, to z]: where this part sits on the finished belt.
    return { name, printGroup: "plates", color: p.color, ...mesh, assembled: [0, dx, 0, 0, 0, 0] };
  });
  // Plates only or art only: everything is still worked out (the plates' magnet pockets follow the art), then the
  // other print left out.
  const all = [...out, ...art.parts].filter((q) => p.build === "all" || q.printGroup === p.build);
  const plateCount = p.build === "art" ? 0 : out.length, artCount = p.build === "plates" ? 0 : art.count;
  assignFilaments(all);
  const plan = platePlan(all);
  const pins = joints.map((j) => Math.floor(j.len - CAP - 1));
  const checks = [...checkPrintability(all).filter((c) => !/build volume/.test(c.text)), ...notes];
  checks.unshift(plan.tooBig
    ? { level: "error", text: `A piece is bigger than the ${BED.name}'s ${BED.x} × ${BED.y} mm plate: make it smaller` }
    : { level: "ok", text: `${[plateCount && `${plateCount} plates`, artCount && `${artCount} art piece${artCount > 1 ? "s" : ""}`].filter(Boolean).join(" and ")}, printed on ${plan.plates} build plate${plan.plates > 1 ? "s" : ""}${p.build === "art" ? ` with the ${p.artNozzle} nozzle` : p.build === "plates" ? " with the 0.4 nozzle" : ""}` });
  if (p.build !== "art") checks.push({ level: "ok", text: `Pins: cut ${pins.length} pieces of 1.75 mm filament, ${pins.map((l) => `${l}`).join(", ")} mm, and push each in from the belt's bottom edge (the top of each hole is closed)` });
  if (art.count) {
    const tall = Math.max(...art.parts.map((q) => bounds2([q]).max[2]));
    checks.push({ level: tall + T > 14 ? "warn" : "ok", text: `Thickness: ${T} mm plates, art ${tall.toFixed(1)} mm on top, ${(T + tall).toFixed(1)} mm in all where there's art` });
  }
  if (art.count && p.artHold === "magnets") {
    const n = Object.values(art.sides).reduce((s, x) => s + x.length, 0);
    checks.push({ level: "ok", text: `Magnets: ${2 * n} of your ${p.magnet.dia} × ${p.magnet.thick} mm magnets, ${n} in the plates and ${n} in the art. Stick each pair together, glue one into the plate, put glue in the art's pocket and press the art on: the pair lines up the right way round` });
  }
  if (art.count && p.build === "all") checks.push({ level: "ok", text: p.artNozzle === "0.2"
    ? "The art has its own build plates, after the belt plates: print the belt plates with the 0.4 nozzle, then switch this model to 0.2 (Print card) and print the art plates"
    : "The art has its own build plates, after the belt plates, so you can print them separately" });
  if (p.art !== "none" && !art.count) checks.push({ level: "ok", text: `Art keys on ${p.art === "all" ? "every plate" : "the center plate"}: add a picture for each plate and its art piece is made to fit, with the pocket for the key` });
  const summary = `A ${Math.round(p.lengthMm)} mm belt: a ${p.centerWidth} × ${p.centerHeight} mm center plate and ${p.sidePlates} plate${p.sidePlates > 1 ? "s" : ""} each side, joined by ${p.hinge} hinges on filament pins${art.count ? `, with ${art.count} art piece${art.count > 1 ? "s" : ""}` : ""}.`;
  return { parts: all, params: { ...p, type: "belt", slots: slotsOf(p), pictures: art.pictures }, checks, summary, pins, plates };
}

function meshOf(m) {
  const g = m.getMesh(), positions = [];
  for (let v = 0; v < g.vertProperties.length; v += g.numProp) positions.push(g.vertProperties[v], g.vertProperties[v + 1], g.vertProperties[v + 2]);
  return { positions, triangles: Array.from(g.triVerts) };
}

/** The art slots: the center plate, then each side plate (or each pair of them), nearest the center first. */
export function slotsOf(p) {
  const out = [];
  if (p.art === "none") return out;
  out.push("center plate");
  if (p.art === "center") return out;
  for (let k = 1; k <= p.sidePlates; k++) out.push(...(p.artSides === "same" ? [`side ${k}`] : [`left ${k}`, `right ${k}`]));
  return out;
}
const slotFor = (p, plate) => (plate.name === "center plate" || p.artSides === "each" ? plate.name : plate.name.replace(/^(left|right)/, "side"));

/** How big a slot's art is made by default: as big as fits its plate (the biggest plate of a pair), less a margin. */
export function fitSize(p, plates, slot) {
  const mine = plates.filter((pl) => slotFor(p, pl) === slot);
  if (!mine.length) return null;
  // Along the belt the art keeps 4 mm inside its plate, clear of the hinges. Across it, a side plate's art may stand
  // 6 mm past each edge (that doesn't stop the belt bending), so the side art is big enough to keep its detail.
  const over = slot === "center plate" ? -4 : 6;
  return { w: Math.min(...mine.map((pl) => pl.w)) - 8, h: Math.min(...mine.map((pl) => pl.h)) + 2 * over };
}

/**
 * Each plate's art piece, from its slot's picture: raised art with the key pocket in its back, held to the belt's
 * colors, laid out in a row below the plates. assembled puts it on its plate's key.
 */
function artPieces(p, plates, pictures = {}, lowest, notes) {
  const fixed = p.palette.length > 0, parts = [], built = {}, have = [], sides = {}, magnets = p.artHold === "magnets" ? p.magnet : null;
  let palette = [p.color, ...p.palette].map(rgb);
  let count = 0;
  let cursor = null, rowTop = lowest - 20, row = [];
  for (const pl of plates) {
    if (!pl.key) continue;
    const slot = slotFor(p, pl), image0 = pictures[slot];
    if (!image0 || built[slot]) continue;
    {
      const opts = p.pieces[slot] || {}, fit = fitSize(p, plates, slot);
      // About 0.06 mm a pixel once printed (a third of the 0.2 nozzle's line) is all the detail that prints: a big
      // picture for a small piece is scaled down first, so the piece builds faster and its model stays light.
      // With the 0.2 nozzle the picture is used whole (up to 2048 px), for the finest edges.
      const image = p.artNozzle === "0.2" ? image0 : shrink(image0, Math.ceil(((opts.widthMm || Math.max(fit.w, fit.h)) / 0.06) * 1.3)), aspect = image.width / image.height;
      // Side magnets only where every plate this art goes on is wide enough for them too.
      // A thin color layer (0.8 mm) and the thinnest back the key allows keep the belt slim.
      // Art about half the plate's thickness: the thinnest back, a 0.6 mm color layer, raised parts 0.4 mm at most.
      const make = (widthMm) => buildRelief(image, { widthMm, baseMm: 0.6, colorMm: 0.6, liftMax: 0.4, thickenAll: true, smoothMm: 0.1, style: opts.style || "auto", colors: fixed ? palette.length : 4, backing: "outline", beltKey: true, removeBackground: true, nozzle: p.artNozzle, beltMagnet: magnets, beltMagnetCount: p.artMagnets });
      let r = make(opts.widthMm || Math.max(15, Math.min(250, Math.round(Math.min(fit.w, fit.h * aspect)))));
      if (!opts.widthMm) {
        // Fit the art itself (the picture's background is cut away), not the picture: as big as the plate allows.
        const b = bounds2(r.parts), w = b.max[0] - b.min[0], h = b.max[1] - b.min[1], k = Math.min(fit.w / w, fit.h / h);
        if (Math.abs(k - 1) > 0.02) r = make(Math.max(15, Math.min(250, Math.round(r.params.widthMm * k))));
      }
      for (const c of r.checks) if (c.level !== "ok" && !/build volume/.test(c.text)) notes.push({ ...c, text: `${slot} art: ${c.text}` });
      built[slot] = r.parts;
      built[slot].sides = r.params.beltSpots || [];
      // At most 10 mm proud of the plate.
      const tall = bounds2(r.parts).max[2];
      if (tall > 10.05) notes.push({ level: "warn", text: `${slot} art stands ${tall.toFixed(1)} mm tall: make it Flat or Key parts stand out to keep it under 10 mm` });
      have.push(slot);
    }
  }
  if (!fixed) {
    // The pictures' own colors, most used first, skipping any close to one already in (the plate color is first, so
    // art gold close to the plates' gold prints in the same filament): 4 at most, the AMS.
    const used = new Map();
    for (const slot of have) for (const q of built[slot]) used.set(q.color.toLowerCase(), (used.get(q.color.toLowerCase()) || 0) + volume(q));
    const close = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 70;
    for (const [c] of [...used].sort((a, b) => b[1] - a[1])) if (palette.length < 4 && !palette.some((q) => close(q, rgb(c)))) palette.push(rgb(c));
  }
  // Every color keeps to the belt's palette, so the whole belt fits the AMS.
  for (const slot of have) for (const q of built[slot]) q.color = hex(palette[nearest(rgb(q.color), palette)]);
  for (const pl of plates) {
    if (!pl.key) continue;
    const slot = slotFor(p, pl);
    if (!built[slot]) continue;
    count++;
    sides[pl.name] = built[slot].sides;
    const src = built[slot], b = bounds2(src), w = b.max[0] - b.min[0], h = b.max[1] - b.min[1];
    // Wider than its plate, the art reaches over the hinges and stops the belt bending there. Fine for the center
    // piece of a display belt, so a note, not a refusal.
    const over = Math.round(w - pl.w);
    if (over > 0 && !notes.some((n) => n.text.startsWith(`${slot} art is`)))
      notes.push({ level: "warn", text: `${slot} art is ${Math.round(w)} mm wide, ${over} mm more than its plate: it reaches over the hinges, so the belt won't bend there. Fine for display; make it ${Math.floor(pl.w - 8)} mm or less to keep it flexible` });
    // A row of art below the plates, left to right in belt order; a new row when it runs past the belt's length.
    if (cursor === null) cursor = -p.lengthMm / 2;
    if (cursor + w > p.lengthMm / 2 && row.length) { rowTop -= Math.max(...row) + 12; cursor = -p.lengthMm / 2; row = []; }
    const from = [cursor + w / 2 - (b.min[0] + b.max[0]) / 2, rowTop - h / 2 - (b.min[1] + b.max[1]) / 2];
    cursor += w + 12; row.push(h);
    src.forEach((q, j) => {
      const positions = q.positions.map((v, i) => (i % 3 === 0 ? v + from[0] : i % 3 === 1 ? v + from[1] : v));
      parts.push({ name: `${pl.name} art${j ? ` ${j + 1}` : ""}`, printGroup: "art", color: q.color, positions, triangles: q.triangles.slice(), assembled: [pl.deg, from[0], from[1], pl.key[0], pl.key[1], p.thickness] });
    });
  }
  return { parts, count, pictures: have, sides };
}
/** A { width, height, rgba } picture box-filtered down so its longer side is at most max pixels. */
function shrink(image, max) {
  const k = max / Math.max(image.width, image.height);
  if (k >= 1) return image;
  const src = Buffer.from(image.rgba, "base64"), w = Math.max(1, Math.round(image.width * k)), h = Math.max(1, Math.round(image.height * k)), out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y / k), y1 = Math.min(image.height, Math.max(y0 + 1, Math.floor((y + 1) / k)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x / k), x1 = Math.min(image.width, Math.max(x0 + 1, Math.floor((x + 1) / k))), acc = [0, 0, 0, 0];
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = (yy * image.width + xx) * 4; for (let c = 0; c < 4; c++) acc[c] += src[i + c]; }
      const n = (y1 - y0) * (x1 - x0);
      for (let c = 0; c < 4; c++) out[(y * w + x) * 4 + c] = Math.round(acc[c] / n);
    }
  }
  return { width: w, height: h, rgba: out.toString("base64") };
}
const bounds2 = (parts) => {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const q of parts) for (let i = 0; i < q.positions.length; i++) { const k = i % 3; min[k] = Math.min(min[k], q.positions[i]); max[k] = Math.max(max[k], q.positions[i]); }
  return { min, max };
};

// Flexi: a lying figure (a snake, a dragon's body) cut into segments that print already linked and wiggle side to
// side. The outside stays the figure's own surface; every joint is hidden inside it: the head-side segment's neck runs
// into a covered pocket in the next segment's rounded nose and turns on a post whose cone head is locked in that
// segment's ceiling (the "Flexi joint test card (hidden joints)" pair). The neck prints on the plate, so the figure
// must lie flat; joints go only where the body is thick enough, the head and a thin tail tip stay rigid.
import Module from "manifold-3d";
import { BED } from "./mesh.js";

const wasm = await Module();
wasm.setup();
const { Manifold, Mesh, CrossSection } = wasm;

const LAYER = 0.2;
const layer = (v) => Math.max(LAYER, Math.round(v / LAYER) * LAYER);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function toManifold({ positions, triangles }) {
  const mesh = new Mesh({ numProp: 3, vertProperties: Float32Array.from(positions), triVerts: Uint32Array.from(triangles) });
  mesh.merge();
  return new Manifold(mesh);
}
function fromManifold(m) {
  const g = m.getMesh();
  const positions = [], triangles = Array.from(g.triVerts);
  for (let v = 0; v < g.vertProperties.length; v += g.numProp) positions.push(g.vertProperties[v], g.vertProperties[v + 1], g.vertProperties[v + 2]);
  return { positions, triangles };
}
/** A shape from (r, z) points, turned around the z axis. */
const lathe = (pts) => Manifold.revolve([pts.map(([r, z]) => [r, z])], 96);
const box = (x0, x1, y0, y1, z0, z1) => Manifold.cube([x1 - x0, y1 - y0, z1 - z0]).translate([x0, y0, z0]);
const disc = (r, z0, z1) => Manifold.cylinder(z1 - z0, r, r, 96).translate([0, 0, z0]);

/** The joint's pieces at size s (1 = the test card's 10 mm body), in the joint's own frame: post at the origin, x toward the tail. */
function jointPieces({ rho, wLow, s, gap: c, bend }) {
  const v = layer(c), tt = layer(clamp(4 * s, 1.6, 4)), rs = clamp(2 * s, 1.2, 2), neck = layer(clamp(1.2 * s, 0.6, 1.2));
  // The tongue lies on the plate, where a round belly is narrowest: it keeps a wall of the next segment around it.
  const hc = layer(clamp(1.2 * s, 0.6, 1.2)), rt = Math.min(rho - c - clamp(1.6 * s, 1.2, 1.6), wLow / 2 - c - 0.8);
  if (rt < rs + 0.8) return null;
  const wn = Math.min(clamp(6 * s, 3.2, 6), 2 * rt - 0.8);
  const z1 = tt + v + neck, zHead = z1 + c + hc, zTop = zHead + v;
  const tongue = disc(rt, 0, tt).add(box(-(rho + c + 3), 0, -wn / 2, wn / 2, 0, tt));
  const post = lathe([[0, tt - 0.4], [rs, tt - 0.4], [rs, z1 + c], [rs + hc, zHead], [0, zHead]]);
  const swing = (a) => box(-(rho + 4), 0, -(wn / 2 + c), wn / 2 + c, -1, tt + v).rotate([0, 0, a]);
  let pocket = disc(rt + c, -1, tt + v);
  for (const a of [-bend, -bend / 2, 0, bend / 2, bend]) pocket = pocket.add(swing(a));
  const rTop = rs + c + (zTop - z1);
  const recess = lathe([[0, tt + v - 1], [rs + c, tt + v - 1], [rs + c, z1], [rTop, zTop], [0, zTop]]);
  return { tongue: tongue.add(post), cavity: pocket.add(recess), recess, top: zTop, rt };
}

/** The x-sections of a manifold whose long axis is x: width, height and middle at each station. */
function sections(m, x0, x1, step) {
  const turned = m.rotate([0, 90, 0]); // x becomes -z
  const out = [];
  for (let x = x0 + step / 2; x < x1; x += step) {
    const cs = turned.slice(-x);
    const area = cs.area();
    if (area <= 0) { out.push({ x, area: 0 }); cs.delete(); continue; }
    const b = cs.bounds(); // in the turned frame: its x is the world's z, its y the world's y
    // Width just above the plate (the first 3 mm of the body), where the joint's tongue lies.
    const band = cs.intersect(CrossSection.square([3, 4000]).translate([b.min[0], -2000])), lb = band.bounds();
    const wLow = band.area() > 0 ? lb.max[1] - lb.min[1] : 0;
    band.delete();
    out.push({ x, area, w: b.max[1] - b.min[1], wLow, yc: (b.max[1] + b.min[1]) / 2, z0: b.min[0], h: b.max[0] });
    cs.delete();
  }
  turned.delete();
  return out;
}

export const FLEXI_PARAMS = {
  flexi: "true to cut a lying figure (snake, dragon body) into segments with hidden print-in-place joints that wiggle side to side",
  flexiGap: "flexi joint gap in mm, 0.3-0.6 (0.4 default; use the winning pair of the joint test card)",
  flexiSpacingMm: "flexi: length of each segment in mm, 0 = automatic (about the body's width)",
  flexiBend: "flexi: how far each joint bends either way in degrees, 15-45",
  flexiJoints: "flexi: where the joints go, as a list of fractions of the body's length from the head (0-1), or null to place them automatically",
};
export function flexiParams(p = {}) {
  const num = (v, lo, hi, d) => (Number.isFinite(+v) && v !== "" && v !== null ? Math.min(hi, Math.max(lo, +v)) : d);
  // Chosen joint places: fractions of the body's length from the head end (so they hold when the size changes).
  const list = Array.isArray(p.flexiJoints) ? [...new Set(p.flexiJoints.map(Number).filter((t) => Number.isFinite(t) && t > 0 && t < 1).map((t) => Math.round(t * 1e4) / 1e4))].sort((a, b) => a - b).slice(0, 60) : null;
  return { flexi: p.flexi === true || p.flexi === "true", flexiGap: num(p.flexiGap, 0.3, 0.6, 0.4), flexiSpacingMm: num(p.flexiSpacingMm, 0, 80, 0), flexiBend: num(p.flexiBend, 15, 45, 30), flexiJoints: list };
}

/**
 * Cuts a closed, lying mesh (z = 0 is its flat bottom) into linked segments. Returns { mesh, notes, joints }.
 * The mesh comes back laid along the plate's diagonal when it is too long to lie straight.
 */
export function flexify(mesh, opts = {}) {
  const { flexiGap: gap, flexiSpacingMm: spacing, flexiBend: bend, flexiJoints: chosen } = flexiParams({ ...opts, flexi: true });
  const notes = [];
  // Long axis in the plate's plane (principal direction of the vertices), turned onto x.
  const P = mesh.positions, n = P.length / 3;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += P[i * 3]; my += P[i * 3 + 1]; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < n; i++) { const dx = P[i * 3] - mx, dy = P[i * 3 + 1] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  let angle = (0.5 * Math.atan2(2 * sxy, sxx - syy) * 180) / Math.PI;
  let m = toManifold(mesh).translate([-mx, -my, 0]).rotate([0, 0, -angle]);
  // Head at low x: the end that stands taller.
  let b = m.boundingBox();
  const L = b.max[0] - b.min[0];
  const probe = sections(m, b.min[0], b.max[0], L / 40);
  const tall = (list) => Math.max(...list.filter((s) => s.area).map((s) => s.h));
  if (tall(probe.slice(-8)) > tall(probe.slice(0, 8))) { m = m.rotate([0, 0, 180]); angle += 180; }
  b = m.boundingBox();
  // Belly on the plate: the joints' necks print on the plate, so the lying body must touch it all along, not just at
  // its lowest point. Where the belly floats a little (a model lying slightly bent or tilted), that part of the body is
  // lowered by just its own gap, eased along the length: the shape is kept, nothing is added or cut.
  {
    const st0 = sections(m, b.min[0], b.max[0], 1);
    const raw = st0.map((s) => (s.area && s.z0 < 5 && s.h - s.z0 < 1.6 * s.w ? s.z0 : null)); // lying body only, not the raised head
    const known = raw.map((v, i) => [i, v]).filter(([, v]) => v !== null);
    if (known.length) {
      const fill = raw.map((v, i) => { if (v !== null) return v; const p = known.filter(([k]) => k < i).at(-1), q = known.find(([k]) => k > i); return p && q ? p[1] + ((q[1] - p[1]) * (i - p[0])) / (q[0] - p[0]) : (p || q)[1]; });
      const R = 6, drop = fill.map((_, i) => { let sum = 0, c = 0; for (let k = Math.max(0, i - R); k <= Math.min(fill.length - 1, i + R); k++) { sum += fill[k]; c++; } return Math.max(0, sum / c); });
      const most = Math.max(...drop);
      if (most > 0.2) {
        const x0 = st0[0].x;
        const dropAt = (x) => { const t = clamp(x - x0, 0, drop.length - 1), i = Math.floor(t), j = Math.min(drop.length - 1, i + 1); return drop[i] + (drop[j] - drop[i]) * (t - i); };
        m = m.warp((v) => { v[2] -= dropAt(v[0]); });
        m = m.trimByPlane([0, 0, 1], 0.6).translate([0, 0, -0.6]); // a flat strip to stand on, as wide as the joints need
        notes.push({ level: "ok", text: `The belly floated up to ${most.toFixed(1)} mm above the plate in places: those parts were lowered onto it, so the whole body lies on the plate` });
        b = m.boundingBox();
      }
    }
  }
  const st = sections(m, b.min[0], b.max[0], 1);
  // Where joints may go: lying body (not much taller than wide), on the plate, thick enough for the smallest joint.
  const ok = (s) => s.area && s.z0 < 0.5 && s.h < 1.6 * s.w && s.h >= 4.6 && s.w >= 6;
  const joints = [];
  const at = (x) => st[clamp(Math.round(x - st[0].x), 0, st.length - 1)];
  // The biggest joint that fits the body at x (smaller where it tapers), or null where even the smallest breaks through.
  const fit = (x) => {
    const s = at(x);
    if (!ok(s)) return null;
    const rho = s.w / 2 + 0.6;
    for (let k = Math.min(1, s.h / 10.5, s.w / 12); k >= 0.45; k -= 0.05) {
      const jp = jointPieces({ rho, wLow: s.wLow, s: k, gap, bend });
      if (!jp) continue;
      const frame = (q) => q.translate([x, s.yc, 0]);
      const recess = frame(jp.recess), tongue = frame(jp.tongue).translate([0, 0, 0.05]); // lifted off the shared plate face, which is not "outside"
      const out = recess.subtract(m).volume() + tongue.subtract(m).volume() * 0.25;
      recess.delete(); tongue.delete();
      if (out < 0.8 && jp.top + 0.8 <= s.h) return { x, yc: s.yc, rho, s: k, jp, w: s.w, h: s.h };
    }
    return null;
  };
  if (chosen) {
    // The user's own places, each checked: too thin, too close to the joint before, or not lying flat is skipped.
    const skipped = [];
    for (const t of chosen) {
      const x = b.min[0] + t * L, prev = joints.at(-1), mm = Math.round(t * L);
      if (prev && x - prev.x < prev.rho + at(x).w / 2 + 2.6) { skipped.push(`${mm} mm (too close to the joint before)`); continue; }
      const j = fit(x);
      const s = at(x), lying = s.area && s.z0 < 0.5 && s.h < 1.6 * s.w;
      if (j) joints.push(j); else skipped.push(`${mm} mm (${lying || (s.area && s.w < 6) ? "too thin there" : "not part of the lying body"})`);
    }
    if (skipped.length) notes.push({ level: "warn", text: `Joint${skipped.length > 1 ? "s" : ""} left out at ${skipped.join(", ")} from the head` });
    if (!joints.length) throw new Error("none of the chosen joint places fits: pick places on the thicker, lying part of the body");
  } else {
    const first = st.findIndex((s, i) => ok(s) && st.slice(i, i + 6).every(ok));
    if (first < 0) throw new Error("no part of this model lies flat and thick enough for flexi joints (it needs a body at least 5 mm tall and 6 mm wide lying on the plate)");
    let x = st[first].x + at(st[first].x).w / 2 + 2;
    while (x < b.max[0]) {
      const placed = fit(x);
      if (!placed) { if (joints.length) break; x += 1; continue; }
      joints.push(placed);
      x += Math.max(spacing || 0, 2 * placed.rho + 3, placed.w * 1.15);
    }
  }
  if (!joints.length) throw new Error("the body is too thin for even the smallest flexi joint; make the model bigger or generate a thicker body");
  // Segments: each joint splits what lies past it (its nose side) from what lies before it (with the gap taken off).
  const big = 1000, tf = (q, j) => q.translate([j.x, j.yc, 0]);
  const noseSide = (j) => tf(box(0, big, -big, big, -10, big).add(disc(j.rho, -10, big)), j);
  const keepOut = (j) => tf(box(-gap, big, -big, big, -10, big).add(disc(j.rho + gap, -10, big)), j);
  const segs = [];
  let rest = m;
  for (const j of joints) {
    segs.push(rest.subtract(keepOut(j)));
    rest = rest.intersect(noseSide(j));
  }
  segs.push(rest);
  joints.forEach((j, i) => {
    segs[i] = segs[i].add(tf(j.jp.tongue, j));
    segs[i + 1] = segs[i + 1].subtract(tf(j.jp.cavity, j));
  });
  // Every neighbouring pair must stay apart, or the joint would print fused.
  for (let i = 0; i < joints.length; i++) {
    const touch = segs[i].intersect(segs[i + 1]).volume();
    if (touch > 1e-3) throw new Error(`flexi joint ${i + 1} would print fused (its parts overlap by ${touch.toFixed(2)} mm³)`);
  }
  let all = Manifold.union(segs) // apart from each other, so this only gathers them;
  // Back to the figure's own direction, or along the diagonal if it is too long for the plate that way.
  all = all.rotate([0, 0, angle]);
  let bb = all.boundingBox(), turnZ = 0;
  if (Math.max(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1]) > Math.min(BED.x, BED.y) - 20) {
    turnZ = -angle - 45;
    all = all.rotate([0, 0, turnZ]);
    bb = all.boundingBox();
    notes.push({ level: "ok", text: "Laid along the plate's diagonal, so the straight body fits" });
  }
  const out = fromManifold(all);
  const sizes = joints.map((j) => j.s);
  const rigidHead = joints[0].x - joints[0].rho - b.min[0], rigidTail = b.max[0] - joints.at(-1).x - joints.at(-1).rho;
  notes.push({ level: "ok", text: `Flexi: ${joints.length} hidden joint${joints.length > 1 ? "s" : ""} (${segs.length} segments) with a ${gap} mm gap, each bending ${bend}° either way. They print already linked: let it cool, then bend each joint gently to free it` });
  notes.push({ level: rigidTail > 60 ? "warn" : "ok", text: `Rigid: the head end ${rigidHead.toFixed(0)} mm and the tail end ${rigidTail.toFixed(0)} mm${rigidTail > 60 ? " (the tail is too thin there for joints; a thicker or less tapered body gets more)" : ""}` });
  if (Math.min(...sizes) < 0.95) notes.push({ level: "ok", text: `Joints shrink with the body: the smallest is ${Math.round(Math.min(...sizes) * 100)}% of full size` });
  // How the figure moved, for anything that must follow it (its colors): a shift, then a turn about z.
  const move = { shift: [-mx, -my], turnZ };
  // Where the joints and the body's line ended up, for drawing them on the model and picking new places on it.
  const r = ((angle + turnZ) * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r), turn = (x, y) => [x * cs - y * sn, x * sn + y * cs];
  const layout = {
    length: L, origin: turn(b.min[0], 0), dir: turn(1, 0),
    joints: joints.map((j) => ({ at: (j.x - b.min[0]) / L, size: j.s, p: turn(j.x, j.yc), w: j.w, h: j.h })),
  };
  return { mesh: out, notes, move, layout, joints: joints.map((j) => ({ x: j.x, size: j.s })) };
}

// A Bambu Studio project for the chosen Bambu Lab printer (server/printers.js): one object, one part per color, and a filament list holding the
// model's own colors, so it opens looking as designed. Pick the real spools in Bambu Studio.
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { BED, slotsOf, withBed } from "./mesh.js";
import { lab } from "./paint.js";

/** Purge (mm³) to change from one filament color to another. Like Bambu Studio's own calculation it depends on the
 *  pair: a lighter color after a darker one needs much more than the reverse, and a change of hue needs some. */
export function flushVolume(from, to) {
  const rgb = (h) => [1, 3, 5].map((k) => parseInt(String(h).slice(k, k + 2), 16) || 0);
  const [L1, a1, b1] = lab(rgb(from)), [L2, a2, b2] = lab(rgb(to));
  const lighter = Math.max(0, L2 - L1), hue = Math.hypot(a2 - a1, b2 - b1);
  return Math.round(Math.min(600, 110 + 5 * lighter + 1.8 * hue));
}

const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);

// Bambu Studio's color painting: a triangle painted wholly with filament n (1-based) carries this code.
export const PAINT_CODE = { 1: "4", 2: "8", 3: "0C", 4: "1C" };

function meshXml({ positions: P, triangles: T, paint, slot }) {
  const v = [], t = [];
  for (let i = 0; i < P.length; i += 3) v.push(`<vertex x="${P[i]}" y="${P[i + 1]}" z="${P[i + 2]}"/>`);
  for (let i = 0; i < T.length; i += 3) {
    const s = paint?.[i / 3], code = s && s !== slot ? ` paint_color="${PAINT_CODE[s]}"` : "";
    t.push(`<triangle v1="${T[i]}" v2="${T[i + 1]}" v3="${T[i + 2]}"${code}/>`);
  }
  return `<mesh><vertices>${v.join("")}</vertices><triangles>${t.join("")}</triangles></mesh>`;
}

/** The nozzles the app makes projects for: Bambu Studio's own profiles for each printer (scripts/make-templates.mjs). */
export const NOZZLES = ["0.4", "0.2"];

function projectSettings(colors, supports, towers = [[15, 140]], nozzle = "0.4") {
  const n = colors.length;
  if (!NOZZLES.includes(nozzle)) throw new Error(`no settings for a ${nozzle} mm nozzle`);
  const file = `${BED.id}-${nozzle}-${n}`;
  const settings = JSON.parse(readFileSync(new URL(`../templates/${file}.json`, import.meta.url), "utf8"));
  return JSON.stringify({
    ...settings,
    filament_colour: colors,
    filament_multi_colour: colors,
    default_filament_colour: colors.map(() => ""),
    filament_map: colors.map(() => "1"),
    flush_volumes_matrix: colors.flatMap((from, i) => colors.map((to, j) => (i === j ? "0" : String(flushVolume(from, to))))),
    flush_volumes_vector: colors.flatMap(() => ["140", "140"]),
    // One purge tower position per plate, in a corner the model leaves free (see towerSpot).
    wipe_tower_x: towers.map(([x]) => String(x)),
    wipe_tower_y: towers.map(([, y]) => String(y)),
    // Sculpted figures have chins, bellies and tails that start in mid-air: tree supports.
    ...(supports && { enable_support: "1", support_type: "tree(auto)", flush_into_infill: "1", flush_into_support: "1" }),
    // Flexi figures: supports grow only from the plate, so none land inside a joint's gaps and fuse it.
    ...(supports === "plate" && { support_on_build_plate_only: "1" }),
  }, null, 1);
}

const CELL = 0.4; // surfaces closer than about this touch

/** Points every quarter millimetre over a part's triangles that come near the region, as grid cells. */
function surfaceCells(p, lo, hi, visit) {
  const P = p.positions, T = p.triangles, step = 0.25;
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t] * 3, b = T[t + 1] * 3, c = T[t + 2] * 3;
    let out = false;
    for (let k = 0; k < 3 && !out; k++) out = Math.max(P[a + k], P[b + k], P[c + k]) < lo[k] || Math.min(P[a + k], P[b + k], P[c + k]) > hi[k];
    if (out) continue;
    const edge = Math.max(Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]), Math.hypot(P[b] - P[c], P[b + 1] - P[c + 1], P[b + 2] - P[c + 2]), Math.hypot(P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]));
    const n = Math.max(1, Math.ceil(edge / step));
    for (let i = 0; i <= n; i++)
      for (let j = 0; j <= n - i; j++) {
        const u = i / n, v = j / n, w = 1 - u - v;
        const x = P[a] * w + P[b] * u + P[c] * v, y = P[a + 1] * w + P[b + 1] * u + P[c + 1] * v, z = P[a + 2] * w + P[b + 2] * u + P[c + 2] * v;
        if (visit(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL))) return true;
      }
  }
  return false;
}
/** True when two parts' surfaces meet or cross (within a cell). A part nested in another's hole does not touch it. */
const cornerKey = (P, i) => `${Math.round(P[i] * 20)},${Math.round(P[i + 1] * 20)},${Math.round(P[i + 2] * 20)}`;
/** Quick answer: parts traced from one picture, or built against each other, share corner points. */
function shareCorners(pa, pb) {
  const corners = new Set();
  for (let i = 0; i < pb.positions.length; i += 3) corners.add(cornerKey(pb.positions, i));
  for (let i = 0; i < pa.positions.length; i += 3) if (corners.has(cornerKey(pa.positions, i))) return true;
  return false;
}
function touching(pa, pb, ba, bb) {
  const lo = [0, 1, 2].map((k) => Math.max(ba.min[k], bb.min[k]) - CELL), hi = [0, 1, 2].map((k) => Math.min(ba.max[k], bb.max[k]) + CELL);
  const cells = new Set();
  surfaceCells(pb, lo, hi, (x, y, z) => { cells.add(`${x},${y},${z}`); return false; });
  if (!cells.size) return false;
  return surfaceCells(pa, lo, hi, (x, y, z) => {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) if (cells.has(`${x + dx},${y + dy},${z + dz}`)) return true;
    return false;
  });
}

/**
 * Parts that touch belong to one printed piece. Pieces laid apart (a box and its lid), or nested without touching
 * (a star laid inside a ring's hole), become separate objects that Bambu Studio can arrange, rotate or reprint.
 */
export function pieces(parts) {
  const box = parts.map((p) => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.positions.length; i++) { const k = i % 3; min[k] = Math.min(min[k], p.positions[i]); max[k] = Math.max(max[k], p.positions[i]); }
    return { min, max };
  });
  const group = parts.map((_, i) => i);
  const root = (i) => (group[i] === i ? i : (group[i] = root(group[i])));
  const eps = 0.3;
  const near = (a, b) => [0, 1, 2].every((k) => box[a].min[k] <= box[b].max[k] + eps && box[b].min[k] <= box[a].max[k] + eps);
  // Shared corners join most pieces at once; only pairs still apart get the slower surface check.
  for (const check of [shareCorners, (pa, pb, a, b) => touching(pa, pb, box[a], box[b])])
    for (let a = 0; a < parts.length; a++)
      for (let b = a + 1; b < parts.length; b++)
        if (root(a) !== root(b) && near(a, b) && check(parts[a], parts[b], a, b)) group[root(a)] = root(b);
  const out = new Map();
  parts.forEach((_, i) => { const g = root(i); if (!out.has(g)) out.set(g, []); out.get(g).push(i); });
  return { groups: [...out.values()], box, size: box.map((b) => (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2])) };
}

/**
 * Where each piece goes. Together: as designed, on one plate, if that fits; otherwise packed onto as few plates as
 * it takes (a photo frame on one, its back and stand on another). One plate per color: pieces of the same color(s)
 * share plates the same way, so each plate prints without color changes between pieces. Plates follow Bambu
 * Studio's own layout: columns of plates one bed and a fifth apart.
 * Returns the plates (lists of piece numbers) and each piece's place: a quarter turn or not, and a shift.
 */
const MARGIN = 10, GAP = 8;
function placements(parts, groups, box, perColor) {
  const extent = (ks) => {
    const ids = ks.flatMap((k) => groups[k]);
    return [[0, 1].map((a) => Math.min(...ids.map((i) => box[i].min[a]))), [0, 1].map((a) => Math.max(...ids.map((i) => box[i].max[a])))];
  };
  const fitsAsIs = (ks) => { const [lo, hi] = extent(ks); return hi[0] - lo[0] <= BED.x - 2 * MARGIN && hi[1] - lo[1] <= BED.y - 2 * MARGIN; };
  const sets = [];
  // Pieces marked for separate printing (a belt's plates and its art, which may use another nozzle) never share a plate.
  const marked = groups.some((g) => parts[g[0]].printGroup);
  if (marked && !perColor) {
    const byGroup = new Map();
    groups.forEach((g, k) => { const key = parts[g[0]].printGroup || ""; byGroup.set(key, [...(byGroup.get(key) || []), k]); });
    sets.push(...byGroup.values());
  } else if (!perColor || groups.length < 2) sets.push(groups.map((_, k) => k));
  else {
    const byColor = new Map();
    groups.forEach((g, k) => { const key = [...new Set(g.flatMap((i) => slotsOf(parts[i])))].sort().join(); byColor.set(key, [...(byColor.get(key) || []), k]); });
    sets.push(...byColor.values());
  }
  // A plate that changes color needs its purge tower's corner; one holding a single color doesn't.
  const colorsOf = (k) => new Set(groups[k].flatMap((i) => slotsOf(parts[i])));
  const plates = []; // { ks, layout: "as is" | packed spots }
  for (const ks of sets) {
    if (fitsAsIs(ks) || ks.length === 1) plates.push({ ks, asIs: true });
    else plates.push(...pack(ks, extent, colorsOf));
  }
  const cols = Math.ceil(Math.sqrt(plates.length) - 1e-9), place = [];
  plates.forEach((pl, p) => {
    const origin = [(p % cols) * BED.x * 1.2, -Math.floor(p / cols) * BED.y * 1.2];
    if (pl.asIs) {
      const [lo, hi] = extent(pl.ks);
      for (const k of pl.ks) place[k] = { turn: false, at: [0, 1].map((a) => origin[a] + [BED.x, BED.y][a] / 2 - (lo[a] + hi[a]) / 2) };
    } else for (const [k, { x, y, turn }] of pl.spots) {
      const [lo, hi] = extent([k]);
      // A quarter turn maps (x, y) to (-y, x): the footprint's low corner is then (-hi.y, lo.x).
      place[k] = turn ? { turn, at: [origin[0] + x + hi[1], origin[1] + y - lo[0]] } : { turn, at: [origin[0] + x - lo[0], origin[1] + y - lo[1]] };
    }
  });
  return { plates: plates.map((pl) => pl.ks), place };
}

/**
 * Packs pieces onto plates: biggest first, each at the lowest then leftmost free spot on the first plate it fits,
 * turned a quarter if that sits lower, 8 mm apart, clear of the purge tower's corner. A piece too big for any plate
 * gets one of its own (the size check reports it).
 */
function pack(ks, extent, colorsOf) {
  const size = (k) => { const [lo, hi] = extent([k]); return [hi[0] - lo[0], hi[1] - lo[1]]; };
  // A few orders (biggest area, longest side, widest, deepest first), each with single-color pieces sparing the
  // tower corner or not: the one needing fewest plates wins, then the one whose last plate is emptiest.
  const orders = [(k) => size(k)[0] * size(k)[1], (k) => Math.max(...size(k)), (k) => size(k)[0], (k) => size(k)[1], (k) => size(k)[0] + size(k)[1]]
    .map((f) => [...ks].sort((a, b) => f(b) - f(a) || a - b));
  let best = null;
  for (const order of orders) for (const spare of [true, false]) {
    const plates = packInOrder(order, size, colorsOf, spare);
    const used = (pl) => pl.spots.reduce((s, [k]) => s + size(k)[0] * size(k)[1], 0);
    if (!best || plates.length < best.length || (plates.length === best.length && used(plates.at(-1)) < used(best.at(-1)))) best = plates;
  }
  return best.map((pl) => ({ ks: pl.spots.map(([k]) => k), spots: pl.spots }));
}
function packInOrder(order, size, colorsOf, spareCorner) {
  const TOWER_SPOTS = towerSpots();
  const tower = [TOWER_SPOTS[0][0] - 5, TOWER_SPOTS[0][1] - 5, TOWER_SPOTS[0][0] + TOWER.w, TOWER_SPOTS[0][1] + TOWER.d];
  const overlaps = (r, o, gap) => r[0] < o[2] + gap && o[0] < r[2] + gap && r[1] < o[3] + gap && o[1] < r[3] + gap;
  const plates = [], several = spareCorner && new Set(order.flatMap((k) => [...colorsOf(k)])).size > 1;
  const spotOn = (pl, w, d, towered) => {
    const xs = [MARGIN, ...pl.rects.map((r) => r[2] + GAP), ...(towered ? [tower[2] + GAP] : [])];
    const ys = [MARGIN, ...pl.rects.map((r) => r[3] + GAP), ...(towered ? [tower[3] + GAP] : [])];
    let best = null;
    for (const y of ys) for (const x of xs) {
      const r = [x, y, x + w, y + d];
      if (r[2] > BED.x - MARGIN || r[3] > BED.y - MARGIN) continue;
      if (pl.rects.some((o) => overlaps(r, o, GAP - 0.01)) || (towered && overlaps(r, tower, 0))) continue;
      if (!best || r[3] < best[3] || (r[3] === best[3] && x < best[0])) best = r;
    }
    return best;
  };
  for (const k of order) {
    const [w, d] = size(k);
    let done = false;
    for (const pl of [...plates, null]) {
      const target = pl || { rects: [], spots: [], colors: new Set() };
      const colors = new Set([...target.colors, ...colorsOf(k)]), towered = colors.size > 1;
      // A plate that starts changing color needs its tower corner free of what is already on it.
      if (towered && pl && target.colors.size <= 1 && target.rects.some((o) => overlaps(o, tower, 0))) continue;
      // Single-color pieces keep off the tower corner too when the model has several colors, so a colored piece
      // can still join their plate later; they take the corner only when nothing else fits.
      const choose = (keepOff) => {
        const flat = spotOn(target, w, d, keepOff), turned = w !== d ? spotOn(target, d, w, keepOff) : null;
        return flat && (!turned || flat[3] <= turned[3]) ? [flat, false] : turned ? [turned, true] : null;
      };
      const pick = choose(towered || several) || (!towered && several ? choose(false) : null);
      if (!pick && pl) continue;
      target.colors = colors;
      if (!pick) { // too big even for an empty plate: alone, centered
        target.rects.push([0, 0, BED.x, BED.y]);
        target.spots.push([k, { x: (BED.x - w) / 2, y: (BED.y - d) / 2, turn: false }]);
      } else {
        target.rects.push(pick[0]);
        target.spots.push([k, { x: pick[0][0], y: pick[0][1], turn: pick[1] }]);
      }
      if (!pl) plates.push(target);
      done = true;
      break;
    }
    if (!done) throw new Error("could not place a piece");
  }
  return plates;
}

/**
 * The print layout, as the 3MF has it: each build plate's corner (Bambu Studio's grid of beds), and for each piece
 * its parts, its plate, a quarter turn or not, and its shift. For the 3D view's Print plates.
 */
export function printLayout(parts, platePerPiece = false, printer) {
  return withBed(printer, () => layoutOf(parts, platePerPiece));
}
function layoutOf(parts, platePerPiece) {
  const { groups, box } = pieces(parts);
  const { plates, place } = placements(parts, groups, box, platePerPiece);
  const cols = Math.ceil(Math.sqrt(plates.length) - 1e-9);
  const beds = plates.map((_, p) => [(p % cols) * BED.x * 1.2, -Math.floor(p / cols) * BED.y * 1.2]);
  const plateOf = new Map(plates.flatMap((ks, p) => ks.map((k) => [k, p])));
  return { bed: [BED.x, BED.y], beds, pieces: groups.map((g, k) => ({ parts: g, plate: plateOf.get(k), ...place[k] })) };
}

/** How many plates a model takes, and whether every piece fits the bed (for the size check). */
export function platePlan(parts, platePerPiece = false) {
  const { groups, box } = pieces(parts);
  const { plates } = placements(parts, groups, box, platePerPiece);
  const tooBig = groups.filter((g) => {
    const lo = [0, 1, 2].map((a) => Math.min(...g.map((i) => box[i].min[a]))), hi = [0, 1, 2].map((a) => Math.max(...g.map((i) => box[i].max[a])));
    const [w, d, h] = [0, 1, 2].map((a) => hi[a] - lo[a]);
    return h > BED.z || !((w <= BED.x && d <= BED.y) || (d <= BED.x && w <= BED.y));
  }).length;
  return { plates: plates.length, pieces: groups.length, tooBig };
}

/**
 * Where the purge tower goes on a plate: a corner clear of the model. The tower is 35 mm wide and grows towards
 * the back as colors are added; at y = 220 a 4-color tower runs off the bed, so the back corners start lower.
 */
const TOWER = { w: 35 + 10, d: 75 };
/** Where a purge tower can stand on this printer's plate: four corners, the back ones kept clear of the edge. */
const towerSpots = () => [[15, Math.min(140, BED.y - 116)], [15, 15], [BED.x - 50, 15], [BED.x - 50, Math.min(140, BED.y - 116)]];
function towerSpot(lo, hi) {
  const TOWER_SPOTS = towerSpots();
  const overlap = ([x, y]) => Math.max(0, Math.min(hi[0] + 5, x + TOWER.w) - Math.max(lo[0] - 5, x - 5)) * Math.max(0, Math.min(hi[1] + 5, y + TOWER.d) - Math.max(lo[1] - 5, y - 5));
  return TOWER_SPOTS.reduce((best, s) => (overlap(s) < overlap(best) ? s : best));
}

export function write3MF(parts, name = "model", { platePerPiece = false, nozzle = "0.4", printer } = {}) {
  return withBed(printer, () => writeProject(parts, name, platePerPiece, nozzle));
}
function writeProject(parts, name, platePerPiece, nozzle) {
  const { groups, size, box } = pieces(parts);
  const { plates, place } = placements(parts, groups, box, platePerPiece);
  // A part's footprint where it ends up: turned a quarter ((x, y) to (-y, x)) or not, then shifted.
  const foot = (i, k) => {
    const { turn, at } = place[k], b = box[i];
    const lo = turn ? [-b.max[1], b.min[0]] : [b.min[0], b.min[1]], hi = turn ? [-b.min[1], b.max[0]] : [b.max[0], b.max[1]];
    return [[lo[0] + at[0], lo[1] + at[1]], [hi[0] + at[0], hi[1] + at[1]]];
  };
  const towers = plates.map((ks, p) => {
    // The plate's footprint, in its own bed coordinates.
    const cols = Math.ceil(Math.sqrt(plates.length) - 1e-9), origin = [(p % cols) * BED.x * 1.2, -Math.floor(p / cols) * BED.y * 1.2];
    const feet = ks.flatMap((k) => groups[k].map((i) => foot(i, k)));
    const lo = [0, 1].map((a) => Math.min(...feet.map((f) => f[0][a] - origin[a])));
    const hi = [0, 1].map((a) => Math.max(...feet.map((f) => f[1][a] - origin[a])));
    return towerSpot(lo, hi);
  });
  // A piece is named after its biggest part ("lid", not "lid + star").
  const label = (g) => (groups.length === 1 ? name : parts[g.reduce((a, b) => (size[b] > size[a] ? b : a))].name);
  const colors = [];
  for (const p of parts) {
    colors[p.slot - 1] = p.color.toUpperCase();
    for (const [s, c] of Object.entries(p.palette || {})) colors[s - 1] = c.toUpperCase();
  }
  for (let i = 0; i < colors.length; i++) colors[i] ||= "#FFFFFF";
  const objects = parts.map((p, i) => `<object id="${i + 1}" name="${esc(p.name)}" type="model">${meshXml(p)}</object>`);
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">
<metadata name="Application">BambuStudio-02.06.00.51</metadata>
<metadata name="BambuStudio:3mfVersion">1</metadata>
<resources>${objects.join("")}${groups.map((g, k) => `<object id="${parts.length + 1 + k}" name="${esc(label(g))}" type="model"><components>${g.map((i) => `<component objectid="${i + 1}"/>`).join("")}</components></object>`).join("")}</resources>
<build>${groups.map((_, k) => `<item objectid="${parts.length + 1 + k}" transform="${place[k].turn ? "0 1 0 -1 0 0" : "1 0 0 0 1 0"} 0 0 1 ${place[k].at[0]} ${place[k].at[1]} 0"/>`).join("")}</build>
</model>`;
  const settings = `<?xml version="1.0" encoding="UTF-8"?>
<config>${groups.map((g, k) => `<object id="${parts.length + 1 + k}">
<metadata key="name" value="${esc(label(g))}"/>
<metadata key="extruder" value="${parts[g[0]].slot}"/>
${g.map((i) => `<part id="${i + 1}" subtype="normal_part"><metadata key="name" value="${esc(parts[i].name)}"/><metadata key="extruder" value="${parts[i].slot}"/></part>`).join("\n")}
</object>`).join("\n")}
${plates.map((ks, p) => `<plate>
<metadata key="plater_id" value="${p + 1}"/>
<metadata key="plater_name" value=""/>
<metadata key="locked" value="false"/>
${ks.map((k) => `<model_instance>
<metadata key="object_id" value="${parts.length + 1 + k}"/>
<metadata key="instance_id" value="0"/>
</model_instance>`).join("\n")}
</plate>`).join("\n")}</config>`;
  return Buffer.from(zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    "_rels/.rels": strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    "3D/3dmodel.model": strToU8(model),
    "Metadata/model_settings.config": strToU8(settings),
    "Metadata/project_settings.config": strToU8(projectSettings(colors, parts.some((p) => p.supports) && (parts.some((p) => p.supports === "plate") ? "plate" : true), towers, nozzle)),
  }));
}

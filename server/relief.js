// Image -> flat multi-color plaque, token or magnet. Runs locally; no AI involved.
import { hex, nearest, distance, assignFilaments, MAX_FILAMENTS } from "./colors.js";
import { seat, checkPrintability, openEdges } from "./mesh.js";
import { traceBorders, OUT } from "./trace.js";
import { nestOriented, extrudeShapes, inside, circle } from "./polygons.js";

const MIN_FEATURE_MM = 0.35; // narrower than this will not print with a 0.4 mm nozzle
const MAX_SIDE = 1200;

/** The image's main colors: the most common color bins that differ clearly, refined by k-means. */
function palette(pixels, k) {
  const bins = new Map();
  for (const p of pixels) {
    const key = ((p[0] >> 4) << 8) | ((p[1] >> 4) << 4) | (p[2] >> 4);
    const b = bins.get(key) ?? [0, 0, 0, 0];
    b[0] += p[0]; b[1] += p[1]; b[2] += p[2]; b[3]++;
    bins.set(key, b);
  }
  const minCount = pixels.length * 0.002;
  const centers = [];
  for (const b of [...bins.values()].sort((a, c) => c[3] - a[3])) {
    if (centers.length === k || b[3] < minCount) break;
    const c = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
    if (centers.every((o) => distance(o, c) > 6000)) centers.push(c);
  }
  const step = Math.max(1, Math.floor(pixels.length / 150000));
  for (let iter = 0; iter < 10; iter++) {
    const sum = centers.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < pixels.length; i += step) {
      const p = pixels[i], s = sum[nearest(p, centers)];
      s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
    }
    sum.forEach((s, i) => { if (s[3]) centers[i] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; });
  }
  return centers;
}

/** Marks the background: transparency, plus (optionally) the uniform color around the edge, flood-filled inwards. */
function findBackground(rgba, w, h, removeBackground, notes) {
  const px = (i) => [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]];
  const bg = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (rgba[i * 4 + 3] < 128) bg[i] = 1;
  if (!removeBackground) return bg;
  const border = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) border.push(y * w, y * w + w - 1);
  const solid = border.filter((i) => !bg[i]);
  if (!solid.length) return bg;
  const [ref] = palette(solid.map(px), 1);
  const near = (i) => distance(px(i), ref) < 1200;
  if (solid.filter(near).length < solid.length * 0.6) {
    notes.push({ level: "warn", text: "The image edge is not one plain color, so no background was removed" });
    return bg;
  }
  const queue = border.filter((i) => bg[i] || near(i));
  for (const i of queue) bg[i] = 1;
  while (queue.length) {
    const i = queue.pop(), x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
      if (j >= 0 && j < w * h && !bg[j] && near(j)) { bg[j] = 1; queue.push(j); }
  }
  return bg;
}

/** Binary opening with a (2r+1)² square: keeps only parts of the mask at least 2r+1 cells wide. */
function opening(mask, w, h, r) {
  return morph(morph(mask, w, h, r, "all"), w, h, r, "any");
}
/** Erosion ("all") or dilation ("any") with a (2r+1)² square. */
function morph(src, w, h, r, want) {
  const pass = (src, want) => {
    const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h), full = 2 * r + 1;
    const run = (get, set, n) => {
      const pre = new Int32Array(n + 1);
      for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + get(i);
      for (let i = 0; i < n; i++) { const s = pre[Math.min(n, i + r + 1)] - pre[Math.max(0, i - r)]; set(i, want === "all" ? s === full : s > 0); }
    };
    for (let y = 0; y < h; y++) run((x) => src[y * w + x], (x, v) => { tmp[y * w + x] = v; }, w);
    for (let x = 0; x < w; x++) run((y) => tmp[y * w + x], (y, v) => { out[y * w + x] = v; }, h);
    return out;
  };
  return pass(src, want);
}

/**
 * Lines and dots too thin to print (outlines on a small badge) are drawn thicker, to the thinnest printable width,
 * instead of being dropped; otherwise a figure loses its outline and melts into its background. Where thickened
 * lines meet, the color furthest from the overall tone wins (black outlines, white lettering), not a mid-tone fill.
 */
function thickenThin(labels, w, h, r, palette) {
  const colors = palette.length, grown = new Array(colors).fill(0);
  if (r < 1) return grown;
  const area = new Array(colors).fill(0);
  labels.forEach((v) => { if (v >= 0) area[v]++; });
  const lum = palette.map(([R, G, B]) => 0.299 * R + 0.587 * G + 0.114 * B), all = area.reduce((x, y) => x + y, 0) || 1;
  const mean = lum.reduce((s, l, c) => s + (l * area[c]) / all, 0);
  const order = [...area.keys()].sort((a, b) => Math.abs(lum[a] - mean) - Math.abs(lum[b] - mean));
  const thick = [];
  for (const c of order) {
    if (lum[c] > mean - 40) continue; // outlines are dark; light fuzz is dropped as before
    const mask = Uint8Array.from(labels, (v) => (v === c ? 1 : 0)), kept = opening(mask, w, h, r);
    const thin = Uint8Array.from(mask, (v, i) => (v && !kept[i] ? 1 : 0));
    if (!thin.some(Boolean)) continue;
    thick.push([c, morph(thin, w, h, r, "any")]);
  }
  for (const [c, wide] of thick) for (let i = 0; i < w * h; i++) if (wide[i] && labels[i] >= 0 && labels[i] !== c) { labels[i] = c; grown[c]++; }
  return grown;
}

/** Removes features thinner than the nozzle can print; their cells join the nearest surviving color. */
function removeThin(labels, w, h, r, colors) {
  const lost = new Array(colors).fill(0), total = new Array(colors).fill(0);
  if (r < 1) return { lost, total };
  const removed = new Uint8Array(w * h);
  for (let c = 0; c < colors; c++) {
    const mask = Uint8Array.from(labels, (v) => (v === c ? 1 : 0));
    const kept = opening(mask, w, h, r);
    for (let i = 0; i < w * h; i++) if (mask[i]) { total[c]++; if (!kept[i]) { removed[i] = 1; lost[c]++; } }
  }
  let frontier = [];
  for (let i = 0; i < w * h; i++) if (labels[i] >= 0 && !removed[i]) frontier.push(i);
  while (frontier.length) {
    const next = [];
    for (const i of frontier) {
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
        if (j >= 0 && j < w * h && removed[j]) { removed[j] = 0; labels[j] = labels[i]; next.push(j); }
    }
    frontier = next;
  }
  for (let i = 0; i < w * h; i++) if (removed[i]) labels[i] = OUT; // specks floating in the background
  return { lost, total };
}

/** Anti-aliasing can create a color that exists only as hairlines; hand its cells to the neighbours. */
function removeFringes(labels, w, h, colors) {
  const solid = (i) => i % w < w - 1 && i + w < w * h && labels[i + 1] === labels[i] && labels[i + w] === labels[i] && labels[i + w + 1] === labels[i];
  const total = new Array(colors).fill(0), blocks = new Array(colors).fill(0);
  labels.forEach((v, i) => { if (v >= 0) { total[v]++; if (solid(i)) blocks[v]++; } });
  const fringe = new Set(total.flatMap((n, c) => (n && blocks[c] / n < 0.15 ? [c] : [])));
  if (fringe.size === total.filter(Boolean).length) return;
  for (let pass = 0; pass < 6 && labels.some((v) => fringe.has(v)); pass++) {
    const src = labels.slice();
    src.forEach((v, i) => {
      if (!fringe.has(v)) return;
      const next = [i % w ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i - w, i + w].map((j) => src[j]).find((n) => n >= 0 && !fringe.has(n));
      if (next !== undefined) labels[i] = next;
    });
  }
}

/** Two cells touching only at a corner would make a non-manifold point; bridge them. */
function removeDiagonals(labels, w, h) {
  for (let pass = 0; pass < 100; pass++) {
    let changed = 0;
    for (let y = 0; y < h - 1; y++)
      for (let x = 0; x < w - 1; x++) {
        const i = [y * w + x, y * w + x + 1, (y + 1) * w + x, (y + 1) * w + x + 1];
        const [a, b, c, d] = i.map((j) => labels[j]);
        if (a === d && b !== a && c !== a) { if (a >= 0) labels[i[1]] = a; else labels[i[0]] = b; changed++; }
        else if (b === c && a !== b && d !== b) { if (b >= 0) labels[i[0]] = b; else labels[i[1]] = a; changed++; }
      }
    if (!changed) return;
  }
  throw new Error("the image is too noisy to trace; try fewer colors");
}

/** Settings a description or a chat may change, with their limits. */
export const RELIEF_PARAMS = {
  widthMm: "overall width in mm, 15-250",
  baseMm: "body thickness in mm, 0.6-10",
  colorMm: "thickness of the color layer on top in mm, 0.2-5",
  style: '"flat" (all colors level, flat top) or "raised" (the background/body color stays low, other colors stand up by colorMm)',
  backing: '"outline" (follows the artwork), "circle", "rounded" (rounded rectangle) or "rect"',
  marginMm: "border around the artwork when backing is not outline, 0-30",
  holeDia: "hang hole in mm, 0 = none (4 for a keyring, 5 for an ornament hook or ribbon)",
  hang: '"tab" (a loop sticking out above the shape, so the art is not cut; best for ornaments) or "inside" (a hole punched through the shape)',
  holeX: "moves the hang hole left (negative) or right (positive) of the center, in mm; 0 = centered",
  magnetDia: "magnet pocket diameter in mm, 0 = none",
  magnetDepth: "magnet pocket depth in mm",
  magnetCount: "how many magnet pockets, 1-6, spread evenly (2 or more hold larger pieces straight)",
  colors: "maximum colors, 1-4",
  removeBackground: "true to cut away the plain background around the artwork",
};
const BACKINGS = ["outline", "circle", "rounded", "rect"];
const clamp = (v, lo, hi, d) => (Number.isFinite(+v) && v !== "" && v !== null ? Math.min(hi, Math.max(lo, +v)) : d);

/** Fills in defaults and clamps every setting. */
export function reliefParams(opts = {}) {
  return {
    widthMm: clamp(opts.widthMm, 15, 250, 80),
    baseMm: clamp(opts.baseMm, 0.6, 10, 3),
    colorMm: clamp(opts.colorMm, 0.2, 5, 1),
    style: opts.style === "raised" ? "raised" : "flat",
    backing: BACKINGS.includes(opts.backing) ? opts.backing : "outline",
    marginMm: clamp(opts.marginMm, 0, 30, 3),
    holeDia: clamp(opts.holeDia, 0, 15, 0),
    hang: opts.hang === "tab" ? "tab" : "inside",
    holeX: clamp(opts.holeX, -120, 120, 0),
    magnetDia: clamp(opts.magnetDia, 0, 60, 0),
    magnetDepth: clamp(opts.magnetDepth, 0, 8, 3),
    magnetCount: Math.round(clamp(opts.magnetCount, 1, 6, 1)),
    colors: Math.round(clamp(opts.colors, 1, MAX_FILAMENTS, MAX_FILAMENTS)),
    removeBackground: opts.removeBackground ?? opts.removeWhite ?? true,
  };
}

export function buildRelief(image, input) {
  const opts = reliefParams(input);
  const { width: W0, height: H0 } = image;
  const rgba = Buffer.from(image.rgba, "base64");
  if (!(W0 > 1 && H0 > 1 && W0 <= MAX_SIDE && H0 <= MAX_SIDE) || rgba.length !== W0 * H0 * 4) throw new Error(`bad image data (max ${MAX_SIDE} × ${MAX_SIDE})`);
  const { widthMm, colorMm, magnetDia, magnetDepth, backing, marginMm, holeDia, hang, holeX } = opts;
  let baseMm = opts.baseMm;
  const notes = [];

  // Background and crop: the object's width is what the user asked for, not the image's.
  const bg = findBackground(rgba, W0, H0, opts.removeBackground, notes);
  let x0 = W0, y0 = H0, x1 = -1, y1 = -1;
  for (let i = 0; i < W0 * H0; i++) if (!bg[i]) { const x = i % W0, y = (i - x) / W0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < 0) throw new Error("the whole image was treated as background");
  const aw = x1 - x0 + 1, ah = y1 - y0 + 1;
  const art = new Int32Array(aw * ah).fill(OUT), pixels = [], at = [];
  for (let y = 0; y < ah; y++)
    for (let x = 0; x < aw; x++) {
      const i = (y + y0) * W0 + x + x0;
      if (bg[i]) continue;
      pixels.push([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
      at.push(y * aw + x);
    }
  const colors = palette(pixels, opts.colors);
  pixels.forEach((p, i) => { art[at[i]] = nearest(p, colors); });
  const outlineColor = mostCommon(edgeCells(art, aw, ah).map((i) => art[i]), colors.length);

  // Backing and hang hole are drawn into the same grid as the artwork, so one tracing pass handles everything.
  const holeRoom = holeDia > 0 && hang === "inside" ? holeDia + 3 : 0; // hole plus a 1.5 mm wall either side
  let cell, w, h, labels;
  if (backing === "outline") {
    cell = widthMm / aw;
    [w, h, labels] = [aw, ah, art];
  } else {
    let reach = 0; // circle: furthest artwork cell from the centre, in cells
    if (backing === "circle") for (let y = 0; y < ah; y++) for (let x = 0; x < aw; x++) if (art[y * aw + x] >= 0) reach = Math.max(reach, Math.hypot(x + 0.5 - aw / 2, y + 0.5 - ah / 2));
    const border = Math.max(marginMm, holeRoom ? (backing === "circle" ? holeRoom : 0) : 0);
    cell = backing === "circle" ? (widthMm / 2 - border) / reach : (widthMm - 2 * marginMm) / aw;
    if (!(cell > 0)) throw new Error("the border is wider than the whole model; reduce the margin");
    const m = Math.round(border / cell), top = backing === "circle" ? m : Math.round(Math.max(marginMm, holeRoom ? marginMm + holeRoom : 0) / cell);
    const R = reach + m;
    const padX = backing === "circle" ? Math.ceil(R - aw / 2) + 1 : Math.round(marginMm / cell), padTop = backing === "circle" ? Math.ceil(R - ah / 2) + 1 : top, padBottom = backing === "circle" ? padTop : Math.round(marginMm / cell);
    w = aw + 2 * padX; h = ah + padTop + padBottom;
    labels = new Int32Array(w * h).fill(OUT);
    const corner = backing === "rounded" ? Math.min(Math.round(6 / cell), Math.floor(Math.min(w, h) / 4)) : 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let solid;
        if (backing === "circle") solid = Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2) <= R;
        else {
          const dx = Math.max(0, corner - x - 0.5, x + 0.5 - (w - corner)), dy = Math.max(0, corner - y - 0.5, y + 0.5 - (h - corner));
          solid = dx * dx + dy * dy <= corner * corner;
        }
        if (solid) labels[y * w + x] = outlineColor;
      }
    for (let y = 0; y < ah; y++) for (let x = 0; x < aw; x++) if (art[y * aw + x] >= 0) labels[(y + padTop) * w + x + padX] = art[y * aw + x];
  }
  if (cell * h > 250 || cell * w > 256) throw new Error("the model is too big for the bed at this width; reduce the width");
  if (holeDia > 0 && hang === "inside") punchHole(labels, w, h, cell, holeDia, holeX, notes);

  const r = Math.round((MIN_FEATURE_MM / cell - 1) / 2);
  // Soft-edge colors go first, so only real lines are thickened.
  removeFringes(labels, w, h, colors.length);
  const grown = thickenThin(labels, w, h, r, colors);
  const { lost, total } = removeThin(labels, w, h, r, colors.length);
  removeFringes(labels, w, h, colors.length);
  removeDiagonals(labels, w, h);
  if (grown.some((n) => n > 0)) notes.push({ level: "ok", text: `Lines thinner than ${MIN_FEATURE_MM} mm were drawn thicker so they print; at this size fine detail is simplified` });
  lost.forEach((n, c) => {
    if (total[c] && n / total[c] > 0.25)
      notes.push({ level: "warn", text: `${Math.round((100 * n) / total[c])}% of the ${hex(colors[c])} detail is thinner than ${MIN_FEATURE_MM} mm and was dropped; make it bigger` });
  });

  // The loop goes on after the clean-up, so it takes the cleaned edge color (the fringe of a picture can differ).
  if (holeDia > 0 && hang === "tab") {
    ({ labels, h } = addLoop(labels, w, h, cell, holeDia, holeX, colors.length, notes));
    if (cell * h > 250) throw new Error("the model is too big for the bed with the hang loop; reduce the width");
  }
  const count = colors.map((_, c) => labels.filter((v) => v === c).length);
  const rimCount = colors.map(() => 0);
  for (let i = 0; i < w * h; i++) {
    if (labels[i] < 0) continue;
    const x = i % w, y = (i - x) / w;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || labels[i - 1] < 0 || labels[i + 1] < 0 || labels[i - w] < 0 || labels[i + w] < 0) rimCount[labels[i]]++;
  }
  const raised = opts.style === "raised";
  // Flat: the body takes the outline color so the sides continue the border. Raised: the background color,
  // which with a backing shape is the backing itself.
  const bodyColor = raised && backing === "outline" ? count.indexOf(Math.max(...count)) : rimCount.indexOf(Math.max(...rimCount));

  if (magnetDia > 0 && magnetDepth > 0) baseMm = Math.max(baseMm, magnetDepth + 1);
  const settings = { colors, count, cell, raised, bodyColor, baseMm, colorMm, magnetDia, magnetDepth, magnetCount: opts.magnetCount, size: [w * cell, h * cell] };

  // Each border may move up to the tolerance; below half a cell, two borders one cell apart cannot cross.
  // If something still goes wrong, the exact pixel outline is always valid.
  const before = notes.length;
  for (const tolerance of [0.45, 0]) {
    notes.length = before;
    const parts = solids(traceBorders(labels, w, h, tolerance), settings, notes);
    if (tolerance === 0 || parts.every((p) => openEdges(p) === 0)) {
      assignFilaments(parts);
      seat(parts);
      return { parts, params: opts, checks: [...checkPrintability(parts), ...notes] };
    }
  }
}

const mostCommon = (values, n) => { const c = new Array(n).fill(0); for (const v of values) if (v >= 0) c[v]++; return c.indexOf(Math.max(...c)); };

/** Cells of the artwork that touch the background or the image edge. */
function edgeCells(labels, w, h) {
  const out = [];
  for (let i = 0; i < w * h; i++) {
    if (labels[i] < 0) continue;
    const x = i % w, y = (i - x) / w;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || labels[i - 1] < 0 || labels[i + 1] < 0 || labels[i - w] < 0 || labels[i + w] < 0) out.push(i);
  }
  return out;
}

/** A loop on top: a rounded tab above the shape with the hole in it, so the artwork is not cut. Rows are added
 *  above the grid for it. The ring is ≥ 2.5 mm wide (strong enough for an ornament) and the hole sits fully above the
 *  art beneath it. holeX moves it along the top edge. */
const LOOP_WALL = 2.5;
function addLoop(labels, w, h, cell, holeDia, holeX, colorCount, notes) {
  const r = holeDia / 2 / cell, R = (holeDia / 2 + LOOP_WALL) / cell, gap = 0.3 / cell;
  const cx = Math.min(w - R, Math.max(R, w / 2 + holeX / cell));
  // The highest point of the shape under the loop, so the hole clears everything beneath it.
  let top = h;
  for (let x = Math.max(0, Math.floor(cx - R)); x <= Math.min(w - 1, Math.ceil(cx + R)); x++)
    for (let y = 0; y < h; y++) if (labels[y * w + x] >= 0) { top = Math.min(top, y); break; }
  if (top === h) throw new Error("no shape under the hang loop; move it toward the middle");
  // The loop matches the shape's edge: the color most of its outline has, which is also the color of its sides.
  const color = mostCommon(edgeCells(labels, w, h).map((i) => labels[i]), colorCount);
  const pad = Math.max(0, Math.ceil(R + r + gap - top) + 1), out = new Int32Array(w * (h + pad)).fill(OUT);
  out.set(labels, pad * w);
  const cy = top + pad - r - gap, bottom = top + pad + LOOP_WALL / cell;
  for (let y = Math.max(0, Math.floor(cy - R)); y <= Math.ceil(bottom); y++)
    for (let x = Math.max(0, Math.floor(cx - R)); x <= Math.min(w - 1, Math.ceil(cx + R)); x++) {
      const px = x + 0.5, py = y + 0.5, i = y * w + x;
      if (i >= out.length || out[i] >= 0) continue;
      // Rounded on top, straight sides down into the shape.
      if (py >= cy ? Math.abs(px - cx) <= R : Math.hypot(px - cx, py - cy) <= R) out[i] = color;
    }
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++)
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++)
      if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) out[y * w + x] = OUT;
  const where = Math.abs(holeX) < 0.5 ? "at the top center" : `${Math.abs(holeX).toFixed(0)} mm ${holeX < 0 ? "left" : "right"} of center`;
  notes.push({ level: "ok", text: `Hang loop with a ${holeDia} mm hole ${where}, above the art${holeDia < 3 ? " (small: 4–5 mm takes a ribbon or ornament hook)" : ""}` });
  return { labels: out, h: h + pad };
}

/** A round hole near the top, where a 1.5 mm wall of solid material fits all around it. */
function punchHole(labels, w, h, cell, holeDia, holeX, notes) {
  const r = holeDia / 2 / cell, R = (holeDia / 2 + 1.5) / cell, cx = Math.min(w - R, Math.max(R, w / 2 + holeX / cell));
  const solidDisc = (cy) => {
    for (let y = Math.floor(cy - R); y <= Math.ceil(cy + R); y++)
      for (let x = Math.floor(cx - R); x <= Math.ceil(cx + R); x++)
        if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= R && (x < 0 || y < 0 || x >= w || y >= h || labels[y * w + x] < 0)) return false;
    return true;
  };
  for (let cy = R; cy < h - R; cy += 0.5) {
    if (!solidDisc(cy)) continue;
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++)
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++)
        if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) labels[y * w + x] = OUT;
    notes.push({ level: "ok", text: `Hang hole ${holeDia} mm inside the top${holeDia < 3 ? " (small: 4–5 mm takes a ribbon or ornament hook)" : ""}` });
    return;
  }
  throw new Error("no room for the hang hole; use a backing shape or a smaller hole");
}

/** Where n magnet pockets go: inside the biggest shape, spread as far apart as fits with a wall of plastic round
 *  each (1 in the middle; 2 side by side; 3 in a triangle; 4 in a square; 5–6 in a ring). */
const MAGNET_WALL = 1.5;
export function magnetSpots(outline, n, r) {
  const area = (l) => Math.abs(l.reduce((a, [x, y], i) => { const [x2, y2] = l[(i + 1) % l.length]; return a + x * y2 - x2 * y; }, 0)) / 2;
  const main = outline.reduce((a, b) => (area(b.outer) > area(a.outer) ? b : a));
  const xs = main.outer.map((p) => p[0]), ys = main.outer.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const fits = (pts) => pts.every(([x, y]) => { const ring = circle(x, y, r + MAGNET_WALL, 48); return ring.every((p) => inside(p, main.outer)) && main.holes.every((h) => !ring.some((p) => inside(p, h))); });
  const layout = (d) => {
    if (n === 1) return [[cx, cy]];
    if (n === 2) return [[cx - d, cy], [cx + d, cy]];
    if (n === 4) return [[cx - d, cy - d], [cx + d, cy - d], [cx - d, cy + d], [cx + d, cy + d]];
    return Array.from({ length: n }, (_, i) => { const a = -Math.PI / 2 + (2 * Math.PI * i) / n; return [cx + d * Math.cos(a), cy + d * Math.sin(a)]; });
  };
  if (n === 1) { if (fits(layout(0))) return layout(0); throw new Error("the magnet doesn't fit inside the shape; make it bigger or use a smaller magnet"); }
  // Pockets at least 2 mm apart; as far out as still leaves the wall, but not past 60% of the way to the edge.
  const min = (r + 1) / (n === 4 ? 1 : Math.sin(Math.PI / n)), max = 0.6 * Math.min(Math.max(...xs) - cx, Math.max(...ys) - cy);
  for (let d = max; d >= min; d -= 0.25) if (fits(layout(d))) return layout(d);
  throw new Error(`${n} magnets don't fit inside the shape at this size; use fewer magnets or make it bigger`);
}

function solids(borders, { colors, count, cell, raised, bodyColor, baseMm, colorMm, magnetDia, magnetDepth, magnetCount = 1 }, notes) {
  const toMm = (loops) => loops.map((l) => l.map(([x, y]) => [+(x * cell).toFixed(4), +(y * cell).toFixed(4)]));
  const outline = nestOriented(toMm(borders.loops((a, b) => (a !== OUT && b === OUT ? 1 : a === OUT && b !== OUT ? -1 : 0))));

  const parts = [];
  const body = { positions: [], triangles: [] };
  if (magnetDia > 0 && magnetDepth > 0) {
    const r = magnetDia / 2 + 0.15, spots = magnetSpots(outline, magnetCount, r);
    const pockets = new Map(); // shape → its pockets
    for (const [x, y] of spots) {
      const ring = circle(x, y, r + MAGNET_WALL, 48);
      const host = outline.find((s) => ring.every((p) => inside(p, s.outer)) && s.holes.every((hole) => !ring.some((p) => inside(p, hole))));
      pockets.set(host, [...(pockets.get(host) || []), circle(x, y, r, 72)]);
    }
    extrudeShapes(outline.map((s) => (pockets.has(s) ? { outer: s.outer, holes: [...s.holes, ...pockets.get(s)] } : s)), 0, magnetDepth, body);
    extrudeShapes(outline, magnetDepth, baseMm, body);
    const n = spots.length;
    notes.push({ level: "ok", text: `${n === 1 ? "Magnet pocket" : `${n} magnet pockets`} ${(magnetDia + 0.3).toFixed(1)} mm wide, ${magnetDepth} mm deep in the back${n === 1 ? ", under the center" : ", spread evenly"}, with ${(baseMm - magnetDepth).toFixed(1)} mm of plastic above; glue the magnet${n > 1 ? "s" : ""} in` });
  } else extrudeShapes(outline, 0, baseMm, body);
  parts.push({ name: "body", color: hex(colors[bodyColor]), ...body });

  colors.forEach((c, label) => {
    if (!count[label] || (raised && label === bodyColor)) return;
    const shapes = nestOriented(toMm(borders.loops((a, b) => (a === label ? 1 : b === label ? -1 : 0))));
    const mesh = extrudeShapes(shapes, baseMm, baseMm + colorMm);
    if (mesh.triangles.length) parts.push({ name: `color-${parts.length}`, color: hex(c), ...mesh });
  });
  return parts;
}

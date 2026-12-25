// Image -> flat multi-color plaque, token or magnet. Runs locally; no AI involved.
import { hex, nearest, distance, assignFilaments, MAX_FILAMENTS } from "./colors.js";
import { seat, bounds, checkPrintability, openEdges, BED } from "./mesh.js";
import { traceBorders, OUT } from "./trace.js";
import { nestOriented, extrudeShapes, inside, circle } from "./polygons.js";
import { keyPocket, artBase, magnetSpots as keyMagnetSpots, MAGNET_GAP } from "./beltkey.js";

// Narrower than this will not print: 0.35 mm with the 0.4 mm nozzle, 0.2 mm with the 0.2 mm nozzle.
const MIN_FEATURE = { "0.4": 0.35, "0.2": 0.2 };
const MAX_SIDE = 2048;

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
export function findBackground(rgba, w, h, removeBackground, notes) {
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
  bg.color = ref;
  const queue = border.filter((i) => bg[i] || near(i));
  for (const i of queue) bg[i] = 1;
  while (queue.length) {
    const i = queue.pop(), x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
      if (j >= 0 && j < w * h && !bg[j] && near(j)) { bg[j] = 1; queue.push(j); }
  }
  return bg;
}

/**
 * Squared distance from each cell to the nearest seed cell (seed[i] truthy), Euclidean (Felzenszwalb and
 * Huttenlocher's two-pass transform), so a slanted line measures the same as a straight one.
 */
function distance2(seed, w, h) {
  const INF = 1e12, out = new Float64Array(w * h), n = Math.max(w, h), f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const pass = (len) => {
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s;
      while ((s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])) <= z[k]) k--;
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) ** 2 + f[v[k]]; }
  };
  for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) f[y] = seed[y * w + x] ? 0 : INF; pass(h); for (let y = 0; y < h; y++) out[y * w + x] = d[y]; }
  for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) f[x] = out[y * w + x]; pass(w); for (let x = 0; x < w; x++) out[y * w + x] = d[x]; }
  return out;
}
/**
 * Where a mask is at least m cells wide: the parts a disk m cells across fits inside, measured round (a square
 * would call every slanted line too thin). depth: each cell's squared distance to the mask's edge.
 */
function widePart(mask, w, h, m) {
  const depth = distance2(mask.map((v) => (v ? 0 : 1)), w, h), rho = (m + 1) / 2;
  const centers = depth.map((d2) => (d2 > rho * rho ? 1 : 0)), reach = distance2(centers, w, h);
  return { wide: Uint8Array.from(mask, (v, i) => (v && reach[i] <= rho * rho ? 1 : 0)), depth };
}

/**
 * Lines and dots too thin to print (outlines on a small badge) are drawn thicker, to the thinnest printable width
 * (m cells), instead of being dropped; otherwise a figure loses its outline and melts into its background. A thin
 * line grows from its middle to just past that width (so it measures wide afterwards), into wide areas of other colors, never into another color's thin
 * line: where two thin lines touch, the darker wins (outlines).
 */
function thickenThin(labels, w, h, m, palette, everyColor = false) {
  const colors = palette.length, grown = new Array(colors).fill(0);
  if (m < 2) return grown;
  const area = new Array(colors).fill(0);
  labels.forEach((v) => { if (v >= 0) area[v]++; });
  const lum = palette.map(([R, G, B]) => 0.299 * R + 0.587 * G + 0.114 * B), all = area.reduce((x, y) => x + y, 0) || 1;
  const mean = lum.reduce((s, l, c) => s + (l * area[c]) / all, 0);
  // Darkest first: outlines are dark, and where a thin outline and a thin light line touch the outline keeps going.
  const order = [...area.keys()].sort((a, b) => lum[a] - lum[b]);
  const rank = new Array(colors); order.forEach((c, k) => { rank[c] = k; });
  const thin = new Uint8Array(w * h), grow = [];
  for (const c of order) {
    // Outlines are dark; light fuzz is dropped as before. everyColor: every color (gold lines on a black badge, and
    // the black seams inside its gold), so fine linework thickens instead of breaking up.
    if (!everyColor && lum[c] > mean - 40) continue;
    const mask = Uint8Array.from(labels, (v) => (v === c ? 1 : 0)), { wide, depth } = widePart(mask, w, h, m);
    // The middle of each thin stretch: cells at least as deep as their 8 neighbours.
    const ridge = new Uint8Array(w * h);
    let any = false;
    for (let i = 0; i < w * h; i++) {
      if (!mask[i] || wide[i]) continue;
      thin[i] = 1;
      const x = i % w, y = (i - x) / w, d = depth[i];
      let top = true;
      for (let dy = -1; dy <= 1 && top; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && depth[yy * w + xx] > d) { top = false; break; }
      }
      if (top) { ridge[i] = 1; any = true; }
    }
    if (any) grow.push([c, distance2(ridge, w, h)]);
  }
  const r2 = ((m + 1) / 2) ** 2, claimed = new Uint8Array(w * h);
  for (const [c, reach] of grow)
    for (let i = 0; i < w * h; i++) {
      const L = labels[i];
      if (reach[i] > r2 || L < 0 || L === c || claimed[i]) continue;
      if (thin[i] && rank[L] < rank[c]) continue; // a stronger color's thin line stays
      labels[i] = c; claimed[i] = 1; grown[c]++;
    }
  return grown;
}

/**
 * Each cell takes the color most of its (2k+1)² neighbourhood has (the background counted as a color too): the
 * ragged, pixel-stepped edges of a picture's soft or noisy outlines come out as clean curves, while anything wider
 * than about k cells keeps its shape.
 */
function majority(labels, w, h, colors, k) {
  const counts = [], ids = [-1, ...Array.from({ length: colors }, (_, c) => c)];
  for (const c of ids) {
    const m = new Uint16Array(w * h), tmp = new Uint16Array(w * h);
    for (let y = 0; y < h; y++) { let sum = 0; const row = y * w;
      for (let x = -k; x < w; x++) { if (x + k < w && (labels[row + x + k] < 0 ? -1 : labels[row + x + k]) === c) sum++; if (x - k - 1 >= 0 && (labels[row + x - k - 1] < 0 ? -1 : labels[row + x - k - 1]) === c) sum--; if (x >= 0) tmp[row + x] = sum; } }
    for (let x = 0; x < w; x++) { let sum = 0;
      for (let y = -k; y < h; y++) { if (y + k < h) sum += tmp[(y + k) * w + x]; if (y - k - 1 >= 0) sum -= tmp[(y - k - 1) * w + x]; if (y >= 0) m[y * w + x] = sum; } }
    counts.push(m);
  }
  for (let i = 0; i < w * h; i++) {
    let bc = labels[i] < 0 ? 0 : labels[i] + 1; // the cell's own color wins a tie
    for (let j = 0; j < ids.length; j++) if (counts[j][i] > counts[bc][i]) bc = j;
    if (bc === 0) { if (labels[i] >= 0) labels[i] = OUT; } else labels[i] = bc - 1;
  }
}

/** Removes features thinner than the nozzle can print; their cells join the nearest surviving color. */
function removeThin(labels, w, h, m, colors) {
  const lost = new Array(colors).fill(0), total = new Array(colors).fill(0);
  if (m < 2) return { lost, total };
  const removed = new Uint8Array(w * h);
  for (let c = 0; c < colors; c++) {
    const mask = Uint8Array.from(labels, (v) => (v === c ? 1 : 0));
    const kept = widePart(mask, w, h, m).wide;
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
/** Smoothed edges: a pixel between black and cream is a blend of the two, and may land on a third color that happens
 *  to be near the blend (a dark green), outlining every letter in it. A pixel that two neighboring colors explain
 *  better as a blend than its own color does goes to the nearer of those two. */
function unblend(labels, w, h, colorAt, colors) {
  const W = 2; // looks 2 cells each way, so a 2-cell soft edge still sees both sides
  for (let pass = 0; pass < 2; pass++) {
    const src = labels.slice();
    let changed = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const L = src[y * w + x];
        if (L < 0) continue;
        const near = new Set();
        for (let dy = -W; dy <= W; dy++) for (let dx = -W; dx <= W; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < w && yy < h) { const n = src[yy * w + xx]; if (n >= 0 && n !== L) near.add(n); }
        }
        if (near.size < 2) continue;
        const c = colorAt(x, y), own = distance(c, colors[L]);
        let best = -1, bestD = own;
        const list = [...near];
        for (let i = 0; i < list.length; i++)
          for (let j = i + 1; j < list.length; j++) {
            const A = colors[list[i]], B = colors[list[j]], ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
            const t = Math.max(0, Math.min(1, ((c[0] - A[0]) * ab[0] + (c[1] - A[1]) * ab[1] + (c[2] - A[2]) * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1)));
            const d = distance(c, [A[0] + t * ab[0], A[1] + t * ab[1], A[2] + t * ab[2]]);
            if (d < bestD) { bestD = d; best = t < 0.5 ? list[i] : list[j]; }
          }
        if (best >= 0) { labels[y * w + x] = best; changed++; }
      }
    if (!changed) return;
  }
}

/**
 * The soft edge where a removed background meets the artwork: a picture on black fades from black to the white rim
 * over a pixel or two, and those grays come out nearest a dark filament, so the rim gets dark specks standing up. A
 * cell within RIM cells of the background whose color is a blend of the background and the one color just inside it
 * takes that inside color. A real outline is wider than the band, so the color just inside is its own and it stays.
 */
function unblendRim(labels, w, h, colorAt, colors, bgColor) {
  const RIM = 2, d = new Uint8Array(w * h).fill(255), queue = [];
  for (let i = 0; i < w * h; i++) {
    if (labels[i] < 0) continue;
    const x = i % w;
    if (x === 0 || x === w - 1 || i < w || i >= w * (h - 1) || labels[i - 1] < 0 || labels[i + 1] < 0 || labels[i - w] < 0 || labels[i + w] < 0) { d[i] = 1; queue.push(i); }
  }
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q], x = i % w;
    if (d[i] > RIM) continue;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
      if (j >= 0 && j < w * h && labels[j] >= 0 && d[j] === 255) { d[j] = d[i] + 1; queue.push(j); }
  }
  const src = labels.slice(), R = RIM + 1;
  let changed = 0;
  for (let i = 0; i < w * h; i++) {
    if (d[i] > RIM) continue;
    const x = i % w, y = (i - x) / w, inside = new Set();
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const xx = x + dx, yy = y + dy, j = yy * w + xx;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && src[j] >= 0 && d[j] > RIM) inside.add(src[j]); // past the band (255: deeper still)
    }
    if (inside.size !== 1) continue;
    const [L] = inside;
    if (L === src[i]) continue;
    const c = colorAt(x, y), A = bgColor, B = colors[L], ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const t = Math.max(0, Math.min(1, ((c[0] - A[0]) * ab[0] + (c[1] - A[1]) * ab[1] + (c[2] - A[2]) * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1)));
    if (distance(c, [A[0] + t * ab[0], A[1] + t * ab[1], A[2] + t * ab[2]]) < distance(c, colors[src[i]])) { labels[i] = L; changed++; }
  }
  return changed;
}

/**
 * Specks: patches of a color smaller than minArea cells (stray soft-edge pixels: where navy meets gold the blend is
 * nearest the red). They take the color most of their border has, so they are never thickened into dots.
 */
function removeSpecks(labels, w, h, minArea) {
  const seen = new Uint8Array(w * h), stack = [], patch = [];
  for (let s = 0; s < w * h; s++) {
    const c = labels[s];
    if (c < 0 || seen[s]) continue;
    patch.length = 0; stack.push(s); seen[s] = 1;
    while (stack.length) {
      const i = stack.pop(); patch.push(i);
      const x = i % w, y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy, j = yy * w + xx;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && !seen[j] && labels[j] === c) { seen[j] = 1; stack.push(j); }
      }
    }
    if (patch.length >= minArea) continue;
    const votes = new Map();
    for (const i of patch) {
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
        if (j >= 0 && j < w * h && labels[j] !== c && labels[j] >= 0) votes.set(labels[j], (votes.get(labels[j]) || 0) + 1);
    }
    if (!votes.size) continue; // a speck alone in the background stays for removeThin
    const to = [...votes].sort((a, b) => b[1] - a[1])[0][0];
    for (const i of patch) labels[i] = to;
  }
}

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

/**
 * Smoothed outlines round off the outermost corners by a fraction of a cell; stretch the piece back so it is
 * exactly as wide and tall as its cells (the width asked for).
 */
function keepSize(parts, labels, w, h, cell) {
  let x0 = w, x1 = -1, y0 = h, y1 = -1;
  for (let i = 0; i < w * h; i++) if (labels[i] !== OUT) { const x = i % w, y = (i - x) / w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return;
  const want = [[x0 * cell, (x1 + 1) * cell], [(h - y1 - 1) * cell, (h - y0) * cell]], b = bounds(parts);
  for (const k of [0, 1]) {
    const has = [b.min[k], b.max[k]], f = (want[k][1] - want[k][0]) / (has[1] - has[0]);
    if (!(Math.abs(f - 1) > 1e-9 && Math.abs(f - 1) < 0.05)) continue;
    for (const p of parts) for (let i = k; i < p.positions.length; i += 3) p.positions[i] = want[k][0] + (p.positions[i] - has[0]) * f;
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
  style: '"flat" (all colors level, flat top), "raised" (the background/body color stays low, other colors stand up by colorMm), "auto" (the key parts stand out: lines and lettering most, the subject less, the background level) or "custom" (each color at its own height, from heights)',
  heights: 'with style "custom": {"#rrggbb": mm} how far each color stands above (+) or sinks below (-) the top; at most colorMm - 0.4 down',
  faceDown: "true to print the picture face down on the bed (a smooth face from the plate); only for a flat top",
  backing: '"outline" (follows the artwork), "circle", "rounded" (rounded rectangle) or "rect"',
  marginMm: "border around the artwork when backing is not outline, 0-30",
  holeDia: "hang hole in mm, 0 = none (4 for a keyring, 5 for an ornament hook or ribbon)",
  hang: '"tab" (a loop sticking out above the shape, so the art is not cut; best for ornaments) or "inside" (a hole punched through the shape)',
  holeX: "moves the hang hole left (negative) or right (positive) of the center, in mm; 0 = centered",
  magnetDia: "magnet pocket diameter in mm, 0 = none",
  magnetDepth: "magnet pocket depth in mm",
  magnetCount: "how many magnet pockets, 1-6, spread evenly (2 or more hold larger pieces straight)",
  colors: "maximum colors, 1-4",
  nozzle: '"0.4" or "0.2": the nozzle it will print with; 0.2 keeps detail down to 0.2 mm instead of 0.35',
  beltKey: "true to cut a Belt maker key pocket in the back, centred, so the piece sits centred and straight on a belt plate's key",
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
    style: ["raised", "auto", "custom"].includes(opts.style) ? opts.style : "flat",
    heights: Object.fromEntries(Object.entries(opts.heights && typeof opts.heights === "object" ? opts.heights : {})
      .filter(([k, v]) => /^#[0-9a-f]{6}$/i.test(k) && Number.isFinite(+v)).map(([k, v]) => [k.toLowerCase(), Math.min(10, Math.max(-5, +v))])),
    faceDown: opts.faceDown === true || opts.faceDown === "true",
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
    beltKey: opts.beltKey === true || opts.beltKey === "true",
    nozzle: String(opts.nozzle) === "0.2" ? "0.2" : "0.4",
    // A belt piece held by magnets: {dia, thick} of the user's magnets; sides false keeps to the one in the key.
    beltMagnet: opts.beltMagnet && +opts.beltMagnet.dia > 0 && +opts.beltMagnet.thick > 0 ? { dia: +opts.beltMagnet.dia, thick: +opts.beltMagnet.thick } : null,
    beltMagnetCount: +opts.beltMagnetCount === 4 ? 4 : 2,
    // The most any color stands out (Key parts stand out): a belt keeps its art low.
    liftMax: clamp(opts.liftMax, 0, 3, 3),
    thickenAll: opts.thickenAll === true,
    smoothMm: clamp(opts.smoothMm, 0, 1, 0),
  };
}

export function buildRelief(image, input) {
  const opts = reliefParams(input);
  const { width: W0, height: H0 } = image;
  const rgba = Buffer.from(image.rgba, "base64");
  if (!(W0 > 1 && H0 > 1 && W0 <= MAX_SIDE && H0 <= MAX_SIDE) || rgba.length !== W0 * H0 * 4) throw new Error(`bad image data (max ${MAX_SIDE} × ${MAX_SIDE})`);
  const { widthMm, colorMm, backing, marginMm, holeDia, hang, holeX } = opts;
  let { baseMm, magnetDia, magnetDepth } = opts;
  const notes = [];
  // A belt art piece: the key pocket takes the middle of the back, so no magnets, and the back is thick enough.
  if (opts.beltKey) {
    if (magnetDia > 0) notes.push({ level: "warn", text: "No magnet pockets: the belt key pocket takes the back" });
    magnetDia = 0;
    const need = +artBase(opts.beltMagnet).toFixed(1);
    if (baseMm < need) { notes.push({ level: "ok", text: `Base made ${need} mm thick (was ${baseMm}) so plastic covers the belt key pocket${opts.beltMagnet ? " and the magnets" : ""}` }); baseMm = need; }
  }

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
  // Each of the picture's own colors goes wholly to one filament. A shade about halfway between two filaments
  // (skin between gold and white) would otherwise split pixel by pixel into speckles of both.
  const fine = palette(pixels, opts.colors + 4), toFilament = fine.map((c) => nearest(c, colors));
  pixels.forEach((p, i) => { art[at[i]] = toFilament[nearest(p, fine)]; });
  unblend(art, aw, ah, (x, y) => { const i = ((y + y0) * W0 + x + x0) * 4; return [rgba[i], rgba[i + 1], rgba[i + 2]]; }, colors);
  if (bg.color) unblendRim(art, aw, ah, (x, y) => { const i = ((y + y0) * W0 + x + x0) * 4; return [rgba[i], rgba[i + 1], rgba[i + 2]]; }, colors, bg.color);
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
  if (cell * h > BED.y - 6 || cell * w > BED.x) throw new Error("the model is too big for the bed at this width; reduce the width");
  let hole = null; // its center, in cells
  if (holeDia > 0 && hang === "inside") hole = punchHole(labels, w, h, cell, holeDia, holeX, notes);

  const MIN_FEATURE_MM = MIN_FEATURE[opts.nozzle];
  const m = MIN_FEATURE_MM / cell; // the thinnest printable line, in cells
  // Soft-edge colors go first, so only real lines are thickened; thin lines are thickened before the edges are
  // smoothed, which would otherwise wear them away.
  removeFringes(labels, w, h, colors.length);
  removeSpecks(labels, w, h, (m * m) / 2);
  const grown = thickenThin(labels, w, h, m, colors, opts.thickenAll);
  if (opts.smoothMm > 0) majority(labels, w, h, colors.length, Math.max(1, Math.round(opts.smoothMm / cell)));
  // Whatever is still well under the nozzle's line (the weaker of two thin lines that touched) goes.
  const { lost, total } = removeThin(labels, w, h, m * 0.75, colors.length);
  removeFringes(labels, w, h, colors.length);
  removeDiagonals(labels, w, h);
  if (grown.some((n) => n > 0)) notes.push({ level: "ok", text: `Lines thinner than ${MIN_FEATURE_MM} mm were drawn thicker so they print; at this size fine detail is simplified` });
  lost.forEach((n, c) => {
    if (total[c] && n / total[c] > 0.25)
      notes.push({ level: "warn", text: `${Math.round((100 * n) / total[c])}% of the ${hex(colors[c])} detail is thinner than ${MIN_FEATURE_MM} mm and was dropped; make it bigger` });
  });

  // The loop goes on after the clean-up, so it takes the cleaned edge color (the fringe of a picture can differ).
  if (holeDia > 0 && hang === "tab") {
    ({ labels, h, hole } = addLoop(labels, w, h, cell, holeDia, holeX, colors.length, notes));
    if (cell * h > BED.y - 6) throw new Error("the model is too big for the bed with the hang loop; reduce the width");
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

  // The pocket never goes through: at least 1 mm (5 layers) of plastic stays above the magnet.
  if (magnetDia > 0 && magnetDepth > 0 && baseMm < magnetDepth + MAGNET_ROOF) {
    notes.push({ level: "ok", text: `Base made ${+(magnetDepth + MAGNET_ROOF).toFixed(1)} mm thick (was ${baseMm}) so ${MAGNET_ROOF} mm of plastic covers the ${magnetDepth} mm deep magnet pocket` });
    baseMm = magnetDepth + MAGNET_ROOF;
  }
  const { lift, heights } = colorHeights(opts, labels, w, h, colors, count, colorMm, notes);
  let faceDown = opts.faceDown;
  if (faceDown && (raised || lift.some((v) => v))) {
    notes.push({ level: "warn", text: "Printed face up: face down needs a flat top, and this one has colors at different heights" });
    faceDown = false;
  }
  const settings = { colors, count, cell, raised, bodyColor, baseMm, colorMm, lift, magnetDia, magnetDepth, magnetCount: opts.magnetCount, size: [w * cell, h * cell] };

  // Each border may move up to the tolerance; below half a cell, two borders one cell apart cannot cross.
  // If something still goes wrong, the exact pixel outline is always valid.
  const before = notes.length;
  for (const tolerance of [0.45, 0]) {
    notes.length = before;
    const parts = solids(traceBorders(labels, w, h, tolerance), settings, notes);
    if (tolerance === 0 || parts.every((p) => openEdges(p) === 0)) {
      assignFilaments(parts);
      keepSize(parts, labels, w, h, cell);
      // Where the hang hole is once seated, for the viewer's drag handle (cells → mm, y up as in traceBorders).
      const pre = bounds(parts);
      seat(parts);
      let beltSpots = [];
      if (opts.beltKey) {
        // Centred on the piece (seat put its middle at 0, 0); wide side down, as the plate's key.
        // Magnets beside the key too when the piece is wide enough to hold them with plastic all round.
        const m = opts.beltMagnet;
        beltSpots = m ? keyMagnetSpots(m, pre.max[0] - pre.min[0], pre.max[1] - pre.min[1], opts.beltMagnetCount) : [];
        if (m && !beltSpots.length) notes.push({ level: "warn", text: "Too small for magnets beside its key: glue this piece on" });
        const k = keyPocket(parts[0], 0, 0, m, beltSpots);
        parts[0] = k.mesh;
        const n = beltSpots.length;
        notes.push(k.inside
          ? { level: "ok", text: n ? `Belt key pocket in the back, centred, with ${n} magnet pockets (${m.dia} × ${m.thick} mm) beside it: it pops off and back on` : `Belt key pocket in the back, centred: the piece drops onto a belt plate's key the right way up. Glue it` }
          : { level: "warn", text: "The belt key pocket runs off the piece or into a gap: give it a backing shape or make it bigger" });
      }
      let holeAt = hole && [+(hole.cx * cell - (pre.min[0] + pre.max[0]) / 2).toFixed(2), +((h - hole.cy) * cell - (pre.min[1] + pre.max[1]) / 2).toFixed(2), +(pre.max[2] - pre.min[2]).toFixed(2)];
      if (faceDown) {
        // Turned over about the Y axis (a rotation, so the art reads the right way round from below): x → -x, z → top - z.
        const top = pre.max[2] - pre.min[2];
        for (const p of parts) for (let i = 0; i < p.positions.length; i += 3) { p.positions[i] = +(-p.positions[i]).toFixed(5); p.positions[i + 2] = +(top - p.positions[i + 2]).toFixed(5); }
        if (holeAt) holeAt = [-holeAt[0], holeAt[1], holeAt[2]];
        notes.push({ level: "ok", text: "Printed face down: the picture is on the bed for a smooth face (glossy on a smooth plate, textured on a textured one); the 3D view shows its back" });
      }
      return { parts, params: { ...opts, heights, faceDown, ...(holeAt && { holeAt }), ...(opts.beltKey && { beltSpots }) }, checks: [...checkPrintability(parts), ...notes] };
    }
  }
}

/** How far each color's top sits above (+) or below (-) the color layer's top. "auto" finds the key parts: the
 *  biggest color is the background and stays level; the most line-like of the rest (outlines, lettering) stands
 *  1 mm proud, the others (the subject's fills) 0.6 mm. "custom" takes the user's numbers. Keyed by color, so a rebuild
 *  keeps them while the colors stay the same. */
const MIN_COLOR_MM = 0.4;
function colorHeights(opts, labels, w, h, colors, count, colorMm, notes) {
  const keys = colors.map((c) => hex(c).toLowerCase());
  let lift = colors.map(() => 0);
  if (opts.style === "auto") {
    const edge = colors.map(() => 0);
    for (let i = 0; i < w * h; i++) {
      const c = labels[i]; if (c < 0) continue;
      const x = i % w, y = (i - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || labels[i - 1] !== c || labels[i + 1] !== c || labels[i - w] !== c || labels[i + w] !== c) edge[c]++;
    }
    const bg = count.indexOf(Math.max(...count));
    // The most line-like of the rest (the largest share of its cells on an edge) is the lines and lettering.
    const share = colors.map((_, c) => (c === bg || !count[c] ? -1 : edge[c] / count[c])), lines = share.indexOf(Math.max(...share));
    lift = colors.map((_, c) => (c === bg || !count[c] ? 0 : c === lines ? 1 : 0.6));
    const names = (v) => keys.filter((_, c) => count[c] && lift[c] === v).join(", ");
    notes.push({ level: "ok", text: `Key parts stand out: ${[names(1) && `${names(1)} (lines and detail) 1 mm`, names(0.6) && `${names(0.6)} 0.6 mm`, `${keys[bg]} (background) level`].filter(Boolean).join("; ")}. Change any in Edit → Settings` });
  } else if (opts.style === "custom") {
    lift = keys.map((k) => opts.heights[k] || 0);
  }
  // Kept low (liftMax), the key parts keep their order: everything scales down together.
  const top = Math.max(0, ...lift);
  if (top > (opts.liftMax ?? 3)) lift = lift.map((v) => (v > 0 ? +((v * opts.liftMax) / top).toFixed(2) : v));
  // A color can sink only into its own layer, keeping 0.4 mm of it.
  lift = lift.map((v, c) => {
    if (v >= MIN_COLOR_MM - colorMm) return v;
    notes.push({ level: "warn", text: `${keys[c]} can sink at most ${+(colorMm - MIN_COLOR_MM).toFixed(1)} mm with a ${colorMm} mm color layer; make the color layer thicker to sink it deeper` });
    return +(MIN_COLOR_MM - colorMm).toFixed(2);
  });
  const style = opts.style === "auto" || opts.style === "custom";
  return { lift, heights: style ? Object.fromEntries(keys.map((k, c) => [k, lift[c]]).filter((_, c) => count[c])) : {} };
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
  return { labels: out, h: h + pad, hole: { cx, cy } };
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
    return { cx, cy };
  }
  throw new Error("no room for the hang hole; use a backing shape or a smaller hole");
}

/** Where n magnet pockets go, for any outline (a disc, a rectangle, the shape of Texas). The shape is split into n
 *  equal-area regions (k-means on points filling it) and each magnet sits at the middle of its region, so they share
 *  the load evenly and stay off the edges. Every pocket keeps a wall of plastic to the edge, to holes (a hang hole
 *  included) and to the next pocket; 3 mm when it fits, never under 1.5 mm. Returns the centers and the clearances. */
const MAGNET_WALL = 1.5, MAGNET_WALL_GOOD = 3, MAGNET_ROOF = 1;
export function magnetSpots(outline, n, r) {
  const loops = outline.flatMap((s) => [s.outer, ...s.holes]);
  const xs = loops.flat().map((p) => p[0]), ys = loops.flat().map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const isIn = (p) => outline.some((s) => inside(p, s.outer) && !s.holes.some((h) => inside(p, h)));
  const step = Math.max(0.2, Math.sqrt(((x1 - x0) * (y1 - y0)) / 4000));
  const pts = [];
  for (let y = y0 + step / 2; y < y1; y += step) for (let x = x0 + step / 2; x < x1; x += step) if (isIn([x, y])) pts.push([x, y]);
  if (!pts.length) throw new Error("the shape is empty");
  // Distance from a point to the nearest edge or hole.
  const segs = loops.flatMap((l) => l.map((p, i) => [p, l[(i + 1) % l.length]]));
  const clearance = ([x, y]) => {
    let d = Infinity;
    for (const [[ax, ay], [bx, by]] of segs) {
      const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      d = Math.min(d, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
    return d;
  };
  const clear = pts.map(clearance);
  // 1. Equal-area regions (k-means over the whole shape): where the magnets would share the load evenly.
  const mid = [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
  const ring = 0.4 * Math.sqrt((pts.length * step * step) / Math.PI), start = n === 2 ? 0 : n === 4 ? Math.PI / 4 : Math.PI / 2;
  let targets = n === 1 ? [mid] : Array.from({ length: n }, (_, i) => [mid[0] + ring * Math.cos(start + (2 * Math.PI * i) / n), mid[1] + ring * Math.sin(start + (2 * Math.PI * i) / n)]);
  for (let it = 0; it < 60 && n > 1; it++) {
    const sum = targets.map(() => [0, 0, 0]);
    for (const p of pts) {
      let k = 0, best = Infinity;
      targets.forEach((c, j) => { const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2; if (d < best) { best = d; k = j; } });
      sum[k][0] += p[0]; sum[k][1] += p[1]; sum[k][2]++;
    }
    targets = sum.map(([sx, sy, c], j) => (c ? [sx / c, sy / c] : targets[j]));
  }
  // 2. Even spacing: move each magnet to where its smallest gap (to the edge or to another magnet) is largest, so
  //    the gaps come out equal. Ties go to the spot nearest its region's middle, which keeps symmetric shapes symmetric.
  const place = (wall) => {
    const room = pts.map((p, i) => [p, clear[i]]).filter(([, c]) => c >= r + wall);
    if (room.length < n) return null;
    const pos = [];
    for (const t of targets) {
      let best = null, bestD = Infinity;
      for (const [p] of room) { const d = Math.hypot(p[0] - t[0], p[1] - t[1]); if (d < bestD && pos.every((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) >= 2 * r + wall)) { bestD = d; best = p; } }
      if (!best) return null;
      pos.push(best);
    }
    const score = (i, p, c) => {
      let g = c - r;
      for (let j = 0; j < n; j++) if (j !== i) { const d = Math.hypot(p[0] - pos[j][0], p[1] - pos[j][1]) - 2 * r; if (d < wall) return -Infinity; g = Math.min(g, d); }
      return g - 0.05 * Math.hypot(p[0] - targets[i][0], p[1] - targets[i][1]);
    };
    for (let round = 0; round < 12; round++)
      for (let i = 0; i < n; i++) {
        let best = pos[i], bestS = score(i, pos[i], clearance(pos[i]));
        for (const [p, c] of room) { const sc = score(i, p, c); if (sc > bestS) { bestS = sc; best = p; } }
        pos[i] = best;
      }
    // Fine-tune off the sample grid.
    for (let i = 0; i < n; i++)
      for (let d = step / 2; d > 0.05; d /= 2) {
        let moved = true;
        while (moved) {
          moved = false;
          const now = score(i, pos[i], clearance(pos[i]));
          for (const [dx, dy] of [[d, 0], [-d, 0], [0, d], [0, -d]]) {
            const p = [pos[i][0] + dx, pos[i][1] + dy], c = clearance(p);
            if (isIn(p) && c >= r + wall && score(i, p, c) > now + 1e-6) { pos[i] = p; moved = true; break; }
          }
        }
      }
    return pos;
  };
  // The smallest gap of a layout (edge or neighbor), or -1 if it breaks a wall.
  const gapOf = (pos, wall) => {
    let g = Infinity;
    for (let i = 0; i < pos.length; i++) {
      if (!isIn(pos[i])) return -1;
      const c = clearance(pos[i]) - r; if (c < wall) return -1; g = Math.min(g, c);
      for (let j = i + 1; j < pos.length; j++) { const d = Math.hypot(pos[i][0] - pos[j][0], pos[i][1] - pos[j][1]) - 2 * r; if (d < wall) return -1; g = Math.min(g, d); }
    }
    return g;
  };
  // 3. A tidy layout when one does nearly as well: a row, a column, a grid, a ring, or the regions' own pattern,
  //    centered and stretched across and down until its gaps are as even as they get.
  const patterns = (() => {
    const c = [targets.reduce((a, p) => a + p[0], 0) / n, targets.reduce((a, p) => a + p[1], 0) / n];
    const line = (k) => Array.from({ length: k }, (_, i) => (k === 1 ? 0 : -1 + (2 * i) / (k - 1)));
    const grid = (cols, rows) => line(rows).flatMap((y) => line(cols).map((x) => [x, y]));
    const ringOf = (turn) => Array.from({ length: n }, (_, i) => [Math.cos(turn + (2 * Math.PI * i) / n), Math.sin(turn + (2 * Math.PI * i) / n)]);
    const list = [line(n).map((x) => [x, 0]), line(n).map((y) => [0, y]), ringOf(Math.PI / 2), ringOf(-Math.PI / 2), ringOf(0)];
    if (n === 4) list.push(grid(2, 2));
    if (n === 6) list.push(grid(3, 2), grid(2, 3));
    return [...list.map((ps) => ({ at: mid, ps })), { at: c, ps: targets.map(([x, y]) => [x - c[0], y - c[1]]) }];
  })();
  const tidy = (wall) => {
    let best = null, bestG = -1;
    const size = Math.max(...pts.map((p) => Math.hypot(p[0] - mid[0], p[1] - mid[1])));
    for (const { at, ps } of patterns) {
      const span = Math.max(1e-6, ...ps.map(([x, y]) => Math.hypot(x, y)));
      const try_ = (sx, sy) => { const pos = ps.map(([x, y]) => [at[0] + sx * x, at[1] + sy * y]), g = gapOf(pos, wall); if (g > bestG) { bestG = g; best = pos; return true; } return false; };
      let bx = 0, by = 0;
      for (let i = 1; i <= 24; i++) for (let j = 1; j <= 24; j++) { const sx = (size / span) * (i / 24), sy = (size / span) * (j / 24); if (try_(sx, sy)) { bx = sx; by = sy; } }
      for (let d = size / span / 48; d > 0.02; d /= 2) for (const [dx, dy] of [[d, 0], [-d, 0], [0, d], [0, -d]]) if (try_(bx + dx, by + dy)) { bx += dx; by += dy; }
    }
    if (n === 1 && gapOf([mid], wall) >= 0) return { pos: [mid], gap: gapOf([mid], wall) };
    return best && { pos: best, gap: bestG };
  };
  let spots = null;
  for (const wall of [MAGNET_WALL_GOOD, MAGNET_WALL]) {
    const free = place(wall), neat = tidy(wall);
    const freeGap = free ? gapOf(free, wall) : -1;
    spots = neat && neat.gap >= 0.8 * freeGap ? neat.pos : free;
    if (spots) break;
  }
  if (!spots) throw new Error(n === 1 ? "the magnet doesn't fit inside the shape; make it bigger or use a smaller magnet" : `${n} magnets don't fit inside the shape at this size; use fewer magnets or make it bigger`);
  const edge = Math.min(...spots.map((p) => clearance(p))) - r;
  const apart = n > 1 ? Math.min(...spots.flatMap((p, i) => spots.slice(i + 1).map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])))) - 2 * r : Infinity;
  return { spots, edge, apart };
}

function solids(borders, { colors, count, cell, raised, bodyColor, baseMm, colorMm, lift, magnetDia, magnetDepth, magnetCount = 1 }, notes) {
  const toMm = (loops) => loops.map((l) => l.map(([x, y]) => [+(x * cell).toFixed(4), +(y * cell).toFixed(4)]));
  const outline = nestOriented(toMm(borders.loops((a, b) => (a !== OUT && b === OUT ? 1 : a === OUT && b !== OUT ? -1 : 0))));

  const parts = [];
  const body = { positions: [], triangles: [] };
  if (magnetDia > 0 && magnetDepth > 0) {
    const r = (magnetDia + MAGNET_GAP) / 2, { spots, edge, apart } = magnetSpots(outline, magnetCount, r);
    const pockets = new Map(); // shape → its pockets
    for (const [x, y] of spots) {
      const host = outline.find((s) => inside([x, y], s.outer) && !s.holes.some((hole) => inside([x, y], hole)));
      pockets.set(host, [...(pockets.get(host) || []), circle(x, y, r, 72)]);
    }
    extrudeShapes(outline.map((s) => (pockets.has(s) ? { outer: s.outer, holes: [...s.holes, ...pockets.get(s)] } : s)), 0, magnetDepth, body);
    extrudeShapes(outline, magnetDepth, baseMm, body);
    const n = spots.length;
    notes.push({ level: "ok", text: `${n === 1 ? "Magnet pocket" : `${n} magnet pockets`} ${(magnetDia + MAGNET_GAP).toFixed(1)} mm wide, ${magnetDepth} mm deep in the back, ${edge.toFixed(1)} mm or more from the edge${n > 1 ? ` and ${apart.toFixed(1)} mm or more apart` : ""}, with ${(baseMm - magnetDepth).toFixed(1)} mm of plastic above; glue the magnet${n > 1 ? "s" : ""} in` });
  } else extrudeShapes(outline, 0, baseMm, body);
  parts.push({ name: "body", color: hex(colors[bodyColor]), ...body });

  colors.forEach((c, label) => {
    if (!count[label] || (raised && label === bodyColor)) return;
    const shapes = nestOriented(toMm(borders.loops((a, b) => (a === label ? 1 : b === label ? -1 : 0))));
    const mesh = extrudeShapes(shapes, baseMm, baseMm + colorMm + (lift[label] || 0));
    if (mesh.triangles.length) parts.push({ name: `color-${parts.length}`, color: hex(c), ...mesh });
  });
  return parts;
}

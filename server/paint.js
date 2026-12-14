// Color for sculpted figures: read the colors a service baked into its model (texture or vertex colors),
// reduce them to the few the AMS can print, and paint them onto the printable mesh triangle by triangle.
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { readFileSync } from "node:fs";
import webpDecoder from "@jsquash/webp/codec/dec/webp_dec.js";

// WebP (TRELLIS.2 textures): Google's libwebp compiled to WebAssembly, loaded once.
const webp = await webpDecoder({ wasmBinary: readFileSync(new URL("../node_modules/@jsquash/webp/codec/dec/webp_dec.wasm", import.meta.url)), locateFile: () => "" });

// ---------- reading colors ----------

/** Decodes a PNG, JPEG or WebP texture to { width, height, data: RGBA bytes }, or null if the format is unknown. */
export function decodeImage(bytes, mime = "") {
  const b = Buffer.from(bytes);
  if (/png/.test(mime) || b.readUInt32BE(0) === 0x89504e47) return PNG.sync.read(b);
  if (/jpe?g/.test(mime) || (b[0] === 0xff && b[1] === 0xd8)) return jpeg.decode(b, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024 });
  if (/webp/.test(mime) || (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP")) {
    const r = webp.decode(b);
    return r ? { width: r.width, height: r.height, data: r.data } : null;
  }
  return null;
}

/** Color of a texture at a glTF UV (origin top left, repeating). */
export function sample(img, u, v) {
  const x = ((Math.floor((u - Math.floor(u)) * img.width) % img.width) + img.width) % img.width;
  const y = ((Math.floor((v - Math.floor(v)) * img.height) % img.height) + img.height) % img.height;
  const o = (y * img.width + x) * 4;
  return [img.data[o], img.data[o + 1], img.data[o + 2]];
}

// ---------- nearest-point lookups ----------

/** A uniform grid over points (flat xyz array) for nearest-neighbour queries. */
export function pointGrid(P, cell) {
  const map = new Map();
  const key = (x, y, z) => ((Math.floor(x / cell) * 73856093) ^ (Math.floor(y / cell) * 19349663) ^ (Math.floor(z / cell) * 83492791)) | 0;
  for (let i = 0; i < P.length / 3; i++) {
    const k = key(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
    const list = map.get(k);
    if (list) list.push(i); else map.set(k, [i]);
  }
  /** Index of the nearest point within `reach` cells, or -1. */
  return function nearest(x, y, z, reach = 1) {
    let best = -1, bd = Infinity;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    for (let r = 1; r <= reach && best < 0; r++)
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (let k = -r; k <= r; k++) {
        const list = map.get((((cx + i) * 73856093) ^ ((cy + j) * 19349663) ^ ((cz + k) * 83492791)) | 0);
        if (!list) continue;
        for (const p of list) {
          const d = (P[p * 3] - x) ** 2 + (P[p * 3 + 1] - y) ** 2 + (P[p * 3 + 2] - z) ** 2;
          if (d < bd) { bd = d; best = p; }
        }
      }
    return best;
  };
}

// ---------- reducing to a few printable colors ----------

const toLinear = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
function lab([r, g, b]) {
  const [R, G, B] = [r, g, b].map(toLinear);
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = f(0.2126 * R + 0.7152 * G + 0.0722 * B), z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const dist2w = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
/** Where a color sits once light and shadow are discounted: lightness counts for little, and colorfulness is
 *  partly normalised by lightness (shadows in renders go duller, in photos often richer; this sits between). */
// Greys, blacks and whites differ only in lightness, so it counts for more the less colorful a color is.
// Near black, hue is noise: very dark pixels all read as black, and black sits well apart from any shadow.
const paintOf = ([L, a, b]) => { const k = Math.sqrt(50 / Math.max(L, 20)) * Math.min(1, L / 30), wL = 0.25 + 0.5 * Math.max(0, 1 - Math.hypot(a, b) / 30); return [wL * L - 25 * Math.max(0, 1 - L / 35), a * k, b * k]; };
const hex = (rgb) => "#" + rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");

function triangleArea(P, T, t) {
  const [a, b, c] = [T[t * 3] * 3, T[t * 3 + 1] * 3, T[t * 3 + 2] * 3];
  const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], w = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
  return Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2;
}

/** Triangles that share an edge, as a list per triangle. */
function neighbours(T) {
  const edge = new Map(), adj = Array.from({ length: T.length / 3 }, () => []);
  for (let t = 0; t < T.length / 3; t++)
    for (let k = 0; k < 3; k++) {
      const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)], key = a < b ? `${a},${b}` : `${b},${a}`;
      const o = edge.get(key);
      if (o === undefined) edge.set(key, t); else { adj[t].push(o); adj[o].push(t); }
    }
  return adj;
}

/**
 * Paints a printable mesh from per-triangle colors.
 * colors: [r,g,b] per triangle. Returns { paint: slot per triangle (1-based, slot 1 the largest area), palette: { slot: "#rrggbb" } }.
 * Regions smaller than minArea mm² are merged into their surroundings so the printer is not asked for specks.
 */
const nearestCentre = (c, centres) => { let k = 0, d = Infinity; centres.forEach((m, i) => { const e = dist2w(c, m); if (e < d) { d = e; k = i; } }); return [k, d]; };
/** Weighted samples (c in paintOf space, w) binned into a few thousand points so clustering stays fast. */
function binned(feats, weights) {
  const bins = new Map();
  feats.forEach((c, t) => {
    const k = c.map((v) => Math.round(v / 4)).join(",");
    const b = bins.get(k) || bins.set(k, { c: [0, 0, 0], w: 0 }).get(k);
    for (let i = 0; i < 3; i++) b.c[i] += c[i] * weights[t];
    b.w += weights[t];
  });
  return [...bins.values()].map((b) => ({ c: b.c.map((v) => v / b.w), w: b.w }));
}
function lloyd(pts, centres, rounds = 20) {
  for (let it = 0; it < rounds; it++) {
    const sum = centres.map(() => [0, 0, 0, 0]);
    for (const p of pts) { const [k] = nearestCentre(p.c, centres); for (let i = 0; i < 3; i++) sum[k][i] += p.c[i] * p.w; sum[k][3] += p.w; }
    sum.forEach((s, i) => { if (s[3]) centres[i] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; });
  }
  return centres;
}
// Colors closer than SAME (after discounting shading, see paintOf) are one paint.
const SAME = 20 ** 2, NEAR = 10;

/** A color that sits between two chosen paints is their blend, not a paint of its own: soft edges where orange meets
 *  white, or shading, read as a light brown that is in neither the photo nor the object. */
function isBlend(c, centres) {
  for (let i = 0; i < centres.length; i++) for (let j = i + 1; j < centres.length; j++) {
    const a = centres[i], b = centres[j], ab = [0, 1, 2].map((k) => b[k] - a[k]), len = ab.reduce((s, v) => s + v * v, 0);
    if (!len) continue;
    const t = [0, 1, 2].reduce((s, k) => s + (c[k] - a[k]) * ab[k], 0) / len;
    if (t < 0.1 || t > 0.9) continue;
    if (dist2w(c, [0, 1, 2].map((k) => a[k] + ab[k] * t)) < 0.5 * SAME) return true;
  }
  return false;
}

/** The distinct paints among binned points, at most `count`: centres in paintOf space. */
function findPaints(pts, count) {
  const total = pts.reduce((s, p) => s + p.w, 0);
  // A color's support is the area painted close to it, so a feature spread over many shades (a nose in shadow) counts.
  const cellOf = (c) => c.map((v) => Math.floor(v / NEAR));
  const grid = new Map();
  for (const p of pts) { const k = cellOf(p.c).join(","); (grid.get(k) || grid.set(k, []).get(k)).push(p); }
  for (const p of pts) {
    const [x, y, z] = cellOf(p.c);
    p.support = 0;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++)
      for (const q of grid.get(`${x + i},${y + j},${z + k}`) || []) if (dist2w(p.c, q.c) < NEAR ** 2) p.support += q.w;
  }
  const pool = pts.filter((p) => p.support > total * 0.003);
  // Start from the commonest color; add the color least like any chosen yet (weighted, so noise loses), refine,
  // merge look-alikes, and repeat while there are slots and genuinely different colors left.
  let centres = [(pool.length ? pool : pts).reduce((a, b) => (b.support > a.support ? b : a)).c];
  for (let round = 0; round < 10 && centres.length < count; round++) {
    let best = null, bs = 0;
    for (const p of pool) { const [, d] = nearestCentre(p.c, centres); if (d > SAME && d * Math.sqrt(p.support) > bs && !isBlend(p.c, centres)) { bs = d * Math.sqrt(p.support); best = p; } }
    if (!best) break;
    centres = lloyd(pts, [...centres, best.c]);
    for (let i = 0; i < centres.length; i++)
      for (let j = centres.length - 1; j > i; j--) if (dist2w(centres[i], centres[j]) < SAME) centres.splice(j, 1);
  }
  return centres;
}

/**
 * The paints in the user's photos: the object is separated from its plain background, then its colors are
 * clustered like the model's. Returns up to `count` paints [{ c (paintOf space), rgb: "#rrggbb", share }], commonest first, then most distinct.
 * images: [{ mediaType, data (base64) }].
 */
export function photoPaints(images, count = 6) {
  const feats = [], rgbs = [];
  for (const img of images) {
    let pic;
    try { pic = decodeImage(Buffer.from(img.data, "base64"), img.mediaType); } catch { pic = null; }
    if (!pic) continue;
    const step = Math.max(1, Math.round(Math.max(pic.width, pic.height) / 240)), w = Math.floor(pic.width / step), h = Math.floor(pic.height / step);
    const rgb = [], f = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const o = (y * step * pic.width + x * step) * 4, c = [pic.data[o], pic.data[o + 1], pic.data[o + 2]];
      rgb.push(c); f.push(paintOf(lab(c)));
    }
    // Background: grow inwards from the border through pixels like their neighbour and like the border itself
    // (soft shadows included, a white object on a white backdrop not swallowed).
    const border = [];
    for (let x = 0; x < w; x++) border.push(f[x], f[(h - 1) * w + x]);
    const ref = [0, 1, 2].map((k) => border.map((c) => c[k]).sort((p, q) => p - q)[border.length >> 1]);
    const bg = new Uint8Array(w * h), queue = [];
    for (let x = 0; x < w; x++) queue.push(x, (h - 1) * w + x);
    for (let y = 0; y < h; y++) queue.push(y * w, y * w + w - 1);
    for (const i of queue) bg[i] = 1;
    while (queue.length) {
      const i = queue.pop(), x = i % w, y = (i - x) / w;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy, j = ny * w + nx;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || bg[j]) continue;
        if (dist2w(f[i], f[j]) < 4 ** 2 && dist2w(f[j], ref) < 8 ** 2) { bg[j] = 1; queue.push(j); }
      }
    }
    for (let i = 0; i < w * h; i++) if (!bg[i]) { feats.push(f[i]); rgbs.push(rgb[i]); }
  }
  if (!feats.length) return [];
  const centres = findPaints(binned(feats, feats.map(() => 1)), count);
  // Each paint's shade: the better-lit half of the pixels that belong to it (photos have shadows too).
  const members = centres.map(() => []);
  feats.forEach((c, i) => members[nearestCentre(c, centres)[0]].push(rgbs[i]));
  return centres
    .map((c, k) => {
      const lit = members[k].sort((a, b) => b[0] + b[1] + b[2] - (a[0] + a[1] + a[2])).slice(0, Math.max(1, Math.ceil(members[k].length / 2)));
      return { c, rgb: hex([0, 1, 2].map((i) => lit.reduce((s, p) => s + p[i], 0) / lit.length)), share: members[k].length / feats.length };
    })
    .filter((p) => p.share > 0.004); // in the order found: commonest first, then the most distinct (a black nose before a second tan)
}

/**
 * Paints a printable mesh from per-triangle colors.
 * colors: [r,g,b] per triangle. photo: paints from the user's photos (photoPaints); when given, the model's colors
 * are matched to them and printed in the photos' shades.
 * Returns { paint: slot per triangle (1-based, slot 1 the largest area), palette: { slot: "#rrggbb" } }.
 * Regions smaller than minArea mm² are merged into their surroundings so the printer is not asked for specks.
 */
export function reduceColors(mesh, colors, count, { photo = [], minArea = 3 } = {}) {
  const { positions: P, triangles: T } = mesh, n = T.length / 3;
  const area = Float64Array.from({ length: n }, (_, t) => triangleArea(P, T, t));
  const labs = colors.map((c) => paintOf(lab(c)));
  const total = area.reduce((s, a) => s + a, 0);
  const pts = binned(labs, area);
  let centres, shades = null;
  if (photo.length) {
    // Start from the photos' paints, let each settle on the model's version of it (its texture is shaded
    // differently), and drop any the model does not actually show.
    let use = photo.slice(0, count);
    centres = lloyd(pts, use.map((p) => p.c), 5);
    const share = centres.map(() => 0);
    for (const p of pts) share[nearestCentre(p.c, centres)[0]] += p.w;
    const keep = centres.map((_, i) => i).filter((i) => share[i] > total * 0.002);
    centres = keep.map((i) => centres[i]);
    shades = keep.map((i) => use[i].rgb);
  } else centres = findPaints(pts, count);
  const label = Int32Array.from(labs, (c) => nearestCentre(c, centres)[0]);

  const first = Int32Array.from(label);
  const adj = neighbours(T);
  // Smooth ragged borders: a triangle whose neighbours mostly agree on another color takes it.
  for (let pass = 0; pass < 3; pass++)
    for (let t = 0; t < n; t++) {
      const votes = new Map();
      for (const o of adj[t]) votes.set(label[o], (votes.get(label[o]) || 0) + 1);
      for (const [l, v] of votes) if (l !== label[t] && v >= 2) { label[t] = l; break; }
    }
  // Merge specks: connected regions under minArea join the neighbouring color they share most edges with.
  for (let round = 0; round < 6; round++) {
    const region = new Int32Array(n).fill(-1);
    let changed = false;
    for (let s = 0; s < n; s++) {
      if (region[s] >= 0) continue;
      const stack = [s], members = [];
      region[s] = s;
      let a = 0;
      while (stack.length) {
        const t = stack.pop();
        members.push(t); a += area[t];
        for (const o of adj[t]) if (region[o] < 0 && label[o] === label[s]) { region[o] = s; stack.push(o); }
      }
      if (a >= minArea) continue;
      const border = new Map();
      for (const t of members) for (const o of adj[t]) if (label[o] !== label[s]) border.set(label[o], (border.get(label[o]) || 0) + 1);
      if (!border.size) continue;
      const to = [...border].reduce((x, y) => (y[1] > x[1] ? y : x))[0];
      for (const t of members) label[t] = to;
      changed = true;
    }
    if (!changed) break;
  }
  // Each color's printed shade averages the triangles that were that color all along (borders blend); slots go largest first.
  const acc = centres.map(() => ({ rgb: [0, 0, 0], w: 0, all: 0 }));
  for (let t = 0; t < n; t++) {
    const s = acc[label[t]];
    s.all += area[t];
    if (first[t] !== label[t]) continue;
    for (let i = 0; i < 3; i++) s.rgb[i] += colors[t][i] * area[t];
    s.w += area[t];
  }
  const order = acc.map((s, i) => i).filter((i) => acc[i].all > 0).sort((x, y) => acc[y].all - acc[x].all);
  for (const k of order) if (!acc[k].w) { acc[k].rgb = [0, 0, 0]; for (let t = 0; t < n; t++) if (label[t] === k) { for (let i = 0; i < 3; i++) acc[k].rgb[i] += colors[t][i] * area[t]; acc[k].w += area[t]; } }
  const slot = new Map(order.map((k, i) => [k, i + 1]));
  const palette = Object.fromEntries(order.map((k, i) => [i + 1, shades ? shades[k] : hex(acc[k].rgb.map((v) => v / acc[k].w))]));
  return { paint: Array.from(label, (l) => slot.get(l)), palette };
}

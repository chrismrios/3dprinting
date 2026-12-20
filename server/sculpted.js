// Sculpted relief: a picture (ideally a white plaster bas-relief, lit evenly from the front) becomes a one-color
// carved plaque. Depth Anything V2 (small, Apache-2.0, run on this PC) estimates how near each pixel is; the
// shading adds fine detail; the result is a closed height-field solid on a flat back, cut to the picture's outline.
import { join } from "node:path";
import Module from "manifold-3d";
import { DATA } from "./store.js";
import { findBackground } from "./relief.js";
import { checkPrintability, seat } from "./mesh.js";
import { assignFilaments } from "./colors.js";
import { MeshoptSimplifier } from "meshoptimizer";
import { keyPocket, KEY_BASE } from "./beltkey.js";

await MeshoptSimplifier.ready;

const MODEL = "onnx-community/depth-anything-v2-small";
const DEPTH_SIZE = 1022; // the model's input (a multiple of 14): more detail than its default 518, about 15 s on a CPU
const MAX_CELLS = 1200000; // grid cells: 0.17 mm at 150 mm wide, about what a 0.2 mm nozzle can draw

const clamp = (v, lo, hi, d) => (Number.isFinite(+v) && v !== "" && v !== null ? Math.min(hi, Math.max(lo, +v)) : d);
/** Defaults differ with a height map: its depth is already right, so no Pop and only a touch of shading detail. */
export function sculptedParams(o = {}, fromMap = false) {
  return {
    type: "sculpted",
    widthMm: clamp(o.widthMm, 30, 250, 150),
    depthMm: clamp(o.depthMm, 1, 30, 16), // the carving, nearest point above the deepest
    // Flat back under the deepest point; a belt art piece needs room for its key pocket.
    baseMm: Math.max(clamp(o.baseMm, 1, 10, 4), o.beltKey === true || o.beltKey === "true" ? KEY_BASE : 0),
    pop: clamp(o.pop, 0, 3, fromMap ? 0.6 : 1.5), // how much each form stands out from its surroundings (bas-relief style)
    detail: clamp(o.detail, 0, 2, fromMap ? 0.3 : 1), // fine detail from the shading: 0 none, 1 normal, 2 strong
    smooth: clamp(o.smooth, 0, 3, fromMap ? 3 : 2),
    cliffs: clamp(o.cliffs, 0, 3, fromMap ? 0.6 : 0.4), // how much steep drops between layers are flattened: 0 keeps them, 3 rounds them most
    removeBackground: o.removeBackground !== false && o.removeBackground !== "false",
    hangSlot: o.hangSlot !== false && o.hangSlot !== "false",
    invert: o.invert === true || o.invert === "true",
    beltKey: o.beltKey === true || o.beltKey === "true",
  };
}

export const SCULPTED_PARAMS = {
  widthMm: "overall width in mm, 30-250",
  depthMm: "how deep the carving is: the nearest point stands this far above the deepest, in mm, 1-30 (12 is a bold plaque, 6 a shallow one)",
  baseMm: "flat back under the deepest point, in mm, 1-10 (4 leaves room for the keyhole)",
  pop: "how much each form (face, hands, frame) stands out from what is round it, 0-3: 0 keeps the depth as estimated, which looks flat; 1.5 is bold like a carved plaque",
  detail: "fine detail taken from the picture's shading, 0-2 (0 none, 1 normal, 2 strong)",
  cliffs: "how much the steep drops between layers (a figure against the background, a frame's inner edge) are squashed so forms look rounded and the plaque is less deep, 0-3 (0 keeps every drop, 1.5 normal, 3 softest)",
  smooth: "smoothing of the depth, 0-3 (0 sharpest, more for a softer, cleaner surface)",
  hangSlot: "true for a keyhole slot on the back near the top, to hang it on a nail or screw like a picture frame",
  invert: "true if the carving came out inside out (near parts sunk)",
  removeBackground: "true to cut away the plain dark background around the plaque",
  beltKey: "true to cut a Belt maker key pocket in the back, centred, so the piece sits centred and straight on a belt plate's key (no keyhole then)",
};

let model = null;
/** The depth model, loaded once (downloaded once, about 100 MB, into data/models). */
async function depthModel(onStatus) {
  model ??= (async () => {
    const { pipeline, env } = await import("@huggingface/transformers");
    env.cacheDir = join(DATA, "models");
    let shown = 0;
    const p = await pipeline("depth-estimation", MODEL, {
      dtype: "fp32",
      progress_callback: (e) => {
        if (e.status === "progress" && e.total > 20e6 && Date.now() - shown > 1500) { shown = Date.now(); onStatus?.(`Downloading the depth model, once: ${Math.round(e.loaded / 1e6)} of ${Math.round(e.total / 1e6)} MB…`); }
      },
    });
    p.processor.image_processor.size = { height: DEPTH_SIZE, width: DEPTH_SIZE };
    return p;
  })().catch((e) => { model = null; throw e; });
  return model;
}

/** How near each pixel is (bigger = nearer), the picture's own size, as 16-bit values: kept with the model. */
export async function estimateDepth(image, onStatus) {
  const { RawImage } = await import("@huggingface/transformers");
  const rgba = Buffer.from(image.rgba, "base64");
  const p = await depthModel(onStatus);
  onStatus?.("Estimating depth on this PC…");
  const rgb = new Uint8ClampedArray(image.width * image.height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2]; }
  const out = await p(new RawImage(rgb, image.width, image.height, 3));
  const d = out.predicted_depth, [h, w] = d.dims.slice(-2);
  if (w !== image.width || h !== image.height) throw new Error("the depth map came back at the wrong size");
  let lo = Infinity, hi = -Infinity;
  for (const v of d.data) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const q = new Uint16Array(w * h);
  for (let i = 0; i < q.length; i++) q[i] = Math.round(((d.data[i] - lo) / (hi - lo || 1)) * 65535);
  return { width: w, height: h, data: Buffer.from(q.buffer).toString("base64") };
}

/**
 * A dark background (a studio backdrop, often with a soft gradient): pixels joined to the image's edge through
 * pixels darker than the split between backdrop and plaster (Otsu's threshold on brightness). Null when the edge
 * is not mostly dark, so the plain-color finder can try.
 */
function darkBackground(rgba, w, h) {
  const lum = new Uint8Array(w * h), hist = new Array(256).fill(0);
  for (let i = 0; i < w * h; i++) { const v = Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]); lum[i] = v; hist[v]++; }
  let sum = 0; for (let v = 0; v < 256; v++) sum += v * hist[v];
  let best = 0, t = 128, wB = 0, sB = 0;
  for (let v = 0; v < 256; v++) {
    wB += hist[v]; if (!wB || wB === w * h) continue;
    sB += v * hist[v];
    const mB = sB / wB, mF = (sum - sB) / (w * h - wB), between = wB * (w * h - wB) * (mB - mF) ** 2;
    if (between > best) { best = between; t = v; }
  }
  const border = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) border.push(y * w, y * w + w - 1);
  if (border.filter((i) => lum[i] <= t).length < border.length * 0.7) return null;
  // Only the backdrop itself: a little above its own brightness, so the plaque's shadowed side stays in.
  const edge = border.map((i) => lum[i]).sort((x, y) => x - y), back = edge[Math.floor(edge.length * 0.9)];
  t = Math.min(t, back + 18);
  const bg = new Uint8Array(w * h), queue = border.filter((i) => lum[i] <= t);
  for (const i of queue) bg[i] = 1;
  while (queue.length) {
    const i = queue.pop(), x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
      if (j >= 0 && j < w * h && !bg[j] && lum[j] <= t) { bg[j] = 1; queue.push(j); }
  }
  return bg;
}

/** Fewer triangles where the surface is flat (the back, gentle slopes), none of the detail: no point moves more
 *  than about 0.04 mm. A closed surface stays closed. */
function thin(part, widthMm) {
  const positions = Float32Array.from(part.positions);
  const [indices] = MeshoptSimplifier.simplify(Uint32Array.from(part.triangles), positions, 3, 3 * Math.min(900000, part.triangles.length / 3), 0.04 / widthMm / 1.5);
  const [remap, count] = MeshoptSimplifier.compactMesh(indices);
  const out = new Array(count * 3);
  for (let v = 0; v < remap.length; v++) if (remap[v] !== 0xffffffff) for (let k = 0; k < 3; k++) out[remap[v] * 3 + k] = +positions[v * 3 + k].toFixed(4);
  return { ...part, positions: out, triangles: Array.from(indices) };
}

/** A height map picture (white nearest, black farthest, e.g. from Gemini) as the depth for a picture of the given
 *  size: resampled to it and kept as 16-bit values, like estimateDepth's. */
export function heightMapDepth(map, width, height) {
  const rgba = Buffer.from(map.rgba, "base64"), lum = new Float32Array(map.width * map.height);
  for (let i = 0; i < lum.length; i++) lum[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  const q = new Uint16Array(width * height), sx = map.width / width, sy = map.height / height;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) q[y * width + x] = Math.round((sample(lum, map.width, map.height, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5) / 255) * 65535);
  return { width, height, data: Buffer.from(q.buffer).toString("base64"), fromMap: true };
}

/**
 * Squashes steep slopes and rebuilds the surface (gradient-domain compression, as in Weyrich et al. 2007, "Digital
 * Bas-Relief from 3D Scenes"). Slopes are measured at the final carving's scale; one steeper than about 45° / strength
 * is bent toward that (logarithmically), gentler ones stay as they are. The surface whose slopes best match is found
 * by solving a Poisson equation, coarse to fine (each level starts from the one below), inside the outline only.
 */
function squashCliffs(H, mask, w, h, cell, depthMm, strength) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < H.length; i++) if (mask[i]) { lo = Math.min(lo, H[i]); hi = Math.max(hi, H[i]); }
  const scale = depthMm / (hi - lo || 1), s0 = 1 / strength; // slope where squashing starts (1 = 45°)
  const squash = (d) => { const s = Math.abs(d) / cell; return Math.sign(d) * cell * (s <= s0 ? s : s0 * (1 + Math.log(s / s0))); };
  // Target differences to the right (gx) and down (gy) neighbor, in mm; NaN where either side is outside.
  const gx = new Float32Array(w * h).fill(NaN), gy = new Float32Array(w * h).fill(NaN);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      if (x + 1 < w && mask[i + 1]) gx[i] = squash((H[i + 1] - H[i]) * scale);
      if (y + 1 < h && mask[i + w]) gy[i] = squash((H[i + w] - H[i]) * scale);
    }
  const levels = [{ w, h, mask, gx, gy }];
  while (levels.at(-1).w > 160 && levels.at(-1).h > 160) {
    const f = levels.at(-1), cw = Math.ceil(f.w / 2), ch = Math.ceil(f.h / 2);
    const m = new Uint8Array(cw * ch), cgx = new Float32Array(cw * ch).fill(NaN), cgy = new Float32Array(cw * ch).fill(NaN);
    const at = (x, y) => (x < f.w && y < f.h ? y * f.w + x : -1);
    for (let Y = 0; Y < ch; Y++)
      for (let X = 0; X < cw; X++) {
        let n = 0; for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const k = at(2 * X + dx, 2 * Y + dy); if (k >= 0 && f.mask[k]) n++; }
        m[Y * cw + X] = n >= 2 ? 1 : 0;
      }
    // Block centre to block centre spans half, one and half a fine step: summed along both fine rows (columns), averaged.
    const path = (g, k0, k1, k2) => { const a = g[k0], b = g[k1], c = g[k2]; if (Number.isNaN(b)) return NaN; return b + ((Number.isNaN(a) ? b : a) + (Number.isNaN(c) ? b : c)) / 2; };
    for (let Y = 0; Y < ch; Y++)
      for (let X = 0; X < cw; X++) {
        const i = Y * cw + X;
        if (!m[i]) continue;
        if (X + 1 < cw && m[i + 1]) {
          let s = 0, n = 0;
          for (const r of [2 * Y, 2 * Y + 1]) { if (r >= f.h) continue; const v = path(f.gx, at(2 * X, r), at(2 * X + 1, r), at(2 * X + 2, r)); if (!Number.isNaN(v)) { s += v; n++; } }
          cgx[i] = n ? s / n : 0;
        }
        if (Y + 1 < ch && m[i + cw]) {
          let s = 0, n = 0;
          for (const c of [2 * X, 2 * X + 1]) { if (c >= f.w) continue; const v = path(f.gy, at(c, 2 * Y), at(c, 2 * Y + 1), at(c, 2 * Y + 2)); if (!Number.isNaN(v)) { s += v; n++; } }
          cgy[i] = n ? s / n : 0;
        }
      }
    levels.push({ w: cw, h: ch, mask: m, gx: cgx, gy: cgy });
  }
  // Solve each level by over-relaxed Gauss-Seidel, starting from the coarser answer.
  let Z = null;
  for (let L = levels.length - 1; L >= 0; L--) {
    const { w: lw, h: lh, mask: m, gx: lx, gy: ly } = levels[L];
    const z = new Float32Array(lw * lh);
    if (Z) { const pw = levels[L + 1].w; for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) z[y * lw + x] = Z[(y >> 1) * pw + (x >> 1)] * 2; }
    const iters = L === levels.length - 1 ? 1500 : L === 0 ? 40 : 80;
    for (let it = 0; it < iters; it++)
      for (let y = 0; y < lh; y++)
        for (let x = 0; x < lw; x++) {
          const i = y * lw + x;
          if (!m[i]) continue;
          let s = 0, n = 0;
          if (!Number.isNaN(lx[i])) { s += z[i + 1] - lx[i]; n++; }
          if (x > 0 && !Number.isNaN(lx[i - 1])) { s += z[i - 1] + lx[i - 1]; n++; }
          if (!Number.isNaN(ly[i])) { s += z[i + lw] - ly[i]; n++; }
          if (y > 0 && !Number.isNaN(ly[i - lw])) { s += z[i - lw] + ly[i - lw]; n++; }
          if (n) z[i] += 1.85 * (s / n - z[i]);
        }
    Z = z;
  }
  return Z;
}

/** Bilateral filter: each cell becomes the average of its neighbors within r, each weighted by how close in
 *  height it is (within about sigma): flat-ish areas smooth out, big steps stay sharp. */
function smoothKeepEdges(src, w, h, r, mask, sigma) {
  const out = new Float32Array(src.length), k2 = 1 / (2 * sigma * sigma), sp = 1 / (2 * (r / 1.5) ** 2);
  const ws = []; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) ws.push([dx, dy, Math.exp(-(dx * dx + dy * dy) * sp)]);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) { out[i] = src[i]; continue; }
      const c = src[i]; let s = 0, n = 0;
      for (const [dx, dy, g] of ws) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (!mask[j]) continue;
        const d = src[j] - c, wt = g * Math.exp(-d * d * k2);
        s += src[j] * wt; n += wt;
      }
      out[i] = s / n;
    }
  return out;
}

/** Separable box blur, run twice (close to a Gaussian), over values where mask is set. */
function blur(src, w, h, r, mask) {
  if (r < 1) return src.slice();
  let a = src.slice(), b = new Float32Array(src.length);
  for (let pass = 0; pass < 2; pass++) {
    for (const horizontal of [true, false]) {
      const n = horizontal ? w : h, m = horizontal ? h : w;
      for (let j = 0; j < m; j++) {
        let sum = 0, cnt = 0;
        const at = (i) => (horizontal ? j * w + i : i * w + j);
        for (let i = -r; i <= r; i++) if (i >= 0 && i < n && mask[at(i)]) { sum += a[at(i)]; cnt++; }
        for (let i = 0; i < n; i++) {
          const k = at(i);
          b[k] = mask[k] ? (cnt ? sum / cnt : a[k]) : a[k];
          const out = i - r, inn = i + r + 1;
          if (out >= 0 && mask[at(out)]) { sum -= a[at(out)]; cnt--; }
          if (inn < n && mask[at(inn)]) { sum += a[at(inn)]; cnt++; }
        }
      }
      [a, b] = [b, a];
    }
  }
  return a;
}

/** Bilinear sample of a w × h field at (x, y) in pixels. */
function sample(f, w, h, x, y) {
  x = Math.min(w - 1, Math.max(0, x)); y = Math.min(h - 1, Math.max(0, y));
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = x - x0, fy = y - y0;
  return (f[y0 * w + x0] * (1 - fx) + f[y0 * w + x1] * fx) * (1 - fy) + (f[y1 * w + x0] * (1 - fx) + f[y1 * w + x1] * fx) * fy;
}

/** Keeps the biggest piece and anything over 2% of it, and joins cells that touch only at a corner (a corner
 *  shared by two separate pieces would not make a clean solid). */
function tidyMask(mask, w, h) {
  const seen = new Int32Array(w * h).fill(-1), sizes = [];
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || seen[s] >= 0) continue;
    const id = sizes.length, stack = [s];
    seen[s] = id; let n = 0;
    while (stack.length) {
      const i = stack.pop(), x = i % w; n++;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < w * h && mask[j] && seen[j] < 0) { seen[j] = id; stack.push(j); }
    }
    sizes.push(n);
  }
  const big = Math.max(0, ...sizes);
  for (let i = 0; i < w * h; i++) if (mask[i] && sizes[seen[i]] < big * 0.02) mask[i] = 0;
  for (let changed = true; changed; ) {
    changed = false;
    for (let y = 0; y < h - 1; y++)
      for (let x = 0; x < w - 1; x++) {
        const a = mask[y * w + x], b = mask[y * w + x + 1], c = mask[(y + 1) * w + x], d = mask[(y + 1) * w + x + 1];
        if (a && d && !b && !c) { mask[y * w + x + 1] = 1; changed = true; }
        else if (b && c && !a && !d) { mask[y * w + x] = 1; changed = true; }
      }
  }
  return mask;
}

/**
 * The plaque: depth (and shading for detail) on a grid of cells inside the outline, as a closed solid: the carved
 * top, straight walls round the outline and a flat back. Grid y runs down the picture; mesh y runs up.
 */
export function buildSculpted(image, depthMap, input) {
  const opts = sculptedParams(input, !!depthMap.fromMap), notes = [];
  const { width: W0, height: H0 } = image, rgba = Buffer.from(image.rgba, "base64");
  const dq = new Uint16Array(Buffer.from(depthMap.data, "base64").buffer.slice(0));
  if (depthMap.width !== W0 || depthMap.height !== H0) throw new Error("the depth map does not match the picture");

  // Outline: everything but the background (plain black in the prompt), cropped.
  const bg = opts.removeBackground ? darkBackground(rgba, W0, H0) || findBackground(rgba, W0, H0, true, notes) : findBackground(rgba, W0, H0, false, notes);
  let x0 = W0, y0 = H0, x1 = -1, y1 = -1;
  for (let i = 0; i < W0 * H0; i++) if (!bg[i]) { const x = i % W0, y = (i - x) / W0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < 0) throw new Error("the whole image was treated as background");
  const aw = x1 - x0 + 1, ah = y1 - y0 + 1;

  // The grid: one cell per pixel, or coarser for a big plaque, never finer than 0.25 mm.
  let cell = Math.max(opts.widthMm / aw, 0.15);
  if ((opts.widthMm / cell) * ((opts.widthMm / cell) * ah / aw) > MAX_CELLS) cell = opts.widthMm / Math.sqrt(MAX_CELLS * aw / ah);
  const gw = Math.max(2, Math.round(opts.widthMm / cell)), gh = Math.max(2, Math.round(gw * ah / aw));
  cell = opts.widthMm / gw;
  const px = aw / gw; // picture pixels per cell

  // Depth, shading and outline at the grid's resolution.
  const depth = new Float32Array(W0 * H0), gray = new Float32Array(W0 * H0), solid = new Float32Array(W0 * H0);
  for (let i = 0; i < W0 * H0; i++) {
    depth[i] = dq[i] / 65535;
    gray[i] = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255;
    solid[i] = bg[i] || (depthMap.fromMap && dq[i] < 2500) ? 0 : 1;
  }
  const D = new Float32Array(gw * gh), G = new Float32Array(gw * gh), mask = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++)
    for (let x = 0; x < gw; x++) {
      const sx = x0 + (x + 0.5) * px - 0.5, sy = y0 + (y + 0.5) * px - 0.5, k = y * gw + x;
      mask[k] = sample(solid, W0, H0, sx, sy) >= 0.5 ? 1 : 0;
      D[k] = sample(depth, W0, H0, sx, sy);
      G[k] = sample(gray, W0, H0, sx, sy);
    }
  // A smooth outline: rounds off teeth under about a millimeter (shadows and soft edges in the picture).
  const all = new Uint8Array(gw * gh).fill(1), soft = blur(Float32Array.from(mask), gw, gh, Math.max(1, Math.round(0.5 / cell)), all);
  for (let i = 0; i < mask.length; i++) mask[i] = soft[i] >= 0.5 ? 1 : 0;
  tidyMask(mask, gw, gh);
  if (opts.invert) for (let i = 0; i < D.length; i++) D[i] = 1 - D[i];

  // Depth inside the outline, stretched so its 2nd to 99.5th percentile fills the carving.
  const inside = []; for (let i = 0; i < D.length; i++) if (mask[i]) inside.push(D[i]);
  if (inside.length < 100) throw new Error("the picture's subject is too small to carve");
  inside.sort((a, b) => a - b);
  const lo = inside[Math.floor(inside.length * 0.02)], hi = inside[Math.floor(inside.length * 0.995)];
  const H = new Float32Array(gw * gh);
  for (let i = 0; i < H.length; i++) H[i] = mask[i] ? Math.min(1, Math.max(0, (D[i] - lo) / (hi - lo || 1))) : 0;

  // Pop: a picture's depth is mostly one big slope; a carver flattens that and lets each form stand out from what
  // is round it instead. So the depth relative to its surroundings (about 12 mm across) is turned up.
  if (opts.pop > 0) {
    const around = blur(H, gw, gh, Math.max(2, Math.round(6 / cell)), mask);
    for (let i = 0; i < H.length; i++) if (mask[i]) H[i] = 0.5 * around[i] + (1 + opts.pop) * (H[i] - around[i]) + 0.25;
  }
  // Smoothing that keeps edges: grain and picture noise go, steps between forms (a jaw, a petal's rim) stay.
  let S = H;
  for (let pass = 0; pass < Math.round(opts.smooth); pass++) S = smoothKeepEdges(S, gw, gh, Math.max(1, Math.round(0.6 / cell)), mask, 0.02);
  // Bas-relief: steep drops between layers are squashed and every gentle slope kept, then the surface is rebuilt from
  // those slopes. Forms keep their roundness at a fraction of the depth, so the carving can be shallower and smoother.
  if (opts.cliffs > 0) S = squashCliffs(S, mask, gw, gh, cell, opts.depthMm, opts.cliffs);
  // Fine detail after smoothing, so it survives: the shading's small changes (lit = facing the light = raised),
  // from a lightly softened copy of the picture so its grain doesn't come along.
  if (opts.detail > 0) {
    const fine = blur(G, gw, gh, Math.max(1, Math.round(0.15 / cell)), mask), shade = blur(G, gw, gh, Math.max(1, Math.round(1.2 / cell)), mask);
    const k = 0.24 * opts.detail;
    if (S === H) S = H.slice();
    for (let i = 0; i < S.length; i++) if (mask[i]) S[i] += k * (fine[i] - shade[i]);
  }
  const vals = []; for (let i = 0; i < S.length; i++) if (mask[i]) vals.push(S[i]);
  vals.sort((a, b) => a - b);
  const sLo = vals[Math.floor(vals.length * 0.005)], sHi = vals[Math.floor(vals.length * 0.998)];
  for (let i = 0; i < S.length; i++) if (mask[i]) S[i] = Math.min(sHi, Math.max(sLo, S[i]));
  const Z = new Float32Array(gw * gh);
  for (let i = 0; i < Z.length; i++) Z[i] = mask[i] ? opts.baseMm + opts.depthMm * ((S[i] - sLo) / (sHi - sLo || 1)) : 0;

  // The solid. Corner heights average the cells round them that are inside the outline.
  const vid = new Int32Array((gw + 1) * (gh + 1)).fill(-1), positions = [], triangles = [];
  const corner = (cx, cy) => {
    const c = cy * (gw + 1) + cx;
    if (vid[c] >= 0) return vid[c];
    let s = 0, n = 0;
    for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
      const x = cx + dx, y = cy + dy;
      if (x >= 0 && y >= 0 && x < gw && y < gh && mask[y * gw + x]) { s += Z[y * gw + x]; n++; }
    }
    vid[c] = positions.length / 3;
    const X = +(cx * cell).toFixed(4), Y = +((gh - cy) * cell).toFixed(4);
    positions.push(X, Y, +(s / n).toFixed(4), X, Y, 0); // top, then the back right after it (id + 1)
    return vid[c];
  };
  const inMask = (x, y) => x >= 0 && y >= 0 && x < gw && y < gh && mask[y * gw + x];
  for (let y = 0; y < gh; y++)
    for (let x = 0; x < gw; x++) {
      if (!mask[y * gw + x]) continue;
      const a = corner(x, y), b = corner(x + 1, y), c = corner(x + 1, y + 1), d = corner(x, y + 1);
      triangles.push(a, d, c, a, c, b); // top, counter-clockwise seen from above
      triangles.push(a + 1, c + 1, d + 1, a + 1, b + 1, c + 1); // back, facing down
      // A wall on each side with no cell beyond it, holding the top's edge u→v the other way round.
      for (const [u, v, nx, ny] of [[a, d, x - 1, y], [d, c, x, y + 1], [c, b, x + 1, y], [b, a, x, y - 1]])
        if (!inMask(nx, ny)) triangles.push(v, u, u + 1, v, u + 1, v + 1);
    }
  let parts = [thin({ name: "plaque", color: "#eeeae2", positions, triangles }, opts.widthMm)];

  // Keyhole on the back, near the top, for a nail or screw: where the plaque is thick enough to hold it.
  if (opts.hangSlot && !opts.beltKey) parts = keyhole(parts, Z, mask, gw, gh, cell, notes);
  assignFilaments(parts);
  seat(parts);
  if (opts.beltKey) {
    const k = keyPocket(parts[0]);
    parts[0] = k.mesh;
    notes.push(k.inside
      ? { level: "ok", text: "Belt key pocket in the back, centred: the piece drops onto a belt plate's key the right way up. Glue it" }
      : { level: "warn", text: "The belt key pocket runs off the piece or into a gap: make it bigger" });
  }
  notes.push({ level: "ok", text: `Carved ${opts.depthMm} mm deep on a ${opts.baseMm} mm back, ${cell.toFixed(2)} mm detail. One color: print it in matte white or black` });
  return { parts, params: opts, checks: [...checkPrintability(parts), ...notes] };
}

/** A keyhole slot cut into the back: a 9 mm head hole and a 4.5 mm slot 9 mm long above it, the head pocket
 *  undercut so a screw head catches. Needs 5 mm of plaque; placed on the centre line near the top. */
export function keyhole(parts, Z, mask, gw, gh, cell, notes) {
  const need = 5, headR = 4.5, slotW = 4.5, slotL = 9;
  // Highest spot on the centre line where a 14 mm × 24 mm patch is all inside and thick enough.
  const cx = Math.floor(gw / 2), reach = Math.ceil(12 / cell), half = Math.ceil(7 / cell);
  for (let y = Math.ceil(10 / cell); y < gh * 0.45; y++) {
    let ok = true;
    for (let dy = -Math.ceil(4 / cell); dy <= reach && ok; dy++)
      for (let dx = -half; dx <= half && ok; dx++) {
        const x = cx + dx, yy = y + dy;
        if (x < 0 || yy < 0 || x >= gw || yy >= gh || !mask[yy * gw + x] || Z[yy * gw + x] < need + 0.5) ok = false;
      }
    if (!ok) continue;
    const { Manifold } = manifoldLib();
    const p = parts[0];
    const body = new Manifold(meshOf(p));
    const X = cx * cell, Y = (gh - y - reach / 2) * cell; // the slot's middle, in mesh coordinates
    const head = Manifold.cylinder(3.2, headR, headR, 48).translate([X, Y - slotL / 2, -0.01]);
    const under = Manifold.cylinder(2.2, headR, headR, 48).translate([X, Y - slotL / 2, 1.6]);
    const slot = Manifold.cube([slotW, slotL, 1.61], false).translate([X - slotW / 2, Y - slotL / 2, -0.01]);
    const undercut = Manifold.cube([headR * 2, slotL, 2.2], false).translate([X - headR, Y - slotL / 2, 1.6]);
    const cut = body.subtract(head.add(under).add(slot).add(undercut));
    const g = cut.getMesh();
    const positions = Array.from(g.vertProperties.filter((_, i) => i % g.numProp < 3));
    const out = { ...p, positions, triangles: Array.from(g.triVerts) };
    notes.push({ level: "ok", text: "Keyhole on the back near the top, for a nail or screw" });
    return [out];
  }
  notes.push({ level: "warn", text: `No keyhole: the plaque is under ${need + 0.5} mm thick near the top. Make the back thicker, or glue on a sawtooth hanger` });
  return parts;
}

const lib = await Module();
lib.setup();
const manifoldLib = () => lib;
function meshOf({ positions, triangles }) {
  const { Mesh } = lib;
  const m = new Mesh({ numProp: 3, vertProperties: Float32Array.from(positions), triVerts: Uint32Array.from(triangles) });
  m.merge();
  return m;
}

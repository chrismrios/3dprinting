// Expands font_text("HI", size=12, depth=1.2, font="bold") into Sculta extrude2d solids
// built from real TrueType outlines. Sculta's own text3d is a dot-matrix font that prints badly.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import opentype from "opentype.js";

const FONT_DIR = join(process.env.WINDIR || "C:\\Windows", "Fonts");
export const FONTS = {
  bold: "arialbd.ttf", regular: "arial.ttf", serif: "georgiab.ttf",
  script: "segoescb.ttf", rounded: "comicbd.ttf", impact: "impact.ttf", mono: "consolab.ttf",
};
const cache = new Map();

function loadFont(name) {
  if (!FONTS[name]) throw new Error(`unknown font '${name}'. Use one of: ${Object.keys(FONTS).join(", ")}`);
  if (!cache.has(name)) {
    const path = join(FONT_DIR, FONTS[name]);
    if (!existsSync(path)) throw new Error(`font file not found: ${path}`);
    const b = readFileSync(path);
    cache.set(name, opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
  }
  return cache.get(name);
}

const CURVE_STEPS = 6;
function flatten(commands) {
  const contours = [];
  let pts = [], x = 0, y = 0;
  const flush = () => { if (pts.length > 2) contours.push(pts); pts = []; };
  for (const c of commands) {
    if (c.type === "M") { flush(); pts = [[c.x, c.y]]; }
    else if (c.type === "L") pts.push([c.x, c.y]);
    else if (c.type === "Q" || c.type === "C") {
      for (let i = 1; i <= CURVE_STEPS; i++) {
        const t = i / CURVE_STEPS, u = 1 - t;
        pts.push(c.type === "Q"
          ? [u * u * x + 2 * u * t * c.x1 + t * t * c.x, u * u * y + 2 * u * t * c.y1 + t * t * c.y]
          : [u ** 3 * x + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t ** 3 * c.x,
             u ** 3 * y + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t ** 3 * c.y]);
      }
    } else if (c.type === "Z") flush();
    if (c.type !== "Z") { x = c.x; y = c.y; }
  }
  flush();
  return contours;
}

const area = (p) => p.reduce((s, [x, y], i) => { const [a, b] = p[(i + 1) % p.length]; return s + x * b - a * y; }, 0) / 2;
function inside([x, y], poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
function tidy(pts) {
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.02) out.push(p);
  }
  if (out.length > 1 && Math.hypot(out[0][0] - out.at(-1)[0], out[0][1] - out.at(-1)[1]) <= 0.02) out.pop();
  return out;
}

/** Outline polygons for a string, centred on the origin, capital height = size (mm). */
export function textShapes(text, size, fontName = "bold") {
  const font = loadFont(fontName);
  const capUnits = font.tables.os2?.sCapHeight || font.charToGlyph("H").getBoundingBox().y2;
  const em = (size * font.unitsPerEm) / capUnits;
  let contours = flatten(font.getPath(text, 0, 0, em).commands).map((c) => c.map(([x, y]) => [x, -y]));
  if (!contours.length) throw new Error(`font_text: nothing to draw for '${text}'`);
  const xs = contours.flat().map((p) => p[0]), ys = contours.flat().map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  contours = contours
    .map((c) => tidy(c.map(([x, y]) => [+(x - cx).toFixed(3), +(y - cy).toFixed(3)])))
    .filter((c) => c.length > 2)
    .map((c) => (area(c) < 0 ? c.reverse() : c));

  const depth = contours.map((c, i) => contours.filter((o, j) => j !== i && inside(c[0], o)).length);
  const shapes = contours.map((c, i) => ({ outer: c, holes: [], i })).filter((s) => depth[s.i] % 2 === 0);
  contours.forEach((c, i) => {
    if (depth[i] % 2 === 0) return;
    const parent = shapes
      .filter((s) => depth[s.i] === depth[i] - 1 && inside(c[0], s.outer))
      .sort((a, b) => area(a.outer) - area(b.outer))[0];
    parent?.holes.push(c);
  });
  return shapes;
}

const list = (pts) => `[${pts.map(([x, y]) => `(${x},${y})`).join(",")}]`;

export function expandText(script) {
  if (/\btext3d\s*\(/.test(script))
    throw new Error('text3d is disabled (dot-matrix, not printable). Use font_text("TEXT", size=10, depth=1.2, font="bold").');
  const defs = [];
  const re = /\bfont_text\s*\(\s*(["'])((?:\\.|(?!\1).)*)\1\s*((?:,\s*\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^,()]+)\s*)*)\)/g;
  const out = script.replace(re, (_all, _q, text, rest) => {
    const args = {};
    for (const m of rest.matchAll(/(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,()]+))/g)) args[m[1]] = (m[2] ?? m[3] ?? m[4]).trim();
    const size = Number(args.size ?? 10), depth = Number(args.depth ?? 1);
    if (!(size > 0) || !(depth > 0)) throw new Error("font_text: size and depth must be positive number literals, not variables");
    const solids = textShapes(text.replace(/\\(["'\\])/g, "$1"), size, args.font ?? "bold").map(
      (s) => `extrude2d(${list(s.outer)}, 0, ${depth}${s.holes.length ? `, holes=[${s.holes.map(list).join(",")}]` : ""})`,
    );
    const name = `_ft${defs.length + 1}`;
    defs.push(`${name} = ${solids[0]}${solids.slice(1).map((s) => `\n  | add(${s})`).join("")}`);
    return name;
  });
  if (/\bfont_text\s*\(/.test(out))
    throw new Error('font_text: expected font_text("literal text", size=number, depth=number, font="bold")');
  return [...defs, out].join("\n");
}

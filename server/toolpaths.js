// What the printer will actually draw: Bambu Studio's toolpaths, read back out of the sliced file, layer by layer.
// The 3D view shows the model's exact shapes; this shows the lines the nozzle lays down (rounded corners, thin
// details merged or dropped), so the user can see whether lettering reads before printing.
import { readFileSync, statSync, existsSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";

const cache = new Map(); // file → { mtime, data }; the last few sliced files, since each is parsed in full
const SKIP = /tower|wipe|purge|skirt|brim|flush/i; // purge block and plate helpers, not the model

/** { colors, layers: [{ z, paths: [[tool, width, x0, y0, x1, y1, ...], ...] }], plates } for plate 1. */
export function readToolpaths(file) {
  if (!existsSync(file)) return null;
  const mtime = statSync(file).mtimeMs, hit = cache.get(file);
  if (hit?.mtime === mtime) return hit.data;
  const zip = unzipSync(readFileSync(file));
  const plates = Object.keys(zip).filter((k) => /plate_\d+\.gcode$/.test(k)).sort();
  if (!plates.length) return null;
  const data = parse(strFromU8(zip[plates[0]]));
  data.plates = plates.length;
  cache.set(file, { mtime, data });
  while (cache.size > 3) cache.delete(cache.keys().next().value);
  return data;
}

function parse(gcode) {
  const lines = gcode.split("\n");
  const colorLine = lines.find((l) => /^; filament_colou?r =/.test(l));
  const colors = colorLine ? colorLine.split("=")[1].trim().split(";").map((c) => c.trim()) : [];
  const layers = new Map();
  let x = 0, y = 0, z = 0, e = 0, tool = 0, width = 0.42, relative = true, feature = "", path = null;
  const end = () => { path = null; };
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    if (l[0] === ";") {
      if (l.startsWith("; FEATURE:")) { feature = l.slice(10).trim(); end(); }
      else if (l.startsWith("; LINE_WIDTH:")) { width = +parseFloat(l.slice(13)).toFixed(3); end(); }
      else if (l.startsWith("; Z_HEIGHT:")) { z = parseFloat(l.slice(11)); end(); }
      continue;
    }
    if (/^T\d+\b/.test(l)) { tool = parseInt(l.slice(1)); end(); continue; }
    if (l.startsWith("M83")) relative = true;
    else if (l.startsWith("M82")) relative = false;
    const m = /^G([0-3])\b([^;]*)/.exec(l);
    if (!m) continue;
    const a = {};
    for (const [, k, v] of m[2].matchAll(/([XYZEIJ])(-?[\d.]+)/g)) a[k] = +v;
    const nx = a.X ?? x, ny = a.Y ?? y;
    let de = 0;
    if (a.E !== undefined) { de = relative ? a.E : a.E - e; if (!relative) e = a.E; }
    if (de > 0 && m[1] !== "0" && !SKIP.test(feature) && (nx !== x || ny !== y)) {
      const key = z.toFixed(2);
      if (!layers.has(key)) layers.set(key, []);
      if (!path) { path = [tool, width, +x.toFixed(2), +y.toFixed(2)]; layers.get(key).push(path); }
      if ((m[1] === "2" || m[1] === "3") && a.I !== undefined) {
        // Arc around (x + I, y + J), as short straight steps.
        const cx = x + a.I, cy = y + (a.J || 0), r = Math.hypot(x - cx, y - cy);
        let a0 = Math.atan2(y - cy, x - cx), a1 = Math.atan2(ny - cy, nx - cx);
        if (m[1] === "2" && a1 >= a0) a1 -= 2 * Math.PI;
        if (m[1] === "3" && a1 <= a0) a1 += 2 * Math.PI;
        const steps = Math.max(2, Math.ceil((Math.abs(a1 - a0) * r) / 0.2));
        for (let i = 1; i <= steps; i++) { const t = a0 + ((a1 - a0) * i) / steps; path.push(+(cx + r * Math.cos(t)).toFixed(2), +(cy + r * Math.sin(t)).toFixed(2)); }
      } else path.push(+nx.toFixed(2), +ny.toFixed(2));
    } else end();
    x = nx; y = ny;
  }
  const out = [...layers].map(([k, paths]) => ({ z: +k, paths })).sort((p, q) => p.z - q.z);
  return { colors, layers: out };
}

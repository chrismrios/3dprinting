// A Bambu Studio project for the P2S: one object, one part per color, and a filament list holding the
// model's own colors, so it opens looking as designed. Pick the real spools in Bambu Studio.
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { BED } from "./mesh.js";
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

function projectSettings(colors, supports) {
  const n = colors.length;
  const settings = JSON.parse(readFileSync(new URL(`../templates/p2s-${n}.json`, import.meta.url), "utf8"));
  return JSON.stringify({
    ...settings,
    filament_colour: colors,
    filament_multi_colour: colors,
    default_filament_colour: colors.map(() => ""),
    filament_map: colors.map(() => "1"),
    flush_volumes_matrix: colors.flatMap((from, i) => colors.map((to, j) => (i === j ? "0" : String(flushVolume(from, to))))),
    flush_volumes_vector: colors.flatMap(() => ["140", "140"]),
    // The template's tower sits at y=220; with 4 colors it grows past the back of the bed and slicing fails.
    wipe_tower_x: ["15"],
    wipe_tower_y: ["140"],
    // Sculpted figures have chins, bellies and tails that start in mid-air: tree supports.
    ...(supports && { enable_support: "1", support_type: "tree(auto)", flush_into_infill: "1", flush_into_support: "1" }),
  }, null, 1);
}

/**
 * Parts whose boxes touch belong to one printed piece. Pieces laid apart (a box and its lid) become separate
 * objects, so Bambu Studio can arrange, rotate or reprint each one on its own.
 */
function pieces(parts) {
  const box = parts.map((p) => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.positions.length; i++) { const k = i % 3; min[k] = Math.min(min[k], p.positions[i]); max[k] = Math.max(max[k], p.positions[i]); }
    return { min, max };
  });
  const group = parts.map((_, i) => i);
  const root = (i) => (group[i] === i ? i : (group[i] = root(group[i])));
  const eps = 0.3;
  for (let a = 0; a < parts.length; a++)
    for (let b = a + 1; b < parts.length; b++)
      if ([0, 1, 2].every((k) => box[a].min[k] <= box[b].max[k] + eps && box[b].min[k] <= box[a].max[k] + eps)) group[root(a)] = root(b);
  const out = new Map();
  parts.forEach((_, i) => { const g = root(i); if (!out.has(g)) out.set(g, []); out.get(g).push(i); });
  return { groups: [...out.values()], size: box.map((b) => (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2])) };
}

export function write3MF(parts, name = "model") {
  const { groups, size } = pieces(parts);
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
<build>${groups.map((_, k) => `<item objectid="${parts.length + 1 + k}" transform="1 0 0 0 1 0 0 0 1 ${BED.x / 2} ${BED.y / 2} 0"/>`).join("")}</build>
</model>`;
  const settings = `<?xml version="1.0" encoding="UTF-8"?>
<config>${groups.map((g, k) => `<object id="${parts.length + 1 + k}">
<metadata key="name" value="${esc(label(g))}"/>
<metadata key="extruder" value="${parts[g[0]].slot}"/>
${g.map((i) => `<part id="${i + 1}" subtype="normal_part"><metadata key="name" value="${esc(parts[i].name)}"/><metadata key="extruder" value="${parts[i].slot}"/></part>`).join("\n")}
</object>`).join("\n")}</config>`;
  return Buffer.from(zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    "_rels/.rels": strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    "3D/3dmodel.model": strToU8(model),
    "Metadata/model_settings.config": strToU8(settings),
    "Metadata/project_settings.config": strToU8(projectSettings(colors, parts.some((p) => p.supports))),
  }));
}

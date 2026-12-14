// A Bambu Studio project for the P2S: one object, one part per colour, and a filament list holding the
// model's own colours, so it opens looking as designed. Pick the real spools in Bambu Studio.
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { BED } from "./mesh.js";

const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);

// Bambu Studio's colour painting: a triangle painted wholly with filament n (1-based) carries this code.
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

function projectSettings(colours, supports) {
  const n = colours.length;
  const settings = JSON.parse(readFileSync(new URL(`../templates/p2s-${n}.json`, import.meta.url), "utf8"));
  return JSON.stringify({
    ...settings,
    filament_colour: colours,
    filament_multi_colour: colours,
    default_filament_colour: colours.map(() => ""),
    filament_map: colours.map(() => "1"),
    flush_volumes_matrix: colours.flatMap((_, i) => colours.map((__, j) => (i === j ? "0" : "280"))),
    flush_volumes_vector: colours.flatMap(() => ["140", "140"]),
    // The template's tower sits at y=220; with 4 colours it grows past the back of the bed and slicing fails.
    wipe_tower_x: ["15"],
    wipe_tower_y: ["140"],
    // Sculpted figures have chins, bellies and tails that start in mid-air: tree supports.
    ...(supports && { enable_support: "1", support_type: "tree(auto)", flush_into_infill: "1", flush_into_support: "1" }),
  }, null, 1);
}

export function write3MF(parts, name = "model") {
  const assembly = parts.length + 1;
  const colours = [];
  for (const p of parts) {
    colours[p.slot - 1] = p.color.toUpperCase();
    for (const [s, c] of Object.entries(p.palette || {})) colours[s - 1] = c.toUpperCase();
  }
  for (let i = 0; i < colours.length; i++) colours[i] ||= "#FFFFFF";
  const objects = parts.map((p, i) => `<object id="${i + 1}" name="${esc(p.name)}" type="model">${meshXml(p)}</object>`);
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">
<metadata name="Application">BambuStudio-02.06.00.51</metadata>
<metadata name="BambuStudio:3mfVersion">1</metadata>
<resources>${objects.join("")}<object id="${assembly}" name="${esc(name)}" type="model"><components>${parts.map((_, i) => `<component objectid="${i + 1}"/>`).join("")}</components></object></resources>
<build><item objectid="${assembly}" transform="1 0 0 0 1 0 0 0 1 ${BED.x / 2} ${BED.y / 2} 0"/></build>
</model>`;
  const settings = `<?xml version="1.0" encoding="UTF-8"?>
<config><object id="${assembly}">
<metadata key="name" value="${esc(name)}"/>
<metadata key="extruder" value="${parts[0].slot}"/>
${parts.map((p, i) => `<part id="${i + 1}" subtype="normal_part"><metadata key="name" value="${esc(p.name)}"/><metadata key="extruder" value="${p.slot}"/></part>`).join("\n")}
</object></config>`;
  return Buffer.from(zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    "_rels/.rels": strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    "3D/3dmodel.model": strToU8(model),
    "Metadata/model_settings.config": strToU8(settings),
    "Metadata/project_settings.config": strToU8(projectSettings(colours, parts.some((p) => p.supports))),
  }));
}

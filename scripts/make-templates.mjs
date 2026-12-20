// Builds templates/p2s-<n>.json (0.4 mm nozzle) and templates/p2s-0.2-<n>.json (0.2 mm nozzle): the Bambu Studio
// project settings for a P2S with n PLA filaments, taken from the profiles of the installed Bambu Studio. Re-run after a major Bambu Studio update.
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";

const STUDIO = "C:/Program Files/Bambu Studio";
const NOZZLES = {
  "0.4": { file: "p2s", machine: "Bambu Lab P2S 0.4 nozzle", process: "0.20mm Standard @BBL P2S", filament: "Bambu PLA Basic @BBL P2S" },
  "0.2": { file: "p2s-0.2", machine: "Bambu Lab P2S 0.2 nozzle", process: "0.10mm Standard @BBL P2S 0.2 nozzle", filament: "Bambu PLA Basic @BBL P2S 0.2 nozzle" },
};

function flatten(kind, name) {
  const json = JSON.parse(readFileSync(`${STUDIO}/resources/profiles/BBL/${kind}/${name}.json`, "utf8"));
  const merged = json.inherits ? flatten(kind, json.inherits) : {};
  for (const extra of json.include ?? []) Object.assign(merged, flatten(kind, extra));
  return { ...merged, ...json };
}

const work = mkdtempSync(join(tmpdir(), "ps-template-"));
const cube = join(work, "cube.stl");
const corners = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]];
writeFileSync(cube, `solid c\n${[[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]].map((f) =>
  `facet normal 0 0 0\nouter loop\n${f.map((i) => `vertex ${corners[i].join(" ")}`).join("\n")}\nendloop\nendfacet`).join("\n")}\nendsolid c\n`);

mkdirSync("templates", { recursive: true });
for (const { file, ...profiles } of Object.values(NOZZLES)) {
  const paths = Object.fromEntries(Object.entries(profiles).map(([kind, name]) => {
    const { inherits, include, ...settings } = flatten(kind, name);
    const path = join(work, `${kind}.json`);
    writeFileSync(path, JSON.stringify({ ...settings, from: "system" }));
    return [kind, path];
  }));
  for (let n = 1; n <= 4; n++) {
    execFileSync(`${STUDIO}/bambu-studio.exe`, [
      "--load-settings", `${paths.machine};${paths.process}`,
      "--load-filaments", Array(n).fill(paths.filament).join(";"),
      "--outputdir", work, "--export-3mf", `out${n}.3mf`, cube,
    ], { timeout: 120000, stdio: "ignore" });
    const zip = unzipSync(readFileSync(join(work, `out${n}.3mf`)));
    const settings = JSON.parse(strFromU8(zip["Metadata/project_settings.config"]));
    writeFileSync(`templates/${file}-${n}.json`, JSON.stringify(settings));
    console.log(`templates/${file}-${n}.json: ${settings.printer_settings_id}, ${settings.filament_type.length} filaments`);
  }
}
rmSync(work, { recursive: true, force: true });

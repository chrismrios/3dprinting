// Builds templates/<printer>-<nozzle>-<n>.json: the Bambu Studio project settings for each printer in
// server/printers.js, with the 0.4 and 0.2 mm nozzles and n PLA filaments, taken from the profiles of the installed
// Bambu Studio (each machine's own default process and PLA Basic profile). Re-run after a major Bambu Studio update.
// node scripts/make-templates.mjs [printer ...]   (no names: every printer)
import { readFileSync, writeFileSync, existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { PRINTERS } from "../server/printers.js";

const STUDIO = "C:/Program Files/Bambu Studio";
const BBL = `${STUDIO}/resources/profiles/BBL`;

function flatten(kind, name) {
  const json = JSON.parse(readFileSync(`${BBL}/${kind}/${name}.json`, "utf8"));
  const merged = json.inherits ? flatten(kind, json.inherits) : {};
  for (const extra of json.include ?? []) Object.assign(merged, flatten(kind, extra));
  return { ...merged, ...json };
}
const has = (kind, name) => existsSync(`${BBL}/${kind}/${name}.json`);
/** The machine's own default process and PLA Basic profile; a printer without its own PLA profile (the P1P) shares the X1C's, as Bambu Studio does. */
function profiles(p, nozzle) {
  const machine = `${p.machine} ${nozzle} nozzle`, m = flatten("machine", machine);
  const process = m.default_print_profile;
  let filament = [].concat(m.default_filament_profile)[0];
  if (!has("filament", filament)) filament = nozzle === "0.4" ? "Bambu PLA Basic @BBL X1C" : "Bambu PLA Basic @BBL X1C 0.2 nozzle";
  for (const [kind, name] of [["machine", machine], ["process", process], ["filament", filament]]) if (!has(kind, name)) throw new Error(`${p.name}: no ${kind} profile "${name}"`);
  return { machine, process, filament };
}

const only = process.argv.slice(2);
const work = mkdtempSync(join(tmpdir(), "ps-template-"));
const cube = join(work, "cube.stl");
const corners = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]];
writeFileSync(cube, `solid c\n${[[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]].map((f) =>
  `facet normal 0 0 0\nouter loop\n${f.map((i) => `vertex ${corners[i].join(" ")}`).join("\n")}\nendloop\nendfacet`).join("\n")}\nendsolid c\n`);

mkdirSync("templates", { recursive: true });
for (const [id, p] of Object.entries(PRINTERS)) {
  if (only.length && !only.includes(id)) continue;
  for (const nozzle of ["0.4", "0.2"]) {
    const names = profiles(p, nozzle);
    const paths = Object.fromEntries(Object.entries(names).map(([kind, name]) => {
      const { inherits, include, ...settings } = flatten(kind, name);
      const path = join(work, `${kind}.json`);
      writeFileSync(path, JSON.stringify({ ...settings, from: "system" }));
      return [kind, path];
    }));
    for (let n = 1; n <= 4; n++) {
      rmSync(join(work, `out${n}.3mf`), { force: true });
      execFileSync(`${STUDIO}/bambu-studio.exe`, [
        "--load-settings", `${paths.machine};${paths.process}`,
        "--load-filaments", Array(n).fill(paths.filament).join(";"),
        "--outputdir", work, "--export-3mf", `out${n}.3mf`, cube,
      ], { timeout: 180000, stdio: "ignore" });
      const zip = unzipSync(readFileSync(join(work, `out${n}.3mf`)));
      const settings = JSON.parse(strFromU8(zip["Metadata/project_settings.config"]));
      const file = `templates/${id}-${nozzle}-${n}.json`;
      writeFileSync(file, JSON.stringify(settings));
      console.log(`${file}: ${settings.printer_settings_id}, ${settings.filament_type.length} filaments`);
    }
  }
}
rmSync(work, { recursive: true, force: true });

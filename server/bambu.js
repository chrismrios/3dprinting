// Bambu Studio on this PC, used headless: slices a model's 3MF for real print time, color changes and filament,
// and hands the sliced file to Bambu Connect, Bambu's sanctioned route from other apps to the printer.
import { execFile, spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import * as store from "./store.js";

let busy = null; // one slice at a time: Bambu Studio takes a lot of memory
const pending = new Map(); // a version already being sliced is not sliced twice (the page asks on its own when a model opens)

/** Slices a version with Bambu Studio and keeps the result (slice.json) and the sliced file next to it. */
export function sliceVersion(id, n) {
  const key = `${id}/${n}`;
  if (!pending.has(key)) pending.set(key, slice(id, n).finally(() => pending.delete(key)));
  return pending.get(key);
}

async function slice(id, n) {
  const model = store.versionFile(id, n, "model.3mf");
  if (!model) throw new Error("no 3MF for that version");
  const { bambuPath } = store.getSettings();
  if (!/bambu-studio\.exe$/i.test(bambuPath) || !existsSync(bambuPath)) throw new Error(`Bambu Studio not found at ${bambuPath}. Fix the path in Settings.`);
  while (busy) await busy.catch(() => {});
  const run = (async () => {
    const out = join(dirname(model), "slice");
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    await new Promise((ok, fail) => execFile(bambuPath, ["--slice", "0", "--export-3mf", "sliced.gcode.3mf", "--outputdir", out, model],
      { timeout: 15 * 60000, windowsHide: true, maxBuffer: 1 << 24 }, (err) => (existsSync(join(out, "result.json")) ? ok() : fail(err || new Error("Bambu Studio did not slice the model")))));
    const r = JSON.parse(readFileSync(join(out, "result.json"), "utf8"));
    if (r.return_code !== 0) throw new Error(`Bambu Studio: ${r.error_string || "slicing failed"}`);
    const plate = r.sliced_plates?.[0] || {}, t = plate.feature_type_times || {};
    const filaments = plate.filaments || [];
    const summary = {
      seconds: Math.round(plate.total_predication ?? 0) + Math.round(r.prepare_time ?? 0),
      changes: plate.filament_change_times ?? 0,
      grams: filaments.reduce((s, f) => s + (f.total_used_g || 0), 0),
      modelGrams: filaments.reduce((s, f) => s + (f.main_used_g || 0), 0),
      // Time spent purging and on the prime tower: what color changes cost.
      colorSeconds: Math.round((t.Flush || 0) + (t["Prime tower"] || 0)),
      warnings: [plate.warning_message, ...(plate.warnings || []).map((w) => w.msg || w)].flat().filter(Boolean).map(String),
      sliced: existsSync(join(out, "sliced.gcode.3mf")),
      at: new Date().toISOString(),
    };
    for (const f of ["plate_1.gcode"]) rmSync(join(out, f), { force: true });
    writeFileSync(join(dirname(model), "slice.json"), JSON.stringify(summary, null, 1));
    return summary;
  })();
  busy = run;
  try { return await run; } finally { if (busy === run) busy = null; }
}

export function sliceSummary(id, n) {
  const p = store.versionFile(id, n, "slice.json");
  return p ? JSON.parse(readFileSync(p, "utf8")) : null;
}

/** True when Bambu Connect is installed (it registers the bambu-connect:// link). */
export function hasBambuConnect() {
  try { execFileSync("reg", ["query", "HKCR\\bambu-connect"], { stdio: "ignore", windowsHide: true }); return true; } catch { return false; }
}

/** Opens the sliced file in Bambu Connect on this PC; there the user picks the printer and presses Send. */
export async function sendToBambuConnect(id, n) {
  if (!hasBambuConnect()) throw new Error("Bambu Connect is not installed on this PC. Get it from bambulab.com/en/download/bambu-connect, then try again");
  if (!sliceSummary(id, n)?.sliced) await sliceVersion(id, n);
  const file = join(dirname(store.versionFile(id, n, "model.3mf")), "slice", "sliced.gcode.3mf");
  if (!existsSync(file)) throw new Error("Bambu Studio did not make a sliced file");
  const name = `${store.getProject(id).name} v${+n}`;
  const url = `bambu-connect://import-file?path=${encodeURIComponent(file)}&name=${encodeURIComponent(name)}&version=1.0.0`;
  spawn("explorer.exe", [url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

// Bambu Studio on this PC, used headless: slices a model's 3MF for real print time, color changes and filament,
// and hands the sliced file to Bambu Connect, Bambu's sanctioned route from other apps to the printer.
import { execFile, spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync } from "node:fs";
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
    const out = join(dirname(model), "slice"), shape = statSync(model).mtimeMs;
    rmSync(out, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    mkdirSync(out, { recursive: true });
    await new Promise((ok, fail) => execFile(bambuPath, ["--slice", "0", "--export-3mf", "sliced.gcode.3mf", "--outputdir", out, model],
      { timeout: 15 * 60000, windowsHide: true, maxBuffer: 1 << 24 }, (err) => (existsSync(join(out, "result.json")) ? ok() : fail(err || new Error("Bambu Studio did not slice the model")))));
    const r = JSON.parse(readFileSync(join(out, "result.json"), "utf8"));
    if (r.return_code !== 0) throw new Error(`Bambu Studio: ${r.error_string || "slicing failed"}`);
    // Every plate counts: a model laid out one piece per plate prints as several jobs.
    const plates = r.sliced_plates?.length ? r.sliced_plates : [{}];
    const sum = (f) => plates.reduce((s, p) => s + (f(p) || 0), 0);
    const filaments = plates.flatMap((p) => p.filaments || []);
    const summary = {
      seconds: Math.round(sum((p) => p.total_predication)) + Math.round(r.prepare_time ?? 0),
      changes: sum((p) => p.filament_change_times),
      grams: filaments.reduce((s, f) => s + (f.total_used_g || 0), 0),
      modelGrams: filaments.reduce((s, f) => s + (f.main_used_g || 0), 0),
      // Time spent purging and on the prime tower: what color changes cost.
      colorSeconds: Math.round(sum((p) => (p.feature_type_times?.Flush || 0) + (p.feature_type_times?.["Prime tower"] || 0))),
      plates: plates.length,
      warnings: plates.flatMap((p) => [p.warning_message, ...(p.warnings || []).map((w) => w.msg || w)]).flat().filter(Boolean).map(String),
      sliced: existsSync(join(out, "sliced.gcode.3mf")),
      at: new Date().toISOString(),
    };
    for (const f of readdirSync(out)) if (/^plate_\d+\.gcode$/.test(f)) rmSync(join(out, f), { force: true }); // kept inside sliced.gcode.3mf
    // The model was rebuilt while Bambu Studio sliced the old one: these numbers are for a shape that is gone.
    if (!existsSync(model) || statSync(model).mtimeMs !== shape) return null;
    writeFileSync(join(dirname(model), "slice.json"), JSON.stringify(summary, null, 1));
    return summary;
  })();
  busy = run;
  let summary;
  try { summary = await run; } finally { if (busy === run) busy = null; }
  return summary ?? slice(id, n); // rebuilt meanwhile: slice the new shape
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

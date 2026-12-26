// Projects and their versions live as plain files under data/, so they are easy to back up.
// A version is refined in place by chat; each change keeps the previous state in v<n>/undo/<k>/.
import { mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync, rmSync, renameSync, cpSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { writeSTL, useBed } from "./mesh.js";
import { shapeOnlyGLB, meshGLB } from "./glb.js";
import { MAGNET_GAP } from "./beltkey.js";
import { PRINTERS, DEFAULT_PRINTER } from "./printers.js";
import { write3MF, pieces, NOZZLES } from "./threemf.js";

export const DATA = resolve(process.env.PRINT_STUDIO_DATA || "data");
const PROJECTS = join(DATA, "projects");
// The picture prompt rules: the app's own (prompts/picture.md, improved over time) unless the user saved their own.
const PICTURE_RULES = new URL("../prompts/picture.md", import.meta.url);
const MY_PICTURE_RULES = join(DATA, "picture-prompt.md");
const beltRules = () => readFileSync(new URL("../prompts/belt.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const appPictureRules = () => readFileSync(PICTURE_RULES, "utf8").replace(/\r\n/g, "\n");
const DEFAULT_SETTINGS = { bambuPath: "C:\\Program Files\\Bambu Studio\\bambu-studio.exe", falKey: "", magnet: { dia: 6, thick: 2 } };
const MAX_UNDO = 15;
// original.*: the model file as it was first made or uploaded (fal.ai's GLB with its texture), kept byte for byte.
const VERSION_FILES = ["meta.json", "mesh.json", "model.stl", "model.3mf", "preview.png", "thumb.png", "script.sculta", "images.json", "source.json.gz", "original.glb", "original.obj", "original.stl", "original.json", "shape.glb"];

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
function writeJson(path, value) {
  writeFileSync(path + ".tmp", JSON.stringify(value, null, 2));
  renameSync(path + ".tmp", path);
}
function dir(id, n) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("bad project id");
  if (n === undefined) return join(PROJECTS, id);
  if (!/^\d{1,5}$/.test(String(n))) throw new Error("bad version number");
  return join(PROJECTS, id, `v${+n}`);
}

// ---------- spending on paid 3D generation ----------
// A log of every paid fal.ai run at fal's list price, kept apart from the models so deleting one does not hide its cost.
const SPENDING = join(DATA, "spending.json");
/** All entries; the first read rebuilds them from the models already made (their tier and color are recorded). */
export function spending(estimate) {
  if (existsSync(SPENDING)) return readJson(SPENDING);
  const entries = [];
  for (const p of listProjects()) for (const v of getProject(p.id).versions) {
    if (!v.engine || v.engine === "import") continue;
    const color = / with colou?r/.test(v.summary || ""), photos = images(p.id, v.n).filter((i) => i.view !== "skip").length;
    // Several versions of one model are tries of one job (one per photo) or chat changes (free): only tries cost.
    if (v.parent || (v.n > 1 && !/^Shape from/.test(v.summary || ""))) continue;
    entries.push({ at: v.created, engine: v.engine, color, cost: estimate(v.engine, photos, color), projectId: p.id, name: p.name, rebuilt: true });
  }
  entries.sort((a, b) => a.at.localeCompare(b.at));
  writeJson(SPENDING, entries);
  return entries;
}
/** Logs a paid run at once (so a failure later still counts it) and returns its id, for tagging it with its model. */
export function addSpend(entry, estimate) {
  const entries = spending(estimate), id = randomUUID();
  entries.push({ id, at: new Date().toISOString(), ...entry });
  writeJson(SPENDING, entries);
  return id;
}
// ---------- activity: every generation and prompt-builder call, with its service, time, result and cost ----------
const ACTIVITY = join(DATA, "activity.json");
const MAX_ACTIVITY = 3000;
export function logActivity(entry) {
  mkdirSync(DATA, { recursive: true });
  const list = existsSync(ACTIVITY) ? readJson(ACTIVITY) : [];
  list.push({ id: randomUUID(), ...entry });
  writeJson(ACTIVITY, list.slice(-MAX_ACTIVITY));
}
/** Newest first. Paid runs from before this log existed come from the spending log, so the history is complete. */
export function activity(estimate) {
  const list = existsSync(ACTIVITY) ? readJson(ACTIVITY) : [];
  const covered = new Set(list.flatMap((e) => e.spendIds || []));
  const since = list[0]?.at || "9999";
  const older = spending(estimate).filter((e) => !covered.has(e.id) && e.at < since).map((e) => ({
    id: e.id || e.at, at: e.at, mode: "sculpt", name: e.name, projectId: e.projectId, service: "fal.ai", engine: e.engine, color: e.color,
    cost: e.cost, status: "ok", note: e.rebuilt ? "From before the activity log: cost worked out from the model's settings." : "From before the activity log.",
  }));
  return [...older, ...list].sort((a, b) => b.at.localeCompare(a.at));
}

/** The model a run was for, once that model is saved: the gallery shows each model's cost from this. */
export function tagSpend(ids, projectId) {
  if (!ids.length || !existsSync(SPENDING)) return;
  const entries = readJson(SPENDING);
  for (const e of entries) if (ids.includes(e.id)) e.projectId = projectId;
  writeJson(SPENDING, entries);
}

export function getSettings() {
  const p = join(DATA, "settings.json");
  return existsSync(p) ? { ...DEFAULT_SETTINGS, ...readJson(p) } : { ...DEFAULT_SETTINGS };
}
/** What the browser may see: never the keys themselves. */
export function publicSettings() {
  const s = getSettings();
  const key = s.falKey || process.env.FAL_KEY || "";
  // Never the key itself: only that one is saved and its last 4 characters, so the user can tell which one.
  return { bambuPath: s.bambuPath, fal: !!key, falHint: key ? key.slice(-4) : "", falFromEnv: !s.falKey && !!process.env.FAL_KEY,
    magnet: myMagnet(), magnetGap: MAGNET_GAP, defaults: cleanDefaults(s.defaults), artStyles: s.artStyles || [],
    pictureRules: existsSync(MY_PICTURE_RULES) ? readFileSync(MY_PICTURE_RULES, "utf8").replace(/\r\n/g, "\n") : appPictureRules(),
    pictureRulesDefault: appPictureRules(), pictureRulesMine: existsSync(MY_PICTURE_RULES), beltRules: beltRules(),
    printers: Object.fromEntries(Object.entries(PRINTERS).map(([id, p]) => [id, { name: p.name, bed: p.bed, ams: p.ams, note: p.note }])) };
}
/** Starting values for the create form; the user changes them in Settings. */
export const DEFAULTS = {
  model: "opus", reviews: 2, maxColors: 0, glue: false, layout: "together",
  artWidth: 80, artStyle: "Traditional tattoo", artShape: "outline", artColors: 3, artMagnet: false, artMagnetCount: 1, artHang: "none", artHole: 5, artTop: "flat", artFaceDown: false,
  engine: "draft", figHeight: 80, figColor: false, figColors: 3, nozzle: "0.4", printer: DEFAULT_PRINTER, view: "guided",
};
const DEFAULT_CHECK = {
  model: (v) => ["opus", "sonnet"].includes(v), reviews: (v) => Number.isInteger(v) && v >= 0 && v <= 4,
  maxColors: (v) => Number.isInteger(v) && v >= 0 && v <= 4, glue: (v) => typeof v === "boolean", layout: (v) => ["together", "plates"].includes(v),
  artWidth: (v) => v >= 15 && v <= 250, artStyle: (v) => typeof v === "string" && v.length <= 40, artShape: (v) => ["outline", "circle", "rounded", "rect"].includes(v), artColors: (v) => Number.isInteger(v) && v >= 1 && v <= 4,
  artMagnet: (v) => typeof v === "boolean", artMagnetCount: (v) => [1, 2, 3, 4, 6].includes(v), artTop: (v) => ["flat", "auto", "raised"].includes(v), artFaceDown: (v) => typeof v === "boolean", artHang: (v) => ["none", "tab", "inside"].includes(v), artHole: (v) => v >= 1 && v <= 15,
  engine: (v) => typeof v === "string" && /^[a-z]+$/.test(v), figHeight: (v) => v >= 10 && v <= 250, figColor: (v) => typeof v === "boolean",
  figColors: (v) => Number.isInteger(v) && v >= 2 && v <= 4, nozzle: (v) => NOZZLES.includes(v),
  printer: (v) => v in PRINTERS, view: (v) => ["guided", "classic"].includes(v),
};
/** Saved defaults over the app's own, dropping any value no longer allowed (an older hang hole of 0, say). */
const cleanDefaults = (saved = {}) => ({ ...DEFAULTS, ...Object.fromEntries(Object.entries(saved).filter(([k, v]) => DEFAULT_CHECK[k]?.(v))) });
/** The user's magnets (disc diameter × thickness, mm): magnet pockets use them unless told otherwise. */
export function myMagnet() {
  const m = getSettings().magnet || {};
  return { dia: +m.dia > 0 ? +m.dia : 6, thick: +m.thick > 0 ? +m.thick : 2 };
}
/** A pocket for the user's magnets: MAGNET_GAP wider and 0.2 mm deeper, so it sits flush with room for glue. */
export const magnetNote = () => { const { dia, thick } = myMagnet(); return `The user's magnets are ${dia} × ${thick} mm discs: use that size for any magnet pocket unless told otherwise (pocket ${+(dia + MAGNET_GAP).toFixed(1)} mm wide, ${thick + 0.2} mm deep).`; };
export function saveSettings(input = {}) {
  mkdirSync(DATA, { recursive: true });
  const s = getSettings();
  if (input.bambuPath) s.bambuPath = String(input.bambuPath);
  if (input.magnet) {
    const dia = +input.magnet.dia, thick = +input.magnet.thick;
    if (!(dia >= 2 && dia <= 60 && thick >= 0.5 && thick <= 10)) throw new Error("magnet size: diameter 2–60 mm, thickness 0.5–10 mm");
    s.magnet = { dia, thick };
  }
  if (input.defaults && typeof input.defaults === "object") {
    const d = { ...(s.defaults || {}) };
    for (const [k, v] of Object.entries(input.defaults)) {
      if (!DEFAULT_CHECK[k]) continue;
      if (!DEFAULT_CHECK[k](v)) throw new Error(`default ${k}: ${JSON.stringify(v)} is not allowed`);
      d[k] = v;
    }
    s.defaults = d;
    if (d.printer) useBed(d.printer);
  }
  // The picture prompt: the user's own looks (name + description), and rules (the app's own when unchanged).
  if (Array.isArray(input.artStyles)) {
    s.artStyles = input.artStyles.slice(0, 40).map((x) => ({ name: String(x?.name || "").trim().slice(0, 40), text: String(x?.text || "").trim().slice(0, 500) })).filter((x) => x.name && x.text);
  }
  if (typeof input.pictureRules === "string") {
    const text = input.pictureRules.replace(/\r\n/g, "\n").slice(0, 20000);
    if (!text.trim() || text.trim() === appPictureRules().trim()) rmSync(MY_PICTURE_RULES, { force: true });
    else { mkdirSync(DATA, { recursive: true }); writeFileSync(MY_PICTURE_RULES, text); }
  }
  delete s.artTemplate; delete s.artRules; // earlier prompt formats
  // An empty field keeps the saved key; "-" clears it.
  for (const k of ["falKey"]) if (typeof input[k] === "string" && input[k].trim()) s[k] = input[k].trim() === "-" ? "" : input[k].trim();
  writeJson(join(DATA, "settings.json"), s);
  return publicSettings();
}
export const apiKey = () => getSettings().falKey || process.env.FAL_KEY || "";

export function createProject(name, kind = "design") {
  const project = { id: randomUUID(), name: String(name || "Untitled").trim().slice(0, 80) || "Untitled", kind, created: new Date().toISOString() };
  mkdirSync(dir(project.id), { recursive: true });
  writeJson(join(dir(project.id), "project.json"), project);
  return project;
}
export function getProject(id) {
  const project = readJson(join(dir(id), "project.json"));
  const versions = readdirSync(dir(id), { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^v\d+$/.test(e.name) && existsSync(join(dir(id), e.name, "meta.json")))
    .map((e) => readJson(join(dir(id), e.name, "meta.json")))
    .sort((a, b) => a.n - b.n);
  return { kind: versions[0] ? kindOf(versions[0].mode) : "design", ...project, versions };
}
export const kindOf = (mode) => (mode === "relief" ? "art" : ["sculpt", "meshy"].includes(mode) ? "sculpt" : mode === "belt" ? "belt" : "design");

export function listProjects() {
  if (!existsSync(PROJECTS)) return [];
  // What each model cost on fal.ai, from the spending log (list prices); designs and raised art cost nothing there.
  const cost = {};
  if (existsSync(SPENDING)) for (const e of readJson(SPENDING)) cost[e.projectId] = (cost[e.projectId] || 0) + (e.cost || 0);
  return readdirSync(PROJECTS)
    .filter((id) => existsSync(join(PROJECTS, id, "project.json")))
    .map((id) => {
      const { versions, ...p } = getProject(id);
      const last = versions.at(-1);
      // Print status and Bambu's print time for the gallery card (the latest version's).
      let seconds = 0;
      try { if (last) seconds = readJson(join(dir(id, last.n), "slice.json")).seconds || 0; } catch {}
      return { ...p, printResult: last?.printResult || "untested", printer: last?.printer || DEFAULT_PRINTER, seconds, flexi: !!last?.params?.flexi, versions: versions.length, latest: last?.n ?? 0, preview: !!last?.hasPreview, thumb: !!last && existsSync(join(dir(id, last.n), "thumb.png")), colors: [...new Set(last?.parts.map((x) => x.color) ?? [])], rating: Math.max(0, ...versions.map((v) => v.rating || 0)), cost: Math.round((cost[id] || 0) * 100) / 100, updated: last?.updated ?? last?.created ?? p.created };
    })
    .sort((a, b) => b.updated.localeCompare(a.updated));
}
/** Renames a model and/or archives it: an archived model is kept but left out of the gallery. */
export function updateProject(id, { name, archived } = {}) {
  const p = readJson(join(dir(id), "project.json"));
  if (name !== undefined) p.name = String(name).trim().slice(0, 80) || p.name;
  if (archived !== undefined) { if (archived) p.archived = true; else delete p.archived; }
  writeJson(join(dir(id), "project.json"), p);
  return p;
}
export const renameProject = (id, name) => updateProject(id, { name });
/** Several models at once: delete, archive or restore. */
export function bulkProjects(ids, action) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 500) throw new Error("choose some models");
  if (!["delete", "archive", "restore"].includes(action)) throw new Error("unknown action");
  for (const id of ids) {
    dir(id); // checks the id
    if (action === "delete") deleteProject(id);
    else updateProject(id, { archived: action === "archive" });
  }
  return { done: ids.length };
}
export const deleteProject = (id) => rmSync(dir(id), { recursive: true, force: true });

/** Writes a version's files. data: { parts, png, script, images, source } */
/** The Bambu project for a version's parts, with its plates and the nozzle it prints with. */
const project3MF = (parts, name, { layout, nozzle, printer } = {}) => write3MF(parts, name, { platePerPiece: layout === "plates", nozzle: nozzle || "0.4", printer: printer || "p2s" });
function writeFiles(d, name, data, meta = {}) {
  // Coordinates to 0.0001 mm: float32 noise past that only makes the file (and the phone's download) twice as big.
  writeFileSync(join(d, "mesh.json"), JSON.stringify(data.parts, (k, v) => (k === "positions" ? Array.from(v, (x) => Math.round(x * 1e4) / 1e4) : v)));
  writeFileSync(join(d, "model.stl"), writeSTL(data.parts));
  writeFileSync(join(d, "model.3mf"), project3MF(data.parts, name, meta));
  if (data.png) writeFileSync(join(d, "preview.png"), data.png);
  if (data.script) writeFileSync(join(d, "script.sculta"), data.script);
  if (data.images?.length) writeJson(join(d, "images.json"), data.images);
  if (data.original) {
    const ext = (data.original.name.match(/\.(glb|obj|stl)$/i)?.[1] || "glb").toLowerCase();
    for (const f of ["original.glb", "original.obj", "original.stl", "shape.glb"]) rmSync(join(d, f), { force: true }); // a remake replaces it
    writeFileSync(join(d, `original.${ext}`), data.original.data);
    writeJson(join(d, "original.json"), { ...data.original.info, file: `original.${ext}`, name: data.original.name, bytes: data.original.data.length });
  }
  if (data.source) writeFileSync(join(d, "source.json.gz"), gzipSync(JSON.stringify(data.source, (k, v) => (ArrayBuffer.isView(v) ? Array.from(v) : v))));
}
const describe = (data) => ({
  parts: data.parts.map(({ name, slot, color }) => ({ name, slot, color })),
  hasScript: !!data.script, hasPreview: !!data.png, params: data.params || null, pieces: pieces(data.parts).groups.length,
});

/**
 * The user's own color choices (Change a color, in the model's color list): original color → the one they picked,
 * all lower case. Kept with the version, so a rebuild (Adjust, Update) that draws the original colors again keeps them.
 */
export const recolorParts = (parts, map) => !map || !Object.keys(map).length ? parts : parts.map((p) => ({
  ...p, color: map[p.color.toLowerCase()] ?? p.color,
  ...(p.palette && { palette: Object.fromEntries(Object.entries(p.palette).map(([k, c]) => [k, map[String(c).toLowerCase()] ?? c])) }),
}));

export function addVersion(id, meta, data) {
  const n = (getProject(id).versions.at(-1)?.n ?? 0) + 1;
  // Written to a side folder and renamed when complete: a restart mid-save leaves no half-saved model.
  const d = dir(id, n), part = d + ".part";
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true });
  // A new model prints with the nozzle the printer has now (Settings); each version can change it.
  meta = { nozzle: publicSettings().defaults.nozzle, printer: publicSettings().defaults.printer, ...meta };
  writeFiles(part, getProject(id).name, data, meta);
  const full = { ...meta, n, created: new Date().toISOString(), rating: 0, printResult: "untested", notes: "", undo: 0, ...describe(data) };
  writeJson(join(part, "meta.json"), full);
  renameSync(part, d);
  return full;
}

/**
 * Drops a version's print estimate and sliced file. The estimate goes first: without it the old sliced file is
 * never shown or sent. Bambu Studio may still be slicing the old shape in the folder (Windows then refuses the
 * delete), so the folder gets a few tries and is otherwise left for the next slice to replace.
 */
function clearSlice(d) {
  rmSync(join(d, "slice.json"), { force: true });
  try { rmSync(join(d, "slice"), { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }); } catch {}
}
/** Refines a version in place; the previous state can be restored with undoVersion. */
export function replaceVersion(id, n, change, data) {
  const d = dir(id, n), meta = readJson(join(d, "meta.json"));
  const k = (meta.undo || 0) + 1, keep = join(d, "undo", String(k));
  mkdirSync(keep, { recursive: true });
  for (const f of VERSION_FILES) if (existsSync(join(d, f))) cpSync(join(d, f), join(keep, f));
  for (const f of ["preview.png", "script.sculta"]) if (existsSync(join(d, f)) && !data[f === "preview.png" ? "png" : "script"]) rmSync(join(d, f));
  rmSync(join(d, "thumb.png"), { force: true }); // the model changed: its list thumbnail is drawn again
  clearSlice(d); // and its print estimate is out of date
  rmSync(join(d, "undo", String(k - MAX_UNDO)), { recursive: true, force: true });
  // A rebuild draws the original colors: the user's color choices go back on (already on when they just made one).
  if (!data.colored) data = { ...data, parts: recolorParts(data.parts, change.recolor ?? meta.recolor) };
  writeFiles(d, getProject(id).name, { ...data, images: data.images ?? images(id, n), source: data.source ?? source(id, n) }, meta);
  const full = { ...meta, ...change, ...describe(data), undo: k, updated: new Date().toISOString() };
  writeJson(join(d, "meta.json"), full);
  return full;
}
/** Rewrites a version's Bambu project after a print choice changes; the print estimate goes with it. */
function rewrite3MF(id, n, change) {
  const d = dir(id, n), meta = { ...readJson(join(d, "meta.json")), ...change };
  const parts = JSON.parse(readFileSync(join(d, "mesh.json"), "utf8"));
  writeFileSync(join(d, "model.3mf"), project3MF(parts, getProject(id).name, meta));
  clearSlice(d);
  const full = { ...meta, pieces: pieces(parts).groups.length };
  writeJson(join(d, "meta.json"), full);
  return full;
}
/** Pieces together on one plate, or each piece on its own plate (no color changes between pieces). */
export function setLayout(id, n, layout) {
  if (!["together", "plates"].includes(layout)) throw new Error("unknown layout");
  return rewrite3MF(id, n, { layout });
}
/** The nozzle on the printer (mm): the project's printer, print and filament settings come from Bambu's profiles for it. */
/** The printer a version is made for: its project takes that printer's profiles and build plate. */
export function setPrinter(id, n, printer) {
  if (!(printer in PRINTERS)) throw new Error("unknown printer");
  return rewrite3MF(id, n, { printer });
}
export function setNozzle(id, n, nozzle) {
  if (!NOZZLES.includes(nozzle)) throw new Error(`nozzle: ${NOZZLES.join(" or ")} mm`);
  return rewrite3MF(id, n, { nozzle });
}
/** Changes one of a version's colors (every part in it), as a step Undo can take back. */
export function recolorVersion(id, n, from, to) {
  const hex = /^#[0-9a-f]{6}$/;
  from = String(from || "").toLowerCase(); to = String(to || "").toLowerCase();
  if (!hex.test(from) || !hex.test(to)) throw new Error("colors are #rrggbb");
  const d = dir(id, n), meta = readJson(join(d, "meta.json")), parts = JSON.parse(readFileSync(join(d, "mesh.json"), "utf8"));
  if (!parts.some((p) => p.color.toLowerCase() === from)) throw new Error("no part has that color");
  // The choice is kept against the picture's (or script's) own color, so a rebuild can put it back on.
  const map = { ...(meta.recolor || {}) };
  let mapped = false;
  for (const k of Object.keys(map)) if (map[k] === from) { map[k] = to; mapped = true; }
  if (!mapped) map[from] = to;
  for (const k of Object.keys(map)) if (map[k] === k) delete map[k];
  const { script, png } = versionData(id, n);
  return replaceVersion(id, n, { recolor: map }, { parts: recolorParts(parts, { [from]: to }), script, png, params: meta.params, colored: true });
}
export function undoVersion(id, n) {
  const d = dir(id, n), meta = readJson(join(d, "meta.json"));
  const keep = join(d, "undo", String(meta.undo || 0));
  if (!meta.undo || !existsSync(keep)) throw new Error("nothing to undo");
  const { rating, printResult, notes } = meta;
  for (const f of VERSION_FILES) rmSync(join(d, f), { force: true });
  for (const f of readdirSync(keep)) renameSync(join(keep, f), join(d, f));
  rmSync(keep, { recursive: true, force: true });
  const restored = { ...readJson(join(d, "meta.json")), rating, printResult, notes, undo: meta.undo - 1, updated: new Date().toISOString() };
  writeJson(join(d, "meta.json"), restored);
  return restored;
}
/** Saves the current state of a version as a new version, so chat can keep refining one while the other stays. */
export function copyVersion(id, n) {
  const src = dir(id, n), m = (getProject(id).versions.at(-1)?.n ?? 0) + 1, d = dir(id, m);
  mkdirSync(d, { recursive: true });
  for (const f of VERSION_FILES) if (existsSync(join(src, f))) cpSync(join(src, f), join(d, f));
  const meta = { ...readJson(join(src, "meta.json")), n: m, parent: +n, created: new Date().toISOString(), updated: undefined, undo: 0, rating: 0, printResult: "untested", notes: "" };
  writeJson(join(d, "meta.json"), meta);
  return meta;
}
/** A separate new model from one version of another: its files, settings and pictures; not its chat or ratings. */
export function duplicateProject(id, n, name) {
  const from = getProject(id), src = dir(id, n);
  if (!existsSync(join(src, "meta.json"))) throw new Error("no such version");
  const p = createProject(name || `${from.name} (copy)`, from.kind), d = dir(p.id, 1);
  mkdirSync(d, { recursive: true });
  for (const f of VERSION_FILES) if (existsSync(join(src, f))) cpSync(join(src, f), join(d, f));
  const meta = { ...readJson(join(src, "meta.json")), n: 1, parent: undefined, created: new Date().toISOString(), updated: undefined, undo: 0, rating: 0, printResult: "untested", notes: "", copiedFrom: { id, n: +n } };
  writeJson(join(d, "meta.json"), meta);
  // The print estimate and the sliced file go together: one without the other would claim a slice that is not there.
  if (existsSync(join(src, "slice.json")) && existsSync(join(src, "slice", "sliced.gcode.3mf"))) {
    cpSync(join(src, "slice.json"), join(d, "slice.json"));
    cpSync(join(src, "slice"), join(d, "slice"), { recursive: true });
  }
  return { projectId: p.id, n: 1 };
}
export function deleteVersion(id, n) {
  rmSync(dir(id, n), { recursive: true, force: true });
  if (!getProject(id).versions.length) deleteProject(id);
}

export function rateVersion(id, n, { rating, printResult, notes }) {
  const p = join(dir(id, n), "meta.json");
  const meta = readJson(p);
  if (rating !== undefined) meta.rating = Math.max(0, Math.min(5, Math.round(+rating) || 0));
  if (["untested", "good", "failed"].includes(printResult)) meta.printResult = printResult;
  if (notes !== undefined) meta.notes = String(notes).slice(0, 4000);
  writeJson(p, meta);
  return meta;
}
/** A small list thumbnail drawn by a browser, kept so the model is drawn only once (never shown to Claude). */
export function saveThumb(id, n, png) {
  if (!existsSync(join(dir(id, n), "meta.json"))) throw new Error("no such version");
  if (!(png.length > 8 && png.length < 400000 && png.readUInt32BE(0) === 0x89504e47)) throw new Error("not a small PNG");
  writeFileSync(join(dir(id, n), "thumb.png"), png);
}
export function versionFile(id, n, file) {
  const p = join(dir(id, n), file);
  return existsSync(p) ? p : null;
}
/** Reference images: images.json, or the single image.json of older versions. */
export function images(id, n) {
  const many = versionFile(id, n, "images.json"), one = versionFile(id, n, "image.json");
  return many ? readJson(many) : one ? [readJson(one)] : [];
}
/**
 * The model's shape as a .glb with no color, saved with the version (shape.glb) the first time it is asked for. From
 * the original GLB as made (full detail, same placement); a model kept before originals were saved uses its kept
 * shape, and an uploaded STL or OBJ its kept shape too. Null when the version has neither (designs, raised art).
 */
export function shapeGLB(id, n) {
  const have = versionFile(id, n, "shape.glb");
  if (have) return have;
  const d = dir(id, n), glb = versionFile(id, n, "original.glb");
  let out = null;
  if (glb) out = shapeOnlyGLB(readFileSync(glb));
  else { const src = source(id, n); if (src?.positions && src?.triangles) out = meshGLB(src); }
  if (!out) return null;
  writeFileSync(join(d, "shape.glb"), out);
  return join(d, "shape.glb");
}

export function source(id, n) {
  const p = versionFile(id, n, "source.json.gz");
  if (!p) return null;
  const src = JSON.parse(gunzipSync(readFileSync(p)).toString("utf8"));
  // Older saves wrote typed arrays as {"0": …} objects.
  for (const k of ["positions", "triangles", "colors"]) if (src[k] && !Array.isArray(src[k])) src[k] = Object.values(src[k]);
  return src;
}
export function versionData(id, n) {
  const read = (f) => versionFile(id, n, f);
  return {
    meta: readJson(read("meta.json")),
    script: read("script.sculta") ? readFileSync(read("script.sculta"), "utf8") : null,
    images: images(id, n),
    png: read("preview.png") ? readFileSync(read("preview.png")) : null,
  };
}

/** The conversation about a project: [{ role: "user"|"claude", text, n, at, changed? }] */
export function chat(id) {
  const p = join(dir(id), "chat.json");
  return existsSync(p) ? readJson(p) : [];
}
export function addChat(id, message) {
  const all = chat(id);
  all.push({ ...message, at: new Date().toISOString() });
  writeJson(join(dir(id), "chat.json"), all.slice(-200));
  return all;
}

/** What the user's ratings teach: their best-rated CAD designs and notes from failed prints. */
export function lessons(exceptProject) {
  const all = listProjects().filter((p) => p.id !== exceptProject).flatMap((p) => getProject(p.id).versions.map((v) => ({ ...v, project: p.id })));
  const favourites = all
    .filter((v) => v.rating >= 4 && v.hasScript)
    .sort((a, b) => b.rating - a.rating || b.created.localeCompare(a.created))
    .slice(0, 2)
    .map((v) => ({ ...v, script: readFileSync(join(dir(v.project, v.n), "script.sculta"), "utf8") }));
  const failures = all
    .filter((v) => (v.printResult === "failed" || (v.rating && v.rating <= 2)) && v.notes)
    .sort((a, b) => b.created.localeCompare(a.created))
    .slice(0, 8);
  return { favourites, failures };
}

// The build plate follows the printer in Settings.
try { useBed(cleanDefaults(getSettings().defaults).printer); } catch {}

// Local-only web server. It can start Claude and Bambu Studio, so it never listens beyond localhost.
import { createServer } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createGzip, gzipSync } from "node:zlib";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { extname, join, normalize, sep, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as store from "./store.js";
import { generate } from "./generate.js";
import { ENGINES, falBalance } from "./sculpt.js";
import { spendEstimate } from "./generate.js";
import { sliceVersion, sliceSummary, sendToBambuConnect, hasBambuConnect } from "./bambu.js";
import { readToolpaths } from "./toolpaths.js";
import { buildPrompt } from "./assist.js";
import { printLayout, write3MF } from "./threemf.js";
import { PNG } from "pngjs";
import { meshBin } from "./meshbin.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".stl": "model/stl", ".3mf": "model/3mf", ".glb": "model/gltf-binary", ".json": "application/json", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
const jobs = new Map();

// Besides localhost, accept this machine's own Tailscale name (reached via "tailscale serve", tailnet only).
function tailscaleName() {
  try {
    const bin = process.platform === "win32" ? "C:\\Program Files\\Tailscale\\tailscale.exe" : "tailscale";
    const name = JSON.parse(execFileSync(bin, ["status", "--json"], { timeout: 5000, windowsHide: true })).Self?.DNSName;
    return name ? name.replace(/\.$/, "").toLowerCase() : null;
  } catch {
    return null;
  }
}
const TAILNET = process.env.PRINT_STUDIO_TAILSCALE !== "0";
const HOSTS = new Set(["localhost", "127.0.0.1", ...(TAILNET ? [tailscaleName()] : []).filter(Boolean)]);
// The name lookup can fail at startup (Tailscale not up yet, or slow): ask again, at most once a minute, when a
// ts.net name comes in that we don't know yet. Only this machine's own name is ever added.
let lastLookup = 0;
function knownHost(host) {
  if (HOSTS.has(host)) return true;
  if (!TAILNET || !host.endsWith(".ts.net") || Date.now() - lastLookup < 60000) return false;
  lastLookup = Date.now();
  const name = tailscaleName();
  if (name) HOSTS.add(name);
  return HOSTS.has(host);
}

/** The sliced file's toolpaths: without a layer, the list of layers and which one is the picture's face; with one,
 *  its paths (compressed: a detailed layer is a few hundred KB of numbers). */
function toolpaths(req, res, id, n, layer) {
  const model = store.versionFile(id, n, "model.3mf");
  // Only with its estimate: a sliced file without one is for a shape that has since changed.
  const tp = model && sliceSummary(id, n) && readToolpaths(join(dirname(model), "slice", "sliced.gcode.3mf"));
  if (!tp || !tp.layers.length) return send(res, 404, { error: "not sliced yet" });
  if (layer === undefined) {
    const { meta } = store.versionData(id, n);
    // Raised art printed face down shows its picture on the first layer; everything else on the top.
    const face = meta.mode === "relief" && meta.params?.faceDown ? 0 : tp.layers.length - 1;
    return send(res, 200, { colors: tp.colors, layers: tp.layers.map((l) => l.z), plates: tp.plates, face });
  }
  const l = tp.layers[+layer];
  if (!l) return send(res, 404, { error: "no such layer" });
  const json = JSON.stringify({ z: l.z, paths: l.paths });
  if (/\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
    res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip", "Cache-Control": "no-store", Vary: "Accept-Encoding" });
    return res.end(gzipSync(json, { level: 4 }));
  }
  res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(json);
}
function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}
function file(res, path, extra = {}) {
  // The app's own pages and scripts change as it is improved: phones (Safari especially) must never reuse an old copy.
  const own = /\.(html|js|css)$/.test(path) && !path.includes(`${sep}node_modules${sep}`);
  res.writeHead(200, { "Content-Type": TYPES[extname(path)] || "application/octet-stream", "Cache-Control": own ? "no-store" : "no-cache", ...extra });
  createReadStream(path).pipe(res);
}
/** A small PNG (data URL) of a kept picture ({width, height, rgba}), for the form. */
function thumbnail({ width, height, rgba }, side = 160) {
  const src = Buffer.from(rgba, "base64"), k = Math.min(1, side / Math.max(width, height));
  const w = Math.max(1, Math.round(width * k)), h = Math.max(1, Math.round(height * k)), png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (Math.min(height - 1, Math.floor(y / k)) * width + Math.min(width - 1, Math.floor(x / k))) * 4;
    src.copy(png.data, (y * w + x) * 4, i, i + 4);
  }
  return `data:image/png;base64,${PNG.sync.write(png).toString("base64")}`;
}

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    if ((size += c.length) > 120e6) throw new Error("request too large");
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function startJob(input) {
  const running = [...jobs.values()].filter((j) => !j.finished).length;
  if (running >= 2) throw new Error("two generations are already running; wait or cancel one");
  const job = { id: randomUUID(), events: [], listeners: new Set(), finished: false, abort: new AbortController(),
    label: String(input?.name || "").slice(0, 80), mode: input?.mode, started: Date.now() };
  jobs.set(job.id, job);
  const emit = (e) => {
    if (e.type !== "token") job.events.push(e); // tokens are live-only
    for (const res of job.listeners) res.write(`data: ${JSON.stringify(e)}\n\n`);
  };
  generate(input, emit, job.abort.signal)
    .catch((err) => emit({ type: "error", text: job.abort.signal.aborted ? "Cancelled" : err.message }))
    .finally(() => {
      try { store.logActivity(activityEntry(input, job)); } catch (err) { console.error("activity log:", err.message); }
      job.finished = true;
      for (const res of job.listeners) res.end();
      setTimeout(() => jobs.delete(job.id), 600000).unref();
    });
  return job.id;
}

/** One line of the activity log for a finished job: what ran, on which service, how long, what it cost. */
function activityEntry(input, job) {
  const done = job.events.find((e) => e.type === "done"), err = job.events.find((e) => e.type === "error");
  const spends = job.events.filter((e) => e.type === "spend");
  const mode = input?.mode, claude = ["cad", "chat"].includes(mode) || (mode === "relief" && input.prompt?.trim());
  const project = done?.projectId || input?.projectId;
  let name = input?.name || "";
  try { if (project) name = store.getProject(project).name; } catch { /* deleted since */ }
  return {
    at: new Date(job.started).toISOString(), ms: Date.now() - job.started, mode, name, projectId: project, n: done?.n ?? input?.n,
    service: mode === "sculpt" && input.sculpt?.engine !== "import" ? "fal.ai" : claude ? "Claude" : "This PC",
    model: claude ? input.model || "opus" : undefined, engine: mode === "sculpt" ? input.sculpt?.engine : undefined, color: mode === "sculpt" ? !!input.sculpt?.color : undefined,
    reviews: ["cad", "chat"].includes(mode) ? reviewsOf(input) : undefined,
    prompt: String(input?.prompt || input?.message || "").slice(0, 300),
    cost: spends.reduce((s, e) => s + (e.cost || 0), 0), spendIds: spends.map((e) => e.id),
    status: done ? "ok" : job.abort.signal.aborted ? "cancelled" : "failed", error: done ? undefined : err?.text,
  };
}
const reviewsOf = (input) => (Number.isInteger(input?.reviews) ? input.reviews : input?.selfCheck === false ? 0 : 2);

// The last few binary models, by file and its state: a model is opened, then usually opened again.
const binCache = new Map();
function meshBinCached(f, thumb) {
  const s = statSync(f), key = `${f}|${s.size}|${s.mtimeMs}|${thumb}`;
  let bin = binCache.get(key);
  if (!bin) {
    const parts = JSON.parse(readFileSync(f, "utf8"));
    let cell = 0;
    if (thumb) {
      // Corners closer than 1/400 of the model's size merge: invisible in a thumbnail, a fraction of the data.
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const p of parts) for (let i = 0; i < p.positions.length; i++) { const k = i % 3; if (p.positions[i] < lo[k]) lo[k] = p.positions[i]; if (p.positions[i] > hi[k]) hi[k] = p.positions[i]; }
      cell = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 400;
    }
    bin = meshBin(parts, cell);
    binCache.set(key, bin);
    while (binCache.size > 3) binCache.delete(binCache.keys().next().value);
  }
  return bin;
}

function openInBambu(id, n) {
  const model = store.versionFile(id, n, "model.3mf");
  const { bambuPath } = store.getSettings();
  if (!model) throw new Error("no 3MF for that version");
  if (!/bambu-studio\.exe$|orca-slicer\.exe$/i.test(bambuPath) || !existsSync(bambuPath))
    throw new Error(`Bambu Studio not found at ${bambuPath}. Fix the path in Settings.`);
  spawn(bambuPath, [model], { detached: true, stdio: "ignore" }).unref();
}

async function api(req, res, path) {
  const parts = path.split("/").slice(2);
  const [a, id, b, n, c] = parts;
  const m = req.method;
  if (a === "settings" && m === "GET") return send(res, 200, { ...store.publicSettings(), engines: ENGINES, bambuConnect: hasBambuConnect() });
  if (a === "assist" && m === "POST") {
    const input = await body(req), at = new Date().toISOString(), t = Date.now();
    const entry = { at, mode: "assist", kind: input.kind, service: "Claude", model: process.env.ASSIST_MODEL || "haiku", prompt: String(input.idea || "").slice(0, 300), cost: 0 };
    try { const out = await buildPrompt(input); store.logActivity({ ...entry, ms: Date.now() - t, status: "ok", name: out.name }); return send(res, 200, out); }
    catch (err) { store.logActivity({ ...entry, ms: Date.now() - t, status: "failed", error: err.message }); throw err; }
  }
  if (a === "activity" && m === "GET") {
    const entries = store.activity(spendEstimate);
    return send(res, 200, { entries, balance: await falBalance() });
  }
  if (a === "spending" && m === "GET") {
    const entries = store.spending(spendEstimate);
    return send(res, 200, { total: entries.reduce((s, e) => s + e.cost, 0), runs: entries.length, balance: await falBalance(), recent: entries.slice(-20).reverse() });
  }
  if (a === "settings" && m === "PUT") return send(res, 200, { ...store.saveSettings(await body(req)), engines: ENGINES });
  if (a === "projects") {
    if (!id && m === "GET") return send(res, 200, store.listProjects());
    if (id === "bulk" && m === "POST") { const { ids, action } = await body(req); return send(res, 200, store.bulkProjects(ids, action)); }
    if (id && !b && m === "GET") return send(res, 200, store.getProject(id));
    if (id && !b && m === "PUT") return send(res, 200, store.updateProject(id, await body(req)));
    if (id && !b && m === "DELETE") return store.deleteProject(id), send(res, 200, {});
    if (b === "chat" && m === "GET") return send(res, 200, store.chat(id));
    if (b === "v" && n) {
      if (!c && m === "GET") return send(res, 200, { script: store.versionData(id, n).script });
      if (!c && m === "PUT") return send(res, 200, store.rateVersion(id, n, await body(req)));
      if (!c && m === "DELETE") return store.deleteVersion(id, n), send(res, 200, {});
      if (c === "undo" && m === "POST") return send(res, 200, store.undoVersion(id, n));
      if (c === "copy" && m === "POST") return send(res, 200, store.copyVersion(id, n));
      if (c === "duplicate" && m === "POST") return send(res, 200, store.duplicateProject(id, n, (await body(req)).name));
      if (c === "open" && m === "POST") return openInBambu(id, n), send(res, 200, {});
      if (c === "layout" && m === "PUT") return send(res, 200, store.setLayout(id, n, (await body(req)).layout));
      if (c === "plates" && m === "GET") {
        // Where each piece prints: the 3D view's Print plates.
        const f = store.versionFile(id, n, "mesh.json"), meta = store.versionData(id, n).meta;
        if (!f) return send(res, 404, { error: "no such version" });
        return send(res, 200, printLayout(JSON.parse(readFileSync(f, "utf8")), meta.layout === "plates", meta.printer));
      }
      if (c === "art" && m === "GET") {
        // A belt's art pictures, small, for the form's slots.
        const art = store.source(id, n)?.art || {};
        return send(res, 200, Object.fromEntries(Object.entries(art).map(([slot, im]) => [slot, thumbnail(im)])));
      }
      if (c === "recolor" && m === "PUT") { const b = await body(req); return send(res, 200, store.recolorVersion(id, n, b.from, b.to)); }
      if (c === "nozzle" && m === "PUT") return send(res, 200, store.setNozzle(id, n, String((await body(req)).nozzle)));
      if (c === "printer" && m === "PUT") return send(res, 200, store.setPrinter(id, n, String((await body(req)).printer)));
      if (c === "slice" && m === "POST") return send(res, 200, await sliceVersion(id, n));
      if (c === "slice" && m === "GET") return send(res, 200, sliceSummary(id, n) || {});
      if (c === "toolpaths" && m === "GET") return toolpaths(req, res, id, n, parts[5]);
      if (c === "send" && m === "POST") return await sendToBambuConnect(id, n), send(res, 200, {});
      if (c === "thumb.png" && m === "PUT") return store.saveThumb(id, n, Buffer.from(String((await body(req)).png || ""), "base64")), send(res, 200, {});
      // A belt as two print files, each with its own nozzle: the plates at 0.4 and the art at its art nozzle.
      if (["plates.3mf", "art.3mf"].includes(c) && m === "GET") {
        const v = store.versionData(id, n).meta, group = c.replace(".3mf", ""), all = JSON.parse(readFileSync(store.versionFile(id, n, "mesh.json"), "utf8"));
        const mine = all.filter((q) => q.printGroup === group);
        if (!mine.length) return send(res, 404, { error: "not found" });
        const nozzle = group === "art" ? v.params?.artNozzle || "0.4" : "0.4";
        const safe = store.getProject(id).name.replace(/[^\w -]+/g, "").trim() || "model";
        res.writeHead(200, { "Content-Type": "model/3mf", "Content-Disposition": `attachment; filename="${safe}-v${+n}-${group}-${nozzle}mm.3mf"` });
        return res.end(write3MF(mine, `${store.getProject(id).name} ${group}`, { platePerPiece: v.layout === "plates", nozzle, printer: v.printer }));
      }
      // The 3D view's model as binary (mesh.bin), or light enough for a list thumbnail (thumb.bin).
      if (["mesh.bin", "thumb.bin"].includes(c) && m === "GET") {
        const f = store.versionFile(id, n, "mesh.json");
        if (!f) return send(res, 404, { error: "not found" });
        const bin = meshBinCached(f, c === "thumb.bin");
        const zip = /\bgzip\b/.test(req.headers["accept-encoding"] || "");
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-cache", Vary: "Accept-Encoding", ...(zip && { "Content-Encoding": "gzip" }) });
        return res.end(zip ? (bin.gz ??= gzipSync(bin, { level: 1 })) : bin);
      }
      if (c === "shape.glb" && m === "GET") {
        const p = store.shapeGLB(id, n);
        if (!p) return send(res, 404, { error: "this model has no 3D shape file to export" });
        const safe = store.getProject(id).name.replace(/[^\w -]+/g, "").trim() || "model";
        return file(res, p, { "Content-Disposition": `attachment; filename="${safe}-v${+n}-shape.glb"` });
      }
      if (["mesh.json", "model.stl", "model.3mf", "preview.png", "thumb.png"].includes(c) && m === "GET") {
        const p = store.versionFile(id, n, c);
        if (!p) return send(res, 404, { error: "not found" });
        // Model data is large JSON (8 MB for a detailed figure); compressed it is a third of that over the phone link.
        if (c === "mesh.json" && /\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
          res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip", "Cache-Control": "no-cache", Vary: "Accept-Encoding" });
          return createReadStream(p).pipe(createGzip({ level: 4 })).pipe(res);
        }
        const safe = store.getProject(id).name.replace(/[^\w -]+/g, "").trim() || "model";
        return file(res, p, c.startsWith("model.") ? { "Content-Disposition": `attachment; filename="${safe}-v${+n}${extname(c)}"` } : {});
      }
    }
  }
  // How many generations are running: a restart waits until this is 0, or it would cut them off.
  if (a === "health" && m === "GET") return send(res, 200, { running: [...jobs.values()].filter((j) => !j.finished).length });
  if (a === "jobs") {
    if (!id && m === "POST") return send(res, 202, { id: startJob(await body(req)) });
    // Builds still running, so a page opened later (or reopened after the gallery) can pick them back up.
    if (!id && m === "GET") return send(res, 200, [...jobs.values()].filter((j) => !j.finished).map(({ id, label, mode, started }) => ({ id, label, mode, started })));
    const job = jobs.get(id);
    if (!job) return send(res, 404, { error: "no such job" });
    if (m === "DELETE") return job.abort.abort(), send(res, 200, {});
    if (b === "state") return send(res, 200, { finished: job.finished, events: job.events.length });
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    for (const e of job.events) res.write(`data: ${JSON.stringify(e)}\n\n`);
    if (job.finished) return res.end();
    job.listeners.add(res);
    // A comment line every 15 s keeps the stream open through proxies (tailscale serve) while Claude is thinking.
    const ping = setInterval(() => res.write(": ping\n\n"), 15000);
    return res.on("close", () => { clearInterval(ping); job.listeners.delete(res); });
  }
  return send(res, 404, { error: "not found" });
}

export function createApp() {
  return createServer(async (req, res) => {
    try {
      // Reject other hostnames (DNS rebinding) and cross-site writes.
      const host = (req.headers.host || "").replace(/:\d+$/, "");
      if (!knownHost(host.toLowerCase())) return send(res, 403, { error: "forbidden host" });
      const origin = req.headers.origin;
      if (req.method !== "GET" && origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: "forbidden origin" });
      if (["POST", "PUT"].includes(req.method) && !/^application\/json/.test(req.headers["content-type"] || ""))
        return send(res, 415, { error: "JSON only" });

      const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
      if (path.startsWith("/api/")) return await api(req, res, path);
      const [base, rel] = path.startsWith("/vendor/three/")
        ? [join(ROOT, "node_modules", "three"), path.slice("/vendor/three/".length)]
        : [join(ROOT, "web"), path === "/" ? "index.html" : path.slice(1)];
      const target = normalize(join(base, rel));
      if (!target.startsWith(base + sep) || !existsSync(target) || !extname(target)) return send(res, 404, { error: "not found" });
      return file(res, target);
    } catch (err) {
      if (!res.headersSent) send(res, 400, { error: err.message });
      else res.end();
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const port = +process.env.PORT || 3456;
  createApp().listen(port, "127.0.0.1", () => {
    console.log(`Print Studio: http://localhost:${port}`);
    for (const h of HOSTS) if (h.endsWith(".ts.net")) console.log(`On your tailnet: https://${h}:${port}  (works on phones too)`);
  });
}

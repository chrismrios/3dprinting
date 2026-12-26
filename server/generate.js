// The pipelines. emit() pushes progress to the browser.
//   design: Claude writes a Sculta script, builds it and reviews the render.
//   relief: a picture becomes raised or flat multi-color artwork (coins, magnets, badges).
//   sculpt: an image-to-3D service (or a file) makes the shape; we make it printable.
//   chat:   talk about a model; changes refine the current version in place.
import { PNG } from "pngjs";
import { readFileSync } from "node:fs";
import { askClaude } from "./llm.js";
import { runScript, languageSpec } from "./engine.js";
import { buildRelief, reliefParams, RELIEF_PARAMS } from "./relief.js";
import { buildSculpt, sculptParams, generateShape, readMesh, SCULPT_PARAMS, ENGINES, engineCost, viewSet, tripoViews, photoPaints } from "./sculpt.js";
import * as store from "./store.js";
import { BED } from "./mesh.js";
import { buildBelt, beltParams, BELT_PARAMS } from "./belt.js";
import { buildSculpted, estimateDepth, sculptedParams, SCULPTED_PARAMS } from "./sculpted.js";

const SYSTEM = readFileSync(new URL("../prompts/system.md", import.meta.url), "utf8");
const MAX_ATTEMPTS = 4;
/** Render reviews Claude does after building: the user picks 0–4 (older pages send selfCheck true/false). */
const reviewRounds = (job) => Math.max(0, Math.min(4, Number.isInteger(job.reviews) ? job.reviews : job.selfCheck === false ? 0 : 2));

export function extractScript(reply) {
  const blocks = [...reply.matchAll(/```(?:sculta)?[^\n]*\n([\s\S]*?)```/g)].filter((m) => !/^```json/.test(m[0]));
  return blocks.length ? blocks.at(-1)[1].trim() : null;
}
export function extractJson(reply) {
  const m = [...reply.matchAll(/```json\s*\n?([\s\S]*?)```/g)].at(-1);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}
const prose = (reply) => reply.split("```")[0].replace(/\*\*|__|^#+\s*/gm, "").trim().slice(0, 1500);
const png = (buf) => ({ mediaType: "image/png", data: buf.toString("base64") });
const checkList = (checks) => checks.map((c) => `${c.level}: ${c.text}`).join("\n");
const history = (id) => store.chat(id).slice(-12).map((m) => `${m.role === "user" ? "User" : "You"}: ${m.text}`).join("\n");

function lessonsText(projectId) {
  const lines = [];
  const { favourites, failures } = store.lessons(projectId);
  if (favourites.length)
    lines.push("Designs this user rated highly. Match their quality and style; do not copy them unless asked:\n"
      + favourites.map((v) => `- "${v.prompt}" (${v.rating}/5${v.notes ? `, notes: ${v.notes}` : ""}):\n\`\`\`sculta\n${v.script.slice(0, 3500)}\n\`\`\``).join("\n"));
  if (failures.length)
    lines.push("Lessons from this user's prints that failed or were rated low (avoid repeating them):\n"
      + failures.map((v) => `- "${v.prompt || v.feedback}": ${v.notes}`).join("\n"));
  return lines;
}

/**
 * Claude writes or changes a Sculta script, the engine builds it, and Claude reviews the render.
 * answerOk: a first reply without a script is an answer, not a mistake (chat).
 */
async function cadLoop({ base, images, model, reviews, answerOk, emit, signal }) {
  const system = `${SYSTEM.replace(/Bambu Lab P2S \(256 × 256 × 256 mm/, `Bambu Lab ${BED.name} (${BED.x} × ${BED.y} × ${BED.z} mm`)}\n${await languageSpec()}\nIgnore any mention of text3d above; use font_text.`;
  let prompt = base, shots = images, best = null, flawed = null, firstReply = null, reviewsLeft = reviews;

  const review = (intro) => {
    reviewsLeft--;
    shots = [...images, png(best.png), png(best.closeup)];
    prompt = `${base}\n\n${intro}\n\nCurrent script:\n\`\`\`sculta\n${best.script}\n\`\`\`\n`
      + `The last two attached images are its render: four views, then a large 3/4 view.\n`
      + `Engine report:\n${best.report}\nPrint checks:\n${checkList(best.checks)}\n\n`
      + "Review it as a demanding designer and as a printer: does it match the request (and the reference images, if any)? "
      + "Is it appealing, well proportioned and detailed enough? Any missing, buried, floating, mirrored or clipped features? "
      + "Will it print well: flat base, no steep unsupported overhangs, nothing thinner than 1.2 mm, few color-change layers? "
      + "If it is genuinely good and no check says fail, reply with the single word APPROVED. "
      + "Otherwise list the problems in one short paragraph and return the corrected full script.";
  };

  for (let turn = 1; turn <= MAX_ATTEMPTS + reviews; turn++) {
    emit({ type: "status", text: best ? `Claude is checking the 3D render and improving it (round ${reviews - reviewsLeft} of ${reviews})…` : turn === 1 ? "Claude is designing it…" : `Claude is fixing a problem in the design (try ${turn})…` });
    let reply;
    try {
      reply = await askClaude({ system, prompt, images: shots, model, signal, onText: (t) => emit({ type: "token", text: t }) });
    } catch (err) {
      if (best && !signal.aborted) break; // a failed review must not lose a good model
      throw err;
    }
    firstReply ??= reply;
    const script = extractScript(reply);
    if (!script && answerOk && turn === 1) return { answer: prose(reply) || reply.trim() };
    if (best && (!script || script === best.script)) break; // approved
    if (!script) {
      prompt = `${base}\n\nYour last reply had no \`\`\`sculta block. Reply with the script.`;
      continue;
    }
    emit({ type: "status", text: "Building the 3D model…" });
    let built;
    try {
      built = await runScript(script);
    } catch (err) {
      const error = err.message.slice(0, 1500);
      if (best) {
        emit({ type: "status", text: "That change did not build; Claude is repairing it…" });
        if (reviewsLeft <= 0) break;
        review(`Your revised script failed to build with: ${error}\nRepair that revision, or reply APPROVED to keep the current one.`);
        continue;
      }
      emit({ type: "status", text: "The design had an error; Claude is fixing it…", detail: error.slice(0, 200) });
      if (/invariant violation/.test(err.message)) flawed = { script, summary: prose(reply) };
      prompt = `${base}\n\nThis script failed:\n\`\`\`sculta\n${script}\n\`\`\`\nError: ${error}\nFix it and return the full script.`;
      if (turn >= MAX_ATTEMPTS) break;
      continue;
    }
    best = { ...built, script, summary: prose(firstReply) };
    emit({ type: "preview", parts: built.parts, checks: built.checks });
    const failing = built.checks.some((c) => c.level === "fail");
    if (reviewsLeft <= 0 && !failing) break;
    if (reviewsLeft <= 0) reviewsLeft = 1; // a failing check always earns one more look
    review(failing ? "This version fails a print check; fix it." : "Here is the version you just made.");
  }
  // A hairline gap in an otherwise finished model is worth keeping: slicers repair those.
  if (!best && flawed) {
    best = { ...(await runScript(flawed.script, { strict: false })), ...flawed };
    best.checks.push({ level: "warn", text: "The solid has a small flaw. Check the sliced preview, or ask Claude to fix it in the chat." });
  }
  if (!best) throw new Error(`no working model after ${MAX_ATTEMPTS} attempts. Try rephrasing, or pick the opus model.`);
  return best;
}

/** Claude turns words into setting changes. Returns { text, changes|null }. */
async function askSettings({ what, schema, current, request, images, model, chatLog, emit, signal }) {
  const system = `You help adjust a 3D print of ${what} for a Bambu Lab ${BED.name} (${BED.x} × ${BED.y} mm bed, 0.4 mm nozzle, up to 4 filament colors). `
    + "You cannot change the shape itself, only these settings:\n"
    + Object.entries(schema).map(([k, v]) => `- ${k}: ${v}`).join("\n")
    + "\n\nReply in one to three short sentences for the user. If settings should change, end with a ```json block holding only the settings to change. "
    + "If the user only asks a question, or wants something these settings cannot do, answer plainly (say what would be needed) and leave out the json block.";
  const prompt = `${chatLog ? `Conversation so far:\n${chatLog}\n\n` : ""}Current settings:\n\`\`\`json\n${JSON.stringify(current, null, 1)}\n\`\`\`\n\nUser: ${request}`;
  const reply = await askClaude({ system, prompt, images, model, signal, onText: (t) => emit({ type: "token", text: t }) });
  return { text: prose(reply) || "Done.", changes: extractJson(reply) };
}

function save(job, result, kind, extra = {}) {
  // Update: the form's changes replace the open version in place (Undo goes back), instead of making a new model.
  if (job.update && job.projectId && job.n) {
    const meta = store.replaceVersion(job.projectId, job.n, {
      mode: job.mode, prompt: job.prompt || "", model: job.model || null, summary: result.summary || "", checks: result.checks,
      engine: extra.engine || null, ...(extra.cost !== undefined && { cost: extra.cost }),
    }, { parts: result.parts, png: result.png, script: result.script, images: job.images?.length ? job.images : undefined, source: result.source, original: result.original, params: result.params });
    return { ...meta, projectId: job.projectId };
  }
  const projectId = job.projectId || store.createProject(job.name || job.prompt || "Untitled", kind).id;
  const v = store.addVersion(projectId, {
    mode: job.mode, parent: job.parent || null, prompt: job.prompt || "", model: job.model || null, ...(extra.nozzle && { nozzle: extra.nozzle }),
    summary: result.summary || "", checks: result.checks, engine: extra.engine || null, ...(extra.cost !== undefined && { cost: extra.cost }),
  }, { parts: result.parts, png: result.png, script: result.script, images: job.images, source: result.source, original: result.original, params: result.params });
  return { ...v, projectId };
}

/** Raised-art settings, with the user's own magnets as the magnet size. */
function artSchema() {
  const { dia, thick } = store.myMagnet();
  return { ...RELIEF_PARAMS, magnetDia: `magnet pocket diameter in mm, 0 = none; the user's magnets are ${dia} × ${thick} mm, so use ${dia}`, magnetDepth: `magnet pocket depth in mm (${thick + 0.2} for the user's magnets)` };
}

async function design(job, emit, signal) {
  if (!job.prompt?.trim() && !job.images?.length) throw new Error("describe the model or attach a picture");
  const base = [...lessonsText(job.projectId), `Design this: ${job.prompt || "the object in the attached pictures"}`, store.magnetNote(),
    job.glue && "Make it as glue-together pieces: each color its own piece, printed separately and glued after (see Glue-together pieces)."].filter(Boolean).join("\n\n");
  const result = await cadLoop({ base, images: job.images || [], model: job.model, reviews: reviewRounds(job), emit, signal });
  const v = save(job, result, "design");
  // Glued pieces print one plate per color; otherwise the user's default layout (Settings) applies to multi-piece designs.
  if (job.glue || (store.publicSettings().defaults.layout === "plates" && store.getProject(v.projectId).versions.at(-1)?.pieces > 1)) store.setLayout(v.projectId, v.n, "plates");
  emit({ type: "done", projectId: v.projectId, n: v.n });
}

async function relief(job, emit, signal) {
  // Updating without a new picture rebuilds from the picture the model already has.
  const sent = job.relief?.image?.png ? pngImage(job.relief.image.png) : job.relief?.image;
  const image = sent || (job.update && job.projectId ? store.source(job.projectId, job.n)?.image : null)
    || (job.from?.projectId ? store.source(job.from.projectId, job.from.n)?.image : null); // Save as new model, same picture
  if (!image) throw new Error("choose a picture first");
  if (job.relief?.type === "sculpted") return sculpted(job, image, emit, signal);
  // Detail follows the nozzle the model prints with: this version's, or for a new model the one on the printer.
  const nozzle = job.relief?.nozzle ?? (job.update && job.projectId ? store.versionData(job.projectId, job.n)?.meta?.nozzle : store.publicSettings().defaults.nozzle) ?? "0.4";
  let params = reliefParams({ ...job.relief, nozzle }), summary = "";
  if (job.prompt?.trim()) {
    emit({ type: "status", text: "Claude is choosing the settings…" });
    const r = await askSettings({ what: "a picture turned into raised or flat color artwork (coin, magnet, badge, keychain, sign)", schema: artSchema(), current: params, request: job.prompt, images: job.images || [], model: job.model, emit, signal });
    if (r.changes) params = reliefParams({ ...params, ...r.changes });
    summary = r.text;
  }
  emit({ type: "status", text: "Tracing the picture…" });
  const built = buildRelief(image, params);
  const v = save(job, { ...built, summary, source: { image } }, "art", { nozzle: params.nozzle });
  // The print project follows the nozzle the art was drawn for.
  if (v.nozzle !== params.nozzle) store.setNozzle(v.projectId, v.n, params.nozzle);
  emit({ type: "done", projectId: v.projectId, n: v.n });
}

/** Sculpted plaque: depth estimated on this PC (kept with the model, so setting changes rebuild in seconds). */
async function sculpted(job, image, emit, signal) {
  let params = sculptedParams(job.relief), summary = "";
  if (job.prompt?.trim()) {
    emit({ type: "status", text: "Claude is choosing the settings…" });
    const r = await askSettings({ what: "a one-color sculpted relief plaque carved from a picture", schema: SCULPTED_PARAMS, current: params, request: job.prompt, images: job.images || [], model: job.model, emit, signal });
    if (r.changes) params = sculptedParams({ ...params, ...r.changes });
    summary = r.text;
  }
  const old = job.update && job.projectId ? store.source(job.projectId, job.n) : null;
  const depth = old?.depth && old.image === image ? old.depth : await estimateDepth(image, (text) => emit({ type: "status", text }));
  emit({ type: "status", text: "Carving the plaque…" });
  const built = buildSculpted(image, depth, params);
  const v = save(job, { ...built, summary, source: { image, depth } }, "art");
  emit({ type: "done", projectId: v.projectId, n: v.n });
}

/** Belt maker: plates, hinges and art keys from its settings. Instant and free. */
/** A picture sent as PNG (base64) → the { width, height, rgba } the relief builder reads. */
function pngImage(b64) {
  const png = PNG.sync.read(Buffer.from(b64, "base64"));
  return { width: png.width, height: png.height, rgba: Buffer.from(png.data).toString("base64") };
}

async function belt(job, emit, signal) {
  // Magnets are the user's own (Settings), like every magnet pocket.
  let params = beltParams({ ...job.belt, magnet: store.myMagnet() }), summary = "";
  if (job.prompt?.trim()) {
    emit({ type: "status", text: "Claude is choosing the settings…" });
    const r = await askSettings({ what: BELT_WHAT, schema: BELT_PARAMS, current: params, request: job.prompt, images: job.images || [], model: job.model, emit, signal });
    if (r.changes) params = beltParams({ ...params, ...r.changes });
    summary = r.text;
  }
  // Each slot's picture: new ones from the form, the rest kept from the version being updated (or copied).
  const was = job.update && job.projectId ? store.source(job.projectId, job.n) : job.from?.projectId ? store.source(job.from.projectId, job.from.n) : null;
  const art = { ...(was?.art || {}) };
  for (const [slot, image] of Object.entries(job.beltArt || {})) if (image === null) delete art[slot]; else art[slot] = image?.png ? pngImage(image.png) : image;
  emit({ type: "status", text: Object.keys(art).length ? "Building the belt and its art…" : "Building the belt…" });
  const built = buildBelt(params, art);
  // Art only prints with the art nozzle, so its print project starts on it.
  const nozzle = { art: params.artNozzle, plates: "0.4" }[params.build];
  const v = save(job, { ...built, summary: summary || built.summary, source: { art } }, "belt", { nozzle });
  if (nozzle && v.nozzle !== nozzle) store.setNozzle(v.projectId, v.n, nozzle);
  emit({ type: "done", projectId: v.projectId, n: v.n });
}
const BELT_WHAT = "a championship belt of flat plates joined by filament-pin hinges, with keys for glued-on art pieces";

/** List-price estimate of a past run from what its version recorded. */
export function spendEstimate(engine, photos, color) {
  const views = ENGINES[engine]?.multi === "views" ? Math.min(3, Math.max(0, photos - 1)) : 0;
  return engineCost(engine, Math.max(1, photos), false, color, views);
}

async function sculpt(job, emit, signal) {
  const s = job.sculpt || {}, images = (job.images || []).filter((i) => i.view !== "skip");
  const params = sculptParams(s.params);
  const candidates = [], spends = [];
  if (s.engine === "import") {
    if (!s.file?.data) throw new Error("choose a model file (GLB, OBJ or STL)");
    const data = Buffer.from(s.file.data, "base64"), mesh = readMesh(data, s.file.name);
    mesh.original = { data, name: s.file.name, info: { service: "upload", at: new Date().toISOString() } };
    candidates.push({ mesh, label: s.file.name });
  } else {
    if (!ENGINES[s.engine]) throw new Error("pick a 3D engine");
    const e = ENGINES[s.engine];
    const sets = s.perPhoto && e.multi !== "views" && images.length > 1 ? images.map((i) => [i]) : [images];
    for (const [k, set] of sets.entries()) {
      const tag = sets.length > 1 ? ` (photo ${k + 1} of ${sets.length})` : "";
      emit({ type: "status", text: `Sending to fal.ai: ${e.label}${s.color ? " with color" : ""}, about $${engineCost(s.engine, set.length, false, s.color, e.multi === "views" ? viewSet(set).views.length : 0).toFixed(2)}${tag}…` });
      const mesh = await generateShape(s.engine, set, { signal, color: !!s.color, onStatus: (t) => emit({ type: "status", text: t + tag }) });
      const notes = [];
      if (e.multi === "tripo") {
        const { list, unused } = tripoViews(set);
        if (list.length > 1) notes.push({ level: "ok", text: `Tripo used ${list.length} photos: ${["front", "left side", "back", "right side"].slice(0, list.length).join(", ")}` });
        if (unused.length) notes.push({ level: "warn", text: `Tripo takes photos in the order front, left side, back, right side with none missing, so it did not use your ${unused.join(" and ")} photo. Add a Left side photo, or use Blend or Best, which take any sides` });
      }
      const cost = engineCost(s.engine, set.length, false, s.color, e.multi === "views" ? viewSet(set).views.length : 0);
      const spendId = store.addSpend({ engine: s.engine, color: !!s.color, cost, name: job.name || "Figure" }, spendEstimate);
      spends.push(spendId);
      emit({ type: "spend", id: spendId, cost, engine: s.engine }); // for the activity log
      candidates.push({ mesh, notes, cost, label: `${e.label}${s.color ? " with color" : ""}${tag}` });
    }
  }
  // The photos' own colors, kept with the model so painting (now or after a chat change) matches them.
  const paints = images.length ? photoPaints(images) : [];
  let projectId = job.projectId, last;
  for (const c of candidates) {
    const original = c.mesh.original; // saved as its own file, not inside the source
    delete c.mesh.original;
    if (paints.length) c.mesh.photoPaints = paints;
    emit({ type: "status", text: params.colors > 1 ? "Making it printable and painting its colors…" : "Making it printable…" });
    const built = buildSculpt(c.mesh, params);
    if (c.notes?.length) built.checks.push(...c.notes);
    emit({ type: "preview", parts: built.parts, checks: built.checks });
    last = save({ ...job, projectId, update: job.update && c === candidates[0] }, { ...built, summary: `Shape from ${c.label}.`, source: c.mesh, original }, "sculpt", { engine: s.engine, cost: c.cost });
    projectId = last.projectId;
  }
  store.tagSpend(spends, projectId);
  emit({ type: "done", projectId, n: last.n });
}

/**
 * Quick adjust: new settings for raised art or a figure, rebuilt from the kept source at once. No Claude, no fal.ai.
 */
async function tune(job, emit) {
  const { projectId, n } = job;
  const { meta, images } = store.versionData(projectId, n);
  if (meta.mode === "belt") {
    const changes = Object.fromEntries(Object.entries(job.changes || {}).filter(([k]) => k in BELT_PARAMS));
    if (!Object.keys(changes).length) throw new Error("nothing to change");
    emit({ type: "status", text: "Rebuilding…" });
    const built = buildBelt({ ...meta.params, ...changes }, store.source(projectId, n)?.art);
    store.replaceVersion(projectId, n, { summary: built.summary, checks: built.checks }, { parts: built.parts, params: built.params });
    return emit({ type: "done", projectId, n: +n, changed: true });
  }
  const art = meta.mode === "relief";
  if (!art && meta.mode !== "sculpt") throw new Error("only raised art, figures and belts have quick settings");
  const src = store.source(projectId, n);
  if (!src) throw new Error("this version was made before sources were kept; make it again to adjust it");
  const carved = art && meta.params?.type === "sculpted";
  const allowed = Object.keys(carved ? SCULPTED_PARAMS : art ? RELIEF_PARAMS : SCULPT_PARAMS);
  const changes = Object.fromEntries(Object.entries(job.changes || {}).filter(([k]) => allowed.includes(k)));
  if (!Object.keys(changes).length) throw new Error("nothing to change");
  // The photos' colors are picked again each rebuild (it takes a moment), so improvements to the picking reach old models.
  if (!art && src.colors) { const own = images.filter((i) => i.view !== "skip"); if (own.length) src.photoPaints = photoPaints(own); }
  emit({ type: "status", text: "Rebuilding…" });
  const built = await (carved ? buildSculpted(src.image, src.depth || await estimateDepth(src.image), { ...meta.params, ...changes }) : art ? buildRelief(src.image, { ...meta.params, nozzle: meta.nozzle || meta.params?.nozzle, ...changes }) : buildSculpt(src, { ...meta.params, ...changes }));
  if (job.asNew) {
    // A new version beside the one it came from (Add joints): the original stays as it was.
    const v = store.addVersion(projectId, {
      mode: meta.mode, parent: +n, prompt: meta.prompt || "", model: meta.model || null, summary: meta.summary || "", checks: built.checks,
      engine: meta.engine || null, ...(meta.nozzle && { nozzle: meta.nozzle }), ...(meta.recolor && { recolor: meta.recolor }),
    }, { parts: store.recolorParts(built.parts, meta.recolor), png: built.png, params: built.params, images, source: src });
    return emit({ type: "done", projectId, n: v.n, changed: true });
  }
  store.replaceVersion(projectId, n, { summary: meta.summary, checks: built.checks }, { parts: built.parts, png: built.png, params: built.params });
  emit({ type: "done", projectId, n: +n, changed: true });
}

async function chat(job, emit, signal) {
  const { projectId, n } = job;
  const message = String(job.message || "").trim();
  if (!projectId || !n || !message) throw new Error("write a message");
  const { meta, script, images, png: preview } = store.versionData(projectId, n);
  const attached = job.images || [];
  const chatLog = history(projectId);
  store.addChat(projectId, { role: "user", text: message, n: +n, pictures: attached.length });
  let reply, result = null;

  if (meta.mode === "belt") {
    const r = await askSettings({ what: BELT_WHAT, schema: BELT_PARAMS, current: meta.params || {}, request: message, chatLog, images: [...images, ...attached], model: job.model, emit, signal });
    reply = r.text;
    if (r.changes && Object.keys(r.changes).length) {
      emit({ type: "status", text: "Rebuilding…" });
      const built = buildBelt({ ...meta.params, ...r.changes }, store.source(projectId, n)?.art);
      result = { ...built };
    }
  } else if (meta.mode === "relief" || meta.mode === "sculpt") {
    const art = meta.mode === "relief", carved = art && meta.params?.type === "sculpted";
    const r = await askSettings({
      what: carved ? "a one-color sculpted relief plaque carved from a picture" : art ? "a picture turned into raised or flat color artwork" : "a sculpted figure made by an image-to-3D AI",
      schema: carved ? SCULPTED_PARAMS : art ? artSchema() : SCULPT_PARAMS, current: { ...meta.params, flexiLayout: undefined }, request: message, chatLog,
      images: [...images, ...attached], model: job.model, emit, signal,
    });
    reply = r.text;
    if (r.changes && Object.keys(r.changes).length) {
      const src = store.source(projectId, n);
      if (!src) throw new Error("this version was made before sources were kept; make it again to adjust it");
      // Figures made before photo color matching: match them to their photos now.
      // The photos' colors are picked again each rebuild (it takes a moment), so improvements to the picking reach old models.
  if (!art && src.colors) { const own = images.filter((i) => i.view !== "skip"); if (own.length) src.photoPaints = photoPaints(own); }
      emit({ type: "status", text: "Rebuilding…" });
      const built = carved ? buildSculpted(src.image, src.depth || await estimateDepth(src.image), { ...meta.params, ...r.changes }) : art ? buildRelief(src.image, { ...meta.params, ...r.changes }) : buildSculpt(src, { ...meta.params, ...r.changes });
      result = { ...built, summary: meta.summary };
    }
  } else {
    if (!script) throw new Error("this version has no script to change");
    const parts = meta.parts.map((p) => `${p.name} (${p.color})`).join(", ");
    const base = [
      ...lessonsText(projectId),
      `You are refining a model together with the user, in a chat. The original request was: ${meta.prompt || "(from the reference pictures)"}`,
      chatLog && `Conversation so far:\n${chatLog}`,
      `Current script:\n\`\`\`sculta\n${script}\n\`\`\`\nParts: ${parts}\nPrint checks:\n${checkList(meta.checks)}`,
      `Attached: ${images.length ? `${images.length} original reference picture(s), ` : ""}${preview ? "the current render (four views), " : ""}${attached.length ? `${attached.length} new picture(s) from the user` : ""}.`,
      `User rating: ${meta.rating ? `${meta.rating}/5` : "none"}. Print test: ${meta.printResult}.${meta.notes ? ` Print notes: ${meta.notes}` : ""}`,
      store.magnetNote(),
      `User: ${message}`,
      "If this is a question or needs no change, answer briefly in plain text without a script. "
      + "If it asks for a change, say what you changed in one to three sentences, then return the full updated script in one ```sculta block. "
      + "Keep everything the user did not ask to change.",
    ].filter(Boolean).join("\n\n");
    const out = await cadLoop({
      base, images: [...images, ...(preview ? [png(preview)] : []), ...attached], model: job.model,
      reviews: Math.min(reviewRounds(job), 2), answerOk: true, emit, signal,
    });
    if (out.answer) reply = out.answer;
    else { reply = out.summary || "Updated."; result = { ...out, summary: out.summary }; }
  }

  signal.throwIfAborted();
  if (result) {
    store.replaceVersion(projectId, n, { summary: result.summary || meta.summary, checks: result.checks }, {
      parts: result.parts, png: result.png, script: result.script, params: result.params,
    });
  }
  store.addChat(projectId, { role: "claude", text: reply, n: +n, changed: !!result });
  emit({ type: "done", projectId, n: +n, changed: !!result });
}

/** job.mode: "cad" (design) | "relief" | "sculpt" | "script" | "chat" */
export async function generate(job, emit, signal) {
  if (job.image && !job.images) job.images = [job.image]; // older clients
  if (job.mode === "chat") return chat(job, emit, signal);
  if (job.mode === "tune") return tune(job, emit);
  if (job.mode === "relief") return relief(job, emit, signal);
  if (job.mode === "belt") return belt(job, emit, signal);
  if (job.mode === "sculpt") return sculpt(job, emit, signal);
  if (job.mode === "script") {
    if (!job.script?.trim()) throw new Error("the script is empty");
    const built = await runScript(job.script);
    const result = { ...built, script: job.script, summary: "Edited by hand." };
    if (job.projectId && job.n) {
      // Quick adjust changes a few measurements: Claude's description of the model still holds.
      if (job.adjusted) result.summary = store.versionData(job.projectId, job.n).meta.summary || result.summary;
      // Edited script for an existing version: refine it in place.
      store.replaceVersion(job.projectId, job.n, { summary: result.summary, checks: result.checks }, { parts: result.parts, png: result.png, script: result.script });
      return emit({ type: "done", projectId: job.projectId, n: +job.n, changed: true });
    }
    const v = save(job, result, "design");
    return emit({ type: "done", projectId: v.projectId, n: v.n });
  }
  return design(job, emit, signal);
}

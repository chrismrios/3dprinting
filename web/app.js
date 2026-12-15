import { createViewer } from "./viewer.js";
import { thumbImage } from "./thumbs.js";
import { arrange, bindControls } from "./gallery.js";

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const viewer = createViewer($("#viewer"));
const state = { kind: "design", settings: null, project: null, version: null, job: null, pics: [], picsByKind: {}, chatPics: [] };
const KIND_ICON = { design: "🔧", art: "🪙", sculpt: "🐕" };
const CHAT_HINT = {
  design: "Make the lip 2 mm taller and add a 6 mm notch for the cable… or ask a question",
  art: "Make it a 50 mm round keychain with a 4 mm hole… or ask a question",
  sculpt: "Make it 60 mm tall and cut a flatter base… or ask a question",
};

async function api(path, method = "GET", body) {
  const res = await fetch("/api/" + path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
let toastTimer;
function toast(text) {
  $("#toast").textContent = text;
  $("#toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("#toast").hidden = true), 6000);
}
const guard = (fn) => async (...args) => { try { await fn(...args); } catch (e) { toast(e.message); } };

// ---------- pictures ----------
function fileToCanvas(file, maxSide) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, maxSide / Math.max(img.width, img.height));
      const canvas = el("canvas", { width: Math.max(2, Math.round(img.width * k)), height: Math.max(2, Math.round(img.height * k)) });
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(img.src);
      resolve(canvas);
    };
    img.onerror = () => reject(new Error(`Could not read ${file.name}`));
    img.src = URL.createObjectURL(file);
  });
}
const base64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const asImage = async (file, maxSide = 1400) => ({ mediaType: "image/png", data: (await fileToCanvas(file, maxSide)).toDataURL("image/png").split(",")[1] });

async function addPics(list, files, max, box) {
  let skipped = 0;
  for (const f of files) if (list.length < max) list.push({ file: f, thumb: (await fileToCanvas(f, 160)).toDataURL() }); else skipped++;
  if (skipped) toast(`Up to ${max} picture${max > 1 ? "s" : ""}`);
  showPics(list, box);
}
function showPics(list, box) {
  box.replaceChildren(...list.map((p, i) => el("span", { className: "pic" }, el("img", { src: p.thumb, alt: "" }),
    el("button", { type: "button", textContent: "×", title: "Remove", onclick: () => { list.splice(i, 1); showPics(list, box); } }))));
  if (box.id === "picList") updateEngine();
}
const MAX_PICS = { design: 4, art: 1, sculpt: 4 };

// ---------- kinds ----------
// One box per type; each type keeps its own text. ✨ improves a design prompt in place, or writes Gemini
// picture prompts for raised art and figures from the same words.
const BOX = {
  design: { hint: "A stand for my Switch controller, or a box with a lid for SD cards. Rough is fine: ✨ fills in the details.", ai: "Improve prompt" },
  art: { hint: "What the picture shows and what it's for, e.g. our book club logo as a fridge magnet", ai: "Picture prompt for Gemini" },
  sculpt: { hint: "e.g. a cartoon corgi sitting, orange and white", ai: "Picture prompts for Gemini" },
};
const boxText = {};
let undoText = null;
function setBuilder(kind, from) {
  if (from) boxText[from] = $("#prompt").value;
  $("#prompt").value = boxText[kind] || "";
  $("#prompt").placeholder = BOX[kind].hint;
  $("#bGoText").textContent = BOX[kind].ai;
  $("#bOut").replaceChildren();
  $("#bUndo").hidden = true; undoText = null;
}
function copyBlock(title, text) {
  const pre = el("textarea", { className: "bText", readOnly: true, rows: 5, value: text });
  return el("div", { className: "bBlock" }, el("div", { className: "row" }, el("b", { textContent: title, style: "flex:1" }),
    el("button", { type: "button", textContent: "Copy", onclick: guard(async () => { pre.select(); await navigator.clipboard.writeText(text).catch(() => document.execCommand("copy")); toast("Copied: paste it into Gemini"); }) })), pre);
}
/** Size and colors for the builder: the design's own Auto boxes, or the art/figure settings already on the form. */
function builderSize(kind) {
  if (kind === "design") return { sizeMm: +$("#bSize").value || 0, colors: +$("#bColors").value || 0 };
  if (kind === "art") return { sizeMm: +$("#widthMm").value || 0, colors: +$("#colors").value || 0 };
  return { sizeMm: +$("#heightMm").value || 0, colors: $("#color").checked ? +$("#figColors").value || 0 : 1 };
}
$("#name").oninput = () => delete $("#name").dataset.auto; // typed by the user: keep it
$("#bGo").onclick = guard(async () => {
  const kind = state.kind, btn = $("#bGo"), idea = $("#prompt").value.trim();
  if (!idea) throw new Error(kind === "design" ? "Type a few words about what you want first" : "Say what the picture should show first");
  btn.disabled = true; $("#bGoText").textContent = "Working…";
  try {
    const r = await api("assist", "POST", { kind, idea, ...builderSize(kind) });
    const out = [];
    // Fill the name unless the user typed their own; a name ✨ suggested earlier gets replaced.
    if (r.name && (!$("#name").value || $("#name").dataset.auto)) { $("#name").value = r.name; $("#name").dataset.auto = "1"; }
    if (kind === "design") {
      undoText = $("#prompt").value;
      $("#prompt").value = r.prompt || undoText;
      $("#bUndo").hidden = false;
      if (r.questions?.length) out.push(el("p", { className: "muted", textContent: "Worth checking: " + r.questions.join(" · ") }));
    } else if (kind === "art") {
      out.push(copyBlock("Prompt for Gemini", r.prompt || ""));
      out.push(el("p", { className: "muted", textContent: "Make the picture in Gemini, save it, then add it under Picture below." }));
    } else {
      for (const [k, label] of [["front", "Front view"], ["side", "Left side view"], ["back", "Back view"]]) if (r.prompts?.[k]) out.push(copyBlock(`Gemini · ${label}`, r.prompts[k]));
      out.push(el("p", { className: "muted", textContent: "Make all three in the same Gemini chat so the character stays the same, add them under Photos, and mark them Front, Left side and Back." }));
    }
    const st = r.settings || {};
    if (kind !== "design" && Object.keys(st).length) out.push(el("button", { type: "button", className: "wide", textContent: "Apply suggested settings", onclick: () => applySuggested(kind, st) }));
    if (r.tips?.length) out.push(el("ul", { className: "muted" }, ...r.tips.map((t) => el("li", { textContent: t }))));
    $("#bOut").replaceChildren(...out);
    if (kind === "design") toast("Prompt improved: edit it if you like, then Generate");
  } finally {
    btn.disabled = false; $("#bGoText").textContent = BOX[kind].ai;
  }
});
$("#bUndo").onclick = () => { if (undoText !== null) $("#prompt").value = undoText; undoText = null; $("#bUndo").hidden = true; $("#bOut").replaceChildren(); };
function applySuggested(kind, s) {
  // A select only takes a value it offers; anything else would blank it.
  const set = (id, v) => { const e = $(id); if (v === undefined || v === null || !e) return; if (e.tagName === "SELECT" && ![...e.options].some((o) => o.value === String(v))) return; e.value = v; };
  if (kind === "art") { set("#widthMm", s.widthMm); set("#backing", s.backing); set("#style", s.style); set("#colors", s.colors); if (s.magnetDia !== undefined) setMagnet(+s.magnetDia); set("#holeDia", s.holeDia); widthHint(); }
  if (kind === "sculpt") {
    if (s.engine && state.settings?.engines?.[s.engine]) set("#engine", s.engine);
    if (s.color !== undefined) $("#color").checked = !!s.color;
    set("#figColors", s.figColors); set("#heightMm", s.heightMm);
    updateEngine();
  }
  toast("Settings applied");
}

function setKind(kind) {
  // Each type keeps its own pictures: a badge picture must not ride along to Claude or fal.ai.
  state.picsByKind[state.kind] = state.pics;
  state.pics = state.picsByKind[kind] ||= [];
  const from = state.kind;
  state.kind = kind;
  setBuilder(kind, from !== kind && from);
  for (const b of $("#kinds").children) b.classList.toggle("on", b.dataset.kind === kind);
  for (const e of document.querySelectorAll("[data-for]")) e.hidden = !e.dataset.for.split(" ").includes(kind);
  state.pics.splice(MAX_PICS[kind]);
  showPics(state.pics, $("#picList"));
  $("#pics").multiple = MAX_PICS[kind] > 1;
  updateEngine();
}
function updateEngine() {
  const engine = $("#engine").value, tier = state.settings?.engines?.[engine];
  const connected = !tier || state.settings?.fal, photos = state.pics.filter((p) => p.view !== "skip").length;
  $("#engineNote").textContent = tier ? tier.note : "Free. Use a GLB, OBJ or STL you already have; the photos are kept as reference for Claude.";
  $("#connectBox").hidden = connected;
  $("#importBox").hidden = engine !== "import";
  $("#perPhotoBox").hidden = !tier || tier.multi === "views" || !connected;
  $("#colorBox").hidden = !tier || !connected;
  $("#figColorsBox").hidden = !$("#color").checked;
  // Every photo of a figure says which side it shows; each tier uses them its own way (see its note).
  const tagging = state.kind === "sculpt" && !!tier;
  if (tagging) state.pics.forEach((p, i) => (p.view ||= i === 0 ? "front" : i === 1 ? "back" : "skip"));
  if (tagging && tier.multi === "tripo" && state.pics.length) {
    // Same rule as tripoViews in server/sculpt.js: front, then left, back, right with none missing.
    const has = (v) => state.pics.some((p) => p.view === v), used = ["front"];
    for (const v of ["left", "back", "right"]) { if (!has(v)) break; used.push(v); }
    const unused = ["back", "left", "right"].filter((v) => has(v) && !used.includes(v));
    const names = { front: "Front", left: "Left side", back: "Back", right: "Right side" };
    $("#engineNote").textContent += ` Will use: ${used.map((v) => names[v]).join(", ")}.` +
      (unused.length ? ` Not your ${unused.map((v) => names[v]).join(" or ")} photo: add a Left side photo, or pick Blend or Best.` : "");
  }
  const color = !!tier && $("#color").checked;
  if (tier) {
    const extra = cost(tier, photos, false, true) - cost(tier, photos, false, false);
    $("#colorCost").textContent = extra > 0.001 ? `(+$${extra.toFixed(2)})` : "(no extra cost)";
  }
  const sculpt = state.kind === "sculpt";
  $("#createBtn").hidden = sculpt && !connected;
  $("#createBtn").textContent = sculpt && tier ? `Generate · about $${cost(tier, photos, $("#perPhoto").checked, color).toFixed(2)}` : "Generate";
  [...$("#picList").children].forEach((span, i) => {
    span.querySelector("select")?.remove();
    if (!tagging) return;
    const pic = state.pics[i];
    const pick = el("select", { title: "Which side of the object this photo shows", onchange: () => { pic.view = pick.value; updateEngine(); } },
      ...VIEW_CHOICES.map(([v, label]) => el("option", { value: v, textContent: label })));
    pick.value = pic.view;
    span.append(pick);
  });
}
const VIEW_CHOICES = [["front", "Front"], ["back", "Back"], ["left", "Left side"], ["right", "Right side"], ["skip", "Skip"]];
/** Photos Best sends as extra views (not the front one, not skipped). */
const extraViews = () => state.pics.filter((p) => ["back", "left", "right"].includes(p.view)).length;
/** Same rule as engineCost in server/sculpt.js. */
function cost(tier, photos, perPhoto, color) {
  const runs = perPhoto && tier.multi !== "views" && photos > 1 ? photos : 1;
  const views = tier.multi === "views" && extraViews() > 0 ? (color ? tier.colorExtraViews : tier.extraViews) : 0;
  return runs * ((color ? tier.colorPrice : tier.price) + views);
}

/** fal balance (fal's own figure) and what the app has spent (fal's list prices for each run it made). */
async function loadSpending() {
  let s;
  try { s = await api("spending"); } catch { return; }
  const money = (n) => "$" + n.toFixed(2);
  const parts = [];
  if (s.balance !== null) parts.push(`fal balance ${money(s.balance)}`);
  if (s.runs) parts.push(`spent here ${money(s.total)} on ${s.runs} model${s.runs === 1 ? "" : "s"} (list prices)`);
  $("#spendLine").textContent = parts.join(" · ");
  $("#spendLine").hidden = !parts.length;
  $("#spendBox").hidden = !s.runs && s.balance === null;
  $("#spendBox").replaceChildren(
    el("p", { textContent: `${parts.join(" · ")}. The balance is what fal reports; the spending adds up fal's list price for each model generated here, so it can differ slightly from fal's bill.` }),
    el("ul", {}, ...s.recent.map((e) => el("li", { textContent: `${new Date(e.at).toLocaleDateString()} · ${e.name || e.engine} · ${state.settings?.engines?.[e.engine]?.label || e.engine}${e.color ? " with color" : ""} · ${money(e.cost)}` }))));
}

/** The magnet menu fills the pocket size: none, the user's own magnets (from Settings), or a size typed in. */
const mine = () => state.settings?.magnet || { dia: 6, thick: 2 };
function showMagnetChoice() {
  const m = mine(), choice = $("#magnetChoice").value;
  $("#magnetChoice").options[1].textContent = `My magnets (${m.dia} × ${m.thick} mm)`;
  $("#magnetCustom").hidden = choice !== "other";
  if (choice === "none") $("#magnetDia").value = 0;
  if (choice === "mine") { $("#magnetDia").value = m.dia; $("#magnetDepth").value = +(m.thick + 0.2).toFixed(1); }
}
function setMagnet(dia, depth) {
  const m = mine();
  $("#magnetChoice").value = !dia ? "none" : dia === m.dia && (depth === undefined || Math.abs(depth - (m.thick + 0.2)) < 0.01) ? "mine" : "other";
  if (dia) { $("#magnetDia").value = dia; if (depth !== undefined) $("#magnetDepth").value = depth; }
  showMagnetChoice();
}
$("#magnetChoice").onchange = showMagnetChoice;
async function loadSettings() {
  state.settings = await api("settings");
  showMagnetChoice();
  const s = state.settings, keep = $("#engine").value || "draft";
  $("#engine").replaceChildren(
    ...Object.entries(s.engines).map(([v, t]) => el("option", { value: v,
      textContent: `${t.label} — $${t.price.toFixed(2)}${t.extraViews ? ` ($${(t.price + t.extraViews).toFixed(2)} with extra views)` : ""}${s.fal ? "" : " · not connected"}` })),
    el("option", { value: "import", textContent: "Use a model file I already have — free" }));
  $("#engine").value = keep in s.engines || keep === "import" ? keep : "draft";
  updateEngine();
}
$("#connectBtn").onclick = guard(async () => {
  const key = $("#connectKey").value.trim();
  if (!key) throw new Error("Paste your fal.ai key");
  await api("settings", "PUT", { falKey: key });
  $("#connectKey").value = "";
  await loadSettings();
  toast("fal.ai connected");
});
$("#connectKey").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); $("#connectBtn").click(); } };

// ---------- library: search, filter, sort, select several ----------
const lib = { all: [], picked: new Set(), selecting: false };
const libView = bindControls({ search: $("#libSearch"), kind: $("#libKind"), sort: $("#libSort") }, () => drawLibrary(), "library");
async function loadLibrary() {
  lib.all = await api("projects");
  drawLibrary();
}
function drawLibrary() {
  const view = libView(), shown = arrange(lib.all, view), archivedView = view.kind === "archived";
  const live = lib.all.filter((p) => !p.archived).length, archived = lib.all.length - live;
  $("#libTotal").textContent = `${live}${archived ? ` · ${archived} archived` : ""}`;
  $("#libArchive").textContent = archivedView ? "Restore" : "Archive";
  $("#libEmpty").hidden = shown.length > 0;
  $("#libEmpty").textContent = archivedView ? "Nothing archived. Archive models you want to keep but not see." : lib.all.length ? "No models match." : "No models yet.";
  $("#library").replaceChildren(...shown.map((p) => el("li", {
    className: [p.id === state.project?.id && !lib.selecting ? "on" : "", lib.picked.has(p.id) ? "picked" : ""].join(" "),
    onclick: guard(() => (lib.selecting ? togglePick(p.id) : openProject(p.id))),
  },
  ...(lib.selecting ? [el("input", { type: "checkbox", checked: lib.picked.has(p.id), tabIndex: -1, className: "pick" })] : []),
  p.latest ? thumbImage(p, "libthumb", 40) : el("span", { className: "icon", textContent: KIND_ICON[p.kind] || "🔧" }),
  el("div", { className: "grow" }, el("div", { textContent: p.name }), el("div", { className: "muted", textContent: `${p.versions} version${p.versions === 1 ? "" : "s"}${p.rating ? " · " + "★".repeat(p.rating) : ""}${p.cost ? ` · $${p.cost.toFixed(2)}` : ""}` })),
  ...(lib.selecting ? [] : [el("button", { className: "del", title: "Delete", textContent: "×", onclick: guard(async (e) => { e.stopPropagation(); await deleteProject(p); }) })]))));
  const n = lib.picked.size;
  $("#libCount").textContent = n ? `${n} selected` : "Tap models to select";
  $("#libArchive").disabled = $("#libDelete").disabled = !n;
}
function togglePick(id) { lib.picked.has(id) ? lib.picked.delete(id) : lib.picked.add(id); drawLibrary(); }
function setSelecting(on) {
  lib.selecting = on; lib.picked.clear();
  $("#libActions").hidden = !on;
  $("#libSelect").textContent = on ? "Done" : "Select";
  drawLibrary();
}
$("#libSelect").onclick = () => setSelecting(!lib.selecting);
$("#libAll").onclick = () => { const shown = arrange(lib.all, libView()); const all = shown.every((p) => lib.picked.has(p.id)); for (const p of shown) all ? lib.picked.delete(p.id) : lib.picked.add(p.id); drawLibrary(); };
async function bulk(action) {
  const ids = [...lib.picked], n = ids.length;
  if (action === "delete" && !confirm(`Delete ${n} model${n > 1 ? "s" : ""} and all their versions? This can't be undone. Archive keeps them instead.`)) return;
  await api("projects/bulk", "POST", { ids, action });
  if (action !== "restore" && ids.includes(state.project?.id)) { state.project = null; await showVersion(null); }
  toast(`${action === "delete" ? "Deleted" : action === "archive" ? "Archived" : "Restored"} ${n} model${n > 1 ? "s" : ""}${action === "archive" ? ". Find them under Archived" : ""}`);
  setSelecting(false);
  await loadLibrary();
}
$("#libArchive").onclick = guard(() => bulk(libView().kind === "archived" ? "restore" : "archive"));
$("#libDelete").onclick = guard(() => bulk("delete"));
async function deleteProject(p) {
  if (!confirm(`Delete "${p.name}" and all its versions?`)) return;
  await api(`projects/${p.id}`, "DELETE");
  if (state.project?.id === p.id) { state.project = null; await showVersion(null); }
  await loadLibrary();
}

// ---------- project ----------
async function openProject(id, n) {
  state.project = await api(`projects/${id}`);
  const v = state.project.versions.find((x) => x.n === n) || state.project.versions.at(-1);
  await showVersion(v);
  await loadLibrary();
  if (phone()) scrollTo({ top: 0, behavior: "smooth" });
}
const url = (file) => `/api/projects/${state.project.id}/v/${state.version.n}/${file}?t=${encodeURIComponent(state.version.updated || state.version.created)}`;
const showChecks = (checks) => $("#checks").replaceChildren(...checks.map((c) => el("li", { className: c.level, textContent: c.text })));

async function showVersion(v) {
  state.version = v;
  document.body.classList.toggle("viewing", !!v); // phone: the create form folds away while a model is open
  $("#right").hidden = !v;
  $("#empty").hidden = !!v;
  history.replaceState(null, "", v ? `#${state.project.id}` : location.pathname);
  if (!v) { $("#dims").hidden = true; return viewer.show([]); }
  const kind = state.project.kind;
  showPrint(null);
  // Bambu's numbers come by themselves: a model not sliced yet is sliced once, in the background.
  api(`projects/${state.project.id}/v/${v.n}/slice`).then((s) => { if (state.version !== v) return; if (s?.seconds) showPrint(s); else if (state.settings?.bambuPath) slice(v, true); }).catch(() => {});
  $("#title").textContent = `${KIND_ICON[kind] || ""} ${state.project.name}`;
  $("#versions").replaceChildren(...state.project.versions.map((x) => el("button", {
    textContent: `v${x.n}${x.rating ? " ★" + x.rating : ""}${x.printResult === "good" ? " ✓" : x.printResult === "failed" ? " ✗" : ""}`,
    title: x.summary || x.prompt, className: x.n === v.n ? "on" : "", onclick: guard(() => showVersion(x)),
  })));
  $("#undoBtn").disabled = !v.undo;
  $("#summary").textContent = v.summary || v.prompt || "";
  // The color-change guess assumes one plate; with one plate per color Bambu's own numbers below say it.
  showChecks(v.layout === "plates" ? v.checks.filter((c) => !/color changes/.test(c.text)) : v.checks);
  // One dot per filament color, with the parts that use it.
  const byColor = new Map();
  for (const p of v.parts) byColor.set(p.color.toLowerCase(), [...(byColor.get(p.color.toLowerCase()) || []), p.name]);
  $("#legend").replaceChildren(...[...byColor].map(([c, names]) => el("span", {}, el("span", { className: "dot", style: `background:${c}` }), ` ${names.join(", ")}`)));
  $("#dl3mf").href = url("model.3mf");
  $("#dlStl").href = url("model.stl");
  $("#stars").replaceChildren(...[1, 2, 3, 4, 5].map((i) => el("button", { textContent: i <= v.rating ? "★" : "☆", title: `${i} star`, onclick: guard(() => rate({ rating: i === v.rating ? 0 : i })) })));
  $("#printResult").value = v.printResult;
  $("#notes").value = v.notes;
  $("#chatInput").placeholder = CHAT_HINT[kind] || CHAT_HINT.design;
  $("#scriptBox").hidden = !v.hasScript;
  await showChat();
  const parts = await (await fetch(url("mesh.json"))).json();
  if (state.version !== v) return; // user moved on while loading
  viewer.show(parts);
  $("#script").value = v.hasScript ? (await api(`projects/${state.project.id}/v/${v.n}`)).script : "";
  showAdjust(v, parts);
  showDims(parts);
  showLayout(v, parts);
}
/** Separate pieces (parts whose boxes don't touch), as the 3MF groups them. */
function pieceCount(parts) {
  const box = parts.map((p) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < p.positions.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k], p.positions[i]); hi[k] = Math.max(hi[k], p.positions[i]); } return [lo, hi]; });
  const g = parts.map((_, i) => i), root = (i) => (g[i] === i ? i : (g[i] = root(g[i])));
  for (let a = 0; a < box.length; a++) for (let b = a + 1; b < box.length; b++) if ([0, 1, 2].every((k) => box[a][0][k] <= box[b][1][k] + 0.3 && box[b][0][k] <= box[a][1][k] + 0.3)) g[root(a)] = root(b);
  return new Set(g.map(root)).size;
}
function showLayout(v, parts) {
  const n = v.pieces ?? pieceCount(parts), layout = v.layout || "together";
  $("#layoutBox").hidden = n < 2;
  $("#layoutNote").textContent = `${n} separate pieces. With one plate per color, pieces of the same color print together and nothing changes color between them.`;
  for (const b of $("#layoutBox").querySelectorAll("[data-layout]")) b.classList.toggle("on", b.dataset.layout === layout);
}
for (const b of document.querySelectorAll("#layoutBox [data-layout]")) b.onclick = guard(async () => {
  const v = state.version;
  if ((v.layout || "together") === b.dataset.layout) return;
  const meta = await api(`projects/${state.project.id}/v/${v.n}/layout`, "PUT", { layout: b.dataset.layout });
  Object.assign(v, { layout: meta.layout });
  showChecks(v.layout === "plates" ? v.checks.filter((c) => !/color changes/.test(c.text)) : v.checks);
  for (const x of $("#layoutBox").querySelectorAll("[data-layout]")) x.classList.toggle("on", x.dataset.layout === meta.layout);
  await slice(v, true); // new plates, new numbers
});
/** The model's size in the corner of the 3D view, as the printer will make it. */
function showDims(parts) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let i = 0; i < p.positions.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k], p.positions[i]); hi[k] = Math.max(hi[k], p.positions[i]); }
  $("#dims").hidden = !parts.length;
  if (parts.length) $("#dims").textContent = `${(hi[0] - lo[0]).toFixed(0)} × ${(hi[1] - lo[1]).toFixed(0)} × ${(hi[2] - lo[2]).toFixed(0)} mm`;
}

// ---------- quick adjust ----------
const SHAPES = [["outline", "Follow the artwork"], ["circle", "Circle"], ["rounded", "Rounded rectangle"], ["rect", "Rectangle"]];
const ADJUST = {
  relief: () => [
    ["widthMm", "Width (mm)", { min: 15, max: 250 }], ["backing", "Shape", SHAPES],
    ["style", "Top", [["flat", "Flat"], ["raised", "Raised design"]]], ["colors", "Colors", [["4", "Up to 4"], ["3", "Up to 3"], ["2", "2"], ["1", "1"]]],
    ["magnet", "Magnet", null], ["holeDia", "Hang hole ⌀ (0 = none)", { min: 0, max: 15, step: 0.5 }],
  ],
  sculpt: (painted) => [
    ["heightMm", "Height (mm)", { min: 10, max: 250 }],
    ...(painted ? [["colors", "Colors", [["4", "Up to 4"], ["3", "Up to 3"], ["2", "2"], ["1", "1 (plain)"]]]] : []),
    ["baseCutMm", "Flat base cut (mm)", { min: 0, max: 30, step: 0.5 }], ["rotateZ", "Turn (°)", { min: -180, max: 180, step: 15 }],
  ],
};
/** A design's named measurements: the `name = 12  # what it is` lines Claude keeps at the top of its script. */
const KNOB = /^([A-Za-z]\w*)\s*=\s*(-?\d+(?:\.\d+)?)[ \t]*(?:#[ \t]*(.*))?$/gm;
function scriptKnobs(script) {
  return [...script.matchAll(KNOB)].slice(0, 16).map(([, name, value, note]) => [name, note ? note.charAt(0).toUpperCase() + note.slice(1) : name.replace(/_/g, " "), { step: "any" }, value]);
}
function showAdjust(v, parts) {
  const design = !!v.hasScript, script = $("#script").value;
  const fields = design ? scriptKnobs(script) : ADJUST[v.mode]?.(parts.some((p) => p.paint)) || [];
  $("#adjust").hidden = !fields.length;
  $("#adjustFields").replaceChildren(...fields.map(([key, label, opts, value]) => {
    if (key === "magnet") {
      // One menu for both pocket numbers: none, the user's magnets, or the size this model has now.
      const m = mine(), dia = +(v.params?.magnetDia || 0), depth = +(v.params?.magnetDepth || 0);
      const choices = [["0:0", "None"], [`${m.dia}:${+(m.thick + 0.2).toFixed(1)}`, `My magnets (${m.dia} × ${m.thick} mm)`]];
      const now = dia ? `${dia}:${depth}` : "0:0";
      if (!choices.some(([c]) => c === now)) choices.push([now, `${dia} mm, ${depth} mm deep`]);
      opts = choices; value = now;
    }
    const now = String(value ?? v.params?.[key] ?? "");
    const input = Array.isArray(opts)
      ? el("select", {}, ...opts.map(([val, text]) => el("option", { value: val, textContent: text })))
      : el("input", { type: "number", ...opts });
    input.value = now; input.dataset.key = key; input.dataset.was = input.value;
    return el("label", {}, label, input);
  }));
}
$("#adjustBtn").onclick = guard(async () => {
  const v = state.version, inputs = [...$("#adjustFields").querySelectorAll("[data-key]")];
  const changed = inputs.filter((i) => i.value !== i.dataset.was && i.value !== "");
  if (!changed.length) throw new Error("Change a value first");
  let job;
  if (v.hasScript) {
    let script = $("#script").value;
    for (const i of changed) script = script.replace(new RegExp(`^(${i.dataset.key}\\s*=\\s*)-?\\d+(?:\\.\\d+)?`, "m"), (_, head) => head + i.value);
    job = { mode: "script", projectId: state.project.id, n: v.n, script, adjusted: true };
  } else {
    const changes = {};
    for (const i of changed) {
      if (i.dataset.key === "magnet") { const [dia, depth] = i.value.split(":").map(Number); Object.assign(changes, { magnetDia: dia, ...(dia && { magnetDepth: depth }) }); }
      else changes[i.dataset.key] = i.tagName === "SELECT" && /^\d+$/.test(i.value) ? +i.value : i.tagName === "SELECT" ? i.value : +i.value;
    }
    job = { mode: "tune", projectId: state.project.id, n: v.n, changes };
  }
  const done = await run(job);
  await openProject(done.projectId, done.n);
  toast("Rebuilt. Undo goes back");
});

async function showChat() {
  const messages = await api(`projects/${state.project.id}/chat`);
  $("#chat").replaceChildren(...messages.map((m) => el("div", { className: `msg ${m.role}` },
    el("div", { className: "who", textContent: `${m.role === "user" ? "You" : "Claude"} · v${m.n}${m.pictures ? ` · ${m.pictures} picture${m.pictures > 1 ? "s" : ""}` : ""}${m.changed ? " · changed the model" : ""}` }),
    el("div", { textContent: m.text }))));
  $("#chat").scrollTop = $("#chat").scrollHeight;
}

async function rate(change) {
  const meta = await api(`projects/${state.project.id}/v/${state.version.n}`, "PUT", change);
  state.project.versions[state.project.versions.findIndex((x) => x.n === meta.n)] = meta;
  state.version = meta;
  $("#stars").replaceChildren(...[1, 2, 3, 4, 5].map((i) => el("button", { textContent: i <= meta.rating ? "★" : "☆", onclick: guard(() => rate({ rating: i === meta.rating ? 0 : i })) })));
  await loadLibrary();
}

// ---------- jobs ----------
const phone = () => matchMedia("(max-width: 1000px)").matches;
let ticker;
function setBusy(busy) {
  for (const id of ["#createBtn", "#sendBtn", "#runBtn"]) $(id).disabled = busy;
  $("#progress").hidden = !busy;
  clearInterval(ticker);
  if (busy) {
    const start = Date.now();
    const tick = () => { const s = Math.round((Date.now() - start) / 1000); $("#elapsed").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
    tick(); ticker = setInterval(tick, 1000);
    if (phone()) scrollTo({ top: 0, behavior: "smooth" }); // the progress and the model appear at the top
  }
}
/** Each new status becomes the current step; earlier ones are ticked off below it. */
function setStatus(text) {
  const now = $("#status").textContent;
  if (text === now) return;
  if (now && now !== "Starting…") $("#steps").append(el("li", { textContent: now.replace(/…$/, "") }));
  $("#status").textContent = text;
}
async function run(job, attach) {
  setBusy(true);
  $("#stream").textContent = "";
  $("#steps").replaceChildren();
  $("#working").open = false;
  $("#status").textContent = "Starting…";
  try {
    const { id } = attach ? { id: attach } : await api("jobs", "POST", job);
    state.job = id;
    return await new Promise((resolve, reject) => {
      // The job runs on the PC whatever happens to this page. If the stream drops (screen lock, switching apps,
      // a network blip), reconnect: the server replays what happened so far, and events already seen are skipped.
      let source, seen = 0, ended = false, lastStatus = "";
      const stop = (fn, x) => { ended = true; source?.close(); fn(x); };
      const connect = () => {
        let count = 0;
        source = new EventSource(`/api/jobs/${id}`);
        source.onmessage = (m) => {
          const e = JSON.parse(m.data);
          if (e.type === "token") { const s = $("#stream"); s.textContent = (s.textContent + e.text).slice(-4000); s.scrollTop = s.scrollHeight; return; }
          if (++count <= seen) return; // replayed after a reconnect
          seen = count;
          if (e.type === "status") { lastStatus = e.text; setStatus(e.text); }
          if (e.type === "preview") { viewer.show(e.parts); $("#empty").hidden = true; }
          if (e.type === "error") stop(reject, new Error(e.text));
          if (e.type === "done") stop(resolve, e);
        };
        source.onerror = () => {
          source.close();
          if (!ended) reconnect(Date.now());
        };
      };
      const reconnect = async (since) => {
        $("#status").textContent = "Connection dropped, reconnecting… (it keeps working on the PC)";
        while (!ended) {
          await new Promise((r) => setTimeout(r, 2000));
          try {
            const r = await fetch(`/api/jobs/${id}/state`);
            if (r.status === 404) return stop(reject, new Error("The app was restarted while this was running, so it stopped. Please press Generate again."));
            if (r.ok) { $("#status").textContent = lastStatus || "Working…"; return connect(); }
          } catch { /* still offline */ }
          if (Date.now() - since > 10 * 60000) return stop(reject, new Error("Can't reach the PC. When you're back online, the model will be in your library if it finished."));
        }
      };
      connect();
    });
  } finally {
    state.job = null;
    setBusy(false);
  }
}

/** A file name as a model name, unless it is a camera or app name (IMG_1234, a long code, Gemini_Generated_Image…). */
const niceName = (fileName, fallback) => {
  const n = fileName.replace(/\.\w+$/, "").replace(/_+/g, " ").trim();
  return !n || /^(img|pxl|dsc|photo|image|screenshot|gemini generated image)\b|^[0-9a-f]{8}-|^[\w-]{20,}$/i.test(n) ? fallback : n;
};
function widthHint() {
  const w = +$("#widthMm").value;
  $("#widthHint").textContent = w && w < 50 ? `At ${w} mm only bold art holds up: lines thinner than 0.35 mm can't print. Detailed pictures look best at 50 mm or more.` : "";
}
$("#widthMm").addEventListener("input", widthHint);
$("#createForm").onsubmit = guard(async (event) => {
  event.preventDefault();
  const kind = state.kind, job = { name: $("#name").value };
  if (kind === "design") {
    if (!$("#prompt").value.trim() && !state.pics.length) throw new Error("Describe it or add a picture");
    Object.assign(job, { mode: "cad", prompt: [$("#prompt").value.trim(), +$("#bSize").value ? `Overall size about ${+$("#bSize").value} mm.` : "", +$("#bColors").value ? `Use ${+$("#bColors").value} color${+$("#bColors").value > 1 ? "s" : ""}.` : ""].filter(Boolean).join("\n"), model: $("#model").value, selfCheck: $("#selfCheck").checked, glue: $("#glue").checked,
      images: await Promise.all(state.pics.map((p) => asImage(p.file))) });
  }
  if (kind === "art") {
    if (!state.pics.length) throw new Error("Choose a picture");
    const file = state.pics[0].file, canvas = await fileToCanvas(file, 1000);
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const v = (id) => $(id).value;
    Object.assign(job, {
      mode: "relief", prompt: $("#prompt").value, model: $("#model").value,
      images: $("#prompt").value.trim() ? [await asImage(file, 800)] : [],
      relief: {
        image: { width: canvas.width, height: canvas.height, rgba: base64(data) },
        widthMm: v("#widthMm"), backing: v("#backing"), style: v("#style"), marginMm: v("#marginMm"), baseMm: v("#baseMm"), colorMm: v("#colorMm"),
        magnetDia: v("#magnetDia"), magnetDepth: v("#magnetDepth"), holeDia: v("#holeDia"), colors: v("#colors"), removeBackground: $("#removeBackground").checked,
      },
    });
    job.name ||= niceName(file.name, `Raised art ${$("#widthMm").value} mm`);
  }
  if (kind === "sculpt") {
    const engine = $("#engine").value;
    const color = engine !== "import" && $("#color").checked;
    const sculpt = { engine, color, perPhoto: $("#perPhoto").checked, params: { heightMm: $("#heightMm").value, baseCutMm: $("#baseCutMm").value,
      colors: engine === "import" ? 4 : color ? +$("#figColors").value : 1 } };
    if (engine === "import") {
      const f = $("#modelFile").files[0];
      if (!f) throw new Error("Choose the model file");
      sculpt.file = { name: f.name, data: base64(new Uint8Array(await f.arrayBuffer())) };
      job.name ||= niceName(f.name, `Figure ${$("#heightMm").value} mm`);
    } else if (!state.pics.length) throw new Error("Add at least one photo");
    Object.assign(job, { mode: "sculpt", sculpt, images: await Promise.all(state.pics.map(async (p) => ({ ...(await asImage(p.file, 1024)), ...(p.view && { view: p.view }) }))) });
    job.name ||= niceName(state.pics[0]?.file.name || "", `Figure ${$("#heightMm").value} mm`);
  }
  // The name belongs to this model only: clear it so the next one doesn't inherit it.
  $("#name").value = ""; delete $("#name").dataset.auto;
  const done = await run(job).finally(loadSpending);
  await openProject(done.projectId, done.n);
});

$("#sendBtn").onclick = guard(async () => {
  const message = $("#chatInput").value.trim();
  if (!message) throw new Error("Write a message first");
  const { project, version } = state;
  const images = await Promise.all(state.chatPics.map((p) => asImage(p.file)));
  $("#chat").append(el("div", { className: "msg user pending" }, el("div", { className: "who", textContent: "You" }), el("div", { textContent: message })));
  $("#chat").scrollTop = $("#chat").scrollHeight;
  $("#chatInput").value = "";
  try {
    const done = await run({ mode: "chat", projectId: project.id, n: version.n, message, images, model: $("#model").value, selfCheck: $("#selfCheck").checked });
    state.chatPics.length = 0;
    showPics(state.chatPics, $("#chatPics"));
    await openProject(project.id, done.n);
  } catch (e) {
    $("#chatInput").value = message;
    await showChat();
    throw e;
  }
});
$("#chatInput").onkeydown = (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) $("#sendBtn").click(); };
$("#chatFiles").onchange = guard(async () => { await addPics(state.chatPics, [...$("#chatFiles").files], 4, $("#chatPics")); $("#chatFiles").value = ""; });
$("#pics").onchange = guard(async () => {
  if (state.kind === "art") state.pics.length = 0;
  await addPics(state.pics, [...$("#pics").files], MAX_PICS[state.kind], $("#picList"));
  $("#pics").value = "";
});

$("#runBtn").onclick = guard(async () => {
  const done = await run({ mode: "script", projectId: state.project.id, n: state.version.n, script: $("#script").value });
  await openProject(done.projectId, done.n);
});
$("#undoBtn").onclick = guard(async () => { const m = await api(`projects/${state.project.id}/v/${state.version.n}/undo`, "POST", {}); await openProject(state.project.id, m.n); toast("Undone"); });
$("#copyBtn").onclick = guard(async () => { const m = await api(`projects/${state.project.id}/v/${state.version.n}/copy`, "POST", {}); await openProject(state.project.id, m.n); toast(`Saved as v${m.n}; chat now refines v${m.n}`); });
$("#deleteVersionBtn").onclick = guard(async () => {
  const { project, version } = state;
  const last = project.versions.length === 1;
  if (!confirm(last ? `v${version.n} is the only version; this deletes "${project.name}". Continue?` : `Delete v${version.n}?`)) return;
  await api(`projects/${project.id}/v/${version.n}`, "DELETE");
  if (last) { state.project = null; await showVersion(null); await loadLibrary(); }
  else await openProject(project.id);
});
$("#cancelBtn").onclick = guard(() => state.job && api(`jobs/${state.job}`, "DELETE"));
$("#newBtn").onclick = guard(async () => {
  $("#createForm").reset();
  for (const list of Object.values(state.picsByKind)) list.length = 0;
  state.pics.length = 0;
  showPics(state.pics, $("#picList"));
  state.project = null;
  await showVersion(null);
  await loadLibrary();
  await loadSettings();
  setKind(state.kind);
  if (phone()) $("#createForm").scrollIntoView({ behavior: "smooth" });
});
$("#kinds").onclick = (e) => { const b = e.target.closest("[data-kind]"); if (b) setKind(b.dataset.kind); };
$("#engine").onchange = $("#perPhoto").onchange = $("#color").onchange = updateEngine;
$("#printResult").onchange = guard(() => rate({ printResult: $("#printResult").value }));
$("#notes").onchange = guard(() => rate({ notes: $("#notes").value }));
/** Bambu Studio's own numbers for this version, once it has been sliced. */
function showPrint(s) {
  const hm = (sec) => { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} m` : `${m} m`; };
  $("#sliceBtn").textContent = s?.seconds ? "Slice again" : "Check print time";
  if (!s?.seconds) { $("#printInfo").textContent = "Print time, color changes and filament come from Bambu Studio's own slicer."; return; }
  const color = (s.plates > 1 ? ` · ${s.plates} plates` : "") + (s.changes ? ` · ${s.changes} color changes (${hm(s.colorSeconds)} of it)` : " · no color changes");
  $("#printInfo").replaceChildren(el("b", { textContent: `${hm(s.seconds)}` }), `${color} · ${s.grams.toFixed(0)} g filament (${s.modelGrams.toFixed(1)} g in the model)`,
    ...(s.warnings?.length ? [el("br"), el("span", { className: "warn", textContent: s.warnings.join("; ") })] : []));
}
async function slice(v, quiet = false) {
  const btn = $("#sliceBtn"), id = state.project.id;
  btn.disabled = true; btn.textContent = "Slicing in Bambu Studio…";
  if (state.version === v) $("#printInfo").textContent = "Getting print time and filament from Bambu Studio…";
  try { const s = await api(`projects/${id}/v/${v.n}/slice`, "POST", {}); if (state.version === v) showPrint(s); }
  catch (e) { if (state.version === v) showPrint(null); if (!quiet) throw e; }
  finally { if (state.version === v) { btn.disabled = false; btn.textContent = "Slice again"; } }
}
$("#sliceBtn").onclick = guard(() => slice(state.version));
$("#sendBtn2").onclick = guard(async () => {
  if (!state.settings?.bambuConnect) throw new Error("Install Bambu Connect on the PC first (bambulab.com/en/download/bambu-connect). It is Bambu's own way for other apps to send prints");
  const btn = $("#sendBtn2");
  btn.disabled = true; btn.textContent = "Preparing…";
  try { await api(`projects/${state.project.id}/v/${state.version.n}/send`, "POST", {}); toast("Opened in Bambu Connect on the PC: choose the printer and press Send"); }
  finally { btn.disabled = false; btn.textContent = "Send to printer"; }
});
$("#openBtn").onclick = guard(async () => { await api(`projects/${state.project.id}/v/${state.version.n}/open`, "POST", {}); toast("Opening in Bambu Studio…"); });
$("#renameBtn").onclick = guard(async () => {
  const name = prompt("Model name", state.project.name);
  if (!name) return;
  await api(`projects/${state.project.id}`, "PUT", { name });
  await openProject(state.project.id, state.version.n);
});
$("#deleteBtn").onclick = guard(() => deleteProject(state.project));
$("#settingsBtn").onclick = () => {
  $("#bambuPath").value = state.settings.bambuPath;
  $("#falKey").value = "";
  $("#falKey").placeholder = state.settings.fal ? "saved" : "not set";
  $("#magDia").value = mine().dia;
  $("#magThick").value = mine().thick;
  loadSpending();
  $("#settings").showModal();
};
$("#settings").onclose = guard(async () => {
  if ($("#settings").returnValue !== "save") return;
  await api("settings", "PUT", { bambuPath: $("#bambuPath").value, falKey: $("#falKey").value, magnet: { dia: +$("#magDia").value, thick: +$("#magThick").value } });
  await loadSettings();
  toast("Settings saved");
});

setKind("design");
/** A build started earlier (before going to the gallery, or on another device) shows its progress again and opens when done. */
async function resumeRunning() {
  const running = await api("jobs").catch(() => []);
  const job = running.find((j) => ["cad", "relief", "sculpt", "chat", "script", "tune"].includes(j.mode));
  if (!job || state.job) return;
  toast(`Still building${job.label ? `: ${job.label}` : ""}…`);
  const done = await run(null, job.id);
  await openProject(done.projectId, done.n);
}
guard(async () => {
  await loadSettings();
  guard(resumeRunning)();
  await loadLibrary();
  loadSpending();
  if (location.hash.length > 1) await openProject(location.hash.slice(1));
})();

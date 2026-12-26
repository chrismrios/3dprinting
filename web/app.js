import { createViewer } from "./viewer.js";
import { allStyles, picturePrompt, ideaName, beltPrompt } from "./picture.js";
import { createSlicerView } from "./slicer.js";
import { thumbImage } from "./thumbs.js";
import { loadMesh } from "./meshbin.js";
import { arrange, bindControls } from "./gallery.js";

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const viewer = createViewer($("#viewer"));
// The joints on the open figure while they are being placed: [{ at, w, h, p?, pending? }] (Add joints).
const joints = { v: null, layout: null, list: null };
const state = { kind: "design", settings: null, project: null, version: null, job: null, pics: [], picsByKind: {}, chatPics: [] };
const KIND_ICON = { design: "architecture", art: "palette", sculpt: "toys", belt: "extension" };
const KIND_NAME = { design: "Design", art: "Raised art", sculpt: "Figure", belt: "Belt" };
const icon = (name, cls = "") => el("span", { className: `i ${cls}`.trim(), textContent: name });

// ---------- guided steps ----------
// Guided view: one step at a time down the left, the 3D view in the middle, the step's tools on the right. Classic
// view: the form or the open model's panels, as before. Both use the same controls; only what shows differs.
const guided = () => document.body.classList.contains("guided");
/** The making steps of each type: the form, split in two where it is long (first: words and pictures; second: settings). */
const FORM_STAGES = { design: ["describe"], art: ["picture", "art"], sculpt: ["photos", "shape"], belt: ["plates", "beltart"] };
const STAGE = {
  overview: { label: "Overview", hint: "everything about it", title: "Overview", intro: "" },
  describe: { label: "Describe", hint: "your words, pictures, size", title: "Describe it", intro: "Say what it is for and roughly how big. Claude designs it in CAD, then checks its own render." },
  picture: { label: "Picture", hint: "Gemini prompt, your picture", title: "Picture", intro: "Make the picture in Gemini with the Prompt builder, or drop in one you already have." },
  art: { label: "Size and style", hint: "width, shape, magnets · free", title: "Size and style", intro: "No AI makes the shape: the picture becomes up to 4 color layers, free and instant." },
  photos: { label: "Photos", hint: "Gemini prompts, 1–4 photos", title: "Photos", intro: "Photos of one object from different sides. The picture prompts make them in Gemini." },
  shape: { label: "Shape", hint: "quality and size · paid", title: "Shape", intro: "The 3D service sculpts it from your photos. This is the only step that costs money." },
  plates: { label: "Plates", hint: "length, shape, hinges", title: "Belt plates", intro: "The belt's size, plates and hinge fit. Free: no AI makes the belt." },
  beltart: { label: "Art", hint: "theme, a picture per plate", title: "Belt art", intro: "A Gemini picture for each plate, made into raised art that drops onto the plate's key." },
  refine: { label: "Refine", hint: "settings, colors · free", title: "Refine", intro: "Every change here is free and instant. Undo goes back; Save version keeps a copy." },
  joints: { label: "Joints", hint: "print-in-place", title: "Joints", intro: "Joints that print already linked, so it wiggles. Placed for you from the body's shape." },
  print: { label: "Print", hint: "printer, time, send", title: "Print", intro: "Bambu Studio on this PC slices it for the print time and filament, and sends it to the printer." },
  result: { label: "Result", hint: "how it printed", title: "Result", intro: "How did the print come out? Your notes teach Claude what to change next time." },
};
const formStages = (kind) => FORM_STAGES[kind] || ["describe"];
/** Every step for the open model (or the one being made): the making steps, then what comes after. */
function stagesFor() {
  const kind = state.project?.kind || state.kind;
  const after = ["refine", ...(kind === "sculpt" ? ["joints"] : []), "print", "result"];
  return [...(state.version ? ["overview"] : []), ...formStages(kind), ...after];
}
const isFormStage = (k) => Object.values(FORM_STAGES).flat().includes(k);
state.stage = null;
/** Shows one step: the form (its first or second half) or one group of the open model's panels. */
function setStage(key) {
  if (!guided()) return;
  const list = stagesFor();
  if (!list.includes(key)) key = list[0];
  const wasForm = isFormStage(state.stage) && state.mode === "redo";
  state.stage = key;
  if (isFormStage(key)) {
    // Remaking an open model: the form takes its settings, once, as it opens.
    if (state.version && !wasForm) loadIntoForm(state.project, state.version);
    setMode(state.version ? "redo" : "new");
    const steps = formStages(state.kind);
    $("#createForm").dataset.step = steps.indexOf(key) > 0 ? "second" : "first";
    $(".genBar").classList.toggle("stepHidden", key !== steps.at(-1));
  } else setMode("edit");
  $("#right").dataset.stage = key;
  if (key === "result") $("#rateBox").open = true;
  drawFlow();
  $("#panel").scrollTop = 0; $("#left").scrollTop = 0; $("#right").scrollTop = 0;
}
/** The steps down the left: done, current, still to come (after the model is made). */
function drawFlow() {
  if (!guided()) return;
  const list = stagesFor(), made = !!state.version, v = state.version;
  if (!list.includes(state.stage)) state.stage = list[0];
  const cur = state.stage;
  const recipe = RECIPE_BY_ID[state.recipe] || null;
  $("#flowName").textContent = made ? state.project.name : recipe ? `New ${recipe.name.toLowerCase()}` : "New model";
  $("#flowRename").hidden = !made;
  $("#flowKind").textContent = made ? `${KIND_NAME[state.project.kind] || "Design"}${v.params?.flexi ? " · flexi" : ""} · v${v.n}` : recipe ? recipe.name : KIND_NAME[state.kind] || "";
  let n = 0;
  $("#flowSteps").replaceChildren(...list.map((k) => {
    const meta = STAGE[k], locked = !made && !isFormStage(k), here = k === cur;
    const done = made && (isFormStage(k) || (k === "result" && v.printResult === "good"));
    if (k !== "overview") n++;
    return el("li", {}, el("button", { type: "button", className: `step${here ? " on" : ""}${done ? " done" : ""}${locked ? " locked" : ""}`, disabled: locked,
      title: locked ? "After the model is made" : meta.hint, onclick: () => setStage(k) },
      el("span", { className: "dot" }, k === "overview" ? icon("view_in_ar") : done && !here ? icon("check") : String(n)),
      el("span", { className: "txt" }, el("b", { textContent: meta.label }), el("span", { textContent: locked ? "after it's made" : meta.hint }))));
  }));
  $("#flowVersions").replaceChildren(...(made && state.project.versions.length > 1 ? [el("span", { className: "muted", textContent: "Versions" }),
    ...state.project.versions.map((x) => el("button", { type: "button", className: x.n === v.n ? "on" : "", textContent: `v${x.n}`, title: x.summary || x.prompt || "", onclick: guard(() => openProject(state.project.id, x.n)) }))] : []));
  const meta = STAGE[cur] || STAGE.overview;
  $("#stageTitle").textContent = cur === "overview" ? state.project.name : meta.title;
  $("#stageIntro").textContent = cur === "overview" ? (v.summary || v.prompt || "") : meta.intro;
  $("#stageIntro").hidden = !$("#stageIntro").textContent;
  $("#askBtn").hidden = !made;
  // Back and Next: through the steps; the last making step's own button (Generate / Update) does the making.
  const i = list.indexOf(cur), steps = made ? list.filter((k) => !isFormStage(k) || k === cur) : list;
  const j = steps.indexOf(cur), next = steps[j + 1], prev = steps[j - 1];
  const lastForm = isFormStage(cur) && cur === formStages(state.kind).at(-1);
  $("#stageNext").hidden = lastForm || !next || (!made && !isFormStage(next));
  $("#stageNextText").textContent = next ? `Next: ${STAGE[next].label}` : "";
  $("#stageNext").onclick = () => setStage(next);
  const back = prev || (made ? null : "new");
  $("#stageBack").hidden = !back && !(made && isFormStage(cur));
  $("#stageBackText").textContent = isFormStage(cur) && made && !prev ? "Overview" : back === "new" ? "Change type" : prev ? STAGE[prev].label : "Overview";
  $("#stageBack").onclick = () => (back === "new" ? $('#tabs [data-tab="new"]').click() : setStage(prev || "overview"));
  void i;
}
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
const MAX_PICS = { design: 4, art: 1, sculpt: 4, belt: 0, joints: 0 };
/** Pictures can be dropped on the form's drop box or on the chat box, as well as chosen. */
const isPicture = (f) => /^image\/(png|jpeg|webp)$/.test(f.type);
function dropTarget(zone, onFiles) {
  zone.addEventListener("dragover", (e) => { if ([...e.dataTransfer.items].some((i) => i.kind === "file")) { e.preventDefault(); zone.classList.add("over"); } });
  zone.addEventListener("dragleave", () => zone.classList.remove("over"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault(); zone.classList.remove("over");
    const files = [...e.dataTransfer.files], pics = files.filter(isPicture);
    if (files.length && !pics.length) return toast("Drop PNG, JPEG or WebP pictures");
    guard(onFiles)(pics);
  });
}
// A file dropped anywhere else must not open in the browser and lose the page.
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => e.preventDefault());

// ---------- kinds ----------
// One box per type; each type keeps its own text. ✨ improves a design prompt in place, or writes Gemini
// picture prompts for raised art and figures from the same words.
const BOX = {
  design: { hint: "A stand for my Switch controller, or a box with a lid for SD cards. Rough is fine: ✨ fills in the details.", ai: "Improve prompt" },
  art: { hint: "e.g. our corgi Neville in a Santa hat, holly around him", ai: "Picture prompt for Gemini" },
  sculpt: { hint: "e.g. a cartoon corgi sitting, orange and white", ai: "Picture prompts for Gemini" },
  belt: { hint: "", ai: "" },
  joints: { hint: "", ai: "" },
};
const boxText = {};
let undoText = null;
function setBuilder(kind, from) {
  if (from) boxText[from] = $("#prompt").value;
  $("#prompt").value = boxText[kind] || "";
  $("#prompt").placeholder = BOX[kind].hint;
  $("#bGoText").textContent = BOX[kind].ai;
  $("#prompt").rows = kind === "art" ? 1 : 2;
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
    const pose = state.recipe === "flexi" ? " Pose: lying flat on its belly, body stretched out in a gentle S, a thick body and a tail that stays thick most of its length (it gets print-in-place joints)." : "";
    const r = await api("assist", "POST", { kind, idea: idea + pose, ...builderSize(kind) });
    const out = [];
    // Fill the name unless the user typed their own; a name ✨ suggested earlier gets replaced.
    if (r.name && (!$("#name").value || $("#name").dataset.auto)) { $("#name").value = r.name; $("#name").dataset.auto = "1"; }
    if (kind === "design") {
      undoText = $("#prompt").value;
      $("#prompt").value = r.prompt || undoText;
      $("#bUndo").hidden = false;
      if (r.questions?.length) out.push(el("p", { className: "muted", textContent: "Worth checking: " + r.questions.join(" · ") }));
      if (r.tips?.length) out.push(el("ul", { className: "muted" }, ...r.tips.map((t) => el("li", { textContent: t }))));
      $("#bOut").replaceChildren(...out);
      toast("Prompt improved: edit it if you like, then Generate");
    } else {
      // Picture prompts open in a popup to copy; the suggested settings are set on the form at once, and listed.
      const changed = applySuggested(kind, r.settings || {});
      const steps = kind === "art"
        ? ["Copy the prompt and paste it into Gemini.", "Save the picture it makes.", "Drop it in the Picture box and press Generate."]
        : ["Paste each prompt into the same Gemini chat, in order, so the figure stays the same.", "Save the three pictures.", "Drop them in the Photos box and mark them Front, Left side and Back."];
      const body = [el("ol", {}, ...steps.map((t) => H("li", t)))];
      if (kind === "art") body.push(copyBlock("Prompt for Gemini", r.prompt || ""));
      else for (const [k, label] of [["front", "Front view"], ["side", "Left side view"], ["back", "Back view"]]) if (r.prompts?.[k]) body.push(copyBlock(`Gemini · ${label}`, r.prompts[k]));
      if (changed.length) body.push(H("h3", "Set on the form for you"), list(...changed), H("p", "Change any of them before you press Generate."));
      if (r.tips?.length) body.push(H("h3", "Tips"), list(...r.tips));
      const title = kind === "art" ? "Picture prompt for Gemini" : "Picture prompts for Gemini";
      showInfo(title, body);
      $("#bOut").replaceChildren(el("button", { type: "button", className: "ghost", onclick: () => showInfo(title, body) }, icon("open_in_new"), ` Show the ${kind === "art" ? "prompt" : "prompts"} again`));
    }
  } finally {
    btn.disabled = false; $("#bGoText").textContent = BOX[kind].ai;
  }
});
/**
 * Raised art: the Prompt builder. Your idea first, in your own words; then any looks (or none: Gemini leads).
 * Create prompt fills the picture rules (Settings) with them and the form's width and colors.
 */
const builder = { idea: localStorage.getItem("artIdea") || "", looks: new Set() };
$("#artPrompt").onclick = () => showPromptBuilder();
function showPromptBuilder() {
  const width = $("#widthMm").value, colors = $("#colors").value, looks = allStyles(state.settings?.artStyles);
  for (const n of builder.looks) if (!looks.some(([m]) => m === n)) builder.looks.delete(n);
  const idea = el("textarea", { rows: 3, value: builder.idea, placeholder: 'e.g. our corgi Neville in a Santa hat with holly around him, and the words "THE RIOS FAMILY 2026"' });
  const out = el("textarea", { className: "bText", rows: 12, spellcheck: false });
  const result = el("div", { className: "bBlock" }, el("b", { textContent: "Prompt for Gemini" }), H("p", "Edit it here if you like, then copy it into Gemini."), out);
  result.hidden = true;
  const make = () => picturePrompt({ rules: state.settings?.pictureRules, idea: idea.value, looks: looks.filter(([n]) => builder.looks.has(n)), widthMm: width, colors });
  const refresh = () => { if (!result.hidden) out.value = make(); };
  const auto = el("button", { type: "button", className: "look auto", title: "No look picked: Gemini chooses the style" }, el("b", { textContent: "✨ Let Gemini decide" }), el("span", { textContent: "It picks the style and colors that suit your idea" }));
  const chips = looks.map(([n, t]) => el("button", { type: "button", className: "look", title: t }, el("b", { textContent: n }), el("span", { textContent: t })));
  const mark = () => { auto.classList.toggle("on", !builder.looks.size); chips.forEach((c, i) => c.classList.toggle("on", builder.looks.has(looks[i][0]))); };
  auto.onclick = () => { builder.looks.clear(); mark(); refresh(); };
  chips.forEach((c, i) => (c.onclick = () => { const n = looks[i][0]; builder.looks.has(n) ? builder.looks.delete(n) : builder.looks.add(n); mark(); refresh(); }));
  idea.oninput = () => { builder.idea = idea.value; localStorage.setItem("artIdea", idea.value); refresh(); };
  const copy = el("button", { type: "button", className: "primary", onclick: guard(async () => {
    if (!idea.value.trim()) { idea.focus(); throw new Error("Type your idea first"); }
    if (result.hidden) { out.value = make(); result.hidden = false; copy.lastChild.textContent = " Copy prompt"; result.scrollIntoView({ block: "nearest", behavior: "smooth" }); }
    else { out.select(); await navigator.clipboard.writeText(out.value).catch(() => document.execCommand("copy")); toast("Copied: paste it into Gemini, then drop the picture in"); }
    if (!$("#name").value || $("#name").dataset.auto) { $("#name").value = ideaName(idea.value); $("#name").dataset.auto = "1"; }
  }) }, icon("auto_awesome"), " Create prompt");
  mark();
  showInfo("Prompt builder", [
    el("label", { className: "ideaLabel" }, el("b", { textContent: "Your idea" }), el("span", { className: "muted", textContent: " what it shows, any words in quotes, colors if you want to choose them" }), idea),
    el("div", { className: "fieldHead" }, el("span", {}, "Looks ", el("span", { className: "muted", textContent: "(optional: pick any, or let Gemini decide)" }))),
    el("div", { className: "looks" }, auto, ...chips),
    H("p", `${width} mm wide, up to ${colors} colors (from the form). The rules that make it printable are in Settings → Picture prompt rules.`),
    result,
    el("div", { className: "ideaCopy" }, copy),
  ]);
  if (!builder.idea) idea.focus();
}
$("#bUndo").onclick = () => { if (undoText !== null) $("#prompt").value = undoText; undoText = null; $("#bUndo").hidden = true; $("#bOut").replaceChildren(); };
/** Sets the form to the builder's suggestions and returns what changed, in words. */
function applySuggested(kind, s) {
  const changed = [];
  // A select only takes a value it offers; anything else would blank it.
  const set = (id, v, label, unit = "") => {
    const e = $(id);
    if (v === undefined || v === null || !e) return;
    if (e.tagName === "SELECT" && ![...e.options].some((o) => o.value === String(v))) return;
    if (String(e.value) === String(v)) return;
    e.value = v;
    changed.push(`${label}: ${e.tagName === "SELECT" ? e.selectedOptions[0].textContent : v + unit}`);
  };
  if (kind === "art") {
    set("#widthMm", s.widthMm, "Width", " mm"); set("#backing", s.backing, "Shape"); set("#style", s.style, "Top"); set("#colors", s.colors, "Colors");
    if (s.magnetDia !== undefined) { const was = $("#magnetChoice").value; setMagnet(+s.magnetDia); if ($("#magnetChoice").value !== was) changed.push(`Magnet: ${$("#magnetChoice").selectedOptions[0].textContent}`); }
    if (s.magnetCount > 1 && +s.magnetDia) { $("#magnetCount").value = String([1, 2, 3, 4, 6].reduce((b, n) => (Math.abs(n - s.magnetCount) < Math.abs(b - s.magnetCount) ? n : b))); changed.push(`Magnets: ${$("#magnetCount").value}`); }
    if (+s.holeDia > 0) { if ($("#hang").value === "none") { $("#hang").value = s.hang === "inside" ? "inside" : "tab"; changed.push(`Hang: ${$("#hang").selectedOptions[0].textContent}`); } set("#holeDia", s.holeDia, "Hole", " mm"); showHang(); }
    widthHint();
  }
  if (kind === "sculpt") {
    if (s.engine && state.settings?.engines?.[s.engine]) set("#engine", s.engine, "Quality");
    if (s.color !== undefined && $("#color").checked !== !!s.color) { $("#color").checked = !!s.color; changed.push(s.color ? "Color: on" : "Color: off"); }
    set("#figColors", s.figColors, "Number of colors"); set("#heightMm", s.heightMm, "Height", " mm");
    updateEngine();
  }
  return changed;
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
  if (typeof showEditMode === "function" && $("#editNote")) showEditMode();
  if (kind === "joints") guard(async () => { await loadLibrary(); drawJointsPick(); })();
}
function updateEngine() {
  const engine = $("#engine").value, tier = state.settings?.engines?.[engine];
  const connected = !tier || state.settings?.fal, photos = state.pics.filter((p) => p.view !== "skip").length;
  $("#engineNote").textContent = tier ? tier.note.split(/(?<=\.)\s/)[0] : "Free: a GLB, OBJ or STL you already have.";
  $("#engine").title = tier ? tier.note : "Use a model file you already have; the photos are kept as reference for Claude";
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
  const edit = typeof editing === "function" && editing();
  $("#createText").textContent = sculpt && edit && !state.pics.length ? "Update this model (free)" : sculpt && tier ? `${edit ? "Update" : "Generate"} · about $${cost(tier, photos, $("#perPhoto").checked, color).toFixed(2)}` : edit ? "Update this model" : "Generate";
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

/** The magnet menu fills the pocket size: none, the user's own magnets (from Settings), or a size typed in. */
const mine = () => state.settings?.magnet || { dia: 6, thick: 2 };
function showMagnetChoice() {
  const m = mine(), choice = $("#magnetChoice").value;
  $("#magnetChoice").options[1].textContent = `My magnets (${m.dia} × ${m.thick} mm)`;
  $("#magnetCountBox").style.visibility = choice === "none" ? "hidden" : "";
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
  $("#defEngine").replaceChildren(...Object.entries(s.engines).map(([v, t]) => el("option", { value: v, textContent: `${t.label} — $${t.price.toFixed(2)}` })));
  $("#defPrinter").replaceChildren(...Object.entries(s.printers || {}).map(([id, p]) => el("option", { value: id, textContent: `Bambu Lab ${p.name} · ${p.bed.x} × ${p.bed.y} × ${p.bed.z} mm` })));
  const pr = s.printers?.[s.defaults.printer];
  $("#printerChip").replaceChildren(icon("print"), ` ${pr ? pr.name : "P2S"}`);
  $("#printerNote").textContent = pr ? `${pr.note}, ${pr.ams}. Models you open keep the printer they were made for; change one in its Print step.` : "";
  if (!state.version) showPlate(null);
  updateEngine();
}
/** The create form's starting values, from Settings → defaults. */
function applyDefaults() {
  const d = state.settings?.defaults;
  if (!d) return;
  const set = (id, v) => { const e = $(id); if (e.type === "checkbox") e.checked = !!v; else e.value = v; };
  set("#model", d.model); set("#reviews", d.reviews); set("#bColors", d.maxColors ? String(d.maxColors) : ""); set("#glue", d.glue);
  set("#widthMm", d.artWidth); set("#backing", d.artShape); set("#colors", String(d.artColors)); set("#artNozzle", d.nozzle || "0.4"); set("#hang", d.artHang); set("#holeDia", d.artHole); set("#holeX", 0); showHang(); showThick();
  $("#magnetChoice").value = d.artMagnet ? "mine" : "none"; set("#magnetCount", String(d.artMagnetCount || 1)); showMagnetChoice();
  set("#style", d.artTop || "flat"); $("#faceDown").checked = !!d.artFaceDown; state.formHeights = null;
  if (state.settings.engines?.[d.engine]) set("#engine", d.engine);
  set("#heightMm", d.figHeight); set("#color", d.figColor); set("#figColors", String(d.figColors));
  showReviews(); widthHint(); updateEngine();
}
const showReviews = () => { const n = +$("#reviews").value; $("#reviewsOut").textContent = n ? String(n) : "off"; };
$("#reviews").oninput = showReviews;
$("#connectGo").onclick = () => { setTab("settings"); $("#falReplace").click(); };
$("#printerChip").onclick = () => setTab("settings");

// ---------- new: what to make ----------
const RECIPES = [
  { group: "Describe it", items: [
    { id: "design", kind: "design", icon: "architecture", name: "Custom design", text: "Claude designs it in CAD from your words: stands, holders, boxes with lids, signs, parts.", needs: "Your words; pictures help", cost: "On your Claude plan" }] },
  { group: "From a picture", items: [
    { id: "art", kind: "art", icon: "palette", name: "Raised art", text: "A picture becomes color layers: badges, magnets, keychains, coasters, ornaments.", needs: "One picture, or make one with Gemini", cost: "Free" }] },
  { group: "3D from photos", items: [
    { id: "figure", kind: "sculpt", icon: "toys", name: "Figure", text: "An animal, character or figurine sculpted from photos, in up to 4 colors.", needs: "1–4 photos of one object", cost: "fal" },
    { id: "flexi", kind: "sculpt", icon: "layers", name: "Flexi creature", tag: "New", text: "A snake or dragon body that prints already linked and wiggles side to side.", needs: "Photos of a creature lying flat", cost: "fal" }] },
  { group: "Projects", items: [
    { id: "belt", kind: "belt", icon: "extension", name: "Championship belt", text: "Hinged plates on filament pins, with a raised-art piece for each plate.", needs: "Measurements, a picture per plate", cost: "Free" }] },
];
const RECIPE_BY_ID = Object.fromEntries(RECIPES.flatMap((g) => g.items).map((r) => [r.id, r]));
function drawRecipes() {
  const prices = Object.values(state.settings?.engines || {}).map((t) => t.price);
  const fal = prices.length ? `$${Math.min(...prices).toFixed(2)}–${Math.max(...prices).toFixed(2)} on fal.ai` : "Paid, on fal.ai";
  $("#recipes").replaceChildren(...RECIPES.map((g) => el("section", { className: "recipeGroup" }, el("h2", { textContent: g.group }),
    el("div", { className: "recipeGrid" }, ...g.items.map((r) => el("button", { type: "button", className: "recipe", onclick: () => startRecipe(r.id) },
      el("span", { className: "rIcon" }, icon(r.icon)),
      el("span", { className: "rBody" },
        el("span", { className: "rGroup", textContent: g.group }),
        el("span", { className: "rName" }, el("b", { textContent: r.name }), ...(r.tag ? [el("span", { className: "tag", textContent: r.tag })] : [])),
        el("span", { className: "rText", textContent: r.text }),
        el("span", { className: "rMeta" }, el("span", { textContent: r.needs }), el("span", { className: r.cost === "Free" ? "free" : "", textContent: r.cost === "fal" ? fal : r.cost })))))))));
}
/** A fresh form for the chosen recipe, at its first step. */
async function startRecipe(id, preset = {}) {
  const r = RECIPE_BY_ID[id];
  await resetForm();
  setKind(r.kind);
  state.recipe = id;
  if (id === "flexi") { $("#sizeBy").value = "length"; if (+$("#heightMm").value < 150) $("#heightMm").value = 200; }
  if (preset.engine) { $("#engine").value = preset.engine; updateEngine(); }
  setTab("create");
  state.stage = formStages(r.kind)[0];
  setStage(state.stage);
  $("#empty").hidden = false;
}
$("#startImport").onclick = () => startRecipe("figure", { engine: "import" });
$("#startJoints").onclick = guard(async () => {
  await loadLibrary();
  const list = el("ul", { id: "jointsPick2", className: "pickList" });
  showInfo("Add joints to a figure", [el("p", { textContent: "Pick a figure. Joints are added as a new version, so the one you pick stays as it is. A snake or dragon lying flat works best." }), list]);
  const figs = lib.all.filter((p) => p.kind === "sculpt" && !p.archived && p.latest);
  list.replaceChildren(...(figs.length ? figs.map((p) => el("li", { onclick: guard(async () => { $("#info").close(); await openProject(p.id, undefined, "joints"); }) },
    thumbImage(p, "libthumb"), el("div", {}, el("b", { textContent: p.name }), el("div", { className: "muted", textContent: p.flexi ? "Has joints already" : `${p.versions} version${p.versions > 1 ? "s" : ""}` })))) : [el("p", { className: "muted", textContent: "No figures yet: make one first." })]));
});

// ---------- library: search, filter, sort, select several ----------
const lib = { all: [], picked: new Set(), selecting: false };
const libView = bindControls({ search: $("#libSearch"), kind: $("#libKind"), sort: $("#libSort") }, () => drawLibrary(), "library");
async function loadLibrary() {
  lib.all = await api("projects");
  drawLibrary();
}
const LIB_STATUS = [["", "All"], ["untested", "Not printed"], ["good", "Printed"], ["failed", "Needs a fix"]];
lib.status = "";
function drawLibrary() {
  const view = libView(), archivedView = view.kind === "archived";
  const shown = arrange(lib.all, view).filter((p) => !lib.status || p.printResult === lib.status);
  const live = lib.all.filter((p) => !p.archived), archived = lib.all.length - live.length;
  $("#libTotal").textContent = live.length || "";
  $("#libSummary").textContent = `${live.length} model${live.length === 1 ? "" : "s"}${archived ? ` · ${archived} archived` : ""}${lib.all.some((p) => p.cost) ? ` · $${lib.all.reduce((t, p) => t + (p.cost || 0), 0).toFixed(2)} spent on figures` : ""}`;
  $("#libStatus").replaceChildren(...LIB_STATUS.map(([id, label]) => el("button", { type: "button", className: `chipBtn${lib.status === id ? " on" : ""}`,
    onclick: () => { lib.status = id; drawLibrary(); } }, label, el("span", { className: "n", textContent: String(live.filter((p) => !id || p.printResult === id).length) }))));
  $("#libArchiveText").textContent = archivedView ? "Restore" : "Archive";
  $("#libEmpty").hidden = shown.length > 0;
  $("#libEmpty").textContent = archivedView ? "Nothing archived. Archive models you want to keep but not see." : lib.all.length ? "No models match." : "No models yet: press New model to make your first.";
  const act = (name, title, fn, cls = "") => el("button", { type: "button", className: `icon ${cls}`.trim(), title, "aria-label": title, onclick: guard(async (e) => { e.stopPropagation(); await fn(); }) }, icon(name));
  $("#library").replaceChildren(...shown.map((p) => {
    const [label, cls] = STATUS[p.printResult] || STATUS.untested;
    return el("li", {
      className: [p.id === state.project?.id && !lib.selecting ? "on" : "", lib.picked.has(p.id) ? "picked" : ""].join(" "),
      title: lib.selecting ? "Click to select" : `Open ${p.name}`,
      onclick: guard(() => (lib.selecting ? togglePick(p.id) : openProject(p.id, undefined, "overview"))),
    },
    el("div", { className: "thumbBox" },
      p.latest ? thumbImage(p, "libthumb") : el("div", { className: "noThumb" }, icon(KIND_ICON[p.kind] || "architecture")),
      el("span", { className: `badge status ${cls}`, textContent: label }),
      ...(lib.selecting ? [el("input", { type: "checkbox", checked: lib.picked.has(p.id), tabIndex: -1, className: "pick" })] : [])),
    el("div", { className: "meta" }, el("b", { textContent: p.name }),
      el("div", { className: "muted" }, el("span", { className: "kindTag" }, icon(KIND_ICON[p.kind] || "architecture"), ` ${KIND_NAME[p.kind] || "Design"}${p.flexi ? " · flexi" : ""}`),
        `${p.versions > 1 ? ` · ${p.versions} versions` : ""}${p.rating ? " · " + "★".repeat(p.rating) : ""}${p.seconds ? ` · ${hm(p.seconds)}` : ""}${p.cost ? ` · $${p.cost.toFixed(2)}` : ""}`)),
    ...(lib.selecting ? [] : [el("div", { className: "cardActions" },
      el("button", { type: "button", className: "openBtn", onclick: guard(async (e) => { e.stopPropagation(); await openProject(p.id, undefined, "overview"); }) }, "Open"),
      act("open_in_new", "Open in Bambu Studio", async () => { await api(`projects/${p.id}/v/${p.latest}/open`, "POST", {}); toast("Opening in Bambu Studio…"); }),
      act("content_copy", "Duplicate", async () => {
        const name = prompt("Name for the copy", `${p.name} (copy)`);
        if (!name) return;
        await api(`projects/${p.id}/v/${p.latest}/duplicate`, "POST", { name }); await loadLibrary(); toast(`Duplicated as "${name}"`);
      }),
      act("edit", "Rename", async () => { const name = prompt("Model name", p.name); if (!name || name === p.name) return; await api(`projects/${p.id}`, "PUT", { name }); await loadLibrary(); }),
      act("delete", "Delete", () => deleteProject(p), "danger"))]));
  }));
  const n = lib.picked.size;
  $("#libCount").textContent = n ? `${n} selected` : "Click models to select them";
  $("#libArchive").disabled = $("#libDelete").disabled = !n;
}
function togglePick(id) { lib.picked.has(id) ? lib.picked.delete(id) : lib.picked.add(id); drawLibrary(); }
function setSelecting(on) {
  lib.selecting = on; lib.picked.clear();
  $("#libActions").hidden = !on;
  $("#libSelectText").textContent = on ? "Done" : "Select";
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
$("#libNew").onclick = () => $('#tabs [data-tab="new"]').click();
async function deleteProject(p) {
  if (!confirm(`Delete "${p.name}" and all its versions?`)) return;
  await api(`projects/${p.id}`, "DELETE");
  if (state.project?.id === p.id) { state.project = null; await showVersion(null); }
  await loadLibrary();
}

// ---------- project ----------
/**
 * The side panel's mode while a model is open: view (its details, with Edit, Duplicate, Delete), edit (settings,
 * Claude, script), or redo (the full form with its settings, for a new picture, photos or prompt).
 * With no model open the form makes a new one.
 */
function setMode(mode) {
  const open = !!state.version;
  state.mode = open ? mode : "new";
  $("#left").hidden = open && mode !== "redo";
  $("#right").hidden = !open || mode === "redo";
  $("#right").dataset.mode = mode === "edit" ? "edit" : "view";
  $("#redoCancel").hidden = !(open && mode === "redo");
  document.body.classList.toggle("viewing", open && mode !== "redo");
  if (open) $("#editWhat").textContent = `${state.project.name} v${state.version.n}`;
  if (joints.v) drawJoints(); // the rings to click are shown only while editing (guided: on the Joints step)
}
$("#editBtn").onclick = () => (guided() ? setStage("refine") : setMode("edit"));
$("#doneBtn").onclick = () => setMode("view");
$("#redoBtn").onclick = () => { loadIntoForm(state.project, state.version); setMode("redo"); $("#left").scrollTop = 0; };
$("#redoCancel").onclick = () => setMode("edit");
async function openProject(id, n, mode) {
  // Another model opens to its details (guided: its Overview); the same one (after a change) stays where the user was.
  const same = state.project?.id === id;
  const stage = STAGE[mode] ? mode : same && state.stage && !isFormStage(state.stage) ? state.stage : "overview";
  if (STAGE[mode]) mode = mode === "overview" ? "view" : "edit";
  mode ||= same && ["edit", "redo"].includes(state.mode) ? "edit" : "view";
  state.project = await api(`projects/${id}`);
  state.recipe = null;
  setTab("create");
  const v = state.project.versions.find((x) => x.n === n) || state.project.versions.at(-1);
  state.stage = stage;
  await showVersion(v);
  if (guided()) setStage(stage); else setMode(mode);
  await loadLibrary();
  if (phone()) scrollTo({ top: 0, behavior: "smooth" });
}
const url = (file) => `/api/projects/${state.project.id}/v/${state.version.n}/${file}?t=${encodeURIComponent(state.version.updated || state.version.created)}`;
function showChecks(checks) {
  $("#checks").replaceChildren(...checks.map((c) => el("li", { className: c.level, textContent: c.text })));
  const warn = checks.filter((c) => c.level !== "ok").length;
  $("#checksCount").textContent = `${checks.length}${warn ? ` · ${warn} to look at` : " · all good"}`;
}
// ---------- overview ----------
const STATUS = { good: ["Printed", "ok"], failed: ["Needs a fix", "failed"], untested: ["Not printed yet", ""] };
const hm = (sec) => { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} m` : `${m} m`; };
const printerName = (id) => state.settings?.printers?.[id]?.name || "P2S";
/** Everything about the open model at a glance, with what to do next. */
function drawOverview(v) {
  if (!v || !state.project) return;
  const [label, cls] = STATUS[v.printResult] || STATUS.untested;
  $("#ovStatus").className = `badge ${cls}`; $("#ovStatus").textContent = label;
  $("#ovKind").textContent = `${KIND_NAME[state.project.kind] || "Design"}${v.params?.flexi ? " with flexi joints" : ""}`;
  $("#ovRemake").lastChild.textContent = ` ${{ design: "Redo from words", art: "New picture", sculpt: "New photos", belt: "Change plates" }[state.project.kind] || "Remake"}`;
  const dims = $("#dims").hidden ? "" : $("#dims").textContent;
  const s = state.slice;
  const facts = [
    ["Printer", `Bambu Lab ${printerName(v.printer)} · ${v.nozzle || "0.4"} mm nozzle`],
    ...(dims ? [["Size", dims]] : []),
    ["Print", s?.seconds ? `${hm(s.seconds)} · ${s.grams.toFixed(0)} g${s.plates > 1 ? ` · ${s.plates} plates` : ""}${s.changes ? ` · ${s.changes} color changes` : ""}` : "Not sliced yet"],
    ["Colors", el("span", { className: "dots" }, ...[...new Set(v.parts.flatMap((p) => [p.color, ...Object.values(p.palette || {})]).map((c) => String(c).toLowerCase()))].slice(0, 8).map((c) => el("span", { className: "dot", style: `background:${c}`, title: c })))],
    ["Versions", `${state.project.versions.length} · this is v${v.n}`],
    ["Made", new Date(v.updated || v.created).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })],
    ...(v.cost ? [["Cost", `$${(+v.cost).toFixed(2)} on fal.ai`]] : []),
    ["Rating", v.rating ? "★".repeat(v.rating) + "☆".repeat(5 - v.rating) : "Not rated"],
  ];
  $("#ovFacts").replaceChildren(...facts.flatMap(([k, val]) => [el("dt", { textContent: k }), el("dd", {}, val)]));
}
$("#ovBambu").onclick = () => $("#openBtn").click();
$("#ovPrint").onclick = () => setStage("print");
$("#ovEdit").onclick = () => setStage("refine");
$("#ovRemake").onclick = () => setStage(formStages(state.project.kind)[0]);
$("#ovDup").onclick = () => $("#dupBtn").click();
$("#ovRename").onclick = $("#flowRename").onclick = () => $("#renameBtn").click();
$("#ovDelete").onclick = () => $("#deleteBtn").click();
$("#flowHome").onclick = () => setTab("library");
// Ask Claude: the chat, in a drawer over the step's tools.
const setAsk = (on) => { document.body.classList.toggle("ask", on); if (on) setTimeout(() => $("#chatInput").focus(), 50); };
$("#askBtn").onclick = () => setAsk(!document.body.classList.contains("ask"));
$("#askClose").onclick = () => setAsk(false);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("ask")) setAsk(false); });
// ---------- printer ----------
/** The build plate under the model: the version's printer, or the one in Settings for a new model. */
function showPlate(v) {
  const bed = state.settings?.printers?.[v?.printer || state.settings?.defaults?.printer]?.bed;
  if (bed) viewer.setPlate(bed.x, bed.y);
}
function showPrinter(v) {
  const list = state.settings?.printers || {};
  $("#printerPick").replaceChildren(...Object.entries(list).map(([id, p]) => el("option", { value: id, textContent: `Bambu Lab ${p.name} · ${p.bed.x} × ${p.bed.y} mm` })));
  $("#printerPick").value = v.printer || state.settings?.defaults?.printer || "p2s";
}
$("#printerPick").onchange = guard(async () => {
  const v = state.version, printer = $("#printerPick").value;
  await api(`projects/${state.project.id}/v/${v.n}/printer`, "PUT", { printer });
  await openProject(state.project.id, v.n);
  toast(`Set up for the ${printerName(printer)}: its plate and Bambu's own settings for it`);
  await slice(state.version, true);
});

async function showVersion(v) {
  state.version = v;
  markTabs();
  $("#canvasBar").hidden = !v;
  if (guided() && v) setStage(state.stage && stagesFor().includes(state.stage) && !isFormStage(state.stage) ? state.stage : "overview");
  else setMode(v ? (state.mode && state.mode !== "new" ? state.mode : "view") : "new");
  showPlate(v);
  $("#empty").hidden = !!v;
  history.replaceState(null, "", v ? `#${state.project.id}` : location.pathname);
  if (!v) { drawFlow(); $("#dims").hidden = true; $("#viewModes").hidden = true; viewer.setBeds(null); showEditMode(); if (slicer.open) showSlicer(false); state.shown = null; viewer.setHandle(null); joints.v = null; viewer.setJoints(null); return viewer.show([]); }
  const kind = state.project.kind;
  showPrint(null);
  // Bambu's numbers come by themselves: a model not sliced yet is sliced once, in the background.
  api(`projects/${state.project.id}/v/${v.n}/slice`).then((s) => { if (state.version !== v) return; if (s?.seconds) showPrint(s); else if (state.settings?.bambuPath) slice(v, true); }).catch(() => {});
  $("#title").replaceChildren(icon(KIND_ICON[kind] || "architecture"), ` ${state.project.name}`);
  $("#versions").replaceChildren(...state.project.versions.map((x) => el("button", {
    textContent: `v${x.n}${x.rating ? " ★" + x.rating : ""}${x.printResult === "good" ? " ✓" : x.printResult === "failed" ? " ✗" : ""}`,
    title: x.summary || x.prompt, className: x.n === v.n ? "on" : "", onclick: guard(() => showVersion(x)),
  })));
  $("#undoBtn").disabled = !v.undo;
  loadIntoForm(state.project, v);
  $("#summary").textContent = v.summary || v.prompt || "";
  $("#reuseBtn").hidden = kind !== "design" || !v.prompt;
  $("#redoText").textContent = { design: "Redo from a prompt", art: "Use a new picture", sculpt: "New photos or settings" }[kind] || "New picture or prompt";
  // The color-change guess assumes one plate; with one plate per color Bambu's own numbers below say it.
  showChecks(v.layout === "plates" ? (v.checks || []).filter((c) => !/color changes/.test(c.text)) : v.checks || []);
  drawOverview(v);
  drawFlow();
  // One dot per filament color, with the parts that use it.
  const byColor = new Map();
  for (const p of v.parts) byColor.set(p.color.toLowerCase(), [...(byColor.get(p.color.toLowerCase()) || []), p.name]);
  // Each dot is a color picker: the user's own color for every part in it (Undo takes it back).
  $("#legend").replaceChildren(el("span", { className: "muted", textContent: "Colors (tap one to change it):" }), ...[...byColor].map(([c, names]) => el("label", { className: "swatch", title: "Change this color" },
    el("input", { type: "color", value: /^#[0-9a-f]{6}$/.test(c) ? c : "#888888", onchange: guard(async (e) => {
      if (e.target.value.toLowerCase() === c) return;
      const meta = await api(`projects/${state.project.id}/v/${v.n}/recolor`, "PUT", { from: c, to: e.target.value });
      await openProject(state.project.id, meta.n);
      toast("Color changed. Undo goes back");
    }) }), ` ${names.join(", ")}`)));
  $("#dl3mf").href = url("model.3mf");
  $("#dlStl").href = url("model.stl");
  $("#dlGlb").href = url("shape.glb");
  $("#dlGlb").hidden = kind !== "sculpt";
  // A belt also comes as two print files, each set up for its own nozzle, so the 0.2 art needs no switching.
  const twoFiles = kind === "belt" && v.parts.some((p) => / art/.test(p.name)) && v.parts.some((p) => !/ art/.test(p.name));
  $("#beltFiles").hidden = !twoFiles;
  if (twoFiles) { $("#dlPlates").href = url("plates.3mf"); $("#dlArt").href = url("art.3mf"); $("#dlArtText").textContent = `Art (${v.params?.artNozzle || "0.4"})`; }
  $("#stars").replaceChildren(...[1, 2, 3, 4, 5].map((i) => el("button", { textContent: i <= v.rating ? "★" : "☆", title: `${i} star`, onclick: guard(() => rate({ rating: i === v.rating ? 0 : i })) })));
  $("#printResult").value = v.printResult;
  $("#notes").value = v.notes;
  $("#chatInput").placeholder = CHAT_HINT[kind] || CHAT_HINT.design;
  $("#scriptBox").hidden = !v.hasScript;
  await showChat();
  // Binary: a detailed belt is 100 MB as JSON, more than a phone can read.
  const parts = await loadMesh(url("mesh.bin"));
  if (state.version !== v) return; // user moved on while loading
  const same = state.shown === `${state.project.id}/${v.n}`;
  if (slicer.open) showSlicer(same || state.shown?.startsWith(state.project.id)); // same model rebuilt: show its new toolpaths
  state.shown = `${state.project.id}/${v.n}`;
  state.parts = parts;
  $("#viewModes").hidden = false;
  $('#viewModes [data-view="assembled"]').hidden = !parts.some((p) => p.assembled);
  if (state.view === "assembled" && !parts.some((p) => p.assembled)) state.view = "laid";
  await drawView({ keepView: same });
  showHoleHandle(v);
  $("#script").value = v.hasScript ? (await api(`projects/${state.project.id}/v/${v.n}`)).script : "";
  showAdjust(v, parts);
  showJoints(v);
  showLayout(v, parts);
  showNozzle(v);
  showPrinter(v);
  drawOverview(v);
}
// ---------- belt art ----------
/** Each art slot's picture (slot → { file, url } for a new one, { url, kept } for the model's own, { removed }) and
 *  settings (slot → { idea, widthMm, style }). Slots: the center plate, then each side plate or pair of them. */
const beltArt = {}, beltPieces = {};
function beltSlots() {
  const art = $("#beltArt").value, n = +$("#beltSides").value, each = $("#beltSides2").value === "each";
  if (art === "none") return [];
  const out = ["center plate"];
  if (art !== "center") for (let k = 1; k <= n; k++) out.push(...(each ? [`left ${k}`, `right ${k}`] : [`side ${k}`]));
  return out;
}
/** Room for art on a slot's plate, as server/belt.js works it out (less a 4 mm margin all round). */
function beltFit(slot) {
  const L = +$("#beltLength").value || 700, cw = +$("#beltCW").value || 200, ch = +$("#beltCH").value || 140, sh = +$("#beltSideH").value || 80, eh = +$("#beltEndH").value || 60, n = +$("#beltSides").value || 3;
  if (slot === "center plate") return { w: cw - 8, h: Math.max(ch, sh) - 8 };
  const k = +slot.split(" ")[1], half = L / 2, step = (half - cw / 2) / n, x = cw / 2 + (k - 0.5) * step;
  return { w: step * (k === n ? 0.75 : 1) - 8, h: sh + ((x - cw / 2) / (half - cw / 2)) * (eh - sh) - 8 };
}
const slotTitle = (slot) => (slot === "center plate" ? "Center plate" : slot.startsWith("side") ? `Side plates ${slot.split(" ")[1]} (both sides)` : slot[0].toUpperCase() + slot.slice(1));
function beltPalette() { return [$("#beltColor").value]; }
function drawBeltSlots() {
  const slots = beltSlots();
  $("#beltSlots").replaceChildren(...slots.map((slot) => {
    const p = (beltPieces[slot] ||= { idea: "", widthMm: "", style: "auto" }), fit = beltFit(slot), center = slot === "center plate", a = beltArt[slot];
    const idea = el("textarea", { rows: 2, value: p.idea, placeholder: center ? 'What it shows, e.g. "GRIDIRON GODS" big, CHAMPION on a banner, 2026, a trophy' : "What it shows, e.g. a helmet with 2025, or a past champion's name", oninput: () => (p.idea = idea.value) });
    const width = el("input", { type: "number", min: 15, max: 250, value: p.widthMm, placeholder: `Fit (${Math.round(fit.w)})`, title: "Empty: as big as fits the plate. Bigger than the plate is fine: it still lands centred", oninput: () => (p.widthMm = width.value) });
    const style = el("select", { title: "Flat: colors level. Key parts stand out: lines and lettering 1 mm up, the subject 0.6 mm. Raised: everything but the background stands up", onchange: () => (p.style = style.value) },
      ...[["flat", "Flat (colors level)"], ["auto", "Key parts stand out"], ["raised", "Raised design"]].map(([value, textContent]) => el("option", { value, textContent })));
    style.value = p.style;
    const file = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp", hidden: true });
    const take = (f) => { if (!f) return; beltArt[slot] = { file: f, url: URL.createObjectURL(f) }; drawBeltSlots(); };
    file.onchange = () => take(file.files[0]);
    const has = a?.url && !a.removed;
    const prompt = () => {
      const w = +p.widthMm || fit.w, h = +p.widthMm ? (+p.widthMm * fit.h) / fit.w : fit.h;
      const text = beltPrompt({ rules: state.settings?.beltRules, theme: $("#beltTheme").value, idea: p.idea, center, widthMm: w, heightMm: h, palette: beltPalette() });
      showInfo(`Gemini prompt · ${slotTitle(slot)}`, [H("p", "Copy it into Gemini, then drop the picture on this plate's slot. If it comes back shaded or shiny, ask for “flat solid colors only, no shading, thicker outlines”."), copyBlock("Prompt for Gemini", text)]);
    };
    const card = el("div", { className: "beltSlot" },
      el("div", { className: "slotHead" }, el("b", { textContent: slotTitle(slot) }), el("span", { className: "muted", textContent: `room about ${Math.round(fit.w)} × ${Math.round(fit.h)} mm` })),
      idea,
      el("div", { className: "slotPic" }, has ? el("img", { src: a.url, alt: "" }) : el("span", { className: "muted", textContent: "No picture yet" }),
        el("button", { type: "button", className: "ai", onclick: prompt, title: "The theme, this plate's idea, its size and the belt's colors, as a prompt for Gemini" }, icon("auto_awesome"), " Prompt"),
        el("button", { type: "button", onclick: () => file.click(), title: "Choose the picture, or drop it on this box" }, icon("upload"), has ? " Replace" : " Picture"),
        ...(has ? [el("button", { type: "button", className: "ghost", title: "No art on this plate", onclick: () => { beltArt[slot] = a.kept ? { removed: true } : undefined; if (!a.kept) delete beltArt[slot]; drawBeltSlots(); } }, icon("delete"))] : []), file),
      el("div", { className: "grid2" }, el("label", {}, "Width (mm)", width), el("label", {}, "Top", style)));
    dropTarget(card, (files) => take(files[0]));
    return card;
  }));
}
// Full screen 3D view, on a computer and a phone. The browser's own full screen where it has one for a page (not
// iPhone Safari): there the stage simply covers the page.
function setFull(on) {
  $("#stage").classList.toggle("full", on);
  document.body.classList.toggle("fullView", on);
  $("#fullIcon").textContent = on ? "close" : "view_in_ar"; // icons already in the app's icon subset
  $("#fullText").textContent = on ? "Exit full screen" : "Full screen";
}
$("#fullBtn").addEventListener("click", async () => {
  const on = !$("#stage").classList.contains("full");
  setFull(on);
  try {
    if (on && document.documentElement.requestFullscreen && !document.fullscreenElement) await document.documentElement.requestFullscreen();
    else if (!on && document.fullscreenElement) await document.exitFullscreen();
  } catch {}
});
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && $("#stage").classList.contains("full")) setFull(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("#stage").classList.contains("full")) setFull(false); });

function showBeltMags() { $("#beltMagsBox").style.visibility = $("#beltHold").value === "magnets" ? "" : "hidden"; }
$("#beltHold").addEventListener("change", showBeltMags);
showBeltMags();
for (const id of ["#beltArt", "#beltSides", "#beltSides2", "#beltLength", "#beltCW", "#beltCH", "#beltSideH", "#beltEndH"]) $(id).addEventListener("input", drawBeltSlots);
drawBeltSlots();

// ---------- view modes ----------
/** Laid out (as stored), Assembled (a belt finished: each part moved by its `assembled`), or Print plates (each
 *  piece where the 3MF puts it, over its build plate). */
state.view = "laid";
async function drawView({ keepView = false } = {}) {
  const parts = state.parts || [];
  for (const b of $("#viewModes").children) b.classList.toggle("on", b.dataset.view === state.view);
  let shown = parts;
  if (state.view === "assembled") {
    shown = parts.map((p) => {
      if (!p.assembled) return p;
      const [deg, fx, fy, tx, ty, tz] = p.assembled, a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), P = p.positions, out = new Float32Array(P.length);
      for (let i = 0; i < P.length; i += 3) { const x = P[i] - fx, y = P[i + 1] - fy; out[i] = c * x - s * y + tx; out[i + 1] = s * x + c * y + ty; out[i + 2] = P[i + 2] + tz; }
      return { ...p, positions: out };
    });
  }
  if (state.view === "plates") {
    const v = state.version, layout = await api(`projects/${state.project.id}/v/${v.n}/plates`);
    if (state.version !== v) return;
    shown = parts.map((p) => ({ ...p }));
    for (const pc of layout.pieces) for (const i of pc.parts) {
      const P = parts[i].positions, out = new Float32Array(P.length);
      for (let j = 0; j < P.length; j += 3) {
        const x = pc.turn ? -P[j + 1] : P[j], y = pc.turn ? P[j] : P[j + 1];
        out[j] = x + pc.at[0]; out[j + 1] = y + pc.at[1]; out[j + 2] = P[j + 2];
      }
      shown[i].positions = out;
    }
    viewer.setBeds(layout.beds, layout.bed);
    $("#dims").hidden = false;
    $("#dims").textContent = `${layout.beds.length} build plate${layout.beds.length > 1 ? "s" : ""} · ${layout.pieces.length} piece${layout.pieces.length > 1 ? "s" : ""}`;
  } else { viewer.setBeds(null); showDims(shown); }
  viewer.show(shown, { keepView });
}
for (const b of document.querySelectorAll("#viewModes [data-view]")) b.onclick = guard(async () => { state.view = b.dataset.view; await drawView(); });

/** Raised art with a hang hole: a green ring on the 3D view to drag it along the top; letting go rebuilds there. */
function showHoleHandle(v) {
  const p = v.params || {};
  if (v.mode !== "relief" || !(p.holeDia > 0) || !p.holeAt) return viewer.setHandle(null);
  const side = (dx) => { const x = Math.round(((p.holeX || 0) + (p.faceDown ? -dx : dx)) * 2) / 2; return [x, Math.abs(x) < 0.5 ? "centered" : `${Math.abs(x)} mm ${x < 0 ? "left" : "right"} of center`]; };
  viewer.setHandle({
    at: p.holeAt, r: p.holeDia / 2,
    onDrag: (dx) => { $("#dragTip").hidden = false; $("#dragTip").textContent = `Hang hole: ${side(dx)[1]}. Let go to move it`; },
    onDrop: guard(async (dx) => {
      $("#dragTip").hidden = true;
      const [holeX] = side(dx);
      if (holeX === (p.holeX || 0)) return;
      const done = await run({ mode: "tune", projectId: state.project.id, n: v.n, changes: { holeX } });
      await openProject(done.projectId, done.n);
      toast("Hang hole moved. Undo goes back");
    }),
  });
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
  $("#layoutNote").textContent = `${n} separate pieces. Together uses as few plates as they fit on. With one plate per color, pieces of the same color print together and nothing changes color between them.`;
  for (const b of $("#layoutBox").querySelectorAll("[data-layout]")) b.classList.toggle("on", b.dataset.layout === layout);
}
for (const b of document.querySelectorAll("#layoutBox [data-layout]")) b.onclick = guard(async () => {
  const v = state.version;
  if ((v.layout || "together") === b.dataset.layout) return;
  const meta = await api(`projects/${state.project.id}/v/${v.n}/layout`, "PUT", { layout: b.dataset.layout });
  Object.assign(v, { layout: meta.layout });
  showChecks(v.layout === "plates" ? v.checks.filter((c) => !/color changes/.test(c.text)) : v.checks);
  for (const x of $("#layoutBox").querySelectorAll("[data-layout]")) x.classList.toggle("on", x.dataset.layout === meta.layout);
  if (state.view === "plates") await drawView({ keepView: true });
  await slice(v, true); // new plates, new numbers
});
function showNozzle(v) {
  for (const b of $("#nozzleBox").querySelectorAll("[data-nozzle]")) b.classList.toggle("on", b.dataset.nozzle === (v.nozzle || "0.4"));
}
for (const b of document.querySelectorAll("#nozzleBox [data-nozzle]")) b.onclick = guard(async () => {
  const v = state.version;
  if ((v.nozzle || "0.4") === b.dataset.nozzle) return;
  const meta = await api(`projects/${state.project.id}/v/${v.n}/nozzle`, "PUT", { nozzle: b.dataset.nozzle });
  Object.assign(v, { nozzle: meta.nozzle });
  showNozzle(v);
  // Raised art keeps detail down to what the nozzle prints, so it is traced again for the new one.
  if (v.mode === "relief" && v.params?.type !== "sculpted" && v.params?.nozzle !== meta.nozzle) {
    const done = await run({ mode: "tune", projectId: state.project.id, n: v.n, changes: { nozzle: meta.nozzle } });
    await openProject(done.projectId, done.n);
    return toast(`Set for the ${meta.nozzle} mm nozzle and redrawn for its detail: swap it on the printer to match`);
  }
  toast(`Set for the ${meta.nozzle} mm nozzle: swap it on the printer to match`);
  await slice(v, true); // new layer height, new print time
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
const BELT_KEY = [["false", "None"], ["true", "Pocket for a belt plate"]];
const ADJUST = {
  relief: () => [
    ["widthMm", "Width (mm)", { min: 15, max: 250 }], ["backing", "Shape", SHAPES],
    ["style", "Top", [["flat", "Flat"], ["auto", "Key parts stand out"], ["raised", "Raised design"], ["custom", "Custom heights"]]], ["faceDown", "Print", [["false", "Face up"], ["true", "Face down"]]], ["colors", "Colors", [["4", "Up to 4"], ["3", "Up to 3"], ["2", "2"], ["1", "1"]]],
    ["magnet", "Magnet", null], ["magnetCount", "How many magnets", null], ["hangLoop", "Hang", null], ["holeDia", "Hole size (mm)", { min: 1, max: 15, step: 0.5 }], ["holeX", "Hole position (mm)", { min: -120, max: 120, step: 1 }],
    ["baseMm", "Base thickness (mm)", { min: 0.6, max: 10, step: 0.2 }], ["colorMm", "Color layer (mm)", { min: 0.2, max: 5, step: 0.2 }],
    ["beltKey", "Belt key", BELT_KEY],
  ],
  sculpted: () => [
    ["widthMm", "Width (mm)", { min: 30, max: 250 }], ["depthMm", "Carving depth (mm)", { min: 1, max: 30, step: 0.5 }],
    ["cliffs", "Soften drops", [["0", "Keep (deepest, sharp edges)"], ["0.3", "Light"], ["0.6", "Medium (rounded)"], ["1", "Strong"], ["1.5", "Strongest (flattest)"]]],
    ["pop", "Pop", [["0", "None (as estimated)"], ["0.75", "Light"], ["1.5", "Bold"], ["2.25", "Bolder"], ["3", "Strongest"]]],
    ["baseMm", "Back thickness (mm)", { min: 1, max: 10, step: 0.5 }], ["detail", "Fine detail", [["0", "None"], ["0.3", "Light"], ["0.6", "Medium"], ["1", "Normal"], ["1.5", "Strong"], ["2", "Strongest"]]],
    ["smooth", "Smoothing", [["0", "None"], ["1", "Light"], ["2", "Medium"], ["3", "Strong"]]], ["hangSlot", "Hang", [["true", "Keyhole for a nail"], ["false", "None"]]],
    ["beltKey", "Belt key", BELT_KEY],
  ],
  belt: () => [
    ["lengthMm", "Length (mm)", { min: 250, max: 1400, step: 10 }], ["sidePlates", "Plates each side", [1, 2, 3, 4, 5, 6, 7, 8].map((n) => [String(n), String(n)])],
    ["centerWidth", "Center width (mm)", { min: 60, max: 240 }], ["centerHeight", "Center height (mm)", { min: 40, max: 240 }],
    ["centerShape", "Center shape", [["classic", "Classic (full oval)"], ["shield", "Shield"], ["rounded", "Rounded rectangle"], ["plain", "Plain band"]]],
    ["hinge", "Hinges", [["snug", "Snug (2.0 mm)"], ["loose", "Looser (2.15 mm)"]]], ["art", "Art keys", [["all", "Every plate"], ["center", "Center only"], ["none", "None"]]],
    ["sideHeight", "Height by the center (mm)", { min: 30, max: 200 }], ["endHeight", "Height at the ends (mm)", { min: 25, max: 200 }],
    ["sweep", "Sweep (mm)", { min: 0, max: 80 }], ["scallop", "Edge bulge (mm)", { min: 0, max: 12, step: 0.5 }],
    ["thickness", "Thickness (mm)", { min: 5, max: 10, step: 0.5 }], ["strapMm", "Strap width (mm)", { min: 0, max: 50 }],
    ["artNozzle", "Art nozzle", [["0.4", "0.4 mm"], ["0.2", "0.2 mm (finer detail)"]]],
    ["artHold", "Hold art with", [["glue", "Glue"], ["magnets", "Magnets (pop off)"]]], ["artMagnets", "Magnets per piece", [["2", "2"], ["4", "4 (stronger)"]]],
  ],
  sculpt: (painted) => [
    ["heightMm", "Size (mm)", { min: 10, max: 250 }],
    ["sizeBy", "Size is the", [["height", "Height (standing figure)"], ["length", "Longest side (lying snake, plaque)"]]],
    ...(painted ? [["colors", "Colors", [["4", "Up to 4"], ["3", "Up to 3"], ["2", "2"], ["1", "1 (plain)"]]]] : []),
    ["plaque", "Lay flat", [["off", "No (standing figure)"], ["front", "Plaque: face up, flat back"], ["flip", "Plaque: other side up"]]],
    ["baseCutMm", "Flat base cut (mm)", { min: 0, max: 30, step: 0.5 }], ["rotateZ", "Turn (°)", { min: -180, max: 180, step: 15 }],
    ["hangSlot", "Hang (plaques)", [["true", "Keyhole for a nail"], ["false", "None"]]],
  ],
};
/** A design's named measurements: the `name = 12  # what it is` lines Claude keeps at the top of its script. */
const KNOB = /^([A-Za-z]\w*)\s*=\s*(-?\d+(?:\.\d+)?)[ \t]*(?:#[ \t]*(.*))?$/gm;
function scriptKnobs(script) {
  return [...script.matchAll(KNOB)].slice(0, 16).map(([, name, value, note]) => [name, note ? note.charAt(0).toUpperCase() + note.slice(1) : name.replace(/_/g, " "), { step: "any" }, value]);
}
function showAdjust(v, parts) {
  const design = !!v.hasScript, script = $("#script").value;
  const fields = design ? scriptKnobs(script) : ADJUST[v.params?.type === "sculpted" ? "sculpted" : v.mode]?.(parts.some((p) => p.paint)) || [];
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
    if (key === "hangLoop") { opts = [["none", "None"], ["tab", "Loop on top"], ["inside", "Hole inside"]]; value = v.params?.holeDia > 0 ? v.params.hang || "inside" : "none"; }
    if (key === "holeDia" && !(v.params?.holeDia > 0)) value = 5;
    if (key === "holeX") value = v.params?.holeX || 0;
    if (key === "magnetCount") { opts = [1, 2, 3, 4, 6].map((n) => [String(n), String(n)]); value = v.params?.magnetCount || 1; }
    if (key === "style" && v.params?.style !== "custom") opts = opts.filter(([o]) => o !== "custom");
    if (key === "faceDown") value = String(!!v.params?.faceDown);
    if (key === "beltKey") value = String(!!v.params?.beltKey);
    if (key === "hangSlot") value = String(v.params?.hangSlot !== false);
    if (key === "plaque") value = v.params?.plaque || "off";
    if (key === "sizeBy") value = v.params?.sizeBy || "height";
    const now = String(value ?? v.params?.[key] ?? "");
    const input = Array.isArray(opts)
      ? el("select", {}, ...opts.map(([val, text]) => el("option", { value: val, textContent: text })))
      : el("input", { type: "number", ...opts });
    input.value = now; input.dataset.key = key; input.dataset.was = input.value;
    return el("label", {}, label, input);
  }));
  // Each color's height, once a model has them (Key parts stand out, or Custom): + stands up, - sinks in.
  const heights = Object.entries(v.params?.heights || {});
  if (!design && heights.length) {
    const min = +(0.4 - (v.params.colorMm || 1)).toFixed(1);
    $("#adjustFields").append(el("p", { className: "muted heightsHead", textContent: `Color heights (mm): + stands up, - sinks in (down to ${min} with this color layer)` }),
      ...heights.map(([c, h]) => {
        const input = el("input", { type: "number", step: 0.2, min, max: 10, value: String(h) });
        input.dataset.key = "height"; input.dataset.color = c; input.dataset.was = input.value;
        return el("label", {}, el("span", { className: "lab" }, el("span", { className: "dot", style: `background:${c}` }), ` ${c}`), input);
      }));
  }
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
      if (i.dataset.key === "magnet") { const [dia, depth] = i.value.split(":").map(Number); Object.assign(changes, { magnetDia: dia, ...(dia && { magnetDepth: depth, magnetCount: +$('#adjustFields [data-key="magnetCount"]').value || 1 }) }); }
      else if (i.dataset.key === "height") Object.assign(changes, { style: "custom", heights: Object.fromEntries([...$("#adjustFields").querySelectorAll('[data-key="height"]')].map((h) => [h.dataset.color, +h.value])) });
      else if (i.dataset.key === "hangLoop") Object.assign(changes, i.value === "none" ? { holeDia: 0 } : { hang: i.value, holeDia: +$('#adjustFields [data-key="holeDia"]').value || 5 });
      else changes[i.dataset.key] = i.tagName === "SELECT" && /^[\d.]+$/.test(i.value) ? +i.value : i.tagName === "SELECT" ? i.value : +i.value;
    }
    job = { mode: "tune", projectId: state.project.id, n: v.n, changes };
  }
  const done = await run(job);
  await openProject(done.projectId, done.n);
  toast("Rebuilt. Undo goes back");
});

// ---------- joints (Add joints) ----------
/** Create → Joints: the figures to add joints to. Each opens for editing with the Joints card ready. */
function drawJointsPick() {
  const figs = lib.all.filter((p) => p.kind === "sculpt" && !p.archived && p.latest);
  $("#jointsPickNote").textContent = figs.length ? "Joints are added as a new version of the figure, so the one you pick stays as it is." : "No figures yet: make one with Figure first. A snake or dragon lying flat works best.";
  $("#jointsPick").replaceChildren(...figs.map((p) => el("li", { title: `Add joints to ${p.name}`, onclick: guard(async () => {
    await openProject(p.id, undefined, guided() ? "joints" : "edit");
    if (!guided()) $("#jointsBox").scrollIntoView({ behavior: "smooth", block: "start" });
  }) }, thumbImage(p, "libthumb"), el("div", {}, el("b", { textContent: p.name }), el("div", { className: "muted", textContent: p.versions > 1 ? `${p.versions} versions, joints go on the latest` : "" })))));
}
function showJoints(v) {
  const p = v.params || {}, fits = v.mode === "sculpt" && (p.plaque || "off") === "off";
  $("#jointsBox").hidden = !fits;
  if (!fits) { joints.v = null; return viewer.setJoints(null); }
  const pick = (sel, val) => { if (![...$(sel).options].some((o) => o.value === val)) $(sel).append(el("option", { textContent: val })); $(sel).value = val; };
  pick("#jointGap", String(p.flexiGap ?? 0.4));
  pick("#jointBend", String(p.flexiBend ?? 30));
  $("#jointSpacing").value = p.flexiSpacingMm || "";
  joints.v = v;
  joints.layout = p.flexi ? p.flexiLayout || null : null;
  joints.list = joints.layout ? joints.layout.joints.map((j) => ({ ...j })) : [];
  drawJoints();
}
const jointSettings = () => ({ flexiGap: +$("#jointGap").value, flexiBend: +$("#jointBend").value, flexiSpacingMm: +$("#jointSpacing").value || 0 });
function jointsChanged() {
  const p = joints.v.params || {}, was = (joints.layout?.joints || []).map((j) => j.at).join(), now = joints.list.map((j) => j.at).join(), s = jointSettings();
  return was !== now || s.flexiGap !== (p.flexiGap ?? 0.4) || s.flexiBend !== (p.flexiBend ?? 30);
}
function drawJoints() {
  const v = joints.v, p = v.params || {}, L = joints.layout, editing = guided() ? state.stage === "joints" : $("#right").dataset.mode === "edit";
  $("#jointsAuto").hidden = $("#jointsOff").hidden = !p.flexi;
  $("#jointsGo").disabled = false;
  if (!p.flexi || !L) {
    $("#jointsNote").textContent = p.flexi ? "No joints fit this version: see the notes above. A bigger size, or Size is the: Longest side for a lying figure, gives the body more room."
      : "The joints are placed for you from the figure's shape, then shown on the model as rings you can add to or take away. They're added as a new version, so this one stays as it is.";
    $("#jointsGoText").textContent = p.flexi ? "Try again" : "Add joints";
    $("#jointList").replaceChildren();
    return viewer.setJoints(null);
  }
  const list = joints.list, changed = jointsChanged();
  $("#jointsNote").textContent = `${list.length} joint${list.length === 1 ? "" : "s"}, measured from the head. Click the body to add a joint, click a ring to take it away, then Rebuild.${list.some((j) => j.pending) ? " Orange rings aren't built yet." : ""}`;
  $("#jointList").replaceChildren(...list.map((j, i) => el("span", { className: `chip${j.pending ? " pending" : ""}`, title: j.pending ? "Not built yet" : `Built, ${Math.round((j.size || 1) * 100)}% of full size` },
    `${Math.round(j.at * L.length)} mm`, el("button", { type: "button", title: "Take this joint away", onclick: () => removeJoint(i) }, icon("close")))));
  $("#jointsGoText").textContent = "Rebuild joints";
  $("#jointsGo").disabled = !changed;
  viewer.setJoints(editing ? { origin: L.origin, dir: L.dir, length: L.length, rings: list, onAdd: addJoint, onRemove: removeJoint } : null);
}
function addJoint(at) {
  // Drawn the size of the nearest built joint until it is built.
  const near = joints.layout.joints.reduce((a, j) => (!a || Math.abs(j.at - at) < Math.abs(a.at - at) ? j : a), null);
  joints.list.push({ at: Math.round(at * 1e4) / 1e4, w: near?.w || 10, h: near?.h || 8, pending: true });
  joints.list.sort((a, b) => a.at - b.at);
  drawJoints();
}
function removeJoint(i) {
  joints.list.splice(i, 1);
  drawJoints();
}
$("#jointGap").onchange = $("#jointBend").onchange = () => joints.v && drawJoints();
async function rebuildJoints(changes, asNew) {
  const v = joints.v;
  const done = await run({ mode: "tune", projectId: state.project.id, n: v.n, changes, ...(asNew && { asNew: true }) });
  await openProject(done.projectId, done.n, "edit");
  return done;
}
$("#jointsGo").onclick = guard(async () => {
  const p = joints.v.params || {};
  if (!p.flexi) {
    const done = await rebuildJoints({ flexi: true, flexiJoints: null, ...jointSettings() }, true);
    return toast(`Joints added as v${done.n}. Click the body to add one, a ring to take one away`);
  }
  if (!joints.layout) { await rebuildJoints({ flexi: true, flexiJoints: null, ...jointSettings() }); return toast("Rebuilt. Undo goes back"); }
  if (!joints.list.length) throw new Error("Add a joint first, or use Remove joints");
  await rebuildJoints({ flexi: true, flexiJoints: joints.list.map((j) => j.at), ...jointSettings() });
  toast("Joints rebuilt. Undo goes back");
});
$("#jointsAuto").onclick = guard(async () => { await rebuildJoints({ flexi: true, flexiJoints: null, ...jointSettings() }); toast("Joints placed again from the body's shape. Undo goes back"); });
$("#jointsOff").onclick = guard(async () => { await rebuildJoints({ flexi: false }); toast("Joints removed. Undo brings them back"); });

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
/** Is the form editing the open model? Only when one is open and the form shows its type. */
const editing = () => !!(state.project && state.version && state.project.kind === state.kind);
function showEditMode() {
  const on = editing();
  $("#editNote").hidden = !on;
  if (on) $("#editName").textContent = `${state.project.name} v${state.version.n}`;
  $("#formTitle").textContent = on ? "Edit model" : "New model";
  $("#saveNewBtn").hidden = !on;
  $("#name").placeholder = on ? `Name for a new copy: ${state.project.name} (copy)` : "Picked for you if empty";
  if (state.kind !== "sculpt") $("#createText").textContent = on ? "Update this model" : "Generate";
  else updateEngine();
}
/** Opening a model fills the form with its settings, so the form edits it. */
function loadIntoForm(project, v) {
  setKind(project.kind);
  const p = v.params || {};
  const set = (id, val) => { if (val === undefined || val === null) return; const e = $(id); if (e.type === "checkbox") e.checked = !!val; else e.value = String(val); };
  state.pics.length = 0; showPics(state.pics, $("#picList")); // its own picture is kept on the PC; dropping one replaces it
  $("#name").value = ""; delete $("#name").dataset.auto;
  $("#bOut").replaceChildren(); $("#bUndo").hidden = true;
  if (project.kind === "design") $("#prompt").value = v.prompt || "";
  if (project.kind === "art") {
    $("#prompt").value = "";
    set("#widthMm", p.widthMm); set("#backing", p.backing); set("#style", p.style); set("#colors", p.colors); set("#artNozzle", v.nozzle || p.nozzle || "0.4"); set("#marginMm", p.marginMm);
    set("#baseMm", p.baseMm); set("#colorMm", p.colorMm); set("#removeBackground", p.removeBackground); $("#faceDown").checked = !!p.faceDown;
    $('#style option[value="custom"]').hidden = p.style !== "custom"; state.formHeights = p.style === "custom" ? p.heights : null;
    setMagnet(+(p.magnetDia || 0), p.magnetDepth); set("#magnetCount", String(p.magnetCount || 1));
    set("#hang", p.holeDia > 0 ? p.hang || "inside" : "none"); if (p.holeDia > 0) set("#holeDia", p.holeDia); set("#holeX", p.holeX || 0);
    $("#beltKey").checked = !!p.beltKey;
    showHang(); widthHint(); showThick();
  }
  if (project.kind === "belt") {
    set("#beltLength", p.lengthMm); set("#beltSides", p.sidePlates); set("#beltCW", p.centerWidth); set("#beltCH", p.centerHeight);
    set("#beltShape", p.centerShape); set("#beltHinge", p.hinge); set("#beltArt", p.art); set("#beltColor", (p.color || "#111111").toLowerCase());
    set("#beltSideH", p.sideHeight); set("#beltEndH", p.endHeight); set("#beltSweep", p.sweep); set("#beltScallop", p.scallop); set("#beltT", p.thickness); set("#beltStrap", p.strapMm);
    set("#beltTheme", p.theme || ""); set("#beltSides2", p.artSides || "same"); set("#beltArtNozzle", p.artNozzle || "0.4"); set("#beltBuild", p.build || "all"); set("#beltHold", p.artHold || "glue"); set("#beltMags", String((p.artMagnets || 2) >= 3 ? 4 : 2)); showBeltMags();
    for (const k of Object.keys(beltPieces)) delete beltPieces[k];
    for (const [slot, q] of Object.entries(p.pieces || {})) beltPieces[slot] = { idea: q.idea || "", widthMm: q.widthMm || "", style: q.style || "auto" };
    for (const k of Object.keys(beltArt)) delete beltArt[k];
    drawBeltSlots();
    if (p.pictures?.length) api(`projects/${project.id}/v/${v.n}/art`).then((thumbs) => {
      if (state.version !== v) return;
      for (const [slot, url] of Object.entries(thumbs)) beltArt[slot] ||= { url, kept: true };
      drawBeltSlots();
    }).catch(() => {});
  }
  if (project.kind === "sculpt") {
    set("#heightMm", p.heightMm); set("#baseCutMm", p.baseCutMm); set("#sizeBy", p.sizeBy || "height");
    if (p.colors > 1) { set("#color", true); set("#figColors", Math.max(2, p.colors)); } else set("#color", false);
    if (v.engine && (state.settings?.engines?.[v.engine] || v.engine === "import")) set("#engine", v.engine);
    updateEngine();
  }
  showEditMode();
}
function showHang() { for (const e of document.querySelectorAll(".hangOpt")) e.style.visibility = $("#hang").value === "none" ? "hidden" : ""; }
function showThick() { const t = +$("#baseMm").value + +$("#colorMm").value; $("#thickNote").textContent = t ? `Total thickness ${+t.toFixed(1)} mm: the base plus the color layer${$("#magnetChoice").value !== "none" ? " (a magnet may make the base thicker)" : ""}.` : ""; }
$("#hang").onchange = showHang;
$("#baseMm").oninput = $("#colorMm").oninput = showThick;

/** The job the form describes. asNew: a separate new model even while editing one. */
async function formJob(asNew) {
  const kind = state.kind, edit = editing() && !asNew, from = editing() ? { projectId: state.project.id, n: state.version.n } : null;
  const job = { name: $("#name").value || (asNew && from ? `${state.project.name} (copy)` : ""), ...(edit && { update: true, ...from }) };
  if (kind === "design") {
    if (!$("#prompt").value.trim() && !state.pics.length) throw new Error("Describe it or add a picture");
    Object.assign(job, { mode: "cad", prompt: [$("#prompt").value.trim(), +$("#bSize").value ? `Overall size about ${+$("#bSize").value} mm.` : "", +$("#bColors").value === 1 ? "Use one color." : +$("#bColors").value ? `Use at most ${+$("#bColors").value} colors, and fewer if the object does not need them.` : ""].filter(Boolean).join("\n"), model: $("#model").value, reviews: +$("#reviews").value, glue: $("#glue").checked,
      images: await Promise.all(state.pics.map((p) => asImage(p.file))) });
  }
  if (kind === "art") {
    if (!state.pics.length && !from) throw new Error("Choose a picture");
    const v = (id) => $(id).value, file = state.pics[0]?.file;
    let image = null, images = [];
    if (file) {
      // Full detail (up to 2048 px), sent as PNG: a quarter of the raw pixels' size over the phone link.
      image = { png: (await fileToCanvas(file, 2048)).toDataURL("image/png").split(",")[1] };
      if ($("#prompt").value.trim()) images = [await asImage(file, 800)];
    }
    Object.assign(job, {
      mode: "relief", prompt: "", model: $("#model").value, images, ...(!file && from && { from }),
      relief: {
        ...(image && { image }),
        widthMm: v("#widthMm"), backing: v("#backing"), style: v("#style"), marginMm: v("#marginMm"), baseMm: v("#baseMm"), colorMm: v("#colorMm"),
        magnetDia: v("#magnetDia"), magnetDepth: v("#magnetDepth"), magnetCount: v("#magnetCount"), colors: v("#colors"), nozzle: v("#artNozzle"), removeBackground: $("#removeBackground").checked, faceDown: $("#faceDown").checked, beltKey: $("#beltKey").checked,
        ...(v("#style") === "custom" && state.formHeights && { heights: state.formHeights }),
        holeDia: v("#hang") === "none" ? 0 : v("#holeDia"), hang: v("#hang") === "inside" ? "inside" : "tab", holeX: v("#holeX"),
      },
    });
    job.name ||= file ? niceName(file.name, `Raised art ${v("#widthMm")} mm`) : "";
  }
  if (kind === "belt") {
    const v = (id) => +$(id).value;
    Object.assign(job, { mode: "belt", belt: {
      lengthMm: v("#beltLength"), sidePlates: v("#beltSides"), centerWidth: v("#beltCW"), centerHeight: v("#beltCH"), centerShape: $("#beltShape").value,
      hinge: $("#beltHinge").value, art: $("#beltArt").value, color: $("#beltColor").value, sideHeight: v("#beltSideH"), endHeight: v("#beltEndH"),
      sweep: v("#beltSweep"), scallop: v("#beltScallop"), thickness: v("#beltT"), strapMm: v("#beltStrap"),
      theme: $("#beltTheme").value, palette: [], artSides: $("#beltSides2").value, artNozzle: $("#beltArtNozzle").value, build: $("#beltBuild").value, artHold: $("#beltHold").value, artMagnets: +$("#beltMags").value,
      pieces: Object.fromEntries(beltSlots().map((slot) => { const p = beltPieces[slot] || {}; return [slot, { idea: p.idea || "", widthMm: +p.widthMm || 0, style: p.style || "auto" }]; })),
    } });
    // New pictures go up (made smaller, as raised art does); a removed one is null; kept ones stay on the PC.
    job.beltArt = {};
    for (const [slot, a] of Object.entries(beltArt)) {
      if (!a) continue;
      if (a.removed) job.beltArt[slot] = null;
      // Up to 2048 px, the size Gemini makes: belt art is traced at full detail. Sent as PNG (flat art packs small).
      else if (a.file) job.beltArt[slot] = { png: (await fileToCanvas(a.file, 2048)).toDataURL("image/png").split(",")[1] };
    }
    if (!edit) job.from = from; // Save as new model keeps the open belt's pictures
    job.name ||= `Belt ${v("#beltLength")} mm`;
  }
  if (kind === "sculpt") {
    const engine = $("#engine").value;
    const color = engine !== "import" && $("#color").checked;
    const params = { heightMm: $("#heightMm").value, sizeBy: $("#sizeBy").value, baseCutMm: $("#baseCutMm").value, colors: engine === "import" ? 4 : color ? +$("#figColors").value : 1,
      ...(state.recipe === "flexi" && { flexi: true }) };
    // Editing a figure without new photos only changes its settings: free, rebuilt from the shape it has.
    if (from && !state.pics.length && engine !== "import") return { tuneOnly: true, params, asNew, from };
    const sculpt = { engine, color, perPhoto: $("#perPhoto").checked && !edit, params };
    if (engine === "import") {
      const f = $("#modelFile").files[0];
      if (!f) throw new Error("Choose the model file");
      sculpt.file = { name: f.name, data: base64(new Uint8Array(await f.arrayBuffer())) };
      job.name ||= niceName(f.name, `Figure ${$("#heightMm").value} mm`);
    } else if (!state.pics.length) throw new Error("Add at least one photo");
    Object.assign(job, { mode: "sculpt", sculpt, images: await Promise.all(state.pics.map(async (p) => ({ ...(await asImage(p.file, 1024)), ...(p.view && { view: p.view }) }))) });
    job.name ||= niceName(state.pics[0]?.file.name || "", `Figure ${$("#heightMm").value} mm`);
  }
  return job;
}
async function submitForm(asNew) {
  const job = await formJob(asNew);
  let done;
  if (job.tuneOnly) {
    // A figure's settings: change this one in place, or duplicate it first for a separate copy.
    let { projectId, n } = job.from;
    if (job.asNew) ({ projectId, n } = await api(`projects/${projectId}/v/${n}/duplicate`, "POST", { name: $("#name").value || `${state.project.name} (copy)` }));
    done = await run({ mode: "tune", projectId, n, changes: job.params });
  } else {
    if (!job.update) { $("#name").value = ""; delete $("#name").dataset.auto; } // the name belongs to the new model only
    done = await run(job);
  }
  const flexiNew = state.recipe === "flexi" && !job.update;
  await openProject(done.projectId, done.n, guided() ? (flexiNew ? "joints" : "overview") : undefined);
  toast(job.update || (job.tuneOnly && !job.asNew) ? "Updated. Undo goes back" : flexiNew ? "Made with joints: check them on the model" : "Saved as a new model");
}
$("#createForm").onsubmit = guard(async (event) => { event.preventDefault(); await submitForm(false); });
$("#saveNewBtn").onclick = guard(() => submitForm(true));

$("#sendBtn").onclick = guard(async () => {
  const message = $("#chatInput").value.trim();
  if (!message) throw new Error("Write a message first");
  const { project, version } = state;
  const images = await Promise.all(state.chatPics.map((p) => asImage(p.file)));
  $("#chat").append(el("div", { className: "msg user pending" }, el("div", { className: "who", textContent: "You" }), el("div", { textContent: message })));
  $("#chat").scrollTop = $("#chat").scrollHeight;
  $("#chatInput").value = "";
  try {
    const done = await run({ mode: "chat", projectId: project.id, n: version.n, message, images, model: $("#model").value, reviews: +$("#reviews").value });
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
$("#dupBtn").onclick = guard(async () => {
  const name = prompt("Name for the new model (a separate copy of this version)", `${state.project.name} (copy)`);
  if (!name) return;
  const r = await api(`projects/${state.project.id}/v/${state.version.n}/duplicate`, "POST", { name });
  await openProject(r.projectId, r.n);
  toast("Duplicated: changes here won't touch the original");
});
$("#reuseBtn").onclick = () => {
  // A fresh design from this one's words: edit them, then Generate makes a new model.
  const v = state.version, name = state.project.name;
  state.project = null;
  guard(showVersion)(null);
  setKind("design");
  $("#prompt").value = v.prompt || "";
  $("#name").value = `${name} v2`; delete $("#name").dataset.auto;
  if (v.layout === "plates" && v.pieces > 1) $("#glue").checked = /glue/i.test(v.summary || "");
  $("#prompt").focus();
  toast("Prompt in the form: change what you like, then Generate");
};
$("#deleteVersionBtn").onclick = guard(async () => {
  const { project, version } = state;
  const last = project.versions.length === 1;
  if (!confirm(last ? `v${version.n} is the only version; this deletes "${project.name}". Continue?` : `Delete v${version.n}?`)) return;
  await api(`projects/${project.id}/v/${version.n}`, "DELETE");
  if (last) { state.project = null; await showVersion(null); await loadLibrary(); }
  else await openProject(project.id);
});
$("#cancelBtn").onclick = guard(() => state.job && api(`jobs/${state.job}`, "DELETE"));
$("#closeBtn").onclick = () => $("#newBtn").click();
// Slicer view: Bambu Studio's toolpaths over the 3D view. It stays open while the same model is rebuilt.
const slicer = createSlicerView($("#slicer"));
function showSlicer(on) {
  $("#slicerBtn").classList.toggle("on", on);
  $("#slicerText").textContent = on ? "3D view" : "Slicer view";
  $("#slicerBtn").firstChild.textContent = on ? "view_in_ar" : "print";
  if (!on) return slicer.close();
  const v = state.version, id = state.project.id;
  slicer.show(id, v.n, async (force) => {
    if (!force && (await api(`projects/${id}/v/${v.n}/slice`))?.sliced) return; // already sliced: its toolpaths are there
    const s = await api(`projects/${id}/v/${v.n}/slice`, "POST", {});
    if (state.version === v) showPrint(s);
  });
}
$("#slicerBtn").onclick = () => showSlicer(!slicer.open);
/** Unsent work on the form: words or pictures for a model that has not been made yet. A model that was built is
 *  already saved, and a model open for viewing has nothing pending. */
function formDirty() {
  if (state.job || (state.version && state.mode !== "redo")) return false; // a running build saves itself
  const pics = Object.values(state.picsByKind).some((l) => l.length) || state.pics.length;
  return !!(pics || $("#name").value.trim() || $("#prompt").value.trim());
}
const confirmDiscard = () => !formDirty() || confirm(state.mode === "redo" ? "Discard the changes on the form? The model stays as it is." : "Discard what's on the form? Nothing has been made from it yet.");
/** Clears the form and closes the open model (already saved). */
async function resetForm() {
  setAsk(false);
  $("#createForm").reset();
  for (const list of Object.values(state.picsByKind)) list.length = 0;
  state.pics.length = 0;
  showPics(state.pics, $("#picList"));
  state.project = null; state.recipe = null; state.stage = null;
  await showVersion(null);
  await loadSettings();
  applyDefaults();
}
$("#newBtn").onclick = guard(async () => {
  if (!confirmDiscard()) return;
  if (guided()) { await resetForm(); return setTab("new"); }
  $("#createForm").reset();
  for (const list of Object.values(state.picsByKind)) list.length = 0;
  state.pics.length = 0;
  showPics(state.pics, $("#picList"));
  state.project = null;
  await showVersion(null);
  await loadLibrary();
  await loadSettings();
  applyDefaults();
  setKind(state.kind);
  setTab("create");
  if (phone()) $("#createForm").scrollIntoView({ behavior: "smooth" });
});
$("#kinds").onclick = (e) => { const b = e.target.closest("[data-kind]"); if (b) setKind(b.dataset.kind); };
$("#engine").onchange = $("#perPhoto").onchange = $("#color").onchange = updateEngine;
$("#printResult").onchange = guard(() => rate({ printResult: $("#printResult").value }));
$("#notes").onchange = guard(() => rate({ notes: $("#notes").value }));
/** Bambu Studio's own numbers for this version, once it has been sliced. */
function showPrint(s) {
  state.slice = s;
  if (state.version) drawOverview(state.version);
  $("#sliceText").textContent = s?.seconds ? "Slice again" : "Check print time";
  if (!s?.seconds) { $("#printInfo").textContent = "Print time, color changes and filament come from Bambu Studio's own slicer."; return; }
  const color = (s.plates > 1 ? ` · ${s.plates} plates` : "") + (s.changes ? ` · ${s.changes} color changes (${hm(s.colorSeconds)} of it)` : " · no color changes");
  $("#printInfo").replaceChildren(el("b", { textContent: `${hm(s.seconds)}` }), `${color} · ${s.grams.toFixed(0)} g filament (${s.modelGrams.toFixed(1)} g in the model)`,
    ...(s.warnings?.length ? [el("br"), el("span", { className: "warn", textContent: s.warnings.join("; ") })] : []));
}
async function slice(v, quiet = false) {
  const btn = $("#sliceBtn"), id = state.project.id;
  btn.disabled = true; $("#sliceText").textContent = "Slicing…";
  if (state.version === v) $("#printInfo").textContent = "Getting print time and filament from Bambu Studio…";
  try { const s = await api(`projects/${id}/v/${v.n}/slice`, "POST", {}); if (state.version === v) showPrint(s); }
  catch (e) { if (state.version === v) showPrint(null); if (!quiet) throw e; }
  finally { if (state.version === v) { btn.disabled = false; $("#sliceText").textContent = "Slice again"; } }
}
$("#sliceBtn").onclick = guard(() => slice(state.version));
$("#sendBtn2").onclick = guard(async () => {
  if (!state.settings?.bambuConnect) throw new Error("Install Bambu Connect on the PC first (bambulab.com/en/download/bambu-connect). It is Bambu's own way for other apps to send prints");
  const btn = $("#sendBtn2");
  btn.disabled = true; btn.lastChild.textContent = " Preparing…";
  try { await api(`projects/${state.project.id}/v/${state.version.n}/send`, "POST", {}); toast("Opened in Bambu Connect on the PC: choose the printer and press Send"); }
  finally { btn.disabled = false; btn.lastChild.textContent = " Send to printer"; }
});
$("#openBtn").onclick = guard(async () => { await api(`projects/${state.project.id}/v/${state.version.n}/open`, "POST", {}); toast("Opening in Bambu Studio…"); });
$("#renameBtn").onclick = guard(async () => {
  const name = prompt("Model name", state.project.name);
  if (!name) return;
  await api(`projects/${state.project.id}`, "PUT", { name });
  await openProject(state.project.id, state.version.n);
});
$("#deleteBtn").onclick = guard(() => deleteProject(state.project));
// ---------- tabs ----------
function setTab(name) {
  if (name === "new" && !guided()) name = "create";
  for (const t of document.querySelectorAll(".tab")) t.classList.toggle("on", t.id === `tab-${name}`);
  localStorage.tab = name;
  markTabs();
  if (name !== "create") setAsk(false);
  if (name === "new") drawRecipes();
  if (name === "activity") guard(loadActivity)();
  if (name === "settings") fillSettings();
  if (name === "library") drawLibrary();
}
/** Create is lit only while making a new model; viewing or editing a saved one lights no tab. */
/** New is lit while making a new model; viewing or editing a saved one lights no tab. */
function markTabs() {
  const name = localStorage.tab, lit = name === "create" ? (state.version ? null : "new") : name;
  for (const b of document.querySelectorAll("#tabs [data-tab]")) b.classList.toggle("on", b.dataset.tab === lit);
}
// New always starts a new model (asking first if the form has unsent work); the open model is saved already.
$("#tabs").onclick = guard(async (e) => {
  const b = e.target.closest("[data-tab]");
  if (!b) return;
  if (b.dataset.tab !== "new") return setTab(b.dataset.tab);
  if (!confirmDiscard()) return;
  if (!guided()) return $("#newBtn").click();
  await resetForm();
  setTab("new");
});
// ---------- guided or classic ----------
function applyView(view) {
  const g = view !== "classic";
  document.body.classList.toggle("guided", g);
  document.body.classList.toggle("classic", !g);
  $("#viewToggleText").textContent = g ? "Classic view" : "Guided view";
  localStorage.view = g ? "guided" : "classic";
  setAsk(false);
  if (state.version) { if (g) setStage(state.stage && !isFormStage(state.stage) ? state.stage : "overview"); else setMode("view"); }
  else if (g) { if (localStorage.tab === "create") setStage(state.stage || formStages(state.kind)[0]); }
  else { setMode("new"); if (localStorage.tab === "new") setTab("create"); }
  if (joints.v) drawJoints();
}
applyView(localStorage.view || "guided");
$("#viewToggle").onclick = guard(async () => {
  const view = guided() ? "classic" : "guided";
  applyView(view);
  await api("settings", "PUT", { defaults: { view } }).catch(() => {});
  toast(view === "classic" ? "Classic view: the form and the model's panels side by side" : "Guided view: one step at a time");
});

// ---------- info popups: what each choice does ----------
const H = (tag, text) => el(tag, { textContent: text });
const list = (...items) => el("ul", {}, ...items.map((t) => H("li", t)));
const INFO = {
  kinds: ["The four types, and where colors come from", () => [
    H("h3", "Design"),
    H("p", "Claude writes a CAD script from your words and pictures, and the app builds it into exact shapes: stands, holders, boxes, signs, ornaments, parts. Claude gives each part its color in the script, so the colors are part of the design."),
    list("Best for exact sizes, fits and anything functional", "Multi-piece designs and glue-together pieces work here only", "Change it with Edit: ask Claude, or change its Settings (free, no AI)"),
    H("h3", "Raised art"),
    H("p", "No AI makes the shape. The app reduces your picture to up to 4 solid colors and stacks them as layers on a base, cut to the shape you pick. If you type a description, Claude only sets the options for you."),
    list("Best for badges, magnets, keychains, coins, coasters", "Colors come from your picture; bold flat art works best"),
    H("h3", "Figure"),
    H("p", "An image-to-3D service on fal.ai sculpts the shape from your photos (paid, a few cents to $2). With “Color it” on, the service also returns the model's colors as a texture, and the app turns that texture into up to 4 solid filament colors painted onto the shape. With it off, the figure is one color."),
    list("Best for animals, characters, organic shapes", "Comes back as one solid piece: glue-together pieces aren't available for figures"),
    H("h3", "Belt"),
    H("p", "No AI: the app builds a championship belt from your measurements. Flat plates joined by hinges on 1.75 mm filament pins, with a key in each plate for an art piece you make as Raised art and glue on. One color; the art brings the color."),
  ]],
  belt: ["How the belt goes together", () => [
    list("Plates print flat at 0.4 mm, spread over as few build plates as they fit on. No supports",
      "Hinges: knuckles alternate between neighbouring plates. Snug (2.0 mm holes) turns well and holds its shape; Looser (2.15 mm) swings and drapes over a shoulder. Both came from your hinge test",
      "Pins: cut 1.75 mm filament to the lengths in the checks, line up the knuckles and push each pin in from the belt's bottom edge. The top of every hole is closed, so pins can't drop out when it's worn or hung",
      "Art: make each piece as Raised art (or Sculpted) with Belt key pocket on, at any size, even bigger than its plate. The pocket drops over the plate's key, centred and the right way up (the key is wider at the bottom). Glue it. Small detailed pieces print best with the 0.2 mm nozzle",
      "Strap slots in the end plates take a strap to wear it or hang it"),
  ]],
  models: ["Claude models", () => [
    H("p", "Both run on your Claude plan through Claude Code on this PC, so there's no per-model charge. Both read up to 4 pictures."),
    infoTable(["", "Opus", "Sonnet"], [
      ["Good at", "Tricky geometry, fits between parts, multi-piece and glue-together designs, long detailed prompts", "Simple shapes, quick tries, small changes in chat"],
      ["Speed", "Slower", "Faster"],
      ["Plan usage", "Uses more of your plan's limits", "Uses less"],
    ]),
    H("p", "The ✨ prompt button uses Claude Haiku, a small fast model, only to write prompts."),
  ]],
  reviews: ["Render reviews", () => [
    H("p", "After building the model, Claude looks at a four-view render of it, along with the app's print checks (size, thin walls, floating parts, color changes), and fixes what it finds. Each round is one more look and fix."),
    list("0: off, fastest. Fine for simple shapes", "1–2: catches most problems (2 is the default)", "3–4: for complex or multi-piece designs; each round adds about a minute"),
    H("p", "Chat changes use up to 2 rounds."),
  ]],
  maxColors: ["Max colors", () => [
    H("p", "The most filament colors Claude may use (the AMS holds 4). It's a limit, not a target: Claude uses fewer when the object doesn't need color, and a functional part is often best in one color."),
    list("Up to 4 (as needed): Claude decides", "Up to 3 or 2: never more than that", "1 color: always one color"),
    H("p", "Fewer colors print faster and waste less filament, because every color change purges some plastic."),
  ]],
  glue: ["Glue-together pieces", () => [
    H("p", "Instead of printing all colors at once, each color becomes its own piece. The pieces print one plate per color, with no color changes, so prints are faster and waste less. Then you glue them."),
    list("Claude adds snug joints: pegs 3–5 mm, sockets 0.1 mm wider per side and 0.5 mm deeper, two pegs or a non-round peg so nothing spins", "Inlays (a star, letters) drop into a recess 0.5–1 mm deep with 0.1 mm clearance", "Use a drop of super glue (CA)"),
    H("p", "Design only. Raised art and figures print as one piece."),
  ]],
  layout: ["Together or one plate per color", () => [
    list("Together: all pieces print at once and the printer changes color as it goes. One print, but slower and more purge waste. Pieces that don't all fit one plate (a big frame with its back and stand) are packed onto as few plates as it takes, turned if that fits better", "One plate per color: pieces of the same color print together on their own plate, with no color changes at all. Several short prints, usually less time and filament in total"),
    H("p", "Check print time shows Bambu Studio's own numbers for whichever you pick. The default is in Settings."),
  ]],
  nozzle: ["0.4 or 0.2 mm nozzle", () => [
    H("p", "Pick the nozzle that is on the printer. The project then uses Bambu Studio's own settings for it, and the printer refuses a mismatch, so swap the nozzle (and set it on the printer) first."),
    list("0.4 mm: the standard. 0.2 mm layers; strong, and fast enough for big pieces like belt plates and plaques", "0.2 mm: fine detail. 0.1 mm layers and thinner lines, so small lettering, faces and logos come out much sharper. About 3–4 times slower, so best for small pieces"),
    H("p", "Each model keeps its own choice. New models use the default in Settings."),
  ]],
  magnet: ["Magnet pockets", () => {
    const m = mine();
    return [H("p", `Round pockets in the back, for any shape (a disc, a rectangle, an outline like a state). They sit in a tidy row, grid or ring when one fits, and are spaced so the gap to the edge matches the gap between them, clear of any hang hole: 3 mm of plastic around each when there is room, never under 1.5 mm. 2 or more keep a bigger piece from turning. For your magnets (${m.dia} × ${m.thick} mm) it's ${(m.dia + (state.settings.magnetGap ?? 0.5)).toFixed(1)} mm wide and ${(m.thick + 0.2).toFixed(1)} mm deep, so the magnet sits flush with room for a drop of glue. A pocket never goes through: the base is made thicker when needed so at least 1 mm of plastic covers the magnet.`),
      H("p", "Change your magnet size in Settings, or pick Other size for a one-off.")];
  }],
  hang: ["Hang loops and holes", () => [
    list("Loop on top: a rounded tab sticks out above the shape with the hole in it, so the art isn't cut. Best for ornaments", "Hole inside: punched through the shape near the top, inside the border. Best for keychains with a wide border"),
    list("Hole size: 4 mm takes a keyring; 5 mm an ornament hook or ribbon. The ring around it is 2.5 mm wide", "Position: drag the green ring on the 3D view, or type it: 0 is centered, negative moves it left, positive right (mm)"),
    H("p", "On an open model, press Edit and change both in Settings: it rebuilds in seconds, free."),
  ]],
  figColor: ["Figure colors", () => [
    H("p", "The 3D service returns the model's colors as a texture. The app reduces it to the number of colors you pick and paints those onto the shape as separate filament colors. You can change the number of colors later, free, in Edit → Settings."),
    H("p", "Color figures print much slower than one color, because the printer changes color on most layers."),
  ]],
  tiers: ["Figure quality tiers", () => {
    const e = state.settings?.engines || {};
    return [
      infoTable(["Tier", "Price", "Color", "Photos", "Best for"], [
        ...Object.values(e).map((t) => [t.label, `$${t.price.toFixed(2)}${t.extraViews ? ` (+$${t.extraViews.toFixed(2)} with extra views)` : ""}`, t.colorInfo || "", t.photos || "", t.bestFor || ""]),
        ["Your own file", "Free", "From the file", "None (pictures kept for Claude)", "A GLB, OBJ or STL you already have"],
      ]),
      H("p", "Prices are fal.ai's list prices. Every tier returns one solid shape that the app makes printable (watertight, flat base, your height)."),
    ];
  }],
};
function infoTable(head, rows) {
  return el("table", {}, el("thead", {}, el("tr", {}, ...head.map((h) => H("th", h)))), el("tbody", {}, ...rows.map((r) => el("tr", {}, ...r.map((c, i) => el(i ? "td" : "th", { textContent: c }))))));
}
function showInfo(title, body) {
  $("#infoTitle").textContent = title;
  $("#infoBody").replaceChildren(...body);
  $("#info").showModal();
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-info]");
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  const [title, body] = INFO[b.dataset.info];
  showInfo(title, body());
});
$("#infoClose").onclick = () => $("#info").close();
$("#info").addEventListener("click", (e) => { if (e.target === $("#info")) $("#info").close(); }); // click outside closes

// ---------- drag and drop ----------
dropTarget($("#drop"), async (files) => {
  if (state.kind === "art") state.pics.length = 0;
  await addPics(state.pics, state.kind === "art" ? files.slice(0, 1) : files, MAX_PICS[state.kind], $("#picList"));
});
dropTarget($("#chatInput"), (files) => addPics(state.chatPics, files, 4, $("#chatPics")));

// ---------- settings ----------
let myStyles = [];
function drawMyStyles() {
  $("#myStyles").replaceChildren(...myStyles.map((st, i) => el("div", { className: "styleRow" },
    el("input", { value: st.name, maxLength: 40, oninput: (e) => (myStyles[i].name = e.target.value) }),
    el("input", { value: st.text, maxLength: 500, oninput: (e) => (myStyles[i].text = e.target.value) }),
    el("button", { type: "button", className: "danger", title: "Remove this style", onclick: () => { myStyles.splice(i, 1); drawMyStyles(); } }, icon("delete")))));
  if (!myStyles.length) $("#myStyles").append(el("p", { className: "muted", textContent: "None yet. Built in: " + allStyles([]).map(([n]) => n).join(", ") + "." }));
}
$("#addStyle").onclick = () => {
  const name = $("#newStyleName").value.trim(), text = $("#newStyleText").value.trim();
  if (!name || !text) return toast("Give the style a name and describe the look");
  myStyles.push({ name, text }); $("#newStyleName").value = $("#newStyleText").value = ""; drawMyStyles();
  toast("Added. Save settings to keep it");
};
$("#resetTemplate").onclick = () => { $("#pictureRules").value = state.settings.pictureRulesDefault; toast("The app's rules are back. Save settings to keep them"); };
function fillSettings() {
  const s = state.settings;
  if (!s) return;
  myStyles = (s.artStyles || []).map((x) => ({ ...x })); drawMyStyles();
  $("#pictureRules").value = s.pictureRules;
  $("#rulesState").textContent = s.pictureRulesMine ? "Your own version (data/picture-prompt.md)." : "The app's rules (prompts/picture.md).";
  for (const e of document.querySelectorAll("[data-def]")) {
    const v = s.defaults[e.dataset.def];
    if (e.type === "checkbox") e.checked = !!v; else e.value = String(v);
  }
  $("#magDia").value = mine().dia; $("#magThick").value = mine().thick;
  $("#bambuPath").value = s.bambuPath;
  $("#connectState").textContent = s.bambuConnect ? "Bambu Connect is installed: Send to printer works." : "Bambu Connect isn't installed, so Send to printer won't work. Open in Bambu Studio still does.";
  showKey(false);
}
function showKey(entering) {
  const s = state.settings;
  $("#falState").textContent = s.fal ? `Connected · key ending ${s.falHint}${s.falFromEnv ? " (from the FAL_KEY environment variable)" : ""}` : "Not connected";
  $("#falReplace").textContent = entering ? "Cancel" : s.fal ? "Replace" : "Add key";
  $("#falRemove").hidden = !s.fal || s.falFromEnv || entering;
  $("#falEntry").hidden = !entering;
  $("#falKey").value = "";
  if (entering) $("#falKey").focus();
}
$("#falReplace").onclick = () => showKey($("#falEntry").hidden);
$("#falRemove").onclick = guard(async () => {
  if (!confirm("Remove the saved fal.ai key? Figures won't work until you add one again.")) return;
  await api("settings", "PUT", { falKey: "-" });
  await loadSettings(); fillSettings(); toast("fal.ai key removed");
});
$("#settingsForm").onsubmit = guard(async (e) => {
  e.preventDefault();
  const defaults = {};
  for (const el of document.querySelectorAll("[data-def]")) defaults[el.dataset.def] = el.type === "checkbox" ? el.checked : "bool" in el.dataset ? el.value === "true" : "num" in el.dataset ? +el.value : el.value;
  const key = $("#falKey").value.trim();

  await api("settings", "PUT", { bambuPath: $("#bambuPath").value, magnet: { dia: +$("#magDia").value, thick: +$("#magThick").value }, defaults, artStyles: myStyles, pictureRules: $("#pictureRules").value, ...(key && { falKey: key }) });
  await loadSettings();
  if (!state.project) applyDefaults(); // a form already in use keeps what's typed
  fillSettings();
  if (guided() !== (state.settings.defaults.view !== "classic")) applyView(state.settings.defaults.view);
  toast(key ? "Settings saved · fal.ai connected" : "Settings saved");
});
$("#resetDefaults").onclick = guard(async () => {
  if (!confirm("Put all form defaults back to the app's own? Your magnets, printer path and keys stay.")) return;
  const app = { model: "opus", reviews: 2, maxColors: 0, glue: false, layout: "together", artWidth: 80, artStyle: "Traditional tattoo", artShape: "outline", artColors: 3, artMagnet: false, artMagnetCount: 1, artHang: "none", artHole: 5, artTop: "flat", artFaceDown: false, engine: "draft", figHeight: 80, figColor: false, figColors: 3, nozzle: "0.4" };
  await api("settings", "PUT", { defaults: app });
  await loadSettings(); applyDefaults(); fillSettings(); toast("Defaults reset");
});

// ---------- activity ----------
const act = { entries: [], balance: null };
const MODE = { cad: "New design", chat: "Chat change", relief: "Raised art", sculpt: "Figure", script: "Edited script", tune: "Adjust", assist: "Prompt builder" };
const dur = (ms) => (ms == null ? "" : ms < 60000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.floor(ms / 60000)} m ${Math.round((ms % 60000) / 1000)} s`);
const money = (n) => `$${(n || 0).toFixed(2)}`;
function serviceOf(e) {
  if (e.service === "fal.ai") return ["payments", `fal.ai · ${state.settings?.engines?.[e.engine]?.label || e.engine || ""}${e.color ? " · color" : ""}`];
  if (e.service === "Claude") return ["smart_toy", `Claude ${({ opus: "Opus", sonnet: "Sonnet", haiku: "Haiku" })[e.model] || e.model || ""}${e.reviews ? ` · ${e.reviews} review${e.reviews > 1 ? "s" : ""}` : ""}`];
  return ["print", "This PC"];
}
async function loadActivity() {
  const r = await api("activity");
  Object.assign(act, r);
  drawActivity();
}
function drawActivity() {
  const f = $("#actFilter").value, now = new Date(), month = (e) => { const d = new Date(e.at); return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear(); };
  const all = act.entries, paid = all.filter((e) => e.cost > 0);
  const stat = (k, i, v, sub) => el("div", { className: "stat" }, el("div", { className: "k" }, icon(i), k), el("div", { className: "v", textContent: v }), el("div", { className: "s", textContent: sub }));
  $("#actStats").replaceChildren(
    stat("fal.ai balance", "payments", act.balance == null ? "—" : money(act.balance), act.balance == null ? (state.settings?.fal ? "fal didn't answer" : "No key yet") : "What fal reports now"),
    stat("Spent this month", "receipt_long", money(paid.filter(month).reduce((t, e) => t + e.cost, 0)), `${paid.filter(month).length} paid run${paid.filter(month).length === 1 ? "" : "s"}`),
    stat("Spent in total", "receipt_long", money(paid.reduce((t, e) => t + e.cost, 0)), `${paid.length} paid run${paid.length === 1 ? "" : "s"}, list prices`),
    stat("Claude calls this month", "smart_toy", String(all.filter((e) => e.service === "Claude" && month(e)).length), "On your Claude plan"),
  );
  const shown = all.filter((e) => !f || (f === "paid" ? e.cost > 0 : f === "claude" ? e.service === "Claude" : f === "local" ? e.service === "This PC" : e.status !== "ok"));
  $("#actEmpty").hidden = shown.length > 0;
  const STATUS = { ok: ["check_circle", "Done"], failed: ["error", "Failed"], cancelled: ["close", "Cancelled"] };
  $("#actTable tbody").replaceChildren(...shown.map((e) => {
    const [si, sv] = serviceOf(e), [ri, rt] = STATUS[e.status] || ["help", e.status];
    const d = new Date(e.at);
    return el("tr", { onclick: () => activityDetails(e), title: "Details" },
      el("td", { className: "when" }, H("div", d.toLocaleDateString(undefined, { month: "short", day: "numeric" })), el("div", { className: "sub", textContent: d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) })),
      el("td", {}, H("div", MODE[e.mode] || e.mode), ...(e.kind ? [el("div", { className: "sub", textContent: KIND_NAME[e.kind] || e.kind })] : [])),
      el("td", {}, e.name || el("span", { className: "muted", textContent: "—" })),
      el("td", {}, el("span", { className: "svc" }, icon(si), sv)),
      el("td", { className: "num", textContent: dur(e.ms) }),
      el("td", { className: `num ${e.cost > 0 ? "paid" : "muted"}`, textContent: e.cost > 0 ? money(e.cost) : e.service === "Claude" ? "plan" : "free" }),
      el("td", {}, el("span", { className: `badge ${e.status}` }, icon(ri), rt)));
  }));
}
function activityDetails(e) {
  const [, sv] = serviceOf(e);
  const rows = [
    ["When", new Date(e.at).toLocaleString()], ["What", MODE[e.mode] || e.mode], ["Model", e.name || "—"], ["Service", sv],
    ["Took", dur(e.ms) || "—"], ["Cost", e.cost > 0 ? `${money(e.cost)} (fal.ai list price)` : e.service === "Claude" ? "On your Claude plan" : "Free"],
    ["Result", e.status === "ok" ? "Done" : e.status === "cancelled" ? "Cancelled" : "Failed"],
    ...(e.error ? [["Error", e.error]] : []), ...(e.note ? [["Note", e.note]] : []),
  ];
  const table = infoTable(["", ""], rows);
  table.querySelector("thead").remove();
  const body = [table];
  if (e.prompt) body.push(H("h3", e.mode === "chat" ? "Message" : "Prompt"), H("pre", e.prompt));
  if (e.projectId && lib.all.some((p) => p.id === e.projectId)) body.push(el("button", { className: "primary wide", onclick: guard(async () => { $("#info").close(); await openProject(e.projectId, e.n); }) }, icon("open_in_new"), " Open this model"));
  showInfo("Activity details", body);
}
$("#actFilter").onchange = drawActivity;
$("#actRefresh").onclick = guard(loadActivity);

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
  applyDefaults();
  guard(resumeRunning)();
  await loadLibrary();
  if (location.hash.length > 1) await openProject(location.hash.slice(1));
  else setTab(new URLSearchParams(location.search).get("tab") || (localStorage.tab && !["create", "new"].includes(localStorage.tab) ? localStorage.tab : "library"));
})();

// Phone-friendly model browser: gallery, 3D view, versions, rating.
import { createViewer } from "./viewer.js";
import { thumbImage } from "./thumbs.js";
import { arrange, bindControls } from "./gallery.js";

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const api = async (path, method = "GET", body) => {
  const res = await fetch("/api/" + path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
};
let viewer, project, version, all = [];
const view = bindControls({ search: $("#q"), kind: $("#kind"), sort: $("#sort") }, () => drawGrid(), "gallery");

async function showList() {
  $("#list").hidden = false;
  $("#detail").hidden = true;
  $("#back").hidden = true;
  $("#title").textContent = "Models";
  all = await api("projects");
  drawGrid();
}
function drawGrid() {
  const list = arrange(all, view());
  $("#empty").hidden = list.length > 0;
  $("#empty").textContent = all.length ? "No models match." : "No models yet. Make one in the full app.";
  $("#grid").replaceChildren(...list.map((p) => {
    const img = thumbImage(p);
    return el("a", { className: "card", href: `#${p.id}` }, img, el("div", {},
      el("b", { textContent: p.name }),
      el("span", { className: "dots" }, ...p.colors.map((c) => el("span", { style: `background:${c}` }))),
      el("span", { className: "muted", textContent: ` v${p.latest}${p.rating ? " · " + "★".repeat(p.rating) : ""}${p.cost ? ` · $${p.cost.toFixed(2)}` : ""}` })));
  }));
}

async function showProject(id, n) {
  project = await api(`projects/${id}`);
  $("#list").hidden = true;
  $("#detail").hidden = false;
  $("#back").hidden = false;
  $("#title").textContent = project.name;
  viewer ??= createViewer($("#viewer"));
  await showVersion(project.versions.find((v) => v.n === n) || project.versions.at(-1));
}

async function showVersion(v) {
  version = v;
  const base = `/api/projects/${project.id}/v/${v.n}/`;
  $("#versions").replaceChildren(...project.versions.map((x) => el("button", {
    textContent: `v${x.n}${x.rating ? " ★" + x.rating : ""}`, className: x.n === v.n ? "on" : "", onclick: () => showVersion(x),
  })));
  $("#summary").textContent = v.feedback ? `Change: ${v.feedback}` : v.prompt || v.summary;
  $("#legend").replaceChildren(...[...new Set(v.parts.map((p) => p.color))].map((c) => el("span", { style: `background:${c}` })));
  $("#checks").replaceChildren(...v.checks.filter((c) => c.level !== "ok").map((c) => el("li", { className: c.level, textContent: c.text })));
  $("#stars").replaceChildren(...[1, 2, 3, 4, 5].map((i) => el("button", {
    textContent: i <= v.rating ? "★" : "☆",
    onclick: async () => {
      const meta = await api(`projects/${project.id}/v/${v.n}`, "PUT", { rating: i === v.rating ? 0 : i });
      project.versions[project.versions.findIndex((x) => x.n === meta.n)] = meta;
      showVersion(meta);
    },
  })));
  $("#chatLink").href = `/#${project.id}`;
  $("#dl3mf").href = base + "model.3mf";
  $("#dlStl").href = base + "model.stl";
  const parts = await (await fetch(base + "mesh.json")).json();
  if (version === v) viewer.show(parts);
}

$("#openBtn").onclick = async () => {
  try { await api(`projects/${project.id}/v/${version.n}/open`, "POST", {}); $("#openBtn").textContent = "Opened on PC ✓"; }
  catch (e) { alert(e.message); }
  setTimeout(() => ($("#openBtn").textContent = "Open in Bambu Studio on PC"), 3000);
};
$("#delBtn").onclick = async () => {
  if (!confirm(`Delete "${project.name}" and all its versions?`)) return;
  try { await api(`projects/${project.id}`, "DELETE"); location.hash = ""; } catch (e) { alert(e.message); }
};
$("#back").onclick = () => { location.hash = ""; };
const route = () => (location.hash.length > 1 ? showProject(location.hash.slice(1)) : showList()).catch((e) => alert(e.message));
addEventListener("hashchange", route);
route();
// A build keeps going on the PC while you browse; say so, and link back to watch it.
async function showBuilding() {
  const running = await fetch("/api/jobs").then((r) => r.json()).catch(() => []);
  const b = document.querySelector("#building");
  b.hidden = !running.length;
  b.textContent = running.length ? `⏳ Still building${running[0].label ? `: ${running[0].label}` : ""} — it will appear here when done. Tap to watch.` : "";
  if (running.length) setTimeout(showBuilding, 10000); else if (b.dataset.was) route();
  b.dataset.was = running.length ? "1" : "";
}
showBuilding();

// Search, filter and sort for the model list, shared by the full app and the phone gallery.
// The choices are remembered on each device.

export const VIEW_OPTIONS = {
  kind: [["", "All types"], ["design", "Designs"], ["art", "Raised art"], ["sculpt", "Figures"], ["belt", "Belts"], ["archived", "Archived"]],
  sort: [["new", "Newest"], ["rating", "Top rated"], ["cost", "Cost"], ["name", "Name"], ["old", "Oldest"]],
};

const time = (p) => Date.parse(p.updated || p.created || 0) || 0;
const SORTS = {
  new: (a, b) => time(b) - time(a),
  old: (a, b) => time(a) - time(b),
  rating: (a, b) => (b.rating || 0) - (a.rating || 0) || time(b) - time(a),
  cost: (a, b) => (b.cost || 0) - (a.cost || 0) || time(b) - time(a),
  name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
};

/** The models to show: archived ones only in the Archived view. */
export function arrange(list, { q = "", kind = "", sort = "new" } = {}) {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const archived = kind === "archived";
  return list
    .filter((p) => !!p.archived === archived && (archived || !kind || p.kind === kind)
      && words.every((w) => p.name.toLowerCase().includes(w)))
    .sort(SORTS[sort] || SORTS.new);
}

/** Fills the kind and sort menus and keeps them, and the search, in step with this device's last choice. */
export function bindControls({ search, kind, sort }, onChange, key = "gallery") {
  const saved = JSON.parse(localStorage.getItem(key) || "{}");
  for (const [menu, name] of [[kind, "kind"], [sort, "sort"]]) {
    menu.replaceChildren(...VIEW_OPTIONS[name].map(([value, text]) => Object.assign(document.createElement("option"), { value, textContent: text })));
    menu.value = saved[name] ?? VIEW_OPTIONS[name][0][0];
  }
  const state = () => ({ q: search.value, kind: kind.value, sort: sort.value });
  // The Archived view is not remembered: the next visit opens on the gallery itself.
  const changed = () => { localStorage.setItem(key, JSON.stringify({ kind: kind.value === "archived" ? "" : kind.value, sort: sort.value })); onChange(state()); };
  search.addEventListener("input", changed);
  kind.addEventListener("change", changed);
  sort.addEventListener("change", changed);
  return state;
}

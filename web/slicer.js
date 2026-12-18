// Slicer view: Bambu Studio's real toolpaths for one layer, drawn line by line at the width the nozzle lays them,
// in each filament's color. What prints, rather than the model's exact shapes. Scroll or pinch to zoom, drag to move.

export function createSlicerView(host) {
  host.innerHTML = `
    <canvas></canvas>
    <div class="slMsg"></div>
    <div class="slBar" hidden>
      <b title="Bambu Studio's toolpaths: the lines the printer will draw, at the width it draws them. Scroll or pinch to zoom, drag to move, double-click to fit">Slicer view</b>
      <input type="range" min="0" value="0" step="1" aria-label="Layer">
      <span class="slLabel"></span>
      <button type="button" class="slFit" title="Fit the whole layer">Fit</button>
    </div>`;
  const canvas = host.querySelector("canvas"), ctx = canvas.getContext("2d");
  const msg = host.querySelector(".slMsg"), bar = host.querySelector(".slBar"), range = bar.querySelector("input"), label = bar.querySelector(".slLabel");
  let info = null, key = "", layer = 0, paths = null, view = null, box = null, loading = 0;
  const layers = new Map();

  const say = (text) => { msg.textContent = text; msg.hidden = !text; };
  const size = () => { const r = host.getBoundingClientRect(); return [r.width, r.height]; };

  function fit() {
    if (!box) return;
    const [w, h] = size(), pad = 0.08;
    const s = Math.min((w * (1 - 2 * pad)) / (box[2] - box[0] || 1), ((h - 90) * (1 - 2 * pad)) / (box[3] - box[1] || 1));
    view = { s, ox: w / 2 - ((box[0] + box[2]) / 2) * s, oy: (h - 40) / 2 + ((box[1] + box[3]) / 2) * s };
    draw();
  }
  function draw() {
    const [w, h] = size(), dpr = devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#e9e9ec"; ctx.fillRect(0, 0, w, h);
    if (!paths || !view) return;
    const { s, ox, oy } = view;
    ctx.lineCap = ctx.lineJoin = "round";
    for (const p of paths) {
      ctx.strokeStyle = info.colors[p[0]] || "#888";
      ctx.lineWidth = Math.max(0.5, p[1] * s);
      ctx.beginPath();
      ctx.moveTo(ox + p[2] * s, oy - p[3] * s);
      for (let i = 4; i < p.length; i += 2) ctx.lineTo(ox + p[i] * s, oy - p[i + 1] * s);
      ctx.stroke();
    }
  }
  async function show(i) {
    layer = i; range.value = String(i);
    const z = info.layers[i];
    label.textContent = `Layer ${i + 1} of ${info.layers.length} · ${z} mm${i === info.face ? " · the picture's face" : ""}${info.plates > 1 ? ` · plate 1 of ${info.plates}` : ""}`;
    const ticket = ++loading;
    if (!layers.has(i)) {
      const r = await fetch(`${key}/toolpaths/${i}`);
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "could not read that layer");
      layers.set(i, (await r.json()).paths);
    }
    if (ticket !== loading) return; // the slider moved on
    paths = layers.get(i);
    if (!box) {
      box = [Infinity, Infinity, -Infinity, -Infinity];
      for (const p of paths) for (let k = 2; k < p.length; k += 2) { box[0] = Math.min(box[0], p[k]); box[1] = Math.min(box[1], p[k + 1]); box[2] = Math.max(box[2], p[k]); box[3] = Math.max(box[3], p[k + 1]); }
      fit();
    } else draw();
  }

  range.oninput = () => show(+range.value).catch((e) => say(e.message));
  bar.querySelector(".slFit").onclick = fit;
  new ResizeObserver(() => { if (!host.hidden) (view ? draw() : fit()); }).observe(host);

  // Zoom round the pointer; drag to move; two fingers pinch.
  const zoom = (f, x, y) => { if (!view) return; view.ox = x - (x - view.ox) * f; view.oy = y - (y - view.oy) * f; view.s *= f; draw(); };
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); const r = canvas.getBoundingClientRect(); zoom(Math.pow(1.0015, -e.deltaY), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  const touches = new Map();
  let pinch = 0;
  canvas.addEventListener("pointerdown", (e) => { canvas.setPointerCapture(e.pointerId); touches.set(e.pointerId, [e.clientX, e.clientY]); });
  canvas.addEventListener("pointermove", (e) => {
    const was = touches.get(e.pointerId);
    if (!was || !view) return;
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size === 2) {
      const [a, b] = [...touches.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]), r = canvas.getBoundingClientRect();
      if (pinch) zoom(d / pinch, (a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top);
      pinch = d;
    } else { view.ox += e.clientX - was[0]; view.oy += e.clientY - was[1]; draw(); }
  });
  const lift = (e) => { touches.delete(e.pointerId); pinch = 0; };
  canvas.addEventListener("pointerup", lift);
  canvas.addEventListener("pointercancel", lift);
  canvas.addEventListener("dblclick", fit);

  return {
    get open() { return !host.hidden; },
    /** Shows a version's toolpaths; slice() makes sure Bambu Studio has sliced it (it runs once per version). */
    async show(projectId, n, slice) {
      host.hidden = false;
      const next = `/api/projects/${projectId}/v/${n}`;
      const ticket = ++loading;
      key = next; info = null; paths = null; box = null; view = null; layers.clear(); bar.hidden = true; draw();
      say("Slicing in Bambu Studio… about 10 seconds");
      try {
        await slice();
        if (ticket !== loading) return;
        say("Reading the toolpaths…");
        let r = await fetch(`${next}/toolpaths`);
        if (r.status === 404 && ticket === loading) { say("Slicing in Bambu Studio… about 10 seconds"); await slice(true); r = await fetch(`${next}/toolpaths`); } // estimate without its file
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Bambu Studio did not make a sliced file");
        info = await r.json();
        if (ticket !== loading) return;
        range.max = String(info.layers.length - 1);
        bar.hidden = false;
        say("");
        await show(info.face);
      } catch (e) { if (ticket === loading) say(e.message || String(e)); }
    },
    close() { host.hidden = true; loading++; paths = null; layers.clear(); },
  };
}

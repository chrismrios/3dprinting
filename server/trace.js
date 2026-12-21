// Label grid -> smooth polygons per label. Borders are traced and simplified once and shared by the
// regions on both sides, so neighbouring colors meet exactly: no gaps, no overlaps.
export const OUT = -1;

function simplify(points, tol) {
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a], [bx, by] = points[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    let far = tol, best = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      const d = len ? Math.abs(dx * (py - ay) - dy * (px - ax)) / len : Math.hypot(px - ax, py - ay);
      if (d > far) { far = d; best = i; }
    }
    if (best > 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return keep;
}

/**
 * Pixel stair steps → smooth curves: each point moves toward its neighbours' average, a few times over, but never
 * more than `reach` cells from its own pixel corner. Below half a cell two borders a cell apart cannot cross, and
 * every border is smoothed once and shared by both sides, so neighbouring colors still meet exactly. The ends of
 * a chain (where three colors meet) stay put.
 */
function smooth(points, closed, reach) {
  const n = points.length, home = points.map((p) => p.slice());
  if (n < 3) return points;
  let cur = points.map((p) => p.slice());
  for (let it = 0; it < 12; it++) {
    const next = cur.map((p) => p.slice());
    for (let i = 0; i < n; i++) {
      if (closed ? i === n - 1 : i === 0 || i === n - 1) continue; // a closed loop's last point is its first
      const a = cur[i === 0 ? n - 2 : i - 1], b = cur[i === n - 1 ? 1 : i + 1], c = cur[i];
      let x = (a[0] + 2 * c[0] + b[0]) / 4, y = (a[1] + 2 * c[1] + b[1]) / 4;
      const dx = x - home[i][0], dy = y - home[i][1], d = Math.hypot(dx, dy);
      if (d > reach) { x = home[i][0] + (dx * reach) / d; y = home[i][1] + (dy * reach) / d; }
      next[i] = [x, y];
    }
    if (closed) next[n - 1] = next[0];
    cur = next;
  }
  return cur;
}

/**
 * labels: Int32Array-like (w*h), OUT for empty. Corner-touching (diagonal) cells must already be removed.
 * Returns { loops(test) } where test(left, right) gives +1 / -1 / 0 for each border chain; loops come back
 * in grid units with y flipped (y up), outer loops counter-clockwise, holes clockwise.
 */
export function traceBorders(labels, w, h, tolerance = 0.6) {
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? OUT : labels[y * w + x]);
  const W = w + 1;
  const c0s = [], c1s = [], fwd = [], back = [];
  const incident = new Map();
  const link = (c, i) => { const l = incident.get(c); if (l) l.push(i); else incident.set(c, [i]); };
  // fwd is the label that walks the edge c0 -> c1 going clockwise (on screen, y down) around its own cells.
  const edge = (c0, c1, f, b) => { const i = c0s.length; c0s.push(c0); c1s.push(c1); fwd.push(f); back.push(b); link(c0, i); link(c1, i); };
  for (let y = 0; y < h; y++)
    for (let x = 0; x <= w; x++) { const l = at(x - 1, y), r = at(x, y); if (l !== r) edge(y * W + x, (y + 1) * W + x, l, r); }
  for (let y = 0; y <= h; y++)
    for (let x = 0; x < w; x++) { const a = at(x, y - 1), b = at(x, y); if (a !== b) edge(y * W + x, y * W + x + 1, b, a); }

  const fixed = new Set();
  for (const [c, list] of incident) {
    const x = c % W, y = (c - x) / W;
    const around = [at(x - 1, y - 1), at(x, y - 1), at(x - 1, y), at(x, y)];
    // Four edges meet here: fine if four colors meet, but a color touching itself diagonally is ambiguous.
    if (list.length === 4 && (around[0] === around[3] || around[1] === around[2])) throw new Error("diagonal pixels left in the grid");
    if (list.length !== 2) fixed.add(c);
    else if (new Set(around).size >= 3) fixed.add(c);
  }

  const used = new Uint8Array(c0s.length), chains = [];
  const xy = (c) => { const x = c % W; return [x, (c - x) / W]; };
  const walk = (start, first) => {
    const pts = [start];
    let cur = start, e = first;
    const left = c0s[e] === start ? fwd[e] : back[e], right = c0s[e] === start ? back[e] : fwd[e];
    for (;;) {
      used[e] = 1;
      cur = c0s[e] === cur ? c1s[e] : c0s[e];
      pts.push(cur);
      if (cur === start || fixed.has(cur)) break;
      const [a, b] = incident.get(cur);
      e = a === e ? b : a;
    }
    // Smooth, then simplify; a closed loop is split at its far point so both halves keep their ends.
    const closed = pts[0] === pts.at(-1);
    // Smoothing takes most of the tolerance and simplifying the rest, so no point ends up further than it.
    const fit = tolerance > 0.2 ? 0.1 : tolerance;
    const coords = tolerance > 0.2 ? smooth(pts.map(xy), closed, tolerance - fit) : pts.map(xy);
    let keep;
    if (closed) {
      let m = 1, best = -1;
      coords.forEach(([x, y], i) => { const d = (x - coords[0][0]) ** 2 + (y - coords[0][1]) ** 2; if (d > best) { best = d; m = i; } });
      const k1 = simplify(coords.slice(0, m + 1), fit), k2 = simplify(coords.slice(m), fit);
      keep = [...k1, ...k2.slice(1)];
      if (keep.filter(Boolean).length < 4) keep = simplify(coords, 0).map(() => 1);
    } else keep = simplify(coords, fit);
    // Ends keep their corner ids (to join chains into loops); the points themselves may have moved.
    chains.push({ pts: pts.filter((_, i) => keep[i]), xy: coords.filter((_, i) => keep[i]), left, right });
  };
  for (const c of fixed) for (const e of incident.get(c)) if (!used[e]) walk(c, e);
  for (let e = 0; e < c0s.length; e++) if (!used[e]) walk(c0s[e], e);

  return {
    chains,
    loops(test) {
      const byStart = new Map();
      for (const ch of chains) {
        const dir = test(ch.left, ch.right);
        if (!dir) continue;
        const ids = dir > 0 ? ch.pts : [...ch.pts].reverse(), at = dir > 0 ? ch.xy : [...ch.xy].reverse();
        const piece = { start: ids[0], end: ids.at(-1), at };
        const list = byStart.get(piece.start);
        if (list) list.push(piece); else byStart.set(piece.start, [piece]);
      }
      const loops = [];
      for (const list of byStart.values())
        while (list.length) {
          let piece = list.pop();
          const start = piece.start, loop = [];
          for (;;) {
            loop.push(...piece.at.slice(0, -1));
            if (piece.end === start) break;
            piece = byStart.get(piece.end)?.pop();
            if (!piece) throw new Error("border tracing failed: open loop");
          }
          // Clockwise on screen becomes clockwise again after flipping y, so reverse to make outers CCW.
          loops.push(loop.map(([x, y]) => [x, h - y]).reverse());
        }
      return loops;
    },
  };
}

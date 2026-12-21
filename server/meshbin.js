// The 3D view's model data as binary: a JSON header (each part without its numbers), then each part's positions
// (float32) and triangles (uint32). A detailed belt is 100 MB as mesh.json, too much for a phone to parse; this is a
// third of that and needs no parsing. `cell` (mm) merges nearby corners into one, for a light thumbnail model.

/** parts (from mesh.json) → Buffer. */
export function meshBin(parts, cell = 0) {
  const metas = [], chunks = [];
  for (const p of parts) {
    let { positions: P, triangles: T, ...meta } = p;
    if (cell > 0) ({ P, T } = cluster(P, T, cell));
    const pos = Float32Array.from(P), tri = Uint32Array.from(T);
    // A painted figure's per-triangle colors no longer match once triangles merge: keep it whole.
    if (cell > 0 && meta.paint) { meta = { ...meta }; delete meta.paint; }
    metas.push({ ...meta, np: pos.length, nt: tri.length });
    chunks.push(Buffer.from(pos.buffer), Buffer.from(tri.buffer));
  }
  let head = Buffer.from(JSON.stringify(metas));
  const pad = (4 - ((4 + head.length) % 4)) % 4;
  head = Buffer.concat([head, Buffer.alloc(pad, 32)]);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(head.length);
  return Buffer.concat([len, head, ...chunks]);
}

/** Vertex clustering: snap corners to a grid of `cell` mm, merge those that land together, drop flat triangles. */
function cluster(P, T, cell) {
  const key = new Map(), sum = [], pos = [], tri = [];
  const remap = new Int32Array(P.length / 3);
  for (let i = 0; i < P.length / 3; i++) {
    const k = `${Math.round(P[i * 3] / cell)},${Math.round(P[i * 3 + 1] / cell)},${Math.round(P[i * 3 + 2] / cell)}`;
    let j = key.get(k);
    if (j === undefined) { j = sum.length; key.set(k, j); sum.push([0, 0, 0, 0]); }
    const s = sum[j]; s[0] += P[i * 3]; s[1] += P[i * 3 + 1]; s[2] += P[i * 3 + 2]; s[3]++;
    remap[i] = j;
  }
  for (const s of sum) pos.push(s[0] / s[3], s[1] / s[3], s[2] / s[3]);
  for (let t = 0; t < T.length; t += 3) {
    const a = remap[T[t]], b = remap[T[t + 1]], c = remap[T[t + 2]];
    if (a !== b && b !== c && a !== c) tri.push(a, b, c);
  }
  return { P: pos, T: tri };
}

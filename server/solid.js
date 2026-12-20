// Watertight guarantee for generated figures. A mesh is accepted only if manifold-3d accepts it as a closed,
// manifold solid; otherwise its surface is rebuilt from a voxel fill, which is closed by construction.
import Module from "manifold-3d";

const wasm = await Module();
wasm.setup();
const { Manifold, Mesh } = wasm;

function toManifold({ positions, triangles }) {
  const mesh = new Mesh({ numProp: 3, vertProperties: Float32Array.from(positions), triVerts: Uint32Array.from(triangles) });
  mesh.merge(); // weld vertices that sit at the same place but are listed twice
  return new Manifold(mesh);
}
function fromManifold(m) {
  const g = m.getMesh();
  const positions = [], triangles = Array.from(g.triVerts);
  for (let v = 0; v < g.vertProperties.length; v += g.numProp) positions.push(g.vertProperties[v], g.vertProperties[v + 1], g.vertProperties[v + 2]);
  return { positions, triangles };
}

/** True when the mesh is a closed, manifold solid with volume (what a slicer needs). */
export function isSolid(mesh) {
  let m;
  try {
    m = toManifold(mesh);
    return m.status() === "NoError" && m.volume() > 0 && m.numTri() > 0;
  } catch {
    return false;
  } finally {
    m?.delete();
  }
}

/**
 * Rebuilds the outer surface of a mesh that has gaps, overlaps or loose pieces. Everything a closed shell or a
 * gap narrower than about 2·close voxels encloses becomes solid. voxel: mm (smaller keeps more detail, costs more time).
 */
export function rebuildSolid({ positions: P, triangles: T }, voxel, close = 3) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < P.length; v += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], P[v + k]); max[k] = Math.max(max[k], P[v + k]); }
  const pad = close + 2, h = voxel;
  const o = min.map((m) => m - pad * h);
  const n = [0, 1, 2].map((k) => Math.ceil((max[k] - min[k]) / h) + 2 * pad + 1);
  const [nx, ny, nz] = n, at = (x, y, z) => (z * ny + y) * nx + x;
  // 1. Surface: every voxel a triangle passes through (sampled finer than a voxel, so no gaps between samples).
  const wall = new Uint8Array(nx * ny * nz);
  const mark = (p) => { wall[at(Math.floor((p[0] - o[0]) / h), Math.floor((p[1] - o[1]) / h), Math.floor((p[2] - o[2]) / h))] = 1; };
  for (let t = 0; t < T.length; t += 3) {
    const a = [0, 1, 2].map((k) => P[T[t] * 3 + k]), b = [0, 1, 2].map((k) => P[T[t + 1] * 3 + k]), c = [0, 1, 2].map((k) => P[T[t + 2] * 3 + k]);
    const steps = Math.max(1, Math.ceil((Math.max(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]), Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]))) / (h * 0.5)));
    for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps - i; j++) {
      const u = i / steps, w = j / steps;
      mark([0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * u + (c[k] - a[k]) * w));
    }
  }
  // 2. Seal gaps up to about 2·close voxels wide: thicken the wall, flood, then shave the same thickness back off.
  const N6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const grow = (set, times, into = null) => {
    for (let r = 0; r < times; r++) {
      const add = [];
      for (let i = 0; i < set.length; i++) {
        if (!set[i]) continue;
        const x = i % nx, y = ((i - x) / nx) % ny, z = Math.floor(i / (nx * ny));
        for (const [dx, dy, dz] of N6) {
          const X = x + dx, Y = y + dy, Z = z + dz;
          if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
          const j = at(X, Y, Z);
          if (!set[j] && (!into || into[j])) add.push(j);
        }
      }
      for (const j of add) set[j] = 1;
    }
  };
  grow(wall, close);
  // 3. Outside: flood from the padded border through empty voxels. Inside is everything else.
  const out = new Uint8Array(nx * ny * nz), stack = [0];
  out[0] = 1;
  while (stack.length) {
    const i = stack.pop(), x = i % nx, y = ((i - x) / nx) % ny, z = Math.floor(i / (nx * ny));
    for (const [dx, dy, dz] of N6) {
      const X = x + dx, Y = y + dy, Z = z + dz;
      if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
      const j = at(X, Y, Z);
      if (out[j] || wall[j]) continue;
      out[j] = 1;
      stack.push(j);
    }
  }
  grow(out, close);
  // 4. A smooth inside/outside field (+ inside), sampled between voxel centres; its zero level is the new surface.
  // The wall is about half a voxel thick outside the true surface, so the level sits a little inwards.
  const f = new Float32Array(nx * ny * nz);
  for (let i = 0; i < f.length; i++) f[i] = out[i] ? -1 : 1;
  const g = new Float32Array(f.length);
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    let s = 0, c = 0;
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const X = x + dx, Y = y + dy, Z = z + dz;
      if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) { s -= 1; c++; continue; }
      s += f[at(X, Y, Z)]; c++;
    }
    g[at(x, y, z)] = s / c;
  }
  const field = (p) => {
    const fx = (p[0] - o[0]) / h - 0.5, fy = (p[1] - o[1]) / h - 0.5, fz = (p[2] - o[2]) / h - 0.5;
    const x = Math.floor(fx), y = Math.floor(fy), z = Math.floor(fz), u = fx - x, v = fy - y, w = fz - z;
    const G = (X, Y, Z) => (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz ? -1 : g[at(X, Y, Z)]);
    const l = (a, b, t) => a + (b - a) * t;
    return l(l(l(G(x, y, z), G(x + 1, y, z), u), l(G(x, y + 1, z), G(x + 1, y + 1, z), u), v),
             l(l(G(x, y, z + 1), G(x + 1, y, z + 1), u), l(G(x, y + 1, z + 1), G(x + 1, y + 1, z + 1), u), v), w) - 0.15;
  };
  const box = { min: o, max: o.map((v, k) => v + n[k] * h) };
  let m = Manifold.levelSet(field, box, h);
  // Keep only the main body: specks the fill left floating would print as loose bits.
  const pieces = m.decompose();
  if (pieces.length > 1) {
    const main = pieces.reduce((a, b) => (b.volume() > a.volume() ? b : a));
    m.delete();
    m = main;
    for (const p of pieces) if (p !== main) p.delete();
  }
  const mesh = fromManifold(m);
  m.delete();
  return mesh;
}

/**
 * Returns a watertight version of the mesh: the mesh itself when it already is one, else a rebuilt surface.
 * detail: target voxel count along the longest side when rebuilding.
 */
export function ensureSolid(mesh, { detail = 300, minVoxel = 0.25 } = {}) {
  if (isSolid(mesh)) return { mesh, rebuilt: false };
  const P = mesh.positions;
  let size = 0;
  for (let k = 0; k < 3; k++) {
    let a = Infinity, b = -Infinity;
    for (let v = k; v < P.length; v += 3) { a = Math.min(a, P[v]); b = Math.max(b, P[v]); }
    size = Math.max(size, b - a);
  }
  const voxel = Math.max(minVoxel, size / detail);
  const rebuilt = rebuildSolid(mesh, voxel);
  if (!isSolid(rebuilt)) throw new Error("could not make the model watertight");
  return { mesh: rebuilt, rebuilt: true, voxel };
}

/** Everything of a closed solid above the plane z, closed with a flat face there (exact, so it stays closed). */
export function keepAbove(mesh, z) {
  return fromManifold(toManifold(mesh).trimByPlane([0, 0, 1], z));
}

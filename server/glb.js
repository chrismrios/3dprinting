// The shape of a model as a .glb, no color: for game engines and other 3D tools. Made on this PC from the model's
// saved original (fal.ai's file or the upload), so it never costs anything.

/** Splits a .glb into its JSON and binary chunks. */
function readGLB(buf) {
  if (buf.toString("ascii", 0, 4) !== "glTF") throw new Error("not a GLB file");
  let json = null, bin = null;
  for (let o = 12; o + 8 <= buf.length; ) {
    const len = buf.readUInt32LE(o), type = buf.toString("ascii", o + 4, o + 8);
    if (type === "JSON") json = JSON.parse(buf.toString("utf8", o + 8, o + 8 + len));
    if (type === "BIN\0") bin = buf.subarray(o + 8, o + 8 + len);
    o += 8 + len;
  }
  if (!json || !bin) throw new Error("GLB file is missing its data");
  return { json, bin };
}

/** A .glb from its JSON and binary parts (each chunk padded to 4 bytes, as the format asks). */
function writeGLB(json, body) {
  let js = Buffer.from(JSON.stringify(json));
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const chunk = (len, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(len, 0); h.write(type, 4, "ascii"); return h; };
  const head = Buffer.alloc(12);
  head.write("glTF", 0, "ascii"); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + body.length, 8);
  return Buffer.concat([head, chunk(js.length, "JSON"), js, chunk(body.length, "BIN\0"), body]);
}

/** Binary data packed one view after another, 4-byte aligned. */
function packer() {
  const views = [], parts = [];
  let offset = 0;
  return {
    views, add(data, extra = {}) {
      views.push({ buffer: 0, byteOffset: offset, byteLength: data.length, ...extra });
      parts.push(data); offset += data.length;
      const pad = (4 - (offset % 4)) % 4;
      if (pad) { parts.push(Buffer.alloc(pad)); offset += pad; }
      return views.length - 1;
    },
    body: () => Buffer.concat(parts),
  };
}

/** The same .glb with only its shape: triangles, positions and normals; textures, UVs, colors and materials go.
 *  Positions, normals and the scene's placement are untouched, so it lines up with the colored original. */
export function shapeOnlyGLB(buf) {
  const { json, bin } = readGLB(buf), pack = packer(), accessors = [];
  const take = (i) => {
    const a = json.accessors[i], v = json.bufferViews[a.bufferView], start = v.byteOffset || 0;
    const { bufferView, ...rest } = a;
    accessors.push({ ...rest, bufferView: pack.add(bin.subarray(start, start + v.byteLength), { ...(v.byteStride && { byteStride: v.byteStride }), ...(v.target && { target: v.target }) }) });
    return accessors.length - 1;
  };
  const meshes = json.meshes.map((m) => ({
    ...(m.name && { name: m.name }),
    primitives: m.primitives.filter((p) => p.attributes.POSITION !== undefined).map((p) => ({
      attributes: { POSITION: take(p.attributes.POSITION), ...(p.attributes.NORMAL !== undefined && { NORMAL: take(p.attributes.NORMAL) }) },
      ...(p.indices !== undefined && { indices: take(p.indices) }), mode: p.mode ?? 4,
    })),
  }));
  const nodes = json.nodes.map(({ camera, skin, ...n }) => n); // the shape only: no cameras or skeletons
  const body = pack.body();
  return writeGLB({ asset: { version: "2.0", generator: "Print Studio" }, scene: json.scene ?? 0, scenes: json.scenes || [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, accessors, bufferViews: pack.views, buffers: [{ byteLength: body.length }] }, body);
}

/** A .glb of a welded mesh ({ positions, triangles }), as given: for models kept before originals were saved. */
export function meshGLB({ positions, triangles }) {
  const P = Float32Array.from(positions), T = Uint32Array.from(triangles), pack = packer();
  const min = [0, 1, 2].map((k) => { let m = Infinity; for (let i = k; i < P.length; i += 3) m = Math.min(m, P[i]); return m; });
  const max = [0, 1, 2].map((k) => { let m = -Infinity; for (let i = k; i < P.length; i += 3) m = Math.max(m, P[i]); return m; });
  const pv = pack.add(Buffer.from(P.buffer, P.byteOffset, P.byteLength), { target: 34962 });
  const iv = pack.add(Buffer.from(T.buffer, T.byteOffset, T.byteLength), { target: 34963 });
  const body = pack.body();
  return writeGLB({
    asset: { version: "2.0", generator: "Print Studio" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
    accessors: [{ bufferView: pv, componentType: 5126, count: P.length / 3, type: "VEC3", min, max }, { bufferView: iv, componentType: 5125, count: T.length, type: "SCALAR" }],
    bufferViews: pack.views, buffers: [{ byteLength: body.length }],
  }, body);
}

// Reads the server's binary model (server/meshbin.js): each part with Float32Array positions and Uint32Array triangles.
export async function loadMesh(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load the model (${res.status})`);
  const buf = await res.arrayBuffer(), len = new DataView(buf).getUint32(0, true);
  const metas = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, len)));
  let at = 4 + len;
  return metas.map(({ np, nt, ...p }) => {
    const positions = new Float32Array(buf, at, np); at += np * 4;
    const triangles = new Uint32Array(buf, at, nt); at += nt * 4;
    return { ...p, positions, triangles };
  });
}

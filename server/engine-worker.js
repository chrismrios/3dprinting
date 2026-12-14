// Runs one Sculta script off the main thread so a runaway script can be killed.
import { parentPort, workerData } from "node:worker_threads";
import { loadSculta } from "sculta-3d";

const linearToSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

try {
  const engine = await loadSculta();
  if (workerData.spec) {
    parentPort.postMessage({ spec: engine.spec() });
  } else {
    const session = engine.createSession();
    session.setUnit("mm");
    const obs = session.eval(workerData.script, { strict: workerData.strict });
    const names = Object.keys(obs.parts ?? {});
    if (!obs.ok && workerData.strict) throw new Error(obs.text);
    if (!names.length) throw new Error("the script created no parts (names starting with _ are hidden helpers)");
    const glb = Buffer.from(session.exportSceneBytes("glb"));
    const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8"));
    const colors = {};
    for (const node of gltf.nodes ?? []) {
      const mat = gltf.materials?.[gltf.meshes?.[node.mesh]?.primitives?.[0]?.material];
      const c = mat?.pbrMetallicRoughness?.baseColorFactor;
      if (c) colors[node.name] = c.slice(0, 3).map((v) => linearToSrgb(v) * 255);
    }
    parentPort.postMessage({
      text: obs.text,
      parts: names.map((name) => ({ name, color: colors[name] ?? null, stl: session.exportBytes("stl", { part: name }) })),
      png: session.exportScenePngBytes(900, "quad"),
      closeup: session.exportScenePngBytes(1000, "iso"),
    });
  }
} catch (err) {
  parentPort.postMessage({ error: String(err?.message ?? err) });
}

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { unzipSync, strFromU8 } from "fflate";

process.env.PRINT_STUDIO_DATA = mkdtempSync(join(tmpdir(), "ps-test-"));
const { runScript } = await import("../server/engine.js");
const { buildRelief } = await import("../server/relief.js");
const { bounds, volume, parseSTL, writeSTL, checkPrintability } = await import("../server/mesh.js");
const { write3MF } = await import("../server/threemf.js");
const { createApp } = await import("../server/index.js");
const { extractScript, extractJson } = await import("../server/generate.js");
test.after(() => rmSync(process.env.PRINT_STUDIO_DATA, { recursive: true, force: true }));
const fails = (r) => r.checks.filter((c) => c.level === "fail");

const SIGN = `plate = box(90, 30, 3, z0=0) | color(0,0,0)
label = font_text("BOB 8e&", size=10, depth=1.2) | move(0, 0, 3) | color(1,1,1)`;

test("script builds a two-colour sign with real lettering", async () => {
  const r = await runScript(SIGN);
  assert.deepEqual(r.parts.map((p) => p.slot), [1, 2]);
  assert.deepEqual(fails(r), []);
  assert.ok(r.checks.some((c) => c.text === "All parts are watertight"), JSON.stringify(r.checks));
  const [plate, label] = r.parts;
  assert.ok(Math.abs(volume(plate) - 8100) < 1);
  const b = bounds([label]);
  assert.ok(Math.abs(b.size[1] - 10) < 1 && Math.abs(b.size[2] - 1.2) < 0.01, b.size.join());
  assert.ok(volume(label) > 100 && volume(label) < b.size[0] * b.size[1] * 1.2 * 0.8, "letter holes must be open");
  assert.equal(r.png.subarray(1, 4).toString(), "PNG");
});

test("floating and oversize models are reported", async () => {
  const floating = await runScript("a = box(10,10,2,z0=0)\nb = box(4,4,2,z0=8)");
  assert.match(fails(floating)[0].text, /float/);
  const big = await runScript("a = box(300,10,2,z0=0)");
  assert.match(fails(big)[0].text, /exceeds/);
});

test("bad scripts give usable errors; runaway scripts are stopped", async () => {
  await assert.rejects(runScript("a = box(1,1,1) | nope()"), /unknown pipeline op/);
  await assert.rejects(runScript('a = text3d("x")'), /font_text/);
  await assert.rejects(runScript("a = box(1,1,1)", { timeoutMs: 1 }), /longer than/);
});

test("image becomes a watertight multi-colour plaque", () => {
  const w = 40, h = 30, rgba = Buffer.alloc(w * h * 4, 255);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (x >= 10 && x < 20 && y >= 5 && y < 25) rgba.set([220, 30, 30, 255], (y * w + x) * 4);
      if ((x + y) % 2 === 0 && x >= 25 && x < 35 && y >= 10 && y < 20) rgba.set([10, 10, 10, 255], (y * w + x) * 4); // corner-touching pixels
    }
  const image = { width: w, height: h, rgba: rgba.toString("base64") };
  for (const style of ["flat", "raised"]) {
    const r = buildRelief(image, { widthMm: 80, style });
    assert.deepEqual(fails(r), []);
    assert.ok(r.checks.some((c) => c.text === "All parts are watertight"), JSON.stringify(r.checks));
    assert.ok(r.parts.length >= 2);
    for (const p of r.parts) assert.ok(volume(p) > 0, p.name + " is inside out");
    assert.ok(Math.abs(bounds(r.parts).size[0] - 80) < 0.01);
  }
});

test("round magnet: background cut away, smooth watertight colours, glue pocket in the back", () => {
  const N = 300, rgba = Buffer.alloc(N * N * 4, 255);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const d = Math.hypot(x - 150, y - 150);
      let c = null;
      if (d < 140) c = [25, 18, 12];
      if (d < 130) c = [110, 190, 175];
      if (Math.hypot(x - 150, y - 165) < 55) c = [252, 246, 232];
      if (d < 130 && Math.abs(x - 90) < 1) c = [25, 18, 12]; // hairline: too thin to print at this size
      if (c) rgba.set([...c, 255], (y * N + x) * 4);
    }
  const r = buildRelief({ width: N, height: N, rgba: rgba.toString("base64") }, { widthMm: 70, removeBackground: true, magnetDia: 12, magnetDepth: 3, baseMm: 2 });
  assert.deepEqual(fails(r), []);
  assert.ok(r.checks.some((c) => c.text === "All parts are watertight"), JSON.stringify(r.checks));
  const size = bounds(r.parts).size;
  assert.ok(Math.abs(size[0] - 70) < 0.01 && Math.abs(size[2] - 5) < 0.01, size.join()); // body raised to fit the magnet
  const body = r.parts[0];
  assert.equal(body.color, r.parts.find((p) => p.color === body.color && p !== body)?.color, "the sides take the outline colour");
  const disc = Math.PI * 35 ** 2 * 4, pocket = Math.PI * 6.15 ** 2 * 3;
  assert.ok(Math.abs(volume(body) - (disc - pocket)) / disc < 0.01, `body volume ${volume(body)}`);
  assert.equal(new Set(r.parts.map((p) => p.slot)).size, 3);
  for (const p of r.parts) assert.ok(volume(p) > 0, p.name + " is inside out");
});

test("a mixed-colour image edge is kept, not cut", () => {
  const w = 20, h = 20, rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([(i * 37) % 256, (i * 91) % 256, (i * 53) % 256, 255], i * 4);
  const r = buildRelief({ width: w, height: h, rgba: rgba.toString("base64") }, { widthMm: 40, removeBackground: true });
  assert.ok(r.checks.some((c) => /not one plain colour/.test(c.text)));
  assert.ok(Math.abs(bounds(r.parts).size[1] - 40) < 0.01);
});

test("anti-aliased edges do not become a third filament", () => {
  const w = 30, h = 20, rgba = Buffer.alloc(w * h * 4, 255);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < 15; x++) rgba.set([20, 20, 20, 255], (y * w + x) * 4);
    rgba.set([40, 90, 200, 255], (y * w + 15) * 4); // one-pixel blue-ish fringe
  }
  const r = buildRelief({ width: w, height: h, rgba: rgba.toString("base64") }, { widthMm: 60 });
  assert.equal(new Set(r.parts.map((p) => p.slot)).size, 2, r.parts.map((p) => p.color).join());
});

test("STL round-trips and 3MF assigns AMS slots", async () => {
  const { parts } = await runScript(SIGN);
  const back = parseSTL(writeSTL(parts));
  assert.equal(back.triangles.length, parts[0].triangles.length + parts[1].triangles.length);
  const zip = unzipSync(write3MF(parts, 'Tom & "Jerry"'));
  const config = strFromU8(zip["Metadata/model_settings.config"]);
  assert.match(config, /value="label"\/><metadata key="extruder" value="2"/);
  const project = JSON.parse(strFromU8(zip["Metadata/project_settings.config"]));
  assert.deepEqual(project.filament_colour, ["#000000", "#FFFFFF"]);
  assert.equal(project.filament_type.length, 2);
  assert.equal(project.printer_model, "Bambu Lab P2S");
  assert.deepEqual(project.wipe_tower_y, ["140"]);
  assert.match(config, /Tom &amp; &quot;Jerry&quot;/);
  assert.equal(checkPrintability(parts).length > 0, true);
});

test("reply parsing takes the last script block", () => {
  assert.equal(extractScript("x\n```sculta\na = box(1,1,1)\n```"), "a = box(1,1,1)");
  assert.equal(extractScript("APPROVED"), null);
  assert.equal(extractScript('ok\n```json\n{"a":1}\n```'), null);
  assert.deepEqual(extractJson('Sure.\n```json\n{"widthMm": 50}\n```'), { widthMm: 50 });
});

test("web API: create, save, rate, download; rejects foreign callers", async (t) => {
  const app = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => app.once("listening", r));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const json = (path, method, body, headers = {}) =>
    fetch(base + path, { method, headers: { "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body) });

  const { id: job } = await (await json("/api/jobs", "POST", { mode: "script", script: SIGN, name: "Sign" })).json();
  const events = await (await fetch(`${base}/api/jobs/${job}`)).text();
  const done = events.split("\n\n").filter(Boolean).map((l) => JSON.parse(l.slice(6))).at(-1);
  assert.equal(done.type, "done", events);

  const v = `/api/projects/${done.projectId}/v/${done.n}`;
  const rated = await (await json(v, "PUT", { rating: 4, printResult: "good", notes: "fits" })).json();
  assert.deepEqual([rated.rating, rated.printResult, rated.notes], [4, "good", "fits"]);
  assert.equal((await (await fetch(base + "/api/projects")).json())[0].rating, 4);
  assert.match((await fetch(base + v + "/model.3mf")).headers.get("content-disposition"), /Sign-v1\.3mf/);
  for (const path of ["/", "/app.js", "/vendor/three/build/three.module.js", v + "/mesh.json"])
    assert.equal((await fetch(base + path)).status, 200, path);

  assert.equal((await fetch(base + "/..%2Fpackage.json")).status, 404);
  assert.equal((await json("/api/jobs", "POST", {}, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await fetch(base + "/api/jobs", { method: "POST", body: "{}" })).status, 415);
});

/** A GLB holding one box, Y-up like the image-to-3D services. */
function boxGLB(sx, sy, sz) {
  const p = [], idx = [];
  for (const z of [0, sz]) for (const y of [0, sy]) for (const x of [0, sx]) p.push(x, y, z);
  const faces = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  for (const [a, b, c, d] of faces) idx.push(a, b, c, a, c, d);
  // to Y-up: (x, y, z) -> (x, z, -y)
  const pos = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) pos.set([p[i], p[i + 2], -p[i + 1]], i);
  const ind = new Uint16Array(idx), bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(ind.buffer)]);
  const json = Buffer.from(JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, scale: [2, 2, 2] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength }, { buffer: 0, byteOffset: pos.byteLength, byteLength: ind.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: "VEC3" }, { bufferView: 1, componentType: 5123, count: idx.length, type: "SCALAR" }],
  }).padEnd(Math.ceil(JSON.stringify({}).length / 4) * 4));
  const pad = (x, fill) => Buffer.concat([x, Buffer.alloc((4 - (x.length % 4)) % 4, fill)]);
  const J = pad(json, 0x20), B = pad(bin, 0);
  const head = Buffer.alloc(12); head.write("glTF", 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + J.length + 8 + B.length, 8);
  const chunk = (data, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.write(type, 4, "ascii"); return Buffer.concat([h, data]); };
  return Buffer.concat([head, chunk(J, "JSON"), chunk(B, "BIN\0")]);
}

test("sculpt: GLB from a stand-in fal.ai, stood up, scaled, flat base closed", async (t) => {
  const glb = boxGLB(10, 20, 30);
  let submitted = null;
  const fake = createServer(async (req, res) => {
    const port = fake.address().port;
    if (req.url === "/model.glb") return res.end(glb);
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST") {
      let body = ""; for await (const c of req) body += c;
      submitted = { url: req.url, body: JSON.parse(body), auth: req.headers.authorization };
      return res.end(JSON.stringify({ request_id: "r1", status_url: `http://127.0.0.1:${port}/s`, response_url: `http://127.0.0.1:${port}/r` }));
    }
    if (req.url === "/s") return res.end('{"status":"COMPLETED"}');
    res.end(JSON.stringify({ model_mesh: { url: `http://127.0.0.1:${port}/model.glb`, content_type: "model/gltf-binary" } }));
  }).listen(0, "127.0.0.1");
  await new Promise((r) => fake.once("listening", r));
  t.after(() => fake.close());
  process.env.FAL_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  process.env.FAL_KEY = "test";
  const { generateShape, buildSculpt } = await import("../server/sculpt.js");
  const img = { mediaType: "image/png", data: "eA==" };
  const mesh = await generateShape("best", [img, img, img], {});
  assert.equal(submitted.url, "/hunyuan-3d/v3.6/image-to-3d");
  assert.equal(submitted.body.generate_type, "Geometry");
  assert.deepEqual(submitted.body.view_images.map((v) => v.view), ["back", "left"]);
  assert.equal(submitted.auth, "Key test");
  const r = buildSculpt(mesh, { heightMm: 60, baseCutMm: 2 });
  const b = bounds(r.parts);
  assert.ok(Math.abs(b.size[2] - 58) < 0.01, b.size.join()); // 60 tall, 2 mm sliced off
  assert.ok(Math.abs(b.size[0] - 20) < 0.01 && Math.abs(b.size[1] - 40) < 0.01, b.size.join()); // upright: 10x20 footprint scaled x2
  assert.ok(r.checks.some((c) => c.text === "All parts are watertight"), JSON.stringify(r.checks));
  assert.ok(volume(r.parts[0]) > 0);
  delete process.env.FAL_KEY;
});

test("sculpt: each fal.ai tier asks for shape only, and costs add up", async () => {
  const { falRequest, engineCost, ENGINES } = await import("../server/sculpt.js");
  const img = { mediaType: "image/png", data: "eA==" };
  assert.deepEqual(Object.keys(ENGINES), ["test", "draft", "detailed", "best"]);
  assert.equal(falRequest("test", [img, img])[0], "fal-ai/trellis/multi");
  assert.equal(falRequest("test", [img])[0], "fal-ai/trellis");
  const [draft, d] = falRequest("draft", [img, img]);
  assert.equal(draft, "tripo3d/h3.5/image-to-3d");
  assert.equal(d.texture, false); assert.equal(d.pbr, false); assert.equal(d.geometry_quality, "standard");
  assert.equal(falRequest("detailed", [img])[1].geometry_quality, "detailed");
  assert.equal(falRequest("best", [img])[1].view_images, undefined);
  assert.equal(falRequest("best", [img, img, img, img, img])[1].view_images.length, 3);
  assert.throws(() => falRequest("meshy", [img]));
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  near(engineCost("draft", 1), 0.3);
  near(engineCost("draft", 3, true), 0.9);
  near(engineCost("detailed", 2, false), 0.45);
  near(engineCost("best", 1), 0.6);
  near(engineCost("best", 4, true), 0.8); // views, never one per photo
});

test("sculpt: gaps are closed and simplifying keeps the surface watertight", async () => {
  const { fillHoles, simplify } = await import("../server/sculpt.js");
  const { openEdges } = await import("../server/mesh.js");
  const { parts: [sphere] } = await runScript("s = sphere(20)");
  assert.equal(openEdges(sphere), 0);
  const many = sphere.triangles.length / 3;
  const small = simplify(sphere, Math.floor(many / 2));
  assert.ok(small.triangles.length / 3 <= many / 2, `${small.triangles.length / 3} of ${many}`);
  assert.equal(openEdges(small), 0);
  const holed = { positions: sphere.positions, triangles: sphere.triangles.slice(3) }; // one triangle missing
  assert.ok(openEdges(holed) > 0);
  const { mesh, filled } = fillHoles(holed);
  assert.equal(filled, 1);
  assert.equal(openEdges(mesh), 0);
});

test("sculpt: OBJ and STL files import", async () => {
  const { readMesh, buildSculpt } = await import("../server/sculpt.js");
  const obj = "v 0 0 0\nv 10 0 0\nv 0 10 0\nv 0 0 10\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n";
  const m = readMesh(Buffer.from(obj), "t.obj");
  assert.equal(m.triangles.length, 12);
  const stl = writeSTL((await runScript("a = box(10,20,10,z0=0)")).parts);
  const r = buildSculpt(readMesh(stl, "a.stl"), { heightMm: 40, baseCutMm: 0 });
  assert.ok(Math.abs(bounds(r.parts).size[2] - 40) < 0.01);
});

test("raised art: coin backing with a hang hole, all watertight", () => {
  const N = 120, rgba = Buffer.alloc(N * N * 4, 255);
  for (let y = 20; y < 100; y++) for (let x = 30; x < 90; x++) rgba.set(x < 60 ? [200, 40, 40, 255] : [30, 30, 30, 255], (y * N + x) * 4);
  const image = { width: N, height: N, rgba: rgba.toString("base64") };
  for (const backing of ["circle", "rounded"]) {
    const r = buildRelief(image, { widthMm: 50, backing, holeDia: 4, marginMm: 3, style: "raised" });
    assert.deepEqual(fails(r), []);
    assert.ok(r.checks.some((c) => c.text === "All parts are watertight"), JSON.stringify(r.checks));
    assert.ok(r.checks.some((c) => /Hang hole/.test(c.text)));
    const size = bounds(r.parts).size;
    assert.ok(Math.abs(size[0] - 50) < 1, backing + " width " + size[0]);
    assert.equal(r.params.backing, backing);
  }
});

test("versions: refine in place, undo, copy, delete", async () => {
  const store = await import("../server/store.js");
  const { parts } = await runScript("a = box(10,10,2,z0=0)");
  const { parts: bigger } = await runScript("a = box(20,10,2,z0=0)");
  const p = store.createProject("Refine me");
  store.addVersion(p.id, { mode: "cad", checks: [] }, { parts, script: "a = box(10,10,2,z0=0)" });
  const changed = store.replaceVersion(p.id, 1, { summary: "wider" }, { parts: bigger, script: "a = box(20,10,2,z0=0)" });
  assert.equal(changed.undo, 1);
  assert.match(store.versionData(p.id, 1).script, /20/);
  store.rateVersion(p.id, 1, { rating: 5 });
  const back = store.undoVersion(p.id, 1);
  assert.match(store.versionData(p.id, 1).script, /10,10/);
  assert.equal(back.rating, 5, "undo keeps the rating");
  assert.throws(() => store.undoVersion(p.id, 1), /nothing to undo/);
  const copy = store.copyVersion(p.id, 1);
  assert.equal(copy.n, 2);
  store.addChat(p.id, { role: "user", text: "hi", n: 1 });
  assert.equal(store.chat(p.id).length, 1);
  store.deleteVersion(p.id, 1);
  assert.deepEqual(store.getProject(p.id).versions.map((v) => v.n), [2]);
  store.deleteVersion(p.id, 2);
  assert.ok(!store.listProjects().some((x) => x.id === p.id), "last version deleted removes the project");
});

test("parts keep their own colours; extras beyond four are merged", async () => {
  const script = ["1,0.5,0", "0.5,0,0.8", "0,0.6,0.2", "1,0.9,0", "1,0.55,0.05"]
    .map((c, i) => `p${i} = box(5,5,2, at=(${i * 5},0,1)) | color(${c})`).join("\n");
  const r = await runScript(script);
  assert.deepEqual(r.parts.map((p) => p.slot), [1, 2, 3, 4, 1]);
  assert.equal(r.parts[0].color, "#ff8000");
});

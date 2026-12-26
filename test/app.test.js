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

test("script builds a two-color sign with real lettering", async () => {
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

test("image becomes a watertight multi-color plaque", () => {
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

test("round magnet: background cut away, smooth watertight colors, glue pocket in the back", () => {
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
  assert.equal(body.color, r.parts.find((p) => p.color === body.color && p !== body)?.color, "the sides take the outline color");
  const disc = Math.PI * 35 ** 2 * 4, pocket = Math.PI * 6.25 ** 2 * 3;
  assert.ok(Math.abs(volume(body) - (disc - pocket)) / disc < 0.01, `body volume ${volume(body)}`);
  assert.equal(new Set(r.parts.map((p) => p.slot)).size, 3);
  for (const p of r.parts) assert.ok(volume(p) > 0, p.name + " is inside out");
});

test("a mixed-color image edge is kept, not cut", () => {
  const w = 20, h = 20, rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([(i * 37) % 256, (i * 91) % 256, (i * 53) % 256, 255], i * 4);
  const r = buildRelief({ width: w, height: h, rgba: rgba.toString("base64") }, { widthMm: 40, removeBackground: true });
  assert.ok(r.checks.some((c) => /not one plain color/.test(c.text)));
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

test("3MF carries the chosen nozzle's printer, print and filament settings", async () => {
  const { parts } = await runScript(SIGN);
  const settings = (nozzle) => JSON.parse(strFromU8(unzipSync(write3MF(parts, "sign", nozzle && { nozzle }))["Metadata/project_settings.config"]));
  const std = settings(), fine = settings("0.2");
  assert.deepEqual(std.nozzle_diameter, ["0.4"]);
  assert.equal(std.printer_settings_id, "Bambu Lab P2S 0.4 nozzle");
  assert.deepEqual(fine.nozzle_diameter, ["0.2"]);
  assert.equal(fine.printer_settings_id, "Bambu Lab P2S 0.2 nozzle");
  assert.equal(fine.layer_height, "0.1");
  assert.equal(fine.filament_settings_id.length, 2);
  assert.match(fine.filament_settings_id[0], /0\.2 nozzle/);
  assert.deepEqual(fine.filament_colour, ["#000000", "#FFFFFF"]);
  assert.throws(() => write3MF(parts, "sign", { nozzle: "0.6" }), /0\.6 mm nozzle/);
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
  // Model data is sent compressed; fetch undoes it transparently.
  const mesh = await fetch(base + v + "/mesh.json", { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(mesh.headers.get("content-encoding"), "gzip");
  const asJson = await mesh.json();
  assert.ok(Array.isArray(asJson));
  // The user's own color: every part in that color changes, the 3MF with it, and Undo takes it back.
  const was = asJson[0].color.toLowerCase();
  const recolored = await (await json(v + "/recolor", "PUT", { from: was, to: "#123456" })).json();
  assert.equal(recolored.recolor[was], "#123456");
  assert.ok((await (await fetch(base + v + "/mesh.json")).json()).every((p) => p.color.toLowerCase() !== was));
  assert.equal((await json(v + "/recolor", "PUT", { from: "#abcdef", to: "#000000" })).status, 400);
  await json(v + "/undo", "POST", {});
  assert.equal((await (await fetch(base + v + "/mesh.json")).json())[0].color.toLowerCase(), was);
  // The 3D view reads it as binary, the same numbers; a thumbnail reads a lighter copy.
  const { loadMesh } = await import("../web/meshbin.js");
  const bin = await loadMesh(base + v + "/mesh.bin"), light = await loadMesh(base + v + "/thumb.bin");
  assert.deepEqual(bin.map((p) => [p.name, p.color, p.triangles.length]), asJson.map((p) => [p.name, p.color, p.triangles.length]));
  assert.ok(Math.abs(bin[0].positions[5] - asJson[0].positions[5]) < 1e-3);
  assert.ok(light[0].triangles.length > 0 && light[0].triangles.length <= bin[0].triangles.length);
  // A thumbnail drawn by a browser is kept; anything that is not a small PNG is refused.
  const { PNG } = await import("pngjs");
  const png = PNG.sync.write(new PNG({ width: 4, height: 4 })).toString("base64");
  assert.equal((await json(v + "/thumb.png", "PUT", { png: Buffer.from("not a png").toString("base64") })).status, 400);
  assert.equal((await json(v + "/thumb.png", "PUT", { png })).status, 200);
  assert.equal((await fetch(base + v + "/thumb.png")).headers.get("content-type"), "image/png");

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
  let submitted = null, falCalls = 0;
  const fake = createServer(async (req, res) => {
    const port = fake.address().port;
    if (req.url !== "/balance") falCalls++;
    if (req.url === "/model.glb") return res.end(glb);
    if (req.url === "/balance") return res.end("12.5");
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
  assert.ok(r.checks.some((c) => /^Watertight/.test(c.text)), JSON.stringify(r.checks));
  assert.ok(volume(r.parts[0]) > 0);

  // Through the app: the run is logged at list price, and fal's balance is reported as fal gives it.
  process.env.FAL_BALANCE_URL = `http://127.0.0.1:${fake.address().port}/balance`;
  const app = createApp().listen(0, "127.0.0.1");
  await new Promise((ok) => app.once("listening", ok));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const before = await (await fetch(base + "/api/spending")).json();
  const job = { name: "Spend", mode: "sculpt", images: [{ ...img, view: "front" }], sculpt: { engine: "draft", color: true, params: { heightMm: 40 } } };
  const { id } = await (await fetch(base + "/api/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(job) })).json();
  const events = await (await fetch(`${base}/api/jobs/${id}`)).text();
  assert.match(events, /"type":"done"/, events.slice(-400));
  const after = await (await fetch(base + "/api/spending")).json();
  assert.equal(after.balance, 12.5);
  assert.equal(after.runs, before.runs + 1);
  near0(after.total - before.total, 0.4); // Draft with color
  assert.equal(after.recent[0].name, "Spend");
  const listed = (await (await fetch(base + "/api/projects")).json()).find((p) => p.name === "Spend");
  near0(listed.cost, 0.4); // the gallery shows what the model cost
  // fal's file is kept byte for byte, with where it came from; a rebuild from it never calls fal again.
  const { versionFile } = await import("../server/store.js");
  const { readFileSync } = await import("node:fs");
  assert.ok(Buffer.from(readFileSync(versionFile(listed.id, 1, "original.glb"))).equals(glb), "original.glb is fal's file");
  const info = JSON.parse(readFileSync(versionFile(listed.id, 1, "original.json")));
  assert.equal(info.requestId, "r1");
  assert.equal(info.service, "fal.ai");
  const calls = falCalls;
  const tune = { mode: "tune", projectId: listed.id, n: 1, changes: { heightMm: 60 } };
  const { id: t2 } = await (await fetch(base + "/api/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(tune) })).json();
  assert.match(await (await fetch(`${base}/api/jobs/${t2}`)).text(), /"type":"done"/);
  assert.equal(falCalls, calls, "a rebuild does not call fal.ai");
  assert.ok(Buffer.from(readFileSync(versionFile(listed.id, 1, "original.glb"))).equals(glb), "and the original stays");
  // The shape as a .glb, no color: made from the original, saved with the model, same triangles.
  const res = await fetch(`${base}/api/projects/${listed.id}/v/1/shape.glb`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition"), /Spend-v1-shape\.glb/);
  const { readMesh } = await import("../server/sculpt.js");
  const shape = readMesh(Buffer.from(await res.arrayBuffer()), "s.glb"), whole = readMesh(glb, "o.glb");
  assert.equal(shape.triangles.length, whole.triangles.length);
  assert.ok(!shape.colors, "no color");
  assert.ok(versionFile(listed.id, 1, "shape.glb"), "saved with the model");
  assert.equal(falCalls, calls, "exporting does not call fal.ai");
  delete process.env.FAL_KEY;
  delete process.env.FAL_BALANCE_URL;
});

const near0 = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
test("sculpt: each fal.ai tier asks for shape only, and costs add up", async () => {
  const { falRequest, engineCost, ENGINES } = await import("../server/sculpt.js");
  const img = { mediaType: "image/png", data: "eA==" };
  assert.deepEqual(Object.keys(ENGINES), ["test", "draft", "blend", "detailed", "best"]);
  assert.equal(falRequest("blend", [img, img])[0], "fal-ai/trellis-2/multi");
  assert.equal(falRequest("blend", [img])[0], "fal-ai/trellis-2");
  near0(engineCost("blend", 3, false, true), 0.3);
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
  // fal's prices for Hunyuan 3D 3.6 (2026-12-26): $0.50 shape only with or without views, $1.30 textured, $1.70 textured with views.
  near(engineCost("best", 1), 0.5);
  near(engineCost("best", 4, true), 0.5); // views, never one per photo
  near(engineCost("best", 1, false, true), 1.3);
  near(engineCost("best", 3, false, true), 1.7);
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

/** A GLB from a Z-up mesh, stored Y-up, with optional per-vertex UVs and an embedded PNG texture. */
function meshGLB({ positions: P, triangles: T }, uv, png) {
  const pos = new Float32Array(P.length);
  for (let i = 0; i < P.length; i += 3) pos.set([P[i], P[i + 2], -P[i + 1]], i);
  const chunks = [Buffer.from(pos.buffer), Buffer.from(new Uint32Array(T).buffer)];
  if (uv) chunks.push(Buffer.from(new Float32Array(uv).buffer));
  if (png) chunks.push(png);
  const views = [], at = [0];
  chunks.forEach((c, i) => { views.push({ buffer: 0, byteOffset: at[i], byteLength: c.length }); at.push(at[i] + c.length + ((4 - (c.length % 4)) % 4)); });
  const bin = Buffer.concat(chunks.flatMap((c) => [c, Buffer.alloc((4 - (c.length % 4)) % 4)]));
  const prim = { attributes: { POSITION: 0 }, indices: 1, ...(uv && { material: 0 }) };
  if (uv) prim.attributes.TEXCOORD_0 = 2;
  const gltf = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [prim] }],
    buffers: [{ byteLength: bin.length }], bufferViews: views,
    accessors: [{ bufferView: 0, componentType: 5126, count: P.length / 3, type: "VEC3" }, { bufferView: 1, componentType: 5125, count: T.length, type: "SCALAR" },
      ...(uv ? [{ bufferView: 2, componentType: 5126, count: uv.length / 2, type: "VEC2" }] : [])],
    ...(png && { images: [{ bufferView: 3, mimeType: "image/png" }], textures: [{ source: 0 }], materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }] }),
  };
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(12); head.write("glTF", 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  const chunk = (data, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.write(type, 4, "ascii"); return Buffer.concat([h, data]); };
  return Buffer.concat([head, chunk(json, "JSON"), chunk(bin, "BIN\0")]);
}

test("sculpt color: a textured model is painted in its own colors and the 3MF carries Bambu paint", async () => {
  const { readMesh, buildSculpt } = await import("../server/sculpt.js");
  const { openEdges } = await import("../server/mesh.js");
  const { PNG } = await import("pngjs");
  const { parts: [ball] } = await runScript("s = sphere(20)");
  const img = new PNG({ width: 2, height: 1 });
  img.data.set([220, 30, 30, 255, 30, 40, 210, 255]); // red | blue
  const uv = [];
  for (let i = 0; i < ball.positions.length; i += 3) uv.push(ball.positions[i] > 0 ? 0.75 : 0.25, 0.5); // +x blue, -x red
  const src = readMesh(meshGLB(ball, uv, PNG.sync.write(img)), "m.glb");
  assert.ok(src.colors?.length === src.positions.length, "colors read from the texture");
  const plain = buildSculpt(src, { heightMm: 40 });
  assert.equal(plain.parts[0].paint, undefined); // color is opt-in
  const r = buildSculpt(src, { heightMm: 40, colors: 2 });
  const [part] = r.parts;
  assert.equal(Object.keys(part.palette).length, 2);
  const shades = Object.values(part.palette).map((h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16)));
  assert.ok(shades.some(([r, , b]) => r > 150 && b < 90) && shades.some(([r, , b]) => b > 150 && r < 90), JSON.stringify(part.palette));
  // Each half of the ball takes its own color.
  const P = part.positions, T = part.triangles, side = { 1: [0, 0], 2: [0, 0] };
  const area = (t) => { const [a, b, c] = [T[t], T[t + 1], T[t + 2]].map((v) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
    const u = [0, 1, 2].map((k) => b[k] - a[k]), w = [0, 1, 2].map((k) => c[k] - a[k]);
    return Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2; };
  for (let t = 0; t < T.length; t += 3) { const x = (P[T[t] * 3] + P[T[t + 1] * 3] + P[T[t + 2] * 3]) / 3; side[part.paint[t / 3]][x > 0 ? 1 : 0] += area(t); }
  const pure = Object.values(side).map(([neg, pos]) => Math.max(neg, pos) / (neg + pos));
  assert.ok(pure.every((f) => f > 0.9), JSON.stringify(side)); // by area: each half is its own color
  assert.equal(openEdges(part), 0);
  assert.ok(r.checks.some((c) => c.text === "Uses 2 colors"), JSON.stringify(r.checks));
  const zip = unzipSync(write3MF(r.parts, "ball"));
  const model = strFromU8(zip["3D/3dmodel.model"]), settings = JSON.parse(strFromU8(zip["Metadata/project_settings.config"]));
  assert.ok(model.includes('paint_color="8"'));
  assert.equal(settings.filament_colour.length, 2);
  assert.equal(settings.enable_support, "1");
});

test("sculpt: symmetry mirrors one half into a closed, symmetric figure; photos keep their views", async () => {
  const { buildSculpt, findSymmetry, viewSet, falRequest } = await import("../server/sculpt.js");
  const { openEdges } = await import("../server/mesh.js");
  const { parts: [body] } = await runScript("b = box(40, 24, 30, z0=0)");
  const { parts: [bump] } = await runScript("s = sphere(6) | move(16, 6, 22)");
  const n = body.positions.length / 3;
  const src = { positions: [...body.positions, ...bump.positions], triangles: [...body.triangles, ...bump.triangles.map((v) => v + n)], yUp: false };
  for (const symmetry of ["a", "b"]) {
    const [part] = buildSculpt(src, { heightMm: 30, baseCutMm: 0, symmetry }).parts;
    assert.equal(openEdges(part), 0, `side ${symmetry} closed`);
    assert.ok(findSymmetry(part.positions).error < 0.002, `side ${symmetry} symmetric`);
  }
  const img = (view) => ({ mediaType: "image/png", data: "eA==", view });
  const set = viewSet([img("skip"), img("back"), img("front"), img("left")]);
  assert.equal(set.front.view, "front");
  assert.deepEqual(set.views.map((v) => v.view), ["back", "left"]);
  assert.throws(() => viewSet([img("front"), img("back"), img("back")]), /two photos/);
  const [, input] = falRequest("best", [img("skip"), img("front"), img("back")], true);
  assert.deepEqual(input.view_images.map((v) => v.view), ["back"]);
  assert.equal(input.generate_type, "Normal");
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

test("parts keep their own colors; extras beyond four are merged", async () => {
  const script = ["1,0.5,0", "0.5,0,0.8", "0,0.6,0.2", "1,0.9,0", "1,0.55,0.05"]
    .map((c, i) => `p${i} = box(5,5,2, at=(${i * 5},0,1)) | color(${c})`).join("\n");
  const r = await runScript(script);
  assert.deepEqual(r.parts.map((p) => p.slot), [1, 2, 3, 4, 1]);
  assert.equal(r.parts[0].color, "#ff8000");
});

test("sculpt: Tripo takes front, left, back, right in order, with no gaps", async () => {
  const { falRequest, tripoViews } = await import("../server/sculpt.js");
  const pic = (data, view) => ({ mediaType: "image/png", data, view });
  const [, one] = falRequest("draft", [pic("AA==", "skip"), pic("BB==", "front")]);
  assert.equal(one.image_url, "data:image/png;base64,BB==");
  const [model, four] = falRequest("detailed", [pic("R", "right"), pic("B", "back"), pic("F", "front"), pic("L", "left")]);
  assert.equal(model, "tripo3d/h3.5/multiview-to-3d");
  assert.deepEqual(four.image_urls.map((u) => u.split(",")[1]), ["F", "L", "B", "R"]);
  assert.equal(four.geometry_quality, "detailed");
  // A back photo without a left one cannot be placed: front only, and the back is reported as unused.
  const gap = tripoViews([pic("F", "front"), pic("B", "back")]);
  assert.equal(gap.list.length, 1);
  assert.deepEqual(gap.unused, ["back"]);
  assert.equal(falRequest("draft", [pic("F", "front"), pic("B", "back")])[0], "tripo3d/h3.5/image-to-3d");
});

test("watertight: broken meshes are rebuilt into closed solids", async () => {
  const { isSolid, ensureSolid } = await import("../server/solid.js");
  const { volume } = await import("../server/mesh.js");
  const { parts: [ball] } = await runScript("s = sphere(20)");
  assert.ok(isSolid(ball));
  assert.equal(ensureSolid(ball).rebuilt, false);
  const T = ball.triangles, broken = { positions: ball.positions, triangles: T.filter((_, i) => Math.floor(i / 3) % 9 !== 0) };
  assert.ok(!isSolid(broken));
  const { mesh, rebuilt } = ensureSolid(broken, { detail: 80 });
  assert.ok(rebuilt && isSolid(mesh));
  const ratio = volume(mesh) / volume(ball);
  assert.ok(ratio > 0.9 && ratio < 1.12, `volume ratio ${ratio}`);
});

test("sculpt color: up to 4 colors, matched to the photos' own colors", async () => {
  const { readMesh, buildSculpt, photoPaints } = await import("../server/sculpt.js");
  const { PNG } = await import("pngjs");
  // A photo: light grey backdrop, an orange body with a white chest and a small black nose.
  const photo = new PNG({ width: 120, height: 120 });
  for (let y = 0; y < 120; y++) for (let x = 0; x < 120; x++) {
    const d = Math.hypot(x - 60, y - 60), o = (y * 120 + x) * 4;
    const c = d > 45 ? [205, 208, 212] : Math.hypot(x - 60, y - 40) < 6 ? [20, 16, 14] : y > 70 ? [245, 244, 240] : [214, 130, 60];
    photo.data.set([...c, 255], o);
  }
  const paints = photoPaints([{ mediaType: "image/png", data: PNG.sync.write(photo).toString("base64") }]);
  const hexes = paints.map((p) => p.rgb);
  assert.equal(paints.length, 3, JSON.stringify(hexes)); // the backdrop is not a color of the object
  // A model whose texture is a darker, duller render of the same three colors.
  const { parts: [ball] } = await runScript("s = sphere(20)");
  const tex = new PNG({ width: 3, height: 1 });
  tex.data.set([150, 95, 50, 255, 180, 178, 170, 255, 25, 22, 20, 255]);
  const uv = [];
  for (let i = 0; i < ball.positions.length; i += 3) { const z = ball.positions[i + 2]; uv.push(z > 30 ? 0.17 : z > 12 ? 0.5 : 0.83, 0.5); }
  const src = readMesh(meshGLB(ball, uv, PNG.sync.write(tex)), "m.glb");
  src.photoPaints = paints;
  const r = buildSculpt(src, { heightMm: 40, colors: 4 });
  const palette = Object.values(r.parts[0].palette);
  assert.equal(palette.length, 3, JSON.stringify(palette)); // up to 4, but only 3 are really there
  for (const h of palette) assert.ok(hexes.includes(h), `${h} printed in the photo's shade (${hexes})`);
  assert.ok(r.checks.some((c) => /matched to your photos/.test(c.text)));
  assert.ok(r.checks.some((c) => /^Watertight/.test(c.text)));
});

test("pieces laid apart become separate objects in the 3MF; touching parts stay one piece", async () => {
  const { parts } = await runScript(`box = box(20, 20, 20, z0=0) | color(0.5,0.5,0.5)
lid = box(20, 20, 4, z0=0) | move(40, 0, 0) | color(1,0.45,0)
knob = cylinder(r=3, h=3, z0=3.9) | move(40, 0, 0) | color(1,0.45,0)`);
  const model = strFromU8(unzipSync(write3MF(parts, "Box with lid"))["3D/3dmodel.model"]);
  const names = [...model.matchAll(/name="([^"]+)" type="model"><components>/g)].map((m) => m[1]);
  assert.deepEqual(names.sort(), ["box", "lid"]);
  assert.equal([...model.matchAll(/<item /g)].length, 2);
});

test("quick adjust rebuilds raised art from its source, free, and undo goes back", async (t) => {
  const N = 60, rgba = Buffer.alloc(N * N * 4, 255);
  for (let y = 15; y < 45; y++) for (let x = 15; x < 45; x++) rgba.set([200, 30, 30, 255], (y * N + x) * 4);
  const app = createApp().listen(0, "127.0.0.1");
  await new Promise((ok) => app.once("listening", ok));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const job = async (body) => {
    const { id } = await (await fetch(base + "/api/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
    const text = await (await fetch(`${base}/api/jobs/${id}`)).text();
    assert.match(text, /"type":"done"/, text.slice(-300));
    return JSON.parse(text.trim().split("\n\n").at(-1).slice(6));
  };
  const made = await job({ name: "Tile", mode: "relief", relief: { image: { width: N, height: N, rgba: rgba.toString("base64") }, widthMm: 40, backing: "rect" } });
  const width = async () => (await (await fetch(`${base}/api/projects/${made.projectId}`)).json()).versions.at(-1).params.widthMm;
  assert.equal(await width(), 40);
  await job({ mode: "tune", projectId: made.projectId, n: made.n, changes: { widthMm: 55, notASetting: 1 } });
  assert.equal(await width(), 55);
  await fetch(`${base}/api/projects/${made.projectId}/v/${made.n}/undo`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(await width(), 40);
});

test("one plate per color: same-color pieces share a plate, each plate holds one color", async () => {
  const { parts } = await runScript(`body = box(30, 30, 10, z0=0) | color(0.5,0.5,0.5)
ear_l = box(8, 8, 4, z0=0) | move(50, 0, 0) | color(1,0.45,0)
ear_r = box(8, 8, 4, z0=0) | move(70, 0, 0) | color(1,0.45,0)
nose = box(6, 6, 3, z0=0) | move(90, 0, 0) | color(0,0,0)`);
  const cfg = strFromU8(unzipSync(write3MF(parts, "Kit", { platePerPiece: true }))["Metadata/model_settings.config"]);
  const plates = [...cfg.matchAll(/<plate>([\s\S]*?)<\/plate>/g)].map((m) => [...m[1].matchAll(/object_id" value="(\d+)/g)].length);
  assert.deepEqual(plates.sort(), [1, 1, 2]);
  const together = strFromU8(unzipSync(write3MF(parts, "Kit"))["Metadata/model_settings.config"]);
  assert.equal([...together.matchAll(/<plate>/g)].length, 1);
});

test("library: archive keeps a model out of the gallery, bulk delete removes several", async (t) => {
  const app = createApp().listen(0, "127.0.0.1");
  await new Promise((ok) => app.once("listening", ok));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const send = (path, method, body) => fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const ids = [];
  for (const name of ["A", "B", "C"]) {
    const { id } = await (await send("/api/jobs", "POST", { mode: "script", script: "a = box(10,10,2,z0=0)", name })).json();
    const done = JSON.parse((await (await fetch(`${base}/api/jobs/${id}`)).text()).trim().split("\n\n").at(-1).slice(6));
    ids.push(done.projectId);
  }
  assert.equal((await send("/api/projects/bulk", "POST", { ids: [ids[0]], action: "archive" })).status, 200);
  let list = await (await fetch(base + "/api/projects")).json();
  assert.equal(list.find((p) => p.id === ids[0]).archived, true);
  await send("/api/projects/bulk", "POST", { ids: [ids[0]], action: "restore" });
  list = await (await fetch(base + "/api/projects")).json();
  assert.equal(list.find((p) => p.id === ids[0]).archived, undefined);
  await send("/api/projects/bulk", "POST", { ids: ids.slice(1), action: "delete" });
  list = await (await fetch(base + "/api/projects")).json();
  assert.ok(!list.some((p) => ids.slice(1).includes(p.id)));
  assert.equal((await send("/api/projects/bulk", "POST", { ids: ["../x"], action: "delete" })).status, 400);
});

test("my magnets: saved in settings, shown to the page, and checked", async (t) => {
  const app = createApp().listen(0, "127.0.0.1");
  await new Promise((ok) => app.once("listening", ok));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const put = (body) => fetch(base + "/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  assert.deepEqual((await (await fetch(base + "/api/settings")).json()).magnet, { dia: 6, thick: 2 });
  assert.equal((await put({ magnet: { dia: 10, thick: 3 } })).status, 200);
  assert.deepEqual((await (await fetch(base + "/api/settings")).json()).magnet, { dia: 10, thick: 3 });
  assert.equal((await put({ magnet: { dia: 0, thick: 3 } })).status, 400);
  const { magnetNote } = await import("../server/store.js");
  assert.match(magnetNote(), /10 × 3 mm/);
  await put({ magnet: { dia: 6, thick: 2 } });
});

test("settings: form defaults are saved and checked, and the key itself is never sent to the page", async (t) => {
  const app = createApp().listen(0, "127.0.0.1");
  await new Promise((ok) => app.once("listening", ok));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const put = (body) => fetch(base + "/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const before = (await (await fetch(base + "/api/settings")).json()).defaults;
  assert.equal((await put({ defaults: { reviews: 3, maxColors: 2 } })).status, 200);
  const s = await (await fetch(base + "/api/settings")).json();
  assert.equal(s.defaults.reviews, 3);
  assert.equal(s.defaults.maxColors, 2);
  assert.equal((await put({ defaults: { reviews: 9 } })).status, 400);
  assert.ok(!("falKey" in s), "the saved key must not reach the browser");
  assert.ok(!s.falHint || s.falHint.length === 4);
  await put({ defaults: { reviews: before.reviews, maxColors: before.maxColors } });
});

test("activity: the log lists calls newest first", async (t) => {
  const app = createApp().listen(0, "127.0.0.1");
  await new Promise((ok) => app.once("listening", ok));
  t.after(() => app.close());
  const r = await (await fetch(`http://127.0.0.1:${app.address().port}/api/activity`)).json();
  assert.ok(Array.isArray(r.entries));
  for (let i = 1; i < r.entries.length; i++) assert.ok(r.entries[i - 1].at >= r.entries[i].at);
});

test("raised art: a hang loop sits above the art in the rim's color, and can move along the top", () => {
  const N = 200, rgba = Buffer.alloc(N * N * 4, 255);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const d = Math.hypot(x - 100, y - 100);
      const c = d < 95 ? (d < 85 ? [110, 190, 175] : [60, 40, 20]) : null; // teal disc, brown rim
      if (c) rgba.set([...c, 255], (y * N + x) * 4);
    }
  const image = { width: N, height: N, rgba: rgba.toString("base64") };
  const plain = buildRelief(image, { widthMm: 50 });
  const span = (r, k) => { let lo = Infinity, hi = -Infinity; for (const p of r.parts) for (let i = k; i < p.positions.length; i += 3) { lo = Math.min(lo, p.positions[i]); hi = Math.max(hi, p.positions[i]); } return hi - lo; };
  const loop = buildRelief(image, { widthMm: 50, holeDia: 5, hang: "tab" });
  assert.ok(span(loop, 1) > span(plain, 1) + 5, "the loop adds height above the disc");
  assert.ok(loop.checks.some((c) => /Hang loop with a 5 mm hole at the top center/.test(c.text)), JSON.stringify(loop.checks));
  const highest = (r) => r.parts.map((p) => { let hi = -Infinity; for (let i = 1; i < p.positions.length; i += 3) hi = Math.max(hi, p.positions[i]); return [p.color, hi]; });
  const top = Math.max(...highest(loop).map(([, hi]) => hi));
  const dark = (hex) => parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5, 7), 16) < 300;
  assert.ok(highest(loop).filter(([, hi]) => hi > top - 0.01).every(([c]) => dark(c)), "the loop takes the brown rim color, not the teal");
  const moved = buildRelief(image, { widthMm: 50, holeDia: 5, hang: "tab", holeX: 12 });
  assert.ok(moved.checks.some((c) => /12 mm right of center/.test(c.text)));
  // Old models keep a hole inside when rebuilt: no hang setting means inside.
  const old = buildRelief(image, { widthMm: 50, holeDia: 4 });
  assert.ok(old.checks.some((c) => /inside the top/.test(c.text)));
});

test("raised art: 1–6 magnet pockets spread evenly inside the shape, with a wall round each", () => {
  const N = 200, rgba = Buffer.alloc(N * N * 4, 255);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (Math.hypot(x - 100, y - 100) < 95) rgba.set([60, 40, 20, 255], (y * N + x) * 4);
  const image = { width: N, height: N, rgba: rgba.toString("base64") };
  for (const n of [1, 2, 3, 4, 6]) {
    const r = buildRelief(image, { widthMm: 60, magnetDia: 6, magnetDepth: 2.2, magnetCount: n });
    assert.deepEqual(fails(r), []);
    assert.ok(r.checks.some((c) => (n === 1 ? /^Magnet pocket 6\.5 mm wide/ : new RegExp(`^${n} magnet pockets 6\\.5 mm wide`)).test(c.text)), JSON.stringify(r.checks));
  }
  assert.throws(() => buildRelief(image, { widthMm: 20, magnetDia: 6, magnetDepth: 2.2, magnetCount: 6 }), /magnets don't fit/);
  // Even spacing: the gap to the edge matches the gap between magnets; a deep pocket thickens the base.
  const four = buildRelief(image, { widthMm: 60, magnetDia: 6, magnetDepth: 2.2, magnetCount: 4 }).checks.find((c) => /magnet pockets/.test(c.text)).text;
  const [, edge, apart] = four.match(/([\d.]+) mm or more from the edge and ([\d.]+) mm or more apart/).map(Number);
  assert.ok(edge >= 3 && Math.abs(edge - apart) < 1.5, four);
  const deep = buildRelief(image, { widthMm: 60, magnetDia: 10, magnetDepth: 5, baseMm: 2 });
  assert.ok(deep.checks.some((c) => /Base made 6 mm thick \(was 2\)/.test(c.text)), JSON.stringify(deep.checks));
});

test("raised art: key parts stand out, colors at custom heights, face down, and where the hang hole is", () => {
  const N = 200, rgba = Buffer.alloc(N * N * 4, 255);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const d = Math.hypot(x - 100, y - 100);
      let c = d < 95 ? [110, 190, 175] : null; // teal disc: the background
      if (d < 50) c = [230, 140, 50]; // orange subject
      if (c && Math.abs(x - 100) < 3) c = [40, 25, 15]; // a dark line through it
      if (c) rgba.set([...c, 255], (y * N + x) * 4);
    }
  const image = { width: N, height: N, rgba: rgba.toString("base64") };
  const top = (r, hexColor) => Math.max(...r.parts.filter((p) => p.color.toLowerCase() === hexColor && p.name !== "body").flatMap((p) => p.positions.filter((_, i) => i % 3 === 2)));
  const auto = buildRelief(image, { widthMm: 60, style: "auto" });
  const [bg, line, fill] = ["#6ebeaf", "#280f0f", "#e68c32"].map((c) => Object.keys(auto.params.heights).find((k) => k.slice(1, 3) === c.slice(1, 3)) || c);
  assert.equal(auto.params.heights[bg], 0, JSON.stringify(auto.params.heights));
  assert.equal(Math.max(...Object.values(auto.params.heights)), 1);
  assert.ok(top(auto, bg) < top(auto, Object.keys(auto.params.heights).find((k) => auto.params.heights[k] === 1)) - 0.9);
  // Sinking is limited to the color layer, keeping 0.4 mm of it.
  const sunk = buildRelief(image, { widthMm: 60, style: "custom", heights: { [bg]: -3 } });
  assert.equal(sunk.params.heights[bg], -0.6);
  assert.ok(sunk.checks.some((c) => /can sink at most 0\.6 mm/.test(c.text)));
  // Face down turns a flat piece over (the colors at the bottom); with uneven tops it stays face up.
  const down = buildRelief(image, { widthMm: 60, faceDown: true, hang: "tab", holeDia: 5, holeX: 10 });
  const body = down.parts.find((p) => p.name === "body"), zs = body.positions.filter((_, i) => i % 3 === 2);
  assert.ok(Math.min(...zs) > 0.9, "the body sits on top of the color layer");
  assert.ok(down.params.holeAt[0] < 0, "turned over, right of center is on the left");
  assert.ok(buildRelief(image, { widthMm: 60, faceDown: true, style: "auto" }).checks.some((c) => /Printed face up/.test(c.text)));
});

test("raised art: smoothed letter edges stay in the letter's colors, not a third color near the blend", () => {
  const N = 240, rgba = Buffer.alloc(N * N * 4);
  const ink = [10, 10, 10], paper = [248, 240, 222], green = [52, 86, 64];
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      // A cream card with a black bar (a letter stroke) whose edges fade over 2 pixels, and a green leaf apart from it.
      const d = Math.abs(x - 80) - 8; // distance outside the bar's edge
      const t = Math.max(0, Math.min(1, (d + 1) / 3)); // 0 = ink, 1 = paper
      let c = ink.map((v, k) => Math.round(v + t * (paper[k] - v)));
      if (x > 170 && x < 220 && y > 20 && y < 220) c = green;
      rgba.set([...c, 255], (y * N + x) * 4);
    }
  const r = buildRelief({ width: N, height: N, rgba: rgba.toString("base64") }, { widthMm: 60, colors: 3, removeBackground: false });
  const leaf = r.parts.filter((p) => p.name !== "body" && parseInt(p.color.slice(3, 5), 16) > parseInt(p.color.slice(1, 3), 16) + 15);
  assert.equal(leaf.length, 1, r.parts.map((p) => p.color).join(","));
  const xs = leaf[0].positions.filter((_, i) => i % 3 === 0), cell = 60 / N, barRight = (80 + 8 + 2 - N / 2) * cell;
  assert.ok(Math.min(...xs) > barRight + 5, "no green along the bar's edges");
});

test("picture prompt: the rules file fills in with the idea, the looks and the width; Gemini picks colors and style unless told", async () => {
  const { picturePrompt, allStyles, ideaName } = await import("../web/picture.js");
  const { readFileSync } = await import("node:fs");
  const rules = readFileSync(new URL("../prompts/picture.md", import.meta.url), "utf8");
  const idea = 'our corgi in a Santa hat, and the words "THE RIOS FAMILY"';
  const p = picturePrompt({ rules, idea, widthMm: 80, colors: 4 });
  assert.match(p, /Create an image for this idea: our corgi in a Santa hat/);
  assert.match(p, /Choose the style that suits the idea best/, "no looks: Gemini leads");
  assert.match(p, /At most 4 colors/);
  assert.match(p, /unless the idea names its own colors/);
  assert.match(p, /80 mm wide/);
  assert.match(p, /at least 1% of the image width/, "0.8 mm of 80");
  assert.match(p, /at least 6\.3% of the image height/, "5 mm of 80");
  assert.match(p, /only if the idea includes words/);
  assert.doesNotMatch(p, /\{\w+\}|<!--|Filled in for you/, "placeholders filled, notes left out");
  const styles = allStyles([{ name: "Neon", text: "neon sign" }]);
  assert.equal(styles[0][0], "Neon", "your own looks first");
  assert.match(picturePrompt({ rules, idea, looks: [styles[1]], widthMm: 40, colors: 2 }), /Style: American traditional tattoo[\s\S]*At most 2 colors[\s\S]*at least 2% of the image width/);
  assert.match(picturePrompt({ rules, idea, looks: styles.slice(1, 3) }), /blend these looks: American traditional[^\n]*; and a vintage 1970s/);
  assert.equal(ideaName(idea), "THE RIOS FAMILY");
  assert.equal(ideaName("a fox in the snow, at night"), "a fox in the snow");
});

test("slicer view: toolpaths are read from a sliced file by layer, with widths, tools and arcs, skipping the prime tower", async () => {
  const { readToolpaths } = await import("../server/toolpaths.js");
  const { zipSync, strToU8 } = await import("fflate");
  const { writeFileSync } = await import("node:fs");
  const gcode = [
    "; filament_colour = #000000;#FFFFFF", "M83", "T0",
    "; Z_HEIGHT: 0.2", "; FEATURE: Outer wall", "; LINE_WIDTH: 0.42",
    "G1 X10 Y10", "G1 X20 Y10 E1", "G1 X20 Y20 E1", "G1 X30 Y30", // a travel ends the path
    "; FEATURE: Prime tower", "G1 X200 Y200 E5",
    "; Z_HEIGHT: 0.4", "; FEATURE: Top surface", "T1", "; LINE_WIDTH: 0.45",
    "G1 X10 Y10", "G3 X20 Y10 I5 J0 E2",
  ].join("\n");
  const file = join(process.env.PRINT_STUDIO_DATA, "sliced.gcode.3mf");
  writeFileSync(file, zipSync({ "Metadata/plate_1.gcode": strToU8(gcode) }));
  const tp = readToolpaths(file);
  assert.deepEqual(tp.colors, ["#000000", "#FFFFFF"]);
  assert.deepEqual(tp.layers.map((l) => l.z), [0.2, 0.4]);
  assert.deepEqual(tp.layers[0].paths, [[0, 0.42, 10, 10, 20, 10, 20, 20]], "the prime tower is left out");
  const arc = tp.layers[1].paths[0];
  assert.equal(arc[0], 1); assert.equal(arc[1], 0.45);
  assert.ok(arc.length > 10, "an arc becomes short steps");
  assert.deepEqual(arc.slice(-2), [20, 10]);
});

test("plates: pieces that don't fit one plate are packed onto as few as it takes, on the bed, apart, clear of the purge tower", async () => {
  const { pieces, platePlan } = await import("../server/threemf.js");
  const { unzipSync, strFromU8 } = await import("fflate");
  const frame = `frame = box(167.6, 218.6, 10, z0=0) | cut(box(127.6, 178.6, 12, z0=-1)) | color(0.1,0.1,0.1)
back = box(131, 182, 2.4, z0=0) | move(160, 0, 0) | color(0.1,0.1,0.1)
stand = box(40, 120, 4, z0=0) | move(270, 0, 0) | color(0.1,0.1,0.1)`;
  for (const [script, colored] of [[frame, false], [frame.replace(/stand = (.*)color\(0.1,0.1,0.1\)/, "stand = $1color(0.8,0.1,0.1)"), true]]) {
    const { parts, checks } = await runScript(script);
    assert.match(checks[0].text, /3 pieces print on \d plates/);
    assert.equal(checks[0].level, "ok");
    const xml = unzipSync(write3MF(parts, "frame"));
    const items = [...strFromU8(xml["3D/3dmodel.model"]).matchAll(/transform="([^"]+)"/g)].map((m) => m[1].split(" ").map(Number));
    const plates = [...strFromU8(xml["Metadata/model_settings.config"]).matchAll(/<plate>([\s\S]*?)<\/plate>/g)].map((m) => [...m[1].matchAll(/object_id" value="(\d+)"/g)].map((x) => +x[1] - parts.length - 1));
    assert.equal(plates.length, 2, "two plates, not three");
    assert.equal(platePlan(parts).plates, 2);
    const { box, groups } = pieces(parts);
    const cols = Math.ceil(Math.sqrt(plates.length));
    plates.forEach((ks, p) => {
      const origin = [(p % cols) * 256 * 1.2, -Math.floor(p / cols) * 256 * 1.2];
      const feet = ks.map((k) => {
        const [a, b, , c, d] = items[k], [tx, ty] = items[k].slice(9, 11), bx = box[groups[k][0]];
        const corners = [[bx.min[0], bx.min[1]], [bx.max[0], bx.max[1]]].map(([x, y]) => [x * a + y * c + tx - origin[0], x * b + y * d + ty - origin[1]]);
        return [Math.min(corners[0][0], corners[1][0]), Math.min(corners[0][1], corners[1][1]), Math.max(corners[0][0], corners[1][0]), Math.max(corners[0][1], corners[1][1])];
      });
      for (const f of feet) assert.ok(f[0] >= 9.9 && f[1] >= 9.9 && f[2] <= 246.1 && f[3] <= 246.1, `on the bed: ${f.map(Math.round)}`);
      for (let i = 0; i < feet.length; i++) for (let j = i + 1; j < feet.length; j++) {
        const [r, o] = [feet[i], feet[j]];
        assert.ok(r[2] + 7.9 <= o[0] || o[2] + 7.9 <= r[0] || r[3] + 7.9 <= o[1] || o[3] + 7.9 <= r[1], "8 mm apart");
      }
      if (colored) for (const f of feet) assert.ok(f[0] >= 60 || f[3] <= 135 || f[1] >= 215, `clear of the tower corner: ${f.map(Math.round)}`);
    });
  }
  // A layout that fits one plate stays as designed, untouched.
  const { parts } = await runScript(`a = box(50, 50, 5, z0=0) | color(1,0,0)\nb = box(50, 50, 5, z0=0) | move(70, 0, 0) | color(1,0,0)`);
  assert.match(strFromU8(unzipSync(write3MF(parts, "x"))["3D/3dmodel.model"]), /transform="1 0 0 0 1 0 0 0 1 [\d.]+ 128 0"[\s\S]*transform="1 0 0 0 1 0 0 0 1 [\d.]+ 128 0"/);
});

test("belt: watertight plates that fit the printer, hinges on both sides of each joint, pins listed; art pockets centred", async () => {
  const { buildBelt, keyPocket, KEY_BASE } = await import("../server/belt.js");
  const { isSolid } = await import("../server/solid.js");
  const r = buildBelt({ lengthMm: 700, sidePlates: 3, centerWidth: 200, centerHeight: 140 });
  assert.equal(r.parts.length, 7);
  assert.deepEqual(r.parts.map((p) => p.name), ["left 3", "left 2", "left 1", "center plate", "right 1", "right 2", "right 3"]);
  for (const p of r.parts) assert.ok(isSolid(p), `${p.name} is solid`);
  assert.ok(r.checks.some((c) => /7 plates, printed on \d build plate/.test(c.text)), r.checks.map((c) => c.text).join("\n"));
  assert.equal(r.pins.length, 6);
  assert.ok(r.pins.every((l) => l > 40 && l < 80));
  assert.equal(fails(r).length, 0);
  // Every plate prints within the bed.
  for (const p of r.parts) { const b = bounds([p]); assert.ok(b.max[0] - b.min[0] < 256 && b.max[1] - b.min[1] < 256, p.name); }
  // A looser hinge is bigger holes, so a little less plastic.
  const loose = buildBelt({ hinge: "loose" });
  assert.ok(volume(loose.parts[3]) < volume(r.parts[3]));
  // Too big a center plate for the length is refused.
  assert.throws(() => buildBelt({ lengthMm: 260, sidePlates: 4, centerWidth: 240 }), /too little room/);

  // The art piece's pocket: inside a big enough piece, not a small one.
  const w = 160, h = 120, rgba = Buffer.alloc(w * h * 4, 255);
  for (let i = 0; i < w * h; i++) if (Math.hypot((i % w) - 80, Math.floor(i / w) - 60) < 50) rgba.set([200, 30, 30, 255], i * 4);
  const art = buildRelief({ width: w, height: h, rgba: rgba.toString("base64") }, { widthMm: 80, backing: "rounded", beltKey: true, magnetDia: 6, baseMm: 1 });
  assert.ok(art.checks.some((c) => /Belt key pocket in the back, centred/.test(c.text)));
  assert.ok(art.checks.some((c) => /No magnet pockets/.test(c.text)));
  assert.ok(art.parts.every((p) => isSolid(p)));
  assert.ok(bounds(art.parts).max[2] >= KEY_BASE);
  // The same piece at the same thickness without the pocket: the difference is the pocket, about 340 mm² × 1.8 mm.
  const plain = buildRelief({ width: w, height: h, rgba: rgba.toString("base64") }, { widthMm: 80, backing: "rounded", baseMm: KEY_BASE });
  const pocket = volume(plain.parts[0]) - volume(art.parts[0]);
  assert.ok(pocket > 520 && pocket < 700, `pocket ${pocket}`);
  const box = { positions: [-20, -20, 0, 20, -20, 0, 20, 20, 0, -20, 20, 0, -20, -20, 5, 20, -20, 5, 20, 20, 5, -20, 20, 5],
    triangles: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7] };
  assert.equal(keyPocket(box).inside, true);
  assert.equal(keyPocket(box, 15, 0).inside, false);
});

test("belt art: each plate's picture becomes keyed raised art in the belt's 4 colors, on as few build plates as it takes; prompts fill in", async () => {
  const { buildBelt } = await import("../server/belt.js");
  const { isSolid } = await import("../server/solid.js");
  const { volume } = await import("../server/mesh.js");
  const { printLayout } = await import("../server/threemf.js");
  const { beltPrompt, colorName } = await import("../web/picture.js");
  const pic = (w, h) => { const rgba = Buffer.alloc(w * h * 4, 255); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const e = ((x - w / 2) / (w * 0.45)) ** 2 + ((y - h / 2) / (h * 0.45)) ** 2; if (e < 1) rgba.set(e < 0.4 ? [190, 20, 40, 255] : [30, 90, 200, 255], (y * w + x) * 4); } return { width: w, height: h, rgba: rgba.toString("base64") }; };
  const r = buildBelt({ color: "#C9A227", palette: ["#111111", "#FFFFFF", "#C8102E"], pieces: { "center plate": { style: "raised" }, "side 1": { widthMm: 60 } } }, { "center plate": pic(300, 200), "side 1": pic(200, 200), "side 2": pic(200, 160), "side 3": pic(200, 200) });
  const art = r.parts.filter((p) => / art/.test(p.name));
  assert.equal(new Set(art.map((p) => p.name.replace(/ art.*/, ""))).size, 7, "art on all 7 plates");
  assert.deepEqual(r.params.pictures.sort(), ["center plate", "side 1", "side 2", "side 3"]);
  // Held to the plates' gold plus black, white and red: the blue in the pictures became the nearest of those.
  assert.ok(new Set(r.parts.map((p) => p.color.toLowerCase())).size <= 4);
  assert.ok(art.every((p) => ["#111111", "#ffffff", "#c8102e", "#c9a227"].includes(p.color.toLowerCase())), art.map((p) => p.color).join());
  // By default the art keeps the pictures' own colors: the red and the blue, besides the plates' gold.
  const own = buildBelt({}, { "center plate": pic(300, 200) });
  const ownColors = [...new Set(own.parts.filter((p) => / art/.test(p.name)).map((p) => p.color.toLowerCase()))];
  const near = (c, r, g, b) => Math.hypot(parseInt(c.slice(1, 3), 16) - r, parseInt(c.slice(3, 5), 16) - g, parseInt(c.slice(5, 7), 16) - b) < 60;
  assert.ok(ownColors.some((c) => near(c, 190, 20, 40)) && ownColors.some((c) => near(c, 30, 90, 200)), ownColors.join());
  // Every part knows where it sits on the finished belt; art sits on top of its plate.
  assert.ok(r.parts.every((p) => p.assembled?.length === 6));
  assert.ok(art.every((p) => p.assembled[5] === 6));
  // A side piece given a width is that wide.
  const s1 = r.parts.filter((p) => p.name.startsWith("left 1 art")), b = bounds(s1);
  assert.ok(Math.abs(b.max[0] - b.min[0] - 60) < 1.5, `${b.max[0] - b.min[0]}`);
  const layout = printLayout(r.parts);
  assert.ok(layout.beds.length <= 4, `${layout.beds.length} build plates`);
  // Plates and art never share a build plate (the art may print with the 0.2 nozzle).
  for (const bed of layout.beds.keys()) assert.equal(new Set(layout.pieces.filter((pc) => pc.plate === bed).map((pc) => r.parts[pc.parts[0]].printGroup)).size, 1);
  // Fitted art stays inside its plate; a width past the plate is allowed but noted.
  assert.ok(!r.checks.some((c) => /reaches over the hinges/.test(c.text)));
  const wide = buildBelt({ pieces: { "center plate": { widthMm: 230 } } }, { "center plate": pic(300, 200) });
  assert.ok(wide.checks.some((c) => /center plate art is 2\d\d mm wide, \d+ mm more than its plate/.test(c.text)), wide.checks.map((c) => c.text).join("\n"));
  // Thin enough: plate plus glued art stays under 11 mm; magnets add about 2 mm and every part stays solid.
  const thick = (b) => +b.checks.find((c) => /^Thickness/.test(c.text)).text.match(/([\d.]+) mm in all/)[1];
  assert.ok(thick(r) <= 11, `${thick(r)} mm`);
  const mag = buildBelt({ artHold: "magnets", magnet: { dia: 6, thick: 2 } }, { "center plate": pic(300, 200), "side 1": pic(200, 200) });
  assert.ok(mag.parts.every((p) => isSolid(p)));
  assert.ok(thick(mag) <= 13.5, `${thick(mag)} mm`);
  assert.ok(mag.checks.some((c) => /Magnets: \d+ of your 6 × 2 mm magnets/.test(c.text)));
  assert.ok(volume(mag.parts.find((p) => p.name === "center plate")) < volume(r.parts.find((p) => p.name === "center plate")) - 50);
  assert.equal(layout.pieces.length, 14);
  // Plates only or art only: one print each; the plates keep the art's magnet pockets.
  const magArt = { "center plate": pic(300, 200), "side 1": pic(200, 200) };
  const platesOnly = buildBelt({ artHold: "magnets", magnet: { dia: 6, thick: 2 }, build: "plates" }, magArt);
  const artOnly = buildBelt({ artHold: "magnets", magnet: { dia: 6, thick: 2 }, build: "art", artNozzle: "0.2" }, magArt);
  assert.ok(platesOnly.parts.every((p) => p.printGroup === "plates") && platesOnly.parts.length === mag.parts.filter((p) => p.printGroup === "plates").length);
  assert.equal(volume(platesOnly.parts.find((p) => p.name === "center plate")).toFixed(1), volume(mag.parts.find((p) => p.name === "center plate")).toFixed(1));
  assert.ok(artOnly.parts.length && artOnly.parts.every((p) => p.printGroup === "art"));
  assert.ok(!artOnly.checks.some((c) => /^Pins/.test(c.text)) && artOnly.checks[0].text.includes("0.2 nozzle"), artOnly.checks[0].text);
  // Prompts: the big one and a side one, with sizes, shape and the palette by name.
  const big = beltPrompt({ rules: "{role} | {theme} | {idea} | {shape} | {palette} | {letters}", theme: "the Gridiron Gods league", idea: "", center: true, widthMm: 192, heightMm: 132, palette: ["#C9A227", "#111111", "#FFFFFF", "#C8102E"] });
  assert.match(big, /big centerpiece/); assert.match(big, /Gridiron Gods/); assert.match(big, /Landscape/); assert.match(big, /metallic gold \(#C9A227\), black/); assert.match(big, /CHAMPION/);
  const side = beltPrompt({ rules: "{role} | {shape}", center: false, widthMm: 80, heightMm: 70, palette: ["#C9A227"] });
  assert.match(side, /side plate emblem for a championship title belt \| A square image/);
  assert.equal(colorName("#0a0a0a"), "black (#0A0A0A)");
});

test("flexi: a lying body is cut into linked segments with hidden joints that never touch", async () => {
  const { flexify } = await import("../server/flexi.js");
  const { isSolid } = await import("../server/solid.js");
  const { parts: [snake] } = await runScript(`snake = cyl(6, 160, segs=48, axis=x, at=(0, 0, 5)) | add(sphere(9, segs=48, at=(-82, 0, 8))) | cut(box(400, 60, 10, at=(0, 0, -5)))`);
  const before = volume(snake);
  const r = flexify(snake, { flexiGap: 0.4 });
  assert.ok(r.joints.length >= 5, `${r.joints.length} joints`);
  assert.ok(isSolid(r.mesh));
  const ratio = volume(r.mesh) / before;
  assert.ok(ratio > 0.8 && ratio < 1, `volume ratio ${ratio}`);
  assert.ok(r.notes.some((n) => /hidden joints/.test(n.text)));
  // Segments: one more than the joints, each its own closed shell.
  const { default: Module } = await import("manifold-3d");
  const w = await Module(); w.setup();
  const mesh = new w.Mesh({ numProp: 3, vertProperties: Float32Array.from(r.mesh.positions), triVerts: Uint32Array.from(r.mesh.triangles) });
  mesh.merge();
  assert.equal(new w.Manifold(mesh).decompose().length, r.joints.length + 1);
  assert.equal(bounds([r.mesh]).min[2] >= -1e-6, true);
  // Chosen places: kept where they fit, the rest left out with a note; the layout says where each one is.
  const auto = r.layout.joints.map((j) => j.at);
  assert.ok(auto.every((t, i) => t > 0 && t < 1 && (!i || t > auto[i - 1])));
  const c = flexify(snake, { flexiGap: 0.4, flexiJoints: [0.4, 0.42, 0.7, 0.01] });
  assert.deepEqual(c.layout.joints.map((j) => Math.round(j.at * 100)), [40, 70]);
  assert.ok(c.notes.some((n) => n.level === "warn" && /left out/.test(n.text) && /too close/.test(n.text)));
  assert.ok(isSolid(c.mesh));
  assert.throws(() => flexify(snake, { flexiJoints: [0.005] }), /none of the chosen/);
});

test("printers: each printer's project uses its own Bambu profiles and build plate", async () => {
  const { write3MF, platePlan } = await import("../server/threemf.js");
  const { withBed, BED } = await import("../server/mesh.js");
  const { PRINTERS } = await import("../server/printers.js");
  const { unzipSync, strFromU8 } = await import("fflate");
  const { parts: long } = await runScript(`b = box(300, 40, 10, at=(0, 0, 5))`);
  assert.ok(platePlan(long).tooBig, "300 mm is too long for a 256 mm plate");
  withBed("h2d", () => assert.ok(!platePlan(long).tooBig, "but fits the H2D's 350 mm plate"));
  assert.equal(BED.id, "p2s", "the plate goes back to the printer in Settings");
  const { parts: small } = await runScript(`b = box(20, 20, 10, at=(0, 0, 5))`);
  for (const [id, p] of Object.entries(PRINTERS)) for (const nozzle of ["0.4", "0.2"]) {
    const zip = unzipSync(write3MF(small, "cube", { printer: id, nozzle }));
    const settings = JSON.parse(strFromU8(zip["Metadata/project_settings.config"]));
    assert.equal(settings.printer_model, p.machine, id);
    assert.equal(settings.printable_area[2].trim(), `${p.bed.x}x${p.bed.y}`, id);
    assert.ok(settings.nozzle_diameter.every((d) => d === nozzle), `${id} ${nozzle}`);
  }
});

test("a picture on black: the soft gray edge of a white rim stays white; a real dark outline stays dark", () => {
  // A disc on black with the 2-pixel gray fade a drawing program leaves at its edge; dark brown and red inside, so
  // the darkest filament is in play. With ring, a 12-pixel dark brown outline runs round the edge.
  const darkAtRim = (ring) => {
    const N = 200, rgba = Buffer.alloc(N * N * 4);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const d = Math.hypot(x - 100, y - 100), fade = Math.max(0, Math.min(1, (92 - d) / 2));
      const inner = ring && d > 78 ? [67, 26, 23] : d < 30 ? [67, 26, 23] : d < 50 ? [163, 29, 47] : [252, 251, 249];
      rgba.set([...inner.map((v) => Math.round(v * fade)), 255], (y * N + x) * 4);
    }
    const r = buildRelief({ width: N, height: N, rgba: rgba.toString("base64") }, { widthMm: 80, removeBackground: true, colors: 3 });
    const lum = (c) => parseInt(c.slice(1, 3), 16) + parseInt(c.slice(3, 5), 16) + parseInt(c.slice(5, 7), 16);
    const P = r.parts.filter((p) => p.name !== "body").sort((a, b) => lum(a.color) - lum(b.color))[0].positions;
    let n = 0;
    for (let i = 0; i < P.length; i += 3) if (Math.hypot(P[i], P[i + 1]) > 38) n++; // the disc is ~40 mm across the radius
    return n;
  };
  assert.equal(darkAtRim(false), 0, "no dark specks on the white rim");
  assert.ok(darkAtRim(true) > 100, "the real outline ring is kept");
});

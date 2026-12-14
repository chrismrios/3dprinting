import { Worker } from "node:worker_threads";
import { expandText } from "./text.js";
import { parseSTL, seat, checkPrintability } from "./mesh.js";
import { hex, assignFilaments } from "./colors.js";

function inWorker(workerData, timeoutMs) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./engine-worker.js", import.meta.url), { workerData });
    const timer = setTimeout(() => { worker.terminate(); reject(new Error(`script took longer than ${timeoutMs / 1000}s; simplify it`)); }, timeoutMs);
    worker.once("message", (m) => { clearTimeout(timer); worker.terminate(); m.error ? reject(new Error(m.error)) : resolve(m); });
    worker.once("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

let specCache;
export const languageSpec = async () => (specCache ??= (await inWorker({ spec: true }, 10000)).spec);

/** Script -> seated, coloured parts plus checks and a rendered preview. */
export async function runScript(script, { timeoutMs = 60000, strict = true } = {}) {
  const body = script.replace(/^\s*units\s*\([^)]*\)\s*$/gm, "");
  const result = await inWorker({ script: `units("mm")\n${expandText(body)}`, strict }, timeoutMs);
  // The engine lists parts alphabetically; keep the order the script defines them in.
  const order = (name) => { const i = body.search(new RegExp(`^\\s*${name}\\s*=`, "m")); return i < 0 ? Infinity : i; };
  result.parts.sort((a, b) => order(a.name) - order(b.name));
  const parts = result.parts.map(({ name, color, stl }) => ({ name, color: color ? hex(color) : "#c8c8c8", ...parseSTL(Buffer.from(stl)) }));
  const merged = assignFilaments(parts);
  seat(parts);
  const checks = checkPrintability(parts);
  if (merged) checks.push({ level: "warn", text: "More than 4 colours: the extra ones were merged into the closest match" });
  return { parts, checks, png: Buffer.from(result.png), closeup: Buffer.from(result.closeup), report: result.text };
}

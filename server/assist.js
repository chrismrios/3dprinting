// Prompt builder: turns a short idea into what each kind of model needs. Picture and figure prompts are written for
// an image generator (Gemini) whose pictures the user pastes back into the app; design prompts go straight to Claude
// here. Runs on a small, fast model through the user's Claude subscription.
import { askClaude } from "./llm.js";
import { extractJson } from "./generate.js";
import { myMagnet, magnetNote } from "./store.js";
import { BED } from "./mesh.js";

const NOZZLE_MM = 0.4;

const common = () => `You write prompts for a person making 3D prints on a Bambu Lab ${BED.name} (${BED.x} × ${BED.y} mm plate) with a 4-color AMS (0.4 mm nozzle).
Write in US English. Answer with one \`\`\`json block only, no other text. Tips are about the picture or the app settings only, never print order or slicer steps.`;

// When the user leaves size or colors on Auto, the model chooses what suits the idea.
const AUTO_COLORS = "as few solid colors as the idea really needs (1 to 4; one is fine when color adds nothing)";

function system(kind, { sizeMm, colors }) {
  if (kind === "art") {
    // The thinnest line that survives at this size, as a share of the picture's width.
    const line = sizeMm ? Math.max(1, Math.ceil(((2.5 * NOZZLE_MM) / sizeMm) * 1000) / 10) : null;
    const size = sizeMm ? `about ${sizeMm} mm wide` : "of a size you choose for its use (keychain 35-50 mm, magnet or badge 50-70 mm, coaster 90-100 mm)";
    const thin = line ? `at least ${line}% of the image width (thinner disappears at ${sizeMm} mm)` : "at least 1 mm wide at the size you choose (about 2% of the width at 50 mm)";
    const count = colors ? `at most ${colors} solid color${colors > 1 ? "s" : ""}, fewer if the picture reads well with fewer` : AUTO_COLORS;
    return `${common()}
The user will paste your prompt into Gemini to make a picture, then the app turns the picture into a flat,
multi-color printed badge, coin, magnet, keychain or coaster ${size}.
What prints well: flat vector art like an enamel pin or sticker; ${count} plus a plain white background;
no gradients, shading, glow, texture, noise or photo detail; every line, gap and letter stroke ${thin}; bold, chunky shapes; at most 2-3 short words of text, large and bold;
centered on a square canvas with even margins; strong contrast between neighbouring colors.
JSON fields: "name" (2-4 words), "prompt" (one paragraph for Gemini, naming each color), "settings" (for the app:
"widthMm" number${sizeMm ? ` (${sizeMm})` : ""}, "backing" one of outline|circle|rounded|rect, "style" flat|raised, "colors" the number of colors, "magnetDia" mm or 0, "magnetCount" 1-6 (2 or more for pieces over about 70 mm),
"holeDia" mm or 0 — a keychain gets a 4 mm hole, a fridge magnet magnetDia ${myMagnet().dia} (the user's ${myMagnet().dia} × ${myMagnet().thick} mm magnets) unless the user says otherwise),
"tips" (up to 3 short strings).`;
  }
  if (kind === "sculpt") {
    return `${common()}
The user will paste your prompts into Gemini to make reference pictures of ONE character or object, then send them to an
image-to-3D AI (Tripo) that builds a printable figure ${sizeMm ? `about ${sizeMm} mm tall` : "of a sensible height you choose (40-120 mm)"} from them. Tripo combines a front, a left side
and a back view, so write three prompts that describe the SAME design identically (copy the description word for word
in each) and differ only in the view: straight front view, straight left side profile, straight back view.
What works: full body in frame with feet or base visible; plain light grey studio background; soft even light, no strong
shadows; orthographic, camera at mid height; toy or vinyl-figure look with chunky, solid shapes; no thin parts (whiskers,
loose hair strands, thin tails, separate fingers, thin weapons) since they break at small sizes; limbs close to the body;
standing on a small flat base if it would tip over; ${!colors ? `${AUTO_COLORS}, clearly separated, no gradients` : colors === 1 ? "one color, like a plain resin figure" : `at most ${colors} clearly separated solid colors (fewer is fine), no gradients`}.
JSON fields: "name" (2-4 words), "prompts" ({"front", "side", "back"} each one paragraph for Gemini), "settings" (for the app:
"engine" "draft" or "detailed", "color" true/false, "figColors" the number of colors (2-4), "heightMm" ${sizeMm || "number"}), "tips" (up to 3 short strings,
e.g. mark the photos Front / Left side / Back in the app).`;
  }
  return `${common()}
The user describes something to design; Claude in this app will model it in CAD (boxes, holders, stands, signs, parts).
Write the prompt Claude should get: what it is and what it is for, key dimensions in millimetres (${sizeMm ? `about ${sizeMm} mm overall` : "choose a size that suits its use and what it must hold; estimate sensibly and say so when unsure"}),
what it must fit (devices, screws, magnets with exact sizes if known), tolerances for fits (0.2-0.3 mm per side),
printability (flat base, no unsupported overhangs past 45°, walls at least 1.2 mm), and ${colors ? `at most ${colors} color${colors > 1 ? "s" : ""}, and fewer when the idea does not need them (one is fine)` : AUTO_COLORS}, saying what
each color is for. Do not add colors or size requirements the idea does not call for. ${magnetNote()}
JSON fields: "name" (2-4 words), "prompt" (one paragraph), "questions" (up to 3 short things to measure or decide, if any), "tips" (up to 2).`;
}

/** { kind: design|art|sculpt, idea, sizeMm, colors, use } → what the builder suggests. */
export async function buildPrompt({ kind, idea, sizeMm, colors, use }, { signal } = {}) {
  if (!["design", "art", "sculpt"].includes(kind)) throw new Error("pick what you are making first");
  if (!String(idea || "").trim()) throw new Error("describe your idea in a few words");
  // Empty means Auto: the model picks a size and color count that suit the idea.
  const size = +sizeMm > 0 ? Math.max(10, Math.min(250, +sizeMm)) : 0;
  const n = +colors > 0 ? Math.max(1, Math.min(4, Math.round(+colors))) : 0;
  const reply = await askClaude({
    system: system(kind, { sizeMm: size, colors: n }),
    prompt: `Idea: ${String(idea).slice(0, 2000)}${use ? `\nUse: ${use}` : ""}\nSize: ${size ? `${size} mm` : "auto"}\nColors: ${n ? `at most ${n}` : "auto"}`,
    model: process.env.ASSIST_MODEL || "haiku", signal, timeoutMs: 120000,
  });
  const out = extractJson(reply);
  if (!out) throw new Error("the prompt builder did not answer properly; try again");
  return { kind, ...out };
}

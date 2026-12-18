// The picture prompt for raised art, as JSON for Gemini (or any image AI). Two parts:
//  - the idea: subject, style, layout, colors and lettering. Ideas come filled in from the user's description and
//    words, and the user flips through them (or edits any field) until one looks right;
//  - the rules, always included: what traces and prints cleanly at the chosen width (flat fills, thick outlines,
//    big lettering, a plain background). The user can rewrite them in Settings.

/** Built-in looks, each with the layout and colors that suit it. The user adds their own looks in Settings. */
export const STYLES = [
  ["Traditional tattoo", "American traditional tattoo flash: heavy black outlines, a bold limited palette, classic motifs like roses, banners, stars and swallows, solid fills"],
  ["Retro patch", "a vintage 1970s embroidered patch or badge with a bold border and a warm retro palette"],
  ["Cartoon sticker", "a bold cartoon sticker with rounded, friendly shapes and a thick outline around the whole design"],
  ["Kawaii", "cute kawaii chibi style: big simple shapes, round faces, tiny details left out"],
  ["Stained glass", "stained glass: bright solid panels separated by thick black lead lines"],
  ["Linocut", "a bold linocut print with chunky carved shapes and strong contrast"],
  ["Art deco", "an art deco poster: geometric, symmetrical, elegant shapes"],
  ["Pop art", "pop art comic style with bold outlines and punchy flat colors"],
  ["Minimal icon", "a minimal flat icon built from simple geometric shapes"],
  ["Mascot logo", "a sports-team mascot logo: a bold character emblem with a thick outline and a banner"],
];

/** Layouts: [with lettering, without]. */
export const LAYOUTS = [
  ["the subject in the middle, with the lettering on a ribbon banner across the front", "the subject in the middle, big and bold"],
  ["the subject alone as a die-cut shape that follows its own outline, with the lettering on a ribbon below", "the subject alone as a die-cut shape that follows its own outline"],
  ["a round badge: the subject inside a thick circle, with the lettering arched around the top", "a round badge: the subject inside a thick circle"],
  ["a shield or crest with the subject inside and the lettering on a banner across the top", "a shield or crest with the subject inside"],
  ["the subject framed by a simple wreath, with the lettering on a banner below", "the subject framed by a simple wreath"],
  ["a big close-up of the subject's head or face, with the lettering in a bold block underneath", "a big close-up of the subject's head or face"],
  ["a vintage label: a scalloped border, the subject in the middle and the lettering in a band", "a vintage label: a scalloped border with the subject in the middle"],
  ["the subject inside a simple geometric frame (a diamond or hexagon), with the lettering on a bar below", "the subject inside a simple geometric frame (a diamond or hexagon)"],
];

/** Palettes, dark color last: a smaller color count keeps the first colors and the dark one. */
export const PALETTES = {
  tattoo: ["classic tattoo", ["red", "mustard yellow", "green", "black"]],
  retro: ["warm retro", ["burnt orange", "cream", "brown", "black"]],
  bright: ["bright", ["sunny yellow", "sky blue", "hot pink", "black"]],
  pastel: ["pastel", ["pink", "mint", "lavender", "dark gray"]],
  jewel: ["jewel tones", ["ruby red", "emerald", "sapphire blue", "black"]],
  deco: ["art deco", ["gold", "cream", "teal", "black"]],
  primary: ["bold primary", ["red", "yellow", "blue", "black"]],
  natural: ["the subject's own colors", null],
  christmas: ["Christmas", ["deep red", "holly green", "cream", "black"]],
  christmas2: ["gold Christmas", ["gold", "red", "forest green", "black"]],
  halloween: ["Halloween", ["pumpkin orange", "purple", "lime green", "black"]],
  valentine: ["Valentine", ["red", "pink", "white", "black"]],
  spring: ["spring", ["pink", "leaf green", "yellow", "black"]],
  ocean: ["ocean", ["teal", "sand", "coral", "navy"]],
  outdoors: ["outdoors", ["forest green", "tan", "rust orange", "black"]],
  party: ["party", ["magenta", "turquoise", "yellow", "black"]],
};

/** Each built-in style's own layout and palette, so the first ideas are the classic take on each look. */
const SUITS = {
  "Traditional tattoo": [0, "tattoo"], "Retro patch": [6, "retro"], "Cartoon sticker": [1, "bright"], Kawaii: [1, "pastel"],
  "Stained glass": [2, "jewel"], Linocut: [5, "natural"], "Art deco": [7, "deco"], "Pop art": [5, "primary"],
  "Minimal icon": [2, "natural"], "Mascot logo": [3, "primary"],
};

/** Words in the description that suggest a theme, and the palettes that go with it. */
const THEMES = [
  [/christmas|xmas|holly|santa|ornament|reindeer|snowman|\belf\b|noel/i, ["christmas", "christmas2"]],
  [/halloween|pumpkin|spooky|witch|ghost|skeleton|\bbat\b|jack.o/i, ["halloween"]],
  [/valentine|love|heart|wedding|anniversary/i, ["valentine"]],
  [/easter|spring|flower|floral|garden|bunny|blossom/i, ["spring"]],
  [/ocean|beach|\bsea\b|fish|surf|shark|whale|mermaid|wave|island/i, ["ocean"]],
  [/forest|camp|mountain|hike|outdoor|bear|deer|\bfox|wolf|lake/i, ["outdoors"]],
  [/birthday|party|celebrat|confetti/i, ["party"]],
];

/** Rules always added. {colors} {line} {letters} {width} follow the form; the user can rewrite them in Settings. */
export const DEFAULT_RULES = [
  "Every shape is a flat solid fill: no gradients, shading, textures, halftone dots, glows or drop shadows",
  "At most {colors} colors in total, counting black; the white background does not count",
  "Thick, even outlines around every shape, at least {line}; no thin hairlines, fine hatching or tiny details",
  "Any lettering in heavy bold capitals at least {letters}, in a color that stands out from what is behind it; no script or thin fonts",
  "One clear subject with a bold, simple silhouette that fills most of the canvas",
  "A plain white background, with nothing touching the edges",
  "A square image",
].join("\n");

export const PLACEHOLDERS = {
  colors: "how many colors, from the form",
  line: "the thinnest line that prints at this width",
  letters: "the smallest letter height that reads at this width",
  width: "the width in mm",
};

/** Every style: the built-in ones, with the user's own after them (a user style with a built-in name replaces it). */
export function allStyles(mine = []) {
  const own = new Map(mine.map((s) => [s.name, s.text]));
  return [...STYLES.filter(([n]) => !own.has(n)), ...own];
}

/** A palette for a color count: its first colors and the dark one (always last). */
export function paletteText(key, n) {
  const [name, colors] = PALETTES[key] || PALETTES.natural;
  if (n === 1) return "black only";
  if (!colors) return `the subject's own natural colors, simplified to ${n} flat colors including black`;
  return `${name}: ${[...colors.slice(0, n - 1), colors.at(-1)].join(", ")}`;
}

/** A small seeded random, so the same description gives the same extra ideas. */
function seeded(seed) {
  let s = 2166136261;
  for (const c of seed) s = Math.imul(s ^ c.charCodeAt(0), 16777619);
  return () => {
    s = Math.imul(s ^ (s >>> 15), 2246822507);
    s = Math.imul(s ^ (s >>> 13), 3266489909);
    return ((s ^= s >>> 16) >>> 0) / 4294967296;
  };
}

/**
 * Ideas for a description: the starting style first, then every other style its classic way, then mixed-up
 * combinations. A theme in the description (Christmas, ocean...) picks the palettes.
 * Each idea: { title, style, layout, colors } as text, ready to edit.
 */
export function pictureIdeas({ subject = "", words = "", colors = 4, start = "", mine = [], count = 24 } = {}) {
  const n = Math.min(4, Math.max(1, +colors || 4)), styles = allStyles(mine), lettered = !!words.trim();
  const themed = THEMES.find(([re]) => re.test(`${subject} ${words}`))?.[1];
  const order = [...styles.filter(([s]) => s === start), ...styles.filter(([s]) => s !== start)];
  const make = (name, text, layout, palette) => ({ title: name, style: text, layout: LAYOUTS[layout][lettered ? 0 : 1], colors: paletteText(palette, n) });
  const out = order.map(([name, text], i) => {
    const [layout, palette] = SUITS[name] || [i % LAYOUTS.length, "natural"];
    return make(name, text, layout, themed ? themed[i % themed.length] : palette);
  });
  const rand = seeded(`${subject}|${words}|${n}`), plain = Object.keys(PALETTES).filter((k) => !THEMES.some(([, t]) => t.includes(k)));
  const pool = themed ? [...themed, ...themed, ...plain] : plain;
  const seen = new Set(out.map((o) => JSON.stringify(o)));
  for (let tries = 0; out.length < count && tries < count * 20; tries++) {
    const [name, text] = styles[Math.floor(rand() * styles.length)];
    const idea = make(name, text, Math.floor(rand() * LAYOUTS.length), pool[Math.floor(rand() * pool.length)]);
    const k = JSON.stringify(idea);
    if (!seen.has(k)) { seen.add(k); out.push(idea); }
  }
  return out;
}

/** The size-dependent numbers: a 0.4 mm nozzle needs lines about 0.8 mm wide, and letters about 5 mm tall. */
function sizes(widthMm, colors) {
  const w = +widthMm || 80, n = Math.min(4, Math.max(1, +colors || 4));
  const pct = (mm) => `${Math.max(0.5, Math.round((mm / w) * 1000) / 10)}%`;
  return { width: String(w), colors: String(n), line: `${pct(0.8)} of the image width (about 0.8 mm when printed)`, letters: `${pct(5)} of the image height (about 5 mm when printed)` };
}

/** The rules with the form's numbers filled in, one per line ("" = the app's own). */
export function fillRules(rules, widthMm, colors) {
  const vars = sizes(widthMm, colors);
  return (rules?.trim() || DEFAULT_RULES).split("\n").map((r) => r.trim().replace(/^[-•*]\s*/, "")).filter(Boolean)
    .map((r) => r.replace(/\{(\w+)\}/g, (all, k) => vars[k] ?? all));
}

/** The JSON prompt for Gemini: the idea's fields, then the rules. */
export function picturePrompt({ subject, style, layout, colors, words, widthMm, colorCount, rules }) {
  const w = +widthMm || 80, n = Math.min(4, Math.max(1, +colorCount || 4));
  const prompt = {
    goal: `Create a picture for a flat ${n === 1 ? "one-color" : `${n}-color`} badge ${w} mm wide that will be 3D printed in layers of colored plastic. Design it like a die-cut sticker or enamel pin.`,
    subject: subject?.trim() || "the subject",
    style: style?.trim() || "clean flat vector art",
    layout: layout?.trim() || "the subject in the middle, big and bold",
    colors: colors?.trim() || paletteText("natural", n),
    lettering: words?.trim() ? `"${words.trim()}", spelled exactly like that, and no other text` : "none: no text or lettering anywhere",
    rules: fillRules(rules, w, n),
  };
  return JSON.stringify(prompt, null, 2);
}

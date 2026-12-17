// The picture prompt for raised art: a template the user can edit in Settings, filled in from the form.
// Gemini (or any image AI) makes the picture; the app traces it into colors, so the prompt asks for what traces
// and prints cleanly at the chosen width: few flat colors, thick outlines, big bold lettering, a plain background.

/** Built-in looks. The user adds their own in Settings (a name and a few words describing the look). */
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

export const DEFAULT_TEMPLATE = `Create a picture of {subject} in this style: {style}.
It will be 3D printed as a flat multi-color badge {width} mm wide, so design it like a die-cut sticker or enamel pin:
- {colors}, each a flat solid fill. No gradients, shading, textures, halftone dots, glows or drop shadows.
- Thick, even outlines around every shape, at least {line}. No thin hairlines, fine hatching or tiny details.
- {lettering}
- One clear subject, centered, with a bold simple silhouette that fills most of the canvas.
- A plain white background, with nothing touching the edges.
- A square image.`;

export const PLACEHOLDERS = {
  subject: "what the picture shows (the Describe box)",
  style: "the chosen style's description",
  lettering: "the Words on it, spelled exactly, with a minimum letter size; or no text",
  colors: "how many colors, counting black",
  line: "the thinnest line that prints at this width",
  width: "the width in mm",
};

/** Every style: the built-in ones, with the user's own after them (a user style with a built-in name replaces it). */
export function allStyles(mine = []) {
  const own = new Map(mine.map((s) => [s.name, s.text]));
  return [...STYLES.filter(([n]) => !own.has(n)), ...own];
}

/** The prompt, from the template and the form. Line and letter sizes follow the width: a 0.4 mm nozzle needs lines
 *  about 0.8 mm wide, and letters about 5 mm tall to read cleanly. */
export function picturePrompt({ template, subject, style, words, widthMm, colors }) {
  const w = +widthMm || 80, n = +colors || 4;
  const pct = (mm) => `${Math.max(0.5, Math.round((mm / w) * 1000) / 10)}%`;
  const vars = {
    subject: subject?.trim() || "the subject",
    style: style?.trim() || "clean flat vector art",
    width: String(w),
    colors: n === 1 ? "One color only: a solid black design" : `At most ${n} colors in total, counting black (the white background doesn't count)`,
    line: `${pct(0.8)} of the image width (about 0.8 mm when printed)`,
    lettering: words?.trim()
      ? `The words "${words.trim()}", spelled exactly like that, in heavy bold capital letters at least ${pct(5)} of the image height, in a color that stands out from what's behind them. No script or thin fonts, and no other text.`
      : "No text or lettering anywhere.",
  };
  return (template?.trim() || DEFAULT_TEMPLATE).replace(/\{(\w+)\}/g, (all, k) => vars[k] ?? all);
}

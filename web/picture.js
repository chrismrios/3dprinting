// The Prompt builder for raised art: your idea, any looks you pick, and the picture rules (prompts/picture.md,
// editable in Settings) become the prompt you paste into Gemini. Gemini leads the design within the rules:
// it picks the colors (up to the form's count) unless the idea names them, and lettering rules apply only when
// the idea has words.

/** Looks to pick from (any number, or none). The user adds their own in Settings. */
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
  ["Vintage holiday card", "a 1950s holiday greeting card: simple retro shapes, a cheerful limited palette, a bold border"],
  ["Folk art", "Scandinavian folk art: symmetrical flowers, birds and hearts in flat bold shapes"],
  ["Travel poster", "a vintage travel poster: big simple shapes, a strong silhouette, a bold title band"],
  ["Woodcut", "a medieval woodcut: chunky black carved lines and a few solid color fills"],
  ["Pixel art", "chunky pixel art with big square pixels and a thick outline"],
  ["Badge emblem", "a round outdoor-club badge: the subject inside a thick ring with the words around it"],
];

/** Every look: the user's own first (a user look with a built-in name replaces it), then the built-in ones. */
export function allStyles(mine = []) {
  const own = new Map(mine.map((s) => [s.name, s.text]));
  return [...own, ...STYLES.filter(([n]) => !own.has(n))];
}

/** The size-dependent numbers: a 0.4 mm nozzle needs lines about 0.8 mm wide, and letters about 5 mm tall. */
function sizes(widthMm, colors) {
  const w = +widthMm || 80, n = Math.min(4, Math.max(1, +colors || 4));
  const pct = (mm) => `${Math.max(0.5, Math.round((mm / w) * 1000) / 10)}%`;
  return {
    width: String(w), colors: String(n),
    line: `${pct(0.8)} of the image width (about 0.8 mm when printed)`,
    letters: `${pct(5)} of the image height (about 5 mm when printed)`,
  };
}

/**
 * The Gemini prompt: the rules (markdown, its <!-- notes --> left out) with the idea, the looks and the sizes
 * filled in. looks: [[name, description], ...]; none lets Gemini choose.
 */
export function picturePrompt({ rules, idea, looks = [], widthMm, colors }) {
  const vars = {
    ...sizes(widthMm, colors),
    idea: idea?.trim() || "something fun",
    looks: looks.length === 0
      ? "Choose the style that suits the idea best."
      : looks.length === 1
        ? `Style: ${looks[0][1]}.`
        : `Style: blend these looks: ${looks.map(([, t]) => t).join("; and ")}.`,
  };
  return String(rules || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\{(\w+)\}/g, (all, k) => vars[k] ?? all)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A name for the model from the idea: the quoted words if there are any, else its first few words. */
export function ideaName(idea = "") {
  const quoted = /["“]([^"”]{2,60})["”]/.exec(idea)?.[1];
  return (quoted || idea.split(/[,.;:\n]/)[0]).trim().slice(0, 60);
}

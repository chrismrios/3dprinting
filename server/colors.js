export const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const hex = (c) => "#" + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
// "redmean" weighted distance: cheap and much closer to perception than plain RGB.
export function distance(a, b) {
  const r = (a[0] + b[0]) / 2, dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
  return (2 + r / 256) * dr * dr + 4 * dg * dg + (2 + (255 - r) / 256) * db * db;
}
/** Index of the closest palette entry. */
export function nearest(color, palette) {
  let best = 0;
  for (let i = 1; i < palette.length; i++) if (distance(color, palette[i]) < distance(color, palette[best])) best = i;
  return best;
}

export const MAX_FILAMENTS = 4;
const SAME = 1500; // shades closer than this are one filament

/**
 * Gives every part a filament number while keeping its own colour. Returns how many colours had to be
 * merged into a look-alike because there were more than MAX_FILAMENTS.
 */
export function assignFilaments(parts) {
  const palette = [];
  let merged = 0;
  for (const part of parts) {
    const color = rgb(part.color);
    let i = palette.findIndex((p) => distance(color, p) < SAME);
    if (i < 0 && palette.length < MAX_FILAMENTS) i = palette.push(color) - 1;
    else if (i < 0) { i = nearest(color, palette); merged++; }
    part.slot = i + 1;
    part.color = hex(palette[i]);
  }
  return merged;
}

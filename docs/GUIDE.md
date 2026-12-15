# Print Studio: full guide

Make, view, rate and remake 3D models for a Bambu Lab P2S + 4-color AMS, from your browser.


## Prompt builder, print time and sending

- **✨ button** (under the Describe box): your words in, and a small Claude model (Haiku, through your Claude
  subscription) writes what each kind needs. Raised art gets a Gemini prompt for flat, bold art with lines thick
  enough for the chosen width; figures get three Gemini prompts (front, left side, back) of one design, ready for
  Tripo; designs get the box rewritten as a full prompt (↩ Undo restores your words; Size and Colors default to Auto). Suggested settings apply with one button.
- **Check print time** slices the model with Bambu Studio on this PC: total time, color changes and how much of the
  time they take, filament used and how much ends up in the model.
- **Send to printer** hands the sliced file to Bambu Connect (Bambu's official route for other apps; install it on
  this PC), where you choose the printer and press Send. Direct LAN printing needs the printer in LAN Only + Developer
  Mode, which turns off Bambu's cloud and Handy app, so it is not built in.

## Start
Double-click `start.cmd`, or run `npm start` and open http://localhost:3456.

**On your phone (Tailscale):** `https://<this-pc>.<your-tailnet>.ts.net:3456/browse.html` is a simple model browser (the server prints the exact link when it starts)
(view in 3D, rate, download, or open the model in Bambu Studio on the PC); the full app is at the same address
without `/browse.html`. It is reachable only from devices on your tailnet. Set up once with
`tailscale serve --bg --https=3456 http://127.0.0.1:3456`; undo with `tailscale serve --https=3456 off`.

Needs Node 22+, Bambu Studio, and the Claude Code CLI signed in (generation uses your Claude plan's usage).

## Colors
Each model keeps the colors it was designed with (up to 4). The 3MF opens in Bambu Studio as a P2S
project with those colors in the filament list; load matching spools or swap them there.
After a major Bambu Studio update, run `node scripts/make-templates.mjs`.

## Ways to make a model
| Choice | Best for | How | Cost |
|---|---|---|---|
| Design | stands, holders, boxes, brackets, signs, name plates | Claude writes a Sculta CAD script from your words and pictures, then reviews the render | Claude usage |
| Picture → raised art | coins, magnets, badges, keychains, coasters | the picture is traced into smooth color areas: follow the artwork or put it on a circle/rectangle, flat or raised top, magnet pocket, hang hole. An optional description lets Claude pick the options | free (Claude only for the description) |
| Sculpted figure | animals, characters, figurines | an image-to-3D AI makes the shape from 1–4 photos; the app stands it up, scales it and cuts a flat base | see below |

Sculpted figures use one provider, fal.ai, with one key. Everything happens in the app: the photos go to fal.ai's API,
and the model comes back into the app to refine by chat, test and print. Pick a tier per model; the Generate button
shows the cost. Prices are fal.ai's list prices for shape-only models (December 2026).

| Tier | Model | Shape only | With color | Photos |
|---|---|---|---|---|
| Quick test | TRELLIS | $0.02 | $0.02 | several are combined |
| Draft | Tripo H3.5 | $0.30 | $0.40 | front, then left side, back, right side in that order (no gaps) |
| Blend | TRELLIS.2 | about $0.30 | same | any photos, blended; color always included |
| Detailed | Tripo H3.5, detailed geometry | $0.45 | $0.55 | as Draft |
| Best | Hunyuan 3D 3.6 | $0.60, $0.80 with extra views | $1.40, $2.00 with extra views | mark each photo front, back, left or right |
| Model file | a GLB, OBJ or STL you already have | free | its own colors, if any | kept as reference |

- **Color** buys the textured model; `server/paint.js` discounts baked-in light and shadow, picks up to 4 paints (you choose 2, up to 3 or up to 4) matched to the colors in your photos,
  merges specks and writes them as Bambu color painting, so the 3MF opens colored. Color figures print far
  slower and purge far more than one color (a 80 mm corgi: 1.5 h / 38 g in one color, 11 h / 192 g in two).
- **Symmetry** is a chat-only fix ("make it symmetrical"): it mirrors one half onto the other (sides A and B), so it
  also straightens anything off-centre on purpose, like a tilted head or curled tail. Off unless asked for.
- **Views** matter: mark which side each photo shows. Best and Blend take any sides; Tripo (Draft, Detailed) needs
  a Left side photo before it can use a Back one, and says which photos it left out. A three-quarter photo is better left out.
- **Watertight, always:** every figure is checked as a closed, manifold solid (manifold-3d). One that fails is rebuilt
  from a voxel fill of its surface (`server/solid.js`), which closes gaps and drops loose specks.

The key is kept in `data/settings.json` on this PC (or the FAL_KEY environment variable) and is never sent to the
browser. Without Color only the shape is bought and the figure prints in one color. Sculpted figures open in
Bambu Studio with tree supports on.

## The loop
Generate → look → **talk to Claude about the model** (ask questions or ask for changes) → **Open in Bambu Studio**
→ print → rate it and add print notes. Chat changes refine the current version in place: **Undo** steps back,
**Save a copy** keeps a version you like as its own version, and **Delete version** or the 🗑 button removes
things. Everything is kept in `data/projects/`. Editing the Sculta script by hand uses no Claude usage.

## Getting the best results
- Rate versions and record print results with notes. New designs are shown your best-rated models and the
  notes from failed prints.
- Every model reports its estimated color changes and purge waste. Figurines whose colors run the whole
  height cost hundreds of swaps; flat designs with color only in the top layers cost a handful.
- For a fridge magnet, a 12 × 3 mm disc magnet fits the default pocket settings. Glue it in with CA glue.

## Limits
- Print checks cover size, watertightness and floating pieces. They do not check overhangs or wall
  thickness, so look at the slicer preview before printing.
- Design mode gives stylised organic shapes, not lifelike ones; use Sculpted figure for those.

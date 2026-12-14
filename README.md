# Print Studio

Make, view, rate and remake 3D models for a Bambu Lab P2S + 4-colour AMS, from your browser.

## Start
Double-click `start.cmd`, or run `npm start` and open http://localhost:3456.

**On your phone (Tailscale):** `https://<this-pc>.<your-tailnet>.ts.net:3456/browse.html` is a simple model browser (the server prints the exact link when it starts)
(view in 3D, rate, download, or open the model in Bambu Studio on the PC); the full app is at the same address
without `/browse.html`. It is reachable only from devices on your tailnet. Set up once with
`tailscale serve --bg --https=3456 http://127.0.0.1:3456`; undo with `tailscale serve --https=3456 off`.

Needs Node 22+, Bambu Studio, and the Claude Code CLI signed in (generation uses your Claude plan's usage).

## Colours
Each model keeps the colours it was designed with (up to 4). The 3MF opens in Bambu Studio as a P2S
project with those colours in the filament list; load matching spools or swap them there.
After a major Bambu Studio update, run `node scripts/make-templates.mjs`.

## Ways to make a model
| Choice | Best for | How | Cost |
|---|---|---|---|
| Design | stands, holders, boxes, brackets, signs, name plates | Claude writes a Sculta CAD script from your words and pictures, then reviews the render | Claude usage |
| Picture → raised art | coins, magnets, badges, keychains, coasters | the picture is traced into smooth colour areas: follow the artwork or put it on a circle/rectangle, flat or raised top, magnet pocket, hang hole. An optional description lets Claude pick the options | free (Claude only for the description) |
| Sculpted figure | animals, characters, figurines | an image-to-3D AI makes the shape from 1–4 photos; the app stands it up, scales it and cuts a flat base | see below |

Sculpted figures use one provider, fal.ai, with one key. Everything happens in the app: the photos go to fal.ai's API,
and the model comes back into the app to refine by chat, test and print. Pick a tier per model; the Generate button
shows the cost. Prices are fal.ai's list prices for shape-only models (December 2026).

| Tier | Model | Shape only | With colour | Photos |
|---|---|---|---|---|
| Quick test | TRELLIS | $0.02 | $0.02 | several are combined |
| Draft | Tripo H3.5 | $0.30 | $0.40 | first photo, or one try per photo |
| Detailed | Tripo H3.5, detailed geometry | $0.45 | $0.55 | first photo, or one try per photo |
| Best | Hunyuan 3D 3.6 | $0.60, $0.80 with extra views | $1.40, $2.00 with extra views | mark each photo front, back, left or right |
| Model file | a GLB, OBJ or STL you already have | free | its own colours, if any | kept as reference |

- **Colour** buys the textured model; `server/paint.js` discounts baked-in light and shadow, picks up to 4 paints,
  merges specks and writes them as Bambu colour painting, so the 3MF opens coloured. Colour figures print far
  slower and purge far more than one colour (a 80 mm corgi: 1.5 h / 38 g in one colour, 11 h / 192 g in two).
- **Symmetry** is a chat-only fix ("make it symmetrical"): it mirrors one half onto the other (sides A and B), so it
  also straightens anything off-centre on purpose, like a tilted head or curled tail. Off unless asked for.
- **Views** matter: Best needs to know which side each photo shows; a three-quarter photo is better left out.

The key is kept in `data/settings.json` on this PC (or the FAL_KEY environment variable) and is never sent to the
browser. Without Colour only the shape is bought and the figure prints in one colour. Sculpted figures open in
Bambu Studio with tree supports on.

## The loop
Generate → look → **talk to Claude about the model** (ask questions or ask for changes) → **Open in Bambu Studio**
→ print → rate it and add print notes. Chat changes refine the current version in place: **Undo** steps back,
**Save a copy** keeps a version you like as its own version, and **Delete version** or the 🗑 button removes
things. Everything is kept in `data/projects/`. Editing the Sculta script by hand uses no Claude usage.

## Getting the best results
- Rate versions and record print results with notes. New designs are shown your best-rated models and the
  notes from failed prints.
- Every model reports its estimated colour changes and purge waste. Figurines whose colours run the whole
  height cost hundreds of swaps; flat designs with colour only in the top layers cost a handful.
- For a fridge magnet, a 12 × 3 mm disc magnet fits the default pocket settings. Glue it in with CA glue.

## Limits
- Print checks cover size, watertightness and floating pieces. They do not check overhangs or wall
  thickness, so look at the slicer preview before printing.
- Design mode gives stylised organic shapes, not lifelike ones; use Sculpted figure for those.

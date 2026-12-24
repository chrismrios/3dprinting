# Print Studio
Local web app that turns text or images into printable models for Bambu Lab printers (the user has a P2S) with a 4-color AMS.

## Commands
- `npm start` — http://localhost:3456 (`npm run dev` restarts on change)
- `npm test` — geometry, API and safety checks; no network or Claude calls

## Layout
- `server/` — `generate.js` pipeline, `llm.js` headless Claude CLI, `engine.js` runs Sculta in a worker,
  `text.js` TrueType lettering, `relief.js` + `trace.js` + `polygons.js` picture → raised color art, `sculpt.js` image-to-3D via fal.ai (price tiers in `ENGINES`), mesh import, symmetry → printable figure, `belt.js` Belt maker (hinged plates, filament pins, each plate's art piece from its picture; `beltkey.js` the art key and the matching `keyPocket`), `sculpted.js` one-color carved plaques from a picture's depth, `paint.js` model and photo colors → AMS color painting, `solid.js` watertight check and rebuild (manifold-3d), `threemf.js` Bambu project 3MF, `bambu.js` Bambu Studio slicing + Bambu Connect hand-off, `assist.js` prompt builder (Haiku)
- `templates/` — generated Bambu project settings, `<printer>-<nozzle>-<colors>.json`, for every printer in
  `server/printers.js` and the 0.4 and 0.2 mm nozzles (`scripts/make-templates.mjs`, from the installed Bambu Studio's
  own profiles); do not edit by hand
- `server/printers.js` — the Bambu printers and their build plates; `BED` in `mesh.js` follows the one in Settings, and
  each version keeps the printer it was made for
- `web/` — plain HTML/JS with three.js, no build step. Two layouts over the same controls: Guided (steps; `STAGE`,
  `setStage` in app.js, `data-step` / `data-stage` in index.html) and Classic (form and model panels); Settings → Layout
- `prompts/system.md` — modelling rules Claude follows. Improve this when prints come out wrong.
- `prompts/belt.md` — the Gemini prompt for a belt art piece (centerpiece or side emblem), filled in per plate
- `prompts/picture.md` — picture prompt rules for raised art (the Prompt builder fills them in for Gemini). Improve
  this when pictures come out hard to trace or print; the user's own edit is data/picture-prompt.md.
- `data/` — the user's models, chats, ratings and API keys (gitignored; do not delete)

## Modelling engine
Sculta (`sculta-3d`, pinned, GPL-3.0-or-later). `.mcp.json` exposes it as an MCP server for hand modelling.
Its `text3d` is a dot-matrix font: use `font_text(...)`, which only the app expands.
It is a very new project: review the diff before upgrading the pinned version.

## Rules
- Parts keep their designed colors. Never remap them to the user's spools; that happens in Bambu Studio.
- Millimetres, Z up; the build volume is the chosen printer's (`BED`), 256 mm on the P2S.
- The server must stay bound to 127.0.0.1; it can launch Claude and Bambu Studio. Phone access goes through
  `tailscale serve` (tailnet only, never funnel); the server accepts only localhost and this machine's ts.net name.
- To restart the running app, run `scripts/restart.ps1`: it waits until no generation is running (a restart
  cuts jobs off), then stops only the `node` process on port 3456 (tailscaled listens on that port too).
- Model scripts are untrusted: keep running them in the WASM worker with its timeout.

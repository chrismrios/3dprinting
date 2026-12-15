# Print Studio

A local web app that turns words and pictures into ready-to-print, multi-color models for a
**Bambu Lab P2S with a 4-color AMS**. Use it on your PC, or on your phone over Tailscale.

## Quick start
1. Install **Node 22+**, **Bambu Studio** and the **Claude Code CLI** (signed in).
2. Run `npm install`, then `npm start` (or double-click `start.cmd`).
3. Open http://localhost:3456.

## Three ways to make a model
| Type | Good for | How it works | Cost |
|---|---|---|---|
| **Design** | stands, holders, boxes, signs | Claude writes CAD from your description and checks the render | Claude plan usage |
| **Picture → raised art** | badges, magnets, keychains, coasters | traces a picture into raised color areas | free |
| **Sculpted figure** | animals, characters | fal.ai turns 1–4 photos into a solid figure, colored to match them | $0.02–$2.00 per model |

## The workflow
1. **✨ Prompt builder.** Describe the idea in a few words. Claude Haiku writes a prompt for Gemini, which
   you use to make the picture or the front, side and back views, then add them to the app.
   For a Design, it writes the prompt for Claude here instead.
2. **Generate**, then look at the model in 3D.
3. **Chat** with Claude to change it. **Undo** and **Save a copy** keep earlier versions.
4. **Check print time.** Bambu Studio slices it here: time, color changes, and filament used.
5. **Open in Bambu Studio**, or **Send to printer** through Bambu Connect.
6. Rate the result and add print notes. Later designs learn from them.

## Tips
- **Color costs time.** Every color change purges filament, so a color figure can take hours longer than a
  single-color one. Print small, or several copies at once.
- **Small raised art needs bold art.** The nozzle can't print lines under about 0.35 mm, so detail that
  looks perfect at 80 mm can break at 40 mm. The prompt builder asks Gemini for art suited to the width you enter.
- **Figures:** mark which side each photo shows (Front, Left side, Back, Right side). Every figure is checked
  to be watertight and is rebuilt if it isn't.

## Phone access
Run `tailscale serve --bg --https=3456 http://127.0.0.1:3456` once. The app then works on any device in your
tailnet (`/browse.html` is a light model browser). It is never exposed to the internet.

## More
- [Full guide](docs/GUIDE.md): figure tiers and prices, colors, limits.
- `npm test` runs the offline test suite.
- Your models, chats and keys live in `data/` and never leave this PC (apart from the photos sent to fal.ai).

# Print Studio

A local web app that turns words and pictures into ready-to-print, multi-color models for a
**Bambu Lab P2S with a 4-color AMS**. Use it on your PC, or on your phone over Tailscale.

## Quick start
1. Install **Node 22+**, **Bambu Studio** and the **Claude Code CLI** (signed in).
2. Run `npm install`, then `npm start` (or double-click `start.cmd`).
3. Open http://localhost:3456.

## The app
Four tabs along the top: **Create** (the form, the 3D view and the open model), **Gallery** (all your models),
**Activity** (every Claude and fal.ai call with its time, result and cost) and **Settings** (your defaults,
magnets, printer and keys). The ⓘ buttons explain each choice: what the Claude models are good at, how the
figure tiers compare, where colors come from.

## Four ways to make a model
| Type | Good for | How it works | Cost |
|---|---|---|---|
| **Design** | stands, holders, boxes with lids, multi-piece kits | Claude writes CAD from your description and checks the render | Claude plan usage |
| **Picture → raised art** | badges, magnets, keychains, coasters | traces a picture into raised color areas | free |
| **Sculpted figure** | animals, characters | fal.ai turns 1–4 photos into a solid figure, colored to match them | $0.02–$2.00 per model |
| **Belt** | a championship belt | hinged plates on 1.75 mm filament pins, built from your measurements, with keys for glued-on art | free |

## The workflow
1. **Describe it** in the one box, and drop in pictures if you have them. Rough words are fine: press **✨ Improve prompt** to have Claude Haiku
   fill in sizes, fit and colors (↩ Undo puts your words back), or just press Generate. For raised art and
   figures, ✨ writes Gemini prompts for the picture or the front, side and back views instead.
2. **Generate**, then look at the model in 3D. For designs, **Max colors** is a limit (Claude uses fewer when
   the object doesn't need them) and **Render reviews** (0–4) sets how many times Claude checks its render and fixes it.
3. **Open a model** (after Generate, or from the Gallery) and the panel shows its details: versions, checks, print
   time and rating, with **Edit**, **Duplicate** and **Delete** at the top.
4. **Edit** shows the ways to change it: **Settings** (a badge's width, a figure's height or colors, a design's
   measurements; rebuilt in seconds, free, no AI), **Ask Claude for a change**, the script for designs, and
   **New picture or prompt** for the full form (Update this model, or Save as new model). **Done** goes back to the
   details. On the 3D view: **Undo**, **Save version** (a snapshot to come back to), **Slicer view** and **New**.
5. **Print time and filament** appear by themselves: Bambu Studio slices each new model in the background
   (a few seconds) and shows time, color changes, and filament used.
6. **Open in Bambu Studio**, or **Send to printer** through Bambu Connect.
7. Rate the result and add print notes. Later designs learn from them.

## Multi-piece and glue-together designs
- Ask for pieces ("a box with a lid") and Claude lays them out ready to print, with fit gaps built in.
- Tick **Glue-together pieces** and each color becomes its own piece, with snug peg-and-socket or inlay
  joints (0.1 mm per side, room for glue). Print each in one color and glue them: no color changes at all.
- Pieces that don't all fit one plate go on more plates automatically (a big photo frame on one, its back
  and stand on another): biggest first, turned if that fits better, 8 mm apart, clear of the purge tower. Each
  piece must fit the 256 mm bed on its own.
- In the model panel, choose **Together** (fewest plates) or **One plate per color**. Per color, pieces of the same
  color share a plate, so nothing changes color mid-print (a box and lid: 1 h 50 m and 44 changes together,
  46 m and none per color).

## Your gallery and activity
Search, filter by type, and sort by newest, top rated, cost or name, in the Gallery tab, on the PC or phone.
On an open model, **Duplicate** makes a separate copy to change, and **New from this prompt** puts a design's words back
in the form to edit and generate afresh.
**Select** picks several models to **Archive** (kept, but out of the gallery; see them under Archived) or **Delete**.
**Activity** shows your fal.ai balance, what you've spent this month and in total, and each call; click one for details.

## Ornaments and keychains
For raised art, **Hang → Loop on top** adds a rounded tab above the shape with the hole in it, so the art isn't cut,
in the rim's color. Pick the hole size (4 mm for a keyring, 5 mm for an ornament hook or ribbon) and move it left or
right by dragging the green ring on the 3D view, or with **Position** in the form or Edit → Settings. **Hole inside** punches it through the border instead. The default
is in Settings.

## Raised art: making the picture
Press **✨ Prompt builder** (or just drop in a picture you have). Type your idea in your own words: what it
shows, any words in quotes, colors only if you want to choose them. Pick any looks (Traditional tattoo, Stained
glass, your own...) or leave it to Gemini, then **Create prompt** and **Copy prompt**. The prompt is your idea plus
the picture rules: up to your color count with Gemini choosing the palette, flat fills, outlines and letters thick
enough to print at your width, a plain background. The rules live in `prompts/picture.md`; edit them in
**Settings → Picture prompt rules** (your version is kept in data/picture-prompt.md, and "Use the app's rules"
goes back), and add your own looks there. The default width is 80 mm.

## Raised art: depth and face down
- **Top → Key parts stand out** lifts the most line-like color (outlines, lettering) 1 mm and the subject's other
  colors 0.6 mm, and leaves the background level. Edit → Settings then lists every color's height: raise one (+) or sink it
  (-, down to the color layer minus 0.4 mm; a thicker color layer sinks deeper). Heights go by color, so one color
  moves everywhere it appears.
- **Print face down** (More options, Edit → Settings, or the defaults in Settings) turns a flat piece over so the picture prints against the
  plate: a smooth face, glossy on a smooth plate. It needs a flat top, so it is ignored with raised colors.

## Slicer view: will it read?
The 3D view shows the model's exact shapes. **Slicer view** (top of the 3D view) shows the lines Bambu Studio will
actually print, at the nozzle's width, in each color: corners rounded, details thinner than the nozzle merged or
dropped. It opens on the picture's face (the top layer, or the first when printed face down); the slider steps
through layers, scroll or pinch zooms. It uses the background slice, so it opens at once, and stays open while you
adjust and rebuild. If lettering breaks up here, make the piece wider or the lettering bigger.

## Belt maker
Flat plates joined by hinges, laid out over as few build plates as they fit on. Set the length, the plates each side,
the center plate's size and shape, the sweep (how far the ends rise when it lies flat) and the hinge fit: **Snug**
(2.0 mm pin holes) or **Looser** (2.15 mm), both from a printed hinge test. Cut 1.75 mm filament to the pin lengths
in the checks and push each pin in from the bottom edge; the top of every hole is closed. Each plate has a raised
key, wider at the bottom, and its own **art slot** on the form: give the belt a theme and 3 art colors, press
**Prompt** on a slot for a Gemini prompt sized to that plate (the big centerpiece or a smaller side emblem; the
rules are in `prompts/belt.md`), then drop Gemini's picture on the slot. Each picture becomes raised art (Flat, Key
parts stand out or Raised) as big as fits its plate, or the width you give, with a pocket that drops over the key
centred and the right way up. Every piece keeps to the plate color plus the 3 art colors, so the belt fits the AMS.
Side plates can share one picture per pair or have their own. **Art nozzle 0.2** keeps detail down to 0.2 mm
(0.35 at 0.4); the art always gets build plates of its own after the belt plates, so print the plates at 0.4, then
switch the model to 0.2 and print the art plates. Art colors come from the pictures. Plates default to black. The end plates' art keeps clear of the strap slots.
Belt art thickens fine linework to the thinnest printable width instead of dropping it. A belt also downloads as two
print files, **Belt plates (0.4)** and **Art (0.2)**, each set up for its own nozzle.
**Hold art with Magnets** puts pockets for your magnets (Settings) in each plate's key and the art's back (a pair
beside the key, or two pairs for a stronger hold) so pieces pop off and back on. The belt is 6 mm plates plus about 3.6 mm of glued
art (4 mm with magnets); the art never stands more than 10 mm. Art wider than its plate is allowed but noted: it reaches over
the hinges, so the belt won't bend there. The 3D view shows it **Laid out**, **Assembled**
(hinged together, art on its keys) or on its **Print plates**, packed onto as few build plates as it takes. Strap
slots in the end plates take a strap. A single art piece can also be made on its own as Raised art with **Belt key
pocket** on.

## Nozzle
Each model's Print card has a **0.4 / 0.2 mm** nozzle switch (default in Settings). The project then uses Bambu
Studio's own P2S profiles for that nozzle; swap the nozzle on the printer to match. 0.2 mm is for small, detailed
pieces such as belt art: sharper, about 3–4 times slower.

## Tips
- **Color costs time.** Every color change purges filament, so a color figure can take hours longer than a
  single-color one. Print small, or several copies at once.
- **Small raised art needs bold art.** The nozzle can't print lines under about 0.35 mm, so detail that
  looks perfect at 80 mm can break at 40 mm. The prompt builder asks Gemini for art suited to the width you enter.
- **Figures:** mark which side each photo shows (Front, Left side, Back, Right side). Every figure is checked
  to be watertight and is rebuilt if it isn't.

## Keys and accounts
Each person uses their own accounts. Nothing is shared through this repository.

| What | Needed for | How to add it |
|---|---|---|
| **Claude** | Design, chat, prompt builder | No key. The app uses the Claude Code CLI you are signed in to, on your own plan. |
| **fal.ai key** | Sculpted figures only | Make a key at fal.ai (Dashboard → API keys) and add credit. Then add it in **Settings → Keys and accounts**. Settings shows only that a key is saved and its last 4 characters. |
| **Bambu Studio** | Opening, slicing, print time | No key. Set its path in Settings if it isn't found. |

**Settings** also holds the form's defaults (Claude model, review rounds, max colors, art width and shape, figure
tier and height, and more) and **My magnets** (6 × 2 mm to start), which every magnet pocket uses.

The fal.ai key is saved only in `data/settings.json` on your PC. That folder is excluded from git, and the key is
never sent to the browser. If you'd rather not keep the key on disk, set the `FAL_KEY` environment variable
before `npm start`.

## Phone access
Run `tailscale serve --bg --https=3456 http://127.0.0.1:3456` once. The app then works on any device in your
tailnet, laid out for the phone screen. It is never exposed to the internet.

## More
- [Full guide](docs/GUIDE.md): figure tiers and prices, colors, limits.
- `npm test` runs the offline test suite.
- Your models, chats and keys live in `data/` and never leave this PC (apart from the photos sent to fal.ai).

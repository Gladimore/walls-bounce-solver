# How this was built: methods, measurements, and what didn't work

This is the full record of how the Walls recreation, its genetic-algorithm solver and its screenshot-to-level importer were built. It covers each decision, the number that justified it, and every approach that was tried and dropped (with the reason). Numbers come from the test scripts in `tools/` and `importer/` unless noted.

---

## 1. Recreating the game

### 1.1 Measuring instead of guessing
The first version used guessed sizes: ball radius 3.2, wall half-thickness 2.4, speed 260. You played it and said the ball felt **too fast and too small**. So everything was re-measured from the screen recordings. All sizes are in *units*, where one unit is 1/100 of the box width (the box is 100 × 200).

| Quantity | Measured | In units |
|---|---|---|
| Box width (video 1) | 255 px | 100 |
| Ball diameter | 25.5 px | radius **5.0** |
| White wall thickness | 12.9 px | half-thickness **2.53** |
| Red exit thickness | 6.4 px | 1.25 |
| Yellow brick thickness | 10.5 px | 2.05 |
| Ghost wall thickness | ~11 px | 2.15 |
| Ball speed | 510 px/s at full pull, constant in flight | **200 u/s** |

Collisions happen at the *visible* edge of the ball and walls (checked frame by frame).

### 1.2 The slingshot (second recording, 1170 × 2532, 8.3 px/unit)
An early version used a free "flick". You pointed out that **the ball is confined to one spot with a maximum pull distance**. From the second video:
- Anchor = the ball's resting position. Maximum pull **19.98 units** (≈ 20). Walls block the pull.
- Three aim dots at **1/4, 1/2 and 3/4** of the way from anchor to ball, radius 2.25 units, colour `#6c6c6c`.
- Release launches from the pulled-back point, through the anchor.
- Speed = **10 units/s per unit of pull** (full pull → ~199 u/s measured, 200 used). Pulls shorter than 3 units don't launch.

### 1.3 Rules
- The counter is *bounces remaining*. When it reaches 0 and every checkpoint and pink target is done, the red exit opens. Touching red earlier loses, and so does any bounce after 0.
- Yellow bricks break when hit. Ghost walls let the ball through once, then become solid. Pink walls must be hit. A key opens the door of its colour.
- **Checkpoints (corrected after your feedback).** I first described them as pass-through, which was wrong. Frame-by-frame (video 1, ~6:50–7:22):
  - A path within ~4.5 units of the centre is caught. The disc has radius 7.3.
  - The ball snaps to the centre and **stops**, and the disc disappears.
  - You **throw again** with the same slingshot, from there.
  - The counter carries over. On Level 27 it went 1 → 0 on a wall bounce before the catch, so the second throw went straight out.
  - A moving checkpoint (Level 28) hops ~50 units every ~2.05 s with a ~0.13 s eased slide, carrying a caught ball.
- **Portal pads (from your Level 71 screenshot).** A blue strip on a white block. Touching the strip sends the ball out of the other pad of the same colour, either way round. No bounce is counted. The exit direction turns with the pad: the inward normal of one becomes the outward normal of the other, a proper rotation. That part is a best guess; a slow-motion clip of a pass would confirm it.

### 1.4 Physics engine (`src/engine.js`)
- **Exact event-driven ray casting**, not time steps. Each step finds the first thing the ball touches, jumps there and reflects. Walls are rounded-corner rectangles: square ends, extended only at corners. Arcs are rings with round caps.
- Static levels need no time stepping at all. With moving parts, steps are capped at 1/120 s.
- The solver and the replay use the **same function**, so a replay is bit-for-bit the solver's run.
- Geometry is compiled once into a flat `Float64Array` (14 numbers per wall), with a bounding-circle quick reject.
- **Measured end extensions.** A wall end at a joint normally extends by its neighbour's half-thickness, which gives a square corner. Imported walls instead carry their *measured* extension (`e0`/`e1`), so angled and mixed-thickness corners don't poke out.

---

## 2. The solver

### 2.1 Why a GA and not a sweep
A uniform sweep of **4,000,000 launch angles** on the Sinai 500-bounce level found **0 solutions**. The GA solved the same level in **0.1–12.5 s**. Escape odds decay exponentially with the bounce count. Measured decay rates were γ ≈ 0.022 per bounce on Sinai and ≈ 0.01 on Chaos, so P(survive 1000) ≈ e^-22 on Sinai: no sweep will find it.

### 2.2 The GA
- 4 islands of 40, the best 6 kept, tournament of 3, crossover that swaps whole throws, random immigrants. An island restarts after 300 generations without progress.
- **Genome:** angle, pull and launch time t0. Each checkpoint adds a re-throw (angle, pull, wait).
- **Fitness:** 4 × min(bounces, count) + 6 × targets done + 2 if the run used up its bounces ("over"), plus shaping. Shaping measures how close the ball came to the edge of the red it hit, and how cleanly an "over" run would have cleared the exit (the ray must clear the exit's corner caps by the ball radius; this fixed a Classic 1000 stall). A win scores 1e9.
- **In the browser:** "Fastest" runs one GA per CPU core (up to 12 workers). "Watch it learn" runs one GA slowed down and draws each generation's best line, older generations fainter.

### 2.3 Mutation step size: what worked
In a chaotic level, two throws **1e-15 rad apart separate within ~30 bounces**; past that, each child's tail is essentially a lottery. In mostly flat-walled levels, nearby throws stay together for hundreds of bounces. So no single step-size rule fits every level. Median evaluations to solve, 6 seeds each:

| Variant | Sinai 1000 (fixed start) | Chaos 1000 | Classic 2000 |
|---|---|---|---|
| Blind log-uniform step 1e-13…1 (original) | 308,858 | 16,922 | 4,546 |
| Fully self-adaptive (each candidate inherits its parent's step size, jittered) | 572,216 (5/6 solved) | 55,104 | 2,472 |
| **50/50 mix (kept)** | **55,700** | 34,398 | 3,696 |

The mix needs about 1.5× fewer evaluations overall (geometric mean). Steps can go down to the last digit of a double, and an exact clone is never evaluated.

### 2.4 Speed: what worked
- **Early rejects in the wall test (kept).** If the ball is outside a wall's band and moving away, or past its ends and moving away, skip the wall. **6–17% faster** across all benchmark levels (two runs each).

### 2.5 Speed and tuning: what didn't work
- **Population size** (median evaluations, same 3 levels):

  | Setting | Sinai 1000 | Chaos 1000 | Classic 2000 |
  |---|---|---|---|
  | pop 40 (kept) | 55,700 | 34,398 | 3,696 |
  | pop 20 | 290,860 | 78,684 | 10,160 |
  | pop 80 | 490,790 (4/6 solved) | 14,084 | 6,536 |
  | restart after 100 (not 300) | 100,748 | 35,278 | 3,696 |

- **Starting each step with the level's bounding box as an upper bound, plus a "can't reach within the current best" reject per wall:** 0–10% *slower*. The box is too loose a bound and the extra test costs more than it saves when there are only 5–25 walls. Reverted.
- Profile of what remains: wall test 46%, main loop 36%, arc test 15%. JavaScript is close to its limit here. The next real step would be a WebAssembly port of `simulate`.

---

## 3. Screenshot → level (`importer/detector.js`)

### 3.1 Pipeline
1. **Colour classes:** white, red, yellow, pink, grey, faint (counter digits), other colours.
2. **Playfield:** the largest white component.
3. **Scale per axis:** from the box's edge-wall thickness (sub-pixel coverage, inter-quartile mean), corrected by the aspect ratio of round objects. Stretched photos (the validation image is stretched 43%) are corrected.
4. **Halo suppression:** anti-aliased fringes are not objects.
5. **Ball and aim dots:** if the ball is being aimed, the anchor is rebuilt from the dots. Which way the dots run is decided by the sprite mass at the far end.
6. **Portal pads:** a coloured strip with white along one long side. The block's depth is measured from the excess thickness behind the strip; the block is cut out of the wall mask (it would bend the skeleton) and both are output as exact parts.
7. **Thinning → skeleton graph → spur pruning → Douglas–Peucker → line/arc fits.**
8. **Joint snapping:** only at corners (>10°) or straight continuations, never between parallel neighbours. Corner-chip removal; axis-lock (horizontal/vertical corners become exactly square).
9. **Solid white areas** are outlined (Moore tracing, inset by the half-thickness).
10. **Counter OCR:** faint mask, occlusion bridging, trimming of over-tall glyphs, 12×18 features, k-NN over 120 labelled glyphs.
11. **Sub-pixel refinement (new, below).**

### 3.2 Measuring import accuracy honestly
`importer/evalgeo.js` draws the imported level **exactly as the engine sees it**, including end extensions, at the screenshot's pixel scale. It counts **poke-out pixels** (drawn but not in the picture) and **missing pixels** for every part type, and reports overlap (IoU). Two lessons:
- **Comparing against 50% colour coverage, not a brightness threshold.** My first evaluator counted a pixel as wall only when it was over ~65% bright. A correctly fitted anti-aliased edge sits at 50%, so correct fits were charged as poke-outs.
- **Checkpoints and aim dots were excluded from the ghost truth.** The evaluator was counting them as "missing ghost".

### 3.3 Sub-pixel refinement (fixes walls that overextend, poke out or sit off-centre)
1. **Coverage per colour:** min(r,g,b) for white, r − max(g,b) for red, and so on. Read with bilinear interpolation, scaled by that colour's own strength in the picture. Grey is "peaked": white counts as not-grey.
2. **~25 cross-sections per part:** start from the strongest point near the expected centre, march both ways to the 50% edge, interpolate. That gives a centre and a width to a fraction of a pixel. Samples much wider or narrower than the median (things touching the wall) are dropped.
3. **Robust straight-line fit** through the centres (total least squares, 3 rounds of outlier removal). This fixes both offset and angle; a fit may not turn a part by more than 6°. The median width becomes the thickness, stored whenever it differs from the default by more than 0.6 px.
4. **Joints rebuilt** where the fitted lines meet (least squares over every line at the joint).
5. **Ends walked outwards** until the part's colour stops (50% coverage across the middle 70% of its width). A free end moves there. A joint end stores how far the part really runs past the joint (`e0`/`e1`). Exits may stop short of a neighbouring wall's face; before this, an exit's end was clamped and ran into the corner.
6. **Portal blocks** are masked out while measuring the wall they sit on. Without this, the bottom wall of Level 71 came out thick and tilted.

**Results** (overlap of imported vs real; higher is better):

| Image | Before this pass | After |
|---|---|---|
| Level 71 (full size, 1170 × 2532) | 0.960 | **0.993** |
| Level 71 (browser size, 1300 px) | 0.966 | **0.973** |
| g733 (bricks + exit) | 0.746 | **0.905** |
| f50 | 0.837 | **0.893** |
| g990 (ghost stripes) | 0.823 | **0.881** |
| clip | 0.899 | **0.914** |
| Validation photo (stretched, "469") | 0.872 | **0.882** |
| g1035 | 0.831 | 0.746 (see limitations) |

On Level 71, wall misses fell from 3,593 px to 74 at one stage, and exit errors went to zero.

### 3.4 Importer bugs found and fixed (all sessions)
- Anti-aliasing halos read as ghosts or doors → halo suppression.
- Scale wrong on solid blocks and thin bars → edge-run thickness plus round-object aspect.
- Douglas–Peucker on closed loops collapsed to a point → split loops at the farthest point.
- Diagonals misread as arcs → tighter arc acceptance.
- Aim-dot direction came out reversed → decided by sprite mass at the far end.
- Ball skin remnants → larger erase radius. A HUD icon was taken as the ball → search only inside the playfield.
- Integer wall thickness gave a 2.7% scale error → sub-pixel coverage.
- Zero-length segments blocked corner-chip removal → filtered first.
- Snapping parallel neighbours merged red into yellow → joints only at corners or straight continuations.
- **Transitive joint grouping** (new). A brick and an exit that both touch one wall corner were glued together. Fix: after grouping, split any group containing an incompatible pair, longest parts first. Tiny white-wall corner chips (< 2.2 half-thicknesses) may join any group, because they are removed later.
- **Ghost bars cut short** (new). Zhang–Suen thinning gradually eats a 2-px-wide diagonal skeleton from its free end; a 45° bar lost half its length. Fix: walk the centreline outwards in the picture until it leaves the shape.
- Exits shorter than the ball (< 8 units) are corner fringes and are dropped.
- Portal strips were read as doors → pad detection (white along one long side).
- Per-wall thickness: custom levels use thinner inner walls (Level 71: ~34 px vs 42 px box walls).

### 3.5 Importer: what didn't work
- **Guo–Hall thinning instead of Zhang–Suen.** It fixed the diagonal ghost bars, but made white walls worse elsewhere (g990 0.86 → 0.72, validation 0.945 → 0.933). Replaced by the centreline walk.
- **Complete-linkage joint grouping** (every pair across two groups must be compatible). It fixed the brick/exit glue, but stopped Level 71's diagonal corner chips from merging, so they survived as extra walls (0.9925 → 0.9884). Replaced by group splitting with the chip rule.
- **Dropping every grey stroke inside the counter digits' box.** It deleted g990's real ghost stripes, which cross the faint "1" (0.88 → 0.61). Now a stroke is only dropped if it is *also* thicker than 1.6× a ghost bar (digit strokes are about twice as thick).
- **Thickness-change threshold of 10%.** It left the validation photo's walls 0.8 px too thin on each side. The threshold is now 0.6 px.
- **Pixel thresholds were needed for low-resolution video frames** (~2.5 px/unit). Without them, noise set random thicknesses and offsets.
- **OCR history:** template matching outside the real pipeline gave 42.5%. k-NN on glyphs cut by the pipeline itself gave 80%, and occlusion bridging 85%. Glow suppression broke video frames (removed), and a glyph-height cap broke split boxes (removed). Final held-out accuracy is 80% (32/40), and the validation photo reads 469 correctly.

### 3.6 Known limitations
- **g1035:** the counter "1" in that frame is brighter than normal digits. It is classified grey, not faint, so the counter reader misses it and it becomes a thick ghost wall.
- **Grey-on-grey:** a level whose ghost walls sit inside the counter digits *and* are as thick as digit strokes would lose them.
- **Motion can't be seen in one screenshot:** moving walls are added in the creator. Importing motion from a screen recording is a natural next step.

---

## 4. Moving walls

### 4.1 Motion types
| Type | Behaviour | Parameters |
|---|---|---|
| `slide` | smooth back-and-forth (sine) | dx, dy, period, ph |
| `linear` | constant speed to the end of its travel and back | dx, dy, period, ph |
| `hop` | waits, eased slide, waits, slides back | dx, dy, dwell, travel |
| `rot` | spins around a pivot | cx, cy, w (rad/s), ph |
| `swing` | pendulum around a pivot | cx, cy, amp (rad), period, ph |

The solver also searches the launch time, over the longest motion period.

### 4.2 Collisions with moving walls
The first engine froze a moving wall within each 1/120 s step and reflected as if the wall were still. A wall could sweep through the ball.

- **Moving-frame hits (kept).** Each moving wall is tested in its own frame: ball velocity minus the wall's velocity at the nearest point. The bounce is reflected in that frame, then the ball's constant speed is restored, and the ball always leaves the wall. If a wall swept into the ball anyway (rotation is approximated over 1/120 s), the ball is pushed back onto its surface.
- **Pinching (first version failed).** Pushing the ball out of a wall that pinches it against a fixed wall shoved it *through* the fixed wall. In a random-throw test, Level 16 had **144 escapes per 3,000 throws** versus 0 before.
  - Fix: if a moving wall closes on a ball already within 0.6 units of a fixed wall, the moving wall passes over the ball for 0.3 s instead.
  - Final result: **0 escapes** on every moving level. The remaining overlaps are those pass-over moments, plus overlaps of at most 0.2 units on rotating walls.
- **Level design rule:** a moving wall must keep at least the ball's width (10 units) from fixed walls. The creator now warns when it doesn't. My first moving-wall levels broke this rule (the pendulum even swung through the box walls) and had to be redesigned.
- **A wall faster than the ball can't be escaped.** The piston's hop was slowed (0.35 s → 0.6 s per hop).

---

## 5. Interface
- **Phone:** a docked bar at the bottom with Solve, Replay and replay speed. The board is sized to the space between its top and the dock. Level picker first, then solver settings and progress in numbered cards (1 Pick a level, 2 Solve, 3 Progress).
- **Laptop:** the board stays visible on the left, with the level grid, solver and progress on the right.
- **Creator:**
  - One-tap type buttons (keys 1–8) for any selection.
  - Motion buttons (Still / Slide / Back & forth / Hop / Rotate / Swing), drag handles for travel and pivot, and a preview of the swept area.
  - A "Moving" drawing tool.
  - Portal pads drawn with their block.
  - Tap-to-retype on the screenshot import.
  - The inspector sits next to the board.

---

## 6. How to check everything yourself
```
python3 build.py                                   # builds index.html
cd tools
node test.js "" 30                                 # every built-in level: solve, then an independent replay
LVS=hardlevels.js node gabench.js ../src/engine.js 6 20 0,1,3   # median evaluations on the hard set
node bench.js                                      # simulations per second
node tunnel.js                                     # moving walls: escapes and overlaps over 3,000 random throws per level
cd ../importer
python3 toraw.py shot.png shot.raw                 # any screenshot
node run.js shot.raw out.json templates_all.json   # import it
node evalgeo.js detector.js shot.raw /tmp/ov && python3 ovl.py /tmp/ov ov.png   # poke-out (red) / missing (blue) overlay
```

# Generator_Tower

See [ARCHITECTURE.md](ARCHITECTURE.md) for the current Godot 4.7 pipeline, the optional sector layout, asset ownership and verification. The following stage notes describe earlier implementations.

## Tower graybox: Stage 1 (Tasks 1 to 4)

Task 1: primitive data model and a 3D inspector (sections 1 to 4). Task 2: connecting two spaces (section 5). Task 3: seeded generation with an audit log and step-by-step playback (section 6). Task 4: three locked verification cases and the Stage 1 summary (section 7).

## Run

```powershell
node --test test/                   # 182 tests (136 for Stages 1 to 3, 24 for Stage 4 Task 1 and 1B, 22 for the pillar and window integration), no dependencies, about 1 min
python tools/preview_server.py          # static files + /api/resolve, which bakes the real PillarEngine and window_engine .obj meshes into .cache/ (then open http://localhost:8765/)
```

`index.html` also opens by double-click. It loads three.js r170 from cdn.jsdelivr.net, so it needs internet access. Nothing is installed or vendored.

## 1. Scope and assumptions

In scope: the data for one space made of boxes and cylinders, candidate connection points, support rules, and a viewer to inspect them.
Out of scope: connectors, two-space placement, generation, seeds, audits, wedge/ramp (no sloped solid is needed until stairs in Task 2).

- Units are meters and degrees. Y is up. Yaw rotates about Y only, since floors must stay level to be walkable.
- A space's local origin is the center of its walkable floor surface. Support masses are written in that local frame.
- Walls are solid in Task 1. Candidate points mark where an opening could go, but nothing is cut.
- The four samples are inspected one at a time and are not connected to each other.
- A cylinder wall must use only the allowed primitives, so it is 12 boxes whose inner faces are tangent to the free cylinder. Adjacent boxes overlap slightly at their outer corners. That is allowed inside one shell and cannot enter the free volume.
- Floor and ceiling of a cylinder space are cylinders sized to reach the ring's corners.

## 2. Data model

All thresholds live in `RULES` in [src/model.js](src/model.js). A rule result is `{rule, measured, op, threshold, unit, pass}`.

**Space** (`def`, authored in [src/samples.js](src/samples.js)): `id`, `shape` (`box` | `cylinder`), `position`, `yawDeg`, `interior` (width/depth/height, or radius/height), `shell` (wall/floor/ceiling thickness), `support`, `connectionPoints`.

**Void vs solid.** `buildSpace` derives:
- `freeVolume`: one box or cylinder, the walkable volume. Its bottom face is the traversable floor surface (`walkableFloor`: elevation, area).
- `solids`: floor, walls and ceiling, each a box or cylinder with real thickness. Box space: 6 boxes. Cylinder space: 2 cylinders + 12 boxes.
- Rules: minimum shell thickness, and no solid may intersect the free volume (exact box/rect and box/circle tests).

**Candidate connection point** (a point does not choose a connector): world `position` of the opening's bottom center on the wall's outer face, outward `normal`, `clearWidth`, `clearHeight`, `thresholdElevation`, and `backing` (solid id, wall thickness, remaining jamb and lintel). Measurable rules: width and height minimums, wall thickness, jamb at least 0.3 m, lintel at least 0.2 m, separation from other openings on the same wall, and for cylinders the opening must fit inside one wall segment. `state` is always `CANDIDATE` in this task.

**Support conditions.** Each space declares a mode. Coverage is the fraction of the floor underside resting on mass. Reach is the farthest floor point from bearing mass. Both come from a 200 x 200 sample of the footprint.

| Mode | Measured rule |
|---|---|
| `RESTS_ON` | coverage >= 0.60, reach <= 3 m, floor centroid over mass |
| `CANTILEVER` | coverage >= 0.35, reach <= 3 m, floor centroid over mass |
| `LATERAL_ANCHOR` | gap to a load-bearing wall <= 0.01 m, contact >= 50% of the floor side, floor slab fully inside the wall's height, projection from the wall <= 4 m |

Mass only counts if its top is within 0.01 m of the floor underside. The anchor mode handles box floors anchored on local -X only; that is enough for the sample and is generalized later if needed.

**Graph vs 3D.**
- 3D coordinates and primitives hold what is measured: positions, sizes, solids, free volumes, normals, thresholds, clearances, support masses. Collision, headroom and support are answered here.
- The topological graph (Task 2 onward) holds what is decided: which spaces exist, which pairs of candidate points are linked, connector type, and `PENDING` / `ACCEPTED` / `REJECTED` state. It stores ids and results only, never geometry. Geometry is rebuilt from the model, so the graph cannot disagree with the 3D data.

**Spatial placement.**

| Option | For | Against |
|---|---|---|
| Uniform grid | Trivial adjacency, no float drift | Cylinders and 15 degree yaws fit badly. Wide halls and narrow passages waste cells |
| Free continuous | Fully flexible | Exact contact (gap 0.01 m) is fragile, and results are hard to replay |
| Hybrid | Continuous shapes, exact lattice for placement | Two concepts to explain |

Chosen: **hybrid**. Sizes are continuous. Origins snap to 0.25 m in X, Z and Y, and yaw to 15 degrees. Snapping is checked as a rule (`SNAP_ERROR_*`). It makes support contact and later elevation matching exact, keeps seeded replay stable, and still allows round rooms and rotated rooms.

## 3. Viewer

Files: [index.html](index.html), [src/viewer.js](src/viewer.js). It renders only what `buildSpace` returns.

- Sample selector: S1 box hall, S2 cylinder chamber, S3 narrow gallery (yaw 90), S4 deliberately invalid.
- Layer toggles: floor, walls, ceiling, free volume (cyan), walkable surface (yellow, a 2 cm overlay, not a solid), points, support masses.
- Transparent shell toggle with opacity slider (T).
- Clipping plane (C): horizontal, or across local X or Z, with a slider. The cross-section of every solid is filled, so wall thickness is visible at the cut.
- Connection point markers: a frame the size of the clear opening, an arrow along the outward normal, and a label. Green means all point rules pass, red means one fails.
- Click a point to see its properties and each rule as measured vs threshold. Click any solid to select its space and see that solid's size and center. Esc or "Back to space" returns to the space.

## 4. How to verify Task 1

Run `node --test test/model.test.js`: 7 tests pass.

In the viewer, with S1:
1. **Shell.** The hall is a box with six solid pieces. Select the floor: size is 11 x 0.6 x 9 m. Inspector shows 6 enclosing solids and a walkable area of 80 m2.
2. **Transparency.** Press T. The free volume (cyan, 10 x 5 x 8 m) is visibly separate from the enclosing boxes, and the purple pedestal under the floor stays opaque.
3. **Clipping.** Press C and drag the slider. The wall and floor cross-sections are filled and show the 0.5 m and 0.6 m thickness; the cyan interior stays clear of them. Try "Section across local X".
4. **Markers.** Four frames, each with an arrow pointing out of its wall. Click P3: position (2, 2.5, 4.5), normal (0, 0, 1), threshold 2.5 m, backing `S1.wall+Z`, all rules PASS.
5. **S2 cylinder.** 12 wall boxes and two cylinders. Cut it: no wall segment enters the cyan cylinder. Coverage shows 0.472, reach 1.459 m.
6. **S3 gallery.** Yawed 90 degrees: P1 (local +Z) points along world +X, as shown in its inspector. Support mode is LATERAL_ANCHOR with projection 3.3 m.
7. **S4 invalid.** The space is marked INVALID. Support coverage (0.335 vs 0.35), reach (6 vs 3 m) and centroid fail; P1 fails `BACKING_JAMB` and P2 fails `BACKING_LINTEL`, and both markers are red. This shows the rules reject bad data rather than always passing.

## 5. Task 2: two spaces and connection rules

Code: [src/connect.js](src/connect.js). Pairs: `PAIRS` in [src/samples.js](src/samples.js). All numbers live in `CONFIG` and are provisional; each is listed with unit and kind (`mandatory`, `dimension`, `preference`) in `PARAM_INFO` and in the viewer's Configuration panel.

**Evaluation.** `evaluateConnection(spaceA, spaceB, pointA, pointB)` measures horizontal distance `s` along A's normal, lateral offset, elevation delta `dY` between the two thresholds, and the angle between the normals. The usable width is the smaller opening minus the lateral offset, so the connector always fits both openings. It then evaluates all three connectors; the numbers pick which one is intended (touching walls: direct opening; gap at the same level: corridor; different levels: staircase). A connector is only chosen if every mandatory rule passes.

| Connector | Built from | Rules specific to it |
|---|---|---|
| Direct opening | each portal wall cut into up to 6 boxes around the aperture | wall gap <= 0.01 m, wall overlap <= 0.25 m, same level (0.05 m) |
| Corridor | floor slab, left wall, right wall, ceiling slab, 0.5 / 0.3 / 0.3 m thick | length 0.01 to 12 m, same level, span / slab depth <= 16 |
| Fixed staircase | one stepped box per step (0.5 m thick mass), a ceiling slab per step, two side walls | slope <= 38 deg, riser <= 0.2 m, tread >= 0.25 m, rise <= 3 m per flight, span / slab depth <= 16, swept headroom volume clear |

Rules shared by all three: portal angle <= 5 deg, lateral offset <= 0.3 m, clear width >= 0.9 m, clear height >= 2.2 m, both spaces valid, both point backings valid (the connector is anchored at both ends), interiors do not overlap, jamb and lintel left around the cut, no solid enters the passage volume, and connector solids touch nothing but the two portal walls.

The staircase headroom is a box above each tread, as tall as the clear height, so a character standing on any tread has the full clearance. It is checked against every solid, support mass and obstacle. A flight rising more than 3 m is rejected, because landings are not built yet.

**Failure rule.** If no candidate passes, the edge is `PENDING`. The portal walls stay solid, no window is substituted, and the viewer draws the intended connector as a red ghost with the failing rule, measured vs threshold.

**Soft preferences** rank connectors that pass: direct opening over corridor over staircase, shorter span, smaller angle and lateral offset, and a stair comfort term. Today the mandatory gates make the three types mutually exclusive, so ranking never has to break a tie; it is tested and shown in the viewer.

### Pairs

| Pair | Setup | Expected |
|---|---|---|
| 1 | Two halls, outer wall faces touching | `ACCEPTED`, DIRECT_OPENING, 2.0 x 2.6 m cut |
| 2 | 6 m gap, same level, 0.25 m sideways offset | `ACCEPTED`, CORRIDOR, clear width 1.75 m |
| 3 | +2.5 m over a 5 m run | `ACCEPTED`, STAIRCASE, 13 steps, 26.6 deg |
| 4 | +3 m over a 2.5 m run, a beam inside the headroom | `PENDING`: STAIR_SLOPE 50.19 > 38 deg, STAIR_TREAD 0.167 < 0.25 m, HEADROOM_VOLUME_CLEAR (beam) |

### Verify Task 2

`node --test test/model.test.js` passes 20 tests. They cover the four pairs, volume conservation of the wall cuts, descending stairs, each mandatory rule failing on its own, and rotating a pair 90 degrees leaving every result unchanged.

In the viewer, pick a pair from the "Connected pairs" group. Use T (transparent shell) and C (cut) with "Section across local Z" to see inside.
1. **Pair 1:** the right panel shows `A1 - B1: ACCEPTED`. Both touching walls have a 2 x 2.6 m hole; click a wall piece to see it is one of several boxes with real thickness.
2. **Pair 2:** a corridor of four amber boxes joins the halls; the cut shows its wall and slab thickness.
3. **Pair 3:** with the section on, the steps climb from the lower hall to the upper one; the green outlined boxes are the headroom volumes. Click DIRECT_OPENING or CORRIDOR in the candidate list to see why those do not apply.
4. **Pair 4:** `A4 - B4: PENDING`, a dashed amber graph link, the walls unbroken, and a red ghost stair. The panel lists the exact failing rules with measured vs threshold, and the beam's collision is outlined in white.
5. **Single spaces S1 to S4** still open from the "Single spaces" group and behave as in Task 1.

## 6. Task 3: seeded generation and audit

Code: [src/generate.js](src/generate.js). Tests: [test/generate.test.js](test/generate.test.js).

`generate(seed, config, options)` is pure and uses Mulberry32. A number seed is used as is; any other seed is hashed (FNV-1a). `config` overrides `CONFIG` from connect.js, which now includes `maxAttempts` (12, attempts). `options.maxAttempts` overrides the budget for one run.

1. **Anchor A:** a box hall (8 to 10 m by 6 to 8 m, 4 m high) at the origin on a pedestal, with four candidate portals. It is checked against the Task 1 rules before anything else.
2. **Attempt loop, at most `maxAttempts` times.** Each attempt proposes a space B: box (70%) or cylinder, interior size, a support mass at a random fraction of the floor (some are too small on purpose), yaw (60% multiples of 90, else any 15 degree multiple), and a position aimed at one of A's portals with a random gap, elevation change and sideways offset, all snapped to 0.25 m. Then, in order:
   - Task 1 rules for B (shell, snap, support coverage, reach, centroid);
   - overlap of any B solid, support mass or interior with any of A's (touching is fine);
   - compatible portal pairs (facing within about 37 degrees, B in front);
   - each pair goes through `evaluateConnection` from Task 2.
   The first attempt with a passing connector is `ACCEPTED` and the loop stops. A failure at any stage is `REJECTED` and the next attempt starts.
3. **Hard stop.** The loop is a bounded `for`. If the budget runs out, the last record is `PENDING` (`MAX_ATTEMPTS`, measured = attempts used, threshold = budget) and no geometry is accepted. A budget of 0 gives anchor then `PENDING`.

**States.** Each attempt starts with a `PROPOSED` record. Passing stages add further `PROPOSED` records. The attempt ends with one `ACCEPTED` or `REJECTED` record. The run ends with `PENDING` if nothing was accepted.

**AuditRecord** (deep-frozen, JSON-safe): `stepIndex`, `attempt`, `state`, `involvedIds`, `rule`, `measured`, `op`, `threshold`, `unit`, `reason`, and `ref` (stage, portal ids, collisions, failing rules) so the viewer can redraw the step.

Sample seeds with the default budget:

| Seed | Outcome |
|---|---|
| 3 | `ACCEPTED` at attempt 1, staircase |
| 6 | 5 rejections (lateral offset, support coverage, span, ...) then `ACCEPTED` at attempt 6, direct opening |
| 1 | an overlap rejection, then `ACCEPTED` at attempt 5, corridor |
| 4 | all 12 attempts rejected, ends `PENDING` |

### Viewer controls

Pick "Generated Pair (Task 3)" in the scene list.
- **seed** (number or text), **max_attempts**, and **Generate / Replay**. It runs the generator twice with the same inputs, compares the two traces byte for byte, and shows "identical on 2 runs" with a trace hash. The same seed and budget always show the same hash.
- **Timeline:** Reset (Step 0), Step Back, Play / Pause, Step Forward, Jump to Final, or the left and right arrow keys. The label shows `Step X / N` and `Attempt Y / max_attempts`.
- **Drawing:** a proposed B is a cyan ghost; a rejected B is a red ghost; a rejected connector is a red ghost on a built B; colliding solids are outlined white. A `PENDING` end shows a dashed amber link and unbroken walls. An `ACCEPTED` end shows the real connector and cut walls.
- **Inspector:** the AuditRecord with measured vs threshold, the result summary, the replay hash, and the whole log (click a row to jump). The Link and Space tabs show the Task 2 and Task 1 detail for that step.

### Verify Task 3

`node --test test/` passes 32 tests. The Task 3 tests cover byte-identical traces and geometry, immutability, the state sequence of every attempt, exact termination at the budget (0, 1, 5, 40) under an impossible rule, a low budget cutting off a seed that would later succeed, exact rule / measured / threshold for known rejections (and a recomputation that matches every `REJECTED` record), and that every `ACCEPTED` seed from 1 to 40 passes every Task 1 and Task 2 invariant.

In the viewer:
1. Seed 6, max_attempts 12, Generate / Replay: "identical on 2 runs". Step Forward through 26 steps; step 7 shows `ALIGN_LATERAL 0.5 <= 0.3 m`, step 9 a red ghost chamber or hall with `SUPPORT_COVERAGE 0.49 >= 0.6`, and the last step an accepted direct opening.
2. Change max_attempts to 3 for the same seed: the run ends `PENDING` at step 15 of 15, and the first records match the longer run.
3. Seed 4: ends `PENDING` after 12 attempts. Step 29 shows a connector ghost with colliding solids outlined white.
4. Press Generate / Replay again: the trace hash is unchanged.

## 7. Task 4: verification cases and Stage 1 summary

Code: [src/verification.js](src/verification.js). Fixtures and locked numbers: `CASES` in [src/samples.js](src/samples.js). Tests: [test/verification.test.js](test/verification.test.js).

Each case locks two things: an exact numerical fixture (coordinates, sizes, elevations, and the validator rows it must produce) and a generator benchmark (seed, `max_attempts`, final state, attempt, record count, rejected-rule sequence and a trace hash). `verifyCase` recomputes both from the live code and compares them to the lock. Change a coordinate or a threshold and the case fails, on purpose.

| | Case A | Case B | Case C |
|---|---|---|---|
| **Expected outcome** | `ACCEPTED`, direct opening | `ACCEPTED`, fixed staircase | `PENDING`, no connector |
| **Fixture inputs** | Hall A 8 x 6 x 4 at (0, 0, 0). Hall B 6 x 6 x 4 at (8, 0, 0.25). Outer wall faces touch at x = 4.5. Same elevation | Hall A at (0, 0, 0). Hall B at (12.5, 2.25, 0). Gap 4.5 m, dY = +2.25 m | Hall A at (0, 0, 0). Hall B at (10.5, 3, 0). Gap 2.5 m, dY = +3 m. Beam 0.6 x 0.4 x 1.8 m centred at (5.75, 3.6, 0) |
| **Validator math** | gap 0 <= 0.01 m; level delta 0 <= 0.05 m; angle 0 <= 5 deg; lateral 0.25 <= 0.3 m; clear width min(2, 2.2) - 0.25 = 1.75 >= 0.9 m; clear height 2.6 >= 2.2 m; passage overlaps 0 <= 0. Each wall loses 1.75 x 2.6 x 0.5 m | 2.25 / 0.2 gives 12 risers of 0.1875 m; tread 4.5 / 12 = 0.375 >= 0.25 m; slope atan(2.25 / 4.5) = 26.565 <= 38 deg; rise 2.25 <= 3 m; span / depth 4.5 / 0.5 = 9 <= 16; both ends anchored; headroom overlaps 0 <= 0 (12 boxes of 2.6 m) | slope atan(3 / 2.5) = 50.194 > 38 deg; tread 2.5 / 15 = 0.167 < 0.25 m; headroom overlaps 5 > 0 (the beam). Rise 3 <= 3 m and span / depth 5 <= 16 still pass |
| **Expected visuals** | Both walls have a 1.75 x 2.6 m hole made of thick boxes; green graph link; no ghost | Amber stepped boxes climb between the halls inside side walls and a stepped ceiling; green link; outlined headroom volumes | Both walls unbroken; red ghost stair; the beam outlined white; dashed amber link labelled PENDING; the panel lists the three failing rules with measured vs threshold |
| **Seed benchmark** | seed 6, 12 attempts: 5 rejections (lateral 0.5 > 0.3 m, support coverage 0.49 < 0.6, span 27.84 > 16, coverage again, span 18 > 16), `ACCEPTED` at attempt 6, 26 records, hash `5f0283ec` | seed 3, 12 attempts: `ACCEPTED` at attempt 1, 13 steps over 4.5 m, 7 records, hash `abcf1d36` | seed 67, 12 attempts: 12 rejections, three solid collisions (first at attempt 7, step 32), `PENDING` at step 51, hash `1cee0c33` |

### Reproduce

`node --test test/` runs 47 tests, including `test/verification.test.js`.

In the viewer, open "Verification Cases (Task 4)" in the scene list, then pick a case.
1. **Numerical fixture** (default): the 3D scene of the fixture and a summary card with expected vs actual outcome and every locked rule next to its live value, marked `match` or `MISMATCH`. The Link and Space tabs below show the full Task 2 and Task 1 detail.
2. **Locked seed trace:** sets the locked seed and budget and plays the trace. The card shows expected vs actual state, attempt, connector, record count, rejected-rule sequence, trace hash, determinism and timeline bounds. Play / Pause runs from Step 0 to the final step and stops by itself.
3. Case A: expect `Verification: PASS`, a clean hole in both walls, and 26 steps in the trace. Case B: a staircase and a 7 step trace. Case C: `PENDING`, unbroken walls and a 51 step trace; step 32 shows the first collision.

### Stage 1 summary

Done: primitive data model and viewer (Task 1); three connectors with measurable rules, PENDING on failure (Task 2); seeded generator with a bounded loop and an immutable audit log (Task 3); three locked cases with fixture and seed benchmarks (Task 4). All geometry is boxes and cylinders with real thickness. Wedges are not used: stairs are stacked boxes.

### Open decisions before Stage 2

1. **Wedge or ramp:** keep stepped boxes only, or add a wedge for smooth ramps and sloped stair undersides? Stepped boxes are exact for collision; wedges are needed for ramps.
2. **Landings:** a flight over 3 m is currently rejected. Stage 2 needs real landings or switchbacks to climb whole floors.
3. **Rules are provisional:** every value in `CONFIG` is a placeholder (slope 38 deg, headroom 2.2 m, riser 0.2 m, span / depth 16, and so on). They need review against the intended player size and movement.
4. **Support model:** support is a single mass under a space, a cantilever column or a lateral anchor, in the space's own frame. Stacked floors will need supports that can rest on other spaces and a load path.
5. **Cylinder walls:** a round room is 12 boxes, and an opening must fit one segment. Decide whether that stays or a wider cylindrical opening is needed.
6. **Soft scoring:** the mandatory gates make the three connector types mutually exclusive, so preferences never break a tie yet. Decide whether to allow overlap between types or drop the soft score until it matters.
7. **Generator shape:** it builds one extra space (B) next to a fixed anchor, with random tables. Stage 2 needs a room graph, a notion of which links are required, and a repair strategy for `PENDING` edges instead of a fixed attempt budget.
8. **Single link only:** one portal pair per link. Several openings between the same two spaces, and loops, are untested.
9. **Obstacles:** only hand-placed beams exist as obstacles. Generated worlds will need every other space to count as an obstacle.
10. **Viewer:** it needs internet for three.js from a CDN. Decide whether to vendor it for offline use.


## Hardening pass (between Stage 1 and Stage 2)

Fixes now in the default rules: connectors may splice into a cylinder shell's slab disc, corridors shorter than 0.2 m are rejected, and wall pieces left by a cut must be at least 0.1 m. These changed the locked traces: Case A hash `eb8e90e3` -> `5f0283ec`; Case C moved from seed 4 (now accepted, because the cylinder bug no longer rejects it) to seed 67 (`1cee0c33`); Case B is unchanged. `C.LEGACY` reproduces the old Stage 1 rules and the old hashes. `src/world.js` (`WorldState`) answers collision, support and portal queries against every placed space. Tests: `test/hardening.test.js` (set `FUZZ_FULL=1` for the full 1,000-seed matrix on both profiles).


## Stage 2, Task 1: multi-flight stairs and a seeded multi-space cluster

Code: [src/connect.js](src/connect.js) (landings), [src/world.js](src/world.js) (structural support, transactions), [src/cluster.js](src/cluster.js) (generator and replay), viewer mode "Stage 2 — Multi-Space Cluster". Tests: [test/cluster.test.js](test/cluster.test.js). Nothing in the Stage 1 `CONFIG` changed: Stage 2 rules are layered on with `C.STAGE2 = { stairMultiFlight: true, groundY: -3.5 }`, and all 71 earlier tests still pass.

### Multi-flight staircases

With `stairMultiFlight` on, a rise above `stairMaxFlightRise` (3.0 m) is split into equal flights (2 for 3 to 6 m) along the same axis, joined by a landing. `stairMaxTotalRise` (6.0 m) is a rule (`STAIR_TOTAL_RISE`). Every part is a `Box`.

| Part | Built as | Rules |
|---|---|---|
| Flight | stacked step boxes, 0.5 m mass, a ceiling slab per step | slope, riser, tread, span / depth, now measured per flight |
| Landing | slab (0.5 m thick, full stair width), its own ceiling, the shared side walls | `LANDING_DEPTH` >= 1.25 m, `LANDING_SUPPORT` |
| Headroom | a clear box above every tread and above the landing, as tall as the clear height; each step uses the higher of its own and the previous level, so the sweep is continuous | `HEADROOM_VOLUME_CLEAR` against every solid in the world (other spaces, connectors, their pedestals, free volumes) |
| Fit | `(span - landings) / flights` must leave a run | `STAIR_RUN_FITS_LANDINGS`, `STAIR_SLOPE` |

**Landing support**, tried in order: `BRIDGE` (both flights are anchored at the two portal walls and the whole span <= 8.0 m), `CANTILEVER` (a wall or core touches the stair's side wall at the landing; the slab projects its width, <= 2.5 m), `BEARING` (a box pier down to the highest solid under the slab, else to `groundY`). If none holds the stair is rejected on `LANDING_SUPPORT`.

### WorldState additions

- `structuralSupportFor(space)`: `BEARING` (Stage 1 RESTS_ON rule against authored masses and the tops of placed solids), `BRIDGE` (carried at both outer ends with an unsupported gap of 1 to 8 m between them), `CANTILEVER` (coverage >= 0.35, farthest floor point <= 2.5 m from bearing mass). `carriedBy` lists only solids that really sit under the floor.
- A wall can now hold several openings: the second connector cuts the first one's pieces again. Before this, the second cut was made on the original box and silently closed the first opening.
- `snapshot()` / `restore()` so a failed detour leaves no trace.

### The cluster generator

`generateCluster(seed, { graph, detour, maxNodeAttempts, config })` is pure and uses Mulberry32. The input graph is explicit data: nodes (shape, size tables, placement recipe, support type) and required edges.

`DEFAULT_GRAPH` (5 spaces, 2 elevations, 4 required edges): hall **H** and rotunda **R** on the ground (level 0); gallery **G** at +5 m on a ground-founded pier; balcony **U** at +5 m cantilevered off H's roof (overhang along +X); loft **V** at +5 m resting on R's roof. Edges H-R, H-G (the 5 m multi-flight stair), G-U, U-V. `COMPACT_GRAPH` drops V and U-V (4 spaces).

1. **Place sequentially.** Each node gets up to `maxNodeAttempts` (6) seeded proposals. A proposal is accepted only if its shell rules and snapping pass, nothing it contains overlaps anything already placed, and it is structurally supported: authored pedestal, column or pier for G, H, R; the world (`structuralSupportFor`) for U, V and detour spaces. Otherwise it is `REJECTED` with the exact rule and the node is re-rolled.
2. **Connect each required edge** the moment both ends exist, through `WorldState.connect`, so every other room, pedestal and earlier connector is an obstacle (no third-room piercing).
3. **1-hop detour.** If the direct connector fails, one intermediate box space D is tried: interior 4 or 5 m along the walk, 6 m across; at the level of either end or midway; the free gap split five ways; its two openings slid along their walls so both legs line up exactly with the two real portals; carried by the world first, then by a pier. The first candidate whose space is valid and whose two connectors are both accepted is committed (space plus two links). A failed candidate is rolled back. The log writes the first 6 rejected candidates and one summary record for the rest.
4. **Still unresolved:** the edge is `PENDING` with `tag: NEEDS_INHABITANT_ACCESS`, the walls stay solid, and nothing is faked. A node that cannot be placed leaves all its edges `PENDING` with the same tag.

**Tuning.** The Stage 1 generator drew pedestal sides from [0.9, 0.85, 0.7] and column radii from [0.75, 0.65, 0.5], and `SUPPORT_COVERAGE` caused 39% of its rejections. The cluster uses [0.95, 0.9, 0.85] and [0.85, 0.8, 0.75] (`CLUSTER` in cluster.js); the Stage 1 `GEN` tables are untouched. Over 24 seeds there are no coverage, reach or centroid rejections for H, R or G.

**AuditRecord** (deep-frozen): the Stage 1 fields plus `tag` (`NEEDS_INHABITANT_ACCESS` or null). `ref.stage` is `node`, `space`, `overlap`, `support`, `edge`, `detour`, `detour-link`, `edge-final` or `final`. Node and detour records carry the proposed `def`, so the viewer can redraw them. The result also holds `events` (every commit, in order), so `replayWorld(result, step)` rebuilds the exact `WorldState` at any step.

### Measured behaviour (seeds 1 to 100, default graph)

| | |
|---|---|
| Whole cluster | 60 COMPLETE, 40 PARTIAL |
| Edge outcomes | H-R: 79 corridor, 6 detour, 15 PENDING. H-G: 72 stairs (all 2 flights; landing 55 bearing pier, 17 bridge), 12 detour, 16 PENDING. G-U: 26 corridor, 62 detour, 12 PENDING. U-V: 100 corridor |
| Balcony support | 60 bearing, 14 bridge (between H's and R's roofs), 26 cantilever; 33 proposals rejected on `SUPPORT_REACH` (overhang > 2.5 m) and re-rolled |
| Placement rejections | 20 solid overlaps (a rotunda touching the hall), 33 `SUPPORT_REACH` |
| Detours | 80 intermediate spaces committed, at most one per edge |

Locked traces (tests): seed 3, 19 records, hash `01573b24` (G-U repaired by one detour, all 4 edges ACCEPTED); seed 2, 21 records, hash `24451368` (H-R misaligned by 0.5 m, too close for a detour, PENDING).

### Viewer

Pick **Stage 2 — Multi-Space Cluster** in the scene list. Controls: `seed` (number or text), target graph, **Generate / Replay** (runs twice and compares the traces byte for byte, shows the trace hash and the outcome), Reset / Step Back / Play / Step Forward / Jump to Final (arrow keys too). The timeline replays the committed events up to the step, so each step shows exactly the world at that moment.

- A proposed space is a cyan ghost, a rejected one red with colliding solids outlined white.
- A direct connector that failed is a red ghost over the two spaces; a `PENDING` edge keeps a dashed amber link labelled `H-R: PENDING (NEEDS_INHABITANT_ACCESS)` for the rest of the timeline.
- **T** makes the shell transparent so the cyan free volumes (the voids) show apart from the solids; **C** cuts the whole cluster (horizontal, or across X or Z) with filled cross-sections. The layer toggles still work.
- The inspector shows the AuditRecord (measured vs threshold, tag), the result, every space with its support mode, every required edge with its state, and the whole log (click a row to jump). Click a solid or a point for the Stage 1 and Stage 2 inspectors.

Single spaces, Connected pairs, Edge-case fixtures, Generated Pair and Verification Cases are unchanged.

### Verify Stage 2, Task 1

`node --test test/cluster.test.js` (19 tests) covers: Stage 1 defaults untouched; flights, landing slab and an independent walk of the real floor profile for rises 3.25 to 6 m, up and down; total rise cap; each landing support mode and its limit; swept headroom blocked by a beam in the lower flight, the landing or the upper flight; structural support limits (2.5 m cantilever, 8 m bridge); a space overlapping a connector refused; third-room piercing; two openings in one wall; determinism and immutability; replay equality at every step; a 24-seed soundness sweep with an independent clearance audit; detour recovery (G-U span, H-G and H-R misalignment) and detour off; `PENDING` tagging with the walls still solid; an unplaceable node; the tuning claim; viewer wiring.

In the viewer, seed 3 shows the whole story: H and R, the 5 m stair with a landing pier, the balcony cantilevered on H's roof, the rejected 9.5 m corridor (step 11), the detour landing D1 built on a pier, and all four edges green. Seed 2 ends with the red H-R ghost and the dashed amber PENDING link.

### Known limits and open decisions

1. Everything in the cluster is axis-aligned (yaw 0). Rotated rooms work in the connectors but are not generated here.
2. The graph is placed in the order given, each node relative to one earlier node (`beside` or `stacked`). A general graph layout is not attempted.
3. Landing piers and detour piers are founded on `groundY` (-3.5 m, the bottom of a Stage 1 pedestal). Whether a pier may cross lower floors, or must rest on a room, is open.
4. A detour is one box space. Gallery shapes (long and thin) and cylinders are not tried.
5. A stair with a landing is straight. Switchbacks are not built, so a 6 m climb needs about 9 m of run.
6. The generator takes 0.1 to 1.5 s per seed (the detour search evaluates many candidates), mostly in the failing cases.

## Stage 2 scaled to full floors

Code: `towerGraph(floors)`, `reachability(result)` and `floorsOf(result)` in [src/cluster.js](src/cluster.js); tests in [test/tower.test.js](test/tower.test.js). No new generator: a tower is a bigger explicit graph run through the same engine (sequential placement, world-aware support, connectors, 1-hop detour, `PENDING` + `NEEDS_INHABITANT_ACCESS`). The locked cluster traces are unchanged.

**Floor layout** (floors 5 m apart: 4 m interior + 0.5 m floor + 0.5 m ceiling). Per floor `f`:
- hall `H<f>` (9 x 7), stacked on `H<f-1>`; rotunda `R<f>` stacked on `R<f-1>`; same-level corridor `HR<f>` between them. `H0` and `R0` stand on the ground.
- from floor 1: gallery `G<f>` stacked on `G<f-1>` (`G1` on a ground pier), reached from `H<f-1>` by the 5 m two-flight stair `S<f>` and joined back to `H<f>` by corridor `C<f>`.
- stairs alternate between the left and right opening of the hall's north wall (x = -3, +3) so two stairs never share a column, and corridors use the middle opening (x = 0). Without this the tall side walls of one stair cut the next.

A 3-floor tower is 8 spaces and 7 required edges, 4 floors is 11 and 10. Upper floors are carried by the floor below (`BEARING`), not by piers.

**Reachability.** `reachability(result)` walks the `ACCEPTED` edges from the first space. A `PENDING` stair strands every space above it, which is what Stage 3 must repair with ropes, ladders or planks. The viewer lists reachable and unreachable spaces and the spaces on each floor.

**Measured (seeds 1 to 40).**

| | 3 floors | 4 floors |
|---|---|---|
| COMPLETE (all edges, so all spaces reachable) | 20 / 40 | 20 / 40 |
| Detour spaces used | 26 | 37 |
| PENDING edges by kind | rotunda corridor 24, gallery corridor 16, stair 16 | 32, 24, 25 |
| Time per seed | about 0.5 s | about 0.8 s |

Most failures are the 0.5 m lateral miss on the ground rotunda (repeated on every floor, because upper rotundas stack exactly on it) and a gallery gap above 8 m that the 8 m corridor limit and one detour cannot cover.

**Viewer.** In "Stage 2 — Multi-Space Cluster" pick "Full tower: 3 floors" or "4 floors" as the target graph. Use **C** with a horizontal cut to slice floor by floor.

**Limits.** Floors are identical in plan (each floor repeats the same ring), all rooms are axis-aligned, and nothing yet sits on a floor except these rooms. (Task 2 below replaces this with varied floors; these graphs are kept unchanged as the regression baseline.)

## Stage 2, Task 2: structural tuning, varied floors, L-turn stairs

Code: [src/connect.js](src/connect.js) (L-turn stairs, `foundPier`), [src/world.js](src/world.js) (`addVoid`, `voids`, `pierUnder`), [src/cluster.js](src/cluster.js) (`tunedTowerGraph`, `variedTowerGraph`, placement fixes, optional edges), viewer option **Full tower: 4 floors (varied, L-turn)**. Tests: section 5 of [test/cluster.test.js](test/cluster.test.js). Everything is still `Box` and `Cylinder` with every solid at least 0.1 m thick (tested on every generated world). All 96 earlier tests pass unchanged, including every locked trace hash: the new rules are switched on in `C.STAGE2` (`stairLTurn`, `pierSlabGrounded`, `pierMinFoundation: 0.6`), and the legacy graphs and records are byte-identical.

### 1. Root causes of the 50% tower failure rate, and the fixes

| Cause (Task 1 towers, seeds 1 to 40) | Fix |
|---|---|
| The ground rotunda was placed with a sideways offset of up to 0.5 m (`lateral` table), above the 0.3 m portal tolerance. Every upper rotunda was stacked by copying the rotunda below, so the miss repeated on every floor (`HR*: ALIGN_LATERAL`, 24 of 3-floor and 32 of 4-floor PENDING edges). | `place.clampLateral`: a `beside` offset is kept inside the tolerance on the 0.25 m lattice. `place.align: '<edge>'`: a stacked space slides (up to 1 m) so its opening lines up with the partner actually placed on its own floor, not the one below. |
| The gallery was drawn 8 to 10 m from the hall. A return corridor over 8 m breaks span / depth 16 on its 0.5 m slab (`C*: SPAN_TO_DEPTH`). | The gap is drawn only from spans that a corridor and a two-flight stair both fit: 7.75 to 8 m. Larger gaps would need a pier in the gap, which the open well forbids in the varied tower. |
| The gallery itself had the same 0.5 m lateral miss (`S1: ALIGN_LATERAL`). | Same `clampLateral`. |

`tunedTowerGraph(floors)` (`TUNED3_GRAPH`, `TUNED4_GRAPH`) is the Task 1 tower with only these fixes.

### 2. L-turn stairs and slab-grounded piers

**L-turn.** With `stairLTurn`, two portals at different levels whose normals are 90 degrees apart (within `alignMaxAngleDeg`) get an L-turn stair. Flight 1 leaves A along A's normal; a square landing (side = clear width, at least 1.25 m: `LANDING_DEPTH`, `LANDING_WIDTH`) turns the walk 90 degrees left or right; flight 2 climbs into B, which must face back along the turn (`L_TURN_FACING`). Risers are equal; the risers are split between the flights to minimise the steeper flight while keeping each flight at most 3 m. Every flight is checked for slope, riser, tread and span / depth; headroom is a box above every tread and above the landing, and each step uses the higher of its own and the previous level, so the swept volume is continuous through the turn. Walls: an outer wall along flight 1 and the landing, a far wall that wraps the corner, and two inner walls, each only as tall as the part it encloses. A Stage 1 config refuses perpendicular portals on `ALIGN_ANGLE` as before.

A 6 m climb as an L needs 4 m + 2 m landing beside the hall face (6.3 m with walls); a straight two-flight stair needs about 9 m.

**Slab-grounded piers** (`foundPier`, `WorldState.pierUnder`). A pier, under a stair landing or under a space with `support: 'FOUNDED'`, goes down to the top of the highest solid below its footprint (a roof slab, a landing ceiling, a pedestal), and to `groundY` only when nothing at all is below it. Two rules:
- `PIER_VOID_CLEAR`: the column enters no void: room interiors, connector passages and reserved shafts.
- `PIER_FOUNDATION`: at least 60% of the footprint bears on that founding level (sampled 10 x 10).

The Task 1 ground pier (`toGround: true`, kept for audits) over a lower room is rejected on `PIER_VOID_CLEAR` (`A.free`). In the legacy towers this now also names a real defect: 7 PENDING stairs on 3 floors (seed 6 for example) had a landing pier founded on a detour room's floor inside its interior (`D1.free`). They were PENDING before on headroom, so their outcome is the same. On 4 floors the rules reject 2 stairs that used to be accepted (stair PENDING 25 -> 27, run with `config: { pierSlabGrounded: false }` to compare); both are in seeds that were already PARTIAL, so COMPLETE stays 20 / 40 and no locked trace changes.

### 3. The varied tower

`variedTowerGraph(floors, seed)` (`VARIED3_GRAPH`, `VARIED4_GRAPH`; `generateCluster` builds the graph from the seed, and the built graph and its `plan` are stored in the result).

- **Hall and rotunda columns** in the middle: hall 10 x 7; rotunda aligned per floor (fix above).
- **Wings alternate** between the two long sides of the hall, so consecutive floors never share a plan. One side (north or south, from the seed) holds the **L-turn cores**: the stair leaves the hall at x = +3.5, turns on a 2 x 2 m landing and enters the long face of a wing yawed 90 or 270 degrees that sits 1 to 2 m off the hall (`tS`). The other side holds the **straight cores**: a two-flight stair across an 8 m **open well** into a wing yawed 0 or 180 degrees. The top floor is always reached by an L-turn, so the cores alternate downward from it.
- **Floor-to-floor heights** per floor: 4 to 6 m on an L floor, 4 to 5 m on a straight floor (the most a straight stair fits in 8 m). Every space on a floor gets interior height = floor-to-floor minus 1 m.
- **The open well** (`WELL.void`, 3.75 x 8 m, from the ground to the top floor) beside the straight stairs is a reserved void: no room, connector, detour or pier may enter it.
- **Balcony** on the top floor, on the roof of the straight wing below, overhanging the well by 1.5 to 2.5 m (BEARING or CANTILEVER).
- **Piers**: a wing is `FOUNDED`. The first wing on each side stands on a ground pier; the next wing on the same side stands on the roof of the wing two floors down (`W1.ceiling`). The L landing of floor 3 stands on the L landing ceiling of floor 1 (`conn.lceil0`); straight landings are bridges.
- **Edges.** Required: hall to rotunda, stair, return corridor (wing to hall) on every floor, and hall to balcony. **Optional**: a stair from the floor below the top up to the balcony, across the well (`X<top>`, `crossing: 'WELL'`). An optional edge is never repaired by a detour and never decides `COMPLETE`; it fails cleanly to `PENDING (NEEDS_INHABITANT_ACCESS)` for Stage 3 (rope, ladder or plank). `final.optionalPending` lists them; `reachability(result, { requiredOnly: true })` walks the ascent path.

### Sweep (seeds 1 to 40; time is one run on this machine, alone)

| Graph | Full structural reachability | Mean / slowest time per seed | PENDING |
|---|---|---|---|
| Task 1 tower, 3 floors | 20 / 40 | 138 / 498 ms | HR 24, C 16, S 16 |
| Task 1 tower, 4 floors | 20 / 40 | 213 / 664 ms | HR 32, C 24, S 27 (25 without the pier rules) |
| Tuned tower, 3 floors | **40 / 40** | 39 / 94 ms | none |
| Tuned tower, 4 floors | **40 / 40** | 59 / 118 ms | none |
| Varied tower, 3 floors | **40 / 40** | 64 / 122 ms | optional X2 only (34 slope, 6 headroom vs the well) |
| Varied tower, 4 floors | **40 / 40** | 85 / 149 ms | optional X3 only (35 slope, 5 headroom vs the well) |

Varied 4 floors, 40 seeds: 80 L-turns (48 left, 32 right), 40 straight stairs (all bridge landings), 40 upper L landings on the lower landing slab, 40 upper wings on a wing roof, 80 wings on ground piers, no detours needed. Placement re-rolls: 8 rotundas touching the hall (gap 0), 2 balconies over the 2.5 m reach limit. Heights drawn: 4 m 25, 4.5 m 44, 5 m 21, 5.5 m 12, 6 m 18. Wing yaws: L 90 / 270 = 20 / 20, straight 0 / 180 = 21 / 19.

Runtime: the bearing sampler in `model.js` now stops at the first mass that covers a sample point instead of building an array per point (same numbers, every Stage 1 value unchanged); towers run about 3.5 times faster than in Task 1.

Locked traces (tests): varied 3 floors seed 1 `d03a19a8`; varied 4 floors seed 1 `47bee379`.

### Viewer

In **Stage 2 — Multi-Space Cluster**, pick **Full tower: 4 floors (varied, L-turn)** (also 3 floors varied, and 4 floors tuned). The well is drawn as a pale violet void labelled `WELL.void: open well`. The inspector adds the floor plan (side, stair kind, rise and wing yaw per floor; balcony overhang) and lists edges with stair kind, turn hand and landing support (`BEARING on GROUND`, `BEARING on conn.lceil0`, `BRIDGE`); optional edges are marked and listed after the required ones. Step through with the arrow keys; the dashed amber link `X3: PENDING (NEEDS_INHABITANT_ACCESS)` stays on screen. Press **T** to see the voids through the shell, **C** with a horizontal cut to slice floor by floor, or a cut across X to see the L landing and its pier.

### Verify Stage 2, Task 2

`node --test test/` passes 105 tests. Section 5 of `test/cluster.test.js` (9 tests) covers: L-turns left and right, up and down, 3.5 to 6 m (slope per flight, riser, tread, landing at least 1.25 x 1.25 x 0.5 m, an independent walk of the headroom boxes through the turn, all boxes at least 0.1 m); the 6.3 m footprint against a straight stair that fails in the same depth; a beam at the turn blocking the headroom; a wrong-facing B; Stage 1 refusing the turn; slab-grounded piers (on a roof, the legacy ground pier rejected for entering `A.free`, an overhanging pier rejected on coverage, a shaft void, a landing over a well rejected, a landing over a roof founded on it); the generator rejecting a `FOUNDED` space over a shaft and re-rolling; at least 85% (measured 100%) full reachability for varied and tuned towers on 3 and 4 floors with median under 0.5 s; varied floors (heights, alternating cores, all four yaws, both turn hands); piers founded on slabs with every column clear of every void; determinism, locked hashes, sound worlds, an untouched well and the optional crossing PENDING; viewer wiring.

### Open decisions before Stage 3

1. The optional well crossing always fails today (too steep for its 6 to 6.5 m run, and it would pass through the well). Stage 3 decides whether it becomes a ladder, a rope or a plank.
2. The varied tower uses a fixed hall size and fixed stair slots; the variety is in sides, yaws, heights, gaps and overhangs. A general floor-plan search is not attempted.
3. Pier coverage is 60% (the Stage 1 bearing value). Whether a pier must bear fully is open.
4. Connector solid ids are not unique across connectors (`conn.lceil0` names the founding slab of every L landing pier). A prefix per connector would make audits clearer. *Done at the start of Stage 3: see below.*

## Stage 3, Task 1: the inhabited access layer (planks, ladders, ropes)

Code: [src/inhabitants.js](src/inhabitants.js). Tests: [test/inhabitants.test.js](test/inhabitants.test.js) (16). Viewer: mode **Tower & Inhabited Layer (Stages 2-3)**, checkbox **Show Inhabited Access (Stage 3)**, preset **Stage 3 annex**.

### Step 0: before Stage 3

The Task 2 state was committed with 105 passing tests. Connector part ids are now globally unique: when `WorldState.connect` commits a connector, each of its solids is renamed `conn.<edgeId>.<part>` (`conn.S2.lceil0`, `conn.HR1.wallL`). The ids returned by `evaluateConnection` itself are unchanged (pair-level tests still look for `conn.landing0`). The only audit text that changes is the landing support string of an upper L landing (`BEARING on conn.S2.lceil0`), so the locked varied 4-floor seed 1 hash moved from `9f555939` to `47bee379`; the varied 3-floor hash (`d03a19a8`) and every Stage 1 and earlier Stage 2 hash did not move.

### What the solver does

`I.solve(result)` takes a finished Stage 2 result and visits every edge still `PENDING (NEEDS_INHABITANT_ACCESS)`, in graph order. For each it works out the lower and upper portal, the rise (`dy`) and the horizontal gap between the two sills, then tries the three elements simplest first and keeps the first that passes. Nothing about Stage 2 is changed: the result is returned as a new frozen object `{ edges, elements, apertures, audit, final }`.

| Element | Applies when | Primitives | What must hold |
|---|---|---|---|
| **Plank** | rise <= 0.75 m | one `Box`, 0.7 m wide, 0.12 m thick (rules: >= 0.6 / >= 0.1) | gap <= 4.5 m; lies flat on the lower sill slab, rests on the upper rim; bearing 0.3 m at both ends; 2.0 m of headroom along its length; enters each doorway within 35 degrees |
| **Ladder** | 0.75 m < rise <= 5.5 m | two `Box` rails (0.12 x 0.1 m) and `Cylinder` rungs (0.1 m across, every 0.3 m) | pitch 55 to 80 degrees; foot on the lower sill slab; rails lean on the upper rim corner and stand 0.9 m above it; free climb volume 0.8 x 0.7 m in front of the rungs |
| **Rope** | rise > 2.5 m | one vertical `Cylinder`, radius 0.1 m | an anchor solid (the upper floor slab: `ledge`, or `cantilever` when that space is cantilevered) touches its top within 0.4 m; clear drop (radius 0.25 m); lower sill within reach |

Each placed element cuts a doorway through the wall behind each portal (the wall becomes its pieces, like a connector), so a rail or a plank never has to pass through a solid wall. Collisions are checked by sampling every part (every 10 cm, points 2 cm inside a surface) against every solid of the cut world and every element already placed. A second, independent check (`I.validate`, 7 cm sampling, whole-world `validate()` as well) is what the tests and the sweep use.

**Audit.** Records continue the Stage 2 numbering and use the states `INHABITANT_PROPOSED`, then `INHABITANT_PLACED` or `INHABITANT_REJECTED`; a candidate that cannot apply (rise outside its window) gets one `INHABITANT_REJECTED` record with no proposal; an edge nothing fits closes with one `PENDING` record (`INHABITANT_ACCESS`). A placed edge becomes `INHABITANT_RESOLVED` with `connector: PLANK|LADDER|ROPE` and `element: inh.<edge>.<type>`. Part ids are `inh.<edge>.plank`, `.ladder.rail0`, `.ladder.rung3`, `.rope`.

**Reachability.** `I.reachability(result, stage3)` returns `{ structural, total }`: structural counts only `ACCEPTED` edges (what `K.reachability` always counted), total adds `INHABITANT_RESOLVED` edges.

### The preset: Stage 3 annex

`I.ANNEX_GRAPH` is a hall `H` with three rooms behind reserved shafts, so the stair or corridor fails and the edge goes PENDING:

| Edge | Across | Rise / gap | Result |
|---|---|---|---|
| `XP` (H to P) | pit | 0 m / 3.5 m | **plank** |
| `XQ` (H to Q) | chimney | 4 m / 1.5 m | **ladder**, about 66 degrees (a plank does not apply: rise over 0.75 m) |
| `XK` (H to K) | chimney | 6 m / 1.0 m | **rope** (more than a ladder takes) |

Structural reachability is 1 of 4 spaces; total reachability is 4 of 4. Locked Stage 3 trace (seed 1): `337bfde6`.

### Sweep (seeds 1 to 40, one run each on this machine)

| Graph | PENDING edges | Resolved | Plank / ladder / rope | Reachable, structural -> total | Validator problems | Solve time (median / max) |
|---|---|---|---|---|---|---|
| Default 5 spaces | 17 | 4 | 4 / 0 / 0 | 84.5% -> 86.5% | 0 | 20 / 41 ms |
| Uniform tower, 3 floors | 56 | 20 | 20 / 0 / 0 | 66.3% -> 69.4% | 0 | 41 / 95 ms |
| Uniform tower, 4 floors | 83 | 28 | 28 / 0 / 0 | 63.2% -> 66.1% | 0 | 75 / 181 ms |
| Tuned tower, 4 floors | 0 | 0 | none needed | 100% | 0 | 40 / 53 ms |
| Varied tower, 3 floors | 40 | **0** | 0 / 0 / 0 | 100% | 0 | 55 / 67 ms |
| Varied tower, 4 floors | 40 | **0** | 0 / 0 / 0 | 100% | 0 | 77 / 91 ms |
| Stage 3 annex | 120 | 120 | 40 / 40 / 40 | 25% -> 100% | 0 | 9 / 11 ms |

The planks in the uniform towers bridge misaligned or touching-rotunda doorways (`ALIGN_LATERAL`, gap about 3 m, rise 0). The remaining PENDING edges there are 8 to 12 m gaps or stairs of 5 m rise over 8 to 10 m, which none of the three elements can span.

### Finding: the varied tower's well crossing cannot be resolved from the hall (resolved in Task 2)

The optional well crossing (`X2` / `X3`, hall on the floor below the top up to the balcony) is evaluated on every seed and always rejected, on all three elements, when it starts at the hall. Its numbers are rise 4 to 6 m over a 5.5 to 7 m gap, across the open well. A plank needs a rise of at most 0.75 m; a ladder over that gap lies at 27 to 41 degrees (needs 55), or its rise is over 5.5 m (14 of 80 seeds); a rope cannot reach the lower sill from the upper one (6.4 m away, reach 1.0 m). Widening a limit would not help: the gap is 3 to 4 times what any of the three elements spans. Task 2 leaves those limits alone and gives the tower a ledge instead (see below); the direct attempts are still audited and still rejected.

### Viewer

Pick **Tower & Inhabited Layer (Stages 2-3)** and the graph **Stage 3 annex: plank, ladder and rope across shafts** (or any tower). **Show Inhabited Access (Stage 3)** is on by default; it extends the timeline past the Stage 2 steps with the Stage 3 records (`Step 27 / 27 (Stage 3)`). A proposal is drawn as a cyan outline, a rejected candidate as a red outline, a placed element in warm wood (plank, ladder) or hemp (rope). The dashed amber `PENDING` link turns into a solid teal `INHABITANT_RESOLVED` link. The inspector shows **Structural Reachability** and **Total Reachability (with Ropes/Ladders/Planks)** side by side, the element's measurements, and the Stage 3 records in the audit log. Switching the checkbox off returns to the pure Stage 2 view and timeline.

### Verify Stage 3, Task 1

`node --test test/` passes 121 tests. `test/inhabitants.test.js` covers: unique connector ids (step 0); the annex (all three elements, reachability numbers, audit shape and immutability, determinism over seeds 1 to 8, locked hash); the varied towers' well crossing (seeds 1 to 8, both heights: evaluated, rejected on the stated rules, never colliding); every graph over seeds 1 to 6 with the independent audit; a plank (placed at rises 0, 0.5, 0.75; rejected for gap, headroom, a crate on its line, a doorway too narrow, thickness and width); a ladder (rails and rungs, even spacing, pitch 55 to 80, rejected for shallow pitch, a pitch cap, a blocked climb, a rise outside its window); a rope (vertical cylinder, radius, anchor; rejected for the anchor, a post in the drop, a gap beyond reach, a drop under 2.5 m or over the cap); the geometry rule (boxes and cylinders only, 0.1 m minimum, unique part ids, doorways cut); and that Stage 2 hashes are untouched by `solve`.

### Limits and open decisions

1. The brief fixes the windows (rise, gap, pitch, headroom, radius); the rest is mine and provisional, all in `INHAB`: 35 degree approach angle, 1.0 m rope reach to a sill, 0.4 m anchor reach, 12 m longest rope, 0.9 m of ladder above the rim, the order plank, ladder, rope. They are only enforced; tests can move any of them with `solve(result, { limits })`.
2. An element runs from one doorway to the other. Chains (a plank to a ladder to a rope) and elements that do not start at a doorway are not attempted, which is why wide Stage 2 gaps stay PENDING.
3. The well crossing (above): solved in Task 2 with an intermediate ledge, the first of the options listed here.
4. The ladder's top and a plank's upper end rest on the rim corner of the upper sill slab (a line contact). A fixing detail (a notch, a lashing) is not modelled.
5. Elements are static; no occupancy, load or one-way rule (a rope is climbed up and down) is modelled.

## Stage 3, Task 2: the well ledge, graybox props and JSON export

`node --test test/` passes 136 tests: the 121 earlier ones plus 15 in `test/props_export.test.js`. One earlier test (`test/inhabitants.test.js`, the varied well crossing) changed on purpose: it used to lock "stays PENDING" and now locks "direct attempts rejected, ledge relay resolves". No `INHAB` limit moved (a test pins every one). No Stage 2 hash moved either.

### 1. The well ledge (`src/cluster.js`: `wellLedge`)

The crossing is 4 to 6 m up over 5.5 to 7 m across, so nothing on the hall wall can reach the balcony. The balcony overhangs the well 0.5 to 2.5 m past the wall of the straight-side wing below it, and that wing is already reachable from the hall (edge `C`). So the ledge goes on the wing's well wall:

- a **Box slab** (0.5 m thick, 2.2 m wide) level with the wing floor, cantilevered off the wing wall, reached through a 1.4 x 2.2 m doorway cut at floor level (the same carving as every other doorway, kept clear of the wing's other openings by 0.3 m);
- it reaches just past the balcony's outer edge: for a rise of up to 5.5 m, far enough for a 76 degree ladder (the INHAB window is 55 to 80); for a taller rise, 0.6 m past the edge with a rope hanging there;
- when the slab would project more than 2.5 m, a **Cylinder pier** (r 0.4) from the ground carries it 0.5 m from the tip, so no unsupported stretch is ever longer than 2.5 m (`CANTILEVER` or `PIER_SUPPORTED`, in the result);
- checked: door jamb and gaps, cantilever <= 2.5 m, thickness >= 0.1 m, no overlap with any solid or connector, and wholly inside the reserved well volume (`LEDGE_*` rules, listed in `stage3.ledge.checks`).

`wellLedge(result, world)` is derived from the replayed world, so it adds nothing to the Stage 2 trace. `inhabitants.solve` adds its solids to the world, tries the hall crossing first (always rejected, audited, as before), then tries the same plank / ladder / rope order **from the ledge** (records carry `ref.relay = 'WELL.ledge'`). Over seeds 1 to 40: all 80 varied towers resolve, 66 with a ladder and 14 with a rope, 21 ledges are plain cantilevers and 59 are pier-supported; the independent audit finds no collision. A wide abyss with no ledge (9 m, same level) stays a clean `PENDING`.

### 2. Interior props (`src/props.js`)

`placeProps(result, stage3)` returns a frozen `{ seed, baseSteps, props, audit, stats }`. It is seed driven (each room has its own stream, from the seed and the room id) and deterministic. Every prop is a Box or a Cylinder, at least 0.1 m thick:

| kind | primitive | where |
|---|---|---|
| `pillar` | Cylinder r 0.35, floor to ceiling | halls and rotundas that are wide (box >= 9 x 6 m, or radius >= 4 m); 2 or 4 |
| `altar_base` + `brazier` | Box 1.6 x 0.9 x 1.0, Cylinder on top | the focal point of each major chamber (area >= 30 m2), the centre first |
| `cover`, `barricade`, `rubble` | low Boxes | 1 to 3 per room, against a wall |

Each candidate is judged by `PROP_THICKNESS`, `PROP_FLOOR_THICKNESS` (floor >= 0.1 m), `PROP_ON_FLOOR` (base on the floor top, footprint wholly on the floor), `PROP_IN_ROOM` (5 cm off the walls), `PROP_SOLID_CLEAR` (touches no wall, ceiling, stair, connector opening, ledge or other prop) and `PROP_PATH_CLEAR`. The last one is the clearance rule: no prop may touch a **walkable zone**, each 2.2 m tall (so headroom on every path stays above the 2 m threshold): an apron in front of every doorway (1.6 m deep, the door plus 0.8 m wide), a 1.2 m wide corridor between every pair of doorways in the room (the ledge door included), and the volume around each plank, ladder and rope, 0.8 m out. Up to 6 attempts per prop; every attempt is an `AuditRecord` (`PROP_PLACED` or `PROP_REJECTED`, with the failing rule and what it touched), numbered after the Stage 3 records. About 40 to 55 props are placed per varied tower, after 60 to 80 rejected attempts; placing takes 50 to 70 ms. `props.validate(result, stage3, props)` re-checks everything independently.

### 3. JSON export (`src/export.js`)

`exportTowerJSON({ result, stage3, props }, { includeProps })` returns a plain object; `exportTowerJSONString` the same as pretty text. Sorted by id, numbers rounded to 1 mm, no clock or random number: the same seed gives the same bytes (140 to 200 KB for a varied tower). Units are metres, right-handed, +Y up, like Godot 4.

```
{ "schema": "tower-scene/1", "units": "m", "axes": { "up": "Y", "handedness": "right" },
  "metadata": { seed, graphId, floorCount, spaceCount, traceHash, inhabitantHash, propsHash, includesProps,
                reachability: { spaces, structural: { reachable, unreachable }, total: { reachable, unreachable } },
                traversalCounts, solidCount, ledge: { id, mode, projection, cantilever } },
  "solids": [ { id, role, shape: "box" | "cylinder", space | edge | element | kind,
                position: { x, y, z },                       // centre
                rotation: { yawDeg, quaternion: { x, y, z, w } },   // full orientation
                size: { x, y, z }                            // box, along its own axes
                radius, height                               // cylinder, axis = local +Y
              } ],
  "traversals": [ { id, kind, state, required, a, b,
                    from: { space, portal, position }, to: { space, portal, position },
                    entry: { x, y, z }, exit: { x, y, z },
                    rise?, via?, stair?,                        // staircase, detour
                    element?, zone?, relay? } ] }               // plank, ladder, rope
```

- `role` is one of `wall`, `floor`, `ceiling`, `pier`, `stair_step`, `landing`, `plank`, `ladder`, `rope`, `prop`. The ledge slab is a `landing` and its pillar a `pier`.
- `kind` is one of `corridor`, `direct_opening`, `staircase`, `detour`, `plank`, `ladder`, `rope`, `pending` (a Stage 2 `DETOUR` is a chain through another room, so it is its own kind).
- `entry` / `exit` are the 3D points a character enters and leaves by: the two doorway thresholds for walked connectors; for a ladder or rope the foot (on the lower sill, or on the ledge) and the upper sill the climber steps onto; for a plank its two ends. `zone` gives Godot the interactable: `{ type: "climb", bottom, top, front, width, climbDepth, climbWidth }` (ladder), `{ type: "climb", bottom, top, radius, clearRadius }` (rope), `{ type: "walk", from, to, width, thickness }` (plank). `relay` (the varied tower's crossing) names the ledge, its wing and the doorway the route starts from, and `from` is that doorway.
- A `PENDING` edge is exported with `kind: "pending"`, its `reason` tag and the portals it would have used.
- Wall cuts are exported as the wall pieces that remain (`H1.wall+X~0`), so no cut is needed on import. Reserved volumes, clearance zones and connector opening volumes are not solids and are not exported.
- `validateExport(doc)` checks the schema (roles, kinds, finite numbers, unit quaternions, every primitive >= 0.1 m, zones present).

### Viewer

In **Tower & Inhabited Layer**: the ledge appears from the first Stage 3 step on; the interior props appear at the final step and are toggled by **Show interior props (final step)**; the proof line reports whether the props are identical on two runs and how many were placed or rejected. **Export JSON** downloads `<graph>-seed-<seed>.json`, with or without props according to that toggle.

### Verify Stage 3, Task 2

`node --test test/` (136 tests). `test/props_export.test.js` covers: every INHAB limit pinned to its Task 1 value; the varied well crossing resolved on seeds 1 to 40 of both towers with every ledge check passing, a ladder and a rope both occurring, both ledge modes occurring, and the independent audit empty; ledge pieces (Box / Cylinder, thickness, level with the wing floor, inside the well, no overlaps, pier on the ground carrying the slab); a wide abyss staying PENDING; props (primitives only, >= 0.1 m, deterministic, on a >= 0.1 m floor, pillars reaching the ceiling, validate() empty, a 1 m wide walker crossing every doorway pair without meeting a prop, no prop within 0.5 m of a plank, ladder or rope, audit numbering and immutability, validate() catching a prop in a doorway, a thin prop and a floating one); export (same bytes twice, schema-valid on five graphs, solids equal the scene by id, position, size and yaw, quaternions turn local axes onto the part axes, props optional, traversals equal the graph edges with entry/exit/zone, a PENDING edge exported as pending, a bad document rejected); and the viewer wiring.

### Limits and open decisions

1. Only the varied tower has a ledge. The uniform towers and the annex have none, so their wide gaps stay PENDING.
2. The ledge's ladder pitch (76 degrees) and the rope tip (0.6 m past the balcony edge) are mine; both stay inside the INHAB windows and are constants in `LEDGE`.
3. A ladder from the ledge ends at the balcony rim, so the route is hall, corridor, wing, ledge door, ledge, ladder: the edge `X` is `INHABITANT_RESOLVED` between the hall and the balcony, but its `from` in the export is the ledge door. Reachability counts do not change (the tower is already fully reachable); it is a shortcut.
4. Prop sizes, counts and the clearance widths (1.6 m apron, 1.2 m corridor, 0.8 m element margin) are provisional and live in `PROP`. Props are static graybox blocks: no hit boxes, no navmesh, no material or gameplay tags beyond `kind`.
5. The viewer draws props only at the final step, not on the timeline.

---

## Stage 4, Task 1: the 100-floor tower, displaced stair cores and the safety rules

Everything here is new code on top of the unchanged Stage 1 to 3 generators; no Stage 1 to 3 default moved. The 136 earlier tests pass byte for byte (locked trace hashes included), and 17 new tests are in `test/tower100.test.js`.

### 1. The three safety rules (`src/world.js`, `src/inhabitants.js`)

| Rule | What it checks | Where |
| --- | --- | --- |
| `TERMINUS_FLOOR_REQUIRED` | both ends of every corridor, direct opening, staircase, plank, ladder and rope are real spaces with a floor slab >= 0.1 m thick and a walkable floor >= 2 m x 2 m; a ladder or rope's foot and head each stand over solid floor at the right height (the well ledge counts as a floor); a stair's lowest and highest tread sit at its two thresholds | `WorldState.safetyAudit()`, `inhabitants.safetyAudit()` |
| `BOUNDED_DEAD_END` | every space with exactly one link (structural or inhabitant) keeps its floor, **every** perimeter wall (named by shape: 4 for a box, 12 for a cylinder; a doorway leaves wall pieces, so a wall counts while any piece remains) and its ceiling | same |
| `BIDIRECTIONAL_RETURN` | every traversal is walkable both ways: portals sit on their own floors and a clear passage remains; a ladder's rails stand >= 0.8 m above the upper sill with pitch 55 to 80 degrees and rise <= 5.5 m; a rope's top is at the upper sill, within 1 m of both sills, drop <= 12 m; a plank rises <= 0.75 m. Then a directed walk graph (two arcs per traversal) is swept from the first space forwards and backwards: anything reachable but not returnable is a soft-lock | `inhabitants.safetyAudit()` |

`WorldState.validate()` and `inhabitants.validate()` now report these as problem strings (`TERMINUS_FLOOR_REQUIRED: ...`). `safetyAudit()` returns `{ violations, checked, ... }` where each violation is an **AuditRecord-shaped object** (`state: 'REJECTED'`, `rule`, `tag` = the rule name, `involvedIds`, `measured`, `op`, `threshold`, `unit`, `reason`, `ref.stage: 'safety'`), numbered after the Stage 3 audit, so a caller can append them to a trace. The tests prove the validators fire (a 5 cm floor, a deleted wall, a ladder whose rails stop at the sill, an element whose room is missing).

### 2. The 100-floor generator (`src/tower100.js`)

```js
const T = require('./src/tower100.js');
const slice = T.generateTowerSlice(masterSeed, startFloor, floorCount = 4, options);
//   startFloor 1..(101 - floorCount), floorCount 3..8 (4 to 6 in practice)
//   options.props = false skips the graybox props; options.maxVariants (default 12)
T.verifySlice(slice);   // { problems: [] } re-derives every guarantee from the geometry
```

Only the requested slice is built, so floors 1..100 are never in memory together. A slice is the Stage 2 varied-tower plan (L-turn and straight stair cores alternating, wings on piers, an open well, a top balcony) re-parameterised per stratum, plus dead-end alcoves, built with the **unchanged** `generateCluster` and `solve`. A candidate is accepted only if Stage 2 is COMPLETE, nothing is left PENDING, the safety audit is empty and every space is reachable; otherwise the next deterministic variant is tried (`slice.attempts` lists what was discarded; across 820 test slices none was needed). Same `(masterSeed, startFloor, floorCount)` gives the same bytes.

Per-floor draws (stratum, pitch, whether and how a floor carries an alcove) are seeded by `hash(masterSeed, floor)`, so a floor asks the same questions in every slice containing it. The stair type alternates from the slice's top (the top floor is always reached by an L-turn, as in Stage 2), so the actual stair kind of a floor can differ between two overlapping slices; `elevation` per floor is a nominal sum of stratum mean pitches and is metadata only.

**The five strata** (`pitch` = floor to floor, the interior clear height is pitch minus 1.0 m of slabs; a straight stair fits 5 m in the 8 m well, an L-turn 6 m):

| Floors | Stratum | Pitch L-turn / straight | Rooms | Alcove chance and access | Character |
| --- | --- | --- | --- | --- | --- |
| 1 to 20 | `FOUNDATION_CISTERNS` | 4 to 4.5 / 4 to 4.5 | halls 12 m wide | 50%; corridor 80%, plank 20% | heavy piers, wide halls, low and medium ceilings |
| 21 to 45 | `INHABITED_GALLERIES` | 4.5 to 5 / 4.5 to 5 | halls 10 m, well +0.5 m | 85%; corridor 20%, plank 45%, ladder 35% | cantilevered balconies and wings, dense planks and ladders |
| 46 to 70 | `WIND_SHAFTS` | 5.5 to 6 / 4.5 to 5 | well +1.5 m (widest) | 55%; corridor 25%, plank 20%, ladder 25%, rope 30% | wide open wells, high-altitude ropes, narrow walkways |
| 71 to 90 | `HIGH_VAULTS` | **6** / 4.5 to 5 | halls 12 m, well +0.75 m | 60%; corridor 40%, plank 30%, ladder 30% | monumental chambers, 6.0 m L-turn climbs |
| 91 to 100 | `APEX_SPIRE` | 5.5 to 6 / 4 to 4.5 | rotunda r 4 m, 5 x 5 m alcoves | 70%; corridor 25%, ladder 40%, rope 35% | tighter footprints, steep ladders and ropes, exposed ledge |

**Dead-end alcoves.** Each chosen floor gets a 6 x 6 m (apex 5 x 5 m) alcove west of its hall on a slab-grounded pier, a bounded room with an altar plinth and brazier as its landmark (`props.js` now treats `kind: 'alcove'` as an altar room down to 20 m2). Access is `CORRIDOR` (a required corridor across 1 to 2 m), or an optional crossing over a reserved chimney: `PLANK` (3.5 m, same level), `LADDER` (+3 or 4 m over 1.5 m) or `ROPE` (+6 m over 1 m), resolved by the Stage 3 solver and audited both ways. A slice always has at least one. A rope hangs the full height of its chimney, so the planner keeps any other alcove out of a rope's height range. Rotundas are also natural dead ends and are audited the same way.

**Slice caps.** The bottom floor's hall and rotunda and the top floor's hall, rotunda and balcony are fully enclosed rooms (solid floor, every wall, ceiling): the slice never opens onto a void. They are listed in `slice.caps` and re-checked by `verifySlice`.

**Displaced stair cores.** The main ascent stair alternates the hall face (north, south), the type (L-turn, straight) and the wing yaw (90/270 or 0/180) on consecutive floors, so two cores are always on opposite faces and at least 7 m apart. It never arrives in the room the next one leaves from: a stair lands in a wing, and a corridor leads back to the hall, so every floor transition crosses a room beyond the hall and no hall links straight to the next hall. `slice.stairCores` records each core's face, position and yaw; the test asserts a different face, >= 6 m apart, an alternating type and no shared room for every consecutive pair.

**Secret shortcut.** The Stage 3 ledge crossing from the floor below the top up to the balcony is tagged `SECRET_SHORTCUT` (`slice.shortcuts`): an optional ladder or rope resolved from the well ledge, two-way, reaching a floor higher than where it starts. Every space is also reachable without it.

### 3. JSON export and viewer

`exportTowerJSON({ result, stage3, props, slice })` adds, only when `slice` is given (a document without it is unchanged):

- `metadata`: `startFloor`, `endFloor`, `masterSeed`, `strata`, `floors[]` (`floor`, `stratum`, `level`, `nominalElevation`, `ceilingHeight`, `pitch`, `stairIn`, `spaces`, `alcove`), `deadEndSpaces[]`, `stairCores[]`, `shortcuts[]`, `caps`, `bidirectionalVerified: true`.
- each traversal: `tags` (`MAIN_STAIR_CORE`, `SECRET_SHORTCUT`, `CROSS_SHAFT`, `DEAD_END_ACCESS`), `crossFloor` (`{ fromFloor, toFloor }` or `null`), `bidirectional`, and `stairCore` for main stairs. Each room solid gets its `floor` number.
- `validateExport` also checks these fields.

In the viewer pick **Stage 4 - 100-Floor Tower Slice**: Master Seed, Start Floor (1 to 97 for 4 floors; a floors-in-slice selector 4 to 6 lowers the maximum), the five jump buttons (*Floor 1 Cisterns*, *Floor 30 Galleries*, *Floor 55 Wind Shafts*, *Floor 80 High Vaults*, *Floor 95 Apex*), the Stage 2 and 3 timeline for step-by-step playback, the **Show interior props** toggle and **Export JSON**. Safe dead-end rooms are drawn green (floor and volume, label `SAFE DEAD END`), main-path rooms keep the gold floor and are labelled `main path`, each with its floor number and stratum. The right panel lists the floors and strata, stair cores, shortcuts and dead ends, and the proof line reports determinism on two runs and the safety audit.

### 4. Speed

A 4-floor slice used to cost about 400 ms through the same pipeline (cluster 100, solve 130, world replays 3 x 60, props 90). Four changes, none of which alters any result (the 136 earlier tests and their locked hashes pass unchanged):

1. `model.js`: `sampleFootprint` is memoised and the coverage/reach/centroid of a bearing test is computed once per footprint and set of touching masses (RESTS_ON and CANTILEVER differ only in thresholds); the inner loop no longer allocates.
2. `cluster.js replayWorld`: the first replay of a result is kept and every later caller (solver, props, audits) gets a cheap private copy.
3. `connect.js overlaps`: no per-call allocation and an early exit when the plan bounding circles do not touch.
4. `inhabitants.js solve`: each part's sample points are tested only against shapes whose bounds meet the part.

Measured on this machine (820 verified slices, seeds 1 to 20, all strata, 3 to 6 floors): median **60 ms**, 95th percentile 80 ms, max 102 ms for a 4-floor slice with props; the full suite went from about 67 s to about 7 s.

### Verify Stage 4, Task 1

```powershell
node --test test/                    # 153 tests, all pass
node --test test/tower100.test.js    # the 17 Stage 4 tests alone
```

`test/tower100.test.js` covers: the five strata tile 1..100 with the brief names and pitches in 4 to 6 m; argument validation and every contiguous slice; byte-identical regeneration and per-floor stratum stability across overlapping slices; the full independent audit of 20 slices over all five strata (terminus, dead ends, two-way return, reachability, world and props, no discarded candidate); terminus, dead-end and return rules re-measured in the test itself; validators firing on sabotaged worlds; closed caps at both slice boundaries; stair-core displacement and no hall-to-hall link; a two-way `SECRET_SHORTCUT` in every slice with all spaces reachable without it; stratum modulation (low cisterns, 6.0 m vaults, wide wind-shaft wells, ropes high, planks and ladders in the galleries); no overlaps anywhere and every exported solid a Box or Cylinder >= 0.1 m; the slice JSON; replayed worlds being private copies; and the < 200 ms budget per 4-floor slice.

In the viewer: open `http://localhost:8765/`, choose **Stage 4 - 100-Floor Tower Slice**, press *Floor 55 Wind Shafts*; the proof line should read "identical on 2 runs" and "all hold", green rooms are the dead ends, and **Export JSON** downloads `tower-<seed>-floors-55-58.json`.

### Limits and open decisions

1. A slice is built in its own local coordinates (floor `startFloor` at y = 0 on a ground-founded base); `nominalElevation` places it in the tower only approximately. Two overlapping slices are separately valid towers, not the same geometry: only the per-floor stratum, pitch range and alcove draw are shared. Exact stitching of adjacent slices would need a fixed per-floor plan, which I have not done.
2. The stair type alternates from the slice's top, not from a global floor parity, because the top floor must be reached by an L-turn (the Stage 2 ledge and balcony depend on it).
3. `ceilingHeight` in the export is the interior clear height (pitch minus 1.0 m); I read the brief's "ceiling height 4.0 to 6.0 m" as the floor-to-floor pitch, since an L-turn stair cannot climb more than 6 m.
4. Stratum parameters (probabilities, widths, pitches) are mine and live in `STRATA`; "heavy piers" is expressed through wide halls and the existing founded piers, not a new pier type.
5. Alcoves are always on the west face of their hall. Planks, ladders and ropes cross a reserved chimney; an alcove is skipped where a rope's height range would collide with another alcove.
6. Props are placed per slice and are not part of any stratum-specific rule beyond the alcove altar.
7. For the Godot 4.7 importer (Task 2, not started): `tags`, `crossFloor`, `stairCore`, `floor` per solid and `metadata.floors` are the intended hooks; the schema string is still `tower-scene/1`.

## Stage 4, Task 1B: deterministic slice stitching and continuous world coordinates

Task 1 built every slice in its own local coordinates. Task 1B replaces that with one fixed plan for the whole tower, so any floor is **byte-identical in every slice that contains it** and two adjacent slices join into one valid world.

### 1. The per-floor schedule (`T.floorSpec(masterSeed, floor)`)

A pure function of `(masterSeed, floor)`, memoised per seed, independent of `startFloor`. It returns: `stratum`, `pitch` (4.0 to 6.0 m), `baseY`, `ceilingY`, `roofY`, `slabBottomY`, `interiorHeight`, hall/wing/rotunda sizes, `wing` (side, yaw, face, kind, `foundationY`), `stairCore` (L-turn or straight, core anchor XZ), `well` (footprint and Y band), `alcove` (mode, size, `foundationY`) and `rotunda`.

- Floor 1 starts at `baseY = 0` on the ground (`GROUND_Y = -3.5`). `baseY(k)` is the sum of the pitches of floors 1 to k-1, so world Y is continuous across any seam.
- The stair kind alternates by floor parity with one seed bit (it no longer alternates from the slice's top). The pitch of a floor follows the stratum and stair kind of the floor it is reached from; floor 100 has pitch 5.
- Alcoves are scheduled in two passes over the whole tower: the apex chamber A100 first, then a forced vertical LADDER/ROPE shortcut alcove at every `k % 3 === 2` (LADDER with a 3 m rise if a rope conflicts), then random alcoves. Conflicts are checked on the extended spans (chimney included).
- Founding levels are scheduled too: a wing stands on the roof of the wing two floors below, an alcove on the nearest lower alcove, the L-turn landing on the ceiling of the stair two floors below (a memoised two-room probe), otherwise the ground. So a pier on a slice with `startFloor > 1` lands on the slab below and never pokes into a lower room.

### 2. Window and ownership

The Stage 2 and 3 solvers still run unchanged, on a **window**: the slice's floors plus ghost neighbours (the hall, rotunda and, if it is a ladder or rope, the alcove of the floor below, and the wing of the floor above). Ghost nodes are placed but not validated and are never exported.

Floor `k` **owns** H, R, A, W, the hall-to-rotunda and wing-to-hall corridors, the alcove edge and the ascent stair `S(k+1)` that leaves it. The seam is the carved arrival doorway in the wing `W(e+1)`, owned by the upper slice. `slice.owned` lists the owned spaces and edges; exports, props (seeded by `(seed, room id)`) and traversals include only owned items.

`cluster.js` gained four opt-in hooks (old graphs unaffected): `options.nodeRng`, `node.ghost`, `node.foundationY` and `edge.groundY`. Props filter with `options.rooms`.

### 3. Seams

- **Bottom (Floor 1):** ground piers and the entry antechamber (`caps.bottom.kind GROUND_ENTRY`). **Top (Floor 100):** a closed apex chamber, a bounded dead end (`APEX`).
- **Internal seams:** an open, aligned portal, never a blind wall. `slice.seam.{bottom,top}` and `slice.seamPorts.{bottomPort,topPort}` give the portal's world position (threshold Y equal to the scheduled `baseY`), normal, width and height.
- `verifySlice` reports an internal seam as `SLICE_BOUNDARY_STITCHED` (threshold Y, committed stair, carved wall, stair reaches the threshold, no ghost solid leaked into the export). Interior dead ends and the Floor 1 and Floor 100 caps still enforce `TERMINUS_FLOOR_REQUIRED`, `BOUNDED_DEAD_END` and `BIDIRECTIONAL_RETURN`.
- `T.combineSlices([a, b, ...])` merges adjacent slices into one `WorldState` (adding ghost endpoint spaces for the dangling stair), and `T.combinedReachability` walks it both ways.

### 4. Export and viewer

`exportTowerJSON` slice documents add `metadata.floorElevations` (`[{floor, baseY, ceilingY, stratum}]`), `metadata.worldBounds`, `metadata.seamPorts` and `metadata.seams`; the schema of a slice is `tower-slice/2`. Coordinates are rounded to 1 mm, which is what makes overlap exports byte-identical.

In the viewer, the slice inspector shows **World elevations** per floor and the seam ports in world coordinates. The checkbox **Preview Next Slice Stitch (+4 floors)** draws the adjacent upper slice as a blue ghost on top of the current one (shown when the timeline is at its last step).

### Verify Stage 4, Task 1B

```powershell
node --test test/                    # 160 tests, all pass (the 136 Stage 1-3 tests and their locked hashes untouched)
node --test test/tower100.test.js
```

New tests: `floorSpec` purity; overlap identity (floors 3 and 4 of `slice(1,4)` against `slice(3,4)`, byte-identical solids and traversals, 5 pairs); the union of adjacent slices equals a longer slice (including strata boundaries 20|21, 45|46, 70|71, 90|91); `slice(1,4)` + `slice(5,4)` combined: no collisions, `validate` and `safetyAudit` clean, floor 1 reaches floor 8 and returns across the seam; well continuity; `SLICE_BOUNDARY_STITCHED` with negative cases; a full tiling of the tower into 25 slices for two seeds; under 200 ms per 4-floor slice (best of three).

Outside the suite: 512 slices (seeds `k1` to `k4`, 3, 5, 6 and 8 floors, every third start floor) all generate and pass `verifySlice`.

### Limits and what changed from Task 1

1. **Changed:** Task 1's limit 1 (local coordinates, no stitching) and limit 2 (stair kind alternating from the slice top) no longer apply.
2. **Changed:** `SECRET_SHORTCUT` now means a forced vertical LADDER/ROPE alcove at `k % 3 === 2` (any three consecutive floors hold one), not the well-crossing ledge route. The balcony and well crossing are not part of a slice.
3. There is no variant fallback any more: the plan is fixed, so a failure throws instead of trying another variant (none occurred in the sweeps above).
4. Hall width is per stratum. A cold 4-floor slice takes about 100 to 250 ms the first time (the landing probes are memoised); the timing test uses best-of-three.
5. Still Box/Cylinder only, every element at least 0.1 m thick. Water, traps and the Godot importer are not started.

## Historical Stage 4 prototype — standalone window inserts retired

Two standalone generators of this workspace now drive the pillars and the windows of the tower. The integration module is [src/pillars_windows.js](src/pillars_windows.js); `Generador_Pilares/` (a Python reference, `pillar.py` 1.3.3) and `Ventanas_Generador/` (a specification with a HTML lab, v1.3.1) stay untouched as the sources of the rules. Neither has JavaScript code to call, so both were ported rule for rule; the table says what is kept and what the `Box` / `Cylinder` rule forces to change.

### What is kept

| Source | Kept in the tower |
|---|---|
| `pillar.py` `Spec` | the same fields and range checks (height 2..30, radius .3..2.5, radial 12 or 24, damage 0..1); `pillarSpec(masterSeed, floor, localId, height, stratum)` builds one, the seed is drawn from `(masterSeed, floor, localId)` only |
| `pillar.py` proportions | base height `min(.75 R, .15 H)`, capital height `min(.65 R, .15 H)`; base profile 1.35 / 1.18 / 1.0 at 22% / 50% / 100% of the base; capital profile 1.15 then 1.35 at its half |
| `pillar.py` shaft | fluted shafts (24 radial) keep the mean of ridge and valley radius (0.94 R); the `water` state erodes the foot by `R * .15 * damage * exp(-y / 1.8 R) * .825` in three bands at the water rings |
| window lab profile | `r = w / 2`, `C = r (ratio^2 - 1) / 2`, `rad = r + C`, `A = acos(C / rad)`, `n = 5` samples per half, so the rise is `r * ratio`; the four families RECTANGULAR 0, ROMANESQUE 1, OJIVAL 1.732, LANCET 2.2 |
| window lab facade (v0.8) | bay count from length, end margin and minimum pier, equal piers between bays, one profile and width per wall (a rhythm) |
| window lab wall | a real hole through the wall, the inside half wider (splay, derrame), a surround of sill, jambs and lintel |
| both | one PRNG stream per `(masterSeed, floor, localId)`; a floor never depends on the slice that shows it |

### What the primitives change

- Not implemented: fracture states (`split`, `lower`, `upper`, `headless`, `impact`) of `pillar.py`. A pillar of the tower must carry its slab, so only `intact` and `water` are used and `buildPillar` throws on the others. UV, normals and the radial mesh are not used: the output is stacked cylinders. Fluting cannot be a cylinder, so a fluted shaft exports `flutes: true` for a normal map in Godot.
- An arch is corbelled: each band of the sampled curve becomes one rectangular cut, narrower than the band below and kept inside the true curve, at least 0.15 m tall and stepping at least 0.1 m per side, so a wall piece never falls below 0.1 m. A merge pass folds bands that would be thinner. The lab's L and T junctions are not used (the tower's rooms are already boxes); the T rule "no window in the solid divider" holds because a wall is only cut where a probe of the outside finds free space.
- Pillar tiers thinner than 0.1 m (the 22% foot tier of a slim pillar) merge into the taller neighbour, and every level sits on a 2 mm grid so the 1 mm export keeps the base on the slab and the capital under the ceiling.

### Strata

| Stratum | Pillars (R, four-pillar chance, flutes, water) | Windows (profiles, width, sill, splay, portal chance) |
|---|---|---|
| FOUNDATION_CISTERNS | heavy 0.50..0.60, 0.9, plain, half are water-eroded | narrow lancets and slits, 0.6..0.8 m, sill 1.3..1.6, splay 0.2, no portal |
| INHABITED_GALLERIES | 0.36..0.44, 0.5, fluted | round and pointed arches, 1.0..1.3 m, sill 1.0..1.2, splay 0.1, portal 0.40 (cantilevered balconies) |
| WIND_SHAFTS | slender 0.30..0.34, 0.2 | tall lancets and ojivals, 0.8..1.0 m, sill 1.0..1.1, portal 0.25 |
| HIGH_VAULTS | monumental 0.52..0.66, 0.8 | tall ojivals, 1.3..1.6 m, sill 1.2..1.5, splay 0.15, portal 0.20 |
| APEX_SPIRE | slim 0.30..0.38, 0.45 | lancets, 0.7..0.9 m, sill 1.0..1.1, portal 0.50 (exposed ledges) |

### Pillars

`placeProps` replaces the single placeholder cylinder with a multi-part pillar in tower worlds only (`result.seed` starting `T100:`); every other graph keeps its `pillar` cylinder, which is why the older tests did not move. A pillar is `prop.<room>.pillar<k>.plinth<i> | shaft<i> | capital<i>`, kind `pillar_plinth | pillar_shaft | pillar_capital`. The parts start on the floor top and end on the ceiling underside with no gap and no overlap (`PW.verifyPillarParts`). New rule `PILLAR_WALK_MARGIN`: the pillar, grown by 0.45 m, may not touch any doorway apron (1.6 m deep), doorway-to-doorway corridor (1.2 m wide), plank, ladder or rope zone, or connector passage (stairs included). The lane beside a pillar is therefore the 1.2 m zone plus 0.45 m, never under the 0.90 m walkable margin. A TRAVERSAL_PORTAL counts as a doorway, so it gets an apron and a corridor too.

### Windows

`inhabitedWorld` runs the window pass after every doorway is cut, for tower worlds. `WorldState` gained `windows`, `addWindow()` and `windowPlan`; the carved wall pieces replace the host wall in `shapesOf`, and the window parts belong to their space (`A31.win0.sill`), so slice ownership and export need no new rule. A candidate on a box wall (rotunda walls are 30 degree segments and get none) must pass, in order, `WINDOW_ROOM_HEIGHT`, `WINDOW_WALL_MARGIN` (0.3 m of intact wall on each side and 0.45 m above), `WINDOW_CUT_CLEAR` and `WINDOW_INSIDE_CLEAR` (no stair, landing or connector in or against the cut), `WINDOW_OUTSIDE_FREE` (nothing but air or an open shaft outside: never a wall, a pier, a stair, a room or an inhabitant element), `WINDOW_MIN_PIECE` and `WINDOW_MIN_THICKNESS` (nothing under 0.1 m). Each attempt is an AuditRecord, `WINDOW_PLACED` or `WINDOW_REJECTED`, kept in `slice.windows.audit`.

- **LIGHT_OBSERVATION**: no bars. The sill is >= 1.10 m above the floor, so nobody falls through; the opening is a clean profile (rectangular, romanesque, ojival or lancet) framed by splayed jamb reveals, an outer sill, a lintel and, for arches, a ring of rotated Box voussoirs tangent to the true curve. It looks onto open air or an open shaft, never into a room.
- **TRAVERSAL_PORTAL**: one per hall at most, only on a long (+Z or -Z) face, flush sill, 1.4 x 2.2 m aperture (arched above when the room allows), onto an `EXIT_EXTERIOR_LEDGE`: a 0.3 m slab at the room's floor level, 1.6 m deep (under the 2.5 m cantilever limit), with three solid 1.1 m guards. `verifyWindows` walks a 0.9 m wide body from 1.5 m inside the room to the middle of the ledge and checks the ledge level, the guards and the aperture: that is `BIDIRECTIONAL_RETURN` for a window. Planks and ropes of the chimney alcoves are unchanged (they are inhabitant elements with their own doorways), and the portal is on a +-Z face because a ledge's 1.9 m reach on the -X face would meet alcove piers owned by other floors, which not every slice holds.

Stitching: a window and a pillar belong to the floor that owns their room, and the checks above only read what every slice that holds the floor holds, so floor k is byte-identical in every slice (720 shared-floor comparisons in development, 7 pairs in the tests). The window plan is cached per solved tower, which keeps a 4-floor slice at about 90 to 120 ms.

### Wall massing and bays (unified wall-and-window topology)

The base shell stays 0.5 m (the Stage 1-3 hashes are untouched); the Stage 4 pass in `applyWindows` adds the masonry on top of it, from the same bay layout the windows use.

- **Thick walls.** A box wall of a hall, wing or gallery whose outward slab is clear of every solid, room and connector is thickened outward by `e` (`MASS.e` per stratum, drawn per `(masterSeed, stratum, room kind)`), giving 0.7-1.2 m of masonry. One `e` per room, so every wall of the room has one thickness. A hall's -X face is skipped (alcove piers of other floors stand there, and a floor must read the same in every slice). Rotundas keep their 0.5 m facets.
- **Corners.** A short wall (one that does not span the corners) gets two corner piers (`<wall>.cornerP/N`, 0.5 m + `e` along the wall, `e` deep) so it closes against its neighbour with overlapping masonry.
- **Bays and pilasters.** `facadeBays` fixes the window centres of a wall. The piers between consecutive bays carry a pilaster: a 0.5 m wide Box, `relief` 0.3 m (>= 0.25), the full wall height, standing on the outer face. The pilaster is only built where its volume is clear.
- **One layout.** The wall is thickened first, then the windows are cut through its full thickness (jambs, sill, voussoirs and reveals stand on the new outer face), then the pilasters go in the piers. Profile, width, sill, jamb height and the glazed/unglazed draw of each bay come from `rngFor('bay', masterSeed, stratum, roomKind + face)`, not from the floor, so every floor of a stratum repeats the same facade and windows stack into multi-storey columns (a floor may leave a bay unglazed or fall back to a plainer arch when its height requires it).
- **Constraints kept.** Box and Cylinder only, every part >= 0.1 m (no wall sliver), TERMINUS_FLOOR_REQUIRED, BOUNDED_DEAD_END, BIDIRECTIONAL_RETURN and SLICE_BOUNDARY_STITCHED hold, and a 4-floor slice stays under 200 ms. The plan lists each massed wall in `windowPlan.masses` and the slice in `slice.windows.masses` (wall, thickness, pilasters, corners).


### JSON export

`solids` gains the roles `pillar_plinth`, `pillar_shaft`, `pillar_capital`, `window_sill`, `window_jamb`, `window_lintel`, `window_mullion` (a Cylinder), `window_ledge` and `window_guard`. A shaft carries `flutes`. Tower documents also carry a top-level `windows` list (absent for other graphs), sorted by id, only the slice's own:

```json
{ "id": "A31.win0", "floor": 31, "space": "A31", "wall": "A31.wall+Z", "mode": "LIGHT_OBSERVATION", "profile": "OJIVAL",
  "position": { "x": -13.65, "y": 134.65, "z": 3.5 }, "normal": { "x": 0, "y": 0, "z": 1 },
  "openingSize": { "width": 1.05, "height": 2.23 }, "sillHeight": 1.15, "outside": "EXTERIOR", "splay": 0.1, "thickness": 0.5, "yawDeg": 0,
  "bars": 2, "maxBarGap": 0.27, "falls": false, "tags": [], "parts": ["A31.win0.sill", "A31.win0.jambL", "..."] }
```

`position` is the centre of the opening's foot on the outer face, `normal` points outward. A portal has `ledge` and `bidirectional: true` instead of the bar fields and the tag `EXIT_EXTERIOR_LEDGE`. `metadata.floors[]` gains `windows` and `pillars` counts; `validateExport` checks all of it.

### Viewer

"Stage 4 — 100-Floor Tower Slice" shows pillars and windows at the final step. Two new layer toggles, "Pillars" and "Windows", sit with the props toggle; a pale glass pane marks each LIGHT window (an overlay, never exported) and a portal is labelled. "Preview Next Slice Stitch (+4 floors)" draws the neighbour from the same world builder, so the seam stays aligned.

### Tests

`node --test test/pillars_windows.test.js` (22 tests): pillar ranges, proportions and gapless stacks over every stratum; slab-to-slab spans in 20 slices; the 0.45 m flank and a 0.9 m walker over every doorway pair; legacy graphs untouched; the arch and facade rules; no wall piece or part under 0.1 m; the fall-prevention rule measured from the exported bars; portals and `BIDIRECTIONAL_RETURN`; tampered worlds (a low sill without bars, a missing guard, a sunken ledge, a crate in the doorway) being caught; AuditRecords; export roles and `windows`; byte-identical repeats; slice stitching; `verifySlice` clean; under 200 ms per 4-floor slice.

## Historical Stage 4 prototype — superseded by the native aperture pipeline

`Estructura_Generador/structure_engine.py` (Python stdlib, same API as `pillar.py` / `window_engine.py`: frozen `WallSpec` / `SlabSpec`, `generate`, `validate`, `obj`) turns the box walls and slabs of a tower document into watertight, outward-facing `.obj` meshes with adaptive topology. `Ventanas_Generador/window_engine.py` gained `opening_contour(spec)`, the exact outer silhouette of a window mesh (sill block, jamb edges, arch extrados); a wall's hole IS that contour, so the window mesh closes it.

- **Walls**: flat panels (radial walls) and annular sectors (`radius`, `theta_start`, `theta_end`). Vertical loops follow the real outer arc length, `max(4, ceil(arc / 0.9))`. Every opening (window, portal `-|-`, doorway) gets a ~0.10 m holding loop, a radial quad fan to a box on the grid, and a thickness strip of cut stone; contour and loop vertices have valence 3-4. Border, contour and loop vertices never move (sectors stitch exactly); relief and `water` / `damaged` erosion move interior vertices only. Materials: `masonry_wall`, `cut_stone`, `water_moss`, `fracture`.
- **Slabs**: rect or polar (same angular loops as the wall of that radius), rectangular holes with vertical cut-stone walls, shallow soffit ribs.
- **Export**: `src/structures.js` regroups the carved wall pieces and floor / ceiling boxes into one entry per wall face or slab. `export.js` adds a top-level `structures` array (`{ id, floor, kind, world_position, yaw, spec, replaces, windows }`); `solids` are unchanged and `replaces` names the boxes a mesh stands in for. `exportTowerJSON(.., { includeStructures: false })` leaves it out. A wall the regrouping cannot explain keeps its boxes.
- **Bake**: `python Estructura_Generador/build_tower_structure.py <tower.json> <out_dir> [res_prefix]` writes `<out_dir>/structures/<hash>.obj` (SHA-256 of the canonical spec) and merges `mesh_asset` into `*.resolved.json`; a spec the engine rejects gets `mesh_error` and keeps its boxes. `tools/export_tower.js --godot-out` chains it after the windows, `tools/preview_server.py` runs it in `POST /api/resolve` into `.cache/generated_assets/structures/`.
- **Viewer / Godot**: the viewer draws the meshes under the existing Walls / Floor / Ceiling toggles and clipping plane and hides the legacy boxes only when the mesh and the wall's window meshes are loaded; the Showcase backdrop wall is one mesh with the four window families cut into it. `godot/tower_spawner.gd` spawns `structures` with concave trimesh colliders, so openings and stairwells stay traversable.
- **Tests**: `python Estructura_Generador/tests/run.py` (spec matrix, edge-loop and seam checks) and `test/structures.test.js`, both run by `node --test test/`.

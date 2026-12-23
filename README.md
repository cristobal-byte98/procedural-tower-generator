# Generator Tower (Godot 4.7)

A seeded, procedural generator for a 100-floor vertical tower, plus Python mesh bakers and a small Godot 4.7 project for loading and checking the generated floors.

- **Generator (JavaScript, no dependencies):** seeded layouts of rooms, stairs, ladders, ropes, planks and walkways. Each connection is checked against explicit structural and traversal rules, and the whole layout is exported as a JSON scene.
- **Mesh bakers (Python 3, standard library only):** turn the exported pillars, walls, slabs and stairs into `.obj` and `.glb` meshes, with separate collision proxies.
- **Godot 4.7 project:** spawns a resolved manifest as `StaticBody3D` nodes with collision, and includes a headless check that walks every stair with a capsule.

## Repository layout

```
Generator_Tower/            generator, bakers, tests and browser viewer
  src/                     JS generator (tower100.js, export.js, sectors.js, ...)
  test/                    node:test suites
  tools/                   export_tower.js (CLI), preview_server.py, sweeps
  Generador_Pilares/       pillar mesh engine (Python)
  Estructura_Generador/    wall / slab / stair mesh engine + GLB writer (Python)
  Ventanas_Generador/      window mesh engine (Python, standalone)
  Biblioteca_Modular/      modular castle library: 48 pieces on a 3 m grid, with baked stone and wood textures (Python; Blender only to rebake)
  godot/                   reference copies of the Godot scripts
  index.html               three.js viewer for inspecting generation step by step
  README.md                detailed stage-by-stage design notes
  ARCHITECTURE.md          export and import contract (in Spanish)
Godot/                     Godot 4.7 project (open this folder in Godot)
  project.godot
  inspect_tower.tscn/.gd   interactive viewer (main scene)
  tower_spawner.gd         TowerSpawner: loads a *.resolved.json into the scene
  check_tower.gd           headless collision / stair-clearance check
  slice.resolved.json      sample: floors 61-63, default layout
  sector.resolved.json     sample: floors 61-63, sector layout
  monuments.resolved.json  sample: floors 61-66, monuments layout
  assets/generated/        baked meshes referenced by all three samples
```

## Open in Godot 4.7

1. Install Godot **4.7** (standard build; .NET is not required).
2. In the Project Manager, choose **Import** and select `Godot/project.godot`.
3. On first open, Godot imports the meshes in `assets/generated/`, which can take a minute.
4. Press **F5** to run `inspect_tower.tscn`:
   - `1` / `2` switch between the slice and sector samples
   - right-drag orbits, middle-drag pans, the mouse wheel zooms
   - `PageUp` / `PageDown` move the focus point between floors
   - `R` resets the camera

### Monuments and aqueduct

Open `monuments.tscn` and press **F6** to explore floors 61–66. Keys 1–5 select the gallery, double-height hall, triple-height hall, windows and overlook. A/D move the camera, Up/Down change floors and L toggles the window labels. Open `aqueduct.tscn` with **F6** to adjust the supply and gates in the three-floor water demo.

![Suspended bridge and aqueduct](Generator_Tower/puentes.png)

See the [architecture guide](Generator_Tower/ARCHITECTURE.md) for the generation rules and controls.

### Headless check

Run this from the `Godot/` folder after the project has been imported at least once:

```sh
godot --headless --script res://check_tower.gd
godot --headless --script res://check_water.gd
```

The tower check spawns all three samples and verifies that every body has a collision shape and a visual mesh, that the marker count matches the manifest, and that every stair tread supports a 1.8 m x 0.35 m capsule without blocking it. It exits with a non-zero code on failure.

## Generate new floors

You need Node.js 20 or later and Python 3.10 or later. Run these from `Generator_Tower/`:

```sh
node tools/export_tower.js --seed alpha --floor 61-63 --out out/slice.json --godot-out out/assets/generated/pillars
node tools/export_tower.js --seed alpha --floor 61-63 --layout sectors --out out/sector.json --godot-out out/assets/generated/pillars
```

Copy `out/*.resolved.json` and `out/assets/` into `Godot/` to replace the samples. If `python` on Windows opens the Microsoft Store, set the `PYTHON` environment variable to the full path of your real interpreter.

## Modular castle library

`Generator_Tower/Biblioteca_Modular/` holds walls, doors, windows, corners, crowns, stairs, columns and floors that snap together on a 3 m grid. Stones run across the joints between pieces, and the most repeated pieces have three versions chosen by position.

![Example castle built from the library](Generator_Tower/Biblioteca_Modular/materiales/vista/castillo.png)

```sh
cd Generator_Tower
python Biblioteca_Modular/build_kit.py             # exports every piece and the viewer to Biblioteca_Modular/out/
node tools/export_tower.js --seed alpha --floor 21-24 --kit --out out/slice.json --godot-out out/assets/generated/pillars
```

`--kit` builds the tower on that grid with the library's pieces. The library textures have not been tested inside Godot yet, and the samples in `Godot/` do not use them. See the [library guide](Generator_Tower/Biblioteca_Modular/README.md) (in Spanish).

## Tests and browser viewer

```sh
cd Generator_Tower
node --test test/                                  # JS generator suite (no install step)
python Estructura_Generador/tests/run.py           # structure mesh checks
python Generador_Pilares/PillarEngine/tests/run.py # pillar mesh checks
python Ventanas_Generador/tests/run.py             # window mesh checks
python Biblioteca_Modular/tests/run.py             # modular library checks
python tools/preview_server.py                     # then open http://localhost:8765/
```

The browser viewer loads three.js from a CDN, so it needs internet access.

All 223 JS tests pass. A few check a time budget (200 ms per slice), so they can fail on a slow or busy machine.

## Help and feedback wanted

Feedback is welcome as GitHub Issues or Discussions on this repository. These areas would benefit most:

- **Godot integration:** import settings, collision proxies, and the performance of large slices in Godot 4.7.
- **Traversal rules:** the stair, ladder and rope limits in `src/` are provisional placeholders (see "Open decisions" in `Generator_Tower/README.md`).
- **Mesh quality:** topology, UVs and normals from the Python bakers.
- **Stitching:** joining slices into the full tower without seams.
- **Documentation:** `ARCHITECTURE.md` and some viewer labels are still in Spanish, and English translations are welcome.

When reporting a generation problem, please include the seed, the floor range and the layout mode (`--layout monuments`, `--layout sectors` or the default), so the result can be reproduced exactly.

## License

No license has been chosen yet. Until one is added, all rights are reserved by the authors.

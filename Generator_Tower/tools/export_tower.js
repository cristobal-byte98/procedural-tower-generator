#!/usr/bin/env node
'use strict';
/*
 * Export a tower slice as tower-scene JSON, and optionally bake its pillar meshes for Godot.
 *   node tools/export_tower.js --seed alpha --floor 30-33 --out out/slice.json [--godot-out out/pillars] [--res-prefix res://...]
 * --floor is a single floor (a 3-floor slice starts there) or a range a-b (3..8 floors). --godot-out runs
 * python Generador_Pilares/PillarEngine/build_tower_pillars.py (writes <out stem>.resolved.json next to --out), then
 * Estructura_Generador/build_tower_structure.py, which does the same for the `structures` (wall faces, floor and ceiling slabs) into <godot-out>/../structures.
 * --kit composes the floors on the 3 m grid of Biblioteca_Modular (rooms of whole modules, 0.5 m walls; default layout only) and, with
 * --godot-out, splits every wall into reusable modules: identical modules share one mesh.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const T = require('../src/tower100.js');
const X = require('../src/export.js');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) { console.error(`unexpected argument ${a}`); process.exit(2); }
  if (a === '--kit') { args.kit = true; continue; } // flag: grid layout and reusable wall modules of Biblioteca_Modular
  args[a.slice(2)] = process.argv[++i];
}
if (args.seed === undefined || args.floor === undefined || !args.out) {
  console.error('usage: node tools/export_tower.js --seed <seed> --floor <n|a-b> --out <file.json> [--godot-out <dir>] [--res-prefix <res://...>] [--kit]');
  process.exit(2);
}
const m = /^(\d+)(?:-(\d+))?$/.exec(args.floor);
if (!m) { console.error('--floor must be N or A-B'); process.exit(2); }
const start = Number(m[1]);
const count = m[2] ? Number(m[2]) - start + 1 : 3;

const monuments = args.layout === 'monuments';
const sectors = args.layout === 'sectors' || monuments;
const slice = sectors ? null : T.generateTowerSlice(args.seed, start, count, { grid: Boolean(args.kit) });
const document = sectors ? require('../src/sectors').sectorDocument(args.seed, start, count, {monuments})
  : X.exportTowerJSON({ result: slice.result, stage3: slice.stage3, props: slice.props, slice });
const errors = X.validateExport(document);
if (errors.length) throw new Error(errors.join('\n'));
const out = path.resolve(args.out);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(document, null, 2));
console.log(`exported floors ${start}-${start + count - 1} -> ${out}`);

if (args['godot-out']) {
  const py = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const root = path.resolve(__dirname, '..');
  const godotOut = path.resolve(args['godot-out']);
  const run = (script, argv) => {
    const r = spawnSync(py, [script, ...argv], { stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status || 1);
  };
  const prefix = args['res-prefix'];
  run(path.join(root, 'Generador_Pilares', 'PillarEngine', 'build_tower_pillars.py'), [out, godotOut, ...(prefix ? [prefix] : [])]);
  run(path.join(root, 'Estructura_Generador', 'build_tower_structure.py'), [out, path.dirname(godotOut), ...(prefix ? [prefix.replace(/\/pillars\/?$/, '/structures')] : []), ...(args.kit ? ['--kit'] : [])]);
}

'use strict';
/*
 * Estructura_Generador: the `structures` of a tower document (src/structures.js), the manifold wall and slab meshes of structure_engine.py baked from them
 * (build_tower_structure.py) and the showcase wall.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const T = require('../src/tower100.js');
const X = require('../src/export.js');
const PW = require('../src/pillars_windows.js');

const ROOT = path.join(__dirname, '..');
const PY = process.platform === 'win32' ? 'python' : 'python3';
const hasPython = spawnSync(PY, ['--version']).status === 0;
const SLICES = [['alpha', 30], ['omega', 55], ['alpha', 91]];
const docOf = (seed, start, options) => { const s = T.generateTowerSlice(seed, start, 3); return X.exportTowerJSON({ result: s.result, stage3: s.stage3, props: s.props, slice: s }, options); };
const HOST = /^[A-Z]+\d+\.wall[^.~]*(?:~\d+|\.corner[PN])?$/;

test('structures export: every wall face and every floor / ceiling box of the slice is one entry with its placement and Spec', () => {
  for (const [seed, start] of SLICES) {
    const doc = docOf(seed, start);
    assert.deepEqual(X.validateExport(doc), []);
    const ids = new Set(doc.structures.map((s) => s.id));
    assert.equal(ids.size, doc.structures.length, 'ids are unique');
    const kinds = new Set(doc.structures.map((s) => s.kind));
    assert.ok(kinds.has('wall') && kinds.has('floor') && kinds.has('ceiling'), [...kinds].join());
    const solidIds = new Set(doc.solids.map((s) => s.id));
    const replaced = new Set();
    for (const st of doc.structures) {
      assert.ok(Number.isInteger(st.floor) && st.floor >= start && st.floor <= start + 2, st.id);
      assert.equal(st.world_position.length, 3);
      assert.ok(Number.isFinite(st.yaw));
      assert.ok(st.replaces.length > 0 && st.replaces.every((id) => solidIds.has(id)), `${st.id}: replaces real solids`);
      for (const id of st.replaces) { assert.ok(!replaced.has(id), `${id} is in two structures`); replaced.add(id); }
      if (st.kind === 'wall') {
        assert.equal(st.spec.form, st.id.endsWith('.ring') ? 'annular' : 'flat');
        assert.ok(st.id.endsWith('.ring') || st.spec.length >= 0.8 && st.spec.height >= 1 && st.spec.thickness >= 0.15, st.id);
        assert.equal(st.windows.length, st.spec.openings.filter(o => o.kind !== 'door').length);
      } else {
        if (st.kind === 'stair') assert.ok(st.spec.count >= 2); else assert.ok(['rect','disk'].includes(st.spec.shape));
        assert.equal(st.windows.length, 0);
      }
    }
    // every carved piece of every wall face of the slice is accounted for (the pilasters and connector walls stay solids)
    const hosts = doc.solids.filter((s) => s.role === 'wall' && HOST.test(s.id));
    assert.ok(hosts.length > 100);
    assert.deepEqual(hosts.filter((s) => !replaced.has(s.id)).map((s) => s.id), [], 'no wall piece is left without a structure');
  }
});

test('structures export: solids, windows and pillars are untouched; includeStructures:false leaves the list out; the document is deterministic', () => {
  const s = T.generateTowerSlice('alpha', 30, 3);
  const solved = { result: s.result, stage3: s.stage3, props: s.props, slice: s };
  const withS = X.exportTowerJSON(solved);
  const without = X.exportTowerJSON(solved, { includeStructures: false });
  assert.equal(without.structures, undefined);
  const strip = (d) => { const { structures, windows, ...rest } = d; return JSON.stringify(rest); };
  assert.equal(strip(withS), strip(without), 'everything but `structures` (and the window placement of a closed rotunda ring) is identical');
  assert.deepEqual(withS.windows.map((w) => w.id), without.windows.map((w) => w.id));
  const flat = (d) => d.windows.filter((w) => !/^R\d/.test(w.id)).map((w) => JSON.stringify(w));
  assert.deepEqual(flat(withS), flat(without), 'only rotunda windows move');
  assert.equal(X.exportTowerJSONString(solved), X.exportTowerJSONString(solved), 'same bytes twice');
  assert.equal(X.exportTowerJSON(solved, { includeProps: false }).structures.length, withS.structures.length, 'structures are not props');
});

test('structures export: a wall opening sits where its window mesh does (same frame, u along the face, foot on the outer face)', () => {
  let checked = 0;
  for (const [seed, start] of SLICES) {
    const doc = docOf(seed, start);
    const byId = new Map(doc.windows.map((w) => [w.id, w]));
    for (const st of doc.structures.filter((x) => x.kind === 'wall' && x.spec.form === 'flat')) {
      const c = Math.cos(st.yaw); const sn = Math.sin(st.yaw); // +Z -> (sn, cn), +X -> (cn, -sn)
      for (const o of st.spec.openings.filter(x => x.kind !== 'door')) {
        const w = [...byId.values()].find(x => x.wall === st.id && x.spec.width === o.width && x.spec.height === o.height && x.spec.family === o.profile
          && Math.abs((x.position.x - st.world_position[0]) * c - (x.position.z - st.world_position[2]) * sn - o.u) < 2e-3);
        assert.ok(w, `${st.id}: an opening at u=${o.u} has its window`);
        const dx = w.position.x - st.world_position[0]; const dz = w.position.z - st.world_position[2];
        const z = dx * sn + dz * c; // along the outward normal
        assert.ok(z <= 0.01 && z > -0.6, `${w.id}: foot on the outer face (z ${z})`);
        assert.ok(Math.abs(w.position.y - st.world_position[1] - o.y) < 2e-3 || (o.y === 0 && w.position.y - st.world_position[1] < 0.06), `${w.id}: height`);
        assert.ok(Math.abs(Math.sin(st.yaw) - w.normal.x) < 2e-3 && Math.abs(Math.cos(st.yaw) - w.normal.z) < 2e-3, `${w.id}: the wall's +Z is the window's outward normal`);
        checked++;
      }
    }
  }
  assert.ok(checked >= 30, `${checked} openings`);
});

test('structures export: a cluster that is not a T100 tower gets no `structures` key (its document is unchanged)', () => {
  const K = require('../src/cluster.js');
  const I = require('../src/inhabitants.js');
  const result = K.generateCluster(3, { graph: K.VARIED3_GRAPH });
  const doc = X.exportTowerJSON({ result, stage3: I.solve(result) });
  assert.equal(doc.structures, undefined);
  assert.equal(doc.windows, undefined);
});

test('showcase: the backdrop wall is one structure whose openings are the four window families', () => {
  const sc = PW.buildShowcase();
  assert.equal(sc.assets.structures.length, 1);
  const w = sc.assets.structures[0];
  assert.equal(w.kind, 'wall');
  assert.deepEqual(w.spec.openings.map(o => o.profile), ['rectangular','romanesque','ojival','lancet']);
  assert.deepEqual(w.windows, sc.assets.windows.map((x) => x.id));
  for (const id of w.replaces) assert.ok(sc.shapes.some((s) => s.id === id && s.layer === 'wall'), `${id} is a stepped-box piece of the old wall`);
  assert.equal(w.replaces.length, sc.shapes.filter((s) => /^SHOW\.wall~/.test(s.id)).length);
});

// ------------------------------------------------------------------ the Python side
const run = (script, args) => spawnSync(PY, [path.join(ROOT, ...script), ...args], { encoding: 'utf8' });

/** Independent of structure_engine.validate: every directed edge once and its reverse once; triangles and quads only (triangles live only in arch head boxes); positive volume; no pole above valence 9; no sliver triangle; hard-edge vn on every corner. */
function objProblems(text) {
  const verts = text.split('\n').filter((l) => l.startsWith('v ')).map((l) => l.trim().split(/\s+/).slice(1).map(Number));
  const rawFaces = text.split('\n').filter((l) => l.startsWith('f ')).map((l) => l.trim().split(/\s+/).slice(1).map((t) => t.split('/')));
  const faces = rawFaces.map((f) => f.map((t) => Number(t[0])));
  const dir = new Map();
  const problems = [];
  const nVn = text.split('\n').filter((l) => l.startsWith('vn ')).length;
  if (!(nVn > 0) || rawFaces.some((f) => f.some((t) => !(Number(t[2]) >= 1 && Number(t[2]) <= nVn)))) problems.push('missing or out-of-range vn');
  let vol = 0;
  for (const f of faces) {
    if (f.length < 3 || f.length > 4) problems.push(`${f.length}-gon`);
    f.forEach((a, i) => { const k = `${a}>${f[(i + 1) % f.length]}`; dir.set(k, (dir.get(k) || 0) + 1); });
    for (let k = 1; k + 1 < f.length; k++) {
      const [a, b, c] = [verts[f[0] - 1], verts[f[k] - 1], verts[f[k + 1] - 1]];
      vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
  }
  for (const [k, c] of dir) { const [a, b] = k.split('>'); if (c !== 1 || dir.get(`${b}>${a}`) !== 1) problems.push(`edge ${k}`); }
  if (!(vol > 0)) problems.push(`volume ${vol}`);
  // pole and sliver quarantine: no vertex above valence 9 (a bay corner fans out, a quad-only fallback wall stays <= 5), no sliver triangle
  const nb = new Map();
  for (const f of faces) {
    f.forEach((a, i) => { const b = f[(i + 1) % f.length]; for (const [x, y] of [[a, b], [b, a]]) { if (!nb.has(x)) nb.set(x, new Set()); nb.get(x).add(y); } });
  }
  for (const [v, s] of nb) if (s.size > 9) problems.push(`pole ${v} valence ${s.size}`);
  for (const f of faces.filter((g) => g.length === 3)) {
    const [p, q, r] = f.map((i) => verts[i - 1]);
    const e = [[p, q], [q, r], [r, p]].map(([x, y]) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2])).sort((x, y) => x - y);
    const cx = [(q[1] - p[1]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[1] - p[1]), (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]), (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])];
    if (Math.hypot(...cx) / (e[2] * e[2]) < 0.2) problems.push('sliver triangle');
  }
  return problems;
}

test('structure .obj resolution: build_tower_structure.py bakes a watertight, outward mesh for every wall, floor and ceiling and keeps pillars and windows', { skip: !hasPython }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tower-str-'));
  try {
    const s = T.generateTowerSlice('alpha', 30, 3);
    const input = path.join(dir, 'slice.json');
    fs.writeFileSync(input, X.exportTowerJSONString({ result: s.result, stage3: s.stage3, props: s.props, slice: s }));
    for (const [script, args] of [
      [['Generador_Pilares', 'PillarEngine', 'build_tower_pillars.py'], [input, path.join(dir, 'assets', 'pillars')]],
      [['Estructura_Generador', 'build_tower_structure.py'], [input, path.join(dir, 'assets')]],
    ]) { const r = run(script, args); assert.equal(r.status, 0, r.stderr); }
    const doc = JSON.parse(fs.readFileSync(path.join(dir, 'slice.resolved.json'), 'utf8'));
    assert.ok(doc.pillars.every(x => x.mesh_asset) && doc.windows.every(x => !x.mesh_asset));
    assert.ok(doc.structures.length > 50);
    assert.deepEqual(doc.structures.filter((x) => x.mesh_error).map((x) => `${x.id}: ${x.mesh_error}`), [], 'every structure could be meshed');
    assert.ok(doc.structures.every((x) => /^res:\/\/assets\/generated\/structures\/[0-9a-f]{16}\.obj$/.test(x.mesh_asset)));
    const files = new Set(doc.structures.map((x) => x.mesh_asset));
    assert.ok(files.size < doc.structures.length, 'identical specs share one .obj');
    let materials = 0;
    for (const asset of files) {
      const text = fs.readFileSync(path.join(dir, 'assets', 'structures', path.basename(asset)), 'utf8');
      assert.deepEqual(objProblems(text), [], asset);
      assert.ok(/^g masonry_wall$/m.test(text) && /^usemtl cut_stone$/m.test(text), `${asset}: material groups`);
      materials++;
    }
    assert.equal(materials, files.size);
    // a second run is a pure cache hit
    const again = run(['Estructura_Generador', 'build_tower_structure.py'], [input, path.join(dir, 'assets')]);
    assert.match(again.stdout, /0 new,/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('structure engine matrix (Estructura_Generador/tests/run.py): 4 families x 3 states x sill/portal x flat/annular, topology and seams', { skip: !hasPython }, () => {
  const r = spawnSync(PY, [path.join(ROOT, 'Estructura_Generador', 'tests', 'run.py')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('showcase wall bakes: one watertight mesh with a hole for each of the four window families', { skip: !hasPython }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tower-show-'));
  try {
    const sc = PW.buildShowcase();
    const input = path.join(dir, 'showcase.json');
    fs.writeFileSync(input, JSON.stringify({ pillars: sc.assets.pillars, windows: sc.assets.windows, structures: sc.assets.structures }));
    const r = run(['Estructura_Generador', 'build_tower_structure.py'], [input, path.join(dir, 'assets')]);
    assert.equal(r.status, 0, r.stderr);
    const doc = JSON.parse(fs.readFileSync(path.join(dir, 'showcase.resolved.json'), 'utf8'));
    assert.equal(doc.structures.length, 1);
    assert.ok(doc.structures[0].mesh_asset, doc.structures[0].mesh_error);
    const text = fs.readFileSync(path.join(dir, 'assets', 'structures', path.basename(doc.structures[0].mesh_asset)), 'utf8');
    assert.deepEqual(objProblems(text), []);
    // orthogonal grid + localized arch head boxes: the four-window wall is a few hundred faces (the all-quad fan grid it replaces was 1 894)
    const nFaces = text.split('\n').filter((l) => l.startsWith('f ')).length;
    assert.ok(nFaces <= 800, `${nFaces} faces`);
    // metric planar uv: 1 uv unit = 1 m (the wall is 21 m long: the u range of its front face spans 21)
    const uvs = text.split('\n').filter((l) => l.startsWith('vt ')).map((l) => Number(l.split(' ')[1]));
    assert.ok(Math.max(...uvs) - Math.min(...uvs) >= 20.9, 'metric uv');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('canonical structural thickness is preserved after carving', () => {
  let thin = 0;
  for (const [seed, start] of SLICES) {
    const doc = docOf(seed, start);
    for (const st of doc.structures.filter((s) => s.kind === 'wall')) {
      assert.equal(st.spec.thickness, 0.25);
      thin++;
      for (const o of st.spec.openings) assert.ok(!o.window, 'native aperture');
    }
    for (const w of doc.windows) assert.ok(w.depth <= w.thickness + 1e-9, `${w.id}: window depth is within the wall`);
  }
  assert.ok(thin > 0, 'some walls are exactly the halved base thickness');
});

test('closed rotunda rings: one 360 degree annular wall per rotunda, flush with the circular slabs, 0.25 m thick, windows seated on the circle', () => {
  let rings = 0;
  for (const [seed, start] of SLICES) {
    const doc = docOf(seed, start);
    assert.deepEqual(X.validateExport(doc), []);
    assert.deepEqual(doc.structures.filter((x) => /^R\d+\.wall/.test(x.id)).map((x) => x.id), [], 'no flat rotunda wall segment is exported any more');
    for (const st of doc.structures.filter((x) => x.id.endsWith('.ring'))) {
      rings++;
      assert.equal(st.spec.form, 'annular');
      assert.ok(Math.abs(st.spec.theta_end - st.spec.theta_start - 360) < 1e-6, `${st.id}: closed 360`);
      assert.ok(Math.abs(st.spec.thickness - 0.25) <= 0.003, `${st.id}: thickness ${st.spec.thickness}`);
      const slab = doc.solids.find((x) => x.id === `${st.space}.floor`);
      assert.equal(slab.shape, 'cylinder');
      assert.ok(Math.abs(st.spec.radius - slab.radius) <= 0.002, `${st.id}: radius ${st.spec.radius} is flush with the slab ${slab.radius}`);
      assert.deepEqual(st.world_position.filter((_, i) => i !== 1), [slab.position.x, slab.position.z]);
      const segs = doc.solids.filter((x) => new RegExp(`^${st.space}\\.wall\\d+(~\\d+)?$`).test(x.id)).map((x) => x.id).sort();
      assert.deepEqual(st.replaces, segs, 'the ring stands in for every flat segment piece');
      for (const wid of st.windows) {
        const w = doc.windows.find((x) => x.id === wid);
        const d = Math.hypot(w.position.x - slab.position.x, w.position.z - slab.position.z);
        assert.ok(Math.abs(d - st.spec.radius) <= 0.002, `${wid}: foot on the circle (${d})`);
        assert.ok(Math.abs(w.normal.x * (w.position.x - slab.position.x) + w.normal.z * (w.position.z - slab.position.z) - d) < 0.01, `${wid}: radial normal`);
        assert.ok(w.depth <= st.spec.thickness + 0.003);
      }
    }
  }
  assert.ok(rings >= 3, `${rings} rings`);
});

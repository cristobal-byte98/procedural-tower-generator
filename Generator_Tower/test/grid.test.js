'use strict';
/*
 * The grid tower: generateTowerSlice(..., { grid: true }) composes the floors on the module of Biblioteca_Modular
 * (M = 3 m, T = 0.5 m walls, clear heights H = 3 m or 1.5 H = 4.5 m). Run with: node --test test/
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/tower100.js');
const X = require('../src/export.js');

const { M, T: WALL, H } = T.GRID;
const SEEDS = ['alpha', 7];
const cache = new Map();
const sliceOf = (seed, start, count) => {
  const key = `${seed}|${start}|${count}`;
  if (!cache.has(key)) cache.set(key, T.generateTowerSlice(seed, start, count, { grid: true }));
  return cache.get(key);
};
const whole = (fn) => { for (const seed of SEEDS) for (let f = 1; f <= 97; f += 4) fn(sliceOf(seed, f, 4), seed, f); };
const exported = (s) => X.exportTowerJSON({ result: s.result, stage3: s.stage3, props: s.props, slice: s });
const multiple = (x, q, tol = 2e-3) => Math.abs(x / q - Math.round(x / q)) * q < tol;

test('every room of the grid tower measures whole modules inside, with T walls and a clear height of H or 1.5 H', () => {
  whole((s) => {
    for (const n of s.result.graph.nodes) {
      assert.equal(n.shell.wall, WALL, n.id);
      assert.ok(n.height === H || n.height === 1.5 * H, `${n.id}: clear height ${n.height}`);
      for (const k of ['width', 'depth']) for (const x of (n.size[k] || [])) assert.ok(multiple(x, M), `${n.id}: ${k} ${x}`);
      for (const x of (n.size.radius || [])) assert.ok(multiple(x, M / 2), `${n.id}: radius ${x}`);
    }
  });
});

test('the grid tower passes the independent audit on all 100 floors (two seeds)', () => {
  whole((s, seed, f) => assert.deepEqual(T.verifySlice(s).problems, [], `${seed}, floors ${f}..${f + 3}`));
});

test('every flat wall lies on the grid and every opening sits in the middle of its own module', () => {
  let openings = 0;
  for (const seed of SEEDS) {
    for (const f of [1, 21, 45, 61, 73, 97]) {
      const doc = exported(sliceOf(seed, f, 4));
      assert.deepEqual(X.validateExport(doc), []);
      assert.deepEqual(doc.metadata.grid, { M, T: WALL, H });
      for (const w of doc.structures.filter((x) => x.kind === 'wall' && !x.edge)) { // corridors and stairs have their own test
        assert.ok(Math.abs(w.spec.thickness - WALL) < 2e-3, w.id);
        if (w.spec.form !== 'flat') continue;
        // the +-X walls also hold the two corner posts
        const inside = multiple(w.spec.length, M / 2) ? w.spec.length : w.spec.length - 2 * WALL;
        assert.ok(multiple(inside, M), `${w.id}: ${w.spec.length} m`);
        const us = w.spec.openings.map((o) => o.u).sort((a, b) => a - b);
        for (const u of us) {
          assert.ok(multiple(u + inside / 2, M / 2), `${w.id}: opening at u = ${u}`);
          assert.ok(Math.abs(u) <= inside / 2 - M / 2 + 2e-3, `${w.id}: the module of u = ${u} leaves the wall`);
          openings++;
        }
        for (let i = 1; i < us.length; i++) assert.ok(us[i] - us[i - 1] >= M - 4e-3, `${w.id}: two openings share a module`);
      }
    }
  }
  assert.ok(openings > 300, `${openings} openings checked`);
});

test('a floor of the grid tower is the same in every slice, and adjacent slices equal one longer slice', () => {
  const r = (x) => Math.round(x * 1e6) / 1e6 + 0;
  const solids = (s) => new Map(T.ownedShapes(s).map((x) => [x.id, JSON.stringify(x, (k, v) => (typeof v === 'number' ? r(v) : v))]));
  for (const [seed, a] of [['alpha', 1], ['alpha', 43], [7, 18], [7, 69], ['gamma', 89]]) {
    const parts = [sliceOf(seed, a, 3), sliceOf(seed, a + 3, 3)].map(solids);
    const union = new Map([...parts[0], ...parts[1]]);
    assert.equal(union.size, parts[0].size + parts[1].size, 'no solid is held by two slices');
    assert.deepEqual([...union].sort(), [...solids(sliceOf(seed, a, 6))].sort(), `${seed}, floors ${a}..${a + 5}`);
  }
});

test('corridors and stair enclosures of the grid tower are whole library pieces', () => {
  for (const seed of SEEDS) {
    for (const f of [1, 21, 45, 61, 73, 97]) {
      const doc = exported(sliceOf(seed, f, 4));
      const links = doc.structures.filter((x) => x.edge);
      const covered = links.flatMap((x) => x.replaces);
      assert.equal(new Set(covered).size, covered.length, 'a connector solid has two owners');
      assert.deepEqual(covered.sort(), doc.solids.filter((s) => /^conn\./.test(s.id)).map((s) => s.id).sort(), 'every connector solid is part of a structure');
      for (const x of links) {
        if (x.kind === 'wall') {
          const rest = (x.spec.length + 1e-3) % (M / 2);
          assert.ok([0, WALL, 2 * WALL].some((r) => Math.abs(rest - 1e-3 - r) < 2e-3), `${x.id}: ${x.spec.length} m`); // modules plus corner posts
          assert.ok(x.spec.height >= H - 2e-3 && multiple(x.spec.height, H / 2), `${x.id}: ${x.spec.height} m tall`);
          assert.ok(Math.abs(x.spec.thickness - WALL) < 2e-3, x.id);
        } else if (x.kind === 'stair') {
          assert.ok(multiple(x.spec.count * x.spec.riser, 0.5) && multiple(x.spec.count * x.spec.tread, 0.5), `${x.id}: a flight off the grid`);
          const roof = links.find((r) => r.id === x.id.replace('.flight', '.techo'));
          assert.equal(roof.spec.params.count, x.spec.count, x.id);
          assert.ok(Math.abs(roof.world_position[1] - x.world_position[1] - H) < 2e-3, `${x.id}: its ceiling is not H above it`);
        }
      }
    }
  }
});

test('the grid is opt-in: the classic schedule and slice carry no grid', () => {
  const s = T.generateTowerSlice('alpha', 21, 3);
  assert.equal(s.grid, undefined);
  assert.equal(exported(s).metadata.grid, undefined);
  assert.equal(T.floorSpec('alpha', 30).wingWidth, 10);
  assert.equal(T.floorSpec('alpha', 30, true).wingWidth, 9);
});

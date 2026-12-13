'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseObj } = require('../src/obj.js');

test('parseObj fan-triangulates quads and honours v/vt/vn and negative indices', () => {
  const m = parseObj('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\nf 1/1/1 2//1 -2\n');
  assert.strictEqual(m.vertexCount, 4);
  assert.strictEqual(m.triangleCount, 3);
  assert.deepStrictEqual(Array.from(m.positions.slice(0, 9)), [0, 0, 0, 1, 0, 0, 1, 1, 0]);
  assert.deepStrictEqual(Array.from(m.positions.slice(18, 27)), [0, 0, 0, 1, 0, 0, 1, 1, 0]);
});

test('parseObj rejects out-of-range faces', () => {
  assert.throws(() => parseObj('v 0 0 0\nf 1 2 3\n'));
});

test('parseObj reads a real PillarEngine mesh', () => {
  const p = path.join(__dirname, '..', 'Generador_Pilares', 'PillarEngine', 'tests', 'example.obj');
  const m = parseObj(fs.readFileSync(p, 'utf8'));
  assert.ok(m.triangleCount > 100);
  assert.ok(Array.from(m.positions).every(Number.isFinite));
});

test('parseObj wirePositions: quad has 4 outer edges, no diagonal; shared edges deduplicated', () => {
  const one = parseObj('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n');
  assert.strictEqual(one.wirePositions.length, 4 * 6);
  assert.deepStrictEqual(one.topoStats, { quads: 1, triangles: 0, ngons: 0 });
  assert.strictEqual(one.nonQuadPositions.length, 0);
  const two = parseObj('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 2 0 0\nv 2 1 0\nf 1 2 3 4\nf 2 5 6 3\n');
  assert.strictEqual(two.wirePositions.length, 7 * 6); // 8 edges, 1 shared
  assert.strictEqual(two.topoStats.quads, 2);
});

test('parseObj audits triangles and n-gons into nonQuadPositions', () => {
  const m = parseObj('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 2 2 0\nf 1 2 3\nf 1 2 3 4 5\nf 1 2 3 4\n');
  assert.deepStrictEqual(m.topoStats, { quads: 1, triangles: 1, ngons: 1 });
  assert.strictEqual(m.nonQuadPositions.length, (1 + 3) * 9); // tri + pentagon fan (3 tris)
  assert.strictEqual(m.wirePositions.length % 6, 0);
  assert.strictEqual(m.triangleCount, 1 + 3 + 2);
});

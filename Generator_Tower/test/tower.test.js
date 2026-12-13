'use strict';
/*
 * Stage 2 scaled to full floors: a multi-floor tower built on the cluster engine
 * (stacked floors, a multi-flight stair per floor, corridors, reachability).
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const K = require('../src/cluster.js');
const V = require('../src/verification.js');
const { interpenetration } = require('./helpers/validate.js');

const cache = new Map();
const run = (seed, graph = K.TOWER3_GRAPH) => {
  const key = `${seed}:${graph.id}`;
  if (!cache.has(key)) cache.set(key, K.generateCluster(seed, { graph }));
  return cache.get(key);
};
const SEEDS = { complete: 1, completeDetour: 10, pendingStair: 6, pendingCascade: 2 };

test('towerGraph: floors stack 5 m apart with a hall, a rotunda and (from floor 1) a gallery, stair and corridor each', () => {
  for (const n of [2, 3, 4, 5]) {
    const g = K.towerGraph(n);
    assert.equal(g.nodes.length, 3 * n - 1);
    assert.equal(g.edges.length, n + 2 * (n - 1));
    assert.equal(new Set(g.nodes.map((x) => x.id)).size, g.nodes.length, 'unique ids');
    // a node is always placed after the node it is placed on or beside
    g.nodes.forEach((node, i) => {
      const host = node.place && (node.place.of || node.place.on);
      if (host) assert.ok(g.nodes.findIndex((x) => x.id === host) < i, `${node.id} after ${host}`);
    });
    // every stair slot of a hall is on a different column than the stair of the floor below
    assert.notEqual(g.slotOffset['H0.S1'], g.slotOffset['H1.S2']);
  }
  assert.equal(K.TOWER3_GRAPH.nodes.length, 8);
  assert.equal(K.TOWER4_GRAPH.nodes.length, 11);
});

test('tower: same seed, byte-identical trace; replay rebuilds the same world', () => {
  const a = K.generateCluster(SEEDS.completeDetour, { graph: K.TOWER3_GRAPH });
  const b = K.generateCluster(SEEDS.completeDetour, { graph: K.TOWER3_GRAPH });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(V.hashTrace(a), V.hashTrace(b));
  assert.equal(JSON.stringify(K.floorsOf(a)), JSON.stringify(K.floorsOf(b)));
  assert.ok(Object.isFrozen(a.audit[0]));
});

test('tower: a complete seed has 3 walkable floors, 5 m stairs with landings, and every space reachable', () => {
  for (const seed of [SEEDS.complete, SEEDS.completeDetour]) {
    const r = run(seed);
    assert.equal(r.final.state, 'COMPLETE');
    const floors = K.floorsOf(r);
    assert.deepEqual(floors.map((f) => f.level), [0, 5, 10]);
    assert.deepEqual(K.reachability(r).unreachable, []);
    const w = K.replayWorld(r);
    for (const s of ['S1', 'S2']) {
      const c = w.connectors.find((x) => x.type === 'STAIRCASE' && x.pointA.endsWith(`.${s}`));
      assert.ok(c, `${s} is a staircase`);
      assert.equal(c.summary.flights, 2);
      assert.ok(c.summary.flightRise <= 3.0 && c.summary.landings[0].depth >= 1.25);
      assert.ok(Math.abs(c.summary.flightRise * 2 - 5) < 1e-9);
    }
    // upper floors are carried by the floor below (bearing), not by a pier of their own
    for (const id of ['H1', 'H2', 'R1', 'R2', 'G2']) {
      if (w.spaces.has(id)) assert.equal(w.spaces.get(id).support.mode, 'BEARING', id);
    }
    assert.equal(w.spaces.get('G1').support.mode, 'BEARING');
  }
});

test('tower: seeds 1..12 give sound worlds (valid spaces, no overlaps, independent clearance audit)', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const r = run(seed);
    const w = K.replayWorld(r);
    assert.deepEqual(w.validate(), [], `seed ${seed}`);
    for (const sp of w.spaces.values()) assert.ok(sp.valid, `seed ${seed}: ${sp.id}`);
    const solids = [...w.spaces.keys()].flatMap((id) => w.shapesOf(id)).filter((x) => x.role !== 'free');
    for (const c of w.connectors) {
      for (const s of c.solids) {
        for (const o of solids) assert.ok(interpenetration(s, o, true) <= 0.0021, `seed ${seed}: ${s.id} x ${o.id}`);
      }
    }
    for (const e of r.edges) assert.equal(e.tag, e.state === 'PENDING' ? 'NEEDS_INHABITANT_ACCESS' : null);
    assert.ok(r.detours.every((d) => r.detours.filter((x) => x.edge === d.edge).length === 1));
  }
});

test('tower: an unresolved stair is PENDING and strands everything above it (NEEDS_INHABITANT_ACCESS)', () => {
  const r = run(SEEDS.pendingStair);
  const stuck = r.edges.filter((e) => e.state === 'PENDING').map((e) => e.id);
  assert.ok(stuck.includes('S1'));
  const re = K.reachability(r);
  for (const id of ['G1', 'H1', 'R1', 'G2', 'H2', 'R2']) assert.ok(re.unreachable.includes(id), `${id} is stranded`);
  assert.deepEqual(re.reachable.sort(), ['H0', 'R0']);
  assert.equal(r.final.state, 'PARTIAL');
  assert.equal(r.final.pendingTag, 'NEEDS_INHABITANT_ACCESS');
  // a lateral miss on the first corridor strands the rotunda column too
  const c = run(SEEDS.pendingCascade);
  assert.ok(K.reachability(c).unreachable.length > 0);
});

test('tower: four floors work and reach 15 m', () => {
  let found = null;
  for (let seed = 1; seed <= 12 && !found; seed++) {
    const r = run(seed, K.TOWER4_GRAPH);
    if (r.final.state === 'COMPLETE') found = r;
  }
  assert.ok(found, 'some seed in 1..12 completes all 4 floors');
  assert.deepEqual(K.floorsOf(found).map((f) => f.level), [0, 5, 10, 15]);
  assert.deepEqual(K.replayWorld(found).validate(), []);
});

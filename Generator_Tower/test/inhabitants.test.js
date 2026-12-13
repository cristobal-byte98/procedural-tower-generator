'use strict';
/*
 * Stage 3, Task 1: the inhabited access layer (planks, ladders, ropes).
 * Run with: node --test test/
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../src/cluster.js');
const I = require('../src/inhabitants.js');
const V = require('../src/verification.js');

const v = (x, y, z) => ({ x, y, z });

/** Two rooms facing across a reserved shaft: a hall H at the origin and a room X `dy` m higher, `gap` m to its west. */
function pairGraph(dy, gap) {
  return {
    id: `pair-${dy}-${gap}`, name: 'pair',
    nodes: [
      { id: 'H', name: 'Hall', kind: 'hall', shape: 'box', level: 0, support: 'GROUND', size: { width: [10], depth: [7] } },
      { id: 'X', name: 'Room', kind: 'loft', shape: 'box', support: dy === 0 ? 'GROUND' : 'FOUNDED', size: { width: [5], depth: [6] },
        place: { type: 'at', x: -(8 + gap), z: 0, level: dy, yaw: 0 } },
    ],
    edges: [{ id: 'XE', a: 'H', b: 'X', dir: '-X', optional: true }],
    slotOffset: {},
    voids: [{ id: 'W.void', after: 'H', kind: 'shaft', center: v(-(5.25 + gap / 2), 2, 0), size: v(gap, 14, 8), yawDeg: 0 }],
  };
}
const base = (dy, gap) => K.generateCluster(1, { graph: pairGraph(dy, gap) });
const solveCase = (dy, gap, opts) => { const r = base(dy, gap); return { r, s: I.solve(r, opts), opts }; };
const rules = (s) => s.audit.filter((a) => a.state === 'INHABITANT_REJECTED').map((a) => a.rule);
const placed = (s) => s.elements[0];

// ------------------------------------------------------------------ step 0: unique connector part ids

test('step 0: every connector part id is globally unique and prefixed with its edge id', () => {
  for (const graph of [K.VARIED3_GRAPH, K.VARIED4_GRAPH, K.TUNED4_GRAPH]) {
    const w = K.replayWorld(K.generateCluster(5, { graph }));
    const ids = w.connectors.flatMap((c) => c.solids.map((s) => s.id));
    assert.ok(ids.length > 20);
    assert.equal(new Set(ids).size, ids.length, 'no two connector solids share an id');
    for (const c of w.connectors) for (const s of c.solids) assert.match(s.id, new RegExp(`^conn\\.${c.edge}\\.`));
    const all = w.allShapes({ includeFree: false }).map((s) => s.id);
    assert.equal(new Set(all).size, all.length, 'no two shapes in the whole world share an id');
  }
});

// ------------------------------------------------------------------ the annex: all three elements in one world

test('annex: a plank, a ladder and a rope each resolve their edge, nothing collides, hash is locked', () => {
  const r = K.generateCluster(1, { graph: I.ANNEX_GRAPH });
  assert.deepEqual(r.edges.map((e) => e.state), ['PENDING', 'PENDING', 'PENDING']);
  const s = I.solve(r);
  assert.deepEqual(s.elements.map((e) => e.type), ['PLANK', 'LADDER', 'ROPE']);
  assert.deepEqual(s.edges.map((e) => e.state), ['INHABITANT_RESOLVED', 'INHABITANT_RESOLVED', 'INHABITANT_RESOLVED']);
  assert.equal(s.final.stillPending, 0);
  assert.deepEqual(I.validate(r, s), [], 'independent audit: no part touches a solid or another part');
  assert.equal(V.hashTrace(s), '64390dfc');
});

test('annex: structural reachability and total reachability are different numbers', () => {
  const r = K.generateCluster(1, { graph: I.ANNEX_GRAPH });
  const s = I.solve(r);
  const both = I.reachability(r, s);
  assert.deepEqual(both.structural.reachable, ['H']);
  assert.deepEqual(both.structural.unreachable, ['P', 'Q', 'K']);
  assert.deepEqual(both.total.reachable, ['H', 'P', 'Q', 'K']);
  assert.deepEqual(both.total.unreachable, []);
  assert.deepEqual(K.reachability(r).reachable, ['H'], 'the Stage 2 reachability() is untouched');
  assert.deepEqual(s.final.structural, both.structural);
  assert.deepEqual(s.final.total, both.total);
});

test('annex: audit is PROPOSED then PLACED or REJECTED, every record immutable, numbering continues Stage 2', () => {
  const r = K.generateCluster(1, { graph: I.ANNEX_GRAPH });
  const s = I.solve(r);
  assert.equal(s.audit[0].stepIndex, r.audit.length + 1);
  s.audit.forEach((a, i) => assert.equal(a.stepIndex, r.audit.length + i + 1));
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.audit) && Object.isFrozen(s.audit[0]) && Object.isFrozen(s.elements[0].parts[0]));
  assert.throws(() => { s.audit[0].state = 'x'; }, TypeError);
  assert.throws(() => { s.edges[0].state = 'x'; }, TypeError);
  assert.ok(s.audit.every((a) => ['INHABITANT_PROPOSED', 'INHABITANT_PLACED', 'INHABITANT_REJECTED', 'PENDING'].includes(a.state)));
  s.audit.forEach((a, i) => {
    if (a.state !== 'INHABITANT_PLACED') return;
    const prev = s.audit.slice(0, i).reverse().find((x) => x.state === 'INHABITANT_PROPOSED' && x.ref.edge === a.ref.edge);
    assert.ok(prev && prev.ref.element.type === a.ref.element.type, 'a placement is preceded by its own proposal');
  });
  // the Stage 2 result was not touched
  assert.deepEqual(r.edges.map((e) => e.state), ['PENDING', 'PENDING', 'PENDING']);
  assert.equal(r.audit.length, K.generateCluster(1, { graph: I.ANNEX_GRAPH }).audit.length);
});

test('annex: determinism across repeated runs, and over seeds 1..8', () => {
  for (let seed = 1; seed <= 8; seed++) {
    const r = K.generateCluster(seed, { graph: I.ANNEX_GRAPH });
    const a = I.solve(r);
    const b = I.solve(K.generateCluster(seed, { graph: I.ANNEX_GRAPH }));
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.equal(V.hashTrace(a), V.hashTrace(b));
    assert.deepEqual(a.elements.map((e) => e.type), ['PLANK', 'LADDER', 'ROPE']);
    assert.deepEqual(I.validate(r, a), []);
  }
});

// ------------------------------------------------------------------ the varied tower's well crossing

test('varied towers: the direct well crossing is rejected by the strict rules, the ledge relay then resolves it', () => {
  for (const graph of [K.VARIED3_GRAPH, K.VARIED4_GRAPH]) {
    for (let seed = 1; seed <= 8; seed++) {
      const r = K.generateCluster(seed, { graph });
      const x = r.edges.find((e) => e.crossing === 'WELL' || /^X\d$/.test(e.id));
      assert.equal(x.state, 'PENDING', 'Stage 2 is untouched: the crossing is still PENDING there');
      const s = I.solve(r);
      assert.equal(JSON.stringify(s), JSON.stringify(I.solve(r)), 'deterministic');
      assert.deepEqual(I.validate(r, s), []);
      const mine = s.audit.filter((a) => a.ref.edge === x.id);
      // the direct attempt from the hall: 4 to 6 m up over 5.5 to 7 m across the open well. No INHAB limit is bent.
      const direct = mine.filter((a) => !a.ref.relay);
      assert.ok(direct.some((a) => a.state === 'INHABITANT_REJECTED' && a.rule === 'PLANK_RISE'), 'a plank does not apply: the rise is over 0.75 m');
      const dims = direct.find((a) => a.state === 'INHABITANT_PROPOSED').ref;
      assert.ok(dims.rise >= 4 && dims.gap >= 5.5, `rise ${dims.rise} gap ${dims.gap}`);
      assert.ok(direct.some((a) => a.rule === 'LADDER_PITCH_MIN' || a.rule === 'LADDER_RISE_MAX'));
      assert.ok(direct.some((a) => a.rule === 'ROPE_REACH_LOWER'), 'a rope cannot reach the hall sill from the balcony sill');
      // the relay from the ledge on the wing's well wall
      const relay = mine.filter((a) => a.ref.relay === 'WELL.ledge');
      assert.ok(relay.length > 0);
      assert.equal(mine.at(-1).state, 'INHABITANT_PLACED');
      assert.equal(s.edges.find((e) => e.id === x.id).state, 'INHABITANT_RESOLVED');
      assert.equal(s.elements.length, 1);
      assert.ok(['LADDER', 'ROPE'].includes(s.elements[0].type));
      assert.equal(s.elements[0].relay, 'WELL.ledge');
      assert.ok(s.ledge.cantilever <= 2.5, 'no unsupported stretch over 2.5 m');
      assert.deepEqual([...s.final.structural.reachable].sort(), [...s.final.total.reachable].sort(), 'the tower was already fully reachable; the crossing is a shortcut');
    }
  }
});

test('towers: every graph and seed solves with an independent audit of zero problems; total reachability never shrinks', () => {
  const graphs = [K.DEFAULT_GRAPH, K.COMPACT_GRAPH, K.TOWER3_GRAPH, K.TOWER4_GRAPH, K.TUNED3_GRAPH, K.VARIED3_GRAPH, K.VARIED4_GRAPH];
  let resolved = 0;
  for (const graph of graphs) {
    for (let seed = 1; seed <= 6; seed++) {
      const r = K.generateCluster(seed, { graph });
      const s = I.solve(r);
      assert.deepEqual(I.validate(r, s), [], `${graph.id} seed ${seed}`);
      const pending = r.edges.filter((e) => e.state === 'PENDING' && e.tag === K.TAG).length;
      assert.equal(s.final.pendingBefore, pending);
      assert.equal(s.final.resolved + s.final.stillPending, pending);
      assert.ok(s.final.total.reachable.length >= s.final.structural.reachable.length);
      for (const e of s.edges) assert.ok(['ACCEPTED', 'PENDING', 'INHABITANT_RESOLVED'].includes(e.state));
      resolved += s.final.resolved;
    }
  }
  assert.ok(resolved > 10, `Stage 2 leaves misaligned doorways that a plank bridges (${resolved})`);
});

// ------------------------------------------------------------------ plank

test('plank: placed over a 3 m pit, with solid thickness, bearing and headroom, and no collision', () => {
  for (const [dy, gap] of [[0, 3], [0.5, 3], [0.75, 4.5]]) {
    const { r, s } = solveCase(dy, gap);
    assert.equal(s.edges[0].state, 'INHABITANT_RESOLVED', `rise ${dy} gap ${gap}`);
    const el = placed(s);
    assert.equal(el.type, 'PLANK');
    assert.equal(el.parts.length, 1);
    const p = el.parts[0];
    assert.equal(p.type, 'box');
    assert.ok(p.size.y >= 0.1 && p.size.z >= 0.6, `thickness ${p.size.y}, width ${p.size.z}`);
    assert.ok(p.size.x >= gap, 'it spans the gap');
    assert.deepEqual(I.validate(r, s), []);
    const placedRec = s.audit.find((a) => a.state === 'INHABITANT_PLACED');
    assert.deepEqual(placedRec.ref.failed, []);
  }
});

test('plank: rejected when the gap is over 4.5 m', () => {
  const { s } = solveCase(0, 5);
  assert.equal(s.edges[0].state, 'PENDING');
  assert.ok(rules(s).includes('PLANK_GAP'));
  assert.equal(s.audit.at(-1).state, 'PENDING');
  const rej = s.audit.find((a) => a.rule === 'PLANK_GAP');
  assert.equal(rej.op, '<=');
  assert.equal(rej.threshold, 4.5);
  assert.ok(rej.measured > 4.5);
});

test('plank: rejected when headroom or bearing fails, or when it would touch a solid', () => {
  const beam = { id: 'BEAM', center: v(-7, 1.2, 0), size: v(3, 0.3, 4) };
  const low = solveCase(0, 3, { obstacles: [beam] });
  assert.equal(low.s.edges[0].state, 'PENDING');
  assert.ok(rules(low.s).includes('PLANK_HEADROOM'));
  assert.equal(low.s.audit.find((a) => a.rule === 'PLANK_HEADROOM').threshold, 2);
  // a crate sitting on the line of the board
  const crate = { id: 'CRATE', center: v(-7, 0.1, 0), size: v(0.5, 0.3, 0.5) };
  const hit = solveCase(0, 3, { obstacles: [crate] });
  assert.equal(hit.s.edges[0].state, 'PENDING');
  const rec = hit.s.audit.find((a) => a.state === 'INHABITANT_REJECTED' && a.ref.collisions && a.ref.collisions.length);
  assert.ok(rec && rec.ref.collisions.includes('CRATE'), 'the collision names what it hit');
  // bearing: a plank that must be 0.7 m wide cannot sit in a doorway that is narrower than that
  const narrow = solveCase(0, 3, { limits: { plank: { width: 1.95 } } });
  assert.ok(rules(narrow.s).includes('PLANK_APERTURE_WIDTH'));
  // and a board thinner or narrower than the brief is refused even when everything else fits
  assert.ok(rules(solveCase(0, 3, { limits: { plank: { thick: 0.08 } } }).s).includes('PLANK_THICKNESS'));
  assert.ok(rules(solveCase(0, 3, { limits: { plank: { width: 0.5 } } }).s).includes('PLANK_WIDTH'));
});

// ------------------------------------------------------------------ ladder

test('ladder: two Box rails and evenly spaced Cylinder rungs at 55 to 80 degrees, footing and rim support, clear climb', () => {
  for (const [dy, gap] of [[4, 1.5], [3, 1], [2, 1], [5.5, 2]]) {
    const { r, s } = solveCase(dy, gap);
    assert.equal(s.edges[0].state, 'INHABITANT_RESOLVED', `rise ${dy} gap ${gap}`);
    const el = placed(s);
    assert.equal(el.type, 'LADDER', `rise ${dy} gap ${gap}`);
    assert.ok(el.dims.pitch >= 55 && el.dims.pitch <= 80, `pitch ${el.dims.pitch}`);
    const rails = el.parts.filter((p) => p.type === 'box');
    const rungs = el.parts.filter((p) => p.type === 'cylinder');
    assert.equal(rails.length, 2);
    assert.ok(rungs.length >= 5);
    assert.equal(el.parts.length, rails.length + rungs.length);
    for (const p of rails) assert.ok(Math.min(p.size.x, p.size.y, p.size.z) >= 0.1);
    for (const p of rungs) assert.ok(p.radius * 2 >= 0.1 - 1e-9 && p.length >= 0.5);
    // evenly spaced: constant distance between consecutive rung centres along the rails
    const d = rungs.slice(1).map((p, i) => Math.hypot(p.center.x - rungs[i].center.x, p.center.y - rungs[i].center.y, p.center.z - rungs[i].center.z));
    for (const x of d) assert.ok(Math.abs(x - d[0]) < 0.005, `uneven rungs ${d}`);
    // the rails really are the ones tilted at that pitch
    const a = rails[0].axes.a;
    const pitch = Math.atan2(a.y, Math.hypot(a.x, a.z)) * 180 / Math.PI;
    assert.ok(Math.abs(pitch - el.dims.pitch) < 0.1);
    assert.deepEqual(I.validate(r, s), []);
  }
});

test('ladder: rejected when the pitch is too shallow or too steep, when the climb is blocked, or when the rise is wrong', () => {
  const shallow = solveCase(4, 4);
  assert.equal(shallow.s.edges[0].state, 'PENDING');
  const sh = shallow.s.audit.find((a) => a.rule === 'LADDER_PITCH_MIN');
  assert.ok(sh && sh.measured < 55 && sh.threshold === 55);
  // a 66 degree ladder is refused by a 60 degree cap
  assert.ok(rules(solveCase(4, 1.5, { limits: { ladder: { maxPitch: 60 } } }).s).includes('LADDER_PITCH_MAX'));
  const crate = { id: 'CRATE', center: v(-6, 3.0, 0), size: v(0.6, 0.6, 0.6) };
  const blocked = solveCase(4, 1.5, { obstacles: [crate] });
  assert.equal(blocked.s.edges[0].state, 'PENDING');
  assert.ok(rules(blocked.s).includes('LADDER_CLIMB_CLEAR') || blocked.s.audit.some((a) => a.ref.collisions && a.ref.collisions.includes('CRATE')));
  assert.ok(rules(solveCase(6, 1).s).includes('LADDER_RISE_MAX'), 'over 5.5 m a ladder does not apply');
  assert.ok(rules(solveCase(0.5, 5).s).includes('LADDER_RISE_MIN'), 'under 0.75 m a ladder does not apply');
});

// ------------------------------------------------------------------ rope

test('rope: one vertical Cylinder of radius at least 0.1 m, anchored to a ledge, clear drop to the lower sill', () => {
  const { r, s } = solveCase(6, 1);
  assert.equal(s.edges[0].state, 'INHABITANT_RESOLVED');
  const el = placed(s);
  assert.equal(el.type, 'ROPE');
  assert.equal(el.parts.length, 1);
  const p = el.parts[0];
  assert.equal(p.type, 'cylinder');
  assert.ok(p.radius >= 0.1);
  assert.deepEqual(p.axis, { x: 0, y: 1, z: 0 }, 'vertical');
  assert.ok(el.dims.drop > 2.5);
  assert.match(el.dims.anchor, /\.floor$/);
  assert.ok(['ledge', 'cantilever', 'beam'].includes(el.dims.anchorKind));
  assert.deepEqual(I.validate(r, s), []);
  // the plank and the ladder were not chosen: a ladder takes at most 5.5 m
  assert.ok(rules(s).includes('PLANK_RISE') && rules(s).includes('LADDER_RISE_MAX'));
});

test('rope: rejected when the anchor, the drop clearance or the reach to the lower sill fails', () => {
  assert.ok(rules(solveCase(6, 1, { limits: { rope: { anchorReach: 0.01 } } }).s).includes('ROPE_ANCHOR'));
  const post = { id: 'POST', center: v(-6, 2, 0), size: v(0.3, 2, 0.3) };
  const blocked = solveCase(6, 1, { obstacles: [post] });
  assert.equal(blocked.s.edges[0].state, 'PENDING');
  assert.ok(rules(blocked.s).includes('ROPE_DROP_CLEAR'));
  const far = solveCase(6, 3);
  assert.equal(far.s.edges[0].state, 'PENDING');
  assert.ok(rules(far.s).includes('ROPE_REACH_LOWER'));
  // a drop of 2.5 m or less is not a rope's job
  assert.ok(rules(solveCase(2, 1).s).includes('PLANK_RISE'));
  assert.ok(rules(solveCase(0, 5).s).includes('ROPE_DROP_MIN'));
  assert.ok(rules(solveCase(6, 1, { limits: { rope: { maxDrop: 5 } } }).s).includes('ROPE_DROP_MAX'));
});

// ------------------------------------------------------------------ the whole layer is boxes and cylinders only

test('geometry rule: every placed part is a Box or a Cylinder with real thickness, nothing is a plane', () => {
  const r = K.generateCluster(1, { graph: I.ANNEX_GRAPH });
  const s = I.solve(r);
  const w = I.inhabitedWorld(r, s);
  assert.deepEqual(w.validate(), []);
  for (const e of s.elements) {
    for (const p of e.parts) {
      assert.ok(p.type === 'box' || p.type === 'cylinder', p.id);
      const thin = p.type === 'box' ? Math.min(p.size.x, p.size.y, p.size.z) : p.radius * 2;
      assert.ok(thin >= 0.1 - 1e-9, `${p.id} is ${thin} m thick`);
    }
  }
  // part ids are globally unique
  const ids = s.elements.flatMap((e) => e.parts.map((p) => p.id));
  assert.equal(new Set(ids).size, ids.length);
  // each placed element opened a doorway at both ends: the cut wall pieces are in the world, the original wall is not
  const cuts = w.connectors.filter((c) => c.type === 'INHABITANT_APERTURE');
  assert.equal(cuts.length, s.elements.length * 2);
  for (const c of cuts) {
    const shapes = w.shapesOf(c.a);
    assert.ok(!shapes.some((x) => x.id === c.carved[0].id), 'the uncut wall is replaced by its pieces');
    assert.ok(shapes.some((x) => x.parent === c.carved[0].id));
  }
});

test('stage 3 does not change a single Stage 2 trace', () => {
  for (const graph of [K.VARIED3_GRAPH, K.VARIED4_GRAPH, I.ANNEX_GRAPH]) {
    const r = K.generateCluster(1, { graph });
    const before = V.hashTrace(r);
    I.solve(r);
    assert.equal(V.hashTrace(r), before);
  }
});

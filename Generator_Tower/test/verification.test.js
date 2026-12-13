'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSpace } = require('../src/model.js');
const C = require('../src/connect.js');
const G = require('../src/generate.js');
const V = require('../src/verification.js');
const { CASES } = require('../src/samples.js');

const byId = Object.fromEntries(CASES.map((c) => [c.id, c]));
const near = (a, b, tol = 1e-3) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);
const rule = (cand, name) => cand.checks.find((c) => c.rule === name);
const fixtureOf = (id) => C.buildPair(byId[id].fixture);
const clone = (x) => structuredClone(x);

test('there are exactly three cases with locked seeds and budgets', () => {
  assert.deepEqual(CASES.map((c) => c.id), ['CASE_A', 'CASE_B', 'CASE_C']);
  assert.deepEqual(CASES.map((c) => [c.benchmark.seed, c.benchmark.maxAttempts]), [[6, 12], [3, 12], [67, 12]]);
});

test('Case A input coordinates, dimensions and elevations', () => {
  const [a, b] = byId.CASE_A.fixture.spaces;
  assert.deepEqual(a.position, { x: 0, y: 0, z: 0 });
  assert.deepEqual(b.position, { x: 8, y: 0, z: 0.25 });
  assert.deepEqual(a.interior, { width: 8, depth: 6, height: 4 });
  assert.deepEqual(b.interior, { width: 6, depth: 6, height: 4 });
  assert.equal(a.position.y, b.position.y); // matching elevation
  assert.equal(a.connectionPoints[0].face, '+X');
  assert.equal(b.connectionPoints[0].face, '-X');
  // Outer faces: A at x = 4 + 0.5, B at x = 8 - 3 - 0.5. They touch.
  assert.equal(a.position.x + a.interior.width / 2 + a.shell.wall, b.position.x - b.interior.width / 2 - b.shell.wall);
});

test('Case A validator math: direct opening, ACCEPTED', () => {
  const pair = fixtureOf('CASE_A');
  const r = pair.result;
  assert.equal(r.edge.state, 'ACCEPTED');
  assert.equal(r.edge.connector, 'DIRECT_OPENING');
  assert.equal(r.intended, 'DIRECT_OPENING');
  assert.deepEqual(r.metrics, { horizontalDistance: 0, lateralOffset: 0.25, deltaY: 0, angleDeg: 0, clearWidth: 1.75, clearHeight: 2.6, connectorLevel: 0 });
  const c = r.chosen;
  assert.deepEqual(c.failed, []);
  const expectRule = (name, measured, op, threshold, unit) => {
    const x = rule(c, name);
    near(x.measured, measured);
    assert.equal(x.op, op);
    assert.equal(x.threshold, threshold);
    assert.equal(x.unit, unit);
    assert.equal(x.pass, true);
  };
  expectRule('DIRECT_WALL_GAP', 0, '<=', 0.01, 'm');
  expectRule('LEVEL_DELTA', 0, '<=', 0.05, 'm');
  expectRule('ALIGN_ANGLE', 0, '<=', 5, 'deg');
  expectRule('ALIGN_LATERAL', 0.25, '<=', 0.3, 'm');
  expectRule('CLEAR_WIDTH', 1.75, '>=', 0.9, 'm'); // min(2, 2.2) - 0.25
  expectRule('CLEAR_HEIGHT', 2.6, '>=', 2.2, 'm');
  expectRule('INTERIORS_DISJOINT', 0, '<=', 0, 'overlaps');
  expectRule('PASSAGE_CLEAR', 0, '<=', 0, 'overlaps');
  // Clean cut: each wall loses exactly width x height x thickness, and every piece is a thick box.
  assert.equal(c.geometry.carved.length, 2);
  for (const cut of c.geometry.carved) {
    const lost = C.volume(cut.original) - cut.pieces.reduce((s, p) => s + C.volume(p), 0);
    near(lost, 1.75 * 2.6 * 0.5, 1e-6);
    for (const p of cut.pieces) assert.ok(p.type === 'box' && Math.min(p.sx, p.sy, p.sz) > 0.1, p.id);
  }
});

test('Case B input coordinates, dimensions and elevations', () => {
  const [a, b] = byId.CASE_B.fixture.spaces;
  assert.deepEqual(a.position, { x: 0, y: 0, z: 0 });
  assert.deepEqual(b.position, { x: 12.5, y: 2.25, z: 0 });
  assert.ok(b.position.y - a.position.y > 0); // dY > 0
  // Gap between outer faces: 12.5 - 3.5 - 4.5 = 4.5 m.
  assert.equal(b.position.x - b.interior.width / 2 - b.shell.wall - (a.position.x + a.interior.width / 2 + a.shell.wall), 4.5);
  assert.equal(a.interior.height, 4);
});

test('Case B validator math: fixed staircase, ACCEPTED', () => {
  const r = fixtureOf('CASE_B').result;
  assert.equal(r.edge.state, 'ACCEPTED');
  assert.equal(r.edge.connector, 'STAIRCASE');
  assert.deepEqual(r.metrics, { horizontalDistance: 4.5, lateralOffset: 0, deltaY: 2.25, angleDeg: 0, clearWidth: 2, clearHeight: 2.6, connectorLevel: 2.25 });
  const c = r.chosen;
  const g = c.geometry.summary;
  // 2.25 / 0.2 = 11.25 -> 12 risers of 0.1875 m over 12 treads of 0.375 m.
  assert.equal(g.steps, 12);
  near(g.riser, 2.25 / 12, 1e-9);
  near(g.tread, 4.5 / 12, 1e-9);
  near(g.slopeDeg, Math.atan2(2.25, 4.5) * 180 / Math.PI, 1e-9);
  near(rule(c, 'STAIR_SLOPE').measured, 26.565);
  assert.equal(rule(c, 'STAIR_SLOPE').threshold, 38);
  near(rule(c, 'STAIR_RISER').measured, 0.188);
  near(rule(c, 'STAIR_TREAD').measured, 0.375);
  assert.equal(rule(c, 'STAIR_TREAD').threshold, 0.25);
  assert.equal(rule(c, 'STAIR_FLIGHT_RISE').measured, 2.25);
  near(rule(c, 'SPAN_TO_DEPTH').measured, 9); // 4.5 m span over a 0.5 m slab
  // Support: anchored to a valid backing wall at both ends.
  assert.equal(rule(c, 'ANCHOR_BACKING_A').measured, true);
  assert.equal(rule(c, 'ANCHOR_BACKING_B').measured, true);
  // Swept headroom: one box per tread, 2.6 m tall, none touching anything.
  const heads = c.geometry.passage.filter((p) => p.id.startsWith('stair.headroom'));
  assert.equal(heads.length, 12);
  for (const h of heads) near(h.sy, 2.6, 1e-9); // ascending flight: exactly the clear height
  assert.equal(rule(c, 'HEADROOM_VOLUME_CLEAR').measured, 0);
  assert.deepEqual(c.failed, []);
  // Step tops climb from one riser above the lower threshold to the upper threshold.
  const steps = c.geometry.solids.filter((s) => /^conn\.step/.test(s.id));
  near(steps[0].cy + steps[0].sy / 2, 0.1875, 1e-9);
  near(steps.at(-1).cy + steps.at(-1).sy / 2, 2.25, 1e-9);
});

test('Case C input coordinates, dimensions and elevations', () => {
  const f = byId.CASE_C.fixture;
  const [a, b] = f.spaces;
  assert.deepEqual(b.position, { x: 10.5, y: 3, z: 0 });
  assert.equal(b.position.x - b.interior.width / 2 - b.shell.wall - (a.position.x + a.interior.width / 2 + a.shell.wall), 2.5);
  assert.deepEqual(f.obstacles, [{ id: 'beam', center: { x: 5.75, y: 3.6, z: 0 }, size: { x: 0.6, y: 0.4, z: 1.8 }, yawDeg: 0 }]);
});

test('Case C validator math: rejected, PENDING, exact measured vs threshold', () => {
  const r = fixtureOf('CASE_C').result;
  assert.equal(r.edge.state, 'PENDING');
  assert.equal(r.edge.connector, null);
  assert.equal(r.chosen, null);
  assert.equal(r.intended, 'STAIRCASE');
  assert.equal(r.candidates.filter((c) => c.pass).length, 0);
  assert.deepEqual(r.edge.reason, { rule: 'STAIR_SLOPE', measured: 50.194, op: '<=', threshold: 38, unit: 'deg' });
  const g = r.ghost;
  assert.deepEqual(g.failed, ['STAIR_SLOPE', 'STAIR_TREAD', 'HEADROOM_VOLUME_CLEAR']);
  near(g.geometry.summary.slopeDeg, Math.atan2(3, 2.5) * 180 / Math.PI, 1e-9);
  assert.equal(g.geometry.summary.steps, 15); // 3 / 0.2 = 15 risers
  near(rule(g, 'STAIR_TREAD').measured, 2.5 / 15, 1e-3);
  assert.equal(rule(g, 'STAIR_TREAD').threshold, 0.25);
  assert.equal(rule(g, 'HEADROOM_VOLUME_CLEAR').measured, 5);
  assert.equal(rule(g, 'HEADROOM_VOLUME_CLEAR').threshold, 0);
  assert.ok(rule(g, 'HEADROOM_VOLUME_CLEAR').detail.includes('beam'));
  // Rules that hold stay passing: the failure is specific.
  assert.equal(rule(g, 'STAIR_FLIGHT_RISE').pass, true);
  assert.equal(rule(g, 'SPAN_TO_DEPTH').pass, true);
  // Walls unbroken: nothing carved, nothing built.
  assert.equal(r.chosen, null);
});

test('every fixture and benchmark matches its locked numbers', () => {
  for (const cs of CASES) {
    const v = V.verifyCase(cs);
    assert.equal(v.fixture.pass, true, `${cs.id} fixture`);
    assert.equal(v.benchmark.pass, true, `${cs.id} benchmark`);
    assert.deepEqual(v.fixture.rows.filter((x) => !x.match), []);
    assert.deepEqual(v.benchmark.fields.filter((x) => !x.match), []);
    assert.equal(v.pass, true);
  }
});

test('the locks bite: changing a coordinate or a threshold fails the verification', () => {
  const moved = clone(byId.CASE_B);
  moved.fixture.spaces[1].position.x = 13;
  const a = V.verifyFixture(moved);
  assert.equal(a.pass, false);
  assert.equal(a.stateMatch, true); // still a valid stair, but the locked numbers no longer hold
  assert.equal(a.metricsMatch, false);

  const tighter = clone(byId.CASE_C);
  tighter.fixtureExpect.rules[0].measured = 49;
  assert.equal(V.verifyFixture(tighter).pass, false);

  const wrongHash = clone(byId.CASE_A);
  wrongHash.benchmark.expect.hash = '00000000';
  assert.equal(V.verifyBenchmark(wrongHash).pass, false);

  const wrongSeed = clone(byId.CASE_A);
  wrongSeed.benchmark.seed = 7;
  assert.equal(V.verifyBenchmark(wrongSeed).pass, false);
});

test('Case A benchmark (seed 6): rejects misaligned and undersized proposals, converges at attempt 6', () => {
  const b = V.verifyBenchmark(byId.CASE_A);
  const r = b.result;
  assert.equal(r.final.state, 'ACCEPTED');
  assert.equal(r.final.attempt, 6);
  assert.equal(r.final.connector, 'DIRECT_OPENING');
  assert.deepEqual(b.fields.find((f) => f.field === 'rejectedRules').actual.split(', '),
    ['ALIGN_LATERAL', 'SUPPORT_COVERAGE', 'SPAN_TO_DEPTH', 'SUPPORT_COVERAGE', 'SPAN_TO_DEPTH']);
  const rej = r.audit.filter((x) => x.state === 'REJECTED');
  assert.deepEqual(rej.map((x) => x.attempt), [1, 2, 3, 4, 5]);
  assert.deepEqual([rej[0].measured, rej[0].op, rej[0].threshold, rej[0].unit], [0.5, '<=', 0.3, 'm']); // misaligned
  assert.deepEqual([rej[1].measured, rej[1].op, rej[1].threshold, rej[1].unit], [0.49, '>=', 0.6, 'ratio']); // undersized support
  assert.equal(r.audit.length, 26);
  assert.equal(b.deterministic, true);
});

test('Case B benchmark (seed 3): a multi-step staircase with clear headroom at attempt 1', () => {
  const b = V.verifyBenchmark(byId.CASE_B);
  const r = b.result;
  assert.equal(r.final.state, 'ACCEPTED');
  assert.equal(r.final.attempt, 1);
  assert.equal(r.final.connector, 'STAIRCASE');
  assert.equal(r.audit.length, 7);
  const at = r.attempts[0];
  const res = C.evaluateConnection(buildSpace(r.defA), buildSpace(at.def), r.final.pointA, r.final.pointB);
  const g = res.chosen.geometry.summary;
  assert.equal(g.steps, 13);
  near(g.slopeDeg, Math.atan2(2.5, 4.5) * 180 / Math.PI, 1e-9);
  assert.ok(g.steps > 1 && g.slopeDeg <= 38);
  assert.equal(rule(res.chosen, 'HEADROOM_VOLUME_CLEAR').measured, 0);
  assert.equal(b.fields.find((f) => f.field === 'hash').actual, 'abcf1d36');
});

test('Case C benchmark (seed 67): 12 audited rejections including solid collisions, then PENDING', () => {
  const b = V.verifyBenchmark(byId.CASE_C);
  const r = b.result;
  assert.equal(r.final.state, 'PENDING');
  assert.equal(r.attempts.length, 12);
  assert.equal(r.audit.length, 51);
  const rej = r.audit.filter((x) => x.state === 'REJECTED');
  assert.equal(rej.length, 12);
  assert.deepEqual(rej.map((x) => x.attempt), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const collision = rej.find((x) => x.rule === 'SPACE_SOLID_OVERLAP');
  assert.equal(collision.attempt, 7);
  assert.equal(collision.stepIndex, 32);
  assert.equal(collision.measured, 1);
  assert.equal(collision.threshold, 0);
  assert.equal(collision.unit, 'overlaps');
  const last = r.audit.at(-1);
  assert.deepEqual([last.state, last.rule, last.measured, last.op, last.threshold], ['PENDING', 'MAX_ATTEMPTS', 12, '>=', 12]);
  assert.equal(r.audit.filter((x) => x.attempt >= 1 && x.state === 'ACCEPTED').length, 0);
  assert.equal(b.fields.find((f) => f.field === 'hash').actual, '1cee0c33');
});

test('timeline playback covers step 0 to the final step for every locked seed', () => {
  for (const cs of CASES) {
    const r = G.generate(cs.benchmark.seed, {}, { maxAttempts: cs.benchmark.maxAttempts });
    const t = V.playTimeline(r);
    assert.equal(t.ok, true, `${cs.id}: ${t.problems.join('; ')}`);
    assert.equal(t.visited, r.audit.length + 1);
    assert.equal(t.reachesFinal, true);
    assert.equal(G.sceneAt(r, 0).empty, true);
    const last = G.sceneAt(r, r.audit.length);
    assert.equal(last.record.stepIndex, r.audit.length);
    assert.equal(last.record.state, r.final.state === 'ACCEPTED' ? 'ACCEPTED' : 'PENDING');
    // Out-of-range steps never throw.
    assert.equal(G.sceneAt(r, -3).empty, true);
  }
  // Short and empty runs also play cleanly.
  for (const budget of [0, 1]) {
    const t = V.playTimeline(G.generate(4, {}, { maxAttempts: budget }));
    assert.equal(t.ok, true);
  }
});

test('locked seed traces are deterministic, byte for byte', () => {
  for (const cs of CASES) {
    const run = () => G.generate(cs.benchmark.seed, {}, { maxAttempts: cs.benchmark.maxAttempts });
    assert.equal(JSON.stringify(run()), JSON.stringify(run()));
    assert.equal(V.hashTrace(run()), cs.benchmark.expect.hash);
  }
});

test('Stage 1 geometry rule: only boxes and cylinders, none thinner than the minimum', () => {
  for (const cs of CASES) {
    const pair = C.buildPair(cs.fixture);
    const shapes = [];
    for (const sp of pair.spaces) {
      const w = C.spaceWorld(sp);
      shapes.push(...w.solids, ...w.masses);
    }
    const cand = pair.result.chosen || pair.result.ghost;
    shapes.push(...cand.geometry.solids);
    for (const c of cand.geometry.carved) shapes.push(...c.pieces);
    for (const s of shapes) {
      assert.ok(s.type === 'box' || s.type === 'cylinder', s.id);
      const dims = s.type === 'box' ? [s.sx, s.sy, s.sz] : [s.r * 2, s.h];
      assert.ok(Math.min(...dims) > 0.1, `${cs.id} ${s.id}`);
    }
  }
});

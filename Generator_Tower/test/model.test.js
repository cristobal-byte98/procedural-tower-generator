'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSpace, solidIntrudes, RULES } = require('../src/model.js');
const SAMPLES = require('../src/samples.js');

const spaces = Object.fromEntries(SAMPLES.map((d) => [d.id, buildSpace(d)]));
const failed = (checks) => checks.filter((c) => !c.pass).map((c) => c.rule);
const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);
const measured = (checks, rule) => checks.find((c) => c.rule === rule).measured;

test('S1, S2, S3 pass every rule', () => {
  for (const id of ['S1', 'S2', 'S3']) {
    const s = spaces[id];
    assert.deepEqual(failed(s.checks), [], id);
    assert.deepEqual(failed(s.support.checks), [], id);
    for (const p of s.connectionPoints) assert.deepEqual(failed(p.checks), [], p.id);
    assert.equal(s.valid, true);
  }
});

test('S4 fails exactly the intended rules', () => {
  const s = spaces.S4;
  assert.equal(s.valid, false);
  assert.deepEqual(failed(s.support.checks), ['SUPPORT_COVERAGE', 'SUPPORT_REACH', 'SUPPORT_CENTROID_ON_MASS']);
  near(measured(s.support.checks, 'SUPPORT_COVERAGE'), 21 / 63); // 3 x 7 stub under a 9 x 7 slab
  assert.deepEqual(failed(s.connectionPoints[0].checks), ['BACKING_JAMB']);
  assert.deepEqual(failed(s.connectionPoints[1].checks), ['BACKING_LINTEL']);
});

test('hand-computed measurements', () => {
  // Pedestal 9 x 7 under an 11 x 9 slab.
  near(measured(spaces.S1.support.checks, 'SUPPORT_COVERAGE'), 63 / 99);
  near(measured(spaces.S1.support.checks, 'SUPPORT_REACH'), Math.SQRT2);
  assert.equal(spaces.S1.walkableFloor.area, 80);
  // Column r 3.2 under a disc of radius 4.5 / cos(15 deg).
  const R = 4.5 / Math.cos(Math.PI / 12);
  near(measured(spaces.S2.support.checks, 'SUPPORT_COVERAGE'), (3.2 / R) ** 2);
  near(measured(spaces.S2.support.checks, 'SUPPORT_REACH'), R - 3.2);
  near(measured(spaces.S3.support.checks, 'SUPPORT_ANCHOR_PROJECTION'), 3.3);
});

test('connection point anchors are on the outer face, in world coordinates', () => {
  const [p1, , p3] = spaces.S1.connectionPoints;
  assert.deepEqual(p1.position, { x: 5.5, y: 0, z: 0 });
  assert.deepEqual(p1.normal, { x: 1, y: 0, z: 0 });
  assert.deepEqual(p3.position, { x: 2, y: 2.5, z: 4.5 });
  assert.equal(p3.thresholdElevation, 2.5);
  // S3 is yawed 90 deg: local +Z becomes world +X.
  assert.deepEqual(spaces.S3.connectionPoints[0].normal, { x: 1, y: 0, z: 0 });
  assert.deepEqual(spaces.S3.connectionPoints[0].position, { x: 4.9, y: 12, z: 0 });
});

test('every enclosing solid has real thickness and stays out of the free volume', () => {
  for (const def of SAMPLES) {
    for (const s of buildSpace(def).solids) {
      const dims = s.type === 'box' ? [s.size.x, s.size.y, s.size.z] : [s.radius * 2, s.height];
      assert.ok(Math.min(...dims) >= RULES.minShellThickness, s.id);
      assert.equal(solidIntrudes(def, s), false, s.id);
    }
  }
});

test('intrusion detector catches a solid pushed into the interior', () => {
  for (const def of [SAMPLES[0], SAMPLES[1]]) {
    const wall = buildSpace(def).solids.find((s) => s.role === 'wall');
    const pushed = { ...wall, center: { ...wall.center, x: wall.center.x - 0.1, z: wall.center.z } };
    assert.equal(solidIntrudes(def, pushed), true, def.id);
  }
});

test('off-grid placement and neighbouring openings are rejected', () => {
  const def = structuredClone(SAMPLES[0]);
  def.position.x = 0.1;
  def.connectionPoints.push({ id: 'P5', face: '+X', offset: 1.5, sill: 0, width: 1, height: 2.2 });
  const s = buildSpace(def);
  assert.deepEqual(failed(s.checks), ['SNAP_ERROR_XZ']);
  assert.deepEqual(failed(s.connectionPoints.at(-1).checks), ['SEPARATION_FROM_S1.P1']);
});

// ------------------------------------------------------------------ Task 2

const C = require('../src/connect.js');
const { PAIRS } = SAMPLES;
const pairById = Object.fromEntries(PAIRS.map((p) => [p.id, p]));
const R = (id) => C.buildPair(pairById[id]).result;
const variant = (id, mutate) => {
  const def = structuredClone(pairById[id]);
  mutate(def);
  return C.buildPair(def).result;
};
const cand = (result, type) => result.candidates.find((c) => c.type === type);
const checkOf = (c, rule) => c.checks.find((x) => x.rule === rule);

test('each hand-authored pair ends in its expected graph state', () => {
  for (const p of PAIRS) {
    const r = R(p.id);
    assert.equal(r.edge.state, p.expect.state, p.id);
    assert.equal(r.edge.connector, p.expect.connector, p.id);
  }
});

test('Pair 1: direct opening cuts both walls without losing other material', () => {
  const pair = C.buildPair(pairById.PAIR1);
  const c = pair.result.chosen;
  assert.equal(c.type, 'DIRECT_OPENING');
  assert.deepEqual(c.failed, []);
  assert.equal(pair.result.metrics.clearWidth, 2);
  assert.equal(pair.result.metrics.horizontalDistance, 0);
  assert.equal(c.geometry.solids.length, 0);
  for (const cut of c.geometry.carved) {
    const lost = C.volume(cut.original) - cut.pieces.reduce((s, p) => s + C.volume(p), 0);
    near(lost, 2 * 2.6 * 0.5, 1e-6); // width x height x wall thickness
    assert.ok(cut.pieces.length >= 3);
    for (const p of cut.pieces) assert.ok(Math.min(p.sx, p.sy, p.sz) > 0.1, p.id);
    for (const p of cut.pieces) assert.equal(C.overlaps(p, c.geometry.apertures[0], 1e-6), false);
  }
});

test('Pair 1 variant: interpenetrating walls still open when the overlap is small', () => {
  const r = variant('PAIR1', (d) => { d.spaces[1].position.x = 7.75; });
  assert.equal(r.edge.connector, 'DIRECT_OPENING');
  assert.equal(r.metrics.horizontalDistance, -0.25);
  const tooDeep = variant('PAIR1', (d) => { d.spaces[1].position.x = 7.5; });
  assert.equal(tooDeep.edge.state, 'PENDING');
  assert.ok(cand(tooDeep, 'DIRECT_OPENING').failed.includes('DIRECT_WALL_OVERLAP'));
});

test('Pair 2: corridor is four thick primitives, narrowed to fit both openings', () => {
  const r = R('PAIR2');
  const c = r.chosen;
  assert.equal(c.type, 'CORRIDOR');
  near(r.metrics.lateralOffset, 0.25, 1e-9);
  near(r.metrics.clearWidth, 1.75, 1e-9); // min(2, 2.2) minus 0.25 lateral offset
  assert.deepEqual(c.geometry.solids.map((s) => s.role).sort(), ['ceiling', 'floor', 'wall', 'wall']);
  for (const s of c.geometry.solids) assert.ok(Math.min(s.sx, s.sy, s.sz) >= 0.3 - 1e-9, s.id);
  near(c.geometry.summary.length, 6, 1e-9);
  near(checkOf(c, 'SPAN_TO_DEPTH').measured, 12);
  assert.equal(checkOf(c, 'CONNECTOR_SOLIDS_CLEAR').pass, true);
});

test('Pair 3: staircase satisfies slope, riser, tread, headroom and support', () => {
  const r = R('PAIR3');
  const c = r.chosen;
  const g = c.geometry.summary;
  assert.equal(c.type, 'STAIRCASE');
  assert.equal(g.steps, 13);
  near(g.riser, 2.5 / 13, 1e-9);
  near(g.tread, 5 / 13, 1e-9);
  near(g.slopeDeg, Math.atan(0.5) * 180 / Math.PI, 1e-6);
  assert.ok(g.slopeDeg <= C.CONFIG.stairMaxSlopeDeg);
  assert.equal(c.geometry.passage.filter((p) => p.id.startsWith('stair.headroom')).length, 13);
  near(checkOf(c, 'HEADROOM_VOLUME_CLEAR').threshold, 0);
  // Step tops climb from the lower threshold to the upper one.
  const steps = c.geometry.solids.filter((s) => /^conn\.step/.test(s.id));
  near(steps[0].cy + steps[0].sy / 2, 2.5 / 13, 1e-9);
  near(steps.at(-1).cy + steps.at(-1).sy / 2, 2.5, 1e-9);
  for (const s of c.geometry.solids) assert.ok(Math.min(s.sx, s.sy, s.sz) > 0.1, s.id);
});

test('Pair 4: rejected with exact reasons and no connector built into the walls', () => {
  const r = R('PAIR4');
  assert.equal(r.edge.state, 'PENDING');
  assert.equal(r.chosen, null);
  assert.equal(r.intended, 'STAIRCASE');
  assert.equal(r.edge.reason.rule, 'STAIR_SLOPE');
  near(r.edge.reason.measured, Math.atan2(3, 2.5) * 180 / Math.PI, 1e-3);
  assert.equal(r.edge.reason.threshold, 38);
  assert.deepEqual(r.ghost.failed, ['STAIR_SLOPE', 'STAIR_TREAD', 'HEADROOM_VOLUME_CLEAR']);
  const hit = checkOf(r.ghost, 'HEADROOM_VOLUME_CLEAR');
  assert.ok(hit.detail.includes('beam'));
  assert.ok(r.ghost.geometry.collisions.every((c) => c.b === 'beam'));
  // No other type may rescue the link (a window would not satisfy it).
  assert.equal(r.candidates.filter((c) => c.pass).length, 0);
});

test('headroom rule: a beam in the swept clearance rejects an otherwise valid stair', () => {
  const beam = (y) => (d) => { d.obstacles = [{ id: 'beam', center: { x: 7, y, z: 0 }, size: { x: 0.6, y: 0.4, z: 1.8 } }]; };
  const low = variant('PAIR3', beam(3.2));
  assert.equal(low.edge.state, 'PENDING');
  assert.deepEqual(low.ghost.failed, ['HEADROOM_VOLUME_CLEAR']);
  const high = variant('PAIR3', beam(5));
  assert.equal(high.edge.state, 'ACCEPTED');
});

test('descending flight: swapping the spaces gives a valid stair going down', () => {
  const r = variant('PAIR3', (d) => { d.spaces.reverse(); });
  assert.equal(r.edge.connector, 'STAIRCASE');
  assert.equal(r.chosen.geometry.summary.direction, 'down');
  assert.equal(r.metrics.deltaY, -2.5);
  assert.deepEqual(r.chosen.failed, []);
});

test('each mandatory rule can fail on its own and leaves the link PENDING', () => {
  const lateral = variant('PAIR2', (d) => { d.spaces[1].position.z = 0.5; });
  assert.equal(lateral.edge.state, 'PENDING');
  assert.deepEqual(lateral.ghost.failed, ['ALIGN_LATERAL']);

  const angle = variant('PAIR1', (d) => { d.spaces[1].yawDeg = 15; });
  assert.equal(angle.edge.state, 'PENDING');
  assert.ok(angle.ghost.failed.includes('ALIGN_ANGLE'));
  near(checkOf(angle.ghost, 'ALIGN_ANGLE').measured, 15, 1e-3);

  const rise = variant('PAIR3', (d) => { d.spaces[1].position = { x: 16, y: 4, z: 0 }; });
  assert.deepEqual(rise.ghost.failed, ['STAIR_FLIGHT_RISE']);

  const level = variant('PAIR1', (d) => { d.spaces[1].position.y = 0.5; });
  assert.equal(level.edge.state, 'PENDING');
  assert.equal(level.edge.reason.rule, 'STAIR_RUN');

  const narrow = variant('PAIR1', (d) => { d.spaces[0].connectionPoints[0].width = 0.8; });
  assert.equal(narrow.edge.state, 'PENDING');
  assert.ok(narrow.ghost.failed.includes('CLEAR_WIDTH'));

  const low = variant('PAIR1', (d) => { d.spaces[0].connectionPoints[0].height = 2.1; });
  assert.ok(low.ghost.failed.includes('CLEAR_HEIGHT'));

  const far = variant('PAIR2', (d) => { d.spaces[1].position.x = 22; });
  assert.deepEqual(far.ghost.failed, ['CORRIDOR_LENGTH_MAX', 'SPAN_TO_DEPTH']);
});

test('a facing portal blocked by the other space is rejected, not faked', () => {
  // B placed so its shell would sit inside A's interior.
  const r = variant('PAIR1', (d) => { d.spaces[1].position.x = 2; });
  assert.equal(r.edge.state, 'PENDING');
  assert.ok(r.candidates.every((c) => !c.pass));
});

test('results do not depend on where the pair sits in the world', () => {
  for (const id of ['PAIR2', 'PAIR3', 'PAIR4']) {
    const base = R(id);
    const turned = variant(id, (d) => {
      const cs = Math.cos(Math.PI / 2);
      const sn = Math.sin(Math.PI / 2);
      const rot = (p) => ({ x: Math.round(p.x * cs + p.z * sn), y: p.y, z: Math.round(-p.x * sn + p.z * cs) });
      // Quarter turn about Y: z of pair 2's B stays on the 0.25 lattice.
      for (const s of d.spaces) {
        const q = { x: s.position.x * cs + s.position.z * sn, y: s.position.y, z: -s.position.x * sn + s.position.z * cs };
        s.position = { x: Math.abs(q.x) < 1e-9 ? 0 : q.x, y: q.y, z: Math.abs(q.z) < 1e-9 ? 0 : q.z };
        s.yawDeg += 90;
      }
      for (const o of d.obstacles || []) {
        o.center = { ...rot(o.center), y: o.center.y };
        o.center.x = Math.round(o.center.x * 1000) / 1000;
        o.yawDeg = 90;
      }
    });
    assert.equal(turned.edge.state, base.edge.state, id);
    assert.equal(turned.edge.connector, base.edge.connector, id);
    assert.deepEqual(turned.metrics, base.metrics, id);
    for (const c of base.candidates) assert.deepEqual(cand(turned, c.type).failed, c.failed, `${id} ${c.type}`);
  }
});

test('preferences rank passing connectors: direct beats corridor, shorter beats longer', () => {
  const direct = cand(R('PAIR1'), 'DIRECT_OPENING');
  const corridor = cand(R('PAIR1'), 'CORRIDOR');
  assert.ok(direct.score > corridor.score);
  const short = variant('PAIR2', (d) => { d.spaces[1].position.x = 10; d.spaces[1].position.z = 0; });
  assert.ok(cand(short, 'CORRIDOR').pass);
  assert.ok(cand(short, 'CORRIDOR').score > cand(R('PAIR2'), 'CORRIDOR').score);
});

test('config values are labelled with units and kinds', () => {
  for (const key of Object.keys(C.CONFIG)) {
    if (key === 'typePenalty') continue;
    const info = C.PARAM_INFO.find((p) => p.key === key);
    if (info) assert.ok(info.unit && info.kind && info.provisional, key);
  }
  assert.ok(C.PARAM_INFO.every((p) => p.key in C.CONFIG));
});

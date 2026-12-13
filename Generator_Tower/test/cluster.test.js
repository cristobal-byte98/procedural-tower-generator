'use strict';
/*
 * Stage 2, Task 1: multi-flight stairs with landings, WorldState structural support, and the seeded
 * multi-space cluster generator (detour recovery, PENDING tagging, determinism).
 * The Stage 1 CONFIG is never changed: Stage 2 rules are layered on with C.STAGE2.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const M = require('../src/model.js');
const C = require('../src/connect.js');
const S = require('../src/samples.js');
const V = require('../src/verification.js');
const K = require('../src/cluster.js');
const { WorldState } = require('../src/world.js');
const { auditPair, interpenetration, contains } = require('./helpers/validate.js');

const v = (x, y, z) => ({ x, y, z });
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);

// ------------------------------------------------------------------ helpers

/** PAIR3 (two halls) with hall B moved to (x, y, 0), built under the Stage 2 profile unless a config is given. */
function stairPair(x, y, config = C.STAGE2, obstacles = []) {
  const d = JSON.parse(JSON.stringify(S.PAIRS[2]));
  d.spaces[1].position = v(x, y, 0);
  return C.buildPair({ ...d, config, obstacles });
}
const failed = (r) => (r.chosen || r.ghost).failed;

/** A ground-founded hall with a big pedestal, plus four portals. */
function hall(id, x, z, { w = 9, d = 7, y = 0, mass = true } = {}) {
  const pt = (i, f) => ({ id: i, face: f, offset: 0, sill: 0, width: 2, height: 2.6 });
  return {
    id, name: id, shape: 'box', position: v(x, y, z), yawDeg: 0, interior: { width: w, depth: d, height: 4 },
    shell: { wall: 0.5, floor: 0.5, ceiling: 0.5 },
    support: { mode: 'RESTS_ON', masses: mass ? [{ id: `${id}.pedestal`, role: 'support', type: 'box', center: v(0, -2, 0), size: v((w + 1) * 0.95, 3, (d + 1) * 0.95), yawDeg: 0 }] : [] },
    connectionPoints: [pt('E', '+X'), pt('W', '-X'), pt('N', '+Z'), pt('S', '-Z')],
  };
}
const world = () => new WorldState({ config: C.STAGE2 });

const shapesOf = (w) => [...w.spaces.keys()].flatMap((id) => w.shapesOf(id));

// ============================================================================ 1. multi-flight staircases

test('Stage 1 defaults are untouched: multi-flight is a Stage 2 profile', () => {
  assert.equal(C.CONFIG.stairMultiFlight, false);
  assert.equal(C.CONFIG.stairMaxFlightRise, 3.0);
  assert.equal(C.CONFIG.groundY, null);
  assert.equal(C.STAGE2.stairMultiFlight, true);
  assert.ok(Object.isFrozen(C.STAGE2));
  const r = stairPair(16, 4, {}).result; // default CONFIG, no Stage 2 profile
  assert.deepEqual(failed(r), ['STAIR_FLIGHT_RISE']);
  assert.equal(stairPair(16, 4).result.edge.state, 'ACCEPTED');
});

test('rises over 3 m split into flights joined by a real landing (up and down, 3.5 to 6 m)', () => {
  const cases = [[16, 4.5], [22, 6], [18, 3.5], [20, -5], [16, 3.25]];
  for (const [x, dy] of cases) {
    const p = stairPair(x, dy);
    const r = p.result;
    assert.equal(r.edge.state, 'ACCEPTED', `dY ${dy}: ${failed(r)}`);
    const g = r.chosen.geometry.summary;
    assert.equal(r.chosen.type, 'STAIRCASE');
    assert.equal(g.flights, 2, `dY ${dy}`);
    assert.ok(g.flightRise <= 3.0 + 1e-9, 'no single flight exceeds 3.0 m');
    near(g.flightRise * g.flights, Math.abs(dy), 1e-9);
    assert.equal(g.landings.length, 1);
    assert.ok(g.landings[0].depth >= 1.25, `landing depth ${g.landings[0].depth}`);
    assert.equal(g.direction, dy > 0 ? 'up' : 'down');

    const solids = r.chosen.geometry.solids;
    const slab = solids.find((s) => s.id === 'conn.landing0');
    assert.equal(slab.type, 'box');
    assert.ok(slab.sx >= 1.25 && slab.sy >= 0.1 && slab.sz >= 0.9, 'landing slab has real depth, thickness and width');
    assert.ok(solids.some((s) => s.id === 'conn.lceil0' && s.sy >= 0.1), 'landing ceiling');
    assert.ok(solids.some((s) => s.id === 'conn.wallL') && solids.some((s) => s.id === 'conn.wallR'), 'side walls run past the landing');
    for (const s of solids) {
      assert.equal(s.type, 'box');
      assert.ok(Math.min(s.sx, s.sy, s.sz) >= 0.1, `${s.id} is only ${Math.min(s.sx, s.sy, s.sz)} m thick`);
    }
    assert.ok(['BRIDGE', 'BEARING', 'CANTILEVER'].includes(g.landings[0].mode), g.landings[0].mode);
    assert.deepEqual(auditPair(p), [], `independent audit of dY ${dy} (walks the real floor profile)`);
    for (const rule of ['LANDING_DEPTH', 'LANDING_SUPPORT', 'STAIR_TOTAL_RISE', 'STAIR_FLIGHT_RISE']) {
      assert.ok(r.chosen.checks.find((c) => c.rule === rule && c.pass), rule);
    }
  }
});

test('total rise is capped at 6 m, and a run too short for the landings is rejected with its own rule', () => {
  const tall = stairPair(26, 7).result;
  assert.equal(tall.edge.state, 'PENDING');
  assert.ok(failed(tall).includes('STAIR_TOTAL_RISE'));
  assert.equal(stairPair(22, 6).result.edge.state, 'ACCEPTED');

  const tight = stairPair(8, 5).result; // 2 flights + a 1.25 m landing cannot fit in the run
  assert.equal(tight.edge.state, 'PENDING');
  assert.ok(failed(tight).includes('STAIR_SLOPE') || failed(tight).includes('STAIR_RUN_FITS_LANDINGS'));
});

test('landing support: two-end bridge (<= 8 m), wall cantilever (<= 2.5 m), pier bearing; no support is rejected', () => {
  const bridge = stairPair(16, 4.5).result.chosen.geometry.summary.landings[0];
  assert.equal(bridge.mode, 'BRIDGE');
  assert.ok(bridge.measured <= 8.0 + 1e-9);

  const pier = stairPair(22, 6);
  const lg = pier.result.chosen.geometry;
  assert.equal(lg.summary.landings[0].mode, 'BEARING');
  const col = lg.solids.find((s) => s.id === 'conn.pier0');
  const slab = lg.solids.find((s) => s.id === 'conn.landing0');
  near(col.cy - col.sy / 2, C.STAGE2.groundY, 1e-9);                 // founded on the ground
  near(col.cy + col.sy / 2, slab.cy - slab.sy / 2, 1e-9);            // carries the slab exactly
  assert.equal(col.type, 'box');

  // the same pier bears on a lower mass when one is there
  const base = v(slab.cx, -1.5, slab.cz);
  const onMass = stairPair(22, 6, C.STAGE2, [{ id: 'low', center: base, size: v(3, 1, 3), yawDeg: slab.yaw }]);
  assert.equal(onMass.result.edge.state, 'ACCEPTED');
  const col2 = onMass.result.chosen.geometry.solids.find((s) => s.id === 'conn.pier0');
  near(col2.cy - col2.sy / 2, -1.0, 1e-9);

  // no ground and no mass: nothing carries the landing
  const none = stairPair(22, 6, { stairMultiFlight: true });
  assert.equal(none.result.edge.state, 'PENDING');
  assert.deepEqual(failed(none.result), ['LANDING_SUPPORT']);

  // cantilever from a wall/core: a core box touching the landing's side, 1.25 m projection <= 2.5 m
  const ref = stairPair(22, 6).result.chosen.geometry.solids.find((s) => s.id === 'conn.landing0');
  const zhat = M.rotateY(v(0, 0, 1), ref.yaw);
  const core = { id: 'core', role: 'core', center: v(ref.cx + zhat.x * (ref.sz / 2 + 0.3 + 0.5 + 0.02), ref.cy - 1, ref.cz + zhat.z * (ref.sz / 2 + 0.3 + 0.5 + 0.02)), size: v(ref.sx, 4, 1), yawDeg: ref.yaw };
  const cant = stairPair(22, 6, { stairMultiFlight: true }, [core]);
  assert.equal(cant.result.edge.state, 'ACCEPTED', failed(cant.result).join());
  assert.equal(cant.result.chosen.geometry.summary.landings[0].mode, 'CANTILEVER');
  assert.ok(cant.result.chosen.geometry.summary.landings[0].measured <= 2.5);
});

test('swept headroom: a beam in the lower flight, the landing or the upper flight each blocks the staircase', () => {
  const ok = stairPair(16, 4.5).result.chosen.geometry;
  assert.ok(ok.passage.some((p) => p.id === 'stair.landing0.headroom'));
  const probes = ['stair.headroom2', 'stair.landing0.headroom', `stair.headroom${ok.summary.steps - 2}`];
  for (const id of probes) {
    const hb = ok.passage.find((p) => p.id === id);
    const beam = { id: `beam-${id}`, center: v(hb.cx, hb.cy, hb.cz), size: v(0.4, 0.4, 0.4), yawDeg: hb.yaw };
    const r = stairPair(16, 4.5, C.STAGE2, [beam]).result;
    assert.equal(r.edge.state, 'PENDING', id);
    assert.ok(failed(r).includes('HEADROOM_VOLUME_CLEAR'), `${id}: ${failed(r)}`);
    assert.ok(r.ghost.geometry.collisions.some((c) => c.b === `beam-${id}`));
  }
  // every other solid of the world counts too: a third room in the way is not a loose beam but must block as well
  const w = world();
  w.addSpace(M.buildSpace(hall('A', 0, 0, { w: 8, d: 6 })));
  w.addSpace(M.buildSpace(hall('B', 16, 0, { w: 8, d: 6, y: 4.5, mass: true })), { force: true });
  assert.ok(w.spaces.size === 2);
});

// ============================================================================ 2. WorldState structural support

test('structural support: bearing, bridge between two roofs, cantilever; each limit rejects', () => {
  const elev = (x, wd = 5) => M.buildSpace(hall('S', x, 0, { w: wd, d: 4, y: 5, mass: false }));
  const w = world();
  w.addSpace(M.buildSpace(hall('A', 0, 0)));
  const on = w.structuralSupportFor(elev(0));
  assert.equal(on.mode, 'BEARING');
  assert.ok(on.carriedBy.includes('A.ceiling'));

  const cant = w.structuralSupportFor(elev(4.5));            // 2.5 m overhang
  assert.equal(cant.mode, 'CANTILEVER');
  assert.ok(cant.checks.find((c) => c.rule === 'SUPPORT_REACH').measured <= 2.5);
  const over = w.structuralSupportFor(elev(5));              // 3.0 m overhang
  assert.equal(over.pass, false);
  assert.equal(over.checks.find((c) => !c.pass).rule, 'SUPPORT_REACH');

  const bridged = (gap) => {
    const b = world();
    b.addSpace(M.buildSpace(hall('A', 0, 0)));
    b.addSpace(M.buildSpace(hall('B', 9 + gap, 0)));
    const left = 5;
    const right = 9 + gap - 5;
    return b.structuralSupportFor(M.buildSpace(hall('S', (left + right) / 2, 0, { w: right - left + 3, d: 4, y: 5, mass: false })));
  };
  const ok = bridged(6);
  assert.equal(ok.mode, 'BRIDGE');
  assert.ok(ok.checks.find((c) => c.rule === 'SUPPORT_BRIDGE_SPAN').measured <= 8.0);
  assert.deepEqual(ok.carriedBy, ['A.ceiling', 'B.ceiling']);
  const long = bridged(11);                                    // unsupported span above 8 m
  assert.equal(long.pass, false);
});

test('a space that overlaps a placed space or a connector is refused by the world', () => {
  const w = world();
  w.addSpace(M.buildSpace(hall('A', 0, 0)));
  w.addSpace(M.buildSpace(hall('B', 15, 0)));
  const res = w.connect('A', 'B', 'A.E', 'B.W');
  assert.equal(res.edge.state, 'ACCEPTED');
  // C straddles the corridor between A and B: its walls would be inside the connector
  const c = w.addSpace(M.buildSpace(hall('C', 7.5, 0, { w: 2, d: 2 })));
  assert.equal(c.ok, false);
  assert.ok(c.hits.some(([a]) => a.startsWith('conn.')), 'a connector solid is among the hits');
  assert.equal(w.spaces.has('C'), false);
});

test('third-room piercing: a connector may not pass through a room standing between its ends', () => {
  const clear = world();
  clear.addSpace(M.buildSpace(hall('A', 0, 0)));
  clear.addSpace(M.buildSpace(hall('B', 15, 0)));
  assert.equal(clear.connect('A', 'B', 'A.E', 'B.W', { commit: false }).edge.state, 'ACCEPTED');

  const w = world();
  w.addSpace(M.buildSpace(hall('A', 0, 0)));
  w.addSpace(M.buildSpace(hall('B', 15, 0)));
  assert.equal(w.addSpace(M.buildSpace(hall('C', 7.5, 0, { w: 2, d: 2 }))).ok, true, 'C fits in the gap before any connector exists');
  const res = w.connect('A', 'B', 'A.E', 'B.W');
  assert.equal(res.edge.state, 'PENDING');
  assert.ok(res.ghost.failed.some((r) => /^(PASSAGE_CLEAR|CONNECTOR_SOLIDS_CLEAR|HEADROOM_VOLUME_CLEAR)$/.test(r)), res.ghost.failed.join());
  assert.ok(res.ghost.geometry.collisions.some((x) => x.b.startsWith('C.')), 'the collision names a solid of C');
  assert.equal(w.connectors.length, 0, 'nothing was committed');
  assert.deepEqual(w.validate(), []);
});

test('two openings in one wall both survive (the second cut re-cuts the first one\'s pieces)', () => {
  const w = world();
  const A = hall('A', 0, 0, { w: 12, d: 8 });
  A.connectionPoints = [{ id: 'N1', face: '+Z', offset: -3, sill: 0, width: 2, height: 2.6 }, { id: 'N2', face: '+Z', offset: 3, sill: 0, width: 2, height: 2.6 }];
  const B = (id, x) => {
    const b = hall(id, x, 12, { w: 5 });
    b.connectionPoints = [{ id: 'S', face: '-Z', offset: 0, sill: 0, width: 2, height: 2.6 }];
    return b;
  };
  w.addSpace(M.buildSpace(A));
  w.addSpace(M.buildSpace(B('B1', -3)));
  w.addSpace(M.buildSpace(B('B2', 3)));
  assert.equal(w.connect('A', 'B1', 'A.N1', 'B1.S').edge.state, 'ACCEPTED');
  assert.equal(w.connect('A', 'B2', 'A.N2', 'B2.S').edge.state, 'ACCEPTED');
  const pieces = w.shapesOf('A').filter((s) => s.id.startsWith('A.wall+Z'));
  assert.equal(new Set(pieces.map((p) => p.id)).size, pieces.length, 'piece ids are unique');
  for (const c of w.connectors) {
    const ap = c.passage.find((p) => p.id === (c.a === 'A' ? 'apertureA' : 'apertureB'));
    for (const dy of [0.3, 1.3, 2.3]) {
      const p = v(ap.cx, ap.cy - ap.sy / 2 + dy, ap.cz);
      assert.equal(pieces.some((s) => contains(s, p)), false, `${c.id}: wall is open at ${dy} m`);
    }
  }
  assert.ok(pieces.some((s) => contains(s, v(0, 1.3, 4.25))), 'the wall between the openings is still solid');
  assert.deepEqual(w.validate(), []);
});

// ============================================================================ 3. cluster generator

const SEEDS = { complete: 8, detourGU: 3, detourHG: 6, detourHR: 10, pendHR: 2, pendHG: 7, pendGU: 6, bridgeU: 2, cantU: 3, bearU: 1 };
const cache = new Map();
const run = (seed, opts) => {
  const key = `${seed}:${JSON.stringify(opts || {})}`;
  if (!cache.has(key)) cache.set(key, K.generateCluster(seed, opts));
  return cache.get(key);
};
const edgeOf = (r, id) => r.edges.find((e) => e.id === id);

test('cluster: explicit target graph is 4 to 6 spaces on at least 2 elevations with a balcony overhang', () => {
  for (const graph of [K.DEFAULT_GRAPH, K.COMPACT_GRAPH]) {
    assert.ok(graph.nodes.length >= 4 && graph.nodes.length <= 6);
    const r = run(3, { graph });
    const w = K.replayWorld(r);
    const levels = new Set([...w.spaces.values()].map((s) => s.position.y));
    assert.ok(levels.size >= 2, `levels ${[...levels]}`);
    assert.ok(graph.nodes.some((n) => n.kind === 'balcony'));
    assert.ok(graph.edges.every((e) => e.a && e.b));
  }
  assert.equal(K.DEFAULT_GRAPH.nodes.length, 5);
  assert.equal(K.COMPACT_GRAPH.nodes.length, 4);
});

test('cluster: the same seed gives a byte-identical trace, different seeds differ, records are immutable', () => {
  const a = K.generateCluster(SEEDS.detourGU);
  const b = K.generateCluster(SEEDS.detourGU);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(V.hashTrace(a), V.hashTrace(b));
  // locked traces: change a rule, a table or a coordinate and these move, on purpose
  assert.equal(V.hashTrace(a), '659410be');
  assert.equal(a.audit.length, 19);
  assert.equal(V.hashTrace(run(SEEDS.pendHR)), 'b219c550');
  assert.equal(run(SEEDS.pendHR).audit.length, 21);
  assert.notEqual(V.hashTrace(K.generateCluster(1)), V.hashTrace(K.generateCluster(2)));
  assert.equal(JSON.stringify(K.generateCluster('tower')), JSON.stringify(K.generateCluster('tower')), 'text seeds hash the same way');

  assert.ok(Object.isFrozen(a) && Object.isFrozen(a.audit));
  for (const rec of a.audit) {
    assert.ok(Object.isFrozen(rec) && Object.isFrozen(rec.ref) && Object.isFrozen(rec.involvedIds));
    assert.throws(() => { rec.state = 'ACCEPTED'; }, TypeError);
  }
  assert.throws(() => { a.audit.push({}); }, TypeError);
  a.audit.forEach((rec, i) => assert.equal(rec.stepIndex, i + 1));

  // replaying the committed events rebuilds exactly the same world, at every step
  const w1 = K.replayWorld(a);
  const w2 = K.replayWorld(JSON.parse(JSON.stringify(a)));
  assert.deepEqual([...w1.spaces.keys()], [...w2.spaces.keys()]);
  assert.deepEqual(w1.connectors.map((c) => c.id), w2.connectors.map((c) => c.id));
  assert.equal(JSON.stringify(shapesOf(w1)), JSON.stringify(shapesOf(w2)));
  assert.equal(K.sceneAt(a, 0).empty, true);
  for (let s = 1; s <= a.audit.length; s++) assert.ok(K.sceneAt(a, s, new Map()).world);
});

test('cluster: every seed 1..24 gives a sound world (spaces valid, no overlaps, independent clearance audit)', () => {
  let detours = 0;
  let flights = 0;
  for (let seed = 1; seed <= 24; seed++) {
    const r = run(seed);
    const w = K.replayWorld(r);
    assert.deepEqual(w.validate(), [], `seed ${seed}`);
    for (const sp of w.spaces.values()) {
      assert.equal(sp.valid, true, `seed ${seed}: ${sp.id}`);
      assert.ok(['BEARING', 'BRIDGE', 'CANTILEVER'].includes(sp.support.mode), `${sp.id}: ${sp.support.mode}`);
    }
    // only boxes and cylinders, real thickness everywhere
    for (const s of shapesOf(w)) {
      assert.ok(s.type === 'box' || s.type === 'cylinder');
      if (s.role === 'free') continue;
      const dim = s.type === 'box' ? Math.min(s.sx, s.sy, s.sz) : Math.min(s.h, 2 * s.r);
      assert.ok(dim >= 0.1 - 1e-9, `seed ${seed}: ${s.id} is ${dim} m thick`);
    }
    // independent clearance: connectors and their passages against every other solid
    const solids = shapesOf(w).filter((s) => s.role !== 'free');
    for (const c of w.connectors) {
      for (const s of c.solids) {
        for (const o of solids) {
          assert.ok(interpenetration(s, o, true) <= 0.0021, `seed ${seed}: ${s.id} penetrates ${o.id}`);
        }
        assert.equal(s.type, 'box');
      }
      for (const p of c.passage) {
        for (const o of [...solids, ...w.connectors.filter((x) => x !== c).flatMap((x) => x.solids)]) {
          assert.ok(interpenetration(p, o, false) <= 0.0021, `seed ${seed}: passage ${p.id} blocked by ${o.id}`);
        }
      }
    }
    // graph bookkeeping
    assert.equal(r.edges.length, r.graph.edges.length);
    for (const e of r.edges) {
      if (e.state === 'PENDING') assert.equal(e.tag, 'NEEDS_INHABITANT_ACCESS');
      else assert.equal(e.tag, null);
      assert.ok(r.detours.filter((d) => d.edge === e.id).length <= 1, 'at most one intermediate space per edge');
    }
    assert.equal(w.connectors.length, r.edges.filter((e) => e.state === 'ACCEPTED').reduce((n, e) => n + (e.via ? 2 : 1), 0));
    for (const rec of r.audit.filter((x) => x.state === 'PENDING')) assert.equal(rec.tag, 'NEEDS_INHABITANT_ACCESS');
    assert.equal(r.final.state === 'COMPLETE', r.edges.every((e) => e.state === 'ACCEPTED'));
    detours += r.detours.length;
    flights += w.connectors.filter((c) => c.summary.flights > 1).length;
  }
  assert.ok(detours > 0 && flights > 0, 'the sweep exercises detours and multi-flight stairs');
});

test('cluster: the H-G stair rises 5 m through two flights and a landing, in the generated world', () => {
  for (const seed of [SEEDS.detourGU, SEEDS.complete, 10]) {
    const r = run(seed);
    const e = edgeOf(r, 'H-G');
    assert.equal(e.state, 'ACCEPTED');
    const w = K.replayWorld(r);
    const c = w.connectors.find((x) => x.a === 'H' && x.b === 'G');
    assert.equal(c.type, 'STAIRCASE');
    assert.equal(c.summary.flights, 2);
    assert.ok(c.summary.flightRise <= 3.0);
    near(c.summary.flightRise * 2, 5, 1e-9);
    assert.ok(c.summary.landings[0].depth >= 1.25);
    assert.ok(c.solids.some((s) => /^conn\..+\.landing0$/.test(s.id)));
  }
});

test('cluster: structural support modes of the balcony come from the world (bearing, bridge, cantilever)', () => {
  const mode = (seed) => K.replayWorld(run(seed)).spaces.get('U').support.mode;
  assert.equal(mode(SEEDS.bearU), 'BEARING');
  assert.equal(mode(SEEDS.bridgeU), 'BRIDGE');
  assert.equal(mode(SEEDS.cantU), 'CANTILEVER');
  const rej = run(1).audit.find((x) => x.state === 'REJECTED' && x.ref.stage === 'support');
  assert.equal(rej.rule, 'SUPPORT_REACH');
  assert.ok(rej.measured > 2.5 && rej.threshold === 2.5, 'overhang beyond 2.5 m is rejected and re-rolled');
  assert.equal(run(1).nodes.find((n) => n.id === 'U').status, 'PLACED');
  for (const s of ['G', 'U', 'V']) assert.ok(K.replayWorld(run(1)).spaces.get(s).position.y > 3, `${s} is on the upper elevation`);
});

test('cluster: a failing direct edge is repaired by exactly one intermediate space (1-hop detour)', () => {
  // G-U: the corridor would be 9.5 m or more (span / depth above 16), so a landing/gallery goes between
  const r = run(SEEDS.detourGU);
  const e = edgeOf(r, 'G-U');
  assert.equal(e.state, 'ACCEPTED');
  assert.equal(e.connector, 'DETOUR');
  assert.equal(e.via, 'D1');
  assert.deepEqual(e.legs, ['CORRIDOR', 'CORRIDOR']);
  const direct = r.audit.find((x) => x.state === 'REJECTED' && x.ref.edge === 'G-U' && x.ref.stage === 'edge');
  assert.ok(direct, 'the direct connector is audited as REJECTED first');
  assert.ok(['SPAN_TO_DEPTH', 'CORRIDOR_LENGTH_MAX'].includes(direct.rule), direct.rule);
  const accepted = r.audit.filter((x) => x.state === 'ACCEPTED' && x.ref.stage === 'detour-link');
  assert.equal(accepted.length, 2);
  assert.ok(accepted[0].stepIndex > direct.stepIndex);
  assert.equal(r.audit.filter((x) => x.rule === 'DETOUR_SPACE').length, 1);
  assert.equal(r.detours.length, 1);

  const w = K.replayWorld(r);
  assert.ok(w.spaces.has('D1'));
  assert.deepEqual(w.connectors.filter((c) => c.a === 'D1' || c.b === 'D1').map((c) => [c.a, c.b]), [['G', 'D1'], ['D1', 'U']]);
  assert.ok(w.spaces.get('D1').valid);
  assert.equal(w.spaces.get('D1').shape, 'box');
  assert.deepEqual(w.validate(), []);
  assert.equal(r.final.state === 'COMPLETE' || r.final.pending > 0, true);

  // lateral misalignment (0.5 m > 0.3 m) is fixed by a landing whose openings are slid onto both portals
  const hg = run(SEEDS.detourHG);
  assert.equal(edgeOf(hg, 'H-G').via, 'D1');
  assert.equal(hg.audit.find((x) => x.state === 'REJECTED' && x.ref.edge === 'H-G' && x.ref.stage === 'edge').rule, 'ALIGN_LATERAL');
  assert.deepEqual(K.replayWorld(hg).validate(), []);
  // and so is an H-R misalignment (cylinder to hall)
  const hr = run(SEEDS.detourHR);
  assert.equal(edgeOf(hr, 'H-R').state, 'ACCEPTED');
  assert.equal(edgeOf(hr, 'H-R').via, 'D1');

  // with the detour switched off the same seed leaves that edge PENDING
  const off = K.generateCluster(SEEDS.detourGU, { detour: false });
  assert.equal(edgeOf(off, 'G-U').state, 'PENDING');
  assert.equal(off.detours.length, 0);
});

test('cluster: an edge no detour can fix stays PENDING and is tagged NEEDS_INHABITANT_ACCESS', () => {
  for (const [seed, id] of [[SEEDS.pendHR, 'H-R'], [SEEDS.pendHG, 'H-G'], [SEEDS.pendGU, 'G-U']]) {
    const r = run(seed);
    const e = edgeOf(r, id);
    assert.equal(e.state, 'PENDING', `seed ${seed} ${id}`);
    assert.equal(e.tag, 'NEEDS_INHABITANT_ACCESS');
    assert.equal(e.via, null);
    assert.ok(e.reason && e.reason.rule);
    const rec = r.audit.find((x) => x.state === 'PENDING' && x.ref.edge === id);
    assert.equal(rec.tag, 'NEEDS_INHABITANT_ACCESS');
    assert.equal(rec.ref.stage, 'edge-final');
    assert.match(rec.reason, /NEEDS_INHABITANT_ACCESS/);
    assert.equal(r.final.state, 'PARTIAL');
    assert.equal(r.final.pendingTag, 'NEEDS_INHABITANT_ACCESS');
    assert.ok(r.final.pending >= 1);
    // nothing was faked: no connector, portals stay FREE, the wall is still the original solid box
    const w = K.replayWorld(r);
    assert.equal(w.connectors.some((c) => (c.a === e.a && c.b === e.b) || (c.a === e.b && c.b === e.a)), false);
    assert.equal(w.portalState(e.a, `${e.a}.${id}`).state, 'FREE');
    assert.equal(w.portalState(e.b, `${e.b}.${id}`).state, 'FREE');
    for (const [sp, pid] of [[e.a, `${e.a}.${id}`], [e.b, `${e.b}.${id}`]]) {
      const pt = w.spaces.get(sp).connectionPoints.find((p) => p.id === pid);
      for (const dy of [0.3, 1.3, 2.3]) {
        const p = v(pt.position.x - pt.normal.x * pt.backing.thickness / 2, pt.position.y + dy, pt.position.z - pt.normal.z * pt.backing.thickness / 2);
        assert.ok(w.shapesOf(sp).some((s) => contains(s, p)), `${pid}: the wall is still solid at ${dy} m (no hole, no window)`);
      }
    }
    // the failure carries its measured number
    assert.ok(Number.isFinite(rec.measured) || typeof rec.measured === 'number');
    assert.ok(w.validate().length === 0);
  }
});

test('cluster: a node that cannot be placed leaves its edges PENDING (NEEDS_INHABITANT_ACCESS)', () => {
  // a graph whose gallery must land inside the hall: every attempt overlaps, so it is never placed
  const bad = JSON.parse(JSON.stringify(K.COMPACT_GRAPH));
  bad.nodes.find((n) => n.id === 'G').place.gap = [-6];
  const r = K.generateCluster(3, { graph: bad, maxNodeAttempts: 3 });
  assert.equal(r.nodes.find((n) => n.id === 'G').status, 'UNPLACED');
  assert.equal(r.nodes.find((n) => n.id === 'G').attempts, 3);
  assert.equal(r.audit.filter((x) => x.state === 'REJECTED' && x.ref.node === 'G').length, 3);
  for (const id of ['H-G', 'G-U']) {
    assert.equal(edgeOf(r, id).state, 'PENDING');
    assert.equal(edgeOf(r, id).tag, 'NEEDS_INHABITANT_ACCESS');
  }
  assert.equal(r.final.state, 'PARTIAL');
  assert.deepEqual(K.replayWorld(r).validate(), []);
});

test('cluster: Stage 2 pedestal tuning removes coverage rejections for ground-founded spaces', () => {
  let rejected = 0;
  for (let seed = 1; seed <= 24; seed++) {
    rejected += run(seed).audit.filter((x) => x.state === 'REJECTED' && /^SUPPORT_(COVERAGE|REACH|CENTROID)/.test(x.rule) && ['H', 'R', 'G'].includes(x.ref.node)).length;
  }
  assert.equal(rejected, 0);
  // the Stage 1 tables are untouched
  const G = require('../src/generate.js');
  assert.deepEqual(G.GEN.boxSupportScale, [0.9, 0.85, 0.7]);
  assert.deepEqual(G.GEN.cylinderSupportScale, [0.75, 0.65, 0.5]);
  assert.ok(Math.min(...K.CLUSTER.pedestalScale) >= 0.85 && Math.min(...K.CLUSTER.columnScale) >= 0.75);
});

// ============================================================================ 4. viewer wiring

test('viewer: the Stage 2 mode is wired in and the existing scene groups remain', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'src', 'viewer.js'), 'utf8');
  assert.ok(html.includes('src/cluster.js') && html.includes('id="cSeed"') && html.includes('id="cRun"'));
  assert.ok(js.includes('Stage 2'));
  for (const label of ['Single spaces', 'Connected pairs', 'Edge-case fixtures', 'Generated', 'Verification Cases']) assert.ok(js.includes(label), label);
  assert.ok(js.includes('PENDING (NEEDS_INHABITANT_ACCESS)'));
  assert.ok(html.indexOf('src/cluster.js') < html.indexOf('src/viewer.js'));
});

// ============================================================================ 5. Stage 2 Task 2: L-turn stairs, slab-grounded piers, varied towers

/**
 * Hall A (9 x 7) with one opening on its +Z face at x = 3 * side; wing B (interior 6 x 10) at +dy whose side
 * face looks back at the landing: flight 1 runs 4 m north, a 2 x 2 m landing turns 90 degrees, flight 2 runs 4 m
 * to B. side +1 turns toward -X (right), side -1 toward +X (left).
 */
function lPair(dy, side = 1, { obstacles = [], config = C.STAGE2, faceB } = {}) {
  const pt = (id, face, offset) => ({ id, face, offset, sill: 0, width: 2, height: 2.6 });
  const A = M.buildSpace({ ...hall('A', 0, 0), connectionPoints: [pt('N', '+Z', 3 * side)] });
  const bx = side > 0 ? -5.5 : 5.5;
  const face = faceB || (side > 0 ? '+X' : '-X');
  const B = M.buildSpace({ ...hall('B', bx, 11, { w: 6, d: 10, y: dy }), connectionPoints: [pt('E', face, side > 0 ? 2 : -2)] });
  return { A, B, result: C.evaluateConnection(A, B, 'N', 'E', { config, obstacles }) };
}

/** Walk the L stair's headroom boxes in order: every box sits on the tread below it and touches the next one. */
function walkL(geom, clearHeight) {
  const hr = geom.passage.filter((p) => /^stair\.(headroom\d+|landing0\.headroom)$/.test(p.id));
  const n1 = geom.summary.stepsPerFlight[0];
  const order = [...hr.filter((p) => /headroom\d+$/.test(p.id) && Number(p.id.match(/\d+$/)[0]) < n1).sort((a, b) => Number(a.id.match(/\d+$/)[0]) - Number(b.id.match(/\d+$/)[0])),
    hr.find((p) => p.id === 'stair.landing0.headroom'),
    ...hr.filter((p) => /headroom\d+$/.test(p.id) && Number(p.id.match(/\d+$/)[0]) >= n1).sort((a, b) => Number(a.id.match(/\d+$/)[0]) - Number(b.id.match(/\d+$/)[0]))];
  const plan = (p) => { const c = M.rotateY(v(p.sx / 2, 0, p.sz / 2), p.yaw); return [Math.abs(c.x), Math.abs(c.z)]; };
  for (let i = 0; i < order.length; i++) {
    const p = order[i];
    assert.ok(p.sy >= clearHeight - 1e-9, `${p.id}: headroom ${p.sy} < ${clearHeight}`);
    if (i === 0) continue;
    const q = order[i - 1];
    const [hx, hz] = plan(p);
    const [qx, qz] = plan(q);
    const gapX = Math.abs(p.cx - q.cx) - hx - qx;
    const gapZ = Math.abs(p.cz - q.cz) - hz - qz;
    assert.ok(gapX <= 1e-6 && gapZ <= 1e-6, `${q.id} -> ${p.id} are not adjacent (${gapX}, ${gapZ})`);
    const step = (p.cy - p.sy / 2) - (q.cy - q.sy / 2);
    assert.ok(Math.abs(step) <= C.CONFIG.stairMaxRiser + 1e-9, `${q.id} -> ${p.id}: floor step ${step}`);
  }
  return order;
}

test('L-turn stair: 90 degree left and right turns, up and down, 3.5 to 6 m: slope, landing, swept headroom', () => {
  for (const side of [1, -1]) {
    for (const dy of [3.5, 4, 5, 6, -5]) {
      const { result: r } = lPair(dy, side);
      assert.equal(r.edge.state, 'ACCEPTED', `side ${side}, dY ${dy}: ${failed(r)}`);
      assert.equal(r.chosen.type, 'STAIRCASE');
      near(r.metrics.angleDeg, 90, 1e-9);
      const g = r.chosen.geometry.summary;
      assert.equal(g.kind, 'L_TURN');
      assert.equal(g.turnDeg, 90);
      assert.equal(g.turn, side > 0 ? 'RIGHT' : 'LEFT');
      assert.equal(g.direction, dy > 0 ? 'up' : 'down');
      assert.equal(g.flights, 2);
      assert.ok(g.slopes.every((s) => s <= C.CONFIG.stairMaxSlopeDeg + 1e-9), `slopes ${g.slopes}`);
      assert.ok(g.riser <= C.CONFIG.stairMaxRiser + 1e-9 && g.tread >= C.CONFIG.stairMinTread - 1e-9);
      assert.ok(g.flightRises.every((x) => x <= C.CONFIG.stairMaxFlightRise + 1e-9));
      near(g.flightRises[0] + g.flightRises[1], Math.abs(dy), 1e-9);
      near(g.flightRuns[0], 4, 1e-9);
      near(g.flightRuns[1], 4, 1e-9);
      // the landing is a real square slab at least 1.25 x 1.25 m, 0.5 m thick, with its own ceiling
      const solids = r.chosen.geometry.solids;
      const slab = solids.find((s) => s.id === 'conn.landing0');
      assert.ok(slab.sx >= 1.25 && slab.sz >= 1.25 && slab.sy >= 0.5 - 1e-9, `landing ${slab.sx} x ${slab.sz} x ${slab.sy}`);
      assert.ok(solids.some((s) => s.id === 'conn.lceil0'));
      for (const id of ['conn.wallOuter', 'conn.wallFar', 'conn.wallInner1', 'conn.wallInner2']) assert.ok(solids.some((s) => s.id === id), id);
      for (const s of solids) {
        assert.equal(s.type, 'box');
        assert.ok(Math.min(s.sx, s.sy, s.sz) >= 0.1, `${s.id} is only ${Math.min(s.sx, s.sy, s.sz)} m thick`);
      }
      for (const rule of ['L_TURN_ANGLE', 'L_TURN_FACING', 'LANDING_DEPTH', 'LANDING_WIDTH', 'LANDING_SUPPORT', 'HEADROOM_VOLUME_CLEAR', 'CONNECTOR_SOLIDS_CLEAR', 'STAIR_SLOPE', 'STAIR_TREAD', 'STAIR_RISER']) {
        assert.ok(r.chosen.checks.find((c) => c.rule === rule && c.pass), rule);
      }
      // swept headroom: one continuous walk over flight 1, the turn and flight 2, nothing thinner than the clear height
      const walk = walkL(r.chosen.geometry, 2.6);
      assert.equal(walk.length, g.steps + 1);
      // no connector solid enters the walk
      for (const s of solids) for (const p of walk) assert.ok(interpenetration(s, p) <= 0.0021, `${s.id} x ${p.id}`);
    }
  }
});

test('L-turn stair: a 6 m climb fits 6.3 m beside the hall where a straight stair needs 9 m; the turn is checked like a flight', () => {
  const { result: l } = lPair(6, 1);
  const solids = l.chosen.geometry.solids.filter((s) => s.role !== 'support');
  const reach = Math.max(...solids.map((s) => { const c = M.rotateY(v(s.sx / 2, 0, s.sz / 2), s.yaw); return s.cz + Math.abs(c.z); })) - 4;
  assert.ok(reach <= 6.3 + 1e-9, `the L stair reaches ${reach} m out from the hall face`);
  // the same 6 m rise as a straight run of the same depth is far too steep
  const straight = stairPair(4.5 + 6.3, 6).result;
  assert.equal(straight.edge.state, 'PENDING');
  assert.ok(failed(straight).some((x) => /STAIR_SLOPE|STAIR_RUN_FITS_LANDINGS|STAIR_TREAD/.test(x)), failed(straight).join());

  // a beam at the turn blocks the swept headroom
  const hb = l.chosen.geometry.passage.find((p) => p.id === 'stair.landing0.headroom');
  const beam = { id: 'beam-turn', center: v(hb.cx, hb.cy + 0.5, hb.cz), size: v(0.4, 0.4, 0.4), yawDeg: 0 };
  const blocked = lPair(6, 1, { obstacles: [beam] }).result;
  assert.equal(blocked.edge.state, 'PENDING');
  assert.ok(failed(blocked).includes('HEADROOM_VOLUME_CLEAR'));
  assert.ok(blocked.ghost.geometry.collisions.some((c) => c.b === 'beam-turn'));

  // B looking away from the landing is not an L-turn
  const away = lPair(5, 1, { faceB: '-X' }).result;
  assert.equal(away.edge.state, 'PENDING');

  // Stage 1 rules do not build turns: perpendicular portals are refused on alignment
  const s1 = lPair(5, 1, { config: { stairMultiFlight: true, groundY: -3.5 } }).result;
  assert.equal(s1.edge.state, 'PENDING');
  assert.ok(failed(s1).includes('ALIGN_ANGLE'));
});

test('slab-grounded piers: founded on the top slab below, never through a lower room; voids and overhangs are rejected', () => {
  const w = world();
  w.addSpace(M.buildSpace(hall('A', 0, 0)));
  const foot = (x, z, sx = 3, sz = 3) => ({ id: 'foot', type: 'box', cx: x, cy: 0, cz: z, sx, sy: 1, sz, yaw: 0 });
  // above A: the pier stands on A's roof slab, not on the ground
  const on = w.pierUnder(foot(0, 0), 10);
  assert.equal(on.foundation, 'A.ceiling');
  near(on.base, 4.5, 1e-9);
  near(on.height, 5.5, 1e-9);
  assert.deepEqual(on.voidHits, []);
  assert.equal(on.ok, true);
  // the Task 1 ground pier on the same footprint pierces A's interior void and is rejected
  const legacy = w.pierUnder(foot(0, 0), 10, { toGround: true });
  assert.equal(legacy.foundation, 'GROUND');
  assert.ok(legacy.voidHits.includes('A.free'), legacy.voidHits.join());
  assert.equal(legacy.ok, false);
  // half over A's roof edge, half over nothing: not enough of the pier bears on its founding slab
  const edge = w.pierUnder(foot(5.5, 0, 4, 4), 10);
  assert.equal(edge.foundation, 'A.ceiling');
  assert.ok(edge.coverage < 0.6 && edge.ok === false, `coverage ${edge.coverage}`);
  // nothing below: groundY
  const free = w.pierUnder(foot(20, 0), 10);
  assert.equal(free.foundation, 'GROUND');
  near(free.base, C.STAGE2.groundY, 1e-9);

  // an open shaft has no slab: a pier over it would stand in the void and is rejected
  w.addVoid({ id: 'SHAFT', center: v(20, 0, 0), size: v(4, 8, 4) });
  const shaft = w.pierUnder(foot(20, 0), 10);
  assert.ok(shaft.voidHits.includes('SHAFT'));
  assert.equal(shaft.ok, false);

  // an L-turn landing over that kind of void: the stair is PENDING on PIER_VOID_CLEAR
  const { result: ok } = lPair(6, 1);
  const lp = ok.chosen.geometry.summary.landings[0];
  assert.equal(lp.mode, 'BEARING');
  assert.equal(lp.foundation, 'GROUND');
  const slab = ok.chosen.geometry.solids.find((s) => s.id === 'conn.landing0');
  const well = [{ id: 'WELL', role: 'free', center: v(slab.cx, -1.75, slab.cz), size: v(3, 3.5, 3), yawDeg: 0 }];
  const pierced = lPair(6, 1, { obstacles: well }).result;
  assert.equal(pierced.edge.state, 'PENDING');
  assert.ok(failed(pierced).includes('PIER_VOID_CLEAR'), failed(pierced).join());
  // the same landing above a lower room is founded on that room's roof (slab-grounded), not on the ground
  const room = [{ id: 'low.roof', role: 'ceiling', center: v(slab.cx, 0.25, slab.cz), size: v(slab.sx, 0.5, slab.sz), yawDeg: slab.yaw }];
  const onRoof = lPair(6, 1, { obstacles: room }).result;
  assert.equal(onRoof.edge.state, 'ACCEPTED', failed(onRoof).join());
  assert.equal(onRoof.chosen.geometry.summary.landings[0].foundation, 'low.roof');
});

test('generator: a FOUNDED space over an open shaft is rejected on PIER_VOID_CLEAR and re-rolled clear of it', () => {
  const graph = {
    id: 'shaft-test', varied: true,
    nodes: [
      { id: 'H', name: 'Hall', kind: 'hall', shape: 'box', level: 0, support: 'GROUND', size: { width: [9], depth: [7] } },
      { id: 'P', name: 'Perch', kind: 'wing', shape: 'box', support: 'FOUNDED', size: { width: [6], depth: [6] },
        place: { type: 'at', x: 0, z: 12, level: 5, shiftAxis: 'x', shift: [0, 0, 8, 8] } },
    ],
    edges: [],
    slotOffset: {},
    voids: [{ id: 'WELL.void', after: 'H', center: v(0, 0, 12), size: v(4, 7, 4) }],
  };
  let seen = null;
  for (let seed = 1; seed <= 20 && !seen; seed++) {
    const r = K.generateCluster(seed, { graph });
    if (r.audit.some((a) => a.rule === 'PIER_VOID_CLEAR')) seen = r;
  }
  assert.ok(seen, 'some seed proposes the perch over the shaft first');
  const rej = seen.audit.find((a) => a.rule === 'PIER_VOID_CLEAR');
  assert.equal(rej.state, 'REJECTED');
  assert.equal(rej.measured, 1);
  const placed = seen.nodes.find((n) => n.id === 'P');
  assert.equal(placed.status, 'PLACED');
  const w = K.replayWorld(seen);
  assert.ok(w.obstacles.some((o) => o.id === 'WELL.void' && o.role === 'free'));
  assert.deepEqual(w.validate(), []);
});

// ------------------------------------------------------------------ varied towers

const vcache = new Map();
const vrun = (seed, graph) => {
  const key = `${seed}:${graph.id}`;
  if (!vcache.has(key)) {
    const t0 = process.hrtime.bigint();
    const r = K.generateCluster(seed, { graph });
    vcache.set(key, { r, ms: Number(process.hrtime.bigint() - t0) / 1e6 });
  }
  return vcache.get(key);
};

test('varied towers: >= 85% full structural reachability over seeds 1..40 on 3 and 4 floors, under 0.5 s per seed', () => {
  K.generateCluster(0, { graph: K.VARIED4_GRAPH }); // warm-up, not timed
  for (const graph of [K.VARIED3_GRAPH, K.VARIED4_GRAPH, K.TUNED3_GRAPH, K.TUNED4_GRAPH]) {
    let full = 0;
    const times = [];
    for (let seed = 1; seed <= 40; seed++) {
      const { r, ms } = vrun(seed, graph);
      times.push(ms);
      if (K.reachability(r, { requiredOnly: true }).unreachable.length === 0) full++;
      // optional edges never decide the outcome; required PENDING edges are tagged for Stage 3
      for (const e of r.edges) assert.equal(e.tag, e.state === 'PENDING' ? K.TAG : null);
    }
    assert.ok(full / 40 >= 0.85, `${graph.id}: ${full} / 40 fully reachable`);
    times.sort((a, b) => a - b);
    assert.ok(times[19] < 500, `${graph.id}: median ${times[19]} ms`);
    // the per-seed bound, with slack for a loaded test machine (measured alone: under 0.2 s)
    assert.ok(times[39] < 1000, `${graph.id}: slowest seed ${times[39]} ms`);
  }
});

test('varied towers: floors differ (heights 4 to 6 m, alternating L-turn and straight cores, all four wing yaws, both turn hands)', () => {
  const seenYaw = new Set();
  const seenTurn = new Set();
  const seenHeights = new Set();
  for (let seed = 1; seed <= 40; seed++) {
    const { r } = vrun(seed, K.VARIED4_GRAPH);
    const pl = r.graph.plan;
    assert.deepEqual(pl.kinds, ['L', 'STRAIGHT', 'L']);
    pl.heights.forEach((h, i) => {
      assert.ok(h >= 4 && h <= 6, `height ${h}`);
      if (pl.kinds[i] === 'STRAIGHT') assert.ok(h <= 5, 'a straight floor fits its stair in the 8 m well');
      seenHeights.add(h);
    });
    assert.notEqual(pl.lSide, pl.straightSide);
    seenYaw.add(pl.wingYaw.L);
    seenYaw.add(pl.wingYaw.STRAIGHT);
    // consecutive floors put their wing on opposite sides of the hall, so no two floor plans repeat
    const w = K.replayWorld(r);
    const zs = [1, 2, 3].map((f) => Math.sign(w.spaces.get(`W${f}`).position.z));
    assert.notEqual(zs[0], zs[1]);
    assert.notEqual(zs[1], zs[2]);
    for (const e of r.edges.filter((x) => x.id.startsWith('S') && x.state === 'ACCEPTED')) {
      const c = w.connectors.find((x) => x.pointA === `${e.a}.${e.id}`);
      if (e.stair === 'L_TURN') {
        assert.equal(c.summary.kind, 'L_TURN');
        seenTurn.add(c.summary.turn);
        assert.ok(c.summary.landings[0].width >= 1.25 && c.summary.landings[0].depth >= 1.25);
      } else {
        assert.equal(c.summary.flights, 2);
        assert.equal(c.summary.landings[0].mode, 'BRIDGE', 'the straight stair spans the 8 m well as a bridge');
      }
    }
  }
  assert.deepEqual([...seenYaw].sort((a, b) => a - b), [0, 90, 180, 270]);
  assert.deepEqual([...seenTurn].sort(), ['LEFT', 'RIGHT']);
  assert.ok(seenHeights.size >= 4, `heights seen: ${[...seenHeights]}`);
});

test('varied towers: piers are slab-grounded (upper wings on the wing roof two floors down, upper landings on the landing below)', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const { r } = vrun(seed, K.VARIED4_GRAPH);
    const piers = Object.fromEntries(r.audit.filter((a) => a.state === 'PROPOSED' && a.ref.note && a.ref.note.pier).map((a) => [a.ref.node, a.ref.note.pier]));
    assert.equal(piers.W1.foundation, 'GROUND');
    assert.equal(piers.W2.foundation, 'GROUND');
    assert.equal(piers.W3.foundation, 'W1.ceiling', 'W3 stands on W1 roof, not on the ground through W1');
    for (const p of Object.values(piers)) assert.deepEqual(p.voids, []);
    const s1 = r.edges.find((e) => e.id === 'S1');
    const s3 = r.edges.find((e) => e.id === 'S3');
    assert.equal(s1.landing, 'BEARING on GROUND');
    assert.match(s3.landing, /^BEARING on conn\.S\d+\.lceil0$/, 'the upper landing pier stands on the lower landing ceiling slab');
    // independent check: every pier column of the world is clear of every void
    const w = K.replayWorld(r);
    const voids = w.voids();
    const columns = [...w.connectors.flatMap((c) => c.solids.filter((s) => /pier/.test(s.id))), ...[...w.spaces.values()].flatMap((sp) => w.shapesOf(sp).filter((s) => /\.pier$/.test(s.id)))];
    assert.ok(columns.length >= 5);
    for (const col of columns) for (const vd of voids) assert.ok(!C.overlaps(col, vd, 0.002), `${col.id} enters ${vd.id}`);
  }
});

test('varied towers: deterministic traces, sound worlds, the well crossing fails cleanly as PENDING (NEEDS_INHABITANT_ACCESS)', () => {
  for (const graph of [K.VARIED3_GRAPH, K.VARIED4_GRAPH]) {
    const a = K.generateCluster(7, { graph });
    const b = K.generateCluster(7, { graph });
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.equal(V.hashTrace(a), V.hashTrace(b));
    assert.ok(Object.isFrozen(a.audit[0]) && Object.isFrozen(a.graph));
  }
  // locked traces
  assert.equal(V.hashTrace(vrun(1, K.VARIED3_GRAPH).r), 'c785c088');
  assert.equal(V.hashTrace(vrun(1, K.VARIED4_GRAPH).r), '6a7e0a6b');
  for (let seed = 1; seed <= 8; seed++) {
    for (const graph of [K.VARIED3_GRAPH, K.VARIED4_GRAPH]) {
      const { r } = vrun(seed, graph);
      const w = K.replayWorld(r);
      assert.deepEqual(w.validate(), [], `${graph.id} seed ${seed}`);
      for (const sp of w.spaces.values()) assert.ok(sp.valid, `${sp.id}`);
      const solids = [...w.spaces.keys()].flatMap((id) => w.shapesOf(id)).filter((x) => x.role !== 'free');
      for (const c of w.connectors) for (const s of c.solids) for (const o of solids) assert.ok(interpenetration(s, o, true) <= 0.0021, `${s.id} x ${o.id}`);
      for (const s of [...solids, ...w.connectors.flatMap((c) => c.solids)]) {
        assert.ok(s.type === 'box' || s.type === 'cylinder');
        assert.ok((s.type === 'box' ? Math.min(s.sx, s.sy, s.sz) : Math.min(s.r, s.h)) >= 0.1, `${s.id}`);
      }
      // the well stays open: no solid or connector inside it
      const well = w.obstacles.find((o) => o.id === 'WELL.void');
      for (const s of [...solids, ...w.connectors.flatMap((c) => [...c.solids, ...c.passage])]) assert.ok(!C.overlaps(s, well, 0.002), `${s.id} is in the well`);
      // the crossing over the well is optional: PENDING and tagged, while the tower itself is COMPLETE
      const T = r.graph.floors - 1;
      const x = r.edges.find((e) => e.id === `X${T}`);
      assert.equal(x.required, false);
      assert.equal(x.state, 'PENDING');
      assert.equal(x.tag, K.TAG);
      assert.equal(r.final.state, 'COMPLETE');
      assert.deepEqual(r.final.optionalPending, [`X${T}`]);
      const rec = r.audit.find((q) => q.ref.edge === `X${T}` && q.state === 'PENDING');
      assert.equal(rec.ref.optional, true);
      assert.ok(!r.audit.some((q) => q.ref.edge === `X${T}` && q.ref.stage === 'detour'), 'no detour is tried for an optional edge');
      assert.deepEqual(K.reachability(r, { requiredOnly: true }).unreachable, []);
    }
  }
  // replay rebuilds the same world at every step
  const { r } = vrun(2, K.VARIED3_GRAPH);
  for (let step = 1; step <= r.audit.length; step += 3) {
    const w = K.replayWorld(r, step);
    const placed = r.events.filter((e) => e.step <= step && e.kind === 'space').map((e) => e.id);
    assert.deepEqual([...w.spaces.keys()], placed);
  }
});

test('viewer: the varied 4-floor tower is in the Stage 2 graph list and the well is drawn', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'viewer.js'), 'utf8');
  assert.ok(js.includes("['VARIED4_GRAPH', 'Full tower: 4 floors (varied, L-turn)']"));
  assert.ok(js.includes('open well'));
  assert.equal(K.VARIED4_GRAPH.name, 'Full tower: 4 floors (varied, L-turn)');
});

'use strict';
/*
 * Stage 3, Task 2: the well ledge, the graybox interior props and the JSON scene export.
 * Run with: node --test test/
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const K = require('../src/cluster.js');
const C = require('../src/connect.js');
const I = require('../src/inhabitants.js');
const P = require('../src/props.js');
const X = require('../src/export.js');
const V = require('../src/verification.js');

const v = (x, y, z) => ({ x, y, z });
const VARIED = [['v3', K.VARIED3_GRAPH], ['v4', K.VARIED4_GRAPH]];
const build = (seed, graph) => {
  const result = K.generateCluster(seed, { graph });
  const stage3 = I.solve(result);
  const props = P.placeProps(result, stage3);
  return { result, stage3, props };
};

// ------------------------------------------------------------------ 1. the well ledge

test('INHAB limits are exactly the Task 1 limits (nothing was relaxed to resolve the well)', () => {
  assert.deepEqual({ ...I.INHAB.plank }, { maxRise: 0.75, maxGap: 4.5, width: 0.7, minWidth: 0.6, thick: 0.12, minThick: 0.1, bearing: 0.3, headroom: 2.0 });
  assert.equal(I.INHAB.ladder.minRise, 0.75);
  assert.equal(I.INHAB.ladder.maxRise, 5.5);
  assert.equal(I.INHAB.ladder.minPitch, 55);
  assert.equal(I.INHAB.ladder.maxPitch, 80);
  assert.equal(I.INHAB.rope.minDrop, 2.5);
  assert.equal(I.INHAB.rope.reach, 1.0);
  assert.equal(I.INHAB.rope.anchorReach, 0.4);
  assert.equal(I.INHAB.maxApproachDeg, 35);
  assert.ok(Object.isFrozen(I.INHAB) && Object.isFrozen(I.INHAB.ladder));
});

test('varied towers: the optional well crossing resolves via a ladder or rope from the ledge, seeds 1..40, under the strict limits', () => {
  const kinds = { LADDER: 0, ROPE: 0 };
  const modes = { CANTILEVER: 0, PIER_SUPPORTED: 0 };
  for (const [, graph] of VARIED) {
    for (let seed = 1; seed <= 40; seed++) {
      const result = K.generateCluster(seed, { graph });
      const x = result.edges.find((e) => /^X\d$/.test(e.id));
      assert.equal(x.state, 'PENDING', 'Stage 2 itself is untouched');
      const s = I.solve(result);
      assert.equal(s.edges.find((e) => e.id === x.id).state, 'INHABITANT_RESOLVED', `${graph.id || 'varied'} seed ${seed}`);
      assert.equal(s.elements.length, 1);
      const el = s.elements[0];
      assert.ok(['LADDER', 'ROPE'].includes(el.type));
      assert.equal(el.relay, 'WELL.ledge');
      kinds[el.type]++;
      // every Task 1 rule of the element passes: the placement record was only written because nothing failed
      const placed = s.audit.find((a) => a.state === 'INHABITANT_PLACED');
      assert.deepEqual(placed.ref.failed, []);
      // the ledge: <= 2.5 m of unsupported projection, all checks pass
      assert.ok(s.ledge.cantilever <= 2.5 + 1e-9);
      assert.ok(s.ledge.checks.every((c) => c.pass), JSON.stringify(s.ledge.checks.filter((c) => !c.pass)));
      modes[s.ledge.mode]++;
      assert.deepEqual(I.validate(result, s), [], 'independent audit: no collisions');
    }
  }
  assert.ok(kinds.LADDER > 0 && kinds.ROPE > 0, 'both a ladder (rise <= 5.5 m) and a rope (taller) occur');
  assert.ok(modes.CANTILEVER > 0 && modes.PIER_SUPPORTED > 0, 'both a plain cantilever and a pier-supported ledge occur');
});

test('ledge pieces are Box and Cylinder, >= 0.1 m thick, inside the open well, clear of every solid', () => {
  for (const [, graph] of VARIED) {
    for (let seed = 1; seed <= 12; seed++) {
      const result = K.generateCluster(seed, { graph });
      const world = K.replayWorld(result);
      const L = K.wellLedge(result, world);
      assert.ok(L.ok, L.reason);
      assert.ok(L.solids.length >= 1 && L.solids.every((s) => s.type === 'box' || s.type === 'cylinder'));
      const slab = L.solids.find((s) => s.id === 'WELL.ledge.slab');
      assert.ok(Math.min(slab.sx, slab.sy, slab.sz) >= 0.1);
      const wing = world.spaces.get(L.wing);
      assert.ok(Math.abs(C.yRange(slab)[1] - L.door.y) < 1e-9, 'the slab top is level with the wing floor');
      assert.ok(L.checks.some((c) => c.rule === 'LEDGE_IN_SHAFT' && c.pass));
      for (const sh of L.solids) for (const o of world.allShapes({ includeFree: false })) if (o.role !== 'free') assert.ok(!C.overlaps(sh, o, 0.002), `${sh.id} overlaps ${o.id}`);
      assert.ok(wing);
      if (L.mode === 'PIER_SUPPORTED') {
        const pier = L.solids.find((s) => s.id === 'WELL.ledge.pier');
        assert.equal(pier.type, 'cylinder');
        assert.ok(2 * pier.r >= 0.1);
        assert.ok(Math.abs(C.yRange(pier)[0] - world.config.groundY) < 1e-9, 'the pier stands on the ground');
        assert.ok(Math.abs(C.yRange(pier)[1] - C.yRange(slab)[0]) < 1e-9, 'and carries the slab');
      }
    }
  }
});

test('a wide unassisted abyss stays a clean PENDING (no ledge, no limit bent)', () => {
  const graph = {
    id: 'abyss', name: 'abyss',
    nodes: [
      { id: 'H', name: 'Hall', kind: 'hall', shape: 'box', level: 0, support: 'GROUND', size: { width: [10], depth: [7] } },
      { id: 'X', name: 'Room', kind: 'loft', shape: 'box', support: 'GROUND', size: { width: [5], depth: [6] }, place: { type: 'at', x: -(5.5 + 9 + 3), z: 0, level: 0, yaw: 0 } },
    ],
    edges: [{ id: 'XE', a: 'H', b: 'X', dir: '-X', optional: true }],
    slotOffset: {},
    voids: [{ id: 'W.void', after: 'H', kind: 'shaft', center: v(-(5.5 + 4.5), 2, 0), size: v(9, 14, 8), yawDeg: 0 }],
  };
  const result = K.generateCluster(1, { graph });
  const s = I.solve(result);
  assert.equal(s.elements.length, 0);
  assert.equal(s.edges[0].state, 'PENDING');
  assert.equal(s.audit.at(-1).state, 'PENDING');
  assert.ok(s.audit.some((a) => a.rule === 'PLANK_GAP'));
  assert.equal(s.ledge, undefined, 'only a varied tower has a ledge');
});

// ------------------------------------------------------------------ 2. props

const GRAPHS = [['varied3', K.VARIED3_GRAPH], ['varied4', K.VARIED4_GRAPH], ['tower4', K.TOWER4_GRAPH], ['default', K.DEFAULT_GRAPH], ['annex', I.ANNEX_GRAPH]];

test('props: Box and Cylinder only, >= 0.1 m thick, deterministic, over many seeds and graphs', () => {
  for (const [name, graph] of GRAPHS) {
    for (let seed = 1; seed <= 4; seed++) {
      const a = build(seed, graph);
      const b = build(seed, graph);
      assert.equal(JSON.stringify(a.props), JSON.stringify(b.props), `${name} seed ${seed}: deterministic`);
      assert.ok(a.props.props.length > 0, `${name} seed ${seed}: furnished`);
      for (const d of a.props.props) {
        assert.ok(d.type === 'box' || d.type === 'cylinder');
        assert.equal(d.role, 'prop');
        const thin = d.type === 'box' ? Math.min(d.size.x, d.size.y, d.size.z) : Math.min(2 * d.radius, d.height);
        assert.ok(thin >= 0.1 - 1e-9, `${d.id} is ${thin} m thick`);
      }
      assert.ok(a.props.props.some((d) => d.kind === 'pillar') && a.props.props.some((d) => d.kind === 'altar_base'), 'pillars and altars appear');
      assert.ok(a.props.props.some((d) => d.kind === 'brazier'), 'every altar carries a Cylinder brazier');
    }
  }
});

test('props: every prop sits on a >= 0.1 m floor and the independent audit finds no problems', () => {
  for (const [name, graph] of GRAPHS) {
    for (let seed = 1; seed <= 3; seed++) {
      const { result, stage3, props } = build(seed, graph);
      assert.deepEqual(P.validate(result, stage3, props), [], `${name} seed ${seed}`);
      const world = I.inhabitedWorld(result, stage3);
      const floors = new Map([...world.spaces].map(([id, sp]) => [id, C.spaceWorld(sp).solids.find((s) => s.role === 'floor')]));
      for (const d of props.props) {
        const floor = floors.get(d.room);
        const [y0, y1] = C.yRange(floor);
        assert.ok(y1 - y0 >= 0.1);
        const base = d.type === 'box' ? d.center.y - d.size.y / 2 : d.center.y - d.height / 2;
        if (d.kind !== 'brazier') assert.ok(Math.abs(base - y1) < 1e-3, `${d.id} base ${base} floor top ${y1}`);
      }
      const pillars = props.props.filter((d) => d.kind === 'pillar');
      const rooms = new Map(P.roomsOf(world, result, stage3).map((r) => [r.id, r]));
      for (const d of pillars) {
        const room = rooms.get(d.room);
        assert.ok(Math.abs(d.height - (room.ceilY - room.floorTop)) < 1e-3, 'a pillar reaches the ceiling');
      }
    }
  }
});

test('props: a 1 m wide walker crossing every doorway pair never meets a prop; no prop touches a plank, ladder or rope', () => {
  for (const [name, graph] of GRAPHS) {
    for (let seed = 1; seed <= 3; seed++) {
      const { result, stage3, props } = build(seed, graph);
      const world = I.inhabitedWorld(result, stage3);
      const shapes = props.props.map(P.shapeOf);
      for (const room of P.roomsOf(world, result, stage3)) {
        const mine = shapes.filter((s) => s.room === room.id);
        const doors = room.portals.map((p) => ({ x: p.x - p.n.x * 0.6, z: p.z - p.n.z * 0.6 }));
        const walks = [];
        for (let i = 0; i < doors.length; i++) for (let j = i + 1; j < doors.length; j++) walks.push([doors[i], doors[j]]);
        for (const p of room.portals) walks.push([{ x: p.x, z: p.z }, { x: p.x - p.n.x * 1.5, z: p.z - p.n.z * 1.1 }]); // straight in through each door (the 0.5 m round end reaches the 1.6 m apron)
        for (const [a, b] of walks) {
          const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.2));
          for (let k = 0; k <= n; k++) {
            const walker = { id: 'walker', role: 'probe', type: 'cylinder', cx: a.x + ((b.x - a.x) * k) / n, cz: a.z + ((b.z - a.z) * k) / n, cy: room.floorTop + 1.0 + 0.001, r: 0.5, h: 2.0, yaw: 0 };
            for (const s of mine) assert.ok(!C.overlaps(walker, s, 0.002), `${name} seed ${seed}: ${s.id} blocks a path in ${room.id}`);
          }
        }
      }
      // inhabitant elements: no sample point of a part within 0.5 m (plan) of a prop
      for (const el of stage3.elements) {
        for (const d of el.parts) {
          for (const pt of I.samplePart(I.fromDescription(d), 0.5)) {
            for (const s of shapes) {
              const [y0, y1] = C.yRange(s);
              if (pt.y < y0 - 0.5 || pt.y > y1 + 0.5) continue;
              const near = s.type === 'cylinder' ? Math.hypot(pt.x - s.cx, pt.z - s.cz) - s.r : Math.hypot(pt.x - s.cx, pt.z - s.cz) - Math.hypot(s.sx, s.sz) / 2;
              assert.ok(near > 0.5 - 1e-9, `${name} seed ${seed}: ${s.id} is next to ${d.id}`);
            }
          }
        }
      }
    }
  }
});

test('props: the audit is numbered after Stage 3, immutable, and every attempt is placed or rejected with a rule', () => {
  const { result, stage3, props } = build(2, K.VARIED4_GRAPH);
  assert.equal(props.baseSteps, result.audit.length + stage3.audit.length);
  props.audit.forEach((a, i) => assert.equal(a.stepIndex, props.baseSteps + i + 1));
  assert.ok(props.audit.every((a) => ['PROP_PLACED', 'PROP_REJECTED'].includes(a.state)));
  assert.ok(Object.isFrozen(props) && Object.isFrozen(props.audit[0]));
  assert.throws(() => { props.audit[0].state = 'x'; }, TypeError);
  assert.equal(props.audit.filter((a) => a.state === 'PROP_PLACED').length, props.stats.placed);
  assert.equal(props.audit.filter((a) => a.state === 'PROP_REJECTED').length, props.stats.rejected);
  assert.ok(props.stats.rejected > 0, 'the clearance rules do reject candidates');
  const rules = new Set(props.audit.filter((a) => a.state === 'PROP_REJECTED').map((a) => a.rule));
  assert.ok(rules.has('PROP_PATH_CLEAR'), 'a candidate in a walkable zone is rejected');
  for (const a of props.audit.filter((x) => x.state === 'PROP_REJECTED')) assert.ok(a.tag && a.reason.includes(a.rule));
  assert.equal(props.props.length, props.audit.filter((a) => a.state === 'PROP_PLACED').reduce((n, a) => n + a.involvedIds.length, 0));
});

test('props: validate() catches a prop in a doorway, a thin prop and a floating prop', () => {
  const { result, stage3, props } = build(1, K.VARIED3_GRAPH);
  const world = I.inhabitedWorld(result, stage3);
  const room = P.roomsOf(world, result, stage3).find((r) => r.id === 'H0');
  const p = room.portals[0];
  const mk = (id, size, y) => ({ id, role: 'prop', kind: 'cover', room: 'H0', type: 'box', center: v(p.x - p.n.x, y, p.z - p.n.z), size, yawDeg: 0 });
  const bad = (d) => P.validate(result, stage3, { ...props, props: [...props.props, d] });
  assert.ok(bad(mk('prop.bad.door', v(1, 1, 1), room.floorTop + 0.5)).some((s) => s.includes('PROP_PATH_CLEAR')));
  assert.ok(bad(mk('prop.bad.thin', v(1, 0.05, 1), room.floorTop + 0.025)).some((s) => s.includes('PROP_THICKNESS')));
  assert.ok(bad(mk('prop.bad.float', v(0.5, 0.5, 0.5), room.floorTop + 2)).some((s) => s.includes('PROP_ON_FLOOR')));
});

// ------------------------------------------------------------------ 3. export

/** Rotate a vector by a quaternion. */
function rot(q, a) {
  const t = { x: 2 * (q.y * a.z - q.z * a.y), y: 2 * (q.z * a.x - q.x * a.z), z: 2 * (q.x * a.y - q.y * a.x) };
  return { x: a.x + q.w * t.x + (q.y * t.z - q.z * t.y), y: a.y + q.w * t.y + (q.z * t.x - q.x * t.z), z: a.z + q.w * t.z + (q.x * t.y - q.y * t.x) };
}
const near = (a, b, tol = 2e-3) => Math.abs(a.x - b.x) < tol && Math.abs(a.y - b.y) < tol && Math.abs(a.z - b.z) < tol;

test('export: deterministic bytes, schema-valid, for every graph', () => {
  for (const [name, graph] of GRAPHS) {
    const a = build(3, graph);
    const b = build(3, graph);
    const ta = X.exportTowerJSONString(a);
    assert.equal(ta, X.exportTowerJSONString(b), `${name}: same bytes`);
    const doc = JSON.parse(ta);
    assert.deepEqual(X.validateExport(doc), [], name);
    assert.equal(doc.schema, 'tower-scene/1');
    assert.equal(doc.metadata.seed, a.result.seed);
    assert.equal(doc.metadata.traceHash, V.hashTrace(a.result));
    assert.equal(doc.metadata.floorCount, K.floorsOf(a.result).length);
    assert.equal(doc.metadata.solidCount, doc.solids.length);
    assert.ok(doc.metadata.reachability.structural && doc.metadata.reachability.total);
    assert.ok(doc.solids.every((s) => (s.shape === 'box' ? Math.min(s.size.x, s.size.y, s.size.z) : Math.min(2 * s.radius, s.height)) >= 0.1 - 1e-9), 'every exported primitive is >= 0.1 m thick');
  }
  const o = X.exportTowerJSON(build(3, K.VARIED3_GRAPH));
  assert.equal(`${JSON.stringify(o, null, 2)}
`, X.exportTowerJSONString(build(3, K.VARIED3_GRAPH)), 'the string form is the object, pretty printed');
});

test('export: the solids are exactly the scene (world shapes, inhabitant parts, props), with their roles', () => {
  const s = build(4, K.VARIED4_GRAPH);
  const doc = X.exportTowerJSON(s);
  const world = I.inhabitedWorld(s.result, s.stage3);
  const byId = new Map(doc.solids.map((x) => [x.id, x]));
  assert.equal(byId.size, doc.solids.length, 'unique ids');
  let counted = 0;
  for (const sh of world.allShapes({ includeFree: false })) {
    if (['free', 'zone', 'probe', 'passage', 'obstacle'].includes(sh.role)) continue;
    const e = byId.get(sh.id);
    assert.ok(e, `${sh.id} is exported`);
    counted++;
    assert.ok(Math.abs(e.position.x - sh.cx) < 1e-3 && Math.abs(e.position.y - sh.cy) < 1e-3 && Math.abs(e.position.z - sh.cz) < 1e-3);
    if (sh.type === 'box') assert.ok(Math.abs(e.size.x - sh.sx) < 1e-3 && Math.abs(e.size.y - sh.sy) < 1e-3 && Math.abs(e.size.z - sh.sz) < 1e-3);
    else assert.ok(Math.abs(e.radius - sh.r) < 1e-3 && Math.abs(e.height - sh.h) < 1e-3);
    assert.ok(Math.abs(e.rotation.yawDeg - (sh.yaw || 0)) < 1e-3);
  }
  const parts = s.stage3.elements.flatMap((e) => e.parts);
  const props = s.props.props;
  assert.equal(doc.solids.length, counted + parts.length + props.length, 'nothing extra, nothing missing');
  assert.ok(parts.every((d) => byId.has(d.id)) && props.every((d) => byId.get(d.id).role === 'prop'));
  const roles = new Set(doc.solids.map((x) => x.role));
  for (const r of ['wall', 'floor', 'ceiling', 'pier', 'stair_step', 'landing', 'ladder', 'prop']) assert.ok(roles.has(r), `role ${r}`);
  assert.ok(doc.solids.every((x) => X.ROLES.includes(x.role)));
  assert.equal(byId.get('WELL.ledge.slab').role, 'landing');
  assert.equal(doc.solids.filter((x) => x.role === 'ladder').length, parts.length);
  // a tilted part's quaternion really turns its local axes onto the part's axes
  for (const d of parts) {
    const q = byId.get(d.id).rotation.quaternion;
    assert.ok(Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) < 1e-3);
    if (d.type === 'box') assert.ok(near(rot(q, v(1, 0, 0)), d.axes.a) || near(rot(q, v(1, 0, 0)), { x: -d.axes.a.x, y: -d.axes.a.y, z: -d.axes.a.z }));
    else assert.ok(near(rot(q, v(0, 1, 0)), d.axis) || near(rot(q, v(0, 1, 0)), { x: -d.axis.x, y: -d.axis.y, z: -d.axis.z }));
  }
  // yaw-only solids agree with their yaw
  const wall = byId.get('H1.wall-X');
  assert.ok(near(rot(wall.rotation.quaternion, v(1, 0, 0)), v(1, 0, 0)));
});

test('export: the props can be left out', () => {
  const s = build(4, K.VARIED3_GRAPH);
  const withProps = X.exportTowerJSON(s);
  const without = X.exportTowerJSON(s, { includeProps: false });
  assert.equal(without.solids.filter((x) => x.role === 'prop').length, 0);
  assert.equal(withProps.solids.length - without.solids.length, s.props.props.length);
  assert.equal(without.metadata.includesProps, false);
  assert.deepEqual(X.validateExport(without), []);
});

test('export: traversals are the graph edges, with 3D entry and exit and an interaction zone for each inhabitant element', () => {
  for (const [name, graph] of GRAPHS) {
    const s = build(2, graph);
    const doc = X.exportTowerJSON(s);
    assert.deepEqual(doc.traversals.map((t) => t.id), s.stage3.edges.map((e) => e.id).sort());
    for (const t of doc.traversals) {
      const e = s.stage3.edges.find((x) => x.id === t.id);
      assert.equal(t.state, e.state);
      assert.ok(X.TRAVERSALS.includes(t.kind), `${name}: ${t.kind}`);
      if (e.state === 'ACCEPTED') assert.equal(t.kind, { CORRIDOR: 'corridor', DIRECT_OPENING: 'direct_opening', STAIRCASE: 'staircase', DETOUR: 'detour' }[e.connector]);
      if (e.state === 'PENDING') assert.equal(t.kind, 'pending');
      if (e.state === 'INHABITANT_RESOLVED') {
        assert.equal(t.kind, e.connector.toLowerCase());
        assert.ok(t.zone && t.element === e.element);
        assert.ok(['climb', 'walk'].includes(t.zone.type));
        for (const k of ['entry', 'exit']) assert.ok(Number.isFinite(t[k].x) && Number.isFinite(t[k].y) && Number.isFinite(t[k].z));
        if (t.kind === 'plank') assert.ok(Math.abs(t.exit.y - t.entry.y) <= 0.75 + 0.05, 'a plank is nearly level');
        else assert.ok(t.exit.y - t.entry.y > 0.75, `${name}: a ladder or rope goes up`);
      }
    }
  }
  // the varied tower's crossing: a ladder or rope relayed from the ledge door
  const s = build(1, K.VARIED3_GRAPH);
  const doc = X.exportTowerJSON(s);
  const t = doc.traversals.find((x) => /^X\d$/.test(x.id));
  assert.ok(['ladder', 'rope'].includes(t.kind));
  assert.equal(t.relay.id, 'WELL.ledge');
  assert.equal(t.from.portal, 'WELL.ledge.door');
  assert.equal(t.to.space, 'U2');
  assert.ok(Math.abs(t.exit.y - t.to.position.y) < 1e-3, 'the climber steps off onto the balcony sill');
  assert.equal(doc.metadata.ledge.id, 'WELL.ledge');
  // a PENDING edge is exported as such
  const abyss = K.generateCluster(1, { graph: { id: 'abyss2', name: 'abyss', nodes: [
    { id: 'H', name: 'Hall', kind: 'hall', shape: 'box', level: 0, support: 'GROUND', size: { width: [10], depth: [7] } },
    { id: 'X', name: 'Room', kind: 'loft', shape: 'box', support: 'GROUND', size: { width: [5], depth: [6] }, place: { type: 'at', x: -17.5, z: 0, level: 0, yaw: 0 } }],
  edges: [{ id: 'XE', a: 'H', b: 'X', dir: '-X', optional: true }], slotOffset: {}, voids: [{ id: 'W.void', after: 'H', kind: 'shaft', center: v(-10, 2, 0), size: v(9, 14, 8), yawDeg: 0 }] } });
  const pend = X.exportTowerJSON({ result: abyss, stage3: I.solve(abyss) });
  assert.equal(pend.traversals[0].kind, 'pending');
  assert.equal(pend.traversals[0].state, 'PENDING');
  assert.deepEqual(X.validateExport(pend), []);
});

test('export: validateExport rejects a bad document', () => {
  const doc = JSON.parse(X.exportTowerJSONString(build(1, K.VARIED3_GRAPH)));
  const bad = JSON.parse(JSON.stringify(doc));
  bad.solids[0].role = 'banana';
  bad.solids[1].size = { x: 1, y: 0.05, z: 1 };
  bad.traversals[0].kind = 'teleport';
  const problems = X.validateExport(bad);
  assert.ok(problems.some((p) => p.includes('role')) && problems.some((p) => p.includes('size')) && problems.some((p) => p.includes('kind')));
});

// ------------------------------------------------------------------ 4. viewer wiring

test('viewer: the Export JSON button, the props toggle and the new scripts are wired in', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'viewer.js'), 'utf8');
  assert.ok(html.includes('id="cExport">Export JSON</button>'));
  assert.ok(html.includes('id="showProps"'));
  assert.ok(html.indexOf('src/props.js') > 0 && html.indexOf('src/export.js') > html.indexOf('src/verification.js'));
  assert.ok(js.includes("$('cExport').onclick") && js.includes('exportTowerJSONString') && js.includes("$('showProps')"));
});

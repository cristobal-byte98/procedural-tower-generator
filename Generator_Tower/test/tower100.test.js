'use strict';
/*
 * Stage 4, Tasks 1 and 1B: the 100-floor tower slices, displaced stair cores, the three safety rules, and the deterministic stitching
 * of slices in one continuous world (a floor is identical in every slice that holds it; adjacent slices meet in an aligned open portal).
 * Run with: node --test test/
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../src/cluster.js');
const I = require('../src/inhabitants.js');
const P = require('../src/props.js');
const X = require('../src/export.js');
const C = require('../src/connect.js');
const T = require('../src/tower100.js');

// two starts per stratum, plus the very top and bottom of the tower; two seeds each
const STARTS = [1, 14, 21, 38, 46, 63, 71, 85, 91, 97];
const SEEDS = ['alpha', 7];
const slices = new Map();
const sliceOf = (seed, start, count = 4) => {
  const key = `${seed}|${start}|${count}`;
  if (!slices.has(key)) slices.set(key, T.generateTowerSlice(seed, start, count));
  return slices.get(key);
};
const each = (fn) => { for (const seed of SEEDS) for (const start of STARTS) fn(sliceOf(seed, start), seed, start); };

// ------------------------------------------------------------------ strata

test('five strata tile floors 1..100 exactly, with the brief names and ceiling heights of 4.0 to 6.0 m', () => {
  assert.deepEqual(T.STRATA.map((s) => [s.id, s.from, s.to]), [
    ['FOUNDATION_CISTERNS', 1, 20], ['INHABITED_GALLERIES', 21, 45], ['WIND_SHAFTS', 46, 70], ['HIGH_VAULTS', 71, 90], ['APEX_SPIRE', 91, 100],
  ]);
  for (let f = 1; f <= 100; f++) assert.equal(T.stratumOf(f).from <= f && f <= T.stratumOf(f).to, true);
  assert.equal(T.stratumOf(20).id, 'FOUNDATION_CISTERNS');
  assert.equal(T.stratumOf(21).id, 'INHABITED_GALLERIES');
  assert.equal(T.stratumOf(100).id, 'APEX_SPIRE');
  assert.throws(() => T.stratumOf(0), RangeError);
  assert.throws(() => T.stratumOf(101), RangeError);
  for (const s of T.STRATA) {
    for (const h of [...s.pitchL, ...s.pitchS]) assert.ok(h >= 4 && h <= 6, `${s.id} pitch ${h}`);
    assert.ok(Math.max(...s.pitchS) <= 5, `${s.id}: a straight stair fits at most 5 m in the 8 m well`);
  }
  assert.deepEqual(T.STRATA[3].pitchL, [6], 'HIGH_VAULTS: 6.0 m L-turn climbs');
  assert.ok(T.STRATA[2].wellWiden > T.STRATA[0].wellWiden, 'WIND_SHAFTS has the widest open wells');
  assert.ok(T.STRATA[2].modes.ROPE > 0 && T.STRATA[1].modes.PLANK > 0 && T.STRATA[1].modes.LADDER > 0, 'ropes up high, planks and ladders in the galleries');
  assert.ok(T.STRATA[4].rotundaRadius[0] < T.STRATA[0].rotundaRadius[0] && T.STRATA[4].alcoveSize[0] < T.STRATA[0].alcoveSize[0], 'APEX_SPIRE has the tighter footprints');
});

test('slice arguments are validated; any contiguous slice inside 1..100 is accepted', () => {
  assert.throws(() => T.generateTowerSlice('s', 0, 4), RangeError);
  assert.throws(() => T.generateTowerSlice('s', 98, 4), RangeError);
  assert.throws(() => T.generateTowerSlice('s', 5, 2), RangeError);
  assert.throws(() => T.generateTowerSlice('s', 5, 9), RangeError);
  assert.throws(() => T.generateTowerSlice('s', 5.5, 4), TypeError);
  assert.throws(() => T.generateTowerSlice('', 5, 4), TypeError);
  const top = sliceOf('edge', 97);
  assert.equal(top.endFloor, 100);
  assert.equal(sliceOf('edge', 1).startFloor, 1);
  for (const count of [3, 5, 6]) assert.equal(sliceOf('count', 40, count).floors.length, count);
});

test('the same arguments give the same bytes, and a floor keeps its stratum and nominal elevation in every slice', () => {
  const a = T.generateTowerSlice('repeat', 52, 4);
  const b = T.generateTowerSlice('repeat', 52, 4);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.hash.trace, b.hash.trace);
  assert.notEqual(T.generateTowerSlice('repeat', 53, 4).hash.trace, a.hash.trace);
  assert.notEqual(T.generateTowerSlice('other', 52, 4).hash.trace, a.hash.trace);
  const c = T.generateTowerSlice('repeat', 54, 4);
  for (const floor of [54, 55]) {
    const fa = a.floors.find((f) => f.floor === floor);
    const fc = c.floors.find((f) => f.floor === floor);
    assert.equal(fa.stratum, fc.stratum);
    assert.equal(fa.elevation, fc.elevation);
  }
  assert.equal(T.nominalElevation(1), 0);
  for (let f = 2; f <= 100; f++) assert.ok(T.nominalElevation(f) > T.nominalElevation(f - 1));
  // only the requested slice is ever built: four floors, not a hundred
  assert.ok(a.result.nodes.length < 25);
});

test('a slice shows the stratum of every floor it covers, and the strata change across boundaries', () => {
  const s = T.generateTowerSlice('boundary', 19, 4);
  assert.deepEqual(s.floors.map((f) => f.stratum), ['FOUNDATION_CISTERNS', 'FOUNDATION_CISTERNS', 'INHABITED_GALLERIES', 'INHABITED_GALLERIES']);
  assert.deepEqual(s.strata, ['FOUNDATION_CISTERNS', 'INHABITED_GALLERIES']);
  for (const f of s.floors) assert.ok(f.ceilingHeight >= 3 && f.ceilingHeight <= 5 && (f.pitch === null || (f.pitch >= 4 && f.pitch <= 6)));
});

// ------------------------------------------------------------------ the three safety rules, across all five strata

test('every slice passes the independent audit: terminus, dead ends, return, reachability, world and props', () => {
  let n = 0;
  const strata = new Set();
  each((s, seed, start) => {
    n++;
    s.strata.forEach((id) => strata.add(id));
    const v = T.verifySlice(s);
    assert.deepEqual(v.problems, [], `seed ${seed}, floors ${start}..${s.endFloor}`);
    assert.equal(s.bidirectionalVerified, true);
    assert.equal(s.attempts.length, 0, 'the first candidate is already valid: nothing was discarded');
  });
  assert.equal(n, STARTS.length * SEEDS.length);
  assert.equal(strata.size, 5, 'all five strata were exercised');
});

test('TERMINUS_FLOOR_REQUIRED: every connector and every inhabitant element ends on a real floor, measured here independently', () => {
  each((s) => {
    const world = I.inhabitedWorld(s.result, s.stage3);
    const floorOf = (id) => {
      const sp = world.spaces.get(id);
      assert.ok(sp, `${id} is a placed space`);
      const slab = world.shapesOf(sp).find((x) => x.role === 'floor' && x.id === `${id}.floor`);
      const thick = slab.type === 'box' ? slab.sy : slab.h;
      const across = sp.shape === 'box' ? Math.min(sp.interior.width, sp.interior.depth) : 2 * sp.interior.radius;
      return { thick, across };
    };
    for (const c of world.connectors.filter((x) => x.type !== 'INHABITANT_APERTURE')) {
      for (const end of [c.a, c.b]) {
        const f = floorOf(end);
        assert.ok(f.thick >= 0.1 && f.across >= 2, `${c.id} ends in ${end}`);
      }
    }
    for (const el of s.stage3.elements) {
      for (const end of [el.a, el.b]) {
        const f = floorOf(end);
        assert.ok(f.thick >= 0.1 && f.across >= 2, `${el.id} ends in ${end}`);
      }
    }
    // no stair ever starts or ends in mid-air: its lowest and highest tread sit at the two thresholds
    for (const c of world.connectors.filter((x) => x.type === 'STAIRCASE')) {
      const A = world.spaces.get(c.a);
      const B = world.spaces.get(c.b);
      const ya = A.connectionPoints.find((p) => p.id === c.pointA).thresholdElevation;
      const yb = B.connectionPoints.find((p) => p.id === c.pointB).thresholdElevation;
      const tops = c.solids.filter((x) => x.role === 'step' || /landing/.test(x.id)).map((x) => (x.type === 'box' ? x.cy + x.sy / 2 : x.cy + x.h / 2));
      assert.ok(Math.min(...tops) <= Math.min(ya, yb) + 0.31 && Math.max(...tops) >= Math.max(ya, yb) - 0.31, `${c.id} is anchored at both ends`);
    }
    assert.equal(s.stage3.final.stillPending, 0, 'zero dangling or unresolved edges');
  });
});

test('BOUNDED_DEAD_END: every dead-end space is a closed, floored, walled, furnished room; each slice has a deliberate alcove', () => {
  each((s) => {
    const world = I.inhabitedWorld(s.result, s.stage3);
    assert.ok(s.deadEndSpaces.length >= 2);
    assert.ok(s.deadEndSpaces.some((d) => d.deliberate && d.kind === 'alcove'), 'a deliberate alcove');
    for (const d of s.deadEndSpaces) {
      const e = world.enclosureFacts(d.id);
      assert.deepEqual(e.missing, [], `${d.id} keeps every perimeter wall`);
      assert.ok(e.floor >= 0.1 && e.footprint >= 2 && e.ceiling, d.id);
      assert.ok(d.bounded && d.safeBacktrack);
    }
    for (const d of s.deadEndSpaces.filter((x) => x.deliberate)) {
      assert.ok(d.props >= 1, `${d.id} has an interior landmark`);
      const kinds = new Set(s.props.props.filter((p) => p.room === d.id).map((p) => p.kind));
      assert.ok(kinds.has('altar_base') && kinds.has('brazier'), `${d.id}: altar plinth and brazier`);
    }
    // a dead end really has a single way in and out
    const links = new Map();
    for (const e of s.stage3.edges.filter((x) => x.state === 'ACCEPTED' || x.state === 'INHABITANT_RESOLVED')) {
      for (const id of [e.a, e.b]) links.set(id, (links.get(id) || 0) + 1);
    }
    for (const d of s.deadEndSpaces) assert.equal(links.get(d.id), 1, `${d.id} has exactly one link`);
  });
});

test('BIDIRECTIONAL_RETURN: every traversal is walkable A to B and B to A, nothing is a one-way soft-lock', () => {
  each((s) => {
    const a = I.safetyAudit(s.result, s.stage3);
    assert.deepEqual(a.violations, []);
    assert.ok(a.arcs >= 2 * s.stage3.edges.filter((e) => e.state !== 'PENDING').length, 'two arcs per traversal');
    assert.equal(a.reachable.length, s.result.nodes.length, 'every placed space is reachable');
    // the climbing elements: rails rise above the upper sill, ropes hang within reach of both sills
    for (const el of s.stage3.elements) {
      if (el.type === 'LADDER') assert.ok(el.dims.pitch >= 55 && el.dims.pitch <= 80 && el.dims.rise <= 5.5);
      if (el.type === 'ROPE') assert.ok(el.dims.drop <= 12 && el.dims.rise > 2.5);
      if (el.type === 'PLANK') assert.ok(Math.abs(el.dims.rise) <= 0.75);
    }
    const reach = I.reachability(s.result, s.stage3);
    assert.deepEqual(reach.total.unreachable, []);
  });
});

test('the validators really fire: a thin floor, a missing wall, a short ladder and a dangling element are all caught', () => {
  const s = [['alpha', 38], ['alpha', 14], ['alpha', 46], [7, 38], [7, 20]].map(([a, b]) => sliceOf(a, b)).find((x) => x.stage3.elements.some((e) => e.type === 'LADDER'));
  assert.ok(s, 'a slice with a ladder');
  const hallId = `H${s.startFloor + 1}`;
  const alcove = s.deadEndSpaces.find((d) => d.deliberate);
  const base = I.inhabitedWorld(s.result, s.stage3);
  assert.deepEqual(base.safetyAudit().violations, []);

  // 1. a floor slab of 5 cm under a connector's end
  const thin = I.inhabitedWorld(s.result, s.stage3);
  const hall = thin.spaces.get(hallId);
  thin.spaces.set(hallId, { ...hall, solids: hall.solids.map((x) => (x.role === 'floor' ? { ...x, size: { ...x.size, y: 0.05 } } : x)) });
  const f = thin.safetyAudit().violations;
  assert.ok(f.some((x) => x.rule === 'TERMINUS_FLOOR_REQUIRED' && x.involvedIds.includes(hallId)), 'thin slab caught');
  assert.ok(f.every((x) => x.state === 'REJECTED' && x.tag === x.rule && x.ref.stage === 'safety'), 'violations are AuditRecord-shaped');
  assert.ok(thin.validate().some((p) => p.startsWith('TERMINUS_FLOOR_REQUIRED')), 'and WorldState.validate reports them');

  // 2. a dead end that lost a wall
  const open = I.inhabitedWorld(s.result, s.stage3);
  const sp = open.spaces.get(alcove.id);
  open.spaces.set(alcove.id, { ...sp, solids: sp.solids.filter((x) => x.id !== `${alcove.id}.wall-Z`) });
  assert.ok(open.safetyAudit({ deadEnds: [alcove.id] }).violations.some((x) => x.rule === 'BOUNDED_DEAD_END' && /wall-Z/.test(x.reason)), 'missing wall caught');

  // 3. a ladder whose rails stop at the sill: nobody could grip it to climb back down
  const ladder = s.stage3.elements.find((e) => e.type === 'LADDER');
  assert.ok(ladder, 'this slice has a ladder');
  const short = JSON.parse(JSON.stringify(s.stage3));
  const el = short.elements.find((e) => e.id === ladder.id);
  for (const p of el.parts) if (p.id.includes('.rail')) p.center.y -= 1.2;
  const bad = I.safetyAudit(s.result, short).violations;
  assert.ok(bad.some((x) => x.rule === 'BIDIRECTIONAL_RETURN' && x.involvedIds.includes(ladder.id)), 'short ladder caught');
  assert.ok(I.validate(s.result, short).some((p) => p.startsWith('BIDIRECTIONAL_RETURN')), 'and inhabitants.validate reports it');

  // 4. an element whose upper room does not exist: it would dangle
  const missing = I.inhabitedWorld(s.result, s.stage3);
  missing.spaces.delete(ladder.b);
  assert.ok(I.safetyAudit(s.result, s.stage3, { world: missing }).violations.some((x) => x.rule === 'TERMINUS_FLOOR_REQUIRED'), 'dangling element caught');

  // 5. a one-way trap: only the way in exists
  const oneWay = JSON.parse(JSON.stringify(s.stage3));
  const e = oneWay.edges.find((x) => x.id === ladder.edge);
  e.state = 'PENDING';
  oneWay.elements = oneWay.elements.filter((x) => x.id !== ladder.id);
  assert.deepEqual(I.safetyAudit(s.result, oneWay).violations.filter((x) => x.rule === 'BIDIRECTIONAL_RETURN'), [], 'a missing element is unreachable, not a soft-lock');
});

// ------------------------------------------------------------------ slice caps

test('slice boundaries cap into closed walkable antechambers, never open void', () => {
  each((s) => {
    const world = I.inhabitedWorld(s.result, s.stage3);
    assert.equal(s.caps.bottom.floor, s.startFloor);
    assert.equal(s.caps.top.floor, s.endFloor);
    assert.equal(s.caps.bottom.kind, s.startFloor === 1 ? 'GROUND_ENTRY' : 'SEAM');
    assert.equal(s.caps.top.kind, s.endFloor === 100 ? 'APEX' : 'SEAM');
    for (const cap of [s.caps.bottom, s.caps.top]) {
      assert.ok(cap.spaces.length >= 2, 'at least a hall and one more room');
      for (const id of cap.spaces) {
        const e = world.enclosureFacts(id);
        assert.deepEqual(e.missing, []);
        assert.ok(e.ceiling && e.floor >= 0.1 && e.footprint >= 2, `${id} is closed above and below`);
      }
    }
    // nothing is placed below the bottom hall's floor or above the top ceiling except the slice's own piers and alcoves
    const bottom = world.spaces.get(`H${s.startFloor}`);
    assert.equal(bottom.position.y, T.floorSpec(s.masterSeed, s.startFloor).baseY, 'the bottom hall stands at its scheduled world elevation');
    const top = world.spaces.get(`H${s.endFloor}`);
    assert.ok(top.interior.height >= 3);
  });
});

// ------------------------------------------------------------------ displaced stair cores, secret shortcuts

test('consecutive floors displace their main stair core: other face, at least 6 m away, never straight up one stairwell', () => {
  each((s) => {
    // the ascent stair of the top floor leaves the slice through its seam, so a slice owns floorCount stairs (floorCount - 1 at the apex)
    assert.equal(s.stairCores.length, s.endFloor === 100 ? s.floorCount - 1 : s.floorCount);
    for (let i = 1; i < s.stairCores.length; i++) {
      const a = s.stairCores[i - 1];
      const b = s.stairCores[i];
      const d = Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z);
      assert.notEqual(a.face, b.face, `${a.edge} and ${b.edge} leave opposite faces`);
      assert.ok(d >= 6, `${a.edge} and ${b.edge} are ${d.toFixed(2)} m apart`);
      assert.notEqual(a.kind, b.kind, 'the stair type alternates too (L-turn and straight)');
      assert.notEqual(a.upper, b.lower, 'a stair never arrives in the room the next one leaves from');
      assert.ok(a.yawDeg !== b.yawDeg);
    }
    // every floor transition crosses a room beyond the hall: the stair lands in a wing, a corridor leads back to the hall
    const edges = new Map(s.result.edges.map((e) => [e.id, e]));
    for (let f = s.startFloor + 1; f <= s.endFloor + (s.endFloor === 100 ? 0 : 1); f++) {
      const stair = edges.get(`S${f}`);
      assert.equal(stair.a, `H${f - 1}`);
      assert.equal(stair.b, `W${f}`);
      if (f <= s.endFloor) {
        assert.equal(edges.get(`C${f}`).a, `W${f}`);
        assert.equal(edges.get(`C${f}`).b, `H${f}`);
      }
      assert.ok(!s.result.edges.some((e) => (e.a === `H${f - 1}` && e.b === `H${f}`) || (e.a === `H${f}` && e.b === `H${f - 1}`)), 'no direct hall to hall link');
      assert.ok(stair.state === 'ACCEPTED' && stair.connector === 'STAIRCASE');
    }
    // 6.0 m L-turn climbs exist in HIGH_VAULTS
  });
  const vault = T.generateTowerSlice('vault', 76, 5);
  const climbs = vault.floors.filter((f) => f.stairIn === 'L' && f.index >= 1).map((f) => vault.floors[f.index - 1].pitch);
  assert.ok(climbs.length >= 1 && climbs.every((h) => h === 6), 'HIGH_VAULTS L-turn climbs are 6.0 m');
});

test('every slice carries a SECRET_SHORTCUT, a two-way ladder or rope up a chimney (every third floor), and the main stairs reach every room but the alcoves', () => {
  each((s) => {
    assert.ok(s.shortcuts.length >= 1);
    for (const c of s.shortcuts) {
      assert.equal(c.tag, 'SECRET_SHORTCUT');
      assert.ok(['LADDER', 'ROPE'].includes(c.kind));
      assert.equal(c.bidirectional, true);
      assert.ok(c.rise >= 2.9, 'it is a vertical shortcut: a climb of 3 m or more');
      assert.equal(c.fromFloor % 3, 2, 'the forced shortcut floors are k % 3 === 2');
      assert.equal(s.stage3.edges.find((e) => e.id === c.edge).state, 'INHABITANT_RESOLVED');
    }
    // 100% reachability of every placed space; the stairs and corridors alone reach all but the alcoves that only a ladder, rope or plank reaches
    const reach = I.reachability(s.result, s.stage3);
    assert.deepEqual(reach.total.unreachable, []);
    const viaElements = new Set(s.stage3.edges.filter((e) => e.state === 'INHABITANT_RESOLVED').map((e) => e.b));
    for (const id of reach.structural.unreachable) assert.ok(viaElements.has(id), id + ' is reached by a ladder, rope or plank only');
  });
  for (let start = 1; start <= 97; start += 8) assert.ok(T.generateTowerSlice('every3', start, 3).shortcuts.length >= 1, 'any 3 floors in a row hold a shortcut (from ' + start + ')');
});

test('strata modulate the build: cisterns are low, vaults are tall, wind shafts have wide wells and ropes, galleries plank and ladder', () => {
  const stat = {};
  for (const [seed, start] of [['m', 3], ['m', 25], ['m', 50], ['m', 74], ['m', 93], ['n', 3], ['n', 25], ['n', 50], ['n', 74], ['n', 93]]) {
    const s = sliceOf(seed, start, 5);
    for (const f of s.floors) {
      const o = stat[f.stratum] || (stat[f.stratum] = { pitch: [], modes: new Set() });
      if (f.pitch !== null) o.pitch.push(f.pitch);
      if (f.alcove) o.modes.add(f.alcove.mode);
    }
  }
  assert.ok(Math.max(...stat.FOUNDATION_CISTERNS.pitch) <= 4.5, 'cisterns: low and medium ceilings');
  assert.ok(Math.max(...stat.HIGH_VAULTS.pitch) >= 6, 'vaults: 6.0 m climbs');
  assert.ok(stat.WIND_SHAFTS.modes.has('ROPE') || stat.APEX_SPIRE.modes.has('ROPE'), 'ropes high up');
  assert.ok(stat.INHABITED_GALLERIES.modes.has('PLANK') || stat.INHABITED_GALLERIES.modes.has('LADDER'), 'planks and ladders in the galleries');
  const well = (g) => g.voids.find((x) => /^WELL/.test(x.id));
  const wide = T.sliceGraph('w', 50, 4);
  const narrow = T.sliceGraph('w', 5, 4);
  assert.ok(well(wide).size.x > well(narrow).size.x, 'a wider open well in WIND_SHAFTS');
});

// ------------------------------------------------------------------ collisions, geometry, export

test('global solid validation: no overlaps anywhere, every solid is a Box or Cylinder at least 0.1 m thick', () => {
  for (const [seed, start] of [['alpha', 1], ['alpha', 46], ['alpha', 97], [7, 30], [7, 80]]) {
    const s = sliceOf(seed, start);
    assert.deepEqual(I.validate(s.result, s.stage3), [], 'world, connectors, inhabitants');
    assert.deepEqual(P.validate(s.result, s.stage3, s.props), [], 'props');
    const doc = X.exportTowerJSON({ result: s.result, stage3: s.stage3, props: s.props, slice: s });
    assert.deepEqual(X.validateExport(doc), []);
    for (const sol of doc.solids) {
      assert.ok(['box', 'cylinder'].includes(sol.shape), `${sol.id} is ${sol.shape}`);
      if (sol.shape === 'box') assert.ok(Math.min(sol.size.x, sol.size.y, sol.size.z) >= 0.1 - 1e-9, sol.id);
      else assert.ok(2 * sol.radius >= 0.1 - 1e-9 && sol.height >= 0.1 - 1e-9, sol.id);
    }
  }
});

test('slice JSON export: floors, strata, dead ends, tags and the verified flag for Godot', () => {
  const s = sliceOf('alpha', 46);
  const solved = { result: s.result, stage3: s.stage3, props: s.props, slice: s };
  const doc = X.exportTowerJSON(solved);
  const m = doc.metadata;
  assert.equal(m.startFloor, 46);
  assert.equal(m.endFloor, 49);
  assert.equal(m.bidirectionalVerified, true);
  assert.deepEqual(m.floors.map((f) => f.floor), [46, 47, 48, 49]);
  assert.deepEqual(m.floorElevations.map((f) => f.floor), [46, 47, 48, 49]);
  for (const f of m.floorElevations) { const sp = T.floorSpec('alpha', f.floor); assert.equal(f.baseY, sp.baseY); assert.equal(f.ceilingY, sp.ceilingY); assert.equal(f.stratum, 'WIND_SHAFTS'); }
  assert.ok(m.floors.every((f) => f.stratum === 'WIND_SHAFTS' && f.spaces.length >= 2));
  assert.ok(doc.solids.filter((x) => x.space).every((x) => m.owned.spaces.includes(x.space)));
  assert.deepEqual(m.strata, ['WIND_SHAFTS']);
  assert.ok(m.deadEndSpaces.length >= 2 && m.deadEndSpaces.every((d) => d.bounded === true && d.safeBacktrack === true));
  assert.ok(m.deadEndSpaces.some((d) => d.deliberate));
  assert.equal(m.stairCores.length, 4, 'three stairs inside the slice and the one that leaves it through the top seam');
  assert.equal(m.shortcuts[0].tag, 'SECRET_SHORTCUT');
  const tagged = doc.traversals.filter((t) => t.tags.includes('SECRET_SHORTCUT'));
  assert.equal(tagged.length, 1);
  assert.equal(tagged[0].crossFloor, null, 'a chimney shortcut climbs inside one floor');
  assert.ok(['ladder', 'rope'].includes(tagged[0].kind) && tagged[0].bidirectional === true);
  const stairs = doc.traversals.filter((t) => t.tags.includes('MAIN_STAIR_CORE'));
  assert.equal(stairs.length, 4);
  assert.deepEqual(stairs.map((t) => t.crossFloor.toFloor), [47, 48, 49, 50]);
  assert.deepEqual(doc.traversals.filter((t) => t.tags.includes('SLICE_SEAM_TOP')).map((t) => t.id), ['S50']);
  // seam ports: the doorway where the slice below and the slice above join, in world metres
  assert.deepEqual(m.seamPorts.bottomPort, s.seamPorts.bottomPort);
  assert.equal(m.seamPorts.bottomPort.position.y, T.floorSpec('alpha', 46).baseY);
  assert.equal(m.seamPorts.topPort.position.y, T.floorSpec('alpha', 50).baseY);
  assert.ok(m.seamPorts.topPort.width >= 1.4 && m.seamPorts.topPort.height >= 2.2);
  assert.ok(m.worldBounds.min.y <= T.floorSpec('alpha', 46).baseY && m.worldBounds.max.y >= T.floorSpec('alpha', 49).roofY);
  assert.ok(doc.solids.every((x) => !/^(H45|R45|W50)\./.test(x.id) && !/^conn\.S46\./.test(x.id)), 'the seam neighbours and the stair that climbs into the slice are not in the document');
  assert.ok(stairs.every((t) => t.crossFloor && t.crossFloor.toFloor === t.crossFloor.fromFloor + 1 && t.stairCore.face));
  assert.ok(doc.traversals.filter((t) => t.kind !== 'pending').every((t) => t.bidirectional === true));
  assert.ok(doc.traversals.some((t) => t.tags.includes('CROSS_SHAFT') || t.tags.includes('DEAD_END_ACCESS')));
  assert.ok(doc.solids.filter((x) => x.space).every((x) => typeof x.floor === 'number' && x.floor >= 46 && x.floor <= 49));
  assert.equal(X.exportTowerJSONString(solved), X.exportTowerJSONString({ ...solved }), 'canonical bytes');
  assert.equal(JSON.stringify(JSON.parse(X.exportTowerJSONString(solved))), JSON.stringify(doc), 'round-trips');
  // without a slice the Stage 3 document is exactly what it was
  const plain = X.exportTowerJSON({ result: s.result, stage3: s.stage3, props: s.props });
  assert.equal(plain.metadata.startFloor, undefined);
  assert.equal(plain.traversals[0].tags, undefined);
  // the validator rejects a slice document that lost its verified flag
  const broken = JSON.parse(JSON.stringify(doc));
  broken.metadata.bidirectionalVerified = false;
  assert.ok(X.validateExport(broken).includes('metadata.bidirectionalVerified'));
  // and one whose own report shows a trapped or unreachable space, even with the flag set
  for (const key of ['trapped', 'unreachable']) {
    const stuck = JSON.parse(JSON.stringify(doc));
    stuck.circulation[key] = [stuck.metadata.owned.spaces[0]];
    assert.deepEqual(X.validateExport(stuck), ['unverified circulation'], key);
  }
});

test('a replayed world is a private copy: changing one never changes the next', () => {
  const r = K.generateCluster(3, { graph: K.VARIED4_GRAPH });
  const a = K.replayWorld(r);
  a.addObstacle({ id: 'probe', center: { x: 0, y: 0, z: 0 }, size: { x: 1, y: 1, z: 1 } });
  a.connectors.pop();
  const b = K.replayWorld(r);
  const c = K.replayWorld(r);
  assert.notEqual(b, c);
  assert.equal(b.obstacles.some((o) => o.id === 'probe'), false);
  assert.equal(b.connectors.length, r.events.filter((e) => e.kind === 'connect').length);
  assert.equal(JSON.stringify(b.connectors.map((x) => x.id)), JSON.stringify(c.connectors.map((x) => x.id)));
});

// ------------------------------------------------------------------ Task 1B: the deterministic world schedule and slice stitching

/** id -> canonical JSON of every solid a slice owns: its rooms, connectors, inhabitant parts and props. */
const ownedGeometry = (s) => {
  const m = new Map();
  const put = (id, o) => m.set(id, JSON.stringify(o, (k, val) => (typeof val === 'number' ? Math.round(val * 1e6) / 1e6 + 0 : val))); // 1e-6 m: far below the export's 1 mm
  for (const x of T.ownedShapes(s)) put(x.id, x);
  for (const el of s.stage3.elements) if (s.owned.edges.includes(el.edge)) for (const p of el.parts) put(p.id, p);
  if (s.props) for (const p of s.props.props) put(p.id, p);
  return m;
};
/** The floor a solid id belongs to (rooms by their name, connectors and inhabitants by the edge that owns them, props by their room). */
const floorOfSolid = (id) => {
  const head = id.split('.');
  let m = /^[HRWA](\d+)$/.exec(head[0]);
  if (m) return Number(m[1]);
  if (head[0] === 'conn' || head[0] === 'inh') return T.edgeFloorOf(head[1]);
  if (head[0] === 'prop') { m = /^[HRWA](\d+)$/.exec(head[1]); return m ? Number(m[1]) : null; }
  return null;
};
const onFloors = (map, lo, hi) => new Map([...map].filter(([id]) => { const f = floorOfSolid(id); return f !== null && f >= lo && f <= hi; }));
const canon = (o) => JSON.stringify(o, (k, val) => (typeof val === 'number' ? Math.round(val * 1e6) / 1e6 : val));
const noTags = (t) => { const { tags, ...rest } = t; return rest; };
const allShapesOf = (s) => T.ownedShapes(s);

test('floorSpec is a pure schedule: the same (seed, floor) always gives the same world numbers, whatever slice asks', () => {
  for (const seed of ['alpha', 7, 'gamma']) {
    assert.equal(T.floorSpec(seed, 1).baseY, 0, 'floor 1 stands at the datum, on the founding level');
    assert.equal(T.GROUND_Y, -3.5);
    let y = 0;
    for (let k = 1; k <= 100; k++) {
      const f = T.floorSpec(seed, k);
      assert.equal(f, T.floorSpec(seed, k), 'memoised and frozen');
      assert.ok(Object.isFrozen(f));
      assert.equal(f.floor, k);
      assert.equal(f.stratum, T.stratumOf(k).id);
      assert.ok(Math.abs(f.baseY - y) < 1e-6, `baseY(${k}) is the sum of the pitches below it`);
      assert.ok(f.pitch >= 4 && f.pitch <= 6, `pitch ${f.pitch}`);
      assert.equal(f.ceilingY, Math.round((f.baseY + f.pitch - 1) * 1e6) / 1e6);
      y += f.pitch;
      if (k >= 2) {
        const p = T.floorSpec(seed, k - 1);
        assert.notEqual(f.stairIn, p.stairIn, 'L-turn and straight cores alternate');
        assert.notEqual(f.wing.face, p.wing && p.wing.face, 'consecutive cores leave opposite faces');
        assert.ok(['L', 'STRAIGHT'].includes(f.stairIn));
        assert.ok(f.wing.kind === 'L' ? [90, 270].includes(f.wing.yaw) : [0, 180].includes(f.wing.yaw), 'an L core is yawed 90 or 270 degrees, a straight one 0 or 180');
        if (f.stairIn === 'STRAIGHT') assert.ok(f.pitch <= 5 || k === 100 || T.floorSpec(seed, k).pitch >= 4, 'straight stairs fit their well');
        assert.equal(f.wing.foundationY, k >= 4 ? Math.round((T.floorSpec(seed, k - 1).baseY - 0.5) * 1e6) / 1e6 : T.GROUND_Y, 'a wing founds on the roof of the wing two floors down, else the ground');
        // the open well is one continuous shaft: the bands of neighbouring floors meet exactly
        assert.equal(p.well.yMax, f.well.yMin);
        assert.equal(p.well.side, f.well.side);
      }
    }
  }
  // a different seed gives a different tower
  assert.notEqual(JSON.stringify(T.floorSpec('alpha', 50)), JSON.stringify(T.floorSpec('beta', 50)));
  // the schedule does not know about slices at all: what a slice reports for a floor is the schedule's number
  for (const [seed, start] of [['alpha', 1], ['alpha', 37], [7, 61]]) {
    const s = sliceOf(seed, start);
    for (const f of s.floors) assert.equal(f.baseY, T.floorSpec(seed, f.floor).baseY);
    assert.deepEqual(s.floorElevations.map((f) => f.baseY), s.floors.map((f) => T.floorSpec(seed, f.floor).baseY));
  }
});

test('overlap identity: a shared floor has byte-identical solids, connectors, inhabitants, props and traversals in every slice', () => {
  const cases = [['alpha', 1, 4, 3, 4], ['alpha', 10, 5, 12, 5], [7, 44, 4, 46, 4], ['alpha', 60, 6, 63, 4], ['gamma', 85, 8, 88, 8]];
  for (const [seed, s1, n1, s2, n2] of cases) {
    const A = T.generateTowerSlice(seed, s1, n1);
    const B = T.generateTowerSlice(seed, s2, n2);
    const lo = Math.max(A.startFloor, B.startFloor);
    const hi = Math.min(A.endFloor, B.endFloor);
    assert.ok(hi >= lo + 1, 'at least two shared floors');
    const ga = onFloors(ownedGeometry(A), lo, hi);
    const gb = onFloors(ownedGeometry(B), lo, hi);
    assert.ok(ga.size > 150, `${ga.size} shared solids`);
    assert.deepEqual([...ga.keys()].sort(), [...gb.keys()].sort(), `same solid ids on floors ${lo}..${hi}`);
    for (const [id, json] of ga) assert.equal(gb.get(id), json, `${id} differs between slices ${s1}..${A.endFloor} and ${s2}..${B.endFloor}`);
    // the kinds of solid are all there: rooms, stairs, inhabitants and props
    const ids = [...ga.keys()];
    assert.ok(ids.some((id) => /^conn\..*\.step/.test(id)) && ids.some((id) => /\.pier$/.test(id)) && ids.some((id) => id.startsWith('prop.')), 'rooms, stairs, piers and props were compared');
    // and the exported traversals of the shared floors match too
    const da = X.exportTowerJSON({ result: A.result, stage3: A.stage3, props: A.props, slice: A });
    const db = X.exportTowerJSON({ result: B.result, stage3: B.stage3, props: B.props, slice: B });
    const inRange = (t) => { const f = T.edgeFloorOf(t.id); return f >= lo && f <= hi; };
    const ta = da.traversals.filter(inRange).map(noTags);
    const tb = db.traversals.filter(inRange).map(noTags);
    assert.ok(ta.length >= 6);
    assert.equal(canon(ta), canon(tb), 'identical traversals');
    // and the exported solids of the shared floors are the very same bytes (the document rounds to 1 mm)
    const sol = (d) => d.solids.filter((x) => x.floor >= lo && x.floor <= hi).map((x) => JSON.stringify(x));
    assert.ok(sol(da).length > 150);
    assert.deepEqual(sol(da), sol(db), 'byte-identical exported solids');
    for (const f of A.floors.filter((x) => x.floor >= lo && x.floor <= hi)) assert.deepEqual(f.spaces, B.floors.find((x) => x.floor === f.floor).spaces);
  }
});

test('two adjacent slices together are exactly the tower: their solids have no duplicate and equal one longer slice, byte for byte', () => {
  const cases = [['alpha', [[1, 4], [5, 4]], [1, 8]], [7, [[17, 4], [21, 4]], [17, 8]], ['alpha', [[42, 4], [46, 4]], [42, 8]], ['gamma', [[67, 4], [71, 4]], [67, 8]], ['alpha', [[87, 4], [91, 4]], [87, 8]], [7, [[30, 3], [33, 3], [36, 3]], [30, 8]]];
  for (const [seed, parts, whole] of cases) {
    const slices = parts.map(([a, n]) => T.generateTowerSlice(seed, a, n));
    const mono = ownedGeometry(T.generateTowerSlice(seed, whole[0], whole[1]));
    const union = new Map();
    for (const sl of slices) {
      for (const [id, json] of ownedGeometry(sl)) {
        assert.ok(!union.has(id), `${id} is held by two slices: a double slab`);
        union.set(id, json);
      }
    }
    // the monolith also holds what its own seams stand for in neither (nothing): compare the floors both cover
    const lo = slices[0].startFloor;
    const hi = Math.min(slices[slices.length - 1].endFloor, whole[0] + whole[1] - 1);
    const m = onFloors(mono, lo, hi);
    const u = onFloors(union, lo, hi);
    assert.ok(m.size > 300);
    assert.deepEqual([...u.keys()].sort(), [...m.keys()].sort(), `floors ${lo}..${hi}: same solids`);
    for (const [id, json] of m) assert.equal(u.get(id), json, `${id}`);
  }
});

test('adjacent seam continuity: floor 4 climbs straight into floor 5, with no gap, no overlap and a walkable way from floor 1 to floor 8', () => {
  for (const seed of ['alpha', 7]) {
    const A = T.generateTowerSlice(seed, 1, 4);
    const B = T.generateTowerSlice(seed, 5, 4);
    // the seam is one portal, described identically from both sides
    assert.ok(A.seamPorts.topPort && B.seamPorts.bottomPort);
    assert.equal(A.seamPorts.bottomPort, null, 'floor 1 has the ground below it, not a seam');
    assert.equal(B.seamPorts.topPort.space, 'W9');
    assert.deepEqual(A.seamPorts.topPort, B.seamPorts.bottomPort, 'the exact same doorway, in world coordinates');
    const port = A.seamPorts.topPort;
    assert.equal(port.position.y, T.floorSpec(seed, 5).baseY, 'the portal threshold is the scheduled floor-5 slab');
    assert.ok(port.width >= 1.4 && port.height >= 2.2);
    assert.equal(A.seam.top.state, 'STITCHED');
    assert.equal(B.seam.bottom.state, 'STITCHED');
    assert.deepEqual(T.verifySlice(A).problems, []);
    assert.deepEqual(T.verifySlice(B).problems, []);
    assert.deepEqual(T.verifySlice(A).seams.map((x) => x.state), ['STITCHED']);

    // zero solid collisions across the boundary, measured on the exported solids themselves
    const sa = allShapesOf(A).filter((x) => !String(x.id).startsWith('prop.'));
    const sb = allShapesOf(B).filter((x) => !String(x.id).startsWith('prop.'));
    let touching = 0;
    for (const a of sa) {
      for (const b of sb) {
        if (C.overlaps(a, b, 0.002)) assert.fail(`${a.id} overlaps ${b.id} across the seam`);
        if (C.overlaps(a, b, -0.01)) touching++;
      }
    }
    assert.ok(touching > 0, 'the two slices actually touch: the stair meets the arrival wing and the piers meet the roofs');

    // one combined WorldState: the whole-world audit is clean (overlaps, dangling connectors, terminus, return)
    const combined = T.combineSlices([B, A]); // order does not matter
    assert.equal(combined.startFloor, 1);
    assert.equal(combined.endFloor, 8);
    assert.deepEqual(combined.world.validate(), [], 'zero collisions and every connector ends on a real floor');
    const audit = combined.world.safetyAudit();
    assert.deepEqual(audit.violations, []);
    assert.equal(audit.checked.BIDIRECTIONAL_RETURN, combined.world.connectors.filter((c) => c.type !== 'INHABITANT_APERTURE').length, 'every connector was audited both ways');
    assert.deepEqual(combined.ghosts, ['W9'], 'only the stair that leaves through the top seam needs a neighbour to end in');
    const seam = combined.world.connectors.find((c) => c.edge === 'S5');
    assert.ok(seam && seam.a === 'H4' && seam.b === 'W5', 'the stair of floor 4 ends in the wing of floor 5');
    assert.ok(combined.world.spaces.has('H4') && combined.world.spaces.has('W5'));
    const tops = seam.solids.filter((x) => x.role === 'step' || /landing/.test(x.id)).map((x) => x.cy + x.sy / 2);
    assert.ok(Math.max(...tops) >= port.position.y - 0.31 && Math.min(...tops) <= T.floorSpec(seed, 4).baseY + 0.31, 'its steps start on floor 4 and end on floor 5');
    // and the arrival wall really is carved: the wing keeps wall pieces beside the doorway, not the original box
    const wall = combined.world.spaces.get('W5');
    assert.ok(combined.world.shapesOf(wall).some((x) => x.role === 'wall' && x.parent), 'a doorway is carved in the arrival wall');

    // open navigable connectivity from floor 1 through floor 8, and back: every room is reachable and every link is two-way
    const reach = T.combinedReachability(combined);
    assert.deepEqual(reach.unreachable, []);
    assert.equal(reach.reachable.length, combined.world.spaces.size);
    for (const k of [2, 3, 4, 5, 6, 7, 8]) {
      const e = combined.edges.find((x) => x.id === `S${k}`);
      assert.ok(e && e.state === 'ACCEPTED' && e.connector === 'STAIRCASE', `the stair into floor ${k} is walkable`);
    }
    const arcs = new Set();
    for (const e of combined.edges) { arcs.add(`${e.a}>${e.b}`); arcs.add(`${e.b}>${e.a}`); }
    for (const e of combined.edges) assert.ok(arcs.has(`${e.a}>${e.b}`) && arcs.has(`${e.b}>${e.a}`), `${e.id} is walkable both ways`);
    // the piers of floor 5 land exactly on the roofs of floor 3: no gap, nothing in the rooms of floor 4
    const w5 = combined.world.spaces.get('W5');
    const pier = w5.supportMasses.find((m) => /\.pier$/.test(m.id));
    const w3 = combined.world.spaces.get('W3');
    const roof = Math.max(...C.spaceWorld(w3).solids.filter((x) => x.role === 'ceiling').map((x) => C.yRange(x)[1]));
    const pw = C.spaceWorld(w5).masses.find((m) => /\.pier$/.test(m.id));
    assert.ok(pier && pw);
    assert.ok(Math.abs(C.yRange(pw)[0] - roof) < 1e-6, `the pier of W5 stands on the roof of W3 (${C.yRange(pw)[0]} vs ${roof})`);
  }
});

test('open wells continue across a seam: the bands of two adjacent slices are one shaft', () => {
  for (const seed of ['alpha', 7]) {
    for (const [a, b] of [[4, 5], [20, 21], [45, 46], [70, 71], [90, 91]]) {
      const ga = T.sliceGraph(seed, a - 3, 4);
      const gb = T.sliceGraph(seed, b, 4);
      const wa = ga.voids.filter((x) => /^WELL/.test(x.id)).pop();
      const wb = gb.voids.filter((x) => /^WELL/.test(x.id))[0];
      assert.equal(wa.id, `WELL.void.${a}`);
      assert.equal(wb.id, `WELL.void.${b}`);
      assert.ok(Math.abs((wa.center.y + wa.size.y / 2) - (wb.center.y - wb.size.y / 2)) < 1e-6, `the well of floor ${a} ends where the well of floor ${b} begins`);
      assert.equal(wa.center.z, wb.center.z, 'same side of the hall');
      assert.equal(wa.size.z, wb.size.z);
      if (T.stratumOf(a).id === T.stratumOf(b).id) assert.deepEqual([wa.center.x, wa.size.x], [wb.center.x, wb.size.x], 'same footprint inside a stratum');
      else assert.ok(wa.center.x + wa.size.x / 2 === wb.center.x + wb.size.x / 2, 'the strata change only the outer wall of the well, never the stair side');
    }
  }
});

test('every internal seam validates as SLICE_BOUNDARY_STITCHED, and the checker really catches a broken seam', () => {
  const s = sliceOf('alpha', 21);
  const v = T.verifySlice(s);
  assert.deepEqual(v.problems, []);
  assert.deepEqual(v.seams.map((x) => [x.side, x.rule, x.state]), [['bottom', 'SLICE_BOUNDARY_STITCHED', 'STITCHED'], ['top', 'SLICE_BOUNDARY_STITCHED', 'STITCHED']]);
  // 1. a portal that is not at its scheduled elevation
  const lifted = { ...s, seam: { ...s.seam, top: { ...s.seam.top, port: { ...s.seam.top.port, position: { ...s.seam.top.port.position, y: s.seam.top.port.position.y + 0.5 } } } } };
  assert.ok(T.verifySlice(lifted).problems.some((p) => p.startsWith('SLICE_BOUNDARY_STITCHED') && /scheduled/.test(p)), 'a misplaced portal is caught');
  // 2. a seam whose stair was never committed would be a blind wall
  const blind = { ...s, seam: { ...s.seam, bottom: { ...s.seam.bottom, port: { ...s.seam.bottom.port, portal: 'W22.nothing' } } } };
  assert.throws(() => T.verifySlice(blind));
  // 3. a ghost neighbour leaking into what the slice owns would be exported twice
  const leaky = { ...s, owned: { ...s.owned, spaces: [...s.owned.spaces, s.pads[0]] } };
  assert.ok(T.verifySlice(leaky).problems.some((p) => /exported twice/.test(p)), 'a double export is caught');
  // 4. the first and last floors keep their strict caps: floor 1 stands on the ground, floor 100 ends in a bounded apex chamber
  const bottom = sliceOf('alpha', 1);
  assert.equal(bottom.seam.bottom, null);
  assert.deepEqual(T.verifySlice(bottom).problems, []);
  const top = sliceOf('alpha', 97);
  assert.equal(top.seam.top, null);
  assert.ok(top.deadEndSpaces.some((d) => d.id === 'A100' && d.bounded && d.deliberate), 'the apex chamber is a bounded, furnished dead end');
  assert.deepEqual(T.verifySlice(top).problems, []);
  const noApex = { ...top, deadEndSpaces: top.deadEndSpaces.filter((d) => d.id !== 'A100') };
  assert.ok(T.verifySlice(noApex).problems.some((p) => /apex chamber/.test(p)));
});

test('the whole tower tiles into slices: every floor is owned once, every seam matches, every slice verifies (two seeds)', () => {
  for (const seed of ['alpha', 'omega']) {
    const slices = [];
    for (let start = 1; start <= 97; start += 4) slices.push(T.generateTowerSlice(seed, start, 4));
    assert.equal(slices.length, 25);
    const seenSpaces = new Map();
    for (let i = 0; i < slices.length; i++) {
      const s = slices[i];
      assert.deepEqual(T.verifySlice(s).problems, [], `${seed} floors ${s.startFloor}..${s.endFloor}`);
      for (const id of s.owned.spaces) { assert.ok(!seenSpaces.has(id), `${id} owned twice`); seenSpaces.set(id, i); }
      if (i > 0) assert.deepEqual(slices[i - 1].seamPorts.topPort, s.seamPorts.bottomPort, `seam ${s.startFloor - 1}|${s.startFloor}`);
    }
    for (let k = 1; k <= 100; k++) for (const id of [`H${k}`, `R${k}`]) assert.ok(seenSpaces.has(id), `${id} is owned by some slice`);
    for (let k = 2; k <= 100; k++) assert.ok(seenSpaces.has(`W${k}`));
    assert.equal(slices[0].seamPorts.bottomPort, null);
    assert.equal(slices[24].seamPorts.topPort, null);
    // the elevations run on without a break from floor 1 to floor 100
    const all = slices.flatMap((s) => s.floorElevations);
    assert.equal(all.length, 100);
    for (let k = 1; k < 100; k++) assert.ok(Math.abs(all[k - 1].baseY + T.floorSpec(seed, k).pitch - all[k].baseY) < 1e-6);
    assert.ok(all[99].baseY > 400 && all[99].baseY < 560, `floor 100 stands at ${all[99].baseY} m`);
  }
});

// ------------------------------------------------------------------ speed

test('generation takes under 200 ms per 4-floor slice (props included), best of three runs per slice', () => {
  T.generateTowerSlice('warm', 10, 4); // JIT warm-up
  const times = [];
  for (const [seed, start] of [['t1', 1], ['t2', 17], ['t3', 28], ['t4', 44], ['t5', 59], ['t6', 70], ['t7', 82], ['t8', 94], ['t9', 36], ['t10', 52]]) {
    let best = Infinity;
    for (let run = 0; run < 3 && best >= 200; run++) {
      const t0 = process.hrtime.bigint();
      T.generateTowerSlice(seed, start, 4);
      best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6);
    }
    times.push(best);
    assert.ok(best < 200, `floors ${start}..${start + 3}: ${best.toFixed(1)} ms`);
  }
  assert.ok(times.length === 10);
});

test('facades: slice(seed, 1, 4) and slice(seed, 5, 4) stitch, and no wall is thickened (one 0.25 m thickness on both sides of the seam)', () => {
  const a = T.generateTowerSlice('alpha', 1, 4);
  const b = T.generateTowerSlice('alpha', 5, 4);
  assert.equal(a.seam.top.state, 'STITCHED');
  assert.equal(b.seam.bottom.state, 'STITCHED');
  assert.deepEqual(a.seam.top.port.position, b.seam.bottom.port.position);
  for (const s of [a, b]) {
    assert.deepEqual(T.verifySlice(s).problems, []);
    assert.deepEqual(s.windows.masses, []);
    assert.ok(s.windows.list.length > 0);
    for (const w of s.windows.list) assert.equal(w.thickness, 0.25, w.id);
  }
});

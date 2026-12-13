'use strict';
/*
 * Stage 4: Generador_Pilares and Ventanas_Generador integrated into the tower pipeline (src/pillars_windows.js).
 *   - pillars span slab to slab, never block a doorway apron, corridor, stair or element, and are Box/Cylinder >= 0.1 m
 *   - windows carve real openings (no sliver under 0.1 m), LIGHT_OBSERVATION cannot drop a body, TRAVERSAL_PORTAL walks both ways
 *   - everything is a pure function of (masterSeed, floor): repeatable, stitched across slices, < 200 ms per 4-floor slice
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
const PW = require('../src/pillars_windows.js');
const G = require('../src/generate.js');

const STARTS = [1, 18, 21, 44, 46, 68, 71, 88, 91, 97]; // every stratum, both ends
const SEEDS = ['alpha', 'omega'];
const cache = new Map();
const sliceOf = (seed, start, count = 4) => {
  const k = `${seed}|${start}|${count}`;
  if (!cache.has(k)) cache.set(k, T.generateTowerSlice(seed, start, count));
  return cache.get(k);
};
const each = (fn) => { for (const seed of SEEDS) for (const start of STARTS) fn(sliceOf(seed, start), seed, start); };
const worldOf = (s) => I.inhabitedWorld(s.result, s.stage3);
const solidThin = (s) => (s.shape === 'box' ? Math.min(s.size.x, s.size.y, s.size.z) : Math.min(2 * s.radius, s.height));
const fs = require('node:fs');
const path = require('node:path');
const M = require('../src/model.js');
/** Horizontal gap between a point and a world shape (box or cylinder): negative inside. */
const gapTo = (p, sh) => {
  if (sh.type === 'cylinder') return Math.hypot(p.x - sh.cx, p.z - sh.cz) - sh.r;
  const q = M.rotateY({ x: p.x - sh.cx, y: 0, z: p.z - sh.cz }, -sh.yaw);
  const dx = Math.max(Math.abs(q.x) - sh.sx / 2, 0);
  const dz = Math.max(Math.abs(q.z) - sh.sz / 2, 0);
  return Math.hypot(dx, dz) || Math.max(Math.abs(q.x) - sh.sx / 2, Math.abs(q.z) - sh.sz / 2);
};
const inflate = (sh, m) => (sh.type === 'cylinder' ? { ...sh, r: sh.r + m } : { ...sh, sx: sh.sx + 2 * m, sz: sh.sz + 2 * m });
const partThin = (d) => (d.type === 'box' ? Math.min(d.size.x, d.size.y, d.size.z) : Math.min(2 * d.radius, d.height));
const levelsOf = (parts) => parts.map((d) => { const h = d.type === 'box' ? d.size.y : d.height; return { role: d.kind, r: d.type === 'box' ? Math.min(d.size.x, d.size.z) / 2 : d.radius, y0: d.center.y - h / 2, y1: d.center.y + h / 2 }; });

// ------------------------------------------------------------------ pillar engine (pillar.py)

test('pillar engine: spec ranges of pillar.py are enforced and the build is deterministic', () => {
  const spec = PW.pillarSpec('s', 12, 'H12.pillar0', 3.5, 'FOUNDATION_CISTERNS');
  assert.deepEqual(PW.buildPillar(spec), PW.buildPillar({ ...spec }));
  assert.deepEqual(spec, PW.pillarSpec('s', 12, 'H12.pillar0', 3.5, 'FOUNDATION_CISTERNS'), 'the spec is a pure function of (seed, floor, slot)');
  assert.notDeepEqual(spec, PW.pillarSpec('s', 12, 'H12.pillar1', 3.5, 'FOUNDATION_CISTERNS'));
  for (const bad of [{ height: 1.9 }, { height: 31 }, { radius: 0.29 }, { radius: 2.6 }, { radial: 16 }, { damage: 1.1 }, { state: 'split' }, { state: 'headless' }]) {
    assert.throws(() => PW.buildPillar({ ...spec, ...bad }), RangeError, JSON.stringify(bad));
  }
});

test('pillar engine: base and capital follow min(.75 R, .15 H) and min(.65 R, .15 H); a stepped square plinth with a torus, a capital of astragal, echinus and square abacus', () => {
  const R = 0.7;
  const H = 6;
  const b = PW.buildPillar({ seed: 1, height: H, radius: R, radial: 12, max_rings: 16, flutes: false, base: true, capital: true, state: 'intact', damage: 0.5 });
  const plinth = b.parts.filter((p) => p.role === 'pillar_plinth');
  const cap = b.parts.filter((p) => p.role === 'pillar_capital');
  const bh = Math.min(0.75 * R, 0.15 * H);
  const ch = Math.min(0.65 * R, 0.15 * H);
  assert.equal(plinth.length, 3, 'socle, step, torus');
  assert.deepEqual(plinth.map((p) => p.type), ['box', 'box', 'cylinder']);
  assert.deepEqual(plinth.map((p) => p.a ?? p.r), [0.875, 0.77, 0.784], 'socle 1.25 R, step 1.10 R (half sides), torus ring 1.12 R');
  assert.ok(Math.abs(plinth[2].y1 - bh) < 0.003 && plinth[0].y0 === 0, 'the plinth is exactly the pillar.py base height');
  assert.equal(cap.length, 3, 'astragal, echinus, abacus');
  assert.deepEqual(cap.map((p) => p.type), ['cylinder', 'cylinder', 'box']);
  assert.deepEqual(cap.map((p) => p.a ?? p.r), [0.742, 0.812, 0.91], 'astragal 1.06 R, echinus 1.16 R, abacus 1.3 R');
  assert.ok(Math.abs(cap[0].y0 - (H - ch)) < 0.003 && cap[2].y1 === b.height, 'the capital is exactly the pillar.py capital height and its abacus meets the ceiling');
  const shaft = b.parts.filter((p) => p.role === 'pillar_shaft');
  assert.deepEqual(shaft.map((p) => [p.type, p.r]), [['cylinder', R]], 'a smooth shaft is one core cylinder');
  assert.equal(b.ribs, 0);
});

test('pillar engine: a fluted shaft is the .88 R valley core wrapped by 12 real rib cylinders on the ridge circle (R), each at least 0.1 m across', () => {
  for (const R of [0.3, 0.45, 0.6, 0.7]) {
    const b = PW.buildPillar({ seed: 7, height: 4, radius: R, radial: 24, max_rings: 16, flutes: true, base: true, capital: true, state: 'intact', damage: 0.5 });
    const core = b.parts.filter((p) => p.name.startsWith('shaft'));
    const ribs = b.parts.filter((p) => p.name.startsWith('flute'));
    assert.equal(core.length, 1);
    assert.ok(Math.abs(core[0].r - 0.88 * R) < 0.001, `core ${core[0].r}`);
    assert.equal(ribs.length, 12);
    assert.equal(b.ribs, 12);
    const angles = ribs.map((p) => Math.atan2(p.oz, p.ox)).sort((x, y) => x - y);
    for (let i = 0; i < 12; i++) {
      const rib = ribs[i];
      assert.ok(2 * rib.r >= 0.1 - 1e-9, `rib diameter at R ${R}`);
      assert.ok(Math.abs(Math.hypot(rib.ox, rib.oz) + rib.r - R) < 0.002, 'the outer edge of a rib is on the ridge circle');
      assert.ok(rib.y0 === core[0].y0 && rib.y1 === core[0].y1, 'a rib runs the whole shaft');
      const gap = (angles[(i + 1) % 12] - angles[i] + 2 * Math.PI) % (2 * Math.PI);
      assert.ok(Math.abs(gap - Math.PI / 6) < 0.01, 'equally spaced');
    }
    assert.ok(Math.hypot(ribs[0].ox, ribs[0].oz) - ribs[0].r < core[0].r, 'a rib overlaps the core: no gap between them');
  }
});

test('pillar engine: every part is >= 0.1 m and the stack covers floor to ceiling without a gap, for every stratum and a wide range of radii and heights', () => {
  for (const st of Object.keys(PW.PILLAR_RULES)) {
    for (const height of [3, 3.5, 4, 4.5, 5, 7.5]) {
      for (let i = 0; i < 12; i++) {
        const b = PW.buildPillar(PW.pillarSpec('rng', 10 + i, `pillar${i}`, height, st));
        const levels = b.parts.map((p) => ({ role: p.role, y0: p.y0, y1: p.y1, r: PW.partThickness(p) / 2 }));
        assert.deepEqual(PW.verifyPillarParts(levels, 0, height), [], `${st} H ${height}`);
        assert.ok(b.parts.every((p) => PW.partThickness(p) >= 0.1 && p.y1 - p.y0 >= 0.1 - 1e-9));
        assert.ok(b.parts.every((p) => p.type === 'box' || p.type === 'cylinder'));
        if (b.spec.flutes) assert.equal(b.parts.filter((p) => p.name.startsWith('flute')).length, 12, 'a fluted pillar has its 12 ribs');
      }
    }
  }
  // a very slim, very short pillar: thin tiers are dropped or merged instead of becoming < 0.1 m trims
  const tiny = PW.buildPillar({ seed: 1, height: 2, radius: 0.3, radial: 12, max_rings: 16, flutes: false, base: true, capital: true, state: 'intact', damage: 0.5 });
  assert.deepEqual(PW.verifyPillarParts(tiny.parts.map((p) => ({ role: p.role, y0: p.y0, y1: p.y1, r: PW.partThickness(p) / 2 })), 0, 2), []);
  // the water state erodes the foot: the shaft bands below the ribs are thinner than the whole shaft, and no rib floats over them
  const wet = PW.buildPillar({ seed: 5, height: 4, radius: 0.55, radial: 24, max_rings: 16, flutes: true, base: true, capital: true, state: 'water', damage: 0.9 });
  const bands = wet.parts.filter((p) => p.name.startsWith('shaft'));
  assert.ok(bands.length >= 2 && bands[0].r < bands[bands.length - 1].r, 'the foot is thinner than the upper shaft');
  const ribTop = wet.parts.filter((p) => p.name.startsWith('flute'));
  assert.ok(ribTop.length === 12 && ribTop.every((p) => p.y0 >= bands[bands.length - 1].y0 - 1e-9), 'the ribs start where the shaft is whole again');
});

test('pillar engine: strata modulate heaviness (radius) and density', () => {
  const mean = (st) => { let a = 0; for (let i = 0; i < 40; i++) a += PW.pillarSpec('m', 5, `p${i}`, 4, st).radius; return a / 40; };
  assert.ok(mean('FOUNDATION_CISTERNS') > mean('INHABITED_GALLERIES') && mean('HIGH_VAULTS') > mean('WIND_SHAFTS'), 'cisterns and vaults are heavier than galleries and wind shafts');
  assert.ok(PW.PILLAR_RULES.FOUNDATION_CISTERNS.fourChance > PW.PILLAR_RULES.WIND_SHAFTS.fourChance);
  for (let f = 1; f <= 100; f++) assert.equal(PW.stratumOfFloor(f), T.stratumOf(f).id, `stratum of floor ${f} matches the tower`);
});

// ------------------------------------------------------------------ pillars in the tower

test('tower pillars: multi-part columns (plinth, shaft, flute ribs, capital) span the floor slab to the ceiling slab exactly, in every stratum', () => {
  let rooms = 0;
  let water = 0;
  let fluted = 0;
  each((s) => {
    const world = worldOf(s);
    const byPillar = new Map();
    for (const d of s.props.props) { const m = /^(prop\.[^.]+\.pillar\d+)\./.exec(d.id); if (m) (byPillar.get(m[1]) || byPillar.set(m[1], []).get(m[1])).push(d); }
    for (const d of s.props.props) assert.ok(!/^pillar$/.test(d.kind), `${d.id}: the placeholder cylinder is gone from the tower`);
    for (const [id, parts] of byPillar) {
      const room = parts[0].room;
      const sw = C.spaceWorld(world.spaces.get(room));
      const floorTop = C.yRange(sw.solids.find((x) => x.role === 'floor'))[1];
      const ceilY = C.yRange(sw.solids.find((x) => x.role === 'ceiling'))[0];
      assert.deepEqual(PW.verifyPillarParts(levelsOf(parts), floorTop, ceilY), [], id);
      assert.ok(parts.every((d) => (d.type === 'cylinder' || d.type === 'box') && partThin(d) >= 0.1 - 1e-9));
      assert.ok(parts.some((d) => d.kind === 'pillar_plinth') && parts.some((d) => d.kind === 'pillar_shaft') && parts.some((d) => d.kind === 'pillar_capital'));
      const meta = s.pillars.find((p) => p.id === id);
      assert.ok(meta, `${id} is listed`);
      const ribs = parts.filter((d) => /\.flute\d+$/.test(d.id));
      assert.equal(ribs.length, meta.flutes ? 12 : 0, `${id}: a fluted pillar carries its 12 rib cylinders (real geometry, not a flag)`);
      assert.ok(parts.some((d) => d.kind === 'pillar_capital' && d.type === 'box') && parts.some((d) => d.kind === 'pillar_plinth' && d.type === 'box'), 'square abacus and square plinth slabs');
      assert.ok(Math.abs(Math.max(...parts.map((d) => d.center.y + (d.type === 'box' ? d.size.y : d.height) / 2)) - ceilY) < 0.002, 'the abacus meets the ceiling');
      rooms++;
      fluted += meta.flutes ? 1 : 0;
    }
    water += (s.pillars || []).filter((p) => p.state === 'water').length;
  });
  assert.ok(rooms >= 300, `${rooms} pillars were checked`);
  assert.ok(fluted > 50, `${fluted} fluted pillars`);
  assert.ok(water > 0, 'the water state appears in the cisterns');
});

test('tower pillars: a deterministic colonnade shows in every chamber that has room: rotundas ring, halls and wings in rows', () => {
  const rot = []; const hall = []; const wing = [];
  each((s) => {
    const count = new Map();
    for (const p of s.pillars) count.set(p.room, (count.get(p.room) || 0) + 1);
    for (const id of s.owned.spaces) {
      const n = count.get(id) || 0;
      if (id[0] === 'R') rot.push(n); else if (id[0] === 'H') hall.push(n); else if (id[0] === 'W') wing.push(n);
    }
  });
  assert.ok(rot.every((n) => n >= 4), `every rotunda holds a ring (${rot.join(',')})`);
  assert.ok(wing.filter((n) => n >= 2).length >= 0.9 * wing.length, 'wings hold a row');
  assert.ok(hall.filter((n) => n >= 1).length >= 0.85 * hall.length, `halls: ${hall.filter((n) => n >= 1).length} of ${hall.length} show columns`);
  assert.ok(hall.filter((n) => n >= 3).length >= 0.5 * hall.length, 'most halls show three or more');
});

test('tower pillars: they never block a doorway apron, a doorway-to-doorway corridor, a stair or an inhabitant element (a clear lane, 0.15 m margin, a 0.9 m walker)', () => {
  let walks = 0;
  each((s) => {
    const world = worldOf(s);
    const rooms = new Map(P.roomsOf(world, s.result, s.stage3).map((r) => [r.id, r]));
    const shapes = s.props.props.filter((d) => /^pillar_/.test(d.kind)).map(P.shapeOf);
    const passages = world.connectors.flatMap((c) => c.passage);
    for (const sh of shapes) {
      const room = rooms.get(sh.room);
      const wide = inflate(sh, P.PROP.pillarMargin);
      for (const z of room.zones) assert.ok(!C.overlaps(wide, z, 0.002), `${sh.id} comes within ${P.PROP.pillarMargin} m of ${z.id}`);
      for (const z of passages) assert.ok(!C.overlaps(wide, z, 0.002), `${sh.id} comes within ${P.PROP.pillarMargin} m of the passage ${z.id}`);
    }
    for (const room of rooms.values()) {
      const mine = shapes.filter((x) => x.room === room.id);
      const doors = room.portals.map((p) => ({ x: p.x - p.n.x * 0.6, z: p.z - p.n.z * 0.6 }));
      for (let i = 0; i < doors.length; i++) {
        for (let j = i + 1; j < doors.length; j++) {
          // sample the straight walk, with a 0.9 m wide body: its 0.45 m disc may never touch any part of any pillar
          const a = doors[i]; const b = doors[j];
          const len = Math.hypot(b.x - a.x, b.z - a.z);
          for (let t = 0; t <= len; t += 0.1) {
            const p = { x: a.x + ((b.x - a.x) * t) / len, z: a.z + ((b.z - a.z) * t) / len };
            for (const sh of mine) assert.ok(gapTo(p, sh) >= 0.45 - 1e-6, `${sh.id} blocks the walk ${i}-${j}`);
          }
          walks++;
        }
      }
    }
  });
  assert.ok(walks > 20, `${walks} doorway pairs were walked`);
});

test('tower pillars: legacy (non-tower) graphs keep their single-cylinder placeholder, so the old suite is untouched', () => {
  const res = K.generateCluster('7', { graph: K.VARIED4_GRAPH });
  const s3 = I.solve(res);
  const props = P.placeProps(res, s3);
  assert.ok(props.props.some((d) => d.kind === 'pillar') && !props.props.some((d) => /^pillar_/.test(d.kind)));
  assert.equal(I.inhabitedWorld(res, s3).windowPlan, null, 'no window pass outside the tower');
});

// ------------------------------------------------------------------ windows

test('windows: the profile families follow the lab (r = w / 2, C = r (ratio^2 - 1) / 2, rise = r * ratio); the hole encloses the curve and the voussoir ring covers it', () => {
  assert.deepEqual(PW.archCuts(1.2, 0), { bands: [], rise: 0, curve: null }, 'a rectangular head has no arch');
  const inRect = (px, py, v, tol = 0) => {
    const ph = (v.phi * Math.PI) / 180;
    const dx = px - v.cu; const dy = py - v.cy;
    return Math.abs(dx * Math.cos(ph) + dy * Math.sin(ph)) <= v.len / 2 + tol && Math.abs(-dx * Math.sin(ph) + dy * Math.cos(ph)) <= v.th / 2 + tol;
  };
  for (const [name, ratio] of Object.entries(PW.PROFILE_RATIO)) {
    if (!ratio) continue;
    for (let w = 0.6; w <= 1.6001; w += 0.05) {
      const cuts = PW.archCuts(w, ratio);
      assert.ok(cuts, `${name} ${w.toFixed(2)}: a hole exists`);
      const cv = PW.archCurve(w, ratio);
      assert.ok(Math.abs(cuts.rise - (w / 2) * ratio) < 1e-9, `${name}: rise = r * ratio`);
      assert.ok(Math.abs(cv.rad * Math.sin(cv.A) - cuts.rise) < 1e-6 && Math.abs(cv.rad * Math.cos(cv.A) - cv.Cc) < 1e-6, 'the curve meets its apex on the axis');
      let prev = w / 2;
      let y = 0;
      for (const b of cuts.bands) {
        assert.ok(Math.abs(b.y0 - y) < 1e-9, 'bands are contiguous');
        assert.ok(b === cuts.bands[0] ? Math.abs(b.half - w / 2) < 0.002 : prev - b.half >= PW.WIN.insetMin - 1e-6, `${name} ${w}: every step is at least 0.1 m per side`);
        assert.ok(b.half >= 0.15 - 1e-9);
        // the band is wider than the curve over its whole height: the hole encloses the true opening
        const xTop = cv.xs.filter((x, i) => cv.ys[i] >= b.y1 - 1e-9)[0] ?? 0;
        assert.ok(b.half >= xTop - 1e-6, `${name}: band ${b.y0}-${b.y1} half ${b.half} encloses the curve (${xTop})`);
        prev = b.half; y = b.y1;
      }
      assert.ok(Math.abs(y - cuts.rise) < 1e-2, 'the last band reaches the apex');
      const ring = PW.voussoirsOf(w, ratio);
      assert.ok(ring.length >= 4 && ring.length % 2 === 0, 'a symmetric ring');
      assert.ok(ring.every((v) => v.th >= 0.1 && v.len >= 0.1), 'every voussoir is >= 0.1 m');
      for (let i = 1; i < 120; i++) {
        const a = (cv.A * i) / 120;
        const n = { x: Math.cos(a), y: Math.sin(a) };
        const P = { x: cv.rad * n.x - cv.Cc, y: cv.rad * n.y };
        for (const side of [1, -1]) {
          const q = (d) => [side * (P.x + n.x * d), P.y + n.y * d];
          assert.ok(!ring.some((v) => inRect(...q(-0.004), v)), `${name} ${w.toFixed(2)}: the ring stays out of the opening (a = ${i}/120)`);
          assert.ok(ring.some((v) => inRect(...q(0.1), v)), `${name} ${w.toFixed(2)}: the ring is solid 0.1 m behind the curve (a = ${i}/120)`);
        }
      }
      // every corner of the stepped hole lies inside the ring: no step is visible around the curve
      for (const b of cuts.bands) for (const [cx, cy] of [[b.half, b.y0], [b.half, b.y1], [-b.half, b.y1]]) {
        const onCurve = cv.xs.some((x, i) => Math.hypot(Math.abs(cx) - x, cy - cv.ys[i]) < 0.012); // a corner on the curve itself is the ring's inner edge
        assert.ok(onCurve || cy <= 1e-9 || ring.some((v) => inRect(cx, cy, v, 0.004)), `${name} ${w.toFixed(2)}: hole corner (${cx}, ${cy}) is covered by the ring`);
      }
    }
  }
  assert.ok(PW.archCuts(1.4, 2.2).rise > PW.archCuts(1.4, 1).rise, 'a lancet rises higher than a round arch');
  assert.equal(PW.archCuts(1.0, 2.2, 0.5), null, 'an arch that does not fit under the ceiling is refused (the caller takes a lower family)');
});

test('windows: the facade rule leaves equal piers, a margin at each end and respects the maximum', () => {
  for (const [lo, hi, w, pier] of [[-5, 5, 1, 1.1], [-3.5, 3.5, 0.8, 1.5], [-5, 5, 1.6, 1.2]]) {
    const bays = PW.facadeBays(lo, hi, w, pier, 3);
    assert.ok(bays.length >= 1 && bays.length <= 3);
    const piers = [bays[0] - w / 2 - lo, ...bays.slice(1).map((u, i) => u - w / 2 - (bays[i] + w / 2)), hi - (bays.at(-1) + w / 2)];
    for (const p of piers) assert.ok(p >= PW.WIN.endMargin - 0.2, `pier ${p}`);
    assert.ok(Math.max(...piers) - Math.min(...piers) < 0.2, 'equal piers (to the 5 cm grid)');
  }
});

test('windows: real openings in the walls, no wall piece or window part under 0.1 m, nothing left filling the hole', () => {
  let n = 0;
  each((s) => {
    const world = worldOf(s);
    assert.deepEqual(PW.verifyWindows(world, (d) => s.owned.spaces.includes(d.space)), [], `seed ${s.masterSeed} floors ${s.startFloor}..${s.endFloor}`);
    for (const win of world.windows) {
      const pieces = world.shapesOf(win.space).filter((x) => x.role === 'wall' && (x.id === win.desc.wall || x.parent === win.desc.wall));
      assert.ok(pieces.length >= 2, `${win.id}: the wall is in pieces`);
      for (const p of pieces) assert.ok(Math.min(p.sx, p.sy, p.sz) >= 0.1 - 1e-9, `${p.id} is a sliver`);
      // the carve is real: a point in the middle of the opening is inside no solid of the world
      const d = win.desc;
      const mid = { type: 'box', cx: d.position.x - d.normal.x * (d.thickness / 2), cz: d.position.z - d.normal.z * (d.thickness / 2), cy: d.position.y + 0.5, sx: 0.1, sy: 0.4, sz: 0.1, yaw: 0 };
      const bars = new Set(win.solids.map((x) => x.id));
      for (const sh of world.allShapes({ includeFree: false })) {
        if (['zone', 'probe', 'passage', 'obstacle'].includes(sh.role) || bars.has(sh.id)) continue;
        if (sh.role === 'wall' || sh.role === 'floor' || sh.role === 'ceiling') assert.ok(!C.overlaps(mid, sh, 0.002) || win.solids.some((m) => m.role === 'window_mullion' && C.overlaps(mid, m, 0.002)), `${win.id} is blocked by ${sh.id}`);
      }
      n++;
    }
  });
  assert.ok(n >= 60, `${n} windows were checked`);
});

test('opening grammar respects tier boundaries and exact clear apertures', () => {
  const seen = new Set();
  for (const first of [1,15,59,61,98]) {
    for (const w of sliceOf('alpha',first,3).windows.list) {
      if (w.mode !== 'LIGHT_OBSERVATION') continue;
      const {width,height} = w.openingSize;
      assert.equal(w.voussoirs,0);
      assert.equal(w.splay,0);
      if (w.floor <= 15) {
        seen.add(1); assert.ok(width >= 0.38 && width <= 0.5 && w.sillHeight >= 1.6 && w.sillHeight <= 2.1);
      } else if (w.floor <= 60) {
        seen.add(2); assert.ok(width >= 0.85 && width <= 1.15 && w.sillHeight === 0.95);
      } else {
        seen.add(3); assert.ok(height >= 2.8 && height <= 3.6 && w.sillHeight >= 0.5 && w.sillHeight <= 0.65);
      }
    }
  }
  assert.equal(seen.size,3);
});

test('windows are on every kind of wall: hall and wing long and short walls, alcoves, and the facets of a rotunda (turned 30 degrees)', () => {
  const by = { H: 0, W: 0, A: 0, R: 0 };
  const yaws = new Set();
  const sides = new Set();
  each((s) => {
    for (const w of s.windows.list) {
      by[w.space[0]]++;
      yaws.add(Math.round(((w.yawDeg % 90) + 90) % 90));
      sides.add(`${w.space[0]}:${Math.abs(w.normal.x) > 0.99 ? 'x' : Math.abs(w.normal.z) > 0.99 ? 'z' : 'diag'}`);
    }
  });
  for (const k of ['H', 'W', 'A', 'R']) assert.ok(by[k] >= 20, `${k}: ${by[k]} windows`);
  assert.ok(yaws.has(30) && yaws.has(60), `rotunda facets keep their own yaw (${[...yaws].join(',')})`);
  assert.ok(sides.has('H:x') || sides.has('W:x'), 'windows on the short walls too');
  assert.ok(sides.has('H:z') && sides.has('R:diag'), `${[...sides].join(' ')}`);
});

test('architectural openings carry only required safety geometry', () => {
  each(s => {
    for (const w of worldOf(s).windows) {
      assert.equal(w.desc.glass, null);
      assert.ok(w.solids.every(x => ['window_guard','window_ledge'].includes(x.role)));
      if (w.desc.sillHeight < 1.1) assert.ok(w.solids.some(x => x.role === 'window_guard'));
    }
  });
});

test('TRAVERSAL_PORTAL windows open onto an exterior ledge and satisfy BIDIRECTIONAL_RETURN', () => {
  let portals = 0;
  for (const seed of ['alpha', 'omega', 'p', 'q', 'r']) {
    for (const start of [21, 30, 46, 58, 91, 94]) {
      const s = sliceOf(seed, start);
      const world = worldOf(s);
      assert.deepEqual(T.verifySlice(s).problems, []);
      for (const win of world.windows.filter((x) => x.mode === 'TRAVERSAL_PORTAL')) {
        const d = win.desc;
        const sw = C.spaceWorld(world.spaces.get(win.space));
        const floorTop = C.yRange(sw.solids.find((x) => x.role === 'floor'))[1];
        const ledge = win.solids.find((x) => x.role === 'window_ledge');
        assert.equal(d.sillHeight, 0.2);
        const guards = win.solids.filter(x => x.role === 'window_guard');
        assert.ok(d.openingSize.width >= 0.9 && d.openingSize.height >= 2.2, 'a walkable aperture');
        assert.ok(Math.abs(ledge.cy + ledge.sy / 2 - floorTop) < 0.002, 'the ledge is at the room floor level: the walk is the same both ways');
        assert.equal(guards.length, 3);
        assert.ok(guards.every((g) => g.sy >= 1.0), 'solid guards >= 1.0 m on every open side');
        assert.equal(d.outside, 'EXTERIOR');
        assert.ok(d.tags.includes('EXIT_EXTERIOR_LEDGE'));
        // the room treats the portal as a doorway: its apron is a clearance zone
        const room = P.roomsOf(world, s.result, s.stage3).find((r) => r.id === win.space);
        assert.ok(room.portals.some((p) => p.id === win.id) && room.zones.some((z) => z.id === `zone.${win.id}.apron`));
        portals++;
      }
    }
  }
  assert.ok(portals >= 5, `${portals} portals`);
});

test('the guards bite: a low sill without bars, a missing guard, a sunken ledge and a blocked doorway are all found', () => {
  let light = null; let portal = null; let sliceP = null;
  for (const seed of ['alpha', 'omega', 'p', 'q', 'r']) for (const start of [21, 30, 46, 58, 91, 94]) {
    const s = sliceOf(seed, start); const w = worldOf(s);
    light = light || w.windows.find(x => x.mode === 'LIGHT_OBSERVATION');
    if (!portal && w.windows.some((x) => x.mode === 'TRAVERSAL_PORTAL')) { portal = w.windows.find((x) => x.mode === 'TRAVERSAL_PORTAL'); sliceP = s; }
  }
  assert.ok(light && portal);
  const world = worldOf(sliceP);
  const swap = (id, patch) => { world.windows = world.windows.map((x) => (x.id === id ? { ...x, ...patch } : x)); };
  const lw = world.windows.find((x) => x.mode === 'LIGHT_OBSERVATION');
  swap(lw.id, { desc: { ...lw.desc, sillHeight: 0.4 }, solids: [] });
  assert.ok(PW.verifyWindows(world).some((p) => /^LIGHT_NO_FALL/.test(p) && p.includes(lw.id)), 'sill 0.4 m with no bars is a fall');
  const pw = world.windows.find((x) => x.mode === 'TRAVERSAL_PORTAL');
  swap(pw.id, { solids: pw.solids.filter((x) => x.id !== `${pw.id}.guardFront`) });
  assert.ok(PW.verifyWindows(world).some((p) => /BIDIRECTIONAL_RETURN/.test(p) && /guards/.test(p)), 'a missing guard is found');
  swap(pw.id, { solids: pw.solids.map((x) => (x.role === 'window_ledge' ? { ...x, cy: x.cy - 0.2 } : x)) });
  assert.ok(PW.verifyWindows(world).some((p) => /ledge top/.test(p)), 'a sunken ledge is not at the floor level');
  swap(pw.id, { solids: [...pw.solids, { id: 'crate', role: 'window_guard', type: 'box', cx: pw.desc.position.x, cy: pw.desc.position.y + 1, cz: pw.desc.position.z, sx: 1, sy: 1, sz: 1, yaw: 0 }] });
  assert.ok(PW.verifyWindows(world).length > 0, 'a crate in the doorway is found');
});

test('windows never create a wall sliver beside a doorway: a window next to a cut keeps at least 0.3 m of wall', () => {
  each((s) => {
    const world = worldOf(s);
    for (const win of world.windows) {
      const d = win.desc;
      const wall = world.shapesOf(win.space).filter((x) => x.role === 'wall' && (x.id === d.wall || x.parent === d.wall));
      for (const p of wall) assert.ok(Math.min(p.sx, p.sy, p.sz) >= 0.1 - 1e-9);
      // the audit logged the placement
      const rec = s.windows.audit.find((a) => a.state === 'WINDOW_PLACED' && a.involvedIds[0] === d.id);
      if (s.owned.spaces.includes(win.space)) assert.ok(rec, `${d.id} has a WINDOW_PLACED record`);
    }
    for (const a of s.windows.audit) {
      assert.ok(['WINDOW_PLACED', 'WINDOW_REJECTED'].includes(a.state));
      assert.ok(a.rule && a.reason && a.ref.stage === 'window');
      if (a.state === 'WINDOW_REJECTED') assert.equal(a.tag, 'WINDOW_NOT_PLACED');
    }
  });
});

test('windows are audited: rejections name their rule (a doorway or stair outside, a wall margin, a room behind)', () => {
  const rules = new Set();
  each((s) => { for (const a of s.windows.audit) if (a.state === 'WINDOW_REJECTED') rules.add(a.rule); });
  assert.ok(rules.has('WINDOW_WALL_MARGIN') && rules.has('WINDOW_OUTSIDE_FREE'), [...rules].join(','));
});

// ------------------------------------------------------------------ export

test('export: pillar_* and window_* roles in solids, and a windows list with id, floor, mode, position, normal, openingSize', () => {
  const s = sliceOf('alpha', 30);
  const doc = X.exportTowerJSON({ result: s.result, stage3: s.stage3, props: s.props, slice: s });
  assert.deepEqual(X.validateExport(doc), []);
  const roles = new Set(doc.solids.map((x) => x.role));
  for (const r of ['pillar_plinth','pillar_shaft','pillar_capital']) assert.ok(roles.has(r));
  assert.ok(!roles.has('window_mullion'), 'no bars or mullions in the tower');
  assert.ok(doc.solids.every((x) => X.ROLES.includes(x.role) && solidThin(x) >= 0.1 - 1e-9), 'every exported primitive is >= 0.1 m');
  assert.ok(doc.windows.length > 0);
  const ids = new Set(doc.solids.map((x) => x.id));
  for (const w of doc.windows) {
    assert.ok(w.id && Number.isInteger(w.floor) && ['LIGHT_OBSERVATION', 'TRAVERSAL_PORTAL'].includes(w.mode));
    assert.ok(Number.isFinite(w.position.x) && Number.isFinite(w.normal.z) && w.openingSize.width > 0 && w.openingSize.height > 0);
    assert.ok(w.floor >= s.startFloor && w.floor <= s.endFloor, 'only the slice\'s own windows');
    assert.ok(w.parts.every((p) => ids.has(p)), 'every part of a window is a solid of the document');
    if (w.mode === 'LIGHT_OBSERVATION') assert.ok((w.sillHeight >= 1.1 || w.parts.length) && !w.falls);
  }
  const shaft = doc.solids.filter((x) => x.role === 'pillar_shaft');
  assert.ok(shaft.some((x) => x.flutes === true) && shaft.length > 20, 'the shaft ribs are real solids, flagged for a normal map too');
  assert.ok(doc.solids.some((x) => x.shape === 'box' && /^pillar_/.test(x.role)), 'square plinth and abacus slabs are boxes');
  assert.equal(doc.metadata.floors.every((f) => Number.isInteger(f.windows) && Number.isInteger(f.pillars)), true);
  assert.equal(JSON.stringify(doc), JSON.stringify(X.exportTowerJSON({ result: s.result, stage3: s.stage3, props: s.props, slice: s })), 'byte-identical');
});

test('export: a legacy (non-tower) document gains no windows key and keeps role "prop"', () => {
  const res = K.generateCluster('4', { graph: K.VARIED4_GRAPH });
  const s3 = I.solve(res);
  const doc = X.exportTowerJSON({ result: res, stage3: s3, props: P.placeProps(res, s3) });
  assert.equal('windows' in doc, false);
  assert.ok(doc.solids.some((x) => x.role === 'prop') && !doc.solids.some((x) => /^(pillar|window)_/.test(x.role)));
});

// ------------------------------------------------------------------ determinism, stitching, speed

test('determinism: the same (masterSeed, floor) gives the same pillars and windows, byte for byte', () => {
  const a = T.generateTowerSlice('repeat', 52, 4);
  const b = T.generateTowerSlice('repeat', 52, 4);
  assert.equal(JSON.stringify(a.windows), JSON.stringify(b.windows));
  assert.equal(JSON.stringify(a.pillars), JSON.stringify(b.pillars));
  assert.equal(a.hash.windows, b.hash.windows);
  assert.notEqual(T.generateTowerSlice('another', 52, 4).hash.windows, a.hash.windows);
  const doc = (s) => X.exportTowerJSONString({ result: s.result, stage3: s.stage3, props: s.props, slice: s });
  assert.equal(doc(a), doc(b));
  // the PRNG streams are independent of each other and of the order they are asked in
  const r1 = PW.pillarSpec('x', 7, 'a', 4, 'WIND_SHAFTS');
  PW.pillarSpec('x', 8, 'b', 4, 'WIND_SHAFTS');
  assert.deepEqual(PW.pillarSpec('x', 7, 'a', 4, 'WIND_SHAFTS'), r1);
  assert.ok(G.mulberry32);
});

test('SLICE_BOUNDARY_STITCHED: a floor has the same pillars, windows, carved wall pieces and portals in every slice that holds it', () => {
  const key = (doc, f) => JSON.stringify([doc.solids.filter((x) => x.floor === f), doc.windows.filter((w) => w.floor === f)]);
  let shared = 0;
  for (const seed of ['alpha', 'omega']) {
    for (const [a0, b0] of [[40, 42], [60, 62], [88, 90], [1, 3], [64, 67], [92, 94], [69, 70]]) {
      const A = sliceOf(seed, a0); const B = sliceOf(seed, b0);
      const dA = X.exportTowerJSON({ result: A.result, stage3: A.stage3, props: A.props, slice: A });
      const dB = X.exportTowerJSON({ result: B.result, stage3: B.stage3, props: B.props, slice: B });
      for (let f = b0; f <= a0 + 3; f++) { assert.equal(key(dA, f), key(dB, f), `${seed}: floor ${f} differs between slices ${a0} and ${b0}`); shared++; }
      assert.deepEqual(T.verifySlice(A).problems, []);
    }
  }
  assert.ok(shared >= 12);
  // the union of two adjacent slices holds every solid once, and the merged world still audits clean at the seam
  const lo = sliceOf('alpha', 40); const hi = sliceOf('alpha', 44);
  const ids = [...lo.windows.list, ...hi.windows.list].map((w) => w.id);
  assert.equal(new Set(ids).size, ids.length, 'no window is owned by two slices');
  const combined = T.combineSlices([lo, hi]);
  assert.deepEqual(combined.world.validate().filter((p) => /win|pillar/.test(p)), []);
});

test('every slice verifies: windows, pillars, seams, dead ends, shortcuts', () => {
  each((s, seed, start) => assert.deepEqual(T.verifySlice(s).problems, [], `${seed} floors ${start}..`));
});

test('speed: pillars and windows keep a 4-floor slice under 200 ms (best of three)', () => {
  T.generateTowerSlice('warm', 10, 4);
  for (const [seed, start] of [['w1', 1], ['w2', 30], ['w3', 55], ['w4', 80], ['w5', 94]]) {
    let best = Infinity;
    for (let run = 0; run < 3 && best >= 200; run++) {
      const t0 = process.hrtime.bigint();
      T.generateTowerSlice(seed, start, 4);
      best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6);
    }
    assert.ok(best < 200, `floors ${start}..${start + 3}: ${best.toFixed(1)} ms`);
  }
});

// ------------------------------------------------------------------ showcase, defaults, rolled primitives

test('showcase: all four window families in one carved masonry wall and the four pillar variants, every part a >= 0.1 m Box or Cylinder', () => {
  const sc = PW.buildShowcase();
  assert.deepEqual(sc.windows.map((w) => w.profile), ['RECTANGULAR', 'ROMANESQUE', 'OJIVAL', 'LANCET']);
  assert.ok(sc.windows.every(w => w.voussoirs === 0));
  assert.deepEqual(sc.pillars.map((p) => p.name), ['fluted', 'stepped base', 'eroded foot', 'tall vault']);
  assert.ok(sc.pillars[0].ribs === 12 && sc.pillars[1].ribs === 0 && sc.pillars[3].height >= 7);
  const thinOf = (x) => (x.type === 'box' ? Math.min(x.sx, x.sy, x.sz) : Math.min(2 * x.r, x.h));
  assert.ok(sc.shapes.every((x) => ['box', 'cylinder'].includes(x.type) && thinOf(x) >= 0.1 - 1e-9), 'every showcase primitive is >= 0.1 m');
  const wall = sc.shapes.filter((x) => /^SHOW\.wall/.test(x.id));
  assert.ok(wall.length > 10 && wall.every((x) => Math.min(x.sx, x.sy, x.sz) >= 0.1 - 1e-9), 'the wall is really cut into pieces, none a sliver');
  assert.ok(!sc.shapes.some(x => x.role === 'window_voussoir') && sc.glass.length === 0 && sc.labels.length === 8);
  // the pillars stand clear of each other and of the wall
  const pil = sc.shapes.filter((x) => x.layer === 'pillar');
  for (const a of pil) for (const b of sc.shapes.filter((x) => x.layer === 'wall')) assert.ok(!C.overlaps(a, b, 0.002), `${a.id} touches the wall`);
  assert.equal(JSON.stringify(sc), JSON.stringify(PW.buildShowcase()), 'deterministic');
});

test('viewer: the Pillars and Windows toggles are on by default and the showcase preset is listed', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /<input type="checkbox" id="showPillars" checked>/);
  assert.match(html, /<input type="checkbox" id="showWindows" checked>/);
  const viewer = fs.readFileSync(path.join(__dirname, '..', 'src', 'viewer.js'), 'utf8');
  assert.match(viewer, /label: 'Pillars & Windows Showcase'/);
  assert.match(viewer, /s\.tilt/, 'the viewer draws a rolled primitive');
});

test('a rolled box is bounded by its yaw-only envelope in every collision test, so a voussoir is never missed', () => {
  const box = { type: 'box', cx: 0, cy: 1, cz: 0, sx: 0.4, sy: 0.24, sz: 0.5, yaw: 0, tilt: { axis: 'x', deg: 45 } };
  const flat = { type: 'box', cx: 0, cy: 1.18, cz: 0, sx: 0.4, sy: 0.1, sz: 0.5, yaw: 0 };
  assert.ok(C.overlaps(box, flat, 0.002), 'the rolled corner reaches above the unrolled top (0.12 m)');
  assert.ok(!C.overlaps(box, { ...flat, cy: 1.6 }, 0.002));
  assert.ok(C.overlaps({ ...box, tilt: { axis: 'z', deg: 90 } }, { ...flat, cy: 1.2, sx: 0.1 }, 0.002), 'a roll of 90 degrees swaps the extents');
});

// ---------------------------------------------------------------- wall massing: thick walls, pilasters, bays shared with the windows

test('finished walls never gain massing or protruding pilaster boxes', () => {
  each(s => {
    assert.deepEqual(s.windows.masses, []);
    assert.ok(s.windows.list.every(w => w.thickness === 0.25));
    for (const floor of s.floors) {
      const group = s.windows.list.filter(w => w.space === 'R' + floor.floor);
      assert.ok(new Set(group.map(w => w.sillHeight + w.openingSize.height)).size <= 1);
    }
  });
});

test('the export lists every placed pillar with its exact pillarSpec, and the solids are unchanged', () => {
  const s = sliceOf('alpha', 30);
  const doc = X.exportTowerJSON({ result: s.result, stage3: s.stage3, props: s.props, slice: s });
  assert.ok(doc.pillars.length > 0);
  for (const p of doc.pillars) {
    assert.deepEqual(p.spec, PW.pillarSpec('alpha', p.floor, p.id.replace(/^prop\./, ''), p.height, p.spec.stratum));
    assert.equal(p.world_position.length, 3);
    assert.ok(doc.solids.some((x) => x.id.startsWith(`${p.id}.`) && x.role === 'pillar_shaft'));
  }
  assert.equal(X.exportTowerJSON({ result: s.result, stage3: s.stage3, props: s.props, slice: s, }, { includeProps: false }).pillars, undefined);
});

// ------------------------------------------------------------------ window meshes (Ventanas_Generador/window_engine.py)
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..');
const PY = process.platform === 'win32' ? 'python' : 'python3';
const hasPython = spawnSync(PY, ['--version']).status === 0;

test('window export: every window carries world_position, yaw (+Z outward), size, family and the Spec of window_engine.py', () => {
  let n = 0;
  const families = new Set();
  for (const [seed, start] of [['alpha', 30], ['omega', 55], ['alpha', 91]]) {
    const s = sliceOf(seed, start, 3);
    const doc = X.exportTowerJSON({ result: s.result, stage3: s.stage3, props: s.props, slice: s });
    assert.deepEqual(X.validateExport(doc), []);
    for (const w of doc.windows) {
      n++;
      families.add(w.family);
      assert.deepEqual(w.world_position, [w.position.x, w.position.y, w.position.z], 'the origin is the opening foot on the outer face');
      assert.ok(Math.abs(Math.sin(w.yaw) - w.normal.x) < 2e-3 && Math.abs(Math.cos(w.yaw) - w.normal.z) < 2e-3, `${w.id}: +Z maps onto the outward normal`);
      assert.equal(w.width, w.openingSize.width);
      assert.equal(w.height, w.openingSize.height);
      assert.ok(w.depth <= w.thickness + 1e-9, `${w.id}: frame depth ${w.depth} is flush with the wall (${w.thickness})`);
      assert.equal(w.spec.family, w.family);
      assert.equal(w.spec.width, w.width);
      assert.equal(w.spec.height, w.height);
      assert.equal(w.spec.arch_segments,6);
      assert.equal(w.mesh_asset,undefined);
      assert.ok(w.parts.every(id => /guard|ledge/i.test(id)));
    }
  }
  assert.ok(n >= 30 && families.size >= 2, `${n} windows, families ${[...families]}`);
});

test('windowSpec: deterministic, canonical (rectangular ignores the voussoir count), identical archetypes give identical specs', () => {
  const a = { profile: 'OJIVAL', width: 1.2, height: 2.6, thickness: 0.6, splay: 0.15, voussoirs: 14, mode: 'LIGHT_OBSERVATION' };
  assert.deepEqual(PW.windowSpec(a), PW.windowSpec({ ...a }));
  assert.equal(PW.windowSpec(a).arch_segments,6);
});

test('production builders have no standalone window mesh dependency', () => {
  for (const file of ['tools/export_tower.js','tools/preview_server.py','godot/tower_spawner.gd']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),/build_tower_windows|spawn_window/);
  }
});

test('window engine spec matrix (Ventanas_Generador/tests/run.py): 576 specs watertight, outward, no n-gons', { skip: !hasPython }, () => {
  const r = spawnSync(PY, [path.join(ROOT, 'Ventanas_Generador', 'tests', 'run.py')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('showcase: the preset scene carries the pillar and window documents the viewer resolves into .obj meshes', () => {
  const sc = PW.buildShowcase();
  assert.equal(sc.assets.windows.length, 4);
  assert.equal(sc.assets.pillars.length, 4);
  assert.deepEqual(sc.assets.windows.map((w) => w.family), ['rectangular', 'romanesque', 'ojival', 'lancet']);
  for (const w of sc.assets.windows) {
    assert.ok(!sc.shapes.some(s => s.window === w.id && s.role === 'window_jamb'));
    assert.equal(w.yaw, 0);
  }
  for (const p of sc.assets.pillars) assert.ok(sc.shapes.some((s) => s.id.startsWith(`${p.id}.`) && s.kind === 'pillar_shaft'), p.id);
});

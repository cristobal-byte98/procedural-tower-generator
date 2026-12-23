/*
 * Stage 4: the 100-floor tower, generated one contiguous slice at a time, in one continuous world.
 *
 *   floorSpec(masterSeed, floor)                          -> the frozen, pure description of one floor (stratum, pitch, baseY, ...)
 *   generateTowerSlice(masterSeed, startFloor, count, o)  -> a frozen slice: floors startFloor .. startFloor + count - 1
 *   combineSlices([sliceA, sliceB, ...])                  -> one WorldState of adjacent slices, for seam checks
 *
 * Task 1B: deterministic slice stitching. Everything about a floor (its stratum, its pitch, the world elevation of its slab, the
 * side and yaw of its wing, the type of its stair core, the footprint of the open well beside it, its alcove and the level that
 * alcove's pier stands on) is a pure function of (masterSeed, floor). A slice never invents positions of its own, so floor k is
 * byte-identical in every slice that contains it, and two adjacent slices lock together with no gap and no overlap.
 *
 * How a slice is built. The unchanged Stage 2 solver and the unchanged Stage 3 inhabitant solver build a *window*: the slice's
 * floors plus the minimum a floor needs from its neighbours to be carved correctly:
 *   - below (startFloor > 1): the hall and rotunda of floor startFloor - 1, as ghosts. They carry floor startFloor's hall and rotunda
 *     and give the ascent stair S<startFloor> its lower end, so the wing's arrival doorway is carved exactly as in the full tower;
 *   - above (endFloor < 100): the wing of floor endFloor + 1, as a ghost. It gives the ascent stair S<endFloor + 1> its upper end.
 * A ghost is placed without the support rules and is never exported. Nothing else of a neighbour is needed, because the founding
 * level of every pier (a wing on the roof of the wing two floors down, an alcove on the roof of the alcove below, an L-turn landing
 * on the ceiling of the L-turn landing two floors down, or the ground) is given by the schedule, not found in the window.
 *
 * Ownership. Floor k owns H<k> R<k> A<k> W<k> and the connectors HR<k> C<k> A<k>, plus the ascent stair S<k+1> that climbs out of it.
 * So the stair that climbs from floor 4 to floor 5 belongs to the slice that holds floor 4, and ends in the carved arrival doorway of
 * the wing W5, which belongs to the slice that holds floor 5: that doorway is the seam. A slice exports only what it owns, so the
 * union of two adjacent slices is exactly the tower (no solid twice), and the seam is an open, aligned portal on both sides.
 *
 * Geometry is Box and Cylinder only (the Stage 1 rule). Loads in the browser (window.TowerTower100) and in Node.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const G = isNode ? require('./generate.js') : root.TowerGenerate;
  const C = isNode ? require('./connect.js') : root.TowerConnect;
  const K = isNode ? require('./cluster.js') : root.TowerCluster;
  const I = isNode ? require('./inhabitants.js') : root.TowerInhabitants;
  const P = isNode ? require('./props.js') : root.TowerProps;
  const V = isNode ? require('./verification.js') : root.TowerVerification;
  const W = isNode ? require('./world.js') : root.TowerWorld;
  const PW = isNode ? require('./pillars_windows.js') : root.TowerPillarsWindows;

  const FLOORS = 100;
  const MIN_SLICE = 3;
  const MAX_SLICE = 8;
  const SCHEMA = 'tower-slice/2';
  const WELL_DEPTH = 8;
  const GROUND_Y = C.STAGE2.groundY; // the founding level of the whole tower (the hall of floor 1 stands at y = 0)
  const SHELL = K.CLUSTER.shell;
  const v = (x, y, z) => ({ x, y, z });
  const r3 = (x) => Math.round(x * 1000) / 1000 + 0;
  const r6 = (x) => Math.round(x * 1e6) / 1e6 + 0;
  const snap = (x, step = 0.25) => Math.round(x / step) * step + 0;
  const strHash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const rngOf = (...parts) => G.mulberry32(strHash(parts.join('|')) ^ 0x9e3779b9);
  const pick = (rng, list) => list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
  const OPP = { '+X': '-X', '-X': '+X', '+Z': '-Z', '-Z': '+Z' };
  const clone = (o) => JSON.parse(JSON.stringify(o));

  // ------------------------------------------------------------------ the five strata
  /**
   * pitch is the floor-to-floor rise in metres (the interior clear height is the pitch minus 1.0 m of floor and ceiling slab):
   * 4.0 to 6.0 m in all, and an L-turn stair can climb 6.0 m while a straight one fits 5.0 m in an 8 m well, so the L lists
   * may reach 6.0 and the straight lists stop at 5.0. hallWidth and wingWidth scale the rooms; wellWiden widens the open well
   * beside the straight stair; alcove is the chance that a floor carries a dead-end alcove and `modes` how it is reached:
   *   CORRIDOR  a required corridor across a 1 to 2 m gap (a walk-in dead end)
   *   PLANK     a plank across a 3.5 m open chimney, same level
   *   LADDER    a ladder up 3 to 4 m across a 1.5 m chimney
   *   ROPE      a rope up 6 m across a 1 m chimney
   */
  const STRATA = Object.freeze([
    Object.freeze({
      id: 'FOUNDATION_CISTERNS', from: 1, to: 20, character: 'heavy piers, wide halls, low and medium ceilings',
      pitchL: [4, 4.5], pitchS: [4, 4.5], hallWidth: [12], wingWidth: [10], rotundaRadius: [4.5], wellWiden: 0, alcove: 0.5,
      modes: { CORRIDOR: 0.8, PLANK: 0.2, LADDER: 0, ROPE: 0 }, alcoveSize: [6, 6], inhabitants: 'low',
    }),
    Object.freeze({
      id: 'INHABITED_GALLERIES', from: 21, to: 45, character: 'cantilevered balconies, bridges, dense planks and ladders',
      pitchL: [4.5, 5], pitchS: [4.5, 5], hallWidth: [10], wingWidth: [10], rotundaRadius: [4.5], wellWiden: 0.5, alcove: 0.85,
      modes: { CORRIDOR: 0.2, PLANK: 0.45, LADDER: 0.35, ROPE: 0 }, alcoveSize: [6, 6], inhabitants: 'dense',
    }),
    Object.freeze({
      id: 'WIND_SHAFTS', from: 46, to: 70, character: 'wide open wells, high-altitude ropes, narrow walkways',
      pitchL: [5.5, 6], pitchS: [4.5, 5], hallWidth: [10], wingWidth: [10], rotundaRadius: [4.5], wellWiden: 1.5, alcove: 0.55,
      modes: { CORRIDOR: 0.25, PLANK: 0.2, LADDER: 0.25, ROPE: 0.3 }, alcoveSize: [6, 6], inhabitants: 'ropes',
    }),
    Object.freeze({
      id: 'HIGH_VAULTS', from: 71, to: 90, character: 'monumental double-height chambers, 6.0 m L-turn climbs, long spans',
      pitchL: [6], pitchS: [4.5, 5], hallWidth: [12], wingWidth: [10], rotundaRadius: [4.5], wellWiden: 0.75, alcove: 0.6,
      modes: { CORRIDOR: 0.4, PLANK: 0.3, LADDER: 0.3, ROPE: 0 }, alcoveSize: [6, 6], inhabitants: 'medium',
    }),
    Object.freeze({
      id: 'APEX_SPIRE', from: 91, to: 100, character: 'tighter footprints, steep verticality, exposed ledges',
      pitchL: [5.5, 6], pitchS: [4, 4.5], hallWidth: [10], wingWidth: [10], rotundaRadius: [4], wellWiden: 0, alcove: 0.7,
      modes: { CORRIDOR: 0.25, PLANK: 0, LADDER: 0.4, ROPE: 0.35 }, alcoveSize: [5, 5], inhabitants: 'steep',
    }),
  ]);
  const MODES = Object.freeze({
    CORRIDOR: Object.freeze({ dy: [0], gap: [1, 1.5, 2], optional: false }),
    PLANK: Object.freeze({ dy: [0], gap: [3.5], optional: true }),
    LADDER: Object.freeze({ dy: [3, 4], gap: [1.5], optional: true }),
    ROPE: Object.freeze({ dy: [6], gap: [1], optional: true }),
  });

  // ------------------------------------------------------------------ the two layouts of the plan
  /**
   * Every plan dimension a floor is composed with. CLASSIC is the original tower. GRID is the tower of the modular library
   * (Biblioteca_Modular): module M = 3 m, walls T = 0.5 m, clear heights H = 3 m or 1.5 H = 4.5 m. A room measures whole modules
   * inside, its walls stand outside them, and every doorway sits in the middle of a module, so a wall is a row of library pieces.
   *   stairX, returnX   where the ascent stair leaves the hall and where an L wing's return corridor enters it
   *   wingX, aimS       centre of an L wing, and the distance from the hall face to the stair's arrival doorway
   *   backX             where a straight wing's return corridor enters the hall; wellRight and wellBase bound the open well beside it
   * On the grid the L stair enters at x = 4.5 m so that its second flight keeps 4.5 m of run, and the well is 7.5 m deep (2.5 M):
   * a corridor may not bridge more than 8 m.
   */
  const CLASSIC = Object.freeze({
    id: 'classic', shell: SHELL, hallDepth: 7, wingDepth: 6, stairX: 3.5, returnX: -3.5, wingX: -5, backX: 0, aimS: () => 5,
    wellDepth: WELL_DEPTH, wellRight: -1.5, wellBase: 3.75, apexPitch: 5, tS: [1, 1.5, 2], uW: [0, 0.5], rGap: [3, 4.5],
    rotundaX: (gap) => snap(5.5 + gap + (4.5 + SHELL.wall) / Math.cos(Math.PI / 12)), modes: MODES, strata: {},
  });
  const GRID_M = 3;
  const GRID_T = 0.5;
  const GRID_H = 3;
  const gridStratum = (pitchL, wellWiden) => Object.freeze({ pitchL, pitchS: [GRID_H + 1], hallWidth: [12], wingWidth: [9], rotundaRadius: [4.5], alcoveSize: [6, 6], wellWiden });
  const GRID = Object.freeze({
    id: 'grid', M: GRID_M, T: GRID_T, H: GRID_H, shell: Object.freeze({ wall: GRID_T, floor: GRID_T, ceiling: GRID_T }),
    hallDepth: 6, wingDepth: 6, stairX: 4.5, returnX: -4.5, wingX: -4.5, backX: 1.5, aimS: (tS) => tS + GRID_T + 4.5,
    wellDepth: 7.5, wellRight: 0, wellBase: 3, apexPitch: 5.5, tS: [1.5, 3], uW: [1.5], rGap: [3, 4.5],
    rotundaX: (gap) => 6 + GRID_T + gap + GRID_T + 4.5,
    modes: Object.freeze({
      CORRIDOR: Object.freeze({ ...MODES.CORRIDOR, gap: [1.5] }), PLANK: Object.freeze({ ...MODES.PLANK, gap: [3] }),
      LADDER: Object.freeze({ ...MODES.LADDER, dy: [3] }), ROPE: Object.freeze({ ...MODES.ROPE }),
    }),
    strata: Object.freeze({
      FOUNDATION_CISTERNS: gridStratum([4], 0), INHABITED_GALLERIES: gridStratum([4, 5.5], 0), WIND_SHAFTS: gridStratum([5.5], 1.5),
      HIGH_VAULTS: gridStratum([5.5], 1.5), APEX_SPIRE: gridStratum([4, 5.5], 0),
    }),
  });
  const layoutOf = (grid) => (grid ? GRID : CLASSIC);
  const connectorsOf = (D) => (D === GRID ? { config: C.GRID } : {}); // the grid tower also sizes its corridors and stairs on the module

  function stratumOf(floor) {
    if (!Number.isInteger(floor) || floor < 1 || floor > FLOORS) throw new RangeError(`Floor ${floor} is outside 1..${FLOORS}`);
    return STRATA.find((s) => floor >= s.from && floor <= s.to);
  }

  /** Nominal rise from floor g to g+1 (metres), the mean of the stratum's lists: seed-free metadata only (see floorSpec for the real one). */
  const nominalPitch = (g) => { const s = stratumOf(Math.min(g, FLOORS)); const all = [...s.pitchL, ...s.pitchS]; return all.reduce((a, b) => a + b, 0) / all.length; };
  function nominalElevation(floor) { let y = 0; for (let g = 1; g < floor; g++) y += nominalPitch(g); return r3(y); }

  function weighted(rng, weights) {
    const entries = Object.entries(weights).filter(([, w]) => w > 0);
    const total = entries.reduce((a, [, w]) => a + w, 0);
    let x = rng() * total;
    for (const [k, w] of entries) { if ((x -= w) < 0) return k; }
    return entries[entries.length - 1][0];
  }

  // ------------------------------------------------------------------ the per-floor world schedule
  const SHORTCUT_EVERY = 3; // floors k with k % 3 === 2 carry a forced vertical alcove (the SECRET_SHORTCUT): any 3 floors in a row hold one
  const APEX = FLOORS;

  const schedules = new Map();

  /** Seed-wide choices (never per slice): the side of the L cores, which parity is an L-turn, the corridor gaps, the rotunda column. */
  function seedPlan(masterSeed, D) {
    const rng = rngOf('plan', masterSeed);
    const sL = rng() < 0.5 ? 1 : -1;
    const kindBit = rng() < 0.5 ? 0 : 1;
    const tS = pick(rng, D.tS);
    const uW = pick(rng, D.uW);
    const rGap = pick(rng, D.rGap);
    return { sL, sS: -sL, kindBit, tS, uW, rotundaX: D.rotundaX(rGap) };
  }

  function alcoveSpans(a, baseY) {
    const body = [a.level - 0.5, a.level + a.height + 0.5];
    return { body, ext: [baseY - 0.5, body[1]], rope: a.mode === 'ROPE' ? [baseY + 0.05, baseY + a.dy - 0.05] : null };
  }
  const overlap = (p, q) => Boolean(p && q) && Math.min(p[1], q[1]) - Math.max(p[0], q[0]) > 1e-9;

  function alcoveCandidate(masterSeed, k, baseY, inner, forced, D) {
    const st = { ...stratumOf(k), ...D.strata[stratumOf(k).id] };
    const MODES = D.modes;
    const ar = rngOf('alcove', masterSeed, k);
    let has = ar() < st.alcove;
    let mode = weighted(ar, st.modes);
    let dy = pick(ar, MODES[mode].dy);
    let gap = pick(ar, MODES[mode].gap);
    if (k === APEX) { has = true; mode = 'CORRIDOR'; dy = 0; gap = 1.5; } else if (forced) {
      const fr = rngOf('shortcut', masterSeed, k);
      const w = { LADDER: st.modes.LADDER, ROPE: st.modes.ROPE };
      mode = w.LADDER + w.ROPE > 0 ? weighted(fr, w) : 'LADDER';
      dy = pick(fr, MODES[mode].dy);
      gap = pick(fr, MODES[mode].gap);
      has = true;
    }
    if (!has) return null;
    return { floor: k, mode, dy, gap, width: st.alcoveSize[0], depth: st.alcoveSize[1], level: baseY + dy, height: inner, forced: Boolean(forced) || k === APEX };
  }

  function buildSchedule(masterSeed, D) {
    const sp = seedPlan(masterSeed, D);
    const strat = (k) => ({ ...stratumOf(k), ...D.strata[stratumOf(k).id] });
    const kindOf = (k) => (k < 2 ? null : ((k + sp.kindBit) % 2 === 0 ? 'L' : 'STRAIGHT'));
    const pitch = [null];
    for (let k = 1; k <= FLOORS; k++) {
      if (k === FLOORS) { pitch.push(D.apexPitch); continue; } // the apex has no stair above it: the default 4 m chamber
      const arrival = strat(k + 1);
      const L = kindOf(k + 1) === 'L';
      pitch.push(pick(rngOf('pitch', masterSeed, k), (L ? arrival.pitchL : arrival.pitchS).filter((h) => h >= 4 && h <= (L ? 6 : 5))));
    }
    const baseY = [null, 0];
    for (let k = 2; k <= FLOORS; k++) baseY.push(r6(baseY[k - 1] + pitch[k - 1]));
    const inner = (k) => pitch[k] - 1;
    // dead-end alcoves: the apex chamber first, then one forced vertical alcove every third floor, then the random ones. A column of
    // alcoves never intersects itself, chimney included, so the first to claim a height keeps it.
    const placed = [];
    const spans = new Map();
    const conflicts = (a, sa) => placed.some((o) => {
      const so = spans.get(o.floor);
      return overlap(sa.ext, so.ext) || overlap(sa.body, so.body) || (a.mode === 'ROPE' && (overlap(sa.rope, so.ext))) || (o.mode === 'ROPE' && overlap(so.rope, sa.ext));
    });
    const tryPlace = (cand) => {
      if (!cand) return false;
      const sa = alcoveSpans(cand, baseY[cand.floor]);
      if (conflicts(cand, sa)) return false;
      placed.push(cand);
      spans.set(cand.floor, sa);
      return true;
    };
    tryPlace(alcoveCandidate(masterSeed, APEX, baseY[APEX], inner(APEX), true, D));
    for (let k = 1; k < APEX; k++) {
      if (k % SHORTCUT_EVERY !== 2) continue;
      const c = alcoveCandidate(masterSeed, k, baseY[k], inner(k), true, D);
      // a rope that would reach into a neighbour's height falls back to the short ladder: every third floor keeps its shortcut
      if (!tryPlace(c)) tryPlace({ ...c, mode: 'LADDER', dy: 3, gap: 1.5, level: baseY[k] + 3 });
    }
    for (let k = 1; k < APEX; k++) if (k % SHORTCUT_EVERY !== 2) tryPlace(alcoveCandidate(masterSeed, k, baseY[k], inner(k), false, D));
    const alcoves = new Map(placed.map((a) => [a.floor, a]));
    // the level an alcove's pier stands on: the roof of the nearest alcove below that it clears, else the ground
    for (const a of placed) {
      const under = a.level - SHELL.floor;
      let base = GROUND_Y;
      for (const o of placed) {
        const roof = o.level + o.height + SHELL.ceiling;
        if (o.floor < a.floor && roof <= under + 0.01 && roof > base) base = roof;
      }
      a.foundationY = r6(base);
    }
    const floors = [null];
    for (let k = 1; k <= FLOORS; k++) {
      const st = strat(k);
      const kind = kindOf(k);
      const L = kind === 'L';
      const side = L ? sp.sL : sp.sS;
      const hallWidth = st.hallWidth[0];
      const wellW = st.wellWiden;
      const bandLo = k === 1 ? GROUND_Y : r6(baseY[k] - SHELL.floor);
      const bandHi = k < FLOORS ? r6(baseY[k + 1] - SHELL.floor) : r6(baseY[k] + inner(k) + SHELL.ceiling);
      const yaw = kind === null ? null : pick(rngOf('yaw', masterSeed, k), L ? [90, 270] : [0, 180]);
      floors.push(Object.freeze({
        floor: k, stratum: st.id, pitch: pitch[k], baseY: baseY[k], interiorHeight: inner(k), ceilingY: r6(baseY[k] + inner(k)), roofY: r6(baseY[k] + inner(k) + SHELL.ceiling),
        slabBottomY: r6(baseY[k] - SHELL.floor), hallWidth, wingWidth: st.wingWidth[0], rotundaRadius: st.rotundaRadius[0],
        stairIn: kind, wing: kind === null ? null : Object.freeze({
          side, yaw, face: side > 0 ? '+Z' : '-Z', kind,
          foundationY: k >= 4 ? r6(baseY[k - 1] - SHELL.ceiling) : GROUND_Y, // the roof of the wing two floors down, else the ground
        }),
        stairCore: kind === null ? null : Object.freeze({ type: kind === 'L' ? 'L_TURN' : 'STRAIGHT', face: side > 0 ? '+Z' : '-Z', anchor: Object.freeze({ x: D.stairX, y: baseY[k - 1], z: side * (D.hallDepth / 2 + D.shell.wall) }) }),
        well: Object.freeze({
          widen: wellW, side: sp.sS, yMin: bandLo, yMax: bandHi,
          center: Object.freeze(v(r6(D.wellRight - (D.wellBase + wellW) / 2), r6((bandLo + bandHi) / 2), sp.sS * (D.hallDepth / 2 + D.shell.wall + D.wellDepth / 2))), size: Object.freeze(v(r6(D.wellBase + wellW), r6(bandHi - bandLo), D.wellDepth)),
        }),
        alcove: alcoves.has(k) ? Object.freeze({ ...alcoves.get(k) }) : null,
        rotunda: Object.freeze({ x: sp.rotundaX, z: 0, radius: st.rotundaRadius[0] }),
      }));
    }
    return Object.freeze({ plan: Object.freeze(sp), floors: Object.freeze(floors), kindOf });
  }

  function scheduleOf(masterSeed, grid = false) {
    if (masterSeed === undefined || masterSeed === null || masterSeed === '') throw new TypeError('masterSeed is required');
    const D = layoutOf(grid);
    const key = `${D.id}|${masterSeed}`;
    if (!schedules.has(key)) schedules.set(key, buildSchedule(masterSeed, D));
    return schedules.get(key);
  }

  /**
   * floorSpec(masterSeed, floor): everything about one floor that is fixed by the tower, never by the slice that shows it.
   * baseY is the walking surface of the floor's hall: floor 1 stands at y = 0 on the founding level groundY (-3.5 m), and
   * baseY(k) is the sum of the pitches of floors 1 .. k - 1. ceilingY is the underside of the ceiling slab.
   */
  function floorSpec(masterSeed, floor, grid = false) {
    stratumOf(floor);
    return scheduleOf(masterSeed, grid).floors[floor];
  }

  // ------------------------------------------------------------------ the landing level of an L-turn stair
  const lceilMemo = new Map();

  /**
   * An L-turn stair's landing stands on a pier, and that pier stands on the ceiling slab of the landing of the L-turn two floors down
   * (or on the ground, for the first). The height of that slab above the stair's lower threshold depends only on the stair's own
   * layout (side, yaw, corridor gap, rise), so it is measured once on a two-room probe and kept.
   */
  function landingCeilingRise(sp, yaw, rise, D) {
    const key = [D.id, sp.tS, sp.sL, yaw, rise].join('|');
    if (lceilMemo.has(key)) return lceilMemo.get(key);
    const face = sp.sL > 0 ? '+Z' : '-Z';
    const Z = (t) => sp.sL * (D.hallDepth / 2 + D.shell.wall + t);
    const wingWidth = D === GRID ? 9 : 10;
    const hallSize = { width: [D === GRID ? 12 : 10], depth: [D.hallDepth] };
    const graph = {
      id: 'probe', name: 'L-turn probe', varied: true, floors: 2,
      nodes: [
        { id: 'H', name: 'Hall', kind: 'hall', shape: 'box', height: 4, support: 'WORLD', ghost: true, shell: D.shell, size: hallSize, place: { type: 'at', x: 0, z: 0, level: 0, yaw: 0 } },
        { id: 'W', name: 'Wing', kind: 'wing', shape: 'box', height: 4, support: 'FOUNDED', ghost: true, foundationY: -100, shell: D.shell, size: { width: [wingWidth], depth: [D.wingDepth] },
          place: { type: 'at', x: D.wingX, z: Z(sp.tS + wingWidth / 2 + D.shell.wall), level: rise, yaw, aim: { S: { x: -1.5, z: Z(D.aimS(sp.tS)) } } } },
      ],
      edges: [{ id: 'S', a: 'H', b: 'W', dir: face, faceA: face, faceB: '+X', stair: 'L_TURN' }],
      slotOffset: { 'H.S': sp.sL > 0 ? D.stairX : -D.stairX }, voids: [],
    };
    const res = K.generateCluster('probe', { graph, detour: false, ...connectorsOf(D) });
    const world = K.replayWorld(res);
    const conn = world.connectors.find((c) => c.type === 'STAIRCASE');
    const slab = conn && conn.solids.find((s) => /\.lceil0$/.test(s.id));
    if (!slab) throw new Error(`L-turn probe (tS ${sp.tS}, yaw ${yaw}, rise ${rise}) built no landing`);
    const rel = r6(slab.cy + slab.sy / 2);
    lceilMemo.set(key, rel);
    return rel;
  }

  /** The founding level of the landing pier of the L-turn stair S<k>: the landing ceiling of S<k-2>, else the ground. */
  function landingFoundationY(masterSeed, k, D) {
    const { plan, floors } = scheduleOf(masterSeed, D === GRID);
    if (k - 2 < 2) return GROUND_Y;
    const lower = floors[k - 3];
    return r6(lower.baseY + landingCeilingRise(plan, floors[k - 2].wing.yaw, lower.pitch, D));
  }

  // ------------------------------------------------------------------ the plan of one slice window
  function checkArgs(masterSeed, startFloor, floorCount) {
    if (!Number.isInteger(startFloor) || !Number.isInteger(floorCount)) throw new TypeError('startFloor and floorCount must be integers');
    if (floorCount < MIN_SLICE || floorCount > MAX_SLICE) throw new RangeError(`floorCount must be ${MIN_SLICE}..${MAX_SLICE}`);
    if (startFloor < 1 || startFloor + floorCount - 1 > FLOORS) throw new RangeError(`A slice of ${floorCount} floors must start in 1..${FLOORS - floorCount + 1}`);
    if (masterSeed === undefined || masterSeed === null || masterSeed === '') throw new TypeError('masterSeed is required');
  }

  const spaceFloorOf = (id) => { const m = /^[HRWA](\d+)$/.exec(id); return m ? Number(m[1]) : null; };
  /** The floor that owns an edge: the ascent stair S<k> climbs out of floor k - 1; everything else belongs to its own floor. */
  const edgeFloorOf = (id) => { const m = /^(HR|[SCA])(\d+)$/.exec(id); return m ? (m[1] === 'S' ? Number(m[2]) - 1 : Number(m[2])) : null; };

  /** The target graph of a slice window, with absolute coordinates from the floor schedule. */
  function sliceGraph(masterSeed, startFloor, floorCount, grid = false) {
    checkArgs(masterSeed, startFloor, floorCount);
    const D = layoutOf(grid);
    const MODES = D.modes;
    const { plan, floors } = scheduleOf(masterSeed, grid);
    const own = grid ? { shell: D.shell } : {}; // what every room of the grid tower carries
    const s0 = startFloor;
    const e0 = startFloor + floorCount - 1;
    const nodes = [];
    const edges = [];
    const voids = [];
    const slotOffset = {};
    const off = (face, x) => (face === '+Z' ? x : -x);
    const Z = (s, t) => s * (D.hallDepth / 2 + D.shell.wall + t);

    const hall = (k, ghost) => {
      const f = floors[k];
      return {
        id: `H${k}`, name: `Hall ${k}`, kind: 'hall', shape: 'box', height: f.interiorHeight, support: k === 1 ? 'GROUND' : 'WORLD', size: { width: [f.hallWidth], depth: [D.hallDepth] }, ...own,
        ...(k === 1 ? { level: 0 } : { place: { type: 'at', x: 0, z: 0, level: f.baseY, yaw: 0 } }), ...(ghost ? { ghost: true } : {}),
      };
    };
    const rotunda = (k, ghost) => {
      const f = floors[k];
      return {
        id: `R${k}`, name: `Rotunda ${k}`, kind: 'rotunda', shape: 'cylinder', height: f.interiorHeight, support: k === 1 ? 'GROUND' : 'WORLD', size: { radius: [f.rotundaRadius] }, ...own,
        place: { type: 'at', x: f.rotunda.x, z: 0, level: f.baseY, yaw: 0 }, ...(ghost ? { ghost: true } : {}),
      };
    };
    const wing = (k, ghost) => {
      const f = floors[k];
      const w = f.wing;
      const L = w.kind === 'L';
      return L
        ? { id: `W${k}`, name: `Wing ${k} (L-turn core)`, kind: 'wing', shape: 'box', height: f.interiorHeight, support: 'FOUNDED', foundationY: w.foundationY, size: { width: [f.wingWidth], depth: [D.wingDepth] }, ...own,
          place: { type: 'at', x: D.wingX, z: Z(w.side, plan.tS + f.wingWidth / 2 + D.shell.wall), level: f.baseY, yaw: w.yaw, aim: { [`S${k}`]: { x: -1.5, z: Z(w.side, D.aimS(plan.tS)) }, [`C${k}`]: { x: D.returnX, z: Z(w.side, plan.tS) } } }, ...(ghost ? { ghost: true } : {}) }
        : { id: `W${k}`, name: `Wing ${k} (straight core)`, kind: 'wing', shape: 'box', height: f.interiorHeight, support: 'FOUNDED', foundationY: w.foundationY, size: { width: [f.wingWidth], depth: [D.wingDepth] }, ...own,
          place: { type: 'at', x: plan.uW, z: Z(w.side, D.wellDepth + D.wingDepth / 2 + D.shell.wall), level: f.baseY, yaw: w.yaw, aim: { [`C${k}`]: { x: D.backX, z: Z(w.side, D.wellDepth) } } }, ...(ghost ? { ghost: true } : {}) };
    };
    const stair = (k) => {
      const w = floors[k].wing;
      slotOffset[`H${k - 1}.S${k}`] = off(w.face, D.stairX);
      return w.kind === 'L'
        ? { id: `S${k}`, a: `H${k - 1}`, b: `W${k}`, dir: w.face, faceA: w.face, faceB: '+X', stair: 'L_TURN', groundY: landingFoundationY(masterSeed, k, D) }
        : { id: `S${k}`, a: `H${k - 1}`, b: `W${k}`, dir: w.face, stair: 'STRAIGHT' };
    };
    const alcove = (k, ghost = false) => {
      const f = floors[k];
      const a = f.alcove;
      if (!a) return;
      const x = -(f.hallWidth / 2 + D.shell.wall + a.gap + D.shell.wall + a.width / 2);
      nodes.push({
        id: `A${k}`, name: k === APEX ? 'Apex chamber' : `Alcove ${k} (${a.mode.toLowerCase()})`, kind: 'alcove', shape: 'box', height: a.height, support: 'FOUNDED', foundationY: a.foundationY, size: { width: [a.width], depth: [a.depth] }, ...own,
        ...(a.mode === 'ROPE' ? { pierScale: [0.8] } : {}), // the pier must stay out of the rope's 0.25 m clear drop
        place: { type: 'at', x, z: 0, level: a.level, yaw: 0 }, ...(ghost ? { ghost: true } : {}),
      });
      const optional = MODES[a.mode].optional;
      edges.push({ id: `A${k}`, a: `H${k}`, b: `A${k}`, dir: '-X', ...(optional ? { optional: true, crossing: 'CHIMNEY' } : {}) });
      if (optional) {
        const y0 = f.baseY - 0.5;
        const y1 = a.level + a.height + 0.5;
        voids.push({ id: `CHIMNEY.A${k}`, name: `Chimney ${k}`, after: `H${k}`, kind: 'shaft', center: v(-(f.hallWidth / 2 + D.shell.wall) - a.gap / 2, (y0 + y1) / 2, 0), size: v(a.gap, y1 - y0, a.depth + 1), yawDeg: 0 });
      }
    };

    if (s0 > 1) { // the floor below: the hall and rotunda that carry floor s0, and the lower end of its ascent stair
      nodes.push(hall(s0 - 1, true));
      // a ladder or rope of the floor below climbs into the height of this floor: its clearance zone keeps the props of this floor off it,
      // so the alcove is solved here too (and left out of what the slice owns) and the props of a shared floor never depend on the slice
      const below = floors[s0 - 1].alcove;
      if (below && (below.mode === 'LADDER' || below.mode === 'ROPE')) alcove(s0 - 1, true);
      nodes.push(rotunda(s0 - 1, true));
      edges.push({ id: `HR${s0 - 1}`, a: `H${s0 - 1}`, b: `R${s0 - 1}`, dir: '+X' });
    }
    for (let k = s0; k <= e0; k++) {
      const f = floors[k];
      if (k >= 2) nodes.push(wing(k, false));
      nodes.push(hall(k, false));
      alcove(k);
      nodes.push(rotunda(k, false));
      if (k >= 2) { edges.push(stair(k)); edges.push({ id: `C${k}`, a: `W${k}`, b: `H${k}`, dir: OPP[f.wing.face] }); }
      edges.push({ id: `HR${k}`, a: `H${k}`, b: `R${k}`, dir: '+X' });
      // the open well beside the straight stairs: one band per floor, so bands of neighbouring slices meet exactly
      voids.push({ id: `WELL.void.${k}`, name: `Open well, floor ${k}`, after: `H${k}`, kind: 'shaft', center: f.well.center, size: f.well.size, yawDeg: 0 });
    }
    if (e0 < FLOORS) { // the wing above: the upper end of the ascent stair that leaves this slice
      nodes.push(wing(e0 + 1, true));
      edges.push(stair(e0 + 1));
    }
    return Object.freeze({
      id: `tower100s${s0}x${floorCount}`, name: `Tower slice: floors ${s0}..${e0}`, varied: true, floors: floorCount, nodes, edges, slotOffset, voids, ...(grid ? { grid: { M: D.M, T: D.T, H: D.H } } : {}),
      slice: { startFloor: s0, floorCount, hallWidth: floors[s0].hallWidth, alcoves: floors.slice(s0, e0 + 1).map((f) => f && f.alcove).filter(Boolean) },
    });
  }

  // ------------------------------------------------------------------ the slice
  const ok = (s) => s === 'ACCEPTED' || s === 'INHABITANT_RESOLVED';

  const portOf = (world, spaceId, edgeId) => {
    const sp = world.spaces.get(spaceId);
    const cp = sp.connectionPoints.find((c) => c.id === `${spaceId}.${edgeId}`);
    return {
      space: spaceId, portal: cp.id, edge: edgeId,
      position: { x: r3(cp.position.x), y: r3(cp.thresholdElevation), z: r3(cp.position.z) }, normal: { x: r3(cp.normal.x), y: r3(cp.normal.y || 0), z: r3(cp.normal.z) },
      width: r3(cp.clearWidth), height: r3(cp.clearHeight),
    };
  };

  /** Where each owned ascent stair leaves the floor below, in world terms (for the anti-linearity rule). */
  function stairCoresOf(world, owned) {
    return [...owned.edges].filter((id) => /^S\d+$/.test(id)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).map((id) => {
      const k = Number(id.slice(1));
      const lower = `H${k - 1}`;
      const sp = world.spaces.get(lower);
      const cp = sp.connectionPoints.find((c) => c.id === `${lower}.${id}`);
      const n = cp.normal;
      const conn = world.connectors.find((c) => c.edge === id && c.type === 'STAIRCASE');
      return {
        edge: id, floor: k, fromFloor: k - 1, lower, upper: `W${k}`, kind: conn && conn.summary && conn.summary.kind === 'L_TURN' ? 'L_TURN' : 'STRAIGHT',
        face: Math.abs(n.x) > Math.abs(n.z) ? (n.x > 0 ? '+X' : '-X') : (n.z > 0 ? '+Z' : '-Z'),
        position: { x: r3(cp.position.x), y: r3(cp.thresholdElevation), z: r3(cp.position.z) }, yawDeg: r3(Math.atan2(-n.z, n.x) * (180 / Math.PI)),
      };
    });
  }

  function floorTable(masterSeed, s0, e0, placed, grid) {
    const out = [];
    for (let k = s0; k <= e0; k++) {
      const f = floorSpec(masterSeed, k, grid);
      const ids = [`H${k}`, `R${k}`, k >= 2 ? `W${k}` : null, f.alcove ? `A${k}` : null].filter((id) => id && placed.has(id));
      out.push({
        floor: k, index: k - s0, stratum: f.stratum, level: f.baseY, baseY: f.baseY, ceilingY: f.ceilingY, elevation: nominalElevation(k), ceilingHeight: f.interiorHeight,
        pitch: f.pitch, stairIn: f.stairIn, spaces: ids,
        alcove: f.alcove ? { id: `A${k}`, mode: f.alcove.mode, rise: f.alcove.dy, gap: f.alcove.gap } : null,
      });
    }
    return out;
  }

  /**
   * generateTowerSlice(masterSeed, startFloor, floorCount = 4, options)
   *   options.props  place the graybox props (default true)
   *   options.grid   compose the floors on the 3 m grid of the modular library (see GRID)
   * Returns { schema, masterSeed, startFloor, endFloor, floorCount, variant, attempts, floors, floorElevations, strata, result, stage3, props,
   *   safety, stairCores, shortcuts, deadEndSpaces, caps, owned, pads, seam, seamPorts, bidirectionalVerified, hash }.
   * `result` and `stage3` describe the window (the slice plus its ghost neighbours); `owned` says what the slice itself holds.
   */
  function generateTowerSlice(masterSeed, startFloor, floorCount = 4, options = {}) {
    checkArgs(masterSeed, startFloor, floorCount);
    const s0 = startFloor;
    const e0 = startFloor + floorCount - 1;
    const grid = Boolean(options.grid);
    const graph = sliceGraph(masterSeed, s0, floorCount, grid);
    const result = K.generateCluster(`T100:${masterSeed}`, { graph, detour: false, ...connectorsOf(layoutOf(grid)), nodeRng: (node, attempt) => rngOf('node', masterSeed, node.id, attempt) });
    const fail = (why) => { throw new Error(`No valid tower slice for seed ${masterSeed}, floors ${s0}..${e0}: ${why}`); };
    if (result.final.state !== 'COMPLETE') {
      const bad = result.edges.filter((e) => e.state === 'PENDING' && e.required).map((e) => `${e.id} (${e.reason ? e.reason.rule : '?'})`);
      const unplaced = result.nodes.filter((n) => n.status !== 'PLACED').map((n) => n.id);
      fail(`Stage 2: required edge(s) PENDING: ${bad.join(', ')}${unplaced.length ? `; unplaced: ${unplaced.join(', ')}` : ''}`);
    }
    const stage3 = I.solve(result);
    if (stage3.final.stillPending) fail(`Stage 3: ${stage3.edges.filter((e) => e.state === 'PENDING').map((e) => e.id).join(', ')} unresolved`);
    const world = I.inhabitedWorld(result, stage3);
    const safety = I.safetyAudit(result, stage3, { world });
    if (safety.violations.length) fail(`Safety: ${safety.violations[0].rule} ${safety.violations[0].reason}`);
    const total = I.reachability(result, stage3).total;
    if (total.unreachable.length) fail(`unreachable: ${total.unreachable.join(', ')}`);

    const ownedSpaces = result.graph.nodes.map((n) => n.id).filter((id) => { const f = spaceFloorOf(id); return f >= s0 && f <= e0; });
    const ownedEdges = result.graph.edges.map((e) => e.id).filter((id) => { const f = edgeFloorOf(id); return f >= s0 && f <= e0; });
    const owned = { spaces: ownedSpaces.sort(), edges: ownedEdges.sort() };
    const ownedSet = new Set(owned.spaces);
    const pads = result.graph.nodes.map((n) => n.id).filter((id) => !ownedSet.has(id)).sort();
    const props = options.props === false ? null : P.placeProps(result, stage3, { rooms: ownedSet });
    const floors = floorTable(masterSeed, s0, e0, new Set(owned.spaces), grid);
    const deadEndSpaces = safety.deadEnds.filter((id) => ownedSet.has(id)).map((id) => {
      const sp = world.spaces.get(id);
      const f = floors.find((x) => x.spaces.includes(id));
      const enc = world.enclosureFacts(id);
      const node = graph.nodes.find((n) => n.id === id);
      const kind = node ? node.kind : 'room';
      return {
        id, kind, floor: f ? f.floor : null, level: sp.position.y, interior: sp.shape === 'box' ? { width: sp.interior.width, depth: sp.interior.depth, height: sp.interior.height } : { radius: sp.interior.radius, height: sp.interior.height },
        bounded: !enc.missing.length && enc.floor >= 0.1 && enc.ceiling, floorThickness: enc.floor, walls: enc.walls, safeBacktrack: true,
        deliberate: kind === 'alcove', props: props ? props.props.filter((d) => d.room === id).length : null,
      };
    });
    const circulation = K.circulation(owned.spaces, stage3.edges.filter(e =>
      ok(e.state) && ownedSet.has(e.a) && ownedSet.has(e.b)), 'H' + s0);
    if (circulation.trapped.length || circulation.unreachable.length) fail('Invalid owned circulation');
    const shortcuts = [];
    for (const e of graph.edges.filter((x) => x.crossing === 'CHIMNEY' && ownedEdges.includes(x.id))) {
      const x = stage3.edges.find((y) => y.id === e.id);
      const el = x && stage3.elements.find((y) => y.id === x.element);
      if (!el || !['LADDER', 'ROPE'].includes(el.type)) continue;
      const k = edgeFloorOf(e.id);
      shortcuts.push({ edge: e.id, tag: 'SECRET_SHORTCUT', kind: el.type, element: el.id, from: e.a, to: e.b, fromFloor: k, toFloor: k, rise: r3(el.dims.rise), bidirectional: true });
    }
    const seam = { bottom: null, top: null };
    if (s0 > 1) seam.bottom = { kind: 'SLICE_BOUNDARY_STITCHED', boundaryFloor: s0 - 1, floor: s0, state: 'STITCHED', port: portOf(world, `W${s0}`, `S${s0}`) };
    if (e0 < FLOORS) seam.top = { kind: 'SLICE_BOUNDARY_STITCHED', boundaryFloor: e0, floor: e0 + 1, state: 'STITCHED', port: portOf(world, `W${e0 + 1}`, `S${e0 + 1}`) };
    const caps = {
      bottom: { floor: s0, kind: s0 === 1 ? 'GROUND_ENTRY' : 'SEAM', spaces: floors[0].spaces },
      top: { floor: e0, kind: e0 === FLOORS ? 'APEX' : 'SEAM', spaces: floors[floorCount - 1].spaces },
    };
    const floorElevations = floors.map((f) => ({ floor: f.floor, baseY: f.baseY, ceilingY: f.ceilingY, stratum: f.stratum }));
    // Stage 4, pillars and windows: what the slice owns. A window belongs to the space whose wall it carves, so floor k's windows are the
    // same in every slice that holds floor k; the audit keeps every placement and every rejection.
    const wp = world.windowPlan;
    const windows = wp ? {
      list: wp.windows.filter((x) => ownedSet.has(x.space)), masses: (wp.masses || []).filter((x) => ownedSet.has(x.space)), audit: wp.audit.filter((a) => ownedSet.has(a.ref.space)),
      counts: wp.windows.filter((x) => ownedSet.has(x.space)).reduce((c, x) => { c[x.mode] = (c[x.mode] || 0) + 1; return c; }, {}),
    } : null;
    const pillars = props && props.pillars ? props.pillars.filter((p) => ownedSet.has(p.room)) : [];
    for (const f of floors) {
      f.windows = windows ? windows.list.filter((x) => x.floor === f.floor).length : 0;
      f.pillars = pillars.filter((p) => p.floor === f.floor).length;
    }
    return Object.freeze({
      schema: SCHEMA, masterSeed, startFloor: s0, endFloor: e0, floorCount, variant: 0, attempts: [], ...(grid ? { grid: graph.grid } : {}),
      strata: [...new Set(floors.map((f) => f.stratum))], floors, floorElevations, result, stage3, props, safety: { ...safety, violations: [] },
      windows, pillars, stairCores: stairCoresOf(world, owned), shortcuts, deadEndSpaces, caps, owned, pads, seam,
      seamPorts: { bottomPort: seam.bottom ? seam.bottom.port : null, topPort: seam.top ? seam.top.port : null },
      circulation, bidirectionalVerified: !circulation.trapped.length && !circulation.unreachable.length
        && safety.arcs === 2 * stage3.edges.filter(e => ok(e.state)).length,
      hash: { trace: V.hashTrace(result), inhabitants: V.hashTrace(stage3), props: props ? V.hashTrace(props) : null, windows: windows ? V.hashTrace(windows.list) : null },
    });
  }

  // ------------------------------------------------------------------ owned geometry (what a slice really holds)
  /** The shapes of the window world that belong to the slice: its own rooms, its own connectors, its own inhabitants and props. */
  function ownedShapes(slice, world) {
    const w = world || I.inhabitedWorld(slice.result, slice.stage3);
    const spaces = new Set(slice.owned.spaces);
    const edges = new Set(slice.owned.edges);
    const out = [];
    for (const s of w.allShapes({ includeFree: false })) {
      if (['free', 'zone', 'probe', 'passage', 'obstacle'].includes(s.role)) continue;
      const head = String(s.id).split('.')[0];
      if (w.spaces.has(head)) { if (spaces.has(head)) out.push(s); } else if (head === 'conn') { if (edges.has(String(s.id).split('.')[1])) out.push(s); } else out.push(s);
    }
    return out;
  }

  /**
   * combineSlices([sliceA, sliceB, ...]): one WorldState holding what each slice owns, for adjacent slices in order. The ascent stair that
   * leaves the top of one slice and the carved arrival doorway at the bottom of the next are both in it, so the seam can be audited as
   * a single world. Also returns the union of the inhabitant edges and elements. Throws if the slices are not adjacent and in order.
   */
  function combineSlices(slices) {
    const list = [...slices].sort((a, b) => a.startFloor - b.startFloor);
    for (let i = 1; i < list.length; i++) {
      if (list[i].masterSeed !== list[0].masterSeed) throw new Error('combineSlices: slices of different towers');
      if (list[i].startFloor !== list[i - 1].endFloor + 1) throw new Error(`combineSlices: floors ${list[i - 1].endFloor} and ${list[i].startFloor} are not adjacent`);
    }
    const world = new W.WorldState({ config: { ...C.CONFIG, ...C.STAGE2, ...(list[0].grid ? C.GRID : {}) } });
    const edges = [];
    const elements = [];
    const props = [];
    const windows = [];
    for (const sl of list) {
      const w = I.inhabitedWorld(sl.result, sl.stage3);
      const spaces = new Set(sl.owned.spaces);
      const own = new Set(sl.owned.edges);
      for (const [id, sp] of w.spaces) if (spaces.has(id)) world.spaces.set(id, sp);
      for (const c of w.connectors) if (own.has(c.edge)) world.connectors.push(c);
      windows.push({ w, own });
      for (const e of sl.stage3.edges) if (own.has(e.id)) edges.push(e);
      for (const el of sl.stage3.elements) if (own.has(el.edge)) elements.push(el);
      if (sl.props) props.push(...sl.props.props);
    }
    // the ends of the combination: a stair that leaves through the top seam (or arrives through the bottom one) ends in a neighbour that no
    // slice here owns; that neighbour joins as a ghost so the connector keeps both of its ends and the open portal is audited like any other
    const ghosts = [];
    for (const { w, own } of windows) {
      for (const c of w.connectors) {
        if (!own.has(c.edge)) continue;
        for (const end of [c.a, c.b]) if (!world.spaces.has(end)) { world.spaces.set(end, w.spaces.get(end)); ghosts.push(end); }
      }
    }
    return { world, edges, elements, props, ghosts, startFloor: list[0].startFloor, endFloor: list[list.length - 1].endFloor, slices: list };
  }

  /** Reachability over the combined edges, both directions, from the first hall: { reachable, unreachable } among the owned spaces. */
  function combinedReachability(combined) {
    const ids = [...combined.world.spaces.keys()];
    const active = combined.edges.filter(e => ok(e.state) && combined.world.spaces.has(e.a) && combined.world.spaces.has(e.b));
    const { reachable, unreachable, trapped } = K.circulation(ids, active, 'H' + combined.startFloor);
    return { reachable, unreachable, trapped };
  }

  // ------------------------------------------------------------------ independent verification
  const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

  /**
   * verifySlice(slice) re-derives every Stage 4 guarantee from the geometry and returns { problems, checks, seams }.
   * An empty problems list means: zero dangling connectors, every dead end bounded and furnished, every traversal walkable
   * both ways, every space reachable, the stair cores displaced floor to floor, the Floor 1 and Floor 100 caps closed, every internal
   * seam SLICE_BOUNDARY_STITCHED (an open, aligned, scheduled portal, never a blind wall), and the Stage 2 and 3 world audits clean.
   */
  function verifySlice(slice) {
    const problems = [];
    const { result, stage3, props } = slice;
    const world = I.inhabitedWorld(result, stage3);
    const audit = I.safetyAudit(result, stage3, { world });
    for (const x of audit.violations) problems.push(`${x.rule}: ${x.reason}`);
    for (const p of I.validate(result, stage3)) problems.push(`inhabitants: ${p}`);
    if (props) for (const p of P.validate(result, stage3, props)) problems.push(`props: ${p}`);
    const total = I.reachability(result, stage3).total;
    if (total.unreachable.length) problems.push(`REACHABILITY: ${total.unreachable.join(', ')} cannot be reached`);
    if (stage3.final.stillPending) problems.push(`${stage3.final.stillPending} edge(s) still PENDING`);
    for (const d of slice.deadEndSpaces) {
      if (!d.bounded) problems.push(`BOUNDED_DEAD_END: ${d.id} is not bounded`);
      if (d.deliberate && props && !(d.props >= 1)) problems.push(`BOUNDED_DEAD_END: alcove ${d.id} has no interior landmark`);
    }
    if (!slice.deadEndSpaces.some((d) => d.deliberate)) problems.push('no deliberate dead-end alcove in the slice');
    const cores = slice.stairCores;
    for (let i = 1; i < cores.length; i++) {
      const a = cores[i - 1];
      const b = cores[i];
      const d = Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z);
      if (a.face === b.face || d < 6) problems.push(`STAIR_CORE_DISPLACED: ${a.edge} and ${b.edge} sit ${r3(d)} m apart on face ${a.face} / ${b.face}`);
      if (a.upper === b.lower) problems.push(`STAIR_CORE_DISPLACED: ${a.edge} arrives in the room ${b.edge} leaves from`);
    }
    if (!slice.shortcuts.length || slice.shortcuts.some((s) => s.tag !== 'SECRET_SHORTCUT' || !stage3.edges.some((e) => e.id === s.edge && e.state === 'INHABITANT_RESOLVED'))) problems.push('no resolved SECRET_SHORTCUT');
    // the caps: every room of the first and last floor is a closed walkable room
    for (const cap of [slice.caps.bottom, slice.caps.top]) {
      if (!cap.spaces.length) problems.push(`slice cap at floor ${cap.floor} holds no space`);
      for (const id of cap.spaces) {
        const f = world.floorFacts(id);
        const e = world.enclosureFacts(id);
        if (f.thickness < 0.1 || f.footprint < 2 || e.missing.length || !e.ceiling) problems.push(`slice cap ${id} is not a closed walkable room`);
      }
    }
    // pillars: every one spans its slab to slab exactly and its parts are all >= 0.1 m
    if (props && props.pillars) {
      const ownedRooms = new Set(slice.owned.spaces);
      const byPillar = new Map();
      for (const d of props.props) { const m = /^(prop\.[^.]+\.pillar\d+)\./.exec(d.id); if (m) (byPillar.get(m[1]) || byPillar.set(m[1], []).get(m[1])).push(d); }
      for (const [id, parts] of byPillar) {
        const room = parts[0].room;
        if (!ownedRooms.has(room)) continue;
        const sw = C.spaceWorld(world.spaces.get(room));
        const floorTop = C.yRange(sw.solids.find((x) => x.role === 'floor'))[1];
        const ceilY = C.yRange(sw.solids.find((x) => x.role === 'ceiling'))[0];
        const levels = parts.map((d) => { const h = d.type === 'box' ? d.size.y : d.height; return { role: d.kind, r: d.type === 'box' ? Math.min(d.size.x, d.size.z) / 2 : d.radius, y0: d.center.y - h / 2, y1: d.center.y + h / 2 }; }).sort((a, b) => a.y0 - b.y0);
        for (const p of PW.verifyPillarParts(levels, floorTop, ceilY)) problems.push(`PILLAR_SPAN: ${id}: ${p}`);
      }
    }
    // windows: real openings, no wall sliver, LIGHT windows cannot drop a body, TRAVERSAL portals walk both ways (BIDIRECTIONAL_RETURN)
    for (const p of PW.verifyWindows(world, (d) => new Set(slice.owned.spaces).has(d.space))) problems.push(p);
    const seams = [];
    const seamProblem = (side, why) => problems.push(`SLICE_BOUNDARY_STITCHED: ${side} seam: ${why}`);
    const checkSeam = (side, floor, stairEdge, portSpace, port) => {
      const spec = floorSpec(slice.masterSeed, floor, Boolean(slice.grid));
      const conn = world.connectors.find((c) => c.edge === stairEdge && c.type === 'STAIRCASE');
      const rec = { rule: 'SLICE_BOUNDARY_STITCHED', side, floor, state: 'STITCHED', port, problems: [] };
      const bad = (why) => { rec.state = 'BROKEN'; rec.problems.push(why); seamProblem(side, why); };
      const sp = world.spaces.get(portSpace);
      if (!conn) bad(`${stairEdge} has no committed stair: the portal would be a blind wall`);
      if (!sp) bad(`${portSpace} is missing`);
      if (conn && sp) {
        if (!near(port.position.y, spec.baseY, 0.0015)) bad(`portal threshold ${port.position.y} m is not the scheduled floor ${floor} elevation ${spec.baseY} m`);
        if (!(conn.passage && conn.passage.length)) bad('the portal keeps no clear passage');
        // the doorway is carved: the wing's wall that backs the portal is represented by pieces, not by the original box
        const cp = sp.connectionPoints.find((c) => c.id === port.portal);
        const pieces = world.shapesOf(sp).filter((x) => x.role === 'wall' && x.parent === cp.backing.solidId);
        if (!pieces.length) bad('the wall behind the portal is not carved');
        if (port.width < 1.4 || port.height < 2.2) bad(`portal ${port.width} x ${port.height} m is too small to walk`);
        const top = conn.solids.filter((x) => x.role === 'step' || /landing/.test(x.id)).map((x) => x.cy + x.sy / 2);
        if (!top.length || Math.max(...top) < spec.baseY - 0.31) bad('the stair does not reach the scheduled threshold of the upper floor');
      }
      seams.push(rec);
    };
    if (slice.seam.bottom) checkSeam('bottom', slice.startFloor, `S${slice.startFloor}`, `W${slice.startFloor}`, slice.seam.bottom.port);
    if (slice.seam.top) checkSeam('top', slice.endFloor + 1, `S${slice.endFloor + 1}`, `W${slice.endFloor + 1}`, slice.seam.top.port);
    // no ghost leaks into what the slice owns, and the ground cap stands on the ground
    const leak = ownedShapes(slice, world).filter((s) => slice.pads.includes(String(s.id).split('.')[0]));
    if (leak.length) problems.push(`SLICE_BOUNDARY_STITCHED: ${leak.length} solid(s) of a ghost neighbour would be exported twice (${leak[0].id})`);
    if (slice.startFloor === 1) {
      const h = world.spaces.get('H1');
      const bottom = Math.min(...C.spaceWorld(h).masses.map((m) => C.yRange(m)[0]));
      if (!near(bottom, GROUND_Y, 1e-6)) problems.push(`TERMINUS_FLOOR_REQUIRED: the ground entry hall does not stand on the ground (pier bottom ${r3(bottom)} m, ground ${GROUND_Y} m)`);
    }
    if (slice.endFloor === FLOORS && !slice.deadEndSpaces.some((d) => d.id === `A${FLOORS}` && d.bounded)) problems.push('BOUNDED_DEAD_END: the apex chamber is not a bounded dead end');
    return { problems, checks: audit.checked, seams };
  }

  const api = {
    SCHEMA, FLOORS, STRATA, MODES, GRID, MIN_SLICE, MAX_SLICE, GROUND_Y, stratumOf, nominalElevation, floorSpec, sliceGraph, generateTowerSlice, verifySlice,
    combineSlices, combinedReachability, ownedShapes, spaceFloorOf, edgeFloorOf,
  };
  if (isNode) module.exports = api;
  else root.TowerTower100 = api;
})(typeof window !== 'undefined' ? window : globalThis);

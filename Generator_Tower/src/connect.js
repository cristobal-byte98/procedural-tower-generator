/*
 * Task 2: connection evaluation between two spaces.
 * Pure functions. Loads in the browser (window.TowerConnect) and in Node.
 *
 * Everything is world-space "shapes": boxes {type:'box', cx,cy,cz, sx,sy,sz, yaw}
 * and cylinders {type:'cylinder', cx,cy,cz, r, h}. Yaw is about +Y (degrees).
 * Every connector part is a box with real thickness. Stairs are stepped
 * prisms (stacked boxes), so no wedge is needed yet.
 */
(function (root) {
  'use strict';

  const M = typeof module !== 'undefined' && module.exports ? require('./model.js') : root.TowerModel;
  const { buildSpace, rotateY, toWorld, check, round, RULES } = M;

  // ------------------------------------------------------------------ config
  // Every value is PROVISIONAL and will be tuned by playtesting.
  const CONFIG = Object.freeze({
    // Mandatory: alignment of the two portals
    alignMaxAngleDeg: 5,         // deg, between portal A normal and the reverse of B's
    alignMaxLateral: 0.3,        // m, sideways offset between the two portal centers
    // Mandatory: passage size
    minClearWidth: 0.9,          // m
    minClearHeight: 2.2,         // m, vertical headroom
    // Mandatory: type gates
    sameLevelTol: 0.05,          // m, threshold elevations closer than this are "same level"
    wallContactTol: 0.01,        // m, portal faces closer than this are "touching"
    directMaxWallOverlap: 0.25,  // m, how far two walls may interpenetrate
    corridorMaxLength: 12,       // m
    corridorMinLength: 0.2,      // m, shorter 'corridors' are snapping slivers (Stage 1 value was 0.01, see LEGACY)
    minPieceSize: 0.1,           // m, smallest dimension of any wall piece left by a cut (Stage 1: unchecked)
    spliceCylinderSlab: true,    // connectors may splice into a cylinder shell's slab disc (Stage 1: false)
    // Mandatory: stairs
    stairMaxSlopeDeg: 38,        // deg
    stairMaxRiser: 0.2,          // m
    stairMinTread: 0.25,         // m
    stairMaxFlightRise: 3.0,     // m, a taller flight needs a landing (only built when stairMultiFlight is on)
    stairMultiFlight: false,     // flag, Stage 2: split rises over stairMaxFlightRise into flights joined by landings
    stairMaxTotalRise: 6.0,      // m, tallest staircase (all flights) when stairMultiFlight is on
    landingMinDepth: 1.25,       // m, depth of a landing slab along the walk
    landingSlab: 0.5,            // m, landing slab thickness
    landingMaxBridgeSpan: 8.0,   // m, landing carried by both flights between the two anchored ends
    landingMaxCantilever: 2.5,   // m, landing projecting from a wall or core
    groundY: null,               // m, founding level piers may reach when nothing lower carries them (null = none)
    stairLTurn: false,           // flag, Stage 2: a stair between two perpendicular portals turns 90 degrees at its landing
    pierSlabGrounded: false,     // flag, Stage 2: a pier must stand on the top slab of lower structure and enter no void
    pierMinFoundation: 0.6,      // fraction of a pier footprint that must bear on its founding level
    // Mandatory: structure of the connector itself
    maxSpanToDepth: 16,          // span / slab depth for anything bridging the gap
    connectorMinThickness: 0.2,  // m, corridor and stair floors, walls, ceilings
    collisionTol: 0.002,         // m, overlaps smaller than this count as touching
    // Dimensions of connector parts (not pass/fail rules)
    corridorWall: 0.3,           // m
    corridorFloor: 0.5,          // m
    corridorCeiling: 0.3,        // m
    stairSlab: 0.5,              // m, vertical thickness of the stepped mass
    stairWall: 0.3,              // m
    stairCeiling: 0.3,           // m
    corridorInner: 0,            // m, clear width between corridor walls when wider than the doorway (0 = the doorway's width)
    stairCourse: 0,              // m, an L-turn lands at a level that makes its wall heights multiples of this (0 = balance the two slopes)
    cutPad: 0.05,                // m, cutter overshoot so cuts leave no slivers
    // Generation (Task 3)
    maxAttempts: 12,             // attempts, hard budget for the proposal loop
    // Soft scoring: higher is better, terms are subtracted from 100
    typePenalty: Object.freeze({ DIRECT_OPENING: 0, CORRIDOR: 10, STAIRCASE: 20 }),
    spanPenaltyPerM: 2,
    anglePenaltyPerDeg: 1,
    lateralPenaltyPerM: 10,
    stairComfortPenalty: 50,     // per m of |2*riser + tread - 0.63|
  });

  /** Hardening fixes, now the default. HARDENED is kept as an explicit alias of those values. */
  const HARDENED = Object.freeze({ corridorMinLength: 0.2, minPieceSize: 0.1, spliceCylinderSlab: true });
  /** The exact Stage 1 rules, for regression tests that document the old defects. Not for production use. */
  const LEGACY = Object.freeze({ corridorMinLength: 0.01, minPieceSize: 0, spliceCylinderSlab: false });

  /**
   * Stage 2 profile: landings, 90 degree L-turn stairs, and slab-grounded piers. Layer it on the default CONFIG;
   * Stage 1 values are untouched. An L-turn is only ever built between two perpendicular portals, which no
   * Stage 1 or Task 1 case contains, and the pier rules only add checks that every earlier pier already passes.
   */
  const STAGE2 = Object.freeze({ stairMultiFlight: true, groundY: -3.5, stairLTurn: true, pierSlabGrounded: true, pierMinFoundation: 0.6 });

  /**
   * The tower on the grid of Biblioteca_Modular (M = 3 m, T = 0.5 m): connectors are rows of library pieces. A corridor or a stair is M wide
   * outside (T wall, 2 m clear, T wall) and floor, 2.6 m of headroom and ceiling add up to 3.5 m, so a corridor's walls are H tall and a
   * stair's are whole half courses. A landing is M/2 deep. Layer it on STAGE2.
   */
  const GRID = Object.freeze({ corridorWall: 0.5, corridorCeiling: 0.4, corridorInner: 2, stairWall: 0.5, stairCeiling: 0.4, stairCourse: 1.5, landingMinDepth: 1.5 });

  const PARAM_INFO = [
    ['alignMaxAngleDeg', 'deg', 'mandatory'], ['alignMaxLateral', 'm', 'mandatory'],
    ['minClearWidth', 'm', 'mandatory'], ['minClearHeight', 'm', 'mandatory'],
    ['sameLevelTol', 'm', 'mandatory'], ['wallContactTol', 'm', 'mandatory'],
    ['directMaxWallOverlap', 'm', 'mandatory'], ['corridorMaxLength', 'm', 'mandatory'],
    ['corridorMinLength', 'm', 'mandatory'], ['minPieceSize', 'm', 'mandatory'], ['spliceCylinderSlab', 'flag', 'mandatory'],
    ['stairMaxSlopeDeg', 'deg', 'mandatory'], ['stairMaxRiser', 'm', 'mandatory'],
    ['stairMinTread', 'm', 'mandatory'], ['stairMaxFlightRise', 'm', 'mandatory'],
    ['stairMultiFlight', 'flag', 'mandatory'], ['stairMaxTotalRise', 'm', 'mandatory'],
    ['landingMinDepth', 'm', 'mandatory'], ['landingMaxBridgeSpan', 'm', 'mandatory'], ['landingMaxCantilever', 'm', 'mandatory'],
    ['landingSlab', 'm', 'dimension'], ['groundY', 'm', 'dimension'],
    ['stairLTurn', 'flag', 'mandatory'], ['pierSlabGrounded', 'flag', 'mandatory'], ['pierMinFoundation', 'ratio', 'mandatory'],
    ['maxSpanToDepth', 'ratio', 'mandatory'], ['connectorMinThickness', 'm', 'mandatory'],
    ['collisionTol', 'm', 'mandatory'],
    ['corridorWall', 'm', 'dimension'], ['corridorFloor', 'm', 'dimension'], ['corridorCeiling', 'm', 'dimension'],
    ['stairSlab', 'm', 'dimension'], ['stairWall', 'm', 'dimension'], ['stairCeiling', 'm', 'dimension'],
    ['corridorInner', 'm', 'dimension'], ['stairCourse', 'm', 'dimension'],
    ['cutPad', 'm', 'dimension'], ['maxAttempts', 'attempts', 'generation'],
    ['spanPenaltyPerM', 'points/m', 'preference'], ['anglePenaltyPerDeg', 'points/deg', 'preference'],
    ['lateralPenaltyPerM', 'points/m', 'preference'], ['stairComfortPenalty', 'points/m', 'preference'],
  ].map(([key, unit, kind]) => ({ key, unit, kind, provisional: true }));

  // ------------------------------------------------------------------ geometry helpers

  const v = (x, y, z) => ({ x, y, z });
  const DEG = 180 / Math.PI;
  const dot = (a, b) => a.x * b.x + a.z * b.z;
  const yawFromNormal = (n) => Math.atan2(-n.z, n.x) * DEG; // rotateY((1,0,0), yaw) === n

  function worldShape(space, solid, role) {
    const c = toWorld(space, solid.center);
    const base = { id: solid.id, role: role || solid.role, cx: c.x, cy: c.y, cz: c.z };
    if (solid.type === 'box') {
      return { ...base, type: 'box', sx: solid.size.x, sy: solid.size.y, sz: solid.size.z, yaw: space.yawDeg + (solid.yawDeg || 0) };
    }
    const shape = { ...base, type: 'cylinder', r: solid.radius, h: solid.height, yaw: 0 };
    // A cylinder shell's floor/ceiling disc circumscribes the 12-wall ring, so it pokes past the flat
    // outer wall faces. A connector may splice into that slab: it is judged against the inscribed disc.
    if (space.shape === 'cylinder' && (solid.role === 'floor' || solid.role === 'ceiling')) {
      shape.rSplice = space.interior.radius + space.shell.wall;
    }
    return shape;
  }

  function spaceWorld(space) {
    return {
      solids: space.solids.map((s) => worldShape(space, s)),
      masses: space.supportMasses.map((s) => worldShape(space, s, 'support')),
      free: worldShape(space, space.freeVolume, 'free'),
    };
  }

  /** Box from interval ranges in a frame: t along local x, u along local z, y absolute. */
  function frameBox(f, id, role, t0, t1, u0, u1, y0, y1) {
    const p = rotateY(v((t0 + t1) / 2, 0, (u0 + u1) / 2), f.yaw);
    return {
      id, role, type: 'box', cx: f.x + p.x, cy: (y0 + y1) / 2, cz: f.z + p.z,
      sx: t1 - t0, sy: y1 - y0, sz: u1 - u0, yaw: f.yaw,
    };
  }

  const yRange = (s) => (s.type === 'box' ? [s.cy - s.sy / 2, s.cy + s.sy / 2] : [s.cy - s.h / 2, s.cy + s.h / 2]);

  function corners(s) {
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
      const p = rotateY(v((a * s.sx) / 2, 0, (b * s.sz) / 2), s.yaw);
      return [s.cx + p.x, s.cz + p.z];
    });
  }

  function satOverlap(a, b, tol) {
    for (const poly of [a, b]) {
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i];
        const q = poly[(i + 1) % poly.length];
        const ax = q[1] - p[1];
        const az = p[0] - q[0];
        const len = Math.hypot(ax, az);
        const pa = a.map((s) => (s[0] * ax + s[1] * az) / len);
        const pb = b.map((s) => (s[0] * ax + s[1] * az) / len);
        if (Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb)) <= tol) return false;
      }
    }
    return true;
  }

  /**
   * satOverlap(corners(a), corners(b), tol) in closed form, with no allocation: the plan overlap of two yawed boxes along each of the four edge
   * normals is the intersection length of two intervals; the boxes are separated when any of them is <= tol (the same rule, the same numbers).
   */
  function boxesOverlap(a, b, tol) {
    const ra = (a.yaw * Math.PI) / 180;
    const rb = (b.yaw * Math.PI) / 180;
    const ca = Math.cos(ra); const sa = Math.sin(ra);
    const cb = Math.cos(rb); const sb = Math.sin(rb);
    // local axes in plan (x, z): x = (c, -s), z = (s, c)
    const dx = b.cx - a.cx;
    const dz = b.cz - a.cz;
    const ahx = a.sx / 2; const ahz = a.sz / 2; const bhx = b.sx / 2; const bhz = b.sz / 2;
    for (let k = 0; k < 4; k++) {
      const ux = k === 0 ? ca : k === 1 ? sa : k === 2 ? cb : sb;
      const uz = k === 0 ? -sa : k === 1 ? ca : k === 2 ? -sb : cb;
      const pa = ahx * Math.abs(ca * ux - sa * uz) + ahz * Math.abs(sa * ux + ca * uz);
      const pb = bhx * Math.abs(cb * ux - sb * uz) + bhz * Math.abs(sb * ux + cb * uz);
      const c = dx * ux + dz * uz;
      const len = Math.min(pa, c + pb) - Math.max(-pa, c - pb);
      if (len <= tol) return false;
    }
    return true;
  }

  /**
   * A box rolled about one of its own horizontal axes (shape.tilt = { axis: 'x' | 'z', deg }, applied before the yaw: the arch voussoirs of a
   * window) is bounded, for every collision test, by the yaw-only box that encloses it. Conservative, so a test never misses a contact.
   */
  const tiltCache = new WeakMap();
  function tiltBound(s) {
    let out = tiltCache.get(s);
    if (!out) tiltCache.set(s, (out = tiltBoundOf(s)));
    return out;
  }
  function tiltBoundOf(s) {
    const a = Math.abs(Math.sin((s.tilt.deg * Math.PI) / 180));
    const c = Math.abs(Math.cos((s.tilt.deg * Math.PI) / 180));
    const out = { ...s, tilt: undefined };
    if (s.tilt.axis === 'x') { out.sy = s.sy * c + s.sz * a; out.sz = s.sy * a + s.sz * c; } else { out.sy = s.sy * c + s.sx * a; out.sx = s.sy * a + s.sx * c; }
    return out;
  }

  /** True when two shapes interpenetrate by more than tol (touching is fine). */
  function overlaps(a, b, tol) {
    if (a.tilt) a = tiltBound(a);
    if (b.tilt) b = tiltBound(b);
    // same numbers as yRange, without allocating: this is the hottest function of a tower build
    const ah = (a.type === 'box' ? a.sy : a.h) / 2;
    const bh = (b.type === 'box' ? b.sy : b.h) / 2;
    if (Math.min(a.cy + ah, b.cy + bh) - Math.max(a.cy - ah, b.cy - bh) <= tol) return false;
    // plan bounding circles: shapes whose circles do not even touch are separated, whatever their shape (tol >= 0)
    if (tol >= 0) {
      const ra = a.type === 'box' ? Math.hypot(a.sx / 2, a.sz / 2) : a.r;
      const rb = b.type === 'box' ? Math.hypot(b.sx / 2, b.sz / 2) : b.r;
      const dx = a.cx - b.cx;
      const dz = a.cz - b.cz;
      if (dx * dx + dz * dz >= (ra + rb) * (ra + rb)) return false;
    }
    if (a.type === 'box' && b.type === 'box') return boxesOverlap(a, b, tol);
    if (a.type === 'cylinder' && b.type === 'cylinder') return Math.hypot(a.cx - b.cx, a.cz - b.cz) < a.r + b.r - tol;
    const [c, bx] = a.type === 'cylinder' ? [a, b] : [b, a];
    const q = rotateY(v(c.cx - bx.cx, 0, c.cz - bx.cz), -bx.yaw);
    const dx = Math.max(Math.abs(q.x) - bx.sx / 2, 0);
    const dz = Math.max(Math.abs(q.z) - bx.sz / 2, 0);
    return Math.hypot(dx, dz) < c.r - tol;
  }

  const volume = (s) => (s.type === 'box' ? s.sx * s.sy * s.sz : Math.PI * s.r * s.r * s.h);

  /** Subtract an axis-aligned (in the solid's frame) cutter from a box: up to 6 boxes. */
  function subtractBox(p, ap) {
    const diff = (((ap.yaw - p.yaw) % 360) + 360) % 360;
    const k = Math.round(diff / 90);
    if (Math.abs(diff - k * 90) > 1e-3) return [p];
    const swap = k % 2 === 1;
    const hx = p.sx / 2;
    const hy = p.sy / 2;
    const hz = p.sz / 2;
    const c = rotateY(v(ap.cx - p.cx, 0, ap.cz - p.cz), -p.yaw);
    const cy = ap.cy - p.cy;
    const ax = (swap ? ap.sz : ap.sx) / 2;
    const az = (swap ? ap.sx : ap.sz) / 2;
    const ay = ap.sy / 2;
    const I = {
      x0: Math.max(-hx, c.x - ax), x1: Math.min(hx, c.x + ax),
      y0: Math.max(-hy, cy - ay), y1: Math.min(hy, cy + ay),
      z0: Math.max(-hz, c.z - az), z1: Math.min(hz, c.z + az),
    };
    const e = 1e-6;
    if (I.x1 - I.x0 <= e || I.y1 - I.y0 <= e || I.z1 - I.z0 <= e) return [p];
    const cells = [];
    const add = (x0, x1, y0, y1, z0, z1) => {
      if (x1 - x0 > e && y1 - y0 > e && z1 - z0 > e) cells.push([x0, x1, y0, y1, z0, z1]);
    };
    add(-hx, I.x0, -hy, hy, -hz, hz);
    add(I.x1, hx, -hy, hy, -hz, hz);
    add(I.x0, I.x1, -hy, hy, -hz, I.z0);
    add(I.x0, I.x1, -hy, hy, I.z1, hz);
    add(I.x0, I.x1, -hy, I.y0, I.z0, I.z1);
    add(I.x0, I.x1, I.y1, hy, I.z0, I.z1);
    return cells.map(([x0, x1, y0, y1, z0, z1], i) => {
      const w = rotateY(v((x0 + x1) / 2, 0, (z0 + z1) / 2), p.yaw);
      return {
        ...p, id: `${p.parent || p.id}~${i}`, parent: p.parent || p.id,
        cx: p.cx + w.x, cy: p.cy + (y0 + y1) / 2, cz: p.cz + w.z, sx: x1 - x0, sy: y1 - y0, sz: z1 - z0,
      };
    });
  }

  // ------------------------------------------------------------------ portals

  function portalOf(space, pointId) {
    const cp = space.connectionPoints.find((c) => c.id === pointId || c.id === `${space.id}.${pointId}`);
    if (!cp) throw new Error(`No connection point ${pointId} in ${space.id}`);
    const wall = space.solids.find((s) => s.id === cp.backing.solidId);
    const wallYaw = space.yawDeg + wall.yawDeg;
    // Exact outward normal: pick the wall-aligned yaw that best matches the (rounded) point normal.
    const yaw = [wallYaw, wallYaw + 180, wallYaw - 90, wallYaw + 90]
      .map((y) => ({ y, score: dot(rotateY(v(1, 0, 0), y), cp.normal) }))
      .sort((a, b) => b.score - a.score)[0].y;
    return {
      space, cp, id: cp.id, yaw, normal: rotateY(v(1, 0, 0), yaw), position: cp.position,
      thickness: cp.backing.thickness, width: cp.clearWidth, height: cp.clearHeight,
      threshold: cp.thresholdElevation, jamb: cp.backing.jamb, backingId: cp.backing.solidId,
      topY: space.position.y + space.interior.height,
    };
  }

  // ------------------------------------------------------------------ candidate construction

  function portalFrame(P) {
    return { x: P.position.x, z: P.position.z, yaw: P.yaw };
  }

  /**
   * Structural support of one landing slab. Modes, tried in order:
   *   BRIDGE      both flights are anchored to the two portal walls and the whole span is <= landingMaxBridgeSpan
   *   CANTILEVER  a wall or core touches the stair's side wall at the landing; the slab projects its width (<= landingMaxCantilever) from it
   *   BEARING     a box pier (or direct contact) down to the highest solid under the slab, else to groundY
   */
  function landingSupport(ctx, slab, F, k, supporters, w, t0, t1, opt = {}) {
    const { cfg } = ctx;
    const span = opt.span ?? ctx.s;
    const tol = cfg.collisionTol;
    const under = slab.cy - slab.sy / 2;
    if (span <= cfg.landingMaxBridgeSpan + 1e-9) return { mode: 'BRIDGE', ok: true, measured: span, limit: cfg.landingMaxBridgeSpan };
    // The slab abuts the stair's side walls, so a wall or core that touches the outside face of a side wall carries it.
    const top = slab.cy + slab.sy / 2;
    const sw = cfg.stairWall;
    const probes = opt.probes ? opt.probes(under, top)
      : [[-w / 2 - sw - 0.06, -w / 2 - sw], [w / 2 + sw, w / 2 + sw + 0.06]].map(([u0, u1], i) => frameBox(F, `probe${i}`, 'probe', t0, t1, u0, u1, under, top));
    for (const c of supporters.filter((x) => (x.role === 'wall' || x.role === 'core') && x.type === 'box')) {
      const [c0, c1] = yRange(c);
      if (c0 <= under + 0.01 && c1 >= top - 0.01 && w <= cfg.landingMaxCantilever && probes.some((pr) => overlaps(pr, c, tol))) {
        return { mode: 'CANTILEVER', ok: true, measured: w, limit: cfg.landingMaxCantilever, by: c.id };
      }
    }
    const f = foundPier(slab, under, supporters, { groundY: cfg.groundY, voids: ctx.voids || [], tol, minFoundation: cfg.pierMinFoundation });
    if (!f.found) return { mode: 'NONE', ok: false, measured: 0, limit: 0 };
    if (f.height <= 0.01) return { mode: 'BEARING', ok: true, measured: 0, limit: 0, foundation: f.foundation };
    const pier = { ...slab, id: `conn.pier${k}`, role: 'support', cy: (f.base + under) / 2, sy: under - f.base };
    return { mode: 'BEARING', ok: true, measured: under - f.base, limit: 0, pier, foundation: f.foundation, coverage: f.coverage, voidHits: f.voidHits };
  }

  /**
   * Slab-grounded pier under a horizontal footprint (a world box) whose underside is at `under`.
   * The column goes down to the highest top of any solid it would meet (the roof or slab of lower structure),
   * or to groundY when nothing at all is below it: the ground is only reached by a pier that crosses no floor.
   * Returns the base, the founding solid ('GROUND' or an id), the share of the footprint that bears on that
   * founding level (sampled 10 x 10), and every void (room interior, connector passage, open shaft) the column enters.
   */
  function foundPier(foot, under, supporters, { groundY = null, voids = [], tol = 0.002, minFoundation = 0.6, toGround = false } = {}) {
    const below = under - tol;
    const col = { ...foot, id: 'probe.pier', cy: (below - 1000) / 2, sy: below + 1000 };
    let base = null;
    let by = null;
    // toGround reproduces the Stage 2 Task 1 ground pier (straight down to groundY, whatever is below), for audits
    for (const c of toGround ? [] : supporters) {
      if (c.role === 'free' || c.role === 'passage') continue;
      const top = yRange(c)[1];
      if (top <= under + 0.01 && overlaps(col, c, tol) && (base === null || top > base + 1e-9)) { base = top; by = c.id; }
    }
    let foundation = by;
    if (base === null && groundY !== null && groundY < under) { base = groundY; foundation = 'GROUND'; }
    if (base === null) return { found: false, voidHits: [], coverage: 0 };
    const column = { ...foot, id: 'pier.column', cy: (base + under) / 2, sy: Math.max(under - base, 0) };
    const voidHits = column.sy > 0.01 ? voids.filter((x) => overlaps(column, x, tol)).map((x) => x.id) : [];
    let coverage = 1;
    if (foundation !== 'GROUND' && column.sy > 0.01) {
      const level = supporters.filter((c) => c.role !== 'free' && c.role !== 'passage' && Math.abs(yRange(c)[1] - base) <= 0.01);
      const N = 10;
      let hit = 0;
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
          const p = rotateY(v(((i + 0.5) / N - 0.5) * foot.sx, 0, ((j + 0.5) / N - 0.5) * foot.sz), foot.yaw || 0);
          const x = foot.cx + p.x;
          const z = foot.cz + p.z;
          if (level.some((c) => insidePlan(c, x, z))) hit++;
        }
      }
      coverage = hit / (N * N);
    }
    return { found: true, base, height: under - base, foundation, coverage, voidHits, column, ok: voidHits.length === 0 && coverage >= minFoundation - 1e-9 };
  }

  function insidePlan(s, x, z) {
    if (s.type === 'cylinder') return Math.hypot(x - s.cx, z - s.cz) <= s.r + 1e-9;
    const q = rotateY(v(x - s.cx, 0, z - s.cz), -(s.yaw || 0));
    return Math.abs(q.x) <= s.sx / 2 + 1e-9 && Math.abs(q.z) <= s.sz / 2 + 1e-9;
  }

  function landingRecord(index, level, depth, width, sup) {
    const rec = { index, level, depth, mode: sup.mode, ok: sup.ok, measured: sup.measured, limit: sup.limit, pier: sup.pier ? sup.pier.sy : 0 };
    if (sup.pier) Object.assign(rec, { foundation: sup.foundation, foundationCoverage: sup.coverage, pierVoidHits: sup.voidHits });
    if (width !== undefined && width !== null) rec.width = width;
    return rec;
  }

  /**
   * 90 degree L-turn staircase (Stage 2). Flight 1 leaves portal A along A's normal (frame t), a square landing
   * w x w turns the walk to +-u, and flight 2 climbs along u into portal B, whose normal faces back along the
   * turn. Risers are equal throughout; the split of risers between the two flights is the one with the lowest
   * steepest slope that keeps both flights under stairMaxFlightRise. Every part is a Box.
   */
  function buildLTurn(ctx, geom) {
    const { cfg, A, B, dY, width: w, height: h, F, lTurn } = ctx;
    const { sigma, run1, run2 } = lTurn;
    const uB = Math.abs(ctx.u);
    const D = cfg.stairSlab;
    const sw = cfg.stairWall;
    const sc = cfg.stairCeiling;
    const U = (a, b) => (sigma > 0 ? [a, b] : [-b, -a]); // u-interval on the turn side
    let N = Math.max(2, Math.ceil(Math.abs(dY) / cfg.stairMaxRiser - 1e-9));
    let r = dY / N; // riser of flight 1, and of flight 2 unless the landing is placed on a course
    let r2 = r;
    let n1 = 1;
    let best = Infinity;
    for (let k = 1; k < N; k++) {
      const over = Math.max(k, N - k) * Math.abs(r) > cfg.stairMaxFlightRise + 1e-9 ? 1000 : 0;
      const sl = over + Math.max(Math.atan2(k * Math.abs(r), run1), Math.atan2((N - k) * Math.abs(r), run2));
      if (sl < best - 1e-12) { best = sl; n1 = k; }
    }
    let n2 = N - n1;
    if (cfg.stairCourse > 0 && dY > 0) {
      // wall height beside the landing = slab + climb + headroom + ceiling: pick the climb that makes it whole courses
      const fixed = D + h + sc;
      let pick = null;
      for (let k = Math.ceil(fixed / cfg.stairCourse); k * cfg.stairCourse - fixed < dY - 1e-9; k++) {
        const up = k * cfg.stairCourse - fixed;
        if (up < cfg.stairMaxRiser || Math.max(up, dY - up) > cfg.stairMaxFlightRise + 1e-9) continue;
        const sl = Math.max(Math.atan2(up, run1), Math.atan2(dY - up, run2));
        if (!pick || sl < pick.sl - 1e-12) pick = { up, sl };
      }
      if (pick) {
        n1 = Math.ceil(pick.up / cfg.stairMaxRiser - 1e-9);
        n2 = Math.ceil((dY - pick.up) / cfg.stairMaxRiser - 1e-9);
        N = n1 + n2;
        r = pick.up / n1;
        r2 = (dY - pick.up) / n2;
      }
    }
    const T1 = run1 / n1;
    const T2 = run2 / n2;
    const tops = [];
    const hb = [];
    const supporters = [...ctx.wa.solids, ...ctx.wa.masses, ...ctx.wb.solids, ...ctx.wb.masses, ...ctx.obstacles]
      .filter((x) => x.role !== 'free' && x.id !== A.backingId && x.id !== B.backingId);
    // flight 1: along t, centred on u = 0
    for (let j = 0; j < n1; j++) {
      const top = A.threshold + (j + 1) * r;
      const prev = j === 0 ? A.threshold : tops[j - 1];
      tops.push(top);
      hb.push(Math.max(top, prev) + h);
      geom.solids.push(frameBox(F, `conn.step${j}`, 'step', j * T1, (j + 1) * T1, -w / 2, w / 2, top - D, top));
      geom.solids.push(frameBox(F, `conn.ceil${j}`, 'ceiling', j * T1, (j + 1) * T1, -w / 2, w / 2, hb[j], hb[j] + sc));
      geom.passage.push(frameBox(F, `stair.headroom${j}`, 'passage', j * T1, (j + 1) * T1, -w / 2, w / 2, top, hb[j]));
    }
    // landing: a w x w slab at the turn, its ceiling and its headroom
    const level = A.threshold + n1 * r;
    const L0 = run1;
    const L1 = run1 + w;
    const slab = frameBox(F, 'conn.landing0', 'floor', L0, L1, -w / 2, w / 2, level - cfg.landingSlab, level);
    geom.solids.push(slab);
    geom.solids.push(frameBox(F, 'conn.lceil0', 'ceiling', L0, L1, -w / 2, w / 2, level + h, level + h + sc));
    geom.passage.push(frameBox(F, 'stair.landing0.headroom', 'passage', L0, L1, -w / 2, w / 2, level, level + h));
    // flight 2: along +-u from the landing edge to portal B
    for (let j = 0; j < n2; j++) {
      const i = n1 + j;
      const top = level + (j + 1) * r2;
      const prev = j === 0 ? level : tops[i - 1];
      tops.push(top);
      hb.push(Math.max(top, prev) + h);
      const [u0, u1] = U(w / 2 + j * T2, w / 2 + (j + 1) * T2);
      geom.solids.push(frameBox(F, `conn.step${i}`, 'step', L0, L1, u0, u1, top - D, top));
      geom.solids.push(frameBox(F, `conn.ceil${i}`, 'ceiling', L0, L1, u0, u1, hb[i], hb[i] + sc));
      geom.passage.push(frameBox(F, `stair.headroom${i}`, 'passage', L0, L1, u0, u1, top, hb[i]));
    }
    const y0 = Math.min(A.threshold, B.threshold) - D;
    const top1 = Math.max(...hb.slice(0, n1)) + sc;
    const topL = level + h + sc;
    const top2 = Math.max(...hb.slice(n1)) + sc;
    const outer = sigma > 0 ? [-(w / 2 + sw), -w / 2] : [w / 2, w / 2 + sw]; // the side away from the turn
    const far = sigma > 0 ? [-(w / 2 + sw), uB] : [-uB, w / 2 + sw];         // beyond the landing, wraps the corner
    const walls = [
      frameBox(F, 'conn.wallOuter', 'wall', 0, L1, outer[0], outer[1], y0, Math.max(top1, topL)),
      frameBox(F, 'conn.wallFar', 'wall', L1, L1 + sw, far[0], far[1], y0, Math.max(topL, top2)),
      frameBox(F, 'conn.wallInner2', 'wall', L0 - sw, L0, ...U(w / 2, uB), y0, Math.max(top1, top2)),
    ];
    if (L0 - sw > 0.1) walls.push(frameBox(F, 'conn.wallInner1', 'wall', 0, L0 - sw, ...U(w / 2, w / 2 + sw), y0, top1));
    geom.solids.push(...walls);

    // landing support: the walk from A to B carries it as a bridge when short enough, else a wall beside it, else a pier
    const span = run1 + w + run2;
    const probes = (under, top) => [
      frameBox(F, 'probe0', 'probe', L0, L1, ...(sigma > 0 ? [-(w / 2 + sw) - 0.06, -(w / 2 + sw)] : [w / 2 + sw, w / 2 + sw + 0.06]), under, top),
      frameBox(F, 'probe1', 'probe', L1 + sw, L1 + sw + 0.06, -w / 2, w / 2, under, top),
    ];
    const sup = landingSupport(ctx, slab, F, 0, supporters, w, L0, L1, { span, probes });
    if (sup.pier) geom.solids.push(sup.pier);
    const rise1 = Math.abs(n1 * r);
    const rise2 = Math.abs(n2 * r2);
    const slope1 = Math.atan2(rise1, run1) * DEG;
    const slope2 = Math.atan2(rise2, run2) * DEG;
    geom.summary = {
      kind: 'L_TURN', turn: sigma > 0 ? 'RIGHT' : 'LEFT', turnDeg: 90,
      steps: N, riser: Math.max(Math.abs(r), Math.abs(r2)), tread: Math.min(T1, T2), treads: [T1, T2], slopeDeg: Math.max(slope1, slope2), slopes: [slope1, slope2],
      rise: dY, run: span, headroom: h, slabDepth: D, spanToDepth: Math.max(run1, run2) / D, direction: dY > 0 ? 'up' : 'down',
      flights: 2, stepsPerFlight: [n1, n2], flightRises: [rise1, rise2], flightRise: Math.max(rise1, rise2), flightRuns: [run1, run2],
      flightRun: Math.max(run1, run2),
      landings: [landingRecord(0, level, w, w, sup)],
    };
  }

  function buildGeometry(ctx, type) {
    const { cfg, A, B, s, dY, width: w, height: h, level, O, xhat, F, wa, wb } = ctx;
    const stair = type === 'STAIRCASE';
    const bottomA = stair ? A.threshold : level;
    const bottomB = stair ? B.threshold : level;
    const geom = { apertures: [], cutters: [], passage: [], solids: [], carved: [], collisions: [], summary: {} };
    if (!(w > 0)) return geom;

    const portals = [
      { P: A, tag: 'A', bottom: bottomA, wall: wa.solids, c: O },
      { P: B, tag: 'B', bottom: bottomB, wall: wb.solids, c: ctx.lTurn && stair ? B.position : v(O.x + xhat.x * s, 0, O.z + xhat.z * s) },
    ];
    for (const it of portals) {
      const f = portalFrame(it.P);
      const zj = rotateY(v(0, 0, 1), it.P.yaw);
      const shift = (it.c.x - it.P.position.x) * zj.x + (it.c.z - it.P.position.z) * zj.z;
      it.shift = shift;
      geom.apertures.push(frameBox(f, `aperture${it.tag}`, 'passage', -it.P.thickness, 0, shift - w / 2, shift + w / 2, it.bottom, it.bottom + h));
      const wallShape = it.wall.find((x) => x.id === it.P.backingId);
      const flush = it.bottom - (wallShape.cy - wallShape.sy / 2) <= 0.01;
      const pad = cfg.cutPad;
      geom.cutters.push(frameBox(f, `cutter${it.tag}`, 'passage', -it.P.thickness - pad, pad, shift - w / 2, shift + w / 2, flush ? it.bottom - pad : it.bottom, it.bottom + h));
    }
    geom.portalMargins = portals.map((it) => ({
      tag: it.tag,
      jamb: it.P.jamb + (it.P.width - w) / 2 - Math.abs(it.shift),
      lintel: it.P.topY - (it.bottom + h),
    }));
    geom.passage.push(...geom.apertures);

    // Each portal wall is cut by its own cutter (aligned to that wall), which keeps
    // overlapping walls from leaving thin slivers between two cuts.
    [[A, wa], [B, wb]].forEach(([P, wd], i) => {
      const original = wd.solids.find((x) => x.id === P.backingId);
      geom.carved.push({ id: original.id, original, pieces: subtractBox(original, geom.cutters[i]) });
    });

    if (type === 'CORRIDOR' && s > cfg.wallContactTol) {
      const { corridorWall: cw, corridorFloor: cf, corridorCeiling: cc } = cfg;
      const iw = Math.max(w, cfg.corridorInner);
      const y0 = level;
      const y1 = level + h;
      const slot = cfg.corridorInner > 0; // library corridor: the ceiling slab sits between the walls, which rise to its top
      const wy = slot ? y1 + cc : y1;
      const cu = slot ? iw / 2 : iw / 2 + cw;
      geom.passage.push(frameBox(F, 'corridor.interior', 'passage', 0, s, -iw / 2, iw / 2, y0, y1));
      geom.solids.push(
        frameBox(F, 'conn.floor', 'floor', 0, s, -iw / 2 - cw, iw / 2 + cw, y0 - cf, y0),
        frameBox(F, 'conn.wallL', 'wall', 0, s, -iw / 2 - cw, -iw / 2, y0, wy),
        frameBox(F, 'conn.wallR', 'wall', 0, s, iw / 2, iw / 2 + cw, y0, wy),
        frameBox(F, 'conn.ceiling', 'ceiling', 0, s, -cu, cu, y1, y1 + cc),
      );
      geom.summary = { length: s, clearWidth: w, clearHeight: h, level, floorDepth: cf, spanToDepth: s / cf };
    }

    if (type === 'STAIRCASE' && ctx.lTurn && Math.abs(dY) > 1e-9) {
      const { run1, run2 } = ctx.lTurn;
      if (run1 > cfg.wallContactTol && run2 > cfg.wallContactTol) buildLTurn(ctx, geom);
      else geom.summary = { kind: 'L_TURN', flights: 2, infeasible: true, run: Math.min(run1, run2), needRun: cfg.stairMinTread, flightRuns: [run1, run2] };
    } else if (type === 'STAIRCASE' && s > cfg.wallContactTol && Math.abs(dY) > 1e-9) {
      // One flight, or (Stage 2) several flights of equal rise joined by flat landings along the same axis.
      const nF = cfg.stairMultiFlight ? Math.max(1, Math.ceil(Math.abs(dY) / cfg.stairMaxFlightRise - 1e-9)) : 1;
      const Ld = nF > 1 ? cfg.landingMinDepth : 0;
      const flightRun = (s - (nF - 1) * Ld) / nF;
      const flightRise = dY / nF;
      if (!(flightRun > cfg.wallContactTol)) {
        geom.summary = { flights: nF, infeasible: true, maxFlightRise: Math.abs(flightRise), run: s, needRun: (nF - 1) * Ld + nF * cfg.stairMinTread };
      } else {
        const n = Math.max(1, Math.ceil(Math.abs(flightRise) / cfg.stairMaxRiser - 1e-9));
        const r = flightRise / n;
        const T = flightRun / n;
        const D = cfg.stairSlab;
        const tops = [];
        const hb = [];
        const landings = [];
        const supporters = [...wa.solids, ...wa.masses, ...wb.solids, ...wb.masses, ...ctx.obstacles]
          .filter((x) => x.role !== 'free' && x.id !== A.backingId && x.id !== B.backingId);
        let i = 0;
        for (let f = 0; f < nF; f++) {
          const base = A.threshold + f * flightRise;
          const tStart = f * (flightRun + Ld);
          for (let j = 0; j < n; j++, i++) {
            const top = base + (j + 1) * r;
            const prev = i === 0 ? A.threshold : tops[i - 1];
            tops.push(top);
            const clear = Math.max(top, prev) + h;
            hb.push(clear);
            // hb also holds the landings, so past the first one hb[i] is the step before: that flight's ceiling runs one riser low. The grid
            // tower uses the step's own ceiling (equal flights are then one library piece); the classic tower keeps its published geometry.
            const hc = cfg.stairCourse > 0 ? clear : hb[i];
            const t0 = tStart + j * T;
            const t1 = tStart + (j + 1) * T;
            geom.solids.push(frameBox(F, `conn.step${i}`, 'step', t0, t1, -w / 2, w / 2, top - D, top));
            geom.solids.push(frameBox(F, `conn.ceil${i}`, 'ceiling', t0, t1, -w / 2, w / 2, hc, hc + cfg.stairCeiling));
            geom.passage.push(frameBox(F, `stair.headroom${i}`, 'passage', t0, t1, -w / 2, w / 2, top, hc));
          }
          if (f < nF - 1) {
            // Landing: a real slab at the level the lower flight ends on, with its own ceiling and headroom.
            const level = tops[i - 1];
            const t0 = tStart + flightRun;
            const t1 = t0 + Ld;
            const slab = frameBox(F, `conn.landing${f}`, 'floor', t0, t1, -w / 2, w / 2, level - cfg.landingSlab, level);
            const sup = landingSupport(ctx, slab, F, f, supporters, w, t0, t1);
            geom.solids.push(slab);
            geom.solids.push(frameBox(F, `conn.lceil${f}`, 'ceiling', t0, t1, -w / 2, w / 2, level + h, level + h + cfg.stairCeiling));
            geom.passage.push(frameBox(F, `stair.landing${f}.headroom`, 'passage', t0, t1, -w / 2, w / 2, level, level + h));
            if (sup.pier) geom.solids.push(sup.pier);
            hb.push(level + h);
            landings.push(landingRecord(f, level, Ld, null, sup));
          }
        }
        const yMin = Math.min(A.threshold, B.threshold) - D;
        const yMax = Math.max(...hb) + cfg.stairCeiling;
        const sw = cfg.stairWall;
        geom.solids.push(
          frameBox(F, 'conn.wallL', 'wall', 0, s, -w / 2 - sw, -w / 2, yMin, yMax),
          frameBox(F, 'conn.wallR', 'wall', 0, s, w / 2, w / 2 + sw, yMin, yMax),
        );
        geom.summary = {
          steps: n * nF, riser: Math.abs(r), tread: T, slopeDeg: Math.atan2(Math.abs(flightRise), flightRun) * DEG,
          rise: dY, run: s, headroom: h, slabDepth: D, spanToDepth: flightRun / D, direction: dY > 0 ? 'up' : 'down',
        };
        if (nF > 1) {
          Object.assign(geom.summary, { flights: nF, stepsPerFlight: n, flightRise: Math.abs(flightRise), flightRun, landings });
        }
      }
    }
    if (type === 'DIRECT_OPENING') {
      geom.summary = { clearWidth: w, clearHeight: h, level, wallOverlap: Math.max(-s, 0) };
    }
    return geom;
  }

  function collide(list, world, tol, splice = false) {
    const out = [];
    for (const p of list) {
      for (const s of world) {
        const target = splice && s.rSplice ? { ...s, r: s.rSplice } : s;
        if (overlaps(p, target, tol)) out.push({ a: p.id, b: s.id, shape: s });
      }
    }
    return out;
  }

  const names = (list) => list.slice(0, 6).map((c) => `${c.a} x ${c.b}`).join('; ') + (list.length > 6 ? '; ...' : '');

  function commonChecks(ctx, geom, type) {
    const { cfg, A, B, spaceA, spaceB, wa, wb, obstacles } = ctx;
    // An L-turn stair joins perpendicular portals: its angle is measured from 90 degrees and the sideways
    // offset is the second flight's run, so the lateral rule does not apply to it.
    const lStair = ctx.lTurn && type === 'STAIRCASE';
    const checks = [
      lStair ? check('L_TURN_ANGLE', Math.abs(ctx.angle - 90), '<=', cfg.alignMaxAngleDeg, 'deg') : check('ALIGN_ANGLE', ctx.angle, '<=', cfg.alignMaxAngleDeg, 'deg'),
      ...(lStair ? [] : [check('ALIGN_LATERAL', Math.abs(ctx.u), '<=', cfg.alignMaxLateral, 'm')]),
      check('CLEAR_WIDTH', ctx.width, '>=', cfg.minClearWidth, 'm'),
      check('CLEAR_HEIGHT', ctx.height, '>=', cfg.minClearHeight, 'm'),
      check('SPACE_A_VALID', spaceA.valid, '==', true, ''),
      check('SPACE_B_VALID', spaceB.valid, '==', true, ''),
      check('ANCHOR_BACKING_A', A.cp.pass, '==', true, ''),
      check('ANCHOR_BACKING_B', B.cp.pass, '==', true, ''),
    ];

    const tol = cfg.collisionTol;
    const intrusions = [
      ...collide([wa.free], [wb.free], tol),
      ...collide(wa.solids, [wb.free], tol),
      ...collide(wb.solids, [wa.free], tol),
    ];
    const ic = check('INTERIORS_DISJOINT', intrusions.length, '<=', 0, 'overlaps');
    if (intrusions.length) ic.detail = names(intrusions);
    checks.push(ic);

    for (const m of geom.portalMargins || []) {
      checks.push(check(`PORTAL_JAMB_${m.tag}`, m.jamb, '>=', RULES.minJamb, 'm'));
      checks.push(check(`PORTAL_LINTEL_${m.tag}`, m.lintel, '>=', RULES.minLintel, 'm'));
    }

    const pieces = geom.carved.flatMap((c) => c.pieces);
    if (pieces.length && cfg.minPieceSize > 0) {
      const small = Math.min(...pieces.map((p) => Math.min(p.sx, p.sy, p.sz)));
      checks.push(check('WALL_PIECE_MIN_SIZE', small, '>=', cfg.minPieceSize, 'm'));
    }

    const ignore = new Set([A.backingId, B.backingId]);
    const others = [...wa.solids, ...wa.masses, ...wb.solids, ...wb.masses, ...obstacles].filter((s) => !ignore.has(s.id));
    geom.collisions = collide(geom.passage, others, tol).map((c) => ({ ...c, set: 'passage' }));
    const passageRule = type === 'STAIRCASE' ? 'HEADROOM_VOLUME_CLEAR' : 'PASSAGE_CLEAR';
    const pc = check(passageRule, geom.collisions.length, '<=', 0, 'overlaps');
    if (geom.collisions.length) pc.detail = names(geom.collisions);
    checks.push(pc);

    if (geom.solids.length) {
      const hits = collide(geom.solids, [...others, wa.free, wb.free], tol, cfg.spliceCylinderSlab).map((c) => ({ ...c, set: 'connector' }));
      geom.collisions.push(...hits);
      const sc = check('CONNECTOR_SOLIDS_CLEAR', hits.length, '<=', 0, 'overlaps');
      if (hits.length) sc.detail = names(hits);
      checks.push(sc);
      // Stair steps and per-step ceiling slabs are as short as the tread; the tread has its own rule.
      const slabs = geom.solids.filter((x) => !/^conn\.(step|ceil)\d/.test(x.id));
      const thin = Math.min(...slabs.map((x) => Math.min(x.sx, x.sy, x.sz)), ...geom.solids.map((x) => x.sy));
      checks.push(check('CONNECTOR_MIN_THICKNESS', thin, '>=', cfg.connectorMinThickness, 'm'));
    }
    return checks;
  }

  function evaluateType(ctx, type) {
    const { cfg, s, dY } = ctx;
    const gates = [];
    const geomFor = () => buildGeometry(ctx, type);

    if (type === 'DIRECT_OPENING') {
      gates.push(
        check('DIRECT_WALL_GAP', Math.max(s, 0), '<=', cfg.wallContactTol, 'm'),
        check('DIRECT_WALL_OVERLAP', Math.max(-s, 0), '<=', cfg.directMaxWallOverlap, 'm'),
        check('LEVEL_DELTA', Math.abs(dY), '<=', cfg.sameLevelTol, 'm'),
      );
    } else if (type === 'CORRIDOR') {
      gates.push(
        check('CORRIDOR_LENGTH_MIN', s, '>=', cfg.corridorMinLength, 'm'),
        check('CORRIDOR_LENGTH_MAX', s, '<=', cfg.corridorMaxLength, 'm'),
        check('LEVEL_DELTA', Math.abs(dY), '<=', cfg.sameLevelTol, 'm'),
      );
    } else {
      gates.push(
        check('STAIR_ELEVATION_DELTA', Math.abs(dY), '>=', cfg.sameLevelTol, 'm'),
        check('STAIR_RUN', s, '>=', cfg.wallContactTol, 'm'),
      );
    }

    const geom = geomFor();
    const checks = [...gates];

    if (type === 'CORRIDOR' && geom.summary.length !== undefined) {
      checks.push(check('SPAN_TO_DEPTH', geom.summary.spanToDepth, '<=', cfg.maxSpanToDepth, 'ratio'));
    }
    if (type === 'STAIRCASE') {
      const g = geom.summary;
      const multi = g.flights > 1;
      const slope = multi && g.slopeDeg !== undefined ? g.slopeDeg : s > 0 ? Math.atan2(Math.abs(dY), s) * DEG : 90;
      checks.push(
        check('STAIR_SLOPE', slope, '<=', cfg.stairMaxSlopeDeg, 'deg'),
        check('STAIR_FLIGHT_RISE', multi ? (g.flightRise ?? g.maxFlightRise) : Math.abs(dY), '<=', cfg.stairMaxFlightRise, 'm'),
      );
      if (cfg.stairMultiFlight) checks.push(check('STAIR_TOTAL_RISE', Math.abs(dY), '<=', cfg.stairMaxTotalRise, 'm'));
      if (g.infeasible) checks.push(check('STAIR_RUN_FITS_LANDINGS', s, '>=', g.needRun, 'm'));
      if (g.steps) {
        checks.push(
          check('STAIR_RISER', g.riser, '<=', cfg.stairMaxRiser, 'm'),
          check('STAIR_TREAD', g.tread, '>=', cfg.stairMinTread, 'm'),
          check('STAIR_SLAB_GE_RISER', cfg.stairSlab, '>=', g.riser, 'm'),
          check('SPAN_TO_DEPTH', g.spanToDepth, '<=', cfg.maxSpanToDepth, 'ratio'),
        );
      }
      if (g.landings && g.landings.length) {
        const bad = g.landings.filter((l) => !l.ok);
        const sup = check('LANDING_SUPPORT', bad.length, '<=', 0, 'unsupported');
        sup.detail = g.landings.map((l) => `landing ${l.index}: ${l.mode}`).join('; ');
        checks.push(check('LANDING_DEPTH', Math.min(...g.landings.map((l) => l.depth)), '>=', cfg.landingMinDepth, 'm'), sup);
        if (g.kind === 'L_TURN') checks.push(check('LANDING_WIDTH', Math.min(...g.landings.map((l) => l.width)), '>=', cfg.landingMinDepth, 'm'));
        const piers = g.landings.filter((l) => l.pier > 0);
        if (cfg.pierSlabGrounded && piers.length) {
          const vc = check('PIER_VOID_CLEAR', piers.reduce((n, l) => n + l.pierVoidHits.length, 0), '<=', 0, 'voids');
          const hits = piers.flatMap((l) => l.pierVoidHits);
          if (hits.length) vc.detail = hits.slice(0, 6).join('; ');
          const fc = check('PIER_FOUNDATION', Math.min(...piers.map((l) => l.foundationCoverage)), '>=', cfg.pierMinFoundation, 'ratio');
          fc.detail = piers.map((l) => `pier ${l.index} on ${l.foundation}`).join('; ');
          checks.push(vc, fc);
        }
      }
      if (ctx.lTurn) checks.push(check('L_TURN_FACING', ctx.lTurn.facing, '>=', Math.cos(cfg.alignMaxAngleDeg / DEG), 'cos'));
    }
    checks.push(...commonChecks(ctx, geom, type));
    return { type, checks, geometry: geom };
  }

  function scoreOf(ctx, cand) {
    const { cfg } = ctx;
    const terms = {
      type: cfg.typePenalty[cand.type],
      span: cfg.spanPenaltyPerM * Math.max(ctx.s, 0),
      angle: cfg.anglePenaltyPerDeg * ctx.angle,
      lateral: cfg.lateralPenaltyPerM * Math.abs(ctx.u),
      comfort: 0,
    };
    const g = cand.geometry.summary;
    if (cand.type === 'STAIRCASE' && g.steps) {
      terms.comfort = cfg.stairComfortPenalty * Math.abs(2 * g.riser + g.tread - 0.63);
    }
    const total = 100 - Object.values(terms).reduce((a, b) => a + b, 0);
    return { score: round(total, 2), scoreTerms: Object.fromEntries(Object.entries(terms).map(([k, x]) => [k, round(x, 2)])) };
  }

  // ------------------------------------------------------------------ public API

  /**
   * Evaluate one required link between two built spaces.
   * Returns the graph edge (ACCEPTED or PENDING), the metrics, and every
   * connector candidate with all of its rule results.
   */
  function evaluateConnection(spaceA, spaceB, pointA, pointB, opts = {}) {
    const cfg = { ...CONFIG, ...(opts.config || {}) };
    const A = portalOf(spaceA, pointA);
    const B = portalOf(spaceB, pointB);
    const wa = spaceWorld(spaceA);
    const wb = spaceWorld(spaceB);
    // opts.worldShapes: shapes of every OTHER placed space and connector (already in world form).
    const worldShapes = (opts.worldShapes || []).filter((x) => !String(x.id).startsWith(`${spaceA.id}.`) && !String(x.id).startsWith(`${spaceB.id}.`));
    const obstacles = (opts.obstacles || []).map((o) => ({
      id: o.id, role: o.role || 'obstacle', type: 'box', cx: o.center.x, cy: o.center.y, cz: o.center.z,
      sx: o.size.x, sy: o.size.y, sz: o.size.z, yaw: o.yawDeg || 0,
    })).concat(worldShapes);

    const xhat = A.normal;
    const zhat = rotateY(v(0, 0, 1), A.yaw);
    const d = v(B.position.x - A.position.x, 0, B.position.z - A.position.z);
    const s = dot(d, xhat);
    const u = dot(d, zhat);
    const dY = B.threshold - A.threshold;
    const angle = Math.acos(Math.max(-1, Math.min(1, -dot(A.normal, B.normal)))) * DEG;
    const height = Math.min(A.height, B.height);
    const level = Math.max(A.threshold, B.threshold);
    // Stage 2: two perpendicular portals at different levels are joined by an L-turn stair. Flight 2 runs toward
    // B along sigma * zhat, so B must face back along -sigma * zhat.
    const lTurn = cfg.stairLTurn && Math.abs(angle - 90) <= cfg.alignMaxAngleDeg && Math.abs(dY) > cfg.sameLevelTol && Math.abs(u) > 1e-9;
    const width = lTurn ? Math.min(A.width, B.width) : Math.min(A.width, B.width) - Math.abs(u);
    const O = lTurn ? v(A.position.x, 0, A.position.z) : v(A.position.x + zhat.x * (u / 2), 0, A.position.z + zhat.z * (u / 2));
    const F = { x: O.x, z: O.z, yaw: A.yaw };
    const ctx = { cfg, spaceA, spaceB, A, B, wa, wb, obstacles, xhat, zhat, s, u, dY, angle, width, height, level, O, F };
    if (lTurn) {
      const sigma = Math.sign(u);
      ctx.lTurn = { sigma, run1: s - width / 2, run2: Math.abs(u) - width / 2, facing: -sigma * dot(B.normal, zhat) };
    }
    // Voids a pier may not enter: both interiors, every other room's interior and open shaft (role free), and
    // the walkable passage of every accepted connector.
    ctx.voids = [wa.free, wb.free, ...obstacles.filter((x) => x.role === 'free'), ...(opts.voids || [])];

    const intended = Math.abs(dY) > cfg.sameLevelTol ? 'STAIRCASE' : s > cfg.wallContactTol ? 'CORRIDOR' : 'DIRECT_OPENING';
    const candidates = ['DIRECT_OPENING', 'CORRIDOR', 'STAIRCASE'].map((type) => {
      const c = evaluateType(ctx, type);
      c.failed = c.checks.filter((x) => !x.pass).map((x) => x.rule);
      c.pass = c.failed.length === 0;
      c.intended = type === intended;
      Object.assign(c, scoreOf(ctx, c));
      return c;
    });

    const chosen = candidates.filter((c) => c.pass).sort((a, b) => b.score - a.score)[0] || null;
    const ghost = chosen ? null : candidates.find((c) => c.intended);
    const firstFail = ghost ? ghost.checks.find((c) => !c.pass) : null;

    return {
      edge: {
        a: spaceA.id, b: spaceB.id, pointA: A.id, pointB: B.id, required: true,
        state: chosen ? 'ACCEPTED' : 'PENDING',
        connector: chosen ? chosen.type : null,
        reason: firstFail ? { rule: firstFail.rule, measured: firstFail.measured, op: firstFail.op, threshold: firstFail.threshold, unit: firstFail.unit } : null,
      },
      metrics: {
        horizontalDistance: round(s), lateralOffset: round(u), deltaY: round(dY), angleDeg: round(angle),
        clearWidth: round(width), clearHeight: round(height), connectorLevel: round(level),
      },
      intended, candidates, chosen, ghost,
    };
  }

  /** Build both spaces of a pair definition and evaluate the link between them. */
  function buildPair(pair, config) {
    const spaces = pair.spaces.map((d) => buildSpace(d));
    const obstacles = pair.obstacles || [];
    const result = evaluateConnection(spaces[0], spaces[1], pair.link.pointA, pair.link.pointB, { config: config || pair.config, obstacles });
    return {
      id: pair.id, name: pair.name, spaces, result,
      obstacles: result.chosen || result.ghost ? obstacles.map((o) => ({
        id: o.id, role: 'obstacle', type: 'box', cx: o.center.x, cy: o.center.y, cz: o.center.z,
        sx: o.size.x, sy: o.size.y, sz: o.size.z, yaw: o.yawDeg || 0,
      })) : [],
    };
  }

  const api = { CONFIG, HARDENED, LEGACY, STAGE2, GRID, PARAM_INFO, evaluateConnection, buildPair, spaceWorld, worldShape, overlaps, volume, subtractBox, yRange, foundPier, insidePlan };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TowerConnect = api;
})(typeof window !== 'undefined' ? window : globalThis);

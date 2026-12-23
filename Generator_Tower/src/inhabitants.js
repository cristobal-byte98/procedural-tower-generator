/*
 * Stage 3, Task 1: the inhabited access layer.
 *
 * The Stage 2 generator leaves an edge PENDING (NEEDS_INHABITANT_ACCESS) when no structural connector fits.
 * This module takes that finished trace and, edge by edge, tries the three things an inhabitant can improvise
 * with a plank, a ladder and a rope. Everything is a basic primitive with real thickness: Box and Cylinder.
 *
 *   PLANK   a board across a short gap          |rise| <= 0.75 m, gap <= 4.5 m, bearing at both ends, 2 m headroom
 *   LADDER  two Box rails and Cylinder rungs    0.75 < rise <= 5.5 m, pitch 55..80 deg, footing, rim support, climb volume
 *   ROPE    one vertical Cylinder               rise > 2.5 m, overhead anchor, clear drop down to a walkable sill
 *
 * Every decision is an immutable audit record: INHABITANT_PROPOSED, then INHABITANT_PLACED or INHABITANT_REJECTED.
 * A placed element turns its edge from PENDING into INHABITANT_RESOLVED and cuts a doorway into each wall, so the
 * solver never mutates the Stage 2 result (its locked hashes are untouched). Pure functions: no Date, no Math.random.
 * Loads in the browser (window.TowerInhabitants) and in Node.
 *
 * Limits marked "provisional" are mine, not from the brief: they are exposed in INHAB so a test or a caller can move them.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const M = isNode ? require('./model.js') : root.TowerModel;
  const C = isNode ? require('./connect.js') : root.TowerConnect;
  const K = isNode ? require('./cluster.js') : root.TowerCluster;

  const TAG = K.TAG;
  const DEG = 180 / Math.PI;

  const INHAB = Object.freeze({
    plank: Object.freeze({ maxRise: 0.75, maxGap: 4.5, width: 0.7, minWidth: 0.6, thick: 0.12, minThick: 0.1, bearing: 0.3, headroom: 2.0 }),
    ladder: Object.freeze({
      minRise: 0.75, maxRise: 5.5, minPitch: 55, maxPitch: 80, railWidth: 0.1, railThick: 0.12, rungRadius: 0.05, rungSpacing: 0.3,
      spread: 0.6,           // m, centre to centre of the two rails
      footInset: 0.25,       // m, the foot stands this far inside the lower wall footprint, on the sill slab
      overshoot: 0.9,        // m, the rails stand this high above the upper sill
      climbDepth: 0.7, climbWidth: 0.8, // m, free volume in front of the rungs
    }),
    rope: Object.freeze({
      minDrop: 2.5, maxDrop: 12,       // maxDrop is provisional
      radius: 0.1, clearRadius: 0.25,
      anchorReach: 0.4,                // m, plan distance from the rope axis to the anchor solid
      reach: 1.0,                      // m, plan distance from a sill to the rope (provisional)
      topBelowSill: 0.05, footAboveSill: 0.05,
    }),
    maxApproachDeg: 35,                // a plank or ladder may leave a doorway at most this far off the door normal (provisional)
    sample: 0.1,                       // m, spacing of collision sample points
    tol: 0.02,                         // m, touching is fine: points must be this deep inside a solid to count
  });

  // ------------------------------------------------------------------ small vector helpers
  const v3 = (x, y, z) => ({ x, y, z });
  const add = (a, b) => v3(a.x + b.x, a.y + b.y, a.z + b.z);
  const sub = (a, b) => v3(a.x - b.x, a.y - b.y, a.z - b.z);
  const mul = (a, k) => v3(a.x * k, a.y * k, a.z * k);
  const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
  const cross = (a, b) => v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
  const len = (a) => Math.hypot(a.x, a.y, a.z);
  const unit = (a) => mul(a, 1 / len(a));
  const flat = (a) => v3(a.x, 0, a.z);
  const r3 = (x) => Math.round(x * 1000) / 1000 + 0;
  const rv = (a) => v3(r3(a.x), r3(a.y), r3(a.z));
  const clone = (o) => JSON.parse(JSON.stringify(o));

  function deepFreeze(o) {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      Object.values(o).forEach(deepFreeze);
    }
    return o;
  }

  const check = (rule, measured, op, threshold, unit) => {
    const m = typeof measured === 'number' ? r3(measured) : measured;
    const pass = op === '>=' ? m >= threshold - 1e-9 : op === '<=' ? m <= threshold + 1e-9 : op === '>' ? m > threshold : op === '<' ? m < threshold : m === threshold;
    return { rule, measured: m, op, threshold, unit, pass };
  };

  // ------------------------------------------------------------------ parts (boxes and cylinders, any tilt)
  /**
   * A part is { id, type, c, ax, half } in world space.
   *   box:      axes a (length), n (thickness), l (width); half = [length/2, thickness/2, width/2]
   *   cylinder: axis a, radius r, half = [length/2]
   */
  const boxPart = (id, c, a, n, l, size) => ({ id, type: 'box', c, a, n, l, half: [size[0] / 2, size[1] / 2, size[2] / 2] });
  const cylPart = (id, c, a, r, length) => ({ id, type: 'cylinder', c, a, r, half: [length / 2] });

  /** Local coordinates of a world point in a box part. */
  const local = (p, part) => { const d = sub(p, part.c); return [dot(d, part.a), dot(d, part.n), dot(d, part.l)]; };

  function insidePart(p, part, shrink) {
    if (part.type === 'box') {
      const q = local(p, part);
      return Math.abs(q[0]) < part.half[0] - shrink && Math.abs(q[1]) < part.half[1] - shrink && Math.abs(q[2]) < part.half[2] - shrink;
    }
    const d = sub(p, part.c);
    const along = dot(d, part.a);
    const radial = len(sub(d, mul(part.a, along)));
    return Math.abs(along) < part.half[0] - shrink && radial < part.r - shrink;
  }

  /** Points filling a part, inset by 1 cm, spaced at most `step`. */
  function samplePart(part, step) {
    const out = [];
    const grid = (h) => {
      const e = Math.max(h - 0.01, 0.005);
      const n = Math.max(1, Math.ceil((2 * e) / step));
      return Array.from({ length: n + 1 }, (_, i) => -e + (2 * e * i) / n);
    };
    if (part.type === 'box') {
      for (const s of grid(part.half[0])) for (const t of grid(part.half[1])) for (const u of grid(part.half[2])) {
        out.push(add(part.c, add(mul(part.a, s), add(mul(part.n, t), mul(part.l, u)))));
      }
      return out;
    }
    // a cylinder: its axis, and a ring at 70% of the radius when it is thick enough to matter
    const perp = Math.abs(part.a.y) > 0.9 ? v3(1, 0, 0) : unit(cross(part.a, v3(0, 1, 0)));
    const perp2 = cross(part.a, perp);
    for (const s of grid(part.half[0])) {
      out.push(add(part.c, mul(part.a, s)));
      for (const [p, q] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) out.push(add(part.c, add(mul(part.a, s), add(mul(perp, p * part.r * 0.7), mul(perp2, q * part.r * 0.7)))));
    }
    return out;
  }

  /** JSON-safe form of a part, for the audit trail, the viewer and tests. */
  function describePart(part) {
    if (part.type === 'box') {
      return { id: part.id, type: 'box', center: rv(part.c), size: { x: r3(part.half[0] * 2), y: r3(part.half[1] * 2), z: r3(part.half[2] * 2) }, axes: { a: rv(part.a), n: rv(part.n), l: rv(part.l) } };
    }
    return { id: part.id, type: 'cylinder', center: rv(part.c), radius: r3(part.r), length: r3(part.half[0] * 2), axis: rv(part.a) };
  }
  const fromDescription = (d) => (d.type === 'box'
    ? boxPart(d.id, d.center, d.axes.a, d.axes.n, d.axes.l, [d.size.x, d.size.y, d.size.z])
    : cylPart(d.id, d.center, d.axis, d.radius, d.length));
  const thinnest = (d) => (d.type === 'box' ? Math.min(d.size.x, d.size.y, d.size.z) : 2 * d.radius);

  // ------------------------------------------------------------------ world queries
  /** Does a world shape (connect.js form) contain the point, `shrink` deep? */
  function insideShape(p, s, shrink) {
    const [y0, y1] = C.yRange(s);
    if (!(p.y > y0 + shrink && p.y < y1 - shrink)) return false;
    if (s.type === 'cylinder') return Math.hypot(p.x - s.cx, p.z - s.cz) < s.r - shrink;
    const q = M.rotateY({ x: p.x - s.cx, y: 0, z: p.z - s.cz }, -s.yaw);
    return Math.abs(q.x) < s.sx / 2 - shrink && Math.abs(q.z) < s.sz / 2 - shrink;
  }
  const IGNORED = new Set(['free', 'passage', 'zone', 'probe']);

  /** A blocker set: every solid of the world (cut walls as their pieces) plus the parts already placed. */
  function blockersOf(world, placedParts) {
    const shapes = world.allShapes({ includeFree: false }).filter((s) => !IGNORED.has(s.role));
    return {
      shapes,
      parts: placedParts,
      hit(p, shrink) {
        return this.shapes.some((s) => insideShape(p, s, shrink)) || this.parts.some((q) => insidePart(p, q, shrink));
      },
    };
  }

  /** Plan and height bounds of a world shape: a point outside them cannot be inside the shape (insideShape is strict). */
  function boundsOf(s) {
    const [y0, y1] = C.yRange(s);
    if (s.type === 'cylinder') return { s, x0: s.cx - s.r, x1: s.cx + s.r, z0: s.cz - s.r, z1: s.cz + s.r, y0, y1 };
    const rr = Math.hypot(s.sx / 2, s.sz / 2); // a circle holds the box whatever its yaw
    return { s, x0: s.cx - rr, x1: s.cx + rr, z0: s.cz - rr, z1: s.cz + rr, y0, y1 };
  }
  /** The shapes whose bounds meet the box [lo, hi] (points of one part): the only ones that can hold one of its sample points. */
  function shapesNear(boundsList, lo, hi) {
    const out = [];
    for (const b of boundsList) if (b.x1 >= lo.x && b.x0 <= hi.x && b.z1 >= lo.z && b.z0 <= hi.z && b.y1 >= lo.y && b.y0 <= hi.y) out.push(b.s);
    return out;
  }

  /** Walkable floor top: a solid with role floor/step whose top is at y and whose plan contains (x, z). */
  function floorAt(world, p, y) {
    return world.allShapes({ includeFree: false }).find((s) => (s.role === 'floor' || s.role === 'step')
      && Math.abs(C.yRange(s)[1] - y) <= 0.03 && insideShape({ x: p.x, y: y - 0.1, z: p.z }, s, 0)) || null;
  }

  // ------------------------------------------------------------------ portals and apertures
  function portalInfo(space, cpId) {
    const cp = space.connectionPoints.find((c) => c.id === cpId);
    const wall = space.solids.find((s) => s.id === cp.backing.solidId);
    const wallYaw = space.yawDeg + wall.yawDeg;
    const yaw = [wallYaw, wallYaw + 180, wallYaw - 90, wallYaw + 90]
      .map((y) => ({ y, score: dot(M.rotateY(v3(1, 0, 0), y), cp.normal) }))
      .sort((p, q) => q.score - p.score)[0].y;
    return {
      id: cp.id, space: space.id, sp: space, yaw, n: M.rotateY(v3(1, 0, 0), yaw), pos: v3(cp.position.x, cp.thresholdElevation, cp.position.z),
      y: cp.thresholdElevation, width: cp.clearWidth, height: cp.clearHeight, thickness: cp.backing.thickness, backing: cp.backing.solidId,
      wall: space.solids.find((s) => s.id === cp.backing.solidId),
    };
  }

  /** A cutter box through the portal's wall, in connect.js world form. */
  function cutterFor(world, P) {
    const pad = world.config.cutPad ?? 0.1;
    const w = C.spaceWorld(P.sp).solids.find((s) => s.id === P.backing);
    const flush = P.y - (w.cy - w.sy / 2) <= 0.01;
    const y0 = flush ? P.y - pad : P.y;
    const y1 = P.y + P.height;
    const t = P.thickness;
    const centre = add(P.pos, mul(P.n, -t / 2));
    return { id: `cutter.${P.id}`, role: 'passage', type: 'box', cx: centre.x, cy: (y0 + y1) / 2, cz: centre.z, sx: t + 2 * pad, sy: y1 - y0, sz: P.width, yaw: P.yaw };
  }

  /** Cut a doorway into the world: a connector entry that only carries the carved wall pieces. */
  function carveAperture(world, P, edgeId, label) {
    const cutter = cutterFor(world, P);
    const prior = new Map();
    for (const c of world.connectors) for (const k of c.carved) prior.set(k.id, k.pieces);
    const original = C.spaceWorld(P.sp).solids.find((s) => s.id === P.backing);
    const before = prior.get(original.id);
    const pieces = before
      ? before.flatMap((p) => C.subtractBox(p, cutter)).map((p, n) => ({ ...p, id: `${original.id}~${n}`, parent: original.id }))
      : C.subtractBox(original, cutter);
    world.connectors.push({
      id: `${edgeId}#${label}`, a: P.space, b: P.space, pointA: P.id, pointB: P.id, type: 'INHABITANT_APERTURE',
      edge: edgeId, solids: [], carved: [{ id: original.id, original, pieces }], passage: [], summary: {},
    });
    return cutter;
  }

  // ------------------------------------------------------------------ the well ledge (a structural relay, see cluster.js wellLedge)
  /** The ledge of a varied tower, added to the world as solids (role floor for the slab, support for the pier). null when there is none. */
  function addLedge(world, result) {
    const ledge = K.wellLedge(result, world);
    if (!ledge.ok) return null;
    for (const sh of ledge.solids) world.obstacles.push({ ...sh });
    world.wellLedge = ledge;
    return ledge;
  }

  /** The ledge as a lower sill for the solver (L) and the doorway cut into its wing's wall (door). */
  function ledgePortals(world, ledge) {
    const wing = world.spaces.get(ledge.wing);
    const d = ledge.door;
    const cp = { id: d.id, spaceId: wing.id, position: d.position, normal: d.normal, thresholdElevation: d.y, clearWidth: d.width, clearHeight: d.height, backing: d.backing };
    const door = portalInfo({ ...wing, connectionPoints: [...wing.connectionPoints, cp] }, d.id);
    const L = { id: ledge.id, space: wing.id, sp: wing, yaw: 0, n: ledge.sill.normal, pos: ledge.sill.position, y: ledge.sill.y, width: ledge.sill.width, height: d.height, thickness: 0, backing: null, wall: null, door };
    return { L, door };
  }

  // ------------------------------------------------------------------ element builders
  /** Everything an element needs to be judged: its parts, the volumes that must stay clear, and the rule checks. */
  function planPlank(ctx) {
    const R = { ...INHAB.plank, ...(ctx.limits.plank || {}) };
    const { L, H, dy, gap, world, blockers } = ctx;
    const b = R.bearing;
    // The lower end lies flat on the lower sill slab, 0.3 m inside its wall footprint. The underside then rises in a straight
    // line to the upper sill's outer rim, rests on that corner and runs on 0.3 m over the slab, so no corner dips into a solid.
    const start = sub(L.pos, mul(L.n, b));
    const rim = H.pos;
    const runV = flat(sub(rim, start));
    const run = len(runV);
    const h = run > 1e-6 ? unit(runV) : L.n;
    const phi = Math.atan2(dy, run);
    const a = unit(v3(h.x * Math.cos(phi), Math.sin(phi), h.z * Math.cos(phi)));
    const l = unit(cross(a, v3(0, 1, 0)));
    const n = unit(cross(l, a));
    const length = Math.hypot(run, dy) + b / Math.cos(phi);
    const b0 = v3(start.x, L.y, start.z);
    const part = boxPart(`inh.${ctx.edge.id}.plank`, add(add(b0, mul(a, length / 2)), mul(n, R.thick / 2)), a, n, l, [length, R.thick, R.width]);
    const checks = [
      check('PLANK_RISE', Math.abs(dy), '<=', R.maxRise, 'm'),
      check('PLANK_GAP', gap, '<=', R.maxGap, 'm'),
      check('PLANK_WIDTH', R.width, '>=', R.minWidth, 'm'),
      check('PLANK_THICKNESS', R.thick, '>=', R.minThick, 'm'),
      check('PLANK_APERTURE_WIDTH', Math.min(L.width, H.width) - R.width, '>=', 0.1, 'm'),
      approach(ctx, h),
    ];
    // bearing at both ends: the lower end's 0.3 m on the lower slab, the upper rim on the upper slab
    const lowerProbes = [-0.5, 0, 0.5].flatMap((u) => [0.05, b * 0.9].map((t) => add(sub(L.pos, mul(L.n, t)), mul(l, u * (R.width / 2)))));
    const upperProbes = [-0.5, 0, 0.5].map((u) => add(sub(H.pos, mul(H.n, 0.05)), mul(l, u * (R.width / 2))));
    checks.push(check('PLANK_BEARING_A', lowerProbes.every((p) => floorAt(world, p, L.y)) ? b : 0, '>=', R.bearing, 'm'));
    checks.push(check('PLANK_BEARING_B', upperProbes.every((p) => floorAt(world, p, H.y)) ? b : 0, '>=', R.bearing, 'm'));
    // headroom above the board along its whole length
    let free = R.headroom;
    const steps = Math.max(2, Math.ceil(length / 0.25));
    for (let i = 1; i < steps && free > 0; i++) {
      for (const u of [-0.3, 0, 0.3]) {
        const top = add(add(add(b0, mul(a, (length * i) / steps)), mul(n, R.thick)), mul(l, u));
        for (let hh = 0.05; hh <= R.headroom + 1e-9; hh += 0.25) {
          if (blockers.hit(add(top, v3(0, hh, 0)), 0)) free = Math.min(free, hh - 0.05);
        }
      }
    }
    checks.push(check('PLANK_HEADROOM', free, '>=', R.headroom, 'm'));
    return { type: 'PLANK', parts: [part], checks, dims: { length: r3(length), width: R.width, thickness: R.thick, rise: r3(dy), gap: r3(gap), tilt: r3(phi * DEG) } };
  }

  function approach(ctx, dirFlat) {
    const { L, H } = ctx;
    const aL = Math.acos(Math.min(1, Math.max(-1, dot(dirFlat, L.n)))) * DEG;
    const aH = Math.acos(Math.min(1, Math.max(-1, dot(mul(dirFlat, -1), H.n)))) * DEG;
    return check('INHABITANT_APPROACH_ANGLE', Math.max(aL, aH), '<=', INHAB.maxApproachDeg, 'deg');
  }

  function planLadder(ctx) {
    const R = { ...INHAB.ladder, ...(ctx.limits.ladder || {}) };
    const { L, H, dy, gap, world, blockers } = ctx;
    const foot = sub(L.pos, mul(L.n, R.footInset)); // plan point, y = lower sill
    const rim = H.pos;                             // the upper slab's top outer corner
    const runV = flat(sub(rim, foot));
    const run = len(runV);
    const h = run > 1e-6 ? unit(runV) : L.n;
    const theta = Math.atan2(dy, run) * DEG;
    const checks = [
      check('LADDER_RISE_MIN', dy, '>', R.minRise, 'm'),
      check('LADDER_RISE_MAX', dy, '<=', R.maxRise, 'm'),
      check('LADDER_PITCH_MIN', theta, '>=', R.minPitch, 'deg'),
      check('LADDER_PITCH_MAX', theta, '<=', R.maxPitch, 'deg'),
      approach(ctx, h),
    ];
    const th = theta / DEG;
    const a = unit(v3(h.x * Math.cos(th), Math.sin(th), h.z * Math.cos(th)));
    const l = unit(cross(a, v3(0, 1, 0)));
    const nFront = unit(cross(l, a)).y >= 0 ? unit(cross(l, a)) : mul(unit(cross(l, a)), -1);
    // the back face of each rail runs from the foot (on the lower sill) through the upper rim corner and on past it
    const fb = v3(foot.x, L.y, foot.z);
    const overshoot = R.overshoot / Math.sin(th);
    const length = Math.hypot(run, dy) + overshoot;
    const parts = [];
    const lift = mul(nFront, R.railThick / 2);
    const centre = add(add(fb, mul(a, length / 2)), lift);
    for (const [i, u] of [-1, 1].entries()) {
      parts.push(boxPart(`inh.${ctx.edge.id}.ladder.rail${i}`, add(centre, mul(l, u * R.spread / 2)), a, nFront, l, [length, R.railThick, R.railWidth]));
    }
    const rungs = Math.max(1, Math.floor((length - 0.2) / R.rungSpacing));
    for (let k = 1; k <= rungs; k++) {
      const c = add(add(fb, mul(a, 0.1 + k * R.rungSpacing - R.rungSpacing / 2)), lift);
      parts.push(cylPart(`inh.${ctx.edge.id}.ladder.rung${k - 1}`, c, l, R.rungRadius, R.spread));
    }
    // footing: the lower sill slab carries the foot; the upper sill slab is the rim the rails lean on
    const lowerFloor = floorAt(world, foot, L.y);
    checks.push(check('LADDER_FOOTING', lowerFloor ? 1 : 0, '>=', 1, 'solid'));
    const rimFloor = floorAt(world, sub(rim, mul(H.n, 0.05)), H.y);
    checks.push(check('LADDER_RIM_SUPPORT', rimFloor ? 1 : 0, '>=', 1, 'solid'));
    // free climb volume in front of the rungs (the climber's side), along the whole run
    const steps = Math.max(2, Math.ceil(length / 0.3));
    let blocked = 0;
    for (let i = 1; i < steps - 1; i++) {
      const base = add(add(fb, mul(a, (length * i) / steps)), lift);
      for (const u of [-R.climbWidth / 2, 0, R.climbWidth / 2]) for (const d of [0.25, R.climbDepth]) {
        if (blockers.hit(add(add(base, mul(l, u)), mul(nFront, d)), 0)) blocked++;
      }
    }
    checks.push(check('LADDER_CLIMB_CLEAR', blocked, '<=', 0, 'points'));
    return { type: 'LADDER', parts, checks, dims: { length: r3(length), pitch: r3(theta), rise: r3(dy), run: r3(run), rungs, gap: r3(gap) } };
  }

  function planRope(ctx) {
    const R = { ...INHAB.rope, ...(ctx.limits.rope || {}) };
    const { L, H, dy, gap, world, blockers } = ctx;
    const toLow = flat(sub(L.pos, H.pos));
    const dir = len(toLow) > 1e-6 ? unit(toLow) : H.n;
    const off = Math.min(R.radius + 0.02, gap / 2);
    const axis = add(H.pos, mul(dir, off));
    const yTop = H.y - R.topBelowSill;
    const yBot = L.y + R.footAboveSill;
    const drop = yTop - yBot;
    const part = cylPart(`inh.${ctx.edge.id}.rope`, v3(axis.x, (yTop + yBot) / 2, axis.z), v3(0, 1, 0), R.radius, drop);
    const checks = [
      check('ROPE_DROP_MIN', dy, '>', R.minDrop, 'm'),
      check('ROPE_DROP_MAX', drop, '<=', R.maxDrop, 'm'),
      check('ROPE_RADIUS', R.radius, '>=', 0.1, 'm'),
    ];
    // the anchor: a solid that touches the rope's top end, found by its plan distance and its height
    const upper = ctx.edge.upperSpace;
    let anchor = null;
    let best = Infinity;
    for (const s of world.allShapes({ includeFree: false })) {
      if (IGNORED.has(s.role) || !['floor', 'support', 'wall', 'step', 'ceiling'].includes(s.role)) continue;
      const [y0, y1] = C.yRange(s);
      if (!(yTop > y0 - 1e-9 && yTop < y1 + 1e-9)) continue;
      const q = M.rotateY({ x: axis.x - s.cx, y: 0, z: axis.z - s.cz }, -(s.yaw || 0));
      const dd = s.type === 'cylinder' ? Math.max(0, Math.hypot(axis.x - s.cx, axis.z - s.cz) - s.r)
        : Math.hypot(Math.max(Math.abs(q.x) - s.sx / 2, 0), Math.max(Math.abs(q.z) - s.sz / 2, 0));
      if (dd < best - 1e-9 || (Math.abs(dd - best) <= 1e-9 && String(s.id) < String(anchor.id))) { best = dd; anchor = s; }
    }
    const kind = !anchor ? 'none' : anchor.role === 'floor' ? (upper && upper.support && upper.support.mode === 'CANTILEVER' ? 'cantilever' : 'ledge') : 'beam';
    checks.push(check('ROPE_ANCHOR', anchor ? Math.max(0, best - R.radius) : 99, '<=', R.anchorReach, 'm'));
    checks.push(check('ROPE_REACH_UPPER', off, '<=', R.reach, 'm'));
    checks.push(check('ROPE_REACH_LOWER', len(flat(sub(L.pos, axis))), '<=', R.reach, 'm'));
    checks.push(check('ROPE_LANDING', floorAt(world, sub(L.pos, mul(L.n, 0.05)), L.y) ? 1 : 0, '>=', 1, 'solid'));
    // the drop: a cylinder of clearRadius around the rope, from the foot up to 0.6 m under the anchor
    let blocked = 0;
    for (let y = yBot + 0.05; y <= yTop - 0.6 + 1e-9; y += 0.3) {
      for (const [p, q] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (blockers.hit(v3(axis.x + p * R.clearRadius, y, axis.z + q * R.clearRadius), 0)) blocked++;
      }
    }
    checks.push(check('ROPE_DROP_CLEAR', blocked, '<=', 0, 'points'));
    return { type: 'ROPE', parts: [part], checks, dims: { drop: r3(drop), radius: R.radius, anchor: anchor ? anchor.id : null, anchorKind: kind, rise: r3(dy), gap: r3(gap) } };
  }

  const BUILDERS = { PLANK: planPlank, LADDER: planLadder, ROPE: planRope };
  const WINDOW = {
    PLANK: (dy) => check('PLANK_RISE', Math.abs(dy), '<=', INHAB.plank.maxRise, 'm'),
    LADDER: (dy) => (dy > INHAB.ladder.minRise ? check('LADDER_RISE_MAX', dy, '<=', INHAB.ladder.maxRise, 'm') : check('LADDER_RISE_MIN', dy, '>', INHAB.ladder.minRise, 'm')),
    ROPE: (dy) => check('ROPE_DROP_MIN', dy, '>', INHAB.rope.minDrop, 'm'),
  };
  const ORDER = ['PLANK', 'LADDER', 'ROPE']; // simplest first

  // ------------------------------------------------------------------ the solver
  /**
   * options: { obstacles: [{ id, center, size, yawDeg }], limits: { plank|ladder|rope: { ...overrides } } }
   * solve(result) walks every edge Stage 2 left PENDING (NEEDS_INHABITANT_ACCESS), in graph order, and returns a frozen
   * Stage 3 result. `result` itself is never changed.
   *   { seed, graphId, edges, elements, apertures, audit, final }
   * audit records continue the Stage 2 numbering and carry a state of INHABITANT_PROPOSED, INHABITANT_PLACED or
   * INHABITANT_REJECTED (a PENDING record closes an edge no element could resolve).
   */
  function solve(result, options = {}) {
    const world = K.replayWorld(result, Infinity, { config: options.config });
    for (const o of options.obstacles || []) world.addObstacle(o); // loose solids (tests, fixed furniture)
    const ledge = addLedge(world, result);          // varied towers: the stone ledge on the well wall
    const limits = options.limits || {};   // per-element overrides of INHAB, for tests
    const audit = [];
    const elements = [];
    const apertures = [];
    const placedParts = [];
    const edges = result.edges.map((e) => ({ ...e }));
    const record = (state, ids, rule, measured, op, threshold, unit, reason, ref) => {
      audit.push(deepFreeze({
        stepIndex: result.audit.length + audit.length + 1, attempt: 0, state, involvedIds: [...ids], rule, measured, op, threshold, unit, reason,
        tag: state === 'INHABITANT_PLACED' ? null : TAG, ref: clone({ stage: 'inhabitant', attempt: 0, ...ref }),
      }));
    };
    const firstFail = (checks) => checks.find((c) => !c.pass);
    const failText = (c) => `${c.rule} failed: measured ${c.measured}${c.unit ? ` ${c.unit}` : ''}, required ${c.op} ${c.threshold}${c.unit ? ` ${c.unit}` : ''}.`;

    for (const edge of edges) {
      if (edge.state !== 'PENDING' || edge.tag !== TAG) continue;
      const A = world.spaces.get(edge.a);
      const B = world.spaces.get(edge.b);
      const ref0 = { edge: edge.id, pointA: `${edge.a}.${edge.id}`, pointB: `${edge.b}.${edge.id}` };
      if (!A || !B) {
        record('INHABITANT_REJECTED', [edge.a, edge.b], 'INHABITANT_SPACES', 0, '>=', 2, 'spaces', `Edge ${edge.id}: ${A ? edge.b : edge.a} was never placed, so there is nothing to climb to.`, { ...ref0, element: null });
        continue;
      }
      const pa = portalInfo(A, ref0.pointA);
      const pb = portalInfo(B, ref0.pointB);
      const attempts = [];
      {
        const aLow = pa.y <= pb.y;
        attempts.push({ L: aLow ? pa : pb, H: aLow ? pb : pa, relay: null });
        // a varied tower's well crossing may also start from the ledge on the straight wing's well wall
        if (ledge && ledge.edge === edge.id) {
          const lp = ledgePortals(world, ledge);
          const up = pa.space === ledge.balcony ? pa : pb;
          attempts.push({ L: lp.L, H: up, relay: ledge.id });
        }
      }
      let resolved = null;
      const tried = [];
      let lastInfo = null;
      for (const att of attempts) {
        if (resolved) break;
        const { L, H, relay } = att;
        const dy = H.y - L.y;
        const gap = len(flat(sub(H.pos, L.pos)));
        const info = { rise: r3(dy), gap: r3(gap), lower: L.id, upper: H.id };
        const ref1 = relay ? { ...ref0, relay } : ref0;
        lastInfo = { info, ref1 };
        const lead = relay ? `Edge ${edge.id} (from the ledge ${relay})` : `Edge ${edge.id}`;
        for (const type of ORDER) {
          const win = WINDOW[type](dy);
          if (!win.pass) {
            record('INHABITANT_REJECTED', [edge.a, edge.b, type], win.rule, win.measured, win.op, win.threshold, win.unit,
              `${lead}: a ${type.toLowerCase()} does not apply. ${failText(win)}`, { ...ref1, element: { type }, failed: [win.rule], ...info });
            tried.push(win.rule);
            continue;
          }
          // trial: the doorways are cut, the element is built and judged against the cut world and the elements already placed
          const snap = world.snapshot();
          carveAperture(world, L.door || L, edge.id, 'lower');
          carveAperture(world, H, edge.id, 'upper');
          const blockers = blockersOf(world, placedParts);
          const plan = BUILDERS[type]({ edge: { ...edge, upperSpace: H.sp }, L, H, dy, gap, world, blockers, limits });
          record('INHABITANT_PROPOSED', [edge.a, edge.b, type], 'INHABITANT_PROPOSED', 0, '<=', 0, 'rules failed',
            `${lead}: propose a ${type.toLowerCase()} from ${L.id} (${r3(L.y)} m) to ${H.id} (${r3(H.y)} m); rise ${r3(dy)} m over a ${r3(gap)} m gap.`,
            { ...ref1, element: { type, dims: plan.dims, parts: plan.parts.map(describePart) }, ...info });
          const failed = plan.checks.filter((c) => !c.pass);
          // collisions: every sample point of every part, 2 cm inside the surface at least
          let hits = 0;
          const hitIds = new Set();
          const bounds = blockers.shapes.map(boundsOf);
          for (const part of plan.parts) {
            const pts = samplePart(part, INHAB.sample);
            const lo = { x: Infinity, y: Infinity, z: Infinity };
            const hi = { x: -Infinity, y: -Infinity, z: -Infinity };
            for (const p of pts) {
              lo.x = Math.min(lo.x, p.x); lo.y = Math.min(lo.y, p.y); lo.z = Math.min(lo.z, p.z);
              hi.x = Math.max(hi.x, p.x); hi.y = Math.max(hi.y, p.y); hi.z = Math.max(hi.z, p.z);
            }
            const near = shapesNear(bounds, lo, hi);
            for (const p of pts) {
              if (near.some((sh) => insideShape(p, sh, INHAB.tol) && (hitIds.add(sh.id), true)) || placedParts.some((q) => insidePart(p, q, INHAB.tol) && (hitIds.add(q.id), true))) hits++;
            }
          }
          const solid = check('INHABITANT_SOLID_CLEAR', hits, '<=', 0, 'points');
          plan.checks.push(solid);
          if (!solid.pass) failed.push(solid);
          plan.checks.push(check('INHABITANT_MIN_THICKNESS', Math.min(...plan.parts.map((p) => thinnest(describePart(p)))), '>=', 0.1, 'm'));
          if (!plan.checks[plan.checks.length - 1].pass) failed.push(plan.checks[plan.checks.length - 1]);

          if (failed.length) {
            world.restore(snap);
            const f = failed[0];
            record('INHABITANT_REJECTED', [edge.a, edge.b, type], f.rule, f.measured, f.op, f.threshold, f.unit,
              `${lead}: ${type.toLowerCase()} rejected. ${failText(f)}${failed.length > 1 ? ` ${failed.length} rule(s) fail${hitIds.size ? `; collides with ${[...hitIds].sort().slice(0, 3).join(', ')}` : ''}.` : ''}`,
              { ...ref1, element: { type, dims: plan.dims }, failed: failed.map((c) => c.rule), collisions: [...hitIds].sort(), ...info });
            tried.push(f.rule);
            continue;
          }
          const id = `inh.${edge.id}.${type.toLowerCase()}`;
          const parts = plan.parts.map(describePart);
          placedParts.push(...plan.parts);
          const el = { id, edge: edge.id, type, a: edge.a, b: edge.b, lower: L.id, upper: H.id, dims: plan.dims, parts, ...(relay ? { relay } : {}) };
          elements.push(el);
          apertures.push(relay ? { edge: edge.id, point: L.door.id, space: L.door.space, relay }
            : { edge: edge.id, point: L.id, space: L.space }, { edge: edge.id, point: H.id, space: H.space });
          record('INHABITANT_PLACED', [edge.a, edge.b, type], 'INHABITANT_RULES', 0, '<=', 0, 'rules failed',
            `${lead}: ${type.toLowerCase()} placed (${plan.parts.length} part${plan.parts.length > 1 ? 's' : ''}); every rule passes and nothing collides. Edge is INHABITANT_RESOLVED.`,
            { ...ref1, element: { type, id, dims: plan.dims, parts }, failed: [], ...info });
          resolved = el;
          break;
        }
      }
      if (resolved) {
        Object.assign(edge, { state: 'INHABITANT_RESOLVED', connector: resolved.type, via: null, tag: null, element: resolved.id });
      } else {
        const last = tried[tried.length - 1];
        record('PENDING', [edge.a, edge.b], 'INHABITANT_ACCESS', tried.length, '>=', ORDER.length + 1, 'rejections',
          `Edge ${edge.id} stays PENDING (${TAG}): no plank, ladder or rope fits (rise ${lastInfo.info.rise} m over a ${lastInfo.info.gap} m gap; last failure ${last}).`, { ...lastInfo.ref1, element: null, failed: tried, ...lastInfo.info });
      }
    }

    const stages = stagesOf(result, edges);
    const resolvedN = edges.filter((e) => e.state === 'INHABITANT_RESOLVED').length;
    const pendingN = edges.filter((e) => e.state === 'PENDING').length;
    const wasPending = result.edges.filter((e) => e.state === 'PENDING' && e.tag === TAG).length;
    const final = {
      pendingBefore: wasPending, resolved: resolvedN, stillPending: pendingN, elements: elements.length,
      byType: { PLANK: elements.filter((x) => x.type === 'PLANK').length, LADDER: elements.filter((x) => x.type === 'LADDER').length, ROPE: elements.filter((x) => x.type === 'ROPE').length },
      structural: stages.structural, total: stages.total,
    };
    const ledgeInfo = ledge ? { ledge: { id: ledge.id, edge: ledge.edge, wing: ledge.wing, mode: ledge.mode, projection: r3(ledge.projection), cantilever: r3(ledge.cantilever), overhang: r3(ledge.overhang), checks: ledge.checks, solids: ledge.solids.map((sh) => ({ id: sh.id, role: sh.role })) } } : {};
    return deepFreeze(clone({ seed: result.seed, graphId: result.graphId, baseSteps: result.audit.length, edges, elements, apertures, audit, final, ...ledgeInfo }));
  }

  // ------------------------------------------------------------------ reachability
  function walk(result, edges, okState) {
    const nodes = result.graph.nodes.map(n => n.id);
    const seen = new Set(K.circulation(nodes, edges.filter(e => okState(e.state)), nodes[0]).reachable);
    const placed = new Set(result.nodes.filter((n) => n.status === 'PLACED').map((n) => n.id));
    return { reachable: [...seen].filter((id) => placed.has(id)), unreachable: result.graph.nodes.map((n) => n.id).filter((id) => !seen.has(id)) };
  }

  function stagesOf(result, edges) {
    return {
      structural: walk(result, edges, (s) => s === 'ACCEPTED'),
      total: walk(result, edges, (s) => s === 'ACCEPTED' || s === 'INHABITANT_RESOLVED'),
    };
  }

  /** Structural-only reachability (stairs, corridors, detours) against total reachability (with planks, ladders, ropes). */
  function reachability(result, stage3) {
    return stagesOf(result, stage3 ? stage3.edges : result.edges);
  }

  // ------------------------------------------------------------------ the world with its inhabitants
  /** The Stage 2 world with a doorway cut for every element placed (by options.step, when given). */
  function inhabitedWorld(result, stage3, options = {}) {
    const world = K.replayWorld(result, Infinity, { config: options.config });
    for (const o of options.obstacles || []) world.addObstacle(o);
    const ledge = addLedge(world, result);
    const done = new Set();
    // options.step: only the elements placed by that audit step (the viewer's timeline)
    const upTo = options.step ?? Infinity;
    const placedAt = new Map(stage3.audit.filter((r) => r.state === 'INHABITANT_PLACED').map((r) => [r.ref.edge, r.stepIndex]));
    for (const ap of stage3.apertures) {
      if (!(placedAt.get(ap.edge) <= upTo)) continue;
      const space = world.spaces.get(ap.space);
      const P = ap.relay && ledge ? ledgePortals(world, ledge).door : portalInfo(space, ap.point);
      carveAperture(world, P, ap.edge, done.has(`${ap.edge}.${ap.point}`) ? 'dup' : 'door');
      done.add(`${ap.edge}.${ap.point}`);
    }
    // Stage 4: a tower world also carries its windows (pillars_windows.js), once every doorway is cut. Other graphs are untouched.
    if (options.windows !== false && /^T100:/.test(String(result.seed)) && stage3.apertures.every((ap) => placedAt.get(ap.edge) <= upTo)) {
      applyWindowsCached(world, result, stage3, options);
    }
    return world;
  }

  // The window pass is a pure function of the solved tower: a slice builds the same world several times (generation, props, audit, export),
  // so the finished plan (carved pieces, parts, descriptions, audit) is kept per solve and replayed into each new world.
  const windowCache = new WeakMap();
  function applyWindowsCached(world, result, stage3, options) {
    const PW = isNode ? require('./pillars_windows.js') : root.TowerPillarsWindows;
    const key = JSON.stringify(options.config || null);
    let byKey = windowCache.get(stage3);
    if (!byKey) windowCache.set(stage3, (byKey = new Map()));
    let hit = byKey.get(key);
    if (!hit) {
      const plan = PW.applyWindows(world, { seed: result.seed, baseStep: result.audit.length + stage3.audit.length, elementBoxes: elementBoxesOf(stage3), grid: result.graph.grid || null });
      byKey.set(key, { plan, windows: world.windows.slice(), cut: new Map(world.windowCut) });
      return;
    }
    for (const w of hit.windows) world.addWindow(w);
    for (const [k, v] of hit.cut) world.windowCut.set(k, v);
    world.windowPlan = hit.plan;
  }

  /** A padded axis-aligned box around every plank, ladder and rope, 0.8 m out: no window opens onto an inhabitant element. */
  function elementBoxesOf(stage3) {
    return stage3.elements.map((el) => {
      const pts = el.parts.flatMap((d) => samplePart(fromDescription(d), 0.5));
      const xs = pts.map((p) => p.x); const ys = pts.map((p) => p.y); const zs = pts.map((p) => p.z);
      const x0 = Math.min(...xs) - 0.8; const x1 = Math.max(...xs) + 0.8;
      const z0 = Math.min(...zs) - 0.8; const z1 = Math.max(...zs) + 0.8;
      const y0 = Math.min(...ys) - 0.1; const y1 = Math.max(...ys) + 0.1;
      return { id: `element.${el.id}`, role: 'element', type: 'box', cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, cz: (z0 + z1) / 2, sx: x1 - x0, sy: y1 - y0, sz: z1 - z0, yaw: 0 };
    });
  }

  /** Placed elements, with their parts in world form. */
  const partsOf = (stage3, step = Infinity) => stage3.elements.filter((e) => (stage3.audit.find((r) => r.state === 'INHABITANT_PLACED' && r.ref.edge === e.edge) || { stepIndex: Infinity }).stepIndex <= step)
    .flatMap((e) => e.parts.map((p) => ({ ...p, edge: e.edge, element: e.id, kind: e.type })));

  // ------------------------------------------------------------------ Stage 4 safety rules
  /**
   * TERMINUS_FLOOR_REQUIRED, BOUNDED_DEAD_END and BIDIRECTIONAL_RETURN for the whole inhabited tower: the structural
   * connectors (via WorldState.safetyAudit), every plank, ladder and rope, and the directed walk graph of all of them.
   *   - every element starts on a floor slab of a real space (or the well ledge) and ends on one: the foot and the head
   *     each stand over solid floor, and both spaces keep a slab >= 0.1 m and a walkable floor >= 2 m x 2 m
   *   - every element is climbable or walkable both ways: a ladder's rails stand >= 0.8 m above the upper sill and its
   *     pitch is within the limits, a rope hangs within reach of both sills, a plank bears on both slabs
   *   - every dead-end space (exactly one link in all, structural or inhabitant) is bounded by floor, walls and ceiling
   *   - from the first space, everything that can be reached can be walked back from: no soft-lock
   * Returns { violations, checked, arcs, deadEnds, records }; each violation is an AuditRecord-shaped object.
   */
  function safetyAudit(result, stage3, options = {}) {
    const st = stage3 || { audit: [], elements: [], apertures: [], edges: result.edges };
    const world = options.world || inhabitedWorld(result, st, options);
    const base = options.baseStep ?? (result.audit.length + st.audit.length);
    const ok = (s) => s === 'ACCEPTED' || s === 'INHABITANT_RESOLVED';
    const placed = result.nodes.filter((n) => n.status === 'PLACED').map((n) => n.id);
    const degree = new Map(placed.map((id) => [id, 0]));
    for (const e of st.edges) {
      if (!ok(e.state)) continue;
      for (const id of new Set([e.a, e.b])) if (degree.has(id)) degree.set(id, degree.get(id) + 1);
    }
    const deadEnds = [...degree.entries()].filter(([, d]) => d === 1).map(([id]) => id);
    const wa = world.safetyAudit({ deadEnds });
    const violations = [...wa.violations];
    const checked = { ...wa.checked };
    const fail = (rule, ids, measured, op, threshold, unit, reason) => violations.push({
      stepIndex: 0, attempt: 0, state: 'REJECTED', involvedIds: ids, rule, measured: r3(measured), op, threshold, unit, reason, tag: rule, ref: { stage: 'safety' },
    });
    const arcs = []; // directed walk graph: [from, to, edgeId]
    for (const e of st.edges) {
      if (e.state === 'ACCEPTED') arcs.push([e.a, e.b, e.id], [e.b, e.a, e.id]);
    }
    const ledge = world.wellLedge || null;
    for (const el of st.elements) {
      const A = world.spaces.get(el.a);
      const B = world.spaces.get(el.b);
      checked.TERMINUS_FLOOR_REQUIRED += 2;
      checked.BIDIRECTIONAL_RETURN++;
      if (!A || !B) { fail('TERMINUS_FLOOR_REQUIRED', [el.id], 0, '>=', 2, 'spaces', `${el.id} ends in a space that is not placed: it would dangle.`); continue; }
      let bad = false;
      for (const sp of [A, B]) {
        const f = world.floorFacts(sp);
        if (f.thickness < 0.1 - 1e-9) { bad = true; fail('TERMINUS_FLOOR_REQUIRED', [el.id, sp.id], f.thickness, '>=', 0.1, 'm', `${el.id} ends in ${sp.id}, whose floor slab is ${r3(f.thickness)} m thick.`); }
        if (f.footprint < 2 - 1e-9) { bad = true; fail('TERMINUS_FLOOR_REQUIRED', [el.id, sp.id], f.footprint, '>=', 2, 'm', `${el.id} ends in ${sp.id}, whose walkable floor is ${r3(f.footprint)} m across.`); }
      }
      const pa = portalInfo(A, `${el.a}.${el.edge}`);
      const pb = portalInfo(B, `${el.b}.${el.edge}`);
      const aLow = pa.y <= pb.y;
      let L = aLow ? pa : pb;
      const H = aLow ? pb : pa;
      if (el.relay && ledge) {
        L = ledgePortals(world, ledge).L;
        const slab = ledge.solids.find((s) => s.id === 'WELL.ledge.slab');
        if (!slab || slab.sy < 0.1 - 1e-9) { bad = true; fail('TERMINUS_FLOOR_REQUIRED', [el.id, 'WELL.ledge'], slab ? slab.sy : 0, '>=', 0.1, 'm', `${el.id} starts on the well ledge, whose slab is too thin.`); }
      }
      // the foot and the head stand over solid floor at the right height
      const footFloor = floorAt(world, sub(L.pos, mul(L.n, 0.05)), L.y);
      const headFloor = floorAt(world, sub(H.pos, mul(H.n, 0.05)), H.y);
      if (!footFloor) { bad = true; fail('TERMINUS_FLOOR_REQUIRED', [el.id, L.id], 0, '>=', 1, 'floors', `${el.id} starts in mid-air: no floor under its foot at ${r3(L.y)} m.`); }
      if (!headFloor) { bad = true; fail('TERMINUS_FLOOR_REQUIRED', [el.id, H.id], 0, '>=', 1, 'floors', `${el.id} ends in mid-air: no floor under its head at ${r3(H.y)} m.`); }
      // both directions are possible
      const d = el.dims;
      if (el.type === 'LADDER') {
        const rail = el.parts.find((p) => p.id.includes('.rail'));
        const top = rail.center.y + (rail.axes.a.y * rail.size.x) / 2;
        if (top < H.y + 0.8 - 1e-9) { bad = true; fail('BIDIRECTIONAL_RETURN', [el.id], top - H.y, '>=', 0.8, 'm', `${el.id}: the rails stop ${r3(top - H.y)} m above the upper sill, so a climber could not grip them to climb back down.`); }
        if (d.pitch < INHAB.ladder.minPitch - 1e-9 || d.pitch > INHAB.ladder.maxPitch + 1e-9 || d.rise > INHAB.ladder.maxRise + 1e-9) { bad = true; fail('BIDIRECTIONAL_RETURN', [el.id], d.pitch, '<=', INHAB.ladder.maxPitch, 'deg', `${el.id}: pitch ${d.pitch} deg / rise ${d.rise} m is outside the climbable window.`); }
      } else if (el.type === 'ROPE') {
        const rope = el.parts[0];
        const topY = rope.center.y + rope.length / 2;
        const toTop = len(flat(sub(v3(rope.center.x, 0, rope.center.z), H.pos)));
        const toFoot = len(flat(sub(v3(rope.center.x, 0, rope.center.z), L.pos)));
        if (topY < H.y - 0.1 || topY > H.y + 0.001) { bad = true; fail('BIDIRECTIONAL_RETURN', [el.id], topY - H.y, '>=', -0.1, 'm', `${el.id}: the rope top is not at the upper sill, so it cannot be grabbed to climb down.`); }
        if (toTop > INHAB.rope.reach + 1e-9 || toFoot > INHAB.rope.reach + 1e-9) { bad = true; fail('BIDIRECTIONAL_RETURN', [el.id], Math.max(toTop, toFoot), '<=', INHAB.rope.reach, 'm', `${el.id}: the rope is out of reach of a sill.`); }
        if (d.drop > INHAB.rope.maxDrop + 1e-9) { bad = true; fail('BIDIRECTIONAL_RETURN', [el.id], d.drop, '<=', INHAB.rope.maxDrop, 'm', `${el.id}: the drop is longer than a rope can be climbed back.`); }
      } else if (Math.abs(d.rise) > INHAB.plank.maxRise + 1e-9) { bad = true; fail('BIDIRECTIONAL_RETURN', [el.id], Math.abs(d.rise), '<=', INHAB.plank.maxRise, 'm', `${el.id}: the plank is too steep to cross both ways.`); }
      if (!bad) arcs.push([el.a, el.b, el.edge], [el.b, el.a, el.edge]);
    }
    // soft-lock: whatever the first space can reach, the walk must lead back from
    const root = result.graph.nodes[0].id;
    const validIds = new Set(arcs.map(a => a[2]));
    const routing = K.circulation(placed, st.edges.filter(e => validIds.has(e.id)), root);
    const out = new Set(routing.reachable);
    checked.BIDIRECTIONAL_RETURN += out.size;
    const stuck = routing.trapped;
    if (stuck.length) fail('BIDIRECTIONAL_RETURN', stuck, stuck.length, '<=', 0, 'spaces', `A player can walk into ${stuck.join(', ')} but not back out: a one-way soft-lock.`);
    violations.forEach((x, i) => { x.stepIndex = base + i + 1; });
    return { violations, checked, arcs: arcs.length, deadEnds, reachable: [...out].sort() };
  }

  /** Independent audit: every placed part against every solid of the inhabited world and every other part. Returns problems. */
  function validate(result, stage3, options = {}) {
    const world = inhabitedWorld(result, stage3, options);
    const problems = world.validate().map((p) => `world: ${p}`);
    for (const x of safetyAudit(result, stage3, { ...options, world }).violations) {
      if (!problems.includes(`world: ${x.rule}: ${x.reason}`)) problems.push(`${x.rule}: ${x.reason}`);
    }
    const solids = world.allShapes({ includeFree: false }).filter((s) => !IGNORED.has(s.role));
    const parts = stage3.elements.flatMap((e) => e.parts.map((d) => ({ el: e.id, d, part: fromDescription(d) })));
    for (const { el, d, part } of parts) {
      if (thinnest(d) < 0.1 - 1e-9) problems.push(`${d.id} is thinner than 0.1 m`);
      for (const p of samplePart(part, 0.07)) {
        const s = solids.find((x) => insideShape(p, x, INHAB.tol));
        if (s) { problems.push(`${d.id} collides with ${s.id}`); break; }
      }
    }
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        if (parts[i].el === parts[j].el) continue;
        if (samplePart(parts[i].part, 0.07).some((p) => insidePart(p, parts[j].part, INHAB.tol))) problems.push(`${parts[i].d.id} collides with ${parts[j].d.id}`);
      }
    }
    return [...new Set(problems)];
  }

  // ------------------------------------------------------------------ stage 3 target graph
  /**
   * The inhabited annex: a hall with three rooms that the structural connectors cannot reach, each behind a reserved open
   * shaft, so each edge fails cleanly and goes PENDING:
   *   P  level 0, 3.5 m across a pit      -> a plank   (rise 0 m)
   *   Q  level 4, 1.5 m across a chimney  -> a ladder  (rise 4 m, pitch ~65 deg)
   *   K  level 6, 1.0 m across a chimney  -> a rope    (rise 6 m, more than a ladder takes)
   * Optional edges: they never decide COMPLETE, so the structural verdict of the cluster is unchanged.
   */
  const ANNEX_GRAPH = Object.freeze({
    id: 'annex', name: 'Inhabited annex: plank, ladder and rope across shafts',
    nodes: [
      { id: 'H', name: 'Hall', kind: 'hall', shape: 'box', level: 0, support: 'GROUND', size: { width: [10], depth: [7] } },
      { id: 'P', name: 'Plank gallery', kind: 'gallery', shape: 'box', level: 0, support: 'GROUND', size: { width: [8], depth: [5] }, place: { type: 'at', x: 0, z: 10, level: 0, yaw: 0 } },
      { id: 'Q', name: 'Ladder loft', kind: 'loft', shape: 'box', support: 'FOUNDED', size: { width: [5], depth: [6] }, place: { type: 'at', x: -9.5, z: 0, level: 4, yaw: 0 } },
      { id: 'K', name: 'Rope balcony', kind: 'balcony', shape: 'box', support: 'FOUNDED', size: { width: [5], depth: [6] }, place: { type: 'at', x: 9, z: 0, level: 6, yaw: 0 } },
    ],
    edges: [
      { id: 'XP', a: 'H', b: 'P', dir: '+Z', optional: true, crossing: 'PIT' },
      { id: 'XQ', a: 'H', b: 'Q', dir: '-X', optional: true, crossing: 'CHIMNEY' },
      { id: 'XK', a: 'H', b: 'K', dir: '+X', optional: true, crossing: 'CHIMNEY' },
    ],
    slotOffset: {},
    voids: [
      { id: 'PIT.void', name: 'Open pit', after: 'H', kind: 'shaft', center: v3(0, 0.25, 5.5), size: v3(8, 7.5, 3.5), yawDeg: 0 },
      { id: 'CHIMNEY.W', name: 'West chimney', after: 'H', kind: 'shaft', center: v3(-6, 1.25, 0), size: v3(1.5, 9.5, 8), yawDeg: 0 },
      { id: 'CHIMNEY.E', name: 'East chimney', after: 'H', kind: 'shaft', center: v3(5.75, 1.75, 0), size: v3(1, 10.5, 8), yawDeg: 0 },
    ],
  });

  const api = { INHAB, TAG, solve, ledgePortals, addLedge, reachability, inhabitedWorld, partsOf, validate, safetyAudit, describePart, fromDescription, samplePart, insidePart, ANNEX_GRAPH };
  if (isNode) module.exports = api;
  else root.TowerInhabitants = api;
})(typeof window !== 'undefined' ? window : globalThis);

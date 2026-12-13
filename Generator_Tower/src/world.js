/*
 * WorldState: the spatial state of every placed space and accepted connector.
 * Stage 1 only ever knew "Space A" and "Space B". Stage 2 grows a graph of rooms, so every
 * spatial query (collision, support, portal availability, connector evaluation) is answered
 * against the whole collection here. Pure functions, no rendering. Loads in the browser
 * (window.TowerWorld) and in Node.
 *
 * Shapes are connect.js world shapes: boxes {cx,cy,cz,sx,sy,sz,yaw} and cylinders {cx,cy,cz,r,h}.
 * A wall that a connector cut is represented by its remaining pieces, never by the original box.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const M = isNode ? require('./model.js') : root.TowerModel;
  const C = isNode ? require('./connect.js') : root.TowerConnect;

  class WorldState {
    /** @param {object} [opts] { config } connect.js CONFIG overrides (e.g. C.HARDENED) */
    constructor(opts = {}) {
      this.config = { ...C.CONFIG, ...(opts.config || {}) };
      this.spaces = new Map();   // id -> built space
      this.connectors = [];      // accepted connectors
      this.obstacles = [];       // loose world shapes (fixed furniture, test beams)
      this.windows = [];         // Stage 4 windows: { id, space, mode, solids, carved, desc, cutters } (see pillars_windows.js)
      this.windowCut = new Map(); // host wall id -> its pieces after the windows
      this.windowSolids = new Map(); // space id -> window parts of that space
      this.windowPlan = null;    // { windows, audit, stats } of the Stage 4 window pass, null when none ran
    }

    /** Commit a window: its carved wall pieces replace the host's, and its parts join the space. */
    addWindow(win) {
      this.windows.push(win);
      for (const k of win.carved) this.windowCut.set(k.id, k.pieces);
      if (!this.windowSolids.has(win.space)) this.windowSolids.set(win.space, []);
      this.windowSolids.get(win.space).push(...win.solids);
    }

    // ------------------------------------------------------------ placement

    /** Shapes of one space in world form: solids, masses, free volume. Cut walls are swapped for their pieces. */
    shapesOf(spaceOrId) {
      const space = typeof spaceOrId === 'string' ? this.spaces.get(spaceOrId) : spaceOrId;
      const w = C.spaceWorld(space);
      const cut = new Map();
      for (const c of this.connectors) for (const k of c.carved) cut.set(k.id, k.pieces);
      for (const [id, pieces] of this.windowCut) cut.set(id, pieces);
      const solids = w.solids.flatMap((s) => cut.get(s.id) || [s]);
      return [...solids, ...w.masses, w.free, ...(this.windowSolids.get(space.id) || [])];
    }

    /** Every placed shape, except the ones that belong to `excludeIds` spaces. */
    allShapes({ exclude = [], includeFree = true } = {}) {
      const skip = new Set(exclude);
      const out = [];
      for (const [id, sp] of this.spaces) {
        if (skip.has(id)) continue;
        for (const s of this.shapesOf(sp)) if (includeFree || s.role !== 'free') out.push(s);
      }
      for (const c of this.connectors) out.push(...c.solids);
      out.push(...this.obstacles);
      return out;
    }

    /** Pairs [placedId, newId] where `space` would interpenetrate something already placed. Touching is fine. */
    hitsFor(space, { tol = this.config.collisionTol } = {}) {
      const out = [];
      const placed = this.allShapes({ exclude: [space.id] });
      for (const b of this.shapesOf(space)) {
        for (const a of placed) if (C.overlaps(a, b, tol)) out.push([a.id, b.id]);
      }
      return out;
    }

    /** Add a space. Returns { ok, hits }; nothing is added when it collides or is invalid. */
    addSpace(space, { force = false } = {}) {
      if (this.spaces.has(space.id)) throw new Error(`Space ${space.id} is already placed`);
      const hits = this.hitsFor(space);
      const ok = (hits.length === 0 && space.valid) || force;
      if (ok) this.spaces.set(space.id, space);
      return { ok, hits, valid: space.valid };
    }

    /**
     * Reserve an open void (a vertical shaft or well): a world box of role 'free'. Nothing may be built in it,
     * no connector may cross it and no pier may stand in it, but it carries nothing.
     */
    addVoid(o) {
      this.obstacles.push({
        id: o.id, role: 'free', kind: o.kind || 'shaft', type: 'box', cx: o.center.x, cy: o.center.y, cz: o.center.z,
        sx: o.size.x, sy: o.size.y, sz: o.size.z, yaw: o.yawDeg || 0,
      });
    }

    /** Every walkable or reserved void: room interiors, open shafts and the passage of every accepted connector. */
    voids({ exclude = [] } = {}) {
      return [...this.allShapes({ exclude }).filter((s) => s.role === 'free'), ...this.connectors.flatMap((c) => c.passage)];
    }

    /**
     * A slab-grounded pier for a footprint (a world box) whose underside is at `under`: it stands on the top of
     * the highest solid below, or on groundY when nothing is below, and must not enter any void.
     */
    pierUnder(foot, under, { exclude = [], toGround = false } = {}) {
      return C.foundPier(foot, under, this.allShapes({ exclude, includeFree: false }), {
        groundY: this.config.groundY, voids: this.voids({ exclude }), tol: this.config.collisionTol, minFoundation: this.config.pierMinFoundation, toGround,
      });
    }

    addObstacle(o) {
      this.obstacles.push({
        id: o.id, role: 'obstacle', type: 'box', cx: o.center.x, cy: o.center.y, cz: o.center.z,
        sx: o.size.x, sy: o.size.y, sz: o.size.z, yaw: o.yawDeg || 0,
      });
    }

    // ------------------------------------------------------------ portals

    /** Portal state: USED once an accepted connector owns it. */
    portalState(spaceId, pointId) {
      const full = pointId.startsWith(`${spaceId}.`) ? pointId : `${spaceId}.${pointId}`;
      const link = this.connectors.find((c) => c.pointA === full || c.pointB === full);
      return link ? { state: 'USED', connectorId: link.id } : { state: 'FREE' };
    }

    /**
     * Free portals of a space. A portal is dropped when something other than `partnerId`
     * (a loose obstacle, a connector, another space's mass or interior) sits in its 0.3 m
     * deep clear zone in front of it. A partner's wall may touch it: that is a direct opening.
     */
    availablePortals(spaceId, { partnerId = null } = {}) {
      const space = this.spaces.get(spaceId);
      const out = [];
      for (const p of space.connectionPoints) {
        if (this.portalState(spaceId, p.id).state === 'USED') continue;
        const n = p.normal;
        const yaw = Math.atan2(-n.z, n.x) * (180 / Math.PI);
        const depth = 0.3;
        const zone = {
          id: `${p.id}.zone`, role: 'zone', type: 'box',
          cx: p.position.x + n.x * (depth / 2 + 0.02), cz: p.position.z + n.z * (depth / 2 + 0.02),
          cy: p.thresholdElevation + p.clearHeight / 2 + 0.01, sx: depth - 0.04, sy: p.clearHeight - 0.02, sz: p.clearWidth, yaw,
        };
        const blockers = this.allShapes({ exclude: [spaceId, partnerId].filter(Boolean) })
          .filter((s) => (s.role === 'free' || s.role === 'support' || s.role === 'obstacle' || s.role === 'floor' || s.role === 'wall' || s.role === 'step' || s.role === 'ceiling') && C.overlaps(zone, s, 0.002));
        if (!blockers.length) out.push(p.id);
      }
      return out;
    }

    // ------------------------------------------------------------ support

    /** Support of one placed space, judged against everything else placed (spaces and connectors). */
    supportOf(spaceId) {
      const space = this.spaces.get(spaceId);
      return M.evaluateSupportInWorld(space, this.allShapes({ exclude: [spaceId], includeFree: false }), M.RULES);
    }

    // ------------------------------------------------------------ connectors

    /**
     * Evaluate (and optionally commit) a link between two placed spaces. Everything else in the
     * world counts as an obstacle for the connector, so it cannot pass through a third room.
     */
    connect(aId, bId, pointA, pointB, { commit = true } = {}) {
      const A = this.spaces.get(aId);
      const B = this.spaces.get(bId);
      if (!A || !B) throw new Error(`Unknown space in link ${aId} - ${bId}`);
      const res = C.evaluateConnection(A, B, pointA, pointB, {
        config: this.config,
        worldShapes: this.allShapes({ exclude: [aId, bId] }),
        voids: this.connectors.flatMap((c) => c.passage),
      });
      if (commit && res.chosen) {
        const g = res.chosen.geometry;
        // A wall that already has an opening keeps it: cut the earlier pieces again instead of the original box.
        const prior = new Map();
        for (const c of this.connectors) for (const k of c.carved) prior.set(k.id, k.pieces);
        const carved = g.carved.map((k, i) => {
          const before = prior.get(k.id);
          if (!before) return k;
          const pieces = before.flatMap((p) => C.subtractBox(p, g.cutters[i])).map((p, n) => ({ ...p, id: `${k.id}~${n}`, parent: k.id }));
          return { ...k, pieces };
        });
        // globally unique part ids: conn.<edgeId>.<part> (edge id = the portal id without its space prefix)
        const edgeId = res.edge.pointA.startsWith(`${aId}.`) ? res.edge.pointA.slice(aId.length + 1) : res.edge.pointA;
        const uid = (id) => (id.startsWith('conn.') ? `conn.${edgeId}.${id.slice(5)}` : id);
        this.connectors.push({
          id: `${aId}~${bId}#${this.connectors.length + 1}`, a: aId, b: bId,
          pointA: res.edge.pointA, pointB: res.edge.pointB, type: res.chosen.type,
          edge: edgeId,
          solids: g.solids.map((s) => ({ ...s, id: uid(s.id), space: 'connector' })), carved,
          passage: g.passage,
          summary: g.summary,
        });
      }
      return res;
    }

    // ------------------------------------------------------------ structural support (Stage 2)

    /**
     * How a placed or proposed space is carried by what is already in the world. Modes, in order:
     *   BEARING     direct bearing on lower mass (Stage 1 RESTS_ON rule, authored masses and world solids)
     *   BRIDGE      carried at both ends with an unsupported span <= maxBridgeSpan (8 m)
     *   CANTILEVER  carried at one side, farthest floor point <= maxCantilever (2.5 m) from bearing mass
     * Returns { mode, pass, checks, ... }; mode is NONE when every one fails (checks are the cantilever's).
     */
    structuralSupportFor(space, { maxBridgeSpan = 8.0, maxCantilever = 2.5 } = {}) {
      const shapes = this.allShapes({ exclude: [space.id], includeFree: false });
      const as = (mode) => ({ ...space, support: { ...space.support, mode } });
      const under = space.position.y - space.shell.floor;
      const floor = C.spaceWorld(space).solids.find((s) => s.role === 'floor');
      const planOf = (s) => ({ ...s, cy: floor.cy, sy: floor.sy, h: floor.sy });
      const carriers = shapes.filter((s) => Math.abs(C.yRange(s)[1] - under) <= M.RULES.contactTolerance && !String(s.id).startsWith(`${space.id}.`)
        && C.overlaps(floor, planOf(s), 0.002)).map((s) => s.id).sort();
      const bearing = M.evaluateSupportInWorld(as('RESTS_ON'), shapes, M.RULES);
      if (bearing.pass) return { ...bearing, mode: 'BEARING', carriedBy: carriers };
      const bridge = this.bridgeSupport(space, shapes, maxBridgeSpan);
      if (bridge.pass) return bridge;
      const cant = M.evaluateSupportInWorld(as('CANTILEVER'), shapes, { ...M.RULES, cantileverMaxReach: maxCantilever });
      if (cant.pass) return { ...cant, mode: 'CANTILEVER', carriedBy: carriers };
      return { ...cant, mode: 'NONE', pass: false, carriedBy: carriers };
    }

    /** Two-end bridge test for a rectangular floor. Samples the floor underside against solids whose top touches it. */
    bridgeSupport(space, shapes, maxSpan) {
      const fail = (rule, measured, op, threshold, unit) => ({ mode: 'BRIDGE', pass: false, checks: [M.check(rule, measured, op, threshold, unit)], carriedBy: [] });
      if (space.shape !== 'box') return fail('SUPPORT_BRIDGE_RECT_FLOOR', 0, '==', 1, '');
      const under = space.position.y - space.shell.floor;
      const touching = shapes.filter((s) => {
        const [, top] = C.yRange(s);
        return Math.abs(top - under) <= M.RULES.contactTolerance && !String(s.id).startsWith(`${space.id}.`);
      });
      if (!touching.length) return fail('SUPPORT_BRIDGE_ENDS', 0, '>=', 2, 'ends');
      const hx = space.interior.width / 2 + space.shell.wall;
      const hz = space.interior.depth / 2 + space.shell.wall;
      const N = 60;
      const inside = (s, x, z) => {
        if (s.type === 'cylinder') return Math.hypot(x - s.cx, z - s.cz) <= s.r;
        const q = M.rotateY({ x: x - s.cx, y: 0, z: z - s.cz }, -s.yaw);
        return Math.abs(q.x) <= s.sx / 2 && Math.abs(q.z) <= s.sz / 2;
      };
      const carried = new Set();
      const cells = [];
      for (let i = 0; i < N; i++) {
        const row = [];
        for (let j = 0; j < N; j++) {
          const l = M.rotateY({ x: -hx + ((i + 0.5) * 2 * hx) / N, y: 0, z: -hz + ((j + 0.5) * 2 * hz) / N }, space.yawDeg);
          const x = space.position.x + l.x;
          const z = space.position.z + l.z;
          const hit = touching.find((s) => inside(s, x, z));
          if (hit) carried.add(hit.id);
          row.push(Boolean(hit));
        }
        cells.push(row);
      }
      let best = null;
      for (const axis of ['x', 'z']) {
        const carriedCount = (k) => (axis === 'x' ? cells[k].filter(Boolean).length : cells.filter((r) => r[k]).length);
        const bins = Array.from({ length: N }, (_, k) => carriedCount(k) >= N * 0.25);
        const len = axis === 'x' ? 2 * hx : 2 * hz;
        const end = 3; // the outermost 5% of the floor must be carried, or the end is overhanging
        const first = bins.slice(0, end).some(Boolean);
        const last = bins.slice(N - end).some(Boolean);
        let run = 0;
        let gap = 0;
        bins.forEach((b) => { run = b ? 0 : run + 1; gap = Math.max(gap, run); });
        const m = { axis, ends: (first ? 1 : 0) + (last ? 1 : 0), gap: (gap * len) / N };
        const good = (x) => x.ends === 2 && x.gap >= 1.0;
        if (!best || (good(m) && !good(best)) || (good(m) === good(best) && (m.ends > best.ends || (m.ends === best.ends && m.gap > best.gap)))) best = m;
      }
      const checks = [
        M.check('SUPPORT_BRIDGE_ENDS', best.ends, '>=', 2, 'ends'),
        // a continuous carried strip is plain bearing or a cantilever, not a bridge: a real gap must separate the ends
        M.check('SUPPORT_BRIDGE_GAP', best.gap, '>=', 1.0, 'm'),
        M.check('SUPPORT_BRIDGE_SPAN', best.gap, '<=', maxSpan, 'm'),
      ];
      return { mode: 'BRIDGE', pass: checks.every((c) => c.pass), checks, axis: best.axis, carriedBy: [...carried].sort() };
    }

    // ------------------------------------------------------------ transactions

    snapshot() {
      return { spaces: new Map(this.spaces), connectors: [...this.connectors], obstacles: [...this.obstacles] };
    }

    restore(snap) {
      this.spaces = new Map(snap.spaces);
      this.connectors = [...snap.connectors];
      this.obstacles = [...snap.obstacles];
    }

    // ------------------------------------------------------------ Stage 4 safety rules

    /** Floor slab thickness and smallest walkable plan dimension of one space, from its world shapes. */
    floorFacts(spaceOrId) {
      const sp = typeof spaceOrId === 'string' ? this.spaces.get(spaceOrId) : spaceOrId;
      if (!sp) return { exists: false, thickness: 0, footprint: 0 };
      const floor = this.shapesOf(sp).find((s) => s.role === 'floor' && s.id === `${sp.id}.floor`);
      const thickness = floor ? (floor.type === 'box' ? floor.sy : floor.h) : 0;
      const footprint = sp.shape === 'box' ? Math.min(sp.interior.width, sp.interior.depth) : 2 * sp.interior.radius;
      return { exists: true, thickness, footprint };
    }

    /**
     * BOUNDED_DEAD_END facts: does the space keep a floor and every perimeter wall (a doorway leaves wall pieces on
     * both sides, so a wall counts while any piece of it remains) and a ceiling? A player can walk it without falling out.
     */
    enclosureFacts(spaceId) {
      const sp = this.spaces.get(spaceId);
      const shapes = this.shapesOf(sp);
      // the walls a space of this shape must have, named by shape (so a wall deleted from the space is noticed, not forgotten)
      const walls = sp.shape === 'box'
        ? ['+X', '-X', '+Z', '-Z'].map((f) => `${sp.id}.wall${f}`)
        : Array.from({ length: M.RULES.cylinderSegments }, (_, i) => `${sp.id}.wall${i}`);
      const missing = walls.filter((wid) => !shapes.some((s) => s.role === 'wall' && (s.id === wid || s.parent === wid)));
      const floor = this.floorFacts(sp);
      return {
        walls: walls.length, missing, floor: floor.thickness, footprint: floor.footprint,
        ceiling: shapes.some((s) => s.role === 'ceiling'),
      };
    }

    /**
     * The three Stage 4 rules for the structural connectors of this world. Returns { violations, checked }, where each
     * violation is an AuditRecord-shaped object (state REJECTED, the rule name as its tag), so callers can log it.
     *   TERMINUS_FLOOR_REQUIRED  both ends of every connector are real spaces with a floor slab >= 0.1 m thick and a
     *                            walkable footprint of at least 2 m x 2 m
     *   BOUNDED_DEAD_END         a space with a single structural link is fully bounded: floor, every wall, ceiling
     *   BIDIRECTIONAL_RETURN     both directions A to B and B to A are walkable: every portal sits on its own floor and the
     *                            connector keeps a clear passage (stairs: a step or landing starts at each end)
     * options.deadEnds: ids to treat as dead ends (default: spaces with exactly one structural connector).
     */
    safetyAudit(options = {}) {
      const S = { minSlab: 0.1, minFootprint: 2.0, sillMax: 1.0 };
      const violations = [];
      const checked = { TERMINUS_FLOOR_REQUIRED: 0, BOUNDED_DEAD_END: 0, BIDIRECTIONAL_RETURN: 0 };
      const fail = (rule, ids, measured, op, threshold, unit, reason) => violations.push({
        stepIndex: 0, attempt: 0, state: 'REJECTED', involvedIds: ids, rule, measured: Math.round(measured * 1000) / 1000, op, threshold, unit, reason, tag: rule, ref: { stage: 'safety' },
      });
      const real = this.connectors.filter((c) => c.type !== 'INHABITANT_APERTURE');
      const degree = new Map([...this.spaces.keys()].map((id) => [id, 0]));
      for (const c of real) {
        for (const id of new Set([c.a, c.b])) if (degree.has(id)) degree.set(id, degree.get(id) + 1);
      }
      for (const c of real) {
        for (const end of [c.a, c.b]) {
          checked.TERMINUS_FLOOR_REQUIRED++;
          const f = this.floorFacts(end);
          if (!f.exists) { fail('TERMINUS_FLOOR_REQUIRED', [c.id, end], 0, '>=', 1, 'spaces', `${c.id} ends in ${end}, which is not a placed space: the connector would dangle.`); continue; }
          if (f.thickness < S.minSlab - 1e-9) fail('TERMINUS_FLOOR_REQUIRED', [c.id, end], f.thickness, '>=', S.minSlab, 'm', `${c.id} ends in ${end}, whose floor slab is ${Math.round(f.thickness * 1000) / 1000} m thick.`);
          if (f.footprint < S.minFootprint - 1e-9) fail('TERMINUS_FLOOR_REQUIRED', [c.id, end], f.footprint, '>=', S.minFootprint, 'm', `${c.id} ends in ${end}, whose walkable floor is only ${Math.round(f.footprint * 1000) / 1000} m across.`);
        }
        checked.BIDIRECTIONAL_RETURN++;
        const A = this.spaces.get(c.a);
        const B = this.spaces.get(c.b);
        if (!A || !B) continue;
        const pa = A.connectionPoints.find((p) => p.id === c.pointA);
        const pb = B.connectionPoints.find((p) => p.id === c.pointB);
        if (!pa || !pb) { fail('BIDIRECTIONAL_RETURN', [c.id], 0, '>=', 2, 'portals', `${c.id} has a missing portal, so one direction cannot be walked.`); continue; }
        const sillA = pa.thresholdElevation - A.position.y;
        const sillB = pb.thresholdElevation - B.position.y;
        if (sillA < -1e-6 || sillA > S.sillMax || sillB < -1e-6 || sillB > S.sillMax) {
          fail('BIDIRECTIONAL_RETURN', [c.id], Math.max(sillA, sillB), '<=', S.sillMax, 'm', `${c.id}: a portal is not on its own floor (sills ${Math.round(sillA * 1000) / 1000} m and ${Math.round(sillB * 1000) / 1000} m).`);
        }
        const lowTh = Math.min(pa.thresholdElevation, pb.thresholdElevation);
        const highTh = Math.max(pa.thresholdElevation, pb.thresholdElevation);
        if (c.type === 'STAIRCASE') {
          const steps = c.solids.filter((s) => s.role === 'step' || /landing/.test(s.id));
          const tops = steps.map((s) => (s.type === 'box' ? s.cy + s.sy / 2 : s.cy + s.h / 2));
          const ok = steps.length > 0 && Math.min(...tops) <= lowTh + 0.31 && Math.max(...tops) >= highTh - 0.31;
          if (!ok) fail('BIDIRECTIONAL_RETURN', [c.id], steps.length ? Math.max(Math.min(...tops) - lowTh, highTh - Math.max(...tops)) : 99, '<=', 0.31, 'm', `${c.id}: the stair does not start on one floor and end on the other (it would dangle in mid-air).`);
        } else if (!c.passage || !c.passage.length) {
          fail('BIDIRECTIONAL_RETURN', [c.id], 0, '>=', 1, 'passages', `${c.id} keeps no clear passage, so it cannot be walked either way.`);
        }
      }
      const deadEnds = options.deadEnds || [...degree.entries()].filter(([, d]) => d === 1).map(([id]) => id);
      for (const id of deadEnds) {
        if (!this.spaces.has(id)) continue;
        checked.BOUNDED_DEAD_END++;
        const e = this.enclosureFacts(id);
        if (e.missing.length) fail('BOUNDED_DEAD_END', [id], e.walls - e.missing.length, '>=', e.walls, 'walls', `Dead end ${id} lacks perimeter wall(s) ${e.missing.join(', ')}: a player could fall out of it.`);
        if (e.floor < S.minSlab - 1e-9) fail('BOUNDED_DEAD_END', [id], e.floor, '>=', S.minSlab, 'm', `Dead end ${id} has no solid floor slab (${e.floor} m).`);
        if (e.footprint < S.minFootprint - 1e-9) fail('BOUNDED_DEAD_END', [id], e.footprint, '>=', S.minFootprint, 'm', `Dead end ${id} is only ${e.footprint} m across.`);
        if (!e.ceiling) fail('BOUNDED_DEAD_END', [id], 0, '>=', 1, 'ceilings', `Dead end ${id} has no ceiling.`);
      }
      return { violations, checked };
    }

    // ------------------------------------------------------------ whole-world audit

    /** Every rule that can be checked on the world as a whole. Returns problem strings; [] means sound. */
    validate() {
      const problems = [];
      for (const v of this.safetyAudit().violations) problems.push(`${v.rule}: ${v.reason}`);
      const tol = this.config.collisionTol;
      const ids = [...this.spaces.keys()];
      for (const id of ids) if (!this.spaces.get(id).valid) problems.push(`${id} is invalid`);
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const linked = this.connectors.some((c) => (c.a === ids[i] && c.b === ids[j]) || (c.a === ids[j] && c.b === ids[i]));
          const A = this.shapesOf(ids[i]);
          const B = this.shapesOf(ids[j]);
          for (const a of A) {
            for (const b of B) {
              if (!C.overlaps(a, b, tol)) continue;
              // Linked spaces may weld: wall into wall (direct opening) and slab discs of cylinders.
              const weld = linked && ((a.role === 'wall' && b.role === 'wall') || a.rSplice || b.rSplice);
              if (!weld) problems.push(`${a.id} overlaps ${b.id}`);
            }
          }
        }
      }
      for (const c of this.connectors) {
        for (const s of c.solids) {
          for (const o of this.allShapes({ exclude: [] })) {
            if (c.solids.includes(o)) continue;
            const t = o.rSplice ? { ...o, r: o.rSplice } : o;
            if (C.overlaps(s, t, tol)) problems.push(`connector ${c.id}: ${s.id} overlaps ${o.id}`);
          }
        }
        for (const p of c.passage) {
          for (const o of this.allShapes({ exclude: [] })) {
            if (c.solids.includes(o) || c.passage.includes(o)) continue;
            if (o.role === 'free' && (o.id === `${c.a}.free` || o.id === `${c.b}.free`)) continue;
            if (C.overlaps(p, o, tol)) problems.push(`connector ${c.id}: passage ${p.id} blocked by ${o.id}`);
          }
        }
      }
      return problems;
    }
  }

  const api = { WorldState };
  if (isNode) module.exports = api;
  else root.TowerWorld = api;
})(typeof window !== 'undefined' ? window : globalThis);

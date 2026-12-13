/*
 * Task 3: seed-deterministic two-space generator with an audit log.
 * Pure functions, no Date, no Math.random. Loads in the browser
 * (window.TowerGenerate) and in Node.
 *
 * Flow: place anchor A, then up to maxAttempts proposals for B. Each proposal is
 * validated (Task 1 rules), checked for overlap with A, matched to compatible
 * portal pairs and evaluated by connect.js (Task 2). The first proposal whose
 * connector passes every mandatory rule is ACCEPTED. If the budget runs out the
 * link stays PENDING. Nothing invalid is ever accepted.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const M = isNode ? require('./model.js') : root.TowerModel;
  const C = isNode ? require('./connect.js') : root.TowerConnect;
  const W = isNode ? require('./world.js') : root.TowerWorld;
  const { buildSpace, rotateY, round } = M;

  // ------------------------------------------------------------------ PRNG

  function mulberry32(a) {
    return function next() {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Integer seeds are used as is; any other value is hashed (FNV-1a). */
  function seedToInt(seed) {
    if (typeof seed === 'number' && Number.isFinite(seed)) return Math.floor(seed) >>> 0;
    let h = 2166136261;
    for (const ch of String(seed)) {
      h ^= ch.codePointAt(0);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // ------------------------------------------------------------------ proposal tables (provisional)

  const GEN = Object.freeze({
    anchorWidths: [8, 9, 10],        // m
    anchorDepths: [6, 7, 8],         // m
    boxWidths: [5, 6, 7, 8, 9],      // m
    boxDepths: [5, 6, 7],            // m
    cylinderRadii: [4, 4.5, 5],      // m
    height: 4,                       // m
    gaps: [0, 0, 3, 4.5, 6, 9, 14],  // m between facing outer wall faces
    deltaYs: [0, 0, 0, 2.5, 2.25, 3, -2.5, 0.5], // m
    laterals: [0, 0, 0.25, 0.5],     // m
    boxSupportScale: [0.9, 0.85, 0.7],     // pedestal side as a fraction of the floor side
    cylinderSupportScale: [0.75, 0.65, 0.5], // column radius as a fraction of the floor radius
    alignedYawChance: 0.6,           // else any 15 degree multiple
    snapXZ: 0.25,
    snapY: 0.25,
    massHeight: 3,
  });

  const v = (x, y, z) => ({ x, y, z });
  const snap = (x, step) => Math.round(x / step) * step + 0;

  function pick(rng, list) {
    return list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
  }

  const massBox = (id, y, sx, sz) => ({
    id, role: 'support', type: 'box', center: v(0, y, 0), size: v(sx, GEN.massHeight, sz), yawDeg: 0,
  });

  function proposeAnchor(rng) {
    const W = pick(rng, GEN.anchorWidths);
    const D = pick(rng, GEN.anchorDepths);
    const shell = { wall: 0.5, floor: 0.5, ceiling: 0.4 };
    const point = (id, face) => ({ id, face, offset: 0, sill: 0, width: 2, height: 2.6 });
    return {
      id: 'A', name: 'Anchor hall', shape: 'box', position: v(0, 0, 0), yawDeg: 0,
      interior: { width: W, depth: D, height: GEN.height }, shell,
      support: {
        mode: 'RESTS_ON',
        masses: [massBox('A.pedestal', -shell.floor - GEN.massHeight / 2, (W + 2 * shell.wall) * 0.9, (D + 2 * shell.wall) * 0.9)],
      },
      connectionPoints: [point('E', '+X'), point('W', '-X'), point('N', '+Z'), point('S', '-Z')],
    };
  }

  /** Propose B facing one of A's portals. Position and yaw are snapped, so some proposals miss on purpose. */
  function proposeB(rng, A, attempt) {
    const id = `B${attempt}`;
    const shape = rng() < 0.7 ? 'box' : 'cylinder';
    const yaw = rng() < GEN.alignedYawChance ? 90 * Math.floor(rng() * 4) : 15 * Math.floor(rng() * 24);
    const gap = pick(rng, GEN.gaps);
    const dY = pick(rng, GEN.deltaYs);
    const lateral = pick(rng, GEN.laterals);
    const target = A.connectionPoints[Math.floor(rng() * A.connectionPoints.length)];
    const shell = { wall: 0.5, floor: 0.5, ceiling: 0.4 };
    let def;
    let scale;

    if (shape === 'box') {
      const W = pick(rng, GEN.boxWidths);
      const D = pick(rng, GEN.boxDepths);
      scale = pick(rng, GEN.boxSupportScale);
      const point = (pid, face) => ({ id: pid, face, offset: 0, sill: 0, width: 2, height: 2.6 });
      def = {
        id, name: `Proposed hall ${attempt}`, shape, yawDeg: yaw,
        interior: { width: W, depth: D, height: GEN.height }, shell,
        support: {
          mode: 'RESTS_ON',
          masses: [massBox(`${id}.pedestal`, -shell.floor - GEN.massHeight / 2, (W + 2 * shell.wall) * scale, (D + 2 * shell.wall) * scale)],
        },
        connectionPoints: [point('E', '+X'), point('W', '-X'), point('N', '+Z'), point('S', '-Z')],
      };
    } else {
      const r = pick(rng, GEN.cylinderRadii);
      scale = pick(rng, GEN.cylinderSupportScale);
      const floorR = (r + shell.wall) / Math.cos(Math.PI / 12);
      const point = (k) => ({ id: `P${k}`, segment: k, sill: 0, width: 1.6, height: 2.6 });
      def = {
        id, name: `Proposed chamber ${attempt}`, shape, yawDeg: yaw,
        interior: { radius: r, height: GEN.height }, shell,
        support: {
          mode: 'CANTILEVER',
          masses: [{
            id: `${id}.column`, role: 'support', type: 'cylinder',
            center: v(0, -shell.floor - GEN.massHeight / 2, 0), radius: floorR * scale, height: GEN.massHeight, yawDeg: 0,
          }],
        },
        connectionPoints: [point(0), point(3), point(6), point(9)],
      };
    }

    // Aim B's best-facing portal at A's portal, then snap the result to the lattice.
    const probe = buildSpace({ ...def, position: v(0, 0, 0) });
    const facing = probe.connectionPoints
      .map((p) => ({ p, d: -(p.normal.x * target.normal.x + p.normal.z * target.normal.z) }))
      .sort((a, b) => b.d - a.d)[0].p;
    const n = target.normal;
    const zhat = v(-n.z, 0, n.x);
    const ax = target.position.x + n.x * gap + zhat.x * lateral;
    const az = target.position.z + n.z * gap + zhat.z * lateral;
    def.position = v(snap(ax - facing.position.x, GEN.snapXZ), snap(target.thresholdElevation + dY, GEN.snapY), snap(az - facing.position.z, GEN.snapXZ));
    return {
      def,
      note: { shape, yawDeg: yaw, gap, deltaY: dY, lateral, supportScale: scale, aimedAt: target.id },
    };
  }

  // ------------------------------------------------------------------ audit

  function deepFreeze(o) {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      Object.values(o).forEach(deepFreeze);
    }
    return o;
  }

  const firstFail = (checks) => checks.find((c) => !c.pass) || null;

  const needs = (c) => `${c.op} ${c.threshold}${c.unit ? ` ${c.unit}` : ''}`;
  const failText = (c) => `${c.rule} failed: measured ${c.measured}${c.unit ? ` ${c.unit}` : ''}, required ${needs(c)}.`;

  function makeLog() {
    const records = [];
    const add = (attempt, state, involvedIds, rule, measured, op, threshold, unit, reason, ref = {}) => {
      records.push(deepFreeze({
        stepIndex: records.length + 1,
        attempt,
        state,
        involvedIds: [...involvedIds],
        rule,
        measured,
        op,
        threshold,
        unit,
        reason,
        ref: { attempt, ...ref },
      }));
    };
    return { records, add };
  }

  function compatiblePairs(A, B) {
    const out = [];
    for (const pa of A.connectionPoints) {
      for (const pb of B.connectionPoints) {
        const facing = -(pa.normal.x * pb.normal.x + pa.normal.z * pb.normal.z);
        const along = (pb.position.x - pa.position.x) * pa.normal.x + (pb.position.z - pa.position.z) * pa.normal.z;
        if (facing >= 0.8 && along >= -0.25) out.push({ pointA: pa.id, pointB: pb.id, along: round(along) });
      }
    }
    return out.sort((x, y) => x.along - y.along);
  }

  // ------------------------------------------------------------------ generator

  /**
   * generate(seed, config, options)
   *   config  : overrides for connect.js CONFIG (including maxAttempts)
   *   options : { maxAttempts } overrides the budget for this run only
   * Returns a JSON-safe result: { seed, maxAttempts, defA, attempts, audit, final }.
   */
  function generate(seed, config = {}, options = {}) {
    const cfg = { ...C.CONFIG, ...config };
    const maxAttempts = Math.max(0, Math.floor(options.maxAttempts ?? cfg.maxAttempts));
    const rng = mulberry32(seedToInt(seed));
    const log = makeLog();
    const { add } = log;

    const defA = proposeAnchor(rng);
    add(0, 'PROPOSED', [defA.id], 'PROPOSE_ANCHOR', 0, '==', 0, 'attempts',
      `Anchor ${defA.interior.width} x ${defA.interior.depth} x ${defA.interior.height} m box with a pedestal, placed at the origin.`,
      { stage: 'anchor' });
    const A = buildSpace(defA);
    const badA = firstFail([...A.checks, ...A.support.checks]);
    if (badA) {
      add(0, 'REJECTED', [defA.id], badA.rule, badA.measured, badA.op, badA.threshold, badA.unit, failText(badA), { stage: 'anchor' });
      add(0, 'PENDING', [defA.id], 'ANCHOR_VALID', 0, '==', 1, 'spaces', 'The anchor is invalid, so no link can be built.', { stage: 'final' });
      return finish(null, 0);
    }
    add(0, 'ACCEPTED', [defA.id], 'ANCHOR_VALID', 0, '<=', 0, 'rules failed',
      'Anchor passes shell, placement and support rules.', { stage: 'anchor' });

    // The world holds every placed space; today that is only the anchor, Stage 2 adds more.
    const world = new W.WorldState({ config: cfg });
    world.addSpace(A);

    const attempts = [];
    let final = null;
    let lastRef = { stage: 'anchor' };

    for (let k = 1; k <= maxAttempts && !final; k++) {
      const { def, note } = proposeB(rng, A, k);
      attempts.push({ attempt: k, def, note });
      const dims = def.shape === 'box'
        ? `${def.interior.width} x ${def.interior.depth} box`
        : `radius ${def.interior.radius} cylinder`;
      const pos = `(${def.position.x}, ${def.position.y}, ${def.position.z})`;
      add(k, 'PROPOSED', [def.id], 'ATTEMPT_BUDGET', k, '<=', maxAttempts, 'attempts',
        `Attempt ${k} of ${maxAttempts}: ${dims}, yaw ${def.yawDeg} deg, at ${pos}, aimed at ${note.aimedAt}.`,
        { stage: 'propose' });
      lastRef = { stage: 'propose' };

      const B = buildSpace(def);
      const badB = firstFail([...B.checks, ...B.support.checks]);
      if (badB) {
        lastRef = { stage: 'space' };
        add(k, 'REJECTED', [def.id], badB.rule, badB.measured, badB.op, badB.threshold, badB.unit, failText(badB), lastRef);
        continue;
      }
      add(k, 'PROPOSED', [def.id], 'SPACE_STRUCTURE', 0, '<=', 0, 'rules failed',
        'Shell, placement and support rules pass.', { stage: 'space' });

      const hits = world.hitsFor(B, { tol: cfg.collisionTol });
      if (hits.length) {
        lastRef = { stage: 'overlap', collisions: hits.slice(0, 8).map((h) => [...h]) };
        add(k, 'REJECTED', [A.id, def.id], 'SPACE_SOLID_OVERLAP', hits.length, '<=', 0, 'overlaps',
          `Space ${def.id} interpenetrates ${A.id}: ${hits.slice(0, 3).map((h) => `${h[0]} x ${h[1]}`).join('; ')}.`, lastRef);
        continue;
      }
      add(k, 'PROPOSED', [A.id, def.id], 'SPACE_OVERLAP', 0, '<=', 0, 'overlaps',
        'No solid or interior of B overlaps A.', { stage: 'overlap' });

      const pairs = compatiblePairs(A, B);
      if (!pairs.length) {
        lastRef = { stage: 'portals' };
        add(k, 'REJECTED', [A.id, def.id], 'PORTAL_PAIR_COMPATIBLE', 0, '>=', 1, 'pairs',
          'No portal of B faces a portal of A with B in front of it.', lastRef);
        continue;
      }
      add(k, 'PROPOSED', [A.id, def.id], 'PORTAL_PAIR_COMPATIBLE', pairs.length, '>=', 1, 'pairs',
        `${pairs.length} compatible portal pair(s): ${pairs.map((p) => `${p.pointA} - ${p.pointB}`).join(', ')}.`,
        { stage: 'portals' });

      let best = null;
      const failures = [];
      for (const p of pairs) {
        const res = C.evaluateConnection(A, B, p.pointA, p.pointB, { config: cfg, worldShapes: world.allShapes({ exclude: [A.id, B.id] }) });
        const ids = [p.pointA, p.pointB];
        if (res.chosen) {
          if (!best || res.chosen.score > best.res.chosen.score) best = { p, res };
        } else {
          const f = firstFail(res.ghost.checks);
          const ref = { stage: 'connector', pointA: p.pointA, pointB: p.pointB, type: res.ghost.type, failed: res.ghost.failed };
          failures.push({ p, res, f, ref, count: res.ghost.failed.length });
          add(k, 'REJECTED', [...ids, res.ghost.type], f.rule, f.measured, f.op, f.threshold, f.unit,
            `${failText(f)} ${res.ghost.failed.length} rule(s) fail for the ${res.ghost.type}.`, ref);
        }
      }
      if (best) {
        const { p, res } = best;
        const ref = { stage: 'connector', pointA: p.pointA, pointB: p.pointB, type: res.chosen.type, failed: [] };
        add(k, 'ACCEPTED', [p.pointA, p.pointB, res.chosen.type], 'CONNECTOR_RULES', 0, '<=', 0, 'rules failed',
          `${res.chosen.type} passes every mandatory rule (soft score ${res.chosen.score}). Link ${A.id} - ${def.id} is ACCEPTED.`, ref);
        final = { state: 'ACCEPTED', attempt: k, spaceB: def.id, pointA: p.pointA, pointB: p.pointB, connector: res.chosen.type, score: res.chosen.score };
        lastRef = ref;
      } else {
        failures.sort((a, b) => a.count - b.count);
        lastRef = failures[0].ref;
        attempts[attempts.length - 1].link = { pointA: lastRef.pointA, pointB: lastRef.pointB, type: lastRef.type };
      }
    }

    if (!final) {
      const last = attempts.at(-1);
      add(last ? last.attempt : 0, 'PENDING', [A.id, last ? last.def.id : 'B'], 'MAX_ATTEMPTS', attempts.length, '>=', maxAttempts, 'attempts',
        `Budget exhausted after ${attempts.length} of ${maxAttempts} attempt(s) with no valid space and connector. `
        + `Link ${A.id} - B stays PENDING; no geometry was accepted.`,
        { ...lastRef, stage: 'final', final: true });
      final = { state: 'PENDING', attempt: attempts.length, spaceB: null, connector: null };
    }
    return finish(final, maxAttempts);

    function finish(f, budget) {
      return deepFreeze({
        seed, maxAttempts: budget, defA, attempts, audit: log.records,
        final: f || { state: 'PENDING', attempt: 0, spaceB: null, connector: null },
      });
    }
  }

  /** Scene for a step (0 = empty): which spaces exist, which proposal is drawn how. */
  function sceneAt(result, stepIndex) {
    if (stepIndex <= 0) return { empty: true };
    const rec = result.audit[stepIndex - 1];
    const attempt = result.attempts.find((a) => a.attempt === rec.attempt);
    const ref = rec.ref;
    const scene = { empty: false, record: rec, defA: result.defA, defB: attempt ? attempt.def : null, bMode: null, ref };
    if (!attempt) return scene;
    if (['propose', 'space', 'overlap'].includes(ref.stage)) {
      scene.bMode = rec.state === 'REJECTED' ? 'rejected' : 'proposed';
    } else if (ref.stage === 'portals' && rec.state === 'REJECTED') {
      scene.bMode = 'rejected';
    } else {
      scene.bMode = 'solid';
    }
    if (rec.state === 'PENDING' && ref.stage === 'final') scene.bMode = ref.pointA ? 'solid' : 'rejected';
    return scene;
  }

  const api = { generate, generatePair: generate, sceneAt, mulberry32, seedToInt, GEN };
  if (isNode) module.exports = api;
  else root.TowerGenerate = api;
})(typeof window !== 'undefined' ? window : globalThis);

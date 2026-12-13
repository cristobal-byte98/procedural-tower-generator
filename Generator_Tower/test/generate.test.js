'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSpace } = require('../src/model.js');
const C = require('../src/connect.js');
const G = require('../src/generate.js');

const json = (x) => JSON.stringify(x);

/** Rebuild the accepted pair from a result and re-evaluate the link independently. */
function rebuild(result) {
  const attempt = result.attempts.find((a) => a.attempt === result.final.attempt);
  const A = buildSpace(result.defA);
  const B = buildSpace(attempt.def);
  const res = C.evaluateConnection(A, B, result.final.pointA, result.final.pointB);
  return { A, B, res };
}

test('PRNG is stable and seeds hash deterministically', () => {
  const r = G.mulberry32(1);
  const first = [r(), r()];
  const again = G.mulberry32(1);
  assert.deepEqual([again(), again()], first);
  assert.equal(G.seedToInt(7), 7);
  assert.equal(G.seedToInt('abc'), G.seedToInt('abc'));
  assert.notEqual(G.seedToInt('abc'), G.seedToInt('abd'));
});

test('determinism: same seed and config give byte-identical audit and geometry', () => {
  for (const seed of [1, 4, 6, 'tower']) {
    const a = G.generate(seed);
    const b = G.generate(seed);
    assert.equal(json(a), json(b), `seed ${seed}`);
    assert.equal(json(a.audit), json(b.audit));
    if (a.final.state === 'ACCEPTED') {
      const ga = rebuild(a).res.chosen.geometry;
      const gb = rebuild(b).res.chosen.geometry;
      assert.equal(json(ga), json(gb));
    }
  }
  assert.notEqual(json(G.generate(1).audit), json(G.generate(2).audit));
  const cfg = { alignMaxLateral: 0.6 };
  assert.equal(json(G.generate(9, cfg)), json(G.generate(9, cfg)));
});

test('audit records are immutable and complete', () => {
  const r = G.generate(6);
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.audit) && Object.isFrozen(r.audit[0]));
  assert.throws(() => { 'use strict'; r.audit[0].state = 'ACCEPTED'; }, TypeError);
  r.audit.forEach((rec, i) => {
    assert.equal(rec.stepIndex, i + 1);
    for (const key of ['attempt', 'state', 'involvedIds', 'rule', 'measured', 'op', 'threshold', 'unit', 'reason']) {
      assert.ok(key in rec, `${key} missing at step ${rec.stepIndex}`);
    }
    assert.ok(['PROPOSED', 'ACCEPTED', 'REJECTED', 'PENDING'].includes(rec.state));
    assert.ok(rec.rule && rec.reason && rec.involvedIds.length > 0);
  });
});

test('state transitions: every attempt is PROPOSED then ends ACCEPTED or REJECTED', () => {
  for (const seed of [1, 4, 6, 8]) {
    const r = G.generate(seed);
    const byAttempt = new Map();
    for (const rec of r.audit.filter((x) => x.attempt >= 1 && x.state !== 'PENDING')) {
      byAttempt.set(rec.attempt, [...(byAttempt.get(rec.attempt) || []), rec]);
    }
    for (const [attempt, recs] of byAttempt) {
      assert.equal(recs[0].state, 'PROPOSED', `seed ${seed} attempt ${attempt}`);
      assert.equal(recs[0].rule, 'ATTEMPT_BUDGET');
      const last = recs.at(-1).state;
      assert.ok(last === 'ACCEPTED' || last === 'REJECTED' || (last === 'REJECTED'), `seed ${seed} attempt ${attempt}`);
      assert.ok(recs.slice(0, -1).every((x) => x.state === 'PROPOSED' || x.state === 'REJECTED'));
    }
    const accepted = r.audit.filter((x) => x.attempt >= 1 && x.state === 'ACCEPTED');
    assert.equal(accepted.length, r.final.state === 'ACCEPTED' ? 1 : 0);
  }
});

test('attempt limit: impossible constraint exits cleanly at the budget with the link PENDING', () => {
  for (const budget of [0, 1, 5, 40]) {
    const r = G.generate(7, { minClearHeight: 10 }, { maxAttempts: budget });
    assert.equal(r.final.state, 'PENDING');
    assert.ok(r.attempts.length <= budget);
    assert.equal(r.attempts.length, budget);
    assert.ok(r.attempts.every((a) => a.attempt <= budget));
    assert.equal(r.audit.filter((x) => x.attempt >= 1 && x.state === 'ACCEPTED').length, 0);
    const last = r.audit.at(-1);
    assert.equal(last.state, 'PENDING');
    assert.equal(last.rule, 'MAX_ATTEMPTS');
    assert.equal(last.measured, budget);
    assert.equal(last.threshold, budget);
  }
});

test('attempt limit: a low budget stops a seed that would succeed later; budget in CONFIG works too', () => {
  const full = G.generate(6);
  assert.equal(full.final.state, 'ACCEPTED');
  assert.equal(full.final.attempt, 6);
  const low = G.generate(6, {}, { maxAttempts: 3 });
  assert.equal(low.final.state, 'PENDING');
  assert.equal(low.attempts.length, 3);
  assert.equal(low.audit.at(-1).rule, 'MAX_ATTEMPTS');
  const viaConfig = G.generate(6, { maxAttempts: 3 });
  assert.equal(json(viaConfig.audit), json(low.audit));
  assert.equal(C.CONFIG.maxAttempts, 12);
  // The first three attempts of the short run match the long run exactly.
  assert.equal(json(low.attempts), json(full.attempts.slice(0, 3)));
});

test('a seed that exhausts the default budget ends PENDING with no accepted geometry', () => {
  const r = G.generate(67);
  assert.equal(r.final.state, 'PENDING');
  assert.equal(r.attempts.length, 12);
  assert.equal(r.audit.at(-1).state, 'PENDING');
  assert.ok(r.audit.at(-1).reason.includes('PENDING'));
});

test('rejection auditing: exact rule, measured value and threshold', () => {
  const r = G.generate(67);
  const rej = (attempt) => r.audit.find((x) => x.attempt === attempt && x.state === 'REJECTED');
  const span = rej(1);
  assert.equal(span.rule, 'SPAN_TO_DEPTH');
  assert.equal(span.measured, 18);
  assert.equal(span.op, '<=');
  assert.equal(span.threshold, 16);
  assert.equal(span.unit, 'ratio');
  assert.equal(span.ref.stage, 'connector');
  const lateral = rej(3);
  assert.equal(lateral.rule, 'ALIGN_LATERAL');
  assert.equal(lateral.measured, 0.5);
  assert.equal(lateral.threshold, 0.3);
  const support = rej(4);
  assert.equal(support.rule, 'SUPPORT_COVERAGE');
  assert.equal(support.measured, 0.49);
  assert.equal(support.threshold, 0.6);
  assert.equal(support.ref.stage, 'space');
  assert.ok(support.reason.includes('SUPPORT_COVERAGE') && support.reason.includes('0.49'));
  const clear = rej(7);
  assert.equal(clear.rule, 'SPACE_SOLID_OVERLAP');
  assert.equal(clear.measured, 1);

  const overlap = G.generate(1).audit.find((x) => x.rule === 'SPACE_SOLID_OVERLAP');
  assert.equal(overlap.state, 'REJECTED');
  assert.ok(overlap.measured >= 1);
  assert.equal(overlap.threshold, 0);
  assert.ok(overlap.ref.collisions.length >= 1);
});

test('every REJECTED record matches an independent recomputation', () => {
  for (const seed of [1, 67, 6]) {
    const r = G.generate(seed);
    const A = buildSpace(r.defA);
    for (const rec of r.audit.filter((x) => x.state === 'REJECTED' && ['space', 'connector'].includes(x.ref.stage))) {
      const def = r.attempts.find((a) => a.attempt === rec.attempt).def;
      const B = buildSpace(def);
      let checks;
      if (rec.ref.stage === 'space') {
        checks = [...B.checks, ...B.support.checks];
      } else {
        const res = C.evaluateConnection(A, B, rec.ref.pointA, rec.ref.pointB);
        checks = res.candidates.find((c) => c.type === rec.ref.type).checks;
      }
      const c = checks.find((x) => x.rule === rec.rule);
      assert.ok(c && !c.pass, `${seed}/${rec.stepIndex} ${rec.rule}`);
      assert.equal(c.measured, rec.measured);
      assert.equal(c.threshold, rec.threshold);
      assert.equal(c.op, rec.op);
    }
  }
});

test('valid generation: every ACCEPTED result passes all Task 1 and Task 2 invariants', () => {
  let accepted = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const r = G.generate(seed);
    if (r.final.state !== 'ACCEPTED') continue;
    accepted++;
    const { A, B, res } = rebuild(r);
    assert.equal(A.valid, true, `A seed ${seed}`);
    assert.equal(B.valid, true, `B seed ${seed}`);
    assert.equal(res.edge.state, 'ACCEPTED', `seed ${seed}`);
    assert.equal(res.edge.connector, r.final.connector);
    assert.deepEqual(res.chosen.failed, []);
    assert.equal(res.chosen.checks.find((c) => c.rule === 'INTERIORS_DISJOINT').pass, true);
    for (const s of res.chosen.geometry.solids) assert.ok(Math.min(s.sx, s.sy, s.sz) > 0.1, s.id);
    for (const cut of res.chosen.geometry.carved) for (const p of cut.pieces) assert.ok(Math.min(p.sx, p.sy, p.sz) > 0.01, p.id);
    // Placement lattice and no illegal overlap with A.
    assert.equal(B.checks.filter((c) => !c.pass).length, 0);
    for (const b of [...C.spaceWorld(B).solids, ...C.spaceWorld(B).masses, C.spaceWorld(B).free]) {
      for (const a of [...C.spaceWorld(A).solids, ...C.spaceWorld(A).masses, C.spaceWorld(A).free]) {
        assert.equal(C.overlaps(a, b, C.CONFIG.collisionTol), false, `${a.id} x ${b.id} seed ${seed}`);
      }
    }
  }
  assert.ok(accepted >= 25, `only ${accepted} of 40 seeds accepted`);
});

test('known good seeds', () => {
  const s3 = G.generate(3);
  assert.equal(s3.final.state, 'ACCEPTED');
  assert.equal(s3.final.attempt, 1);
  assert.equal(s3.final.connector, 'STAIRCASE');
  const s6 = G.generate(6);
  assert.equal(s6.final.connector, 'DIRECT_OPENING');
  assert.equal(s6.audit.filter((x) => x.state === 'REJECTED').length, 5);
  assert.equal(G.generate(1).final.connector, 'CORRIDOR');
});

test('proposals use only boxes and cylinders on the placement lattice', () => {
  for (const seed of [1, 4, 6]) {
    const r = G.generate(seed);
    for (const a of r.attempts) {
      assert.ok(['box', 'cylinder'].includes(a.def.shape));
      assert.equal(Math.abs(a.def.position.x % 0.25), 0);
      assert.equal(Math.abs(a.def.position.z % 0.25), 0);
      assert.equal(Math.abs(a.def.position.y % 0.25), 0);
      assert.equal(a.def.yawDeg % 15, 0);
      for (const m of a.def.support.masses) assert.ok(['box', 'cylinder'].includes(m.type));
      for (const s of buildSpace(a.def).solids) assert.ok(['box', 'cylinder'].includes(s.type));
    }
  }
});

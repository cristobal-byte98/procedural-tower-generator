/*
 * Task 4: formal verification of the three benchmark cases.
 * Each case in samples.js (CASES) locks a numerical fixture and a generator
 * seed benchmark. This module recomputes both from the live code and reports
 * expected vs actual, rule by rule. Pure functions; no rendering.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const M = isNode ? require('./model.js') : root.TowerModel;
  const C = isNode ? require('./connect.js') : root.TowerConnect;
  const G = isNode ? require('./generate.js') : root.TowerGenerate;
  const { buildSpace } = M;

  const TOL = 1e-3;
  const close = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= TOL : a === b);

  /** FNV-1a of the JSON text of a generation result: the locked trace fingerprint. */
  function hashTrace(result) {
    const text = JSON.stringify(result);
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  /** Walk the whole timeline, step 0 to the final step, and check each scene can be drawn. */
  function playTimeline(result) {
    const N = result.audit.length;
    const problems = [];
    const visited = [];
    for (let i = 0; i <= N; i++) {
      let scene;
      try {
        scene = G.sceneAt(result, i);
      } catch (err) {
        problems.push(`step ${i}: ${err.message}`);
        continue;
      }
      visited.push(i);
      if (i === 0 && !scene.empty) problems.push('step 0 must be empty');
      if (i > 0) {
        if (scene.record.stepIndex !== i) problems.push(`step ${i}: record index ${scene.record.stepIndex}`);
        if (scene.record.attempt > result.maxAttempts) problems.push(`step ${i}: attempt beyond budget`);
      }
    }
    return {
      steps: N,
      visited: visited.length,
      reachesFinal: visited.at(-1) === N,
      finalState: N ? result.audit[N - 1].state : null,
      problems,
      ok: problems.length === 0 && visited.length === N + 1,
    };
  }

  function minThickness(geom) {
    const dims = [];
    for (const s of geom.solids) dims.push(s.sx, s.sy, s.sz);
    for (const c of geom.carved) for (const p of c.pieces) dims.push(p.sx, p.sy, p.sz);
    return dims.length ? Math.min(...dims) : Infinity;
  }

  function verifyFixture(cs) {
    const exp = cs.fixtureExpect;
    const pair = C.buildPair(cs.fixture);
    const r = pair.result;
    const cand = r.chosen || r.ghost;

    const rows = exp.rules.map((locked) => {
      const a = cand.checks.find((c) => c.rule === locked.rule) || null;
      const match = !!a && close(a.measured, locked.measured) && a.op === locked.op
        && a.threshold === locked.threshold && a.unit === locked.unit && a.pass === locked.pass;
      return { locked, actual: a, match };
    });
    const metricsMatch = Object.entries(exp.metrics).every(([k, val]) => close(r.metrics[k], val));
    const summaryMatch = !exp.summary || Object.entries(exp.summary).every(([k, val]) => close(cand.geometry.summary[k], val));
    const failedMatch = !exp.failed || JSON.stringify(cand.failed) === JSON.stringify(exp.failed);
    const stateMatch = r.edge.state === exp.state && r.edge.connector === exp.connector;
    // PENDING must leave the walls whole; ACCEPTED must have thick, real pieces.
    const wallsOk = r.chosen ? minThickness(r.chosen.geometry) > 0.1 : r.chosen === null;
    const pass = stateMatch && metricsMatch && summaryMatch && failedMatch && wallsOk && rows.every((x) => x.match);

    return {
      expected: { state: exp.state, connector: exp.connector },
      actual: { state: r.edge.state, connector: r.edge.connector },
      rows, metricsMatch, summaryMatch, failedMatch, stateMatch, wallsOk,
      metrics: r.metrics, summary: cand.geometry.summary, failed: cand.failed,
      pass, pair,
    };
  }

  function verifyBenchmark(cs) {
    const b = cs.benchmark;
    const run = () => G.generate(b.seed, {}, { maxAttempts: b.maxAttempts });
    const result = run();
    const deterministic = JSON.stringify(result) === JSON.stringify(run());
    const hash = hashTrace(result);
    const rejectedRules = result.audit.filter((x) => x.state === 'REJECTED').map((x) => x.rule);
    const timeline = playTimeline(result);

    const actual = {
      state: result.final.state,
      attempt: result.final.attempt,
      connector: result.final.connector,
      records: result.audit.length,
      hash,
      rejectedRules,
    };
    let summary = null;
    if (result.final.state === 'ACCEPTED') {
      const at = result.attempts.find((a) => a.attempt === result.final.attempt);
      const res = C.evaluateConnection(buildSpace(result.defA), buildSpace(at.def), result.final.pointA, result.final.pointB);
      summary = res.chosen.geometry.summary;
      actual.valid = res.chosen.failed.length === 0 && buildSpace(at.def).valid;
    }
    const exp = b.expect;
    const fields = ['state', 'attempt', 'connector', 'records', 'hash'].map((k) => ({ field: k, expected: exp[k], actual: actual[k], match: exp[k] === actual[k] }));
    fields.push({
      field: 'rejectedRules', expected: exp.rejectedRules.join(', ') || 'none', actual: rejectedRules.join(', ') || 'none',
      match: JSON.stringify(exp.rejectedRules) === JSON.stringify(rejectedRules),
    });
    if (exp.summary) {
      for (const [k, val] of Object.entries(exp.summary)) {
        fields.push({ field: `stair.${k}`, expected: val, actual: summary ? summary[k] : null, match: !!summary && close(summary[k], val) });
      }
    }
    const withinBudget = result.attempts.length <= b.maxAttempts;
    const pass = fields.every((f) => f.match) && deterministic && timeline.ok && withinBudget;
    return { seed: b.seed, maxAttempts: b.maxAttempts, fields, deterministic, timeline, withinBudget, pass, result };
  }

  function verifyCase(cs) {
    const fixture = verifyFixture(cs);
    const benchmark = verifyBenchmark(cs);
    return { id: cs.id, title: cs.title, fixture, benchmark, pass: fixture.pass && benchmark.pass };
  }

  const verifyAll = (cases) => cases.map(verifyCase);

  const api = { hashTrace, playTimeline, verifyFixture, verifyBenchmark, verifyCase, verifyAll };
  if (isNode) module.exports = api;
  else root.TowerVerification = api;
})(typeof window !== 'undefined' ? window : globalThis);

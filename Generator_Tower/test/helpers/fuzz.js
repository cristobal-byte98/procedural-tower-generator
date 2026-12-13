'use strict';
// One fuzz run = generate(seed) + an independent audit of whatever it accepted.
const G = require('../../src/generate.js');
const C = require('../../src/connect.js');
const M = require('../../src/model.js');
const { auditPair } = require('./validate.js');

const CATEGORY = [
  [/^SUPPORT_/, 'support'],
  [/^ALIGN_|^PORTAL_PAIR/, 'alignment'],
  [/^STAIR_(SLOPE|TREAD|RISER|RUN|FLIGHT|SLAB)|^HEADROOM|^SPAN_TO_DEPTH/, 'slope/headroom/span'],
  [/^SPACE_SOLID_OVERLAP|^INTERIORS_DISJOINT|SOLIDS_CLEAR|^PASSAGE_CLEAR/, 'overlap/collision'],
  [/^(DIRECT_|CORRIDOR_|LEVEL_DELTA|STAIR_ELEVATION)/, 'connector-type gate'],
  [/^(SNAP_|SHELL_|INTERIOR_CLEAR|OPENING_|BACKING_|SILL_)/, 'space rules'],
];
const categoryOf = (rule) => (CATEGORY.find(([re]) => re.test(rule)) || [0, 'other'])[1];

const bad = (x) => typeof x === 'number' && !Number.isFinite(x);
function hasNonFinite(o) {
  if (o && typeof o === 'object') return Object.values(o).some(hasNonFinite);
  return bad(o);
}

function fuzzOne(seed, budget, profile) {
  const config = profile === 'hardened' ? C.HARDENED : C.LEGACY;
  const out = { seed, budget, profile, state: null, attempt: 0, problems: [], rejections: [] };
  try {
    const res = G.generate(seed, config, { maxAttempts: budget });
    out.state = res.final.state;
    out.attempt = res.final.attempt;
    if (res.audit.length < 1) out.problems.push('empty audit');
    if (res.attempts.length > budget) out.problems.push('budget exceeded');
    for (const a of res.attempts) {
      if (hasNonFinite(a.def)) out.problems.push(`attempt ${a.attempt}: non-finite def`);
    }
    for (const rec of res.audit) {
      if (hasNonFinite(rec)) out.problems.push(`step ${rec.stepIndex}: non-finite record`);
      if (rec.state === 'REJECTED') out.rejections.push({ rule: rec.rule, category: categoryOf(rec.rule) });
    }
    if (res.final.state === 'ACCEPTED') {
      const at = res.attempts.find((a) => a.attempt === res.final.attempt);
      const A = M.buildSpace(res.defA);
      const B = M.buildSpace(at.def);
      const result = C.evaluateConnection(A, B, res.final.pointA, res.final.pointB, { config: { ...C.CONFIG, ...config } });
      if (result.edge.state !== 'ACCEPTED') out.problems.push('re-evaluation no longer ACCEPTED');
      else if (!A.valid || !B.valid) out.problems.push('accepted with an invalid space');
      else out.problems.push(...auditPair({ spaces: [A, B], result }));
    }
  } catch (err) {
    out.problems.push(`EXCEPTION ${err.message}`);
  }
  return out;
}

module.exports = { fuzzOne, categoryOf };

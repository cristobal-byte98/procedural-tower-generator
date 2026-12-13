/*
 * Independent geometry validator for the hardening suite.
 * It deliberately re-implements point containment, polygon overlap and the walk-through
 * test with its own math instead of calling connect.js' overlaps(), so a bug there
 * cannot hide itself. Only the shapes (world transforms) come from connect.js.
 */
'use strict';

const C = require('../../src/connect.js');
const M = require('../../src/model.js');

const rad = (d) => (d * Math.PI) / 180;
// local (x, z) -> world offset for a yaw about +Y (three.js convention)
const rot = (x, z, yaw) => ({ x: x * Math.cos(rad(yaw)) + z * Math.sin(rad(yaw)), z: -x * Math.sin(rad(yaw)) + z * Math.cos(rad(yaw)) });

function yRange(s) {
  const h = s.type === 'box' ? s.sy : s.h;
  return [s.cy - h / 2, s.cy + h / 2];
}

function polygon(s, spliceInscribed = false) {
  if (s.type === 'box') {
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
      const p = rot((a * s.sx) / 2, (b * s.sz) / 2, s.yaw);
      return [s.cx + p.x, s.cz + p.z];
    });
  }
  const r = (spliceInscribed && s.rSplice ? s.rSplice : s.r) * Math.cos(Math.PI / 96); // 48-gon, inscribed
  return Array.from({ length: 48 }, (_, i) => [s.cx + r * Math.cos((i * Math.PI) / 24), s.cz + r * Math.sin((i * Math.PI) / 24)]);
}

/** Smallest penetration depth between two convex polygons (<= 0 means separated or touching). */
function penetration(a, b) {
  let best = Infinity;
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      let nx = q[1] - p[1];
      let nz = p[0] - q[0];
      const len = Math.hypot(nx, nz);
      if (len < 1e-12) continue;
      nx /= len; nz /= len;
      const pa = a.map((s) => s[0] * nx + s[1] * nz);
      const pb = b.map((s) => s[0] * nx + s[1] * nz);
      const depth = Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb));
      best = Math.min(best, depth);
    }
  }
  return best;
}

/** Interpenetration depth of two world shapes (min of vertical overlap and planar penetration). */
function interpenetration(a, b, splice = false) {
  const [a0, a1] = yRange(a);
  const [b0, b1] = yRange(b);
  const vert = Math.min(a1, b1) - Math.max(a0, b0);
  if (vert <= 0) return 0;
  const planar = penetration(polygon(a, splice), polygon(b, splice));
  return Math.max(0, Math.min(vert, planar));
}

/** Point in solid. eps < 0 shrinks the solid (boundary points are outside), eps > 0 inflates it. */
function contains(s, p, eps = 0) {
  const [y0, y1] = yRange(s);
  if (p.y <= y0 - eps || p.y >= y1 + eps) return false;
  if (s.type === 'cylinder') return Math.hypot(p.x - s.cx, p.z - s.cz) < s.r + eps;
  const q = rot(p.x - s.cx, p.z - s.cz, -s.yaw);
  return Math.abs(q.x) < s.sx / 2 + eps && Math.abs(q.z) < s.sz / 2 + eps;
}

const dims = (s) => (s.type === 'box' ? [s.sx, s.sy, s.sz] : [s.r, s.h]);
const finite = (s) => Object.values(s).every((x) => typeof x !== 'number' || Number.isFinite(x));

/** Every solid that exists in the final scene of an ACCEPTED link: cut walls, shells, masses, connector. */
function sceneOf(pair) {
  const { spaces, result } = pair;
  const chosen = result.chosen;
  const carved = new Map(chosen.geometry.carved.map((c) => [c.id, c.pieces]));
  const shell = [];
  const masses = [];
  const free = [];
  for (const sp of spaces) {
    const w = C.spaceWorld(sp);
    for (const s of w.solids) (carved.has(s.id) ? carved.get(s.id) : [s]).forEach((x) => shell.push({ ...x, space: sp.id }));
    masses.push(...w.masses.map((m) => ({ ...m, space: sp.id })));
    free.push({ ...w.free, space: sp.id });
  }
  const connector = chosen.geometry.solids.map((x) => ({ ...x, space: 'connector' }));
  return { shell, masses, free, connector, passage: chosen.geometry.passage };
}

/**
 * Full independent audit of one built pair. Returns a list of problem strings (empty = sound).
 * opts.minSolid = thinnest allowed solid dimension (default 0.1 m).
 */
function auditPair(pair, opts = {}) {
  const minSolid = opts.minSolid ?? 0.1;
  const problems = [];
  const r = pair.result;
  if (r.edge.state !== 'ACCEPTED') return problems;
  const sc = sceneOf(pair);
  const all = [...sc.shell, ...sc.masses, ...sc.connector];

  for (const s of [...all, ...sc.free, ...sc.passage]) {
    if (!finite(s)) problems.push(`non-finite coordinate in ${s.id}`);
  }
  for (const s of [...sc.shell, ...sc.connector]) {
    const d = Math.min(...dims(s));
    if (!(d >= minSolid - 1e-9)) problems.push(`${s.id} is only ${d.toFixed(4)} m thick`);
  }
  // Connector solids may not interpenetrate any shell piece, mass or interior (cylinder slabs may be spliced).
  for (const c of sc.connector) {
    for (const o of [...sc.shell, ...sc.masses, ...sc.free]) {
      const depth = interpenetration(c, o, true);
      if (depth > 0.0021) problems.push(`connector ${c.id} penetrates ${o.id} by ${depth.toFixed(4)} m`);
    }
  }
  // Passage volumes (aperture, corridor interior, stair headroom) must be completely empty of solids.
  for (const p of sc.passage) {
    for (const o of [...sc.shell, ...sc.masses, ...sc.connector]) {
      const depth = interpenetration(p, o, false);
      if (depth > 0.0021) problems.push(`passage ${p.id} blocked by ${o.id} (${depth.toFixed(4)} m)`);
    }
  }
  // The two interiors may not overlap each other or each other's shell.
  const [fa, fb] = sc.free;
  if (interpenetration(fa, fb) > 0.0021) problems.push('interiors overlap');
  for (const s of sc.shell) {
    const f = s.space === fa.space ? fb : fa;
    if (interpenetration(s, f, true) > 0.0021) problems.push(`${s.id} intrudes into ${f.space}`);
  }
  problems.push(...walkThrough(pair, sc));
  return problems;
}

/**
 * Walks a body-shaped column through the connector from inside A to inside B and
 * requires every sample point to be outside every solid; also checks the walls beside
 * the opening are still solid (no over-cut).
 */
function walkThrough(pair, sc) {
  const problems = [];
  const r = pair.result;
  const geom = r.chosen.geometry;
  const apA = geom.apertures[0];
  const apB = geom.apertures[1];
  const xhat = rot(1, 0, apA.yaw);
  const zhat = rot(0, 1, apA.yaw);
  const thick = apA.sx;
  const o = { x: apA.cx + (xhat.x * thick) / 2, z: apA.cz + (xhat.z * thick) / 2 }; // aperture A outer-face centre
  const s = r.metrics.horizontalDistance;
  const w = r.metrics.clearWidth;
  const h = Math.min(apA.sy, apB.sy);
  const sum = geom.summary;
  const levelA = apA.cy - apA.sy / 2;
  const levelB = apB.cy - apB.sy / 2;
  const solids = [...sc.shell, ...sc.masses, ...sc.connector];

  const floorAt = (t) => {
    if (r.chosen.type !== 'STAIRCASE') return Math.max(levelA, levelB);
    if (t <= 0) return levelA;
    if (t >= s) return levelB;
    if (sum.flights > 1) {
      // Stage 2: equal flights joined by flat landings, all derived from the summary numbers only.
      const nF = sum.flights;
      const rise = sum.rise / nF;
      const riser = sum.rise / sum.steps;
      const landing = (s - nF * sum.flightRun) / (nF - 1);
      for (let f = 0; f < nF; f++) {
        const t0f = f * (sum.flightRun + landing);
        if (t < t0f + sum.flightRun) return levelA + f * rise + (Math.floor((t - t0f) / sum.tread + 1e-9) + 1) * riser;
        if (f < nF - 1 && t < t0f + sum.flightRun + landing) return levelA + (f + 1) * rise;
      }
      return levelB;
    }
    return levelA + (Math.floor(t / sum.tread + 1e-9) + 1) * (sum.rise / sum.steps);
  };
  const at = (t, l, y) => ({ x: o.x + xhat.x * t + zhat.x * l, y, z: o.z + xhat.z * t + zhat.z * l });

  const t0 = -1;
  const t1 = s + 1;
  const steps = Math.max(8, Math.ceil((t1 - t0) / 0.05));
  const laterals = [-(w / 2 - 0.05), 0, w / 2 - 0.05];
  for (let i = 0; i <= steps; i++) {
    const t = t0 + ((t1 - t0) * i) / steps;
    const f = floorAt(t);
    for (const l of laterals) {
      for (const dy of [0.05, 0.5, 1.2, Math.min(h, 2.2) - 0.05]) {
        const p = at(t, l, f + dy);
        const hit = solids.find((x) => contains(x, p, -1e-4));
        if (hit) {
          problems.push(`walk blocked at t=${t.toFixed(2)} lateral=${l.toFixed(2)} y=${(f + dy).toFixed(2)} by ${hit.id}`);
          return problems;
        }
      }
    }
  }
  // Floor continuity: something solid must carry the walking surface along the whole path.
  for (let i = 0; i <= steps; i++) {
    const t = t0 + ((t1 - t0) * i) / steps;
    const p = at(t, 0, floorAt(t) - 0.05);
    if (!solids.some((x) => contains(x, p, 1e-4))) {
      problems.push(`no floor under the walk at t=${t.toFixed(2)}`);
      return problems;
    }
  }
  // Over-cut guard: wall beside the opening must remain solid inside each portal wall.
  for (const [t, tag, level] of [[-0.25, 'A', levelA], [s + 0.25, 'B', levelB]]) {
    const p = at(t, w / 2 + 0.15, level + 1);
    if (!solids.some((x) => contains(x, p, 1e-4))) problems.push(`wall ${tag} is missing beside the opening`);
  }
  return problems;
}

module.exports = { auditPair, sceneOf, interpenetration, contains, polygon, penetration, walkThrough };

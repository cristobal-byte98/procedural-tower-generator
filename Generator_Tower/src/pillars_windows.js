/*
 * Structural pillar planning and native architectural openings.
 *
 *   PILLARS   pillarSpec / buildPillar    the Spec of pillar.py, ported rule for rule, built from Box and Cylinder parts:
 *                                         stepped plinth (square slabs + torus), shaft (core + a ring of 12 real flute ribs), capital
 *                                         (astragal, echinus, square abacus meeting the ceiling)
 *   WINDOWS   applyWindows(world, ctx)    clear apertures with optional physical guards and ledges.
 *   showcase  buildShowcase()             every pillar variant beside the four window families, for the viewer
 *   audits    verifyWindows, verifyPillarParts
 *
 * Pillars (pillar.py): base height min(.75 R, .15 H), capital height min(.65 R, .15 H); the base steps out to 1.35 / 1.18 R and the capital to
 * 1.15 / 1.35 R; a fluted shaft has 24 radial vertices, alternating ridge R and valley R - .12 R, so it is a valley core of .88 R wrapped by
 * 12 ridge ribs; the "water" state erodes the foot of the shaft by R * .15 * damage * exp(-y / 1.8 R). Every tier is at least 0.1 m.
 *
 * Stepped cutters reserve space in the planning model. Python constructs the final contour.
 *
 * Determinism: every random choice comes from a stream of (masterSeed, floor, localId); a floor's windows and pillars never depend on
 * the slice that shows them. Pure functions; loads in the browser (window.TowerPillarsWindows) and in Node.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const M = isNode ? require('./model.js') : root.TowerModel;
  const C = isNode ? require('./connect.js') : root.TowerConnect;
  const G = isNode ? require('./generate.js') : root.TowerGenerate;

  const MIN = 0.1;                 // m, the thinnest solid anything may emit
  const TIER = 0.104;              // m, the thinnest pillar tier before the 2 mm grid (so a snapped tier is still >= 0.1)
  const GRID = 0.002;              // m, pillar levels sit on this grid so a 1 mm export keeps them glued to the slabs
  const DEG = 180 / Math.PI;
  const r3 = (x) => Math.round(x * 1000) / 1000 + 0;
  const snapTo = (x, step) => Math.round(x / step) * step + 0;
  const strHash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const rngFor = (salt, masterSeed, floor, localId) => G.mulberry32((strHash(['pw', salt, masterSeed, floor, localId].join('|')) ^ 0x9e3779b9) >>> 0);
  const lerp = (rng, [a, b]) => a + rng() * (b - a);
  const weighted = (rng, weights) => {
    const entries = Object.entries(weights).filter(([, w]) => w > 0);
    let x = rng() * entries.reduce((a, [, w]) => a + w, 0);
    for (const [k, w] of entries) { if ((x -= w) < 0) return k; }
    return entries[entries.length - 1][0];
  };

  // ------------------------------------------------------------------ strata
  const STRATUM_RANGES = Object.freeze([['FOUNDATION_CISTERNS', 1, 20], ['INHABITED_GALLERIES', 21, 45], ['WIND_SHAFTS', 46, 70], ['HIGH_VAULTS', 71, 90], ['APEX_SPIRE', 91, 100]]);
  function stratumOfFloor(floor) {
    const s = STRATUM_RANGES.find(([, a, b]) => floor >= a && floor <= b);
    if (!s) throw new RangeError(`Floor ${floor} is outside 1..100`);
    return s[0];
  }

  /**
   * Pillar rules per stratum. radius is the shaft radius R of pillar.py; fourChance is the chance of a four-pillar hall instead of two;
   * flutes the chance of a fluted shaft; water the chance of the eroded "water" state (a cistern foot).
   */
  const PILLAR_RULES = Object.freeze({
    FOUNDATION_CISTERNS: Object.freeze({ radius: [0.5, 0.6], fourChance: 0.9, flutes: 0.1, water: 0.5, note: 'heavy piers, dense' }),
    INHABITED_GALLERIES: Object.freeze({ radius: [0.36, 0.44], fourChance: 0.5, flutes: 0.7, water: 0, note: 'moderate columns' }),
    WIND_SHAFTS: Object.freeze({ radius: [0.3, 0.34], fourChance: 0.2, flutes: 0.9, water: 0, note: 'slender, sparse' }),
    HIGH_VAULTS: Object.freeze({ radius: [0.52, 0.66], fourChance: 0.8, flutes: 0.9, water: 0, note: 'monumental, dense' }),
    APEX_SPIRE: Object.freeze({ radius: [0.3, 0.38], fourChance: 0.45, flutes: 0.6, water: 0, note: 'slim spire columns' }),
  });

  /**
   * Window rules per stratum.
   *   profiles   weights of the four families; w, sill, hj (jamb height) ranges in metres; splay the inner widening per side
   *   density    chance that a facade bay really gets a window; maxPerWall, maxPerRoom caps
   *   traversal  chance that a hall of the floor opens one TRAVERSAL_PORTAL onto an exterior ledge
   */
  /**
   * Window rules per stratum.
   *   profiles   weights of the four families; w, sill, hj (jamb height) ranges in metres; splay the inner widening per side
   *   density    chance that a facade bay really gets a window; maxPerWall, maxPerRoom caps
   *   traversal  chance that a hall of the floor opens one TRAVERSAL_PORTAL onto an exterior ledge
   * Every sill range starts at 1.10 m: a LIGHT_OBSERVATION window needs no bars because nobody can walk or fall through it.
   */
  const WINDOW_RULES = Object.freeze({
    FOUNDATION_CISTERNS: Object.freeze({ profiles: { LANCET: 0.5, RECTANGULAR: 0.3, ROMANESQUE: 0.2 }, w: [0.7, 0.9], sill: [1.3, 1.6], hj: [0.9, 1.2], splay: 0.15, density: 0.7, maxPerWall: 2, maxPerRoom: 5, traversal: 0, minPier: 1.4 }),
    INHABITED_GALLERIES: Object.freeze({ profiles: { ROMANESQUE: 0.45, OJIVAL: 0.35, RECTANGULAR: 0.2 }, w: [1.0, 1.3], sill: [1.1, 1.25], hj: [1.1, 1.5], splay: 0.12, density: 0.85, maxPerWall: 3, maxPerRoom: 7, traversal: 0.4, minPier: 1.1 }),
    WIND_SHAFTS: Object.freeze({ profiles: { LANCET: 0.4, OJIVAL: 0.4, RECTANGULAR: 0.2 }, w: [0.8, 1.0], sill: [1.1, 1.2], hj: [1.1, 1.5], splay: 0, density: 0.75, maxPerWall: 2, maxPerRoom: 6, traversal: 0.25, minPier: 1.5 }),
    HIGH_VAULTS: Object.freeze({ profiles: { OJIVAL: 0.6, LANCET: 0.25, ROMANESQUE: 0.15 }, w: [1.2, 1.5], sill: [1.2, 1.5], hj: [1.2, 1.8], splay: 0.15, density: 0.85, maxPerWall: 3, maxPerRoom: 7, traversal: 0.2, minPier: 1.2 }),
    APEX_SPIRE: Object.freeze({ profiles: { LANCET: 0.6, OJIVAL: 0.3, RECTANGULAR: 0.1 }, w: [0.7, 0.9], sill: [1.1, 1.2], hj: [1.1, 1.5], splay: 0, density: 0.9, maxPerWall: 3, maxPerRoom: 7, traversal: 0.5, minPier: 1.3 }),
  });

  const PROFILE_RATIO = Object.freeze({ RECTANGULAR: 0, ROMANESQUE: 1, OJIVAL: 1.732, LANCET: 2.2 });
  const PROFILE_CHAIN = Object.freeze({
    LANCET: ['LANCET', 'OJIVAL', 'ROMANESQUE', 'RECTANGULAR'], OJIVAL: ['OJIVAL', 'ROMANESQUE', 'RECTANGULAR'],
    ROMANESQUE: ['ROMANESQUE', 'RECTANGULAR'], RECTANGULAR: ['RECTANGULAR'],
  });

  const WIN = Object.freeze({
    endMargin: 0.9,        // m of plain wall kept at each end of a wall (corners, doorways)
    shortWall: 4.0,        // m: a wall shorter than this (a rotunda facet) takes one window, centred, with a smaller margin
    jambMargin: 0.3,       // m of wall that must remain on each side of, and above, a cut
    lintelMin: 0.45,       // m of wall kept above the highest cut
    bandMin: 0.12, insetMin: 0.1, // stepped hole: smallest band height and smallest step per side
    ring: 0.24,            // m, radial depth of the arch ring (voussoirs) and width of the jamb and lintel surround (>= 0.1)
    ringReach: 0.19,       // m, the stepped hole never lies further than this from the true curve, so the ring (0.24) always covers it
    proud: 0.1, sillDepth: 0.16, sillHeight: 0.14,
    revealThick: 0.1,      // m, the splayed reveal slab
    lightSill: 1.1,        // m, a LIGHT_OBSERVATION window never opens lower than this: no bars are needed
    pad: 0.05,             // m, a cutter overshoots the wall faces so no sliver is left
    probeOut: 0.6, probeIn: 0.5,
    traversal: Object.freeze({ width: 1.4, height: 2.2, ledgeDepth: 1.6, ledgeExtra: 1.0, slab: 0.3, guard: 0.15, guardHeight: 1.1, walker: 0.9, maxSill: 0.2 }),
  });

  /**
   * Wall massing (Stage 4 overhaul). A tower wall is 0.5 m of shell; an exterior wall whose outside is clear is thickened outward by `e`
   * to a megalithic 0.7-1.2 m, and carries pilasters (Box piers, relief >= 0.25 m) on the piers of the same bay layout the windows use.
   * All parts are Boxes >= 0.1 m. `e` is drawn per (masterSeed, stratum, room kind), so a stack of floors reads as one facade.
   */
  const MASS = Object.freeze({
    e: Object.freeze({
      FOUNDATION_CISTERNS: [0.5, 0.7], INHABITED_GALLERIES: [0.2, 0.4], WIND_SHAFTS: [0.2, 0.35], HIGH_VAULTS: [0.3, 0.5], APEX_SPIRE: [0.2, 0.3],
    }),
    pilasterWidth: 0.5, relief: 0.3, minPierForPilaster: 0.9,
  });

  // ------------------------------------------------------------------ pillars (pillar.py)
  /**
   * pillarSpec(masterSeed, floor, localId, height, stratumId?) -> the Spec of pillar.py for one pillar slot. `height` is the clear
   * height from the floor top to the ceiling underside; the seed is derived from (masterSeed, floor, localId) only.
   */
  function pillarSpec(masterSeed, floor, localId, height, stratumId) {
    const st = stratumId || stratumOfFloor(floor);
    const rules = PILLAR_RULES[st];
    const rng = rngFor('pillar', masterSeed, floor, localId);
    const flutes = rng() < rules.flutes;
    const water = rng() < rules.water;
    return {
      seed: Math.floor(rng() * 1e9), height, radius: snapTo(lerp(rng, rules.radius), 0.01), radial: flutes ? 24 : 12, max_rings: 16, flutes,
      base: true, capital: true, state: water ? 'water' : 'intact', damage: r3(0.4 + 0.5 * rng()), position: 0.6, angle: 285, stratum: st,
    };
  }

  /** The range checks of pillar.generate. */
  function checkSpec(s) {
    if (!(s.height >= 2 && s.height <= 30 && s.radius >= 0.3 && s.radius <= 2.5 && (s.radial === 12 || s.radial === 24) && s.damage >= 0 && s.damage <= 1)) throw new RangeError('invalid pillar specification');
    if (!['intact', 'water'].includes(s.state)) throw new RangeError(`pillar state ${s.state} breaks the floor-to-ceiling load path and is not used in the tower`);
  }

  /** Merge every shaft band thinner than 0.1 m into its taller neighbour (the neighbour keeps its radius). */
  function mergeThin(tiers) {
    const t = tiers.map((x) => ({ ...x }));
    for (;;) {
      let i = -1;
      let h = Infinity;
      t.forEach((x, k) => { if (x.y1 - x.y0 < TIER - 1e-9 && x.y1 - x.y0 < h) { h = x.y1 - x.y0; i = k; } });
      if (i < 0 || t.length < 2) return t;
      const prev = t[i - 1];
      const next = t[i + 1];
      const into = !prev ? next : !next ? prev : (prev.y1 - prev.y0 >= next.y1 - next.y0 ? prev : next);
      into.y0 = Math.min(into.y0, t[i].y0);
      into.y1 = Math.max(into.y1, t[i].y1);
      t.splice(i, 1);
    }
  }

  /** Split `total` metres between ordered tiers [{ k, w, drop }]: every tier >= TIER, the least important ones (lowest drop) go first when short. */
  function tiersOf(total, list) {
    const use = list.slice();
    while (use.length > 1 && total < use.length * TIER - 1e-9) {
      let i = 0;
      use.forEach((t, j) => { if (t.drop < use[i].drop) i = j; });
      use.splice(i, 1);
    }
    const W = use.reduce((a, t) => a + t.w, 0);
    const spare = total - use.length * TIER;
    return use.map((t) => ({ ...t, h: TIER + (spare * t.w) / W }));
  }

  /**
   * buildPillar(spec) -> { spec, radius, footprint, height, ribs, parts }, parts bottom to top, each
   *   { role: 'pillar_plinth' | 'pillar_shaft' | 'pillar_capital', name, type: 'cylinder' | 'box', r (cylinder radius) | a (box half side),
   *     ox, oz (offset from the pillar axis), yaw, y0, y1 }   y relative to the floor top, every thickness >= 0.1 m.
   * Plinth:  a square socle (1.25 R), a square step (1.10 R) and a torus ring (1.12 R)            [pillar.py: 1.35 / 1.18 / 1.0 R]
   * Shaft:   a core cylinder and, when fluted, 12 vertical rib cylinders: the 12 ridges of its 24 radial vertices, between 12 valleys
   * Capital: an astragal ring (1.06 R), a flared echinus (1.16 R) and a square abacus (1.3 R) whose top is the ceiling underside
   * The levels are on a 2 mm grid; the first y0 is 0 and the last y1 is the height; consecutive stacked parts share a level.
   */
  function buildPillar(s) {
    checkSpec(s);
    const H = snapTo(s.height, GRID);
    const R = s.radius;
    const d = s.damage;
    const bh = s.base ? Math.min(0.75 * R, 0.15 * H) : 0;
    const ch = s.capital ? Math.min(0.65 * R, 0.15 * H) : 0;
    const q = (y) => snapTo(y, GRID);
    const parts = [];
    const count = { pillar_plinth: 0, pillar_shaft: 0, pillar_capital: 0 };
    const add = (role, label, p) => parts.push({ role, name: `${label}${label === 'flute' ? parts.filter((x) => /^flute/.test(x.name)).length : count[role]++}`, ox: 0, oz: 0, yaw: 0, ...p });
    // stack of tiers from y with the given kinds; returns the level reached
    const stack = (role, y, total, list, make) => {
      let at = y;
      const top = q(y + total);
      const ts = tiersOf(top - y, list);
      ts.forEach((t, i) => {
        const y1 = i === ts.length - 1 ? top : q(at + t.h);
        add(role, t.label, { ...make(t.k), y0: at, y1 });
        at = y1;
      });
      return top;
    };
    const lo = bh ? stack('pillar_plinth', 0, bh, [{ k: 'socle', label: 'plinth', w: 0.45, drop: 3 }, { k: 'step', label: 'plinth', w: 0.25, drop: 1 }, { k: 'torus', label: 'plinth', w: 0.3, drop: 2 }],
      (k) => (k === 'socle' ? { type: 'box', a: 1.25 * R } : k === 'step' ? { type: 'box', a: 1.1 * R } : { type: 'cylinder', r: 1.12 * R })) : 0;
    const hi = ch ? q(H - ch) : H;
    const fluted = s.flutes && s.radial === 24;
    const rr = Math.max(0.05, 0.1 * R);      // rib radius (diameter >= 0.1 m); a rib covers the ridge, its inner edge dips into the .88 R valley core
    const coreR = fluted ? 0.88 * R : R;
    let ribFrom = lo;
    if (s.state === 'water') {
      // the foot is eroded: R * .15 * d * exp(-y / (1.8 R)) * .825 off the mean radius; the bands below the ribs carry the mean radius minus that
      const mean = fluted ? 0.94 : 1;
      const edges = [lo, q(lo + 0.8 * R), q(lo + 1.6 * R), hi].filter((y, i, a) => i === 0 || (y > a[i - 1] && y <= hi));
      if (edges[edges.length - 1] !== hi) edges.push(hi);
      let bands = [];
      for (let i = 0; i + 1 < edges.length; i++) {
        const ym = (edges[i] + edges[i + 1]) / 2 - lo;
        bands.push({ y0: edges[i], y1: edges[i + 1], k: mean - 0.15 * d * Math.exp(-ym / (1.8 * R)) * 0.825 });
      }
      bands = mergeThin(bands);
      // from the third band up the shaft is whole again: only there do ribs stand (they would float over an eroded foot)
      bands.forEach((b, i) => {
        const last = i === bands.length - 1;
        add('pillar_shaft', 'shaft', { type: 'cylinder', r: last && fluted ? coreR : r3(R * b.k), y0: b.y0, y1: b.y1 });
      });
      ribFrom = bands.length > 1 ? bands[bands.length - 1].y0 : lo;
      if (bands.length === 1) ribFrom = hi; // a single eroded band keeps its mean radius and no ribs
    } else {
      add('pillar_shaft', 'shaft', { type: 'cylinder', r: coreR, y0: lo, y1: hi });
    }
    let ribs = 0;
    if (fluted && hi - ribFrom >= TIER) {
      const phase = ((s.seed % 360) * Math.PI) / 180;
      ribs = 12;
      for (let i = 0; i < ribs; i++) {
        const t = phase + (Math.PI * 2 * i) / ribs;
        add('pillar_shaft', 'flute', { type: 'cylinder', r: rr, ox: r3((R - rr) * Math.cos(t)), oz: r3((R - rr) * Math.sin(t)), y0: ribFrom, y1: hi });
      }
    }
    if (ch) {
      stack('pillar_capital', hi, H - hi, [{ k: 'astragal', label: 'capital', w: 0.2, drop: 1 }, { k: 'echinus', label: 'capital', w: 0.35, drop: 2 }, { k: 'abacus', label: 'capital', w: 0.45, drop: 3 }],
        (k) => (k === 'abacus' ? { type: 'box', a: 1.3 * R } : k === 'echinus' ? { type: 'cylinder', r: 1.16 * R } : { type: 'cylinder', r: 1.06 * R }));
    }
    const out = parts.map((p) => ({ ...p, ...(p.type === 'box' ? { a: r3(p.a) } : { r: r3(p.r) }) }));
    const reach = (p) => Math.hypot(p.ox, p.oz) + (p.type === 'box' ? p.a * Math.SQRT2 : p.r);
    return { spec: { ...s }, radius: R, footprint: r3(Math.max(...out.map(reach))), height: H, ribs, parts: out };
  }

  /** Smallest horizontal thickness of a pillar part (twice its radius, or its box side). */
  const partThickness = (p) => (p.type === 'box' ? 2 * p.a : 2 * p.r);

  /**
   * Problems of a built pillar placed between a floor top and a ceiling underside: [] when its parts cover them exactly and without a gap.
   * parts: { y0, y1, r? (half the horizontal thickness) } in absolute metres; parts may sit side by side (the flute ribs).
   */
  function verifyPillarParts(parts, floorTop, ceilingY, tol = 0.0015) {
    const problems = [];
    if (!parts.length) return ['pillar has no parts'];
    const sorted = parts.slice().sort((p, q) => p.y0 - q.y0 || q.y1 - p.y1);
    if (Math.abs(sorted[0].y0 - floorTop) > tol) problems.push(`pillar base ${r3(sorted[0].y0)} is not on the floor top ${floorTop}`);
    const top = Math.max(...parts.map((p) => p.y1));
    if (Math.abs(top - ceilingY) > tol) problems.push(`pillar capital top ${r3(top)} is not on the ceiling ${ceilingY}`);
    let covered = sorted[0].y1;
    for (const p of sorted.slice(1)) {
      if (p.y0 > covered + tol) problems.push(`gap of ${r3(p.y0 - covered)} m in the pillar at ${r3(covered)}`);
      covered = Math.max(covered, p.y1);
    }
    for (const p of parts) if (p.y1 - p.y0 < MIN - 1e-9 || (p.r !== undefined && 2 * p.r < MIN - 1e-9)) problems.push(`pillar part ${p.role} is thinner than ${MIN} m`);
    return problems;
  }

  // ------------------------------------------------------------------ window profile (the lab's profile())
  /** The lab's curve of the right half: x = rad cos a - C, y = rad sin a for a in [0, A]. */
  function archCurve(w, ratio, n = 240) {
    const r = w / 2;
    const Cc = (r * (ratio * ratio - 1)) / 2;
    const rad = r + Cc;
    const A = Math.acos(Cc / rad);
    const xs = [];
    const ys = [];
    for (let j = 0; j <= n; j++) { const a = (A * j) / n; xs.push(j === n ? 0 : rad * Math.cos(a) - Cc); ys.push(rad * Math.sin(a)); }
    return { r, Cc, rad, A, rise: r * ratio, xs, ys };
  }

  /**
   * The hole of an arched head: bands [{ y0, y1, half }] from the spring line up (y relative to it), each one rectangular cut that is WIDER
   * than the curve over its height (half = the curve's x at its foot), so the hole always encloses the true opening. Steps are at least 0.1 m
   * per side and bands at least 0.12 m high; no corner of the hole lies further than WIN.ringReach from the curve (the 0.24 m ring covers it).
   * Returns { bands, rise, curve } or null when no such hole exists (the caller falls back to a lower family). Rectangular: no bands.
   */
  function archCuts(w, ratio, riseMax = Infinity) {
    if (!(ratio > 0)) return { bands: [], rise: 0, curve: null };
    const cv = archCurve(w, ratio);
    if (cv.rise > riseMax + 1e-9) return null;
    const xAt = (y) => { // the curve's x at height y (xs falls as ys rises)
      if (y >= cv.rise - 1e-9) return 0;
      let lo = 0; let hi = cv.ys.length - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cv.ys[mid] <= y) lo = mid; else hi = mid; }
      const t = (y - cv.ys[lo]) / (cv.ys[hi] - cv.ys[lo] || 1);
      return cv.xs[lo] + t * (cv.xs[hi] - cv.xs[lo]);
    };
    const dist = (px, py) => { let best = Infinity; for (let i = 0; i < cv.xs.length; i += 2) { const dx = cv.xs[i] - px; const dy = cv.ys[i] - py; const dd = dx * dx + dy * dy; if (dd < best) best = dd; } return Math.sqrt(best); };
    const bands = [];
    let ys = 0;
    for (let guard = 0; guard < 40; guard++) {
      const hs = xAt(ys);
      if (hs < 0.15) return null;
      let pick = null;
      if (ys + WIN.bandMin > cv.rise) { // what is left of the head is lower than a band: one last cut closes it
        if (dist(hs, cv.rise) > WIN.ringReach) return null;
        bands.push({ y0: r3(ys), y1: r3(cv.rise), half: r3(hs) });
        break;
      }
      if (dist(hs, cv.rise) <= WIN.ringReach) pick = { top: cv.rise, final: true }; // the rest of the head in one cut
      else {
        for (let ye = snapTo(ys + WIN.bandMin, 0.01); ye < cv.rise - 1e-9; ye += 0.01) {
          if (dist(hs, ye) > WIN.ringReach) break;
          const next = xAt(ye);
          if (hs - next >= WIN.insetMin && next >= 0.15) pick = { top: ye, final: false };
        }
      }
      if (!pick) return null;
      bands.push({ y0: r3(ys), y1: r3(pick.top), half: r3(hs) });
      if (pick.final) break;
      ys = pick.top;
    }
    if (!bands.length || bands[bands.length - 1].y1 < cv.rise - 1e-3) return null;
    return { bands, rise: cv.rise, curve: cv };
  }

  /**
   * The arch ring: Box voussoirs along the curve, in the plane of the wall. Each one is { cu, cy, len, th, phi } with the centre (u from the
   * window axis, y from the spring line), length along the tangent, radial depth th, and the roll phi (degrees, counter-clockwise from +u) that
   * lays its length along the tangent: its inner face is tangent to the true curve at the middle of its arc, so the ring never intrudes
   * into the opening, and its length reaches the neighbour at the outer face (they overlap along the inner edge, never leave a gap).
   */
  function voussoirsOf(w, ratio, th = WIN.ring) {
    const cv = archCurve(w, ratio, 8);
    const arc = cv.rad * cv.A;
    const k = Math.max(2, Math.ceil(arc / 0.42));
    const dA = cv.A / k;
    const out = [];
    for (const side of [1, -1]) {
      for (let j = 0; j < k; j++) {
        const a = (j + 0.5) * dA;
        const nx = Math.cos(a);
        const ny = Math.sin(a);
        const px = cv.rad * nx - cv.Cc;
        const py = cv.rad * ny;
        out.push({
          cu: side * (px + (nx * th) / 2), cy: py + (ny * th) / 2, len: 2 * (cv.rad + th) * Math.tan(dA / 2) + 0.02, th,
          phi: side * (a * DEG - 90),
        });
      }
    }
    return out;
  }

  /**
   * The facade rule of the lab (v0.8): the number of bays from the length, the end margin and the minimum pier, equal piers between.
   * Returns window centres along the usable length [lo, hi] (metres from the wall centre). A short wall (a rotunda facet) takes one window.
   */
  function facadeBays(lo, hi, w, minPier, cap) {
    const short = hi - lo < WIN.shortWall;
    const pier = short ? Math.min(minPier, 0.4) : minPier;
    const margin = short ? 0.3 : WIN.endMargin;
    const len = hi - lo - 2 * Math.max(0, margin - pier);
    const n = Math.min(short ? 1 : cap, Math.floor((len - pier) / (w + pier)));
    if (n < 1) return [];
    const gap = (len - n * w) / (n + 1);
    const start = lo + Math.max(0, margin - pier);
    return Array.from({ length: n }, (_, i) => snapTo(start + gap * (i + 1) + w * (i + 0.5), 0.05));
  }

  /**
   * Window centres of a wall of the grid tower: the middle of its modules (grid.M wide, counted from the middle of the wall), at most
   * `cap` of them and always symmetric. A module that already holds a doorway is rejected later by WINDOW_WALL_MARGIN.
   */
  function gridBays(lo, hi, M, cap) {
    const n = Math.round((hi - lo) / M);
    const all = Array.from({ length: n }, (_, i) => r3((lo + hi) / 2 + (i - (n - 1) / 2) * M));
    const drop = Math.ceil(Math.max(0, n - cap) / 2);
    return all.slice(drop, n - drop);
  }

  // ------------------------------------------------------------------ wall frames
  /** The frame of a box wall for a given outward normal sign. u axis a, thickness t, usable range [lo, hi] along a (clipped to the room). */
  function frameOf(wall, n, a, t, L, free, face) {
    let lo = -L / 2;
    let hi = L / 2;
    if (free && free.type === 'box') {
      const fex = M.rotateY({ x: 1, y: 0, z: 0 }, free.yaw || 0);
      const fez = M.rotateY({ x: 0, y: 0, z: 1 }, free.yaw || 0);
      const along = Math.abs(a.x * fex.x + a.z * fex.z) * free.sx + Math.abs(a.x * fez.x + a.z * fez.z) * free.sz;
      const uc = a.x * (free.cx - wall.cx) + a.z * (free.cz - wall.cz);
      lo = Math.max(lo, uc - along / 2);
      hi = Math.min(hi, uc + along / 2);
    }
    return {
      wall, n, a, t, thickX: wall.sx <= wall.sz, L, yaw: wall.yaw, outer: { x: wall.cx + n.x * (t / 2), z: wall.cz + n.z * (t / 2) },
      y0: wall.cy - wall.sy / 2, y1: wall.cy + wall.sy / 2, lo, hi, face,
    };
  }

  /** The frame of a box wall: outward normal n, along axis a, thickness t, usable interior range along a. null for anything but a box wall. */
  function wallFrame(space, wall) {
    if (wall.type !== 'box') return null;
    const ex = M.rotateY({ x: 1, y: 0, z: 0 }, wall.yaw);
    const ez = M.rotateY({ x: 0, y: 0, z: 1 }, wall.yaw);
    const thickX = wall.sx <= wall.sz;
    const tAxis = thickX ? ex : ez;
    const aAxis = thickX ? ez : ex;
    const t = thickX ? wall.sx : wall.sz;
    const L = thickX ? wall.sz : wall.sx;
    const free = C.spaceWorld(space).free;
    const s = tAxis.x * (wall.cx - free.cx) + tAxis.z * (wall.cz - free.cz) >= 0 ? 1 : -1;
    return frameOf(wall, { x: tAxis.x * s, z: tAxis.z * s }, { x: aAxis.x, z: aAxis.z }, t, L, free, space.id);
  }

  /** A box in wall coordinates: u along the wall, d inward from the outer face (negative = outside), y up. */
  function boxIn(fr, id, role, u0, u1, d0, d1, y0, y1, extra = {}) {
    const um = (u0 + u1) / 2;
    const dm = (d0 + d1) / 2;
    const along = u1 - u0;
    const depth = d1 - d0;
    return {
      id, role, type: 'box', cx: fr.outer.x + fr.a.x * um - fr.n.x * dm, cy: (y0 + y1) / 2, cz: fr.outer.z + fr.a.z * um - fr.n.z * dm,
      sx: fr.thickX ? depth : along, sy: y1 - y0, sz: fr.thickX ? along : depth, yaw: fr.yaw, ...extra,
    };
  }
  /**
   * A box rolled about the wall normal by phiDeg (counter-clockwise seen from outside, from +u towards +y): `tilt` is a roll about the box's own
   * depth axis (x when the wall is thick in x, else z), applied before the yaw. The sign is taken from the frame so the roll always turns +u
   * towards +y.
   */
  function boxRolled(fr, id, role, cu, cy, len, th, d0, d1, phiDeg, extra = {}) {
    const b = boxIn(fr, id, role, cu - len / 2, cu + len / 2, d0, d1, cy - th / 2, cy + th / 2, extra);
    const depthAxis = M.rotateY(fr.thickX ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 }, fr.yaw);
    // (depth axis x a) . up: +1 when a roll about +depthAxis turns +a towards +y
    const sgn = Math.sign(depthAxis.z * fr.a.x - depthAxis.x * fr.a.z) || 1;
    return { ...b, tilt: { axis: fr.thickX ? 'x' : 'z', deg: r3(sgn * phiDeg) } };
  }
  const uOf = (fr, x, z) => fr.a.x * (x - fr.wall.cx) + fr.a.z * (z - fr.wall.cz);
  /** u range of a world piece of the wall (same axes as the wall). */
  const pieceU = (fr, p) => { const c = uOf(fr, p.cx, p.cz); const h = (fr.thickX ? p.sz : p.sx) / 2; return [c - h, c + h]; };
  const pieceDepth = (fr, p) => (fr.thickX ? p.sx : p.sz);

  // ------------------------------------------------------------------ one window
  /**
   * The cutters, surround, reveals, arch ring and (for a portal) the ledge of a window whose profile is `d`.
   *   d.u centre along the wall, d.w width, d.sill height of the opening above the wall foot, d.hj jamb height, d.bands arch bands, d.splay,
   *   d.ratio profile ratio, d.mode LIGHT_OBSERVATION | TRAVERSAL_PORTAL
   */
  function windowParts(fr, id, d) {
    const t = fr.t;
    const yS = fr.y0 + d.sill;
    const yJ = yS + d.hj;
    const yTop = yJ + (d.bands.length ? d.bands[d.bands.length - 1].y1 : 0);
    const arched = d.bands.length > 0;
    const traversal = d.mode === 'TRAVERSAL_PORTAL';
    const cutters = [];
    const cut = (u, half, y0, y1, dA, dB) => cutters.push(boxIn(fr, `cutter.${id}`, 'passage', u - half, u + half, dA, dB, y0, y1));
    // the straight part; its inner half is widened by the splay, the arch head keeps its width through the whole wall
    if (d.splay > 0) {
      cut(d.u, d.w / 2, yS, yJ, -WIN.pad, t / 2);
      cut(d.u, d.w / 2 + d.splay, yS, yJ, t / 2, t + WIN.pad);
    } else cut(d.u, d.w / 2, yS, yJ, -WIN.pad, t + WIN.pad);
    for (const b of d.bands) cut(d.u, b.half, yJ + b.y0, yJ + b.y1, -WIN.pad, t + WIN.pad);
    // widest cut first: a narrower cut then only ever splits a cell of a wider one, so no cell is left thinner than the step between them
    const widthOf = (c) => (fr.thickX ? c.sz : c.sx);
    cutters.sort((p, q) => widthOf(q) - widthOf(p));
    const solids = [];
    const add = (name, role, u0, u1, d0, d1, y0, y1) => solids.push(boxIn(fr, `${id}.${name}`, role, u0, u1, d0, d1, y0, y1, { window: id }));
    // Low observation openings require a real protective rail.
    if (!traversal && d.sill < WIN.lightSill) {
      add('guard', 'window_guard', d.u - d.w / 2, d.u + d.w / 2,
        0, 0.1, fr.y0 + WIN.lightSill - 0.12, fr.y0 + WIN.lightSill);
    }
    let ledge = null;
    if (traversal) {
      const T = WIN.traversal;
      const lw = d.w + T.ledgeExtra;
      const u0 = d.u - lw / 2;
      const u1 = d.u + lw / 2;
      const top = fr.y0;
      add('ledge', 'window_ledge', u0, u1, -T.ledgeDepth, 0, top - T.slab, top);
      add('guardFront', 'window_guard', u0, u1, -T.ledgeDepth, -T.ledgeDepth + T.guard, top, top + T.guardHeight);
      add('guardL', 'window_guard', u0, u0 + T.guard, -T.ledgeDepth + T.guard, 0, top, top + T.guardHeight);
      add('guardR', 'window_guard', u1 - T.guard, u1, -T.ledgeDepth + T.guard, 0, top, top + T.guardHeight);
      ledge = { depth: T.ledgeDepth, width: lw, top, slab: T.slab, guardHeight: T.guardHeight };
    }
    return { cutters, solids, voussoirs: 0, reveals: 0, ledge, glass: null, yS, yJ, yTop };
  }

  const volume = (box) => ({ ...box, role: 'probe' });

  // ------------------------------------------------------------------ the pass
  /**
   * The profile a wall can take: the requested family, or the nearest lower one whose arch still fits under the ceiling with a jamb of at least
   * 0.8 m. -> { profile, hj, bands } or null.
   */
  function fitProfile(fr, profile, w, sill, hjT) {
    const room = fr.y1 - fr.y0 - sill - WIN.lintelMin;
    for (const p of PROFILE_CHAIN[profile]) {
      const cuts = archCuts(w, PROFILE_RATIO[p]);
      if (!cuts) continue;
      const hj = Math.floor((Math.min(hjT, room - cuts.rise - WIN.ring) + 1e-9) / 0.05) * 0.05;
      if (hj >= 0.8) return { profile: p, hj: r3(hj), bands: cuts.bands };
    }
    return null;
  }

  /**
   * applyWindows(world, ctx): plan and carve the windows of every Stage 4 tower world. ctx = { seed, baseStep, elementBoxes }.
   * Returns null (and changes nothing) when the world is not a tower ("T100:<masterSeed>"). Otherwise it fills `world.windows` through
   * world.addWindow and sets `world.windowPlan` = { masterSeed, windows, audit, stats }. A window is a JSON description:
   *   { id, space, floor, wall, mode, profile, position, normal, openingSize, sillHeight, ... }
   * and every attempt, placed or not, is an AuditRecord (WINDOW_PLACED / WINDOW_REJECTED).
   */
  const rotundaOrNot = (k) => k === 'R';
  function applyWindows(world, ctx = {}) {
    const m = /^T100:(.*)$/.exec(String(ctx.seed || ''));
    if (!m) return null;
    const masterSeed = m[1];
    const plan = { masterSeed, windows: [], masses: [], audit: [], stats: { placed: 0, rejected: 0, byMode: {} } };
    const base = ctx.baseStep || 0;
    const record = (state, d, c, reason, ref) => plan.audit.push({
      stepIndex: base + plan.audit.length + 1, attempt: ref.attempt || 0, state, involvedIds: [d.id, d.wallId], rule: c.rule, measured: c.measured, op: c.op, threshold: c.threshold,
      unit: c.unit, reason, tag: state === 'WINDOW_PLACED' ? null : 'WINDOW_NOT_PLACED', ref: { stage: 'window', ...ref },
    });
    const ok = (rule, measured, op, threshold, unit) => ({ rule, measured: r3(measured), op, threshold, unit });

    const shapes = [...world.allShapes(), ...world.connectors.flatMap((c) => c.passage), ...(ctx.elementBoxes || [])];
    const extras = []; // the parts of the windows placed so far
    const radiusOf = (s) => (s.type === 'box' ? Math.hypot(s.sx / 2, s.sz / 2) : s.r);
    /** The shapes that can reach a wall at all: same height band, within the wall's length plus 4 m (a cheap, conservative filter). */
    const nearWall = (fr) => {
      const cx = fr.wall.cx; const cz = fr.wall.cz; const reach = fr.L / 2 + 4;
      return shapes.filter((s) => {
        const h = (s.type === 'box' ? s.sy : s.h) / 2;
        if (s.cy + h < fr.y0 - 1 || s.cy - h > fr.y1 + 1.5) return false;
        const rr = radiusOf(s) + reach;
        return (s.cx - cx) * (s.cx - cx) + (s.cz - cz) * (s.cz - cz) < rr * rr;
      });
    };
    const pieceMap = new Map(); // host wall id -> its current pieces
    const piecesOf = (sp, hostId) => {
      if (!pieceMap.has(hostId)) pieceMap.set(hostId, world.shapesOf(sp).filter((s) => s.role === 'wall' && (s.id === hostId || s.parent === hostId)));
      return pieceMap.get(hostId);
    };
    const isHost = (s, hostId) => s.id === hostId || s.parent === hostId;
    const hit = (local, box, hostId, pred) => local.concat(extras).filter((s) => !isHost(s, hostId) && (!pred || pred(s)) && C.overlaps(box, s, world.config.collisionTol));

    const ids = [...world.spaces.keys()].sort();
    for (const spaceId of ids) {
      const mm = /^([HWAR])(\d+)$/.exec(spaceId);
      const sp = world.spaces.get(spaceId);
      if (!mm) continue; // a rotunda's facets are boxes turned by 30 degrees: the cutters share the facet's yaw, so they carve it exactly
      const floor = Number(mm[2]);
      const stratum = stratumOfFloor(floor);
      const rules = WINDOW_RULES[stratum];
      const rng = rngFor('window', masterSeed, floor, spaceId);
      const sw = C.spaceWorld(sp);
      const walls = sw.solids.filter((s) => s.role === 'wall').sort((p, q) => (p.id < q.id ? -1 : 1));
      const floorTop = sw.solids.find((s) => s.role === 'floor');
      let count = 0;

      const attempt = (fr, d, kind) => {
        const winId = `${spaceId}.win${count}`;
        const wallId = fr.wall.id;
        const dd = { ...d, id: winId };
        const refBase = { space: spaceId, floor, wall: wallId, mode: d.mode, profile: d.profile, u: d.u, width: d.w, sill: d.sill, kind };
        const reject = (c, why) => {
          plan.stats.rejected++;
          record('WINDOW_REJECTED', { id: winId, wallId }, c, `${d.mode} window on ${wallId} at u=${d.u} rejected: ${why}`, { ...refBase, failed: [c.rule] });
          return false;
        };
        if (dd.hj < 0.8) return reject(ok('WINDOW_ROOM_HEIGHT', dd.hj, '>=', 0.8, 'm'), 'the room is too low for a window of useful height');
        const parts = windowParts(fr, winId, dd);
        // 1. the cut and a margin of wall on every side of it lie inside one piece of the wall (a doorway or a neighbour leaves no sliver)
        const hw = dd.w / 2 + (dd.splay || 0) + WIN.jambMargin;
        const inside = piecesOf(sp, wallId).find((p) => {
          const [a, b] = pieceU(fr, p);
          const yb = p.cy - p.sy / 2;
          const yt = p.cy + p.sy / 2;
          return Math.abs(pieceDepth(fr, p) - fr.t) < 1e-6 && a <= dd.u - hw + 1e-9 && b >= dd.u + hw - 1e-9 && yb <= parts.yS - (dd.sill > 0 ? Math.min(dd.sill, WIN.jambMargin) : 0) + 1e-9 && yt >= parts.yTop + WIN.lintelMin - 1e-9;
        });
        if (!inside) return reject(ok('WINDOW_WALL_MARGIN', 0, '>=', 1, 'piece'), `less than ${WIN.jambMargin} m of intact wall around the cut`);
        // 2. nothing structural sits in the cut, and the inside face is clear
        const own = new Set([spaceId + '.floor', spaceId + '.ceiling']);
        const cutBox = boxIn(fr, 'probe', 'probe', dd.u - dd.w / 2 - (dd.splay || 0), dd.u + dd.w / 2 + (dd.splay || 0), 0, fr.t, parts.yS, parts.yTop);
        const inCut = hit(fr.local, cutBox, wallId, (s) => s.role !== 'free' && !own.has(s.id));
        if (inCut.length) return reject(ok('WINDOW_CUT_CLEAR', inCut.length, '<=', 0, 'solids'), `the cut would run through ${inCut[0].id}`);
        const inBox = boxIn(fr, 'probe', 'probe', dd.u - dd.w / 2 - 0.2, dd.u + dd.w / 2 + 0.2, fr.t, fr.t + WIN.probeIn, parts.yS, parts.yTop);
        const inHit = hit(fr.local, inBox, wallId, (s) => s.role !== 'free' && s.role !== 'floor' && s.role !== 'ceiling' && s.role !== 'wall');
        if (inHit.length) return reject(ok('WINDOW_INSIDE_CLEAR', inHit.length, '<=', 0, 'solids'), `${inHit[0].id} stands against the inside face`);
        // 3. what is outside: open air or an open shaft, never a solid, a room or a connector
        const reach = dd.mode === 'TRAVERSAL_PORTAL' ? WIN.traversal.ledgeDepth + 0.3 : WIN.probeOut;
        // the surround (jambs, lintel or arch ring, sill) stands out of the face: the probe covers it with 0.1 m to spare
        const w2 = dd.w / 2 + (dd.mode === 'TRAVERSAL_PORTAL' ? WIN.traversal.ledgeExtra / 2 + 0.2 : WIN.ring + 0.2);
        const outBox = boxIn(fr, 'probe', 'probe', dd.u - w2, dd.u + w2, -reach, 0, dd.mode === 'TRAVERSAL_PORTAL' ? fr.y0 - WIN.traversal.slab - 0.05 : parts.yS - WIN.sillHeight - 0.1, dd.mode === 'TRAVERSAL_PORTAL' ? fr.y0 + WIN.traversal.guardHeight + 0.2 : parts.yTop + WIN.ring + 0.15);
        const out = hit(fr.local, outBox, wallId);
        const solid = out.filter((s) => s.role !== 'free');
        const rooms = out.filter((s) => s.role === 'free' && s.kind !== 'shaft');
        const shafts = out.filter((s) => s.role === 'free' && s.kind === 'shaft');
        if (solid.length) return reject(ok('WINDOW_OUTSIDE_FREE', solid.length, '<=', 0, 'solids'), `${solid[0].id} stands outside the opening`);
        if (rooms.length) return reject(ok('WINDOW_OUTSIDE_FREE', rooms.length, '<=', 0, 'rooms'), `the opening would look into ${rooms[0].id}`);
        if (dd.mode === 'TRAVERSAL_PORTAL' && shafts.length) return reject(ok('WINDOW_OUTSIDE_EXTERIOR', shafts.length, '<=', 0, 'shafts'), 'a portal needs open air for its ledge, not a shaft');
        // 4. carve: the pieces of the wall minus the cutters, none thinner than 0.1 m
        let pieces = piecesOf(sp, wallId);
        for (const cutter of parts.cutters) pieces = pieces.flatMap((p) => C.subtractBox(p, cutter));
        const thin = pieces.filter((p) => Math.min(p.sx, p.sy, p.sz) < MIN - 1e-9);
        if (thin.length) return reject(ok('WINDOW_MIN_PIECE', Math.min(...thin.map((p) => Math.min(p.sx, p.sy, p.sz))), '>=', MIN, 'm'), 'the cut would leave a wall piece thinner than 0.1 m');
        const bad = parts.solids.filter((s) => (s.type === 'box' ? Math.min(s.sx, s.sy, s.sz) : Math.min(2 * s.r, s.h)) < MIN - 1e-9);
        if (bad.length) return reject(ok('WINDOW_MIN_THICKNESS', 0, '>=', MIN, 'm'), `${bad[0].id} is thinner than 0.1 m`);
        pieces = pieces.map((p, i) => ({ ...p, id: `${wallId}~${i}`, parent: wallId }));
        // 5. the verified description
        // only the shafts of the window's own floor name its outlook: a rope chimney of a floor below may reach up here, but a slice
        // that does not hold that floor does not hold its chimney, and a floor must read the same in every slice
        const ownShaft = shafts.some((x) => x.id === `WELL.void.${floor}` || x.id === `CHIMNEY.A${floor}`);
        const desc = describeWindow(fr, dd, parts, floor, stratum, ownShaft ? 'SHAFT' : 'EXTERIOR', floorTop);
        const problems = checkWindow(desc, parts.solids, floorTop, fr);
        if (problems.length) return reject(ok(problems[0].rule, 0, '>=', 1, ''), problems[0].reason);
        pieceMap.set(wallId, pieces);
        extras.push(...parts.solids.filter((x) => !x.tilt)); // a rolled voussoir lies in the wall face; the plain parts are what a later probe can meet
        world.addWindow({ id: winId, space: spaceId, mode: dd.mode, solids: parts.solids, carved: [{ id: wallId, pieces }], desc, cutters: parts.cutters });
        plan.windows.push(desc);
        plan.stats.placed++;
        plan.stats.byMode[dd.mode] = (plan.stats.byMode[dd.mode] || 0) + 1;
        record('WINDOW_PLACED', { id: winId, wallId }, ok('WINDOW_RULES', 0, '<=', 0, 'rules failed'),
          `${dd.mode} ${dd.profile} window ${winId} on ${wallId}: sill ${r3(dd.sill)} m, ${r3(dd.w)} m wide, opens onto ${desc.outside === 'SHAFT' ? 'an open shaft' : 'open air'}.`, { ...refBase, failed: [] });
        count++;
        return true;
      };

      const frames = walls.map((w) => wallFrame(sp, w)).filter(Boolean);
      for (const fr of frames) fr.local = nearWall(fr);
      const H = frames.length ? frames[0].y1 - frames[0].y0 : 0;
      // --- the TRAVERSAL_PORTAL of the floor: one hall wall opens onto an exterior ledge
      if (mm[1] === 'H' && rng() < rules.traversal && H >= WIN.traversal.height + 0.5) {
        // only the long (+Z / -Z) faces of a hall: a ledge reaches 1.9 m out, and on the -X face that is where the alcove piers of the floors
        // above stand (a pier belongs to the floor that owns it, so it is not in every slice window). The +-Z faces keep 3 m clear of any
        // foreign structure (wings start 7 m out), so a portal never depends on which slice is being built.
        const fr0 = frames.find((f) => Math.abs(f.n.z) > 0.5);
        const order = frames.filter((f) => Math.abs(f.n.z) > 0.5).map((f) => ({ f, k: rng() })).sort((p, q) => p.k - q.k).map((x) => x.f);
        const spots = ctx.grid ? gridBays(fr0.lo, fr0.hi, ctx.grid.M, 99) : [0, -2.5, 2.5, -4, 4];
        const T = WIN.traversal;
        let done = false;
        for (const fr of order) {
          for (const u0 of spots) {
            if (done) break;
            const u = snapTo(Math.max(fr.lo + 1.2, Math.min(fr.hi - 1.2, fr.lo / 2 + fr.hi / 2 + u0)), 0.05);
            const ratio = weighted(rng, { RECTANGULAR: 0.4, ROMANESQUE: 0.3, OJIVAL: 0.3 });
            const cuts = archCuts(T.width, PROFILE_RATIO[ratio], Math.max(0, H - WIN.lintelMin - T.height - WIN.ring));
            const bands = cuts ? cuts.bands : [];
            const d = { mode: 'TRAVERSAL_PORTAL', profile: bands.length ? ratio : 'RECTANGULAR', ratio: bands.length ? PROFILE_RATIO[ratio] : 0, u, w: T.width, sill: 0.2, hj: T.height, bands, splay: 0 };
            done = attempt(fr, d, 'portal');
          }
          if (done) break;
        }
      }
      // A single deterministic template per ring keeps spring and header rows coherent.
      const tier = floor <= 15 ? 'defensive' : floor <= 60 ? 'residential' : 'monumental';
      const rotunda = mm[1] === 'R';
      for (const fr of frames) {
        if (count >= rules.maxPerRoom) break;
        if (rotunda && Number(fr.wall.id.match(/\d+$/)[0]) % 2) continue;
        if (plan.windows.some(w => w.wall === fr.wall.id && w.mode === 'TRAVERSAL_PORTAL')) continue;
        const draw = rngFor('opening', masterSeed, floor, rotunda ? spaceId : fr.wall.id);
        if (tier === 'residential' && mm[1] === 'W' && draw() < 0.55) continue;
        const high = tier === 'monumental';
        const low = tier === 'defensive';
        const profile = low ? 'RECTANGULAR' : high ? (draw() < 0.5 ? 'OJIVAL' : 'LANCET')
          : (draw() < 0.6 ? 'ROMANESQUE' : 'RECTANGULAR');
        const onGrid = Boolean(ctx.grid) && !rotunda;
        const step = (x, q) => (ctx.grid ? r3(snapTo(x, q)) : x); // the grid tower draws its windows from a short list of sizes
        const w = step(r3(lerp(draw, low ? [0.38, 0.5] : high ? [0.7, 1.05] : [0.85, 1.15])), low || high ? 0.25 : 0.5);
        const sill = low ? 1.6 : high ? 0.55 : 0.95;
        const room = H - sill - WIN.lintelMin;
        let height = Math.min(room, high ? step(lerp(draw, [2.8, 3.6]), 0.4) : low ? 1.2 : 1.85);
        // Keep the spring row out of the 2.60 m doorway's trim band.
        const spring = sill + height - w * PROFILE_RATIO[profile] / 2;
        if (high && spring > 2.53 && spring < 2.85) height -= spring - 2.53;
        if (high && height < 2.8) continue;
        const ratio = PROFILE_RATIO[profile];
        const cuts = archCuts(w, ratio);
        if (!cuts || height - cuts.rise < 0.8) continue;
        const bays = onGrid ? gridBays(fr.lo, fr.hi, ctx.grid.M, high ? 4 : rules.maxPerWall) : facadeBays(fr.lo, fr.hi, w, rules.minPier, high ? 3 : rules.maxPerWall);
        if (draw() >= rules.density) continue;
        for (const u of bays) {
          if (count >= rules.maxPerRoom) break;
          attempt(fr, { mode: 'LIGHT_OBSERVATION', profile, ratio, u, w, sill,
            hj: height - cuts.rise, bands: cuts.bands, splay: 0 }, 'facade');
        }
      }
    }
    plan.windows.sort((p, q) => (p.id < q.id ? -1 : 1));
    world.windowPlan = plan;
    return plan;
  }

  /** JSON description of an accepted window. position is the centre of the opening's foot on the outer face; normal points outward. */
  function describeWindow(fr, d, parts, floor, stratum, outside, floorTopShape) {
    const floorTop = floorTopShape ? C.yRange(floorTopShape)[1] : fr.y0;
    const px = fr.outer.x + fr.a.x * d.u;
    const pz = fr.outer.z + fr.a.z * d.u;
    const height = parts.yTop - parts.yS;
    return {
      id: d.id, space: fr.face, floor, stratum, wall: fr.wall.id, mode: d.mode, profile: d.profile, outside,
      position: { x: r3(px), y: r3(parts.yS), z: r3(pz) }, normal: { x: r3(fr.n.x), y: 0, z: r3(fr.n.z) },
      openingSize: { width: r3(d.w), height: r3(height) },
      sillHeight: r3(parts.yS - floorTop), jambHeight: r3(d.hj), archRise: r3(parts.yTop - parts.yJ), archSteps: d.bands.length, splay: d.splay,
      voussoirs: parts.voussoirs, reveals: parts.reveals,
      yawDeg: r3(fr.yaw), u: d.u, thickness: r3(fr.t), floorTop: r3(floorTop),
      ledge: parts.ledge ? { depth: parts.ledge.depth, width: r3(parts.ledge.width), topY: r3(parts.ledge.top), guardHeight: parts.ledge.guardHeight } : null,
      tags: d.mode === 'TRAVERSAL_PORTAL' ? ['EXIT_EXTERIOR_LEDGE'] : [],
      glass: parts.glass ? { cx: r3(parts.glass.cx), cy: r3(parts.glass.cy), cz: r3(parts.glass.cz), sx: r3(parts.glass.sx), sy: r3(parts.glass.sy), sz: r3(parts.glass.sz), yaw: parts.glass.yaw } : null,
      parts: parts.solids.map((s) => s.id),
    };
  }

  /** The rule checks every window must pass at placement: [{ rule, reason }], empty when fine. */
  function checkWindow(desc, solids, floorTop, fr) {
    const out = [];
    const fail = (rule, reason) => out.push({ rule, reason });
    if (desc.mode === 'LIGHT_OBSERVATION') {
      if (desc.sillHeight < WIN.lightSill && !solids.some(s => s.role === 'window_guard')) fail('LIGHT_NO_FALL', 'missing rail');
    } else {
      const T = WIN.traversal;
      if (desc.sillHeight > T.maxSill + 1e-9) fail('BIDIRECTIONAL_RETURN', `the portal sill is ${desc.sillHeight} m above the floor`);
      if (desc.openingSize.width < 0.9 || desc.jambHeight < T.height - 1e-9) fail('BIDIRECTIONAL_RETURN', 'the portal is smaller than a walkable doorway');
      if (!desc.ledge) fail('BIDIRECTIONAL_RETURN', 'the portal has no ledge to walk onto');
    }
    return out;
  }

  /**
   * verifyWindows(world) re-derives every guarantee from the finished world and returns problem strings ([] = sound):
   *   - every carved wall piece and every window solid is at least 0.1 m thick; every window sits in a real hole (no wall piece in its cut)
   *   - LIGHT_OBSERVATION: the sill is >= 1.0 m above the floor, or the measured bar gaps are < 0.45 m
   *   - TRAVERSAL_PORTAL (BIDIRECTIONAL_RETURN): flush sill, ledge top at the room floor top, guards >= 1.0 m on every open side, a 0.9 m wide
   *     walker passes in and out through the opening with nothing in the way
   */
  function verifyWindows(world, filter) {
    const problems = [];
    const plan = world.windowPlan;
    if (!plan) return problems;
    const tol = world.config.collisionTol;
    for (const win of world.windows) {
      const d = win.desc;
      if (filter && !filter(d)) continue;
      const sp = world.spaces.get(win.space);
      const sw = C.spaceWorld(sp);
      const room = sw.solids.find((s) => s.id === `${win.space}.floor`);
      const floorTop = C.yRange(room)[1];
      const tag = `${d.id}`;
      const pieces = world.shapesOf(sp).filter((s) => s.role === 'wall' && (s.id === d.wall || s.parent === d.wall));
      for (const p of pieces) if (Math.min(p.sx, p.sy, p.sz) < MIN - 1e-9) problems.push(`WINDOW_MIN_PIECE: ${tag}: wall piece ${p.id} is ${r3(Math.min(p.sx, p.sy, p.sz))} m thick`);
      for (const s of win.solids) if ((s.type === 'box' ? Math.min(s.sx, s.sy, s.sz) : Math.min(2 * s.r, s.h)) < MIN - 1e-9) problems.push(`WINDOW_MIN_THICKNESS: ${s.id} is thinner than 0.1 m`);
      // the hole is real: a core of every cutter is free of every wall piece
      for (const c of win.cutters) {
        const core = { ...c, sx: c.sx - 0.004, sy: c.sy - 0.004, sz: c.sz - 0.004 };
        const clogged = pieces.filter((p) => C.overlaps(core, p, tol));
        if (clogged.length) { problems.push(`WINDOW_CARVE: ${tag}: wall piece ${clogged[0].id} still fills the opening`); break; }
      }
      if (Math.abs(d.floorTop - r3(floorTop)) > 0.0015) problems.push(`WINDOW_FLOOR: ${tag}: floor top ${d.floorTop} differs from the room floor ${r3(floorTop)}`);
      if (d.mode === 'LIGHT_OBSERVATION') {
        if (d.sillHeight < WIN.lightSill && !win.solids.some(s => s.role === 'window_guard')) problems.push('LIGHT_NO_FALL: ' + tag);
        if (win.solids.some((x) => x.role === 'window_mullion')) problems.push(`LIGHT_CLEAN_OPENING: ${tag}: a bar stands in a light window`);
      } else {
        if (d.sillHeight > WIN.traversal.maxSill + 1e-9 || d.sillHeight < -1e-9) problems.push(`BIDIRECTIONAL_RETURN: ${tag}: sill ${d.sillHeight} m exceeds the step allowance`);
        if (d.openingSize.width < 0.9 || d.openingSize.height < 2.2) problems.push(`BIDIRECTIONAL_RETURN: ${tag}: opening ${d.openingSize.width} x ${d.openingSize.height} m is too small to walk`);
        const ledge = win.solids.find((s) => s.role === 'window_ledge');
        const guards = win.solids.filter((s) => s.role === 'window_guard');
        if (!ledge) { problems.push(`BIDIRECTIONAL_RETURN: ${tag}: no ledge`); continue; }
        if (Math.abs(ledge.cy + ledge.sy / 2 - floorTop) > 0.0015) problems.push(`BIDIRECTIONAL_RETURN: ${tag}: ledge top ${r3(ledge.cy + ledge.sy / 2)} m is not the floor top ${r3(floorTop)} m`);
        if (guards.length < 3 || guards.some((g) => g.sy < 1.0 - 1e-9)) problems.push(`BIDIRECTIONAL_RETURN: ${tag}: the ledge needs three solid guards of at least 1.0 m`);
        // a walker 0.9 m wide and 1.8 m tall goes from 1.5 m inside the room to the middle of the ledge: it meets no solid of the world
        const n = d.normal;
        const from = { x: d.position.x - n.x * (d.thickness + 1.5), z: d.position.z - n.z * (d.thickness + 1.5) };
        const to = { x: d.position.x + n.x * (WIN.traversal.ledgeDepth - WIN.traversal.guard - 0.45), z: d.position.z + n.z * (WIN.traversal.ledgeDepth - WIN.traversal.guard - 0.45) };
        const len = Math.hypot(to.x - from.x, to.z - from.z);
        const walker = { id: 'walker', role: 'probe', type: 'box', cx: (from.x + to.x) / 2, cy: floorTop + d.sillHeight + 0.9, cz: (from.z + to.z) / 2, sx: Math.abs(n.x) > 0.5 ? len : WIN.traversal.walker, sy: 1.8, sz: Math.abs(n.x) > 0.5 ? WIN.traversal.walker : len, yaw: 0 };
        const blockers = world.allShapes({ includeFree: false }).filter((s) => !['free', 'zone', 'probe', 'passage'].includes(s.role) && C.overlaps(walker, s, tol));
        if (blockers.length) problems.push(`BIDIRECTIONAL_RETURN: ${tag}: a walker meets ${blockers[0].id} between the room and the ledge`);
      }
    }
    return problems;
  }

  // ------------------------------------------------------------------ the showcase
  /**
   * buildShowcase() -> { shapes, glass, labels, windows, pillars, bounds }: a lit masonry wall with the four window families, carved by the same
   * windowParts and subtractBox the tower uses, and four pillar variants in front of it (fluted, plain stepped base, eroded cistern foot, tall
   * vault pillar). Every shape is a Box or Cylinder >= 0.1 m; for the viewer's "Pillars & Windows Showcase" and for the tests.
   * Shapes carry `layer` ('wall' | 'floor' | 'window' | 'pillar') and, for pillar parts, kind = their role.
   */
  function buildShowcase() {
    const shapes = [];
    const glass = [];
    const labels = [];
    const windows = [];
    const pillars = [];
    const assets = { pillars: [], windows: [], structures: [] }; // the same documents a tower export carries, for the resolved .obj meshes
    const wallOpenings = [];
    const T = 0.25;
    const HW = 5.6;
    const wall = { id: 'SHOW.wall', role: 'wall', type: 'box', cx: 0, cy: HW / 2, cz: -4, sx: 21, sy: HW, sz: T, yaw: 0 };
    const fr = frameOf(wall, { x: 0, z: 1 }, { x: 1, z: 0 }, T, 21, null, 'SHOW');
    shapes.push({ id: 'SHOW.floor', role: 'floor', type: 'box', cx: 0, cy: -0.15, cz: 0.5, sx: 25, sy: 0.3, sz: 15, yaw: 0, layer: 'floor' });
    const families = [['RECTANGULAR', -7.5, 1.9], ['ROMANESQUE', -2.5, 1.5], ['OJIVAL', 2.5, 1.25], ['LANCET', 7.5, 1.05]];
    let pieces = [wall];
    const solids = [];
    families.forEach(([name, u, hj], i) => {
      const cuts = archCuts(1.2, PROFILE_RATIO[name]);
      const d = { id: `SHOW.win${i}`, mode: 'LIGHT_OBSERVATION', profile: name, ratio: PROFILE_RATIO[name], u, w: 1.2, sill: 1.1, hj, bands: cuts.bands, splay: 0 };
      const parts = windowParts(fr, d.id, d);
      for (const c of parts.cutters) pieces = pieces.flatMap((p) => C.subtractBox(p, c));
      solids.push(...parts.solids);
      if (parts.glass) glass.push({ ...parts.glass, layer: 'window' });
      assets.windows.push({
        id: d.id, floor: 0, world_position: [u, r3(parts.yS), r3(fr.outer.z)], yaw: 0, width: d.w, height: r3(parts.yTop - parts.yS), depth: r3(T + WINDOW_EMBED), family: name.toLowerCase(),
        spec: windowSpec({ profile: name, width: d.w, height: parts.yTop - parts.yS, thickness: T, splay: d.splay, voussoirs: parts.voussoirs, mode: d.mode }),
      });
      wallOpenings.push({ kind: 'window', u, y: r3(parts.yS), width: d.w, height: assets.windows[i].height, profile: name.toLowerCase(), arch_segments: 6 });
      windows.push({ id: d.id, profile: name, voussoirs: parts.voussoirs, reveals: parts.reveals, archSteps: cuts.bands.length, sillHeight: 1.1, openingHeight: parts.yTop - parts.yS });
      labels.push({ text: name, x: u, y: parts.yTop + 0.9, z: -3.2, layer: 'window' });
    });
    pieces.forEach((p, i) => shapes.push({ ...p, id: `SHOW.wall~${i}`, layer: 'wall' }));
    // the backdrop wall as one topological mesh (structure_engine.py): a real hole of the exact outer silhouette of every window instead of stepped boxes
    assets.structures.push({
      id: 'SHOW.wall', floor: 0, kind: 'wall', space: 'SHOW', world_position: [0, 0, r3(fr.outer.z)], yaw: 0,
      spec: { seed: 0, form: 'flat', length: 21, height: HW, thickness: T, radius: 0, theta_start: 0, theta_end: 0, openings: wallOpenings, relief: 0.012, state: 'intact' },
      replaces: pieces.map((p, i) => `SHOW.wall~${i}`), windows: assets.windows.map((w) => w.id),
    });
    for (const x of solids) shapes.push({ ...x, layer: 'window' });
    const variants = [
      ['fluted', -6, { height: 4.2, radius: 0.55, flutes: true, state: 'intact' }],
      ['stepped base', -2, { height: 3.6, radius: 0.45, flutes: false, state: 'intact' }],
      ['eroded foot', 2, { height: 3.6, radius: 0.55, flutes: true, state: 'water' }],
      ['tall vault', 6.2, { height: 7.5, radius: 0.7, flutes: true, state: 'intact' }],
    ];
    variants.forEach(([name, x, v], i) => {
      const built = buildPillar({ seed: 11 + i, radial: v.flutes ? 24 : 12, max_rings: 16, base: true, capital: true, damage: 0.8, position: 0.6, angle: 285, ...v });
      const z = 1.6;
      const pspec = { seed: 11 + i, height: v.height, radius: v.radius, radial: v.flutes ? 24 : 12, max_rings: 16, flutes: v.flutes, base: true, capital: true, state: v.state, damage: 0.8, position: 0.6, angle: 285 };
      assets.pillars.push({ id: `SHOW.pillar${i}`, floor: 0, world_position: [x, 0, z], yaw: 0, radius: v.radius, height: v.height, spec: pspec });
      pillars.push({ id: `SHOW.pillar${i}`, name, parts: built.parts.length, ribs: built.ribs, footprint: built.footprint, height: built.height });
      for (const part of built.parts) {
        const id = `SHOW.pillar${i}.${part.name}`;
        const y0 = part.y0;
        const base = { id, role: 'prop', kind: part.role, layer: 'pillar' };
        shapes.push(part.type === 'box'
          ? { ...base, type: 'box', cx: x + part.ox, cy: y0 + (part.y1 - y0) / 2, cz: z + part.oz, sx: 2 * part.a, sy: part.y1 - y0, sz: 2 * part.a, yaw: 0 }
          : { ...base, type: 'cylinder', cx: x + part.ox, cy: y0 + (part.y1 - y0) / 2, cz: z + part.oz, r: part.r, h: part.y1 - y0, yaw: 0 });
      }
      labels.push({ text: name, x, y: Math.min(built.height, 5) + 0.7, z, layer: 'pillar' });
    });
    return { shapes, glass, labels, windows, pillars, assets, bounds: { min: { x: -12.5, y: 0, z: -4.3 }, max: { x: 12.5, y: 7.5, z: 8 } } };
  }

  const WINDOW_EMBED = 0;
  function windowSpec(w) {
    return { family: w.profile.toLowerCase(), width: r3(w.width), height: r3(w.height), arch_segments: 6 };
  }

  const api = {
    MIN, WIN, MASS, STRATUM_RANGES, PILLAR_RULES, WINDOW_RULES, PROFILE_RATIO, stratumOfFloor,
    pillarSpec, buildPillar, partThickness, verifyPillarParts, archCurve, archCuts, voussoirsOf, facadeBays, applyWindows, verifyWindows, wallFrame,
    boxIn, boxRolled, windowParts, frameOf, fitProfile, buildShowcase, windowSpec, WINDOW_EMBED,
  };
  if (isNode) module.exports = api;
  else root.TowerPillarsWindows = api;
})(typeof window !== 'undefined' ? window : globalThis);

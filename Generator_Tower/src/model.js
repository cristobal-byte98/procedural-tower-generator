/*
 * Task 1 data model. Pure functions, no rendering, no dependencies.
 * Loads in the browser (window.TowerModel) and in Node (require).
 *
 * Units: meters and degrees. Y is up.
 * Space local frame: origin = center of the walkable floor surface.
 * Yaw rotates about +Y (same convention as three.js rotation.y).
 */
(function (root) {
  'use strict';

  const RULES = Object.freeze({
    snapXZ: 0.25,               // m, placement lattice for space origins
    snapY: 0.25,                // m
    snapYawDeg: 15,             // deg
    minShellThickness: 0.2,     // m, any floor / wall / ceiling solid
    cylinderSegments: 12,       // boxes forming a cylindrical space wall
    minOpeningWidth: 0.9,       // m
    minOpeningHeight: 2.0,      // m
    minBackingThickness: 0.2,   // m, wall behind a connection point
    minJamb: 0.3,               // m, wall left beside an opening
    minLintel: 0.2,             // m, wall left above an opening
    contactTolerance: 0.01,     // m, max gap that still counts as touching
    bearingMinCoverage: 0.6,    // fraction of floor underside resting on mass
    bearingMaxReach: 3.0,       // m
    cantileverMinCoverage: 0.35,
    cantileverMaxReach: 3.0,    // m, farthest floor point from bearing mass
    anchorMinContactRatio: 0.5, // fraction of the floor side touching the wall
    anchorMaxProjection: 4.0,   // m, floor extent measured out from the wall
  });

  const EPS = 1e-6;
  const rad = (d) => (d * Math.PI) / 180;
  const v = (x, y, z) => ({ x, y, z });
  const round = (n, d = 3) => {
    const r = Math.round(n * 10 ** d) / 10 ** d;
    return r === 0 ? 0 : r;
  };
  const roundVec = (p) => v(round(p.x), round(p.y), round(p.z));

  function rotateY(p, yawDeg) {
    const c = Math.cos(rad(yawDeg));
    const s = Math.sin(rad(yawDeg));
    return v(p.x * c + p.z * s, p.y, -p.x * s + p.z * c);
  }

  function toWorld(space, local) {
    const r = rotateY(local, space.yawDeg);
    return v(r.x + space.position.x, r.y + space.position.y, r.z + space.position.z);
  }

  function check(rule, measured, op, threshold, unit) {
    let pass;
    if (op === '>=') pass = measured >= threshold - EPS;
    else if (op === '<=') pass = measured <= threshold + EPS;
    else pass = measured === threshold;
    return {
      rule,
      measured: typeof measured === 'number' ? round(measured) : measured,
      op,
      threshold,
      unit,
      pass,
    };
  }

  // ---------------------------------------------------------------- primitives

  function box(id, role, center, size, yawDeg = 0) {
    return { id, role, type: 'box', center, size, yawDeg };
  }

  function cylinder(id, role, center, radius, height) {
    return { id, role, type: 'cylinder', center, radius, height, yawDeg: 0 };
  }

  // ---------------------------------------------------------------- shell

  /** Outer radius of the floor/ceiling discs: reaches the wall ring's corners. */
  function ringOuterRadius(def, rules) {
    return (def.interior.radius + def.shell.wall) / Math.cos(Math.PI / rules.cylinderSegments);
  }

  /** Width of one wall segment's inner face between adjacent segments. */
  function segmentInnerWidth(radius, rules) {
    return 2 * radius * Math.tan(Math.PI / rules.cylinderSegments);
  }

  function buildBoxShell(def) {
    const { width: W, depth: D, height: H } = def.interior;
    const { wall: t, floor: tf, ceiling: tc } = def.shell;
    const id = def.id;
    const outer = (thickness) => v(W + 2 * t, thickness, D + 2 * t);
    return [
      box(`${id}.floor`, 'floor', v(0, -tf / 2, 0), outer(tf)),
      box(`${id}.wall+X`, 'wall', v(W / 2 + t / 2, H / 2, 0), v(t, H, D + 2 * t)),
      box(`${id}.wall-X`, 'wall', v(-W / 2 - t / 2, H / 2, 0), v(t, H, D + 2 * t)),
      box(`${id}.wall+Z`, 'wall', v(0, H / 2, D / 2 + t / 2), v(W, H, t)),
      box(`${id}.wall-Z`, 'wall', v(0, H / 2, -D / 2 - t / 2), v(W, H, t)),
      box(`${id}.ceiling`, 'ceiling', v(0, H + tc / 2, 0), outer(tc)),
    ];
  }

  function buildCylinderShell(def, rules) {
    const { radius: r, height: H } = def.interior;
    const { wall: t, floor: tf, ceiling: tc } = def.shell;
    const n = rules.cylinderSegments;
    const R = ringOuterRadius(def, rules);
    const length = segmentInnerWidth(r + t, rules);
    const solids = [cylinder(`${def.id}.floor`, 'floor', v(0, -tf / 2, 0), R, tf)];
    for (let i = 0; i < n; i++) {
      const az = (360 / n) * i;
      // Segment local +X points radially outward. Inner face is tangent to r,
      // so no segment can enter the free cylinder.
      const c = rotateY(v(r + t / 2, H / 2, 0), az);
      solids.push(box(`${def.id}.wall${i}`, 'wall', c, v(t, H, length), az));
    }
    solids.push(cylinder(`${def.id}.ceiling`, 'ceiling', v(0, H + tc / 2, 0), R, tc));
    return solids;
  }

  // ---------------------------------------------------------------- footprints (XZ)

  function rectCorners(cx, cz, sx, sz, yawDeg) {
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
      const p = rotateY(v((a * sx) / 2, 0, (b * sz) / 2), yawDeg);
      return [cx + p.x, cz + p.z];
    });
  }

  /** Separating-axis test for two convex polygons; touching is not overlapping. */
  function polygonsOverlap(a, b) {
    for (const poly of [a, b]) {
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i];
        const q = poly[(i + 1) % poly.length];
        const ax = q[1] - p[1];
        const az = p[0] - q[0];
        const len = Math.hypot(ax, az);
        const proj = (pts) => pts.map((s) => (s[0] * ax + s[1] * az) / len);
        const pa = proj(a);
        const pb = proj(b);
        if (Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb)) <= EPS) {
          return false;
        }
      }
    }
    return true;
  }

  /** Does a shell solid enter the free interior volume? */
  function solidIntrudes(def, solid) {
    const H = def.interior.height;
    const sy = solid.type === 'box' ? solid.size.y : solid.height;
    const y0 = solid.center.y - sy / 2;
    const y1 = solid.center.y + sy / 2;
    if (Math.min(y1, H) - Math.max(y0, 0) <= EPS) return false;

    if (solid.type === 'cylinder') return true; // shell cylinders are only floor/ceiling

    const { x, z } = solid.center;
    if (def.shape === 'box') {
      return polygonsOverlap(
        rectCorners(x, z, solid.size.x, solid.size.z, solid.yawDeg),
        rectCorners(0, 0, def.interior.width, def.interior.depth, 0),
      );
    }
    // Closest point of the box to the cylinder axis.
    const q = rotateY(v(-x, 0, -z), -solid.yawDeg);
    const dx = Math.max(Math.abs(q.x) - solid.size.x / 2, 0);
    const dz = Math.max(Math.abs(q.z) - solid.size.z / 2, 0);
    return Math.hypot(dx, dz) < def.interior.radius - EPS;
  }

  // ---------------------------------------------------------------- support

  function floorFootprint(def, rules) {
    if (def.shape === 'box') {
      return {
        type: 'rect',
        hx: def.interior.width / 2 + def.shell.wall,
        hz: def.interior.depth / 2 + def.shell.wall,
      };
    }
    return { type: 'circle', r: ringOuterRadius(def, rules) };
  }

  function distanceToMass(x, z, m) {
    if (m.type === 'cylinder') {
      return Math.max(Math.hypot(x - m.center.x, z - m.center.z) - m.radius, 0);
    }
    let dx = x - m.center.x;
    let dz = z - m.center.z;
    if (m.yawDeg) { // masses taken from other (rotated) spaces; yaw 0 keeps the Stage 1 numbers exactly
      const q = rotateY(v(dx, 0, dz), -m.yawDeg);
      dx = q.x;
      dz = q.z;
    }
    return Math.hypot(
      Math.max(Math.abs(dx) - m.size.x / 2, 0),
      Math.max(Math.abs(dz) - m.size.z / 2, 0),
    );
  }

  /** Area samples (for coverage) and rim samples (for reach) of the floor underside. Memoised: the arrays depend on the footprint only. */
  const footprintSamples = new Map();
  function sampleFootprint(fp) {
    const key = fp.type === 'rect' ? `r${fp.hx}|${fp.hz}` : `c${fp.r}`;
    const hit = footprintSamples.get(key);
    if (hit) return hit;
    const N = 200;
    const area = [];
    const rim = [];
    const hx = fp.type === 'rect' ? fp.hx : fp.r;
    const hz = fp.type === 'rect' ? fp.hz : fp.r;
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const x = -hx + ((i + 0.5) * 2 * hx) / N;
        const z = -hz + ((j + 0.5) * 2 * hz) / N;
        if (fp.type === 'rect' || Math.hypot(x, z) <= fp.r) area.push([x, z]);
      }
    }
    if (fp.type === 'rect') {
      for (let i = 0; i <= N; i++) {
        const x = -hx + (i * 2 * hx) / N;
        const z = -hz + (i * 2 * hz) / N;
        rim.push([x, -hz], [x, hz], [-hx, z], [hx, z]);
      }
    } else {
      for (let i = 0; i < 360; i++) {
        rim.push([fp.r * Math.cos(rad(i)), fp.r * Math.sin(rad(i))]);
      }
    }
    if (footprintSamples.size > 64) footprintSamples.clear();
    const out = { area, rim };
    footprintSamples.set(key, out);
    return out;
  }

  /**
   * The expensive part of a bearing test (coverage, reach, centroid) depends only on the footprint and the touching masses,
   * not on the mode (RESTS_ON / CANTILEVER differ only in thresholds), so it is computed once per distinct pair.
   */
  const bearingCache = new Map();
  function bearingFacts(fp, touching) {
    const key = `${fp.type === 'rect' ? `r${fp.hx}|${fp.hz}` : `c${fp.r}`}#${touching.map((m) => (m.type === 'cylinder'
      ? `c${m.center.x},${m.center.z},${m.radius}`
      : `b${m.center.x},${m.center.z},${m.size.x},${m.size.z},${m.yawDeg || 0}`)).join(';')}`;
    const hit = bearingCache.get(key);
    if (hit) return hit;
    // per-mass constants, so the inner loop does the same arithmetic as distanceToMass without allocating
    const prepared = touching.map((m) => (m.type === 'cylinder'
      ? { cyl: true, cx: m.center.x, cz: m.center.z, r: m.radius }
      : { cyl: false, cx: m.center.x, cz: m.center.z, hx: m.size.x / 2, hz: m.size.z / 2, rot: Boolean(m.yawDeg), c: Math.cos(rad(-m.yawDeg)), s: Math.sin(rad(-m.yawDeg)) }));
    const nearest = (x, z) => {
      let best = Infinity;
      for (const m of prepared) {
        let d;
        if (m.cyl) d = Math.max(Math.hypot(x - m.cx, z - m.cz) - m.r, 0);
        else {
          let dx = x - m.cx;
          let dz = z - m.cz;
          if (m.rot) { const qx = dx * m.c + dz * m.s; const qz = -dx * m.s + dz * m.c; dx = qx; dz = qz; }
          d = Math.hypot(Math.max(Math.abs(dx) - m.hx, 0), Math.max(Math.abs(dz) - m.hz, 0));
        }
        if (d < best) { best = d; if (best <= 0) break; }
      }
      return best;
    };
    const { area, rim } = sampleFootprint(fp);
    let covered = 0;
    let reach = touching.length ? 0 : Infinity;
    if (touching.length) {
      let inside = 0;
      for (const [x, z] of area) {
        const d = nearest(x, z);
        if (d <= EPS) inside++;
        if (d > reach) reach = d;
      }
      for (const [x, z] of rim) {
        const d = nearest(x, z);
        if (d > reach) reach = d;
      }
      covered = inside / area.length;
    }
    const out = { covered, reach, centroid: touching.length > 0 && nearest(0, 0) <= EPS };
    if (bearingCache.size > 2000) bearingCache.clear();
    bearingCache.set(key, out);
    return out;
  }

  function evaluateBearing(def, rules, mode, masses) {
    const underside = -def.shell.floor;
    const touching = masses.filter((m) => {
      const h = m.type === 'box' ? m.size.y : m.height;
      return Math.abs(m.center.y + h / 2 - underside) <= rules.contactTolerance;
    });
    const { covered, reach, centroid } = bearingFacts(floorFootprint(def, rules), touching);
    const bearing = mode === 'RESTS_ON';
    return [
      check('SUPPORT_CONTACTS', touching.length, '>=', 1, 'masses'),
      check('SUPPORT_COVERAGE', covered, '>=', bearing ? rules.bearingMinCoverage : rules.cantileverMinCoverage, 'ratio'),
      check('SUPPORT_REACH', reach, '<=', bearing ? rules.bearingMaxReach : rules.cantileverMaxReach, 'm'),
      check('SUPPORT_CENTROID_ON_MASS', centroid, '==', true, ''),
    ];
  }

  /** Lateral anchor. This prototype supports rect floors anchored on local -X. */
  function evaluateAnchor(def, rules, masses) {
    const fp = floorFootprint(def, rules);
    const wall = masses.find((m) => m.loadBearing && m.type === 'box');
    if (def.shape !== 'box' || !wall) {
      return [check('SUPPORT_ANCHOR_WALL_PRESENT', false, '==', true, '')];
    }
    const face = wall.center.x + wall.size.x / 2;
    const gap = Math.abs(-fp.hx - face);
    const contact = Math.max(
      0,
      Math.min(fp.hz, wall.center.z + wall.size.z / 2) - Math.max(-fp.hz, wall.center.z - wall.size.z / 2),
    );
    const vertical = Math.max(
      0,
      Math.min(0, wall.center.y + wall.size.y / 2) - Math.max(-def.shell.floor, wall.center.y - wall.size.y / 2),
    );
    return [
      check('SUPPORT_ANCHOR_GAP', gap, '<=', rules.contactTolerance, 'm'),
      check('SUPPORT_ANCHOR_CONTACT_RATIO', contact / (2 * fp.hz), '>=', rules.anchorMinContactRatio, 'ratio'),
      check('SUPPORT_ANCHOR_SLAB_DEPTH', vertical, '>=', def.shell.floor, 'm'),
      check('SUPPORT_ANCHOR_PROJECTION', fp.hx - face, '<=', rules.anchorMaxProjection, 'm'),
    ];
  }

  function evaluateSupport(def, rules) {
    const { mode, masses } = def.support;
    const checks = mode === 'LATERAL_ANCHOR'
      ? evaluateAnchor(def, rules, masses)
      : evaluateBearing(def, rules, mode, masses);
    return { mode, checks, pass: checks.every((c) => c.pass) };
  }

  /**
   * Support in a world with other placed things. `worldShapes` are world-space boxes/cylinders
   * (connect.js shape format) from other spaces and connectors: any of them whose top touches this
   * space's floor underside carries it, and any 'wall' box on the -X side can serve as its anchor.
   * The space's own authored support masses always count. Shapes of the space itself are ignored.
   */
  function evaluateSupportInWorld(space, worldShapes, rules = RULES) {
    const mine = `${space.id}.`;
    const extra = [];
    for (const s of worldShapes) {
      if (String(s.id).startsWith(mine) || s.role === 'free') continue;
      const p = rotateY(v(s.cx - space.position.x, s.cy - space.position.y, s.cz - space.position.z), -space.yawDeg);
      if (s.type === 'box') {
        extra.push({
          id: s.id, role: 'support', type: 'box', center: p, size: v(s.sx, s.sy, s.sz),
          yawDeg: (((s.yaw - space.yawDeg) % 360) + 360) % 360, loadBearing: s.role === 'wall',
        });
      } else {
        extra.push({ id: s.id, role: 'support', type: 'cylinder', center: p, radius: s.r, height: s.h, yawDeg: 0 });
      }
    }
    const def = { shape: space.shape, interior: space.interior, shell: space.shell };
    const mode = space.support.mode;
    let checks;
    if (mode === 'LATERAL_ANCHOR') {
      const own = space.supportMasses;
      const walls = extra.filter((m) => m.loadBearing && m.type === 'box' && (m.yawDeg < 1e-6 || m.yawDeg > 360 - 1e-6));
      const options = [own, ...walls.map((w) => [...own.filter((m) => !m.loadBearing), w])];
      const scored = options.map((masses) => evaluateAnchor(def, rules, masses));
      checks = scored.sort((a, b) => b.filter((c) => c.pass).length - a.filter((c) => c.pass).length)[0];
    } else {
      checks = evaluateBearing(def, rules, mode, [...space.supportMasses, ...extra]);
    }
    return { mode, checks, pass: checks.every((c) => c.pass), carriedBy: extra.map((m) => m.id) };
  }

  // ---------------------------------------------------------------- connection points

  const FACES = {
    '+X': { normal: v(1, 0, 0), along: v(0, 0, -1) },
    '-X': { normal: v(-1, 0, 0), along: v(0, 0, 1) },
    '+Z': { normal: v(0, 0, 1), along: v(1, 0, 0) },
    '-Z': { normal: v(0, 0, -1), along: v(-1, 0, 0) },
  };

  function buildConnectionPoint(def, rules, cp) {
    const t = def.shell.wall;
    let normal;
    let along;
    let inner;      // distance from space origin to the wall's inner face
    let faceWidth;  // usable width of the backing face
    let jamb;
    let backingSolidId;

    if (def.shape === 'box') {
      const f = FACES[cp.face];
      const isX = cp.face[1] === 'X';
      normal = f.normal;
      along = f.along;
      inner = (isX ? def.interior.width : def.interior.depth) / 2;
      faceWidth = isX ? def.interior.depth : def.interior.width;
      jamb = faceWidth / 2 - Math.abs(cp.offset || 0) - cp.width / 2;
      backingSolidId = `${def.id}.wall${cp.face}`;
    } else {
      const az = (360 / rules.cylinderSegments) * cp.segment;
      normal = rotateY(v(1, 0, 0), az);
      along = rotateY(v(0, 0, -1), az);
      inner = def.interior.radius;
      faceWidth = segmentInnerWidth(def.interior.radius, rules);
      jamb = faceWidth / 2 - cp.width / 2 + t * Math.tan(Math.PI / rules.cylinderSegments);
      backingSolidId = `${def.id}.wall${cp.segment}`;
    }

    const offset = cp.offset || 0;
    const depth = inner + t; // anchor sits on the OUTER face of the wall
    const local = v(normal.x * depth + along.x * offset, cp.sill, normal.z * depth + along.z * offset);
    const position = roundVec(toWorld(def, local));
    const lintel = def.interior.height - cp.sill - cp.height;

    const checks = [
      check('OPENING_WIDTH', cp.width, '>=', rules.minOpeningWidth, 'm'),
      check('OPENING_HEIGHT', cp.height, '>=', rules.minOpeningHeight, 'm'),
      check('SILL_ABOVE_FLOOR', cp.sill, '>=', 0, 'm'),
      check('BACKING_THICKNESS', t, '>=', rules.minBackingThickness, 'm'),
      check('BACKING_JAMB', jamb, '>=', rules.minJamb, 'm'),
      check('BACKING_LINTEL', lintel, '>=', rules.minLintel, 'm'),
    ];
    if (def.shape === 'cylinder') {
      checks.push(check('OPENING_WITHIN_ONE_SEGMENT', cp.width, '<=', round(faceWidth), 'm'));
    }

    return {
      id: `${def.id}.${cp.id}`,
      spaceId: def.id,
      position,
      localPosition: roundVec(local),
      normal: roundVec(rotateY(normal, def.yawDeg)),
      localNormal: roundVec(normal),
      clearWidth: cp.width,
      clearHeight: cp.height,
      thresholdElevation: round(def.position.y + cp.sill),
      sill: cp.sill,
      backing: { solidId: backingSolidId, thickness: t, jamb: round(jamb), lintel: round(lintel) },
      checks,
      pass: checks.every((c) => c.pass),
      state: 'CANDIDATE', // no connector is assigned in Task 1
      _face: def.shape === 'box' ? cp.face : `seg${cp.segment}`,
      _offset: offset,
    };
  }

  /** Openings sharing a wall must keep a full jamb between them. */
  function checkNeighbours(points, rules) {
    for (const a of points) {
      for (const b of points) {
        if (a === b || a._face !== b._face) continue;
        const gap = Math.abs(a._offset - b._offset) - (a.clearWidth + b.clearWidth) / 2;
        a.checks.push(check(`SEPARATION_FROM_${b.id}`, gap, '>=', rules.minJamb, 'm'));
        a.pass = a.checks.every((c) => c.pass);
      }
    }
  }

  // ---------------------------------------------------------------- space

  function offGrid(value, step) {
    return Math.abs(value - Math.round(value / step) * step);
  }

  function buildSpace(def, rules = RULES) {
    if (def.shape !== 'box' && def.shape !== 'cylinder') {
      throw new Error(`Unknown base primitive: ${def.shape}`);
    }
    const solids = def.shape === 'box' ? buildBoxShell(def) : buildCylinderShell(def, rules);
    const H = def.interior.height;

    const freeVolume = def.shape === 'box'
      ? box(`${def.id}.free`, 'free', v(0, H / 2, 0), v(def.interior.width, H, def.interior.depth))
      : cylinder(`${def.id}.free`, 'free', v(0, H / 2, 0), def.interior.radius, H);

    const floorArea = def.shape === 'box'
      ? def.interior.width * def.interior.depth
      : Math.PI * def.interior.radius ** 2;

    const connectionPoints = def.connectionPoints.map((cp) => buildConnectionPoint(def, rules, cp));
    checkNeighbours(connectionPoints, rules);

    const support = evaluateSupport(def, rules);

    const thinnest = Math.min(def.shell.wall, def.shell.floor, def.shell.ceiling);
    const intruders = solids.filter((s) => solidIntrudes(def, s));
    const checks = [
      check('SHELL_MIN_THICKNESS', thinnest, '>=', rules.minShellThickness, 'm'),
      check('INTERIOR_CLEAR_OF_SHELL', intruders.length, '<=', 0, 'solids'),
      check('SNAP_ERROR_XZ', Math.max(offGrid(def.position.x, rules.snapXZ), offGrid(def.position.z, rules.snapXZ)), '<=', 0, 'm'),
      check('SNAP_ERROR_Y', offGrid(def.position.y, rules.snapY), '<=', 0, 'm'),
      check('SNAP_ERROR_YAW', offGrid(def.yawDeg, rules.snapYawDeg), '<=', 0, 'deg'),
    ];

    return {
      id: def.id,
      name: def.name,
      shape: def.shape,
      position: def.position,
      yawDeg: def.yawDeg,
      interior: def.interior,
      shell: def.shell,
      freeVolume,
      walkableFloor: { elevation: def.position.y, area: round(floorArea) },
      solids,
      supportMasses: def.support.masses,
      support,
      connectionPoints,
      checks,
      valid: checks.every((c) => c.pass) && support.pass,
    };
  }

  const api = { RULES, buildSpace, evaluateSupportInWorld, solidIntrudes, toWorld, rotateY, box, cylinder, check, round };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TowerModel = api;
})(typeof window !== 'undefined' ? window : globalThis);

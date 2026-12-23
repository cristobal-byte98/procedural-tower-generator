/*
 * Stage 3, Task 2: deterministic JSON scene export, for Godot 4.
 *
 *   exportTowerJSON({ result, stage3, props }, options) -> a plain, JSON-safe object (schema "tower-scene/1")
 *   exportTowerJSONString(solved, options)               -> the same, as pretty JSON text
 *
 * `solved` is what the generators produced: the Stage 2 `result`, the solved `stage3` (inhabitants.solve) and, optionally,
 * the `props` of props.placeProps. options.includeProps (default true) leaves the interior props out of `solids` when false.
 *
 * Conventions: metres, right-handed, +Y up (the same axes as Godot 4 and Three.js). A solid is a Box or a Cylinder with
 *   position   the centre of the solid
 *   rotation   { yawDeg, quaternion: {x,y,z,w} }; the quaternion is the full orientation (tilted planks, ladders and ropes
 *              need it), yawDeg is the same turn about +Y for the many solids that only yaw
 *   size       { x, y, z } for a box, along its own axes; radius and height for a cylinder (its axis is its local +Y)
 *   role       wall | floor | ceiling | pier | stair_step | landing | plank | ladder | rope | prop
 *              Stage 4 tower: pillar_plinth | pillar_shaft | pillar_capital (Generador_Pilares) and window_sill | window_jamb | window_lintel |
 *              window_voussoir | window_ledge | window_guard (Ventanas_Generador); a tower document also lists `windows`
 * Stage 4, structures: a tower document also lists `structures` (src/structures.js): one entry per wall face, floor and ceiling slab with the Spec of
 * Estructura_Generador/structure_engine.py ({ id, floor, kind, world_position, yaw, spec, replaces, windows }). The `solids` are unchanged; `replaces` names the ones a
 * baked mesh stands in for. options.includeStructures (default true) leaves the list out when false.
 * Stage 4: when `solved.slice` (a generateTowerSlice result) is given, the document also carries startFloor, endFloor, a stratum
 * per floor, deadEndSpaces, bidirectionalVerified, the main stair cores and the SECRET_SHORTCUT edges, and every traversal gets
 * `tags`, `crossFloor` and `bidirectional`; every solid of a room gets its `floor`. Without a slice the output is unchanged.
 * Task 1B: a slice document holds only what the slice owns (its seam neighbours are left out, so adjacent slices never share a solid),
 * in continuous world coordinates, and adds metadata.floorElevations ({ floor, baseY, ceilingY, stratum }), metadata.worldBounds and
 * metadata.seamPorts ({ bottomPort, topPort }: the exact doorway where the next slice joins, in world metres, null at the tower's ends).
 * The output is canonical: solids and traversals are sorted by id, numbers are rounded to 1 mm, and nothing depends on a clock
 * or a random number, so the same seed always gives the same bytes. Loads in the browser (window.TowerExport) and in Node.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const C = isNode ? require('./connect.js') : root.TowerConnect;
  const K = isNode ? require('./cluster.js') : root.TowerCluster;
  const I = isNode ? require('./inhabitants.js') : root.TowerInhabitants;
  const V = isNode ? require('./verification.js') : root.TowerVerification;
  const PW = isNode ? require('./pillars_windows.js') : root.TowerPillarsWindows;
  const ST = isNode ? require('./structures.js') : root.TowerStructures;

  const SCHEMA = 'tower-scene/1';
  const ROLES = Object.freeze([
    'wall', 'floor', 'ceiling', 'pier', 'stair_step', 'landing', 'plank', 'ladder', 'rope', 'prop',
    'pillar_plinth', 'pillar_shaft', 'pillar_capital', 'window_ledge', 'window_guard',
  ]);
  const WINDOW_MODES = Object.freeze(['LIGHT_OBSERVATION', 'TRAVERSAL_PORTAL']);
  const TRAVERSALS = Object.freeze(['corridor', 'direct_opening', 'staircase', 'detour', 'plank', 'ladder', 'rope', 'pending']);

  const r3 = (x) => Math.round(x * 1000) / 1000 + 0;
  const r6 = (x) => Math.round(x * 1e6) / 1e6 + 0;
  const vec = (x, y, z) => ({ x: r3(x), y: r3(y), z: r3(z) });
  const DEG = 180 / Math.PI;

  // ------------------------------------------------------------------ rotation
  const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
  const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
  const norm = (a) => { const l = Math.hypot(a.x, a.y, a.z) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; };

  /** Unit quaternion of the rotation whose columns are the right-handed basis (x, y, z). */
  function quatOfBasis(X, Y, Z) {
    const m00 = X.x; const m10 = X.y; const m20 = X.z;
    const m01 = Y.x; const m11 = Y.y; const m21 = Y.z;
    const m02 = Z.x; const m12 = Z.y; const m22 = Z.z;
    const tr = m00 + m11 + m22;
    let q;
    if (tr > 0) {
      const s = Math.sqrt(tr + 1) * 2;
      q = { w: s / 4, x: (m21 - m12) / s, y: (m02 - m20) / s, z: (m10 - m01) / s };
    } else if (m00 > m11 && m00 > m22) {
      const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
      q = { w: (m21 - m12) / s, x: s / 4, y: (m01 + m10) / s, z: (m02 + m20) / s };
    } else if (m11 > m22) {
      const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
      q = { w: (m02 - m20) / s, x: (m01 + m10) / s, y: s / 4, z: (m12 + m21) / s };
    } else {
      const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
      q = { w: (m10 - m01) / s, x: (m02 + m20) / s, y: (m12 + m21) / s, z: s / 4 };
    }
    if (q.w < 0 || (q.w === 0 && (q.x < 0 || (q.x === 0 && q.y < 0)))) q = { w: -q.w, x: -q.x, y: -q.y, z: -q.z }; // one canonical sign
    return { x: r6(q.x), y: r6(q.y), z: r6(q.z), w: r6(q.w) };
  }
  const quatMul = (a, b) => {
    const q = { w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z, x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x, z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w };
    return q.w < 0 || (q.w === 0 && q.x < 0) ? { x: r6(-q.x), y: r6(-q.y), z: r6(-q.z), w: r6(-q.w) } : { x: r6(q.x), y: r6(q.y), z: r6(q.z), w: r6(q.w) };
  };
  const yawQuat = (yawDeg) => { const h = (yawDeg / DEG) / 2; return { x: 0, y: r6(Math.sin(h)), z: 0, w: r6(Math.cos(h)) }; };
  /** Shortest-arc rotation taking +Y onto `axis` (the orientation of a tilted cylinder). */
  function quatYTo(axis) {
    const a = norm(axis);
    const d = a.y;
    if (d > 0.999999) return { x: 0, y: 0, z: 0, w: 1 };
    if (d < -0.999999) return { x: 1, y: 0, z: 0, w: 0 };
    const c = cross({ x: 0, y: 1, z: 0 }, a);
    const w = 1 + d;
    const l = Math.hypot(c.x, c.y, c.z, w);
    return { x: r6(c.x / l), y: r6(c.y / l), z: r6(c.z / l), w: r6(w / l) };
  }

  // ------------------------------------------------------------------ solids
  const rotQ = (q, p) => {
    const tx = 2 * (q.y * p.z - q.z * p.y); const ty = 2 * (q.z * p.x - q.x * p.z); const tz = 2 * (q.x * p.y - q.y * p.x);
    return { x: p.x + q.w * tx + (q.y * tz - q.z * ty), y: p.y + q.w * ty + (q.z * tx - q.x * tz), z: p.z + q.w * tz + (q.x * ty - q.y * tx) };
  };
  /** Axis-aligned bounds of exported solids (a tilted box or cylinder is bounded by its rotated extents). */
  function boundsOfSolids(solids) {
    const lo = { x: Infinity, y: Infinity, z: Infinity };
    const hi = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (const s of solids) {
      const q = s.rotation.quaternion;
      let half;
      if (s.shape === 'box') {
        const ex = rotQ(q, { x: s.size.x / 2, y: 0, z: 0 }); const ey = rotQ(q, { x: 0, y: s.size.y / 2, z: 0 }); const ez = rotQ(q, { x: 0, y: 0, z: s.size.z / 2 });
        half = { x: Math.abs(ex.x) + Math.abs(ey.x) + Math.abs(ez.x), y: Math.abs(ex.y) + Math.abs(ey.y) + Math.abs(ez.y), z: Math.abs(ex.z) + Math.abs(ey.z) + Math.abs(ez.z) };
      } else {
        const a = rotQ(q, { x: 0, y: 1, z: 0 });
        const h = s.height / 2;
        half = { x: Math.abs(a.x) * h + s.radius * Math.sqrt(Math.max(0, 1 - a.x * a.x)), y: Math.abs(a.y) * h + s.radius * Math.sqrt(Math.max(0, 1 - a.y * a.y)), z: Math.abs(a.z) * h + s.radius * Math.sqrt(Math.max(0, 1 - a.z * a.z)) };
      }
      for (const k of ['x', 'y', 'z']) { lo[k] = Math.min(lo[k], s.position[k] - half[k]); hi[k] = Math.max(hi[k], s.position[k] + half[k]); }
    }
    return { min: vec(lo.x, lo.y, lo.z), max: vec(hi.x, hi.y, hi.z) };
  }

  function roleOf(s) {
    if (s.id.startsWith('prop.')) return 'prop';
    if (/^window_/.test(s.role || '')) return s.role; // Stage 4: the parts of a carved window (sill, jambs, lintel, bars, ledge, guards)
    if (s.id === 'WELL.ledge.slab') return 'landing';
    if (s.id === 'WELL.ledge.pier') return 'pier';
    if (s.role === 'step') return 'stair_step';
    if (s.role === 'support') return 'pier';
    if (s.role === 'floor') return /\.landing\d*$/.test(s.id) ? 'landing' : 'floor';
    if (s.role === 'wall') return 'wall';
    if (s.role === 'ceiling') return 'ceiling';
    return null;
  }

  /** A world shape (connect.js form) as an export solid. */
  function solidOfShape(s, role, extra) {
    // a rolled box (an arch voussoir, shape.tilt) is the yaw composed with a roll about its own x or z axis, and says so as rollDeg
    const rot = { yawDeg: r3(s.yaw || 0), quaternion: yawQuat(s.yaw || 0) };
    if (s.tilt) {
      const h = (s.tilt.deg / DEG) / 2;
      const yq = yawQuat(s.yaw || 0);
      const rq = s.tilt.axis === 'x' ? { x: Math.sin(h), y: 0, z: 0, w: Math.cos(h) } : { x: 0, y: 0, z: Math.sin(h), w: Math.cos(h) };
      rot.rollDeg = r3(s.tilt.deg);
      rot.rollAxis = s.tilt.axis;
      rot.quaternion = quatMul(yq, rq);
    }
    const base = { id: s.id, role, shape: s.type, position: vec(s.cx, s.cy, s.cz), rotation: rot };
    const body = s.type === 'box' ? { size: vec(s.sx, s.sy, s.sz) } : { radius: r3(s.r), height: r3(s.h) };
    return { ...base, ...body, ...(extra || {}) };
  }

  /** An inhabitant part (tilted axes) as an export solid. */
  function solidOfPart(d, role, element) {
    if (d.type === 'box') {
      const a = norm(d.axes.a);
      const n = norm(d.axes.n);
      let l = norm(d.axes.l);
      if (dot(cross(a, n), l) < 0) l = { x: -l.x, y: -l.y, z: -l.z }; // a box is symmetric: flipping an axis keeps it right-handed
      const q = quatOfBasis(a, n, l);
      return { id: d.id, role, shape: 'box', position: vec(d.center.x, d.center.y, d.center.z), rotation: { yawDeg: r3(Math.atan2(-a.z, a.x) * DEG), quaternion: q }, size: vec(d.size.x, d.size.y, d.size.z), element };
    }
    const ax = norm(d.axis);
    return { id: d.id, role, shape: 'cylinder', position: vec(d.center.x, d.center.y, d.center.z), rotation: { yawDeg: 0, quaternion: quatYTo(ax) }, radius: r3(d.radius), height: r3(d.length), element };
  }
  const partRole = (el) => ({ PLANK: 'plank', LADDER: 'ladder', ROPE: 'rope' })[el.type];

  // ------------------------------------------------------------------ traversals
  const portalOf = (world, spaceId, pointId) => {
    const sp = world.spaces.get(spaceId);
    const cp = sp && sp.connectionPoints.find((c) => c.id === pointId);
    return cp ? { space: spaceId, portal: pointId, position: vec(cp.position.x, cp.thresholdElevation, cp.position.z) } : { space: spaceId, portal: pointId, position: null };
  };
  const KIND_OF = { CORRIDOR: 'corridor', DIRECT_OPENING: 'direct_opening', STAIRCASE: 'staircase', DETOUR: 'detour', PLANK: 'plank', LADDER: 'ladder', ROPE: 'rope' };
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });

  /** Entry, exit and interaction zone of a placed element, from its parts. */
  function elementZone(el) {
    if (el.type === 'ROPE') {
      const d = el.parts[0];
      const h = d.length / 2;
      return { type: 'climb', bottom: vec(d.center.x, d.center.y - h, d.center.z), top: vec(d.center.x, d.center.y + h, d.center.z), radius: r3(d.radius), clearRadius: I.INHAB.rope.clearRadius };
    }
    if (el.type === 'LADDER') {
      const rails = el.parts.filter((p) => p.id.includes('.rail'));
      const a = norm(rails[0].axes.a);
      const half = rails[0].size.x / 2;
      const c = mid(rails[0].center, rails[1].center);
      const front = norm(rails[0].axes.n);
      return {
        type: 'climb', bottom: vec(c.x - a.x * half, c.y - a.y * half, c.z - a.z * half), top: vec(c.x + a.x * half, c.y + a.y * half, c.z + a.z * half),
        front: vec(front.x, front.y, front.z), width: r3(I.INHAB.ladder.spread), climbDepth: I.INHAB.ladder.climbDepth, climbWidth: I.INHAB.ladder.climbWidth, pitchDeg: el.dims.pitch,
      };
    }
    const d = el.parts[0];
    const a = norm(d.axes.a);
    const n = norm(d.axes.n);
    const h = d.size.x / 2;
    const top = { x: d.center.x + n.x * d.size.y / 2, y: d.center.y + n.y * d.size.y / 2, z: d.center.z + n.z * d.size.y / 2 };
    return { type: 'walk', from: vec(top.x - a.x * h, top.y - a.y * h, top.z - a.z * h), to: vec(top.x + a.x * h, top.y + a.y * h, top.z + a.z * h), width: r3(d.size.z), thickness: r3(d.size.y) };
  }

  function traversalsOf(world, solved, inSlice = false) {
    const { result, stage3 } = solved;
    const edges = stage3 ? stage3.edges : result.edges;
    const out = [];
    for (const e of edges) {
      const from = portalOf(world, e.a, `${e.a}.${e.id}`);
      const to = portalOf(world, e.b, `${e.b}.${e.id}`);
      const t = { id: e.id, kind: 'pending', state: e.state, required: e.required !== false, a: e.a, b: e.b, from, to, entry: from.position, exit: to.position };
      if (e.state === 'ACCEPTED') {
        t.kind = KIND_OF[e.connector] || String(e.connector).toLowerCase();
        t.rise = r3(e.rise || 0);
        if (e.via) t.via = e.via;
        // in a slice document the landing text names its mode only: what the pier stands on depends on the window, the geometry does not
        if (e.stair) t.stair = { type: e.stair, flights: e.flights, landing: e.landing ? (inSlice ? e.landing.split(' on ')[0] : e.landing) : null };
      } else if (e.state === 'INHABITANT_RESOLVED') {
        const el = stage3.elements.find((x) => x.id === e.element);
        t.kind = KIND_OF[el.type];
        t.element = el.id;
        t.zone = elementZone(el);
        t.entry = t.zone.bottom || t.zone.from;
        t.exit = t.zone.type === 'walk' ? t.zone.to : to.position; // a climber steps off onto the upper sill
        t.rise = r3(el.dims.rise);
        if (el.relay) {
          // the crossing starts from the ledge on the wing's well wall, reached through a doorway in that wall
          const L = world.wellLedge;
          const door = { space: L.wing, portal: L.door.id, position: vec(L.door.position.x, L.door.position.y, L.door.position.z) };
          t.relay = { id: el.relay, wing: L.wing, door, mode: L.mode, projection: r3(L.projection), cantilever: r3(L.cantilever) };
          t.from = door;
        }
      } else {
        t.reason = e.tag || null;
      }
      out.push(t);
    }
    return out.sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  }

  // ------------------------------------------------------------------ Stage 4: slice annotations
  /** Tags, floors and the two-way flag of every traversal of a slice (Godot reads these to place shortcuts and stairs). */
  function annotateTraversals(traversals, slice) {
    const floorOf = (id) => { const m = /^[HRWA](\d+)$/.exec(id); return m ? Number(m[1]) : null; };
    const deadIds = new Set(slice.deadEndSpaces.map((d) => d.id));
    const cores = new Map(slice.stairCores.map((c) => [c.edge, c]));
    const shortcuts = new Map(slice.shortcuts.map((c) => [c.edge, c]));
    for (const t of traversals) {
      const tags = [];
      const fa = floorOf(t.a);
      const fb = floorOf(t.b);
      if (cores.has(t.id)) tags.push('MAIN_STAIR_CORE');
      if (shortcuts.has(t.id)) tags.push(shortcuts.get(t.id).tag);
      const crossing = slice.result.graph.edges.find((e) => e.id === t.id);
      if (crossing && crossing.crossing === 'CHIMNEY') tags.push('CROSS_SHAFT');
      if (deadIds.has(t.a) || deadIds.has(t.b)) tags.push('DEAD_END_ACCESS');
      if (slice.seam && slice.seam.top && t.id === `S${slice.endFloor + 1}`) tags.push('SLICE_SEAM_TOP'); // the stair that leaves the slice through its seam
      t.tags = tags.sort();
      t.crossFloor = fa !== null && fb !== null && fa !== fb ? { fromFloor: Math.min(fa, fb), toFloor: Math.max(fa, fb) } : null;
      t.direction = crossing?.direction || 'BOTH';
      t.initialState = crossing?.initialState || 'OPEN';
      if (crossing?.unlockFrom) t.unlockFrom = crossing.unlockFrom;
      if (crossing?.requires) t.requires = crossing.requires;
      t.bidirectional = t.kind !== 'pending' && t.direction === 'BOTH';
      if (cores.has(t.id)) t.stairCore = cores.get(t.id);
    }
    return traversals;
  }

  const sliceMetadata = (slice) => ({
    masterSeed: slice.masterSeed,
    startFloor: slice.startFloor,
    endFloor: slice.endFloor,
    floorCount: slice.floorCount,
    sliceVariant: slice.variant,
    ...(slice.grid ? { grid: { ...slice.grid } } : {}), // the tower composed on the module of Biblioteca_Modular: { M, T, H }
    strata: slice.strata,
    floors: slice.floors.map((f) => ({
      floor: f.floor, stratum: f.stratum, level: r3(f.level), nominalElevation: r3(f.elevation), ceilingHeight: r3(f.ceilingHeight), pitch: f.pitch === null ? null : r3(f.pitch),
      stairIn: f.stairIn, spaces: [...f.spaces].sort(), alcove: f.alcove, windows: f.windows || 0, pillars: f.pillars || 0,
    })),
    deadEndSpaces: slice.deadEndSpaces.map((d) => ({ ...d, level: r3(d.level) })).sort((p, q) => (p.id < q.id ? -1 : 1)),
    stairCores: slice.stairCores,
    shortcuts: slice.shortcuts,
    caps: slice.caps,
    bidirectionalVerified: slice.bidirectionalVerified === true,
    // Stage 4, Task 1B: world elevations, the doorways where the neighbouring slices join, and what this slice owns
    floorElevations: slice.floorElevations.map((f) => ({ floor: f.floor, baseY: r3(f.baseY), ceilingY: r3(f.ceilingY), stratum: f.stratum })),
    seamPorts: { bottomPort: slice.seamPorts.bottomPort, topPort: slice.seamPorts.topPort },
    seams: {
      bottom: slice.seam.bottom ? { rule: slice.seam.bottom.kind, state: slice.seam.bottom.state, boundaryFloor: slice.seam.bottom.boundaryFloor } : null,
      top: slice.seam.top ? { rule: slice.seam.top.kind, state: slice.seam.top.state, boundaryFloor: slice.seam.top.boundaryFloor } : null,
    },
    owned: slice.owned,
    ghostNeighbours: slice.pads,
  });

  /** Pillar parts of a fluted shaft carry `flutes: true` so Godot can apply the 24-flute normal map (cylinders cannot be fluted). */
  function pillarFlutes(props, d) {
    const meta = (props.pillars || []).find((p) => d.id.startsWith(`${p.id}.`));
    return d.kind === 'pillar_shaft' && Boolean(meta && meta.flutes);
  }

  /** The `windows` list of a tower document: id, floor, mode, position, normal, openingSize (and what Godot needs to place light or a trigger). */
  function windowsOf(world, own) {
    const plan = world.windowPlan;
    if (!plan) return null;
    return plan.windows.filter((w) => !own || own.spaces.has(w.space)).map((w) => ({
      id: w.id, floor: w.floor, space: w.space, wall: w.wall, mode: w.mode, profile: w.profile,
      position: w.position, normal: w.normal, openingSize: w.openingSize,
      sillHeight: w.sillHeight, outside: w.outside, splay: w.splay, thickness: w.thickness, yawDeg: w.yawDeg,
      voussoirs: w.voussoirs, reveals: w.reveals, archRise: w.archRise, jambHeight: w.jambHeight,
      ...(w.mode === 'LIGHT_OBSERVATION' ? { falls: false } : { ledge: w.ledge, bidirectional: true }),
      tags: w.tags, parts: w.parts,
      // mesh placement (window_engine.py frame: origin = opening foot on the outer face, +Z outward): position = world_position, rotation.y = yaw (radians)
      world_position: [r3(w.position.x), r3(w.position.y), r3(w.position.z)], yaw: Math.round(Math.atan2(w.normal.x, w.normal.z) * 1e6) / 1e6,
      width: w.openingSize.width, height: w.openingSize.height, depth: r3(w.thickness + PW.WINDOW_EMBED), family: String(w.profile).toLowerCase(),
      spec: PW.windowSpec({ profile: w.profile, width: w.openingSize.width, height: w.openingSize.height, thickness: w.thickness, splay: w.splay, voussoirs: w.voussoirs, mode: w.mode, stratum: w.stratum }),
    })).sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  }

  /**
   * The `pillars` list of a tower document, one entry per placed column: { id, floor, world_position: [x, y, z] (axis at the floor top), yaw, radius,
   * height, spec }. `spec` is exactly pillarSpec() of pillars_windows.js (its position and angle are pillar.py fracture parameters, not placement).
   * The pillar solids stay in `solids`; this list is what a mesh importer (Godot) reads. null when the document is not a T100 tower.
   */
  function pillarsOf(result, props, own) {
    const m = /^T100:(.*)$/.exec(String(result.seed));
    if (!m || !props || !props.pillars) return null;
    return props.pillars.filter((p) => !own || own.spaces.has(p.room)).map((p) => {
      const parts = props.props.filter((d) => d.id.startsWith(`${p.id}.`));
      const core = parts.find((d) => /\.shaft0$/.test(d.id));
      const foot = Math.min(...parts.map((d) => d.center.y - (d.type === 'box' ? d.size.y : d.height) / 2));
      return {
        id: p.id, floor: p.floor, replaces: parts.map(d => d.id).sort(),
        world_position: [r3(core.center.x), r3(foot), r3(core.center.z)],
        yaw: 0, radius: p.radius, height: p.height,
        spec: PW.pillarSpec(m[1], p.floor, p.id.replace(/^prop\./, ''), p.height, p.stratum),
      };
    }).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  // ------------------------------------------------------------------ the export
  function exportTowerJSON(solved, options = {}) {
    const { result, stage3 } = solved;
    const slice = solved.slice || null;
    const props = solved.props || null;
    const includeProps = options.includeProps !== false;
    const st = stage3 || { audit: [], elements: [], apertures: [], edges: result.edges };
    const world = I.inhabitedWorld(result, st, { config: options.config });
    const solids = [];
    const skip = new Set(['free', 'zone', 'probe', 'passage', 'obstacle']);
    // a slice document holds only what the slice owns: its seam neighbours (ghost rooms) and the stair that climbs into it stay out
    const own = slice && slice.owned ? { spaces: new Set(slice.owned.spaces), edges: new Set(slice.owned.edges) } : null;
    for (const s of world.allShapes({ includeFree: false })) {
      if (skip.has(s.role)) continue;
      const role = roleOf(s);
      if (!role) continue;
      const room = s.id.split('.')[0];
      if (own) {
        if (world.spaces.has(room)) { if (!own.spaces.has(room)) continue; } else if (/^conn\./.test(s.id)) { if (!own.edges.has(s.id.split('.')[1])) continue; }
      }
      solids.push(solidOfShape(s, role, world.spaces.has(room) ? { space: room } : (/^conn\./.test(s.id) ? { edge: s.id.split('.')[1] } : {})));
    }
    for (const el of st.elements) { if (own && !own.edges.has(el.edge)) continue; for (const d of el.parts) solids.push(solidOfPart(d, partRole(el), el.id)); }
    if (includeProps && props) {
      for (const d of props.props) {
        const sh = { id: d.id, type: d.type, cx: d.center.x, cy: d.center.y, cz: d.center.z, sx: d.size && d.size.x, sy: d.size && d.size.y, sz: d.size && d.size.z, r: d.radius, h: d.height, yaw: d.yawDeg };
        const pillar = /^pillar_/.test(d.kind);
        solids.push(solidOfShape(sh, pillar ? d.kind : 'prop', { kind: d.kind, space: d.room, ...(pillar ? { flutes: Boolean(pillarFlutes(props, d)) } : {}) }));
      }
    }
    if (slice) {
      const floorOfRoom = new Map(slice.floors.flatMap((f) => f.spaces.map((id) => [id, f.floor])));
      for (const s of solids) if (s.space && floorOfRoom.has(s.space)) s.floor = floorOfRoom.get(s.space);
      // a connector solid belongs to the floor that owns its edge (the ascent stair S<k> climbs out of floor k - 1)
      for (const s of solids) if (s.edge && s.floor === undefined) { const m = /^(HR|[SCA])(\d+)$/.exec(s.edge); if (m) s.floor = m[1] === 'S' ? Number(m[2]) - 1 : Number(m[2]); }
    }
    solids.sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
    let traversals = traversalsOf(world, { result, stage3 }, Boolean(own));
    if (own) traversals = traversals.filter((t) => own.edges.has(t.id));
    if (slice) annotateTraversals(traversals, slice);
    const both = I.reachability(result, stage3);
    const byState = {};
    for (const t of traversals) byState[t.kind] = (byState[t.kind] || 0) + 1;
    const pillars = pillarsOf(result, props, own);
    let structures = null;
    const windowList = world.windowPlan ? windowsOf(world, own) : null; // a closed rotunda ring re-seats its windows on the circle (structures.js edits these entries)
    if (world.windowPlan && options.includeStructures !== false) {
      const spaceCenters = new Map([...world.spaces].map(([id, sp]) => { const f = C.spaceWorld(sp).free; return [id, { x: f.cx, z: f.cz }]; }));
      const circular = new Map([...world.spaces].filter(([id, sp]) => sp.shape === 'cylinder' && (!own || own.spaces.has(id)))
        .map(([id, sp]) => [id, sp.solids.filter(s => s.role === 'wall').length]));
      structures = ST.structuresOf({ solids, windows: windowList, spaceCenters, PW, circular, wall: result.graph.grid ? result.graph.grid.T : undefined, why: options.structureReport });
    }
    const sockets = [];
    const attach = (id, kind, position, extra = {}) => {
      if (position) sockets.push({ id, kind, position, ...extra });
    };
    for (const t of traversals) {
      if (t.kind === 'ladder') {
        attach(t.id + '.bottom', 'LADDER_BOTTOM', t.entry, { edge: t.id });
        attach(t.id + '.top', 'LADDER_TOP', t.exit, { edge: t.id });
      }
      if (t.tags?.includes('SLICE_SEAM_TOP')) attach(t.id + '.seam', 'SECTOR_PORTAL', t.exit, { edge: t.id });
      if (t.initialState === 'LOCKED') attach(t.id + '.gate', 'GATE', t.entry, { edge: t.id });
    }
    for (const s of solids) if (s.kind === 'brazier') {
      attach(s.id + '.light', 'TORCH', { ...s.position, y: r3(s.position.y + (s.size?.y || s.height) / 2) });
    }
    for (const socket of options.sockets || []) sockets.push(socket);
    const levels = new Set([...world.spaces.values()].map((sp) => sp.position.y));
    return {
      schema: SCHEMA,
      units: 'm',
      axes: { up: 'Y', handedness: 'right' },
      metadata: {
        seed: result.seed,
        graphId: result.graphId,
        floorCount: own ? slice.floorCount : levels.size,
        spaceCount: own ? own.spaces.size : world.spaces.size,
        traceHash: V.hashTrace(result),
        inhabitantHash: stage3 ? V.hashTrace(stage3) : null,
        propsHash: props ? V.hashTrace(props) : null,
        includesProps: !!(includeProps && props),
        reachability: {
          spaces: result.graph.nodes.length,
          structural: { reachable: both.structural.reachable.length, unreachable: both.structural.unreachable.length },
          total: { reachable: both.total.reachable.length, unreachable: both.total.unreachable.length },
        },
        traversalCounts: byState,
        solidCount: solids.length,
        ledge: world.wellLedge ? { id: world.wellLedge.id, mode: world.wellLedge.mode, projection: r3(world.wellLedge.projection), cantilever: r3(world.wellLedge.cantilever) } : null,
        ...(slice ? sliceMetadata(slice) : {}),
        ...(slice ? { worldBounds: boundsOfSolids(solids) } : {}),
      },
      solids,
      traversals,
      ...(slice ? { sockets, circulation: slice.circulation, assetVersion: 2 } : {}),
      ...(windowList ? { windows: windowList } : {}),
      ...(includeProps && pillars ? { pillars } : {}),
      ...(structures ? { structures } : {}),
    };
  }

  const exportTowerJSONString = (solved, options) => `${JSON.stringify(exportTowerJSON(solved, options), null, 2)}\n`;

  /** Structural schema check of an export. Returns problem strings; [] means valid. */
  function validateExport(doc) {
    const problems = [];
    const num = (x) => typeof x === 'number' && Number.isFinite(x);
    const v3ok = (p) => p && num(p.x) && num(p.y) && num(p.z);
    if (doc.schema !== SCHEMA && doc.schema !== 'tower-scene/2') problems.push('schema');
    for (const k of ['seed', 'floorCount', 'reachability', ...(doc.schema === SCHEMA ? ['traceHash'] : [])]) if (doc.metadata[k] === undefined) problems.push(`metadata.${k}`);
    const ids = new Set();
    for (const s of doc.solids) {
      if (ids.has(s.id)) problems.push(`duplicate solid ${s.id}`);
      ids.add(s.id);
      if (!ROLES.includes(s.role)) problems.push(`${s.id}: role ${s.role}`);
      if (!v3ok(s.position)) problems.push(`${s.id}: position`);
      const q = s.rotation && s.rotation.quaternion;
      if (!q || ![q.x, q.y, q.z, q.w].every(num) || Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) > 1e-3) problems.push(`${s.id}: quaternion`);
      if (s.shape === 'box') {
        if (!v3ok(s.size) || Math.min(s.size.x, s.size.y, s.size.z) < 0.1 - 1e-9) problems.push(`${s.id}: box size`);
      } else if (s.shape === 'cylinder') {
        if (!num(s.radius) || !num(s.height) || 2 * s.radius < 0.1 - 1e-9 || s.height < 0.1 - 1e-9) problems.push(`${s.id}: cylinder size`);
      } else problems.push(`${s.id}: shape ${s.shape}`);
    }
    const socketIds = new Set();
    for (const s of doc.sockets || []) {
      if (!s.id || socketIds.has(s.id) || !s.kind || !v3ok(s.position)) problems.push('invalid socket ' + s.id);
      if (s.edge && !doc.traversals.some(t => t.id === s.edge)) problems.push('orphan socket ' + s.id);
      socketIds.add(s.id);
    }
    for (const t of doc.traversals) {
      if (!TRAVERSALS.includes(t.kind)) problems.push(`${t.id}: kind ${t.kind}`);
      if (t.kind === 'pending') { if (t.state !== 'PENDING') problems.push(`${t.id}: pending state`); continue; }
      if (!v3ok(t.entry) || !v3ok(t.exit)) problems.push(`${t.id}: entry/exit`);
      if (['plank', 'ladder', 'rope'].includes(t.kind) && !(t.zone && t.element)) problems.push(`${t.id}: zone`);
      if (t.element && !doc.solids.some((s) => s.element === t.element)) problems.push(`${t.id}: element solids missing`);
    }
    for (const w of doc.windows || []) {
      if (!WINDOW_MODES.includes(w.mode)) problems.push(`${w.id}: window mode ${w.mode}`);
      if (!v3ok(w.position) || !v3ok(w.normal) || !(w.openingSize && num(w.openingSize.width) && num(w.openingSize.height))) problems.push(`${w.id}: window geometry`);
      if (!(Array.isArray(w.world_position) && w.world_position.length === 3 && w.world_position.every(num)) || !num(w.yaw) || !(w.spec && w.spec.family === w.family)) problems.push(`${w.id}: window mesh placement`);
      if (w.mode === 'LIGHT_OBSERVATION' && w.sillHeight < 1.1 && !doc.solids.some(s => s.role === 'window_guard' && w.parts.includes(s.id))) problems.push(w.id + ': missing rail');
      if (w.mode === 'TRAVERSAL_PORTAL' && !(w.sillHeight <= PW.WIN.traversal.maxSill && w.ledge)) problems.push(`${w.id}: portal without a flush sill and a ledge`);
      for (const pid of w.parts) if (!doc.solids.some((s) => s.id === pid)) problems.push(`${w.id}: part ${pid} is not a solid`);
    }
    const solidIds = new Set(doc.solids.map((s) => s.id));
    const sids = new Set();
    for (const st of doc.structures || []) {
      if (sids.has(st.id)) problems.push(`duplicate structure ${st.id}`);
      sids.add(st.id);
      if (!['wall', 'floor', 'ceiling', 'stair', 'arch', 'vault', 'kit'].includes(st.kind)) problems.push(`${st.id}: structure kind ${st.kind}`);
      if (!(Array.isArray(st.world_position) && st.world_position.length === 3 && st.world_position.every(num)) || !num(st.yaw) || !(st.spec && typeof st.spec === 'object')) problems.push(`${st.id}: structure placement`);
      for (const rid of st.replaces || []) if (!solidIds.has(rid)) problems.push(`${st.id}: replaces ${rid}, which is not a solid`);
      for (const wid of st.windows || []) if (!(doc.windows || []).some((w) => w.id === wid)) problems.push(`${st.id}: window ${wid} is not in the document`);
    }
    const m = doc.metadata;
    if (m.startFloor !== undefined) {
      // a Stage 4 slice document
      // the flag and the report are checked on their own: neither excuses the other
      if (m.bidirectionalVerified !== true) problems.push('metadata.bidirectionalVerified');
      if (doc.circulation && (doc.circulation.unreachable.length || doc.circulation.trapped.length)) problems.push('unverified circulation');
      if (!(m.startFloor >= 1 && m.endFloor <= 100 && m.endFloor - m.startFloor + 1 === m.floors.length)) problems.push('metadata.startFloor/endFloor');
      for (const f of m.floors) if (!f.stratum) problems.push(`floor ${f.floor}: stratum`);
      if (!m.deadEndSpaces.length) problems.push('metadata.deadEndSpaces');
      for (const t of doc.traversals) {
        if (t.kind !== 'pending' && t.bidirectional !== (t.direction === 'BOTH')) problems.push(t.id + ': direction mismatch');
        if (!Array.isArray(t.tags)) problems.push(`${t.id}: tags`);
      }
      if (!doc.traversals.some((t) => t.tags && t.tags.includes('SECRET_SHORTCUT'))) problems.push('no SECRET_SHORTCUT traversal');
    }
    return problems;
  }

  const api = { SCHEMA, ROLES, TRAVERSALS, exportTowerJSON, exportTowerJSONString, validateExport };
  if (isNode) module.exports = api;
  else root.TowerExport = api;
})(typeof window !== 'undefined' ? window : globalThis);

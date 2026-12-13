/*
 * Stage 3, Task 2: graybox interior props.
 *
 * A deterministic, seed-driven placer. It walks the accepted rooms of a solved tower (the Stage 2 world with its
 * inhabitant doorways and the well ledge) and furnishes them with plain primitives, every one a Box or a Cylinder with
 * real thickness (>= 0.1 m):
 *   PILLAR     Cylinder, floor to ceiling, in wide halls and rotundas
 *   ALTAR      a Box plinth with a Cylinder brazier on top, the focal point of a major chamber
 *   COVER      low Box cover / barricade / rubble, along the walls
 *
 * Hard rules, checked per attempt and again by validate():
 *   PROP_THICKNESS        no side thinner than 0.1 m
 *   PROP_FLOOR_THICKNESS  the room floor under it is >= 0.1 m thick
 *   PROP_ON_FLOOR         its base is on the floor top and its footprint lies wholly on the floor
 *   PROP_IN_ROOM          its footprint lies inside the room, 5 cm off the walls
 *   PROP_SOLID_CLEAR      it touches no wall, ceiling, stair, connector opening, ledge, inhabitant element or other prop
 *   PROP_PATH_CLEAR       it stays out of every walkable clearance zone of the room:
 *                         - an apron in front of each doorway (1.6 m deep, the door plus 0.8 m wide),
 *                         - a 1.2 m wide corridor between every pair of doorways,
 *                         - the climb / walk volume around each plank, ladder and rope, 0.8 m out,
 *                         each 2.2 m tall, so headroom on every path stays at the 2 m threshold.
 *
 * Every attempt is an immutable audit record (PROP_PLACED or PROP_REJECTED) numbered after the Stage 3 audit.
 * Pure functions: the seed is the only source of variation. Loads in the browser (window.TowerProps) and in Node.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const M = isNode ? require('./model.js') : root.TowerModel;
  const C = isNode ? require('./connect.js') : root.TowerConnect;
  const G = isNode ? require('./generate.js') : root.TowerGenerate;
  const I = isNode ? require('./inhabitants.js') : root.TowerInhabitants;
  const PW = isNode ? require('./pillars_windows.js') : root.TowerPillarsWindows;

  const DEG = 180 / Math.PI;
  const PROP = Object.freeze({
    minThick: 0.1,
    wallMargin: 0.05,
    apronDepth: 1.6, apronExtra: 0.8, corridorWidth: 1.2, elementPad: 0.8, zoneHeight: 2.2, walkHeadroom: 2.0,
    pillar: Object.freeze({ radius: 0.35, minShort: 6, minLong: 9, minRadius: 4 }),
    // Stage 4 (tower worlds): a pillar is a multi-part Generador_Pilares column; its flanks keep this far from every walkable zone and connector
    // passage. The lane itself is a clear 1.2 m (>= the 0.90 m a body needs) and a doorway apron is wider than its door, so the aisle is never
    // narrowed; 0.15 m on top keeps a pillar from touching it
    pillarMargin: 0.15,
    altar: Object.freeze({ base: [1.6, 0.9, 1.0], brazierRadius: 0.3, brazierHeight: 0.5, minArea: 30, alcoveMinArea: 20 }),
    cover: Object.freeze({ sizes: [[1.2, 0.8, 0.4], [2.0, 1.0, 0.4], [0.9, 0.5, 0.9], [1.6, 0.6, 0.5]], gap: 0.1 }),
    attempts: 6,
  });

  const v3 = (x, y, z) => ({ x, y, z });
  const r3 = (x) => Math.round(x * 1000) / 1000 + 0;
  const clone = (o) => JSON.parse(JSON.stringify(o));
  function deepFreeze(o) {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); }
    return o;
  }
  const strHash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const yawOf = (n) => Math.atan2(-n.z, n.x) * DEG; // the yaw whose local +x is the plan direction n (as world.js)
  const check = (rule, measured, op, threshold, unit) => {
    const m = typeof measured === 'number' ? r3(measured) : measured;
    const pass = op === '>=' ? m >= threshold - 1e-9 : op === '<=' ? m <= threshold + 1e-9 : m === threshold;
    return { rule, measured: m, op, threshold, unit, pass };
  };

  // ------------------------------------------------------------------ plan geometry
  /** Is the plan point inside a shape's footprint, `shrink` m from its edge? (box or cylinder, connect.js form) */
  function inFootprint(s, x, z, shrink) {
    if (s.type === 'cylinder') return Math.hypot(x - s.cx, z - s.cz) <= s.r - shrink + 1e-9;
    const q = M.rotateY({ x: x - s.cx, y: 0, z: z - s.cz }, -s.yaw);
    return Math.abs(q.x) <= s.sx / 2 - shrink + 1e-9 && Math.abs(q.z) <= s.sz / 2 - shrink + 1e-9;
  }
  /** Boundary points of a prop shape's footprint. */
  function outline(s) {
    if (s.type === 'cylinder') return Array.from({ length: 16 }, (_, k) => ({ x: s.cx + s.r * Math.cos((k * Math.PI) / 8), z: s.cz + s.r * Math.sin((k * Math.PI) / 8) }));
    return [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, -1], [0, 1], [-1, 0], [1, 0]].map(([a, b]) => {
      const p = M.rotateY(v3((a * s.sx) / 2, 0, (b * s.sz) / 2), s.yaw);
      return { x: s.cx + p.x, z: s.cz + p.z };
    });
  }
  const foot = (s) => (s.type === 'box' ? s.cy - s.sy / 2 : s.cy - s.h / 2);
  const thin = (s) => (s.type === 'box' ? Math.min(s.sx, s.sy, s.sz) : Math.min(2 * s.r, s.h));
  const boxShape = (id, kind, room, cx, y0, cz, sx, sy, sz, yaw) => ({ id, role: 'prop', kind, room, type: 'box', cx, cy: y0 + sy / 2, cz, sx, sy, sz, yaw });
  const cylShape = (id, kind, room, cx, y0, cz, r, h) => ({ id, role: 'prop', kind, room, type: 'cylinder', cx, cy: y0 + h / 2, cz, r, h, yaw: 0 });

  // ------------------------------------------------------------------ rooms and their clearance zones
  const SKIP = new Set(['free', 'zone', 'probe']);

  /** Every solid a prop must not touch: all world shapes, connector openings and ledge pieces (not the reserved volumes). */
  function blockersOf(world) {
    return [...world.allShapes({ includeFree: false }).filter((s) => !SKIP.has(s.role)), ...world.connectors.flatMap((c) => c.passage)];
  }

  function zoneBox(id, cx, cz, sx, sz, yaw, y0) {
    return { id, role: 'zone', type: 'box', cx, cy: y0 + PROP.zoneHeight / 2, cz, sx, sy: PROP.zoneHeight, sz, yaw };
  }

  /** Doorways of a room: every used connection point, plus the well ledge's door. Plan position, outward normal, width. */
  function portalsOf(world, space) {
    const out = [];
    for (const cp of space.connectionPoints) {
      if (world.portalState(space.id, cp.id).state !== 'USED') continue;
      out.push({ id: cp.id, x: cp.position.x, z: cp.position.z, n: v3(cp.normal.x, 0, cp.normal.z), width: cp.clearWidth });
    }
    for (const win of world.windows || []) {
      if (win.space === space.id && win.mode === 'TRAVERSAL_PORTAL') {
        const d = win.desc;
        out.push({ id: win.id, x: d.position.x, z: d.position.z, n: v3(d.normal.x, 0, d.normal.z), width: d.openingSize.width });
      }
    }
    const L = world.wellLedge;
    if (L && L.door.space === space.id) out.push({ id: L.door.id, x: L.door.position.x, z: L.door.position.z, n: v3(L.door.normal.x, 0, L.door.normal.z), width: L.door.width });
    return out;
  }

  /** The walkable clearance zones of a room (role zone), see the header. */
  function zonesOf(room, elementZones) {
    const zones = [];
    const y0 = room.floorTop;
    const inner = room.portals.map((p) => ({ id: p.id, x: p.x - p.n.x * 0.6, z: p.z - p.n.z * 0.6 }));
    for (const p of room.portals) {
      const d = PROP.apronDepth;
      zones.push(zoneBox(`zone.${p.id}.apron`, p.x - p.n.x * d / 2, p.z - p.n.z * d / 2, d, p.width + PROP.apronExtra, yawOf(p.n), y0));
    }
    for (let i = 0; i < inner.length; i++) {
      for (let j = i + 1; j < inner.length; j++) {
        const a = inner[i];
        const b = inner[j];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        if (len < 1e-6) continue;
        const dir = v3((b.x - a.x) / len, 0, (b.z - a.z) / len);
        zones.push(zoneBox(`zone.${a.id}~${b.id}`, (a.x + b.x) / 2, (a.z + b.z) / 2, len, PROP.corridorWidth, yawOf(dir), y0));
      }
    }
    for (const z of elementZones) zones.push(z);
    return zones;
  }

  /** Plank, ladder and rope: an axis-aligned zone around each element, 0.8 m out, from its lowest point to 2.2 m above. */
  function elementZones(stage3) {
    return stage3.elements.map((el) => {
      const pts = el.parts.flatMap((d) => I.samplePart(I.fromDescription(d), 0.5));
      const xs = pts.map((p) => p.x); const ys = pts.map((p) => p.y); const zs = pts.map((p) => p.z);
      const pad = PROP.elementPad;
      const x0 = Math.min(...xs) - pad; const x1 = Math.max(...xs) + pad;
      const z0 = Math.min(...zs) - pad; const z1 = Math.max(...zs) + pad;
      const y0 = Math.min(...ys) - 0.1;
      return { id: `zone.${el.id}`, role: 'zone', type: 'box', cx: (x0 + x1) / 2, cy: y0 + (Math.max(...ys) + PROP.zoneHeight - y0) / 2, cz: (z0 + z1) / 2, sx: x1 - x0, sy: Math.max(...ys) + PROP.zoneHeight - y0, sz: z1 - z0, yaw: 0 };
    });
  }

  function roomsOf(world, result, stage3) {
    const kinds = new Map(result.graph.nodes.map((n) => [n.id, n.kind]));
    const ez = elementZones(stage3);
    const rooms = [];
    for (const [id, space] of world.spaces) {
      const sw = C.spaceWorld(space);
      const floor = sw.solids.find((s) => s.role === 'floor');
      const ceiling = sw.solids.find((s) => s.role === 'ceiling');
      const free = sw.free;
      if (!floor || !ceiling || !free) continue;
      const room = { id, kind: kinds.get(id) || 'room', floor, ceiling, free, floorTop: C.yRange(floor)[1], ceilY: C.yRange(ceiling)[0], portals: portalsOf(world, space) };
      room.zones = zonesOf(room, ez);
      rooms.push(room);
    }
    return rooms;
  }

  // ------------------------------------------------------------------ the rules
  /** All rule checks for a prop group (its shapes move together). */
  function judge(group, room, blockers, placed) {
    const checks = [];
    const own = new Set(group.map((s) => s.id));
    checks.push(check('PROP_THICKNESS', Math.min(...group.map(thin)), '>=', PROP.minThick, 'm'));
    checks.push(check('PROP_FLOOR_THICKNESS', C.yRange(room.floor)[1] - C.yRange(room.floor)[0], '>=', 0.1, 'm'));
    const base = group.filter((s) => Math.abs(foot(s) - room.floorTop) < 1e-6);
    const lowest = Math.min(...group.map(foot));
    const onFloor = base.length > 0 && Math.abs(lowest - room.floorTop) < 1e-6 && base.every((s) => outline(s).every((p) => inFootprint(room.floor, p.x, p.z, 0)));
    checks.push(check('PROP_ON_FLOOR', onFloor ? 0 : 1, '<=', 0, 'violations'));
    const inRoom = (group.probes || group).every((s) => outline(s).every((p) => inFootprint(room.free, p.x, p.z, PROP.wallMargin)));
    checks.push(check('PROP_IN_ROOM', inRoom ? 0 : 1, '<=', 0, 'violations'));
    // a Stage 4 pillar is ~20 parts; its envelope (socle, shaft cylinder, abacus: group.probes) contains them all, so it is what meets the world.
    // The cheap, usually decisive checks (the walkable zones and lanes) come first and a failure ends the judgement at once.
    const probe = group.probes || group;
    const hit = [];
    const zhit = [];
    const pillar = Boolean(group.probes);
    const zoneCheck = () => {
      for (const s of probe) for (const z of room.zones) if (C.overlaps(s, z, 0.002)) zhit.push(z.id);
      checks.push(check('PROP_PATH_CLEAR', new Set(zhit).size, '<=', 0, 'zones'));
    };
    const marginCheck = () => {
      const m = PROP.pillarMargin;
      const wide = probe.map((x) => (x.type === 'cylinder' ? { ...x, r: x.r + m } : { ...x, sx: x.sx + 2 * m, sz: x.sz + 2 * m }));
      const lanes = room.lanes || (room.lanes = [...room.zones, ...blockers.filter((o) => o.role === 'passage')]);
      const mhit = new Set();
      for (const s of wide) for (const z of lanes) if (C.overlaps(s, z, 0.002)) mhit.add(z.id);
      checks.push(check('PILLAR_WALK_MARGIN', mhit.size, '<=', 0, 'lanes'));
      zhit.push(...mhit);
    };
    const solidCheck = () => {
      for (const s of probe) {
        for (const o of blockers) if (C.overlaps(s, o, 0.002)) hit.push(o.id);
        for (const o of placed) if (!own.has(o.id) && C.overlaps(s, o, 0.002)) hit.push(o.id);
      }
      checks.push(check('PROP_SOLID_CLEAR', new Set(hit).size, '<=', 0, 'overlaps'));
    };
    const done = () => ({ checks, hits: [...new Set(hit)].sort(), zones: [...new Set(zhit)].sort() });
    if (pillar) {
      if (checks.some((c) => !c.pass)) return done();
      marginCheck(); // the lanes include every walkable zone, widened by the margin: it implies PROP_PATH_CLEAR
      if (checks.some((c) => !c.pass)) return done();
      checks.push(check('PROP_PATH_CLEAR', 0, '<=', 0, 'zones'));
      solidCheck();
      return done();
    }
    solidCheck();
    zoneCheck();
    return { checks, hits: [...new Set(hit)].sort(), zones: [...new Set(zhit)].sort() };
  }

  // ------------------------------------------------------------------ candidates
  const interiorBox = (room) => room.free.type === 'box';
  const dims = (room) => (interiorBox(room) ? { a: Math.max(room.free.sx, room.free.sz), b: Math.min(room.free.sx, room.free.sz) } : { a: 2 * room.free.r, b: 2 * room.free.r });
  /** Room plan point from interior-frame coordinates (u along the room's local x, w along local z). */
  const at = (room, u, w) => {
    const p = M.rotateY(v3(u, 0, w), room.free.yaw || 0);
    return { x: room.free.cx + p.x, z: room.free.cz + p.z };
  };

  // Stage 4 pillar shapes: a part of buildPillar as a world shape (box or cylinder), turned with the room
  const pillarShape = (room, k, part, p) => {
    const o = M.rotateY(v3(part.ox, 0, part.oz), 0);
    const id = `prop.${room.id}.pillar${k}.${part.name}`;
    return part.type === 'box'
      ? boxShape(id, part.role, room.id, p.x + o.x, room.floorTop + part.y0, p.z + o.z, 2 * part.a, part.y1 - part.y0, 2 * part.a, room.free.yaw || 0)
      : cylShape(id, part.role, room.id, p.x + o.x, room.floorTop + part.y0, p.z + o.z, part.r, part.y1 - part.y0);
  };
  /**
   * The envelope of a pillar: a box over its whole plinth (the widest slab), a cylinder over its whole shaft (ribs included) and a box over its
   * whole capital (the abacus). Every part lies inside one of them, so a clear envelope is a clear pillar.
   */
  const pillarProbes = (group, built, p, room, k) => {
    const span = (list) => ({ y0: Math.min(...list.map((x) => x.cy - (x.type === 'box' ? x.sy : x.h) / 2)), y1: Math.max(...list.map((x) => x.cy + (x.type === 'box' ? x.sy : x.h) / 2)) });
    const probes = [];
    for (const [i, role] of [[0, 'pillar_plinth'], [2, 'pillar_capital']]) {
      const list = group.filter((x) => x.kind === role);
      const wide = list.filter((x) => x.type === 'box').sort((a, b) => b.sx - a.sx)[0];
      if (!list.length || !wide) continue;
      const sp = span(list);
      probes.push({ ...wide, id: `prop.${room.id}.pillar${k}.env${i}`, cy: (sp.y0 + sp.y1) / 2, sy: sp.y1 - sp.y0 });
    }
    const shaft = group.filter((x) => x.kind === 'pillar_shaft');
    const sp = span(shaft);
    probes.push({ ...cylShape(`prop.${room.id}.pillar${k}.env1`, 'pillar_shaft', room.id, p.x, sp.y0, p.z, built.radius, sp.y1 - sp.y0), kind: 'pillar_shaft' });
    return probes;
  };

  /** Nudges tried, in order, when a colonnade slot is blocked: along the row, then across it. Deterministic: no random draw decides a pillar. */
  const NUDGES = [[0, 0], [0.5, 0], [-0.5, 0], [1.0, 0], [-1.0, 0], [1.5, 0], [-1.5, 0], [0, 0.35], [0.5, 0.35], [-0.5, 0.35], [1.0, 0.35], [-1.0, 0.35], [1.5, 0.35], [-1.5, 0.35]];

  function pillarSlots(room, rng, tower) {
    const d = PROP.pillar;
    if (tower) return colonnadeSlots(room, rng, tower);
    const wide = interiorBox(room) ? (dims(room).b >= d.minShort && dims(room).a >= d.minLong) : room.free.r >= d.minRadius;
    if (!wide) return [];
    const four = rng() < 0.5;
    const spots = []; // interior-frame coordinates [u, w]
    if (interiorBox(room)) {
      const f = room.free;
      const long = f.sx >= f.sz;
      const L = long ? f.sx : f.sz;
      const W = long ? f.sz : f.sx;
      const fa = 0.3 + rng() * 0.08;
      const pts = four ? [[-1, -1], [-1, 1], [1, -1], [1, 1]] : [[-1, 1], [1, -1]]; // along the long axis, across it
      for (const [s, t] of pts) spots.push(long ? [s * fa * L, t * 0.3 * W] : [t * 0.3 * W, s * fa * L]);
    } else {
      const n = four ? 4 : 2;
      const a0 = Math.floor(rng() * 4) * 90 + 45;
      for (let k = 0; k < n; k++) {
        const ang = (a0 + (k * 360) / n) / DEG;
        spots.push([0.55 * room.free.r * Math.cos(ang), -0.55 * room.free.r * Math.sin(ang)]);
      }
    }
    return spots.map(([u, w], k) => ({
      kind: 'pillar',
      meta: null,
      make: function (jit) {
        const p = at(room, u + jit.x, w + jit.z);
        return [cylShape(`prop.${room.id}.pillar${k}`, 'pillar', room.id, p.x, room.floorTop, p.z, d.radius, room.ceilY - room.floorTop)];
      },
    }));
  }

  /**
   * Stage 4: the structural colonnade of a chamber. A hall or wing gets two rows of pillars along its long axis, inset from the side walls
   * by the pillar's own footprint plus 0.6 m; a rotunda a ring of six at its perimeter, inset the same way. Slots are fixed by the room, not
   * by luck: a slot that a doorway lane blocks is nudged along the row (NUDGES) before it is given up.
   */
  function colonnadeSlots(room, rng, tower) {
    const rules = PW.PILLAR_RULES[tower.stratum];
    const H = room.ceilY - room.floorTop;
    const probe = PW.buildPillar(PW.pillarSpec(tower.masterSeed, tower.floor, `${room.id}.pillar0`, H, tower.stratum));
    const inset = probe.footprint + 0.6;
    const spots = []; // interior-frame coordinates [u, w]
    if (interiorBox(room)) {
      const f = room.free;
      const long = f.sx >= f.sz;
      const L = long ? f.sx : f.sz;
      const W = long ? f.sz : f.sx;
      if (W < 2 * inset + 1.6 || L < 7) return [];
      const bays = rng() < rules.fourChance ? 3 : 2;
      const pitch = Math.min(3.4, (L - 2 * (inset + 0.3)) / (bays - 1));
      for (const t of [-1, 1]) {
        for (let b = 0; b < bays; b++) {
          const u = (b - (bays - 1) / 2) * pitch;
          const w = t * (W / 2 - inset);
          spots.push(long ? [u, w] : [w, u]);
        }
      }
    } else {
      const r = room.free.r;
      if (r < 3.4) return [];
      const rho = r - inset;
      const a0 = Math.floor(rng() * 6) * 10 + 15;
      for (let k = 0; k < 6; k++) {
        const ang = (a0 + k * 60) / DEG;
        spots.push([rho * Math.cos(ang), -rho * Math.sin(ang)]);
      }
    }
    const slots = spots.map(([u, w], k) => ({
      kind: 'pillar',
      meta: null,
      attempts: NUDGES.length,
      make: function (jit, attempt) {
        const [nu, nw] = NUDGES[attempt % NUDGES.length];
        const long = !interiorBox(room) || room.free.sx >= room.free.sz;
        // across the row the nudge goes towards the nearer side wall (box) or the rotunda wall (outwards): a pillar only ever gets closer to the wall
        const wall = interiorBox(room) ? (long ? w : u) : Math.hypot(u, w);
        const out = interiorBox(room) ? Math.sign(wall) * nw : nw;
        const p = interiorBox(room)
          ? at(room, long ? u + nu : u + out, long ? w + out : w + nu)
          : at(room, u + (u / Math.hypot(u, w)) * out - (w / Math.hypot(u, w)) * nu, w + (w / Math.hypot(u, w)) * out + (u / Math.hypot(u, w)) * nu);
        const built = this.built || (this.built = PW.buildPillar(PW.pillarSpec(tower.masterSeed, tower.floor, `${room.id}.pillar${k}`, H, tower.stratum)));
        this.meta = { id: `prop.${room.id}.pillar${k}`, room: room.id, floor: tower.floor, stratum: tower.stratum, flutes: built.spec.flutes, state: built.spec.state, radius: built.radius, height: built.height, parts: built.parts.length, ribs: built.ribs };
        const group = built.parts.map((part) => pillarShape(room, k, part, p));
        group.probes = pillarProbes(group, built, p, room, k);
        return group;
      },
    }));
    // A hall whose doorway lanes cross every row slot still gets its columns: up to three fallback pillars, each taking the first free spot of
    // a fixed grid (0.5 m) of the room, side-wall spots first. They are tried only while the room holds fewer than three.
    if (interiorBox(room)) {
      const f = room.free;
      const long = f.sx >= f.sz;
      const L = long ? f.sx : f.sz;
      const W = long ? f.sz : f.sx;
      const grid = [];
      const tight = probe.footprint + 0.15; // the fallback may stand closer to a wall than a row does
      for (let u = -(L / 2 - tight); u <= L / 2 - tight + 1e-9; u += 0.5) for (let w = -(W / 2 - tight); w <= W / 2 - tight + 1e-9; w += 0.5) grid.push([u, w]);
      grid.sort((p, q) => Math.abs(q[1]) - Math.abs(p[1]) || p[0] - q[0] || p[1] - q[1]);
      for (let k = spots.length; k < spots.length + 3; k++) {
        slots.push({
          kind: 'pillar', meta: null, attempts: grid.length, fallback: true,
          make: function (jit, attempt) {
            const [u, w] = grid[attempt];
            const p = at(room, long ? u : w, long ? w : u);
            const built = this.built || (this.built = PW.buildPillar(PW.pillarSpec(tower.masterSeed, tower.floor, `${room.id}.pillar${k}`, H, tower.stratum)));
            this.meta = { id: `prop.${room.id}.pillar${k}`, room: room.id, floor: tower.floor, stratum: tower.stratum, flutes: built.spec.flutes, state: built.spec.state, radius: built.radius, height: built.height, parts: built.parts.length, ribs: built.ribs };
            const group = built.parts.map((part) => pillarShape(room, k, part, p));
            group.probes = pillarProbes(group, built, p, room, k);
            return group;
          },
        });
      }
    }
    return slots;
  }

  function altarSlot(room, rng) {
    const d = PROP.altar;
    const area = interiorBox(room) ? room.free.sx * room.free.sz : Math.PI * room.free.r * room.free.r;
    // Stage 4: a dead-end alcove is always furnished with an altar plinth and brazier as its landmark (a smaller room is enough)
    const alcove = room.kind === 'alcove' && area >= d.alcoveMinArea;
    if (!alcove && (area < d.minArea || !['hall', 'rotunda', 'wing', 'room'].includes(room.kind))) return null;
    const yaw0 = Math.floor(rng() * 4) * 90;
    const radius = (interiorBox(room) ? Math.min(room.free.sx, room.free.sz) : 2 * room.free.r) / 2;
    return {
      kind: 'altar',
      make: (jit, attempt) => {
        // attempt 0 is the centre; later attempts walk a seeded ring around it
        const ang = attempt === 0 ? 0 : ((attempt * 72 + (jit.a || 0)) / DEG);
        const rr = attempt === 0 ? 0 : radius * 0.45;
        const p = at(room, rr * Math.cos(ang), rr * Math.sin(ang));
        const yaw = (room.free.yaw || 0) + yaw0;
        const top = room.floorTop + d.base[1];
        return [
          boxShape(`prop.${room.id}.altar.base`, 'altar_base', room.id, p.x, room.floorTop, p.z, d.base[0], d.base[1], d.base[2], yaw),
          cylShape(`prop.${room.id}.altar.brazier`, 'brazier', room.id, p.x, top, p.z, d.brazierRadius, d.brazierHeight),
        ];
      },
    };
  }

  function coverSlot(room, rng, index) {
    const sz = PROP.cover.sizes[Math.min(PROP.cover.sizes.length - 1, Math.floor(rng() * PROP.cover.sizes.length))];
    const kind = sz[1] <= 0.6 ? (sz[0] <= 1.0 ? 'rubble' : 'cover') : (sz[0] >= 2 ? 'barricade' : 'cover');
    const side = Math.floor(rng() * (interiorBox(room) ? 4 : 12));
    const along = rng() * 2 - 1;
    return {
      kind,
      make: (jit) => {
        const g = PROP.cover.gap;
        let p; let yaw;
        if (interiorBox(room)) {
          const f = room.free;
          const horizontal = side % 2 === 0; // a wall at +-z (long side) or +-x
          const sign = side < 2 ? 1 : -1;
          const span = horizontal ? f.sx : f.sz;
          const free = Math.max(0, span / 2 - sz[0] / 2 - 0.2);
          const t = (along + jit.x * 0.2) * free;
          const off = (horizontal ? f.sz : f.sx) / 2 - g - sz[2] / 2;
          p = horizontal ? at(room, t, sign * off) : at(room, sign * off, t);
          yaw = (f.yaw || 0) + (horizontal ? 0 : 90);
        } else {
          const ang = (side * 30) / DEG;               // wall k of a rotunda faces plan direction (cos 30k, -sin 30k)
          // the box corners stay inside the round interior: the radius to the outer corner is at most r - gap
          const off = Math.sqrt(Math.max(0, (room.free.r - 0.1) ** 2 - (sz[0] / 2) ** 2)) - sz[2] / 2;
          p = at(room, off * Math.cos(ang), -off * Math.sin(ang));
          yaw = side * 30 + 90;                        // the box's length runs along the wall
        }
        return [boxShape(`prop.${room.id}.${kind}${index}`, kind, room.id, p.x, room.floorTop, p.z, sz[0], sz[1], sz[2], yaw)];
      },
    };
  }

  // ------------------------------------------------------------------ the placer
  /**
   * placeProps(result, stage3, options) -> frozen { seed, baseSteps, props, audit, stats }
   * `result` is the Stage 2 result, `stage3` the solved tower of inhabitants.solve (an empty one is fine). options.config is passed
   * to the world replay. The same seed and tower always give the same props.
   */
  function placeProps(result, stage3, options = {}) {
    const st = stage3 || { audit: [], elements: [], apertures: [], edges: result.edges };
    const world = I.inhabitedWorld(result, st, options);
    const blockers = blockersOf(world);
    // Stage 4: options.rooms (a Set of ids) restricts the furnishing to the rooms a slice owns; seam stand-ins stay bare
    const rooms = roomsOf(world, result, st).filter((r) => !options.rooms || options.rooms.has(r.id));
    const placed = [];
    const seen = []; // what a later prop is judged against: a pillar by its envelope (a pillar is ~20 parts and every part would be tested)
    const pillars = [];
    const audit = [];
    const base = result.audit.length + st.audit.length + (world.windowPlan ? world.windowPlan.audit.length : 0);
    const towerSeed = /^T100:(.*)$/.exec(String(result.seed));
    const record = (state, ids, c, reason, ref) => {
      audit.push(deepFreeze({
        stepIndex: base + audit.length + 1, attempt: ref.attempt, state, involvedIds: ids, rule: c.rule, measured: c.measured, op: c.op, threshold: c.threshold, unit: c.unit,
        reason, tag: state === 'PROP_PLACED' ? null : 'PROP_NOT_PLACED', ref: clone({ stage: 'prop', ...ref }),
      }));
    };
    const seed = G.seedToInt(result.seed);
    const stats = { rooms: rooms.length, placed: 0, rejected: 0, abandoned: 0, byKind: {} };

    for (const room of rooms) {
      const rng = G.mulberry32((seed ^ strHash(room.id) ^ 0x9e3779b9) >>> 0);
      // only what can touch a prop of this room: a prop lies inside the room's free volume, so a blocker that does not overlap that volume cannot
      // overlap the prop (overlap is monotone under containment): walls, other rooms and far stairs drop out here
      const near = blockers.filter((o) => C.overlaps(room.free, o, 0.002));
      const slots = [];
      const altar = altarSlot(room, rng);
      if (altar) slots.push(altar);
      const rf = towerSeed ? /^[HRWA](\d+)$/.exec(room.id) : null;
      const tower = rf ? { masterSeed: towerSeed[1], floor: Number(rf[1]), stratum: PW.stratumOfFloor(Number(rf[1])) } : null;
      slots.push(...pillarSlots(room, rng, tower));
      const covers = 1 + Math.floor(rng() * 3);
      for (let i = 0; i < covers; i++) slots.push(coverSlot(room, rng, i));
      let columns = 0;
      room.lanes = null;
      for (const slot of slots) {
        if (slot.fallback && columns >= 3) continue;
        let done = false;
        let lastFail = null;
        for (let attempt = 0; attempt < (slot.attempts || PROP.attempts) && !done; attempt++) {
          const jit = attempt === 0 ? { x: 0, z: 0, a: 0 } : { x: (rng() - 0.5) * 1.5, z: (rng() - 0.5) * 1.5, a: Math.floor(rng() * 72) };
          const group = slot.make(jit, attempt);
          const ids = group.map((s) => s.id);
          let { checks, hits, zones } = judge(group, room, near, seen);
          let failed = checks.find((c) => !c.pass);
          if (!failed) {
            // Stage 4: the exported prop is rounded to 1 mm, so it must also pass as rounded (a prop touching a zone edge could not)
            const rg = group.map((s) => shapeOf(describe(s)));
            if (group.probes) rg.probes = group.probes.map((s) => shapeOf(describe(s)));
            const rounded = judge(rg, room, near, seen);
            if (rounded.checks.some((c) => !c.pass)) ({ checks, hits, zones } = rounded);
            failed = checks.find((c) => !c.pass);
          }
          // a rejected pillar is logged by its envelope (socle, shaft, abacus): the ~20 parts of an unplaced column are not worth the bytes
          const ref = { room: room.id, kind: slot.kind, attempt, shapes: (failed && group.probes ? group.probes : group).map((s) => describe(s)) };
          if (failed && slot.fallback) {
            // a fallback pillar walks a 0.5 m grid: one record for the slot, not one per grid spot
            stats.rejected++;
            lastFail = { ids, failed, checks, ref, spots: attempt + 1 };
            continue;
          }
          if (failed) {
            stats.rejected++;
            record('PROP_REJECTED', ids, failed, `${slot.kind} in ${room.id} rejected: ${failed.rule} measured ${failed.measured} ${failed.unit}, required ${failed.op} ${failed.threshold}${hits.length ? `; touches ${hits.slice(0, 3).join(', ')}` : ''}${zones.length ? `; blocks ${zones.slice(0, 3).join(', ')}` : ''}.`, { ...ref, failed: checks.filter((c) => !c.pass).map((c) => c.rule) });
            continue;
          }
          placed.push(...group);
          seen.push(...(group.probes || group));
          if (slot.meta) { pillars.push(slot.meta); columns++; }
          stats.placed++;
          stats.byKind[slot.kind] = (stats.byKind[slot.kind] || 0) + 1;
          record('PROP_PLACED', ids, { rule: 'PROP_RULES', measured: 0, op: '<=', threshold: 0, unit: 'rules failed' }, `${slot.kind} placed in ${room.id}: on the floor, inside the room, clear of every solid and walkable zone.`, { ...ref, failed: [] });
          done = true;
        }
        if (!done && lastFail) {
          const f = lastFail.failed;
          record('PROP_REJECTED', lastFail.ids, f, `${slot.kind} in ${room.id} rejected on all ${lastFail.spots} grid spots; the last one failed ${f.rule} (measured ${f.measured} ${f.unit}, required ${f.op} ${f.threshold}).`,
            { ...lastFail.ref, attempt: lastFail.spots - 1, failed: lastFail.checks.filter((c) => !c.pass).map((c) => c.rule) });
        }
        if (!done) stats.abandoned++;
      }
    }
    return deepFreeze(clone({ seed: result.seed, baseSteps: base, props: placed.map(describe), ...(towerSeed ? { pillars } : {}), audit, stats }));
  }

  // ------------------------------------------------------------------ JSON form, and back
  function describe(s) {
    const base = { id: s.id, role: 'prop', kind: s.kind, room: s.room };
    return s.type === 'box'
      ? { ...base, type: 'box', center: { x: r3(s.cx), y: r3(s.cy), z: r3(s.cz) }, size: { x: r3(s.sx), y: r3(s.sy), z: r3(s.sz) }, yawDeg: r3(s.yaw) }
      : { ...base, type: 'cylinder', center: { x: r3(s.cx), y: r3(s.cy), z: r3(s.cz) }, radius: r3(s.r), height: r3(s.h), yawDeg: 0 };
  }
  const shapeOf = (d) => (d.type === 'box'
    ? { id: d.id, role: 'prop', kind: d.kind, room: d.room, type: 'box', cx: d.center.x, cy: d.center.y, cz: d.center.z, sx: d.size.x, sy: d.size.y, sz: d.size.z, yaw: d.yawDeg }
    : { id: d.id, role: 'prop', kind: d.kind, room: d.room, type: 'cylinder', cx: d.center.x, cy: d.center.y, cz: d.center.z, r: d.radius, h: d.height, yaw: 0 });

  /** Independent audit: rebuild the world and the zones and check every prop again. Returns problem strings. */
  function validate(result, stage3, props, options = {}) {
    const st = stage3 || { audit: [], elements: [], apertures: [], edges: result.edges };
    const world = I.inhabitedWorld(result, st, options);
    const blockers = blockersOf(world);
    const rooms = new Map(roomsOf(world, result, st).map((r) => [r.id, r]));
    const shapes = props.props.map(shapeOf);
    const problems = [];
    const groups = new Map();
    for (const s of shapes) {
      const key = s.id.replace(/\.(base|brazier|plinth\d+|shaft\d+|flute\d+|capital\d+)$/, '');
      (groups.get(key) || groups.set(key, []).get(key)).push(s);
    }
    for (const group of groups.values()) {
      const room = rooms.get(group[0].room);
      if (!room) { problems.push(`${group[0].id}: room ${group[0].room} is not in the world`); continue; }
      const others = shapes.filter((s) => !group.includes(s));
      const { checks } = judge(group, room, blockers, others);
      for (const c of checks) if (!c.pass) problems.push(`${group[0].id}: ${c.rule} (${c.measured} ${c.op} ${c.threshold})`);
    }
    return problems;
  }

  const api = { PROP, placeProps, validate, shapeOf, describe, roomsOf };
  if (isNode) module.exports = api;
  else root.TowerProps = api;
})(typeof window !== 'undefined' ? window : globalThis);

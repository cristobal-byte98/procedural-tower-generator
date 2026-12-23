/*
 * Stage 2, Task 1: seed-deterministic multi-space cluster generator.
 * Pure functions, no Date, no Math.random. Loads in the browser (window.TowerCluster) and in Node.
 *
 * Input is an explicit topological graph (nodes with a placement recipe, required edges). Spaces are
 * placed one at a time into a WorldState. A placement is accepted only when Task 1 shell rules, global
 * solid clearance and structural support (bearing, two-end bridge, cantilever, or a ground-founded
 * pier) all hold. Each required edge is then connected with the Stage 1 + landing connectors. When the
 * direct connector fails, ONE intermediate landing/gallery space is tried (1-hop detour). An edge that
 * is still unresolved stays PENDING and is tagged NEEDS_INHABITANT_ACCESS (ropes, ladders, planks: Stage 3).
 * Every decision is an immutable AuditRecord. Geometry is boxes and cylinders only.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const M = isNode ? require('./model.js') : root.TowerModel;
  const C = isNode ? require('./connect.js') : root.TowerConnect;
  const W = isNode ? require('./world.js') : root.TowerWorld;
  const G = isNode ? require('./generate.js') : root.TowerGenerate;
  const { buildSpace, round } = M;

  const TAG = 'NEEDS_INHABITANT_ACCESS';
  const v = (x, y, z) => ({ x, y, z });
  const snap = (x, step = 0.25) => Math.round(x / step) * step + 0;
  const pick = (rng, list) => list[Math.min(list.length - 1, Math.floor(rng() * list.length))];

  // ------------------------------------------------------------------ tunables (provisional)

  /**
   * Stage 2 cluster parameters. The Stage 1 generator drew pedestal sizes from [0.9, 0.85, 0.7] of the floor
   * side and column radii from [0.75, 0.65, 0.5], and SUPPORT_COVERAGE caused 39% of its rejections.
   * These are larger, so a ground-founded space is never rejected for coverage. They live here only:
   * the Stage 1 CONFIG and GEN tables are untouched.
   */
  const CLUSTER = Object.freeze({
    height: 4,                        // m, interior height of every cluster space
    shell: Object.freeze({ wall: 0.25, floor: 0.5, ceiling: 0.5 }),
    pedestalScale: [0.95, 0.9, 0.85], // box pedestal side / floor side (Stage 1: 0.9, 0.85, 0.7)
    columnScale: [0.85, 0.8, 0.75],   // cylinder column radius / floor radius (Stage 1: 0.75, 0.65, 0.5)
    pierScale: [0.9, 0.85, 0.8],      // ground-founded pier side / floor side
    massHeight: 3,                    // m, pedestal height under a ground-level floor
    maxNodeAttempts: 6,               // attempts, bounded re-rolls of one node
    maxBridgeSpan: 8.0,               // m
    maxCantilever: 2.5,               // m
    portalWidth: 2, portalHeight: 2.6, cylPortalWidth: 1.6,
    detourLengths: [4, 5],            // m, interior length of the intermediate space along the walk
    detourWidth: 6,                   // m, interior width across the walk
    detourSplit: [0.5, 0.25, 0.75, 0, 1], // share of the free gap placed before the intermediate space
    maxDetours: 1,                    // intermediate spaces per failing edge (fixed: one hop)
    maxDetourLog: 6,                  // candidate rejections written to the log per failing edge
  });

  // ------------------------------------------------------------------ the explicit target graph

  /**
   * Five spaces on two internal elevations (0 and +5 m). H and R stand on the ground; G is carried by a
   * ground-founded pier; U is a balcony cantilevered off H's roof; V is a loft resting on R's roof.
   * Edges are required. dir is the direction from a to b. slotOffset moves an opening along its wall (positive = along the wall's +offset direction, which flips between the two faces of an edge).
   */
  const DEFAULT_GRAPH = Object.freeze({
    id: 'tower5',
    name: 'Hall, rotunda, gallery, balcony, loft',
    nodes: [
      { id: 'H', name: 'Hall', kind: 'hall', shape: 'box', level: 0, support: 'GROUND', size: { width: [9], depth: [7] } },
      { id: 'R', name: 'Rotunda', kind: 'rotunda', shape: 'cylinder', level: 0, support: 'GROUND', size: { radius: [4, 4.5] },
        place: { type: 'beside', of: 'H', gap: [0, 3, 4.5, 6], lateral: [0, 0, 0.25, 0.5] } },
      { id: 'G', name: 'Gallery', kind: 'gallery', shape: 'box', level: 5, support: 'PIER', size: { width: [10, 11], depth: [5, 6] },
        place: { type: 'beside', of: 'H', gap: [8, 8.5, 9, 10, 13], lateral: [0, 0, 0.25, 0.5] } },
      { id: 'U', name: 'Balcony', kind: 'balcony', shape: 'box', support: 'WORLD', size: { width: [5], depth: [7] },
        place: { type: 'stacked', on: 'H', overhang: { dir: '+X', amount: [1.5, 2, 2.5, 3] }, shift: [0, 0.5, 1, -0.5] } },
      { id: 'V', name: 'Loft', kind: 'loft', shape: 'box', support: 'WORLD', size: { width: [6], depth: [5] },
        place: { type: 'stacked', on: 'R', shiftX: [0, 0.5, 1, 1.5], shift: [0, 0, 0.5] } },
    ],
    edges: [
      { id: 'H-R', a: 'H', b: 'R', dir: '+X' },
      { id: 'H-G', a: 'H', b: 'G', dir: '+Z' },
      { id: 'G-U', a: 'G', b: 'U', dir: '-Z' },
      { id: 'U-V', a: 'U', b: 'V', dir: '+X' },
    ],
    slotOffset: { 'H.H-G': -3, 'G.H-G': 3, 'G.G-U': -3.5 },
  });

  /** A four-space variant: no loft, so only the balcony overhang is stacked. */
  const COMPACT_GRAPH = Object.freeze({
    id: 'tower4',
    name: 'Hall, rotunda, gallery, balcony',
    nodes: DEFAULT_GRAPH.nodes.filter((n) => n.id !== 'V'),
    edges: DEFAULT_GRAPH.edges.filter((e) => e.id !== 'U-V'),
    slotOffset: DEFAULT_GRAPH.slotOffset,
  });


  /**
   * A full tower: `floors` stacked floors, each 5 m apart (4 m interior + 0.5 m floor + 0.5 m ceiling).
   * Per floor f: hall H<f> (stacked on H<f-1>), rotunda R<f> (stacked on R<f-1>) joined by a same-level corridor
   * HR<f>; from floor 1 up, gallery G<f> stacked on G<f-1> (G1 on a ground pier) reached from H<f-1> by the
   * multi-flight stair S<f> and joined back to H<f> by corridor C<f>. Stairs alternate between the left and
   * right opening of the hall's north wall, so two stairs never share a column; corridors use the middle one.
   */
  function towerGraph(floors, opts = {}) {
    if (opts.tuned) return tunedTowerGraph(floors);
    const FLOOR = 5;
    const nodes = [];
    const edges = [];
    const slotOffset = {};
    const stairX = (f) => (f % 2 === 1 ? -3 : 3); // x of stair S<f> on the hall's north wall
    for (let f = 0; f < floors; f++) {
      nodes.push(f === 0
        ? { id: 'H0', name: 'Hall 0', kind: 'hall', shape: 'box', level: 0, support: 'GROUND', size: { width: [9], depth: [7] } }
        : { id: `H${f}`, name: `Hall ${f}`, kind: 'hall', shape: 'box', support: 'WORLD', size: { width: [9], depth: [7] }, place: { type: 'stacked', on: `H${f - 1}`, shiftX: [0], shift: [0] } });
      nodes.push(f === 0
        ? { id: 'R0', name: 'Rotunda 0', kind: 'rotunda', shape: 'cylinder', level: 0, support: 'GROUND', size: { radius: [4, 4.5] }, place: { type: 'beside', of: 'H0', gap: [0, 3, 4.5, 6], lateral: [0, 0, 0.25, 0.5] } }
        : { id: `R${f}`, name: `Rotunda ${f}`, kind: 'rotunda', shape: 'cylinder', support: 'WORLD', size: { radius: [4.5] }, place: { type: 'stacked', on: `R${f - 1}`, shiftX: [0], shift: [0] } });
      edges.push({ id: `HR${f}`, a: `H${f}`, b: `R${f}`, dir: '+X' });
      if (f >= 1) {
        // the gallery is placed before the hall of its own floor, so the hall can aim its corridor opening at it
        nodes.splice(nodes.length - 2, 0, f === 1
          ? { id: 'G1', name: 'Gallery 1', kind: 'gallery', shape: 'box', level: FLOOR, support: 'PIER', size: { width: [10], depth: [6] }, place: { type: 'beside', of: 'H0', gap: [8, 8, 8.5, 10], lateral: [0, 0, 0.25, 0.5] } }
          : { id: `G${f}`, name: `Gallery ${f}`, kind: 'gallery', shape: 'box', support: 'WORLD', size: { width: [10], depth: [6] }, place: { type: 'stacked', on: `G${f - 1}`, shiftX: [0], shift: [0] } });
        edges.push({ id: `S${f}`, a: `H${f - 1}`, b: `G${f}`, dir: '+Z' });
        edges.push({ id: `C${f}`, a: `G${f}`, b: `H${f}`, dir: '-Z' });
        slotOffset[`H${f - 1}.S${f}`] = stairX(f);
        slotOffset[`G${f}.S${f}`] = -stairX(f);
      }
    }
    return Object.freeze({ id: `tower${floors}f`, name: `${floors}-floor tower`, nodes, edges, slotOffset, floors });
  }
  const TOWER3_GRAPH = towerGraph(3);
  const TOWER4_GRAPH = towerGraph(4);

  /**
   * The uniform tower with the two Task 2 root-cause fixes and nothing else: the ground rotunda's sideways
   * offset is kept inside the portal alignment tolerance, every upper rotunda is aligned to the hall actually
   * placed on its own floor (not copied from the rotunda below), and the gallery gap never exceeds the 8 m a
   * corridor can span. Same floors, same edges, same order as towerGraph(floors).
   */
  function tunedTowerGraph(floors) {
    const base = towerGraph(floors);
    const nodes = base.nodes.map((n) => {
      if (n.id === 'R0') return { ...n, place: { ...n.place, lateral: [0, 0, 0.25, 0.5], clampLateral: 0.25 } };
      if (/^R\d+$/.test(n.id)) return { ...n, place: { ...n.place, align: `HR${n.id.slice(1)}` } };
      if (n.id === 'G1') return { ...n, place: { ...n.place, gap: [7.75, 8, 8, 7.75], clampLateral: 0.25 } };
      return n;
    });
    return Object.freeze({ ...base, id: `tower${floors}t`, name: `${floors}-floor tower (tuned)`, nodes });
  }

  /**
   * Stage 2 Task 2: a seed-driven tower whose floors differ.
   *
   * The hall column H (10 x 7) and the rotunda column R (aligned on every floor to the hall actually placed)
   * stack in the middle. Wings alternate between the two long sides of the hall, so every floor's plan differs
   * from the one below:
   *   - L side (north or south, from the seed): an L-turn stair core. The stair leaves the hall face at x = +3.5,
   *     climbs 4 m, turns 90 degrees on a 2 x 2 m landing (left on one side, right on the other) and climbs 4 m
   *     more into the long east face of a wing yawed 90 or 270 degrees that sits only 1 to 2 m off the hall.
   *     A 6 m climb needs a 10 m walk but only 6 m of depth beside the hall (a straight stair needs 9 m).
   *   - straight side: a straight two-flight stair across an 8 m open well (a bridge span) into a wing yawed 0
   *     or 180 degrees. The well beside the stair is a reserved vertical shaft from the ground to the top floor.
   * Floor-to-floor heights are drawn per floor: 4 to 6 m for an L-turn floor, 4 to 5 m for a straight one (the
   * most a straight stair fits in 8 m). The top floor is always reached by an L-turn, so the floor below the top
   * has a straight-side wing; a balcony is cantilevered off that wing's roof over the well on the top floor.
   * Wings are carried by slab-grounded piers: on the roof of the wing two floors down, or on the ground.
   * Required: every hall-rotunda corridor, stair, return corridor and the balcony corridor. Optional: a stair
   * from the floor below the top up to the balcony, across the well: it may only fail cleanly (PENDING).
   */
  function variedTowerGraph(floors, seed) {
    if (floors < 3) throw new Error('A varied tower needs at least 3 floors');
    const rng = G.mulberry32((G.seedToInt(seed) ^ 0x5bd1e995) >>> 0);
    const T = floors - 1;
    const sL = rng() < 0.5 ? 1 : -1;                   // L side: +1 north (+Z), -1 south
    const sS = -sL;
    const faceL = sL > 0 ? '+Z' : '-Z';
    const faceS = sS > 0 ? '+Z' : '-Z';
    const kind = (f) => ((T - f) % 2 === 0 ? 'L' : 'STRAIGHT');
    const heights = [];
    for (let k = 0; k < T; k++) heights.push(pick(rng, kind(k + 1) === 'L' ? [4, 4.5, 5, 5.5, 6] : [4, 4.5, 5]));
    const ys = [0];
    heights.forEach((h, k) => ys.push(ys[k] + h));
    const inner = (k) => (k < T ? heights[k] - 1 : CLUSTER.height);
    const tS = pick(rng, [1, 1.5, 2]);              // L wing: corridor gap to the hall
    const uW = pick(rng, [0, 0.5]);                 // straight wing: shift along the hall face
    const yawL = pick(rng, [90, 270]);
    const yawS = pick(rng, [0, 180]);
    const yawU = pick(rng, [0, 180]);
    const ov = pick(rng, [1.5, 2, 2.5]);            // balcony overhang over the well
    const off = (face, x) => (face === '+Z' ? x : -x); // opening offset on a +-Z hall face for a world x
    const Z = (s, t) => s * (3.5 + CLUSTER.shell.wall + t);                  // world z of a point t m out from the hall face on side s

    const nodes = [];
    const edges = [];
    const slotOffset = {};
    nodes.push({ id: 'H0', name: 'Hall 0', kind: 'hall', shape: 'box', level: 0, height: inner(0), support: 'GROUND', size: { width: [10], depth: [7] } });
    nodes.push({ id: 'R0', name: 'Rotunda 0', kind: 'rotunda', shape: 'cylinder', level: 0, height: inner(0), support: 'GROUND', size: { radius: [4, 4.5] },
      place: { type: 'beside', of: 'H0', gap: [0, 3, 4.5, 6], lateral: [0, 0, 0.25, 0.5], clampLateral: 0.25 } });
    edges.push({ id: 'HR0', a: 'H0', b: 'R0', dir: '+X' });
    for (let f = 1; f <= T; f++) {
      const L = kind(f) === 'L';
      const s = L ? sL : sS;
      const face = L ? faceL : faceS;
      const wing = L
        ? { id: `W${f}`, name: `Wing ${f} (L-turn core)`, kind: 'wing', shape: 'box', height: inner(f), support: 'FOUNDED', size: { width: [10], depth: [6] },
          place: { type: 'at', x: -5, z: Z(s, tS + 5 + CLUSTER.shell.wall), level: ys[f], yaw: yawL, aim: { [`S${f}`]: { x: -1.5, z: Z(s, 5) }, [`C${f}`]: { x: -3.5, z: Z(s, tS) } } } }
        : { id: `W${f}`, name: `Wing ${f} (straight core)`, kind: 'wing', shape: 'box', height: inner(f), support: 'FOUNDED', size: { width: [10], depth: [6] },
          place: { type: 'at', x: uW, z: Z(s, 11 + CLUSTER.shell.wall), level: ys[f], yaw: yawS, aim: { [`C${f}`]: { x: 0, z: Z(s, 8) } } } };
      nodes.push(wing);
      nodes.push({ id: `H${f}`, name: `Hall ${f}`, kind: 'hall', shape: 'box', height: inner(f), support: 'WORLD', size: { width: [10], depth: [7] }, place: { type: 'stacked', on: `H${f - 1}`, shiftX: [0], shift: [0] } });
      nodes.push({ id: `R${f}`, name: `Rotunda ${f}`, kind: 'rotunda', shape: 'cylinder', height: inner(f), support: 'WORLD', size: { radius: [4.5] }, place: { type: 'stacked', on: `R${f - 1}`, shiftX: [0], shift: [0], align: `HR${f}` } });
      edges.push(L
        ? { id: `S${f}`, a: `H${f - 1}`, b: `W${f}`, dir: face, faceA: face, faceB: '+X', stair: 'L_TURN' }
        : { id: `S${f}`, a: `H${f - 1}`, b: `W${f}`, dir: face, stair: 'STRAIGHT' });
      edges.push({ id: `C${f}`, a: `W${f}`, b: `H${f}`, dir: OPP[face] });
      edges.push({ id: `HR${f}`, a: `H${f}`, b: `R${f}`, dir: '+X' });
      slotOffset[`H${f - 1}.S${f}`] = off(face, 3.5);
    }
    // the balcony: on the top floor, on the roof of the straight-side wing below, overhanging the well
    nodes.push({ id: `U${T}`, name: `Balcony ${T}`, kind: 'balcony', shape: 'box', height: inner(T), support: 'WORLD', size: { width: [10], depth: [5] },
      place: { type: 'at', x: 0, z: Z(sS, 10.5 + CLUSTER.shell.wall - ov), level: ys[T], yaw: yawU, shiftAxis: 'z', shift: [0, 0.5 * sS, 1 * sS], aim: { [`X${T}`]: { x: -3.5, z: Z(sS, 8 - ov) } } } });
    edges.push({ id: `B${T}`, a: `H${T}`, b: `U${T}`, dir: faceS });
    edges.push({ id: `X${T}`, a: `H${T - 1}`, b: `U${T}`, dir: faceS, optional: true, crossing: 'WELL' });
    slotOffset[`H${T - 1}.X${T}`] = off(faceS, -3.5);
    // the open well beside the straight stairs: x -5.25 .. -1.5, from the hall face 8 m out, ground to the top floor
    const top = ys[T] - CLUSTER.shell.floor;
    const bottom = C.STAGE2.groundY;
    const voids = [{ id: 'WELL.void', name: 'Open well', after: 'H0', kind: 'shaft',
      center: v(-3.375, (top + bottom) / 2, Z(sS, 4)), size: v(3.75, top - bottom, 8), yawDeg: 0 }];
    const plan = {
      lSide: faceL, straightSide: faceS, kinds: Array.from({ length: T }, (_, i) => kind(i + 1)), heights, levels: ys,
      wingYaw: { L: yawL, STRAIGHT: yawS }, balconyYaw: yawU, balconyOverhang: ov, lCorridorGap: tS, straightWingShift: uW,
    };
    return Object.freeze({ id: `tower${floors}v`, name: `${floors}-floor varied tower`, varied: true, floors, nodes, edges, slotOffset, voids, plan });
  }
  /** Seed-driven graph descriptors: generateCluster builds the graph from the seed. */
  const VARIED3_GRAPH = Object.freeze({ id: 'tower3v', name: 'Full tower: 3 floors (varied, L-turn)', build: (seed) => variedTowerGraph(3, seed) });
  const VARIED4_GRAPH = Object.freeze({ id: 'tower4v', name: 'Full tower: 4 floors (varied, L-turn)', build: (seed) => variedTowerGraph(4, seed) });
  const TUNED3_GRAPH = tunedTowerGraph(3);
  const TUNED4_GRAPH = tunedTowerGraph(4);

  /**
   * Which spaces can be walked to from the first one over ACCEPTED edges (a detour counts as one link).
   * options.requiredOnly walks only required edges: the structural ascent path, without optional shortcuts.
   */
  // Evaluate physically realized edges. Persistent gates open only from their
  // specified endpoint. Each reachable state must have a route back to root.
  function circulation(nodes, edges, root, maxStates = 50000) {
    const ids = new Set(nodes);
    if (!ids.has(root)) throw new Error('Unknown circulation origin ' + root);
    const adj = new Map(nodes.map(id => [id, []]));
    const locks = new Map();
    for (const e of edges) {
      if (!ids.has(e.a) || !ids.has(e.b)) throw new Error('Missing endpoint ' + e.id);
      if (!['BOTH', 'A_TO_B', 'B_TO_A'].includes(e.direction || 'BOTH')) throw new Error('Invalid direction ' + e.id);
      if (e.initialState === 'LOCKED') {
        if (![e.a, e.b].includes(e.unlockFrom)) throw new Error('Invalid unlock endpoint ' + e.id);
        locks.set(e.id, 1n << BigInt(locks.size));
      }
      adj.get(e.a).push([e.b, e]);
      adj.get(e.b).push([e.a, e]);
    }
    const seen = new Map(), low = new Map(), bridges = [], joints = new Set();
    function visit(id, parent) {
      const order = seen.size;
      seen.set(id, order); low.set(id, order);
      let children = 0;
      for (const [next, e] of adj.get(id)) {
        if (e === parent) continue;
        if (!seen.has(next)) {
          children++;
          visit(next, e);
          low.set(id, Math.min(low.get(id), low.get(next)));
          if (low.get(next) > order) bridges.push(e.id);
          if (parent && low.get(next) >= order) joints.add(id);
        } else low.set(id, Math.min(low.get(id), seen.get(next)));
      }
      if (!parent && children > 1) joints.add(id);
    }
    let components = 0;
    for (const id of ids) if (!seen.has(id)) { components++; visit(id, null); }
    const states = [], byKey = new Map(), distances = new Map();
    function state(id, flags, distance) {
      const key = JSON.stringify([id, String(flags)]);
      if (byKey.has(key)) return byKey.get(key);
      if (states.length >= maxStates) throw new Error('Progression state budget exceeded');
      const item = { id, flags, distance, previous: [] };
      if (!distances.has(id)) distances.set(id, distance);
      states.push(item); byKey.set(key, item);
      return item;
    }
    state(root, 0n, 0);
    for (const s of states) {
      for (const [next, e] of adj.get(s.id)) {
        if ((e.requires || []).some(k => !(s.flags & (locks.get(k) || 0n)))) continue;
        const bit = locks.get(e.id);
        if (bit && !(s.flags & bit)) {
          if (s.id === e.unlockFrom) state(s.id, s.flags | bit, s.distance + 1).previous.push(s);
          continue;
        }
        if (e.direction === 'A_TO_B' && s.id !== e.a || e.direction === 'B_TO_A' && s.id !== e.b) continue;
        state(next, s.flags, s.distance + 1).previous.push(s);
      }
    }
    const safe = new Set(states.filter(s => s.id === root));
    for (const s of safe) for (const prev of s.previous) safe.add(prev);
    const deadEnds = nodes.filter(id => adj.get(id).length === 1);
    return { nodes: ids.size, edges: edges.length, components, cycles: edges.length - ids.size + components,
      bridges: bridges.sort(), articulationPoints: [...joints].sort(), deadEnds, deadEndRatio: deadEnds.length / ids.size,
      shortestActions: Object.fromEntries(distances), reachable: [...distances.keys()],
      unreachable: nodes.filter(id => !distances.has(id)),
      trapped: [...new Set(states.filter(s => !safe.has(s)).map(s => s.id))] };
  }

  function reachability(result, options = {}) {
    const nodes = result.graph.nodes.map(n => n.id);
    const active = result.edges.filter(e => e.state === 'ACCEPTED' && (!options.requiredOnly || e.required !== false));
    const seen = new Set(circulation(nodes, active, nodes[0]).reachable);
    const placed = new Set(result.nodes.filter((n) => n.status === 'PLACED').map((n) => n.id));
    return { reachable: [...seen].filter((id) => placed.has(id)), unreachable: result.graph.nodes.map((n) => n.id).filter((id) => !seen.has(id)) };
  }

  /** Placed spaces grouped by floor elevation, lowest first. */
  function floorsOf(result) {
    const w = replayWorld(result);
    const by = new Map();
    for (const sp of w.spaces.values()) {
      const y = sp.position.y;
      if (!by.has(y)) by.set(y, []);
      by.get(y).push(sp.id);
    }
    return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([level, spaces]) => ({ level, spaces }));
  }

  const DIRS = { '+X': v(1, 0, 0), '-X': v(-1, 0, 0), '+Z': v(0, 0, 1), '-Z': v(0, 0, -1) };
  const OPP = { '+X': '-X', '-X': '+X', '+Z': '-Z', '-Z': '+Z' };
  const SEG = { '+X': 0, '-Z': 3, '-X': 6, '+Z': 9 }; // 12-wall ring: segment k faces az = 30 k degrees
  const faceOf = (n) => (Math.abs(n.x) > Math.abs(n.z) ? (n.x > 0 ? '+X' : '-X') : (n.z > 0 ? '+Z' : '-Z'));
  const alongOf = (n) => v(n.z, 0, -n.x); // direction of a positive opening offset (see model.js FACES)
  const dot2 = (a, b) => a.x * b.x + a.z * b.z;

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
  const clone = (o) => JSON.parse(JSON.stringify(o));

  // ------------------------------------------------------------------ definitions

  function incident(graph, id) {
    return graph.edges.filter((e) => e.a === id || e.b === id);
  }

  /** World face of a node's opening for an edge: the edge direction, unless the edge names the face (L-turn stairs). */
  const worldFaceOf = (e, nodeId) => (e.a === nodeId ? (e.faceA || e.dir) : (e.faceB || OPP[e.dir]));
  /** The local face of a box yawed by `yaw` that looks along a world face direction. */
  const localFace = (face, yaw) => (yaw ? faceOf(M.rotateY(DIRS[face], -yaw)) : face);

  function pointsFor(graph, node, offsets = {}, yaw = 0) {
    return incident(graph, node.id).map((e) => {
      const face = worldFaceOf(e, node.id);
      if (node.shape === 'cylinder') {
        return { id: e.id, segment: SEG[face], sill: 0, width: CLUSTER.cylPortalWidth, height: CLUSTER.portalHeight };
      }
      const off = offsets[e.id] ?? graph.slotOffset[`${node.id}.${e.id}`] ?? 0;
      return { id: e.id, face: localFace(face, yaw), offset: off, sill: 0, width: CLUSTER.portalWidth, height: CLUSTER.portalHeight };
    });
  }

  /** Support masses authored in the space's local frame. WORLD spaces author none: the world carries them. */
  function supportFor(node, def, y, p, groundY) {
    const t = def.shell;
    const box = (id, hgt, sx, sz) => ({ id, role: 'support', type: 'box', center: v(0, -t.floor - hgt / 2, 0), size: v(sx, hgt, sz), yawDeg: 0 });
    if (node.support === 'WORLD') return { mode: 'RESTS_ON', masses: [] };
    if (def.shape === 'cylinder') {
      const floorR = (def.interior.radius + t.wall) / Math.cos(Math.PI / 12);
      return { mode: 'CANTILEVER', masses: [{ id: `${def.id}.column`, role: 'support', type: 'cylinder', center: v(0, -t.floor - CLUSTER.massHeight / 2, 0), radius: floorR * p.columnScale, height: CLUSTER.massHeight, yawDeg: 0 }] };
    }
    const ow = def.interior.width + 2 * t.wall;
    const od = def.interior.depth + 2 * t.wall;
    if (node.support === 'PIER') {
      const hgt = y - t.floor - groundY;
      return { mode: 'RESTS_ON', masses: [box(`${def.id}.pier`, hgt, ow * p.pierScale, od * p.pierScale)] };
    }
    return { mode: 'RESTS_ON', masses: [box(`${def.id}.pedestal`, CLUSTER.massHeight, ow * p.pedestalScale, od * p.pedestalScale)] };
  }

  function makeDef(graph, node, p, position, offsets, groundY, extra = {}) {
    const shell = { ...CLUSTER.shell, ...(node.shell || {}) }; // node.shell (grid tower): thicker walls for this room
    const height = node.height ?? CLUSTER.height;
    const yaw = extra.yaw ?? 0;
    const def = {
      id: node.id, name: node.name, shape: node.shape, position, yawDeg: yaw, shell,
      interior: node.shape === 'box' ? { width: p.width, depth: p.depth, height } : { radius: p.radius, height },
    };
    if (extra.pierHeight !== undefined) {
      // a slab-grounded pier (FOUNDED support): a box under the floor down to the founding level
      const hgt = extra.pierHeight;
      const ow = def.interior.width + 2 * shell.wall;
      const od = def.interior.depth + 2 * shell.wall;
      def.support = hgt > 0.01
        ? { mode: 'RESTS_ON', masses: [{ id: `${def.id}.pier`, role: 'support', type: 'box', center: v(0, -shell.floor - hgt / 2, 0), size: v(ow * p.pierScale, hgt, od * p.pierScale), yawDeg: 0 }] }
        : { mode: 'RESTS_ON', masses: [] };
    } else {
      def.support = supportFor(node, def, position.y, p, groundY);
    }
    def.connectionPoints = pointsFor(graph, node, offsets, yaw);
    return def;
  }

  /** Offset that slides a box opening along its wall so its centre lands on the world point `target` (x, z). */
  function aimOffset(graph, node, p, pos, groundY, extra, edgeId, target, offsets) {
    const probe = buildSpace(makeDef(graph, node, p, pos, { ...offsets, [edgeId]: 0 }, groundY, extra));
    const mine = probe.connectionPoints.find((c) => c.id === `${node.id}.${edgeId}`);
    return dot2(v(target.x - mine.position.x, 0, target.z - mine.position.z), alongOf(mine.normal));
  }

  /** Draw every parameter in a fixed order so the stream consumed per attempt never depends on the node. */
  function sampleParams(rng, node) {
    const s = node.size || {};
    const pl = node.place || {};
    const ov = pl.overhang || {};
    return {
      width: pick(rng, s.width || [0]), depth: pick(rng, s.depth || [0]), radius: pick(rng, s.radius || [0]),
      pedestalScale: pick(rng, CLUSTER.pedestalScale), columnScale: pick(rng, CLUSTER.columnScale), pierScale: pick(rng, node.pierScale || CLUSTER.pierScale), // node.pierScale (Stage 4): a narrower pier keeps a rope's drop clear; one draw either way
      gap: pick(rng, pl.gap || [0]), lateral: pick(rng, pl.lateral || [0]),
      overhang: pick(rng, ov.amount || [0]), shift: pick(rng, pl.shift || [0]), shiftX: pick(rng, pl.shiftX || [0]),
    };
  }

  const outerHalf = (def, axis) => {
    if (def.shape === 'cylinder') return (def.interior.radius + def.shell.wall) / Math.cos(Math.PI / 12);
    return (axis === 'x' ? def.interior.width : def.interior.depth) / 2 + def.shell.wall;
  };

  /** Position and slot offsets for one proposal of a node, given what is already in the world. */
  function place(graph, node, p, world, groundY) {
    const pl = node.place;
    if (!pl) {
      return { def: makeDef(graph, node, p, v(0, node.level, 0), {}, groundY), note: { type: 'root' } };
    }
    const partnerEdges = incident(graph, node.id).filter((e) => world.spaces.has(e.a === node.id ? e.b : e.a));
    if (pl.type === 'at') return placeAt(graph, node, p, world, groundY, partnerEdges);
    const host = world.spaces.get(pl.type === 'beside' ? pl.of : pl.on);
    if (!host) return { missing: pl.type === 'beside' ? pl.of : pl.on };

    if (pl.type === 'beside') {
      const edge = incident(graph, node.id).find((e) => e.a === pl.of || e.b === pl.of);
      const pp = host.connectionPoints.find((c) => c.id === `${host.id}.${edge.id}`);
      const n = v(Math.round(pp.normal.x), 0, Math.round(pp.normal.z));
      const probe = buildSpace(makeDef(graph, node, p, v(0, node.level, 0), {}, groundY));
      const mine = probe.connectionPoints.find((c) => c.id === `${node.id}.${edge.id}`);
      const zhat = v(-n.z, 0, n.x);
      // clampLateral (Stage 2 Task 2): a sideways offset is kept inside the portal alignment tolerance, on the snap lattice
      const lateral = pl.clampLateral !== undefined ? Math.sign(p.lateral) * Math.min(Math.abs(p.lateral), pl.clampLateral) : p.lateral;
      const tx = pp.position.x + n.x * p.gap + zhat.x * lateral;
      const tz = pp.position.z + n.z * p.gap + zhat.z * lateral;
      const pos = v(snap(tx - mine.position.x), node.level, snap(tz - mine.position.z));
      return { def: makeDef(graph, node, p, pos, {}, groundY), note: { type: 'beside', of: pl.of, gap: p.gap, lateral } };
    }

    // stacked: floor underside sits on the host's roof; position follows the host
    const y = round(host.position.y + host.interior.height + host.shell.ceiling + CLUSTER.shell.floor);
    const probeDef = makeDef(graph, node, p, v(0, y, 0), {}, groundY);
    let x;
    let z;
    if (pl.overhang) {
      const dir = DIRS[pl.overhang.dir];
      const ax = dir.x !== 0 ? 'x' : 'z';
      const along = ax === 'x' ? host.position.x : host.position.z;
      const lat = ax === 'x' ? host.position.z : host.position.x;
      const centre = along + dir[ax] * (outerHalf(host, ax) - outerHalf(probeDef, ax) + p.overhang);
      x = ax === 'x' ? centre : lat + p.shift;
      z = ax === 'x' ? lat + p.shift : centre;
    } else {
      x = host.position.x + p.shiftX;
      z = host.position.z + p.shift;
    }
    let aligned = null;
    if (pl.align) {
      // Stage 2 Task 2: line this space's opening up with the partner that is ACTUALLY placed on this floor,
      // instead of copying the host's position (which repeats the host's misalignment on every floor).
      const e = incident(graph, node.id).find((x2) => x2.id === pl.align);
      const other = e && world.spaces.get(e.a === node.id ? e.b : e.a);
      if (other) {
        const theirs = other.connectionPoints.find((c) => c.id === `${other.id}.${e.id}`);
        const probe = buildSpace(makeDef(graph, node, p, v(snap(x), y, snap(z)), {}, groundY));
        const mine = probe.connectionPoints.find((c) => c.id === `${node.id}.${e.id}`);
        const al = alongOf(theirs.normal);
        const want = dot2(v(theirs.position.x - mine.position.x, 0, theirs.position.z - mine.position.z), al);
        const lim = pl.alignMax ?? 1;
        const d = Math.max(-lim, Math.min(lim, want));
        x += al.x * d;
        z += al.z * d;
        aligned = round(d, 3);
      }
    }
    const pos = v(snap(x), y, snap(z));
    // Aim each opening that faces an already placed partner: slide it along its wall as far as the jamb allows.
    const offsets = {};
    if (node.shape === 'box') {
      const probe = buildSpace(makeDef(graph, node, p, pos, {}, groundY));
      for (const e of partnerEdges) {
        const other = world.spaces.get(e.a === node.id ? e.b : e.a);
        const theirs = other.connectionPoints.find((c) => c.id === `${other.id}.${e.id}`);
        const mine = probe.connectionPoints.find((c) => c.id === `${node.id}.${e.id}`);
        const al = alongOf(mine.normal);
        const base = graph.slotOffset[`${node.id}.${e.id}`] ?? 0;
        const want = base + dot2(v(theirs.position.x - mine.position.x, 0, theirs.position.z - mine.position.z), al);
        const half = (Math.abs(mine.normal.x) > 0.5 ? p.depth : p.width) / 2 - CLUSTER.portalWidth / 2 - M.RULES.minJamb - 0.05;
        offsets[e.id] = round(Math.max(-half, Math.min(half, want)), 3);
      }
    }
    const note = { type: 'stacked', on: pl.on, overhang: p.overhang, shift: p.shift, shiftX: p.shiftX };
    if (aligned !== null) note.aligned = aligned;
    return { def: makeDef(graph, node, p, pos, offsets, groundY), note };
  }

  /**
   * Explicit placement (varied towers): a position, a level and a yaw from the graph. Openings with an aim target
   * slide onto it; openings toward a placed partner across a straight walk slide onto the partner's opening.
   * FOUNDED support builds a slab-grounded pier: down to the top of the highest solid below, or groundY when
   * nothing is below; the pier is rejected if it would enter any void.
   */
  function placeAt(graph, node, p, world, groundY, partnerEdges) {
    const pl = node.place;
    const yaw = pl.yaw || 0;
    const pos = v(snap(pl.x + (pl.shiftAxis === 'x' ? p.shift : 0)), pl.level, snap(pl.z + (pl.shiftAxis === 'z' ? p.shift : 0)));
    const extra = { yaw };
    const note = { type: 'at', yaw };
    let pier = null;
    if (node.support === 'FOUNDED') {
      const t = { ...CLUSTER.shell, ...(node.shell || {}) };
      const ow = (p.width + 2 * t.wall) * p.pierScale;
      const od = (p.depth + 2 * t.wall) * p.pierScale;
      const foot = { id: `${node.id}.footprint`, type: 'box', cx: pos.x, cy: 0, cz: pos.z, sx: ow, sy: 1, sz: od, yaw };
      const under = pos.y - t.floor;
      if (node.foundationY !== undefined) {
        // Stage 4: the founding level belongs to the tower's schedule (the roof of the room two floors down, or the ground), not to
        // whatever this slice happens to contain, so a floor is built the same way in every slice
        pier = node.foundationY >= under - 0.01
          ? { found: true, base: node.foundationY, height: 0, foundation: 'SCHEDULE', coverage: 1, voidHits: [] }
          : C.foundPier(foot, under, [], { groundY: node.foundationY, voids: world.voids({ exclude: [node.id] }), tol: world.config.collisionTol, minFoundation: world.config.pierMinFoundation });
      } else {
        pier = world.pierUnder(foot, under, { exclude: [node.id] });
      }
      extra.pierHeight = pier.found ? round(pier.height, 6) : 0;
      note.pier = { foundation: pier.found ? pier.foundation : 'NONE', height: round(extra.pierHeight), coverage: round(pier.coverage || 0), voids: pier.voidHits || [] };
    }
    const offsets = {};
    for (const e of incident(graph, node.id)) {
      const aim = pl.aim && pl.aim[e.id];
      if (aim) offsets[e.id] = round(aimOffset(graph, node, p, pos, groundY, extra, e.id, aim, offsets), 3);
      else if (partnerEdges.includes(e) && !e.faceA && !e.faceB) {
        const other = world.spaces.get(e.a === node.id ? e.b : e.a);
        const theirs = other.connectionPoints.find((c) => c.id === `${other.id}.${e.id}`);
        offsets[e.id] = round(aimOffset(graph, node, p, pos, groundY, extra, e.id, theirs.position, offsets), 3);
      }
    }
    return { def: makeDef(graph, node, p, pos, offsets, groundY, extra), note, pier };
  }

  /** Replace the space's own support result by the world's (for spaces that author no support mass). */
  function settle(space, sup) {
    space.support = { mode: sup.mode, checks: sup.checks, pass: sup.pass, carriedBy: sup.carriedBy || [] };
    space.valid = space.checks.every((c) => c.pass) && sup.pass;
    return space;
  }

  /** Task 1 rules, overlap with everything placed, and structural support. Returns { ok, rule, ... }. */
  function validatePlacement(world, space, node, cfg, pier = null) {
    if (pier) {
      // slab-grounded pier rules come first: they explain the rejection better than the overlap they cause
      const pc = pier.found
        ? [M.check('PIER_VOID_CLEAR', pier.voidHits.length, '<=', 0, 'voids'), M.check('PIER_FOUNDATION', pier.coverage, '>=', cfg.pierMinFoundation, 'ratio')]
        : [M.check('PIER_FOUNDATION', 0, '>=', 1, 'founding levels')];
      const pf = firstFail(pc);
      if (pf) return { ok: false, stage: 'support', fail: pier.voidHits && pier.voidHits.length ? { ...pf, detail: pier.voidHits.slice(0, 4).join('; ') } : pf };
    }
    const bad = firstFail([...space.checks, ...space.connectionPoints.flatMap((c) => c.checks.filter((k) => !k.pass))]);
    if (bad) return { ok: false, stage: 'space', fail: bad };
    const hits = world.hitsFor(space, { tol: cfg.collisionTol });
    if (hits.length) return { ok: false, stage: 'overlap', hits: hits.slice(0, 8) };
    let sup;
    if (node.support === 'WORLD' || (node.support === 'FOUNDED' && !space.supportMasses.length)) {
      sup = world.structuralSupportFor(space, { maxBridgeSpan: CLUSTER.maxBridgeSpan, maxCantilever: CLUSTER.maxCantilever });
      // Stage 4: a scheduled founding level stands for the roof below when that roof belongs to the neighbouring slice
      if (!sup.pass && node.support === 'FOUNDED' && node.foundationY !== undefined) sup = { mode: 'BEARING', checks: [], pass: true, carriedBy: ['SCHEDULE'] };
    } else {
      sup = { mode: space.support.mode === 'CANTILEVER' ? 'CANTILEVER' : 'BEARING', checks: space.support.checks, pass: space.support.pass, carriedBy: space.supportMasses.map((m) => m.id) };
    }
    if (!sup.pass) return { ok: false, stage: 'support', fail: firstFail(sup.checks), sup };
    return { ok: true, sup };
  }

  // ------------------------------------------------------------------ generator

  /** world.connect with an optional founding-level override (Stage 4: an L-turn landing's pier stands on a scheduled level, not on whatever the window holds below it). */
  function connectWith(world, a, b, pa, pb, groundY) {
    if (groundY === undefined) return world.connect(a, b, pa, pb, { commit: true });
    const old = world.config.groundY;
    world.config.groundY = groundY;
    try { return world.connect(a, b, pa, pb, { commit: true }); } finally { world.config.groundY = old; }
  }

  /**
   * generateCluster(seed, options)
   *   options.graph      target graph (default DEFAULT_GRAPH)
   *   options.config     connect.js CONFIG overrides (on top of C.STAGE2)
   *   options.detour     false switches the 1-hop detour off
   *   options.maxNodeAttempts  re-rolls per node (default CLUSTER.maxNodeAttempts)
   * Returns a JSON-safe, deep-frozen result.
   */
  function generateCluster(seed, options = {}) {
    const source = options.graph || DEFAULT_GRAPH;
    // A seed-driven graph (varied towers) is built from the seed first; the built graph is stored in the result.
    const graph = typeof source.build === 'function' ? source.build(seed) : source;
    const cfg = { ...C.CONFIG, ...C.STAGE2, ...(options.config || {}) };
    const groundY = cfg.groundY;
    const maxNode = Math.max(1, Math.floor(options.maxNodeAttempts ?? CLUSTER.maxNodeAttempts));
    const detourOn = options.detour !== false;
    const rng = G.mulberry32(G.seedToInt(seed));
    const world = new W.WorldState({ config: cfg });
    const audit = [];
    const events = [];       // commits in order, for replay: { step, kind, ... }
    const nodes = [];        // { id, node, status, attempts, support }
    const edges = [];
    const detours = [];
    let detourCount = 0;
    const processed = new Set();

    const add = (attempt, state, ids, rule, measured, op, threshold, unit, reason, ref = {}, tag = null) => {
      audit.push(deepFreeze({
        stepIndex: audit.length + 1, attempt, state, involvedIds: [...ids], rule, measured, op, threshold, unit, reason, tag,
        ref: clone({ attempt, ...ref }),
      }));
    };
    const step = () => audit.length;

    // ---------------------------------------------------------------- nodes
    for (const node of graph.nodes) {
      const rec = { id: node.id, node: node.id, kind: node.kind, status: 'UNPLACED', attempts: 0, support: null };
      nodes.push(rec);
      for (let k = 1; k <= maxNode && rec.status !== 'PLACED'; k++) {
        const p = sampleParams(options.nodeRng ? options.nodeRng(node, k) : rng, node); // Stage 4: a per-node stream keeps a node independent of the others
        const placed = place(graph, node, p, world, groundY);
        rec.attempts = k;
        if (placed.missing) {
          add(k, 'REJECTED', [node.id], 'ANCHOR_PLACED', 0, '>=', 1, 'spaces', `${node.id} is placed relative to ${placed.missing}, which is not in the world.`, { stage: 'node', node: node.id });
          break;
        }
        const def = placed.def;
        const dims = def.shape === 'box' ? `${def.interior.width} x ${def.interior.depth} box` : `radius ${def.interior.radius} cylinder`;
        add(k, 'PROPOSED', [node.id], 'NODE_ATTEMPT', k, '<=', maxNode, 'attempts',
          `${node.name} (${node.id}) attempt ${k} of ${maxNode}: ${dims} at (${def.position.x}, ${def.position.y}, ${def.position.z}), support ${node.support}.`,
          { stage: 'node', node: node.id, def, note: placed.note });
        const space = buildSpace(def);
        // Stage 4: a ghost is a seam stand-in (a neighbouring slice's room, kept only so doorways and stairs are carved): no support rules
        const res = node.ghost ? { ok: true, sup: { mode: 'GHOST', checks: [], pass: true, carriedBy: [] } } : validatePlacement(world, space, node, cfg, placed.pier);
        if (!res.ok) {
          if (res.stage === 'overlap') {
            add(k, 'REJECTED', [node.id], 'SPACE_SOLID_OVERLAP', res.hits.length, '<=', 0, 'overlaps',
              `${node.id} interpenetrates the world: ${res.hits.slice(0, 3).map((h) => `${h[0]} x ${h[1]}`).join('; ')}.`,
              { stage: 'overlap', node: node.id, def, collisions: res.hits });
          } else {
            const f = res.fail;
            add(k, 'REJECTED', [node.id], f.rule, f.measured, f.op, f.threshold, f.unit, failText(f), { stage: res.stage, node: node.id, def });
          }
          continue;
        }
        settle(space, res.sup);
        world.addSpace(space, { force: true });
        rec.status = 'PLACED';
        rec.support = res.sup.mode;
        add(k, 'ACCEPTED', [node.id], 'NODE_PLACED', 0, '<=', 0, 'rules failed',
          `${node.id} placed on level ${def.position.y} m; structural support ${res.sup.mode}${res.sup.carriedBy && res.sup.carriedBy.length ? ` (${res.sup.carriedBy.slice(0, 3).join(', ')})` : ''}.`,
          { stage: 'node', node: node.id, def, support: res.sup.mode });
        events.push({ step: step(), kind: 'space', id: node.id, def, support: res.sup.mode, ...(node.ghost ? { ghost: true } : {}), ...(res.sup.carriedBy && res.sup.carriedBy[0] === 'SCHEDULE' ? { scheduled: true } : {}) });
        // open shafts reserved once their anchor space exists: nothing may be built, bridged or founded inside them
        for (const vd of (graph.voids || []).filter((x) => x.after === node.id)) {
          world.addVoid(vd);
          add(0, 'ACCEPTED', [vd.id], 'SHAFT_RESERVED', 0, '<=', 0, 'solids inside',
            `${vd.name || vd.id}: open vertical void ${vd.size.x} x ${vd.size.y} x ${vd.size.z} m reserved; no solid, connector or pier may enter it.`, { stage: 'void', void: vd.id });
          events.push({ step: step(), kind: 'void', void: vd });
        }
      }
      if (rec.status !== 'PLACED') {
        add(rec.attempts, 'PENDING', [node.id], 'NODE_PLACEMENT', rec.attempts, '>=', maxNode, 'attempts',
          `${node.id} could not be placed in ${rec.attempts} attempt(s). Its required edges stay PENDING.`, { stage: 'node-final', node: node.id }, TAG);
      }
      processed.add(node.id);

      // Edges whose two ends have both been processed: connect them, or leave them PENDING if an end is missing.
      for (const e of graph.edges) {
        if (edges.some((x) => x.id === e.id) || !processed.has(e.a) || !processed.has(e.b)) continue;
        if (world.spaces.has(e.a) && world.spaces.has(e.b)) {
          edges.push(resolveEdge(e));
        } else {
          const missing = world.spaces.has(e.a) ? e.b : e.a;
          edges.push({ id: e.id, a: e.a, b: e.b, required: !e.optional, state: 'PENDING', connector: null, via: null, tag: TAG, reason: { rule: 'NODE_PLACEMENT', measured: 0, op: '>=', threshold: 1, unit: 'spaces' } });
          add(0, 'PENDING', [e.a, e.b], 'NODE_PLACEMENT', 0, '>=', 1, 'spaces', `Edge ${e.id} stays PENDING: ${missing} was never placed. ${TAG}.`, { stage: 'edge-final', edge: e.id }, TAG);
        }
      }
    }

    // ---------------------------------------------------------------- edge resolution
    function resolveEdge(e) {
      const pa = `${e.a}.${e.id}`;
      const pb = `${e.b}.${e.id}`;
      const res = connectWith(world, e.a, e.b, pa, pb, e.groundY);
      const ref = { stage: 'edge', edge: e.id, pointA: pa, pointB: pb };
      if (res.chosen) {
        const g = res.chosen.geometry.summary;
        const fl = g.flights > 1 ? `, ${g.flights} flights, landing ${g.landings.map((l) => l.mode).join('/')}` : '';
        add(0, 'ACCEPTED', [e.a, e.b, res.chosen.type], 'CONNECTOR_RULES', 0, '<=', 0, 'rules failed',
          `Edge ${e.id}: ${res.chosen.type} passes every mandatory rule${fl}.`, { ...ref, type: res.chosen.type, failed: [] });
        events.push({ step: step(), kind: 'connect', edge: e.id, a: e.a, b: e.b, pointA: pa, pointB: pb, ...(e.groundY !== undefined ? { groundY: e.groundY } : {}) });
        const out = { id: e.id, a: e.a, b: e.b, required: !e.optional, state: 'ACCEPTED', connector: res.chosen.type, via: null, tag: null, reason: null, rise: round(res.metrics.deltaY), flights: g.flights || (res.chosen.type === 'STAIRCASE' ? 1 : 0) };
        for (const key of ['direction', 'initialState', 'unlockFrom', 'requires', 'persistent']) {
          if (e[key] !== undefined) out[key] = e[key];
        }
        if (graph.varied) { // annotations only on Task 2 graphs, so every earlier locked trace stays byte-identical
          if (g.kind === 'L_TURN') Object.assign(out, { stair: 'L_TURN', turn: g.turn });
          else if (g.flights) out.stair = 'STRAIGHT';
          if (g.landings && g.landings[0]) out.landing = g.landings[0].mode + (g.landings[0].foundation ? ` on ${g.landings[0].foundation}` : '');
        }
        return out;
      }
      const f = firstFail(res.ghost.checks);
      add(0, 'REJECTED', [e.a, e.b, res.ghost.type], f.rule, f.measured, f.op, f.threshold, f.unit,
        `Edge ${e.id} direct ${res.ghost.type}: ${failText(f)} ${res.ghost.failed.length} rule(s) fail.`,
        { ...ref, type: res.ghost.type, failed: res.ghost.failed });
      const reason = { rule: f.rule, measured: f.measured, op: f.op, threshold: f.threshold, unit: f.unit };
      // An optional edge (a shortcut or a shaft crossing) is never repaired by a detour: it fails cleanly.
      const detourHere = detourOn && !e.optional && !e.faceB; // the 1-hop detour is a straight walk: not for L-turn edges
      if (detourHere) {
        const d = tryDetour(e, res, ref);
        if (d) return d;
      }
      add(0, 'PENDING', [e.a, e.b], f.rule, f.measured, f.op, f.threshold, f.unit,
        `${e.optional ? 'Optional edge' : 'Edge'} ${e.id} stays PENDING (${TAG}): direct ${res.ghost.type} failed on ${f.rule}${detourHere ? ' and the 1-hop detour found no valid intermediate space' : ''}. The walls stay solid; Stage 3 adds ropes, ladders or planks.`,
        { ...ref, stage: 'edge-final', type: res.ghost.type, failed: res.ghost.failed, ...(e.optional ? { optional: true } : {}) }, TAG);
      return { id: e.id, a: e.a, b: e.b, required: !e.optional, state: 'PENDING', connector: null, via: null, tag: TAG, reason };
    }

    // ---------------------------------------------------------------- 1-hop detour
    function tryDetour(e, directRes, refBase) {
      const A = world.spaces.get(e.a);
      const B = world.spaces.get(e.b);
      const pA = A.connectionPoints.find((c) => c.id === refBase.pointA);
      const pB = B.connectionPoints.find((c) => c.id === refBase.pointB);
      const n = v(Math.round(pA.normal.x), 0, Math.round(pA.normal.z));
      const zhat = v(-n.z, 0, n.x);
      const s = dot2(v(pB.position.x - pA.position.x, 0, pB.position.z - pA.position.z), n);
      const uA = dot2(pA.position, zhat);
      const uB = dot2(pB.position, zhat);
      const a0 = dot2(pA.position, n);
      const thA = pA.thresholdElevation;
      const thB = pB.thresholdElevation;
      if (!(s > 0)) {
        add(0, 'REJECTED', [e.a, e.b], 'DETOUR_ROOM', round(s), '>', 0, 'm', `No room for an intermediate space: the portals are ${round(s)} m apart along the walk.`, { ...refBase, stage: 'detour' });
        return null;
      }
      const levels = [...new Set([thA, snap((thA + thB) / 2), thB])];
      const id = `D${detourCount + 1}`;
      const nearFace = faceOf(v(-n.x, 0, -n.z));
      const farFace = faceOf(n);
      let tried = 0;
      let logged = 0;
      let silent = 0;
      // Every candidate is audited, but only the first few are written out; the rest are summarised by one record.
      const logReject = (fl, label, def, id2, note, gh) => {
        if (logged < CLUSTER.maxDetourLog) {
          logged++;
          add(0, 'REJECTED', [id2, e.a, e.b], fl.rule, fl.measured, fl.op, fl.threshold, fl.unit, `Detour ${label}: ${note || ''}${failText(fl)}`,
            { ...refBase, stage: 'detour', def, detour: id2, ...(gh ? { type: gh.type, failed: gh.failed } : {}) });
        } else silent++;
      };
      for (const La of CLUSTER.detourLengths) {
        const Lo = La + 2 * CLUSTER.shell.wall;
        if (s < Lo - 1e-9) continue;
        for (const split of CLUSTER.detourSplit) {
          for (const y of levels) {
            for (const variant of ['WORLD', 'PIER']) {
              const g1 = snap((s - Lo) * split);
              const centre = snap(a0 + g1 + Lo / 2);
              const cu = snap(uA);
              const cx = n.x !== 0 ? n.x * centre + zhat.x * cu : zhat.x * cu;
              const cz = n.z !== 0 ? n.z * centre + zhat.z * cu : zhat.z * cu;
              const alongNear = dot2(alongOf(DIRS[nearFace]), zhat);
              const alongFar = dot2(alongOf(DIRS[farFace]), zhat);
              const half = CLUSTER.detourWidth / 2 - CLUSTER.portalWidth / 2 - M.RULES.minJamb - 0.05;
              const clamp = (x) => round(Math.max(-half, Math.min(half, x)), 3);
              const node = { id, name: 'Detour landing', kind: 'landing', shape: 'box', support: variant === 'WORLD' ? 'WORLD' : (y <= 0.001 ? 'GROUND' : 'PIER') };
              const xAxis = Math.abs(n.x) > 0.5;
              const p = { width: xAxis ? La : CLUSTER.detourWidth, depth: xAxis ? CLUSTER.detourWidth : La, pedestalScale: CLUSTER.pedestalScale[0], pierScale: CLUSTER.pierScale[0], columnScale: 0 };
              const dgraph = { slotOffset: {}, edges: [{ id: `${e.id}.in`, a: e.a, b: id, dir: faceOf(n) }, { id: `${e.id}.out`, a: id, b: e.b, dir: faceOf(n) }] };
              // near slot faces back toward A, far slot toward B: both are boxes aimed at the real portals
              const def = makeDef(dgraph, node, p, v(snap(cx), y, snap(cz)), {
                [`${e.id}.in`]: clamp((uA - cu) / (alongNear || 1)),
                [`${e.id}.out`]: clamp((uB - cu) / (alongFar || 1)),
              }, groundY);
              tried++;
              const label = `${La} m ${variant === 'WORLD' ? 'world-carried' : y <= 0.001 ? 'ground' : 'pier'} landing at ${y} m, gap split ${split}`;
              const space = buildSpace(def);
              const val = validatePlacement(world, space, node, cfg);
              if (!val.ok) {
                const fl = val.fail || { rule: 'SPACE_SOLID_OVERLAP', measured: val.hits.length, op: '<=', threshold: 0, unit: 'overlaps' };
                logReject(fl, label, def, id, null);
                continue;
              }
              settle(space, val.sup);
              const snapW = world.snapshot();
              world.addSpace(space, { force: true });
              const first = world.connect(e.a, id, refBase.pointA, `${id}.${e.id}.in`, { commit: true });
              const second = first.chosen ? world.connect(id, e.b, `${id}.${e.id}.out`, refBase.pointB, { commit: true }) : null;
              if (first.chosen && second && second.chosen) {
                detourCount++;
                add(0, 'PROPOSED', [id], 'DETOUR_SPACE', 0, '<=', 0, 'rules failed',
                  `Detour space ${id}: ${label}, support ${val.sup.mode}.`, { ...refBase, stage: 'detour', def, detour: id, support: val.sup.mode });
                events.push({ step: step(), kind: 'space', id, def, support: val.sup.mode });
                const links = [[e.a, id, refBase.pointA, `${id}.${e.id}.in`, first], [id, e.b, `${id}.${e.id}.out`, refBase.pointB, second]];
                links.forEach(([a, b, pa, pb, r], i) => {
                  const gsum = r.chosen.geometry.summary;
                  add(0, 'ACCEPTED', [a, b, r.chosen.type], 'CONNECTOR_RULES', 0, '<=', 0, 'rules failed',
                    `Detour leg ${i + 1} (${a} - ${b}): ${r.chosen.type} passes every mandatory rule${gsum.flights > 1 ? `, ${gsum.flights} flights` : ''}. Edge ${e.id} is ACCEPTED through ${id}.`,
                    { ...refBase, stage: 'detour-link', pointA: pa, pointB: pb, type: r.chosen.type, failed: [], detour: id });
                  events.push({ step: step(), kind: 'connect', edge: e.id, a, b, pointA: pa, pointB: pb });
                });
                detours.push({ id, edge: e.id, level: y, support: val.sup.mode, legs: links.map((l) => l[4].chosen.type) });
                return { id: e.id, a: e.a, b: e.b, required: true, state: 'ACCEPTED', connector: 'DETOUR', via: id, tag: null, reason: null, legs: links.map((l) => l[4].chosen.type) };
              }
              world.restore(snapW);
              const bad = !first.chosen ? first : second;
              const gh = bad.ghost;
              const ff = firstFail(gh.checks);
              logReject(ff, label, def, id, `${first.chosen ? 'second' : 'first'} leg ${gh.type} fails. `, gh);
            }
          }
        }
      }
      if (silent) add(0, 'REJECTED', [e.a, e.b], 'DETOUR_CANDIDATES', tried, '<=', 0, 'valid candidates', `${silent} more detour candidates were rejected for the same kinds of reasons (${tried} tried in all).`, { ...refBase, stage: 'detour' });
      if (!tried) add(0, 'REJECTED', [e.a, e.b], 'DETOUR_ROOM', round(s), '>=', CLUSTER.detourLengths[0] + 1, 'm', `The ${round(s)} m between the portals cannot hold an intermediate space.`, { ...refBase, stage: 'detour' });
      return null;
    }

    // ---------------------------------------------------------------- summary
    // Optional edges (shortcuts, shaft crossings) never decide COMPLETE; they are reported on their own.
    const req = edges.filter((x) => x.required);
    const accepted = req.filter((x) => x.state === 'ACCEPTED');
    const pending = req.filter((x) => x.state === 'PENDING');
    const nRequired = graph.edges.filter((e) => !e.optional).length;
    const final = {
      state: pending.length === 0 && accepted.length === nRequired ? 'COMPLETE' : 'PARTIAL',
      accepted: accepted.length, pending: pending.length, required: nRequired,
      detours: detours.length, pendingTag: pending.length ? TAG : null,
      placed: nodes.filter((n) => n.status === 'PLACED').length,
    };
    const opt = edges.filter((x) => !x.required);
    if (opt.length) {
      Object.assign(final, { optional: opt.length, optionalAccepted: opt.filter((x) => x.state === 'ACCEPTED').length, optionalPending: opt.filter((x) => x.state === 'PENDING').map((x) => x.id) });
    }
    add(0, final.state === 'COMPLETE' ? 'ACCEPTED' : 'PENDING', graph.nodes.map((n) => n.id), 'CLUSTER_EDGES', final.accepted, '>=', final.required, 'edges',
      final.state === 'COMPLETE'
        ? `All ${final.required} required edges are ACCEPTED (${final.detours} through a detour).`
        : `${final.accepted} of ${final.required} required edges ACCEPTED; ${final.pending} PENDING (${TAG}): ${pending.map((x) => x.id).join(', ')}.`,
      { stage: 'final', final: true }, final.state === 'COMPLETE' ? null : TAG);

    return deepFreeze(clone({ seed, graphId: graph.id, graph, configOverrides: options.config || {}, nodes, edges, detours, audit, events, final }));
  }

  // ------------------------------------------------------------------ replay (for the viewer and tests)

  /** Rebuild the WorldState as it was after the given audit step by re-applying the committed events. */
  const finalWorlds = new WeakMap(); // result -> an untouched final world, copied for every caller that wants its own
  const copyWorld = (src) => { const w = new W.WorldState({ config: src.config }); w.restore(src.snapshot()); return w; };

  function replayWorld(result, stepIndex = Infinity, options = {}) {
    // Worlds are never mutated after this returns, so equal event counts can share one (options.cache is a Map).
    const key = result.events.filter((ev) => ev.step <= stepIndex).length;
    if (options.cache && options.cache.has(key)) return options.cache.get(key);
    // Stage 4: the finished world is replayed again by the solver, the props placer and every audit. Replaying means re-evaluating
    // every connector, so the first replay of a result is kept and each later caller gets a cheap private copy of it.
    const shareable = stepIndex === Infinity && !options.cache && !options.config;
    if (shareable && finalWorlds.has(result)) return copyWorld(finalWorlds.get(result));
    const cfg = { ...C.CONFIG, ...C.STAGE2, ...(result.configOverrides || {}), ...(options.config || {}) };
    const world = new W.WorldState({ config: cfg });
    for (const ev of result.events) {
      if (ev.step > stepIndex) break;
      if (ev.kind === 'space') {
        const space = buildSpace(clone(ev.def));
        if (ev.ghost || ev.scheduled) {
          settle(space, { mode: ev.ghost ? 'GHOST' : ev.support, checks: [], pass: true, carriedBy: [] });
        } else if (!space.support.pass) {
          settle(space, world.structuralSupportFor(space, { maxBridgeSpan: CLUSTER.maxBridgeSpan, maxCantilever: CLUSTER.maxCantilever }));
        } else {
          settle(space, { mode: ev.support, checks: space.support.checks, pass: true, carriedBy: space.supportMasses.map((m) => m.id) });
        }
        world.addSpace(space, { force: true });
      } else if (ev.kind === 'void') {
        world.addVoid(ev.void);
      } else {
        connectWith(world, ev.a, ev.b, ev.pointA, ev.pointB, ev.groundY);
      }
    }
    if (options.cache) options.cache.set(key, world);
    if (shareable) finalWorlds.set(result, copyWorld(world));
    return world;
  }

  /**
   * Stage 3, Task 2: the well ledge of a varied tower.
   *
   * The optional crossing X of a varied tower runs from the hall one floor below the top, across the open well, up to
   * the balcony: 4 to 5 m up over 5.5 to 7 m across. No plank, ladder or rope can span that from the hall wall, and
   * none of the INHAB limits is bent to make it. Instead the tower gets a stone landing on the well wall of the
   * straight-side wing, level with the wing floor and directly below the balcony's overhang:
   *   - a Box slab (the ledge) cantilevered off the wing's well-facing wall, reached by a doorway cut at floor level,
   *     reaching a little past the balcony's outer edge so a steep ladder (76 degrees) or a rope can stand on it;
   *   - when the slab would overhang more than 2.5 m, a Cylinder pier from the ground carries it near its tip, so no
   *     unsupported stretch is ever longer than 2.5 m.
   * The wing is already reachable from the hall (edge C), so a ladder from this ledge to the balcony is the crossing.
   * A rise over the ladder limit (5.5 m) gets a shorter ledge with a rope hanging at its tip instead.
   * Pure and derived from a replayed world: it adds nothing to the Stage 2 trace, so no Stage 2 hash moves.
   * Returns { ok, reason?, ... }; shapes are in connect.js form, ready for world.obstacles.
   */
  const LEDGE = Object.freeze({
    maxCantilever: 2.5, thick: 0.5, width: 2.2, pitchDeg: 76, tipInset: 0.15, minThick: 0.1,
    ladderMaxRise: 5.5,   // the INHAB ladder limit: a taller crossing gets a rope landing instead
    ropeTip: 0.6,         // m the slab reaches past the balcony's outer edge when a rope hangs there
    door: Object.freeze({ width: 1.4, height: 2.2, jamb: 0.3, gap: 0.3 }),
    pier: Object.freeze({ radius: 0.4, inset: 0.5 }),
  });

  function wellLedge(result, world) {
    const g = result.graph;
    const fail = (reason) => ({ ok: false, reason });
    if (!g || !g.varied) return fail('not a varied tower');
    const cross = g.edges.find((e) => e.crossing === 'WELL');
    if (!cross) return fail('no well crossing');
    const level = g.floors - 2;
    const wing = world.spaces.get(`W${level}`);
    const balcony = world.spaces.get(cross.b);
    if (!wing || !balcony) return fail('wing or balcony not placed');
    const cpC = wing.connectionPoints.find((c) => c.id === `${wing.id}.C${level}`);
    const cpX = balcony.connectionPoints.find((c) => c.id === `${balcony.id}.${cross.id}`);
    if (!cpC || !cpX) return fail('portal missing');
    const n = v(cpC.normal.x, 0, cpC.normal.z);
    const along = v(n.z, 0, -n.x);
    const F = cpC.position;
    const dotp = (a, b) => a.x * b.x + a.z * b.z;
    const rel = v(cpX.position.x - F.x, 0, cpX.position.z - F.z);
    const tH = dotp(rel, along);
    const dTip = dotp(rel, n);
    const top = cpC.thresholdElevation;
    const dy = cpX.thresholdElevation - top;
    if (dotp(cpX.normal, n) < 0.9) return fail('balcony does not face the wing wall');
    if (!(dTip > 0.2)) return fail('the balcony does not overhang the well');
    if (!(dy > 0.75)) return fail('rise too small for a ladder');
    const yaw = Math.atan2(-n.z, n.x) * (180 / Math.PI);
    const R = LEDGE;
    // the doorway: inside the wall's length with a jamb, and clear of every other opening of that wall
    const wall = C.spaceWorld(wing).solids.find((s) => s.id === cpC.backing.solidId);
    const half = Math.abs(along.x) > 0.5 ? wall.sx / 2 : wall.sz / 2;
    const centre = dotp(v(wall.cx - F.x, 0, wall.cz - F.z), along);
    const checks = [];
    const chk = (rule, measured, op, threshold, unit) => {
      const m = Math.round(measured * 1000) / 1000 + 0;
      const pass = op === '>=' ? m >= threshold - 1e-9 : m <= threshold + 1e-9;
      checks.push({ rule, measured: m, op, threshold, unit, pass });
      return pass;
    };
    chk('LEDGE_DOOR_JAMB', half - Math.abs(tH - centre) - R.door.width / 2, '>=', R.door.jamb, 'm');
    for (const cp of wing.connectionPoints) {
      if (cp.backing.solidId !== cpC.backing.solidId) continue;
      const other = dotp(v(cp.position.x - F.x, 0, cp.position.z - F.z), along);
      chk(`LEDGE_DOOR_GAP_${cp.id}`, Math.abs(tH - other) - R.door.width / 2 - cp.clearWidth / 2, '>=', R.door.gap, 'm');
    }
    const t = cpC.backing.thickness;
    const pad = world.config.cutPad ?? 0.1;
    const at = (d, lat, y) => v(F.x + n.x * d + along.x * lat, y, F.z + n.z * d + along.z * lat);
    const cc = at(-t / 2, tH, 0);
    const cutter = { id: 'cutter.WELL.ledge', role: 'passage', type: 'box', cx: cc.x, cy: top + R.door.height / 2, cz: cc.z, sx: t + 2 * pad, sy: R.door.height, sz: R.door.width, yaw };
    // the ledge: a Box slab flush with the wing floor top, run chosen so the ladder stands at the pitch
    const run = dy / Math.tan((R.pitchDeg * Math.PI) / 180);
    const intent = dy <= R.ladderMaxRise ? 'LADDER' : 'ROPE';
    const P = intent === 'LADDER' ? dTip + run + R.tipInset : dTip + R.ropeTip;
    const mode = P <= R.maxCantilever ? 'CANTILEVER' : 'PIER_SUPPORTED';
    const sc = at(P / 2, tH, top - R.thick / 2);
    const slab = { id: 'WELL.ledge.slab', role: 'floor', type: 'box', cx: sc.x, cy: sc.y, cz: sc.z, sx: P, sy: R.thick, sz: R.width, yaw };
    const solids = [slab];
    let cantilever = P;
    if (mode === 'PIER_SUPPORTED') {
      const station = P - R.pier.inset;
      const pc = at(station, tH, 0);
      const ground = world.config.groundY;
      const bottom = top - R.thick;
      solids.push({ id: 'WELL.ledge.pier', role: 'support', type: 'cylinder', cx: pc.x, cy: (ground + bottom) / 2, cz: pc.z, r: R.pier.radius, h: bottom - ground, yaw: 0 });
      cantilever = P - station;
      chk('LEDGE_SPAN_TO_PIER', station, '<=', 4, 'm');
    }
    chk('LEDGE_CANTILEVER', cantilever, '<=', R.maxCantilever, 'm');
    chk('LEDGE_THICKNESS', Math.min(R.thick, 2 * R.pier.radius, R.width), '>=', R.minThick, 'm');
    // clearance: no overlap with any solid of the world (the wing it touches only touches), no connector passage in the doorway
    const others = world.allShapes({ includeFree: false }).filter((o) => o.role !== 'free');
    const hit = [];
    for (const s of solids) for (const o of others) if (C.overlaps(s, o, 0.002)) hit.push(`${s.id}~${o.id}`);
    for (const c of world.connectors) for (const o of [...c.solids, ...c.passage]) if (C.overlaps(cutter, o, 0.002)) hit.push(`door~${o.id}`);
    chk('LEDGE_SOLID_CLEAR', hit.length, '<=', 0, 'overlaps');
    const shaft = world.obstacles.find((o) => o.role === 'free' && /WELL/.test(o.id)) || null;
    if (shaft) {
      const inside = solids.every((s) => {
        const [y0, y1] = C.yRange(s);
        const hx = s.type === 'box' ? 0 : s.r;
        const cs = s.type === 'box' ? [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
          const p = M.rotateY(v((a * s.sx) / 2, 0, (b * s.sz) / 2), s.yaw);
          return [s.cx + p.x, s.cz + p.z];
        }) : [[s.cx - hx, s.cz - hx], [s.cx + hx, s.cz + hx]];
        return y0 >= shaft.cy - shaft.sy / 2 - 1e-6 && y1 <= shaft.cy + shaft.sy / 2 + 1e-6
          && cs.every(([x, z]) => Math.abs(x - shaft.cx) <= shaft.sx / 2 + 1e-6 && Math.abs(z - shaft.cz) <= shaft.sz / 2 + 1e-6);
      });
      chk('LEDGE_IN_SHAFT', inside ? 1 : 0, '>=', 1, 'bool');
    }
    const ok = checks.every((c) => c.pass);
    const sillPos = at(P - (intent === 'LADDER' ? R.tipInset : 0) - 0.25, tH, top);
    return {
      ok, reason: ok ? null : `${checks.find((c) => !c.pass).rule} failed`, id: 'WELL.ledge', edge: cross.id, wing: wing.id, balcony: balcony.id,
      mode, intent, projection: P, cantilever, overhang: dTip, run, checks, solids, cutter,
      door: { id: 'WELL.ledge.door', space: wing.id, position: v(F.x + along.x * tH, top, F.z + along.z * tH), normal: n, y: top, width: R.door.width, height: R.door.height, backing: cpC.backing },
      sill: { position: sillPos, normal: v(-n.x, 0, -n.z), y: top, width: R.width },
    };
  }

  /** What to draw at a step: the committed world, a proposed or rejected ghost space, and a failing edge. */
  function sceneAt(result, stepIndex, cache) {
    if (stepIndex <= 0) return { empty: true, world: null };
    const rec = result.audit[stepIndex - 1];
    const world = replayWorld(result, stepIndex, { cache });
    const scene = { empty: false, record: rec, world, ghost: null, edge: null };
    if (rec.ref.def && ['PROPOSED', 'REJECTED'].includes(rec.state) && !world.spaces.has(rec.ref.def.id)) {
      scene.ghost = { def: rec.ref.def, mode: rec.state === 'REJECTED' ? 'rejected' : 'proposed' };
    }
    if (rec.ref.pointA && rec.ref.pointB && ['REJECTED', 'PENDING'].includes(rec.state) && rec.ref.stage !== 'detour') {
      scene.edge = { id: rec.ref.edge, state: rec.state, pointA: rec.ref.pointA, pointB: rec.ref.pointB, tag: rec.tag };
    }
    return scene;
  }

  /** PENDING edges up to a step, so the viewer can keep their dashed links on screen. */
  function pendingEdgesAt(result, stepIndex) {
    return result.audit.filter((r) => r.stepIndex <= stepIndex && r.state === 'PENDING' && r.ref.stage === 'edge-final')
      .map((r) => ({ id: r.ref.edge, a: r.involvedIds[0], b: r.involvedIds[1], pointA: r.ref.pointA, pointB: r.ref.pointB, rule: r.rule, tag: r.tag }));
  }

  const api = {
    circulation, generateCluster, replayWorld, sceneAt, pendingEdgesAt, DEFAULT_GRAPH, COMPACT_GRAPH, TOWER3_GRAPH, TOWER4_GRAPH, towerGraph, reachability, floorsOf, CLUSTER, TAG,
    wellLedge, LEDGE, variedTowerGraph, tunedTowerGraph, VARIED3_GRAPH, VARIED4_GRAPH, TUNED3_GRAPH, TUNED4_GRAPH,
  };
  if (isNode) module.exports = api;
  else root.TowerCluster = api;
})(typeof window !== 'undefined' ? window : globalThis);

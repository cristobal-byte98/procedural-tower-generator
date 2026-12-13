/*
 * Hand-authored Task 1 samples. Each is inspected on its own; they are not
 * connected to each other. Support masses are given in the space's local frame.
 */
(function (root) {
  'use strict';

  const box = (id, center, size, extra = {}) => ({ id, role: 'support', type: 'box', center, size, yawDeg: 0, ...extra });
  const cyl = (id, center, radius, height) => ({ id, role: 'support', type: 'cylinder', center, radius, height, yawDeg: 0 });
  const v = (x, y, z) => ({ x, y, z });

  const SAMPLES = [
    {
      id: 'S1',
      name: 'Box hall, rests on mass',
      shape: 'box',
      position: v(0, 0, 0),
      yawDeg: 0,
      interior: { width: 10, depth: 8, height: 5 },
      shell: { wall: 0.5, floor: 0.6, ceiling: 0.4 },
      support: {
        mode: 'RESTS_ON',
        masses: [box('S1.pedestal', v(0, -2.1, 0), v(9, 3, 7))],
      },
      connectionPoints: [
        { id: 'P1', face: '+X', offset: 0, sill: 0, width: 2, height: 3 },
        { id: 'P2', face: '-X', offset: -2, sill: 0, width: 1.2, height: 2.2 },
        { id: 'P3', face: '+Z', offset: 2, sill: 2.5, width: 1.5, height: 2.2 },
        { id: 'P4', face: '-Z', offset: -2.5, sill: 0, width: 1.5, height: 2.4 },
      ],
    },
    {
      id: 'S2',
      name: 'Cylinder chamber, cantilever',
      shape: 'cylinder',
      position: v(0, 6, 0),
      yawDeg: 15,
      interior: { radius: 4, height: 4 },
      shell: { wall: 0.5, floor: 0.5, ceiling: 0.4 },
      support: {
        mode: 'CANTILEVER',
        masses: [cyl('S2.column', v(0, -2.5, 0), 3.2, 4)],
      },
      connectionPoints: [
        { id: 'P1', segment: 0, sill: 0, width: 1.6, height: 2.5 },
        { id: 'P2', segment: 3, sill: 0, width: 1.2, height: 2.2 },
        { id: 'P3', segment: 7, sill: 1.5, width: 1.0, height: 2.0 },
      ],
    },
    {
      id: 'S3',
      name: 'Narrow gallery, anchored to a bearing wall',
      shape: 'box',
      position: v(0, 12, 0),
      yawDeg: 90,
      interior: { width: 2.5, depth: 9, height: 3 },
      shell: { wall: 0.4, floor: 0.4, ceiling: 0.3 },
      support: {
        mode: 'LATERAL_ANCHOR',
        masses: [box('S3.bearingWall', v(-2.15, 0.5, 0), v(1, 7, 12), { loadBearing: true })],
      },
      connectionPoints: [
        { id: 'P1', face: '+Z', offset: 0, sill: 0, width: 1.4, height: 2.4 },
        { id: 'P2', face: '-Z', offset: 0, sill: 0, width: 1.4, height: 2.4 },
        { id: 'P3', face: '+X', offset: 1.5, sill: 0, width: 2, height: 2.4 },
      ],
    },
    {
      id: 'S4',
      name: 'Deliberately invalid (rules must fail)',
      shape: 'box',
      position: v(0, 0, 0),
      yawDeg: 30,
      interior: { width: 8, depth: 6, height: 3 },
      shell: { wall: 0.5, floor: 0.5, ceiling: 0.4 },
      support: {
        mode: 'CANTILEVER',
        masses: [box('S4.stub', v(-3, -2, 0), v(3, 3, 7))],
      },
      connectionPoints: [
        // 0.1 m from the corner: not enough jamb.
        { id: 'P1', face: '+Z', offset: 3.15, sill: 0, width: 1.5, height: 2.4 },
        // Reaches 0.1 m below the ceiling: not enough lintel.
        { id: 'P2', face: '-X', offset: 0, sill: 0.5, width: 1.2, height: 2.4 },
      ],
    },
  ];

  // ---------------------------------------------------------------- Task 2 pairs
  // Hand-authored: two spaces, one required graph link between a point of each.
  // Positions are chosen on the 0.25 m lattice so portal faces touch exactly.

  function hall(id, name, position, width, extraPoints) {
    return {
      id,
      name,
      shape: 'box',
      position,
      yawDeg: 0,
      interior: { width, depth: 6, height: 4 },
      shell: { wall: 0.5, floor: 0.5, ceiling: 0.4 },
      support: {
        mode: 'RESTS_ON',
        masses: [box(`${id}.pedestal`, v(0, -2, 0), v(width, 3, 6))],
      },
      connectionPoints: extraPoints,
    };
  }

  const eastPoint = { id: 'P1', face: '+X', offset: 0, sill: 0, width: 2, height: 2.6 };
  const westPoint = (width) => ({ id: 'P1', face: '-X', offset: 0, sill: 0, width, height: 2.6 });

  const PAIRS = [
    {
      id: 'PAIR1',
      name: 'Pair 1: direct opening (walls touch)',
      spaces: [
        hall('A1', 'Hall A', v(0, 0, 0), 8, [eastPoint]),
        hall('B1', 'Hall B', v(8, 0, 0), 6, [westPoint(2.2)]),
      ],
      link: { pointA: 'P1', pointB: 'P1' },
      expect: { state: 'ACCEPTED', connector: 'DIRECT_OPENING' },
    },
    {
      id: 'PAIR2',
      name: 'Pair 2: corridor (6 m gap, same level)',
      spaces: [
        hall('A2', 'Hall A', v(0, 0, 0), 8, [eastPoint]),
        hall('B2', 'Hall B', v(14, 0, 0.25), 6, [westPoint(2.2)]),
      ],
      link: { pointA: 'P1', pointB: 'P1' },
      expect: { state: 'ACCEPTED', connector: 'CORRIDOR' },
    },
    {
      id: 'PAIR3',
      name: 'Pair 3: fixed staircase (+2.5 m over 5 m)',
      spaces: [
        hall('A3', 'Hall A', v(0, 0, 0), 8, [eastPoint]),
        hall('B3', 'Hall B', v(13, 2.5, 0), 6, [westPoint(2.2)]),
      ],
      link: { pointA: 'P1', pointB: 'P1' },
      expect: { state: 'ACCEPTED', connector: 'STAIRCASE' },
    },
    {
      id: 'PAIR4',
      name: 'Pair 4: rejected, stays PENDING (+3 m over 2.5 m, low beam)',
      spaces: [
        hall('A4', 'Hall A', v(0, 0, 0), 8, [eastPoint]),
        hall('B4', 'Hall B', v(10.5, 3, 0), 6, [westPoint(2.2)]),
      ],
      // A crossbeam hangs inside the stair's headroom volume.
      obstacles: [{ id: 'beam', center: v(5.75, 3.6, 0), size: v(0.6, 0.4, 1.8), yawDeg: 0 }],
      link: { pointA: 'P1', pointB: 'P1' },
      expect: { state: 'PENDING', connector: null },
    },
  ];

  // ---------------------------------------------------------------- Task 4 verification cases
  // Each case locks an exact numerical fixture AND a generator seed benchmark.
  // `rules` rows are the validator numbers the fixture must reproduce; they are
  // compared with the live evaluator by src/verification.js. Nothing here is
  // computed: change a coordinate and the verification fails on purpose.

  const CASES = [
    {
      id: 'CASE_A',
      title: 'Case A: valid direct opening',
      fixture: {
        id: 'CASE_A_FIXTURE',
        name: 'Case A fixture: walls touch, 0.25 m sideways offset',
        spaces: [
          hall('VA1', 'Hall A', v(0, 0, 0), 8, [eastPoint]),
          hall('VA2', 'Hall B', v(8, 0, 0.25), 6, [westPoint(2.2)]),
        ],
        link: { pointA: 'P1', pointB: 'P1' },
      },
      fixtureExpect: {
        state: 'ACCEPTED',
        connector: 'DIRECT_OPENING',
        metrics: { horizontalDistance: 0, lateralOffset: 0.25, deltaY: 0, angleDeg: 0, clearWidth: 1.75, clearHeight: 2.6, connectorLevel: 0 },
        rules: [
          { rule: 'DIRECT_WALL_GAP', measured: 0, op: '<=', threshold: 0.01, unit: 'm', pass: true },
          { rule: 'LEVEL_DELTA', measured: 0, op: '<=', threshold: 0.05, unit: 'm', pass: true },
          { rule: 'ALIGN_ANGLE', measured: 0, op: '<=', threshold: 5, unit: 'deg', pass: true },
          { rule: 'ALIGN_LATERAL', measured: 0.25, op: '<=', threshold: 0.3, unit: 'm', pass: true },
          { rule: 'CLEAR_WIDTH', measured: 1.75, op: '>=', threshold: 0.9, unit: 'm', pass: true },
          { rule: 'CLEAR_HEIGHT', measured: 2.6, op: '>=', threshold: 2.2, unit: 'm', pass: true },
          { rule: 'INTERIORS_DISJOINT', measured: 0, op: '<=', threshold: 0, unit: 'overlaps', pass: true },
          { rule: 'PASSAGE_CLEAR', measured: 0, op: '<=', threshold: 0, unit: 'overlaps', pass: true },
        ],
      },
      benchmark: {
        seed: 6,
        maxAttempts: 12,
        expect: {
          state: 'ACCEPTED', attempt: 6, connector: 'DIRECT_OPENING', records: 26, hash: '5f0283ec',
          rejectedRules: ['ALIGN_LATERAL', 'SUPPORT_COVERAGE', 'SPAN_TO_DEPTH', 'SUPPORT_COVERAGE', 'SPAN_TO_DEPTH'],
        },
      },
    },
    {
      id: 'CASE_B',
      title: 'Case B: valid fixed staircase',
      fixture: {
        id: 'CASE_B_FIXTURE',
        name: 'Case B fixture: +2.25 m over a 4.5 m run',
        spaces: [
          hall('VB1', 'Hall A', v(0, 0, 0), 8, [eastPoint]),
          hall('VB2', 'Hall B', v(12.5, 2.25, 0), 6, [westPoint(2.2)]),
        ],
        link: { pointA: 'P1', pointB: 'P1' },
      },
      fixtureExpect: {
        state: 'ACCEPTED',
        connector: 'STAIRCASE',
        metrics: { horizontalDistance: 4.5, lateralOffset: 0, deltaY: 2.25, angleDeg: 0, clearWidth: 2, clearHeight: 2.6, connectorLevel: 2.25 },
        rules: [
          { rule: 'STAIR_SLOPE', measured: 26.565, op: '<=', threshold: 38, unit: 'deg', pass: true },
          { rule: 'STAIR_FLIGHT_RISE', measured: 2.25, op: '<=', threshold: 3, unit: 'm', pass: true },
          { rule: 'STAIR_RISER', measured: 0.188, op: '<=', threshold: 0.2, unit: 'm', pass: true },
          { rule: 'STAIR_TREAD', measured: 0.375, op: '>=', threshold: 0.25, unit: 'm', pass: true },
          { rule: 'SPAN_TO_DEPTH', measured: 9, op: '<=', threshold: 16, unit: 'ratio', pass: true },
          { rule: 'ANCHOR_BACKING_A', measured: true, op: '==', threshold: true, unit: '', pass: true },
          { rule: 'ANCHOR_BACKING_B', measured: true, op: '==', threshold: true, unit: '', pass: true },
          { rule: 'HEADROOM_VOLUME_CLEAR', measured: 0, op: '<=', threshold: 0, unit: 'overlaps', pass: true },
          { rule: 'CLEAR_HEIGHT', measured: 2.6, op: '>=', threshold: 2.2, unit: 'm', pass: true },
        ],
        summary: { steps: 12, run: 4.5, rise: 2.25, headroom: 2.6 },
      },
      benchmark: {
        seed: 3,
        maxAttempts: 12,
        expect: {
          state: 'ACCEPTED', attempt: 1, connector: 'STAIRCASE', records: 7, hash: 'abcf1d36', rejectedRules: [],
          summary: { steps: 13, run: 4.5, rise: 2.5, headroom: 2.6 },
        },
      },
    },
    {
      id: 'CASE_C',
      title: 'Case C: rejected connection, PENDING',
      fixture: {
        id: 'CASE_C_FIXTURE',
        name: 'Case C fixture: +3 m over a 2.5 m run, beam in the headroom',
        spaces: [
          hall('VC1', 'Hall A', v(0, 0, 0), 8, [eastPoint]),
          hall('VC2', 'Hall B', v(10.5, 3, 0), 6, [westPoint(2.2)]),
        ],
        obstacles: [{ id: 'beam', center: v(5.75, 3.6, 0), size: v(0.6, 0.4, 1.8), yawDeg: 0 }],
        link: { pointA: 'P1', pointB: 'P1' },
      },
      fixtureExpect: {
        state: 'PENDING',
        connector: null,
        metrics: { horizontalDistance: 2.5, lateralOffset: 0, deltaY: 3, angleDeg: 0, clearWidth: 2, clearHeight: 2.6, connectorLevel: 3 },
        rules: [
          { rule: 'STAIR_SLOPE', measured: 50.194, op: '<=', threshold: 38, unit: 'deg', pass: false },
          { rule: 'STAIR_TREAD', measured: 0.167, op: '>=', threshold: 0.25, unit: 'm', pass: false },
          { rule: 'HEADROOM_VOLUME_CLEAR', measured: 5, op: '<=', threshold: 0, unit: 'overlaps', pass: false },
          { rule: 'STAIR_FLIGHT_RISE', measured: 3, op: '<=', threshold: 3, unit: 'm', pass: true },
          { rule: 'SPAN_TO_DEPTH', measured: 5, op: '<=', threshold: 16, unit: 'ratio', pass: true },
          { rule: 'CLEAR_HEIGHT', measured: 2.6, op: '>=', threshold: 2.2, unit: 'm', pass: true },
        ],
        failed: ['STAIR_SLOPE', 'STAIR_TREAD', 'HEADROOM_VOLUME_CLEAR'],
      },
      benchmark: {
        seed: 67,
        maxAttempts: 12,
        expect: {
          state: 'PENDING', attempt: 12, connector: null, records: 51, hash: '1cee0c33',
          rejectedRules: [
            'SPAN_TO_DEPTH', 'STAIR_SLOPE', 'ALIGN_LATERAL', 'SUPPORT_COVERAGE', 'ALIGN_ANGLE', 'ALIGN_ANGLE',
            'SPACE_SOLID_OVERLAP', 'SPACE_SOLID_OVERLAP', 'ALIGN_LATERAL', 'ALIGN_LATERAL', 'SPACE_SOLID_OVERLAP', 'SUPPORT_COVERAGE',
          ],
        },
      },
    },
  ];

  // ---------------------------------------------------------------- hardening edge-case fixtures
  // Parametric pairs for the stress suite and the viewer's "Edge-case fixtures" group.
  // Hall A (8 m wide, east portal) faces hall/chamber B. Both spaces share one yaw, so
  // the portals stay parallel at any 15 degree step. B's origin is snapped to the 0.25 m
  // lattice exactly like generated spaces, so some pairs carry a small lateral error on purpose.
  // These pairs use the HARDENED rule profile (they are not part of the locked Stage 1 traces).

  const yawVec = (x, z, yawDeg) => {
    const c = Math.cos((yawDeg * Math.PI) / 180);
    const s = Math.sin((yawDeg * Math.PI) / 180);
    return { x: x * c + z * s, z: -x * s + z * c };
  };
  const snapQ = (n) => Math.round(n / 0.25) * 0.25 + 0;

  /**
   * opts: { id, name, yaw, gap, dY, b: 'box'|'cylinder', reverse, obstacles, expect }
   * gap = distance between the facing outer wall faces. reverse = link is given B -> A.
   */
  function edgePair(opts) {
    const { id, name, yaw = 0, gap = 0, dY = 0, b = 'box', reverse = false, obstacles, expect } = opts;
    const east = { id: 'P1', face: '+X', offset: 0, sill: 0, width: 2, height: 2.6 };
    const A = hall(`${id}.A`, 'Hall A', v(0, 0, 0), 8, [east]);
    A.yawDeg = yaw;
    const reach = b === 'box' ? 3.5 : 4.5; // B's centre to its portal's outer face
    const d = yawVec(4.5 + gap + reach, 0, yaw);
    let pos = v(snapQ(d.x), dY, snapQ(d.z));
    if (gap === 0) {
      // Direct opening: pick the lattice point that leaves the walls touching or slightly overlapping
      // (never a small gap) with the least sideways error.
      const nx = yawVec(1, 0, yaw);
      let best = null;
      for (let i = -3; i <= 3; i++) {
        for (let j = -3; j <= 3; j++) {
          const p = v(snapQ(d.x) + i * 0.25, dY, snapQ(d.z) + j * 0.25);
          const dx = p.x - d.x;
          const dz = p.z - d.z;
          const along = dx * nx.x + dz * nx.z;
          const lat = Math.abs(-dx * nx.z + dz * nx.x);
          if (along > 0.005 || along < -0.24 || lat > 0.28) continue;
          if (!best || lat < best.lat - 1e-9) best = { p, lat };
        }
      }
      if (best) pos = best.p;
    }
    let B;
    if (b === 'box') {
      B = hall(`${id}.B`, 'Hall B', pos, 6, [westPoint(2.2)]);
      B.yawDeg = yaw;
    } else {
      B = {
        id: `${id}.B`, name: 'Chamber B', shape: 'cylinder', position: pos, yawDeg: yaw,
        interior: { radius: 4, height: 4 }, shell: { wall: 0.5, floor: 0.5, ceiling: 0.4 },
        support: { mode: 'CANTILEVER', masses: [cyl(`${id}.B.column`, v(0, -2, 0), 3.2, 3)] },
        connectionPoints: [{ id: 'P1', segment: 6, sill: 0, width: 1.6, height: 2.6 }],
      };
    }
    return {
      id, name,
      spaces: reverse ? [B, A] : [A, B],
      link: { pointA: 'P1', pointB: 'P1' },
      obstacles,
      config: HARDENED,
      expect,
    };
  }

  const HARDENED = { corridorMinLength: 0.2, minPieceSize: 0.1, spliceCylinderSlab: true };

  const EDGE_PAIRS = [
    edgePair({ id: 'EDGE1', name: 'Edge 1: 30 deg pair, corridor', yaw: 30, gap: 6, expect: { state: 'ACCEPTED', connector: 'CORRIDOR' } }),
    edgePair({ id: 'EDGE2', name: 'Edge 2: 45 deg pair, staircase (+2.5 m)', yaw: 45, gap: 5, dY: 2.5, expect: { state: 'ACCEPTED', connector: 'STAIRCASE' } }),
    edgePair({ id: 'EDGE3', name: 'Edge 3: 75 deg pair, direct opening', yaw: 75, gap: 0, expect: { state: 'ACCEPTED', connector: 'DIRECT_OPENING' } }),
    edgePair({ id: 'EDGE4', name: 'Edge 4: box to cylinder, corridor', yaw: 0, gap: 6, b: 'cylinder', expect: { state: 'ACCEPTED', connector: 'CORRIDOR' } }),
    edgePair({ id: 'EDGE5', name: 'Edge 5: cylinder up to box, staircase, 15 deg', yaw: 15, gap: 5, dY: -2.5, b: 'cylinder', reverse: true, expect: { state: 'ACCEPTED', connector: 'STAIRCASE' } }),
  ];

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SAMPLES;
    module.exports.PAIRS = PAIRS;
    module.exports.CASES = CASES;
    module.exports.EDGE_PAIRS = EDGE_PAIRS;
    module.exports.edgePair = edgePair;
  } else {
    root.TowerSamples = SAMPLES;
    root.TowerPairs = PAIRS;
    root.TowerCases = CASES;
    root.TowerEdgePairs = EDGE_PAIRS;
  }
})(typeof window !== 'undefined' ? window : globalThis);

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
    const pos = v(snapQ(d.x), dY, snapQ(d.z));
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
    edgePair({ id: 'EDGE5', name: 'Edge 5: cylinder to box, staircase, 15 deg', yaw: 15, gap: 5, dY: 2.5, b: 'cylinder', reverse: true, expect: { state: 'ACCEPTED', connector: 'STAIRCASE' } }),
  ];

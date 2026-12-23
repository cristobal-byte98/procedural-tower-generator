/*
 * Stage 4: the `structures` of a tower document: the carved wall pieces and the floor / ceiling boxes regrouped into one entry per wall face and
 * per slab, each carrying the Spec of Estructura_Generador/structure_engine.py (a manifold mesh with a real opening for every window, portal and doorway).
 *
 *   structuresOf({ solids, windows, spaceCenters, PW }) -> [{ id, floor, kind: 'wall'|'floor'|'ceiling', space, world_position: [x, y, z], yaw, spec, replaces, windows }]
 *
 * Frame of a wall entry = the frame of window_engine.py: origin = middle of the wall's foot on its OUTER face, +Z = the outward normal,
 * yaw = atan2(n.x, n.z) (radians about +Y), u along the face = (n.z, 0, -n.x). Frame of a slab entry: origin = middle of the TOP face, yaw = the box's yaw.
 * A baked structure owns every solid listed in replaces. Windows identify clear apertures only.
 * A circular wall must resolve as a complete annular assembly.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const r3 = (x) => Math.round(x * 1000) / 1000 + 0;
  const r6 = (x) => Math.round(x * 1e6) / 1e6 + 0;
  const DEG = Math.PI / 180;
  const WALL_ID = /^([A-Z]+\d+)\.wall([^.~]*)(?:~\d+|\.corner[PN])?$/;
  const SLAB_ID = /^([A-Z]+\d+)\.(floor|ceiling)(?:~\d+)?$/;
  const TOL = 1e-6;
  const RIB_DEPTH = 0.06;

  const axesOf = (yawDeg) => {
    const a = yawDeg * DEG;
    return { ex: { x: Math.cos(a), z: -Math.sin(a) }, ez: { x: Math.sin(a), z: Math.cos(a) } };
  };
  const dot = (a, b) => a.x * b.x + a.z * b.z;

  /** Uncovered cells of the rectangle [u0,u1] x [v0,v1] under `rects` ([a, b, c, d] = u from a to b, v from c to d), grouped into 4-connected regions. */
  function gaps(rects, bounds) {
    const us = [...new Set([bounds[0], bounds[1], ...rects.flatMap((r) => [r[0], r[1]])].map((x) => Math.round(x * 1e6)))].sort((p, q) => p - q).map((x) => x / 1e6);
    const vs = [...new Set([bounds[2], bounds[3], ...rects.flatMap((r) => [r[2], r[3]])].map((x) => Math.round(x * 1e6)))].sort((p, q) => p - q).map((x) => x / 1e6);
    const nu = us.length - 1;
    const nv = vs.length - 1;
    const hole = [];
    for (let j = 0; j < nv; j++) {
      hole.push([]);
      for (let i = 0; i < nu; i++) {
        const cu = (us[i] + us[i + 1]) / 2;
        const cv = (vs[j] + vs[j + 1]) / 2;
        hole[j].push(!rects.some((r) => r[0] < cu && cu < r[1] && r[2] < cv && cv < r[3]));
      }
    }
    const seen = hole.map((row) => row.map(() => false));
    const out = [];
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        if (!hole[j][i] || seen[j][i]) continue;
        const stack = [[i, j]];
        seen[j][i] = true;
        const reg = { u0: us[i], u1: us[i + 1], v0: vs[j], v1: vs[j + 1], area: 0, cells: [] };
        while (stack.length) {
          const [a, b] = stack.pop();
          reg.u0 = Math.min(reg.u0, us[a]); reg.u1 = Math.max(reg.u1, us[a + 1]); reg.v0 = Math.min(reg.v0, vs[b]); reg.v1 = Math.max(reg.v1, vs[b + 1]);
          reg.area += (us[a + 1] - us[a]) * (vs[b + 1] - vs[b]);
          reg.cells.push([(us[a] + us[a + 1]) / 2, (vs[b] + vs[b + 1]) / 2]);
          for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const x = a + da; const y = b + db;
            if (x >= 0 && y >= 0 && x < nu && y < nv && hole[y][x] && !seen[y][x]) { seen[y][x] = true; stack.push([x, y]); }
          }
        }
        out.push(reg);
      }
    }
    return out;
  }

  const sameYaw = (boxes) => boxes.every((b) => Math.abs(b.rotation.yawDeg - boxes[0].rotation.yawDeg) < 1e-3);
  const floorOfId = (id) => Number((/^[A-Z]+(\d+)/.exec(id) || [0, 0])[1]);

  /** One wall face -> a structure entry, or null when the pieces cannot be explained. */
  function wallEntry(id, pieces, centre, windows, PW, why, floor = floorOfId(id)) {
    const no = (reason) => { if (why) why.push(`${id}: ${reason}`); return null; };
    if (!pieces.length || pieces.some((p) => p.shape !== 'box') || !sameYaw(pieces)) return no('pieces are not boxes of one yaw');
    const { ex, ez } = axesOf(pieces[0].rotation.yawDeg);
    const px = pieces.map((p) => { const c = { x: p.position.x, z: p.position.z }; return [dot(c, ex), dot(c, ez), p.size.x / 2, p.size.z / 2]; });
    const xr = [Math.min(...px.map((p) => p[0] - p[2])), Math.max(...px.map((p) => p[0] + p[2]))];
    const zr = [Math.min(...px.map((p) => p[1] - p[3])), Math.max(...px.map((p) => p[1] + p[3]))];
    const thickX = xr[1] - xr[0] < zr[1] - zr[0];
    const tAxis = thickX ? ex : ez;
    const mid = { x: ex.x * (xr[0] + xr[1]) / 2 + ez.x * (zr[0] + zr[1]) / 2, z: ex.z * (xr[0] + xr[1]) / 2 + ez.z * (zr[0] + zr[1]) / 2 };
    const s = dot(tAxis, { x: mid.x - centre.x, z: mid.z - centre.z }) >= 0 ? 1 : -1;
    const n = { x: tAxis.x * s, z: tAxis.z * s };
    const a = { x: n.z, z: -n.x };
    // pieces in the wall's own coordinates: u along the face, d = depth below the outer face, y
    const rect = pieces.map((p) => {
      const c = { x: p.position.x, z: p.position.z };
      const cu = dot(c, a); const cn = dot(c, n);
      const hu = thickX ? p.size.z / 2 : p.size.x / 2; // the face runs along the box's own axis that is not the thin one
      const hn = thickX ? p.size.x / 2 : p.size.z / 2;
      return { cu, cn, hu, hn, y0: p.position.y - p.size.y / 2, y1: p.position.y + p.size.y / 2 };
    });
    const N = Math.max(...rect.map((r) => r.cn + r.hn));
    const inner = Math.min(...rect.map((r) => r.cn - r.hn));
    const umin = Math.min(...rect.map((r) => r.cu - r.hu));
    const umax = Math.max(...rect.map((r) => r.cu + r.hu));
    const y0 = Math.min(...rect.map((r) => r.y0));
    const y1 = Math.max(...rect.map((r) => r.y1));
    const u0 = (umin + umax) / 2;
    const L = umax - umin; const H = y1 - y0; const t = N - inner;
    if (L < 0.8 || H < 1 || t < 0.15) return no('wall too small');
    const SEAM = 0.004; // exported boxes are rounded to 1 mm: neighbours may leave a sliver, which is not a hole
    const cover = rect.map((r) => [r.cu - r.hu - u0 - SEAM, r.cu + r.hu - u0 + SEAM, r.y0 - y0 - SEAM, r.y1 - y0 + SEAM]);
    const origin = { x: n.x * N + a.x * u0, z: n.z * N + a.z * u0 };
    const openings = [];
    const need = [];
    const regions = gaps(cover, [-L / 2, L / 2, 0, H]).filter((g) => g.u1 - g.u0 > 2 * SEAM && g.v1 - g.v0 > 2 * SEAM);
    const wins = windows.map((w) => {
      const u = dot({ x: w.position.x, z: w.position.z }, a) - u0;
      const dn = dot({ x: w.position.x, z: w.position.z }, n) - N;
      const half = w.openingSize.width / 2 + (w.splay || 0) + 0.02;
      const yS = w.position.y - y0;
      return { w, u, dn, box: [u - half, u + half, yS - 0.02, yS + w.openingSize.height + 0.02], used: false };
    });
    for (const w of wins) {
      if (Math.abs(w.w.normal.x * n.x + w.w.normal.z * n.z - 1) > 1e-3 || w.dn > 0.01 || w.dn < -0.6) return no(`window ${w.w.id} is off the face (dn ${r3(w.dn)}, facing ${w.w.normal.x},${w.w.normal.z} vs ${r3(n.x)},${r3(n.z)})`); // the window does not sit on this face
    }
    for (const reg of regions) {
      const win = wins.find((x) => reg.u0 >= x.box[0] - 1e-3 && reg.u1 <= x.box[1] + 1e-3 && reg.v0 >= x.box[2] - 1e-3 && reg.v1 <= x.box[3] + 1e-3);
      if (win) { win.used = true; continue; }
      if (Math.abs(reg.area - (reg.u1 - reg.u0) * (reg.v1 - reg.v0)) > 1e-6) return no(`gap ${r3(reg.u0)}..${r3(reg.u1)} x ${r3(reg.v0)}..${r3(reg.v1)} is not a window and not a rectangle`); // not a rectangle: leave the wall to its boxes
      openings.push({ kind: 'door', u: r3((reg.u0 + reg.u1) / 2), y: r3(reg.v0), width: r3(reg.u1 - reg.u0), height: r3(reg.v1 - reg.v0), window: null });
    }
    if (wins.some((x) => !x.used)) return no(`window ${wins.find((x) => !x.used).w.id} has no hole in the pieces`); // a window without a hole in the pieces
    for (const x of wins) {
      const w = x.w;
      const portal = w.mode === 'TRAVERSAL_PORTAL';
      const yS = w.position.y - y0;
      openings.push({ kind: portal ? 'portal' : 'window', u: r3(x.u), y: r3(yS), width: w.spec.width, height: w.spec.height, profile: w.spec.family, arch_segments: 6 });
      need.push(w.id);
    }
    openings.sort((p, q) => (p.u - q.u) || (p.y - q.y));
    const water = PW.stratumOfFloor(floor) === 'FOUNDATION_CISTERNS';
    return {
      id, floor, kind: 'wall', space: id.split('.')[0],
      world_position: [r3(origin.x), r3(y0), r3(origin.z)],
      yaw: r6(Math.atan2(n.x, n.z)),
      spec: { seed: 0, form: 'flat', length: r3(L), height: r3(H), thickness: r3(t), radius: 0, theta_start: 0, theta_end: 0, openings, relief: 0.012, state: water ? 'water' : 'intact' },
      replaces: pieces.map((p) => p.id).sort(),
      windows: need.sort(),
    };
  }


  const wrapPi = (a) => { const t = (a + Math.PI) % (2 * Math.PI); return (t < 0 ? t + 2 * Math.PI : t) - Math.PI; }; // [-pi, pi)

  /**
   * A rotunda: its n flat-box wall segments (`<space>.wall0..n-1`, with their carved pieces) -> ONE closed 360 degree `annular` wall entry.
   * Frame: origin = the room axis at the foot, yaw 0; the ring's outer radius is the circumradius of the segment ring, i.e. flush with the circular floor and
   * ceiling slabs; theta_end - theta_start = 360 (the engine welds the two radial border columns: no end-cap). The seam sits on a segment boundary that no
   * opening touches. Openings are mapped to u = arc length on the outer face from the middle (theta_start + 180 degrees).
   */
  function ringEntry(space, segs, centre, windows, PW, why) {
    const id = `${space}.ring`;
    const no = (reason) => { if (why) why.push(`${id}: ${reason}`); return null; };
    const n = segs.size;
    if (n < 6) return no('too few segments');
    const half = Math.PI / n;
    const S = [];
    for (const [wid, pieces] of segs) {
      if (!pieces.length || pieces.some((p) => p.shape !== 'box') || !sameYaw(pieces)) return no(`${wid}: pieces are not boxes of one yaw`);
      const { ex, ez } = axesOf(pieces[0].rotation.yawDeg);
      const px = pieces.map((p) => { const c = { x: p.position.x, z: p.position.z }; return [dot(c, ex), dot(c, ez), p.size.x / 2, p.size.z / 2]; });
      const xr = [Math.min(...px.map((p) => p[0] - p[2])), Math.max(...px.map((p) => p[0] + p[2]))];
      const zr = [Math.min(...px.map((p) => p[1] - p[3])), Math.max(...px.map((p) => p[1] + p[3]))];
      const thickX = xr[1] - xr[0] < zr[1] - zr[0];
      const tAxis = thickX ? ex : ez;
      const mid = { x: ex.x * (xr[0] + xr[1]) / 2 + ez.x * (zr[0] + zr[1]) / 2, z: ex.z * (xr[0] + xr[1]) / 2 + ez.z * (zr[0] + zr[1]) / 2 };
      const rel = { x: mid.x - centre.x, z: mid.z - centre.z };
      const sg = dot(tAxis, rel) >= 0 ? 1 : -1;
      const nn = { x: tAxis.x * sg, z: tAxis.z * sg };
      const a = { x: nn.z, z: -nn.x };
      const rect = pieces.map((p) => {
        const c = { x: p.position.x - centre.x, z: p.position.z - centre.z };
        return { cs: dot(c, a), cn: dot(c, nn), hs: thickX ? p.size.z / 2 : p.size.x / 2, hn: thickX ? p.size.x / 2 : p.size.z / 2, y0: p.position.y - p.size.y / 2, y1: p.position.y + p.size.y / 2 };
      });
      S.push({ wid, pieces, n: nn, a, phi: Math.atan2(nn.x, nn.z), N: Math.max(...rect.map((r) => r.cn + r.hn)), inner: Math.min(...rect.map((r) => r.cn - r.hn)), rect });
    }
    const Nmax = Math.max(...S.map((s) => s.N));
    const innerMin = Math.min(...S.map((s) => s.inner));
    const th = Nmax - innerMin;
    const R = Nmax / Math.cos(half);
    const ymin = Math.min(...S.flatMap((s) => s.rect.map((r) => r.y0)));
    const ymax = Math.max(...S.flatMap((s) => s.rect.map((r) => r.y1)));
    const H = ymax - ymin;
    if (th < 0.15 || H < 1) return no('wall too small');
    const A = 2 * Math.PI * R;
    const SEAM = 0.004;
    const wins = windows.map((w) => {
      const seg = S.reduce((b, s) => (w.normal.x * s.n.x + w.normal.z * s.n.z > w.normal.x * b.n.x + w.normal.z * b.n.z ? s : b), S[0]);
      return { w, seg, dn: dot({ x: w.position.x - centre.x, z: w.position.z - centre.z }, seg.n) - seg.N };
    });
    for (const x of wins) {
      if (Math.abs(x.w.normal.x * x.seg.n.x + x.w.normal.z * x.seg.n.z - 1) > 1e-3 || x.dn > 0.01 || x.dn < -0.6) return no(`window ${x.w.id} is off the face`);
    }
    const trySeam = (seam, slip) => {
      const tm = seam + Math.PI;
      const cover = [];
      for (const s of S) {
        for (const r of s.rect) {
          const t0 = s.phi + Math.atan2(r.cs - r.hs, s.N);
          const t1 = s.phi + Math.atan2(r.cs + r.hs, s.N);
          const r0 = wrapPi(t0 - tm + slip) - slip; const r1 = r0 + (t1 - t0);
          if (r1 > Math.PI + 1e-6 + 2 * slip) return null; // a piece across the seam
          cover.push([R * r0 - SEAM, R * r1 + SEAM, r.y0 - ymin - SEAM, r.y1 - ymin + SEAM]);
        }
      }
      const regions = gaps(cover, [-A / 2, A / 2, 0, H]).filter((g) => g.u1 - g.u0 > 2 * SEAM && g.v1 - g.v0 > 2 * SEAM);
      if (regions.some((g) => g.u0 < -A / 2 + 0.3 || g.u1 > A / 2 - 0.3)) return null; // an opening on the seam
      const wu = wins.map((x) => ({ ...x, u: R * wrapPi(Math.atan2(x.w.position.x - centre.x, x.w.position.z - centre.z) - tm) }));
      if (wu.some((x) => Math.abs(x.u) > A / 2 - 1)) return null;
      return { tm, regions, wu };
    };
    let pick = null; let seam = 0;
    // exported boxes are rounded to 1 mm, so a piece may start that much before the seam it abuts: a second round allows it
    for (const slip of [0, 0.002 / Nmax]) {
      for (const s of S.slice().sort((p, q) => p.phi - q.phi)) {
        seam = s.phi + half;
        pick = trySeam(seam, slip);
        if (pick) break;
      }
      if (pick) break;
    }
    if (!pick) return no('no seam is clear of openings');
    const { regions, wu } = pick;
    const boxes = wu.map((x) => { const h = (x.w.openingSize.width / 2 + (x.w.splay || 0) + 0.02) * (R / Nmax) * 1.12 + 0.03; const yS = x.w.position.y - ymin; return { ...x, box: [x.u - h, x.u + h, yS - 0.02, yS + x.w.openingSize.height + 0.02], used: false }; });
    const openings = []; const need = [];
    for (const reg of regions) {
      const win = boxes.find((x) => reg.u0 >= x.box[0] - 1e-3 && reg.u1 <= x.box[1] + 1e-3 && reg.v0 >= x.box[2] - 1e-3 && reg.v1 <= x.box[3] + 1e-3);
      if (win) { win.used = true; continue; }
      if (Math.abs(reg.area - (reg.u1 - reg.u0) * (reg.v1 - reg.v0)) > 1e-6) return no('a gap is not a window and not a rectangle');
      openings.push({ kind: 'door', u: r3((reg.u0 + reg.u1) / 2), y: r3(Math.max(0, reg.v0)), width: r3(reg.u1 - reg.u0), height: r3(reg.v1 - Math.max(0, reg.v0)), window: null });
    }
    if (boxes.some((x) => !x.used)) return no(`window ${boxes.find((x) => !x.used).w.id} has no hole in the pieces`);
    for (const x of boxes) {
      const portal = x.w.mode === 'TRAVERSAL_PORTAL';
      let yS = x.w.position.y - ymin;
      openings.push({ kind: portal ? 'portal' : 'window', u: r3(x.u), y: r3(yS), width: x.w.spec.width, height: x.w.spec.height, profile: x.w.spec.family, arch_segments: 6 });
      need.push(x.w.id);
      // re-seat the window mesh on the ring: foot on the outer face of the circle, +Z = the radial direction (the flat-face position was up to 0.17 m inside it)
      const th0 = pick.tm + x.u / R;
      const y0w = ymin + (portal && Math.abs(yS) <= 0.05 ? 0 : yS);
      x.w.position = { x: r3(centre.x + R * Math.sin(th0)), y: r3(y0w), z: r3(centre.z + R * Math.cos(th0)) };
      x.w.normal = { x: r6(Math.sin(th0)), y: 0, z: r6(Math.cos(th0)) };
      x.w.world_position = [x.w.position.x, x.w.position.y, x.w.position.z];
      x.w.yaw = r6(Math.atan2(x.w.normal.x, x.w.normal.z));
      if (!portal) x.w.sillHeight = r3(yS);
    }
    openings.sort((p, q) => (p.u - q.u) || (p.y - q.y));
    const floor = floorOfId(space);
    const water = PW.stratumOfFloor(floor) === 'FOUNDATION_CISTERNS';
    const deg0 = r6(seam / DEG);
    return {
      id, floor, kind: 'wall', space,
      world_position: [r3(centre.x), r3(ymin), r3(centre.z)],
      yaw: 0,
      spec: { seed: 0, form: 'annular', length: 0, height: r3(H), thickness: r3(th), radius: r3(R), theta_start: deg0, theta_end: r6(deg0 + 360), openings, relief: 0.012, state: water ? 'water' : 'intact' },
      replaces: S.flatMap((s) => s.pieces.map((p) => p.id)).sort(),
      windows: need.sort(),
    };
  }

  /** One floor or ceiling box (possibly cut into pieces) -> a structure entry. */
  function slabEntry(id, kind, pieces) {
    if (pieces.length === 1 && pieces[0].shape === 'cylinder') {
      const p = pieces[0];
      return { id, floor: floorOfId(id), kind, space: id.split('.')[0],
        world_position: [p.position.x, r3(p.position.y + p.height / 2), p.position.z], yaw: 0,
        spec: { shape: 'disk', r_outer: p.radius, thickness: p.height, holes: [], relief: 0, rib_depth: 0 },
        replaces: [p.id], windows: [] };
    }
    if (!pieces.length || pieces.some((p) => p.shape !== 'box') || !sameYaw(pieces)) return null;
    const yaw = pieces[0].rotation.yawDeg;
    const { ex, ez } = axesOf(yaw);
    const rect = pieces.map((p) => {
      const c = { x: p.position.x, z: p.position.z };
      return { cx: dot(c, ex), cz: dot(c, ez), hx: p.size.x / 2, hz: p.size.z / 2, y0: p.position.y - p.size.y / 2, y1: p.position.y + p.size.y / 2 };
    });
    const x0 = Math.min(...rect.map((r) => r.cx - r.hx)); const x1 = Math.max(...rect.map((r) => r.cx + r.hx));
    const z0 = Math.min(...rect.map((r) => r.cz - r.hz)); const z1 = Math.max(...rect.map((r) => r.cz + r.hz));
    const y0 = Math.min(...rect.map((r) => r.y0)); const y1 = Math.max(...rect.map((r) => r.y1));
    const cx = (x0 + x1) / 2; const cz = (z0 + z1) / 2;
    const holes = [];
    for (const reg of gaps(rect.map((r) => [r.cx - r.hx - 0.004, r.cx + r.hx + 0.004, r.cz - r.hz - 0.004, r.cz + r.hz + 0.004]), [x0, x1, z0, z1]).filter((g) => g.u1 - g.u0 > 0.01 && g.v1 - g.v0 > 0.01)) {
      if (Math.abs(reg.area - (reg.u1 - reg.u0) * (reg.v1 - reg.v0)) > 1e-6) return null;
      holes.push({ a0: r3(reg.u0 - cx), b0: r3(reg.v0 - cz), a1: r3(reg.u1 - cx), b1: r3(reg.v1 - cz) });
    }
    if (x1 - x0 < 0.8 || z1 - z0 < 0.8 || y1 - y0 < 0.15) return null;
    return {
      id, floor: floorOfId(id), kind, space: id.split('.')[0],
      world_position: [r3(ex.x * cx + ez.x * cz), r3(y1), r3(ex.z * cx + ez.z * cz)],
      yaw: r6(yaw * DEG),
      spec: { seed: 0, shape: 'rect', size_x: r3(x1 - x0), size_z: r3(z1 - z0), r_inner: 0, r_outer: 0, theta_start: 0, theta_end: 0, thickness: r3(y1 - y0), holes, rib_step: 2.2, rib_depth: Math.min(RIB_DEPTH, 0.3 * (y1 - y0)), relief: 0.008, state: 'intact' },
      replaces: pieces.map((p) => p.id).sort(),
      windows: [],
    };
  }

  /**
   * ctx = { solids (the exported solids), windows (the exported `windows`), spaceCenters: Map(spaceId -> {x, z} centre of the room's free volume), PW (pillars_windows) }.
   */
  function stairFlights(solids, snap = false) {
    const groups = new Map();
    for (const s of solids) if (s.role === 'stair_step' && s.edge) {
      if (!groups.has(s.edge)) groups.set(s.edge, []);
      groups.get(s.edge).push(s);
    }
    const flights = [];
    for (const [edge, steps] of groups) {
      steps.sort((a, b) => a.position.y - b.position.y);
      for (let i = 0; i < steps.length;) {
        const first = steps[i], { size } = first;
        const pitch = Math.min(size.x, size.z);
        const width = Math.max(size.x, size.z);
        let end = i + 1;
        while (end < steps.length) {
          const a = steps[end - 1].position, b = steps[end].position;
          if (Math.abs(Math.hypot(b.x - a.x, b.z - a.z) - pitch) > 0.002) break;
          end++;
        }
        const count = end - i;
        if (count > 1) {
          const a = first.position, b = steps[end - 1].position;
          let tread = Math.hypot(b.x - a.x, b.z - a.z) / (count - 1);
          let riser = (b.y - a.y) / (count - 1);
          if (snap) { tread = r6(onQuarter(tread * count) / count); riser = r6(onQuarter(riser * count) / count); } // the grid tower: whole flights are on the 0.25 m grid
          flights.push({ id: 'conn.' + edge + '.flight' + i, kind: 'stair', edge, floor: first.floor,
            yaw: Math.atan2(a.z - b.z, b.x - a.x),
            world_position: [a.x - (b.x - a.x) / (2 * (count - 1)), a.y + size.y / 2 - riser,
              a.z - (b.z - a.z) / (2 * (count - 1))],
            spec: { count, tread, riser, width, thickness: size.y },
            replaces: steps.slice(i, end).map(s => s.id), windows: [] });
          if (snap) { const f = flights[flights.length - 1]; f.world_position = f.world_position.map((x) => r3(onQuarter(x))); f.yaw = r6(f.yaw); }
        }
        i = end;
      }
    }
    return flights;
  }

  const CONN_ID = /^conn\.([A-Z]+\d+)\.(.+)$/;
  const onQuarter = (x) => { const q = Math.round(x * 4) / 4; return Math.abs(x - q) < 0.003 ? q : x; }; // undo the 1 mm rounding of the export

  /**
   * The corridors and stair enclosures of the grid tower (connect.js GRID) as structure entries: walls, floor and ceiling slabs, the stepped
   * ceiling over each flight and the pier under a landing. They carry `edge` and no `space`. The flights themselves come from stairFlights().
   */
  function connectorEntries(solids, PW, why) {
    const byEdge = new Map();
    for (const s of solids) {
      const m = CONN_ID.exec(s.id);
      if (!m || s.role === 'stair_step') continue;
      if (!byEdge.has(m[1])) byEdge.set(m[1], new Map());
      byEdge.get(m[1]).set(m[2], s);
    }
    const out = [];
    for (const [edge, parts] of byEdge) {
      const at = (names) => {
        const list = names.map((k) => parts.get(k)).filter(Boolean);
        return { x: list.reduce((a, s) => a + s.position.x, 0) / list.length, z: list.reduce((a, s) => a + s.position.z, 0) / list.length };
      };
      const centre = parts.has('wallOuter') ? at(['landing0']) : at(['wallL', 'wallR']); // a point inside the passage: it tells outer faces from inner ones
      for (const [name, s] of parts) {
        let e = null;
        if (s.role === 'wall') e = wallEntry(s.id, [s], centre, [], PW, why, s.floor);
        else if (s.role === 'pier') {
          e = { id: s.id, kind: 'kit', world_position: [s.position.x, r3(s.position.y - s.size.y / 2), s.position.z], yaw: r6(s.rotation.yawDeg * DEG),
            spec: { pieza: 'poste', params: { height: onQuarter(s.size.y), size: s.size.x } }, replaces: [s.id], windows: [] };
        } else if (!/^ceil\d+$/.test(name)) {
          e = slabEntry(s.id, s.role === 'ceiling' ? 'ceiling' : 'floor', [s]);
          if (e) { e.spec.rib_depth = 0; e.spec.relief = 0; }
        } else continue;
        if (!e) { if (why) why.push(`${s.id}: no structure`); continue; }
        delete e.space;
        if (s.role === 'wall' && parts.has('wallOuter')) {
          // which end of the wall (along its own u) is at the turn of the L: a leftover T x T post belongs there, not beside the room
          const u = (centre.x - e.world_position[0]) * Math.cos(e.yaw) - (centre.z - e.world_position[2]) * Math.sin(e.yaw);
          e.corner = u >= 0 ? 1 : -1;
        }
        out.push({ ...e, floor: s.floor, edge });
      }
    }
    return out;
  }

  /** The stepped ceiling boxes of the grid tower, one library piece per flight; specs snapped so that equal flights share one mesh. */
  function ceilingFlights(solids) {
    const steps = solids.filter((s) => /^conn\.[A-Z]+\d+\.ceil\d+$/.test(s.id)).map((s) => ({ ...s, role: 'stair_step' }));
    return stairFlights(steps, true).map((f) => ({ ...f, id: f.id.replace('.flight', '.techo'), kind: 'kit', spec: { pieza: 'techo_tramo', params: f.spec } }));
  }

  function structuresOf(ctx) {
    const { solids, windows, spaceCenters, PW } = ctx;
    const walls = new Map();
    const slabs = new Map();
    for (const s of solids) {
      let m;
      if (s.role === 'wall' && (m = WALL_ID.exec(s.id))) {
        const id = `${m[1]}.wall${m[2]}`;
        if (!walls.has(id)) walls.set(id, []);
        walls.get(id).push(s);
      } else if ((s.role === 'floor' || s.role === 'ceiling') && (m = SLAB_ID.exec(s.id)) && m[2] === s.role) {
        const id = `${m[1]}.${m[2]}`;
        if (!slabs.has(id)) slabs.set(id, []);
        slabs.get(id).push(s);
      }
    }
    const out = [];
    const grid = Boolean(ctx.wall);
    out.push(...stairFlights(solids, grid));
    if (grid) out.push(...ceilingFlights(solids), ...connectorEntries(solids, PW, ctx.why));
    // Circular rooms always own a single closed wall.
    const rings = new Map();
    for (const [id, pieces] of walls) {
      const space = id.split('.')[0];
      if (!/^wall\d+$/.test(id.split('.')[1]) || !spaceCenters.get(space)) continue;
      if (!rings.has(space)) rings.set(space, new Map());
      rings.get(space).set(id, pieces);
    }
    const expected = ctx.circular || new Map();
    for (const [id, group] of slabs) if (id.endsWith('.floor') && group[0].shape === 'cylinder') {
      const owner = id.split('.')[0];
      if (!rings.has(owner)) rings.set(owner, new Map());
    }
    for (const owner of expected.keys()) if (!rings.has(owner)) rings.set(owner, new Map());
    for (const [space, segs] of rings) {
      const fail = cause => {
        const issue = { code: 'ANNULAR_RECONSTRUCTION', room: space, cause };
        if (ctx.why) ctx.why.push(issue);
        throw Object.assign(new Error(space + ': ' + cause), issue);
      };
      if (!spaceCenters.has(space)) fail('missing center');
      if (expected.has(space) && segs.size !== expected.get(space)) fail('missing perimeter segments');
      for (let i = 0; i < segs.size; i++) if (!segs.has(space + '.wall' + i)) fail('missing segment ' + i);
      const reasons = [];
      const e = ringEntry(space, segs, spaceCenters.get(space), (windows || []).filter(w => w.space === space || segs.has(w.wall)), PW, reasons);
      if (!e) fail(reasons.join(', ') || 'invalid ring');
      for (const kind of ['floor', 'ceiling']) {
        const slab = slabs.get(space + '.' + kind)?.[0];
        if (slab?.shape !== 'cylinder' || Math.abs(slab.radius - e.spec.radius) > 0.003) fail('invalid ' + kind + ' radius');
        if (kind === 'ceiling' && slab.radius !== e.spec.radius) fail('mismatched slab radii');
        e.spec.radius = slab.radius;
      }
      const shell = ctx.wall || 0.25; // the grid tower has 0.5 m walls
      if (Math.abs(e.spec.thickness - shell) > 0.003) fail('inconsistent wall thickness');
      e.spec.thickness = shell;
      out.push(e);
      for (const id of segs.keys()) walls.delete(id);
    }
    for (const [id, pieces] of walls) {
      const space = id.split('.')[0];
      const centre = spaceCenters.get(space);
      if (!centre) continue;
      const e = wallEntry(id, pieces, centre, (windows || []).filter((w) => w.wall === id), PW, ctx.why);
      if (e) out.push(e);
    }
    for (const [id, pieces] of slabs) {
      const e = slabEntry(id, id.endsWith('.floor') ? 'floor' : 'ceiling', pieces);
      if (e) out.push(e);
    }
    return out.sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  }

  const api = { structuresOf };
  if (isNode) module.exports = api;
  else root.TowerStructures = api;
})(typeof window !== 'undefined' ? window : globalThis);

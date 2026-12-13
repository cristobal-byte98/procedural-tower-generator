/*
 * Indexed face-corner UVs and normals expand to triangle attributes while retaining original polygon edges.
 */
(function (root) {
  'use strict';

  function parseObj(text) {
    const verts = [];
    const out = [];
    const faces = [], uv = [], normals = [], vt = [], vn = [], groups = [];
    let material = 'default';
    const ref = (pool, i) => pool[Number(i) < 0 ? pool.length + Number(i) : Number(i) - 1];
    for (const raw of String(text).split('\n')) {
      const line = raw.trim();
      if (line.startsWith('vt ')) vt.push(line.split(/\s+/).slice(1, 3).map(Number));
      else if (line.startsWith('vn ')) vn.push(line.split(/\s+/).slice(1, 4).map(Number));
      else if (line.startsWith('usemtl ')) material = line.slice(7).trim();
      else if (line.startsWith('v ')) {
        const p = line.split(/\s+/).slice(1, 4).map(Number);
        if (p.length < 3 || p.some((x) => !Number.isFinite(x))) throw new Error(`bad vertex: ${line}`);
        verts.push(p);
      } else if (line.startsWith('f ')) {
        const ids = line.split(/\s+/).slice(1).map((t) => {
          const i = parseInt(t.split('/')[0], 10);
          const k = i < 0 ? verts.length + i : i - 1;
          if (!Number.isInteger(k) || k < 0 || k >= verts.length) throw new Error(`bad face index: ${line}`);
          return k;
        });
        if (ids.length < 3) throw new Error(`bad face: ${line}`);
        faces.push(ids);
        const corners = line.split(/\s+/).slice(1).map(t => t.split('/'));
        if (!groups.length || groups[groups.length - 1].material !== material)
          groups.push({ start: out.length / 3, count: 0, material });
        for (let k = 1; k + 1 < ids.length; k++) {
          for (const i of [0, k, k + 1]) {
            out.push(...verts[ids[i]]);
            uv.push(...(ref(vt, corners[i][1]) || []));
            normals.push(...(ref(vn, corners[i][2]) || []));
          }
          groups[groups.length - 1].count += 3;
        }
      }
    }
    // true topology: outer face edges (deduplicated by position, no fan diagonals) and the triangulated non-quad faces
    const edgeSeen = new Set();
    const wire = [];
    const nonQuad = [];
    const topoStats = { quads: 0, triangles: 0, ngons: 0 };
    const key = (p) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)},${Math.round(p[2] * 1e5)}`;
    for (const ids of faces) {
      for (let k = 0; k < ids.length; k++) {
        const a = verts[ids[k]];
        const b = verts[ids[(k + 1) % ids.length]];
        const ka = key(a);
        const kb = key(b);
        if (ka === kb) continue;
        const id = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        if (edgeSeen.has(id)) continue;
        edgeSeen.add(id);
        wire.push(...a, ...b);
      }
      if (ids.length === 4) topoStats.quads++;
      else {
        if (ids.length === 3) topoStats.triangles++; else topoStats.ngons++;
        for (let k = 1; k + 1 < ids.length; k++) nonQuad.push(...verts[ids[0]], ...verts[ids[k]], ...verts[ids[k + 1]]);
      }
    }
    return {
      groups, uv: uv.length * 3 === out.length * 2 ? Float32Array.from(uv) : null,
      normals: normals.length === out.length ? Float32Array.from(normals) : null,
      positions: Float32Array.from(out), vertexCount: verts.length, triangleCount: out.length / 9,
      wirePositions: Float32Array.from(wire), nonQuadPositions: Float32Array.from(nonQuad), topoStats,
    };
  }

  const api = { parseObj };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TowerObj = api;
}(typeof self !== 'undefined' ? self : this));

"""Deterministic watertight window surround, Y up, metres. Python 3 standard library only (same conventions as PillarEngine/pillar.py).

Local frame (what src/export.js `windows[].world_position` + `yaw` place in the tower):
  origin (0, 0, 0) = centre of the opening's foot on the OUTER wall face; +Y up; +Z = outward wall normal; the wall body lies at z < 0.
  Three.js / Godot: position = world_position, rotation.y = yaw = atan2(normal.x, normal.z) (radians) maps +Z onto the wall's outward normal.

One closed shell (no overlapping or internal faces), quads and triangles only: the surround of an opening of `width` x `height`
  - jambs and a flat lintel (rectangular) or an arch ring of `voussoirs` radial wedge faces (romanesque, ojival, lancet) F = 0.24 m wide, proud 0.1 m of the wall,
  - a splayed (derrame) lining: the opening widens by `reveal_splay` per side towards the room, from mid depth to the back face,
  - a projecting sill block `sill_height` thick below the opening (0 = none, e.g. a traversal portal), 0.16 m proud, 0.1 m wider than the surround per side.
The opening stays hollow; the wall itself is not part of this mesh. `depth` = wall thickness + embed margin (back face at z = -depth).
Profile maths is the lab's: r = width / 2, C = r (ratio^2 - 1) / 2, rise = r * ratio, ratio 0 / 1 / 1.732 / 2.2.
`state`: intact | water (the sill's front corners are eroded) | damaged (seeded chipping of the arch ring's outline). `seed` only matters for damaged.
"""
import math, random, json
from dataclasses import dataclass, asdict
from collections import Counter

RATIO = {'rectangular': 0.0, 'romanesque': 1.0, 'ojival': 1.732, 'lancet': 2.2}
RING, PROUD, SILL_PROJ, SILL_SIDE = 0.24, 0.1, 0.16, 0.1
STATES = ('intact', 'water', 'damaged')


@dataclass(frozen=True)
class Spec:
    seed: int = 0
    family: str = 'ojival'
    width: float = 1.2
    height: float = 2.6          # opening height, foot to apex (jamb height + arch rise)
    depth: float = 0.64          # wall thickness + embed margin
    sill_height: float = 0.14    # thickness of the sill block under the opening; 0 = no sill
    reveal_splay: float = 0.15   # extra half-width of the opening at the back face
    voussoirs: int = 14          # wedge faces of the arch ring (even; 2 per half minimum); ignored when rectangular
    state: str = 'intact'


def _check(s):
    if s.family not in RATIO: raise ValueError('invalid family')
    if s.state not in STATES: raise ValueError('invalid state')
    if not (0.4 <= s.width <= 3 and 0.2 <= s.depth <= 3 and 0 <= s.reveal_splay <= 0.9 * RING and 2 <= s.voussoirs <= 40):
        raise ValueError('invalid specification')
    # depth is the wall thickness (back face = inner wall face): the frame never reaches behind the wall
    if not (s.sill_height == 0 or 0.1 <= s.sill_height <= 1): raise ValueError('invalid sill_height')
    if s.height - s.width / 2 * RATIO[s.family] < 0.3: raise ValueError('height leaves a jamb under 0.3 m')


def _chains(s):
    """Inner (the opening) and outer (surround) polylines of the head, right spring -> apex -> left spring, same length."""
    r, ratio = s.width / 2, RATIO[s.family]
    hj = s.height - r * ratio
    if ratio == 0:
        return hj, [(r, hj), (-r, hj)], [(r + RING, hj + RING), (-r - RING, hj + RING)]
    n = max(1, round(s.voussoirs / 2))
    C = r * (ratio * ratio - 1) / 2
    rad, radO = r + C, r + C + RING
    A, AO = math.acos(C / rad), math.acos(C / radO)
    ri, ro = [], []
    for j in range(n + 1):
        ri.append((0.0 if j == n else rad * math.cos(A * j / n) - C, hj + rad * math.sin(A * j / n)))
        ro.append((0.0 if j == n else radO * math.cos(AO * j / n) - C, hj + radO * math.sin(AO * j / n)))
    mirror = lambda c: c + [(-x, y) for x, y in reversed(c[:-1])]
    return hj, mirror(ri), mirror(ro)


def _outer_chain(s):
    """(jamb height, opening chain, outer chain) with the seeded chipping of a damaged window already applied to the outer one."""
    hj, ci, co = _chains(s)
    if s.state == 'damaged':
        rng = random.Random(s.seed)
        co = [p if abs(p[0]) < 1e-9 else (p[0] + rng.uniform(-.04, .04), p[1] + rng.uniform(-.04, .04)) for p in co]
    return hj, ci, co


def opening_contour(s):
    """Outer silhouette of the window mesh as an ordered 2D loop (u, v) in local metres (same frame as generate: u = +X, v = +Y, origin = centre of the foot).
    This is the hole a wall must leave for the mesh: the exact extrados of the arch ring (every voussoir corner, chipping included), the jamb outer edges
    and, with a sill block, the sill's outline (bottom -sill_height, 0.1 m wider than the surround per side). The surround is not splayed outside (only the
    lining is), so the silhouette is the same at every depth.
    Counter-clockwise. With a sill the loop is closed and starts at the sill's bottom-left corner. Without one (sill_height == 0, a traversal portal) the
    list is the open chain right jamb foot -> apex -> left jamb foot, both ends at v = 0; the implied closing edge is the floor line y = 0."""
    _check(s)
    r = s.width / 2
    hj, ci, co = _outer_chain(s)
    pts = [(r + RING, 0.0)] + [tuple(p) for p in co] + [(-r - RING, 0.0)]
    if s.sill_height > 0:
        sx, sh = r + RING + SILL_SIDE, s.sill_height
        pts = [(-sx, -sh), (sx, -sh), (sx, 0.0)] + pts + [(-sx, 0.0)]
    return pts


def generate(s):
    _check(s)
    r = s.width / 2
    hj, ci, co = _outer_chain(s)
    sill = s.sill_height > 0
    sx, sh = r + RING + SILL_SIDE, s.sill_height
    zA, zB, zD, zE = -s.depth, -s.depth / 2, PROUD, SILL_PROJ
    sA = (r + s.reveal_splay) / r
    V, F = [], []
    def vt(x, y, z):
        V.append((x, y, z)); return len(V) - 1
    def inner(z, k):                   # [BL, BR, chain...] with x scaled by k
        return {'BL': vt(-r * k, 0, z), 'BR': vt(r * k, 0, z), 'c': [vt(x * k, y, z) for x, y in ci]}
    def outer(z):
        o = {}
        if sill:
            o['S0'], o['S1'], o['S2'] = vt(-sx, -sh, z), vt(sx, -sh, z), vt(sx, 0, z)
        o['J1'] = vt(r + RING, 0, z)
        o['c'] = [vt(x, y, z) for x, y in co]
        o['J0'] = vt(-r - RING, 0, z)
        if sill: o['S3'] = vt(-sx, 0, z)
        return o
    def face(ids, normal=None):
        if normal is not None:
            n = [0.0, 0.0, 0.0]
            for i, a in enumerate(ids):
                p, q = V[a], V[ids[(i + 1) % len(ids)]]
                n[0] += (p[1] - q[1]) * (p[2] + q[2]); n[1] += (p[2] - q[2]) * (p[0] + q[0]); n[2] += (p[0] - q[0]) * (p[1] + q[1])
            if sum(a * b for a, b in zip(n, normal)) < 0: ids = ids[::-1]
        F.append(list(ids))
    oseq = lambda o: ([o['S0'], o['S1'], o['S2']] if sill else []) + [o['J1']] + o['c'] + [o['J0']] + ([o['S3']] if sill else [])
    iseq = lambda i: ([i['BL'], i['BR']] if sill else [i['BR']]) + i['c'] + ([] if sill else [i['BL']])
    # (the inner loop of a sill-less window is open at the bottom: no floor edge BL -> BR)
    def tube(p, q, seq, hole):         # side skin between two levels: outer faces outwards, the opening's lining towards the opening
        a, b = seq(p), seq(q)
        n = len(a)
        for k in range(n if sill else n - 1):
            k1 = (k + 1) % n
            face([a[k1], a[k], b[k], b[k1]] if hole else [a[k], a[k1], b[k1], b[k]])
    OA, OB, OD = outer(zA), outer(zB), outer(zD)
    IA, IB, ID = inner(zA, sA), inner(zB, 1.0), inner(zD, 1.0)
    for p, q in ((OA, OB), (OB, OD)): tube(p, q, oseq, False)
    for p, q in ((IA, IB), (IB, ID)): tube(p, q, iseq, True)
    if not sill:                       # jamb feet (normal -y)
        for side in ('J1', 'J0'):
            ib = 'BR' if side == 'J1' else 'BL'
            for p, pi, q, qi in ((OA, IA, OB, IB), (OB, IB, OD, ID)):
                face([p[side], q[side], qi[ib], pi[ib]], (0, -1, 0))
    def band(o, i, normal):            # the U-shaped annulus between surround and opening: one quad (wedge) per chain step
        ou, iu = [o['J1']] + o['c'] + [o['J0']], [i['BR']] + i['c'] + [i['BL']]
        for k in range(len(ou) - 1): face([ou[k], ou[k + 1], iu[k + 1], iu[k]], normal)
    band(OD, ID, (0, 0, 1)); band(OA, IA, (0, 0, -1))
    if sill:
        # back face: the sill block's part of the annulus
        a = [OA[k] for k in ('S0', 'S1', 'S2', 'J1')] + [IA['BR'], IA['BL'], OA['J0'], OA['S3']]
        for k in range(1, len(a) - 1): face([a[0], a[k], a[k + 1]], (0, 0, -1))
        # sill block in front of the wall face (D -> E)
        E = {'S0': vt(-sx, -sh, zE), 'S1': vt(sx, -sh, zE), 'S2': vt(sx, 0, zE), 'S3': vt(-sx, 0, zE)}
        if s.state == 'water':
            for k in ('S2', 'S3'): V[E[k]] = (V[E[k]][0], -0.03, zE)
        face([OD['S0'], OD['S1'], E['S1'], E['S0']], (0, -1, 0))
        face([OD['S1'], OD['S2'], E['S2'], E['S1']], (1, 0, 0))
        face([OD['S3'], OD['S0'], E['S0'], E['S3']], (-1, 0, 0))
        face([E['S0'], E['S1'], E['S2'], E['S3']], (0, 0, 1))
        top = [OD['S3'], OD['J0'], ID['BL'], ID['BR'], OD['J1'], OD['S2']]
        for k in range(len(top) - 1): face([E['S3'], top[k], top[k + 1]], (0, 1, 0))
        face([E['S3'], OD['S2'], E['S2']], (0, 1, 0))
    return {'vertices': [list(v) for v in V], 'faces': F}


def validate(m):
    V, F = m['vertices'], m['faces']
    dir_edges = Counter()
    degenerate = ngons = 0
    vol = 0.0
    for f in F:
        if len(f) > 4: ngons += 1
        n = [0.0, 0.0, 0.0]
        for i, a in enumerate(f):
            b = f[(i + 1) % len(f)]
            dir_edges[(a, b)] += 1
            p, q = V[a], V[b]
            n[0] += (p[1] - q[1]) * (p[2] + q[2]); n[1] += (p[2] - q[2]) * (p[0] + q[0]); n[2] += (p[0] - q[0]) * (p[1] + q[1])
        if len(set(f)) < len(f) or math.sqrt(sum(c * c for c in n)) / 2 < 1e-9: degenerate += 1
        for k in range(1, len(f) - 1):
            a, b, c = V[f[0]], V[f[k]], V[f[k + 1]]
            vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
    # watertight and consistently wound: every directed edge once, and its reverse once
    bad = sum(1 for (a, b), c in dir_edges.items() if c != 1 or dir_edges.get((b, a), 0) != 1)
    und = {frozenset(e) for e in dir_edges}
    parent = list(range(len(V)))
    def find(x):
        while parent[x] != x: parent[x] = parent[parent[x]]; x = parent[x]
        return x
    for f in F:
        for a in f[1:]: parent[find(a)] = find(f[0])
    used = {v for f in F for v in f}
    return {'vertices': len(V), 'faces': len(F), 'edges': len(und), 'bad_edges': bad, 'degenerate': degenerate, 'ngons': ngons,
            'unused_vertices': len(V) - len(used), 'components': len({find(v) for v in used}), 'euler': len(V) - len(und) + len(F),
            'volume': round(vol, 6), 'outward': vol > 0}


def obj(m, path):
    with open(path, 'w', newline='\n') as f:
        f.write('# Y up, +Z outward, origin = centre of the opening foot on the outer face; UV and normals not baked\n')
        f.writelines('v %.8f %.8f %.8f\n' % tuple(v) for v in m['vertices'])
        f.writelines('f ' + ' '.join(str(i + 1) for i in q) + '\n' for q in m['faces'])


if __name__ == '__main__':
    import argparse
    p = argparse.ArgumentParser(); p.add_argument('--spec'); p.add_argument('--out', default='window.obj'); a = p.parse_args()
    s = Spec(**json.load(open(a.spec))) if a.spec else Spec(); m = generate(s)
    print(json.dumps(validate(m), indent=2)); obj(m, a.out)

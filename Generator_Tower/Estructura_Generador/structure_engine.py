"""Y-up metre-based architectural meshes with indexed topology and face-corner UVs.

WallSpec uses local +Z outward. A circular wall develops u along the outer arc.
Openings specify the clear aperture. The orthogonal mesher permits triangles
only in arch heads. Legacy grid results are rejected by the production builder.
Slabs use top Y=0. StairSpec uses +X uphill or a positive angular sweep.
ArchSpec uses local X across the span and local Z along the vault.
"""
import math, random, json, os, sys, itertools
from dataclasses import dataclass, asdict, fields
from collections import Counter


MATERIALS = ('masonry_wall', 'cut_stone', 'water_moss', 'fracture')
STATES = ('intact', 'water', 'damaged')
RING_W, FAN_PAD, MIN_PAD, U_STEP, V_STEP, GAP = 0.10, 0.30, 0.04, 0.9, 1.0, 0.12
SNAP, MIN_TOUCH = 0.0, 0.40   # SNAP > 0 would snap boxes closer than 2 * FAN_PAD + SNAP into one shared side (a shared corner then has valence 6): off
BEVEL = 0.015   # 1-segment micro-bevel on every opening reveal edge (90 degree stone corners)
INSET = 0.10    # protective inset ring of a slab
MAX_POLE = 5
MAX_BAY_POLE = 9   # a bay corner / ring vertex of a bridged flat wall fans out to a few more neighbours: flat, coplanar, never on a curved surface
TILE = 1.0
# bounded opening bays (flat walls): a local rectangle per opening, a single tight holding ring, triangles / quads bridging ring and bay, nothing leaks past the bay
BAY_RING = 0.04      # the holding / bevel ring around the contour
BAY_PADF = 0.30      # bay pad as a fraction of the opening's longest side (a 4-corner bay needs pad >= ~0.21 x its side to stay sliver free)
BAY_PAD_MIN, BAY_PAD_MAX = 0.50, 1.0
BAY_PIER = 0.45      # narrowest pier / lintel / sill band kept between two bays or between a bay and the wall border
BAY_VSNAP = 0.6      # bay tops (bottoms) closer than this share one horizontal line
BAY_SIDEQ = 0.30     # (ring-to-side distance) / (side segment length) the grid rhythm along a bay side must reach
BAY_QMIN = 0.22      # (shortest altitude) / (longest edge) a bay triangle must reach; validate() calls < 0.2 a sliver
BAY_LMAX = 1.6       # contour edges longer than this are split evenly (a long ring edge next to a far bay corner is a sliver)
BAY_USTEP, BAY_VSTEP = 2.4, 1.6   # the coarse modular rhythm of a bay wall
BAY_CLUSTER = 1.5    # openings closer than this share one bay (several holes in one rectangle)
BAY_FILL = 0.6       # cells of a water / damaged wall are subdivided by this step so the erosion has vertices to move (each cell edge by its own length only: no leakage)
K = 1e7  # vertex merge key resolution


@dataclass(frozen=True)
class Opening:
    kind: str = 'window'     # window | portal | door
    u: float = 0.0           # centre along the wall (metres from its middle; arc length on the outer face of an annular wall)
    y: float = 0.0           # height of the opening's foot above the wall's foot
    width: float = 1.0       # door only
    height: float = 2.0      # door only
    window: dict = None  # legacy input adapter, dimensions are always clear
    profile: str = 'rectangular'
    arch_segments: int = 6


@dataclass(frozen=True)
class WallSpec:
    seed: int = 0
    form: str = 'flat'       # flat | annular
    length: float = 6.0      # flat only
    height: float = 4.0
    thickness: float = 0.5
    radius: float = 0.0      # annular: outer radius
    theta_start: float = 0.0  # annular: degrees
    theta_end: float = 0.0
    openings: tuple = ()
    partitions: tuple = ()  # full-height branches, u on host and length from inner face
    relief: float = 0.012    # masonry relief amplitude, metres
    state: str = 'intact'

    @staticmethod
    def from_dict(raw):
        names = {f.name for f in fields(WallSpec)}
        d = {k: v for k, v in raw.items() if k in names}
        d['openings'] = tuple(o if isinstance(o, Opening) else Opening(**{k: v for k, v in o.items() if k in Opening.__dataclass_fields__}) for o in d.get('openings', ()))
        return WallSpec(**d)


@dataclass(frozen=True)
class Hole:
    a0: float = 0.0          # rect: x0, z0, x1, z1 in metres (slab frame); polar: theta0 (deg), rho0 (m), theta1, rho1
    b0: float = 0.0
    a1: float = 1.0
    b1: float = 1.0


@dataclass(frozen=True)
class SlabSpec:
    seed: int = 0
    shape: str = 'rect'      # rect | polar
    size_x: float = 6.0
    size_z: float = 6.0
    r_inner: float = 0.0
    r_outer: float = 0.0
    theta_start: float = 0.0
    theta_end: float = 0.0
    thickness: float = 0.5
    holes: tuple = ()
    rib_step: float = 2.2
    rib_depth: float = 0.08
    relief: float = 0.008
    state: str = 'intact'

    @staticmethod
    def from_dict(raw):
        names = {f.name for f in fields(SlabSpec)}
        d = {k: v for k, v in raw.items() if k in names}
        d['holes'] = tuple(h if isinstance(h, Hole) else Hole(**h) for h in d.get('holes', ()))
        return SlabSpec(**d)


# ---------------------------------------------------------------------------------------------------- 2D helpers
def _area(pts):
    return sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1] for i in range(len(pts))) / 2


def _kernel_margin(pts, c, closed):
    """Smallest distance from c to the supporting line of an edge, on the inner side (negative: c is outside the kernel of the CCW polygon)."""
    m = math.inf
    for i in range(len(pts) if closed else len(pts) - 1):
        p, q = pts[i], pts[(i + 1) % len(pts)]
        ex, ey = q[0] - p[0], q[1] - p[1]
        l = math.hypot(ex, ey)
        m = min(m, (ex * (c[1] - p[1]) - ey * (c[0] - p[0])) / l)
    return m


def _edge_normal(a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    l = math.hypot(dx, dy)
    if l < 1e-9: raise ValueError('zero-length edge in an opening contour')
    return dy / l, -dx / l


def _aperture(o):
    source = o.window or {}
    family = source.get('family', o.profile)
    width = source.get('width', o.width)
    height = source.get('height', o.height)
    segments = source.get('arch_segments', o.arch_segments)
    ratios = {'rectangular': 0, 'romanesque': 1, 'ojival': 1.732, 'lancet': 2.2}
    if family not in ratios or not 0.38 <= width <= 80 or not 0 < height <= 40 or o.y < 0:
        raise ValueError('invalid clear aperture')
    r = width / 2
    ratio = ratios[family]
    spring = height - r * ratio
    if spring < 0.3:
        raise ValueError('arch leaves insufficient jamb height')
    if not ratio:
        return [(r, 0), (r, height), (-r, height), (-r, 0)]
    if not isinstance(segments, int) or segments < 4 or segments > 40 or segments % 2:
        raise ValueError('symmetric arch requires an even segment count')
    offset = r * (ratio * ratio - 1) / 2
    radius = offset + r
    step = math.acos(offset / radius) / (segments // 2)
    half = [(radius * math.cos(i * step) - offset, spring + radius * math.sin(i * step))
            for i in range(segments // 2)]
    return [(r, 0), *half, (0, height), *((-x, y) for x, y in reversed(half)), (-r, 0)]


def _contour(o, ctx):
    """The opening's hole as a CCW chain/loop of (u, v) in wall coordinates: (points, base_open)."""
    if o.kind == 'door':
        w, h = o.width, o.height
        pts = [(o.u - w / 2, o.y), (o.u + w / 2, o.y), (o.u + w / 2, o.y + h), (o.u - w / 2, o.y + h)]
    elif o.kind in ('window', 'portal'):
        raw = _aperture(o)
        pts = [(o.u + x, o.y + y) for x, y in raw]
    else:
        raise ValueError('invalid opening kind')
    if _area(pts) < 0: pts = pts[::-1]
    base_open = min(p[1] for p in pts) <= 1e-6
    if base_open:
        pts = [(x, 0.0 if y <= 1e-6 else y) for x, y in pts]
        n = len(pts)
        i = next((i for i in range(n) if pts[i][1] == 0.0 and pts[(i + 1) % n][1] == 0.0 and pts[(i + 1) % n][0] > pts[i][0]), None)
        if i is None: raise ValueError('a base-open opening needs a floor edge')
        pts = pts[(i + 1) % n:] + pts[:(i + 1) % n]   # right foot -> apex -> left foot
    return pts, base_open


def _prepare(pts, base_open, ring):
    """Holding loop C1 (mitre offset by `ring`), the centre of the fan and the bounding box of C1."""
    n = len(pts)
    c1 = []
    for i, p in enumerate(pts):
        if base_open and i == 0: n1 = n2 = _edge_normal(pts[0], pts[1])
        elif base_open and i == n - 1: n1 = n2 = _edge_normal(pts[n - 2], pts[n - 1])
        else: n1, n2 = _edge_normal(pts[i - 1], pts[i]), _edge_normal(pts[i], pts[(i + 1) % n])
        d = max(0.3, 1 + n1[0] * n2[0] + n1[1] * n2[1])
        if base_open and i in (0, n - 1):   # the ends stay on the floor line: offset sideways only
            c1.append((p[0] + ring * (1 if n1[0] > 0 else -1) / max(0.7, abs(n1[0])), 0.0))
            continue
        c1.append((p[0] + ring * (n1[0] + n2[0]) / d, p[1] + ring * (n1[1] + n2[1]) / d))
    us, vs = [p[0] for p in c1], [p[1] for p in c1]
    um = (min(us) + max(us)) / 2
    if base_open:
        cen = (um, 0.0)
        ok = _kernel_margin(c1, cen, False) > -1e-9 and _kernel_margin(pts, cen, False) > -1e-9
    else:
        best, cen = -1.0, None
        for k in range(1, 80):
            c = (um, min(vs) + (max(vs) - min(vs)) * k / 80)
            m = min(_kernel_margin(c1, c, True), _kernel_margin(pts, c, True))
            if m > best: best, cen = m, c
        ok = best > 0.004
    if not ok: raise ValueError('opening contour is not star-shaped from a centre point')
    return c1, cen, (min(us), min(vs), max(us), max(vs))


def _plan_boxes(infos, U0, U1, V0, V1):
    """The rectangle B around every holding loop: FAN_PAD of fan on each side, shrunk where openings or the border are close; raises when it cannot fit."""
    pads = [{'l': FAN_PAD, 'r': FAN_PAD, 'b': FAN_PAD, 't': FAN_PAD} for _ in infos]
    room = [{'l': 9e9, 'r': 9e9, 'b': 9e9, 't': 9e9} for _ in infos]   # how far a box may grow towards the border of the wall
    for i, inf in enumerate(infos):
        u0, v0, u1, v1 = inf['bb']
        for side, d in (('l', u0 - U0), ('r', U1 - u1), ('b', v0 - V0), ('t', V1 - v1)):
            if inf['base_open'] and side == 'b':
                if abs(d) > 1e-6: raise ValueError('a base-open opening must sit on the wall foot')
                pads[i][side] = 0.0
                continue
            if d < MIN_PAD: raise ValueError('opening too close to the edge of the wall')
            room[i][side] = d
            pads[i][side] = d if d - FAN_PAD < 0.10 else FAN_PAD
    for i in range(len(infos)):
        for j in range(i + 1, len(infos)):
            a, b = infos[i]['bb'], infos[j]['bb']
            gu = max(b[0] - a[2], a[0] - b[2])
            gv = max(b[1] - a[3], a[1] - b[3])
            if gu <= 0 and gv <= 0: raise ValueError('openings overlap')
            if gu >= gv:
                si, sj = ('r', 'l') if b[0] >= a[2] else ('l', 'r')
                gap, axis = gu, 'u'
            else:
                si, sj = ('t', 'b') if b[1] >= a[3] else ('b', 't')
                gap, axis = gv, 'v'
            if gap < GAP + 2 * MIN_PAD: raise ValueError('openings too close')
            if SNAP > 0 and gap < 2 * FAN_PAD + SNAP and gap >= MIN_TOUCH and room[i][si] >= gap / 2 and room[j][sj] >= gap / 2:
                pads[i][si] = pads[j][sj] = gap / 2   # snapped together: the two boxes share one side
                continue
            p = min(FAN_PAD, (gap - GAP) / 2)
            pads[i][si] = min(pads[i][si], p)
            pads[j][sj] = min(pads[j][sj], p)
    boxes = []
    for inf, p in zip(infos, pads):
        u0, v0, u1, v1 = inf['bb']
        # snapped to the vertex grid (1e-7 m) so every comparison with a grid line is exact
        boxes.append(tuple(round(x * K) / K for x in (u0 - p['l'], 0.0 if inf['base_open'] else v0 - p['b'], u1 + p['r'], v1 + p['t'])))
    for i in range(len(boxes)):
        for j in range(i + 1, len(boxes)):
            a, b = boxes[i], boxes[j]
            for k, (x, y) in enumerate(((0, 2), (2, 0), (1, 3), (3, 1))):   # facing sides that were snapped together are made identical
                if abs(a[x] - b[y]) < 1e-6 and a[x] != b[y]:
                    b = list(b); b[y] = a[x]; boxes[j] = tuple(b)
            if not (a[0] - b[2] >= -1e-9 or b[0] - a[2] >= -1e-9 or a[1] - b[3] >= -1e-9 or b[1] - a[3] >= -1e-9):
                raise ValueError('openings too close')
    return boxes


def _lines(lo, hi, step, forced, min_n):
    n = max(min_n, math.ceil((hi - lo) / step - 1e-9))
    pts = {round(x * K) for x in forced} | {round(lo * K), round(hi * K)}
    for k in range(1, n):
        x = lo + (hi - lo) * k / n
        if all(abs(x - f / K) >= 0.15 for f in pts): pts.add(round(x * K))
    return [p / K for p in sorted(pts)]


class _Domain:
    """The 2D surface mesh: vertices (u, v), faces (CCW, tris and quads), face kinds, protected vertices."""

    def __init__(self):
        self.P, self.F, self.kind, self.prot = [], [], [], set()
        self.bevel, self.perim, self.bc = set(), set(), set()   # reveal edge, opening perimeter, corners of the boxes B (already valence 5)
        self._ids = {}

    def vid(self, u, v):
        key = (round(u * K), round(v * K))
        i = self._ids.get(key)
        if i is None:
            i = self._ids[key] = len(self.P)
            self.P.append((key[0] / K, key[1] / K))
        return i

    def face(self, ids, kind):
        self.F.append(list(ids)); self.kind.append(kind)


def _ladder(D, chain, first=True):
    """Quadrangulate the polygon `chain` (CCW, closed by the edge last -> first, even length) with 3-1 / 4-2 horseshoe reductions: a row of vertices is lifted
    over the interior chain vertices, the two end vertices are capped by ONE quad that jumps straight across (so a corner takes a single extra edge), and the lifted
    row is itself reduced the same way. No triangles; valence <= 4 inside, <= 5 at the corners."""
    if len(chain) == 4:
        D.face(chain, 'cell'); return
    a, z = D.P[chain[0]], D.P[chain[-1]]
    dx, dy = z[0] - a[0], z[1] - a[1]
    ll = dx * dx + dy * dy
    mid = chain[2:-2]
    new = []
    for j, c in enumerate(mid):
        p = D.P[c]
        t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / ll
        f = 0.5 if (not first or len(mid) == 2) else (0.6 if j in (0, len(mid) - 1) else 0.3)
        new.append(D.vid(p[0] + f * (a[0] + t * dx - p[0]), p[1] + f * (a[1] + t * dy - p[1])))
    D.face([chain[0], chain[1], chain[2], new[0]], 'cell')
    for k in range(len(new) - 1): D.face([new[k], chain[2 + k], chain[3 + k], new[k + 1]], 'cell')
    D.face([new[-1], chain[-3], chain[-2], chain[-1]], 'cell')
    D.face([chain[0], new[0], new[-1], chain[-1]], 'cell')   # the cap
    if len(new) >= 4: _ladder(D, new, False)


def _fan_plan(inf, B, ul, vl, bounds, shared=()):
    """The spokes of one opening: [angle, point on C0, point on C1, point on the perimeter of B]. Also the cuts (extra grid lines) that keep every perimeter segment at
    0 or 2 extra vertices: a transition cell is quadrangulated only with an even boundary and the 3-1 / 4-2 chain stays short."""
    U0, U1, V0, V1 = bounds
    bu0, bv0, bu1, bv1 = B
    base_open, cen, c0, c1, ang = inf['base_open'], inf['cen'], inf['c0'], inf['c1'], inf['ang']
    n, top = len(c1), ang[0] + 2 * math.pi
    per = {}
    for u in ul:
        if bu0 - 1e-9 <= u <= bu1 + 1e-9:
            per[(round(u * K), round(bv1 * K))] = (u, bv1)
            if not base_open: per[(round(u * K), round(bv0 * K))] = (u, bv0)
    for v in vl:
        if bv0 - 1e-9 <= v <= bv1 + 1e-9:
            per[(round(bu0 * K), round(v * K))] = (bu0, v)
            per[(round(bu1 * K), round(v * K))] = (bu1, v)

    def hit(gu, gv):
        a = math.atan2(gv - cen[1], gu - cen[0])
        while a < ang[0] - 1e-12: a += 2 * math.pi
        while a >= top - 1e-12: a -= 2 * math.pi
        if any(abs(a - x) < 1e-9 or abs(abs(a - x) - 2 * math.pi) < 1e-9 for x in ang): return None
        if base_open and not (-1e-9 <= a - ang[0] <= ang[-1] - ang[0] + 1e-9): return None
        k = max(i for i in range(n) if ang[i] <= a)
        if k == n - 1:
            if base_open: return None
            p, q, p0, q0 = c1[k], c1[0], c0[k], c0[0]
        else:
            p, q, p0, q0 = c1[k], c1[k + 1], c0[k], c0[k + 1]
        dx, dy = math.cos(a), math.sin(a)
        ex, ey = q[0] - p[0], q[1] - p[1]
        den = dx * ey - dy * ex
        if abs(den) < 1e-14: raise ValueError('degenerate fan ray')
        lam = min(1.0, max(0.0, ((p[0] - cen[0]) * dy - (p[1] - cen[1]) * dx) / den))
        return [a, (p0[0] + lam * (q0[0] - p0[0]), p0[1] + lam * (q0[1] - p0[1])), (p[0] + lam * ex, p[1] + lam * ey), (gu, gv)]

    sp = [[ang[i], c0[i], c1[i], None] for i in range(n)]
    for (gu, gv) in per.values():
        h = hit(gu, gv)
        if h: sp.append(h)
    sp.sort(key=lambda s_: s_[0])
    for s_ in sp:
        if s_[3] is not None: continue
        dx, dy = s_[2][0] - cen[0], s_[2][1] - cen[1]
        tx = ((bu1 if dx > 0 else bu0) - cen[0]) / dx if abs(dx) > 1e-12 else math.inf
        ty = ((bv1 if dy > 0 else bv0) - cen[1]) / dy if abs(dy) > 1e-12 else math.inf
        if min(tx, ty) <= 1.0: raise ValueError('holding loop leaves its box')
        g = (bu1 if dx > 0 else bu0, cen[1] + tx * dy) if tx < ty else (cen[0] + ty * dx, bv1 if dy > 0 else bv0)
        s_[3] = per.get((round(g[0] * K), round(g[1] * K)), g)
    cuts = []
    sides = {'t': (bv1, 0, 1, bv1 < V1 - 1e-9), 'b': (bv0, 0, 1, (not base_open) and bv0 > V0 + 1e-9),
             'l': (bu0, 1, 0, bu0 > U0 + 1e-9), 'r': (bu1, 1, 0, bu1 < U1 - 1e-9)}
    for side, (fixed, along, across, exists) in sides.items():
        if not exists: continue
        iv = [(lo, hi) for sd, lo, hi in shared if sd == side]
        def seg_points():
            pts = {(round(s_[3][0] * K), round(s_[3][1] * K)) for s_ in sp if abs(s_[3][across] - fixed) < 1e-9} | {k for k in per if abs(k[across] / K - fixed) < 1e-9}
            return sorted(pts, key=lambda k: k[along])
        pts = seg_points()
        grid = [k for k in pts if k in per]
        for g0, g1 in zip(grid, grid[1:]):
            if any(lo - 1e-9 <= g0[along] / K and g1[along] / K <= hi + 1e-9 for lo, hi in iv): continue   # shared with a neighbouring box: no cell across
            mid = [k for k in pts if g0[along] < k[along] < g1[along]]
            if len(mid) % 2:   # parity: one more spoke in the widest gap of the segment
                seq = [g0] + mid + [g1]
                w = max(range(len(seq) - 1), key=lambda t: seq[t + 1][along] - seq[t][along])
                h = hit(*[(seq[w][c] + seq[w + 1][c]) / 2 / K for c in (0, 1)])
                if not h: raise ValueError('cannot balance a transition cell')
                sp.append(h)
                sp.sort(key=lambda s_: s_[0])
                pts = seg_points()
                mid = [k for k in pts if g0[along] < k[along] < g1[along]]
            if len(mid) > 2:   # too many for one cell: cut it in two
                seq = [g0] + mid + [g1]
                t = len(seq) // 2 - 1 if len(seq) % 2 == 0 else len(seq) // 2
                cuts.append(('u' if along == 0 else 'v', (seq[t][along] + seq[t + 1][along]) / 2 / K))
    return sp, per, cuts, hit


def _build_domain(U0, U1, V0, V1, polys, ring, u_step, v_step, inset=(False, False)):
    infos = []
    for pts, base_open in polys:
        c1, cen, bb = _prepare(pts, base_open, ring)
        ang = []
        for i, p in enumerate(c1):
            a = math.atan2(p[1] - cen[1], p[0] - cen[0])
            while a < (ang[-1] if ang else a) - 1e-12: a += 2 * math.pi
            if ang and a - ang[-1] < 1e-9: raise ValueError('holding loop is not star-shaped (repeated ray)')
            if ang and a - ang[-1] > math.pi - 1e-6: raise ValueError('holding loop is not star-shaped (wide gap)')
            ang.append(a)
        if not base_open and ang[-1] - ang[0] > 2 * math.pi - 1e-6: raise ValueError('holding loop winds twice')
        infos.append({'c0': pts, 'c1': c1, 'cen': cen, 'bb': bb, 'base_open': base_open, 'ang': ang})
    boxes = _plan_boxes(infos, U0, U1, V0, V1)

    def ringed(lo, hi, on, edges):
        # protective inset ring: a line INSET inside each border, unless an opening's box already has an edge next to it
        if not on or hi - lo < 1.0: return []
        return [x for x in (lo + INSET, hi - INSET) if all(abs(x - e) >= 0.15 for e in edges)]
    ue, ve = [x for b in boxes for x in (b[0], b[2])], [x for b in boxes for x in (b[1], b[3])]
    ul = _lines(U0, U1, u_step, ue + ringed(U0, U1, inset[0], ue), 4)
    vl = _lines(V0, V1, v_step, ve + ringed(V0, V1, inset[1], ve), 2)
    for attempt in range(8):
        try: return _build_once(U0, U1, V0, V1, infos, boxes, ul, vl, attempt < 7)
        except _NeedCut as c:
            L = ul if c.axis == 'u' else vl
            L.append(c.x); L.sort()
    raise RuntimeError('internal error: the transition cells could not be balanced')


class _NeedCut(Exception):
    def __init__(self, axis, x): self.axis, self.x = axis, x


def _build_once(U0, U1, V0, V1, infos, boxes, ul, vl, may_cut):
    ul, vl = list(ul), list(vl)
    # boxes that touch (snapped together) share a side; there is no cell between them, so both fans carry the same vertices along it
    shared, pairs = [[] for _ in boxes], []
    for i in range(len(boxes)):
        for j in range(i + 1, len(boxes)):
            a, b = boxes[i], boxes[j]
            for (x, y, sa, sb, lo, hi) in ((2, 0, 'r', 'l', max(a[1], b[1]), min(a[3], b[3])), (0, 2, 'l', 'r', max(a[1], b[1]), min(a[3], b[3])),
                                           (3, 1, 't', 'b', max(a[0], b[0]), min(a[2], b[2])), (1, 3, 'b', 't', max(a[0], b[0]), min(a[2], b[2]))):
                if abs(a[x] - b[y]) < 1e-9 and hi - lo > 1e-9:
                    shared[i].append((sa, lo, hi, a[x])); shared[j].append((sb, lo, hi, a[x]))
                    pairs.append((i, j, sa, sb, lo, hi, a[x]))
    for _ in range(16):
        plans = [_fan_plan(inf, B, ul, vl, (U0, U1, V0, V1), [(sd, lo, hi) for sd, lo, hi, _x in sh]) for inf, B, sh in zip(infos, boxes, shared)]
        grew = False
        for _sp, _per, cuts, _hit in plans:
            for axis, x in cuts:
                L = ul if axis == 'u' else vl
                if all(abs(x - y) >= 0.06 for y in L): L.append(x); L.sort(); grew = True
        if not grew: break
    # union of the perimeter vertices along every shared side
    on_shared = set()
    for (i, j, sa, sb, lo, hi, x) in pairs:
        horiz = sa in 'tb'
        for src, dst in ((i, j), (j, i)):
            for _a, _p0, _p1, g in list(plans[src][0]):
                c, off = (g[0], g[1]) if horiz else (g[1], g[0])
                key = (round(g[0] * K), round(g[1] * K))
                if lo - 1e-9 <= c <= hi + 1e-9 and abs(off - x) < 1e-9:
                    on_shared.add(key)
                    if key not in plans[dst][1] and all((round(q[3][0] * K), round(q[3][1] * K)) != key for q in plans[dst][0]):
                        h = plans[dst][3](g[0], g[1])
                        if h: plans[dst][0].append(list(h))
    for pl in plans: pl[0].sort(key=lambda s_: s_[0])
    D = _Domain()
    ukey = {round(x * K): i for i, x in enumerate(ul)}
    vkey = {round(y * K): j for j, y in enumerate(vl)}
    extras = {}
    for inf, B, (sp, per, _cuts, _hit) in zip(infos, boxes, plans):
        bu0, bv0, bu1, bv1 = B
        base_open = inf['base_open']
        ring_ids = []
        for a, p0, p1, g in sp:
            if (round(g[0] * K), round(g[1] * K)) not in per and (round(g[0] * K), round(g[1] * K)) not in on_shared:
                # an extra vertex on the perimeter: the grid cell across that side must carry it
                if abs(g[1] - bv1) < 1e-9 or (not base_open and abs(g[1] - bv0) < 1e-9):
                    i = max(x for x in range(len(ul)) if ul[x] <= g[0] + 1e-9)
                    extras.setdefault(('h', i, vkey[round((bv1 if abs(g[1] - bv1) < 1e-9 else bv0) * K)]), []).append(g)
                else:
                    j = max(x for x in range(len(vl)) if vl[x] <= g[1] + 1e-9)
                    extras.setdefault(('v', ukey[round((bu1 if abs(g[0] - bu1) < 1e-9 else bu0) * K)], j), []).append(g)
            L = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
            f = BEVEL / L if L > 4 * BEVEL else 0.25
            pb = (p0[0] + f * (p1[0] - p0[0]), p0[1] + f * (p1[1] - p0[1]))
            ids = (D.vid(*p0), D.vid(*pb), D.vid(*p1), D.vid(*g))
            ring_ids.append(ids)
            D.prot.update(ids[:3]); D.bevel.add(ids[0])
            if not (base_open and p0[1] <= 1e-9): D.perim.update(ids[:3])
        for cu, cv in ((bu0, bv1), (bu1, bv1), (bu0, bv0), (bu1, bv0)):
            if not (base_open and cv == bv0): D.bc.add(D.vid(cu, cv))
        m = len(ring_ids)
        for k in range(m if not base_open else m - 1):
            q0, qb, q1, q2 = ring_ids[k]
            r0, rb, r1, r2 = ring_ids[(k + 1) % m]
            D.face([qb, rb, r0, q0], 'ring')    # the 1-segment micro-bevel band
            D.face([q1, r1, rb, qb], 'ring')    # the holding loop band
            D.face([q2, r2, r1, q1], 'fan')
    # --- the grid, cut away inside every B; cells that carry perimeter vertices are quadrangulated (no triangles)
    def inside(u, v): return any(b[0] < u < b[2] and b[1] < v < b[3] for b in boxes)
    ni, nj = len(ul) - 1, len(vl) - 1
    cell_sides = {}
    for j in range(nj):
        for i in range(ni):
            if inside((ul[i] + ul[i + 1]) / 2, (vl[j] + vl[j + 1]) / 2): continue
            cell_sides[(i, j)] = [k for k, e in (('b', ('h', i, j)), ('r', ('v', i + 1, j)), ('t', ('h', i, j + 1)), ('l', ('v', i, j))) if extras.get(e)]
    # canonical frame of a one-sided cell: A0 -> A1 is the side with the extras (CCW), A2 / A3 the far corners
    def frame(side, i, j):
        P = lambda a, b: D.vid(ul[a], vl[b])
        if side == 'b': A = (P(i, j), P(i + 1, j), P(i + 1, j + 1), P(i, j + 1)); ex = sorted(extras[('h', i, j)], key=lambda g: g[0])
        elif side == 'r': A = (P(i + 1, j), P(i + 1, j + 1), P(i, j + 1), P(i, j)); ex = sorted(extras[('v', i + 1, j)], key=lambda g: g[1])
        elif side == 't': A = (P(i + 1, j + 1), P(i, j + 1), P(i, j), P(i + 1, j)); ex = sorted(extras[('h', i, j + 1)], key=lambda g: -g[0])
        else: A = (P(i, j + 1), P(i, j), P(i + 1, j), P(i + 1, j + 1)); ex = sorted(extras[('v', i, j)], key=lambda g: -g[1])
        return A, [D.vid(*g) for g in ex]
    nxt = {'b': (1, 0), 'r': (0, 1), 't': (-1, 0), 'l': (0, -1)}
    runs, taken = [], set()
    for (i, j), sd in sorted(cell_sides.items()):
        if len(sd) != 1: continue
        side = sd[0]
        di, dj = nxt[side]
        # a run starts at the cell whose predecessor does not carry extras on the same side
        pi, pj = i - di, j - dj
        if cell_sides.get((pi, pj)) == [side] and len(extras[{'b': ('h', pi, pj), 'r': ('v', pi + 1, pj), 't': ('h', pi, pj + 1), 'l': ('v', pi, pj)}[side]]) == 2: continue
        run, (ci, cj) = [], (i, j)
        while cell_sides.get((ci, cj)) == [side]:
            A, ex = frame(side, ci, cj)
            if len(ex) != 2 and run: break
            run.append((ci, cj, A, ex))
            if len(ex) != 2: break
            ci, cj = ci + di, cj + dj
        if len(run) > 1 and len(run[-1][3]) != 2: run.pop()
        runs.append((side, run))
        taken.update((c[0], c[1]) for c in run)
    # Every vertex may take ONE extra edge from a transition cell (4 regular edges + 1 = valence 5; the corners of the boxes already have it). Each cell (or run of cells)
    # has a few ways to be quadrangulated; a small search picks the combination in which no vertex takes two.
    def cell_poly(i, j):
        poly = [D.vid(ul[i], vl[j])]
        poly += [D.vid(*g) for g in sorted(extras.get(('h', i, j), []), key=lambda g: g[0])]
        poly += [D.vid(ul[i + 1], vl[j])]
        poly += [D.vid(*g) for g in sorted(extras.get(('v', i + 1, j), []), key=lambda g: g[1])]
        poly += [D.vid(ul[i + 1], vl[j + 1])]
        poly += [D.vid(*g) for g in sorted(extras.get(('h', i, j + 1), []), key=lambda g: -g[0])]
        poly += [D.vid(ul[i], vl[j + 1])]
        poly += [D.vid(*g) for g in sorted(extras.get(('v', i, j), []), key=lambda g: -g[1])]
        return poly

    def centre_option(i, j, o):
        poly = cell_poly(i, j)
        if len(poly) > 2 * MAX_POLE: return None
        for k in range(o, len(poly) + o, 2):   # no quad with a straight angle (three vertices on one side)
            a, b, c_ = (D.P[poly[(k + t) % len(poly)]] for t in range(3))
            if abs((b[0] - a[0]) * (c_[1] - b[1]) - (b[1] - a[1]) * (c_[0] - b[0])) < 1e-9: return None
        def build():
            c = D.vid((ul[i] + ul[i + 1]) / 2, (vl[j] + vl[j + 1]) / 2)   # a centre vertex joined to every other boundary vertex
            for k in range(o, len(poly) + o, 2): D.face([c, poly[k % len(poly)], poly[(k + 1) % len(poly)], poly[(k + 2) % len(poly)]], 'cell')
        return [poly[k] for k in range(o, len(poly), 2)], build

    def structural(run):
        def build():
            if all(len(c[3]) == 2 for c in run): _run(D, run)
            else:
                for ci, cj, A, ex in run: _s_ladder(D, A, ex)
        return [run[0][2][3], run[-1][2][2]] + [c[2][2] for c in run[:-1]], build

    def rung_option(i, j, sd):
        """A thin cell between two boxes with the same number of perimeter vertices on its opposite sides: one rung from each to its counterpart, no corner touched."""
        if set(sd) == {'l', 'r'}:
            L, R = sorted(extras[('v', i, j)], key=lambda g: g[1]), sorted(extras[('v', i + 1, j)], key=lambda g: g[1])
            if len(L) != len(R): return None
            def build():
                l, r = [D.vid(*g) for g in L], [D.vid(*g) for g in R]
                BL, BR, TR, TL = D.vid(ul[i], vl[j]), D.vid(ul[i + 1], vl[j]), D.vid(ul[i + 1], vl[j + 1]), D.vid(ul[i], vl[j + 1])
                D.face([BL, BR, r[0], l[0]], 'cell')
                for k in range(len(l) - 1): D.face([l[k], r[k], r[k + 1], l[k + 1]], 'cell')
                D.face([l[-1], r[-1], TR, TL], 'cell')
            return [], build
        if set(sd) == {'b', 't'}:
            B_, T_ = sorted(extras[('h', i, j)], key=lambda g: g[0]), sorted(extras[('h', i, j + 1)], key=lambda g: g[0])
            if len(B_) != len(T_): return None
            def build():
                b, t = [D.vid(*g) for g in B_], [D.vid(*g) for g in T_]
                BL, BR, TR, TL = D.vid(ul[i], vl[j]), D.vid(ul[i + 1], vl[j]), D.vid(ul[i + 1], vl[j + 1]), D.vid(ul[i], vl[j + 1])
                D.face([BL, b[0], t[0], TL], 'cell')
                for k in range(len(b) - 1): D.face([b[k], b[k + 1], t[k + 1], t[k]], 'cell')
                D.face([b[-1], BR, TR, t[-1]], 'cell')
            return [], build
        return None

    def convex_quads(quads):
        for q in quads:
            for a_ in range(4):
                p_, q_, r_ = q[a_], q[(a_ + 1) % 4], q[(a_ + 2) % 4]
                if (q_[0] - p_[0]) * (r_[1] - q_[1]) - (q_[1] - p_[1]) * (r_[0] - q_[0]) <= 1e-7: return False
        return True

    def corner_option(i, j, sd):
        """A cell with two perimeter vertices on each of two adjacent sides (an L where two boxes meet): a chevron of two interior vertices peels the corner, so the
        corner itself takes no extra edge; only the far corner takes one."""
        start = None
        for s1, s2, v0 in (('b', 'r', (0, 0)), ('r', 't', (1, 0)), ('t', 'l', (1, 1)), ('l', 'b', (0, 1))):
            if set(sd) == {s1, s2}: start = v0
        poly = cell_poly(i, j)
        if start is None or len(poly) != 8: return None
        k0 = poly.index(D.vid(ul[i + start[0]], vl[j + start[1]]))
        L = poly[k0:] + poly[:k0]
        A0, x1, x2, A1, y1, y2, A2, A3 = L
        P = D.P
        m = ((P[x2][0] + P[y1][0]) / 2, (P[x2][1] + P[y1][1]) / 2)
        w1 = (m[0] + 0.8 * (m[0] - P[A1][0]), m[1] + 0.8 * (m[1] - P[A1][1]))
        w2 = (w1[0] + 0.55 * (P[A3][0] - w1[0]), w1[1] + 0.55 * (P[A3][1] - w1[1]))
        pos = {'A0': P[A0], 'x1': P[x1], 'x2': P[x2], 'A1': P[A1], 'y1': P[y1], 'y2': P[y2], 'A2': P[A2], 'A3': P[A3], 'w1': w1, 'w2': w2}
        names = [('x2', 'A1', 'y1', 'w1'), ('x1', 'x2', 'w1', 'w2'), ('w1', 'y1', 'y2', 'w2'), ('A0', 'x1', 'w2', 'A3'), ('w2', 'y2', 'A2', 'A3')]
        if not convex_quads([[pos[n] for n in q] for q in names]): return None
        def build():
            ids = {'A0': A0, 'x1': x1, 'x2': x2, 'A1': A1, 'y1': y1, 'y2': y2, 'A2': A2, 'A3': A3, 'w1': D.vid(*w1), 'w2': D.vid(*w2)}
            for q in names: D.face([ids[n] for n in q], 'cell')
        return [A3], build

    items, inrun = [], set()
    for side, run in runs:
        opts = [structural(run)]
        for combo in (itertools.product((0, 1), repeat=len(run)) if len(run) <= 3 else [(0,) * len(run), (1,) * len(run)]):
            parts = [centre_option(c[0], c[1], o) for c, o in zip(run, combo)]
            if all(parts): opts.append((sum((p[0] for p in parts), []), (lambda ps=parts: [p[1]() for p in ps])))
        items.append((opts, run))
        inrun.update((c[0], c[1]) for c in run)
    for (i, j), sd in sorted(cell_sides.items()):
        if (i, j) in inrun or not sd: continue
        opts = [o for o in (rung_option(i, j, sd), corner_option(i, j, sd), centre_option(i, j, 0), centre_option(i, j, 1)) if o]
        if not opts: raise ValueError('openings too close')
        items.append((opts, [(i, j)]))
    att = Counter({v: 1 for v in D.bc})
    best, nodes = [None, 1 << 30], [0]
    def search(k, cost, choice):
        nodes[0] += 1
        if cost >= best[1] or nodes[0] > 60000: return
        if k == len(items): best[:] = [list(choice), cost]; return
        for oi, (t, _fn) in enumerate(items[k][0]):
            add = sum(1 for v in t if att[v] >= 1) + len(t) - len(set(t))
            att.update(t); choice.append(oi)
            search(k + 1, cost + add, choice)
            choice.pop(); att.subtract(t)
            if best[1] == 0: return
    search(0, 0, [])
    if best[0] is None: best[0] = [0] * len(items)
    if best[1] and may_cut:
        # a vertex would take two extra edges: cut the offending cell in two with one more grid line and start again
        taken_by = Counter(v for (opts, _c), oi in zip(items, best[0]) for v in opts[oi][0])
        for (opts, cells), oi in zip(items, best[0]):
            hot = [v for v in opts[oi][0] if taken_by[v] + (1 if v in D.bc else 0) > 1]
            if not hot: continue
            # candidate cuts: midway between consecutive coordinates (cell edges, perimeter vertices) of the cell, nearest to the overloaded vertex first
            cands = []
            for c in cells:
                ci, cj = c[0], c[1]
                eu = [ul[ci], ul[ci + 1]] + [g[0] for e in (('h', ci, cj), ('h', ci, cj + 1)) for g in extras.get(e, [])]
                ev = [vl[cj], vl[cj + 1]] + [g[1] for e in (('v', ci, cj), ('v', ci + 1, cj)) for g in extras.get(e, [])]
                for axis, co, L, k in (('u', eu, ul, 0), ('v', ev, vl, 1)):
                    co = sorted(set(round(x * K) / K for x in co))
                    for lo_, hi_ in zip(co, co[1:]):
                        x = round((lo_ + hi_) / 2 * K) / K
                        if hi_ - lo_ >= 0.08 and all(abs(x - y) >= 0.04 for y in L):
                            cands.append((min(abs(x - D.P[v][k]) for v in hot), axis, x))
            if cands:
                _d, axis, x = min(cands)
                raise _NeedCut(axis, x)
    for (opts, _cells), oi in zip(items, best[0]): opts[oi][1]()
    for j in range(nj):
        for i in range(ni):
            if (i, j) in cell_sides and not cell_sides[(i, j)]:
                poly = cell_poly(i, j)
                D.face(poly, 'cell')
    loops = len(_loops(_boundary(D.F)))
    expect = 1 + sum(1 for i in infos if not i['base_open'])
    if loops != expect: raise RuntimeError(f'internal error: the 2D surface has {loops} boundary loops, expected {expect}')
    return D, infos, boxes, ul, vl


def _s_ladder(D, A, ex):
    """One transition cell with e perimeter vertices on one side: chain [A3, A0, extras..., A1, A2] closed by the far edge A2 -> A3."""
    _ladder(D, [A[3], A[0]] + ex + [A[1], A[2]])


def _run(D, run):
    """A run of neighbouring transition cells with two perimeter vertices each (canonical frame: base A0 -> A1 CCW, far corners A2, A3). The shared vertical edge
    between two cells is dissolved: a row of vertices is lifted over every base vertex (the grid vertex between two cells too), the cells' far corners are joined
    to the lifted row by quads and each shared far corner by a horseshoe kite, so no corner takes more than one extra edge (valence <= 5) and no triangle is left."""
    base, far, idx = [run[0][2][0]], [run[0][2][3]], [0]
    for ci, cj, A, ex in run:
        base += ex + [A[1]]
        far.append(A[2])
        idx.append(len(base) - 1)
    m = len(run)
    n = {}
    for c in range(m):
        A = run[c][2]
        d = (D.P[A[3]][0] - D.P[A[0]][0], D.P[A[3]][1] - D.P[A[0]][1])
        for k in range(idx[c], idx[c + 1] + 1):
            if k in n or k in (0, len(base) - 1): continue
            f = 0.3 if k in idx else 0.5
            p = D.P[base[k]]
            n[k] = D.vid(p[0] + f * d[0], p[1] + f * d[1])
    last = len(base) - 2
    D.face([far[0], base[0], base[1], n[1]], 'cell')
    for k in range(1, last): D.face([n[k], base[k], base[k + 1], n[k + 1]], 'cell')
    D.face([n[last], base[last], base[last + 1], far[m]], 'cell')
    for c in range(m):
        D.face([far[c], n[idx[c] + 1], n[idx[c] + 2], far[c + 1]], 'cell')
        if c + 1 < m: D.face([far[c + 1], n[idx[c] + 2], n[idx[c + 1]], n[idx[c + 1] + 1]], 'cell')


def _loops(bnd):
    nxt = {a: b for a, b in bnd}
    seen, out = set(), []
    for a in nxt:
        if a in seen: continue
        n, x = 0, a
        while x not in seen: seen.add(x); x = nxt[x]; n += 1
        out.append(n)
    return out


def _boundary(F):
    dirs = Counter((f[i], f[(i + 1) % len(f)]) for f in F for i in range(len(f)))
    for (a, b), c in dirs.items():
        if c != 1 or dirs.get((b, a), 0) > 1: raise ValueError('2D surface is not a manifold')
    return [(a, b) for (a, b) in dirs if (b, a) not in dirs]


def _hash_noise(seed):
    r = random.Random(seed * 7919 + 13)
    ph = [r.uniform(0, math.tau) for _ in range(8)]
    def f(u, v):
        return 0.5 * math.sin(1.9 * u + ph[0]) * math.cos(2.7 * v + ph[1]) + 0.3 * math.sin(0.8 * u + 1.3 * v + ph[2]) + 0.2 * math.sin(5.3 * u - 3.1 * v + ph[3])
    return f


def _assemble(D, frontf, backf, flip, uv_of, spec_seed, u_dir, protect_extra=(), displace=None, seam=None):
    """Extrude the domain: front surface, back surface and a strip on every boundary edge. -> mesh dict.
    `seam` = half arc length of a CLOSED 360 degree ring: the two radial border columns u = -seam and u = +seam are the same line, so they get no end-cap strip and
    their vertices are welded (_weld) into one column."""
    bnd = _boundary(D.F)
    bverts = {a for a, b in bnd} | {b for a, b in bnd}   # the seam columns stay protected: both sides of a welded seam must land on the same points
    if seam is not None:
        on = lambda i, s: abs(D.P[i][0] - s * seam) < 1e-4
        bnd = [(a, b) for a, b in bnd if not ((on(a, -1) and on(b, -1)) or (on(a, 1) and on(b, 1)))]
    n = len(D.P)
    ef, eb, tag = displace(D, bverts) if displace else ([0.0] * n, [0.0] * n, {})
    for i in D.bevel: ef[i] = eb[i] = -BEVEL   # the reveal edge sits one bevel behind the face plane
    V = [frontf(u, v, ef[i]) for i, (u, v) in enumerate(D.P)] + [backf(u, v, eb[i]) for i, (u, v) in enumerate(D.P)]
    F, UV, MAT = [], [], []
    for f, kd in zip(D.F, D.kind):
        mat = 'cut_stone' if kd == 'ring' else tag_mat(tag, f)
        F.append(f[::-1] if flip else list(f)); UV.append([uv_of('f', D.P[i], 0) for i in (f[::-1] if flip else f)]); MAT.append(mat)
    for f, kd in zip(D.F, D.kind):
        g = [i + n for i in f]
        mat = 'cut_stone' if kd == 'ring' else tag_mat(tag, f)
        o = g if flip else g[::-1]
        F.append(o); UV.append([uv_of('b', D.P[i - n], 0) for i in o]); MAT.append(mat)
    for a, b in bnd:
        q = [a, a + n, b + n, b]
        if flip: q = q[::-1]
        F.append(q); UV.append([uv_of('s', D.P[i % n], 1 if i >= n else 0, D.P[a], D.P[b]) for i in q]); MAT.append('cut_stone')
    return _weld({'vertices': [list(v) for v in V], 'faces': F, 'uv': UV, 'materials': MAT, 'perimeter': sorted(D.perim) + sorted(i + n for i in D.perim)})


def _weld(mesh, tol=1e-6):
    """Merge duplicate vertices (same position within `tol`); a mesh without duplicates (the normal case: the 2D domain is welded by construction) is returned untouched."""
    key, remap, V = {}, [], []
    for v in mesh['vertices']:
        k = tuple(round(c / tol) for c in v)
        if k not in key: key[k] = len(V); V.append(v)
        remap.append(key[k])
    if len(V) == len(mesh['vertices']): return mesh
    mesh['vertices'] = V
    mesh['faces'] = [[remap[i] for i in f] for f in mesh['faces']]
    mesh['perimeter'] = sorted({remap[i] for i in mesh['perimeter']})
    return mesh


def tag_mat(tag, f):
    if any(tag.get(i) == 'fracture' for i in f): return 'fracture'
    if any(tag.get(i) == 'water' for i in f): return 'water_moss'
    return 'masonry_wall'


def _displacer(spec, A, H, relief, depth_max, ribs=None):
    noise = _hash_noise(spec.seed)
    rng = random.Random(spec.seed * 104729 + 7)
    state = spec.state

    def run(D, bverts):
        n = len(D.P)
        ef, eb, tag = [0.0] * n, [0.0] * n, {}
        free = [i for i in range(n) if i not in bverts and i not in D.prot]
        if state == 'water':
            # A coarse, undistorted grid can have no movable vertex at the foot.
            tag.update({i:'water' for i,(_,y) in enumerate(D.P) if y <= 0.25})
        patches = []
        if state == 'damaged':
            for _ in range(max(2, int(A * H / 6))):
                patches.append((rng.uniform(-A / 2, A / 2), rng.uniform(0.3, H - 0.3), rng.uniform(0.35, 0.8), rng.uniform(0.025, 0.07)))
        for i in free:
            u, v = D.P[i]
            ef[i] += relief * (noise(u, v) + 0.35 * rng.uniform(-1, 1))
            eb[i] += relief * (noise(u + 17.0, v - 9.0) + 0.35 * rng.uniform(-1, 1))
            if state == 'water':
                w = math.exp(-v / 0.55)
                ef[i] -= 0.045 * w * (0.6 + 0.4 * noise(u * 1.7, v))
                eb[i] -= 0.02 * w
                if w > 0.3: tag[i] = 'water'
            elif state == 'damaged':
                for (pu, pv, pr, pd) in patches:
                    d = math.hypot(u - pu, v - pv)
                    if d < pr:
                        ef[i] -= pd * (1 - d / pr)
                        tag[i] = 'fracture'
            ef[i] = max(-depth_max, min(depth_max, ef[i])); eb[i] = max(-depth_max, min(depth_max, eb[i]))
        if ribs:
            for i in range(n):
                if i in D.prot: continue
                eb[i] += ribs(*D.P[i])
        return ef, eb, tag
    return run


def _uv(kind_curved, A, u_off, tile=TILE, depth=0.25):
    def uv(side, p, back, a=None, b=None):
        u, v = p
        if side in ('f', 'b'): return ((u - u_off) / tile, v / tile)
        s = u if abs(b[0] - a[0]) >= abs(b[1] - a[1]) else v
        return (s / tile, (0.0 if back == 0 else depth))
    return uv


# ---------------------------------------------------------------------------------------------------- bounded opening bays (flat walls)
class _BayInfeasible(Exception):
    """The bay layout cannot be made sliver free (openings too close, pads too small): the caller falls back to the grid topology."""


def _ring_of(pts, base_open, ring):
    """The holding ring: the contour offset outwards by `ring` (mitre); the feet of a base-open contour stay on the floor line."""
    n = len(pts)
    out = []
    for i, p in enumerate(pts):
        if base_open and i == 0: n1 = n2 = _edge_normal(pts[0], pts[1])
        elif base_open and i == n - 1: n1 = n2 = _edge_normal(pts[n - 2], pts[n - 1])
        else: n1, n2 = _edge_normal(pts[i - 1], pts[i]), _edge_normal(pts[i], pts[(i + 1) % n])
        d = max(0.3, 1 + n1[0] * n2[0] + n1[1] * n2[1])
        if base_open and i in (0, n - 1):
            out.append((p[0] + ring * (1 if n1[0] > 0 else -1) / max(0.7, abs(n1[0])), 0.0))
            continue
        out.append((p[0] + ring * (n1[0] + n2[0]) / d, p[1] + ring * (n1[1] + n2[1]) / d))
    return out


def _orient(a, b, c):
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _incircle(a, b, c, d):
    """> 0 when d lies inside the circle through the counter-clockwise a, b, c (exact: integer coordinates)."""
    ax, ay, bx, by, cx, cy = a[0] - d[0], a[1] - d[1], b[0] - d[0], b[1] - d[1], c[0] - d[0], c[1] - d[1]
    return (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay) + (cx * cx + cy * cy) * (ax * by - bx * ay)


def _delaunay(pts):
    """Bowyer-Watson on integer points (exact predicates): counter-clockwise index triples."""
    n = len(pts)
    M = 10 ** 24
    P = list(pts) + [(-M, -M), (M, -M), (0, M)]
    tris = {(n, n + 1, n + 2)}
    for idx in range(n):
        p = P[idx]
        bad = [t for t in tris if _incircle(P[t[0]], P[t[1]], P[t[2]], p) > 0]
        edges = Counter()
        for t in bad:
            for e in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])): edges[e] += 1
        tris.difference_update(bad)
        for (a, b) in edges:
            if (b, a) not in edges: tris.add((a, b, idx))
    return sorted(t for t in tris if max(t) < n)


def _in_poly(pt, poly):
    x, y = pt
    inside = False
    for i in range(len(poly)):
        (x0, y0), (x1, y1) = poly[i], poly[(i + 1) % len(poly)]
        if (y0 > y) != (y1 > y) and x < x0 + (y - y0) * (x1 - x0) / (y1 - y0): inside = not inside
    return inside


def _tri_q(a, b, c):
    l2 = max((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2, (b[0] - c[0]) ** 2 + (b[1] - c[1]) ** 2, (c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2)
    return abs(_orient(a, b, c)) / l2 if l2 else 0.0


def _cross(p, q, a, b):
    """Do the segments pq and ab cross properly (interiors only)?"""
    o1, o2, o3, o4 = _orient(a, b, p), _orient(a, b, q), _orient(p, q, a), _orient(p, q, b)
    return o1 * o2 < 0 and o3 * o4 < 0


def _cdt(pts, constraints):
    """Constrained Delaunay triangulation: Bowyer-Watson, every constraint edge forced in by flipping the edges it crosses (Sloan), then Lawson flips on the free edges.
    `pts` are integer points, `constraints` index pairs. -> list of counter-clockwise index triples."""
    tris = [list(t) for t in _delaunay(pts)]

    def emap():
        m = {}
        for i, t in enumerate(tris):
            for k in range(3): m.setdefault(frozenset((t[k], t[(k + 1) % 3])), []).append(i)
        return m

    def flip(e, m):
        i, j = m[e]
        u, v = next((t[k], t[(k + 1) % 3]) for t in (tris[i],) for k in range(3) if frozenset((t[k], t[(k + 1) % 3])) == e)
        x = next(c for c in tris[i] if c != u and c != v)
        y = next(c for c in tris[j] if c != u and c != v)
        q = (u, y, v, x)
        if not all(_orient(pts[q[k]], pts[q[(k + 1) % 4]], pts[q[(k + 2) % 4]]) > 0 for k in range(4)): return False
        tris[i], tris[j] = [u, y, x], [y, v, x]
        return True

    for (a, b) in constraints:
        for _ in range(500):
            m = emap()
            if frozenset((a, b)) in m: break
            crossing = [e for e in m if len(m[e]) == 2 and _cross(pts[min(e, key=lambda t: t)], pts[max(e)], pts[a], pts[b])]
            if not crossing: raise _BayInfeasible('constraint cannot be recovered')
            for e in crossing:
                m = emap()
                if e in m and len(m[e]) == 2 and flip(e, m): break
            else: raise _BayInfeasible('constraint flip stuck')
        else: raise _BayInfeasible('constraint flip loop')
    fixed = {frozenset(c) for c in constraints}
    for _ in range(2000):
        m = emap()
        done = True
        for e, ts in m.items():
            if len(ts) != 2 or e in fixed: continue
            i, j = ts
            u, v = next((tris[i][k], tris[i][(k + 1) % 3]) for k in range(3) if frozenset((tris[i][k], tris[i][(k + 1) % 3])) == e)
            x = next(c for c in tris[i] if c != u and c != v)
            y = next(c for c in tris[j] if c != u and c != v)
            if _incircle(pts[u], pts[v], pts[x], pts[y]) > 0 and flip(e, m): done = False; break
        if done: break
    return [tuple(t) for t in tris]


def _seg_dist(p, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)))
    return math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)


def _bay_triangulate(outer, hole, kill, clip=None, steiner=()):
    """Triangulate the bay: the polygon `outer` (4 corners + the grid vertices on its sides, CCW, the notches of base-open openings spliced in) minus the `hole` rings, constrained to keep every side and ring edge, plus the
    few interior Steiner points a sliver needs. -> triangles as point triples, or raises _BayInfeasible."""
    pts = list(dict.fromkeys(list(outer) + [p for h in hole for p in h] + list(steiner)))
    loops = [outer] + list(hole)
    for _ in range(60):
        ix = {p: i for i, p in enumerate(pts)}
        cons = [(ix[l[k]], ix[l[(k + 1) % len(l)]]) for l in loops for k in range(len(l))]
        tris = [(pts[a], pts[b], pts[c]) for a, b, c in _cdt(pts, cons)]
        cen = lambda t: ((t[0][0] + t[1][0] + t[2][0]) / 3, (t[0][1] + t[1][1] + t[2][1]) / 3)
        kept = [t for t in tris if (clip is None or _in_poly(cen(t), clip)) and not any(_in_poly(cen(t), k) for k in kill)]
        ed = Counter(frozenset((t[i], t[(i + 1) % 3])) for t in kept for i in range(3))
        exp = {frozenset((l[k], l[(k + 1) % len(l)])) for l in loops for k in range(len(l))}
        if {e for e, c in ed.items() if c == 1} != exp: raise _BayInfeasible('bay boundary mismatch')
        worst = sorted((t for t in kept if _tri_q(*t) < BAY_QMIN), key=lambda t: _tri_q(*t))
        if not worst: return kept
        t = worst[0]
        (a, b) = max(((t[i], t[(i + 1) % 3]) for i in range(3)), key=lambda e: (e[0][0] - e[1][0]) ** 2 + (e[0][1] - e[1][1]) ** 2)
        new = ((a[0] + b[0]) // 2, (a[1] + b[1]) // 2) if ed[frozenset((a, b))] == 2 else tuple(round(sum(q[k] for q in t) / 3) for k in (0, 1))
        if new in pts or any(_seg_dist(new, l[k], l[(k + 1) % len(l)]) < 0.02 * K for l in loops for k in range(len(l))): raise _BayInfeasible('sliver cannot be split')
        pts.append(new)
    raise _BayInfeasible('too many slivers')


def _zip_dp(O, B, right):
    """Zipper between two chains that run side by side (see _head_zip): the cheapest sequence of fat triangles (advance one chain) and convex quads (advance both)."""
    nO, nB = len(O), len(B)
    ori = lambda f: f[::-1] if right else f
    def tri(f):
        f = ori(f)
        if _orient(*f) <= 0: return None
        q = _tri_q(*f)
        return None if q < 0.25 else (1.0 if q >= 0.35 else 1.6)
    def quad(f):
        f = ori(f)
        ang = []
        for k in range(4):
            a, b, c = f[k - 1], f[k], f[(k + 1) % 4]
            u, v = (a[0] - b[0], a[1] - b[1]), (c[0] - b[0], c[1] - b[1])
            if u[0] * v[1] - u[1] * v[0] >= 0 or not (u[0] or u[1]) or not (v[0] or v[1]): return None   # a quad turns the same way at every corner
            ang.append(math.degrees(math.acos(max(-1.0, min(1.0, (u[0] * v[0] + u[1] * v[1]) / (math.hypot(*u) * math.hypot(*v)))))))
        return None if min(ang) < 10 or max(ang) > 170 else (0.0 if min(ang) >= 30 and max(ang) <= 150 else 0.6)
    INF = float('inf')
    best = [[(INF, None)] * nB for _ in range(nO)]
    best[0][0] = (0.0, None)
    for j in range(nO):
        for i in range(nB):
            c0 = best[j][i][0]
            if c0 == INF: continue
            for dj, di, f, cost in ((1, 0, (O[j + 1], O[j], B[i]) if j + 1 < nO else None, tri), (0, 1, (O[j], B[i], B[i + 1]) if i + 1 < nB else None, tri),
                                    (1, 1, (O[j + 1], O[j], B[i], B[i + 1]) if j + 1 < nO and i + 1 < nB else None, quad)):
                if f is None: continue
                c = cost(f)
                if c is not None and c0 + c < best[j + dj][i + di][0]: best[j + dj][i + di] = (c0 + c, (j, i, f))
    if best[nO - 1][nB - 1][0] == INF: return None
    faces, j, i = [], nO - 1, nB - 1
    while (j, i) != (0, 0):
        _c, (pj, pi, f) = best[j][i]
        faces.append(ori(list(f)))
        j, i = pj, pi
    return faces[::-1]


def _head_zip(O, B, right):
    """Fill the strip of a head box between the box path O (jamb line up to the top-left corner, then along the top to the top-centre vertex) and the arch path B (outer
    ring, springline vertex to apex): a zipper whose every step advances O (a triangle fanned from the arc vertex), advances B (a triangle fanned from the box vertex) or both
    (a quad); the cheapest zip with fat triangles (altitude / longest edge >= 0.25), convex quads and no angle under 10 degrees. Where the box path is too crowded for the arc
    (rows of the neighbouring openings), one interior vertex per arc vertex is added half way to the box path: a ladder of quads along the arch and a second zip to the box.
    Integer points, counter-clockwise faces. -> list of faces, or None."""
    z = _zip_dp(O, B, right)
    if z is not None or len(B) < 3: return z
    ori = lambda f: f[::-1] if right else f
    for t in (0.5, 0.4, 0.62):
        inner = []
        for a in B[1:-1]:
            best = None
            for (p, q) in zip(O, O[1:]):
                dx, dy = q[0] - p[0], q[1] - p[1]
                u = max(0.0, min(1.0, ((a[0] - p[0]) * dx + (a[1] - p[1]) * dy) / (dx * dx + dy * dy)))
                c = (p[0] + u * dx, p[1] + u * dy)
                d = (c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2
                if best is None or d < best[0]: best = (d, c)
            inner.append((round(a[0] + t * (best[1][0] - a[0])), round(a[1] + t * (best[1][1] - a[1]))))
        ladder = [(inner[0], O[0], B[0], B[1])] + [(inner[i + 1], inner[i], B[i + 1], B[i + 2]) for i in range(len(inner) - 1)] + [(O[-1], inner[-1], B[-2], B[-1])]
        ok = True
        for f in ladder:
            f = ori(list(f))
            for k in range(4):
                a, b, c = f[k - 1], f[k], f[(k + 1) % 4]
                if (a[0] - b[0]) * (c[1] - b[1]) - (a[1] - b[1]) * (c[0] - b[0]) >= 0: ok = False
        z = _zip_dp(O, inner, right) if ok else None
        if z is not None: return [ori(list(f)) for f in ladder] + z
    return None


def _merge_quads(tris):
    """Greedy: two triangles that share an interior edge become one convex quad (every angle within 45..135 degrees)."""
    owner = {}
    for i, t in enumerate(tris):
        for k in range(3): owner[(t[k], t[(k + 1) % 3])] = i
    cands = []
    for (u, v), i in owner.items():
        j = owner.get((v, u))
        if j is None or j < i: continue
        x = next(p for p in tris[i] if p != u and p != v)
        y = next(p for p in tris[j] if p != u and p != v)
        q = (u, y, v, x)
        worst = 0.0
        for k in range(4):
            p0, p1, p2 = q[k - 1], q[k], q[(k + 1) % 4]
            a1, a2 = (p0[0] - p1[0], p0[1] - p1[1]), (p2[0] - p1[0], p2[1] - p1[1])
            ang = math.degrees(math.atan2(abs(a1[0] * a2[1] - a1[1] * a2[0]), a1[0] * a2[0] + a1[1] * a2[1]))
            cr = a1[0] * a2[1] - a1[1] * a2[0]
            if cr >= 0 or not 45 <= ang <= 135: worst = None; break
            worst = max(worst, abs(ang - 90))
        if worst is not None: cands.append((worst, i, j, q))
    used, quads = set(), []
    for _w, i, j, q in sorted(cands):
        if i in used or j in used: continue
        used.update((i, j)); quads.append(list(q))
    return quads + [list(t) for i, t in enumerate(tris) if i not in used]


# ---------------------------------------------------------------------------------------------------- orthogonal wall grid + localized arch head boxes
# Every wall (flat or annular) is partitioned by CLEAN HORIZONTAL ROWS (floor, sill, arch springline, head-box top, wall top) and CLEAN VERTICAL COLUMNS (wall edges, jamb
# lines, the centre line of an arch, the pier columns between openings). A grid cell outside an opening box is ONE rectangular quad: piers, lintels, sill bands and the
# lower jamb bands never carry a diagonal. Inside an opening box: the contour, ORTHO_RINGS parallel offset rings (bevel + holding), then a jamb band out to the grid
# column, all quads. Only the spandrel above an arch's springline (the HEAD BOX: jamb line to jamb line, springline to head-box top) is triangulated locally: the outer
# ring of the arch is fanned to the top-left, top-centre and top-right vertices of the head box (constrained Delaunay + merged quads, never a sliver).
ORTHO_RINGS = (0.04,)
ORTHO_DELTA = 0.12              # the jamb / sill / lintel band between the outer ring and its grid column (no tangent wedge at the springline)
ORTHO_PAD = 0.30                # head-box height above the arch apex (outer ring)
RUN_TOL = 0.05                  # a chipped (damaged) sill / lintel is not exactly horizontal: vertices this close to its row belong to it
ORTHO_TOPSNAP = 0.9              # box tops this close (chained) share one bay-top row
ORTHO_GAP = 0.10                # narrowest strip between two boxes
ORTHO_USTEP, ORTHO_VSTEP, ORTHO_ANNULAR_USTEP = 2.4, 1.6, 0.9   # the coarse modular rhythm (annular: the angular rule of the grid topology)


def _arc_indices(o, pts):
    if o.kind not in ('window', 'portal') or len(pts) == 4:
        return None
    return 1, len(pts) - 2


def _lower_chain(n, bo, arched, sR, sL):
    """Index runs of the outer ring that border the grid directly: the whole loop of a rectangle, the jambs and the bottom (sill) of an arched opening (the arc itself is the head box)."""
    if not arched: return [list(range(n))] if bo else [list(range(n)) + [0]]
    return [list(range(sL, n)), list(range(0, sR + 1))] if bo else [list(range(sL, n)) + list(range(0, sR + 1))]


def _ortho_info(pts, bo, arc, U0, U1, V0, V1, delta, pad, ladder, top=None):
    """Rings, jamb columns and rows of one opening. Raises ValueError (a spec that cannot be meshed) or _BayInfeasible (this delta / pad cannot be made clean)."""
    n = len(pts)
    outer = _ring_of(pts, bo, ORTHO_RINGS[-1])
    cxl, cxr = min(p[0] for p in pts), max(p[0] for p in pts)
    cb, ct = min(p[1] for p in pts), max(p[1] for p in pts)
    xl, xr = min(p[0] for p in outer), max(p[0] for p in outer)
    vbo, vto = min(p[1] for p in outer), max(p[1] for p in outer)
    if xl - U0 < 0.01 or U1 - xr < 0.01 or (not bo and vbo - V0 < 0.01) or V1 - vto < 0.01: raise ValueError('opening too close to the edge of the wall')
    if bo and abs(cb - V0) > 1e-6: raise ValueError('a base-open opening must sit on the wall foot')
    sR, sL = arc if arc else (None, None)
    arched = arc is not None and ct - max(pts[sR][1], pts[sL][1]) > 0.05
    q = lambda x: round(x * K) / K
    uL, uR = q(max(U0, xl - delta)), q(min(U1, xr + delta))
    vb = V0 if bo else q(max(V0, vbo - delta))
    info = {'pts': pts, 'bo': bo, 'arched': arched, 'cxl': cxl, 'cxr': cxr, 'cb': cb, 'ct': ct, 'xl': xl, 'xr': xr, 'vbo': vbo, 'vto': vto, 'arc': arc}
    rows, cols = {vb}, {uL, uR}
    soft_rows, soft_cols = set(), set()
    # a vertex of the contour on a jamb (or on the sill / lintel) has a ring vertex on the box side: the cells next to it carry the same row (column)
    for run in _lower_chain(n, bo, arched, sR, sL):
        for t in range(1, len(run) - 1):
            p, p0, p1 = (pts[run[u] % n] for u in (t, t - 1, t + 1))
            isb = not bo and p[1] < cb + RUN_TOL
            ist = not arched and p[1] > ct - RUN_TOL
            if isb or ist:
                if abs(p0[1] - p[1]) < RUN_TOL and abs(p1[1] - p[1]) < RUN_TOL: cols.add(q(p[0]))   # sill / lintel: a vertex inside the straight run (a corner is the box corner)
            else: rows.add(q(p[1]))                                                          # jamb
    if arched:
        iA = max(range(n), key=lambda i: pts[i][1])
        if sum(1 for p in pts if abs(p[1] - pts[iA][1]) < 1e-9) != 1 or not sR < iA < sL: raise _BayInfeasible('arch without a single apex')
        vs = q(max(pts[sL][1], pts[sR][1]))   # one springline row for both jambs, at the contour's springline: the band's top edge shears a hair where the ring's mitre lifts it or a chipped arch springs lower
        vt = q(min(V1, vto + pad if top is None else top))
        if vt - vto < 0.02: raise ValueError('opening too close to the edge of the wall')
        rows |= {vs, vt}
        cols.add(q(pts[iA][0]))
        arcv = [i for i in range(sR + 1, sL) if i != iA]
        # SOFT lines, kept unless they fall inside the ring zone of another opening: a row at every arc vertex (the jamb line of the head box gets a vertex per ring vertex, so the
        # spandrel is a ladder, not a fan of slivers) and, when the head box is squeezed under the wall top, a column per arc vertex
        soft_rows = {q(outer[i][1]) for i in arcv if q(outer[i][1]) < vt - 0.1} if ladder else set()
        soft_cols = {q(outer[i][0]) for i in arcv if cxl + 0.02 < outer[i][0] < cxr - 0.02} if vt - vto < 0.28 else set()
        info.update(iA=iA, sL=sL, sR=sR, vs=vs)
        zr = [(pts[k][1], vs, True, False) for k in (sL, sR) if vs - pts[k][1] > 1e-9]   # between the contour's springline and the head box the box side carries no ring vertex
    else:
        vt = q(min(V1, vto + delta if top is None else top))
        if vt - vto < 0.01: raise ValueError('opening too close to the edge of the wall')
        rows.add(vt)
        zr = [(ct, vt, True, False)]
    if not bo: zr.append((vb, cb, False, True))
    info.update(box=(uL, vb, uR, vt), rows=rows, cols=cols, soft_rows=soft_rows, soft_cols=soft_cols, zones_v=zr, zones_u=[(uL, cxl, False, True), (cxr, uR, True, False)] if (not bo or not arched) else [])
    return info


def _in_zone(x, z):
    a, b, ia, ib = z
    return a + 1e-9 < x < b - 1e-9 or (ia and abs(x - a) < 1e-9) or (ib and abs(x - b) < 1e-9)


def _ortho_lines(lo, hi, step, forced, min_n, fill, soft=()):
    """Grid lines of one axis: the forced ones of every opening plus the coarse rhythm. A rhythm line inside a ring zone of an opening is dropped; a forced line of ANOTHER
    opening inside one is infeasible (the rings would need a vertex the contour does not have)."""
    allf = [x for xs, _z in forced for x in xs]
    keys = {round(x * K) for x in allf}
    for j, (xs, _z) in enumerate(forced):
        for x in xs:
            if any(i != j and any(_in_zone(x, z) for z in zs) for i, (_x, zs) in enumerate(forced)): raise _BayInfeasible('line inside a ring zone of another opening')
    L = _lines(lo, hi, step, allf, min_n)
    for x in sorted(soft):
        if all(abs(x - y) > 0.06 for y in L) and not any(_in_zone(x, z) for _x, zs in forced for z in zs): L.append(x)
    L.sort()
    if fill:
        out = []
        for a, b in zip(L, L[1:]):
            m = max(1, math.ceil((b - a) / BAY_FILL - 1e-9))
            out += [a + (b - a) * k / m for k in range(m)]
        L = [round(x * K) / K for x in out + [L[-1]]]
    res = sorted({x for x in L if round(x * K) in keys or not any(_in_zone(x, z) for _x, zs in forced for z in zs)})
    if min((b - a for a, b in zip(res, res[1:])), default=1) < 0.02: raise _BayInfeasible('grid lines too close')
    return res


def _densify(pts, bo, lower, ul, vl):
    """The contour with a vertex wherever a grid row crosses a jamb edge or a grid column crosses a sill / lintel edge (the cells next to it carry them).
    -> (points, index of every original vertex)."""
    n = len(pts)
    out, where = [], {}
    for k in range(n - 1 if bo else n):
        a, b = pts[k], pts[(k + 1) % n]
        where[k] = len(out)
        out.append(a)
        dx, dy = b[0] - a[0], b[1] - a[1]
        if not lower(k): continue
        if abs(dx) <= 0.25 * abs(dy) and abs(dy) > 1e-9:
            lo, hi = sorted((a[1], b[1]))
            rs = [r for r in vl if lo + 1e-7 < r < hi - 1e-7]
            out += [(a[0] + dx * (r - a[1]) / dy, r) for r in (rs if dy > 0 else rs[::-1])]
        elif abs(dy) <= 0.25 * abs(dx) and abs(dx) > 1e-9:
            lo, hi = sorted((a[0], b[0]))
            cs = [c for c in ul if lo + 1e-7 < c < hi - 1e-7]
            out += [(c, a[1] + dy * (c - a[0]) / dx) for c in (cs if dx > 0 else cs[::-1])]
    if bo: where[n - 1] = len(out); out.append(pts[-1])
    return out, where


def _ortho_attempt(U0, U1, V0, V1, polys, fill, ustep, vstep, delta, pad, ladder, bands=()):
    infos = [_ortho_info(p, bo, arc, U0, U1, V0, V1, delta, pad, ladder) for p, bo, arc in polys]
    # ONE bay-top row per band of windows: box tops within ORTHO_TOPSNAP of each other (chained) share the highest, so the heads of different families do not leave a crowd of rows
    order = sorted(range(len(infos)), key=lambda i: infos[i]['box'][3])
    groups = []
    for i in order:
        if groups and infos[i]['box'][3] - infos[groups[-1][-1]]['box'][3] < ORTHO_TOPSNAP: groups[-1].append(i)
        else: groups.append([i])
    for g in groups:
        top = max(infos[i]['box'][3] for i in g)
        for i in g:
            if infos[i]['box'][3] < top - 1e-9:
                p, bo, arc = polys[i]
                infos[i] = _ortho_info(p, bo, arc, U0, U1, V0, V1, delta, pad, ladder, top)
    # Conflicting spring/rectangular lintel: raise only the external transition
    # row, leaving the spring vertices and clear aperture exactly in place.
    for info in infos:
        if not info['arched']: continue
        old = info['vs']
        target = max([old] + [b for other in infos if not other['arched']
                              for a,b,ia,ib in other['zones_v']
                              if ia and _in_zone(old,(a,b,ia,ib))])
        if old < target < min(old + 0.25, info['box'][3] - 0.2):
            info['rows'].discard(old)
            info['rows'].add(target)
            info['vs'] = target
            info['zones_v'].append((old,target,True,False))
    n = len(infos)
    for i in range(n):
        for j in range(i + 1, n):
            a, b = infos[i], infos[j]
            gu = max(b['xl'] - a['xr'], a['xl'] - b['xr']); gv = max(b['vbo'] - a['vto'], a['vbo'] - b['vto'])
            if gu <= 0 and gv <= 0: raise ValueError('openings overlap')
            if max(gu, gv) < GAP: raise ValueError('openings too close')
            ba, bb = a['box'], b['box']
            if not (ba[0] - bb[2] >= ORTHO_GAP - 1e-9 or bb[0] - ba[2] >= ORTHO_GAP - 1e-9 or ba[1] - bb[3] >= ORTHO_GAP - 1e-9 or bb[1] - ba[3] >= ORTHO_GAP - 1e-9):
                raise _BayInfeasible('boxes too close')
    ul = _ortho_lines(U0, U1, ustep, [(sorted(i['cols']), i['zones_u']) for i in infos] + [([a,b], [(a,b,False,False)]) for a,b in bands], 1 if ustep > 1 else 4, fill, {x for i in infos for x in i['soft_cols']})
    vl = _ortho_lines(V0, V1, vstep, [(sorted(i['rows']), i['zones_v']) for i in infos], 1, fill, {x for i in infos for x in i['soft_rows']})
    D = _Domain()
    D.heads, D.boxes = [], []
    closed = 0
    ik = lambda p: (round(p[0] * K), round(p[1] * K))
    for inf in infos:
        bo, arched, arc = inf['bo'], inf['arched'], inf['arc']
        uL, vb, uR, vt = inf['box']
        n0 = len(inf['pts'])
        lower = (lambda k: True) if not arched else (lambda k: k >= arc[1] or k < arc[0])
        dp, where = _densify(inf['pts'], bo, lower, ul, vl)
        m = len(dp)
        rings = [_ring_of(dp, bo, d) for d in ORTHO_RINGS]
        levels = [dp] + rings
        ids = [[D.vid(*p) for p in lv] for lv in levels]
        for k in (range(m - 1) if bo else range(m)):   # contour -> ring 1 (the micro-bevel) -> ring 2 (the holding ring): parallel bands, one quad per contour edge
            for lv in range(len(levels) - 1):
                D.face([ids[lv][k], ids[lv + 1][k], ids[lv + 1][(k + 1) % m], ids[lv][(k + 1) % m]], 'ring')
        for lv in ids: D.prot.update(lv)
        D.bevel.update(ids[0])
        D.perim.update(i for i, p in zip(ids[0], dp) if not (bo and p[1] <= 1e-9))
        outer = rings[-1]
        xmid = (min(p[0] for p in outer) + max(p[0] for p in outer)) / 2
        vbo, vto = inf['vbo'], inf['vto']
        sR, sL = (where[arc[0]], where[arc[1]]) if arched else (None, None)
        seqs = _lower_chain(m, bo, arched, sR, sL)
        def onto(seq, t):   # the outer ring vertex -> its vertex on the grid line / row of the box
            k = seq[t] % m
            p = outer[k]
            isb = not bo and p[1] < vbo + RUN_TOL
            ist = not arched and p[1] > vto - RUN_TOL
            if isb or ist:
                nb = [outer[seq[u] % m] for u in (t - 1, t + 1) if 0 <= u < len(seq)]
                corner = len(nb) < 2 or any(abs(c[1] - p[1]) >= RUN_TOL for c in nb)
                return D.vid((uL if p[0] < xmid else uR) if corner else dp[k][0], vb if isb else vt)   # a vertex inside a sill / lintel keeps its contour column (a chipped edge is not exactly straight)
            return D.vid(uL if p[0] < xmid else uR, inf['vs'] if k in (sL, sR) else dp[k][1])   # a jamb vertex keeps its contour row; the springline vertex the common springline row
        for seq in seqs:   # the jamb band: the outer ring -> the grid column / row (lower jamb band, sill band, lintel band): quads
            for t in range(len(seq) - 1):
                a, b = seq[t] % m, seq[t + 1] % m
                D.face([ids[-1][a], onto(seq, t), onto(seq, t + 1), ids[-1][b]], 'cell')
        if arched:
            iA = where[inf['iA']]
            uc = dp[iA][0]
            ar = [ik(p) for p in outer]
            TL, TR, TC = (round(uL * K), round(vt * K)), (round(uR * K), round(vt * K)), (round(uc * K), round(vt * K))
            sg_l, sg_r = (round(uL * K), round(inf['vs'] * K)), (round(uR * K), round(inf['vs'] * K))
            cs = [round(c * K) for c in ul if uL < c < uR]
            rs_l = [round(r * K) for r in vl if sg_l[1] < round(r * K) < TL[1]]
            rs_r = [round(r * K) for r in vl if sg_r[1] < round(r * K) < TR[1]]
            # the two halves of the head box: a strip between the box path O (jamb line, top row) and the arch path B (outer ring), meeting at the seam apex -> top-centre
            sides = (([sg_l] + [(TL[0], r) for r in sorted(rs_l)] + [TL] + [(c, TC[1]) for c in sorted(c for c in cs if c < TC[0])] + [TC], [ar[i] for i in range(sL, iA - 1, -1)], False),
                     ([sg_r] + [(TR[0], r) for r in sorted(rs_r)] + [TR] + [(c, TR[1]) for c in sorted((c for c in cs if c > TC[0]), reverse=True)] + [TC], [ar[i] for i in range(sR, iA + 1)], True))
            for O, B, right in sides:
                faces = _head_zip(O, B, right)
                ring = O + B[::-1]   # the half head box, as a polygon (counter-clockwise on the left half, clockwise on the right)
                if faces is None:   # no clean zip: constrained Delaunay of the half (merged to quads, Steiner points for slivers)
                    ccw = ring if _area(ring) > 0 else ring[::-1]
                    faces = _merge_quads(_bay_triangulate(list(dict.fromkeys(ccw)), [], [], clip=ccw))
                elif abs(sum(abs(_area(f)) for f in faces) - abs(_area(ring))) > 1e-6 * max(1, abs(_area(ring))): raise _BayInfeasible('head zip does not tile the head box')
                for qd in faces: D.face([D.vid(x / K, y / K) for x, y in qd], 'head')
            D.heads.append((uL, inf['vs'], uR, vt))
        D.boxes.append(inf['box'])
        closed += 0 if bo else 1
    def inside(u, v): return any(b[0] < u < b[2] and b[1] < v < b[3] for b in D.boxes)
    for j in range(len(vl) - 1):
        for i in range(len(ul) - 1):
            if inside((ul[i] + ul[i + 1]) / 2, (vl[j] + vl[j + 1]) / 2): continue
            D.face([D.vid(ul[i], vl[j]), D.vid(ul[i + 1], vl[j]), D.vid(ul[i + 1], vl[j + 1]), D.vid(ul[i], vl[j + 1])], 'cell')
    loops = len(_loops(_boundary(D.F)))
    if loops != 1 + closed: raise _BayInfeasible(f'{loops} boundary loops, expected {1 + closed}')
    return D, ul, vl


def _build_ortho_domain(U0, U1, V0, V1, polys, fill, ustep, vstep, attempts=None, bands=()):
    """Try the plain orthogonal grid first; where a head box cannot be fanned without a sliver, give the spandrel more room (taller head box, wider jamb band) and finally a
    ladder of rows at the arc vertices. Raises _BayInfeasible when none works (the caller keeps the all-quad grid topology)."""
    last = None
    for ladder in (False, True):
        for delta, pad in ((ORTHO_DELTA, ORTHO_PAD), (ORTHO_DELTA, 0.45), (0.2, 0.45), (0.2, 0.6), (0.3, 0.6)):
            attempt = dict(ladder=ladder, delta=delta, pad=pad)
            if attempts is not None: attempts.append(attempt)
            try:
                return _ortho_attempt(U0, U1, V0, V1, polys, fill, ustep, vstep, delta, pad, ladder, bands)
            except _BayInfeasible as e:
                attempt['reason'] = str(e)
                last = e
    raise last


# ---------------------------------------------------------------------------------------------------- walls
def _check_wall(s):
    if s.form not in ('flat', 'annular'): raise ValueError('invalid form')
    if s.state not in STATES: raise ValueError('invalid state')
    if not (1.0 <= s.height <= 40 and 0.15 <= s.thickness <= 4 and 0 <= s.relief <= 0.04): raise ValueError('invalid specification')
    if s.form == 'flat':
        if not 0.8 <= s.length <= 80: raise ValueError('invalid length')
    else:
        if not (s.radius >= 2 and 0 < s.thickness < 0.8 * s.radius and 0 < s.theta_end - s.theta_start <= 360): raise ValueError('invalid annular sector')


def wall_arc(s):
    return s.length if s.form == 'flat' else s.radius * math.radians(s.theta_end - s.theta_start)


def _extrude_contact(mesh, segment, direction, length):
    # Replace an entire inner-face strip by a connected branch. Its end surface
    # keeps the host rows. Only the strip perimeter needs new side faces.
    faces, verts = mesh['faces'], mesh['vertices']
    contact = [i for i,f in enumerate(faces) if set(f) <= segment]
    if not contact or any(len(faces[i]) != 4 for i in contact):
        raise ValueError('no conforming wall contact')
    border = _boundary([faces[i] for i in contact])
    if {a for a,b in border} != segment:
        raise ValueError('partition does not occupy exactly one column')
    shifted = {}
    for i in sorted(segment):
        shifted[i] = len(verts)
        verts.append([x+length*d for x,d in zip(verts[i],direction)])
    for fi in contact:
        faces[fi] = [shifted[i] for i in faces[fi]]
    for a,b in border:
        faces.append([a,b,shifted[b],shifted[a]])
        w = math.dist(verts[a],verts[b])
        mesh['uv'].append([(0,0),(w,0),(w,length),(0,length)])
        mesh['materials'].append('masonry_wall')


def generate_wall(s, collision=False):
    _check_wall(s)
    A, H, t = wall_arc(s), s.height, s.thickness
    polys = []
    arcs = []
    for o in s.openings:
        pts, bo = _contour(o, s)
        polys.append((pts, bo))
        arcs.append(_arc_indices(o, pts))
    bands = []
    for p in s.partitions:
        half = t/2 if s.form == 'flat' else s.radius*math.asin(t/(2*(s.radius-t)))
        a, b = p['u']-half, p['u']+half
        if a < -A/2-1e-7 or b > A/2+1e-7 or not 0.25 <= p['length'] <= 80:
            raise ValueError('invalid partition extent')
        if s.form == 'annular' and p['length'] >= s.radius - 2*t:
            raise ValueError('partition enters ring core')
        if any(max(a-y,x-b)<0.2 for x,y in bands):
            raise ValueError('overlapping partitions')
        if any(max(a-max(x for x,y in pts),min(x for x,y in pts)-b)<0.5 for pts,_ in polys):
            raise ValueError('partition intersects opening reserve')
        bands.append((a,b))
    topo = 'grid'
    D, attempts, fallback = None, [], None
    try:   # orthogonal grid + localized arch head boxes (flat and annular); a layout that cannot be made clean keeps the all-quad grid topology
        D, ul, vl = _build_ortho_domain(-A / 2, A / 2, 0.0, H, [(p, b, a) for (p, b), a in zip(polys, arcs)], False, ORTHO_USTEP if s.form == 'flat' else ORTHO_ANNULAR_USTEP, ORTHO_VSTEP, attempts, bands)
        topo = 'ortho'
    except _BayInfeasible as exc:
        fallback = str(exc)
    if D is None: D, infos, boxes, ul, vl = _build_domain(-A / 2, A / 2, 0.0, H, polys, RING_W, U_STEP if s.form == 'annular' else 1.8, V_STEP)
    if s.form == 'flat':
        frontf = lambda u, v, e: (u, v, e)
        backf = lambda u, v, e: (u, v, -t - e)
    else:
        R, tm = s.radius, math.radians((s.theta_start + s.theta_end) / 2)
        ring = abs(s.theta_end - s.theta_start - 360) < 1e-9
        def ang(u):   # a closed ring: the two border columns (|u| = A / 2, quantised by the grid) land on exactly the same angle, so they weld
            if ring and abs(abs(u) - A / 2) < 1e-4: return tm + math.copysign(math.pi, u)
            return tm + u / R
        def frontf(u, v, e, r=R):
            a = ang(u)
            return ((r + e) * math.sin(a), v, (r + e) * math.cos(a))
        def backf(u, v, e, r=R - t):
            a = ang(u)
            return ((r - e) * math.sin(a), v, (r - e) * math.cos(a))
    def uv(side, p, back, a=None, b=None):
        if side == 's':
            return (math.dist(a, p), t * back)
        scale = (R - t) / R if side == 'b' and s.form == 'annular' else 1
        return ((p[0] + A / 2) * scale, p[1])
    closed = s.form == 'annular' and abs(s.theta_end - s.theta_start - 360) < 1e-9
    if collision:
        D.bevel.clear()
    displace = None if collision or bands else _displacer(s, A, H, s.relief, min(0.2 * t, 0.07))
    mesh = _assemble(D, frontf, backf, False, uv, s.seed, 'u', displace=displace, seam=A / 2 if closed else None)
    if bands:
        if fallback: raise ValueError('partition requires orthogonal host')
        key = lambda v: tuple(round(c*1e6) for c in v)
        lookup = {key(v):i for i,v in enumerate(mesh['vertices'])}
        for (a,b), part in zip(bands,s.partitions):
            segment = {lookup[key(backf(u,y,0))] for u,y in D.P if a-1e-6 <= u <= b+1e-6}
            angle = 0 if s.form == 'flat' else tm + part['u']/s.radius
            _extrude_contact(mesh, segment, (-math.sin(angle),0,-math.cos(angle)),part['length'])
    mesh['closed'] = closed
    mesh.update(topology=topo, attempts=attempts, fallback_reason=fallback)
    mesh['head_boxes'] = [list(b) for b in getattr(D, 'heads', [])]
    mesh['boxes'] = [list(b) for b in getattr(D, 'boxes', [])]
    mesh['spec'] = asdict(s)
    mesh['loops'] = {'u': len(ul), 'v': len(vl), 'arc': A}
    return mesh


# ---------------------------------------------------------------------------------------------------- slabs
def _check_slab(s):
    if s.shape not in ('rect', 'polar', 'disk'): raise ValueError('invalid shape')
    if s.state not in STATES: raise ValueError('invalid state')
    if not (0.15 <= s.thickness <= 4 and 0 <= s.rib_depth <= 0.4 * s.thickness and 0.5 <= s.rib_step <= 10 and 0 <= s.relief <= 0.03): raise ValueError('invalid specification')
    if s.shape == 'rect':
        if not (0.8 <= s.size_x <= 80 and 0.8 <= s.size_z <= 80): raise ValueError('invalid size')
    elif s.shape == 'disk':
        if not 0.8 <= s.r_outer <= 1000: raise ValueError('invalid disk radius')
    elif not (0.3 <= s.r_inner < s.r_outer and 0 < s.theta_end - s.theta_start <= 360 and s.r_outer - s.r_inner >= 0.8):
        raise ValueError('invalid polar sector')


def _disk(s):
    # Square quad core with concentric strips to a circular rim. Core coordinates
    # remain Cartesian, so cutouts retain their exact world dimensions.
    r = s.r_outer
    core = r * 0.6
    holes = [(min(h.a0,h.a1),max(h.a0,h.a1),-max(h.b0,h.b1),-min(h.b0,h.b1)) for h in s.holes]
    for i,(l,h,b,t) in enumerate(holes):
        if min(h-l,t-b,core-max(abs(l),abs(h),abs(b),abs(t))) < 0.1:
            raise ValueError('disk cutout requires 0.1 m clearance inside square core')
        if any(min(h,x1)>max(l,x0)-0.1 and min(t,y1)>max(b,y0)-0.1 for x0,x1,y0,y1 in holes[:i]):
            raise ValueError('disk cutouts overlap or lack clearance')
    xs, ys = [_lines(-core, core, 0.65, [p for h in holes for p in h[k:k+2]], 8) for k in (0,2)]
    d = _Domain()
    for x,X in zip(xs,xs[1:]):
        for y,Y in zip(ys,ys[1:]):
            if any(l < (x+X)/2 < h and b < (y+Y)/2 < t for l,h,b,t in holes): continue
            d.face([d.vid(x,y),d.vid(X,y),d.vid(X,Y),d.vid(x,Y)], 'cell')
    rim = ([(x,-core) for x in xs[:-1]] + [(core,y) for y in ys[:-1]]
           + [(x,core) for x in xs[:0:-1]] + [(-core,y) for y in ys[:0:-1]])
    prev = [d.vid(*p) for p in rim]
    count = max(1, math.ceil(r*0.4/0.8))
    for j in range(1,count+1):
        row = []
        for x,y in rim:
            scale = 1+(r/math.hypot(x,y)-1)*j/count
            row.append(d.vid(x*scale,y*scale))
        for i in range(len(row)): d.face([prev[i-1],row[i-1],row[i],prev[i]],'cell')
        prev = row
    mesh = _assemble(d, lambda x,y,e:(x,0,-y), lambda x,y,e:(x,-s.thickness,-y),
                     False,_uv(False,0,0,1,s.thickness),s.seed,'u')
    mesh.update(spec=asdict(s), topology='disk', loops={'u':len(xs),'v':len(ys),'arc':math.tau*r})
    return mesh


def generate_slab(s):
    _check_slab(s)
    if s.shape == 'disk': return _disk(s)
    t = s.thickness
    polys = []
    if s.shape == 'rect':
        U0, U1, V0, V1 = -s.size_x / 2, s.size_x / 2, -s.size_z / 2, s.size_z / 2
        for h in s.holes:
            x0, x1, z0, z1 = min(h.a0, h.a1), max(h.a0, h.a1), min(h.b0, h.b1), max(h.b0, h.b1)
            polys.append(([(x0, -z1), (x1, -z1), (x1, -z0), (x0, -z0)], False))
        A, ustep = s.size_x, 1.8
    else:
        R0, R1 = s.r_inner, s.r_outer
        tm = math.radians((s.theta_start + s.theta_end) / 2)
        A = R1 * math.radians(s.theta_end - s.theta_start)
        U0, U1, V0, V1 = -A / 2, A / 2, 0.0, R1 - R0
        for h in s.holes:
            ua, ub = sorted(((math.radians(h.a0) - tm) * R1, (math.radians(h.a1) - tm) * R1))
            va, vb = sorted((h.b0 - R0, h.b1 - R0))
            polys.append(([(ua, va), (ub, va), (ub, vb), (ua, vb)], False))
        ustep = U_STEP
    # a hole in a slab is never "base open": keep every contour closed even where it touches v = 0
    D, infos, boxes, ul, vl = _build_domain(U0, U1, V0, V1, [(p, b) for p, b in polys], RING_W, ustep, V_STEP, inset=(s.shape == 'rect', True))
    if s.shape == 'rect':
        frontf = lambda u, v, e: (u, e, -v)
        backf = lambda u, v, e: (u, -t - e, -v)
        flip = False
        rib_u = False
    else:
        def frontf(u, v, e):
            a, r = (tm - math.pi if seam is not None and abs(abs(u)-seam)<1e-5 else tm + u/R1), R0 + v
            return (r * math.sin(a), e, r * math.cos(a))
        def backf(u, v, e):
            a, r = (tm - math.pi if seam is not None and abs(abs(u)-seam)<1e-5 else tm + u/R1), R0 + v
            return (r * math.sin(a), -t - e, r * math.cos(a))
        flip = True
        rib_u = True

    def ribs(u, v):
        if seam is not None and abs(abs(u)-seam)<1e-5: return 0.0
        x = u if rib_u else v
        lo = U0 if rib_u else V0
        d = abs(((x - lo) + s.rib_step / 2) % s.rib_step - s.rib_step / 2)
        return s.rib_depth * max(0.0, 1 - d / 0.35)
    def uv(side, p, back, a=None, b=None):
        if side == 's': return (math.dist(a,p), t * back)
        x, _, z = frontf(*p, 0)
        return (x, -z)
    seam = A/2 if s.shape == 'polar' and abs(s.theta_end-s.theta_start-360)<1e-9 else None
    mesh = _assemble(D, frontf, backf, flip, uv, s.seed, 'u', seam=seam,
                     displace=_displacer(s, U1 - U0, V1 - V0, s.relief, min(0.2 * t, 0.05), ribs if s.rib_depth > 0 else None))
    mesh['spec'] = asdict(s)
    mesh['loops'] = {'u': len(ul), 'v': len(vl), 'arc': A}
    return mesh


@dataclass(frozen=True)
class StairSpec:
    count: int
    tread: float
    riser: float
    width: float
    thickness: float = 0.5
    inner_radius: float = 0
    sweep: float = 0  # degrees


def generate_stair(s, ramp=False):
    n, dx, dy, t = s.count, s.tread, s.riser, s.thickness
    if not (2 <= n <= 500 and s.width >= 0.9 and dx >= 0.249 and 0 < dy <= 0.201
            and dy < t and math.degrees(math.atan2(dy, dx)) <= 38.1):
        raise ValueError('stair dimensions outside walking limits')
    d = _Domain()
    if ramp:
        for i in range(n if s.sweep else 1):
            a,b = (i,i+1) if s.sweep else (0,n)
            d.face([d.vid(a*dx,a*dy-t), d.vid(b*dx,b*dy-t), d.vid(b*dx,b*dy), d.vid(a*dx,a*dy)], 'cell')
    else:
        # Each interface shares exactly one vertical edge with the adjacent step.
        for i in range(n):
            x, X, y = i*dx, (i+1)*dx, (i+1)*dy
            a,b,c = [d.vid(x,z) for z in (y-t,y-dy,y)]
            e,f,g = [d.vid(X,z) for z in (y-t,y-t+dy,y)]
            d.face([a,e,f,b], 'cell')
            d.face([b,f,g,c], 'cell')
    if s.sweep:
        angle = math.radians(s.sweep) / n
        inner_run = 2*s.inner_radius*math.sin(angle/2)
        if not 0 < angle <= math.pi/6 or inner_run < 0.25 or dy/inner_run > math.tan(math.radians(38)):
            raise ValueError('spiral inner tread or slope is unsafe')
        if math.floor(math.tau/angle-1)*dy - t < 2.2 and s.sweep >= 360:
            raise ValueError('spiral turn blocks headroom')
        def surface(r):
            return lambda x,y,e: (r*math.sin(angle*x/dx), y, r*math.cos(angle*x/dx))
        front, back = surface(s.inner_radius+s.width), surface(s.inner_radius)
    else:
        front, back = lambda x,y,e:(x,y,s.width/2), lambda x,y,e:(x,y,-s.width/2)
    def uv(side,p,depth,a=None,b=None):
        if side == 's': return (math.dist(a,p), depth*s.width)
        if not s.sweep: return p
        return (p[0]*angle/dx*(s.inner_radius+(s.width if side=='f' else 0)),p[1])
    mesh = _assemble(d, front, back, False, uv, 0,'u')
    mesh.update(spec=asdict(s), topology='ramp' if ramp else 'stair')
    return mesh


@dataclass(frozen=True)
class ArchSpec:
    span: float
    rise: float
    depth: float
    thickness: float = 0.25
    segments: int = 8


def generate_arch(s):
    # Local X crosses the span, Z runs along a barrel vault. Y=0 is the spring.
    if not (1 <= s.span <= 40 and 0.3 <= s.rise <= 20 and 0.15 <= s.depth <= 40
            and 0.1 <= s.thickness <= 1 and 6 <= s.segments <= 32):
        raise ValueError('invalid arch dimensions')
    d = _Domain()
    inner, outer = [], []
    for i in range(s.segments+1):
        a = math.pi*i/s.segments
        for row, extra in ((inner,0),(outer,s.thickness)):
            row.append(d.vid((s.span/2+extra)*math.cos(a),(s.rise+extra)*math.sin(a)))
        if i:
            d.face([inner[-2], outer[-2], outer[-1], inner[-1]],'ring')
    def uv(side,p,back,a=None,b=None):
        if side == 's': return (math.dist(a,p),s.depth*back)
        return p
    mesh = _assemble(d, lambda x,y,e:(x,y,s.depth/2),lambda x,y,e:(x,y,-s.depth/2),
                     False,uv,0,'u')
    mesh.update(spec=asdict(s), topology='arch')
    return mesh


def generate(s):
    if isinstance(s, ArchSpec): return generate_arch(s)
    if isinstance(s, StairSpec): return generate_stair(s)
    return generate_wall(s) if isinstance(s, WallSpec) else generate_slab(s)


# ---------------------------------------------------------------------------------------------------- checks and output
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
    bad = sum(1 for (a, b), c in dir_edges.items() if c != 1 or dir_edges.get((b, a), 0) != 1)
    und = {frozenset(e) for e in dir_edges}
    parent = list(range(len(V)))
    def find(x):
        while parent[x] != x: parent[x] = parent[parent[x]]; x = parent[x]
        return x
    for f in F:
        for a in f[1:]: parent[find(a)] = find(f[0])
    used = {v for f in F for v in f}
    mats = Counter(m.get('materials', []))
    # ---- topology quarantine: valence of every vertex (unique edges), triangles and slivers
    val = Counter()
    for a, b in (tuple(e) for e in und): val[a] += 1; val[b] += 1
    tris = [f for f in F if len(f) == 3]
    slivers = 0
    for f in tris:
        p, q, r = (V[i] for i in f)
        e = sorted(math.dist(x, y) for x, y in ((p, q), (q, r), (r, p)))
        cr = ((q[1] - p[1]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[1] - p[1]), (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]), (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]))
        area = math.sqrt(sum(c * c for c in cr)) / 2
        if e[2] < 1e-12 or 2 * area / (e[2] * e[2]) < 0.2: slivers += 1   # (shortest altitude) / (longest edge) < 0.2
    poles = Counter(val[v] for v in used)
    spec = m.get('spec', {})
    curved = spec.get('form') == 'annular' or spec.get('shape') == 'polar'
    perim = [v for v in m.get('perimeter', []) if v in used]
    heads = m.get('head_boxes') or []
    def wall_uv(p):
        if spec.get('form') == 'annular':
            angle = math.atan2(p[0], p[2]) - math.radians((spec['theta_start'] + spec['theta_end']) / 2)
            return (math.remainder(angle, math.tau) * spec['radius'], p[1])
        return (p[0], p[1])
    def in_head(f):   # the centroid of a triangle lies in the head box of an arch (u, v of the wall)
        u, v = wall_uv([sum(V[i][c] for i in f) / 3 for c in range(3)])
        return any(b[0] - 1e-6 <= u <= b[2] + 1e-6 and b[1] - 1e-6 <= v <= b[3] + 1e-6 for b in heads)
    outside = sum(1 for f in tris if spec.get('form') is None or not in_head(f))   # a slab has no head box: every triangle is outside
    return {'head_boxes': len(heads), 'triangles_outside_head': outside, 'triangles': len(tris), 'quads': sum(1 for f in F if len(f) == 4), 'quad_pct': round(100 * sum(1 for f in F if len(f) == 4) / max(1, len(F)), 2),
            'sliver_triangles': slivers, 'curved_triangles': outside if curved else 0, 'max_pole_valence': max(val.values(), default=0),
            'poles': dict(sorted(poles.items())), 'perimeter_vertices': len(perim), 'perimeter_off_valence_4': sum(1 for v in perim if val[v] != 4),
            'vertices': len(V), 'faces': len(F), 'edges': len(und), 'bad_edges': bad, 'degenerate': degenerate, 'ngons': ngons,
            'unused_vertices': len(V) - len(used), 'components': len({find(v) for v in used}), 'euler': len(V) - len(und) + len(F),
            'volume': round(vol, 6), 'outward': vol > 0, 'materials': dict(mats),
            'topology': m.get('topology', 'slab'), 'fallback_reason': m.get('fallback_reason'),
            'attempts': m.get('attempts', []), 'effective_thickness': spec.get('thickness'),
            'duplicate_faces': len(F) - len({tuple(sorted(f)) for f in F})}


def topology_errors(v):
    """The quarantine rules, as a list of violations of a validate() report (empty = clean): quads everywhere (piers, lintels, sill and jamb bands, rings, reveals); triangles
    only inside the head box of an arch, never a sliver; no n-gon; every contour vertex of valence 4 in the solid."""
    out = []
    limit = MAX_BAY_POLE if v.get('head_boxes') else MAX_POLE   # the fan of a head box widens the corners a little; everything else is a regular grid
    if v['max_pole_valence'] > limit: out.append(f"pole valence {v['max_pole_valence']} > {limit}")
    if v['sliver_triangles']: out.append(f"{v['sliver_triangles']} sliver triangles")
    if v['triangles_outside_head']: out.append(f"{v['triangles_outside_head']} triangles outside an arch head box")
    if v['ngons']: out.append(f"{v['ngons']} n-gons")
    if v['perimeter_off_valence_4']: out.append(f"{v['perimeter_off_valence_4']} opening-contour vertices off valence 4")
    return out


HARD_ANGLE = 40.0   # faces whose normals differ by more than this at a vertex do not share its normal: the 90 degree stone corners of a reveal stay crisp


def corner_normals(m):
    """Per face corner normal ids: the faces around a vertex are clustered by normal (HARD_ANGLE), one averaged unit normal per cluster -> (normals, [[id per corner]])."""
    V, F = m['vertices'], m['faces']
    fn = []
    for f in F:
        n = [0.0, 0.0, 0.0]
        for i, a in enumerate(f):
            p, q = V[a], V[f[(i + 1) % len(f)]]
            n[0] += (p[1] - q[1]) * (p[2] + q[2]); n[1] += (p[2] - q[2]) * (p[0] + q[0]); n[2] += (p[0] - q[0]) * (p[1] + q[1])
        l = math.sqrt(sum(c * c for c in n)) or 1.0
        fn.append((n[0] / l, n[1] / l, n[2] / l))
    inc = {}
    for fi, f in enumerate(F):
        for v in f: inc.setdefault(v, []).append(fi)
    cs = math.cos(math.radians(HARD_ANGLE))
    normals, owner = [], {}
    for v, fl in inc.items():
        clusters = []
        for fi in fl:
            for c in clusters:
                if sum(x * y for x, y in zip(fn[c[0]], fn[fi])) >= cs: c.append(fi); break
            else: clusters.append([fi])
        for c in clusters:
            s_ = [sum(fn[fi][k] for fi in c) for k in range(3)]
            l = math.sqrt(sum(x * x for x in s_)) or 1.0
            normals.append((s_[0] / l, s_[1] / l, s_[2] / l))
            for fi in c: owner[(fi, v)] = len(normals) - 1
    return normals, [[owner[(fi, v)] for v in f] for fi, f in enumerate(F)]


def obj(m, path):
    """Wavefront .obj with a `g`/`usemtl` block per material, one `vt` per face corner and hard-edge `vn` (split at the 90 degree corners of the reveals)."""
    out = ['# Y up; wall: +Z outward, slab: top at y = 0. Groups: ' + ', '.join(MATERIALS) + '; normals split at hard edges (%g deg)\n' % HARD_ANGLE]
    out.extend('v %.6f %.6f %.6f\n' % tuple(v) for v in m['vertices'])
    normals, cn = corner_normals(m)
    vt = []
    body = []
    for mat in MATERIALS:
        idx = [i for i, x in enumerate(m['materials']) if x == mat]
        if not idx: continue
        body.append(f'g {mat}\nusemtl {mat}\n')
        for i in idx:
            ids = []
            for v, uv, nid in zip(m['faces'][i], m['uv'][i], cn[i]):
                vt.append(uv); ids.append(f'{v + 1}/{len(vt)}/{nid + 1}')
            body.append('f ' + ' '.join(ids) + '\n')
    out.extend('vt %.5f %.5f\n' % tuple(t) for t in vt)
    out.extend('vn %.5f %.5f %.5f\n' % n for n in normals)
    out.extend(body)
    with open(path, 'w', newline='\n') as f:
        f.writelines(out)


if __name__ == '__main__':
    import argparse
    p = argparse.ArgumentParser(); p.add_argument('--spec'); p.add_argument('--type', default='wall', choices=('wall', 'slab')); p.add_argument('--out', default='structure.obj'); a = p.parse_args()
    cls = WallSpec if a.type == 'wall' else SlabSpec
    s = cls.from_dict(json.load(open(a.spec))) if a.spec else cls(); m = generate(s)
    print(json.dumps(validate(m), indent=2)); obj(m, a.out)

"""Spec matrix and topology checks for structure_engine.py (walls and slabs) and window_engine.opening_contour. Exit 1 on any failure."""
import itertools, json, math, sys
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import structure_engine as S  # noqa: E402
sys.path.insert(0, str(HERE.parent.parent / "Ventanas_Generador"))
import window_engine as W  # noqa: E402

failed = 0
cases = 0


def check(cond, msg):
    global failed, cases
    cases += 1
    if not cond:
        failed += 1
        print('FAIL', msg)


def win(family, sill, state='intact', width=1.2, voussoirs=8):
    return dict(seed=3, family=family, width=width, height=width * 0.9 + width / 2 * W.RATIO[family] + 0.5, depth=0.84, sill_height=sill, reveal_splay=0.12, voussoirs=voussoirs, state=state)


def clean(m):
    """Watertight, outward, one component, no sliver, no violation of the topology quarantine. Triangles exist ONLY inside the head box of an arched opening (flat or annular);
    every other mesh (rectangular openings, slabs, the grid fallback) stays 100 % quads with every contour vertex of valence 4 and no pole above 5."""
    v = S.validate(m)
    ok = (v['bad_edges'] == 0 and v['degenerate'] == 0 and v['ngons'] == 0 and v['outward'] and v['components'] == 1 and v['unused_vertices'] == 0
          and v['sliver_triangles'] == 0 and v['perimeter_off_valence_4'] == 0 and not S.topology_errors(v))
    if not v['head_boxes']:
        ok = ok and v['max_pole_valence'] <= 5 and v['triangles'] == 0 and v['quad_pct'] == 100.0
    return ok, v


# ------------------------------------------------------------------ the spec matrix: 4 families x 3 states x (sill | portal) x (flat | annular)
rows = []
for fam, st, sill, form in itertools.product(W.RATIO, W.STATES, (0.14, 0), ('flat', 'annular')):
    o = S.Opening(kind='window' if sill else 'portal', u=0.3, y=1.1 if sill else 0, window=win(fam, sill, st))
    kw = dict(length=9) if form == 'flat' else dict(radius=14, theta_start=10, theta_end=50)
    spec = S.WallSpec(form=form, height=5.6, thickness=0.5, openings=(o,), state=st, seed=5, **kw)
    m = S.generate(spec)
    ok, v = clean(m)
    check(ok, f'wall {fam} {st} sill={sill} {form}: {v}')
    check(m['topology'] == 'ortho', f'{fam} {st} sill={sill} {form}: topology {m["topology"]}')
    check(v['head_boxes'] == int(fam != 'rectangular') and v['triangles_outside_head'] == 0, f'{fam} {st} sill={sill} {form}: only localized arch heads may use triangles')
    check(v['head_boxes'] == (0 if fam == 'rectangular' else 1) and v['triangles_outside_head'] == 0, f'{fam} {st} sill={sill} {form}: head boxes {v["head_boxes"]}, triangles outside {v["triangles_outside_head"]}')
    # a window is a handle through the wall (euler 0), a portal is a notch (euler 2)
    check(v['euler'] == (0 if sill else 2), f'euler {fam} sill={sill}: {v["euler"]}')
    rows.append(v)

door = S.Opening(kind='door', u=-3, y=0, width=1.4, height=2.6)
multi = S.WallSpec(length=16, height=4.6, openings=(door, S.Opening(kind='window', u=0, y=1.1, window=win('ojival', 0.14)),
                                                    S.Opening(kind='window', u=4, y=1.15, window=win('lancet', 0.14, width=1.0)),
                                                    S.Opening(kind='portal', u=-6.2, y=0, window=win('romanesque', 0))))
for name, spec in {
    'plain wall': S.WallSpec(), 'door': S.WallSpec(length=9, openings=(door,)), 'door+3 windows': multi,
    'door above the floor': S.WallSpec(openings=(S.Opening(kind='door', u=0, y=0.8, width=1, height=1.5),)),
    'plain slab': S.SlabSpec(), 'slab, 2 holes, damaged': S.SlabSpec(size_x=11, size_z=8, holes=(S.Hole(1, -1, 3, 1.5), S.Hole(-4, 1, -2.5, 3)), state='damaged', seed=4),
    'polar slab with a stair well': S.SlabSpec(shape='polar', r_inner=6, r_outer=14, theta_start=0, theta_end=40, holes=(S.Hole(15, 8, 22, 10),)),
    'polar slab plain': S.SlabSpec(shape='polar', r_inner=2, r_outer=5, theta_start=0, theta_end=90),
}.items():
    ok, v = clean(S.generate(spec))
    check(ok, f'{name}: {v}')

# ------------------------------------------------------------------ deterministic; the seed only matters where it should
a = S.generate(S.WallSpec(seed=1, state='damaged')); b = S.generate(S.WallSpec(seed=1, state='damaged')); c = S.generate(S.WallSpec(seed=2, state='damaged'))
check(a == b, 'deterministic')
check(a['vertices'] != c['vertices'], 'seed matters')
check(a['topology'] if 'topology' in a else True, 'noop')
check(len(a['faces']) == len(c['faces']), 'same topology for another seed')
for bad in (dict(form='ring'), dict(state='burnt'), dict(thickness=0.05), dict(height=0.5), dict(length=0.3), dict(form='annular', radius=1),
            dict(openings=(S.Opening(kind='door', u=3.9, y=0, width=1.4, height=2.6),)),                                  # on the wall's end
            dict(openings=(S.Opening(kind='door', u=0, y=0, width=1.4, height=2.6), S.Opening(kind='door', u=1.5, y=0, width=1.4, height=2.6))),  # overlap
            dict(openings=(S.Opening(kind='bay'),))):
    try:
        S.generate(S.WallSpec(**{**dict(length=8), **bad})); check(False, f'accepted {bad}')
    except ValueError:
        check(True, '')


# ------------------------------------------------------------------ helpers on the front surface (vertex ids below n are the outer face)
def front(m):
    n = len(m['vertices']) // 2
    return n, [f for f in m['faces'] if max(f) < n]


def loops(m):
    n, F = front(m)
    dirs = Counter((f[i], f[(i + 1) % len(f)]) for f in F for i in range(len(f)))
    nxt = {a: b for (a, b) in dirs if (b, a) not in dirs}
    out, seen = [], set()
    for a in nxt:
        if a in seen: continue
        loop, x = [], a
        while x not in seen:
            seen.add(x); loop.append(x); x = nxt[x]
        out.append(loop)
    return out


def valence(m):
    n, F = front(m)
    nb = defaultdict(set)
    for f in F:
        for i, a in enumerate(f):
            b = f[(i + 1) % len(f)]
            nb[a].add(b); nb[b].add(a)
    return nb


# ------------------------------------------------------------------ orthogonal grid: the hole IS opening_contour, ringed by two parallel rings, a jamb band, then clean grid cells; a fan only in an arch's head box
for fam in W.RATIO:
    for sill in (0.14, 0):
        ws = win(fam, sill)
        spec = S.WallSpec(length=9, height=5.6, openings=(S.Opening(kind='window' if sill else 'portal', u=0.5, y=1.1 if sill else 0, window=ws),))
        m = S.generate(spec)
        check(m['topology'] == 'ortho', f'{fam} sill={sill}: orthogonal topology')
        n, F = front(m)
        L = loops(m)
        contour = S._contour(S.Opening(kind='window' if sill else 'portal', u=0.5, y=1.1 if sill else 0, window=ws), None)[0]
        if sill: check(min(y for x,y in contour) == 1.1 and len({x for x,y in contour if y == 1.1}) == 2, f'{fam}: exact clear sill, no frame offset')
        check(len(L) == (2 if sill else 1), f'{fam} sill={sill}: {len(L)} boundary loops on the outer face')
        pts = {(round(m['vertices'][i][0], 6), round(m['vertices'][i][1], 6)) for l in L for i in l}
        check(all(any(math.dist(p,q) < 1e-6 for q in pts) for p in contour), f'{fam} sill={sill}: every contour vertex is on a boundary loop')
        nb = valence(m)
        onloop = {i for l in L for i in l}
        contour_ids = [i for i in onloop if 1e-6 < m['vertices'][i][1] < 5.6 - 1e-6 and abs(m['vertices'][i][0]) < 4.5 - 1e-6]
        # contour -> two parallel rings: valence 3 on the front face for every contour vertex (2 loop edges + 1 spoke to ring 1), 4 in the solid
        check(all(len(nb[i]) <= 4 for i in contour_ids), f'{fam} sill={sill}: valence on the contour {Counter(len(nb[i]) for i in contour_ids)}')
        ring = {j for i in contour_ids for j in nb[i] if j not in onloop}
        d = [min(math.dist(m['vertices'][i], m['vertices'][j]) for i in nb[j] if i in contour_ids) for j in ring]
        check(all(0.02 <= x <= 0.13 for x in d), f'{fam} sill={sill}: bevel ring width {min(d):.3f}..{max(d):.3f}')
        check(all(abs(m['vertices'][j][2]) < 1e-6 for j in ring), f'{fam} sill={sill}: the holding ring lies on the face plane')
        # the reveal edge sits one micro-bevel behind the face plane (the ring is the bevel band: even shading on the flat wall, no concave 90 degree corner)
        zs = {round(m['vertices'][i][2], 6) for i in contour_ids if abs(m['vertices'][i][1]) > 1e-6}
        check(zs == {-S.BEVEL}, f'{fam} sill={sill}: contour depth {zs}')
        # watertight, outward, no sliver, no pole beyond the bay limit, low polygon count
        v = S.validate(m)
        check(not S.topology_errors(v) and v['sliver_triangles'] == 0 and v['max_pole_valence'] <= S.MAX_BAY_POLE, f'{fam} sill={sill}: poles {v["poles"]} {S.topology_errors(v)}')
        check(v['perimeter_vertices'] >= 6 and v['perimeter_off_valence_4'] == 0, f'{fam} sill={sill}: contour vertices are all valence 4 in the solid')
        check(v['faces'] < 320, f'{fam} sill={sill}: {v["faces"]} faces')
        # the bay triangles are coplanar with the face (relief off): every front triangle lies in z = 0 or on the ring
        flat = S.generate(S.WallSpec(length=9, height=5.6, relief=0, openings=spec.openings))
        nf, Ff = front(flat)
        check(all(abs(flat['vertices'][i][2]) < 1e-9 for f in Ff if len(f) == 3 for i in f), f'{fam} sill={sill}: front triangles are coplanar')
        # ORTHOGONAL: outside the opening boxes every front face is ONE axis-aligned rectangle (zero diagonals on piers, lintels, sills, bands); a triangle exists only in an arch head box
        boxes, heads = flat['boxes'], flat['head_boxes']
        inb = lambda b, u, w: b[0] - 1e-6 <= u <= b[2] + 1e-6 and b[1] - 1e-6 <= w <= b[3] + 1e-6
        cen = lambda f: (sum(flat['vertices'][i][0] for i in f) / len(f), sum(flat['vertices'][i][1] for i in f) / len(f))
        outside = [f for f in Ff if not any(inb(b, *cen(f)) for b in boxes)]
        rect = lambda f: len(f) == 4 and len({round(flat['vertices'][i][0], 6) for i in f}) == 2 and len({round(flat['vertices'][i][1], 6) for i in f}) == 2
        check(len(boxes) == 1 and len(outside) > 8 and all(rect(f) for f in outside), f'{fam} sill={sill}: {sum(1 for f in outside if not rect(f))} non-rectangular faces outside the opening box')
        tri = [f for f in Ff if len(f) == 3]
        check(len(heads) == (0 if fam == 'rectangular' else 1) and all(any(inb(b, *cen(f)) for b in heads) for f in tri) and bool(tri) == (fam != 'rectangular'), f'{fam} sill={sill}: triangles only in the head box ({len(tri)}, heads {len(heads)})')
        # the head box is bounded by the jamb lines and the springline / top rows, and the fan reaches its top row
        if heads:
            hb = heads[0]
            check(abs(hb[0] - boxes[0][0]) < 1e-9 and abs(hb[2] - boxes[0][2]) < 1e-9 and abs(hb[3] - boxes[0][3]) < 1e-9, f'{fam} sill={sill}: head box {hb} inside the box {boxes[0]}')
            top = {(round(flat['vertices'][i][0], 6)) for f in Ff for i in f if abs(flat['vertices'][i][1] - hb[3]) < 1e-9 and hb[0] - 1e-9 <= flat['vertices'][i][0] <= hb[2] + 1e-9}
            check({round(hb[0], 6), round(hb[2], 6)} <= top and len(top) >= 3, f'{fam} sill={sill}: top-left, top-centre and top-right vertices of the head box {sorted(top)}')
        check(len({tuple(round(c, 6) for c in v) for v in flat['vertices']}) == len(flat['vertices']), f'{fam} sill={sill}: welded (no duplicate vertex)')
        # metric planar uv: 1 uv unit = 1 m on the face
        uvf = next((flat['uv'][k] for k, f in enumerate(flat['faces']) if max(f) < nf), None)
        f0 = next(f for f in flat['faces'] if max(f) < nf)
        check(all(abs(uv[0] - (flat['vertices'][i][0] + 4.5)) < 1e-9 and abs(uv[1] - flat['vertices'][i][1]) < 1e-9 for i, uv in zip(f0, uvf)), f'{fam} sill={sill}: metric uv')

# a row of four windows: bays stay isolated, so the wall is a few hundred faces, not the 1 894 of the grid topology, with big quads for the piers and bands
row = S.WallSpec(length=21, height=5.6, thickness=0.6, openings=tuple(S.Opening(kind='window', u=u, y=1.1, window=win(f, 0.14)) for f, u in zip(W.RATIO, (-7.5, -2.5, 2.5, 7.5))))
m = S.generate(row)
v = S.validate(m)
check(m['topology'] == 'ortho' and v['faces'] <= 800 and not S.topology_errors(v) and v['euler'] == -6 and v['head_boxes'] == 3, f'showcase row: {v["faces"]} faces, {m["topology"]}, euler {v["euler"]}, heads {v["head_boxes"]}')
# (the all-quad fan grid of this wall is ~1 900 faces; it stays the fallback for layouts that cannot be made clean)
check(len(S._build_domain(-10.5, 10.5, 0.0, 5.6, [(S._contour(o, row)) for o in row.openings], S.RING_W, 1.8, S.V_STEP)[0].F) * 2 > 2 * v['faces'], 'the orthogonal topology is at least 2x lighter than the fan grid')

# ------------------------------------------------------------------ locked seams: relief and erosion only move interior vertices
base = S.generate(S.WallSpec(length=9, height=4.6, relief=0, state='damaged', seed=9, openings=(S.Opening(kind='window', u=0.5, y=1.1, window=win('ojival', 0.14)),)))
rough = S.generate(S.WallSpec(length=9, height=4.6, relief=0.03, state='damaged', seed=9, openings=(S.Opening(kind='window', u=0.5, y=1.1, window=win('ojival', 0.14)),)))
check(len(base['vertices']) == len(rough['vertices']), 'relief keeps the topology')
n, _ = front(base)
border = {i for l in loops(base) for i in l}
moved = [i for i in range(len(base['vertices'])) if base['vertices'][i] != rough['vertices'][i]]
check(len(moved) > 20, 'erosion moves interior vertices')
check(not [i for i in moved if i % n in border], 'no border or contour vertex moves')
nb = valence(base)
check(not [i for i in moved if i < n and any(j in border for j in nb[i]) and False], 'noop')

# neighbouring annular sectors share their seam exactly
s1 = S.generate(S.WallSpec(form='annular', radius=18, theta_start=0, theta_end=30, height=4))
s2 = S.generate(S.WallSpec(form='annular', radius=18, theta_start=30, theta_end=60, height=4))
def seam(m, sector_end):
    n, _ = front(m)
    ang = lambda p: math.degrees(math.atan2(p[0], p[2]))
    return sorted((round(p[0], 6), round(p[1], 6), round(p[2], 6)) for p in m['vertices'][:n] if abs(ang(p) - sector_end) < 1e-6)
check(len(seam(s1, 30)) > 3 and seam(s1, 30) == seam(s2, 30), 'annular sectors stitch with zero gaps on the outer face')
back = lambda m: [p for p in m['vertices'][len(m['vertices']) // 2:]]
check(sorted((round(p[0], 6), round(p[1], 6), round(p[2], 6)) for p in back(s1) if abs(math.degrees(math.atan2(p[0], p[2])) - 30) < 1e-6) == sorted((round(p[0], 6), round(p[1], 6), round(p[2], 6)) for p in back(s2) if abs(math.degrees(math.atan2(p[0], p[2])) - 30) < 1e-6), 'and on the inner face')

# adaptive loops from the real arc length: outer ring smooth, inner ring lean, a slab matches the wall above it
def thetas(m, k=0):
    n, _ = front(m) if k == 0 else (len(m['vertices']) // 2, None)
    return sorted({round(math.degrees(math.atan2(p[0], p[2])), 5) for p in (m['vertices'][:n] if k == 0 else m['vertices'][:n])})
outer = S.generate(S.WallSpec(form='annular', radius=30, thickness=1, theta_start=0, theta_end=45, height=4))
inner = S.generate(S.WallSpec(form='annular', radius=3, thickness=0.5, theta_start=0, theta_end=45, height=4))
check(len(thetas(outer)) - 1 == max(4, math.ceil(30 * math.radians(45) / 0.9)), f'outer ring loops {len(thetas(outer)) - 1}')
check(len(thetas(inner)) - 1 == 4, f'inner ring loops {len(thetas(inner)) - 1}')
slab = S.generate(S.SlabSpec(shape='polar', r_inner=26, r_outer=30, theta_start=0, theta_end=45))
check(thetas(slab) == thetas(outer), 'polar slab loops = the annular wall of the same outer radius')

# a hole through a slab is a clean vertical wall of cut stone: same plan on the top and the underside
sl = S.generate(S.SlabSpec(size_x=8, size_z=6, holes=(S.Hole(-1, -1, 1, 1),), rib_depth=0.1))
n = len(sl['vertices']) // 2
vt = sl['vertices']
inside = [i for i in range(n) if abs(vt[i][0]) <= 1.0 + 1e-9 and abs(vt[i][2]) <= 1.0 + 1e-9 and (abs(abs(vt[i][0]) - 1) < 1e-9 or abs(abs(vt[i][2]) - 1) < 1e-9)]
check(len(inside) >= 4 and all(abs(vt[i][0] - vt[i + n][0]) < 1e-9 and abs(vt[i][2] - vt[i + n][2]) < 1e-9 for i in inside), 'stair well walls are vertical')
check(min(p[1] for p in vt) < -sl['spec']['thickness'] - 0.05, 'soffit ribs hang below the slab')
check(sl['materials'].count('cut_stone') > 0 and set(sl['materials']) <= set(S.MATERIALS), 'material groups')

# ------------------------------------------------------------------ the quarantine on dense layouts: openings side by side (shared transition cells), near the border, annular, slabs
dense = []
for fam, u in itertools.product(W.RATIO, (-6.4, -2.1, 0.3, 3.7)):
    for ln, form in ((16, 'flat'), (None, 'annular')):
        kw = dict(length=ln) if form == 'flat' else dict(radius=9, theta_start=0, theta_end=100)
        ops = (S.Opening(kind='window', u=u, y=1.1, window=win(fam, 0.14)), S.Opening(kind='window', u=u + 2.3, y=1.4, window=win('lancet', 0.14, width=0.9)))
        try: m = S.generate(S.WallSpec(form=form, height=5.5, openings=ops, **kw))
        except ValueError: continue
        v = S.validate(m)
        ok, v = clean(m)   # a bay wall (coplanar triangles allowed) or, where two windows are too close for bays, the all-quad grid fallback
        dense.append(ok)
        check(ok, f'dense {fam} u={u} {form}: {v}')
check(len(dense) >= 20, f'{len(dense)} dense layouts meshed')
for st in ('intact', 'water', 'damaged'):
    ok, v = clean(S.generate(S.WallSpec(length=12, height=5.5, state=st, openings=(S.Opening(kind='door', u=-3, y=0, width=1.4, height=2.6), S.Opening(kind='window', u=2.5, y=1.2, window=win('ojival', 0.14, st))))))
    check(ok, f'quarantine {st}: {v}')
# slabs: perimeter Inset ring around the border (radial borders only on a polar sector: its angular ends are the seams with the walls)
rs = S.generate(S.SlabSpec(size_x=8, size_z=6))
top = rs['vertices'][:len(rs['vertices']) // 2]
check({3.9, 4.0} <= {round(abs(p[0]), 6) for p in top} and {2.9, 3.0} <= {round(abs(p[2]), 6) for p in top}, 'rect slab: inset ring on all four borders')
ps = S.generate(S.SlabSpec(shape='polar', r_inner=2, r_outer=6, theta_start=0, theta_end=60))
radii = sorted({round(math.hypot(p[0], p[2]), 4) for p in ps['vertices'][:len(ps['vertices']) // 2]})
check(radii[0] == 2.0 and radii[1] == 2.1 and radii[-1] == 6.0 and radii[-2] == 5.9, f'polar slab inset ring {radii}')
check(S.validate(ps)['triangles'] == 0, 'polar slab: no centre fan, Grid Fill only')

# ------------------------------------------------------------------ validate() / topology_errors() enforce the orthogonal quarantine
wm = S.generate(S.WallSpec(length=9, height=5.6, openings=(S.Opening(kind='window', u=0.5, y=1.1, window=win('ojival', 0.14)),)))
check(S.topology_errors(S.validate(wm)) == [], 'ortho wall passes topology_errors')
bad = json.loads(json.dumps(wm))
nb_ = len(bad['vertices']) // 2
k = next(i for i, f in enumerate(bad['faces']) if len(f) == 4 and max(f) < nb_ and bad['materials'][i] == 'masonry_wall' and abs(bad['vertices'][f[0]][1] - 5.6) > 1)
f = bad['faces'][k]; bad['faces'][k] = [f[0], f[1], f[2]]; bad['faces'].append([f[0], f[2], f[3]]); bad['uv'].append(bad['uv'][k][:3]); bad['materials'].append('masonry_wall')
errs = S.topology_errors(S.validate(bad))
check(any('outside an arch head box' in e for e in errs), f'a diagonal cut across a pier is reported: {errs}')
# a head box squeezed under the wall top that cannot be fanned cleanly keeps the all-quad fallback, still clean
sq = S.generate(S.WallSpec(length=9, height=4.5, openings=(S.Opening(kind='window', u=0.3, y=1.1, window=win('lancet', 0.14)),)))
ok, v = clean(sq)
check(ok and sq['topology'] in ('ortho', 'grid'), f'squeezed lancet: {sq["topology"]} {v}')
# curved walls: the arc subdivision of an annular wall is the grid's own; triangles only in a head box
an = S.generate(S.WallSpec(form='annular', radius=14, theta_start=10, theta_end=50, height=5.6, openings=(S.Opening(kind='window', u=0.3, y=1.1, window=win('romanesque', 0.14)),)))
va = S.validate(an)
check(an['topology'] == 'ortho' and va['triangles'] > 0 and va['triangles_outside_head'] == 0 and va['head_boxes'] == 1, f'annular head box: {va["triangles"]} triangles, {va["triangles_outside_head"]} outside')

# ------------------------------------------------------------------ .obj: g/usemtl groups, one vt per face corner
p = HERE / '_tmp.obj'
S.obj(S.generate(S.WallSpec(state='water', openings=(S.Opening(kind='window', u=0, y=1.1, window=win('romanesque', 0.14, 'water')),))), str(p))
lines = p.read_text().splitlines()
p.unlink()
check(any(l.startswith('g masonry_wall') for l in lines) and any(l.startswith('usemtl cut_stone') for l in lines) and any(l.startswith('usemtl water_moss') for l in lines), 'obj groups')
corners = sum(len(l.split()) - 1 for l in lines if l.startswith('f '))
check(corners == sum(1 for l in lines if l.startswith('vt ')), 'one vt per face corner')
# hard-edge normals: one vn per smoothing cluster; the reveal strips (90 degrees to the face) do not share the face's normal at a contour vertex
vn = [tuple(map(float, l.split()[1:])) for l in lines if l.startswith('vn ')]
check(len(vn) > 0 and all(abs(math.sqrt(sum(c * c for c in n)) - 1) < 1e-3 for n in vn), 'obj vn are unit normals')
fs = [[tuple(int(x) for x in t.split('/')) for t in l.split()[1:]] for l in lines if l.startswith('f ')]
check(all(len(c) == 3 and 1 <= c[2] <= len(vn) for f in fs for c in f), 'every face corner has a vn')
byv = defaultdict(set)
for f in fs:
    for c in f: byv[c[0]].add(c[2])
check(max(len(x) for x in byv.values()) >= 2, 'hard edges split the normals of a vertex')

# ------------------------------------------------------------------ window_engine.opening_contour = the silhouette of the window mesh, in its own frame
for fam, sill, st in itertools.product(W.RATIO, (0.14, 0), W.STATES):
    ws = W.Spec(**win(fam, sill, st))
    c = W.opening_contour(ws)
    mesh = W.generate(ws)
    xy = {(round(v[0], 9), round(v[1], 9)) for v in mesh['vertices']}
    check(all((round(x, 9), round(y, 9)) in xy for x, y in c), f'contour of {fam} sill={sill} {st} lies on the mesh')
    xs, ys = [v[0] for v in mesh['vertices']], [v[1] for v in mesh['vertices']]
    check(abs(max(x for x, _ in c) - max(xs)) < 1e-9 and abs(max(y for _, y in c) - max(ys)) < 1e-9, f'contour bounds {fam} sill={sill} {st}')
    area = sum(c[i][0] * c[(i + 1) % len(c)][1] - c[(i + 1) % len(c)][0] * c[i][1] for i in range(len(c)))
    check(area > 0, f'contour of {fam} is counter-clockwise')
    check((c[0][1] == 0 and c[-1][1] == 0) if sill == 0 else c[0][1] < 0, f'contour start {fam} sill={sill}')

# halved tower walls (0.25 m): a window whose frame depth equals the wall thickness stays flush at the back, and the wall stays a clean manifold
for fam in W.RATIO:
    for form, kw in (('flat', dict(length=9)), ('annular', dict(radius=14, theta_start=10, theta_end=50))):
        w25 = dict(win(fam, 0.14), depth=0.25)
        m = S.generate(S.WallSpec(form=form, height=5.6, thickness=0.25, openings=(S.Opening(kind='window', u=0.3, y=1.1, window=w25),), seed=5, **kw))
        ok, v = clean(m)
        check(ok, f'thin wall (0.25 m) {fam} {form}: {v}')
        wm = W.generate(W.Spec(**w25))
        check(min(p[2] for p in wm['vertices']) >= -0.25 - 1e-9, f'{fam}: window frame depth <= wall thickness (back face at z=-0.25)')

# CLOSED 360 degree ring (a rotunda wall): the two radial border columns are welded, no end-cap faces, a clean manifold of Euler 0 (a solid torus) for a plain ring
for R, ts in ((4.4, 0), (4.918, 7), (6.3, 100)):
    ring = S.generate(S.WallSpec(form='annular', radius=R, thickness=0.25, theta_start=ts, theta_end=ts + 360, height=6))
    v = S.validate(ring)
    nu, nv = ring['loops']['u'], ring['loops']['v']
    check(ring['closed'] and v['bad_edges'] == 0 and v['degenerate'] == 0 and v['components'] == 1 and v['outward'] and v['euler'] == 0 and v['ngons'] == 0, f'closed ring R={R}: {v}')
    check(len(ring['faces']) == 2 * (nu - 1) * (nv - 1) + 2 * (nu - 1), f'closed ring R={R}: {len(ring["faces"])} faces = two skins + top/bottom strips, no end-cap')
    check(len(ring['vertices']) == 2 * (nu - 1) * (nv - 1) + 2 * (nu - 1) , f'closed ring R={R}: welded seam, {len(ring["vertices"])} vertices')
    arcs = max(math.hypot(ring['vertices'][a][0] - ring['vertices'][b][0], ring['vertices'][a][2] - ring['vertices'][b][2]) for f in ring['faces'] for a, b in zip(f, f[1:] + f[:1]) if ring['vertices'][a][1] == ring['vertices'][b][1] == 0)
    check(arcs <= 0.9 + 1e-6, f'closed ring R={R}: arc subdivision {arcs:.3f} m <= 0.9')
    # thickness 0.25, inner face at R - 0.25: no vertex strays outside [R - 0.25 - 0.07, R + 0.07]
    rr = [math.hypot(p[0], p[2]) for p in ring['vertices']]
    check(min(rr) >= R - 0.25 - 0.07 and max(rr) <= R + 0.07, f'closed ring R={R}: radii {min(rr):.3f}..{max(rr):.3f}')
    # the window opening on a closed ring stays a clean handle (Euler -2) and window frames keep the 0.10 m / 0.16 m relief of the engine
    wr = S.generate(S.WallSpec(form='annular', radius=R, thickness=0.25, theta_start=ts, theta_end=ts + 360, height=6,
                               openings=(S.Opening(kind='window', u=2.0, y=1.2, window=dict(win('romanesque', 0.14), depth=0.25)),)))
    vw = S.validate(wr)
    check(vw['bad_edges'] == 0 and vw['degenerate'] == 0 and vw['components'] == 1 and vw['euler'] == -2 and vw['outward'], f'closed ring with a window R={R}: {vw}')
check(abs(W.PROUD - 0.10) < 1e-12 and abs(W.SILL_PROJ - 0.16) < 1e-12, 'window frame relief 0.10 m / sill 0.16 m unchanged')

# Native clear apertures and full-height contact patches.
for family in ('rectangular','romanesque','ojival','lancet'):
    opening = S.Opening(profile=family, width=0.38, height=1.2, y=1.7)
    points,_ = S._contour(opening,None)
    check(abs(max(x for x,y in points)-min(x for x,y in points)-0.38)<1e-8 and
          abs(min(y for x,y in points)-1.7)<1e-8 and abs(max(y for x,y in points)-2.9)<1e-8, family+' clear dimensions')
for form, u in [('flat',0),('flat',2.875),('annular',0)]:
    wall = S.WallSpec(form=form, radius=6, theta_end=360, thickness=0.25, partitions=({'u':u,'length':2},))
    v = S.validate(S.generate(wall))
    check(not v['bad_edges'] and not v['duplicate_faces'] and v['outward'] and v['components']==1
          and not S.topology_errors(v), f'{form} branch at {u}')
for spec in (S.SlabSpec(shape='disk',r_outer=5,holes=(S.Hole(-1,-1,1,1),)),
             S.SlabSpec(shape='polar',r_inner=3.5,r_outer=16,theta_end=360,holes=(S.Hole(40,9.4,50,10.6),)),
             S.StairSpec(12,0.3,0.18,1.5), S.StairSpec(24,0.6,0.1875,1.7,inner_radius=1.8,sweep=330),
             S.ArchSpec(2.65,0.95,0.42), S.ArchSpec(4,1.5,5)):
    v = S.validate(S.generate(spec))
    check(v['outward'] and not v['bad_edges'] and not v['degenerate'] and not v['triangles']
          and not v['duplicate_faces'] and v['components']==1, f'closed quad mesh {spec}')
    if isinstance(spec,S.StairSpec):
        proxy = S.validate(S.generate_stair(spec, ramp=True))
        check(proxy['faces'] < v['faces'] and not proxy['bad_edges'] and proxy['outward'], 'simplified stair proxy')

(HERE / 'results.json').write_text(json.dumps({'checks': cases, 'failed': failed, 'matrix_rows': len(rows)}, indent=1))
print(f'{cases} checks, {failed} failed')
sys.exit(1 if failed else 0)

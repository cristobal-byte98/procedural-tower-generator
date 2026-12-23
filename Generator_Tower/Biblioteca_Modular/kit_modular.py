"""Modulador: parte cada muro de un manifiesto de torre en modulos reutilizables de la biblioteca.

Un muro del generador (entrada `kind: wall`, recto o anular) se convierte en varios segmentos `kind: wall` que lo cubren exactamente:
  - cada vano (o grupo de vanos cercanos) queda centrado en su propio segmento, con al menos PAD de muro a cada lado;
  - el muro libre entre vanos se reparte en modulos de largo ~M (iguales entre si dentro del hueco);
  - un hueco corto entre dos vanos se reparte a medias entre sus segmentos (en un anillo regular todos los segmentos salen identicos).
Los segmentos identicos (mismo largo / arco, alto, grosor, radio y vanos relativos) tienen la misma Spec, asi que build_tower_structure
los hornea una sola vez (cache por hash) y Godot instancia la misma malla y la misma colision.

Marcos (los del manifiesto, ver src/structures.js):
  recto:   origen = mitad del pie en la cara EXTERIOR, +Z = normal exterior, u a lo largo de +X local. Un segmento centrado en u = c se coloca en origen + c * X.
  anular:  origen = eje de la sala, u = longitud de arco en la cara exterior desde theta_start + 180 grados. Un segmento se genera centrado en el angulo 0
           y se coloca con yaw = su angulo central (el motor usa (sin a, cos a), igual que rotation.y de Godot).
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from kit.medidas import H, M, T  # noqa: E402
from kit.motores import S  # noqa: E402
from kit.paramento import paramento_spec  # noqa: E402
from kit.catalogo import CATALOGO, VERSIONES  # noqa: E402
from kit.salas import version_en  # noqa: E402

PAD = 0.75        # muro minimo a cada lado de un vano dentro de su segmento
MERGE_GAP = 1.6   # un hueco mas corto que esto entre dos vanos se reparte entre sus segmentos
MIN_LEN = 0.8     # largo minimo de muro que acepta el motor
r6 = lambda x: round(x, 6) + 0.0
r3 = lambda x: round(x, 3) + 0.0   # las Specs de segmento van al mm (como el manifiesto): modulos iguales comparten hash


def _half_width(o):
    return o['width'] / 2


def _groups(openings, lo, hi):
    """Intervalos [s, e] de vanos con su margen PAD, fusionados cuando se tocan. Cada grupo lleva sus vanos."""
    items = sorted(openings, key=lambda o: o['u'])
    out = []
    for o in items:
        s, e = o['u'] - _half_width(o) - PAD, o['u'] + _half_width(o) + PAD
        if out and s < out[-1][1] - 1e-9:   # solo se fusionan los margenes que se solapan; tocarse no basta
            out[-1][1] = max(out[-1][1], e)
            out[-1][2].append(o)
        else:
            out.append([s, e, [o]])
    if out:
        out[0][0] = max(out[0][0], lo)
        out[-1][1] = min(out[-1][1], hi)
    return out


def _plain(a, b):
    """Muro libre de a a b: modulos iguales de largo ~M."""
    g = b - a
    n = max(1, round(g / M))
    return [[a + g * k / n, a + g * (k + 1) / n, []] for k in range(n)]


def plan_segments(openings, A):
    """Cortes de un muro de largo (o arco) A en [-A/2, A/2] -> lista de [u0, u1, vanos]. Cubre el muro sin huecos ni solapes."""
    lo, hi = -A / 2, A / 2
    groups = _groups(openings, lo, hi)
    if not groups:
        return _plain(lo, hi)
    segs = []
    cursor = lo
    for i, (s, e, ops) in enumerate(groups):
        gap = s - cursor
        if i == 0:
            if gap < MIN_LEN:
                s = cursor                       # extremo corto: lo absorbe el vano
            else:
                segs += _plain(cursor, s)
        else:
            prev = segs[-1]
            if gap < MERGE_GAP:
                mid = (cursor + s) / 2           # a medias entre los dos vanos
                prev[1] = mid
                s = mid
            else:
                segs += _plain(cursor, s)
        segs.append([s, e, list(ops)])
        cursor = e
    tail = hi - cursor
    if tail < MIN_LEN:
        segs[-1][1] = hi
    else:
        segs += _plain(cursor, hi)
    return segs


def _snap(x, tol=0.0031):
    """Quita el ruido de redondeo (1 mm) de una medida que cae en la rejilla de 0,25 m."""
    q = round(x * 4) / 4
    return q + 0.0 if abs(x - q) < tol else x


def grid_cells(openings, A):
    """Cortes de un muro de la torre a la rejilla (metadata.grid) -> [u0, u1, vanos, pieza], o None si el muro no cae en ella.

    El interior mide medios modulos enteros. Un muro que ademas lleva las dos esquinas (A = interior + 2T) las suelta como postes T x T.
    Cada vano va centrado en su modulo M; el muro libre se llena con modulos M y, si sobra, un medio modulo M/2 (la regla 4'6"+9'+4'6" del plano)."""
    h = M / 2
    on = lambda x, q: abs(x / q - round(x / q)) < 1e-6
    corner = 0.0 if on(A, h) else T
    W = A - 2 * corner
    if W < M - 1e-9 or not on(W, h):
        return None
    hi = W / 2
    cells, cursor = [], -hi

    def fill(a, b):
        n = round((b - a) / h)
        full = [M] * (n // 2)
        if n % 2:                       # el medio modulo va pegado al extremo del muro, nunca entre dos modulos iguales
            full = [h] + full if a <= -hi + 1e-9 else full + [h]
        for size in full:
            cells.append([a, a + size, [], 'muro'])
            a += size

    for o in sorted(openings, key=lambda o: o['u']):
        a, b = o['u'] - h, o['u'] + h
        if not on(a + hi, h) or o['width'] > M - 2 * 0.3 or a < -hi - 1e-9 or b > hi + 1e-9:
            return None
        if a < cursor - 1e-9:
            return None                 # dos vanos en el mismo modulo
        fill(cursor, a)
        cells.append([a, b, [o], 'muro'])
        cursor = b
    fill(cursor, hi)
    if corner:
        cells = [[-A / 2, -hi, [], 'poste'], *cells, [hi, A / 2, [], 'poste']]
    return cells


def grid_wall(entry):
    """Un muro recto de la torre a la rejilla -> sus piezas (modulos M, medios modulos y postes de esquina), o None."""
    spec = entry['spec']
    if spec['form'] != 'flat' or spec.get('partitions') or abs(spec['thickness'] - T) > 2e-3:
        return None
    ops = [{**o, 'u': _snap(o['u'])} for o in spec.get('openings', [])]
    spec = {**spec, 'length': _snap(spec['length']), 'height': _snap(spec['height']), 'thickness': T, 'openings': ops}
    cells = grid_cells(ops, spec['length'])
    if cells is None:
        return None
    parts = []
    for u0, u1, inside, pieza in cells:
        s, c = _seg_spec(spec, u0, u1, inside)
        if pieza == 'muro' and not _builds(s):
            return None
        parts.append((u0, u1, c, inside, pieza, s))
    return _emit(entry, spec, parts)


def _emit(entry, spec, parts):
    """Coloca las piezas de un muro en el mundo. El primer modulo se queda con `replaces` y `windows` del muro original."""
    out = []
    yaw = entry['yaw']
    X, N = (math.cos(yaw), -math.sin(yaw)), (math.sin(yaw), math.cos(yaw))   # +X local y normal exterior para rotation.y = yaw
    wx, wy, wz = entry['world_position']
    tm = math.radians(spec['theta_start']) + math.pi if spec['form'] == 'annular' else 0.0
    skip = ('spec', 'world_position', 'yaw', 'replaces', 'windows', 'diagnostics', 'mesh_asset', 'collision_asset', 'visual_asset')
    for k, (u0, u1, c, ops, pieza, sspec) in enumerate(parts):
        if spec['form'] == 'annular':
            pos, syaw = [wx, wy, wz], r6(tm + c / spec['radius'])
        else:
            pos, syaw = [r6(wx + X[0] * c), wy, r6(wz + X[1] * c)], yaw
        seg = {key: val for key, val in entry.items() if key not in skip}
        if pieza == 'poste':            # pieza del kit: su origen es el centro de la huella, no la cara exterior
            seg['kind'] = 'kit'
            sspec = dict(pieza='poste', params=dict(height=spec['height']))
            pos = [r6(pos[0] - N[0] * T / 2), wy, r6(pos[2] - N[1] * T / 2)]
        seg.update(id=f"{entry['id']}#{k}", parent=entry['id'], world_position=pos, yaw=syaw, spec=sspec,
                   replaces=entry.get('replaces', []) if k == 0 else [],    # el primer segmento es el dueno de los solidos del muro original
                   windows=entry.get('windows', []) if k == 0 else [],
                   kit=dict(u0=r6(u0), u1=r6(u1), modulo=abs((u1 - u0) - M) < 1e-6, vanos=len(ops)))
        out.append(seg)
    return out


# ------------------------------------------------------------------ pasillos y cajas de escalera (entradas con `edge`)
def courses(height):
    """Hiladas de un muro alto: solo las alturas H y 1,5 H de las salas, para compartir sus mallas. None si no es multiplo de H/2."""
    k = round(height / (H / 2))
    if k < 2 or abs(height - k * H / 2) > 1e-6:
        return None
    return [H] * (k // 2 - 1) + [1.5 * H if k % 2 else H]


def run_cells(L, corner=1):
    """Cortes de un muro lateral de largo L: modulos M, medio modulo y postes T. Sobra T -> un poste en el extremo de la esquina (corner = 1 el final, -1 el principio); sobran 2T -> uno en cada extremo."""
    n = math.floor(L / (M / 2) + 1e-6)
    posts = round((L - n * M / 2) / T)
    if n < 1 or posts > 2 or abs(n * M / 2 + posts * T - L) > 1e-6:
        return None
    sizes = [(T, 'poste')] * (posts == 2) + [(M, 'muro')] * (n // 2) + [(M / 2, 'muro')] * (n % 2) + [(T, 'poste')] * (posts > 0)
    if corner < 0:
        sizes.reverse()
    cells, u = [], -L / 2
    for size, pieza in sizes:
        cells.append((u, u + size, pieza))
        u += size
    return cells


def connector_wall(entry):
    """Muro de un pasillo o de una caja de escalera -> hiladas de modulos iguales a los de las salas, o None si no cae en la rejilla."""
    spec = entry['spec']
    if spec['form'] != 'flat' or spec.get('openings') or spec.get('partitions') or abs(spec['thickness'] - T) > 2e-3:
        return None
    spec = {**spec, 'length': _snap(spec['length']), 'height': _snap(spec['height']), 'thickness': T}
    rows, cells = courses(spec['height']), run_cells(spec['length'], entry.get('corner', 1))
    if rows is None or cells is None:
        return None
    out = []
    x, y, z = entry['world_position']
    for h in rows:
        row = {**spec, 'height': h}
        parts = []
        for u0, u1, pieza in cells:
            s, c = _seg_spec(row, u0, u1, [])
            parts.append((u0, u1, c, [], pieza, s))
        out += _emit({**entry, 'world_position': [x, r6(y), z]}, row, parts)
        y += h
    return _renumber(entry, out)


def connector_slab(entry):
    """Suelo o techo de un pasillo o de un descanso -> piezas de la biblioteca repartidas a lo largo de su eje X, o None."""
    spec = entry['spec']
    if spec['shape'] != 'rect' or spec.get('holes'):
        return None
    sx, sz, th = _snap(spec['size_x']), _snap(spec['size_z']), r3(spec['thickness'])
    landing = entry['id'].rsplit('.', 1)[1].startswith(('landing', 'lceil'))
    cells = [(-sx / 2, sx / 2, 'losa')] if landing else run_cells(sx)
    if cells is None or any(p == 'poste' for _, _, p in cells):
        return None
    pieza = 'descanso' if landing and entry['kind'] == 'floor' else 'losa_pasillo' if entry['kind'] == 'floor' else 'techo_pasillo'
    c, s = math.cos(entry['yaw']), math.sin(entry['yaw'])
    x, y, z = entry['world_position']
    out = []
    for u0, u1, _ in cells:
        m, size = (u0 + u1) / 2, u1 - u0
        pid = pieza if pieza == 'descanso' else pieza + ('_M' if size >= M else '_M2')
        seg = {k: v for k, v in entry.items() if k not in ('diagnostics', 'mesh_asset', 'collision_asset', 'visual_asset')}
        seg.update(kind='kit', world_position=[r6(x + c * m), y, r6(z - s * m)], spec=dict(pieza=pid, params=dict(size_x=size, size_z=sz, thickness=th)),
                   kit=dict(u0=r6(u0), u1=r6(u1), modulo=abs(size - M) < 1e-6, vanos=0))
        out.append(seg)
    return _renumber(entry, out)


def _renumber(entry, segs):
    for k, seg in enumerate(segs):
        seg.update(id=f"{entry['id']}#{k}", parent=entry['id'], replaces=entry.get('replaces', []) if k == 0 else [])
    return segs


def _merge_at(segs, i):
    """Une el segmento i con su vecino mas corto (para cuando el motor no puede mallarlo)."""
    j = i - 1 if i == len(segs) - 1 or (i > 0 and segs[i - 1][1] - segs[i - 1][0] <= segs[i + 1][1] - segs[i + 1][0]) else i + 1
    a, b = sorted((i, j))
    segs[a:b + 1] = [[segs[a][0], segs[b][1], segs[a][2] + segs[b][2]]]


def _seg_spec(spec, u0, u1, ops):
    c = (u0 + u1) / 2
    L = u1 - u0
    rel = [{**o, 'u': r3(o['u'] - c)} for o in ops]
    base = {k: v for k, v in spec.items() if k not in ('openings', 'partitions')}
    if spec['form'] == 'flat':
        return {**base, 'length': r3(L), 'openings': rel}, c
    R = spec['radius']
    half = round(math.degrees(L / R) / 2, 4)
    return {**base, 'length': 0, 'theta_start': -half, 'theta_end': half, 'openings': rel}, c


def _builds(spec):
    try:
        m = S.generate_wall(S.WallSpec.from_dict(spec))
    except ValueError:
        return False
    v = S.validate(m)
    return not (m.get('fallback_reason') or S.topology_errors(v) or v['bad_edges'] or not v['outward'] or v['components'] != 1)


def modulate_wall(entry, check=True):
    """Una entrada de muro -> lista de entradas de segmento (o [entry] si no se puede o no conviene partir)."""
    spec = entry['spec']
    if spec.get('partitions'):
        return [entry]
    A = spec['length'] if spec['form'] == 'flat' else spec['radius'] * math.radians(spec['theta_end'] - spec['theta_start'])
    segs = plan_segments(spec.get('openings', []), A)
    while check and len(segs) > 1:
        bad = next((i for i, (u0, u1, ops) in enumerate(segs) if not _builds(_seg_spec(spec, u0, u1, ops)[0])), None)
        if bad is None:
            break
        _merge_at(segs, bad)
    if len(segs) == 1:
        return [entry]
    parts = []
    for u0, u1, ops in segs:
        sspec, c = _seg_spec(spec, u0, u1, ops)
        parts.append((u0, u1, c, ops, 'muro', sspec))
    return _emit(entry, spec, parts)


def _admite_silleria(spec):
    try:
        paramento_spec(S.WallSpec.from_dict(spec))
    except ValueError:
        return False
    return abs(spec['thickness'] - T) < 2e-3


def modulate_document(doc, check=True):
    """Sustituye cada muro de doc['structures'] por sus segmentos. -> resumen."""
    out, walls, made, on_grid, flat = [], 0, 0, 0, 0
    loose, links = [], set()
    grid = bool((doc.get('metadata') or {}).get('grid'))   # la torre compuesta a la rejilla: sus muros rectos se parten en piezas exactas
    for st in doc.get('structures', []):
        if grid and st.get('edge'):
            links.add(st['edge'])
            exact = connector_wall(st) if st['kind'] == 'wall' else connector_slab(st) if st['kind'] in ('floor', 'ceiling') else [st]
            if exact is None:
                loose.append(st['id'])
            out.extend(exact or [st])
        elif st.get('kind') == 'wall':
            walls += 1
            exact = grid_wall(st) if grid else None
            flat += st['spec']['form'] == 'flat'
            on_grid += exact is not None
            segs = exact or modulate_wall(st, check)
            made += len(segs)
            out.extend(segs)
        else:
            out.append(st)
    if grid:          # acabado: build_tower_structure hornea la malla visible en silleria; la Spec y la colision siguen siendo las del motor
        for st in out:
            if st.get('kind') == 'wall' and _admite_silleria(st['spec']):
                st['acabado'] = 'silleria'
            liso = st.get('acabado') and not st['spec'].get('openings')
            n = VERSIONES if liso else CATALOGO[st['spec']['pieza']].versiones if st.get('kind') == 'kit' else 1
            v = version_en(st['world_position'], n)
            if v:         # solo cambia la malla visible
                st['version'] = v
    doc['structures'] = out
    return dict(muros=walls, segmentos=made, rejilla=on_grid if grid else None, rectos=flat, conectores=len(links), sueltos=loose)

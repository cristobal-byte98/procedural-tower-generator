"""Pruebas de la biblioteca modular: piezas cerradas, encaje en la rejilla, salas sin solapes ni huecos e integracion con build_tower_structure. Exit 1 si algo falla.

uso: python tests/run.py [--actualizar-huella]
tests/huella.json guarda una huella de la geometria de cada pieza y la VERSION del catalogo con la que se tomo. Si cambia una pieza hay que subir
VERSION en kit/catalogo.py (forma parte del hash de cache de la torre) y ejecutar con --actualizar-huella.
"""
import hashlib, inspect, itertools, json, math, shutil, sys, tempfile
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import kit_engine as K  # noqa: E402
import structure_engine as S  # noqa: E402
from kit import muros as KW  # noqa: E402

failed = cases = 0


def check(cond, msg):
    global failed, cases
    cases += 1
    if not cond:
        failed += 1
        print('FAIL', msg)
    return bool(cond)


def components(m):
    parent = list(range(len(m['vertices'])))
    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]; x = parent[x]
        return x
    for f in m['faces']:
        for a in f[1:]: parent[find(a)] = find(f[0])
    groups = defaultdict(list)
    for i, f in enumerate(m['faces']): groups[find(f[0])].append(i)
    return list(groups.values())


def band_cells(nx, nz, step=0.25):
    """Centros de celda de la franja de muros (ancho T) alrededor del interior nx x nz."""
    W, D, T = nx * K.M, nz * K.M, K.T
    xs = [-T + step * (i + 0.5) for i in range(round((W + 2 * T) / step))]
    zs = [-T + step * (j + 0.5) for j in range(round((D + 2 * T) / step))]
    return [(x, z) for x in xs for z in zs if not (0 < x < W and 0 < z < D)]


SNAP = {'muro', 'ventana', 'puerta', 'nicho', 'esquina', 'coronacion', 'escalera', 'cubierta', 'pasillo'}
MOTOR = {K.muro: None, K.muro_ventana: KW.vano_ventana, K.muro_puerta: KW.vano_puerta, K.arcada: KW.vano_arcada}
prints = {}
RELIEF = 0.03   # el relieve de la piedra puede sobresalir de la caja en el eje libre

# ------------------------------------------------------------------ cada pieza: solido cerrado y del tamano de su caja
for pid, p in K.CATALOGO.items():
    m = K.build(pid)
    v = S.validate(m)
    check(not any(v[k] for k in ('bad_edges', 'degenerate', 'ngons', 'duplicate_faces', 'unused_vertices')), f'{pid}: malla no estanca {v}')
    if p.categoria != 'columna':   # las tapas de PillarEngine se triangulan en abanico (comportamiento previo del motor de pilares)
        check(v['sliver_triangles'] == 0, f'{pid}: {v["sliver_triangles"]} triangulos astilla')
    for faces in components(m):
        part = dict(vertices=m['vertices'], faces=[m['faces'][i] for i in faces])
        check(K.volumen(part) > 1e-6, f'{pid}: un componente tiene las normales hacia dentro')
    check(len(components(m)) == (m.get('parts') or 1), f'{pid}: {len(components(m))} componentes, se esperaban {m.get("parts")}')
    check(len(m['uv']) == len(m['faces']) and len(m['materials']) == len(m['faces']), f'{pid}: faltan UV o materiales')
    check(K.build(pid) == m, f'{pid}: no determinista')
    check(len(m['tonos']) == len(m['faces']) and all(len(t) == 3 and all(0 < c <= 1 for c in t) for t in m['tonos']), f'{pid}: tonos')
    metros = sorted(math.dist(t[i], t[i - 1]) / d for f, t in zip(m['faces'], m['uv']) for i in range(len(f)) if (d := math.dist(m['vertices'][f[i]], m['vertices'][f[i - 1]])) > 0.02)
    check(0.9 < metros[len(metros) // 2] < 1.1, f'{pid}: las UV no van en metros, los materiales saldrian estirados')
    lo, hi = K.bounds(m)
    nominal = p.limites()
    for k, axis in enumerate('xyz'):
        tol = RELIEF if axis == p.eje_libre else 1e-6
        if p.categoria in SNAP:
            check(abs(lo[k] - nominal[0][k]) <= tol and abs(hi[k] - nominal[1][k]) <= tol,
                  f'{pid}: {axis} = [{lo[k]:.4f}, {hi[k]:.4f}] no coincide con la caja [{nominal[0][k]}, {nominal[1][k]}]')
        else:   # columnas: dentro de su bloque de M/3
            check(lo[k] >= nominal[0][k] - 1e-6 and hi[k] <= nominal[1][k] + 1e-6, f'{pid}: {axis} sale de su caja')
    if p.build in MOTOR:   # el muro del motor que lleva dentro la pieza, sin umbral ni guarnicion
        vano = MOTOR[p.build]
        w = KW._engine_wall(K.M, (vano(**p.params),)) if vano else K.build_colision(pid)
        errors = S.topology_errors(S.validate(w))
        check(not errors and w['topology'] == 'ortho', f'{pid}: topologia del motor {errors} {w.get("topology")}')
    # colision: solida, dentro de la pieza visual y nunca mas pesada
    check(p.detalle == ('detalle' in inspect.signature(p.build).parameters), f'{pid}: Pieza.detalle no coincide con su constructor')
    col = K.build_colision(pid)
    cv = S.validate(col)
    check(not any(cv[k] for k in ('bad_edges', 'degenerate', 'duplicate_faces', 'unused_vertices')) and cv['outward'], f'{pid}: colision no estanca')
    clo, chi = K.bounds(col)
    check(all(a >= b - RELIEF and c <= d + RELIEF for a, b, c, d in zip(clo, lo, chi, hi)) and cv['faces'] <= v['faces'], f'{pid}: la colision sale de la pieza o pesa mas')
    # la caja nominal esta en la rejilla: los salientes no la agrandan
    check(tuple(round(b - a, 6) for a, b in zip(*p.caja_local())) == tuple(round(c, 6) for c in p.caja), f'{pid}: caja_local no mide lo que la caja')
    prints[pid] = hashlib.sha256(json.dumps([[[round(c, 4) + 0.0 for c in x] for x in m['vertices']], m['faces'], m['materials'], [[[round(c, 4) + 0.0 for c in t] for t in u] for u in m['uv']],
                                             cv['faces'], round(cv['volume'], 4)]).encode()).hexdigest()[:12]

# ------------------------------------------------------------------ huella de la geometria: cambiar una pieza obliga a subir VERSION
FINGERPRINT = HERE / 'huella.json'
saved = json.loads(FINGERPRINT.read_text(encoding='utf-8')) if FINGERPRINT.is_file() else dict(version=None, piezas={})
changed = sorted(k for k in prints if k in saved['piezas'] and prints[k] != saved['piezas'][k])   # anadir o quitar piezas no invalida las mallas de las demas
if '--actualizar-huella' in sys.argv and (saved['version'] != K.VERSION or not changed):
    FINGERPRINT.write_text(json.dumps(dict(version=K.VERSION, piezas=prints), indent=1) + '\n', encoding='utf-8')
else:
    check(not changed or saved['version'] != K.VERSION, f'cambia la geometria de {changed}: sube VERSION en kit/catalogo.py')
    check(saved['version'] == K.VERSION and saved['piezas'].keys() == prints.keys(), 'huella.json desfasada: ejecuta tests/run.py --actualizar-huella')

# ------------------------------------------------------------------ detalles de las piezas
# Los cantos de un sillar solo se ven dentro de la junta y van oscuros; las caras vistas, los extremos y la coronacion no
_m = K.build('muro_M')
_osc = [max(p[2] for p in P) - min(p[2] for p in P) for f, t in zip(_m['faces'], _m['tonos']) if max(t) < 0.56 for P in [[_m['vertices'][i] for i in f]]]
check(len(_osc) > 60, f'muro_M: solo {len(_osc)} cantos oscuros')
for _pid in ('muro_M', 'muro_M2', 'poste', 'columna', 'almenas_M', 'puerta_ojival', 'losa_M'):
    _m = K.build(_pid)
    _lim = [(k, g(v[k] for v in _m['vertices'])) for k in (0, 1, 2) for g in (min, max)]
    check(not any(max(t) < 0.56 and any(all(abs(_m['vertices'][i][k] - c) < 1e-6 for i in f) for k, c in _lim) for f, t in zip(_m['faces'], _m['tonos'])), f'{_pid}: hay una cara vista oscurecida como junta')


# El atlas de piedras: celdas separadas y dentro del lienzo; cada cara de `sillar` cae entera en una celda o en la argamasa
from kit import aspecto as KA  # noqa: E402
_cajas = [(c['x'] - c['w'] / 2, c['x'] + c['w'] / 2, c['y'] - c['h'] / 2, c['y'] + c['h'] / 2) for c in KA.CELDAS]
check(all(a >= 0 and b <= KA.ATLAS[0] and c >= 0 and d <= KA.MORTERO[0] for a, b, c, d in _cajas), 'atlas: una celda se sale')
check(not any(p[0] < q[1] and q[0] < p[1] and p[2] < q[3] and q[2] < p[3] for p, q in itertools.combinations(_cajas, 2)), 'atlas: celdas solapadas')
for _pid in K.CATALOGO:
    _m = K.build(_pid)
    _uv = [t for t, mat in zip(_m['uv'], _m['materials']) if mat == 'sillar']
    check(all(any(all(a - 1e-5 <= u <= b + 1e-5 and c - 1e-5 <= v <= d + 1e-5 for u, v in t) for a, b, c, d in [*_cajas, (-99, 99, *KA.MORTERO)]) for t in _uv), f'{_pid}: una cara pisa dos celdas')


# Continuidad entre piezas: en el corte, la textura y el tono siguen de una a otra. Las dos columnas de corte de una celda pasante son la misma
def _corte(pid, lado, cara=(2, 1), eje=0, version=0):
    """{(altura o fondo, vertice): (u, v, tono, material)} de las caras vistas que tocan el extremo `lado` de la pieza."""
    m, out = K.build(pid, version), {}
    x, alto = lado * K.CATALOGO[pid].caja[0] / 2, K.bounds(m)[1][1]
    for f, t, tono, mat in zip(m['faces'], m['uv'], m['tonos'], m['materials']):
        P = [m['vertices'][i] for i in f]
        n = KA.normal(m, f)
        if n[cara[0]] * cara[1] < 0.9 * math.hypot(*n) or max(tono) < 0.6:
            continue
        for p, (u, v) in zip(P, t):
            if abs(p[eje] - x) < 1e-6 and (cara[0] != 1 or p[1] > alto - 1e-6):      # mirando arriba, solo lo mas alto: lo demas queda tapado
                for c in KA.PASANTES:
                    if mat == 'sillar' and abs(v - c['y']) <= c['h'] / 2 + 1e-6 and abs(u - c['x']) <= c['w'] / 2:
                        check(abs(abs(u - c['x']) - KA.CENTRO / 2) < 1e-5, f'{pid}: el corte no cae en la columna de una pasante')
                        u, v = 0.0, v - c['y']          # todas las pasantes son iguales en el corte
                if mat != 'sillar':
                    u = u % 2
                out.setdefault((round(p[1], 4), round(p[2], 4)), set()).add((round(u, 4), round(v, 4), tono, mat))
    return out


_muros = [p for p, x in K.CATALOGO.items() if x.categoria in ('muro', 'ventana', 'puerta') and x.caja[0] in (K.M, K.M / 2)]
for _a, _b, _caras, _n in [*((p, q, ((2, 1), (2, -1)), 16) for p in _muros for q in ('muro_M', 'poste')), ('muro_M', 'almenas_M', ((2, 1), (2, -1)), 16), ('almenas_M', 'almenas_M', ((2, 1), (2, -1)), 20),
                      ('almenas_M', 'poste_almenado', ((2, 1), (2, -1)), 20), ('parapeto_M', 'poste_parapeto', ((2, 1), (2, -1)), 8), ('cornisa_M', 'cornisa_M', ((2, 1), (2, -1)), 20),
                      ('cornisa_M', 'cornisa_M', ((1, 1),), 4), ('losa_M', 'losa_M', ((1, 1),), 4), ('losa_M', 'losa_M2', ((1, 1),), 4), ('losa_pasillo_M', 'losa_pasillo_M', ((1, 1),), 4)]:
    for _cara, _va, _vb in ((c, v, w) for c in _caras for v in range(K.CATALOGO[_a].versiones) for w in range(K.CATALOGO[_b].versiones)):
        _p, _q = _corte(_a, 1, _cara, 0, _va), _corte(_b, -1, _cara, 0, _vb)
        _comun = [k for k in _p if k in _q]
        _mal = [k for k in _comun if not _p[k] & _q[k]]
        check(len(_comun) >= _n / 2 and not _mal, f'{_a} v{_va} | {_b} v{_vb} cara {_cara}: {len(_comun)} puntos en el corte, no siguen {[(k, _p[k], _q[k]) for k in _mal[:2]]}')


# Versiones: misma caja, misma colision, solidas y con otras piedras
for _pid, _pz in K.CATALOGO.items():
    _vs = [K.build(_pid, v) for v in range(_pz.versiones)]
    for _v, _m in enumerate(_vs[1:], 1):
        _val = S.validate(_m)
        check(not any(_val[k] for k in ('bad_edges', 'degenerate', 'ngons', 'duplicate_faces', 'unused_vertices')) and _val['outward'], f'{_pid} v{_v}: malla no estanca')
        check(all(abs(a - b) < 1e-6 for p, q in zip(K.bounds(_m), K.bounds(_vs[0])) for a, b in zip(p, q)), f'{_pid} v{_v}: cambia de medidas')
        check(all(_m['uv'] != o['uv'] for o in _vs[:_v]), f'{_pid} v{_v}: es igual que otra')
        check(K.build(_pid, _v) == _m, f'{_pid} v{_v}: no determinista')
for _y in (0.0, 3.0, -1.5):                            # dos modulos seguidos nunca llevan la misma version
    for _paso in (K.M / 2, K.M):
        for _d in ((1, 0), (0, 1)):
            _fila = [K.version_en((0.75 + _d[0] * _paso * k, _y, -0.25 + _d[1] * _paso * k), 3) for k in range(-6, 7)]
            check(all(a != b for a, b in zip(_fila, _fila[1:])) and set(_fila) == {0, 1, 2}, f'versiones seguidas iguales: {_fila}')
check({p.get('version', 0) for p in K.sala(3, 3) if p['pieza'] == 'losa_M'} == {0, 1, 2}, 'sala(): no reparte las versiones')
try:
    K.build('columna', 1); check(False, 'aceptada una version que no existe')
except ValueError:
    check(True, '')


# Materiales de Blender: uno horneado por cada nombre que usan las mallas
_dir = HERE.parent / 'materiales' / 'texturas'
_fichas = json.loads((_dir / 'texturas.json').read_text(encoding='utf-8'))
check(set(_fichas) == set(S.MATERIALS).union(*(K.build(p)['materials'] for p in K.CATALOGO)), f'texturas.json: {sorted(_fichas)}')
for _n, _f in _fichas.items():
    check(all((_dir / f).is_file() for f in (f'{_n}_color.jpg', f'{_n}_normal.png', f'{_n}_orm.jpg', f'web/{_n}_color.jpg', f'web/{_n}_normal.jpg', f'web/{_n}_orm.jpg')), f'{_n}: faltan texturas')
    check((_dir / f'{_n}_altura.png').is_file() and (_dir / 'web' / f'{_n}_altura.jpg').is_file() and 0.005 < _f['fondo'] < 0.08, f'{_n}: mapa de altura')
    check(_f.get('cortes', 0) < 0.02, f'{_n}: las piedras pasantes no casan en el corte ({_f.get("cortes")})')
    check(max(_f['costura']) < 1.5, f'{_n}: la textura no cierra {_f["costura"]}')


def solid(m, label, parts=None):
    v = S.validate(m)
    check(not any(v[k] for k in ('bad_edges', 'degenerate', 'ngons', 'duplicate_faces', 'unused_vertices', 'sliver_triangles')), f'{label}: malla no estanca')
    check(all(K.volumen(dict(vertices=m['vertices'], faces=[m['faces'][i] for i in c])) > 1e-6 for c in components(m)), f'{label}: normales hacia dentro')


def convex(m, f):
    """Todas las esquinas de la cara giran en el mismo sentido."""
    P = [m['vertices'][i] for i in f]
    n = [0.0, 0.0, 0.0]
    turns = []
    for a, b, c in zip(P, P[1:] + P[:1], P[2:] + P[:2]):
        u, w = [q - p for p, q in zip(a, b)], [q - p for p, q in zip(b, c)]
        turns.append([u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]])
        n = [x + y for x, y in zip(n, turns[-1])]
    return all(sum(x * y for x, y in zip(t, n)) > 0 for t in turns)


for seed in range(25):
    for L in (1.5, 3.0, 6.0):
        for name, m in (('muro_ruina', K.muro_ruina(length=L, seed=seed)), ('muro_humedo', K.muro_humedo(length=L, seed=seed))):
            solid(m, f'{name} {L} m, semilla {seed}')
            check(all(convex(m, f) for f in m['faces']), f'{name} {L} m, semilla {seed}: cara plegada')
            lo, hi = K.bounds(m)
            check(max(abs(a - b) for a, b in zip(lo + hi, [-L / 2, 0, -K.T / 2, L / 2, K.H, K.T / 2])) < (1e-9 if name == 'muro_ruina' else KW.MUSGO_VUELO + 1e-9), f'{name} {L} m, semilla {seed}: no casa con los muros vecinos')
m = K.build('muro_ruina')
check(all(y in {w for x, w, z in m['vertices'] if abs(x - side) < 1e-9} for side in (-K.M / 2, K.M / 2) for y in (0, K.H)), 'muro_ruina: los extremos deben llegar a H')
check('fracture' in m['materials'] and K.volumen(K.build_colision('muro_ruina')) < 0.85 * K.M * K.H * K.T, 'muro_ruina: no parece derrumbado')
wet = [m['vertices'][i][1] for m in [K.build('muro_humedo')] for f, mat in zip(m['faces'], m['materials']) if mat == 'water_moss' for i in f]
check(wet and max(wet) < 1.1, f'muro_humedo: el musgo sube a {max(wet, default=0):.2f} m')
# paramento: despiece comun a todas las piezas, sin rendijas, y el hueco del motor intacto
from kit import paramento as KP, silleria as KS  # noqa: E402


def rendija(m, x0, x1, y0, y1, paso=0.0037):
    """Primer punto (x, y) por el que un rayo paralelo a z atraviesa la malla sin tocar ninguna cara, buscando solo en las juntas. None si no hay."""
    boxes = []
    for f in m['faces']:
        P = [m['vertices'][i] for i in f]
        boxes.append((min(q[0] for q in P), max(q[0] for q in P), min(q[1] for q in P), max(q[1] for q in P), [(q[0], q[1]) for q in P]))
    boxes = [b for b in boxes if b[1] - b[0] > 1e-9 and b[3] - b[2] > 1e-9]
    def dentro(P, x, y):
        s = [(q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]) for p, q in zip(P, P[1:] + P[:1])]
        return all(c >= -1e-12 for c in s) or all(c <= 1e-12 for c in s)
    tapa = lambda x, y: any(b[0] <= x <= b[1] and b[2] <= y <= b[3] and dentro(b[4], x, y) for b in boxes)
    ys = [y for y in KS.hiladas(y1) if y0 < y < y1]
    puntos = [(x0 + (x1 - x0) * (i + 0.37) / 60, y) for y in ys for i in range(60)] + [(x0 + (x1 - x0) * (i + 0.5) / 400, y + 0.1) for y in [y0, *ys] for i in range(400)]
    return next((p for p in puntos if not tapa(*p)), None)


for alto in (0.6, 1.0, K.H, 1.5 * K.H, 4.0):
    a = KS.hiladas(alto)
    check(all(q - p >= KS.PIEDRA_MIN - 1e-9 for p, q in zip(a, a[1:])) and a[-1] == alto, f'hiladas de {alto} m: {a}')
    b = {round(y, 6) for m in KS.pilar(alto)[1:] for y in (K.bounds(m)[0][1] - KP.J, K.bounds(m)[1][1] + KP.J)}
    check(b == {round(y, 6) for y in a}, f'hiladas de {alto} m: el poste no lleva las del muro')
check({round(y - K.H, 6) for y in KS.hiladas(2 * K.H) if y >= K.H} == {round(y, 6) for y in KS.hiladas(K.H)}, 'el despiece no se repite en el piso de encima')
for L in (1.0, 1.5, 3.0, 6.0):
    for alto in (1.0, K.H, 1.5 * K.H):
        m = K.muro(length=L, height=alto, seed=3)
        solid(m, f'muro de {L} x {alto}')
        check(rendija(m, -L / 2, L / 2, 0, alto) is None, f'muro de {L} x {alto}: se ve a traves de una junta')
        ends = [{(round(y, 6), round(z, 6)) for x, y, z in m['vertices'] if abs(x - s * L / 2) < 1e-9} for s in (-1, 1)]
        check(ends[0] == ends[1], f'muro de {L} x {alto}: los extremos no casan')
        # en los extremos solo quedan enrasadas las medias piedras de las hiladas impares y el alma
        impares = {round(y + d, 6) for k, (p, q) in enumerate(zip(KS.hiladas(alto), KS.hiladas(alto)[1:])) if k % 2 for y, d in ((p, KP.J), (q, -KP.J))}
        check({y for y, z in ends[0] if abs(abs(z) - K.T / 2) < 1e-6} == impares, f'muro de {L} x {alto}: hiladas de los extremos')
vanos = {pid: MOTOR[p.build](**p.params) for pid, p in K.CATALOGO.items() if MOTOR.get(p.build)}
torre = lambda **o: S.Opening(**{**dict(arch_segments=6), **o})
vanos.update({'puerta torre 2,0': torre(kind='door', y=-0.004, width=1.992, height=2.6), 'puerta torre 1,6': torre(kind='door', y=-0.004, width=1.592, height=2.6),
              'ventana torre recta': torre(kind='window', y=0.95, width=1, height=1.6), 'ventana torre romanica': torre(kind='window', y=0.95, width=1, height=1.6, profile='romanesque', u=-0.051),
              'portal torre': torre(kind='portal', y=0.2, width=1.4, height=2.2)})
for name, vano in vanos.items():
    for radio in (0.0, 5.176):
        m = K.paramento(K.M, K.H, vano, radio=radio)
        solid(m, f'paramento {name} r={radio}')
        if radio:
            check(all(4.676 - 1e-6 <= math.hypot(x, z) <= 5.176 + 1e-6 for x, y, z in m['vertices']), f'paramento {name}: sale del anillo')
            continue
        pts, _ = S._contour(vano, None)
        cx, cy = vano.u, (max(0, vano.y) + vano.y + vano.height) / 2
        # nada invade el hueco del motor (contraido 1 mm) y las piedras llegan hasta su contorno
        poly = [(cx + (x - cx) * 0.998, cy + (max(0, y) - cy) * 0.998) for x, y in pts]
        hueco = lambda x, y: all((q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]) > 0 for p, q in zip(poly, poly[1:] + poly[:1]))
        check(not any(hueco(x, y) for x, y, z in m['vertices']), f'paramento {name}: una piedra invade el vano')
        V = {(round(x, 3), round(y, 3)) for x, y, z in m['vertices'] if abs(z - K.T / 2) < 1e-9}
        jambas = [x for x, y in V if abs(abs(x - vano.u) - vano.width / 2) < 2e-3]
        check(len(jambas) >= 8 and any(abs(y - vano.y - vano.height) < 2e-3 for x, y in V), f'paramento {name}: el contorno no es el del motor')
        lados = [rendija(m, a, b, 0, K.H) for a, b in ((-K.M / 2, vano.u - vano.width / 2 - 0.021), (vano.u + vano.width / 2 + 0.021, K.M / 2))]
        check(lados == [None, None], f'paramento {name}: se ve a traves de una junta {lados}')
for pid in ('aspillera', 'aspillera_simple'):      # el bloque de la saetera encaja sin dejar pasar la luz por su contorno
    m, b = K.build(pid), (0.62 if pid == 'aspillera' else 0.38)
    check(rendija(m, -K.M / 2, -b + 0.05, 0, K.H) is None and rendija(m, b - 0.05, K.M / 2, 0, K.H) is None, f'{pid}: rendija alrededor del bloque')
for call in (lambda: K.paramento(vano=torre(kind='door', y=0, width=1, height=2.95)), lambda: K.paramento(1.5, vano=torre(kind='door', y=0, width=1.4, height=2)), lambda: K.paramento(vano=torre(kind='window', y=1, width=1, height=1, profile='trefoil'))):
    try:
        call(); check(False, 'paramento: aceptado un vano que no cabe')
    except ValueError:
        check(True, '')
# guarnicion: ancho constante en todo el arco, simetrica, concentrica con el vano del motor y bajo las vigas
from kit import guarnicion as KG  # noqa: E402
FRAMED = {pid: MOTOR[p.build](**p.params) for pid, p in K.CATALOGO.items() if MOTOR.get(p.build)}
FRAMED['hornacina'] = KW.vano_hornacina()
for pid, vano in FRAMED.items():
    w, g = KG.ancho(vano), KG.guarnicion(vano)
    check(w == KG.ANCHO, f'{pid}: guarnicion de {w:.3f} m, mas estrecha que las demas')
    check(max(v[1] for v in g['vertices']) <= K.H - K.TECHO_H + 1e-9, f'{pid}: la guarnicion toca las vigas')
    pts = {tuple(round(c, 5) + 0.0 for c in v) for v in g['vertices']}
    check(all((round(-x, 5) + 0.0, y, z) in pts for x, y, z in pts), f'{pid}: guarnicion asimetrica')
    if vano.profile not in KG.FLECHA:
        continue
    arco = KG.Arco(vano)
    dist = lambda x, y: math.hypot(abs(x) + arco.c, y - arco.arranque)
    engine = [q for q in S._contour(vano, None)[0] if q[1] >= arco.arranque - 1e-6]
    check(len(engine) == KW.ARCO_N + 1 and all(abs(dist(*q) - arco.r) < 1e-3 for q in engine), f'{pid}: el arco no es el del motor')
    rings = {round(dist(x, y) - arco.r - KG.HUECO, 4) for x, y, z in g['vertices'] if y > arco.arranque + 1e-6}
    check(rings == {0.0, round(w, 4)}, f'{pid}: el arco cambia de ancho: {sorted(rings)}')
check(KG.ancho(KW.vano_arcada(height=2.55)) < KG.ANCHO, 'un vano mas alto estrecha toda la guarnicion por igual')
for pid in ('aspillera', 'aspillera_simple'):   # derrame: estrecha por fuera, ancha por dentro
    m = K.build(pid)
    mouth = lambda z: 2 * min(abs(x) for x, y, w in m['vertices'] if abs(w - z) < 1e-9 and abs(y - 0.9) < 1e-6 and abs(x) > 1e-9)
    check(abs(mouth(K.T / 2) - 0.12) < 1e-6 and mouth(-K.T / 2) > 0.5, f'{pid}: derrame {mouth(K.T / 2)} -> {mouth(-K.T / 2)}')
for pid, p in K.CATALOGO.items():   # el paso de una puerta y el hogar tienen suelo en todo el grosor del muro, tambien en la colision
    if p.categoria == 'puerta' or pid == 'chimenea':
        foot = [f for m in [K.build_colision(pid)] for f in [[m['vertices'][i] for i in f] for f in m['faces']] if all(0 < q[1] < 0.1 for q in f)]
        check(any(min(q[2] for q in f) <= -K.T / 2 + 1e-9 and max(q[2] for q in f) >= K.T / 2 - 1e-9 and min(q[0] for q in f) < -0.3 for f in foot), f'{pid}: el vano no tiene suelo')
# las piezas que se repiten en fila casan en la junta: el perfil del extremo izquierdo es el del derecho
for pid in ('almenas_M', 'parapeto_M', 'cornisa_M', 'techo_vigas', 'losa_M', 'losa_M2', 'losa_pasillo_M', 'techo_pasillo_M'):
    m, L = K.build(pid), K.CATALOGO[pid].caja[0]
    ends = [{(round(y, 6), round(z, 6)) for x, y, z in m['vertices'] if abs(x - side * L / 2) < 1e-9} for side in (-1, 1)]
    check(ends[0] == ends[1], f'{pid}: los extremos no casan')
# coronaciones: anillo cerrado sin solapes, y el perfil exterior del tramo sigue en la pieza de esquina por sus dos caras
from kit import coronaciones as KC  # noqa: E402
def outer(m, k, at, out):
    """Perfil (y, vuelo) de lo que sobresale del muro en el plano x_k = at; `out` da el vuelo de un vertice."""
    return {(round(v[1], 5), round(out(v), 5)) for v in m['vertices'] if abs(v[k] - at) < 1e-6 and out(v) > 1e-6}


h = K.T / 2
for tipo, (run, corner) in K.CORONAS.items():
    for nx, nz in ((1, 1), (2, 3)):
        ring = K.coronar(nx, nz, tipo, (1, 2, 3))
        check(not K.solapes(ring), f'coronar {tipo} {nx}x{nz}: solapes')
        check(len(ring) == 4 + 2 * (nx + nz), f'coronar {tipo} {nx}x{nz}: {len(ring)} piezas')
        low = [K.caja_mundo(p) for p in ring]
        holes = [c for c in band_cells(nx, nz) if not any(lo[0] <= c[0] + 1 <= hi[0] and lo[2] <= c[1] + 3 <= hi[2] for lo, hi in low)]
        check(not holes, f'coronar {tipo} {nx}x{nz}: anillo abierto en {holes[:3]}')
    m, c = K.build(run), K.build(corner)
    top = K.CATALOGO[run].params.get('height', K.H) + 1e-6          # hasta el adarve: por encima, la almena acaba contra el poste
    want = {q for q in outer(m, 0, K.M / 2, lambda v: v[2] - h) if q[0] <= top}
    for face, got in (('+Z', outer(c, 0, h, lambda v: v[2] - h)), ('-X', outer(c, 2, -h, lambda v: -v[0] - h))):
        check(want and want == {q for q in got if q[0] <= top}, f'{corner}: la cara {face} no sigue el perfil de {run}: {sorted(want ^ got)[:4]}')
# arquillos de la cornisa: medios puntos exactos, uno cada PASO
m, base = K.build('cornisa_M'), K.H - KC.LOSA_H - KC.ARQUILLO_H
arc = [(x, y) for x, y, z in m['vertices'] if base + 1e-6 < y < K.H - KC.LOSA_H - 1e-6 and abs(z - (h + KC.VUELO_ARCO)) < 1e-6]
check(arc and all(abs(math.hypot(min(abs(x + K.M / 2 - KC.PASO * k) for k in range(5)), y - base) - KC.ARQUILLO_R) < 1e-5 for x, y in arc), 'cornisa_M: los arquillos no son medios puntos')
# boveda: hiladas de radio constante y extremos iguales
for pid in ('boveda_canon', 'arco_fajon'):
    m = K.build(pid)
    radii = {round(math.hypot(x, y), 4) for x, y, z in m['vertices']}
    check(radii == {K.M / 2, K.M / 2 + 0.02, K.M / 2 + K.T / 2 - 0.02, K.M / 2 + K.T / 2}, f'{pid}: radios {sorted(radii)}')
# la superficie que se pisa no cambia con el adorno: misma altura en cada peldano
for pid in ('escalera_maciza', 'escalera_arco', 'escalon_4', 'tramo_M'):
    tops = [{round(m['vertices'][f[0]][1], 5) for f in m['faces'] if len({round(m['vertices'][i][1], 5) for i in f}) == 1} for m in (K.build(pid), K.build_colision(pid))]
    check(tops[1] - {0.0} <= tops[0], f'{pid}: la colision tiene huellas a otra altura')
for steps in (4, 6, 8, 12, 16, 20):
    solid(K.escalera(steps=steps, under='arch' if steps > 5 else 'solid'), f'escalera de {steps} peldanos')
for call in (lambda: K.muro_cornisa(length=2.9), lambda: K.muro_ruina(length=2.9), lambda: K.muro_ruina(minimo=3), lambda: K.muro_humedo(musgo=5), lambda: K.chimenea(width=2.2), lambda: K.muro_puerta(height=2.65), lambda: K.build('puerta_romanica', perfil='x')):
    try:
        call(); check(False, 'aceptados parametros invalidos')
    except (ValueError, TypeError):
        check(True, '')

# ------------------------------------------------------------------ las medidas del modulo son multiplos de la rejilla de 0,25 m del generador
for name, val in dict(M=K.M, T=K.T, H=K.H, M2=K.M / 2, M3=K.M / 3).items():
    check(abs(val / 0.25 - round(val / 0.25)) < 1e-9 or name == 'M3', f'{name} = {val} fuera de la rejilla de 0,25 m')
check(abs(K.M / K.T - 6) < 1e-12, 'la relacion modulo / grosor del kit es 6 (9 ft / 18 in)')

# ------------------------------------------------------------------ escaleras dentro de los limites de marcha del motor
check(K.STEP_RISER <= 0.2 and K.STEP_TREAD >= 0.25 and math.degrees(math.atan2(K.STEP_RISER, K.STEP_TREAD)) <= 38, 'peldano fuera de limites')
check(abs(16 * K.STEP_RISER - K.H) < 1e-12, 'un tramo sube exactamente un piso')
_, rise = K.arco_bajo_escalera(16, K.STEP_TREAD, K.STEP_RISER)
check(rise >= 1.0, f'el arco bajo la escalera es demasiado bajo para pasar agachado: {rise}')

# ------------------------------------------------------------------ las almenas tilean: media almena en cada extremo
m = K.build_colision('almenas_M')   # sin el vuelo de la albardilla
top = sorted({round(x, 6) for x, y, z in m['vertices'] if abs(y - (K.H + K.MERLON_H)) < 1e-9})
check(top[0] == -K.M / 2 and abs(top[1] - (-K.M / 2 + K.MERLON_W / 2)) < 1e-9 and top[-1] == K.M / 2, f'almenas en los extremos: {top}')
try:
    K.muro_almenado(length=2.0); check(False, 'aceptado un largo que no es multiplo del periodo de almenas')
except ValueError:
    check(True, '')

# ------------------------------------------------------------------ salas: sin solapes y el perimetro cerrado
def covered(pl, pt, y=1.0):
    for p in pl:
        if K.CATALOGO[p['pieza']].categoria in ('cubierta', 'columna'): continue
        lo, hi = K.caja_mundo(p)
        if lo[0] <= pt[0] <= hi[0] and lo[2] <= pt[1] <= hi[2] and lo[1] <= y <= hi[1]: return True
    return False


features = [None, 'chimenea', 'ventana_romanica', 'puerta_ojival', 'aspillera', 'hornacina']
for nx, nz in itertools.product(range(1, 5), range(1, 4)):
    for f in features:
        pl = K.sala(nx, nz, {'N': f, 'E': f} if f else {}, columnas=True)
        check(not K.solapes(pl), f'sala {nx}x{nz} {f}: solapes {K.solapes(pl)[:3]}')
        holes = [c for c in band_cells(nx, nz) if not covered(pl, c)]
        check(not holes, f'sala {nx}x{nz} {f}: perimetro abierto en {holes[:3]}')
        if f:
            fp = next(p for p in pl if p['pieza'] == f and p['yaw'] == 180.0)
            check(abs(fp['pos'][0] - nx * K.M / 2) < 1e-9, f'sala {nx}x{nz}: {f} no queda centrada ({fp["pos"][0]})')
        walls = sum(K.CATALOGO[p['pieza']].caja[0] for p in pl if p['yaw'] in (0.0, 180.0) and K.CATALOGO[p['pieza']].categoria not in ('cubierta', 'columna', 'esquina'))
        check(abs(walls - 2 * nx * K.M) < 1e-9, f'sala {nx}x{nz}: los muros N y S suman {walls}')

# lamina: sala de 18 ft con chimenea centrada = 4'6" + 9' + 4'6"
pl = K.sala(2, 1, {'S': 'chimenea'})
south = sorted((p['pos'][0], p['pieza']) for p in pl if p['yaw'] == 0.0 and K.CATALOGO[p['pieza']].categoria in ('muro', 'nicho'))
check([x for _, x in south] == ['muro_M2', 'chimenea', 'muro_M2'], f'lado sur de 2 modulos: {south}')

# salas vecinas: comparten muro y postes (paso n M + T), sin solapes ni huecos
a = K.sala(2, 1, {'E': 'puerta_romanica'})
b = K.sala(1, 1, origen=(2 * K.M + K.T, 0, 0), omitir=('O',))
c = K.sala(3, 2, {'S': 'arcada'}, origen=(0, 0, K.M + K.T), omitir=('N',))
check(not K.solapes(a + b + c), f'salas vecinas: {K.solapes(a + b + c)[:3]}')
check(all(covered(a + b + c, pt) for pt in band_cells(1, 1) and [(2 * K.M + K.T + x, z) for x, z in band_cells(1, 1)]), 'sala vecina abierta')
# apilar un piso: H exacto entre plantas
up = K.sala(1, 1, origen=(0, K.H, 0), suelo=False)
check(not K.solapes(K.sala(1, 1) + up), 'piso superior solapa con el techo de vigas')

# los salientes cuentan: una columna pegada a la repisa de la chimenea se detecta aunque no toque la caja nominal
fire = dict(pieza='chimenea', pos=[0, 0, 0], yaw=0)
check(K.solapes([fire, dict(pieza='columna', pos=[0, 0, -K.T / 2 - 0.6], yaw=0)]) == [(0, 1)] and not K.solapes([fire, dict(pieza='columna', pos=[0, 0, -K.T / 2 - 1.0], yaw=0)]), 'solapes no cuenta los salientes')
sys.path.insert(0, str(HERE.parent))
import build_kit  # noqa: E402
check(not K.solapes(build_kit.escena_demo()), 'escena de ejemplo con solapes')

# ------------------------------------------------------------------ modulador: los modulos reproducen exactamente cada muro
import kit_modular as KM  # noqa: E402


def world_mesh(entry, relief=0.0):
    if entry['kind'] == 'kit':
        return K.transform(K.build_colision(entry['spec']['pieza'], **entry['spec']['params']), entry['world_position'], math.degrees(entry['yaw']))
    sp = dict(entry['spec'], relief=relief)
    m = S.generate_wall(S.WallSpec.from_dict(sp))
    return K.transform(m, entry['world_position'], math.degrees(entry['yaw']))


def world_openings(entry):
    """Centro de cada vano en el mundo (x, y, z) sobre la cara exterior."""
    sp, out = entry['spec'], []
    for o in sp.get('openings', []):
        if sp['form'] == 'flat':
            m = dict(vertices=[[o['u'], o['y'], 0.0]])
        else:
            a = math.radians((sp['theta_start'] + sp['theta_end']) / 2) + o['u'] / sp['radius']
            m = dict(vertices=[[sp['radius'] * math.sin(a), o['y'], sp['radius'] * math.cos(a)]])
        out.append((o['kind'], round(o['width'], 3), [round(c, 3) for c in K.transform(m, entry['world_position'], math.degrees(entry['yaw']))['vertices'][0]]))
    return sorted(out)


def same_wall(entry, segs, label):
    check(len(segs) >= 1 and abs(sum(K.volumen(world_mesh(x)) for x in segs) - K.volumen(world_mesh(entry))) < 2e-3 * max(1, K.volumen(world_mesh(entry))),
          f'{label}: el volumen de los modulos no coincide con el muro')
    lo0, hi0 = K.bounds(world_mesh(entry))
    los, his = zip(*(K.bounds(world_mesh(x)) for x in segs))
    # un anillo y sus modulos facetan el mismo circulo con cuerdas de vertices en angulos distintos: la caja difiere unos mm en x / z (nunca en y)
    tol = 2e-3 if entry['spec']['form'] == 'flat' else 0.015
    check(all(abs(min(l[k] for l in los) - lo0[k]) < tol and abs(max(h[k] for h in his) - hi0[k]) < tol for k in range(3)), f'{label}: los modulos no ocupan la caja del muro')
    a, b = world_openings(entry), sorted(x for g in segs for x in world_openings(g))
    check(len(a) == len(b) and all(p[0] == q[0] and p[1] == q[1] and max(abs(u - v) for u, v in zip(p[2], q[2])) < 2e-3 for p, q in zip(a, b)), f'{label}: vanos movidos {a[:2]} vs {b[:2]}')
    spans = sorted((x['kit']['u0'], x['kit']['u1']) for x in segs) if len(segs) > 1 else []
    check(all(abs(p[1] - q[0]) < 1e-6 for p, q in zip(spans, spans[1:])), f'{label}: huecos o solapes entre modulos')
    check(sum(len(x.get('replaces', [])) for x in segs) == len(entry.get('replaces', [])), f'{label}: replaces repartido')


def wall_entry(form, openings, **kw):
    spec = dict(seed=0, form=form, length=kw.get('length', 0), height=4.0, thickness=0.25, radius=kw.get('radius', 0), theta_start=kw.get('t0', 0),
                theta_end=kw.get('t1', 0), openings=openings, relief=0.012, state='intact')
    return dict(id='X1.wall', kind='wall', world_position=[3.0, 10.0, -2.0], yaw=kw.get('yaw', 0.7), spec=spec, replaces=['a', 'b'], windows=[])


door = lambda u, w=1.8: dict(kind='door', u=u, y=0, width=w, height=2.6, window=None)
win = lambda u: dict(kind='window', u=u, y=0.9, width=0.9, height=2.2, profile='lancet', arch_segments=6)
synthetic = {
    'recto liso 10 m': wall_entry('flat', [], length=10),
    'recto con puerta y ventanas': wall_entry('flat', [door(-2.5), win(1.0), win(3.2)], length=10),
    'recto puerta en el extremo': wall_entry('flat', [door(-2.3, 1.6)], length=6.5),
    'anillo regular': wall_entry('annular', [win(-21.6 + 2.4 * k) if k % 4 else door(-21.6 + 2.4 * k) for k in range(19)], radius=8.25, t0=37, t1=397, yaw=0),
}
for label, e in synthetic.items():
    segs = KM.modulate_wall(e)
    same_wall(e, segs, label)
    check(all(KM._builds(x['spec']) for x in segs), f'{label}: un modulo no se malla')
ring = KM.modulate_wall(synthetic['anillo regular'])
# anillo regular: los modulos interiores (sin los dos junto a la costura, que se llevan el hueco sobrante) son una sola malla por tipo de vano
by_kind = defaultdict(set)
for x in ring[2:-2]:   # sin la costura ni sus vecinos
    by_kind[tuple(o['kind'] for o in x['spec']['openings'])].add(json.dumps(x['spec'], sort_keys=True))
check(by_kind and all(len(v) == 1 for v in by_kind.values()), f'anillo regular: modulos repetidos con mallas distintas {[(k, len(v)) for k, v in by_kind.items()]}')
check(len({json.dumps(x['spec'], sort_keys=True) for x in ring}) <= len(by_kind) + 3, 'anillo regular: demasiadas mallas distintas')
check(len(KM.modulate_wall(synthetic['recto liso 10 m'])) == 3, 'muro liso de 10 m -> 3 modulos de ~M')

# ------------------------------------------------------------------ torre a la rejilla (metadata.grid): piezas exactas
def grid_entry(length, openings, height=3.0, **kw):
    e = wall_entry('flat', openings, length=length, **kw)
    e['spec'].update(height=height, thickness=0.5)
    return e


grid_cases = {   # muro -> largos de sus piezas, de izquierda a derecha
    'hall largo con escalera': (grid_entry(12, [door(4.5), win(-1.5)], height=4.5), [3, 3, 3, 3]),
    'ala con puerta central': (grid_entry(9, [door(0)]), [3, 3, 3]),
    'lado corto, esquinas y puerta al medio': (grid_entry(7, [door(0)]), [0.5, 1.5, 3, 1.5, 0.5]),
    'lado corto, esquinas y dos ventanas': (grid_entry(7, [win(-1.5), win(1.5)], height=4.5), [0.5, 3, 3, 0.5]),
    'ruido de redondeo de 1 mm': (grid_entry(12.001, [door(4.499)], height=4.501), [3, 3, 3, 3]),
}
for label, (e, want) in grid_cases.items():
    parts = KM.grid_wall(e)
    if not check(parts is not None, f'{label}: no cae en la rejilla'):
        continue
    got = [round(x['kit']['u1'] - x['kit']['u0'], 6) for x in parts]
    check(got == want, f'{label}: piezas {got}, se esperaba {want}')
    check([x['kind'] for x in parts] == ['kit' if w == 0.5 else 'wall' for w in want], f'{label}: los postes deben ser piezas del kit')
    same_wall(e, parts, label)
check(KM.grid_wall(grid_entry(12, [door(4.0)])) is None, 'un vano fuera de la rejilla no puede dar piezas exactas')
check(KM.grid_wall(grid_entry(9, [door(0), win(1.5)])) is None, 'dos vanos en el mismo modulo no pueden dar piezas exactas')
check(KM.grid_wall(wall_entry('flat', [], length=12)) is None, 'un muro de 0,25 m no es de la rejilla')
doc = dict(metadata=dict(grid=dict(M=3, T=0.5, H=3)), structures=[e for e, _ in grid_cases.values()])
summary = KM.modulate_document(doc)
check(all(x.get('acabado') == 'silleria' for x in doc['structures'] if x['kind'] == 'wall'), 'los muros de la rejilla deben ir en silleria')
check(summary['rejilla'] == summary['rectos'] == len(grid_cases), f'resumen de la rejilla {summary}')

# ------------------------------------------------------------------ pasillos y cajas de escalera
for n in (1, 2, 3, 5):
    check(not K.solapes(K.pasillo(n, (1.0, 2.0, 3.0), 90.0)), f'pasillo de {n} medios modulos con solapes')
    vol = sum(math.prod(h - l for l, h in zip(*K.caja_mundo(p))) for p in K.pasillo(n))
    check(abs(vol - n * K.M / 2 * (K.M * (K.T + K.H) - K.PASO_W * K.PASO_H)) < 1e-6, f'pasillo de {n}: las piezas no llenan la seccion')
check(not K.solapes(K.caja_escalera(yaw=-90.0)), 'caja de escalera con solapes')


def link_box(e):
    """Caja (en el marco local de la entrada: x a lo largo, y, z) de un muro o una losa de conector."""
    s = e['spec']
    if e['kind'] == 'wall': return [-s['length'] / 2, 0, -s['thickness']], [s['length'] / 2, s['height'], 0]
    return [-s['size_x'] / 2, -s['thickness'], -s['size_z'] / 2], [s['size_x'] / 2, 0, s['size_z'] / 2]


def same_link(entry, segs, label):
    """Las piezas, llevadas al marco del solido original, caben en el, no se solapan y suman su volumen: lo cubren exactamente."""
    lo, hi = link_box(entry)
    c, s = math.cos(entry['yaw']), math.sin(entry['yaw'])
    boxes = []
    for g in segs:
        mesh = dict(vertices=world_mesh(g)['vertices'])
        P = [[v[k] - entry['world_position'][k] for k in range(3)] for v in mesh['vertices']]
        P = [[x * c - z * s, y, x * s + z * c] for x, y, z in P]
        boxes.append(([min(q[k] for q in P) for k in range(3)], [max(q[k] for q in P) for k in range(3)]))
    tol = RELIEF
    check(all(a[k] > lo[k] - tol and b[k] < hi[k] + tol for a, b in boxes for k in range(3)), f'{label}: una pieza sale del conector')
    over = lambda p, q: all(min(p[1][k], q[1][k]) - max(p[0][k], q[0][k]) > 3e-3 for k in range(3))
    check(not any(over(p, q) for i, p in enumerate(boxes) for q in boxes[i + 1:]), f'{label}: piezas solapadas')
    area = lambda a, b: (b[0] - a[0]) * (b[1] - a[1]) if entry['kind'] == 'wall' else (b[0] - a[0]) * (b[2] - a[2])
    check(abs(sum(area(a, b) for a, b in boxes) - area(lo, hi)) < 0.02, f'{label}: las piezas no cubren el conector')
    check(sum(len(x['replaces']) for x in segs) == len(entry['replaces']), f'{label}: replaces repartido')
    check(len({x['id'] for x in segs}) == len(segs) and all(x['parent'] == entry['id'] for x in segs), f'{label}: ids')


def link_entry(name, kind, spec):
    return dict(id='conn.S5.' + name, edge='S5', floor=4, kind=kind, world_position=[3.0, 10.0, -2.0], yaw=-1.570796, replaces=['conn.S5.' + name], windows=[], spec=spec)


link_wall = lambda L, H: link_entry('wallL', 'wall', dict(grid_entry(L, [], height=H)['spec']))
link_slab = lambda name, x, z, t: link_entry(name, 'ceiling' if 'ceil' in name else 'floor', dict(seed=0, shape='rect', size_x=x, size_z=z, thickness=t, holes=[], rib_depth=0, relief=0))
for (L, H_), want in {(7.5, 7.5): 6, (9, 6): 6, (7, 9): 12, (6.5, 6): 6, (5, 6): 6, (4.5, 9): 6, (1.5, 3): 1, (7.5, 3): 3}.items():
    e = link_wall(L, H_)
    parts = KM.connector_wall(e)
    if check(parts is not None, f'muro de conector {L} x {H_}: no cae en la rejilla'):
        check(len(parts) == want, f'muro de conector {L} x {H_}: {len(parts)} piezas, se esperaban {want}')
        check(all((x['spec'].get('height') or x['spec']['params']['height']) in (K.H, 1.5 * K.H) for x in parts), f'muro de conector {L} x {H_}: altura nueva')
        same_link(e, parts, f'muro de conector {L} x {H_}')
for corner, want in ((1, [3, 3, 0.5]), (-1, [0.5, 3, 3])):
    parts = KM.connector_wall({**link_wall(6.5, 3), 'corner': corner})
    check([x['kit']['u1'] - x['kit']['u0'] for x in parts] == want, f'el poste de un muro en L va en su esquina ({corner})')
for args, want in {('floor', 7.5, 3, 0.5): 3, ('ceiling', 4.5, 2, 0.4): 2, ('landing0', 2, 2, 0.5): 1, ('lceil0', 1.5, 2, 0.4): 1}.items():
    e = link_slab(*args)
    parts = KM.connector_slab(e)
    if check(parts is not None and len(parts) == want, f'losa de conector {args}: {parts and len(parts)} piezas'):
        same_link(e, parts, f'losa de conector {args}')
check(KM.connector_wall(link_wall(7.2, 6)) is None and KM.connector_wall(link_wall(7.5, 7.4)) is None, 'un muro de conector fuera de la rejilla no puede dar piezas')
room = {json.dumps(x['spec'], sort_keys=True) for h in (3.0, 4.5) for L in (3, 1.5) for x in [dict(spec=KM._seg_spec(grid_entry(L, [], height=h)['spec'], -L / 2, L / 2, [])[0])]}
link = {json.dumps(x['spec'], sort_keys=True) for x in KM.connector_wall(link_wall(7.5, 7.5)) if x['kind'] == 'wall'}
check(link <= room, 'los muros de los conectores deben usar las mallas de las salas')

GODOT = HERE.parent.parent.parent / 'Godot'
for name in ('slice', 'sector', 'monuments'):
    f = GODOT / f'{name}.resolved.json'
    if not f.is_file():
        continue
    doc = json.loads(f.read_text(encoding='utf-8'))
    walls = [x for x in doc['structures'] if x['kind'] == 'wall']
    before = len({json.dumps(x['spec'], sort_keys=True) for x in walls})
    for e in walls:
        same_wall(e, KM.modulate_wall(e), f"{name} {e['id']}")
    KM.modulate_document(doc)
    segs = [x for x in doc['structures'] if x['kind'] == 'wall']
    check(all('parent' in x for x in segs if len([y for y in segs if y.get('parent') == x.get('parent')]) > 1), f'{name}: segmentos sin padre')
    print(f"modulador {name}: {len(walls)} muros -> {len(segs)} modulos, mallas unicas {before} -> {len({json.dumps(x['spec'], sort_keys=True) for x in segs})}")

# ------------------------------------------------------------------ integracion con build_tower_structure (kind 'kit', cache por hash)
sys.path.insert(0, str(HERE.parent.parent / 'Estructura_Generador'))
import build_tower_structure as B  # noqa: E402
tmp = Path(tempfile.mkdtemp())
try:
    doc = dict(structures=[dict(id='k1', kind='kit', spec=dict(pieza='chimenea')),
                           dict(id='k2', kind='kit', spec=dict(pieza='muro_M', params=dict(length=1.5))),
                           dict(id='k3', kind='kit', spec=dict(pieza='muro_M2'))])
    src = tmp / 'kit.json'
    src.write_text(json.dumps(doc), encoding='utf-8')
    out = B.process(src, tmp / 'out')
    res = json.loads(out.read_text(encoding='utf-8'))['structures']
    check(all(Path(tmp / 'out' / 'structures' / Path(s['visual_asset']).name).is_file() for s in res), 'faltan GLB del kit')
    check(res[0]['diagnostics']['kit_box'] == [K.M, K.H, 2 * K.T], 'caja del kit en el manifiesto')
    check(res[1]['mesh_asset'] != res[2]['mesh_asset'], 'parametros distintos comparten archivo')
    check(res[0]['diagnostics']['collision_faces'] < res[0]['diagnostics']['faces'], 'la colision de la chimenea no omite el adorno')
    # la version de la biblioteca invalida las piezas del kit, y solo esas
    specs = dict(kit=B.to_spec('kit', dict(pieza='poste')), wall=B.to_spec('wall', dict(length=3, height=3)))
    old = {k: B.spec_hash(k, s) for k, s in specs.items()}
    B.kit.VERSION, version = 'otra', B.kit.VERSION
    new = {k: B.spec_hash(k, s) for k, s in specs.items()}
    B.kit.VERSION = version
    muro = dict(id='w', kind='wall', world_position=[0, 0, 0], yaw=0, spec=dict(length=3, height=3, thickness=0.5, openings=[dict(kind='door', y=0, width=1.6, height=2.6)]))
    src.write_text(json.dumps(dict(structures=[muro, {**muro, 'id': 'w2', 'acabado': 'silleria'}])), encoding='utf-8')
    out.unlink()
    liso, labrado = json.loads(B.process(src, tmp / 'out').read_text(encoding='utf-8'))['structures']
    leer = lambda s: (tmp / 'out' / 'structures' / Path(s['collision_asset']).name).read_bytes()
    check(liso['visual_asset'] != labrado['visual_asset'] and leer(liso) == leer(labrado), 'el acabado debe cambiar la malla visible y no la colision')
    check(labrado['diagnostics']['faces'] > liso['diagnostics']['faces'], 'el muro con acabado no lleva sillares')
    out.unlink()
    llano = {**muro, 'spec': dict(length=3, height=3, thickness=0.5), 'acabado': 'silleria'}
    src.write_text(json.dumps(dict(structures=[{**llano, 'id': f'w{v}', 'version': v} for v in range(3)]
                                   + [dict(id=f'p{v}', kind='kit', spec=dict(pieza='poste'), version=v) for v in range(3)])), encoding='utf-8')
    res = json.loads(B.process(src, tmp / 'out').read_text(encoding='utf-8'))['structures']
    check(len({s['visual_asset'] for s in res}) == 6 and len({s['collision_asset'] for s in res}) == 2, 'las versiones deben cambiar la malla visible y compartir la colision')
    out.unlink()
    check(old['kit'] != new['kit'] and old['wall'] == new['wall'], 'la VERSION de la biblioteca debe cambiar solo el hash de las piezas del kit')
    src.write_text(json.dumps(doc), encoding='utf-8')
    B.process(src, tmp / 'out')
    try:
        B.to_spec('kit', dict(pieza='no_existe')); check(False, 'aceptada una pieza desconocida')
    except ValueError:
        check(True, '')
finally:
    shutil.rmtree(tmp, ignore_errors=True)

print(f'{cases - failed}/{cases} comprobaciones correctas')
sys.exit(1 if failed else 0)

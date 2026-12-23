"""Aspecto de las mallas: que trozo de textura y que tono lleva cada cara. No toca la geometria.

El material `sillar` es un atlas de piedras enteras ya gastadas (CELDAS): cada cara de una piedra toma la celda de su tamano, y asi los cantos comidos
de la textura caen en los cantos de la piedra. Lo que no es una piedra rectangular usa las texturas continuas (`masonry_wall`, `cut_stone`...).
Las tablas y vigas toman una LAMINA de la textura de madera. materiales/materiales.py lee de aqui el mismo reparto para hornear.
Este modulo solo usa la biblioteca estandar: tambien se carga dentro de Blender.

Una piedra que sigue en la pieza de al lado se marca con `trabar`: su mitad toma media celda y la vecina la otra media, asi que en el corte no se ve junta.

`tonos` lleva un color (r, g, b) por cara que multiplica al del material.
"""
from __future__ import annotations

import math
import random

SOMBRA_JUNTA = 0.55      # lo que oscurece el interior de una junta: es mas fina de lo que resuelve un mapa de sombras. La argamasa ya es oscura
HOLGURA = 0.02           # dos caras enfrentadas a menos de esto forman una junta

# ------------------------------------------------------------------ atlas de piedras, en metros
ATLAS = (4.0, 5.0)
MARGEN = 0.012           # junta pintada alrededor de cada celda
ESTADOS = ('seca', 'musgo', 'rota')
_FILAS = (               # (alto, anchos). Las repetidas son variantes: seca, con musgo, rota, seca...
    (0.41, (0.68, 0.68, 0.68, 0.80, 0.80)), (0.41, (0.30, 0.30, 0.30, 0.46, 0.46, 0.46, 0.80, 0.56)),
    (0.31, (0.68, 0.68, 0.68, 0.80, 0.80)), (0.31, (0.30, 0.30, 0.30, 0.46, 0.46, 0.46, 0.80, 0.56)),
    (0.50, (0.70, 0.70, 0.70, 0.50, 0.50, 0.50)),
    (0.40, (1.50, 1.50, 0.90)),
    (0.60, (1.00, 1.00, 1.00, 0.70)),
    (0.22, (1.00, 1.00, 0.50, 0.50, 0.22, 0.22, 0.22)),
    (0.12, (1.50, 0.60, 0.60, 0.35, 0.35, 0.20, 0.20)),            # cercos y molduras; de pie, giradas
    (0.41, (0.74,) * 5), (0.31, (0.74,) * 5),                     # mas variantes del sillar corriente
    (0.31, (1.25, 1.25, 1.25)), (0.31, (1.25, 1.25, 1.25)))      # PASANTES
MEDIA, CENTRO = 0.375, 0.50   # una pasante es [media | centro | media]. Al hornear, lo que rodea a los dos cortes es igual en todas las pasantes: cualquier
                              # mitad casa con cualquier otra, y tambien con un centro en medio (muro, poste, muro). Cada pieza elige las suyas sin saber
                              # que tiene al lado


def _celdas():
    out, vistas, y = [], {}, 0.0
    for alto, anchos in _FILAS:
        x = 0.0
        for w in anchos:
            k = vistas[(w, alto)] = vistas.get((w, alto), -1) + 1
            out.append(dict(n=len(out), x=round(x + MARGEN + w / 2, 6), y=round(y + MARGEN + alto / 2, 6), w=w, h=alto, estado=ESTADOS[k % 3], pasante=w == 2 * MEDIA + CENTRO))
            x += w + 2 * MARGEN
        y += alto + 2 * MARGEN
        assert x <= ATLAS[0] + 1e-9, (alto, x)
    return out, y


CELDAS, _alto_celdas = _celdas()
SUELTAS, PASANTES = [c for c in CELDAS if not c['pasante']], [c for c in CELDAS if c['pasante']]
MORTERO = (_alto_celdas, ATLAS[1])                       # franja de argamasa: el fondo de las juntas
assert MORTERO[1] - MORTERO[0] > 0.06
TINTE = {'cut_stone': (0.93, 0.95, 1.0)}              # la piedra labrada sale del mismo atlas, algo mas fria

# ------------------------------------------------------------------ madera: laminas a lo ancho (u); la veta corre a lo largo de v
MADERA = (2.0, 4.0)
LAMINAS = [(0.375 * k, 0.375) for k in range(4)] + [(1.5, 0.25), (1.75, 0.25)]       # (u inicial, ancho): cuatro tablas y dos vigas
MAX_CARAS = 80           # un solido con mas caras es una pieza torneada (un fuste), no una piedra: textura continua
RANURA = 0.017           # una cara de tabla mas estrecha que esto es el interior de una ranura


def normal(m, f):
    P = [m['vertices'][i] for i in f]
    n = [0.0, 0.0, 0.0]
    for p, q in zip(P, P[1:] + P[:1]):
        n[0] += (p[1] - q[1]) * (p[2] + q[2]); n[1] += (p[2] - q[2]) * (p[0] + q[0]); n[2] += (p[0] - q[0]) * (p[1] + q[1])
    return n


def alma(m):
    """Marca un solido como relleno de las juntas: sus caras verticales son mas oscuras que la piedra."""
    m['tonos'] = [None if abs(n[1]) > 0.7 * math.hypot(*n) else (SOMBRA_JUNTA,) * 3 for n in (normal(m, f) for f in m['faces'])]
    return m


def trabar(m, tipo, k, corte, ancho=0.75):
    """Marca un solido que sigue en la pieza vecina. `corte(x, y, z)` da 0 o el plano de corte (un numero distinto por
    plano) en el que esta un vertice. tipo:
      'muro'     media piedra de un muro (la otra media es de la vecina);   'poste'  la parte central de esa piedra;
      'losa'     media losa o dovela de una piedra de largo `ancho`;        'corrida'  moldura que pasa de largo.
    Las dos partes deben llevar el mismo tipo y la misma k (la hilada): de ella sale el tono, y en las losas tambien la celda."""
    planos = [[corte(*m['vertices'][i]) for i in f] for f in m['faces']]
    m['traba'] = [(tipo, k, ancho, p[0] != 0 and len(set(p)) == 1) for p in planos]           # el ultimo: si es la testa que tapa la vecina
    return m


def extremos(x, eje=0):
    """Corte en los dos extremos de una pieza centrada de semilargo x."""
    return lambda *p: (p[eje] > x - 1e-6) - (p[eje] < 1e-6 - x)


def _tono(rng, claro, matiz):
    t, k = rng.uniform(claro, 1.0), rng.uniform(-matiz, matiz)
    return tuple(round(min(1.0, t * c), 3) for c in (1 + k, 1.0, 1 - k))


def vetear(m, eje, tabla):
    """UV de madera con v a lo largo de la veta (`eje`: 0 = x, 2 = z). tabla(x, y, z del centro de una cara) -> indice de tabla: cada una toma una
    lamina, de canto a canto, y se desplaza un numero entero de metros, para que los clavos caigan sobre las vigas."""
    m['uv'], m['tonos'] = [], []
    for f in m['faces']:
        P = [m['vertices'][i] for i in f]
        n = normal(m, f)
        k = max(range(3), key=lambda i: abs(n[i]))
        testa = [i for i in range(3) if i != k]
        u, v = testa if k == eje else (next(i for i in testa if i != eje), eje)
        rng = random.Random(f'tabla|{tabla(*(sum(p[i] for p in P) / len(P) for i in range(3)))}')
        a, b = min(p[u] for p in P), max(p[u] for p in P)
        parejas = [l for l in LAMINAS if abs(l[1] - (b - a)) < 0.1] or LAMINAS
        u0, ancho = rng.choice(parejas)
        dv, tono = rng.randrange(int(MADERA[1])), _tono(rng, 0.68, 0.05)
        if k != eje and b - a > 0.15:                  # de canto a canto de la lamina
            m['uv'].append([(round(u0 + (p[u] - a) / (b - a) * ancho, 6), round(p[v] + dv, 6)) for p in P])
        else:                                          # cantos y testas: del centro de la lamina, en metros
            m['uv'].append([(round(u0 + ancho / 2 + p[u] - (a + b) / 2, 6), round(p[v] + dv, 6)) for p in P])
        m['tonos'].append(tuple(round(c * SOMBRA_JUNTA, 3) for c in tono) if k != eje and b - a < RANURA else tono)
    return m


def _en_junta(m, piedra):
    """Indices de las caras que otra piedra tapa casi del todo a menos de HOLGURA: los cantos que solo se ven dentro de una junta."""
    grupos = {}
    for i, f in enumerate(m['faces']):
        P, n = [m['vertices'][j] for j in f], normal(m, f)
        L = math.hypot(*n) or 1.0
        n = [c / L for c in n]
        e = max(range(3), key=lambda k: round(abs(n[k]), 6))
        lo, hi = ([g(p[k] for p in P) for k in range(3)] for g in (min, max))
        caja_ = math.prod(hi[k] - lo[k] for k in range(3) if k != e)
        lleno = min(1.0, L / 2 * abs(n[e]) / caja_) if caja_ > 1e-9 else 0.0       # parte de su recuadro que ocupa la cara: un triangulo, la mitad
        grupos.setdefault((e, n[e] > 0), []).append((i, piedra[i], n, [sum(p[k] for p in P) / len(P) for k in range(3)], lo, hi, lleno))
    out = set()
    for (e, signo), caras in grupos.items():
        a, b = (k for k in range(3) if k != e)
        enfrente = grupos.get((e, not signo), [])
        for i, r, n, c, lo, hi, _ in caras:
            area, tapada = (hi[a] - lo[a]) * (hi[b] - lo[b]), 0.0
            for _, r2, n2, c2, lo2, hi2, lleno in enfrente:
                if (r2 != r and lo2[e] < hi[e] + HOLGURA and hi2[e] > lo[e] - HOLGURA and sum(p * q for p, q in zip(n, n2)) < -0.98
                        and 1e-3 < sum(p * (q - s) for p, q, s in zip(n, c2, c)) < HOLGURA):      # en contacto no hay junta
                    tapada += lleno * max(0.0, min(hi[a], hi2[a]) - max(lo[a], lo2[a])) * max(0.0, min(hi[b], hi2[b]) - max(lo[b], lo2[b]))
            if tapada > 0.8 * area > 0:
                out.add(i)
    return out


class _Uniones:
    def __init__(self, n):
        self.p = list(range(n))

    def raiz(self, i):
        while self.p[i] != i:
            self.p[i] = self.p[self.p[i]]
            i = self.p[i]
        return i

    def une(self, a, b):
        self.p[self.raiz(a)] = self.raiz(b)


def _paneles(m, caras, normales):
    """Agrupa las caras contiguas y casi coplanarias: el frente de una piedra puede venir partido en varios quads."""
    u, arista = _Uniones(len(caras)), {}
    for k, i in enumerate(caras):
        f = m['faces'][i]
        for a, b in zip(f, f[1:] + f[:1]):
            j = arista.setdefault((min(a, b), max(a, b)), k)
            if j != k and sum(p * q for p, q in zip(normales[i], normales[caras[j]])) > 0.97:
                u.une(k, j)
    out = {}
    for k, i in enumerate(caras):
        out.setdefault(u.raiz(k), []).append(i)
    return list(out.values())


def _normalizar(m, panel):
    """-> (ancho, alto, {cara: [(s, t) en 0..1]}) de un panel rectangular (o un solo quad, aunque este girado o sea una dovela), o None."""
    if len(panel) == 1 and len(m['faces'][panel[0]]) == 4:
        f, t = m['faces'][panel[0]], m['uv'][panel[0]]
        P = [m['vertices'][i] for i in f]
        L = [math.dist(P[i], P[(i + 1) % 4]) for i in range(4)]
        giro = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(t, t[1:] + t[:1])) > 0        # sentido de las UV
        if min(L) < 0.02:
            return None
        k0 = max(range(4), key=lambda i: (round((t[(i + 1) % 4][0] - t[i][0]) * (1 if giro else -1) / (math.dist(t[i], t[(i + 1) % 4]) or 1), 3), -i))
        esq = [(0, 0), (1, 0), (1, 1), (0, 1)] if giro else [(1, 0), (0, 0), (0, 1), (1, 1)]
        st = [None] * 4
        for i in range(4):
            st[(k0 + i) % 4] = esq[i]
        return (L[k0] + L[(k0 + 2) % 4]) / 2, (L[(k0 + 1) % 4] + L[(k0 + 3) % 4]) / 2, {panel[0]: st}
    T = [t for i in panel for t in m['uv'][i]]
    a0, a1, b0, b1 = min(t[0] for t in T), max(t[0] for t in T), min(t[1] for t in T), max(t[1] for t in T)
    area = sum(abs(sum(p[0] * q[1] - q[0] * p[1] for p, q in zip(u, u[1:] + u[:1]))) / 2 for u in (m['uv'][i] for i in panel))
    if (a1 - a0) * (b1 - b0) < 1e-6 or area < 0.96 * (a1 - a0) * (b1 - b0):
        return None
    real = sum(math.hypot(*normal(m, m['faces'][i])) / 2 for i in panel)
    if not 0.8 < real / area < 1.25:
        return None
    return a1 - a0, b1 - b0, {i: [((t[0] - a0) / (a1 - a0), (t[1] - b0) / (b1 - b0)) for t in m['uv'][i]] for i in panel}


def _sortear(celdas, humedo, rng, usadas, parte=None):
    """Una celda al azar: con musgo sobre todo donde hay humedad, y menos probable cuantas mas veces este ya en la pieza."""
    peso = {'seca': 1.0, 'musgo': 4.0 if humedo else 0.3, 'rota': 0.8}
    c = rng.choices(celdas, [peso[c['estado']] / 6 ** usadas.get((c['n'], parte), 0) for c in celdas])[0]
    usadas[c['n'], parte] = usadas.get((c['n'], parte), 0) + 1
    return c


def _elegir(w, h, humedo, rng, usadas):
    """-> (celda, girada) para una cara de w x h metros, o None si ninguna se le parece. Con `humedo` (al pie o mirando al cielo) son mas probables las de musgo; `usadas`
    cuenta las que ya hay en la pieza, para no poner gemelas juntas."""
    if min(w, h) < 0.07:
        return None
    girada = w < 0.16 and h > w
    if girada:
        w, h = h, w
    coste = lambda c: max(c['w'] / w, w / c['w']) * max(c['h'] / h, h / c['h'])
    mejor = min(map(coste, SUELTAS))
    if mejor > 1.75:
        return None
    vale = [c for c in SUELTAS if coste(c) < mejor * 1.12 and max(c['w'] / w, w / c['w'], c['h'] / h, h / c['h']) < 1.7]
    if not vale:
        return None
    return _sortear(vale, humedo, rng, usadas), girada


def _continuar(m, panel, n, marca, corte, humedo, azar, usadas):
    """UV de un panel de una piedra trabada -> ({cara: uv}, material) o None si no toca el corte. Todo se mide como lo ve quien mira la cara, asi que da igual
    como este girada cada pieza. `azar` y `usadas`, los de la pieza: en los muros cada mitad se elige por separado."""
    tipo, k, ancho, _ = marca
    V, punto = m['vertices'], lambda a, b: sum(p * q for p, q in zip(a, b))
    cruz = lambda a, b: [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    verts = {i for f in panel for i in m['faces'][f]}
    borde = verts & corte
    tumbado = abs(n[1]) > 0.7
    if tipo == 'poste':
        if tumbado:
            return None
        der = cruz((0, 1, 0), n)
    else:
        if not borde or m['traba'][panel[0]][3]:                       # no toca el corte, o es la testa: la que tapa la vecina
            return None
        if borde == verts:                                             # una moldura con un corte en cada extremo
            d = [max(V[i][c] for i in verts) - min(V[i][c] for i in verts) for c in range(3)]
        else:
            medio = lambda I: [sum(V[i][c] for i in I) / len(I) for c in range(3)]
            d = [a - b for a, b in zip(medio(verts - borde), medio(borde))]
        e = 0 if abs(d[0]) > abs(d[2]) else 2                          # el eje horizontal que cruza el corte
        der = [0.0, 0.0, 0.0]
        der[e] = 1.0
        if not tumbado:
            der = cruz((0, 1, 0), n)
    L = math.hypot(*der)
    der = [c / L for c in der]
    arriba = cruz(n, der)
    s, t = {i: punto(V[i], der) for i in verts}, {i: punto(V[i], arriba) for i in verts}
    t0, alto = min(t.values()), max(t.values()) - min(t.values())
    if alto < 1e-6:
        return None
    rng = random.Random(f'traba|{tipo}|{k}')
    if tipo == 'corrida':                                              # la textura da la vuelta justo cada modulo
        s0, dv = min(s[i] for i in borde), rng.random() * 2
        return {f: [((s[i] - s0) * 4 / 3, t[i] + dv) for i in m['faces'][f]] for f in panel}, None
    s0 = min(s.values()) if tipo == 'poste' else sum(s[i] for i in borde) / len(borde)
    largo = max(abs(x - s0) for x in s.values())
    a_la_derecha = sum(s.values()) / len(s) > s0
    if tipo == 'poste' or (tipo == 'muro' and not tumbado):
        c = _sortear(PASANTES, humedo, azar, usadas, 'centro' if tipo == 'poste' else a_la_derecha)
        izq, der_, media, ex = c['x'] - CENTRO / 2, c['x'] + CENTRO / 2, MEDIA, 1
    else:
        coste = lambda c: max(c['w'] / ancho, ancho / c['w']) * max(c['h'] / alto, alto / c['h'])
        mejor = min(map(coste, SUELTAS))
        c = rng.choice([c for c in SUELTAS if coste(c) < mejor * 1.05])
        izq = der_ = c['x']
        media, ex = c['w'] / 2, rng.choice((1, -1))
    if tipo == 'poste':
        u = lambda i: izq + (s[i] - s0) / largo * CENTRO
    else:
        inicio, sentido = (der_, 1) if a_la_derecha == (ex > 0) else (izq, -1)
        u = lambda i: inicio + sentido * abs(s[i] - s0) / largo * media
    return {f: [(u(i), c['y'] + ((t[i] - t0) / alto - 0.5) * c['h']) for i in m['faces'][f]] for f in panel}, 'sillar'


def variar(m, version=0):
    """Da a cada piedra (cada solido de la malla) su textura y su tono. Determinista; cada `version` hace otro reparto, que casa igual con las
    piezas vecinas."""
    V, u = m['vertices'], _Uniones(len(m['vertices']))
    for f in m['faces']:
        for i in f[1:]:
            u.une(i, f[0])
    raices = [u.raiz(f[0]) for f in m['faces']]
    junta = _en_junta(m, raices)
    limites = [(k, g(v[k] for v in V)) for k in (0, 2) for g in (min, max)]
    # el alma que llega al extremo de la pieza queda a la vista si no hay vecina: ahi no es una junta
    tonos = [None if t and mat != 'wood' and any(all(abs(V[i][k] - c) < 3e-3 for i in f) for k, c in limites) else t
             for f, t, mat in zip(m['faces'], m.get('tonos') or [None] * len(m['faces']), m['materials'])]
    normales = [(lambda n, L: [c / L for c in n])(n, math.hypot(*n) or 1.0) for n in (normal(m, f) for f in m['faces'])]
    traba = m.get('traba') or [None] * len(raices)
    uv, out, mats, piedras, usadas = [None] * len(raices), list(tonos), list(m['materials']), {}, {}
    for i, r in enumerate(raices):
        piedras.setdefault(r, []).append(i)
    for n, (r, caras) in enumerate(piedras.items()):
        rng = random.Random((f'v{version}|' if version else '') + f'{n}|' + ' '.join(f'{c:.2f}' for c in V[r]))
        du, dv, propio = rng.random() * 2, rng.random() * 2, _tono(rng, 0.72, 0.05)
        marca = traba[caras[0]]
        if marca:                                      # el mismo tono a los dos lados del corte
            propio = _tono(random.Random(f'tono|{marca[0].replace("poste", "muro")}|{marca[1]}'), 0.80, 0.03)
            corte = {j for i in caras if traba[i][3] for j in m['faces'][i]}
        libres = []
        for i in caras:
            if mats[i] == 'wood':
                uv[i], out[i] = m['uv'][i], tonos[i] or propio
            elif i in junta or tonos[i]:               # fondo o canto de una junta: argamasa
                b0, b1 = min(t[1] for t in m['uv'][i]), max(t[1] for t in m['uv'][i])
                y0, y1 = MORTERO[0] + 0.01, MORTERO[1] - 0.01
                uv[i] = [(a + du, y0 + (b - b0) / ((b1 - b0) or 1.0) * (y1 - y0)) for a, b in m['uv'][i]]
                out[i], mats[i] = tonos[i] or tuple(c * SOMBRA_JUNTA for c in propio), 'sillar'
            else:
                uv[i], out[i] = [(a + du, b + dv) for a, b in m['uv'][i]], propio
                if mats[i] in ('masonry_wall', 'cut_stone') and (marca or len(caras) <= MAX_CARAS):
                    libres.append(i)
        for panel in _paneles(m, libres, normales):
            humedo = min(V[j][1] for i in panel for j in m['faces'][i]) < 0.45 or normales[panel[0]][1] > 0.7
            sigue = marca and _continuar(m, panel, normales[panel[0]], marca, corte, humedo, rng, usadas)
            if sigue:
                for i, t in sigue[0].items():
                    uv[i], mats[i] = t, sigue[1] or mats[i]
                continue
            hallado = _normalizar(m, panel)
            c = hallado and _elegir(*hallado[:2], humedo, rng, usadas)
            if not c:
                continue
            c, girada = c
            ex, ey = rng.choice((1, -1)), 1 if c['estado'] == 'musgo' else rng.choice((1, -1))      # en espejo parece otra piedra; el musgo no se pone boca abajo
            for i, st in hallado[2].items():
                st = [(t, 1 - s) for s, t in st] if girada else st
                uv[i] = [(c['x'] + ex * (s - 0.5) * c['w'], c['y'] + ey * (t - 0.5) * c['h']) for s, t in st]
                out[i] = tuple(a * b for a, b in zip(propio, TINTE.get(mats[i], (1, 1, 1))))
                mats[i] = 'sillar'
    return {**{k: v for k, v in m.items() if k != 'traba'}, 'uv': [[(round(a, 6), round(b, 6)) for a, b in t] for t in uv], 'tonos': [tuple(round(c, 3) for c in t) for t in out], 'materials': mats}

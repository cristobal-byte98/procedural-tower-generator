"""Extrusores y utilidades de malla. Una malla es un dict: vertices, faces, uv, materials, perimeter y, si tiene varios solidos, parts."""
from __future__ import annotations

import math

from .motores import S


def volumen(m):
    """Volumen con signo: positivo si las normales miran hacia fuera."""
    V, vol = m['vertices'], 0.0
    for f in m['faces']:
        for k in range(1, len(f) - 1):
            a, b, c = V[f[0]], V[f[k]], V[f[k + 1]]
            vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
    return vol


def bounds(m):
    V = m['vertices']
    return [min(v[k] for v in V) for k in range(3)], [max(v[k] for v in V) for k in range(3)]


# ------------------------------------------------------------------ dominios 2D
def dominio(caras):
    """Dominio 2D a partir de quads CCW dados por sus esquinas (u, v). Los puntos iguales se sueldan."""
    D = S._Domain()
    for q in caras:
        D.face([D.vid(u, v) for u, v in q], 'cell')
    return D


def rejilla(xs, ys, inside):
    """Celdas de la rejilla global (xs, ys) cuyo centro cumple `inside`. Sin uniones en T por construccion."""
    return dominio([(x, y), (X, y), (X, Y), (x, Y)] for x, X in zip(xs, xs[1:]) for y, Y in zip(ys, ys[1:]) if inside((x + X) / 2, (y + Y) / 2))


def lineas(*groups):
    return sorted({round(v, 6) for g in groups for v in g})


def pasos(a, b, n):
    return [a + (b - a) * k / n for k in range(n + 1)]


# ------------------------------------------------------------------ extrusores
def extruir(D, frontf, backf, depth, material=None):
    """Extruye un dominio con el ensamblador del motor; invierte la orientacion si el mapeo la refleja.
    material: None (los del motor), un nombre, o una funcion (x, y, z del centro de la cara) -> nombre o None para dejar el del motor."""
    uv = S._uv(False, 0, 0, 1.0, depth)
    m = S._assemble(D, frontf, backf, False, uv, 0, 'u')
    if volumen(m) < 0:
        m = S._assemble(D, frontf, backf, True, uv, 0, 'u')
    if callable(material):
        centro = lambda f: [sum(m['vertices'][i][k] for i in f) / len(f) for k in range(3)]
        m['materials'] = [material(*centro(f)) or old for f, old in zip(m['faces'], m['materials'])]
    elif material:
        m['materials'] = [material] * len(m['faces'])
    return m


def elevation(xs, ys, inside, depth, material=None, trasera=None):
    """Perfil en alzado (x, y) extruido a lo largo de z en [-depth/2, depth/2] (+Z = exterior).
    trasera: funcion (x, y) -> (x, y) que deforma la cara interior (derrame de una saetera)."""
    atras = trasera or (lambda u, v: (u, v))
    return extruir(rejilla(xs, ys, inside), lambda u, v, e: (u, v, depth / 2), lambda u, v, e: (*atras(u, v), -depth / 2), depth, material)


def plan(xs, zs, inside, y0, y1, material=None):
    """Huella en planta (x, z) extruida en vertical de y0 a y1."""
    return extruir(rejilla(xs, [-z for z in reversed(zs)], lambda u, v: inside(u, -v)),
                   lambda u, v, e: (u, y1, -v), lambda u, v, e: (u, y0, -v), y1 - y0, material)


def prisma_z(caras, z0, z1, material='cut_stone'):
    """Dominio de quads en alzado (x, y) extruido de z0 a z1 (dovelas, arcos, placas)."""
    return extruir(dominio(caras), lambda u, v, e: (u, v, z1), lambda u, v, e: (u, v, z0), z1 - z0, material)


def prisma_x(caras, x0, x1, material='cut_stone'):
    """Dominio de quads en seccion (z, y) extruido de x0 a x1 (molduras, albardillas, mensulas)."""
    return extruir(dominio(caras), lambda u, v, e: (x1, v, u), lambda u, v, e: (x0, v, u), x1 - x0, material)


def caja(x0, x1, y0, y1, z0, z1, material='cut_stone'):
    """Caja dada por sus limites."""
    return box(x1 - x0, y1 - y0, z1 - z0, ((x0 + x1) / 2, y0, (z0 + z1) / 2), material)


def box(sx, sy, sz, at=(0.0, 0.0, 0.0), material=None):
    """Caja de tamano (sx, sy, sz) con el centro de su base en `at`."""
    return tronco((sx, sz), (sx, sz), sy, at, material)


def tronco(base, tapa, alto, at=(0.0, 0.0, 0.0), material=None, dz=0.0):
    """Tronco de piramide: rectangulo `base` (x, z) abajo y `tapa` arriba, desplazada dz. Sirve de remate, chaflan o campana de chimenea."""
    D = rejilla([-0.5, 0.5], [-0.5, 0.5], lambda u, v: True)
    m = extruir(D, lambda u, v, e: (u * tapa[0], alto, -v * tapa[1] + dz), lambda u, v, e: (u * base[0], 0.0, -v * base[1]), alto, material)
    # el dominio es unitario: las UV se rehacen en metros, proyectadas sobre el eje dominante de cada cara
    m['uv'] = [_uv_metros([m['vertices'][i] for i in f]) for f in m['faces']]
    return transform(m, at)


def _uv_metros(pts):
    ext = [max(p[k] for p in pts) - min(p[k] for p in pts) for k in range(3)]
    if ext[1] < 1e-9:
        return [(x, -z) for x, y, z in pts]
    return [(x if ext[0] >= ext[2] else z, y) for x, y, z in pts]


# ------------------------------------------------------------------ composicion
def transform(m, at=(0.0, 0.0, 0.0), yaw_deg=0.0):
    """Copia girada sobre Y (convencion Godot / three.js: yaw lleva +Z local a (sin, 0, cos)) y trasladada."""
    c, s = math.cos(math.radians(yaw_deg)), math.sin(math.radians(yaw_deg))
    out = dict(m)
    out['vertices'] = [[x * c + z * s + at[0], y + at[1], -x * s + z * c + at[2]] for x, y, z in m['vertices']]
    return out


def merge(*meshes):
    """Une varias piezas cerradas en una malla de varios componentes (cada parte sigue siendo estanca)."""
    out = dict(vertices=[], faces=[], uv=[], materials=[], perimeter=[], tonos=[], traba=[], parts=0)
    for m in meshes:
        o = len(out['vertices'])
        out['vertices'] += [list(v) for v in m['vertices']]
        out['faces'] += [[i + o for i in f] for f in m['faces']]
        out['uv'] += [[tuple(t) for t in u] for u in m['uv']]
        out['materials'] += list(m['materials'])
        for k in ('tonos', 'traba'):
            out[k] += m.get(k) or [None] * len(m['faces'])
        out['parts'] += m.get('parts', 1) or 1
    return out


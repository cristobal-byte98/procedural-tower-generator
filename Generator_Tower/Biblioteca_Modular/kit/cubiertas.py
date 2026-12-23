"""Bovedas, arcos, losas y techos."""
from __future__ import annotations

import math

from .aspecto import alma, extremos, trabar, vetear
from .malla import caja, elevation, lineas, merge, pasos, prisma_z, transform
from .medidas import M, PASO_TECHO, PASO_W, T, TECHO_TABLA, TECHO_VIGA
from .motores import S
from .silleria import ENRASE, FONDO, JUNTA, despiece

JUNTA_TABLA = 0.016      # ancho y fondo de la ranura entre tablas
LOSETA = (1.0, 0.75)     # largo y ancho de una losa del pavimento
DOVELAS = 13             # impar: hay una clave


# ------------------------------------------------------------------ bovedas y arcos
def _rosca(r0, r1, a0, a1, z0, z1, n):
    """Sector de anillo entre los angulos a0 y a1."""
    p = lambda r, a: (r * math.cos(a), r * math.sin(a))
    return prisma_z(([p(r0, a), p(r1, a), p(r1, b), p(r0, b)] for a, b in zip(pasos(a0, a1, n), pasos(a0, a1, n)[1:])), z0, z1)


def boveda_canon(span=M, depth=M, thickness=T / 2, detalle=True):
    """Boveda de canon semicircular de dovelas. Origen en el centro de la linea de arranque: colocar a y = H. El anillo apoya sobre la mitad interior de los muros.
    Si es mas honda que una dovela, las hiladas van a matajunta: en las pares cae media junta en cada extremo y en las impares la dovela sigue en la
    boveda vecina."""
    if not detalle:
        m = S.generate_arch(S.ArchSpec(span=span, rise=span / 2, depth=depth, thickness=thickness, segments=12))
        m['parts'] = 1
        return m
    r0, r1, z, j = span / 2, span / 2 + thickness, depth / 2, JUNTA / 2
    corrida = depth > 1.5 * LOSETA[0]
    zb = z - (ENRASE if corrida else FONDO)
    fin = FONDO / r0
    partes = [alma(_rosca(r0 + FONDO, r1 - FONDO, fin, math.pi - fin, -zb, zb, 2 * DOVELAS))]
    for k in range(DOVELAS):
        a = math.pi * k / DOVELAS + (j / r0 if k else 0)
        b = math.pi * (k + 1) / DOVELAS - (j / r0 if k < DOVELAS - 1 else 0)
        for p, q in despiece(-z, z, LOSETA[0], k % 2 == 1) if corrida else [(-z, z)]:
            pasa = corrida and k % 2 == 1
            d = _rosca(r0, r1, a, b, p + (j if corrida and not (pasa and p == -z) else 0.0), q - (j if corrida and not (pasa and q == z) else 0.0), 2)
            partes.append(trabar(d, 'losa', k, extremos(z, 2), LOSETA[0]) if pasa and (p == -z or q == z) else d)
    return merge(*partes)


def arco(span=M, depth=T, thickness=T / 2, detalle=True):
    """Arco fajon suelto (anillo de dovelas) para apoyar entre postes o sobre muros."""
    return boveda_canon(span, depth, thickness, detalle)


# ------------------------------------------------------------------ losas
def losa(size_x=M, size_z=M, thickness=T / 2, detalle=True):
    """Losa con la cara superior en y = 0, pavimentada con piezas a matajunta. En las hiladas impares, la losa del borde sigue en el modulo vecino."""
    x, z, j = size_x / 2, size_z / 2, JUNTA / 2
    if not detalle:
        return caja(-x, x, -thickness, 0, -z, z, 'masonry_wall')
    partes = [caja(-x, x, -thickness, -FONDO, -z, z, 'masonry_wall')]
    for k, (z0, z1) in enumerate(despiece(-z, z, LOSETA[1])):
        for x0, x1 in despiece(-x, x, LOSETA[0], k % 2 == 1):
            if k % 2 and (x0 == -x or x1 == x):
                partes.append(trabar(caja(x0 + (0 if x0 == -x else j), x1 - (0 if x1 == x else j), -FONDO, 0, z0 + j, z1 - j), 'losa', k, extremos(x), LOSETA[0]))
            else:
                partes.append(caja(x0 + j, x1 - j, -2 * FONDO, 0, z0 + j, z1 - j))
    return merge(*partes)


def losa_pasillo(size_x=M, size_z=M, thickness=T, detalle=True):
    """Suelo de pasillo: pasa bajo los dos muros laterales. A lo largo de X, cara superior en y = 0."""
    return losa(size_x, size_z, thickness, detalle)


def techo_pasillo(size_x=M, size_z=PASO_W, thickness=PASO_TECHO, detalle=True):
    """Techo de pasillo o de descanso: encajado entre los muros laterales, enrasado con su coronacion (colocar a y = H).
    Por debajo se ven losas atravesadas de muro a muro."""
    x, z, j = size_x / 2, size_z / 2, JUNTA / 2
    if not detalle:
        return caja(-x, x, -thickness, 0, -z, z, 'masonry_wall')
    return merge(caja(-x, x, -thickness + FONDO, 0, -z, z, 'masonry_wall'),
                 *(caja(x0 + j, x1 - j, -thickness, -thickness + 2 * FONDO, -z + j, z - j) for x0, x1 in despiece(-x, x, 0.5)))


def techo_vigas(size=M, beams=3, plank=TECHO_TABLA, beam_w=0.2, beam_h=TECHO_VIGA, tablas=8, detalle=True):
    """Entablado de madera con vigas debajo; cara superior en y = 0, vigas a lo largo de Z repartidas en el modulo.
    Las tablas cruzan las vigas y se separan con ranuras por las dos caras; media ranura en los bordes, asi que tilea."""
    s = size / 2
    ejes = [-s + size * (k + 0.5) / beams for k in range(beams)]
    vigas = [vetear(caja(x - beam_w / 2, x + beam_w / 2, -plank - beam_h, -plank, -s, s, 'wood'), 2, lambda *c, k=k: f'viga {k}') for k, x in enumerate(ejes)]
    if not detalle:
        return merge(caja(-s, s, -plank, 0, -s, s, 'wood'), *vigas)
    g = JUNTA_TABLA / 2
    juntas = [-s + size * k / tablas for k in range(tablas + 1)]
    xs = lineas([-s, s], [j + d for j in juntas for d in (-g, g) if abs(j + d) < s])
    ranura = lambda x: any(abs(x - j) < g for j in juntas)
    tablero = elevation(xs, [-plank, -plank + JUNTA_TABLA, -JUNTA_TABLA, 0.0], lambda x, y: -plank + JUNTA_TABLA < y < -JUNTA_TABLA or not ranura(x), size, 'wood')
    vetear(tablero, 2, lambda x, y, z: math.floor((x + s) / size * tablas))
    return merge(transform(tablero, yaw_deg=90), *vigas)

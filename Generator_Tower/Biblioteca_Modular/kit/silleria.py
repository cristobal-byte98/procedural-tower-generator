"""Silleria: piedras separadas por una junta con un alma por detras que la tapa. Las comparten muros, coronaciones, esquinas, bovedas y losas."""
from __future__ import annotations

from .aspecto import alma, trabar
from .malla import caja
from .medidas import T

JUNTA = 0.012            # separacion entre dos piedras
FONDO = 0.02             # profundidad de la junta: el alma queda retranqueada
ENRASE = 0.002           # lo que le falta al alma de un pilar para enrasar arriba y abajo con las piedras: dos caras en el mismo plano parpadean
HILADA = 0.75            # dos hiladas de muro, alta y baja. H = 4 pares: el despiece sigue igual en el piso de encima
HILADA_ALTA = 0.42
PIEDRA_MIN = 0.15        # lo minimo que mide una piedra


def hiladas(alto):
    """Alturas de las juntas horizontales de un muro, de 0 a `alto`."""
    out, k = [0.0], 0
    while True:
        y = (k // 2) * HILADA + (HILADA_ALTA if k % 2 == 0 else HILADA)
        if y > alto - PIEDRA_MIN + 1e-9:
            return [*out, alto]
        out.append(round(y, 6))
        k += 1


def despiece(a, b, largo, desfase=False):
    """Reparte [a, b] en piedras de largo ~`largo` -> [(x0, x1)]. desfase = True: hilada a matajunta, con media piedra en cada extremo."""
    n = max(1, round((b - a) / largo))
    p = (b - a) / n
    cortes = [a, *(a + p * (k + 0.5) for k in range(n)), b] if desfase else [a + p * k for k in range(n + 1)]
    return list(zip(cortes, cortes[1:]))


def fuste(x, cortes, z0, z1, material='cut_stone'):
    """Pilar de sillares apilados (|x| <= x) con las juntas en `cortes` (alturas, extremos incluidos), y su alma."""
    y0, y1 = cortes[0], cortes[-1]
    out = [alma(caja(-x + FONDO, x - FONDO, y0 + ENRASE, y1 - ENRASE, z0 + FONDO, z1 - FONDO, material))]
    for a, b in zip(cortes, cortes[1:]):
        out.append(caja(-x, x, a + (JUNTA / 2 if a > y0 else 0), b - (JUNTA / 2 if b < y1 else 0), z0, z1, material))
    return out


def pilar(alto, size=T, material='masonry_wall'):
    """Poste de seccion cuadrada con las hiladas del muro. En las pares lleva una piedra suya; en las impares pasa de lado a lado la del muro, y asi
    queda trabado con los dos vecinos."""
    x, j, ys = size / 2, JUNTA / 2, hiladas(alto)
    out = [alma(caja(-x + FONDO, x - FONDO, 0.0, alto, -x + FONDO, x - FONDO, material))]
    for k, (a, b) in enumerate(zip(ys, ys[1:])):
        piedra = caja(-x, x, a + j, b - j, -x, x, material)
        out.append(trabar(piedra, 'poste', k, lambda *p: 0) if k % 2 else piedra)
    return out

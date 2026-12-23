"""Guarnicion de un vano: silleria que lo enmarca por la cara +Z del muro.

  arco     dovelas de juntas radiales y una clave centrada. Intrados y extrados son arcos concentricos: el ancho es el mismo en todo el arco.
  jambas   sillares sobre un plinto (puertas) o sobre el alfeizar (ventanas), rematados por una imposta en la linea de arranque.
  dintel   un solo bloque, en los vanos rectos.

Cada sillar es un solido cerrado, separado de los demas por una junta.
"""
from __future__ import annotations

import math

from .malla import merge, prisma_z
from .medidas import H, T, TECHO_H
from .silleria import JUNTA

HUECO = 0.02             # retranqueo respecto al canto del vano: evita caras coplanares con la jamba
ANCHO, ANCHO_MIN = 0.16, 0.08
VUELO = 0.06             # lo que sobresalen dovelas y jambas de la cara del muro
RESALTE = 0.025          # lo que sobresalen de mas la clave, las impostas, los plintos y el alfeizar
EMPOTRE = 0.03           # lo que entra en el muro: mas que el relieve de la piedra (0,012)
DOVELA, SILLAR = 0.30, 0.42                 # largo aproximado de una dovela y alto de un sillar de jamba
IMPOSTA_H, PLINTO_H, ALFEIZAR_H = 0.11, 0.20, 0.12
ALA = 0.035              # lo que imposta, plinto y alfeizar ensanchan la jamba
TECHO = H - TECHO_H      # la guarnicion acaba bajo las vigas: al otro lado del muro puede haber una sala
FLECHA = {'romanesque': 1.0, 'ojival': 1.732, 'lancet': 2.2}   # flecha / semiancho de cada arco, las de structure_engine._aperture


class Arco:
    """Medio arco derecho del vano: centro (-c, arranque), radio r, del angulo 0 a la clave. Con c = 0 es un medio punto."""

    def __init__(self, vano):
        a, f = vano.width / 2, FLECHA[vano.profile]
        self.arranque = vano.y + vano.height - a * f
        self.c = a * (f * f - 1) / 2
        self.r = self.c + a

    def clave(self, r):
        """Angulo en el que el arco concentrico de radio r llega al eje."""
        return math.acos(self.c / r)

    def punto(self, r, ang):
        return r * math.cos(ang) - self.c, self.arranque + r * math.sin(ang)

    def ancho_max(self):
        """Ancho con el que el extrados toca TECHO en el eje."""
        return math.hypot(TECHO - self.arranque, self.c) - self.r - HUECO


def ancho(vano):
    """Ancho de la guarnicion: ANCHO o, si el vano es muy alto, el que quepa bajo TECHO. Siempre el mismo en todo el contorno."""
    libre = Arco(vano).ancho_max() if vano.profile in FLECHA else TECHO - vano.y - vano.height - HUECO
    if libre < ANCHO_MIN:
        raise ValueError(f'el vano llega a {vano.y + vano.height:.2f} m: no deja sitio a la guarnicion bajo las vigas ({TECHO:.2f} m)')
    return min(ANCHO, libre)


def _sillar(dentro, fuera, resalte=0.0):
    """Bloque entre dos polilineas de igual numero de puntos."""
    return prisma_z(([a, b, B, A] for a, A, b, B in zip(dentro, dentro[1:], fuera, fuera[1:])), T / 2 - EMPOTRE, T / 2 + VUELO + resalte)


def _bloque(x0, x1, y0, y1, resalte=0.0):
    return _sillar([(x0, y0), (x0, y1)], [(x1, y0), (x1, y1)], resalte)


def _espejo(pts):
    return [(-x, y) for x, y in pts]


def _dovelas(arco, w):
    r0, r1 = arco.r + HUECO, arco.r + HUECO + w
    fin = arco.clave(r0)
    n = max(2, round(r0 * fin / DOVELA - 0.5))
    paso, j = fin / (n + 0.5), JUNTA / 2 / r0        # la clave ocupa medio paso a cada lado del eje
    tira = lambda r, a, b, k=2: [arco.punto(r, a + (b - a) * i / k) for i in range(k + 1)]
    out = []
    for i in range(n):
        a, b = i * paso + j, (i + 1) * paso - j
        d, f = tira(r0, a, b), tira(r1, a, b)
        out += [_sillar(d, f), _sillar(_espejo(d), _espejo(f))]
    a = n * paso + j
    d, f = tira(r0, a, fin), tira(r1, a, arco.clave(r1))
    d[-1], f[-1] = (0.0, d[-1][1]), (0.0, f[-1][1])
    out.append(_sillar(d + _espejo(d[-2::-1]), f + _espejo(f[-2::-1]), RESALTE))
    return out


def _jambas(x0, x1, y0, y1, plinto, imposta):
    """Sillares de las dos jambas, de y0 a y1."""
    tramos = []
    if plinto:
        tramos.append((y0, min(PLINTO_H, (y1 - y0) / 3), True))
    base = y0 + (tramos[0][1] if tramos else 0.0)
    tope = y1 - (IMPOSTA_H if imposta else 0.0)
    n = max(1, round((tope - base) / SILLAR))
    tramos += [(base + (tope - base) * k / n, (tope - base) / n, False) for k in range(n)]
    if imposta:
        tramos.append((tope, IMPOSTA_H, True))
    out = []
    for y, alto, ancha in tramos:
        a, b = y + (JUNTA / 2 if y > y0 else 0.0), y + alto - JUNTA / 2
        fuera, resalte = (x1 + ALA, RESALTE) if ancha else (x1, 0.0)
        out += [_bloque(x0, fuera, a, b, resalte), _bloque(-fuera, -x0, a, b, resalte)]
    return out


def guarnicion(vano):
    """Malla de la guarnicion de un vano centrado (u = 0)."""
    w, puerta = ancho(vano), vano.y == 0
    x0 = vano.width / 2 + HUECO
    x1 = x0 + w
    partes = []
    pie = vano.y - (0.0 if puerta else HUECO)
    if not puerta:
        partes.append(_bloque(-x1 - ALA, x1 + ALA, pie - ALFEIZAR_H, pie - JUNTA / 2, RESALTE))
    if vano.profile in FLECHA:
        arco = Arco(vano)
        partes += _jambas(x0, x1, pie, arco.arranque, puerta, True) + _dovelas(arco, w)
    else:
        alto = vano.y + vano.height + HUECO
        partes += _jambas(x0, x1, pie, alto, puerta, False)
        partes.append(_bloque(-x1 - ALA, x1 + ALA, alto + JUNTA / 2, alto + w, RESALTE))
    return merge(*partes)


def saliente(vano, cara=1):
    """Caja (min, max) de lo que la guarnicion sobresale del muro, para el catalogo. cara = 1 exterior, -1 interior."""
    V = guarnicion(vano)['vertices']
    z0, z1 = sorted((cara * T / 2, cara * max(v[2] for v in V)))
    return (min(v[0] for v in V), min(v[1] for v in V), z0), (max(v[0] for v in V), max(v[1] for v in V), z1)

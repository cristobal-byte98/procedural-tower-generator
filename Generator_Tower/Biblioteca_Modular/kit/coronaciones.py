"""Coronaciones: almenas, parapeto y cornisa sobre mensulas, con sus piezas de esquina.

Todo lo que vuela lo hace hacia el exterior (+Z); la cara interior queda enrasada con el muro, asi que dos tramos no se cruzan en un rincon.
Las piezas de esquina sustituyen a un poste y miran hacia +Z y -X (como esquina_L): `salas.coronar()` las gira en cada esquina.
"""
from __future__ import annotations

import math

from .aspecto import alma, extremos, trabar
from .malla import box, caja, elevation, lineas, merge, plan, prisma_x, prisma_z, transform, tronco
from .medidas import H, M, MERLON_H, MERLON_W, T
from .paramento import paramento
from .silleria import FONDO, JUNTA, pilar

Z = T / 2                # cara exterior del muro
EMPOTRE = 0.03
CORDON_H, CORDON_VUELO = 0.12, 0.06      # moldura corrida a la altura del adarve
ALBARDILLA_H, ALBARDILLA_VUELO = 0.18, 0.05
PINACULO_H = 0.30        # remate del poste, por encima de las albardillas
LOSA_H = 0.20            # losa volada de la cornisa
VUELO = 0.45             # vuelo de la losa de la cornisa
VUELO_ARCO = 0.40        # vuelo de mensulas y arquillos
PASO = M / 4             # una mensula cada PASO
MENSULA_W = 0.25
ARQUILLO_R = (PASO - MENSULA_W) / 2
ARQUILLO_H = ARQUILLO_R + 0.08


def _pasa(m, x, k=0):
    """Moldura que sigue en las piezas vecinas: se corta en |x|."""
    return trabar(m, 'corrida', k, extremos(x))


def _dobla(m, k=0):
    """Lo mismo para la que dobla la esquina: llega por +X a la cara exterior +Z y por -Z a la cara -X."""
    return trabar(m, 'corrida', k, lambda a, b, c: 1 if a > Z - 1e-6 else -1 if c < 1e-6 - Z else 0)


# ------------------------------------------------------------------ almenas
def _cordon(x0, x1, y):
    """Moldura con goteron que acaba a la altura y."""
    return prisma_x([[(Z - EMPOTRE, y - CORDON_H), (Z + CORDON_VUELO, y - CORDON_H), (Z + CORDON_VUELO, y), (Z - EMPOTRE, y)]], x0, x1)


def _albardilla(x0, x1, y):
    """Tapa a dos aguas con vuelo exterior."""
    fuera, tapa = Z + ALBARDILLA_VUELO, 0.05
    return prisma_x([[(-Z, y), (fuera, y), (fuera, y + 0.06), (-Z, y + 0.06)],
                     [(-Z, y + 0.06), (fuera, y + 0.06), (tapa, y + ALBARDILLA_H), (-tapa, y + ALBARDILLA_H)]], x0, x1)


def _alfeizar(x0, x1, y):
    """Fondo de una tronera, inclinado hacia fuera para verter el agua."""
    fuera = Z + ALBARDILLA_VUELO
    return prisma_x([[(-Z, y), (fuera, y), (fuera, y + 0.04), (-Z, y + 0.10)]], x0, x1)


def _merlon(a, b, y, alto, junta_a, junta_b):
    """Merlon de dos hiladas a matajunta y albardilla. junta_a / junta_b: ese extremo es la junta con otra pieza (medio merlon)."""
    h, j = (alto - ALBARDILLA_H) / 2, JUNTA / 2
    ha, hb = a if junta_a else a + FONDO, b if junta_b else b - FONDO
    y1, y2 = y + h, y + 2 * h
    piedras = [(a, b)]
    # la segunda hilada se parte en el eje del merlon, que en un medio merlon es la junta con la pieza vecina
    if junta_a:
        piedras2 = [(a + j, b)]
    elif junta_b:
        piedras2 = [(a, b - j)]
    else:
        c = (a + b) / 2
        piedras2 = [(a, c - j), (c + j, b)]
    junta = a if junta_a else b if junta_b else None
    sigue = lambda m, tipo, ancho: m if junta is None else trabar(m, tipo, 1, lambda x, y, z: int(abs(x - junta) < 1e-6), ancho)
    out = [sigue(caja(p, q, y, y1 - j, -Z, Z), 'muro', 2 * (b - a)) for p, q in piedras] + [caja(p, q, y1 + j, y2 - JUNTA, -Z, Z) for p, q in piedras2]
    out.append(alma(caja(ha, hb, y1 - FONDO, y2 + FONDO, -Z + FONDO, Z - FONDO)))
    out.append(sigue(_albardilla(a - (0 if junta_a else 0.03), b + (0 if junta_b else 0.03), y2), 'losa', 2 * (b - a)))
    return out


def muro_almenado(length=M, height=H, merlon_h=MERLON_H, merlon_w=MERLON_W, detalle=True):
    """Muro con almenas de silleria. Periodo 2 * merlon_w, media almena en cada extremo: varias piezas seguidas y un poste_almenado
    en la esquina cierran almenas completas."""
    period = 2 * merlon_w
    n = round(length / period)
    if n < 1 or abs(n * period - length) > 1e-6:
        raise ValueError('el largo debe ser multiplo de 2 * merlon_w')
    cuts = [-length / 2, *(-length / 2 + merlon_w / 2 + k * merlon_w for k in range(2 * n)), length / 2]
    tramos = list(zip(cuts, cuts[1:]))
    if not detalle:
        return elevation(lineas(cuts), [0, height, height + merlon_h], lambda x, y: y < height or any(a < x < b for a, b in tramos[::2]), T)
    partes = [paramento(length, height), _pasa(_cordon(-length / 2, length / 2, height), length / 2)]
    for k, (a, b) in enumerate(tramos):
        partes += [_alfeizar(a, b, height)] if k % 2 else _merlon(a, b, height, merlon_h, k == 0, k == 2 * n)
    return merge(*partes)


def salientes_almenado(height=H, length=M):
    x = length / 2
    return (((-x, height - CORDON_H, Z), (x, height, Z + CORDON_VUELO)), ((-x, height, Z), (x, height + MERLON_H, Z + ALBARDILLA_VUELO)))


def _en_L(vuelo, y0, y1, dentro=EMPOTRE):
    """Banda en L por las dos caras exteriores (+Z y -X) de un poste."""
    f = Z + vuelo
    return plan([-f, -Z + dentro, Z], [-Z, Z - dentro, f], lambda x, z: x < -Z + dentro or z > Z - dentro, y0, y1, 'cut_stone')


def _caja_en_L(vuelo, y0, y1):
    f = Z + vuelo
    return ((-f, y0, -Z), (-Z, y1, f)), ((-Z, y0, Z), (Z, y1, f))


def poste_almenado(height=H + MERLON_H + PINACULO_H, detalle=True):
    """Esquina de una coronacion almenada: sigue el cordon por las dos caras exteriores y acaba en un pinaculo por encima de las almenas."""
    cuerpo = height - PINACULO_H
    adarve = cuerpo - MERLON_H
    medio = adarve + (MERLON_H - ALBARDILLA_H) / 2             # la hilada de los merlones
    if not detalle:
        return box(T, height, T)
    j, f = JUNTA / 2, Z - FONDO
    return merge(*pilar(adarve), _dobla(_en_L(CORDON_VUELO, adarve - CORDON_H, adarve)),
                 trabar(caja(-Z, Z, adarve, medio - j, -Z, Z), 'poste', 1, lambda *p: 0), caja(-Z, Z, medio + j, cuerpo - JUNTA, -Z, Z), caja(-f, f, medio - FONDO, cuerpo + FONDO, -f, f),
                 box(T + 0.1, 0.07, T + 0.1, (0, cuerpo, 0), 'cut_stone'), tronco((T + 0.02, T + 0.02), (0.1, 0.1), PINACULO_H - 0.07, (0, cuerpo + 0.07, 0), 'cut_stone'))


def salientes_poste_almenado(height=H + MERLON_H + PINACULO_H):
    cuerpo, f = height - PINACULO_H, Z + 0.05
    return (*_caja_en_L(CORDON_VUELO, cuerpo - MERLON_H - CORDON_H, cuerpo - MERLON_H), ((-f, cuerpo, -f), (f, height, f)))


# ------------------------------------------------------------------ cornisa sobre mensulas
def _mensula(x, tope, vuelo=VUELO_ARCO, z0=Z, lobulos=3, n=4):
    """Mensula de tres lobulos convexos que crecen hacia fuera, bajo un taco recto. Centrada en x, con la cara superior en `tope`."""
    w, taco = vuelo / lobulos, 0.12
    pie = tope - taco - lobulos * w
    perfil = [(z0 + w * (k + i / n), pie + w * (k + 1 - math.sqrt(1 - (i / n) ** 2))) for k in range(lobulos) for i in range(n)] + [(z0 + vuelo, tope - taco)]
    return prisma_x([[a, b, (b[0], tope), (a[0], tope)] for a, b in zip(perfil, perfil[1:])], x - MENSULA_W / 2, x + MENSULA_W / 2)


MENSULA_H = 0.12 + VUELO_ARCO


def _arquillos(x0, x1, ejes, y, n=8):
    """Faja calada por medios puntos de radio ARQUILLO_R centrados en `ejes`, de y hacia arriba; se recorta en [x0, x1], que deben caer en un eje o en macizo."""
    tope = y + ARQUILLO_H
    puntos = {round(x0, 6): None, round(x1, 6): None}
    for c in ejes:
        for i in range(n + 1):
            x = round(c - ARQUILLO_R * math.cos(math.pi * i / n), 6)
            if x0 - 1e-6 <= x <= x1 + 1e-6:
                puntos[x] = None
    xs = sorted(puntos)
    def intrados(x):
        d = min((abs(x - c) for c in ejes), default=9)
        return y + math.sqrt(max(0.0, ARQUILLO_R ** 2 - d * d)) if d < ARQUILLO_R - 1e-5 else y
    return prisma_z([[(a, intrados(a)), (b, intrados(b)), (b, tope), (a, tope)] for a, b in zip(xs, xs[1:])], Z - EMPOTRE, Z + VUELO_ARCO)


def muro_cornisa(length=M, height=H, detalle=True):
    """Muro con una losa volada sobre arquillos y mensulas (voladizo de un piso o un adarve). Medio arquillo en cada extremo: tilea."""
    n = round(length / PASO)
    if n < 1 or abs(n * PASO - length) > 1e-6:
        raise ValueError('el largo debe ser multiplo de M/4')
    x, losa = length / 2, height - LOSA_H
    arranque = losa - ARQUILLO_H
    partes = [paramento(length, height) if detalle else box(length, height, T, material='masonry_wall'), _pasa(caja(-x, x, losa, height, Z, Z + VUELO), x, 1)]
    if detalle:
        partes.append(_pasa(_arquillos(-x, x, [-x + PASO * k for k in range(n + 1)], arranque), x, 2))
        partes += [_mensula(-x + PASO * (k + 0.5), arranque) for k in range(n)]
    return merge(*partes)


def poste_cornisa(height=H, detalle=True):
    """Esquina de una cornisa: poste con la losa y los arquillos doblando la esquina y una mensula en diagonal."""
    losa = height - LOSA_H
    arranque, f = losa - ARQUILLO_H, Z + VUELO
    partes = [*(pilar(height) if detalle else [box(T, height, T, material='cut_stone')]), _dobla(plan([-f, -Z, Z], [-Z, Z, f], lambda x, z: x < -Z or z > Z, losa, height, 'cut_stone'), 1)]
    if detalle:
        cara = merge(_pasa(_arquillos(-Z, Z, [Z], arranque), Z, 2), _mensula(Z - PASO / 2, arranque))
        reflejo = transform(merge(_pasa(_arquillos(-Z, Z, [-Z], arranque), Z, 2), _mensula(PASO / 2 - Z, arranque)), yaw_deg=-90)
        g = Z + VUELO_ARCO
        partes += [cara, reflejo, caja(-g, -Z, arranque, losa, Z, g)]
        d = math.hypot(Z, Z)
        partes.append(transform(_mensula(0.0, arranque, vuelo=0.44, z0=d), yaw_deg=-45))
    return merge(*partes)


SALIENTES_POSTE_CORNISA = (*_caja_en_L(VUELO_ARCO, H - LOSA_H - ARQUILLO_H - 0.12 - 0.44, H), *_caja_en_L(VUELO, H - LOSA_H, H))

"""Escaleras exteriores (macizas o sobre arco) y tramos cerrados de las cajas de escalera."""
from __future__ import annotations

import math

from .malla import caja, dominio, extruir, merge, prisma_z, transform
from .medidas import M, PASO_TECHO, PASO_W, STAIR_W, STEP_RISER, STEP_TREAD, T, TRAMO_N, TRAMO_RISER
from .motores import S

HUELLA_H, BOCEL = 0.05, 0.03   # losa de cada huella y lo que vuela sobre la contrahuella
ARCO_SUB = 4         # columnas por peldano bajo un arco
PIEDRA_MIN = 0.12   # piedra minima entre el intrados y un peldano


def _huellas(n, dx, dy, width):
    """Losa de piedra de cada peldano, con bocel; la primera no vuela para no salirse de la caja."""
    return [caja(i * dx - (BOCEL if i else 0), (i + 1) * dx, (i + 1) * dy - HUELLA_H, (i + 1) * dy, -width / 2, width / 2) for i in range(n)]


def _perfil(n, dx, dy, under, baja=0.0, sub=1):
    """Perfil de la escalera, con los peldanos `baja` metros por debajo para dejar sitio a las huellas. `sub` columnas por peldano, para que el
    intrados salga curvo; la primera lleva un quad + un triangulo recto, que toma la altura del peldano anterior. Conforme por construccion."""
    if any(under(i * dx) > i * dy - PIEDRA_MIN + 1e-9 for i in range(1, n + 1)):
        raise ValueError('el intrados corta los peldanos (grosor < 0,12 m)')
    caras = []
    for i in range(n):
        y, top = i * dy - baja, (i + 1) * dy - baja
        for k in range(sub):
            x, X = (i + k / sub) * dx, (i + (k + 1) / sub) * dx
            b, B = under(x), under(X)
            if k == 0 and y - b > 1e-6:
                caras += [[(x, b), (X, B), (X, top), (x, y)], [(x, y), (X, top), (x, top)]]
            else:
                caras.append([(x, b), (X, B), (X, top), (x, top)])
    return dominio(caras)


def arco_bajo_escalera(n, dx, dy, start=0.1875, end=0.9375, sub=ARCO_SUB):
    """Arco rebajado (semielipse) con la mayor flecha que deja PIEDRA_MIN en cada linea de peldano -> (intrados(x), flecha).
    Los arranques caen en una columna del perfil, asi que la curva no se corta."""
    a, b = (round(n * sub * t) * dx / sub for t in (start, end))
    c, r = (a + b) / 2, (b - a) / 2
    shape = lambda x: math.sqrt(max(0.0, 1 - ((x - c) / r) ** 2))
    rise = min((i * dy - PIEDRA_MIN) / shape(i * dx) for i in range(1, n + 1) if shape(i * dx) > 1e-6)
    rise = math.floor(rise * 0.98 / 0.05) * 0.05
    return lambda x: rise * shape(x), rise


def escalera(steps=16, under='solid', width=STAIR_W, riser=STEP_RISER, tread=STEP_TREAD, detalle=True):
    """Tramo recto subiendo hacia +X. under: 'solid' (macizo hasta el suelo) | 'arch' (arco bajo el tramo, deja paso).
    Origen en el centro de la huella; la huella mide steps * tread x width."""
    if under not in ('solid', 'arch'):
        raise ValueError('under debe ser solid o arch')
    f = arco_bajo_escalera(steps, tread, riser)[0] if under == 'arch' else lambda x: 0.0
    m = extruir(_perfil(steps, tread, riser, f, HUELLA_H if detalle else 0.0, ARCO_SUB if under == 'arch' and detalle else 1), lambda u, v, e: (u, v, width / 2), lambda u, v, e: (u, v, -width / 2), width)
    if detalle:
        m = merge(m, *_huellas(steps, tread, riser, width))
    return transform(m, (-steps * tread / 2, 0, 0))


def tramo(count=TRAMO_N, tread=M / TRAMO_N, riser=TRAMO_RISER, width=PASO_W, thickness=T, detalle=True):
    """Tramo de escalera cerrada: losa escalonada que sube hacia +X. Origen al pie del tramo, a la altura del suelo del que arranca."""
    m = S.generate_stair(S.StairSpec(count=count, tread=tread, riser=riser, width=width, thickness=thickness))
    m['parts'] = 1
    if not detalle:
        return m
    # el mismo perfil del motor con los peldanos HUELLA_H mas abajo, y las huellas encima
    caras = []
    for i in range(count):
        x, X, y = i * tread, (i + 1) * tread, (i + 1) * riser
        medio = y - riser - HUELLA_H
        caras += [[(x, y - thickness), (X, y - thickness), (X, y - thickness + riser), (x, medio)],
                  [(x, medio), (X, y - thickness + riser), (X, y - HUELLA_H), (x, y - HUELLA_H)]]
    return merge(prisma_z(caras, -width / 2, width / 2, 'masonry_wall'), *_huellas(count, tread, riser, width))


def techo_tramo(count=TRAMO_N, tread=M / TRAMO_N, riser=TRAMO_RISER, width=PASO_W, thickness=PASO_TECHO):
    """Techo escalonado sobre un tramo: misma pendiente que el tramo, colocado H mas arriba."""
    return tramo(count, tread, riser, width, thickness, detalle=False)

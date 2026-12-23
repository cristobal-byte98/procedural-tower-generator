"""Colocacion de piezas en la rejilla. Una colocacion es {pieza, pos: [x, y, z], yaw en grados, params y version opcionales}.

Reglas de encaje (lamina "Basic Building Instructions For Interiors"):
  - Los interiores miden multiplos de M; los muros van entre postes 1x (T x T) en las esquinas.
  - Dos salas vecinas comparten un muro: paso entre ejes = n * M + T.
  - Para centrar una chimenea o ventana (largo M) en un lado de numero par de modulos se usan dos medios muros (M/2).
"""
from __future__ import annotations

import math

from .catalogo import CATALOGO
from .medidas import H, M, T, TRAMO_SUBE

def version_en(pos, versiones):
    """Que version de una pieza va en un sitio del mundo. Solo depende de la posicion: el mismo castillo sale siempre igual y dos modulos seguidos nunca
    llevan la misma (estan a M o a M/2: avanza dos o uno, y hay tres)."""
    return sum(math.floor(c / (M / 2) + 0.01) for c in pos) % versiones


def con_version(pl):
    v = version_en(pl['pos'], CATALOGO[pl['pieza']].versiones)
    return {**pl, 'version': v} if v else pl


LADOS = {   # normal exterior (x, z), yaw que lleva +Z local a esa normal
    'N': ((0, -1), 180.0), 'S': ((0, 1), 0.0), 'O': ((-1, 0), -90.0), 'E': ((1, 0), 90.0),
}


def _girar(x, z, yaw):
    c, s = math.cos(math.radians(yaw)), math.sin(math.radians(yaw))
    return x * c + z * s, -x * s + z * c


def _run(n, feature):
    """Piezas de un lado de n modulos. Con un elemento centrado: n impar -> en el modulo central; n par -> medios muros a cada lado (4'6" + 9' + 4'6")."""
    if not feature:
        return ['muro_M'] * n
    side = ['muro_M'] * ((n - 1) // 2) + ['muro_M2'] * (n % 2 == 0)
    return side + [feature] + side[::-1]


def sala(nx, nz, lados=None, origen=(0.0, 0.0, 0.0), suelo=True, techo='techo_vigas', columnas=False, omitir=()):
    """Coloca una sala de nx x nz modulos interiores (x en [0, nx M], z en [0, nz M] desde `origen`).
    lados: {'N'|'S'|'E'|'O': id de pieza centrada en ese lado}. omitir: lados que comparte con otra sala ya colocada (sin muro ni postes propios)."""
    lados = lados or {}
    W, D, h = nx * M, nz * M, T / 2
    eje = {'N': -h, 'S': D + h, 'O': -h, 'E': W + h}    # linea central de cada muro: z en N y S, x en O y E
    piezas = [('poste', eje[b], 0, eje[a], 0.0) for a in 'NS' for b in 'OE' if a not in omitir and b not in omitir]   # el poste de un lado compartido lo pone la sala vecina
    for lado, (_, yaw) in LADOS.items():
        if lado in omitir:
            continue
        s = 0.0
        for pid in _run(nx if lado in 'NS' else nz, lados.get(lado)):
            L = CATALOGO[pid].caja[0]
            c = s + L / 2
            piezas.append((pid, c, 0, eje[lado], yaw) if lado in 'NS' else (pid, eje[lado], 0, c, yaw))
            s += L
    for i in range(nx):
        for j in range(nz):
            cx, cz = (i + 0.5) * M, (j + 0.5) * M
            if suelo: piezas.append(('losa_M', cx, 0, cz, 0.0))
            if techo: piezas.append((techo, cx, H, cz, 0.0))
    if columnas:
        piezas += [('columna_sala' if techo else 'columna', i * M, 0, j * M, 0.0) for i in range(1, nx) for j in range(1, nz)]
    return _colocar(piezas, origen, 0.0)


CORONAS = {'almenas': ('almenas_M', 'poste_almenado'), 'parapeto': ('parapeto_M', 'poste_parapeto'), 'cornisa': ('cornisa_M', 'poste_cornisa')}
GIRO_ESQUINA = {('S', 'O'): 0.0, ('S', 'E'): 90.0, ('N', 'E'): 180.0, ('N', 'O'): -90.0}     # las esquinas de coronacion miran a +Z y -X


def coronar(nx, nz, tipo='almenas', origen=(0.0, 0.0, 0.0)):
    """Anillo de coronacion sobre los muros de una sala de nx x nz modulos: 'almenas' (muro de altura H y almenas), 'parapeto' (1 m y almenas) o 'cornisa'.
    `origen` es el de la sala, a la altura a la que se apoya."""
    tramo, esquina = CORONAS[tipo]
    W, D, h = nx * M, nz * M, T / 2
    eje = {'N': -h, 'S': D + h, 'O': -h, 'E': W + h}
    piezas = [(esquina, eje[b], 0, eje[a], giro) for (a, b), giro in GIRO_ESQUINA.items()]
    for lado, (_, yaw) in LADOS.items():
        for k in range(nx if lado in 'NS' else nz):
            c = (k + 0.5) * M
            piezas.append((tramo, c, 0, eje[lado], yaw) if lado in 'NS' else (tramo, eje[lado], 0, c, yaw))
    return _colocar(piezas, origen, 0.0)


def pasillo(medios, origen=(0.0, 0.0, 0.0), yaw=0.0):
    """Pasillo recto de `medios` medios modulos a lo largo de +X local, desde `origen` (centro de la boca, a ras de suelo). Muros, suelo y techo."""
    out, x, z = [], 0.0, (M - T) / 2
    for size, suf in [(M, 'M')] * (medios // 2) + [(M / 2, 'M2')] * (medios % 2):
        c = x + size / 2
        out += [('muro_' + suf, c, 0, -z, 180.0), ('muro_' + suf, c, 0, z, 0.0),
                ('losa_pasillo_' + suf, c, 0, 0, 0.0), ('techo_pasillo_' + suf, c, H, 0, 0.0)]
        x += size
    return _colocar(out, origen, yaw)


def caja_escalera(origen=(0.0, 0.0, 0.0), yaw=0.0):
    """Escalera recta cerrada: sube 4 m en 2,5 modulos (tramo, descanso de M/2, tramo). `origen` = centro de la boca inferior, a ras de suelo.
    Las dos hiladas de muro (H y 1,5 H) arrancan bajo la losa, a y = -T."""
    z, Y = (M - T) / 2, TRAMO_SUBE
    out = [('tramo_M', 0, 0, 0, 0.0), ('techo_tramo', 0, H, 0, 0.0), ('descanso', M * 1.25, Y, 0, 0.0), ('techo_pasillo_M2', M * 1.25, Y + H, 0, 0.0),
           ('tramo_M', M * 1.5, Y, 0, 0.0), ('techo_tramo', M * 1.5, Y + H, 0, 0.0)]
    for y, alto in ((-T, H), (H - T, 1.5 * H)):
        for pid, c in (('muro_M', M / 2), ('muro_M', M * 1.5), ('muro_M2', M * 2.25)):
            out += [(pid, c, y, -z, 180.0, dict(height=alto)), (pid, c, y, z, 0.0, dict(height=alto))]
    return _colocar(out, origen, yaw)


def _colocar(piezas, origen, yaw):
    """(pieza, x, y, z, giro[, params]) en el marco del conjunto -> colocaciones en el mundo."""
    out = []
    for pid, x, y, z, giro, *params in piezas:
        wx, wz = _girar(x, z, yaw)
        pl = dict(pieza=pid, pos=[round(origen[0] + wx, 6), round(origen[1] + y, 6), round(origen[2] + wz, 6)], yaw=giro + yaw)
        if params and params[0].get('height', H) != H:
            pl['params'] = params[0]
        out.append(con_version(pl))
    return out


# ------------------------------------------------------------------ cajas y solapes
def _al_mundo(caja, pl):
    (x0, y0, z0), (x1, y1, z1) = caja
    xs, zs = zip(*(_girar(x, z, pl['yaw']) for x in (x0, x1) for z in (z0, z1)))
    X, Y, Z = pl['pos']
    return ([round(min(xs) + X, 6), y0 + Y, round(min(zs) + Z, 6)], [round(max(xs) + X, 6), y1 + Y, round(max(zs) + Z, 6)])


def caja_mundo(pl):
    """Caja nominal (min, max) de una colocacion en el mundo. Las piezas giran en pasos de 90 grados."""
    return _al_mundo(CATALOGO[pl['pieza']].caja_local(pl.get('params', {}).get('height')), pl)


def volumenes_mundo(pl):
    """Caja nominal y salientes de una colocacion en el mundo."""
    return [_al_mundo(c, pl) for c in CATALOGO[pl['pieza']].volumenes(pl.get('params', {}).get('height'))]


def _se_cortan(a, b, tol):
    return all(min(a[1][k], b[1][k]) - max(a[0][k], b[0][k]) > tol for k in range(3))


def solapes(placements, tol=1e-6):
    """Pares de piezas que se interpenetran, contando los salientes (tocarse en una cara esta permitido)."""
    vols = [volumenes_mundo(p) for p in placements]
    return [(i, j) for i in range(len(vols)) for j in range(i + 1, len(vols)) if any(_se_cortan(a, b, tol) for a in vols[i] for b in vols[j])]

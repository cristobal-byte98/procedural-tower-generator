"""Muros, vanos y nichos.

`detalle=False` devuelve la pieza sin adornos: es la malla que se usa como colision.
"""
from __future__ import annotations

import math
import random

from .guarnicion import guarnicion
from .aspecto import alma, extremos, trabar
from .malla import box, caja, dominio, elevation, extruir, lineas, merge, pasos, rejilla, transform, tronco
from .medidas import H, M, T
from .motores import S
from .paramento import juntas, paramento
from .silleria import ENRASE, FONDO, JUNTA, hiladas

UMBRAL_H = 0.03          # umbral de puerta: tapa el hueco que dejan las losas, que acaban en la cara interior del muro
ARCO_N = 16              # lados del arco de un vano
PLACA_VUELO = 0.04       # placa de piedra que enmarca una saetera


# ------------------------------------------------------------------ muros del motor
def _engine_wall(length, openings=(), height=H, thickness=T, seed=0, state='intact', relief=0.012):
    m = S.generate_wall(S.WallSpec(seed=seed, length=length, height=height, thickness=thickness, openings=tuple(openings), state=state, relief=relief))
    if m.get('fallback_reason'):
        raise ValueError(f'el muro no admite una malla ortogonal limpia: {m["fallback_reason"]}')
    m = transform(m, (0, 0, thickness / 2))   # marco del motor: cara exterior en z = 0 -> muro centrado
    m['parts'] = 1
    return m


def _vano(kind, profile, width, height, y=0.0, u=0.0):
    if kind == 'door':
        return S.Opening(kind='door', u=u, y=y, width=width, height=height)
    return S.Opening(kind=kind, u=u, y=y, width=width, height=height, profile=profile, arch_segments=ARCO_N)


def _vano_puerta(profile, width, height):
    return _vano('door' if profile == 'rectangular' else 'portal', profile, width, height)


def _pared(length=M, vano=None, height=H, state='intact', seed=0, detalle=True):
    """Muro de sillares; el del motor si es la colision o si esta erosionado (sus estados mueven la malla)."""
    if detalle and state == 'intact':
        return paramento(length, height, vano, seed)
    return _engine_wall(length, (vano,) if vano else (), height, state=state, seed=seed)


def muro(length=M, height=H, state='intact', seed=0, detalle=True):
    return _pared(length, None, height, state, seed, detalle)


def _muro_vano(vano, length, state, seed, detalle):
    partes = [_pared(length, vano, H, state, seed, detalle)]
    if vano.y == 0:
        partes.append(box(vano.width, UMBRAL_H, T, (vano.u, 0, 0), 'cut_stone'))
    if detalle:
        partes.append(guarnicion(vano))
    return merge(*partes)


def vano_ventana(profile='romanesque', width=1.4, height=1.7, sill=0.75):
    return _vano('window', profile, width, height, sill)


def vano_puerta(profile='romanesque', width=1.6, height=2.45):
    return _vano_puerta(profile, width, height)


def vano_arcada(width=2.0, height=2.45, profile='romanesque'):
    return _vano_puerta(profile, width, height)


def muro_ventana(length=M, state='intact', seed=0, detalle=True, **vano):
    """vano: profile, width, height, sill (ver vano_ventana)."""
    return _muro_vano(vano_ventana(**vano), length, state, seed, detalle)


def muro_puerta(length=M, state='intact', seed=0, detalle=True, **vano):
    """vano: profile, width, height (ver vano_puerta)."""
    return _muro_vano(vano_puerta(**vano), length, state, seed, detalle)


def arcada(length=M, detalle=True, **vano):
    """Muro abierto por un arco ancho: con postes en las esquinas forma un tramo de arcos abierto."""
    return _muro_vano(vano_arcada(**vano), length, 'intact', 0, detalle)


# ------------------------------------------------------------------ muros propios (rejilla rectilinea)
def _derrame(cortes):
    """Interpolacion lineal a trozos y simetrica: {x exterior: x interior}."""
    xs = sorted(cortes)
    def f(x):
        a = abs(x)
        for p, q in zip(xs, xs[1:]):
            if a <= q:
                return math.copysign(cortes[p] + (cortes[q] - cortes[p]) * (a - p) / (q - p), x)
        return x
    return f


def placa_aspillera(width=0.12, height=1.4, sill=0.9, cross=True):
    """Medio ancho y alturas (pie, tope) de la placa que enmarca una saetera."""
    return (0.46 if cross else width / 2 + 0.17), sill - 0.16, sill + height + 0.16


def saliente_aspillera(**vano):
    x1, y0, y1 = placa_aspillera(**vano)
    return (-x1, y0, T / 2), (x1, y1, T / 2 + PLACA_VUELO)


def aspillera(width=0.12, height=1.4, sill=0.9, cross=True, length=M, height_wall=H, derrame=0.26, detalle=True):
    """Muro con saetera (opcionalmente en cruz), estrecha por fuera y abocinada hacia el interior: `derrame` metros mas a cada lado.
    La enmarca una placa de piedra por fuera.
    Mas estrecha que el minimo del motor (0,38 m), por eso usa la rejilla rectilinea."""
    s, b, bar_y = width / 2, 0.3, sill + height * 0.62
    slit = lambda x, y: abs(x) < s and sill < y < sill + height
    bar = lambda x, y: cross and abs(x) < b and bar_y < y < bar_y + width
    # con detalle, la saetera va labrada en un bloque encajado en el muro de sillares
    hueco = _vano('window', 'rectangular', 2 * ((b if cross else s) + derrame + 0.06), height + 0.25, sill - 0.15)
    g = JUNTA if detalle else 0.0
    borde = hueco.width / 2 - g if detalle else length / 2
    pie, tope = (hueco.y + g, hueco.y + hueco.height - g) if detalle else (0, height_wall)
    xs = lineas([-borde, borde, -s, s], [-b, b] if cross else [])
    ys = lineas([pie, tope, sill, sill + height], [bar_y, bar_y + width] if cross else [])
    cortes = {0.0: 0.0, s: s + derrame, borde: borde}
    if cross:
        cortes[b] = b + derrame
    fx = _derrame(cortes)
    fy = {round(bar_y, 6): bar_y - derrame / 3, round(bar_y + width, 6): bar_y + width + derrame / 3} if cross else {}
    muro_ = elevation(xs, ys, lambda x, y: not (slit(x, y) or bar(x, y)), T, trasera=lambda x, y: (fx(x), fy.get(round(y, 6), y)))
    if not detalle:
        return muro_
    # tapajuntas entre el bloque y el muro
    a, c = hueco.width / 2, 0.04
    xs, ys = [-a - c, -a + c, a - c, a + c], [hueco.y - c, hueco.y + c, hueco.y + hueco.height - c, hueco.y + hueco.height + c]
    tapa = elevation(xs, ys, lambda x, y: abs(x) > a - c or not ys[1] < y < ys[2], T - 2 * FONDO, 'masonry_wall')
    x1, y0, y1 = placa_aspillera(width, height, sill, cross)
    h = 0.015                                     # la placa se retranquea del canto de la saetera
    s, b = s + h, b + h
    slit = lambda x, y: abs(x) < s and sill - h < y < sill + height + h
    bar = lambda x, y: cross and abs(x) < b and bar_y - h < y < bar_y + width + h
    xs = lineas([-x1, x1, -s, s], [-b, b] if cross else [])
    ys = lineas([y0, y1, sill - h, sill + height + h], [bar_y - h, bar_y + width + h] if cross else [])
    placa = extruir(rejilla(xs, ys, lambda x, y: not (slit(x, y) or bar(x, y))), lambda u, v, e: (u, v, T / 2 + PLACA_VUELO), lambda u, v, e: (u, v, T / 2 - 0.03), 0.07, 'cut_stone')
    return merge(paramento(length, height_wall, hueco), muro_, alma(tapa), placa)


def _irregular(m, seed, movible, amp=0.05):
    """Mueve en x e y los vertices que cumplen `movible(x, y)`. Las dos caras se mueven igual, asi que las caras siguen siendo planas."""
    dx, vistos = random.Random(seed), {}
    for v in sorted(m['vertices'], key=lambda v: (round(v[0], 6), round(v[1], 6), v[2])):
        k = (round(v[0], 6), round(v[1], 6))
        if movible(*k):
            if k not in vistos:
                vistos[k] = (dx.uniform(-amp, amp), dx.uniform(-amp, amp))
            v[0] += vistos[k][0]
            v[1] += vistos[k][1]
    return m


MELLA = 0.06             # lo que baja como mucho el borde roto de un sillar


def _derrumbe(length, height, seed, minimo, paso):
    """Sillares que quedan en pie, por hiladas: [(v0, v1, [(x0, x1)])]. Se cae el que asoma sobre el perfil de la brecha o el que se queda sin apoyo;
    los de los dos extremos siguen hasta `height`, para casar con los vecinos."""
    n = round(length / paso)
    if n < 6 or abs(n * paso - length) > 1e-6 or not 0 < minimo < height:
        raise ValueError('muro_ruina: el largo debe ser multiplo del paso (6 o mas) y 0 < minimo < height')
    rng = random.Random(seed)
    fondo = rng.uniform(0.35, 0.65) * (n - 1)
    alto = []
    for i in range(n):
        t = abs(i - fondo) / (fondo if i < fondo else n - 1 - fondo)          # 0 en el fondo de la brecha, 1 en los extremos
        alto.append(max(minimo, minimo + (height - minimo) * t ** 1.3 + rng.uniform(-1, 1) * paso))
    ys, out, debajo = hiladas(height), [], None
    for k, (v0, v1) in enumerate(zip(ys, ys[1:])):
        x = [-length / 2, *juntas(length, k, seed), length / 2]
        en_pie = []
        for a, b in zip(x, x[1:]):
            cols = range(max(0, math.floor((a + length / 2) / paso + 1e-6)), min(n, math.ceil((b + length / 2) / paso - 1e-6)))
            apoyo = debajo is None or sum(max(0.0, min(b, q) - max(a, p)) for p, q in debajo) > 0.5 * (b - a)
            if abs(a) == length / 2 or abs(b) == length / 2 or (apoyo and min(alto[c] for c in cols) >= v1 - 0.1):
                en_pie.append((a, b))
        out.append((v0, v1, en_pie))
        debajo = en_pie
    return out


def _corridas(piedras):
    """Tramos continuos de una hilada."""
    out = []
    for a, b in piedras:
        if out and abs(out[-1][1] - a) < 1e-9:
            out[-1] = (out[-1][0], b)
        else:
            out.append((a, b))
    return out


def muro_ruina(length=M, height=H, seed=7, minimo=1.25, paso=0.25, detalle=True):
    """Muro derrumbado: faltan los sillares de una brecha que baja hasta ~`minimo`. Los que quedan al aire tienen el borde roto."""
    filas = _derrumbe(length, height, seed, minimo, paso)
    if not detalle:
        return merge(*(caja(a, b, v0, v1, -T / 2, T / 2, 'masonry_wall') for v0, v1, piedras in filas for a, b in _corridas(piedras)))
    rng, j, x_fin, partes = random.Random(seed), JUNTA / 2, length / 2, []
    dentro = lambda a, b, d: (a if a == -x_fin else a + d, b if b == x_fin else b - d)
    for k, (v0, v1, piedras) in enumerate(filas):
        encima = _corridas(filas[k + 1][2]) if k + 1 < len(filas) else [(-x_fin, x_fin)]
        libre = lambda x: not any(p - 1e-6 <= x <= q + 1e-6 for p, q in encima)
        corridas = _corridas(piedras)
        for a, b in piedras:
            x0, x1 = (a if a == -x_fin and k % 2 else a + j), (b if b == x_fin and k % 2 else b - j)
            roto = any(libre(x) for x in (x0, (x0 + x1) / 2, x1))
            xs = lineas(pasos(x0, x1, 3), [c for p in encima for c in p if x0 + 0.03 < c < x1 - 0.03]) if roto else [x0, x1]
            xs = [x for i, x in enumerate(xs) if i in (0, len(xs) - 1) or (x - xs[i - 1] > 0.03 and xs[-1] - x > 0.03)]
            top = [v1 - j - (rng.uniform(0.01, MELLA) if libre(x) else 0.0) for x in xs]
            D = dominio([(p, v0 + j), (q, v0 + j), (q, tq), (p, tp)] for p, q, tp, tq in zip(xs, xs[1:], top, top[1:]))
            caras_rotas = [x for x, c in ((x0, a), (x1, b)) if any(abs(c - e) < 1e-9 and abs(c) < x_fin for r in corridas for e in r)]
            rotura = lambda x, y, z: 'fracture' if (abs(z) < 1e-6 and ((y > v0 + 0.6 * (v1 - v0) and libre(x)) or any(abs(x - c) < 1e-6 for c in caras_rotas))) else 'masonry_wall'
            piedra = extruir(D, lambda u, v, e: (u, v, T / 2), lambda u, v, e: (u, v, -T / 2), T, rotura)
            partes.append(trabar(piedra, 'muro', k, extremos(x_fin)) if k % 2 and (a == -x_fin or b == x_fin) else piedra)
        z = T / 2 - FONDO
        for a, b in corridas:                          # alma: una caja por tramo y otra que cose cada hilada con la de debajo
            fin = x_fin - (ENRASE if k % 2 and v1 < height else 0.0)        # donde la piedra llega al borde, el alma no enrasa con ella
            a0, b0 = dentro(a, b, FONDO)
            partes.append(alma(caja(max(a0, -fin), min(b0, fin), v0 + FONDO if k else 0.0, height if v1 == height else v1 - MELLA - 0.03, -z, z, 'masonry_wall')))
            for p, q in _corridas(filas[k - 1][2]) if k else []:
                x0, x1 = dentro(max(a, p), min(b, q), FONDO)
                x0, x1 = max(x0, ENRASE - x_fin), min(x1, x_fin - ENRASE)
                if x1 - x0 > 0.02:
                    partes.append(alma(caja(x0, x1, v0 - 0.12, v0 + 0.05, -z + 0.001, z - 0.001, 'masonry_wall')))
    return merge(*partes)


MUSGO_VUELO = 0.006


def muro_humedo(length=M, height=H, seed=4, musgo=1.0, paso=0.25, detalle=True):
    """Muro con un manto de musgo de borde irregular que sube hasta `musgo` desde el suelo y tapa las juntas."""
    n, k = round(length / paso), round(musgo / paso)
    if n < 1 or abs(n * paso - length) > 1e-6 or not 2 <= k < height / paso - 1:
        raise ValueError('muro_humedo: el largo debe ser multiplo del paso y el musgo quedar entre 2 pasos y el alto del muro')
    if not detalle:
        return muro(length, height, detalle=False)
    rng, nivel, h = random.Random(seed), [], k / 2
    for _ in range(n):
        h = min(k, max(1, h + rng.choice((-1, 0, 0, 1))))
        nivel.append(h * paso)
    xs = pasos(-length / 2, length / 2, n)
    # la altura cambia en las lineas de la rejilla, asi que el borde es una linea quebrada y no una escalera
    borde = [nivel[0], *((a + b) / 2 for a, b in zip(nivel, nivel[1:])), nivel[-1]]
    borde = [y + rng.uniform(-0.06, 0.06) for y in borde]
    borde[0] = borde[-1] = round(k * paso / 2, 6)        # el mismo en los dos extremos: tilea
    z = T / 2 + MUSGO_VUELO
    manto = extruir(dominio([(a, 0.0), (b, 0.0), (b, q), (a, p)] for a, b, p, q in zip(xs, xs[1:], borde, borde[1:])),
                    lambda u, v, e: (u, v, z), lambda u, v, e: (u, v, -z), 2 * z, 'water_moss')
    return merge(paramento(length, height), manto)


# ------------------------------------------------------------------ nichos
CHIMENEA_ANCHO = 2.3     # repisa
CHIMENEA_VUELO = 0.32    # repisa y campana hacia la sala
CHIMENEA_ALTO = 2.6      # la campana acaba bajo las vigas del techo
HOGAR = (2.0, 0.06, 0.5)
SALIENTES_CHIMENEA = (((-CHIMENEA_ANCHO / 2, 0.0, -T / 2 - CHIMENEA_VUELO), (CHIMENEA_ANCHO / 2, CHIMENEA_ALTO, -T / 2)),
                      ((-HOGAR[0] / 2, 0.0, -T / 2 - HOGAR[2]), (HOGAR[0] / 2, HOGAR[1], -T / 2)))


def _nicho(vano, length, detalle):
    """Capa frontal (interior, -Z) con el vano y capa trasera ciega que sobresale T hacia fuera (+Z).
    La capa del vano esta en la linea del muro, asi que la pieza sustituye a un muro de largo M."""
    if not detalle:
        return [transform(_engine_wall(length, (vano,), relief=0.0), yaw_deg=180), box(length, H, T, (0, 0, T), 'masonry_wall')]
    return [transform(paramento(length, H, vano), yaw_deg=180), transform(paramento(length, H), (0, 0, T))]


def chimenea(width=1.6, height=1.5, profile='romanesque', length=M, detalle=True):
    """Chimenea con jambas, repisa, campana y losa de hogar hacia la sala. detalle=False quita la losa que entra en la sala y el despiece del muro: lo demas estorba el paso y colisiona."""
    if width > CHIMENEA_ANCHO - 0.6 or height > 1.6:
        raise ValueError('chimenea: el vano no cabe entre las jambas y la repisa')
    z = lambda fondo: -T / 2 - fondo / 2
    xj = (width / 2 + CHIMENEA_ANCHO / 2 - 0.08) / 2 + 0.02
    ancho = CHIMENEA_ANCHO - 0.16 - 2 * (width / 2 + 0.04)
    y0 = HOGAR[1]
    partes = _nicho(_vano('portal', profile, width, height), length, detalle)
    partes.append(box(width, y0, T, material='cut_stone'))   # solera: el hueco queda fuera de la losa de la sala
    partes += [box(ancho / 2, 1.66 - y0, 0.2, (lado * xj, y0, z(0.2)), 'cut_stone') for lado in (-1, 1)]
    partes.append(box(CHIMENEA_ANCHO, 0.14, CHIMENEA_VUELO, (0, 1.66, z(CHIMENEA_VUELO)), 'cut_stone'))
    partes.append(tronco((CHIMENEA_ANCHO - 0.3, 0.26), (1.1, 0.12), CHIMENEA_ALTO - 1.8, (0, 1.8, z(0.26)), 'masonry_wall', dz=0.07))
    if detalle:
        partes.append(box(HOGAR[0], y0, HOGAR[2], (0, 0, z(HOGAR[2])), 'cut_stone'))
    return merge(*partes)


def vano_hornacina(width=1.2, height=1.5, sill=0.8, profile='romanesque'):
    return _vano('window', profile, width, height, sill)


def hornacina(length=M, detalle=True, **vano):
    """Hueco ciego con guarnicion hacia la sala. vano: width, height, sill, profile."""
    v = vano_hornacina(**vano)
    partes = _nicho(v, length, detalle)
    if detalle:
        partes.append(transform(guarnicion(v), yaw_deg=180))
    return merge(*partes)

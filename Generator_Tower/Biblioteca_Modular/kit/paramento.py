"""Paramento: muro de sillares a matajunta, liso o con un vano, recto o curvo.

Cada sillar es un solido que atraviesa el muro, asi que las dos caras tienen el mismo despiece. Un alma retranqueada FONDO tapa las juntas.
Reglas:
  - hiladas alternas alta y baja (silleria.hiladas), iguales en todas las piezas: casan entre vecinas y entre pisos;
  - en los extremos, las hiladas pares dejan media junta y las impares acaban en media piedra enrasada: dos piezas seguidas la completan,
    o la completa el poste que haya entre ellas (silleria.pilar);
  - un vano lleva jambas que alternan larga y corta, alfeizar y dintel de una pieza. El contorno del hueco es exactamente el del motor.

Todo se dibuja en el alzado (u, v) con franjas verticales y se lleva al espacio con un mapa plano o cilindrico.
"""
from __future__ import annotations

import math
import random

from .guarnicion import FLECHA, Arco
from .aspecto import alma, extremos, trabar, variar
from .malla import dominio, extruir, merge
from .medidas import H, M, T
from .motores import S
from .silleria import FONDO, JUNTA, PIEDRA_MIN, hiladas

LARGO = 0.75             # largo aproximado de un sillar: M / 4
DESVIO = 0.06            # lo que se desplaza al azar una junta vertical
REHUNDIDO = 0.008        # lo que se retranquea al azar la cara de un sillar
JAMBA_MIN, JAMBA_CORTA, JAMBA_LARGA = 0.28, 0.36, 0.45       # la guarnicion tapa 0,18: de la corta asoma otro tanto
RESTO = 0.30             # si entre la jamba y el extremo queda menos que esto, la jamba larga llega al extremo
APOYO = 0.10             # alto minimo de un alfeizar o de un dintel
PUNTA = 0.006            # canto de la punta de un sillar cortado por un arco: evita triangulos astilla
RETAL = 0.25             # largo minimo de una piedra pegada al cerco de un vano
PASO_CURVO = 0.5         # largo maximo de una faceta en un muro curvo
J = JUNTA / 2


# Una franja es (x0, x1, pie0, pie1, tope0, tope1): un quad de lados verticales. Una piedra es una lista de franjas contiguas.
def _franja(x0, x1, v0, v1):
    return (x0, x1, v0, v0, v1, v1)


def _espejo(piedra):
    return [(-x1, -x0, p1, p0, t1, t0) for x0, x1, p0, p1, t0, t1 in piedra]


class _Hueco:
    """Medio vano derecho, relativo a su eje: contorno del motor, crecido `extra` metros para el alma."""

    def __init__(self, vano, extra=0.0):
        self.a, self.y0 = vano.width / 2 + extra, max(0.0, vano.y) - (extra if vano.y > 1e-6 else 0.0)
        self.tope = vano.y + vano.height + extra
        self.arco = None
        if vano.kind == 'door' or vano.profile == 'rectangular':
            self.arranque = self.tope
            return
        if vano.profile not in FLECHA:
            raise ValueError(f'paramento: perfil de vano no admitido ({vano.profile})')
        arco = Arco(vano)
        self.arranque = arco.arranque
        pts = sorted((x - vano.u, y) for x, y in S._contour(vano, None)[0] if x - vano.u > 1e-6 and y > arco.arranque - 1e-6)
        if extra:
            pts = sorted(arco.punto(arco.r + extra, math.atan2(y - arco.arranque, x + arco.c)) for x, y in pts)
            self.tope = arco.arranque + math.sqrt((arco.r + extra) ** 2 - arco.c ** 2)
        self.arco = [(0.0, self.tope), *((x, y) for x, y in pts)]        # de la clave al arranque
        self.arco[-1] = (self.a, self.arranque)

    def alto(self, x):
        for (x0, y0), (x1, y1) in zip(self.arco, self.arco[1:]):
            if x <= x1 + 1e-9:
                return y0 + (y1 - y0) * (x - x0) / (x1 - x0)
        return self.arranque

    def semiancho(self, y):
        for (x0, y0), (x1, y1) in zip(self.arco, self.arco[1:]):
            if y >= y1:
                return x0 + (x1 - x0) * (y0 - y) / (y0 - y1)
        return self.a

    def sobre_arco(self, v0, v1, W, desde):
        """Franjas entre el arco y v1, de x = desde a W, con la pata que baja hasta v0."""
        dentro = v0 < self.arranque - 0.002                # la hilada empieza en la jamba recta
        pie = self.a if v0 <= self.arranque else self.semiancho(v0)
        xs = [desde, *(x for x, _ in self.arco if desde + 0.01 < x < pie - 0.01), pie]
        y = [self.alto(x) for x in xs[:-1]] + [self.arranque if dentro else v0]
        out = [(a, b, p, q, v1, v1) for a, b, p, q in zip(xs, xs[1:], y, y[1:])]
        return out + ([_franja(pie, W, v0, self.arranque), _franja(pie, W, self.arranque, v1)] if dentro else [_franja(pie, W, v0, v1)])


def _alma(L, alto, vano):
    """Franjas del alma: el muro entero menos el hueco crecido FONDO."""
    if vano is None:
        return [_franja(-L / 2, L / 2, 0.0, alto)]
    h, out = _Hueco(vano, FONDO), []
    for s in (-1, 1):
        lim = L / 2 - s * vano.u
        cortes = [0.0, *([h.y0] if h.y0 > 0 else []), h.arranque, alto]
        lado = [_franja(h.a, lim, p, q) for p, q in zip(cortes, cortes[1:])]
        if h.arco:
            lado += [(a, b, p, q, alto, alto) for (a, p), (b, q) in zip(h.arco, h.arco[1:])]
        out += lado if s > 0 else _espejo(lado)
    if not h.arco:
        out.append(_franja(-h.a, h.a, h.tope, alto))
    if h.y0 > 0:
        out.append(_franja(-h.a, h.a, 0.0, h.y0))
    return [(x0 + vano.u, x1 + vano.u, *r) for x0, x1, *r in out]


def juntas(L, k, seed=0):
    """Juntas verticales interiores de la hilada k de un muro de largo L."""
    n = max(1, round(L / LARGO))
    rng, p = random.Random(f'{seed}|{round(L, 3)}|{k}'), L / n
    return [-L / 2 + p * (i + (0.5 if k % 2 else 0.0)) + rng.uniform(-DESVIO, DESVIO) for i in range(0 if k % 2 else 1, n)]


def _borde(x, k):
    """Extremo de una piedra que llega al final de la pieza."""
    return x if k % 2 else x - J


def _vano_en_sillares(vano, L, ys):
    """-> (piedras del cerco, {hilada: (semiancho izquierdo, derecho) que ocupa}). Coordenadas relativas al eje del vano."""
    h, alto = _Hueco(vano), ys[-1]
    lims = [L / 2 + vano.u, L / 2 - vano.u]
    if h.tope + APOYO > alto + 1e-9 or min(lims) < h.a + PIEDRA_MIN or 1e-6 < h.y0 < APOYO:
        raise ValueError('paramento: el vano no deja sitio a jambas, alfeizar o dintel')
    y_sup = next(y for y in ys if y >= h.tope + APOYO - 1e-9)
    y_inf = max(y for y in ys if y <= max(0.0, h.y0 - APOYO) + 1e-9)
    cerca = h.tope - 0.12
    medias = [y for y in ys if h.y0 + 0.12 < y < cerca]
    cabeza = (medias[-1] if medias else h.y0) if h.arco else h.tope           # donde empieza la piedra de encima del vano
    def ancho(larga, lim, entera):
        """Semiancho del cerco. Las hiladas cortas y la piedra de encima del vano se estrechan antes que llegar al extremo: ahi va la piedra que se
        comparte con la pieza vecina."""
        cabe = [w for w, resto in ((JAMBA_LARGA, RESTO), (JAMBA_CORTA, RESTO), (JAMBA_MIN, PIEDRA_MIN + 0.03)) if lim - h.a - w >= resto - 1e-9]
        cabe = [w for w in cabe if w == JAMBA_LARGA] if larga and not entera else [w for w in cabe if larga or w < JAMBA_LARGA]
        return h.a + cabe[0] if cabe else lim
    ocupa = {}
    for k, (v0, v1) in enumerate(zip(ys, ys[1:])):
        if v1 > y_inf + 1e-9 and v0 < y_sup - 1e-9:
            entera = v0 < h.y0 - 1e-9 or v1 > cabeza + 1e-9                    # alfeizar y dintel pueden abarcar dos hiladas: mismo ancho en ambas
            ocupa[k] = tuple(ancho(entera or k % 2 == 0, lim, entera) for lim in lims)
    hilada = lambda y: max(k for k in ocupa if ys[k] <= y + 1e-9)
    fin = lambda k, lado: _borde(ocupa[k][lado], k) if ocupa[k][lado] == lims[lado] else ocupa[k][lado] - J
    piedras = []
    if h.y0 > 0:
        k = hilada(y_inf)
        piedras.append([_franja(-fin(k, 0), fin(k, 1), y_inf + J, h.y0)])
    bandas = [h.y0, *medias, *([] if h.arco else [h.tope])]
    for v0, v1 in zip(bandas, bandas[1:]):
        k = hilada(v0)
        a, b = v0 + (JUNTA if v0 == h.y0 > 0 else J), v1 - (JUNTA if v1 == h.tope else J)
        for lado in (0, 1):
            W = fin(k, lado)
            if h.arco and b - PUNTA > h.arranque:
                p = h.sobre_arco(a, b, W, h.semiancho(b - PUNTA))
            else:
                p = [_franja(h.a, W, a, b)]
            piedras.append(p if lado else _espejo(p))
    k = hilada(cabeza)
    if h.arco:
        a = cabeza + (JUNTA if cabeza == h.y0 > 0 else J)
        piedras.append(_espejo(h.sobre_arco(a, y_sup - J, fin(k, 0), 0.0)) + h.sobre_arco(a, y_sup - J, fin(k, 1), 0.0))
    else:
        piedras.append([_franja(-fin(k, 0), fin(k, 1), h.tope, y_sup - J)])
    return piedras, ocupa


def _solido(piedra, mapa, grosor, r0=0.0, r1=0.0, paso=None, material='masonry_wall'):
    """Extruye las franjas de un lado a otro del muro, retranqueando r0 la cara exterior y r1 la interior."""
    caras = []
    for x0, x1, p0, p1, t0, t1 in piedra:
        n = math.ceil((x1 - x0) / paso - 1e-9) if paso else 1
        f = lambda a, b, i: a + (b - a) * i / n
        caras += [[(f(x0, x1, i), f(p0, p1, i)), (f(x0, x1, i + 1), f(p0, p1, i + 1)), (f(x0, x1, i + 1), f(t0, t1, i + 1)), (f(x0, x1, i), f(t0, t1, i))] for i in range(n)]
    return extruir(dominio(caras), lambda u, v, e: mapa(u, v, r0), lambda u, v, e: mapa(u, v, grosor - r1), grosor, material)


def paramento(length=M, height=H, vano=None, seed=0, grosor=T, radio=0.0):
    """Muro de sillares. Recto: centrado, con la cara exterior en z = +grosor/2. Con `radio` (el exterior) es un sector centrado en el angulo 0 y
    con el origen en el eje, como los del motor; `length` es entonces el arco exterior. ValueError si el vano no cabe."""
    ys = hiladas(height)
    if radio:
        def mapa(u, v, d):
            return (radio - d) * math.sin(u / radio), v, (radio - d) * math.cos(u / radio)
    else:
        def mapa(u, v, d):
            return u, v, grosor / 2 - d
    paso = PASO_CURVO if radio else None
    cerco, ocupa = _vano_en_sillares(vano, length, ys) if vano else ([], {})
    # el alma acaba antes de los extremos: en las hiladas enrasadas la tapa la piedra (dos caras en el mismo plano parpadean) y en las otras, un taco
    bordes = [(-length / 2, -length / 2 + FONDO, length / 2 + (vano.u if vano else 0.0)), (length / 2 - FONDO, length / 2, length / 2 - (vano.u if vano else 0.0))]
    tacos = [_franja(a, b, v0 - (J if k else 0.0), v1 + (J if v1 < height else 0.0)) for k, (v0, v1) in enumerate(zip(ys, ys[1:])) for lado, (a, b, lim) in enumerate(bordes)
             if k % 2 == 0 or (k in ocupa and ocupa[k][lado] == lim)]                    # un dintel que llega al borde puede abarcar dos hiladas
    partes = [alma(_solido(f, mapa, grosor, FONDO, FONDO, paso)) for f in (_alma(length - 2 * FONDO, height, vano), *([t] for t in tacos))]
    u = vano.u if vano else 0.0
    if radio:
        en_corte = lambda x, y, z: extremos(length / 2)(math.atan2(x, z) * radio)
    else:
        en_corte = extremos(length / 2)
    partes += [_solido([(x0 + u, x1 + u, *r) for x0, x1, *r in p], mapa, grosor, paso=paso) for p in cerco]
    rng = random.Random(f'{seed}|{round(length, 3)}|cara')
    for k, (v0, v1) in enumerate(zip(ys, ys[1:])):
        cortes, fin = juntas(length, k, seed), _borde(length / 2, k)
        izq, der = (u - ocupa[k][0], u + ocupa[k][1]) if k in ocupa else (None, None)
        if k in ocupa:                                      # a cada lado del cerco, sin retales
            tramos = [[-length / 2, *(c for c in cortes if c < izq - RETAL), izq], [der, *(c for c in cortes if c > der + RETAL), length / 2]]
        else:
            tramos = [[-length / 2, *cortes, length / 2]]
        for t in tramos:
            for a, b in zip(t, t[1:]):
                if b - a < 1e-6:
                    continue
                extremo = a == -length / 2 or b == length / 2
                r = (0.0, 0.0) if extremo else (rng.uniform(0, REHUNDIDO), rng.uniform(0, REHUNDIDO))    # enrasada con la pieza vecina
                x0, x1 = -fin if a == -length / 2 else a + J, fin if b == length / 2 else b - J
                piedra = _solido([_franja(x0, x1, v0 + J, v1 - J)], mapa, grosor, *r, paso)
                partes.append(trabar(piedra, 'muro', k, en_corte) if extremo and k % 2 else piedra)
    return merge(*partes)


def paramento_spec(spec, version=0):
    """El muro de una WallSpec del motor (recto o curvo, con un vano como mucho) en silleria y en el marco del motor. ValueError si no se puede.
    `version`: otro reparto de piedras para el mismo muro."""
    if spec.state != 'intact' or spec.partitions or len(spec.openings) > 1:
        raise ValueError('paramento: solo muros enteros, sin tabiques y con un vano como mucho')
    vano = spec.openings[0] if spec.openings else None
    seed = f'{spec.seed}.{version}' if version else spec.seed
    if spec.form == 'annular':
        if abs(spec.theta_start + spec.theta_end) > 1e-6 or spec.theta_end - spec.theta_start > 180:
            raise ValueError('paramento: el sector debe estar centrado y medir 180 grados como mucho')
        return variar(paramento(S.wall_arc(spec), spec.height, vano, seed, spec.thickness, spec.radius), version)
    m = paramento(spec.length, spec.height, vano, seed, spec.thickness)
    for v in m['vertices']:
        v[2] -= spec.thickness / 2                          # el motor pone la cara exterior en z = 0
    return variar(m, version)

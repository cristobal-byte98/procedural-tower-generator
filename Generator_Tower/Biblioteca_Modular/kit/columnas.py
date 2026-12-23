"""Columnas de PillarEngine entre un plinto y un abaco cuadrados."""
from __future__ import annotations

from .malla import box, merge, transform, tronco, volumen
from .medidas import H, M
from .motores import P

LADO = M / 3 - 0.12      # plinto y abaco: apenas mayores que la basa (0,86 m); caben en el bloque de 3 ft (M/3) de la lamina
PLINTO_H, ABACO_H = 0.15, 0.15


def columna(height=H, radius=0.32, state='intact', seed=3, flutes=True):
    """Columna con plinto, basa, capitel y abaco. state: intact | split | lower | upper | headless (las rotas pierden la losa del extremo que falta)."""
    alto = height - PLINTO_H - ABACO_H
    fuste = P.surface_attributes(P.generate(P.Spec(seed=seed, height=alto, radius=radius, radial=24 if flutes else 12,
                                                   flutes=flutes, state=state, damage=0.55, max_rings=16)))
    if volumen(fuste) < 0:
        fuste['faces'] = [f[::-1] for f in fuste['faces']]
        fuste['uv'] = [u[::-1] for u in fuste['uv']]
    basa, capitel = min(0.75 * radius, 0.15 * alto), alto - min(0.65 * radius, 0.15 * alto)     # las alturas que usa PillarEngine
    for k, f in enumerate(fuste['faces']):
        y = sum(fuste['vertices'][i][1] for i in f) / len(f)
        if fuste['materials'][k] == 'masonry_wall' and not basa < y < capitel:
            fuste['materials'][k] = 'cut_stone'
    partes = [transform(fuste, (0, PLINTO_H, 0))]
    if state != 'upper':
        partes.append(box(LADO, PLINTO_H, LADO, material='cut_stone'))
    if state not in ('lower', 'headless'):
        chaflan = 0.05
        partes += [tronco((LADO - 0.08,) * 2, (LADO,) * 2, chaflan, (0, height - ABACO_H, 0), 'cut_stone'),
                   box(LADO, ABACO_H - chaflan, LADO, (0, height - ABACO_H + chaflan, 0), 'cut_stone')]
    return merge(*partes)

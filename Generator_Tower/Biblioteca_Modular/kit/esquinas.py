"""Postes, esquinas y pilastras."""
from __future__ import annotations

from .malla import box, lineas, merge, pasos, plan, transform, tronco
from .medidas import H, M, T
from .paramento import paramento
from .silleria import JUNTA, fuste, hiladas, pilar

CADENA_VUELO = 0.03                         # lo que sobresalen los sillares de una esquina
CADENA = (0.66, T)                          # brazos largo y corto: el corto acaba donde empieza el muro


def poste(height=H, size=T, detalle=True):
    """Bloque 1x (18 in x 18 in x 9 ft): cierra las esquinas entre muros. Lleva sus mismas hiladas y se traba con ellos."""
    return merge(*pilar(height, size)) if detalle else box(size, height, size, material='cut_stone')


def esquina_L(arm=T + M / 2, height=H, thickness=T, detalle=True):
    """Bloque de esquina en L: brazos de largo `arm` medido desde la esquina exterior. Origen en el centro del poste de esquina;
    los brazos crecen hacia +X y -Z (girar 90 grados para cada esquina). Refuerza la arista una cadena de sillares que alternan brazo largo y corto."""
    a, z = arm - thickness / 2, thickness / 2
    if not detalle:
        return plan(lineas([-z, z, a]), lineas([-a, -z, z]), lambda x, y: y > -z or x < z, 0.0, height, 'masonry_wall')
    brazo = paramento(arm - thickness, height, grosor=thickness)
    c = (a + z) / 2
    v, partes = CADENA_VUELO, [box(thickness, height, thickness, material='masonry_wall'), transform(brazo, (c, 0, 0)), transform(brazo, (0, 0, -c), -90)]
    ys = hiladas(height)
    for k, (y0, y1) in enumerate(zip(ys, ys[1:])):
        lx, lz = CADENA if k % 2 else CADENA[::-1]
        partes.append(plan([-z - v, -z + v, -z + lx], [z - lz, z - v, z + v], lambda x, y: x < -z + v or y > z - v,
                           y0 + (JUNTA / 2 if k else 0), y1 - (JUNTA / 2 if y1 < height - 1e-9 else 0), 'cut_stone'))
    return merge(*partes)


def salientes_esquina_L(height=H):
    f, z, brazo = T / 2 + CADENA_VUELO, T / 2, max(CADENA)
    return ((-f, 0.0, z - brazo), (-z, height, f)), ((-z, 0.0, z), (-z + brazo, height, f))


def pilastra(width=T, depth=T / 2, height=H, detalle=True):
    """Pilastra para tapar juntas o marcar ejes, con el dorso plano contra el muro: plinto, basa, fuste de sillares, capitel y abaco."""
    if not detalle:
        return box(width, height, depth, material='cut_stone')
    r, z0 = 0.06, -depth / 2
    plinto, basa, capitel, abaco = 0.22, 0.08, 0.14, 0.10
    def moldura(y, alto, abajo, arriba):       # tronco con el dorso siempre en z0
        base, tapa = ((width - 2 * k, depth - k) for k in (abajo, arriba))
        return tronco(base, tapa, alto, (0, y, z0 + base[1] / 2), 'cut_stone', dz=(tapa[1] - base[1]) / 2)
    alto = height - abaco - capitel
    return merge(box(width, plinto, depth, material='cut_stone'), moldura(plinto, basa, 0.01, r),
                 *fuste(width / 2 - r, pasos(plinto + basa, alto, 4), z0, depth / 2 - r),
                 moldura(alto, capitel, r, 0.01), box(width, abaco, depth, (0, height - abaco, 0), 'cut_stone'))

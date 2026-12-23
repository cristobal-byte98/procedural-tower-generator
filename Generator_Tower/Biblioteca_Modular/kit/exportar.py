"""Validacion y escritura de una pieza. Lo usan build_kit.py (biblioteca suelta) y build_tower_structure.py (manifiesto de la torre)."""
from __future__ import annotations

from pathlib import Path

from .catalogo import CATALOGO, build, build_colision
from .motores import S, write_glb

DEFECTOS = ('bad_edges', 'degenerate', 'duplicate_faces', 'unused_vertices', 'ngons')


def comprobar(m, etiqueta):
    """Metricas de la malla; ValueError si no es un solido cerrado y bien orientado."""
    v = S.validate(m)
    malos = [f'{k} = {v[k]}' for k in DEFECTOS if v[k]] + ([] if v['outward'] else ['normales hacia dentro'])
    if malos:
        raise ValueError(f"{etiqueta}: malla invalida ({', '.join(malos)})")
    return v


def obj(m, path):
    """OBJ con un grupo por material (incluida la madera), UV por esquina y normales con aristas duras."""
    out = ['# Biblioteca_Modular: Y arriba, metros. Origen en el centro de la huella.\n']
    out.extend('v %.6f %.6f %.6f\n' % tuple(v) for v in m['vertices'])
    normals, cn = S.corner_normals(m)
    vt, body = [], []
    for mat in sorted(set(m['materials'])):
        body.append(f'g {mat}\nusemtl {mat}\n')
        for i, f in enumerate(m['faces']):
            if m['materials'][i] != mat:
                continue
            ids = []
            for v, uv, nid in zip(f, m['uv'][i], cn[i]):
                vt.append(uv)
                ids.append(f'{v + 1}/{len(vt)}/{nid + 1}')
            body.append('f ' + ' '.join(ids) + '\n')
    out.extend('vt %.5f %.5f\n' % tuple(t) for t in vt)
    out.extend('vn %.5f %.5f %.5f\n' % n for n in normals)
    out.extend(body)
    with open(path, 'w', newline='\n') as fh:
        fh.writelines(out)


def exportar(pieza_id, visual_obj, colision_obj, glb, params=None, version=0):
    """Hornea una pieza en tres archivos (OBJ visual, OBJ de colision y GLB) -> (malla, metricas). La colision es la misma en todas las versiones."""
    params = params or {}
    malla, colision = build(pieza_id, version, **params), build_colision(pieza_id, **params)
    metricas = comprobar(malla, pieza_id)
    metricas['collision_faces'] = comprobar(colision, f'{pieza_id} (colision)')['faces']
    metricas['kit_box'] = list(CATALOGO[pieza_id].caja)
    obj(malla, visual_obj)
    obj(colision, colision_obj)
    write_glb(malla, Path(glb))
    return malla, metricas

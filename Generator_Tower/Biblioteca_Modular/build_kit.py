#!/usr/bin/env python3
"""Exporta la biblioteca modular: una malla por pieza (OBJ visual, GLB, OBJ de colision) + catalogo.json + vista previa HTML.

uso: python build_kit.py [out_dir]   (por defecto ./out)

catalogo.json lista cada pieza con su categoria, caja nominal (lo que ocupa en la rejilla), limites con salientes, ancla y rutas de recursos,
mas las constantes del modulo (M, T, H). La vista previa se genera desde vista/catalogo.html y carga three.js desde el CDN, como index.html.
"""
from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import kit_engine as K  # noqa: E402

RES_PREFIX = 'res://assets/generated/kit'
PLANTILLA = HERE / 'vista' / 'catalogo.html'


def _triangles(m, aspecto=False):
    """Por material: posiciones planas e indices (abanico; las caras del kit son convexas). aspecto: tambien UV y tono."""
    out = {}
    for mat in sorted(set(m['materials'])):
        pos, uv, tono, idx, seen = [], [], [], [], {}
        for f, t, c, fm in zip(m['faces'], m['uv'], m['tonos'], m['materials']):
            if fm != mat:
                continue
            ids = []
            for v, st in zip(f, t):
                k = (v, *(round(a, 3) for a in st), *(c or (1, 1, 1))) if aspecto else v
                if k not in seen:
                    seen[k] = len(pos) // 3
                    pos.extend(round(a, 4) for a in m['vertices'][v])
                    if aspecto:
                        uv.extend(k[1:3])
                        tono.extend(round(a, 2) for a in k[3:])
                ids.append(seen[k])
            for k in range(1, len(ids) - 1):
                idx.extend((ids[0], ids[k], ids[k + 1]))
        out[mat] = dict(p=pos, i=idx, **(dict(t=uv, c=tono) if aspecto else {}))
    return out


def _texturas():
    """Las texturas de materiales/ incrustadas (el visor se abre como archivo suelto y WebGL no lee otros archivos). Vacio si no se han horneado."""
    ficha = HERE / 'materiales' / 'texturas' / 'texturas.json'
    if not ficha.exists():
        return {}
    leer = lambda n, mapa: 'data:image/jpeg;base64,' + base64.b64encode((ficha.parent / 'web' / f'{n}_{mapa}.jpg').read_bytes()).decode()
    manchas = 'data:image/jpeg;base64,' + base64.b64encode((ficha.parent / 'web' / 'manchas.jpg').read_bytes()).decode()
    return {n: dict(manchas=manchas if n == 'masonry_wall' else None, metros=d['metros'], fondo=d['fondo'], **{mapa: leer(n, mapa) for mapa in ('color', 'normal', 'orm', 'altura')}) for n, d in json.loads(ficha.read_text(encoding='utf-8')).items()}


def escena_demo():
    """Pequeno conjunto que usa casi todas las reglas: salas vecinas, chimenea centrada con medios muros, columnas, escalera, torre almenada y un muro en ruinas."""
    M, T, H = K.M, K.T, K.H
    x0 = 2 * M + T
    pl = K.sala(2, 2, {'N': 'chimenea', 'S': 'puerta_romanica', 'O': 'ventana_romanica'}, columnas=True)
    pl += K.sala(1, 2, {'S': 'puerta_ojival'}, origen=(x0, 0, 0), omitir=('O',))
    pl += K.sala(1, 1, {'N': 'ventana_ojival_peq', 'S': 'ventana_lanceta', 'O': 'aspillera'}, origen=(x0, H, 0), suelo=False, techo=None)   # apoya en el techo de vigas de abajo
    add = lambda pid, x, y, z, yaw=0: pl.append(K.con_version(dict(pieza=pid, pos=[x, y, z], yaw=yaw)))
    # la torre acaba en una cornisa volada con su parapeto almenado encima
    pl += K.coronar(1, 1, 'cornisa', (x0, 2 * H, 0)) + K.coronar(1, 1, 'parapeto', (x0, 3 * H, 0))
    # escalera exterior adosada al muro este, subiendo hacia +Z (yaw -90 lleva el +X local a +Z)
    add('escalera_arco', 3 * M + 2 * T + K.STAIR_W / 2, 0, M, -90)
    # patio en ruinas delante de la sala oeste
    add('muro_ruina', -T - M / 2, 0, 2 * M + T / 2)
    add('poste', -M - 3 * T / 2, 0, 2 * M + T / 2)
    add('muro_humedo', -M - 3 * T / 2, 0, 2 * M - M / 2, -90)
    add('columna_rota', -2.6, 0, 2 * M + 2.0)
    add('columna_base', -1.0, 0, 2 * M + 3.0)
    return pl


def _nombre(pid, version):
    return f'{pid}_v{version}' if version else pid


def _ficha(pid, m):
    p = K.CATALOGO[pid]
    return dict(categoria=p.categoria, nombre=p.nombre, caja=[round(c, 4) for c in p.caja], limites=[[round(c, 4) for c in e] for e in p.limites()], ancla=p.ancla,
                params=p.params, partes=m['partes'], caras=m['faces'], triangulos=m['triangles'], caras_colision=m['collision_faces'],
                mesh_asset=f'{RES_PREFIX}/{pid}.obj', collision_asset=f'{RES_PREFIX}/{pid}_col.obj', visual_asset=f'{RES_PREFIX}/{pid}.glb',
                versiones=[dict(mesh_asset=f'{RES_PREFIX}/{n}.obj', visual_asset=f'{RES_PREFIX}/{n}.glb') for n in (_nombre(pid, v) for v in range(p.versiones))])


def main(out_dir: Path):
    demo = escena_demo()
    bad = K.solapes(demo)
    if bad:
        raise SystemExit(f"la escena de ejemplo tiene piezas solapadas: {[(demo[i]['pieza'], demo[j]['pieza']) for i, j in bad]}")
    mdir = out_dir / 'kit'
    mdir.mkdir(parents=True, exist_ok=True)
    catalogo, meshes, colisiones = {}, {}, {}
    for pid, p in K.CATALOGO.items():
        malla, metricas = K.exportar(pid, mdir / f'{pid}.obj', mdir / f'{pid}_col.obj', mdir / f'{pid}.glb')
        catalogo[pid] = _ficha(pid, {**metricas, 'partes': malla.get('parts') or 1})
        meshes[pid] = _triangles(malla, True)
        for v in range(1, p.versiones):          # misma colision: la de la pieza
            n = _nombre(pid, v)
            meshes[n] = _triangles(K.exportar(pid, mdir / f'{n}.obj', mdir / f'{pid}_col.obj', mdir / f'{n}.glb', version=v)[0], True)
        if p.detalle:
            colisiones[pid] = _triangles(K.build_colision(pid))
    modulo = dict(M=K.M, T=K.T, H=K.H, almena=K.MERLON_H, peldano=[K.STEP_TREAD, K.STEP_RISER], techo=K.TECHO_H)
    doc = dict(version=K.VERSION, modulo=modulo,
               marco='Y arriba, metros; origen en el centro de la huella en el suelo; +Z = cara exterior; yaw en grados (Godot: rotation.y)',
               catalogo=catalogo)
    (out_dir / 'catalogo.json').write_text(json.dumps(doc, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    (out_dir / 'escena_demo.json').write_text(json.dumps(demo, indent=1) + '\n', encoding='utf-8')
    data = json.dumps(dict(version=K.VERSION, modulo=modulo, catalogo=catalogo, meshes=meshes, colisiones=colisiones, demo=demo, texturas=_texturas()), separators=(',', ':'), ensure_ascii=False)
    (out_dir / 'catalogo.html').write_text(PLANTILLA.read_text(encoding='utf-8').replace('__DATA__;', data + ';'), encoding='utf-8')
    print(f'[Biblioteca_Modular] {len(catalogo)} piezas -> {out_dir}')


if __name__ == '__main__':
    main(Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE / 'out')

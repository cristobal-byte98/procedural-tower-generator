#!/usr/bin/env python3
"""Bake the `structures` (wall faces, floor and ceiling slabs) of a tower-scene JSON into .obj meshes with structure_engine.py and merge `mesh_asset` into <stem>.resolved.json.

usage: python build_tower_structure.py <tower.json> <out_dir> [res_prefix] [--kit]

--kit parte cada muro en modulos de la biblioteca (Biblioteca_Modular/kit_modular.py): los modulos iguales comparten malla.

Meshes go to <out_dir>/structures/<hash>.obj, cached by SHA-256 of kind + canonical spec, so identical archetypes share one file.
An earlier pillar resolution is retained. A required structure that cannot
be built fails the build with its owning ID instead of exposing box walls.
"""
from __future__ import annotations

import hashlib
import json
import sys
from dataclasses import asdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dataclasses import replace, dataclass, field
from structure_engine import SlabSpec, WallSpec, ArchSpec, StairSpec, generate, generate_wall, generate_stair, obj, validate, topology_errors
from tower_glb import write_glb
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "Biblioteca_Modular"))
import kit_engine as kit  # noqa: E402
import kit_modular  # noqa: E402

ALGORITHM = "structure_engine.py-4.4"
DEFAULT_PREFIX = "res://assets/generated/structures"


@dataclass(frozen=True)
class KitSpec:
    """Una pieza de la biblioteca modular (Biblioteca_Modular/kit_engine.py CATALOGO) con parametros opcionales."""
    pieza: str
    params: dict = field(default_factory=dict)


def to_spec(kind: str, raw: dict):
    if kind == 'kit':
        if raw.get('pieza') not in kit.CATALOGO: raise ValueError(f"unknown kit piece {raw.get('pieza')}")
        return KitSpec(raw['pieza'], dict(raw.get('params') or {}))
    if kind in ('arch','vault'): return ArchSpec(**raw)
    if kind == 'stair': return StairSpec(**raw)
    if kind in ('slab', 'floor', 'ceiling'): return SlabSpec.from_dict(raw)
    if kind == 'wall': return WallSpec.from_dict(raw)
    raise ValueError(f'unknown structure type {kind}')


def spec_hash(kind: str, spec, finish: str = None, look: int = 0) -> str:
    canon = json.dumps(asdict(spec), sort_keys=True, separators=(",", ":"))
    version = f"{ALGORITHM}|{kit.VERSION}" if kind == 'kit' or finish else ALGORITHM   # what the library draws is rebaked when it changes; plain walls and slabs keep their files
    if finish: kind = f"{kind}|{finish}"
    if look: kind = f"{kind}|v{look}"   # another arrangement of stones for the same piece
    return hashlib.sha256(f"{version}|{kind}|{canon}".encode()).hexdigest()[:16]


def process(input_json: Path, out_dir: Path, res_prefix: str = DEFAULT_PREFIX, modular: bool = False) -> Path:
    out = input_json.with_name(f"{input_json.stem}.resolved.json")
    doc = json.loads((out if out.exists() and out.stat().st_mtime >= input_json.stat().st_mtime else input_json).read_text(encoding="utf-8"))
    if modular:   # --kit: cada muro se parte en modulos reutilizables (Biblioteca_Modular/kit_modular.py); un manifiesto ya modulado no se vuelve a partir
        if not any(st.get('parent') for st in doc.get('structures', [])):
            summary = kit_modular.modulate_document(doc)
            print(f"[StructureEngine] --kit: {summary['muros']} muros -> {summary['segmentos']} modulos"
                  + (f", {summary['rejilla']} de {summary['rectos']} muros rectos en la rejilla" if summary['rejilla'] is not None else ''))
            if summary['conectores']:
                print(f"[StructureEngine] --kit: {summary['conectores']} pasillos y escaleras en piezas de la biblioteca"
                      + (f"; fuera de la rejilla: {', '.join(summary['sueltos'])}" if summary['sueltos'] else ''))
    sdir = out_dir / "structures"
    sdir.mkdir(parents=True, exist_ok=True)
    made = reused = 0
    for st in doc.get("structures", []):
        st.pop("mesh_asset", None)
        st.pop("mesh_error", None)
        try:
            spec = to_spec(st['kind'], st['spec'])
            finish = st.get('acabado')   # 'silleria': the library draws the visible mesh of this wall (kit/paramento.py); its collision stays the engine's
            if finish not in (None, 'silleria') or (finish and st['kind'] != 'wall'): raise ValueError(f'unknown finish {finish}')
            look = st.get('version', 0)   # which visible mesh of the piece goes here (kit/salas.py version_en); its collision file is shared by all of them
            if look and not (finish or isinstance(spec, KitSpec)): raise ValueError('only library pieces have versions')
            h, shared = spec_hash(st['kind'], spec, finish, look), spec_hash(st['kind'], spec, finish)
            path = sdir / f'{h}.obj'
            report = sdir / f'{h}.metrics.json'
            proxy = sdir / f'{shared}_col.obj'
            visual = sdir / f'{h}.glb'
            if all(p.is_file() for p in (path, report, proxy, visual)):
                metrics = json.loads(report.read_text(encoding='utf-8'))
                reused += 1
            elif isinstance(spec, KitSpec):
                _, metrics = kit.exportar(spec.pieza, path, proxy, visual, spec.params, look)
                report.write_text(json.dumps(metrics), encoding='utf-8')
                made += 1
            else:
                mesh = generate(spec)
                metrics = validate(mesh)
                problems = topology_errors(metrics)
                if metrics['fallback_reason']: problems.append(metrics['fallback_reason'])
                if any(metrics[k] for k in ('bad_edges','degenerate','duplicate_faces','unused_vertices')) or not metrics['outward'] or metrics['components'] != 1:
                    problems.append('invalid manifold')
                if problems: raise ValueError(', '.join(problems))
                if isinstance(spec, StairSpec):
                    collision = generate_stair(spec, ramp=True)
                elif isinstance(spec, ArchSpec):
                    collision = mesh
                elif isinstance(spec, WallSpec):
                    collision = generate_wall(spec, collision=True)
                else:
                    collision = generate(replace(spec, relief=0, rib_depth=0, state='intact'))
                check = validate(collision)
                if check['bad_edges'] or check['degenerate'] or not check['outward']:
                    raise ValueError('invalid collision proxy')
                if finish:
                    mesh = kit.paramento_spec(spec, look)
                    metrics = kit.comprobar(mesh, 'silleria')
                metrics['collision_faces'] = check['faces']
                obj(mesh, str(path))
                obj(collision, str(proxy))
                write_glb(mesh, visual)
                report.write_text(json.dumps(metrics), encoding='utf-8')
                made += 1
        except (ValueError, KeyError, TypeError) as exc:
            raise ValueError(f"{st.get('id')}: {exc}") from exc
        st['diagnostics'] = metrics
        for key, asset in [('mesh_asset',path), ('collision_asset',proxy), ('visual_asset',visual)]:
            st[key] = f"{res_prefix.rstrip('/')}/{asset.name}" 
    out.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
    print(f'[StructureEngine] {made} new, {reused} reused -> {out}')
    return out


if __name__ == "__main__":
    argv = [a for a in sys.argv[1:] if a != '--kit']
    if len(argv) < 2:
        sys.exit(__doc__)
    process(Path(argv[0]).resolve(), Path(argv[1]).resolve(), *argv[2:3], modular='--kit' in sys.argv)

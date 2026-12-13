#!/usr/bin/env python3
"""Bake the `structures` (wall faces, floor and ceiling slabs) of a tower-scene JSON into .obj meshes with structure_engine.py and merge `mesh_asset` into <stem>.resolved.json.

usage: python build_tower_structure.py <tower.json> <out_dir> [res_prefix]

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
from dataclasses import replace
from structure_engine import SlabSpec, WallSpec, ArchSpec, StairSpec, generate, generate_wall, generate_stair, obj, validate, topology_errors
from tower_glb import write_glb

ALGORITHM = "structure_engine.py-4.4"
DEFAULT_PREFIX = "res://assets/generated/structures"


def to_spec(kind: str, raw: dict):
    if kind in ('arch','vault'): return ArchSpec(**raw)
    if kind == 'stair': return StairSpec(**raw)
    if kind in ('slab', 'floor', 'ceiling'): return SlabSpec.from_dict(raw)
    if kind == 'wall': return WallSpec.from_dict(raw)
    raise ValueError(f'unknown structure type {kind}')


def spec_hash(kind: str, spec) -> str:
    canon = json.dumps(asdict(spec), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(f"{ALGORITHM}|{kind}|{canon}".encode()).hexdigest()[:16]


def process(input_json: Path, out_dir: Path, res_prefix: str = DEFAULT_PREFIX) -> Path:
    out = input_json.with_name(f"{input_json.stem}.resolved.json")
    doc = json.loads((out if out.exists() and out.stat().st_mtime >= input_json.stat().st_mtime else input_json).read_text(encoding="utf-8"))
    sdir = out_dir / "structures"
    sdir.mkdir(parents=True, exist_ok=True)
    made = reused = 0
    for st in doc.get("structures", []):
        st.pop("mesh_asset", None)
        st.pop("mesh_error", None)
        try:
            spec = to_spec(st['kind'], st['spec'])
            h = spec_hash(st['kind'], spec)
            path = sdir / f'{h}.obj'
            report = sdir / f'{h}.metrics.json'
            proxy = sdir / f'{h}_col.obj'
            visual = sdir / f'{h}.glb'
            if all(p.is_file() for p in (path, report, proxy, visual)):
                metrics = json.loads(report.read_text(encoding='utf-8'))
                reused += 1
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
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    process(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), *sys.argv[3:4])

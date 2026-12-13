#!/usr/bin/env python3
"""Bake the `pillars` of a tower-scene JSON into .obj meshes with pillar.py and write <stem>.resolved.json.

usage: python build_tower_pillars.py <tower.json> <godot_pillars_dir> [res_prefix]

Each pillar's `spec` (pillars_windows.js pillarSpec) is a pillar.py Spec plus a `stratum` tag. Meshes are cached by a hash of the
canonical Spec, so identical archetypes share one file. `mesh_asset` is added to every pillar of the resolved copy; the input is untouched.
"""
from __future__ import annotations

import hashlib
import json
import sys
from dataclasses import asdict, fields
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pillar import Spec, generate, surface_attributes, validate
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'Estructura_Generador'))
from structure_engine import obj
from tower_glb import write_glb

ALGORITHM = "pillar.py-1.4.0"
DEFAULT_PREFIX = "res://assets/generated/pillars"
_FIELDS = {f.name for f in fields(Spec)}


def to_spec(raw: dict) -> Spec:
    spec = Spec(**{k: v for k, v in raw.items() if k in _FIELDS})  # drops tower-only keys such as `stratum`
    if spec.radial not in (12, 24):
        raise ValueError(f"radial must be 12 or 24, got {spec.radial}")
    if spec.max_rings > 21:
        raise ValueError(f"max_rings must be <= 21, got {spec.max_rings}")
    return spec


def spec_hash(spec: Spec) -> str:
    canon = json.dumps(asdict(spec), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(f"{ALGORITHM}|{canon}".encode()).hexdigest()[:16]


def process(input_json: Path, out_dir: Path, res_prefix: str = DEFAULT_PREFIX) -> Path:
    doc = json.loads(input_json.read_text(encoding="utf-8"))
    out_dir.mkdir(parents=True, exist_ok=True)
    made = reused = 0
    for p in doc.get("pillars", []):
        spec = to_spec(p["spec"])
        h = spec_hash(spec)
        path = out_dir / f"{h}.obj"
        visual = path.with_suffix('.glb')
        if path.exists() and visual.exists():
            reused += 1
        else:
            mesh = generate(spec)
            m = validate(mesh)
            if m["bad_edges"] or m["degenerate"]:
                raise ValueError(f"{p.get('id')}: mesh is not clean ({m})")
            surface_attributes(mesh)
            obj(mesh, str(path))
            write_glb(mesh, visual)
            made += 1
        p['visual_asset'] = f"{res_prefix.rstrip('/')}/{visual.name}"
        p["mesh_asset"] = f"{res_prefix.rstrip('/')}/{h}.obj"
    out = input_json.with_name(f"{input_json.stem}.resolved.json")
    out.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
    print(f"[PillarEngine] {made} new .obj, {reused} reused -> {out}")
    return out


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    process(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), *sys.argv[3:4])

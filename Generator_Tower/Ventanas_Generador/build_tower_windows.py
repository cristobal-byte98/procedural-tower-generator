#!/usr/bin/env python3
"""Bake the `windows` of a tower-scene JSON into .obj meshes with window_engine.py and merge `mesh_asset` into <stem>.resolved.json.

usage: python build_tower_windows.py <tower.json> <out_dir> [res_prefix]

Meshes go to <out_dir>/windows/<hash>.obj, cached by SHA-256 of the canonical Spec, so identical archetypes share one file.
If a <stem>.resolved.json newer than the input exists (build_tower_pillars.py ran first) it is read and updated, so `pillars` and their `mesh_asset` are preserved;
otherwise the input is the base. The input itself is never touched. res_prefix defaults to res://assets/generated/windows.
"""
from __future__ import annotations

import hashlib
import json
import sys
from dataclasses import asdict, fields
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from window_engine import Spec, generate, obj, validate  # noqa: E402

ALGORITHM = "window_engine.py-1.0"
DEFAULT_PREFIX = "res://assets/generated/windows"
_FIELDS = {f.name for f in fields(Spec)}


def to_spec(raw: dict) -> Spec:
    return Spec(**{k: v for k, v in raw.items() if k in _FIELDS})  # drops tower-only keys


def spec_hash(spec: Spec) -> str:
    canon = json.dumps(asdict(spec), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(f"{ALGORITHM}|{canon}".encode()).hexdigest()[:16]


def process(input_json: Path, out_dir: Path, res_prefix: str = DEFAULT_PREFIX) -> Path:
    out = input_json.with_name(f"{input_json.stem}.resolved.json")
    doc = json.loads((out if out.exists() and out.stat().st_mtime >= input_json.stat().st_mtime else input_json).read_text(encoding="utf-8"))
    wdir = out_dir / "windows"
    wdir.mkdir(parents=True, exist_ok=True)
    made = reused = 0
    for w in doc.get("windows", []):
        if "spec" not in w:  # a legacy-only entry: nothing to bake, the viewer keeps its primitive solids
            continue
        spec = to_spec(w["spec"])
        h = spec_hash(spec)
        path = wdir / f"{h}.obj"
        if path.exists():
            reused += 1
        else:
            mesh = generate(spec)
            m = validate(mesh)
            if m["bad_edges"] or m["degenerate"] or m["ngons"] or not m["outward"]:
                raise ValueError(f"{w.get('id')}: mesh is not clean ({m})")
            obj(mesh, str(path))
            made += 1
        w["mesh_asset"] = f"{res_prefix.rstrip('/')}/{h}.obj"
    out.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
    print(f"[WindowEngine] {made} new .obj, {reused} reused -> {out}")
    return out


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    process(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), *sys.argv[3:4])

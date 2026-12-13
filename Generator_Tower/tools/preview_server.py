#!/usr/bin/env python3
"""Preview server for the tower viewer (default http://127.0.0.1:8765/).

Serves the repository as static files, plus one endpoint the viewer calls after it generates a slice:

    POST /api/resolve    body: tower-scene JSON (X.exportTowerJSONString)
                         -> the same document with a `mesh_asset` URL on every pillar, every window and every structure (wall face, floor or ceiling slab) that has a `spec`

The real PillarEngine meshes are baked into .cache/generated_assets/pillars/<hash>.obj and served from there; identical specs share one file.
meshes (Estructura_Generador/structure_engine.py) to .cache/generated_assets/structures/<hash>.obj. A structure the engine cannot mesh keeps its box solids
(`mesh_error` instead of `mesh_asset`).

usage: python tools/preview_server.py [--port 8765] [--bind 127.0.0.1]
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache" / "generated_assets"
URL_PREFIX = "/.cache/generated_assets"
MAX_BODY = 64 * 1024 * 1024


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.path.insert(0, str(path.parent))  # build_tower_pillars imports pillar.py as a sibling
    spec.loader.exec_module(mod)
    return mod


PILLARS = _load("build_tower_pillars", ROOT / "Generador_Pilares" / "PillarEngine" / "build_tower_pillars.py")
STRUCTURES = _load("build_tower_structure", ROOT / "Estructura_Generador" / "build_tower_structure.py")


def resolve(body: bytes) -> dict:
    doc = json.loads(body)
    if not isinstance(doc, dict):
        raise ValueError("body must be a tower-scene JSON object")
    key = hashlib.sha256(body).hexdigest()[:16]
    src = CACHE / "slices" / f"{key}.json"
    src.parent.mkdir(parents=True, exist_ok=True)
    src.write_bytes(body)
    out = PILLARS.process(src, CACHE / "pillars", f"{URL_PREFIX}/pillars")
    if doc.get("structures"):
        out = STRUCTURES.process(src, CACHE, f"{URL_PREFIX}/structures")
    return json.loads(out.read_text(encoding="utf-8"))


class Handler(SimpleHTTPRequestHandler):
    def do_POST(self):
        if self.path.split("?")[0] != "/api/resolve":
            return self.send_error(404)
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if not 0 < n <= MAX_BODY:
                return self.send_error(413 if n else 400)
            payload = json.dumps(resolve(self.rfile.read(n))).encode()
            status = 200
        except Exception as e:  # report to the viewer, which falls back to the primitive solids
            payload = json.dumps({"error": f"{type(e).__name__}: {e}"}).encode()
            status = 422
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--bind", default="127.0.0.1")
    a = ap.parse_args()
    srv = ThreadingHTTPServer((a.bind, a.port), partial(Handler, directory=str(ROOT)))
    print(f"tower preview on http://{a.bind}:{a.port}/  (assets cached in {CACHE})")
    srv.serve_forever()

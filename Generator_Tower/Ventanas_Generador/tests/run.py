"""Spec matrix for window_engine.py: every family x state x sill x splay must be watertight, outward, quads/tris only. Exit 1 on any failure."""
import itertools, json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from window_engine import RATIO, STATES, Spec, generate, validate

rows, failed = [], 0
for fam, st, sill, splay, vou, w in itertools.product(RATIO, STATES, (0.14, 0), (0, 0.15), (2, 6, 14, 30), (0.5, 1.2, 2.4)):
    s = Spec(seed=7, family=fam, width=w, height=w * 0.9 + w / 2 * RATIO[fam] + 0.5, sill_height=sill, reveal_splay=splay, voussoirs=vou, state=st)
    v = validate(generate(s))
    ok = v['bad_edges'] == 0 and v['degenerate'] == 0 and v['ngons'] == 0 and v['outward'] and v['components'] == 1 and v['unused_vertices'] == 0
    failed += not ok
    rows.append({'spec': s.__dict__, 'ok': ok, **v})
    if not ok: print('FAIL', s, v)
assert generate(Spec(seed=3, state='damaged')) == generate(Spec(seed=3, state='damaged')), 'deterministic'
assert generate(Spec(seed=3, state='damaged')) != generate(Spec(seed=4, state='damaged')), 'seed matters when damaged'
for bad in ({'family': 'round'}, {'width': 0.3}, {'state': 'burnt'}, {'reveal_splay': 0.5}, {'sill_height': 0.05}, {'height': 0.9}):
    try: generate(Spec(**{**Spec().__dict__, **bad})); print('accepted', bad); failed += 1
    except ValueError: pass
Path(__file__).with_name('results.json').write_text(json.dumps({'cases': len(rows), 'failed': failed}, indent=1))
print(f"{len(rows)} cases, {failed} failed")
sys.exit(1 if failed else 0)

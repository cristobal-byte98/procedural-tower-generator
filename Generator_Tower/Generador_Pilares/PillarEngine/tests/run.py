import sys,json,random
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from pillar import Spec,generate,validate
r=random.Random(42);out=[]
for i in range(210):
 s=Spec(seed=i,height=r.uniform(2,30),radius=r.uniform(.3,2.5),radial=r.choice([12,24]),max_rings=r.randint(6,21),flutes=r.choice([True,False]),base=r.choice([True,False]),capital=r.choice([True,False]),state=['intact','impact','water','split','lower','upper','headless'][i%7],damage=r.random(),position=r.uniform(.1,.9),angle=r.uniform(0,360))
 m=generate(s);a=validate(m);a['spec']=m['spec'];a['deterministic']=m==generate(s);a['pass']=not any(a[k] for k in ('bad_edges','degenerate','duplicate_vertices','duplicate_faces','ngons')) and a['volume']>0 and a['rings']<=s.max_rings and a['radial_max']<=s.radial and a['deterministic'];out.append(a)
Path(__file__).with_name('results.json').write_text(json.dumps(out,indent=2));print(sum(a['pass'] for a in out),len(out),max(a['gpu_tris'] for a in out),min(a['gpu_tris'] for a in out))

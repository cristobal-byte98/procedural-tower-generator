"""Deterministic reference mesh, Y up, metres. Python 3 standard library."""
import math, random, json, hashlib
from collections import Counter
from dataclasses import dataclass, asdict
@dataclass(frozen=True)
class Spec:
    seed:int=3
    height:float=10
    radius:float=.8
    radial:int=24
    max_rings:int=16
    flutes:bool=True
    base:bool=True
    capital:bool=True
    state:str='intact'
    damage:float=.65
    position:float=.6
    angle:float=285

def generate(s):
    if not (2<=s.height<=30 and .3<=s.radius<=2.5 and s.radial in (12,24) and 6<=s.max_rings<=21 and 0<=s.damage<=1 and .1<=s.position<=.9): raise ValueError('invalid specification')
    if s.state not in ('intact','impact','water','split','lower','upper','headless'): raise ValueError('invalid state')
    H,R,d=s.height,s.radius,s.damage; rng=random.Random(s.seed); phase=rng.random()*math.tau
    bh=min(.75*R,.15*H) if s.base else 0; ch=min(.65*R,.15*H) if s.capital else 0
    cy=H*s.position; gap=min(.4*H,R*(.4+2*d)); lo=max(.07*H,cy-gap/2); hi=min(.94*H,cy+gap/2)
    parts=[(0,H,False,False)]
    if d>0:
        if s.state=='split': parts=[(0,lo,False,True),(hi,H,True,False)]
        elif s.state=='lower': parts=[(0,lo,False,True)]
        elif s.state=='upper': parts=[(hi,H,True,False)]
        elif s.state=='headless': parts=[(0,min(H-ch,H*(1-.15*d)),False,True)]
    candidates=[]; rows=[[] for _ in parts]
    width=R*(.6+1.5*d)
    for k,(a,b,bl,bt) in enumerate(parts):
        rows[k]=[a,b]
        def put(y,p):
            if a+1e-5<y<b-1e-5: candidates.append((p,k,y))
        if bh: 
            for t,p in [(.22,70),(.5,69),(1,95)]:put(bh*t,p)
        if ch:
            put(H-ch,95);put(H-ch*.5,70)
        if s.flutes:put(bh+min(R*.25,H*.025),85);put(H-ch-min(R*.25,H*.025),85)
        if bl:put(a+min(R*.6,(b-a)*.3),99)
        if bt:put(b-min(R*.6,(b-a)*.3),99)
        if s.state=='impact' and d>0:
            for t in (0,-.5,.5,-1,1):put(cy+t*width,92-abs(t)*8)
        if s.state=='water' and d>0:
            for t in (.3,.8,1.6):put(bh+t*R,80)
    for p,k,y in sorted(candidates,reverse=True):
        if sum(map(len,rows))>=s.max_rings:break
        if all(abs(y-z)>1e-5 for z in rows[k]):rows[k].append(y)
    V=[];F=[];zones=[];rings=[]
    def face(q,z):F.append(q);zones.append(z)
    def profile(y):
        if bh and y<bh:return 1.35 if y<bh*.22 else 1.18 if y<bh*.5 else 1.0
        if ch and y>H-ch:return 1.15 if y<H-ch*.5 else 1.35
        return 1
    for k,(a,b,bl,bt) in enumerate(parts):
        rr=[];marked=set()
        for j,y in enumerate(sorted(rows[k])):
            broken=(j==0 and bl) or (j==len(rows[k])-1 and bt);body=bh+1e-5<y<H-ch-1e-5
            n=24 if s.radial==24 and body and (s.flutes or broken or s.state=='impact' and abs(y-cy)<width) else 12
            row=[]
            for i in range(n):
                t=math.tau*i/n;r=R*profile(y);yy=y;hit=False
                if s.flutes and body and n==24 and i%2:r-=R*.12
                if s.state=='water':r-=R*.15*d*math.exp(-y/(1.8*R))*(.65+.35*math.sin(3*t+phase)**2)
                if s.state=='impact':
                    da=math.atan2(math.sin(t-math.radians(s.angle)),math.cos(t-math.radians(s.angle)));q=math.hypot(da/(.65+d*.85),(y-cy)/width)*(1+.12*math.sin(7*t+phase));w=max(0,min(1,(1-q)/.28));target=R*(1-.65*d*max(0,min(1,(1-q)/.45))+.025*math.sin(9*t+phase));r=r*(1-w)+min(r,target)*w;hit=w>0
                if broken:
                    yy+=max(-.1*(b-a),min(.1*(b-a),R*d*(.35*math.sin(2*t+phase)+.15*math.sin(5*t+k))));r=min(r,R*(.89+.1*rng.random()));hit=True
                idx=len(V);row.append(idx);V.append([max(.2*R,r)*math.cos(t),yy,max(.2*R,r)*math.sin(t)])
                if hit:marked.add(idx)
            rr.append(row);rings.append(n)
        def emit(q):face(q,'fracture' if any(i in marked for i in q) else 'body')
        for a1,b1 in zip(rr,rr[1:]):
            if len(a1)==len(b1):
                for i in range(len(a1)):j=(i+1)%len(a1);emit([a1[i],b1[i],b1[j],a1[j]])
            else:
                rev=len(a1)>len(b1);a2,b2=(b1,a1) if rev else (a1,b1)
                for i in range(len(a2)):
                    j=(i+1)%len(a2)
                    for q in ([a2[i],b2[2*i],b2[2*i+1]],[a2[i],b2[2*i+1],b2[2*j],a2[j]]):emit(q[::-1] if rev else q)
        for end,row in enumerate((rr[0],rr[-1])):
            n=len(row);z='fracture' if (bl if end==0 else bt) else 'cap'
            qs=[[row[0],row[1],row[-1]]]+[[row[i],row[i+1],row[n-i-1],row[n-i]] for i in range(1,n//2-1)]+[[row[n//2-1],row[n//2],row[n//2+1]]]
            for q in qs:face(q if end==0 else q[::-1],z)
    # Correct outward winding: side construction is outward for Y-up; cap winding checked below.
    return dict(spec=asdict(s),vertices=V,faces=F,zones=zones,rings=rings,parts=len(parts))

def validate(m):
    V,F=m['vertices'],m['faces']; edges=Counter((a,b) for f in F for a,b in zip(f,f[1:]+f[:1])); und={tuple(sorted(e)) for e in edges};bad=sum(edges[a,b]!=1 or edges[b,a]!=1 for a,b in und)
    deg=0;vol=0
    for f in F:
        for i in range(1,len(f)-1):
            a,b,c=[V[j] for j in (f[0],f[i],f[i+1])];u=[b[k]-a[k] for k in range(3)];v=[c[k]-a[k] for k in range(3)];cross=lambda x,y:[x[1]*y[2]-x[2]*y[1],x[2]*y[0]-x[0]*y[2],x[0]*y[1]-x[1]*y[0]];deg+=math.hypot(*cross(u,v))<1e-10;vol+=sum(x*y for x,y in zip(a,cross(b,c)))/6
    return dict(vertices=len(V),edges=len(und),quads=sum(len(f)==4 for f in F),tris=sum(len(f)==3 for f in F),gpu_tris=sum(len(f)-2 for f in F),bad_edges=bad,degenerate=deg,duplicate_vertices=len(V)-len({tuple(round(x,8) for x in v) for v in V}),duplicate_faces=len(F)-len({tuple(sorted(f)) for f in F}),ngons=sum(len(f)>4 for f in F),volume=vol,radial_max=max(m['rings']),rings=len(m['rings']))

def surface_attributes(mesh):
    """Assign cylindrical coordinates with a split UV seam and planar caps."""
    mesh['uv'], mesh['materials'] = [], []
    for face,zone in zip(mesh['faces'],mesh['zones']):
        points = [mesh['vertices'][i] for i in face]
        angles = [math.atan2(z,x) for x,y,z in points]
        if max(angles)-min(angles) > math.pi:
            angles = [a+math.tau if a<0 else a for a in angles]
        if zone == 'cap' or max(y for x,y,z in points)-min(y for x,y,z in points) < 1e-6:
            tex = [(x,z) for x,y,z in points]
        else:
            tex = [(a*mesh['spec']['radius'], y) for a,(x,y,z) in zip(angles,points)]
        mesh['uv'].append(tex)
        mesh['materials'].append('fracture' if zone=='fracture' else 'cut_stone' if zone=='cap' else 'masonry_wall')
    return mesh


def obj(m,path):
    with open(path,'w') as f:
        f.write('# Y up; UV and normals not baked\n');f.writelines('v %.8f %.8f %.8f\n'%tuple(v) for v in m['vertices']);f.writelines('f '+' '.join(str(i+1) for i in q)+'\n' for q in m['faces'])
if __name__=='__main__':
    import argparse
    p=argparse.ArgumentParser();p.add_argument('--spec');p.add_argument('--out',default='pillar.obj');a=p.parse_args();s=Spec(**json.load(open(a.spec))) if a.spec else Spec();m=generate(s);print(json.dumps(validate(m),indent=2));obj(m,a.out)

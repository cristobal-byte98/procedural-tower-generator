'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {sectorDocument} = require('../src/sectors');
const {validateExport} = require('../src/export');
const make = (f,n)=>sectorDocument('alpha',f,n,{monuments:true});

test('arcades have paired supports, openings with jambs and aligned wells across five strata',()=>{
  const d = make(1,100);
  assert.equal(new Set(d.architecture.map(x=>x.stratum)).size,5);
  const supports = new Set(d.pillars.map(p=>p.id));
  for(const g of d.architecture) {
    const items = d.structures.filter(s=>s.floor===g.floor);
    const arches = items.filter(s=>s.id.includes('.arcade.'));
    assert.equal(arches.length,11);
    assert.ok(arches.find(s=>s.id===g.landmark).spec.span>6);
    for(const a of arches) {
      assert.ok(a.supports.every(id=>supports.has(id)));
      const y = a.world_position[1]-(g.floor-1)*4.5;
      assert.ok(y>=2.4-1e-6 && y+a.spec.rise+a.spec.thickness<=4.00001);
    }
    assert.ok(items.find(s=>s.id.endsWith('.ring1')).spec.openings.every(o=>o.kind==='door'));
    const openings = items.find(s=>s.id.endsWith('.ring2')).spec.openings.slice().sort((a,b)=>a.u-b.u);
    assert.equal(g.views.length,items.filter(s=>s.kind==='wall').flatMap(s=>s.spec.openings).filter(o=>o.kind==='window').length);
    assert.ok(g.views.every(v=>d.windowLegend[v.code] && v.from!==v.to));
    for(const hall of g.halls) {
      assert.ok(g.views.some(v=>v.to===hall.name && v.code==='A'));
      assert.equal(g.views.some(v=>v.to===hall.name && v.code==='P'),!!hall.bridge);
      assert.equal(hall.clearHeight,hall.levels===2?8.5:13);
      assert.equal(!!hall.bridge,hall.phase>0);
      assert.equal(hall.top,!!hall.channel);
      assert.ok(hall.base+hall.levels-1<=100);
      if(hall.phase) assert.ok(d.architecture[g.floor-2].halls.some(h=>h.name===hall.name));
    }
    for(let i=1;i<openings.length;i++) {
      const a=openings[i-1],b=openings[i];
      assert.ok(b.u-a.u-(a.width+b.width)/2>=0.45);
    }
    if(g.phase===0) assert.equal(g.well,undefined);
    if(g.phase>1) assert.deepEqual(g.well,d.architecture[g.floor-2].well);
  }
});

test('monument slices keep the same geometry, circulation and water supply',()=>{
  const d=make(62,4), other=make(63,3), basic=sectorDocument('alpha',62,4);
  assert.deepEqual(validateExport(d),[]);
  for(const key of ['structures','pillars','solids','architecture'])
    assert.deepEqual(d[key].filter(s=>s.floor>=63),other[key]);
  assert.deepEqual(d.traversals.filter(t=>t.kind==='staircase'||t.kind==='ladder'),
    basic.traversals.filter(t=>t.kind==='staircase'||t.kind==='ladder'));
  assert.equal(d.traversals.length,basic.traversals.length);
  assert.deepEqual(d.circulation.trapped,[]);
  assert.deepEqual(d.circulation.unreachable,[]);
  assert.equal(d.traversals.filter(t=>t.via).length,2*d.architecture.flatMap(g=>g.halls).filter(h=>h.bridge).length);
  assert.deepEqual(d.water,basic.water);
  assert.equal(basic.architecture,undefined);
});

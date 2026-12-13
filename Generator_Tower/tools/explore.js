const M=require('../src/model.js'),C=require('../src/connect.js');
const v=(x,y,z)=>({x,y,z});
const box=(id,c,s)=>({id,role:'support',type:'box',center:c,size:s,yawDeg:0});
function hall(id,pos,yaw,W,pts){return{id,name:id,shape:'box',position:pos,yawDeg:yaw,interior:{width:W,depth:6,height:4},shell:{wall:.5,floor:.5,ceiling:.4},
 support:{mode:'RESTS_ON',masses:[box(id+'.p',v(0,-2,0),v(W,3,6))]},connectionPoints:pts};}
const E={id:'P1',face:'+X',offset:0,sill:0,width:2,height:2.6};
const Wp=(w)=>({id:'P1',face:'-X',offset:0,sill:0,width:w,height:2.6});
const snap=x=>Math.round(x/.25)*.25;
function pair(yaw,dist,dy){
  const r=M.rotateY(v(8+dist,0,0),yaw);
  const A=hall('A',v(0,0,0),yaw,8,[E]);
  const B=hall('B',v(snap(r.x),dy,snap(r.z)),yaw,6,[Wp(2.2)]);
  const sp=[M.buildSpace(A),M.buildSpace(B)];
  const res=C.evaluateConnection(sp[0],sp[1],'P1','P1');
  return {sp,res};
}
for(const yaw of [0,15,30,45,75]) for(const [dist,dy] of [[0,0],[6,0],[5,2.5]]){
  const {sp,res}=pair(yaw,dist,dy);
  const c=res.chosen||res.ghost;
  console.log(yaw,dist,dy,res.edge.state,res.edge.connector,sp.map(s=>s.valid).join(),res.metrics.lateralOffset,res.metrics.horizontalDistance,'fail:',c.failed.join('|'));
}
console.log('--- cylinder');
const cyl=(id,pos,yaw,r,pts)=>({id,name:id,shape:'cylinder',position:pos,yawDeg:yaw,interior:{radius:r,height:4},shell:{wall:.5,floor:.5,ceiling:.4},
 support:{mode:'CANTILEVER',masses:[{id:id+'.col',role:'support',type:'cylinder',center:v(0,-2,0),radius:r*0.8,height:3,yawDeg:0}]},connectionPoints:pts});
function cpair(yaw,gap,dy,r,order){
  const A=hall('A',v(0,0,0),yaw,8,[E]);
  const pa=M.buildSpace(A).connectionPoints[0];
  const probe=M.buildSpace(cyl('B',v(0,0,0),yaw,r,[{id:'P6',segment:6,sill:0,width:1.6,height:2.6}]));
  const f=probe.connectionPoints[0];
  const n=pa.normal;
  const pos=v(snap(pa.position.x+n.x*gap-f.position.x),dy,snap(pa.position.z+n.z*gap-f.position.z));
  const B=cyl('B',pos,yaw,r,[{id:'P6',segment:6,sill:0,width:1.6,height:2.6}]);
  const sa=M.buildSpace(A),sb=M.buildSpace(B);
  const res=order? C.evaluateConnection(sb,sa,'P6','P1',{config:C.HARDENED}):C.evaluateConnection(sa,sb,'P1','P6');
  return {sa,sb,res};
}
for(const order of [0,1])for(const yaw of [0,15,30,45,75])for(const [gap,dy] of [[0,0],[6,0],[5,2.5]]){
  const {sa,sb,res}=cpair(yaw,gap,dy,4,order);const c=res.chosen||res.ghost;
  console.log(order,yaw,gap,dy,res.edge.state,res.edge.connector,sa.valid,sb.valid,res.metrics.lateralOffset,res.metrics.horizontalDistance,res.metrics.angleDeg,'fail:',c.failed.join('|'));
}
console.log('--- detail');
for (const [g,dy] of [[6,0],[5,2.5],[0,0]]) for (const yaw of [0,15,75]) {
 for (const order of [0,1]) {const {res}=cpair(yaw,g,dy,4,order);const c=res.chosen||res.ghost;
 console.log(order,yaw,g,dy,c.type,c.checks.filter(x=>!x.pass).map(x=>x.rule+':'+(x.detail||x.measured)).join(' || '));}}
{const {res,sb}=cpair(0,6,0,4,0);const c=res.ghost;const h=c.geometry.collisions[0];console.log(JSON.stringify(h.shape),JSON.stringify(c.geometry.solids[0]));}

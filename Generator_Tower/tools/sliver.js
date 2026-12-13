const M=require('../src/model.js'),C=require('../src/connect.js');
const {auditPair}=require('../test/helpers/validate.js');
const v=(x,y,z)=>({x,y,z});
const box=(id,c,s)=>({id,role:'support',type:'box',center:c,size:s,yawDeg:0});
function hall(id,pos,W,pts,D=6){return{id,name:id,shape:'box',position:pos,yawDeg:0,interior:{width:W,depth:D,height:4},shell:{wall:.5,floor:.5,ceiling:.4},
 support:{mode:'RESTS_ON',masses:[box(id+'.p',v(0,-2,0),v(W,3,D))]},connectionPoints:pts};}
const out={legacy:{n:0,acc:0,sliver:0,ex:[]},hardened:{n:0,acc:0,sliver:0,ex:[]}};
for(const sillA of [0,0.02,0.04])for(const sillB of [0,0.03])for(const offA of [-2,-1.5,-1,-0.5,0,0.5,1,1.5,2])for(const offB of [-2,-1,-0.4,0,0.4,1,2])for(const wA of [1,1.4,2])for(const wB of [1.2,2.2]){
  for(const prof of ['legacy','hardened']){
    const A=M.buildSpace(hall('A',v(0,0,0),8,[{id:'P1',face:'+X',offset:offA,sill:sillA,width:wA,height:2.6}]));
    const B=M.buildSpace(hall('B',v(8,0,0),6,[{id:'P1',face:'-X',offset:offB,sill:sillB,width:wB,height:2.6}]));
    const r=C.evaluateConnection(A,B,'P1','P1',{config:prof==='hardened'?C.HARDENED:{}});
    const o=out[prof];o.n++;
    if(r.chosen){o.acc++;const pieces=r.chosen.geometry.carved.flatMap(c=>c.pieces);const m=Math.min(...pieces.map(p=>Math.min(p.sx,p.sy,p.sz)));if(m<0.1){o.sliver++;if(o.ex.length<3)o.ex.push({sillA,sillB,offA,offB,wA,wB,m});}
      const pr=auditPair({spaces:[A,B],result:r});if(pr.length){o.bad=(o.bad||0)+1;if(!o.badEx)o.badEx=[sillA,sillB,offA,offB,wA,wB,pr[0]];}}
  }
}
console.log(JSON.stringify(out,null,1));

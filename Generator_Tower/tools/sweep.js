const S=require('../src/samples.js'),C=require('../src/connect.js'),M=require('../src/model.js');
const {auditPair}=require('../test/helpers/validate.js');
const rows={};
for(const b of ['box','cylinder'])for(const rev of [false,true])for(const [type,gap,dY] of [['direct',0,0],['corridor',6,0],['stairUp',5,2.5],['stairDown',5,-2.5]])
for(let yaw=0;yaw<360;yaw+=15){
  const p=S.edgePair({id:'X',name:'x',yaw,gap,dY,b,reverse:rev});
  const pair=C.buildPair(p);const r=pair.result;const c=r.chosen||r.ghost;
  const probs=auditPair(pair);
  const key=`${b} rev=${rev} ${type}`;
  (rows[key]=rows[key]||[]).push(`${yaw}:${r.edge.state[0]}${r.edge.state==='ACCEPTED'?'':'['+c.failed.join('|')+']'}${probs.length?'!!'+probs[0]:''}`);
}
for(const [k,v] of Object.entries(rows)){console.log(k);console.log('  '+v.filter(x=>!/:A$/.test(x)).join('  ')+'   (accepted='+v.filter(x=>/:A$/.test(x)).length+'/24)');}

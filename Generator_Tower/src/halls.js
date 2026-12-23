'use strict';

const rad = Math.PI/180;
const polar = (r,a,y)=>({x:r*Math.sin(a*rad),y,z:r*Math.cos(a*rad)});
const legend = {E:'Exterior', P:'Puente suspendido', A:'Caída del acueducto'};

function buildHalls(doc,deck,gallery) {
  const f=deck.floor, y=deck.world_position[1];
  const wall = n=>doc.structures.find(s=>s.id===deck.id.replace(/deck$/,'ring'+n));
  const middle=wall(2), facade=wall(3);
  doc.windowLegend = legend;
  gallery.views=[];
  gallery.halls=[];
  function view(surface,opening,code,from,to,targetRadius) {
    if(from===to || !legend[code]) throw Error('Invalid sightline');
    const angle=180+opening.u/surface.spec.radius/rad;
    const height=y+opening.y+opening.height*0.4;
    gallery.views.push({code,from,to,wall:surface.id,angle,
      origin:polar(code==='E'?15.45:9.85,angle,code==='E'?height:y+1.62),
      target:polar(targetRadius,angle,code==='P'?y+1.04:height)});
  }
  for(const o of facade.spec.openings) view(facade,o,'E','A3','exterior',19);

  for(const axis of [135,315]) {
    // End the hundred-storey tower with two complete pairs instead of an orphan.
    const levels=axis===135 || f>=97 ? 2 : 3;
    const phase=(f-1)%levels, base=f-phase;
    const name='H'+axis+'_'+base;
    const prefix=deck.id.replace(/deck$/,name+'.');
    const hall={name,axis,levels,phase,base,clearHeight:levels*4.5-0.5,
      fall:polar(15.19,axis+10,y),top:phase===levels-1};
    gallery.halls.push(hall);
    function window(shift,code,target) {
      const o={kind:'window',u:(axis+shift-180)*rad*12,y:1.12,width:1.48,
        height:2.32,profile:f<=45?'romanesque':'lancet'};
      if(middle.spec.openings.some(b=>Math.abs(o.u-b.u)<(o.width+b.width)/2+0.45)) return;
      middle.spec.openings.push(o);
      view(middle,o,code,'A2',name,target);
    }
    window(10,'A',15.19);
    if(phase) window(-8,'P',12.83/Math.cos(8*rad));
    // The local x coordinate is tangential. Local z points outwards.
    function local(x,h,z) {
      const p=polar(z,axis,y+h);
      p.x+=x*Math.cos(axis*rad);
      p.z-=x*Math.sin(axis*rad);
      return p;
    }
    function box(id,role,position,x,h,z,a=axis,tilt=0) {
      const s=Math.sin(a*rad/2), c=Math.cos(a*rad/2);
      const u=Math.sin(tilt/2),v=Math.cos(tilt/2);
      doc.solids.push({id:prefix+id,role,shape:'box',floor:f,position,size:{x,y:h,z},
        rotation:{yawDeg:a,quaternion:{x:s*u,y:s*v,z:c*u,w:c*v}}});
    }
    if(phase) {
      const hole={a0:axis-20,a1:axis+20,b0:12.36,b1:15.62};
      deck.spec={...deck.spec,holes:[...(deck.spec.holes||[]),hole]};
      const z=13.64, half=5.32;
      hall.bridge={start:local(-half,0,z),end:local(half,0,z),width:1.6};
      // Snap the circulation graph to the straight crossing rather than the arc.
      for(const edge of doc.traversals) {
        if(edge.kind!=='corridor' || !edge.a.startsWith(deck.id.split('-')[0]+'-A3-')) continue;
        for(const key of ['entry','exit']) {
          const v=edge[key];
          if(Math.hypot(v.x-polar(14,axis,y).x,v.z-polar(14,axis,y).z)<0.01) {
            edge[key]=local(0,0,z);
            edge.via=local(key==='exit'?-half:half,0,z);
          }
        }
      }
      box('bridge','plank',local(0,-0.105,z),2*half,0.21,1.6);
      // The end fences close only the shoulders of the opening.
      for(const sign of [-1,1]) {
        const a=axis+sign*20.45;
        for(const [r,len] of [[12.85,1.45],[15.6,0.7]])
          box('fence'+sign+'_'+r,'window_guard',polar(r,a,y+0.55),len,1.1,0.12,a+90);
        const edge=z+sign*0.74;
        box('rail'+sign,'window_guard',local(0,1.04,edge),2*half,0.10,0.10);
        box('brace'+sign,'rope',local(0,0.49,edge),2*half,0.10,0.10);
        // Parabolic main cables, hung from mirrored end towers.
        const sag = x=>1.23+1.92*(x/half)**2;
        for(let k=0;k<=10;k++) {
          const x=half*(k/5-1), h=sag(x), tower=k===0||k===10;
          const w=tower?0.17:0.10;
          box('hanger'+sign+'_'+k,tower?'pier':'rope',local(x,h/2,edge),w,h,w);
          if(k===10) continue;
          const dx=half/5, dy=sag(x+dx)-h;
          box('cable'+sign+'_'+k,'rope',local(x+dx/2,h+dy/2,edge),
            Math.hypot(dx,dy)+0.02,0.115,0.115,axis,Math.atan2(dy,dx));
        }
      }
    } else {
      // A fallen colonnade stays clear of the walking line and waterfall.
      for(let i=0;i<4;i++) {
        const a=axis-15+i*6, h=[2.25,1.18,0.46,0.81][i];
        box('ruinBase'+i,'pillar_plinth',polar(12.64,a,y+0.14),0.86,0.28,0.82,a);
        box('ruinPier'+i,'pier',polar(12.64,a,y+0.28+h/2),0.55,h,0.58,a);
        box('ruinCap'+i,'prop',polar(12.64,a,y+0.34+h),0.49,0.17,0.48,a+9,0.13*(i-1));
        for(let j=0;j<3;j++) {
          const pos=polar(13.13+0.11*Math.sin(i+j),a+j*1.5,y+0.13);
          box('debris'+i+'_'+j,'prop',pos,0.31,0.24,0.29,a+j*38,0.13*j);
        }
      }
      for(const sign of [-1,1]) {
        box('cisternX'+sign,'pier',polar(15.19,axis+10+sign*1.94,y+0.25),0.12,0.5,1.04,axis+10);
        box('cisternZ'+sign,'pier',polar(15.19+sign*0.49,axis+10,y+0.25),1.02,0.5,0.12,axis+10);
      }
    }
    if(hall.top) {
      hall.channel=[];
      box('inlet','pier',polar(15.45,axis-22,y+3.38),0.32,0.58,0.97,axis-22);
      for(let i=0;i<8;i++) {
        const a=axis-20+i*4, h=3.19-i*0.018;
        const length=2*15.19*Math.tan(2*rad);
        box('flume'+i,'pier',polar(15.19,a,y+h),length+0.03,0.18,0.68,a);
        for(const side of [-1,1]) {
          const r=15.19+side*0.295;
          box('lip'+i+'_'+side,'pier',polar(r,a,y+h+0.17),2*r*Math.tan(2*rad)+0.02,0.21,0.10,a);
        }
        box('corbel'+i,'pier',polar(15.45,a,y+h-0.2),0.23,0.22,0.96,a);
        hall.channel.push({position:polar(15.19,a,y+h+0.14),yaw:a*rad,length});
      }
    }
  }
}
module.exports={buildHalls};


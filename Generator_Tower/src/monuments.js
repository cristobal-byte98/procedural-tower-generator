'use strict';

const { stratumOf } = require('./tower100');
const { seedToInt } = require('./generate');
const rad = Math.PI / 180;
const point = (r, a, y) => ({x:r*Math.sin(a*rad), y, z:r*Math.cos(a*rad)});

// Floors share a vertical axis within each stratum, even across export boundaries.
// Values in metres except for the stack height (floors) and half-angle (degrees).
const profiles = {
  FOUNDATION_CISTERNS:  {stack:2, half:21, radius:0.37, spring:2.45, depth:0.52},
  INHABITED_GALLERIES:  {stack:3, half:26, radius:0.30, spring:2.60, depth:0.38},
  WIND_SHAFTS:          {stack:4, half:35, radius:0.30, spring:2.70, depth:0.36},
  HIGH_VAULTS:          {stack:5, half:40, radius:0.35, spring:2.40, depth:0.52},
  APEX_SPIRE:           {stack:2, half:18, radius:0.30, spring:2.65, depth:0.38},
};

function monumentFloor(doc, seed, floor, deck) {
  const stratum = stratumOf(floor);
  const p = profiles[stratum.id];
  const axis = 90 + 30 * (seedToInt(seed + '/axis/' + stratum.id) % 7);
  const y = deck.world_position[1];
  const prefix = deck.id.replace(/deck$/, 'arcade.');
  const phase = (floor-stratum.from) % p.stack;
  const gallery = {floor, stratum:stratum.id, axis, phase, landmark:prefix+'portal'};
  require('./halls').buildHalls(doc,deck,gallery);
  const ring = 7.22;
  const pier = a => prefix+'pier'+(a%360);
  // Omit one column to form a double bay facing the well.
  for (let a=0; a<360; a+=30) {
    if (a === axis) continue;
    const pos = point(ring,a,y);
    doc.pillars.push({id:pier(a),floor,world_position:[pos.x,y,pos.z],yaw:0,
      radius:p.radius,height:p.spring,replaces:[],spec:{seed:axis,height:p.spring,
        radius:p.radius,flutes:stratum.id==='INHABITED_GALLERIES',radial:24,damage:0}});
    const wide = a+30 === axis;
    const half = wide ? 30 : 15;
    const mid = a+half;
    const center = point(ring*Math.cos(half*rad),mid,y+p.spring);
    const thickness = wide ? 0.26 : 0.2;
    const span = 2*ring*Math.sin(half*rad)-thickness;
    doc.structures.push({id:wide?gallery.landmark:prefix+'bay'+a,kind:'arch',floor,
      world_position:[center.x,center.y,center.z],yaw:mid*rad,replaces:[],windows:[],
      supports:[pier(a),pier(a+2*half)],spec:{span,depth:p.depth,thickness,
        rise:4-p.spring-thickness-(wide?0:0.22),segments:wide?20:12}});
  }
  if (phase === 0) return gallery;
  const hole = {a0:axis-p.half,a1:axis+p.half,b0:3.99,b1:4.94};
  deck.spec = {...deck.spec, holes:[...(deck.spec.holes||[]),hole]};
  gallery.well = hole;
  // Solid parapets follow short chords just outside the opening.
  function parapet(name,r,a,len,yaw) {
    doc.solids.push({id:prefix+name,role:'window_guard',shape:'box',floor,
      position:point(r,a,y+0.55),size:{x:len,y:1.1,z:0.12},
      rotation:{yawDeg:yaw,quaternion:{x:0,y:Math.sin(yaw*rad/2),z:0,w:Math.cos(yaw*rad/2)}}});
  }
  const count = Math.ceil(p.half/5), half = p.half/count;
  for (const r of [hole.b0-0.07,hole.b1+0.07]) {
    for (let i=0;i<count;i++) {
      const a = hole.a0+(2*i+1)*half;
      parapet('rim'+Math.round(r*100)+'_'+i,r,a,2*r*Math.tan(half*rad)+0.02,a);
    }
  }
  for (const side of [-1,1]) {
    const a = axis+side*(p.half+0.9);
    parapet('end'+side,(hole.b0+hole.b1)/2,a,1.23,a+90);
  }
  return gallery;
}
module.exports = {monumentFloor};



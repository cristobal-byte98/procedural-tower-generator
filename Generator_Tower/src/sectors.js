'use strict';

// Optional physical circulation prototype. Each floor owns the stair leaving it.
// A sector is a navigable interval of a gallery, not a separate closed room.
const { circulation } = require('./cluster');
const { seedToInt } = require('./generate');
const rad = Math.PI / 180;
const at = (r, deg, y) => ({ x: r * Math.sin(deg * rad), y, z: r * Math.cos(deg * rad) });
const id = (f, ring, i) => 'P' + String(f).padStart(2, '0') + '-A' + ring + '-S' + String((i + 12) % 12 + 1).padStart(2, '0');

function sectorDocument(seed, first, count, {monuments=false}={}) {
  if (![first, count].every(Number.isInteger) || first < 1 || count < 1 || first + count > 101)
    throw new RangeError('Sector floors must be within 1..100');
  const pillars = [], solids = [], structures = [], traversals = [], sockets = [], spaces = [];
  const pitch = 4.5, radii = [3.5, 8, 12, 16];
  const edge = (a, b, kind, entry, exit, label) => {
    traversals.push({ id: a + '.' + label, a, b, entry, exit, kind, state: 'ACCEPTED',
      direction: 'BOTH', initialState: 'OPEN', bidirectional: true });
  };
  for (let f = first; f < first + count; f++) {
    const y = (f - 1) * pitch;
    const base = id(f, 1, 0);
    const add = (name, kind, spec, elevation = y) => structures.push({
      id: base + '.' + name, kind, floor: f, world_position: [0,elevation,0], yaw: 0,
      spec, replaces: [], windows: [],
    });
    const polar = { shape: 'polar', thickness: 0.5, relief: 0, rib_depth: 0, r_inner: 3.5, r_outer: 16, theta_start: 0, theta_end: 360 };
    // A shaft belongs to its upper deck. The lower floor owns its ladder.
    const cut = { a0:40, b0:9.4, a1:50, b1:10.6 };
    add('deck', 'floor', f % 3 === 0 ? { ...polar, holes:[cut] } : polar);
    const block = (name, role, position, size, yaw, element) => {
      solids.push({ id:base+'.'+name, role, floor:f, position, size, element, shape:'box',
        rotation:{yawDeg:yaw/rad,quaternion:{x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)}} });
    };
    if (f%3 === 2 && f < 100) {
      const a=id(f,2,1), element=a+'.ladder', angle=45*rad;
      const entry=at(10.05,45,y), exit=at(8.94,45,y+pitch);
      const point=(side,h) => {
        const p=at(9.52,45,y+h);
        return {x:p.x+side*Math.cos(angle),y:p.y,z:p.z-side*Math.sin(angle)};
      };
      for (const side of [-0.38,0.38])
        block('rail'+side,'ladder',point(side,2.7),{x:0.1,y:5.4,z:0.1},angle,element);
      for (let i=1;i<=15;i++)
        block('rung'+i,'ladder',point(0,i*0.3),{x:0.66,y:0.1,z:0.1},angle,element);
      edge(a,id(f+1,2,1),'ladder',entry,exit,'climb');
      const climb=traversals[traversals.length-1];
      Object.assign(climb,{element,tags:['SECRET_SHORTCUT'],zone:{type:'climb',bottom:entry,top:exit,
        front:at(1,45,0),climbWidth:0.9,climbDepth:0.8,pitchDeg:90}});
      sockets.push({id:element+'.bottom',kind:'LADDER_BOTTOM',position:entry,edge:climb.id},
        {id:element+'.top',kind:'LADDER_TOP',position:exit,edge:climb.id});
    }
    add('landing', 'floor', { ...polar, r_inner: 1.8, r_outer: 3.5, theta_start: -30, theta_end: 0 });
    if (f === 100) add('roof', 'ceiling', { ...polar, r_inner: 1.8 }, y + pitch);
    const rail = (name, radius, angle, width) => {
      const yaw = angle*rad;
      solids.push({ id:base+'.'+name, role:'window_guard', shape:'box', floor:f,
        position:at(radius,angle,y+1.04), size:{x:width,y:0.12,z:0.12},
        rotation:{yawDeg:angle,quaternion:{x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)}} });
    };
    for (let k=0;k<22;k++) rail('well'+k,3.6,k*15+7.5,0.96);
    const offset = seedToInt(String(seed) + '/gallery/' + f) % 12;
    for (let ring = 1; ring <= 3; ring++) {
      const radius = radii[ring], mid = (radius + radii[ring-1])/2;
      const openings = [];
      for (let i = 0; i < 12; i++) {
        const a = id(f, ring, i), deg = 30*i + 15;
        spaces.push(a);
        edge(a, id(f,ring,i+1), 'corridor', at(mid,deg,y), at(mid,deg+30,y), 'arc');
        // Keep radial doors on solid landings, outside the two atrium spans.
        const shiftDoor = monuments && ring===2 && (offset+4)%6===0 ? 1 : 0;
        if (ring < 3 && (i + offset + ring * 3 + shiftDoor) % 6 === 0) {
          openings.push({ kind:'door', u: (deg-180)*rad*radius, y:0, width:1.8, height:2.6 });
          edge(a, id(f,ring+1,i), 'direct_opening', at(radius-0.6,deg,y), at(radius+0.35,deg,y), 'radial');
        }
        if (ring === 3 && i % 2 === offset % 2 && !(monuments && i%6===4)) {
          const profile = f <= 15 ? 'rectangular' : f <= 60 ? 'romanesque' : 'lancet';
          const sill = f <= 15 ? 1.8 : f <= 60 ? 0.95 : 0.6;
          const width = f <= 15 ? 0.44 : 0.9;
          for (const shift of f <= 60 ? [0] : [-0.9,0.9]) {
            const u = (deg-180)*rad*radius + shift;
            if (sill < 1.1) rail('guard'+i+'_'+shift, radius-0.15, deg+shift/radius/rad,width);
            openings.push({kind:'window', u, y:sill, width, height:f<=15 ? 1.1 : f<=60 ? 1.8 : 2.9, profile});
          }
        }
        if (ring === 2 && i % 3 === 0)
          sockets.push({ id:a+'.torch', kind:'TORCH', position:at(radius-0.3,deg+9,y+1.8), yaw:(deg+189)*rad });
      }
      add('ring'+ring, 'wall', { form:'annular', radius, thickness:0.25, relief:0, height:4, theta_start:0, theta_end:360, openings });
    }
    // Radial ribs on four columns in the outer gallery. End pads sit on
    // the capital and on the inner face of the perimeter, clear of the bays.
    for (let i=0; i<12; i+=3) {
      const deg = i*30, support = id(f,3,i), p = at(12.6,deg,y);
      const pier = support+'.pier';
      pillars.push({ id:pier, floor:f, world_position:[p.x,y,p.z], yaw:0, radius:0.32, height:2.65,
        replaces:[], spec:{seed:offset, height:2.65, radius:0.32, flutes:false, radial:12, damage:0} });
      block('corbel'+i,'pier',at(15.56,deg,y+2.52),{x:0.52,y:0.26,z:0.38},deg*rad);
      const center = at(14.175,deg,y+2.65);
      structures.push({ id:support+'.rib', kind:'arch', floor:f, replaces:[], windows:[],
        world_position:[center.x,center.y,center.z], yaw:(deg-90)*rad,
        supports:[pier,base+'.ring3'], spec:{span:2.65,rise:0.95,depth:0.42,thickness:0.25,segments:8} });
    }
    if (f < 100) {
      const n = 24;
      add('spiral', 'stair', { count:n, width:1.7, inner_radius:1.8, sweep:330, riser:pitch/n, tread:2.65*330*rad/n, thickness:0.5 });
      const a = id(f,1,11);
      edge(a, id(f+1,1,11), 'staircase', at(2.65,0,y), at(2.65,330,y+pitch), 'ascent');
      sockets.push({ id:a+'.boundary', kind:'SECTOR_PORTAL', position:at(2.65,330,y+pitch), edge:a+'.ascent' });
    }
    sockets.push({id:base+'.enemy',kind:'ENEMY_SPAWN',position:at(10,75,y)},
      {id:base+'.chest',kind:'CHEST',position:at(14,195,y)});
    if (f === 1) sockets.push({id:base+'.water', kind:'WATER_PLANE',position:at(0,0,-0.35),radius:1.75});
    if (f === 1) sockets.push({id:base+'.start', kind:'PLAYER_START',position:at(14,15,y)});
  }
  const owned = new Set(spaces);
  const report = circulation(spaces, traversals.filter(e => owned.has(e.b)), spaces[0]);
  if (report.unreachable.length || report.trapped.length) throw new Error('Disconnected sector plan');
  const doc = {schema:'tower-scene/2',units:'m',axes:{up:'Y',handedness:'right'}, assetVersion:2,
    metadata:{seed,first,floorCount:count,reachability:report},spaces,structures,traversals,
    circulation:report,sockets,solids,pillars,
    water: sectorWater(first, count, pitch)};
  if (monuments) {
    const {monumentFloor} = require('./monuments');
    doc.architecture = structures.filter(s=>s.id.endsWith('.deck'))
      .map(deck=>monumentFloor(doc,seed,deck.floor,deck));
  }
  return doc;
}

// The upper boundary receives supply from the next slice. Flow is in litres/s.
function sectorWater(first, count, pitch) {
  const tanks = Array.from({length:count}, (_,i) => {
    const floor = first + count - 1 - i;
    return {floor, position:{x:floor % 2 ? 0.68 : -0.68, y:(floor-1)*pitch, z:0},
      capacity:600, initial:420, gate:1, outlet:90};
  });
  return {supply:72, pitch, tanks};
}
module.exports = { sectorDocument };

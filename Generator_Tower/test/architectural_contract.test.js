'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('../src/export');
const T = require('../src/tower100');
const { circulation } = require('../src/cluster');
const { structuresOf } = require('../src/structures');
const { sectorDocument } = require('../src/sectors');
const PW = require('../src/pillars_windows');

test('a missing rotunda facet never becomes a row of flat walls', () => {
  const slice = T.generateTowerSlice('alpha',1,3);
  const d = X.exportTowerJSON({...slice,slice});
  const floor = d.solids.find(s => s.id === 'R1.floor');
  const ring = d.structures.find(s => s.id === 'R1.ring');
  assert.equal(ring.spec.radius,floor.radius);
  assert.equal(ring.spec.thickness,0.25);
  assert.equal(ring.spec.theta_end-ring.spec.theta_start,360);
  const solids = d.solids.filter(s => s.space === 'R1' && !s.id.startsWith('R1.wall0'));
  assert.throws(() => structuresOf({solids, windows:[], PW, spaceCenters:new Map([['R1',floor.position]])}),
    e => e.room === 'R1' && e.code === 'ANNULAR_RECONSTRUCTION' && e.cause.includes('segment'));
});

test('a far-side lock allows return only when the player reaches its release', () => {
  const drop = {id:'drop',a:'a',b:'b',direction:'A_TO_B'};
  const gate = {id:'gate',a:'a',b:'b',initialState:'LOCKED',unlockFrom:'b'};
  assert.deepEqual(circulation(['a','b'],[drop],'a').trapped,['b']);
  assert.deepEqual(circulation(['a','b'],[drop,gate],'a').trapped,[]);
  assert.deepEqual(circulation(['a','b'],[gate],'a').unreachable,['b']);
});

test('sector slices preserve physical gallery and shaft ownership', () => {
  const d = sectorDocument('alpha',1,4);
  const adjacent = sectorDocument('alpha',3,2);
  assert.deepEqual(X.validateExport(d),[]);
  assert.deepEqual(d.structures.filter(s => s.floor >= 3),adjacent.structures);
  assert.equal(d.circulation.cycles,21);
  assert.deepEqual(d.circulation.trapped,[]);
  assert.equal(d.structures.filter(s => s.kind === 'wall').length,12);
  assert.equal(d.structures.find(s => s.floor === 3 && s.kind === 'floor').spec.holes.length,1);
  assert.equal(d.traversals.filter(e => e.kind === 'ladder').length,1);
});

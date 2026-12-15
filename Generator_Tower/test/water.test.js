'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {sectorDocument} = require('../src/sectors');

test('cisterns align across slice boundaries and stay inside spiral clearance', () => {
  const {water,sockets} = sectorDocument('alpha',1,6);
  assert.deepEqual(water.tanks.slice(0,3),sectorDocument('alpha',4,3).water.tanks);
  assert.equal(sockets.filter(s=>s.kind==='WATER_PLANE').length,1);
  for (const [i,t] of water.tanks.entries()) {
    assert.equal(t.floor,6-i);
    assert.ok(t.initial <= t.capacity && t.outlet > water.supply);
    assert.ok(Math.hypot(Math.abs(t.position.x)+0.69,1.03)<1.8);
    if (i) {
      const prev = water.tanks[i-1].position;
      assert.equal(prev.y-t.position.y,water.pitch);
      assert.equal(prev.x,-t.position.x);
    }
  }
});

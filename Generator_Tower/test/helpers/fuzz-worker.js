'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { fuzzOne } = require('./fuzz.js');
const { seeds, budgets, profiles } = workerData;
const out = [];
for (const profile of profiles) for (const budget of budgets) for (const seed of seeds) out.push(fuzzOne(seed, budget, profile));
parentPort.postMessage(out);

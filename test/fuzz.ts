import { test } from 'node:test';
import { fuzzFollowUps, fuzzMachines, fuzzMux, fuzzSshConfig, fuzzWindowsChaos } from './fuzz-harnesses.ts';

const baseSeed = process.env.SEED !== undefined ? Number(process.env.SEED) : (Date.now() ^ 0x9e3779b9) >>> 0;
const seeds = process.env.SEED !== undefined ? [baseSeed] : Array.from({ length: Number(process.env.FUZZ_SEEDS) || 5 }, (_, i) => (baseSeed + i * 7919) >>> 0);

test(`ssh-config randomized parser & Include traversal (seeds: ${seeds.join(', ')})`, async () => {
  for (const seed of seeds) await fuzzSshConfig({ seed, iterations: 30 });
});

test(`machines.json multi-home state machine & corruption resilience (seeds: ${seeds.join(', ')})`, () => {
  for (const seed of seeds) fuzzMachines({ seed, iterations: 12, steps: 80 });
});

test(`FollowUps local & remote state machine, crash recovery & malformed queues (seeds: ${seeds.join(', ')})`, async () => {
  for (const seed of seeds) await fuzzFollowUps({ seed, iterations: 20, steps: 70 });
});

test(`Windows & WindowHost event/RPC chaos (seeds: ${seeds.join(', ')})`, async () => {
  for (const seed of seeds) await fuzzWindowsChaos({ seed, iterations: 12, steps: 60 });
});

test(`Mux wire-chunking, backpressure & malformed-frame fuzzing (seeds: ${seeds.join(', ')})`, async () => {
  for (const seed of seeds) await fuzzMux({ seed, iterations: 20 });
});

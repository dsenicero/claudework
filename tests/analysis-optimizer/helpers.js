// Shared fixtures for tests/analysis-optimizer.
import { hashSeed } from '../../src/core/rng.js';
import { playSeed } from '../../src/analysis/montecarlo.js';
import { defaultPlay } from '../../src/offense/playbuilder.js';

export const demoPlay = () => defaultPlay();

/** Recursively freeze plain data (to prove a function does not mutate its input). */
export function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

/** Uniform [0, 1) from any mix of values (deterministic). */
export function unit(...parts) {
  return hashSeed(...parts) / 4294967296;
}

/**
 * A stand-in for the engine: a "play" is any object { key, bonus?, int? }. The yards of a play depend on the seed
 * (shared luck, so paired seeds matter), on the play's own luck (so candidates differ seed by seed) and on `bonus`.
 * Rows have the shape of montecarlo.resultRow.
 */
export function fakeRow(play, seed, i) {
  const shared = (unit('shared', seed) - 0.5) * 16;
  const own = (unit('own', seed, play.key) - 0.5) * 12;
  const yards = Math.round((6 + shared + own + (play.bonus || 0)) * 100) / 100;
  const intercepted = unit('int', seed, play.key) < (play.int || 0);
  return {
    i, seed, coverageId: null, outcome: intercepted ? 'interception' : yards > 0 ? 'complete' : 'incomplete',
    yards: intercepted || yards <= 0 ? 0 : yards, airYards: 0, yac: 0, targetId: play.target || 'Z', receiverId: null, interceptedById: null,
    timeToThrow: 2.5, timeToPressure: null, pressured: false, sacked: false, qbHit: false, scrambled: false, touchdown: false,
    firstDown: yards >= 10, turnover: intercepted, endX: 0, endY: 0, catchX: null, catchY: null, ticks: 100, duration: 1.6,
  };
}

/** N candidates { id: 'c<k>', plays: [{ key, bonus }] } with the given bonus per index (default 0). */
export function fakeCandidates(n, bonus) {
  const out = [];
  for (let k = 0; k < n; k++) out.push({ id: `c${k}`, plays: [{ key: `c${k}`, bonus: (bonus && bonus[k]) || 0 }], data: { k } });
  return out;
}

export const fakeBaseline = () => ({ plays: [{ key: 'base', bonus: 0 }] });

/** What a search result must agree on to count as "the same answer". */
export function essence(result) {
  return JSON.stringify({ status: result.status, plays: result.plays, baseline: result.baseline, ranked: result.ranked.map((r) => [r.id, r.rank, r.reached, r.eliminated, r.train, r.heldOut]) });
}

/**
 * A Worker-like object that speaks the batch worker's protocol (src/ui/batch.worker.js) but simulates with `rowFn`.
 * opts = { ready (default true), failOnRun (the n-th run message kills the worker), delay (ms per message) }
 */
export function fakeWorker(rowFn, opts) {
  const o = { ready: true, failOnRun: 0, ...(opts || {}) };
  const w = { terminated: false, runs: 0, onmessage: null, onerror: null, cancelled: new Set() };
  const toPage = (m) => setTimeout(() => { if (!w.terminated && w.onmessage) w.onmessage({ data: JSON.parse(JSON.stringify(m)) }); }, 0);
  w.postMessage = (m) => {
    const msg = JSON.parse(JSON.stringify(m));
    if (msg.type === 'cancel') { w.cancelled.add(msg.id); return; }
    if (msg.type !== 'run') return;
    w.runs++;
    if (o.failOnRun && w.runs === o.failOnRun) {
      setTimeout(() => { if (!w.terminated && w.onerror) w.onerror({ preventDefault() {} }); }, 0);
      return;
    }
    // two slices, so a cancel message can land between them
    const half = Math.ceil(msg.opts.n / 2);
    const rows = [];
    const run = (from, to) => { for (let i = from; i < to; i++) rows.push(rowFn(msg.play, playSeed(msg.opts.seedBase, i), i)); };
    setTimeout(() => {
      if (w.terminated) return;
      run(0, half);
      toPage({ type: 'progress', id: msg.id, done: rows.length, total: msg.opts.n });
      setTimeout(() => {
        if (w.terminated) return;
        const stop = w.cancelled.has(msg.id);
        if (!stop) run(half, msg.opts.n);
        toPage({ type: 'done', id: msg.id, result: { n: rows.length, requested: msg.opts.n, cancelled: stop, plays: rows } });
      }, 0);
    }, 0);
  };
  w.terminate = () => { w.terminated = true; };
  if (o.ready) toPage({ type: 'ready' });
  return w;
}

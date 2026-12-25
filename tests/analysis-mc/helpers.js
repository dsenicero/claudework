// Shared fixtures for tests/analysis-mc.
import { defaultPlay } from '../../src/offense/playbuilder.js';
import { createLabHandler } from '../../src/ui/montecarlo.worker.js';

export const demoPlay = () => defaultPlay();

/** Rows without the spatial samples (what a plain batch produces). */
export const plain = (rows) => rows.map((r) => {
  const c = { ...r };
  delete c.sp;
  return c;
});

/**
 * A Worker-like object backed by the real lab worker handler; messages are structured-cloned (JSON) and delivered
 * asynchronously, like a real worker. opts = { ready (default true), failAfterRows (worker dies after that many
 * 'rows' messages), failOnRun }
 */
export function fakeLabWorker(opts) {
  const o = { ready: true, failAfterRows: -1, failOnRun: false, ...(opts || {}) };
  const w = { terminated: false, posted: [], onmessage: null, onerror: null, rowMessages: 0 };
  const toPage = (m) => setTimeout(() => {
    if (w.terminated || w.dead) return;
    if (m.type === 'rows') {
      if (o.failAfterRows >= 0 && w.rowMessages >= o.failAfterRows) {
        w.dead = true;
        if (w.onerror) w.onerror({ preventDefault() {} });
        return;
      }
      w.rowMessages++;
    }
    if (w.onmessage) w.onmessage({ data: JSON.parse(JSON.stringify(m)) });
  }, 0);
  const handler = createLabHandler(toPage, { pause: () => new Promise((r) => setTimeout(r, 0)) });
  w.postMessage = (m) => {
    w.posted.push(m);
    const copy = JSON.parse(JSON.stringify(m));
    setTimeout(() => {
      if (w.terminated || w.dead) return;
      if (o.failOnRun && copy.type === 'run') { if (w.onerror) w.onerror({ preventDefault() {} }); return; }
      handler(copy);
    }, 0);
  };
  w.terminate = () => { w.terminated = true; };
  if (o.ready) toPage({ type: 'ready' });
  return w;
}

// Browser harness for the shared Phase 3 helpers (charts.js, storage.js, batchClient.js). NOT part of the app:
// tests/ui/harness/run.mjs bundles this file as its own page and drives it with Playwright.
import { lineChart, barChart, heatGrid } from '../../../src/ui/charts.js';
import { storageGet, storageSet, storageRemove, storageInfo, downloadJson, openJsonFile } from '../../../src/ui/storage.js';
import { startBatch, workerSupport } from '../../../src/ui/batchClient.js';
import { createStore } from '../../../src/ui/store.js';
import { h } from '../../../src/ui/widgets.js';

function start() {
  const root = document.getElementById('app');
  root.textContent = '';
  const page = h('div', { class: 'gl-panel', style: { padding: '12px', maxWidth: '640px', margin: '0 auto', overflowY: 'auto', height: '100%' } });
  root.appendChild(page);

  const line = lineChart({ title: 'Separation over time', xLabel: 'Time (s)', yLabel: 'Yards', yZero: true, gl: 'demo-line' });
  const pts = (f) => Array.from({ length: 41 }, (_, i) => ({ x: i * 0.1, y: f(i * 0.1) }));
  line.set({
    series: [
      { name: 'Z dig', points: pts((t) => 1 + 2.2 * Math.abs(Math.sin(t * 1.3))) },
      { name: 'X post', points: pts((t) => (t > 1.4 && t < 1.8 ? null : 0.6 + t * 0.9)) },
      { name: 'H seam', points: pts((t) => 3.5 - t * 0.5) },
    ],
    markers: [{ x: 2.6, label: 'Throw' }],
  });
  const bars = barChart({ title: 'Target share', valueLabel: 'Share of targets (%)', horizontal: true, gl: 'demo-bars', format: (v) => `${Math.round(v)}%`, onSelect: (c) => { window.__DEMO.selectedBar = c; } });
  bars.set({ categories: ['Z (dig)', 'X (post)', 'H (seam)', 'Y (shallow cross)', 'RB (check-down)'], series: [{ name: 'Targets', values: [41, 22, 9, 18, 10] }] });
  const outcomes = barChart({ title: 'Yards per play by coverage', valueLabel: 'Yards', categoryLabel: 'Coverage', gl: 'demo-grouped' });
  outcomes.set({
    categories: ['Cover 1', 'Cover 2', 'Cover 3', 'Quarters', 'Cover 0'],
    series: [{ name: 'Play A', values: [6.2, 4.1, 7.9, 3.3, -1.2] }, { name: 'Play B', values: [5.1, 6.4, 5.2, 4.8, 9.6] }],
  });
  const stacked = barChart({ title: 'Outcomes (stacked)', stacked: true, horizontal: true, gl: 'demo-stacked', format: (v) => `${Math.round(v)}%` });
  stacked.set({
    categories: ['Cover 1', 'Cover 3', 'Tampa 2'],
    series: [{ name: 'Complete', values: [58, 64, 49] }, { name: 'Incomplete', values: [27, 24, 35] }, { name: 'Sack', values: [9, 8, 11] }, { name: 'Interception', values: [6, 4, 5] }],
  });
  const heat = heatGrid({ title: 'Completion % (concept x coverage)', valueLabel: 'Completion %', format: (v) => `${Math.round(v)}`, gl: 'demo-heat', onSelect: (c) => { window.__DEMO.selectedCell = c; heat.select(c.row, c.col); } });
  heat.set({
    rows: ['Dagger', 'Mesh', 'Four Verticals', 'Smash'],
    cols: ['Cover 1', 'Cover 2', 'Cover 3', 'Quarters', 'Cover 0'],
    values: [[61, 48, 72, 44, 39], [70, 66, 63, 58, 52], [35, 51, 29, null, 46], [57, 38, 60, 55, 41]],
  });
  const delta = heatGrid({ title: 'Yards vs baseline (diverging)', scale: 'diverging', valueLabel: 'Yards gained or lost', format: (v) => (v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1)), gl: 'demo-div' });
  delta.set({ rows: ['Speed +10', 'Route running +10'], cols: ['Cover 1', 'Cover 3', 'Tampa 2'], values: [[1.8, 0.4, -0.3], [0.9, -1.6, 0]] });
  const empty = lineChart({ title: 'Empty chart', emptyText: 'Run a simulation to see this chart.', height: 90, gl: 'demo-empty' });
  for (const c of [line, bars, outcomes, stacked, heat, delta, empty]) page.appendChild(c.el);

  const openBtn = h('button', { class: 'gl-btn', text: 'Open JSON', dataset: { gl: 'demo-open' }, on: { click: () => { openJsonFile().then((r) => { window.__DEMO.opened = r; }); } } });
  const saveBtn = h('button', { class: 'gl-btn', text: 'Download JSON', dataset: { gl: 'demo-download' }, on: { click: () => { window.__DEMO.downloaded = downloadJson('Demo play: export.json', { hello: 'world', n: 3 }); } } });
  page.appendChild(h('div', { style: { display: 'flex', gap: '8px', padding: '12px 0' } }, openBtn, saveBtn));

  const store = createStore();
  window.__DEMO = {
    charts: { line, bars, outcomes, stacked, heat, delta, empty },
    storage: { storageGet, storageSet, storageRemove, storageInfo },
    workerSupport,
    runBatch(opts) {
      const seen = [];
      const job = startBatch(store.getState().play, { ...opts, onProgress: (done, total, mode) => { seen.push([done, total, mode]); if (opts.cancelAt && done >= opts.cancelAt) job.cancel(); } });
      return job.promise.then((r) => ({ mode: r.mode, n: r.n, cancelled: r.cancelled, requested: r.requested, progress: seen.length, plays: r.plays, stats: r.stats }));
    },
  };
  window.__DEMO_OK = true;
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}

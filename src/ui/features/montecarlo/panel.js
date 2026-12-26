// GRIDIRON LAB - Monte Carlo lab panel (bottom region on desktop, Analyze tab on a phone).
//
// Three tabs in one panel:
//   Batch            run 10 / 100 / 1,000 / 10,000 simulations of the current play; statistics with 95 % ranges
//   Coverage matrix  the same play, the same seeds, against every (chosen) coverage; sortable, tap a cell to watch one
//   Heatmaps         where things happened in the batch, drawn on the field by the 'montecarlo-heat' overlay
//
// The panel never computes a statistic itself: every number comes from model.state (counted from completed rows by
// src/analysis/montecarlo.js / heatmap.js). Its controls change either a batch setting (how many plays, which seed
// base, which coverages), a view setting (sort order, heat layer, cell size) or the play itself (load a coverage,
// replay a seed through the store's own runSim).

import { COVERAGES } from '../../../defense/coverages.js';
import { pickRow, PICK_KINDS, OUTCOME_KEYS, SMALL_SAMPLE_N } from '../../../analysis/montecarlo.js';
import { HEAT_LAYERS, getHeatLayer, MIN_RATE_COUNT } from '../../../analysis/heatmap.js';
import { barChart, chartColor, CHART_OTHER_COLOR, sequentialColor, inkOn } from '../../charts.js';
import { heatColor } from './heatOverlay.js';
import {
  BATCH_SIZES, MATRIX_SIZES, MATRIX_COLUMNS, OUTCOME_LABELS, PICK_LABELS, describeProgress, matrixRows, sortMatrixRows, bestWorst,
  cellTone, hottestCells, describeSpot,
} from './model.js';

export const HEAT_OVERLAY_ID = 'montecarlo-heat';

/** Fixed colour per outcome (colour follows the entity, never its rank). */
export const OUTCOME_COLORS = Object.freeze({
  complete: chartColor(5), incomplete: CHART_OTHER_COLOR, interception: chartColor(7), sack: chartColor(1),
  scramble: chartColor(2), throwaway: chartColor(3), timeout: chartColor(6),
});

const COVERAGE_LABELS = COVERAGES.reduce((m, c) => { m[c.id] = c.label; return m; }, {});
const ALL_COVERAGE_IDS = COVERAGES.map((c) => c.id);

const TILES = [
  { key: 'completionPct', ci: 'completionPct', label: 'Completion %', unit: 'pct', note: 'completions / pass attempts' },
  { key: 'yardsPerPlay', ci: 'yardsPerPlay', label: 'Yards per play', unit: 'yd', note: 'all dropbacks; sacks count as losses' },
  { key: 'yardsPerAttempt', ci: 'yardsPerAttempt', label: 'Yards per attempt', unit: 'yd', note: 'completion yards / pass attempts' },
  { key: 'intPct', ci: 'intPct', label: 'Interception %', unit: 'pct', note: 'per dropback' },
  { key: 'sackPct', ci: 'sackPct', label: 'Sack %', unit: 'pct', note: 'per dropback' },
  { key: 'pressurePct', ci: 'pressurePct', label: 'Pressure %', unit: 'pct', note: 'dropbacks with pressure on the QB' },
  { key: 'explosivePct', ci: 'explosivePct', label: 'Explosive %', unit: 'pct', note: 'gains of 20+ yards' },
  { key: 'firstDownPct', ci: 'firstDownPct', label: 'First down %', unit: 'pct', note: 'reached the marker for this down & distance' },
  { key: 'avgTimeToThrow', ci: 'timeToThrow', label: 'Time to throw', unit: 's', note: 'snap to release, plays with a throw' },
  { key: 'separation', ci: 'separation', fromCi: true, label: 'Separation at the throw', unit: 'yd', note: 'intended receiver to nearest defender at release' },
  { key: 'avgAirYards', ci: 'airYards', label: 'Air yards', unit: 'yd', note: 'per completion, line to catch point' },
  { key: 'avgYac', ci: 'yac', label: 'Yards after catch', unit: 'yd', note: 'per completion' },
  { key: 'medianYards', ci: null, label: 'Median yards', unit: 'yd', note: 'half the plays gained more, half less' },
];

function whole(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function fmtValue(v, unit) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '-';
  if (unit === 'pct') return `${v.toFixed(1)}%`;
  if (unit === 's') return `${v.toFixed(2)} s`;
  return v.toFixed(1);
}

function fmtRange(ci, unit) {
  if (!ci || !(ci.n > 0)) return 'no plays of this kind yet';
  const d = unit === 's' ? 2 : 1;
  const lo = ci.lo.toFixed(d);
  const hi = ci.hi.toFixed(d);
  return `95% range ${lo} to ${hi}${unit === 'pct' ? '%' : unit === 's' ? ' s' : ''}`;
}

/** Mount the panel. `lab` = { model, heatOn() -> bool, setHeat(bool) }. */
export function mountLabPanel(el, ctx, lab) {
  const { h, w, actions, dispatch, getState, toast } = ctx;
  const model = lab.model;
  const charts = [];
  let tab = 'batch';
  let frame = 0;
  let dead = false;
  const seen = {}; // what each part was last painted for

  const note = (text, cls) => h('p', { class: `gl-montecarlo__note${cls ? ` ${cls}` : ''}`, text });

  // ---- shared: replay a row of a batch on the field ----------------------------------------------------------
  function replayRow(row, coverageId, what, stale) {
    if (!row) return;
    const before = getState().play;
    if (coverageId && before.defense.coverageId !== coverageId) dispatch(actions.setCoverage(coverageId, { rerun: false }));
    dispatch(actions.runSim({ seed: row.seed, autoplay: true }));
    const simErr = getState().sim.error;
    if (simErr) {
      toast(`That play could not be replayed. ${simErr}`, { kind: 'bad', ms: 5200 });
      return;
    }
    const r = getState().sim.result;
    const same = !!r && r.outcome === row.outcome && Math.abs(r.yards - row.yards) < 0.011;
    const vs = coverageId ? ` vs ${COVERAGE_LABELS[coverageId] || coverageId}` : '';
    if (same) toast(`Replaying ${what}${vs}: play ${row.i + 1} of the batch (seed ${row.seed}).`, { kind: 'info' });
    else if (stale) toast('The play has changed since this batch ran, so this seed now plays out differently. Run the batch again for matching numbers.', { kind: 'bad', ms: 5200 });
    else toast(`Seed ${row.seed} was replayed, but it did not reproduce the batch result.`, { kind: 'bad', ms: 5200 });
  }

  // ---- tab strip ------------------------------------------------------------------------------------------------
  const tabs = w.tabs({
    label: 'Monte Carlo lab',
    items: [{ id: 'batch', label: 'Batch', icon: 'chart' }, { id: 'matrix', label: 'Coverage matrix', icon: 'grid' }, { id: 'heat', label: 'Heatmaps', icon: 'target' }],
    value: tab,
    onChange: (id) => {
      tab = id;
      tabs.set(id);
      showTab();
      schedule();
    },
  });
  tabs.el.querySelectorAll('[data-tab]').forEach((b) => { b.dataset.gl = `montecarlo-tab-${b.dataset.tab}`; });

  const banner = h('p', { class: 'gl-montecarlo__estimate', dataset: { gl: 'montecarlo-estimate' } },
    h('strong', { text: 'Simulated estimate. ' }),
    'Every number here is counted from completed simulations of this play by this engine. It is not an NFL statistic and has not been validated against real games.');

  // ---- Batch tab ------------------------------------------------------------------------------------------------
  const nSeg = w.segmented({
    label: 'Number of simulations',
    options: BATCH_SIZES.map((n) => ({ value: n, label: whole(n), dataset: { gl: `montecarlo-n-${n}` } })),
    value: model.state.settings.n,
    onChange: (v) => model.set({ n: Number(v) }),
  });
  nSeg.el.dataset.gl = 'montecarlo-n';
  const seedInput = w.numberInput({
    label: 'First seed', min: 0, max: 4294967295, step: 1, compact: true, dataset: { gl: 'montecarlo-seed' },
    title: 'Play i of the batch uses a seed derived from this number and i. Same play + same first seed + same count = the same batch, every time.',
    onChange: (v) => model.set({ seedBase: Math.floor(v) >>> 0 }),
  });
  const runBtn = w.button({ label: 'Run batch', icon: 'play', variant: 'primary', dataset: { gl: 'montecarlo-run' }, onClick: () => { model.runBatch(getState().play); } });
  const cancelBtn = w.button({ label: 'Cancel', variant: 'danger', dataset: { gl: 'montecarlo-cancel' }, onClick: () => model.cancel('batch') });
  const prog = w.progress({ label: '' });
  prog.el.dataset.gl = 'montecarlo-progress';
  const status = h('p', { class: 'gl-montecarlo__status', dataset: { gl: 'montecarlo-status' }, attrs: { role: 'status', 'aria-live': 'polite' } });
  const staleEl = h('p', { class: 'gl-montecarlo__flag is-stale', dataset: { gl: 'montecarlo-stale' }, hidden: true });
  const warnEl = h('p', { class: 'gl-montecarlo__flag is-warn', dataset: { gl: 'montecarlo-warning' }, hidden: true });
  const context = h('p', { class: 'gl-montecarlo__context', dataset: { gl: 'montecarlo-context' } });

  const tileEls = {};
  const tiles = h('div', { class: 'gl-montecarlo__tiles', dataset: { gl: 'montecarlo-stats' } }, TILES.map((t) => {
    const value = h('div', { class: 'gl-montecarlo__tile-value', text: '-' });
    const range = h('div', { class: 'gl-montecarlo__tile-range', text: '' });
    tileEls[t.key] = { value, range };
    return h('div', { class: 'gl-montecarlo__tile', title: t.note, dataset: { gl: `montecarlo-stat-${t.key}` } },
      h('div', { class: 'gl-montecarlo__tile-label', text: t.label }), value, range, h('div', { class: 'gl-montecarlo__tile-note', text: t.note }));
  }));

  const distBar = h('div', { class: 'gl-montecarlo__dist', dataset: { gl: 'montecarlo-outcomes' }, attrs: { role: 'img' } });
  const distLegend = h('ul', { class: 'gl-montecarlo__legend' });

  const hist = barChart({
    title: 'Yards gained per play', height: 190, valueLabel: 'Plays', categoryLabel: 'Yards gained (each bar = 5 yards)', gl: 'montecarlo-hist',
    emptyText: 'Run a batch to see how the gains are spread.', ariaLabel: 'Histogram of yards gained per play',
    format: (v) => whole(v),
  });
  charts.push(hist);

  const targetTable = w.table({
    dense: true,
    caption: 'Target share per receiver',
    columns: [
      { key: 'id', label: 'Receiver' },
      { key: 'targets', label: 'Targets', align: 'right' },
      { key: 'share', label: 'Share', align: 'right' },
      { key: 'comp', label: 'Comp %', align: 'right' },
      { key: 'ypt', label: 'Yds / target', align: 'right' },
      { key: 'yards', label: 'Yards', align: 'right' },
      { key: 'ints', label: 'INT', align: 'right' },
    ],
    rowKey: (r) => r.id,
    onRowClick: (r) => dispatch(actions.select(r.id)),
  });
  targetTable.el.dataset.gl = 'montecarlo-targets';

  const pickSel = w.select({
    label: 'Show me', dataset: { gl: 'montecarlo-pick' },
    options: PICK_KINDS.map((k) => ({ value: k, label: PICK_LABELS[k] })),
    value: model.state.settings.pick,
    onChange: (v) => model.set({ pick: v }),
  });
  const replayBtn = w.button({
    label: 'Replay it on the field', icon: 'film', dataset: { gl: 'montecarlo-replay' },
    onClick: () => {
      const r = model.state.batch;
      if (!r.result) return;
      const kind = model.state.settings.pick;
      const row = pickRow(r.result.plays, kind);
      if (!row) {
        toast(`This batch has no such play (${PICK_LABELS[kind].toLowerCase()}). Try a larger batch.`, { kind: 'info' });
        return;
      }
      replayRow(row, null, PICK_LABELS[kind].toLowerCase(), model.isStale('batch', getState().play));
    },
  });

  const results = h('div', { class: 'gl-montecarlo__results' },
    context, staleEl, warnEl, tiles,
    h('h4', { class: 'gl-montecarlo__h', text: 'How the plays ended' }), distBar, distLegend,
    hist.el,
    h('h4', { class: 'gl-montecarlo__h', text: 'Who got the ball' }),
    note('Share = that receiver\u2019s part of all targeted throws, with its 95% range. Tap a row to select the player.'),
    targetTable.el,
    h('h4', { class: 'gl-montecarlo__h', text: 'Watch one of these plays' }),
    h('div', { class: 'gl-montecarlo__row' }, pickSel.el, replayBtn.el),
    note('Loads the exact seed of that play from the batch and plays it on the field, so you can see why the number is what it is.'));
  const emptyBatch = w.emptyState('No batch yet', 'Pick how many simulations to run and press Run batch. The current play is simulated that many times, each with its own seed.');

  const batchTab = h('div', { class: 'gl-montecarlo__tab', dataset: { gl: 'montecarlo-pane-batch' } },
    h('div', { class: 'gl-montecarlo__controls' },
      h('div', { class: 'gl-montecarlo__group' }, h('span', { class: 'gl-montecarlo__label', text: 'Simulations' }), nSeg.el),
      seedInput.el,
      h('div', { class: 'gl-montecarlo__actions' }, runBtn.el, cancelBtn.el)),
    prog.el, status, emptyBatch, results);

  // ---- Coverage matrix tab --------------------------------------------------------------------------------------
  const mSeg = w.segmented({
    label: 'Simulations per coverage',
    options: MATRIX_SIZES.map((n) => ({ value: n, label: whole(n), dataset: { gl: `montecarlo-matrix-n-${n}` } })),
    value: model.state.settings.matrixN,
    onChange: (v) => model.set({ matrixN: Number(v) }),
  });
  mSeg.el.dataset.gl = 'montecarlo-matrix-n';
  const chosen = () => model.state.settings.matrixIds || ALL_COVERAGE_IDS;
  const covChips = COVERAGES.map((c) => {
    const chip = w.chip({
      label: c.label, pressed: true, title: c.description, dataset: { gl: `montecarlo-cov-${c.id}` },
      onChange: (on) => {
        const cur = chosen();
        const next = ALL_COVERAGE_IDS.filter((id) => (id === c.id ? on : cur.indexOf(id) >= 0));
        model.set({ matrixIds: next.length === ALL_COVERAGE_IDS.length ? null : next });
      },
    });
    return { id: c.id, chip };
  });
  const allBtn = w.button({ label: 'All', size: 'sm', variant: 'ghost', dataset: { gl: 'montecarlo-cov-all' }, onClick: () => model.set({ matrixIds: null }) });
  const noneBtn = w.button({ label: 'None', size: 'sm', variant: 'ghost', dataset: { gl: 'montecarlo-cov-none' }, onClick: () => model.set({ matrixIds: [] }) });
  const covSection = w.section({ title: 'Coverages to test', open: false, badge: '' },
    h('div', { class: 'gl-montecarlo__row' }, allBtn.el, noneBtn.el),
    h('div', { class: 'gl-montecarlo__chips' }, covChips.map((c) => c.chip.el)));
  covSection.el.dataset.gl = 'montecarlo-cov-section';
  const mRunBtn = w.button({
    label: 'Run comparison', icon: 'play', variant: 'primary', dataset: { gl: 'montecarlo-matrix-run' },
    onClick: () => {
      const ids = chosen();
      if (ids.length === 0) {
        toast('Choose at least one coverage to test.', { kind: 'info' });
        return;
      }
      model.runMatrix(getState().play, ids);
    },
  });
  const mCancelBtn = w.button({ label: 'Cancel', variant: 'danger', dataset: { gl: 'montecarlo-matrix-cancel' }, onClick: () => model.cancel('matrix') });
  const mProg = w.progress({ label: '' });
  mProg.el.dataset.gl = 'montecarlo-matrix-progress';
  const mStatus = h('p', { class: 'gl-montecarlo__status', dataset: { gl: 'montecarlo-matrix-status' }, attrs: { role: 'status', 'aria-live': 'polite' } });
  const mStale = h('p', { class: 'gl-montecarlo__flag is-stale', dataset: { gl: 'montecarlo-matrix-stale' }, hidden: true });
  const mWarn = h('p', { class: 'gl-montecarlo__flag is-warn', dataset: { gl: 'montecarlo-matrix-warning' }, hidden: true });
  const mSummary = h('div', { class: 'gl-montecarlo__calls', dataset: { gl: 'montecarlo-matrix-calls' } });
  const mHead = h('tr');
  const mBody = h('tbody');
  const mTable = h('div', { class: 'gl-table-wrap gl-montecarlo__matrix-wrap' },
    h('table', { class: 'gl-table gl-montecarlo__matrix', dataset: { gl: 'montecarlo-matrix' } },
      h('caption', { class: 'gl-sr', text: 'Coverage comparison matrix: one row per coverage, simulated estimates' }),
      h('thead', null, mHead), mBody));
  const sortBtns = {};
  const addSort = (key, label, title) => {
    const b = h('button', { class: 'gl-montecarlo__sort', type: 'button', title, dataset: { gl: `montecarlo-sort-${key}` } },
      h('span', { text: label }), h('span', { class: 'gl-montecarlo__sort-arrow', attrs: { 'aria-hidden': 'true' } }));
    b.addEventListener('click', () => {
      const s = model.state.settings;
      // first tap on a column: largest first for numbers, A-Z for names; a second tap flips the order
      const first = key === 'label' ? 'asc' : 'desc';
      model.set({ sortKey: key, sortDir: s.sortKey === key ? (s.sortDir === 'asc' ? 'desc' : 'asc') : first });
    });
    sortBtns[key] = b;
    mHead.appendChild(h('th', { class: key === 'label' ? '' : 'is-right', attrs: { scope: 'col' } }, b));
  };
  addSort('label', 'Coverage', 'Sort by name');
  MATRIX_COLUMNS.forEach((c) => addSort(c.key, c.label, `${c.long}. Tap to sort.`));
  const mResults = h('div', { class: 'gl-montecarlo__results' },
    mStale, mWarn, mSummary, mTable,
    note('Lighter cell = better for the offense in that column. Every coverage is simulated with the same seeds, so rows differ only because the coverage differs.'),
    note('Tap a coverage name to load it and watch a typical play (median yards). Tap a number to load that coverage and watch a play of that kind: a completion, an interception, a sack, an explosive gain.'));
  const emptyMatrix = w.emptyState('No comparison yet', 'Run the current play against every coverage in the library (or the ones you choose) and compare them side by side.');
  const matrixTab = h('div', { class: 'gl-montecarlo__tab', dataset: { gl: 'montecarlo-pane-matrix' } },
    h('div', { class: 'gl-montecarlo__controls' },
      h('div', { class: 'gl-montecarlo__group' }, h('span', { class: 'gl-montecarlo__label', text: 'Simulations per coverage' }), mSeg.el),
      h('div', { class: 'gl-montecarlo__actions' }, mRunBtn.el, mCancelBtn.el)),
    covSection.el, mProg.el, mStatus, emptyMatrix, mResults);

  // ---- Heatmaps tab ---------------------------------------------------------------------------------------------
  const layerSel = w.select({
    label: 'Show on the field', dataset: { gl: 'montecarlo-heat-layer' },
    options: HEAT_LAYERS.map((l) => ({ value: l.id, label: l.label })),
    value: model.state.settings.heatLayer,
    onChange: (v) => {
      model.set({ heatLayer: v, heatFocus: -1 });
      lab.setHeat(true); // choosing a layer means "show it"
    },
  });
  const heatToggle = w.toggle({ label: 'Heatmap on the field', value: lab.heatOn(), dataset: { gl: 'montecarlo-heat-toggle' }, onChange: (on) => lab.setHeat(on) });
  const cellSeg = w.segmented({
    label: 'Cell size',
    options: [1, 2, 4].map((c) => ({ value: c, label: `${c} yd`, dataset: { gl: `montecarlo-heat-cell-${c}` } })),
    value: model.state.settings.heatCell,
    onChange: (v) => model.set({ heatCell: Number(v), heatFocus: -1 }),
  });
  cellSeg.el.dataset.gl = 'montecarlo-heat-cell';
  const heatDoc = h('p', { class: 'gl-montecarlo__note', dataset: { gl: 'montecarlo-heat-doc' } });
  const heatInfo = h('p', { class: 'gl-montecarlo__context', dataset: { gl: 'montecarlo-heat-info' } });
  const heatStale = h('p', { class: 'gl-montecarlo__flag is-stale', dataset: { gl: 'montecarlo-heat-stale' }, hidden: true });
  const ramp = h('div', { class: 'gl-montecarlo__ramp', dataset: { gl: 'montecarlo-heat-legend' } });
  const rampLo = h('span');
  const rampHi = h('span');
  const legend = h('div', { class: 'gl-montecarlo__ramp-wrap' }, rampLo, ramp, rampHi);
  const hotTable = w.table({
    dense: true,
    caption: 'Busiest areas of the selected heatmap',
    columns: [
      { key: 'where', label: 'Area' },
      { key: 'count', label: 'Count', align: 'right' },
      { key: 'share', label: 'Share', align: 'right' },
      { key: 'rate', label: 'Completed', align: 'right' },
    ],
    rowKey: (r) => String(r.cell),
    onRowClick: (r) => {
      model.set({ heatFocus: model.state.settings.heatFocus === r.cell ? -1 : r.cell });
      lab.setHeat(true);
    },
  });
  hotTable.el.dataset.gl = 'montecarlo-heat-hot';
  const heatBody = h('div', { class: 'gl-montecarlo__results' },
    heatInfo, heatStale, legend,
    h('h4', { class: 'gl-montecarlo__h', text: 'Busiest areas' }),
    note('Tap a row to ring that area on the field. Tap it again to clear the ring.'),
    hotTable.el);
  const emptyHeat = w.emptyState('No batch to draw', 'Heatmaps are built from the plays of a batch. Run one on the Batch tab (100 or more plays gives a readable picture).');
  const heatTab = h('div', { class: 'gl-montecarlo__tab', dataset: { gl: 'montecarlo-pane-heat' } },
    h('div', { class: 'gl-montecarlo__controls' }, layerSel.el,
      h('div', { class: 'gl-montecarlo__group' }, h('span', { class: 'gl-montecarlo__label', text: 'Cell size' }), cellSeg.el),
      h('div', { class: 'gl-montecarlo__actions' }, heatToggle.el)),
    heatDoc, emptyHeat, heatBody);

  const root = h('div', { class: 'gl-montecarlo', dataset: { gl: 'montecarlo-panel' } }, tabs.el, banner, batchTab, matrixTab, heatTab);
  el.appendChild(root);

  function showTab() {
    batchTab.hidden = tab !== 'batch';
    matrixTab.hidden = tab !== 'matrix';
    heatTab.hidden = tab !== 'heat';
  }

  // ---- painting -------------------------------------------------------------------------------------------------
  function staleText(what) {
    return `Out of date: the play has changed since ${what} ran. These numbers describe the play as it was then. Run it again to update them.`;
  }

  const seenStatus = {};
  function paintRun(run, els, slot, play) {
    const running = run.status === 'running';
    const was = seenStatus[slot];
    seenStatus[slot] = run.status;
    els.run.setDisabled(running);
    els.cancel.el.hidden = !running;
    els.progress.el.hidden = run.status === 'idle';
    const p = describeProgress(run);
    els.progress.set(run.status === 'done' ? 1 : p.fraction);
    els.status.textContent = p.text;
    els.status.classList.toggle('is-bad', run.status === 'error');
    const stale = model.isStale(slot, play);
    els.stale.hidden = !stale;
    if (stale) els.stale.textContent = staleText(slot === 'matrix' ? 'this comparison' : 'this batch');
    // Feedback where the eye is: on a phone the progress line starts below the fold of the half sheet, so it is
    // brought into view when a run starts or fails, and the first results are when it finishes.
    if (was !== undefined && was !== run.status && typeof els.status.scrollIntoView === 'function') {
      if (running || run.status === 'error') els.status.scrollIntoView({ block: 'nearest' });
      else if (was === 'running' && run.status === 'done' && w.isTouchLayout()) els.progress.el.scrollIntoView({ block: 'start' });
    }
    return stale;
  }

  function paintBatch(play) {
    const run = model.state.batch;
    const s = model.state.settings;
    nSeg.set(s.n);
    seedInput.set(Number.isFinite(s.seedBase) ? s.seedBase : play.seed);
    pickSel.set(s.pick);
    paintRun(run, { run: runBtn, cancel: cancelBtn, progress: prog, status, stale: staleEl }, 'batch', play);
    const res = run.result;
    const has = !!res && res.n > 0;
    emptyBatch.hidden = has || run.status === 'running';
    results.hidden = !has;
    if (!has || seen.batch === run.version) return;
    seen.batch = run.version;
    const st = res.stats;
    const ci = run.ci;
    context.textContent = `Simulated estimate from ${whole(res.n)} ${res.n === 1 ? 'play' : 'plays'} vs ${COVERAGE_LABELS[run.coverageId] || run.coverageId || 'the current coverage'}`
      + ` (first seed ${run.seedBase}; ${whole(st.attempts)} pass attempts, ${whole(st.completions)} completions).`;
    warnEl.hidden = !run.small;
    if (run.small) {
      warnEl.textContent = `Small sample: only ${whole(res.n)} plays. Percentages can easily be off by ${res.n < 30 ? '20 points or more' : '10 points or more'} - `
        + `read the 95% ranges, not the headline numbers, and run ${whole(Math.max(SMALL_SAMPLE_N, 100))}+ for a steadier estimate.`;
    }
    for (let k = 0; k < TILES.length; k++) {
      const t = TILES[k];
      tileEls[t.key].value.textContent = t.fromCi ? (ci[t.ci].n > 0 ? fmtValue(ci[t.ci].mean, t.unit) : '-') : fmtValue(st[t.key], t.unit);
      tileEls[t.key].range.textContent = t.ci ? fmtRange(ci[t.ci], t.unit) : '';
    }
    // outcome distribution: one stacked bar + a legend that carries the numbers
    while (distBar.firstChild) distBar.removeChild(distBar.firstChild);
    while (distLegend.firstChild) distLegend.removeChild(distLegend.firstChild);
    const parts = [];
    for (let k = 0; k < OUTCOME_KEYS.length; k++) {
      const key = OUTCOME_KEYS[k];
      const count = st.outcomes[key] || 0;
      if (count === 0) continue;
      const share = (100 * count) / st.n;
      parts.push(`${OUTCOME_LABELS[key]} ${share.toFixed(1)}%`);
      distBar.appendChild(h('span', { class: 'gl-montecarlo__dist-seg', style: { width: `${share}%`, background: OUTCOME_COLORS[key] }, title: `${OUTCOME_LABELS[key]}: ${whole(count)} (${share.toFixed(1)}%)` }));
      distLegend.appendChild(h('li', { dataset: { gl: `montecarlo-outcome-${key}` } },
        h('span', { class: 'gl-montecarlo__swatch', style: { background: OUTCOME_COLORS[key] } }),
        h('span', { text: OUTCOME_LABELS[key] }), h('b', { text: `${share.toFixed(1)}%` }), h('span', { class: 'gl-montecarlo__count', text: `${whole(count)}` })));
    }
    distBar.setAttribute('aria-label', `Outcome distribution: ${parts.join(', ')}`);
    const hg = run.hist;
    hist.set(hg && hg.bins.length > 0 ? {
      categories: hg.bins.map((b) => `${b.lo}`),
      series: [{ name: 'Plays', values: hg.bins.map((b) => b.count), colors: hg.bins.map((b) => (b.hi <= 0 ? OUTCOME_COLORS.sack : chartColor(0))) }],
    } : null);
    const ids = Object.keys(ci.targets).sort((a, b) => ci.targets[b].targets - ci.targets[a].targets || (a < b ? -1 : 1));
    targetTable.setRows(ids.map((id) => {
      const t = ci.targets[id];
      return {
        id, targets: whole(t.targets),
        share: `${t.share.pct.toFixed(1)}% (${t.share.lo.toFixed(0)}-${t.share.hi.toFixed(0)})`,
        comp: `${t.completion.pct.toFixed(1)}% (${t.completion.lo.toFixed(0)}-${t.completion.hi.toFixed(0)})`,
        ypt: t.yardsPerTarget.toFixed(1), yards: whole(t.yards), ints: String(t.interceptions),
      };
    }));
  }

  function paintMatrix(play) {
    const run = model.state.matrix;
    const s = model.state.settings;
    mSeg.set(s.matrixN);
    const ids = chosen();
    for (let k = 0; k < covChips.length; k++) covChips[k].chip.set(ids.indexOf(covChips[k].id) >= 0);
    covSection.setBadge(`${ids.length} of ${ALL_COVERAGE_IDS.length}`);
    const stale = paintRun(run, { run: mRunBtn, cancel: mCancelBtn, progress: mProg, status: mStatus, stale: mStale }, 'matrix', play);
    const res = run.result;
    const has = !!res && res.n > 0 && !!res.byCoverage;
    emptyMatrix.hidden = has || run.status === 'running';
    mResults.hidden = !has;
    const key = `${run.version}|${s.sortKey}|${s.sortDir}|${stale}|${play.defense.coverageId}`;
    if (!has || seen.matrix === key) return;
    seen.matrix = key;
    const rows = matrixRows(res.byCoverage, run.coverageIds, COVERAGE_LABELS);
    mWarn.hidden = !run.small;
    if (run.small) mWarn.textContent = `Small sample: ${whole(run.n)} plays per coverage. Differences between rows smaller than the ranges shown are noise - run 100 or more per coverage before trusting the order.`;
    Object.keys(sortBtns).forEach((k) => {
      const on = s.sortKey === k;
      sortBtns[k].classList.toggle('is-active', on);
      sortBtns[k].setAttribute('aria-pressed', on ? 'true' : 'false');
      sortBtns[k].lastChild.textContent = on ? (s.sortDir === 'asc' ? '\u25B2' : '\u25BC') : '';
    });
    const bw = bestWorst(rows);
    while (mSummary.firstChild) mSummary.removeChild(mSummary.firstChild);
    if (bw) {
      const line = (cls, title, r) => h('p', { class: `gl-montecarlo__call ${cls}` }, h('strong', { text: `${title}: ${r.label}` }),
        ` - ${r.stats.yardsPerPlay.toFixed(1)} yards per play allowed (95% range ${r.ci.yardsPerPlay.lo.toFixed(1)} to ${r.ci.yardsPerPlay.hi.toFixed(1)}), `
        + `${r.stats.completionPct.toFixed(0)}% completions, ${r.stats.intPct.toFixed(1)}% interceptions, ${r.stats.sackPct.toFixed(1)}% sacks.`);
      mSummary.appendChild(line('is-best', 'Best call for the defense', bw.best));
      mSummary.appendChild(line('is-worst', 'Worst call for the defense', bw.worst));
      mSummary.appendChild(note(bw.separated
        ? 'Ranked by yards per play. The two ranges do not overlap, so this gap is larger than the sampling noise of this batch.'
        : 'Ranked by yards per play. The two ranges overlap: with this many plays the gap could be chance. Run more simulations before reading much into the order.'));
    }
    const range = {};
    MATRIX_COLUMNS.forEach((c) => {
      let lo = Infinity;
      let hi = -Infinity;
      rows.forEach((r) => { lo = Math.min(lo, r.stats[c.key]); hi = Math.max(hi, r.stats[c.key]); });
      range[c.key] = [lo, hi];
    });
    while (mBody.firstChild) mBody.removeChild(mBody.firstChild);
    sortMatrixRows(rows, s.sortKey, s.sortDir).forEach((r) => {
      const tag = bw && r === bw.best ? 'best for the defense' : bw && r === bw.worst ? 'worst for the defense' : '';
      const nameBtn = h('button', {
        class: 'gl-montecarlo__cov', type: 'button', dataset: { gl: `montecarlo-load-${r.id}` },
        title: `Load ${r.label} and replay a typical play (median yards) from its ${whole(r.n)} simulations`,
      }, h('span', { text: r.label }), tag ? h('span', { class: `gl-montecarlo__tag ${r === bw.best ? 'is-best' : 'is-worst'}`, text: tag }) : null,
      r.n < run.n ? h('span', { class: 'gl-montecarlo__tag', text: `${whole(r.n)} plays` }) : null);
      nameBtn.addEventListener('click', () => replayRow(pickRow(r.plays, 'median'), r.id, 'a typical play', stale));
      const tr = h('tr', { class: play.defense.coverageId === r.id ? 'is-active' : '' }, h('th', { attrs: { scope: 'row' } }, nameBtn));
      MATRIX_COLUMNS.forEach((c) => {
        const v = r.stats[c.key];
        const ci = r.ci[c.key];
        const fill = sequentialColor(cellTone(v, range[c.key][0], range[c.key][1], c.better));
        const text = c.unit === 'pct' ? `${v.toFixed(1)}%` : v.toFixed(1);
        const pm = c.ci === 'wilson' ? `${ci.lo.toFixed(0)}-${ci.hi.toFixed(0)}` : `\u00B1${(1.96 * ci.se).toFixed(1)}`;
        const b = h('button', {
          class: 'gl-montecarlo__cell', type: 'button', dataset: { gl: `montecarlo-cell-${r.id}-${c.key}` },
          style: { background: fill, color: inkOn(fill) },
          title: `${r.label}: ${c.long} = ${text} (95% range ${ci.lo.toFixed(1)} to ${ci.hi.toFixed(1)}, ${whole(r.n)} simulated plays). Tap to load ${r.label} and watch ${PICK_LABELS[c.pick].toLowerCase()}.`,
        }, h('span', { class: 'gl-montecarlo__cell-v', text }), h('span', { class: 'gl-montecarlo__cell-ci', text: pm }));
        b.addEventListener('click', () => {
          let row = pickRow(r.plays, c.pick);
          let what = PICK_LABELS[c.pick].toLowerCase();
          if (!row) {
            toast(`No such play (${what}) vs ${r.label} in this batch - showing a typical play instead.`, { kind: 'info' });
            row = pickRow(r.plays, 'median');
            what = 'a typical play';
          }
          replayRow(row, r.id, what, stale);
        });
        tr.appendChild(h('td', { class: 'is-right' }, b));
      });
      mBody.appendChild(tr);
    });
  }

  function paintHeat(play) {
    const run = model.state.batch;
    const s = model.state.settings;
    layerSel.set(s.heatLayer);
    cellSeg.set(s.heatCell);
    heatToggle.set(lab.heatOn());
    const def = getHeatLayer(s.heatLayer);
    heatDoc.textContent = def ? def.doc : '';
    const layer = model.heatLayer();
    emptyHeat.hidden = !!layer;
    heatBody.hidden = !layer;
    const stale = model.isStale('batch', play);
    heatStale.hidden = !stale;
    if (stale) heatStale.textContent = staleText('this batch');
    const key = `${run.version}|${s.heatLayer}|${s.heatCell}|${s.heatFocus}`;
    if (!layer || seen.heat === key) return;
    seen.heat = key;
    const rate = layer.kind === 'rate';
    heatInfo.textContent = layer.n === 0
      ? `Simulated estimate: none of the ${whole(layer.plays)} plays in this batch has a point for this layer.`
      : `Simulated estimate: ${whole(layer.n)} ${layer.unit} from ${whole(layer.plays)} simulated plays vs ${COVERAGE_LABELS[run.coverageId] || 'the coverage of the batch'}`
        + `${layer.outside > 0 ? ` (${whole(layer.outside)} more fell outside the drawn part of the field)` : ''}`
        + `${rate && layer.overallRate !== null ? `. Overall ${(100 * layer.overallRate).toFixed(1)}% of them were completed.` : '.'}`;
    const stops = [];
    for (let k = 0; k <= 6; k++) stops.push(heatColor(layer.kind, k / 6));
    ramp.style.background = `linear-gradient(to right, ${stops.join(', ')})`;
    rampLo.textContent = rate ? '0% completed' : 'rarely';
    rampHi.textContent = rate ? '100% completed' : `most (${whole(layer.maxCount)} in one ${s.heatCell}-yd cell)`;
    hotTable.setRows(hottestCells(layer, run.losX, run.ballY, 6).map((c) => ({
      cell: c.cell, where: describeSpot(c.depth, c.lateral), count: whole(c.count), share: `${(100 * c.share).toFixed(1)}%`,
      rate: rate ? `${(100 * c.rate).toFixed(0)}% (${c.hits} of ${c.count})` : '-',
    })));
    hotTable.setActive(s.heatFocus >= 0 ? String(s.heatFocus) : null);
    hotTable.el.classList.toggle('is-rate', rate);
    if (rate && layer.n > 0 && hottestCells(layer, run.losX, run.ballY, 1).length === 0) {
      heatInfo.textContent += ` No ${s.heatCell}-yard cell has ${MIN_RATE_COUNT} or more throws yet: use a larger cell or a larger batch.`;
    }
  }

  function paint() {
    frame = 0;
    if (dead) return;
    const play = getState().play;
    if (tab === 'batch') paintBatch(play);
    else if (tab === 'matrix') paintMatrix(play);
    else paintHeat(play);
  }

  function schedule() {
    if (frame || dead) return;
    frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(paint) : setTimeout(paint, 16);
  }

  showTab();
  paint();
  const offModel = model.subscribe(schedule);
  ctx.subscribe((st) => [st.play, st.overlays], schedule);

  return {
    update: schedule,
    destroy() {
      dead = true;
      offModel();
      if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      for (let k = 0; k < charts.length; k++) charts[k].destroy();
    },
  };
}

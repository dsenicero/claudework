// What-If feature - the lab panel (bottom region on desktop, "Analyze" tab on a phone).
//
// Four steps, top to bottom, each a collapsible section:
//   1. Play A vs play B      snapshot, what changed (plain English)
//   2. Same seed             run both on one seed, watch them together (ghost / side by side), first divergence
//   3. Paired batch          N identical seeds, paired differences with 95 % intervals, plain-English verdict
//   4. Quick experiment      sweep ONE variable over 3-7 values, chart metric vs value with error bars
//
// Every control has a data-gl="whatif-..." attribute. The panel reads state and calls the controller; it never
// computes an outcome itself.

import {
  diffPlays, primaryDiff, compareResults, timelineDiff, verdictLines, listVariables, variableDef, summarizeSweep, WHATIF_METRICS, metricDef,
} from '../../../analysis/whatif.js';
import { COVERAGES } from '../../../defense/coverages.js';
import { errorBarChart } from './errorChart.js';
import { whatifState, compareInSync, metricTone, signed, fixed, BATCH_SIZES, SWEEP_SIZES, GHOST_OVERLAY_ID } from './state.js';
import { WHATIF_SET } from './controller.js';

/** Analysis text uses ASCII ("->", "+/-"); the panel shows the typographic forms. */
export function pretty(text) {
  return String(text).replace(/ -> /g, ' \u2192 ').replace(/\+\/-/g, '\u00b1');
}

export function mountWhatIfPanel(el, ctx, lab) {
  const { h, w, store, actions } = ctx;
  const dispatch = store.dispatch;
  const setWi = (patch) => dispatch({ type: WHATIF_SET, patch });
  const getWi = () => whatifState(store.getState());
  const para = (cls, text) => h('p', { class: `gl-whatif__${cls}`, text: text || '' });
  const list = (items, cls) => h('ul', { class: `gl-whatif__list${cls ? ` ${cls}` : ''}` }, items.map((t) => h('li', { text: pretty(t) })));

  // ================================================================================================================
  // 1. Play A vs play B
  // ================================================================================================================
  const snapBtn = w.button({ label: 'Snapshot current as A', icon: 'check', variant: 'primary', dataset: { gl: 'whatif-snapshot' }, title: 'Remember the play exactly as it is now. Then change something: the play in the editor is B.', onClick: () => lab.snapshot() });
  const swapBtn = w.button({ label: 'Swap A / B', icon: 'swap', dataset: { gl: 'whatif-swap' }, title: 'The play in the editor becomes A, and A is loaded into the editor.', onClick: () => lab.swap() });
  const restoreBtn = w.button({ label: 'Load A into editor', icon: 'undo', dataset: { gl: 'whatif-restore' }, title: 'Go back to play A (undo brings B back).', onClick: () => lab.restoreA() });
  const clearBtn = w.button({ label: 'Forget A', icon: 'trash', variant: 'ghost', dataset: { gl: 'whatif-clear' }, onClick: () => lab.clearA() });
  const abStatus = para('status');
  abStatus.dataset.gl = 'whatif-status';
  const diffBox = h('div', { class: 'gl-whatif__diff', dataset: { gl: 'whatif-diff' } });
  const secSetup = w.section({ title: '1 \u00b7 Play A vs play B', class: 'gl-whatif__sec' },
    para('hint', 'Snapshot the play as A, then keep editing. The play in the editor is always B. A and B always run on the same random seeds, so only your change differs.'),
    h('div', { class: 'gl-whatif__actions' }, snapBtn.el, swapBtn.el, restoreBtn.el, clearBtn.el),
    abStatus, diffBox);

  let diffKey = [null, null];
  function paintSetup(state) {
    const wi = whatifState(state);
    const has = !!wi.a;
    snapBtn.setLabel(has ? 'Re-snapshot current as A' : 'Snapshot current as A');
    swapBtn.setDisabled(!has);
    restoreBtn.setDisabled(!has);
    clearBtn.setDisabled(!has);
    if (diffKey[0] === wi.a && diffKey[1] === state.play) return;
    diffKey = [wi.a, state.play];
    w.clear(diffBox);
    if (!has) {
      w.setText(abStatus, 'No play A yet.');
      secSetup.setBadge('');
      return;
    }
    const diff = diffPlays(wi.a.play, state.play);
    const primary = primaryDiff(diff);
    const derived = diff.filter((d) => d.derived);
    secSetup.setBadge(primary.length === 0 ? 'same' : `${primary.length} change${primary.length === 1 ? '' : 's'}`);
    if (diff.length === 0) {
      w.setText(abStatus, 'B is identical to A. Change one thing - drag a player, pick another coverage, edit a rating - or use the quick experiment below.');
      return;
    }
    w.setText(abStatus, primary.length === 0 ? 'Nothing you edited differs between A and B.' : `What changed from A to B (${primary.length}):`);
    if (primary.length > 0) diffBox.appendChild(list(primary.slice(0, 40).map((d) => d.text), 'gl-whatif__list--diff'));
    if (primary.length > 40) diffBox.appendChild(para('hint', `...and ${primary.length - 40} more.`));
    const seed = diff.find((d) => d.path === 'seed');
    if (seed) diffBox.appendChild(para('hint', pretty(seed.text)));
    if (derived.length > 0) {
      const det = h('details', { class: 'gl-whatif__details', dataset: { gl: 'whatif-diff-derived' } },
        h('summary', { text: `${derived.length} knock-on change${derived.length === 1 ? '' : 's'} the defense made by itself` }),
        list(derived.map((d) => d.text)));
      diffBox.appendChild(det);
    }
  }

  // ================================================================================================================
  // 2. Same seed, watched together
  // ================================================================================================================
  const runPairBtn = w.button({ label: 'Run A and B on this seed', icon: 'play', variant: 'primary', dataset: { gl: 'whatif-run-pair' }, onClick: () => lab.runPair() });
  const newSeedBtn = w.button({ label: 'New seed', icon: 'dice', dataset: { gl: 'whatif-new-seed' }, title: 'Pick another random seed and run both plays on it.', onClick: () => lab.runPair({ newSeed: true }) });
  const ghostTgl = w.toggle({ label: 'Ghost of A on the field', dataset: { gl: 'whatif-ghost' }, title: 'Draw play A\u2019s players as dashed violet outlines over play B.', onChange: (v) => lab.setGhost(v) });
  const splitTgl = w.toggle({ label: 'Side by side (A left, B right)', dataset: { gl: 'whatif-split' }, title: 'Two fields sharing one replay bar.', onChange: (v) => lab.setSplit(v) });
  const jumpBtn = w.button({ label: 'Jump to first divergence', icon: 'target', dataset: { gl: 'whatif-jump' }, onClick: () => {
    const first = lastTimeline && lastTimeline.first;
    if (!first) return;
    dispatch(actions.setMode('replay'));
    dispatch(actions.togglePlay(false));
    dispatch(actions.setReplayTick(first.tickB));
  } });
  const singleStatus = para('status');
  singleStatus.dataset.gl = 'whatif-single-status';
  const singleLines = h('div', { class: 'gl-whatif__single', dataset: { gl: 'whatif-single' } });
  const singleTable = w.table({
    dense: true, caption: 'Play A and play B on the same seed',
    columns: [
      { key: 'label', label: 'This seed' },
      { key: 'a', label: 'A', align: 'right', format: (v, r) => cell(v, r) },
      { key: 'b', label: 'B', align: 'right', format: (v, r) => cell(v, r) },
      { key: 'delta', label: 'B \u2212 A', align: 'right', format: (v, r) => (v === null || v === undefined ? '' : `${signed(v, r.unit === 's' ? 2 : 1)} ${r.unit}`) },
    ],
    rows: [],
  });
  const timelineBox = h('div', { class: 'gl-whatif__timeline', dataset: { gl: 'whatif-timeline' } });
  const viewHint = para('hint', '');
  const secSingle = w.section({ title: '2 \u00b7 Same seed, watched together', class: 'gl-whatif__sec' },
    h('div', { class: 'gl-whatif__actions' }, runPairBtn.el, newSeedBtn.el),
    h('div', { class: 'gl-whatif__toggles' }, ghostTgl.el, splitTgl.el),
    viewHint, singleStatus, singleLines, singleTable.el, h('div', { class: 'gl-whatif__actions' }, jumpBtn.el), timelineBox);

  /** "+8.0 \u00b1 5.1", flagged when the interval includes zero; "no change" when every seed gave the same value. */
  function deltaText(m, digits) {
    if (!m || m.n < 2) return '-';
    if (m.bHigher === 0 && m.aHigher === 0) return 'no change';
    return `${signed(m.diff, digits)} \u00b1 ${fixed(m.ci, digits)}${m.clear ? '' : ' (unclear)'}`;
  }

  function cell(v, r) {
    if (v === null || v === undefined) return '-';
    if (typeof v === 'number') return `${fixed(v, r.unit === 's' ? 2 : 1)} ${r.unit}`;
    return String(v);
  }

  let lastTimeline = null;
  let singleKey = [null, null, null];
  function paintSingle(state) {
    const wi = whatifState(state);
    const has = !!wi.a;
    runPairBtn.setDisabled(!has);
    newSeedBtn.setDisabled(!has);
    ghostTgl.set(!!state.overlays[GHOST_OVERLAY_ID]);
    splitTgl.set(!!wi.split);
    w.setText(viewHint, state.ui.layout === 'mobile'
      ? 'On a phone the ghost is the readable view: play A is drawn over play B, so nothing gets smaller. Side by side halves each field.'
      : 'Both views follow the one replay bar under the field. The ghost only draws players who are somewhere else than in B.');
    const inSync = has && compareInSync(state);
    const key = [inSync ? state.compare : null, state.sim.recording, state.sim.stale];
    if (key[0] === singleKey[0] && key[1] === singleKey[1] && key[2] === singleKey[2] && singleKey[3] === has) return;
    singleKey = [key[0], key[1], key[2], has];
    w.clear(singleLines);
    w.clear(timelineBox);
    lastTimeline = null;
    const show = (on) => {
      singleTable.el.hidden = !on;
      jumpBtn.el.hidden = !on;
    };
    if (!has) {
      w.setText(singleStatus, 'Snapshot a play as A first.');
      show(false);
      secSingle.setBadge('');
      return;
    }
    if (!inSync) {
      w.setText(singleStatus, 'Not run yet. Press "Run A and B on this seed": both plays are simulated on the play\u2019s seed and replay in step.');
      show(false);
      secSingle.setBadge('');
      return;
    }
    const cmp = compareResults(state.compare.result, state.sim.result);
    const tl = timelineDiff(state.compare.recording, state.sim.recording, diffPlays(state.compare.play, state.sim.play));
    lastTimeline = tl;
    w.setText(singleStatus, `Seed ${state.sim.seed}${state.sim.stale ? ' - play B was edited after this run: run again to see the current B.' : ''}`);
    secSingle.setBadge(cmp.same && tl.identical ? 'identical' : cmp.same ? 'same result' : 'different');
    singleLines.appendChild(list(cmp.lines));
    singleTable.setRows(cmp.rows);
    show(true);
    jumpBtn.setDisabled(!tl.first);
    jumpBtn.setLabel(tl.first ? `Jump to first divergence (${fixed(tl.first.t, 2)} s)` : 'No divergence to jump to');
    timelineBox.appendChild(h('h4', { class: 'gl-whatif__h', text: 'Where the two runs part' }));
    timelineBox.appendChild(list(tl.lines));
  }

  // ================================================================================================================
  // 3. Paired batch
  // ================================================================================================================
  const batchN = w.select({ label: 'Paired seeds', options: BATCH_SIZES.map((n) => ({ value: n, label: `${n} seeds` })), value: getWi().batchN, dataset: { gl: 'whatif-batch-n' }, onChange: (v) => setWi({ batchN: Number(v) }) });
  const batchRun = w.button({ label: 'Run paired batch', icon: 'play', variant: 'primary', dataset: { gl: 'whatif-batch-run' }, onClick: () => { lab.runBatch(); } });
  const batchCancel = w.button({ label: 'Cancel', icon: 'close', dataset: { gl: 'whatif-batch-cancel' }, onClick: () => lab.cancelBatch() });
  const batchProgress = w.progress({ label: '' });
  batchProgress.el.dataset.gl = 'whatif-batch-progress';
  const verdictBox = h('div', { class: 'gl-whatif__verdict', dataset: { gl: 'whatif-verdict' } });
  const batchTable = w.table({
    dense: true, caption: 'Paired differences between play A and play B', class: 'gl-whatif__table',
    rowKey: (r) => r.key,
    columns: [
      { key: 'label', label: 'Measure', format: (v, r) => h('span', { title: metricDef(r.key).note, text: v }) },
      { key: 'a', label: 'A', align: 'right', format: (v, r) => `${fixed(v, r.digits)}${r.unit === '%' ? '%' : ''}` },
      { key: 'b', label: 'B', align: 'right', format: (v, r) => `${fixed(v, r.digits)}${r.unit === '%' ? '%' : ''}` },
      { key: 'diff', label: 'B \u2212 A (95%)', align: 'right', format: (v, r) => h('span', { class: 'gl-whatif__delta', dataset: { tone: metricTone(r) }, text: deltaText(r, r.digits) }) },
      { key: 'bHigher', label: 'Seeds B / A / tie', align: 'right', format: (v, r) => h('span', { title: `B was higher on ${r.bHigher} seeds, A on ${r.aHigher}, the same on ${r.ties}.`, text: `${r.bHigher} / ${r.aHigher} / ${r.ties}` }) },
    ],
    rows: [],
  });
  const batchNote = para('hint', '');
  batchNote.dataset.gl = 'whatif-batch-note';
  const secBatch = w.section({ title: '3 \u00b7 Paired batch: is the difference real?', class: 'gl-whatif__sec' },
    para('hint', 'One seed proves little. This runs A and B on the same N seeds and looks at the difference seed by seed. "\u00b1" is the 95% confidence interval of that difference; if it includes zero, the verdict says so.'),
    h('div', { class: 'gl-whatif__actions' }, batchN.el, batchRun.el, batchCancel.el),
    batchProgress.el, verdictBox, batchTable.el, batchNote);

  let batchKey = null;
  function paintBatch(state) {
    const wi = whatifState(state);
    const b = wi.batch;
    const running = !!b && b.status === 'running';
    batchN.set(wi.batchN);
    batchN.input.disabled = running;
    batchRun.setDisabled(!wi.a || running);
    batchCancel.el.hidden = !running;
    batchProgress.el.hidden = !running;
    if (running) batchProgress.set(b.total > 0 ? b.done / b.total : 0, `${b.done} of ${b.total} plays simulated${b.mode === 'main' ? ' (on the main thread)' : ''}`);
    const stale = !!b && (b.playB !== state.play || !wi.a || b.playA !== wi.a.play);
    const key = `${b ? b.status : 'none'}|${b && b.report ? b.report.n : 0}|${stale}|${!!wi.a}`;
    if (key === batchKey) return;
    batchKey = key;
    w.clear(verdictBox);
    const done = !!b && !!b.report && (b.status === 'done' || b.status === 'cancelled');
    batchTable.el.hidden = !done;
    w.setText(batchNote, '');
    secBatch.setBadge('');
    if (!wi.a) {
      verdictBox.appendChild(para('status', 'Snapshot a play as A first.'));
      return;
    }
    if (!b) {
      verdictBox.appendChild(para('status', 'Not run yet.'));
      return;
    }
    if (b.status === 'error') {
      verdictBox.appendChild(para('status gl-whatif__status--bad', `The batch could not run: ${b.error}`));
      return;
    }
    if (!done) return;
    const v = verdictLines(b.report);
    const head = h('p', { class: 'gl-whatif__headline', dataset: { tone: v.tone === 'B' ? 'good' : v.tone === 'A' ? 'bad' : 'neutral', gl: 'whatif-verdict-headline' }, text: pretty(v.headline) });
    verdictBox.appendChild(head);
    if (v.lines.length) verdictBox.appendChild(list(v.lines, 'gl-whatif__list--verdict'));
    verdictBox.appendChild(para('hint', pretty(v.caveat)));
    batchTable.setRows(b.report.order.map((k) => b.report.metrics[k]));
    secBatch.setBadge(`${b.report.n} seeds`);
    const notes = [];
    if (b.status === 'cancelled') notes.push(`Cancelled: the numbers cover the ${b.report.n} seeds both plays finished.`);
    if (stale) notes.push('Play A or play B has changed since this batch. Run it again for the plays you have now.');
    notes.push(`Seeds derive from play B\u2019s seed (${b.seedBase}). Positive differences mean B is higher; green / red marks a clear difference that helps / hurts the offense.`);
    w.setText(batchNote, notes.join(' '));
  }

  // ================================================================================================================
  // 4. Quick experiment
  // ================================================================================================================
  const varSel = w.select({ label: 'Change this one thing', options: [], dataset: { gl: 'whatif-sweep-var' }, onChange: (v) => setWi({ sweep: { variableId: v, from: null, to: null } }) });
  const countStep = w.stepper({ label: 'How many values', min: 3, max: 7, step: 1, value: getWi().sweep.count, onChange: (v) => setWi({ sweep: { count: v } }) });
  countStep.el.dataset.gl = 'whatif-sweep-count';
  const fromIn = w.numberInput({ label: 'From', compact: true, dataset: { gl: 'whatif-sweep-from' }, onChange: (v) => setRange('from', v) });
  const toIn = w.numberInput({ label: 'To', compact: true, dataset: { gl: 'whatif-sweep-to' }, onChange: (v) => setRange('to', v) });
  const rangeRow = h('div', { class: 'gl-whatif__range' }, fromIn.el, toIn.el);
  const covChips = h('div', { class: 'gl-whatif__chips', dataset: { gl: 'whatif-sweep-coverages' } });
  const chipById = {};
  for (const c of COVERAGES) {
    const chip = w.chip({ label: c.label, pressed: false, dataset: { gl: `whatif-sweep-cov-${c.id}` }, onChange: (on) => {
      const cur = getWi().sweep.coverages;
      const next = on ? cur.concat([c.id]) : cur.filter((id) => id !== c.id);
      if (next.length > 7) {
        ctx.toast('At most 7 coverages per experiment.', { kind: 'bad' });
        paintSweepControls(store.getState(), true);
        return;
      }
      setWi({ sweep: { coverages: next } });
    } });
    chipById[c.id] = chip;
    covChips.appendChild(chip.el);
  }
  const metricSel = w.select({ label: 'Measure', options: WHATIF_METRICS.map((m) => ({ value: m.key, label: m.label })), value: getWi().sweep.metric, dataset: { gl: 'whatif-sweep-metric' }, onChange: (v) => setWi({ sweep: { metric: v } }) });
  const sweepN = w.select({ label: 'Plays per value', options: SWEEP_SIZES.map((n) => ({ value: n, label: `${n} plays` })), value: getWi().sweep.n, dataset: { gl: 'whatif-sweep-n' }, onChange: (v) => setWi({ sweep: { n: Number(v) } }) });
  const sweepRun = w.button({ label: 'Run experiment', icon: 'play', variant: 'primary', dataset: { gl: 'whatif-sweep-run' }, onClick: () => { lab.runSweep(); } });
  const sweepCancel = w.button({ label: 'Cancel', icon: 'close', dataset: { gl: 'whatif-sweep-cancel' }, onClick: () => lab.cancelSweep() });
  const sweepProgress = w.progress({ label: '' });
  sweepProgress.el.dataset.gl = 'whatif-sweep-progress';
  const planText = para('status');
  planText.dataset.gl = 'whatif-sweep-values';
  const chart = errorBarChart({ title: '', gl: 'whatif-sweep-chart', emptyText: 'Run the experiment to see the measure at each value.' });
  const sweepSummary = h('div', { class: 'gl-whatif__verdict', dataset: { gl: 'whatif-sweep-summary' } });
  const sweepTableBox = h('div', { class: 'gl-whatif__sweep-table', dataset: { gl: 'whatif-sweep-table' } });
  const secSweep = w.section({ title: '4 \u00b7 Quick experiment: change one thing', class: 'gl-whatif__sec gl-whatif__sec--wide' },
    para('hint', 'Pick one variable of play B, try a few values, and see how the measure moves. Every value runs on the same seeds. Player variables (ratings, route depth, split) follow the player selected on the field.'),
    h('div', { class: 'gl-whatif__form' }, varSel.el, metricSel.el, sweepN.el, countStep.el, rangeRow),
    covChips, planText,
    h('div', { class: 'gl-whatif__actions' }, sweepRun.el, sweepCancel.el),
    sweepProgress.el, chart.el, sweepSummary, sweepTableBox);

  function setRange(which, v) {
    const s = store.getState();
    const cfg = whatifState(s).sweep;
    const def = variableDef(s.play, cfg.variableId);
    if (!def || def.kind !== 'number') return;
    const plan = lab.sweepPlan(s);
    const cur = plan.values.map((x) => x.value);
    const lo = cfg.from !== null ? cfg.from : (cur.length ? cur[0] : def.min);
    const hi = cfg.to !== null ? cfg.to : (cur.length ? cur[cur.length - 1] : def.max);
    setWi({ sweep: which === 'from' ? { from: v, to: hi } : { from: lo, to: v } });
  }

  let controlsKey = '';
  let controlsPlay = null;
  function paintSweepControls(state, force) {
    const wi = whatifState(state);
    const cfg = wi.sweep;
    const selId = state.selection.playerId;
    const def = variableDef(state.play, cfg.variableId);
    const key = `${selId}|${cfg.variableId}|${cfg.count}|${cfg.from}|${cfg.to}|${cfg.coverages.join(',')}|${cfg.metric}|${cfg.n}|${def ? def.current : 'x'}`;
    const running = !!wi.sweepRun && wi.sweepRun.status === 'running';
    sweepRun.setDisabled(running);
    sweepCancel.el.hidden = !running;
    sweepProgress.el.hidden = !running;
    varSel.input.disabled = running;
    if (running) sweepProgress.set(wi.sweepRun.total > 0 ? wi.sweepRun.done / wi.sweepRun.total : 0, `${wi.sweepRun.done} of ${wi.sweepRun.total} plays simulated${wi.sweepRun.mode === 'main' ? ' (on the main thread)' : ''}`);
    if (key === controlsKey && controlsPlay === state.play && !force) return;
    controlsKey = key;
    controlsPlay = state.play;
    const options = listVariables(state.play, selId);
    if (def && !options.some((o) => o.value === cfg.variableId)) options.push({ value: cfg.variableId, label: def.label, group: def.group });
    if (!def) {
      // the variable belonged to a player who is gone: fall back to the first one
      setWi({ sweep: { variableId: 'def.cushion', from: null, to: null } });
      return;
    }
    varSel.setOptions(options, cfg.variableId);
    metricSel.set(cfg.metric);
    sweepN.set(cfg.n);
    countStep.set(cfg.count);
    const numeric = def.kind === 'number';
    countStep.el.hidden = !numeric;
    rangeRow.hidden = !numeric;
    covChips.hidden = numeric;
    const plan = lab.sweepPlan(state);
    if (numeric) {
      const vals = plan.values.map((x) => x.value);
      fromIn.input.min = String(def.min);
      fromIn.input.max = String(def.max);
      fromIn.input.step = String(def.step);
      toIn.input.min = String(def.min);
      toIn.input.max = String(def.max);
      toIn.input.step = String(def.step);
      if (vals.length) {
        fromIn.set(cfg.from !== null ? cfg.from : vals[0]);
        toIn.set(cfg.to !== null ? cfg.to : vals[vals.length - 1]);
      }
    } else {
      for (const c of COVERAGES) chipById[c.id].set(cfg.coverages.indexOf(c.id) >= 0 || c.id === def.current);
    }
    const parts = [`Now: ${def.format(def.current)}.`];
    if (plan.values.length) parts.push(`Will try ${plan.values.length} values: ${plan.values.map((x) => x.label).join(', ')} - ${plan.values.length * cfg.n} plays in all.`);
    if (plan.problems.length) parts.push(`Skipped - ${plan.problems.join('; ')}`);
    w.setText(planText, parts.join(' '));
  }

  let sweepKey = '';
  function paintSweepResult(state) {
    const wi = whatifState(state);
    const run = wi.sweepRun;
    const key = `${run ? `${run.status}|${run.runs.length}|${run.variableId}` : 'none'}|${wi.sweep.metric}|${run && run.play === state.play}`;
    if (key === sweepKey) return;
    sweepKey = key;
    w.clear(sweepSummary);
    w.clear(sweepTableBox);
    secSweep.setBadge('');
    if (!run || run.runs.length === 0) {
      chart.set(null);
      if (run && run.status === 'error') sweepSummary.appendChild(para('status gl-whatif__status--bad', `The experiment could not run: ${run.error}`));
      return;
    }
    const sum = summarizeSweep(run.runs, wi.sweep.metric, { baseIndex: run.baseIndex < run.runs.length ? run.baseIndex : 0 });
    const m = sum.metric;
    const unit = m.unit === '%' ? '%' : ` ${m.unit}`;
    const baseLabel = sum.points[sum.baseIndex] ? sum.points[sum.baseIndex].label : '';
    chart.set({
      title: `${m.label} by ${run.label.toLowerCase()} (bars: 95% interval, ${run.n} plays each)`,
      ariaLabel: `${m.label} at each value of ${run.label}: ${sum.points.map((p) => `${p.label} ${fixed(p.mean, m.digits)}${unit}`).join(', ')}`,
      kind: run.kind, unit: m.unit, xLabel: `${run.label}${run.unit ? ` (${run.unit})` : ''}`,
      points: sum.points.map((p, i) => ({ x: typeof p.value === 'number' ? p.value : i, label: run.kind === 'number' ? String(p.value) : p.label, mean: p.mean, lo: p.lo, hi: p.hi, base: run.baseIsCurrent && i === sum.baseIndex })),
    });
    secSweep.setBadge(run.status === 'running' ? 'running' : `${run.runs.length} values`);
    if (run.status !== 'running') {
      if (sum.lines.length) sweepSummary.appendChild(list(sum.lines, 'gl-whatif__list--verdict'));
      const notes = [];
      if (run.status === 'cancelled') notes.push('Cancelled: only the values (and plays) that finished are shown.');
      if (run.play !== state.play) notes.push('Play B has changed since this experiment.');
      if (run.skipped.length) notes.push(`Skipped - ${run.skipped.join('; ')}`);
      notes.push(`${m.note} Simulated estimates, not NFL statistics.`);
      sweepSummary.appendChild(para('hint', notes.join(' ')));
    }
    const table = w.table({
      dense: true, caption: `${m.label} at each value`, class: 'gl-whatif__table',
      columns: [
        { key: 'label', label: run.label, format: (v, r) => `${v}${run.baseIsCurrent && r.index === sum.baseIndex ? ' (now)' : ''}` },
        { key: 'mean', label: `${m.short} (95% interval)`, align: 'right', format: (v, r) => `${fixed(v, m.digits)} \u00b1 ${fixed(r.ci, m.digits)}${unit}${r.n !== run.n ? ` (${r.n} plays)` : ''}` },
        { key: 'vsBase', label: `vs ${baseLabel}${run.baseIsCurrent ? ' (now)' : ''}, same seeds`, align: 'right', format: (v) => (v ? h('span', { class: 'gl-whatif__delta', dataset: { tone: metricTone(v) }, text: deltaText(v, m.digits) }) : 'baseline') },
        { key: 'value', label: 'Set in B', align: 'right', format: (v, r) => w.button({ label: 'Use', size: 'sm', dataset: { gl: `whatif-sweep-apply-${r.index}` }, title: `Set ${run.label} to ${r.label} in play B (undo brings the old value back).`, onClick: () => { if (lab.applySweepValue(run.variableId, v)) ctx.toast(`Play B: ${run.label} set to ${r.label}.`, { kind: 'good' }); } }).el },
      ],
      rows: sum.points.map((p, i) => ({ ...p, index: i })),
    });
    sweepTableBox.appendChild(table.el);
  }

  // ================================================================================================================
  const root = h('div', { class: 'gl-whatif', dataset: { gl: 'whatif-panel' } }, secSetup.el, secSingle.el, secBatch.el, secSweep.el);
  el.appendChild(root);

  function paint(state) {
    paintSetup(state);
    paintSingle(state);
    paintBatch(state);
    paintSweepControls(state, false);
    paintSweepResult(state);
  }
  paint(store.getState());

  return {
    update(state) {
      paint(state);
    },
    destroy() {
      chart.destroy();
    },
  };
}

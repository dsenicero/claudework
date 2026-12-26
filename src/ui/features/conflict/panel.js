// GRIDIRON LAB - Defensive Conflict Analyzer: the "Conflicts" panel (bottom region / phone tab "Analyze").
//
//   Analyse   Auto | Design | This run      which tracks the analysis reads (a view setting: state.conflict.source)
//   Why it works                            the plain-English summary of src/analysis/conflict.js
//   Conflicts                               one card per bind, strongest first. Tap = select the defender, ring the
//                                           bind on the field (overlay 'conflict-binds') and, over a recorded run,
//                                           jump the replay to the moment the ball has to come out.
//   Measure with the engine                 re-simulates the play with the defender's assignment pushed toward each
//                                           choice, N seeds each, on the batch worker (ui/batchClient.js); the
//                                           table shows statistics of the completed plays only.
//
// The panel never touches the play, the recording or the simulation: it writes its own slice, the selection, the
// replay cursor and one overlay toggle.

import { overlayOn } from '../../store.js';
import { startBatch } from '../../batchClient.js';
import { conflictKindLabel, counterfactualVariants, summarizeCounterfactual } from '../../../analysis/conflict.js';
import {
  OVERLAY_ID, PANEL_ID, SAMPLE_SIZES, analysisFor, conflictState, hasFreshRun, jumpTick, measurementOf, setMeasurement,
  sourceFor, windowText,
} from './model.js';

const slug = (id) => String(id).replace(/[^A-Za-z0-9_]+/g, '-');

export function mountConflictPanel(el, ctx) {
  const { h, w, actions, dispatch, getState } = ctx;
  let alive = true;
  let progressUi = null; // { id, bar } of the running measurement on screen

  const sourceSeg = w.segmented({
    label: 'Analyse',
    options: [
      { value: 'auto', label: 'Auto', title: 'The recorded run while replaying, the design otherwise', dataset: { gl: 'conflict-source-auto' } },
      { value: 'design', label: 'Design', title: 'Project the routes of the design (before any snap)', dataset: { gl: 'conflict-source-design' } },
      { value: 'recording', label: 'This run', title: 'Read the recorded tracks of the last run and show what the defender actually chose', dataset: { gl: 'conflict-source-recording' } },
    ],
    value: conflictState(getState()).source,
    onChange: (v) => dispatch({ type: 'conflict/source', source: v }),
  });
  sourceSeg.el.dataset.gl = 'conflict-source';
  const fieldBtn = w.button({
    label: 'Show on field', icon: 'eye', size: 'sm', pressed: false, dataset: { gl: 'conflict-overlay' },
    title: 'Draw the binds on the field (overlay "Conflict binds")',
    onClick: () => dispatch(actions.toggleOverlay(OVERLAY_ID, !overlayOn(getState(), OVERLAY_ID, false), false)),
  });
  const status = h('p', { class: 'gl-conflict__status', dataset: { gl: 'conflict-status' }, attrs: { role: 'status' } });
  const why = h('div', { class: 'gl-conflict__why', dataset: { gl: 'conflict-why' } });
  const list = h('div', { class: 'gl-conflict__list', dataset: { gl: 'conflict-list' } });
  const root = h('div', { class: 'gl-conflict', dataset: { gl: 'conflict-panel' } },
    h('div', { class: 'gl-conflict__bar' }, h('span', { class: 'gl-conflict__barlabel', text: 'Analyse' }), sourceSeg.el, fieldBtn.el),
    status, why, list);
  el.appendChild(root);

  function focus(item) {
    const cur = conflictState(getState()).focusId;
    if (cur === item.id) {
      dispatch({ type: 'conflict/focus', id: null });
      return;
    }
    dispatch({ type: 'conflict/focus', id: item.id });
    if (!overlayOn(getState(), OVERLAY_ID, false)) dispatch(actions.toggleOverlay(OVERLAY_ID, true, false));
    if (getState().selection.playerId !== item.defenderId) dispatch(actions.select(item.defenderId));
    const s = getState();
    if (sourceFor(s) === 'recording' && s.sim.recording) {
      if (s.mode !== 'replay') dispatch(actions.setMode('replay'));
      if (getState().replay.playing) dispatch(actions.togglePlay(false));
      dispatch(actions.setReplayTick(jumpTick(s.sim.recording, item.peak.tThrow)));
    }
    // on a phone, keep the field in view next to the card
    const ui = getState().ui;
    if (ui.layout === 'mobile' && ui.activeSheet && ui.sheetSize === 'full') dispatch(actions.openSheet(ui.activeSheet, 'half', PANEL_ID));
  }

  function measure(item) {
    const play = getState().play;
    const prev = measurementOf(play, item.id);
    if (prev && prev.status === 'running') return;
    const n = conflictState(getState()).n;
    let variants;
    try {
      variants = counterfactualVariants(play, item);
    } catch (err) {
      ctx.toast(`Cannot build the counterfactual: ${err && err.message ? err.message : err}`, { kind: 'bad' });
      return;
    }
    if (variants.length < 2) {
      ctx.toast('This conflict has no alternative assignment to test.', { kind: 'bad' });
      return;
    }
    const record = setMeasurement(play, item.id, { status: 'running', done: 0, total: n * variants.length, n, result: null, error: null, cancelled: false, cancel: null });
    const doneBy = variants.map(() => 0);
    let jobs;
    try {
      jobs = variants.map((v, i) => startBatch(v.play, {
        n, seedBase: play.seed,
        onProgress(done) {
          doneBy[i] = done;
          record.done = doneBy.reduce((a, b) => a + b, 0);
          if (alive && progressUi && progressUi.id === item.id && getState().play === play) {
            progressUi.bar.set(record.done / record.total, `${record.done} / ${record.total} plays`);
          }
        },
      }));
    } catch (err) {
      record.status = 'error';
      record.error = String(err && err.message ? err.message : err);
      render();
      return;
    }
    record.cancel = () => jobs.forEach((j) => j.cancel());
    Promise.all(jobs.map((j) => j.promise)).then((results) => {
      // statistics of exactly the plays that finished (a cancelled batch reports fewer plays per choice)
      record.result = summarizeCounterfactual(item, variants.map((v, i) => ({ id: v.id, label: v.label, takes: v.takes, opens: v.opens, rows: results[i].plays })));
      record.cancelled = results.some((r) => r.cancelled);
      record.seedBase = play.seed;
      record.status = 'done';
      if (alive) render();
    }, (err) => {
      record.status = 'error';
      record.error = String(err && err.message ? err.message : err);
      if (alive) render();
    });
    render();
  }

  function kv(pairs) {
    const dl = h('dl', { class: 'gl-kv gl-conflict__kv' });
    for (let i = 0; i < pairs.length; i++) {
      dl.appendChild(h('dt', { text: pairs[i][0] }));
      dl.appendChild(h('dd', { text: pairs[i][1] }));
    }
    return dl;
  }

  function geometryOf(item) {
    const g = item.geometry;
    const yd = (v) => `${v.toFixed(1)} yd`;
    if (item.kind === 'leverage') {
      return kv([
        ['Leverage / break', `${item.leverage} leverage, ${item.breakDir === 'in' ? 'inside' : 'outside'} break at ${yd(item.breakDepth)}`],
        ['Trail (model)', `${yd(item.openYards)} at ${item.openAt.toFixed(1)} s`],
        ['Speed edge', `${item.speedEdge >= 0 ? '+' : ''}${item.speedEdge.toFixed(2)} yd/s for the receiver`],
      ]);
    }
    const rows = [['Window', `ball arriving ${windowText(item)}; thrown by ${item.peak.tThrow.toFixed(2)} s`]];
    if (item.kind === 'rub') {
      rows.push(['Mesh', `${yd(g.separation)} apart at ${item.peak.tMesh.toFixed(1)} s, ${yd(g.mesh.depth)} deep, ${g.crossingAngle}\u00b0`]);
      rows.push(['Traffic', `a body ${yd(g.bodyOnPath)} from his path; he trails by ${yd(g.trail)}`]);
    } else {
      rows.push(['Threats', `${yd(g.separation)} apart (${yd(g.depthGap)} in depth, ${yd(g.lateralGap)} across)`]);
      if (g.breakYards) rows.push(['His break', `reacts in ${g.reaction.toFixed(2)} s, top speed ${g.maxSpeed.toFixed(1)} yd/s: ${yd(g.breakYards[0])} / ${yd(g.breakYards[1])} while the ball is in the air`]);
      rows.push(['Cannot cover both by', yd(Math.max(0, g.margin))]);
      if (item.kind === 'seam') rows.push(['Seam itself', g.seamOpen > 0 ? `open by ${yd(g.seamOpen)} if neither comes off` : `closed by ${g.seamHelpId || 'the defense'} if neither comes off`]);
    }
    return kv(rows);
  }

  function optionsOf(item) {
    const ul = h('ul', { class: 'gl-conflict__opts' });
    const options = item.options || [];
    for (let i = 0; i < options.length; i++) {
      const o = options[i];
      ul.appendChild(h('li', null,
        h('span', { class: 'gl-conflict__if', text: `If ${o.label}:` }),
        h('span', { class: `gl-conflict__open${o.openYards > 0 ? '' : ' is-closed'}`, text: o.openYards > 0 ? `${o.opens} open by ${o.openYards.toFixed(1)} yd at ${o.openAt.toFixed(1)} s` : `${o.opens} is closed (${o.nextDefenderId || 'help'} gets there)` }),
        o.openYards > 0 && o.nextDefenderId && o.nextDefenderId !== item.defenderId ? h('span', { class: 'gl-conflict__dim', text: `nearest help: ${o.nextDefenderId}` }) : null));
    }
    return ul;
  }

  function measureBox(item, state) {
    const play = state.play;
    const rec = measurementOf(play, item.id);
    const box = h('div', { class: 'gl-conflict__measure', dataset: { gl: 'conflict-measure-box' } });
    const nSeg = w.segmented({
      label: 'Plays per choice',
      options: SAMPLE_SIZES.map((n) => ({ value: n, label: String(n), dataset: { gl: `conflict-n-${n}` } })),
      value: conflictState(state).n,
      onChange: (n) => dispatch({ type: 'conflict/n', n }),
    });
    const running = !!rec && rec.status === 'running';
    const runBtn = w.button({ label: rec && rec.status === 'done' ? 'Measure again' : 'Measure with the engine', icon: 'play', variant: 'primary', dataset: { gl: 'conflict-measure' }, disabled: running, onClick: () => measure(item) });
    const cancelBtn = w.button({ label: 'Cancel', variant: 'danger', dataset: { gl: 'conflict-cancel' }, onClick: () => { if (rec && rec.cancel) rec.cancel(); } });
    cancelBtn.el.hidden = !running;
    box.appendChild(h('p', { class: 'gl-conflict__note', text: 'Re-simulates the play with only this defender\u2019s assignment changed toward each choice, on the same seeds. Measured, not estimated.' }));
    box.appendChild(h('div', { class: 'gl-conflict__bar' }, h('span', { class: 'gl-conflict__barlabel', text: 'Plays per choice' }), nSeg.el, runBtn.el, cancelBtn.el));
    progressUi = null;
    if (running) {
      const bar = w.progress({ label: `${rec.done} / ${rec.total} plays`, value: rec.total ? rec.done / rec.total : 0 });
      bar.el.dataset.gl = 'conflict-progress';
      box.appendChild(bar.el);
      progressUi = { id: item.id, bar };
    } else if (rec && rec.status === 'error') {
      box.appendChild(h('p', { class: 'gl-conflict__err', dataset: { gl: 'conflict-error' }, text: `The measurement failed: ${rec.error}` }));
    } else if (rec && rec.status === 'done' && rec.result) {
      const res = rec.result;
      const ids = item.receiverIds || [];
      const cols = [
        { key: 'label', label: 'Choice' },
        { key: 'n', label: 'Plays', align: 'right' },
        { key: 'ypp', label: 'Yd/play', align: 'right' },
        { key: 'comp', label: 'Comp %', align: 'right' },
        { key: 'int', label: 'INT %', align: 'right' },
      ];
      for (let i = 0; i < ids.length; i++) cols.push({ key: `r${i}`, label: `${ids[i]} tgt / caught`, align: 'right' });
      const rows = res.variants.map((v) => {
        const row = { id: v.id, label: v.label, n: String(v.n), ypp: v.yardsPerPlay.toFixed(1), comp: v.attempts ? v.completionPct.toFixed(0) : '\u2013', int: v.intPct.toFixed(0) };
        for (let i = 0; i < ids.length; i++) row[`r${i}`] = `${v.receivers[ids[i]].targets} / ${v.receivers[ids[i]].completions}`;
        return row;
      });
      const table = w.table({ columns: cols, rows, rowKey: (r) => r.id, dense: true, caption: 'Measured outcome of each choice' });
      table.el.dataset.gl = 'conflict-result';
      box.appendChild(table.el);
      box.appendChild(h('p', { class: 'gl-conflict__verdict', dataset: { gl: 'conflict-verdict' }, text: res.verdict || 'Not enough completed plays for a verdict.' }));
      box.appendChild(h('p', { class: 'gl-conflict__dim', text: `${rec.cancelled ? 'Cancelled: statistics of the plays that finished. ' : ''}Seeds: batch seed ${rec.seedBase}, the same ${rec.n} snaps for every choice.` }));
    }
    return box;
  }

  function card(item, state, focusId) {
    const on = item.id === focusId;
    const head = h('button', {
      class: 'gl-conflict__head', type: 'button', dataset: { gl: `conflict-item-${slug(item.id)}`, kind: item.kind },
      attrs: { 'aria-expanded': on ? 'true' : 'false' },
      title: on ? 'Tap to release the focus' : 'Tap to select the defender and show the bind on the field',
    },
    h('span', { class: `gl-conflict__sev is-${item.severityLabel}` }, h('b', { text: String(item.severity) }), h('span', { text: item.severityLabel })),
    h('span', { class: 'gl-conflict__title' },
      h('span', { class: 'gl-conflict__name', text: item.title }),
      h('span', { class: 'gl-conflict__when', text: `${conflictKindLabel(item.kind)} \u00b7 ${windowText(item)}` })));
    head.addEventListener('click', () => focus(item));
    const body = h('div', { class: 'gl-conflict__body' }, h('p', { class: 'gl-conflict__text', text: item.text }));
    if (item.actual && item.actual.text) body.appendChild(h('p', { class: `gl-conflict__actual${item.actual.threwOpenSide ? ' is-hit' : ''}`, dataset: { gl: `conflict-actual-${slug(item.id)}` }, text: item.actual.text }));
    if (on) {
      body.appendChild(geometryOf(item));
      if (item.options) body.appendChild(optionsOf(item));
      body.appendChild(measureBox(item, state));
    }
    return h('div', { class: `gl-conflict__card${on ? ' is-focus' : ''}`, dataset: { id: item.id } }, head, body);
  }

  function render() {
    if (!alive) return;
    const state = getState();
    const slice = conflictState(state);
    sourceSeg.set(slice.source);
    fieldBtn.setPressed(overlayOn(state, OVERLAY_ID, false));
    let analysis;
    try {
      analysis = analysisFor(state);
    } catch (err) {
      analysis = { ok: false, error: String(err && err.message ? err.message : err), conflicts: [], mismatches: [], summary: { headline: '', lines: [] } };
    }
    w.clear(why);
    w.clear(list);
    progressUi = null;
    if (!analysis.ok) {
      status.textContent = '';
      list.appendChild(w.emptyState('No analysis', analysis.error ? `The play cannot be analysed: ${analysis.error}.` : 'Load a play to analyse it.'));
      return;
    }
    const src = sourceFor(state);
    const fresh = hasFreshRun(state);
    status.textContent = src === 'recording'
      ? `Reading the recorded run (seed ${state.sim.seed}): real tracks up to ${analysis.horizon.toFixed(1)} s, and what each defender actually chose.`
      : `Projected from the design (engine route projection, modelled defenders).${slice.source === 'recording' && !fresh ? ' No run of this exact play yet: press Run.' : fresh ? '' : ' Run the play to see what the defender actually chose.'}`;
    why.appendChild(h('h3', { class: 'gl-conflict__h', text: 'Why it works' }));
    why.appendChild(h('p', { class: 'gl-conflict__headline', dataset: { gl: 'conflict-headline' }, text: analysis.summary.headline }));
    for (let i = 0; i < analysis.summary.lines.length; i++) why.appendChild(h('p', { class: 'gl-conflict__line', text: analysis.summary.lines[i] }));

    list.appendChild(h('h3', { class: 'gl-conflict__h', dataset: { gl: 'conflict-count' }, text: `Conflicts (${analysis.conflicts.length})` }));
    if (analysis.conflicts.length === 0) {
      list.appendChild(w.emptyState('No defender in a bind', 'A conflict needs two routes that one defender cannot both cover while the ball is in the air. Try a high-low (Smash, Flood) or a crossing concept (Mesh) against this coverage.'));
    }
    for (let i = 0; i < analysis.conflicts.length; i++) list.appendChild(card(analysis.conflicts[i], state, slice.focusId));
    if (analysis.mismatches.length > 0) {
      list.appendChild(h('h3', { class: 'gl-conflict__h', dataset: { gl: 'conflict-mismatch-count' }, text: `Man matchups (${analysis.mismatches.length})` }));
      for (let i = 0; i < analysis.mismatches.length; i++) list.appendChild(card(analysis.mismatches[i], state, slice.focusId));
    }
    list.appendChild(h('p', { class: 'gl-conflict__dim gl-conflict__foot', text: 'Severity (0\u2013100) grows with the yards left open by the defender\u2019s better choice and with how long the bind lasts. "Open by" is an estimate from positions, reaction time and speed; "Measure with the engine" is the real simulation.' }));
  }

  ctx.subscribe((s) => [s.play, s.sim.recording, s.sim.stale, s.mode === 'replay', s.conflict, overlayOn(s, OVERLAY_ID, false)], render, { fireNow: true });

  return {
    destroy() {
      alive = false;
      progressUi = null;
    },
  };
}

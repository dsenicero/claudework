// GRIDIRON LAB - Developer diagnostics panel.
// Reads the recording at the replay cursor (states, assignments, the QB's scores), the engine's set-up for the play
// (perception delays), the renderer's counters, and runs the self-checks of src/analysis/labChecks.js on demand.
// It never writes to a recording; the checks simulate private clones of the play.

import {
  playerRows, designPlayerRows, stateTransitions, transitionsUpTo, qbEvaluations, candidateScoresAt, perceptionDelays,
} from '../../../analysis/labDiagnostics.js';
import {
  determinismCheck, INTEGRITY_CHECKS, runIntegrityCheck, paramSensitivity, probePlayFor, createBenchmark, benchmarkRates,
} from '../../../analysis/labChecks.js';
import { labParamList } from '../../../analysis/labParams.js';

export const BENCHMARK_PLAYS = 30;
const TRANSITION_ROWS = 40;
const TABLE_MIN_MS = 110; // per-tick tables repaint at most ~9 times a second while the replay is playing

function clockNow() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : 0;
}

function later(fn) {
  return setTimeout(fn, 0);
}

function pctText(v) {
  return typeof v === 'number' ? `${Math.round(v * 100)}%` : '-';
}

function ydText(v) {
  return typeof v === 'number' ? v.toFixed(1) : '-';
}

/** Panel mount (docs/UI_GUIDE.md section 3). */
export function mountDiagnosticsPanel(el, ctx) {
  const { h, w, fmt, actions, dispatch } = ctx;
  let dead = false;
  const open = { players: true, transitions: false, qb: true, perception: false, timing: true, checks: true };
  const sec = (id, title, ...children) => {
    const s = w.section({ title, open: open[id], onToggle: (v) => { open[id] = v; refresh(true); } }, ...children);
    s.el.dataset.gl = `lab-diag-sec-${id}`;
    return s;
  };
  const seek = (tick) => {
    if (!ctx.getState().sim.recording) return;
    dispatch(actions.setMode('replay'));
    dispatch(actions.togglePlay(false));
    dispatch(actions.setReplayTick(tick));
  };

  const where = h('p', { class: 'gl-note gl-labdiag__where', dataset: { gl: 'lab-diag-where' } });

  // ---- players at the cursor --------------------------------------------------------------------------------
  let team = 'all';
  const teamSeg = w.segmented({
    label: 'Team filter',
    options: [{ value: 'all', label: 'All 22', dataset: { gl: 'lab-diag-team-all' } }, { value: 'O', label: 'Offense', dataset: { gl: 'lab-diag-team-O' } }, { value: 'D', label: 'Defense', dataset: { gl: 'lab-diag-team-D' } }],
    value: team,
    onChange: (v) => {
      team = v;
      teamSeg.set(v);
      refresh(true);
    },
  });
  const playersTable = w.table({
    dense: true, caption: 'Every player: state and assignment at the replay cursor',
    columns: [
      { key: 'id', label: 'Player' },
      { key: 'pos', label: 'Pos' },
      { key: 'state', label: 'State', format: (v) => fmt.routeName(v) },
      { key: 'job', label: 'Assignment' },
      { key: 'speed', label: 'yd/s', align: 'right', format: (v) => v.toFixed(1) },
      { key: 'engagedWith', label: 'Engaged' },
    ],
    rowKey: (r) => r.id,
    onRowClick: (r) => dispatch(actions.select(r.id)),
  });
  playersTable.el.dataset.gl = 'lab-diag-players';
  const playersSec = sec('players', 'Players at this moment',
    h('p', { class: 'gl-note', text: 'State is each player\'s decision state on this tick; Assignment follows mid-play changes (pattern-match conversions, pass-offs). Tap a row to select the player.' }),
    h('div', { class: 'gl-panel__bar' }, teamSeg.el), playersTable.el);

  // ---- state transitions ------------------------------------------------------------------------------------
  let transScope = 'all';
  const transSeg = w.segmented({
    label: 'Whose transitions',
    options: [{ value: 'all', label: 'All players', dataset: { gl: 'lab-diag-trans-all' } }, { value: 'selected', label: 'Selected player', dataset: { gl: 'lab-diag-trans-selected' } }],
    value: transScope,
    onChange: (v) => {
      transScope = v;
      transSeg.set(v);
      refresh(true);
    },
  });
  const transTable = w.table({
    dense: true, caption: 'State transitions up to the replay cursor, newest first',
    columns: [
      { key: 't', label: 'Time', align: 'right', format: (v) => fmt.time(v) },
      { key: 'id', label: 'Player' },
      { key: 'from', label: 'From', format: (v) => fmt.routeName(v) },
      { key: 'to', label: 'To', format: (v) => fmt.routeName(v) },
    ],
    rowKey: (r) => `${r.tick}|${r.id}`,
    onRowClick: (r) => seek(r.tick),
  });
  transTable.el.dataset.gl = 'lab-diag-transitions';
  const transCount = h('span', { class: 'gl-note', dataset: { gl: 'lab-diag-trans-count' } });
  const transSec = sec('transitions', 'State transitions',
    h('p', { class: 'gl-note', text: 'Every change of a player\'s state up to the replay cursor, newest first. Tap a row to jump the replay to that tick.' }),
    h('div', { class: 'gl-panel__bar' }, transSeg.el, transCount), transTable.el);

  // ---- quarterback scores -----------------------------------------------------------------------------------
  const candTable = w.table({
    dense: true, caption: 'What the quarterback model sees for each receiver on this tick',
    columns: [
      { key: 'id', label: 'Receiver', format: (v, r) => (r.isRead ? `${v} (his read)` : v) },
      { key: 'windowScore', label: 'Window', align: 'right', format: pctText },
      { key: 'separation', label: 'Sep yd', align: 'right', format: ydText },
      { key: 'nearestDefender', label: 'Nearest' },
      { key: 'laneBlocked', label: 'Lane', format: (v) => (v ? 'BLOCKED' : 'clear') },
    ],
    rowKey: (r) => r.id,
    onRowClick: (r) => dispatch(actions.select(r.id)),
  });
  candTable.el.dataset.gl = 'lab-diag-candidates';
  const evalTable = w.table({
    dense: true, caption: 'Every scored evaluation the quarterback made',
    columns: [
      { key: 't', label: 'Time', align: 'right', format: (v) => fmt.time(v) },
      { key: 'verdict', label: 'Decision' },
      { key: 'target', label: 'Target' },
      { key: 'score', label: 'Score', align: 'right', format: (v) => v.toFixed(2) },
      { key: 'compProb', label: 'Comp', align: 'right', format: pctText },
      { key: 'intRisk', label: 'INT', align: 'right', format: pctText },
      { key: 'sep', label: 'Sep', align: 'right', format: ydText },
      { key: 'projSep', label: 'At arrival', align: 'right', format: ydText },
      { key: 'reasons', label: 'Flags', format: (v) => (v.length ? v.join(', ') : '-') },
    ],
    rowKey: (r, i) => String(i),
    onRowClick: (r) => seek(r.tick),
  });
  evalTable.el.dataset.gl = 'lab-diag-evals';
  const qbNote = h('p', { class: 'gl-note', dataset: { gl: 'lab-diag-qb-note' } });
  const qbSec = sec('qb', 'Quarterback decision scores',
    qbNote,
    h('p', { class: 'gl-field__label', text: 'Each receiver on this tick' }), candTable.el,
    h('p', { class: 'gl-field__label', text: 'Each evaluation he made (tap to jump there)' }), evalTable.el,
    h('p', { class: 'gl-note', text: 'Score is the model\'s overall value of the throw (above 0 = worth throwing). Comp = chance to complete, INT = interception risk, Sep = separation now and projected when the ball arrives. These are the numbers the engine logged on that tick, not a recalculation.' }));

  // ---- perception delays ------------------------------------------------------------------------------------
  const percTable = w.table({
    dense: true, caption: 'Reaction and recognition delays for this play and seed',
    columns: [
      { key: 'id', label: 'Player' },
      { key: 'pos', label: 'Pos' },
      { key: 'reactionMs', label: 'Reaction', align: 'right', format: (v, r) => `${v} ms (${r.reactionTicks} ticks)` },
      { key: 'recognitionMs', label: 'Play recog.', align: 'right', format: (v) => (v === null ? '-' : `${v} ms`) },
      { key: 'extra', label: 'Route recog. / QB read', align: 'right', format: (v, r) => (r.routeRecogMs !== null ? `${r.routeRecogMs} ms` : r.readMs !== null ? `${r.readMs} ms per read` : '-') },
      { key: 'varianceMul', label: 'This seed', align: 'right', format: (v) => `x${v.toFixed(2)}` },
    ],
    rowKey: (r) => r.id,
    onRowClick: (r) => dispatch(actions.select(r.id)),
  });
  percTable.el.dataset.gl = 'lab-diag-perception';
  const percNote = h('p', { class: 'gl-note', dataset: { gl: 'lab-diag-perception-note' } });
  const percSec = sec('perception', 'Perception delays',
    h('p', { class: 'gl-note', text: 'Nobody sees the present. Each player acts on where opponents were one reaction time ago (60 ticks = 1 second); recognition is the extra time to diagnose the play or a route break. Values include the Coaching Lab scales, fatigue and this seed\'s per-play variance.' }),
    percNote, percTable.el);

  // ---- timing -----------------------------------------------------------------------------------------------
  const kv = (label, gl) => {
    const dd = h('dd', { dataset: { gl } });
    return { dt: h('dt', { text: label }), dd };
  };
  const tFrame = kv('Last frame drawn in', 'lab-diag-frame-ms');
  const tFps = kv('Frames drawn in the last second', 'lab-diag-fps');
  const tFrames = kv('Frames drawn since start', 'lab-diag-frames');
  const tStatic = kv('Field background redraws', 'lab-diag-static');
  const tMarkers = kv('Player markers per frame', 'lab-diag-markers');
  const tOverlay = kv('Overlay errors', 'lab-diag-overlay-errors');
  const tSim = kv('Last simulation', 'lab-diag-sim-ms');
  const tBench = kv('Benchmark', 'lab-diag-benchmark-result');
  const benchBtn = w.button({ label: `Run benchmark (${BENCHMARK_PLAYS} plays)`, size: 'sm', dataset: { gl: 'lab-diag-benchmark' }, title: 'Simulate this play on many seeds and time it on this device', onClick: () => runBenchmark() });
  const benchBar = w.progress({ label: '' });
  benchBar.el.hidden = true;
  const timingSec = sec('timing', 'Frame timing and simulation speed',
    h('dl', { class: 'gl-kv' }, [tFrame, tFps, tFrames, tStatic, tMarkers, tOverlay, tSim, tBench].map((r) => [r.dt, r.dd])),
    h('p', { class: 'gl-note', text: 'The field is only redrawn when something changes, so 0 frames while nothing moves is normal. The simulation runs at a fixed 60 ticks per second of game time, whatever the drawing speed.' }),
    h('div', { class: 'gl-panel__bar' }, benchBtn.el), benchBar.el);

  // ---- self-checks ------------------------------------------------------------------------------------------
  const detBtn = w.button({ label: 'Determinism self-check', size: 'sm', dataset: { gl: 'lab-diag-determinism' }, title: 'Simulate the same seed twice and compare the fingerprints', onClick: () => runDeterminism() });
  const detOut = h('p', { class: 'gl-labdiag__result', dataset: { gl: 'lab-diag-determinism-result', status: 'idle' }, text: 'Not run yet.' });
  const intBtn = w.button({ label: 'Integrity quick-check', size: 'sm', dataset: { gl: 'lab-diag-integrity' }, title: 'Run a quick subset of the simulation integrity rules on this play', onClick: () => runIntegrity() });
  const intSummary = h('p', { class: 'gl-labdiag__result', dataset: { gl: 'lab-diag-integrity-result', status: 'idle' }, text: 'Not run yet.' });
  const intItems = INTEGRITY_CHECKS.map((c) => {
    const badge = h('span', { class: 'gl-labdiag__badge', text: '...' });
    const detail = h('span', { class: 'gl-labdiag__detail', text: '' });
    const li = h('li', { class: 'gl-labdiag__check', dataset: { gl: `lab-diag-check-${c.id}`, status: 'idle' } },
      badge, h('span', { class: 'gl-labdiag__ctitle' }, h('b', { text: c.title }), h('span', { class: 'gl-labdiag__rule', text: c.rule }), detail));
    return { def: c, li, badge, detail };
  });
  const intList = h('ul', { class: 'gl-labdiag__checks' }, intItems.map((i) => i.li));
  const sliderBtn = w.button({ label: 'Check every slider on this play', size: 'sm', dataset: { gl: 'lab-diag-sliders' }, title: 'Move each Coaching Lab slider to both ends and see whether this play\'s recording changes', onClick: () => runSliderCheck() });
  const sliderCancel = w.button({ label: 'Stop', size: 'sm', variant: 'ghost', dataset: { gl: 'lab-diag-sliders-stop' }, onClick: () => { sliderStop = true; } });
  sliderCancel.el.hidden = true;
  const sliderBar = w.progress({ label: '' });
  sliderBar.el.hidden = true;
  const sliderOut = h('p', { class: 'gl-labdiag__result', dataset: { gl: 'lab-diag-sliders-result', status: 'idle' }, text: 'Not run yet.' });
  const sliderTable = w.table({
    dense: true, caption: 'Does each Coaching Lab slider change this play?',
    columns: [
      { key: 'label', label: 'Slider' },
      { key: 'verdict', label: 'Result' },
      { key: 'detail', label: 'Runs changed' },
    ],
    rowKey: (r) => r.key,
  });
  sliderTable.el.dataset.gl = 'lab-diag-sliders-table';
  sliderTable.el.hidden = true;
  const checksSec = sec('checks', 'Self-checks',
    h('p', { class: 'gl-note', text: 'These run the real engine on private copies of the current play; the replay on screen is not touched. The complete rule suite is the automated test run (npm test).' }),
    h('div', { class: 'gl-panel__bar' }, detBtn.el), detOut,
    h('div', { class: 'gl-panel__bar' }, intBtn.el), intSummary, intList,
    h('div', { class: 'gl-panel__bar' }, sliderBtn.el, sliderCancel.el), sliderBar.el, sliderOut, sliderTable.el);

  el.appendChild(h('div', { class: 'gl-labdiag', dataset: { gl: 'lab-diagnostics' } },
    where, playersSec.el, qbSec.el, transSec.el, percSec.el, timingSec.el, checksSec.el));

  // ---- painting ---------------------------------------------------------------------------------------------
  let lastPaint = 0;
  let pending = 0;
  let cacheRec = null;
  let cacheTrans = [];
  let cacheEvals = [];
  const keys = { where: null, players: null, cand: null, trans: null, evals: null, evalActive: null, perc: null, sim: null };

  function recState(state) {
    const rec = state.sim.recording;
    const live = !!rec && state.mode === 'replay';
    return { rec, live, tick: live ? Math.round(state.replay.tick) : 0 };
  }

  function paint(state, force) {
    const { rec, live, tick } = recState(state);
    if (rec !== cacheRec) {
      cacheRec = rec;
      cacheTrans = rec ? stateTransitions(rec) : [];
      cacheEvals = rec ? qbEvaluations(rec.events) : [];
      keys.trans = keys.evals = keys.cand = keys.players = null;
    }
    const whereKey = `${live}|${tick}|${state.sim.seed}|${state.sim.stale}|${state.play.seed}`;
    if (whereKey !== keys.where) {
      keys.where = whereKey;
      const frame = live ? rec.frames[Math.min(tick, rec.frames.length - 1)] : null;
      w.setText(where, live
        ? `Replay cursor: ${fmt.time(frame.t)} after the snap (tick ${tick} of ${rec.frames.length - 1}), phase "${fmt.routeName(frame.phase)}", seed ${state.sim.seed}.`
        : rec
          ? 'Design mode: showing the line-up. Go back to the replay (or press Run) to see live states.'
          : 'No simulation yet: showing the line-up. Press Run to see states, transitions and the quarterback\'s scores.');
    }

    if (open.players) {
      const k = `${live ? `r${state.sim.runId}|${tick}` : 'design'}|${team}|${live ? '' : state.play.id}`;
      if (force || k !== keys.players || (!live && state.play !== keys.playersPlay)) {
        keys.players = k;
        keys.playersPlay = state.play;
        const rows = live ? playerRows(rec, tick, state.sim.play) : designPlayerRows(state.play);
        playersTable.setRows(team === 'all' ? rows : rows.filter((r) => r.team === team));
      }
      playersTable.setActive(state.selection.playerId);
    }

    if (open.qb) {
      const k = live ? `r${state.sim.runId}|${tick}` : 'none';
      if (force || k !== keys.cand) {
        keys.cand = k;
        const c = live ? candidateScoresAt(rec, tick) : null;
        candTable.setRows(c ? c.rows : []);
        candTable.el.hidden = !c;
        w.setText(qbNote, c
          ? (c.released
            ? `At ${fmt.time(c.t)} the ball is already out (or the play is over): the quarterback is no longer judging anybody, so Window is blank. Separation and the nearest defender are still the recorded positions.`
            : `At ${fmt.time(c.t)}: eyes on ${c.readId || 'nobody yet'}, pocket pressure ${Math.round((c.pressure || 0) * 100)}%. Window is how open the model judges each receiver (100% = throw it).`)
          : 'Run the play and scrub the replay: this shows how open the quarterback model judges every receiver on each tick, and every scored decision he made.');
      }
      const ek = `r${state.sim.runId}|${rec ? 1 : 0}`;
      if (force || ek !== keys.evals) {
        keys.evals = ek;
        keys.evalActive = null;
        evalTable.setRows(cacheEvals);
        evalTable.el.hidden = cacheEvals.length === 0;
      }
      let active = -1;
      if (live) for (let i = 0; i < cacheEvals.length; i++) if (cacheEvals[i].tick <= tick) active = i;
      if (active !== keys.evalActive) {
        keys.evalActive = active;
        evalTable.setActive(active >= 0 ? String(active) : null);
      }
    }

    if (open.transitions) {
      const selId = state.selection.playerId;
      const upTo = live ? transitionsUpTo(cacheTrans, tick) : cacheTrans.length;
      const k = `r${state.sim.runId}|${upTo}|${transScope}|${transScope === 'selected' ? selId : ''}`;
      if (force || k !== keys.trans) {
        keys.trans = k;
        let list = cacheTrans.slice(0, upTo);
        if (transScope === 'selected') list = selId ? list.filter((t) => t.id === selId) : [];
        const total = list.length;
        const rows = list.slice(Math.max(0, total - TRANSITION_ROWS)).reverse();
        transTable.setRows(rows);
        transTable.el.hidden = rows.length === 0;
        w.setText(transCount, !rec ? 'Run the play first.'
          : transScope === 'selected' && !selId ? 'Select a player on the field or in the table above.'
            : `${total} so far${total > rows.length ? `, showing the last ${rows.length}` : ''} (${cacheTrans.length} in the whole play)`);
      }
    }

    if (open.perception) {
      const usePlay = live && !state.sim.stale ? state.sim.play : state.play;
      const useSeed = live && !state.sim.stale ? state.sim.seed : state.play.seed;
      if (force || usePlay !== keys.percPlay || useSeed !== keys.percSeed) {
        keys.percPlay = usePlay;
        keys.percSeed = useSeed;
        let rows = [];
        let msg = `For seed ${useSeed}${live && !state.sim.stale ? ' (the run on screen)' : ' (the play as it is now)'}.`;
        try {
          rows = perceptionDelays(usePlay, useSeed);
        } catch (err) {
          msg = `Cannot set this play up: ${err && err.message ? err.message : err}`;
        }
        percTable.setRows(rows);
        w.setText(percNote, msg);
      }
      percTable.setActive(state.selection.playerId);
    }

    if (open.timing) {
      const sk = `${state.sim.runId}|${state.sim.ms}`;
      if (sk !== keys.sim) {
        keys.sim = sk;
        if (!rec) w.setText(tSim.dd, 'none yet');
        else {
          const ticks = rec.frames.length;
          const gameSec = ticks / 60;
          w.setText(tSim.dd, `${state.sim.ms.toFixed(1)} ms for ${ticks} ticks (${gameSec.toFixed(1)} s of football, ${state.sim.ms > 0 ? Math.round((gameSec * 1000) / state.sim.ms) : '-'}x real time)`);
        }
      }
    }
  }

  function refresh(force) {
    if (dead) return;
    paint(ctx.getState(), force);
  }

  // ---- renderer counters (polled: they change without a store change) -----------------------------------------
  let prevFrames = -1;
  let prevAt = 0;
  const timer = setInterval(() => {
    if (dead || !open.timing || !el.isConnected || el.offsetParent === null) return;
    const r = ctx.renderer ? ctx.renderer() : null;
    if (!r || !r.stats) return;
    const st = r.stats;
    const t = clockNow();
    if (prevFrames >= 0 && t > prevAt) w.setText(tFps.dd, String(Math.round(((st.frames - prevFrames) * 1000) / (t - prevAt))));
    prevFrames = st.frames;
    prevAt = t;
    w.setText(tFrame.dd, `${st.lastMs.toFixed(2)} ms`);
    w.setText(tFrames.dd, String(st.frames));
    w.setText(tStatic.dd, String(st.staticDraws));
    w.setText(tMarkers.dd, String(st.markers));
    w.setText(tOverlay.dd, st.overlayErrors > 0 ? `${st.overlayErrors} (an overlay crashed and was switched off)` : '0');
  }, 500);
  for (const r of [tFrame, tFps, tFrames, tStatic, tMarkers, tOverlay]) w.setText(r.dd, '-');
  w.setText(tBench.dd, 'not run yet');

  // ---- actions ------------------------------------------------------------------------------------------------
  let busy = false;
  let sliderStop = false;
  function setBusy(v) {
    busy = v;
    benchBtn.setDisabled(v);
    detBtn.setDisabled(v);
    intBtn.setDisabled(v);
    sliderBtn.setDisabled(v);
  }
  function setStatus(node, status, text) {
    node.dataset.status = status;
    w.setText(node, text);
  }

  function runBenchmark() {
    if (busy) return;
    const play = ctx.getState().play;
    let job;
    try {
      job = createBenchmark(play, BENCHMARK_PLAYS, play.seed);
    } catch (err) {
      w.setText(tBench.dd, `could not start: ${err && err.message ? err.message : err}`);
      return;
    }
    setBusy(true);
    benchBar.el.hidden = false;
    let ms = 0;
    const slice = () => {
      if (dead) return;
      try {
        const t0 = clockNow();
        job.advance(3);
        ms += clockNow() - t0;
      } catch (err) {
        w.setText(tBench.dd, `failed: ${err && err.message ? err.message : err}`);
        benchBar.el.hidden = true;
        setBusy(false);
        return;
      }
      benchBar.set(job.done() / job.total, `${job.done()} of ${job.total} plays`);
      if (job.done() < job.total) {
        later(slice);
        return;
      }
      const r = benchmarkRates(job.done(), ms);
      const out = job.summary().outcomes;
      w.setText(tBench.dd, `${r.msPerPlay.toFixed(1)} ms per play, ${r.playsPerSecond.toFixed(0)} plays per second (${job.done()} plays on this device's main thread: ${out.complete} complete, ${out.incomplete} incomplete, ${out.interception} intercepted, ${out.sack} sacks)`);
      tBench.dd.dataset.done = '1';
      benchBar.el.hidden = true;
      setBusy(false);
    };
    later(slice);
  }

  function runDeterminism() {
    if (busy) return;
    setBusy(true);
    setStatus(detOut, 'pending', 'Simulating the same seed twice...');
    later(() => {
      if (dead) return;
      const play = ctx.getState().play;
      try {
        const r = determinismCheck(play, play.seed);
        setStatus(detOut, r.equal ? 'pass' : 'fail', r.equal
          ? `PASS - seed ${r.seed} simulated twice from scratch: fingerprint ${r.hashA} both times (${r.ticks} frames, ${r.outcome}). Identical play + identical seed = identical telemetry.`
          : `FAIL - seed ${r.seed} gave fingerprint ${r.hashA}, then ${r.hashB}. The simulation is not reproducible on this device.`);
      } catch (err) {
        setStatus(detOut, 'fail', `FAIL - the play could not be simulated: ${err && err.message ? err.message : err}`);
      }
      setBusy(false);
    });
  }

  function runIntegrity() {
    if (busy) return;
    setBusy(true);
    const state = ctx.getState();
    const play = state.play;
    const sim = state.sim;
    const cctx = sim.recording && !sim.stale ? { recording: sim.recording, recordingPlay: sim.play, recordingSeed: sim.seed } : null;
    for (const it of intItems) {
      it.li.dataset.status = 'pending';
      w.setText(it.badge, '...');
      w.setText(it.detail, '');
    }
    setStatus(intSummary, 'pending', 'Running...');
    let i = 0;
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    const next = () => {
      if (dead) return;
      if (i >= intItems.length) {
        setStatus(intSummary, failed > 0 ? 'fail' : 'pass', `${failed > 0 ? 'FAIL' : 'PASS'} - ${passed} passed, ${failed} failed${skipped ? `, ${skipped} not applicable to this play` : ''} (seed ${play.seed}).`);
        setBusy(false);
        return;
      }
      const it = intItems[i++];
      const r = runIntegrityCheck(it.def.id, play, play.seed, cctx);
      const status = r.pass === true ? 'pass' : r.pass === false ? 'fail' : 'skip';
      if (status === 'pass') passed++;
      else if (status === 'fail') failed++;
      else skipped++;
      it.li.dataset.status = status;
      w.setText(it.badge, status === 'pass' ? 'PASS' : status === 'fail' ? 'FAIL' : 'N/A');
      w.setText(it.detail, r.detail);
      later(next);
    };
    later(next);
  }

  function runSliderCheck() {
    if (busy) return;
    setBusy(true);
    sliderStop = false;
    sliderCancel.el.hidden = false;
    sliderBar.el.hidden = false;
    sliderTable.el.hidden = false;
    const play = ctx.getState().play;
    const seeds = [play.seed >>> 0, (play.seed + 1) >>> 0];
    const params = labParamList();
    const rows = [];
    const refCache = {};
    let i = 0;
    let liveCount = 0;
    setStatus(sliderOut, 'pending', 'Running...');
    const finish = (stopped) => {
      sliderCancel.el.hidden = true;
      sliderBar.el.hidden = true;
      const quiet = rows.length - liveCount;
      setStatus(sliderOut, quiet > 0 ? 'skip' : 'pass', `${stopped ? 'Stopped. ' : ''}${liveCount} of ${rows.length} sliders changed this play's recording on seeds ${seeds[0]} and ${seeds[1]}.${quiet > 0 ? ` ${quiet} did not: on these seeds the play never gave them anything to act on (for example no sack attempt, no pass-off, no fake to bite on). They are still live - the automated tests prove each one on a play that exercises it.` : ''}`);
      setBusy(false);
    };
    const next = () => {
      if (dead) return;
      if (sliderStop || i >= params.length) {
        finish(sliderStop && i < params.length);
        return;
      }
      const p = params[i++];
      let row;
      try {
        const probe = probePlayFor(play, p.key);
        const windAdded = p.key === 'windEffect' && probe.situation.weather.windX !== play.situation.weather.windX;
        const r = paramSensitivity(windAdded ? probe : play, p.key, { seeds, refCache: windAdded ? null : refCache });
        if (r.live) liveCount++;
        row = { key: p.key, label: p.label, verdict: r.live ? 'Live' : 'No effect here', detail: `${r.affected} of ${r.runs}${windAdded ? ' (tested with a wind added)' : ''}` };
      } catch (err) {
        row = { key: p.key, label: p.label, verdict: 'Error', detail: String(err && err.message ? err.message : err) };
      }
      rows.push(row);
      sliderTable.setRows(rows);
      sliderBar.set(i / params.length, `${i} of ${params.length} sliders`);
      later(next);
    };
    later(next);
  }

  function update(state) {
    const playing = state.replay.playing && state.mode === 'replay';
    const now = clockNow();
    if (playing && now - lastPaint < TABLE_MIN_MS) {
      if (!pending) {
        pending = setTimeout(() => {
          pending = 0;
          lastPaint = clockNow();
          refresh(false);
        }, TABLE_MIN_MS);
      }
      return;
    }
    lastPaint = now;
    paint(state, false);
  }

  refresh(true);
  return {
    update,
    destroy() {
      dead = true;
      clearInterval(timer);
      if (pending) clearTimeout(pending);
    },
  };
}

// GRIDIRON LAB - Optimizer panel (bottom region on desktop, Analyze tab on a phone).
//
// Three sections in one panel:
//   Search setup              what "better" means (objective), against whom (the play's own call or a weighted mix of
//                             coverages), how hard to look (budget) and which kinds of change may be tried
//   Improve this play         run / cancel, progress, the ranked variations with their training and held-out numbers,
//                             "Apply" (an ordinary undoable play edit) and "Send to What-If as B"
//   Best defensive answers    the same search from the other side of the ball, with the measured reason for each call
//
// The panel never computes a statistic: every number is read from model.state.<slot>.result, which
// analysis/optimizer.js / analysis/counterplay.js counted from completed simulations. Its controls change a search
// setting or - through store.actions.updatePlay - the play itself.

import { COVERAGES } from '../../../defense/coverages.js';
import { OBJECTIVES, BUDGETS, BUDGET_IDS, VARIATION_KINDS, getObjective, signedText } from '../../../analysis/optimizer.js';
import { CALL_KINDS } from '../../../analysis/counterplay.js';
import { describeSlot, coveragesFor, MIX_MAX } from './model.js';

/** Rows shown before "Show all". */
export const TOP_ROWS = 8;
/** Defensive answers shown before "Show all". */
export const TOP_ANSWERS = 5;

const VERDICT_TONE = { real: 'good', unclear: 'warn', worse: 'bad', no_gain: 'bad', untested: 'muted' };
const VERDICT_LABEL = { real: 'Holds up', unclear: 'Within the noise', worse: 'Did not hold up', no_gain: 'No gain', untested: 'Not re-tested' };
const KIND_LABEL = { formation: 'Formation', concept: 'Concept', split: 'Split', motion: 'Motion', route: 'Route swap', depth: 'Route depth', protection: 'Protection', read: 'Reads', combo: 'Combination', coverage: 'Coverage', front: 'Front', technique: 'Technique', disguise: 'Disguise' };

function whole(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

/** "66% to 71%" style before / after of one statistic. */
export function beforeAfter(label, a, b, unit) {
  const f = (v) => (unit === '%' ? `${Math.round(v)}%` : v.toFixed(1));
  return `${label} ${f(a)} to ${f(b)}`;
}

/** The measured side numbers of a ranked variation, as one line (baseline first, then the variation). */
export function statsLine(stats) {
  if (!stats || !(stats.n > 0)) return '';
  const a = stats.baseline;
  const b = stats.variant;
  return [
    beforeAfter('Completion', a.completionPct, b.completionPct, '%'),
    beforeAfter('yards per play', a.yardsPerPlay, b.yardsPerPlay, 'yd'),
    beforeAfter('explosive', a.explosivePct, b.explosivePct, '%'),
    beforeAfter('INT', a.intPct, b.intPct, '%'),
    beforeAfter('sack', a.sackPct, b.sackPct, '%'),
  ].join(' \u00b7 ') + ` (current play first; ${stats.n} paired seed${stats.n === 1 ? '' : 's'})`;
}

/** "+1.9" training cell text, or '-' when nothing was simulated. */
export function deltaCell(c, digits, withCi) {
  if (!c || !(c.n > 0)) return '-';
  return withCi ? `${signedText(c.diff, digits)} \u00b1 ${c.ci.toFixed(digits)}` : signedText(c.diff, digits);
}

export function mountOptimizerPanel(el, ctx, feature) {
  const { h, w, actions, dispatch, getState, toast } = ctx;
  const model = feature.model;
  let dead = false;
  let frame = 0;
  let showAll = false;
  let showAllAnswers = false;
  let estimateTimer = 0;
  let estimate = null;
  let estimateKey = null;
  let estimatePlay = null;
  const seen = {};

  el.classList.add('gl-optimizer');
  el.dataset.gl = 'optimizer-panel';

  const note = (text, cls, gl) => h('p', { class: `gl-optimizer__note${cls ? ` ${cls}` : ''}`, text, dataset: gl ? { gl } : undefined });

  const banner = h('p', { class: 'gl-optimizer__estimate', dataset: { gl: 'optimizer-estimate-note' } },
    h('strong', { text: 'Simulated estimates. ' }),
    'The optimizer tries legal variations of this play in this engine and counts what happened. Winners are chosen on training seeds and then re-tested on held-out seeds they were not chosen on: trust the held-out number. None of this is an NFL statistic.');

  // ---- Search setup ---------------------------------------------------------------------------------------------
  const objectiveDoc = note('', 'gl-optimizer__doc', 'optimizer-objective-doc');
  const objectiveSel = w.select({
    label: 'Objective', dataset: { gl: 'optimizer-objective' },
    options: OBJECTIVES.map((o) => ({ value: o.id, label: o.label })),
    value: model.state.settings.objective,
    onChange: (v) => model.setSetting({ objective: v }),
  });
  const budgetSeg = w.segmented({
    label: 'Budget',
    options: BUDGET_IDS.map((id) => ({ value: id, label: BUDGETS[id].label, dataset: { gl: `optimizer-budget-${id}` }, title: `${BUDGETS[id].rungs[BUDGETS[id].rungs.length - 1]} training seeds for the finalists, ${BUDGETS[id].heldOut} held-out seeds, combinations up to ${BUDGETS[id].depth} changes` })),
    value: model.state.settings.budget,
    onChange: (v) => model.setSetting({ budget: v }),
  });
  budgetSeg.el.dataset.gl = 'optimizer-budget';
  const budgetDoc = note('', 'gl-optimizer__doc', 'optimizer-budget-doc');
  const opponentSeg = w.segmented({
    label: 'Opponent',
    options: [
      { value: 'own', label: "This play's coverage", dataset: { gl: 'optimizer-opponent-own' } },
      { value: 'mix', label: 'Mix of coverages', dataset: { gl: 'optimizer-opponent-mix' } },
    ],
    value: model.state.settings.opponent,
    onChange: (v) => model.setSetting({ opponent: v }),
  });
  opponentSeg.el.dataset.gl = 'optimizer-opponent';
  const covChips = COVERAGES.map((c) => {
    const chip = w.chip({ label: c.label, title: c.description || c.label, dataset: { gl: `optimizer-cov-${c.id}` }, onChange: (on) => model.setMix(c.id, on ? 1 : 0) });
    return { id: c.id, label: c.label, chip };
  });
  const mixBox = h('div', { class: 'gl-optimizer__chips', dataset: { gl: 'optimizer-mix' }, attrs: { role: 'group', 'aria-label': 'Coverages in the mix' } }, covChips.map((c) => c.chip.el));
  const weightBox = h('div', { class: 'gl-optimizer__weights', dataset: { gl: 'optimizer-weights' } });
  const mixNote = note('', 'gl-optimizer__doc', 'optimizer-mix-note');
  const kindChips = VARIATION_KINDS.map((k) => {
    const chip = w.chip({ label: k.label, title: k.doc, pressed: true, dataset: { gl: `optimizer-kind-${k.id}` }, onChange: (on) => model.setKind(k.id, on) });
    return { id: k.id, chip };
  });
  const setup = w.section({ title: 'Search setup', class: 'gl-optimizer__sec' },
    h('div', { class: 'gl-optimizer__form' }, objectiveSel.el, h('div', { class: 'gl-optimizer__field' }, h('span', { class: 'gl-optimizer__label', text: 'Budget' }), budgetSeg.el)),
    objectiveDoc,
    budgetDoc,
    h('div', { class: 'gl-optimizer__field' }, h('span', { class: 'gl-optimizer__label', text: 'Opponent (for "Improve this play")' }), opponentSeg.el),
    mixBox, weightBox, mixNote,
    h('div', { class: 'gl-optimizer__field' }, h('span', { class: 'gl-optimizer__label', text: 'Kinds of change to try' }),
      h('div', { class: 'gl-optimizer__chips', attrs: { role: 'group', 'aria-label': 'Kinds of change to try' } }, kindChips.map((k) => k.chip.el))));

  // ---- a run block (shared by both searches) ---------------------------------------------------------------------
  function runBlock(slot, prefix, runLabel) {
    const plan = note('', 'gl-optimizer__plan', `${prefix}-plan`);
    const runBtn = w.button({ label: runLabel, icon: 'play', variant: 'primary', dataset: { gl: `${prefix}-run` }, onClick: () => {
      const play = getState().play;
      model.run(slot, play).then((result) => {
        if (dead || !result) return;
        if (result.cancelled) toast(`Search cancelled after ${whole(result.plays)} simulations. What finished is shown.`, { kind: 'info' });
      });
    } });
    const cancelBtn = w.button({ label: 'Cancel', variant: 'danger', dataset: { gl: `${prefix}-cancel` }, onClick: () => model.cancel(slot) });
    const prog = w.progress({ label: '' });
    prog.el.dataset.gl = `${prefix}-progress`;
    const status = h('p', { class: 'gl-optimizer__status', dataset: { gl: `${prefix}-status` }, attrs: { role: 'status', 'aria-live': 'polite' } });
    const stale = h('p', { class: 'gl-optimizer__flag is-stale', dataset: { gl: `${prefix}-stale` }, hidden: true, text: 'The play has changed since this search ran. The numbers describe the play as it was: run the search again before you apply anything.' });
    const headline = h('p', { class: 'gl-optimizer__headline', dataset: { gl: `${prefix}-headline` }, hidden: true });
    const baseline = note('', 'gl-optimizer__baseline', `${prefix}-baseline`);
    const el2 = h('div', { class: 'gl-optimizer__run' }, plan, h('div', { class: 'gl-optimizer__actions' }, runBtn.el, cancelBtn.el), prog.el, status, stale, headline, baseline);
    return { el: el2, plan, runBtn, cancelBtn, prog, status, stale, headline, baseline };
  }

  // ---- Improve this play -----------------------------------------------------------------------------------------
  const off = runBlock('offense', 'optimizer', 'Find better variations');
  const resultsBody = h('tbody');
  const resultsTable = h('div', { class: 'gl-optimizer__table-wrap', dataset: { gl: 'optimizer-results' }, hidden: true },
    h('table', { class: 'gl-optimizer__table' },
      h('caption', { class: 'gl-sr', text: 'Variations of the play, ranked on training seeds, with their held-out re-test' }),
      h('thead', null, h('tr', null,
        h('th', { text: '#', attrs: { scope: 'col' } }),
        h('th', { text: 'Change vs the current play', attrs: { scope: 'col' } }),
        h('th', { class: 'is-num', text: 'Training', attrs: { scope: 'col' } }),
        h('th', { class: 'is-num', text: 'Held-out (95%)', attrs: { scope: 'col' } }),
        h('th', { text: 'Verdict', attrs: { scope: 'col' } }))),
      resultsBody));
  const moreBtn = w.button({ label: 'Show all', variant: 'ghost', dataset: { gl: 'optimizer-show-all' }, onClick: () => { showAll = !showAll; seen.offense = null; schedule(); } });
  const caveat = note('', 'gl-optimizer__doc', 'optimizer-caveat');
  const improve = w.section({ title: 'Improve this play', class: 'gl-optimizer__sec gl-optimizer__sec--wide' }, off.el, resultsTable, h('div', { class: 'gl-optimizer__actions' }, moreBtn.el), caveat);

  // ---- Best defensive answers ---------------------------------------------------------------------------------
  const defToggles = [['fronts', CALL_KINDS[1]], ['techniques', CALL_KINDS[2]], ['disguises', CALL_KINDS[3]]].map(([key, kind]) => {
    const t = w.toggle({ label: kind.label, title: kind.doc, value: model.state.settings.defense[key], dataset: { gl: `optimizer-def-${key}` }, onChange: (on) => model.setDefenseOption(key, on) });
    return { key, t };
  });
  const def = runBlock('defense', 'optimizer-def', 'Find the best defensive calls');
  const answers = h('div', { class: 'gl-optimizer__answers', dataset: { gl: 'optimizer-def-results' } });
  const moreAnswersBtn = w.button({ label: 'Show all', variant: 'ghost', dataset: { gl: 'optimizer-def-show-all' }, onClick: () => { showAllAnswers = !showAllAnswers; seen.defense = null; schedule(); } });
  const defense = w.section({ title: 'Best defensive answers', class: 'gl-optimizer__sec gl-optimizer__sec--wide' },
    note('Holds the offense as it is and tries defensive calls against it, on the same seeds as the current call. Every coverage is always tried; switch on more to try with them.', 'gl-optimizer__doc'),
    h('div', { class: 'gl-optimizer__toggles' }, defToggles.map((x) => x.t.el)),
    def.el, answers, h('div', { class: 'gl-optimizer__actions' }, moreAnswersBtn.el));

  el.appendChild(banner);
  el.appendChild(setup.el);
  el.appendChild(improve.el);
  el.appendChild(defense.el);

  // ---- actions -----------------------------------------------------------------------------------------------
  function applyVariation(item) {
    if (model.isStale('offense', getState().play)) {
      toast('The play changed since this search ran - run it again first.', { kind: 'bad' });
      return false;
    }
    const offense = clone(item.play.offense);
    dispatch(actions.updatePlay((draft) => { draft.offense = offense; }));
    return true;
  }

  function whatIfHook() {
    const hook = typeof window !== 'undefined' ? window.__GL_WHATIF : null;
    return hook && hook.lab && typeof hook.lab.snapshot === 'function' ? hook.lab : null;
  }

  function sendToWhatIf(item) {
    const lab = whatIfHook();
    if (!lab) return;
    if (model.isStale('offense', getState().play)) {
      toast('The play changed since this search ran - run it again first.', { kind: 'bad' });
      return;
    }
    lab.snapshot(); // the play as it is becomes play A
    if (!applyVariation(item)) return; // the variation becomes the live play = play B
    const s = getState();
    if (s.ui.layout === 'mobile') dispatch(actions.openSheet('analyze', 'full', 'whatif'));
    else {
      dispatch(actions.togglePanel('bottom', true));
      dispatch(actions.setActivePanel('bottom', 'whatif'));
    }
    toast('Current play saved as A, the variation is now play B. Run the pair in What-If to watch them side by side.', { kind: 'good', ms: 5200 });
  }

  function applyCall(item) {
    if (model.isStale('defense', getState().play)) {
      toast('The play changed since this search ran - run it again first.', { kind: 'bad' });
      return;
    }
    const patch = clone(item.patch);
    dispatch(actions.updatePlay((draft) => {
      for (const k of Object.keys(patch)) draft.defense[k] = patch[k];
    }));
    toast(`Defense set to ${item.label}. Undo brings the old call back.`, { kind: 'good' });
  }

  // ---- painting ---------------------------------------------------------------------------------------------------
  function paintSetup() {
    const s = model.state.settings;
    const key = JSON.stringify(s);
    if (seen.setup === key) return;
    seen.setup = key;
    const obj = getObjective(s.objective);
    objectiveSel.set(s.objective);
    objectiveDoc.textContent = obj.doc;
    budgetSeg.set(s.budget);
    const b = BUDGETS[s.budget];
    budgetDoc.textContent = `${b.label}: every variation gets ${b.rungs[0]} seeds, the best third more, up to ${b.rungs[b.rungs.length - 1]} training seeds for the finalists; combinations of up to ${b.depth} changes; the top ${b.topK} are re-tested on ${b.heldOut} held-out seeds.`;
    opponentSeg.set(s.opponent);
    const mix = s.opponent === 'mix';
    mixBox.hidden = !mix;
    weightBox.hidden = !mix;
    mixNote.hidden = !mix;
    for (let i = 0; i < covChips.length; i++) covChips[i].chip.set(s.mix[covChips[i].id] > 0);
    for (let i = 0; i < kindChips.length; i++) kindChips[i].chip.set(s.kinds[kindChips[i].id] !== false);
    for (let i = 0; i < defToggles.length; i++) defToggles[i].t.set(s.defense[defToggles[i].key]);
    while (weightBox.firstChild) weightBox.removeChild(weightBox.firstChild);
    if (mix) {
      const list = coveragesFor(s) || [];
      let sum = 0;
      for (let i = 0; i < list.length; i++) sum += list[i].weight;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        const label = covChips.find((x) => x.id === c.id).label;
        const st = w.stepper({ label: `${label} weight`, value: c.weight, min: 1, max: MIX_MAX, step: 1, format: (v) => `${v}x (${Math.round((100 * v) / sum)}%)`, onChange: (v) => model.setMix(c.id, v) });
        st.set(c.weight);
        st.el.dataset.gl = `optimizer-weight-${c.id}`;
        weightBox.appendChild(st.el);
      }
      mixNote.textContent = list.length
        ? 'Each variation is simulated against every coverage in the mix on the same seeds; its score is the weighted average. More coverages = proportionally more simulations.'
        : 'No coverage is selected, so the search uses the coverage the play has now.';
    }
  }

  function refreshEstimate(play) {
    const key = JSON.stringify(model.state.settings);
    if (estimate && estimatePlay === play && estimateKey === key) return;
    if (estimateTimer) return;
    // Counting the legal variations means building them: wait until the play has stopped changing (a drag in
    // progress must stay smooth), then do it once.
    estimateTimer = setTimeout(() => {
      estimateTimer = 0;
      if (dead) return;
      const p = getState().play;
      try {
        estimate = model.estimate(p);
      } catch (err) {
        estimate = null;
      }
      estimatePlay = p;
      estimateKey = JSON.stringify(model.state.settings);
      seen.plan = null;
      schedule();
    }, 350);
  }

  function paintPlan(play) {
    const fresh = estimate && estimatePlay === play && estimateKey === JSON.stringify(model.state.settings);
    const key = `${fresh}|${estimate ? estimate.offense.plays : 0}|${estimate ? estimate.defense.plays : 0}`;
    if (!fresh) refreshEstimate(play);
    if (seen.plan === key) return;
    seen.plan = key;
    if (!fresh || !estimate) {
      off.plan.textContent = 'Counting the legal variations of this play...';
      def.plan.textContent = 'Counting the defensive calls...';
      return;
    }
    const o = estimate.offense;
    const b = estimate.budget;
    off.plan.textContent = o.variations > 0
      ? `${whole(o.variations)} legal single changes to try against ${o.scenarios} coverage${o.scenarios === 1 ? '' : 's'}: about ${whole(o.plays)} simulations (${b.rungs[b.rungs.length - 1]} training seeds for the finalists, ${b.heldOut} held-out).`
      : 'No legal variation of this play can be generated with the chosen kinds of change (or the play itself is not valid).';
    const d = estimate.defense;
    def.plan.textContent = d.calls > 0
      ? `${whole(d.calls)} defensive changes to try: at most about ${whole(d.plays)} simulations.`
      : 'This play cannot be simulated as it is.';
  }

  function paintRun(block, slot, play) {
    const st = model.state[slot];
    const running = st.status === 'running';
    block.runBtn.setDisabled(running);
    block.cancelBtn.el.hidden = !running;
    block.prog.el.hidden = st.status === 'idle';
    const d = describeSlot(st, Date.now());
    block.prog.set(d.fraction);
    block.status.textContent = d.text;
    block.status.classList.toggle('is-bad', st.status === 'error');
    block.stale.hidden = !(st.result && !running && model.isStale(slot, play));
  }

  function verdictPill(code) {
    return h('span', { class: 'gl-optimizer__pill', dataset: { tone: VERDICT_TONE[code] || 'muted' }, text: VERDICT_LABEL[code] || code });
  }

  function paintOffense(play) {
    paintRun(off, 'offense', play);
    const st = model.state.offense;
    const res = st.result;
    const stale = model.isStale('offense', play);
    const key = `${res ? `${res.plays}|${res.status}` : 'none'}|${showAll}|${stale}|${!!whatIfHook()}`;
    if (seen.offense === key) return;
    seen.offense = key;
    while (resultsBody.firstChild) resultsBody.removeChild(resultsBody.firstChild);
    const has = !!res && res.ranked.some((r) => r.train.n > 0);
    off.headline.hidden = !res || res.status === 'running';
    resultsTable.hidden = !has;
    moreBtn.el.hidden = !has || res.ranked.length <= TOP_ROWS;
    caveat.hidden = !res;
    off.baseline.hidden = !res || !(res.baseline.train.n > 0);
    if (!res) return;
    const obj = res.objective;
    off.headline.textContent = res.headline;
    const best = res.recommended ? res.ranked.find((r) => r.id === res.recommended) : null;
    off.headline.dataset.tone = best ? (best.warning ? 'warn' : 'good') : 'neutral';
    caveat.textContent = res.caveat;
    if (res.baseline.train.n > 0) {
      const unit = obj.unit === '%' ? '%' : ` ${obj.unit}`;
      const vs = res.coverages.map((c) => (res.coverages.length > 1 ? `${c.label} ${Math.round(100 * c.weight)}%` : c.label)).join(', ');
      off.baseline.textContent = `Current play - ${obj.short}: ${res.baseline.train.value.toFixed(obj.digits)}${unit} on the ${res.baseline.train.n} training seeds`
        + `${res.baseline.heldOut ? `, ${res.baseline.heldOut.value.toFixed(obj.digits)}${unit} on the ${res.baseline.heldOut.n} held-out seeds` : ''}. Opponent: ${vs}.`;
    }
    if (!has) return;
    moreBtn.setLabel(showAll ? `Show the top ${TOP_ROWS}` : `Show all ${res.ranked.length}`);
    const rows = showAll ? res.ranked : res.ranked.slice(0, TOP_ROWS);
    const canWhatIf = !!whatIfHook();
    const final = res.status !== 'running';
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const applyBtn = w.button({ label: 'Apply', size: 'sm', dataset: { gl: `optimizer-apply-${r.rank}` }, title: 'Make this change to the play (Undo brings the old play back)', onClick: () => {
        if (applyVariation(r)) toast(`Applied: ${r.label}. Undo brings the old play back.`, { kind: 'good', ms: 4200 });
      } });
      const wiBtn = canWhatIf ? w.button({ label: 'Send to What-If as B', size: 'sm', variant: 'ghost', dataset: { gl: `optimizer-whatif-${r.rank}` }, title: 'Keep the current play as A and load this variation as B in the What-If lab', onClick: () => sendToWhatIf(r) }) : null;
      applyBtn.setDisabled(stale || !final);
      if (wiBtn) wiBtn.setDisabled(stale || !final);
      const tone = (c) => (!c || !(c.n > 0) ? 'muted' : c.diff > 0 ? 'good' : c.diff < 0 ? 'bad' : 'muted');
      resultsBody.appendChild(h('tr', { dataset: { gl: `optimizer-row-${r.rank}`, id: r.id, verdict: r.verdict } },
        h('td', { class: 'gl-optimizer__rank', text: String(r.rank) }),
        h('td', { class: 'gl-optimizer__change' },
          h('div', { class: 'gl-optimizer__title' }, r.changes.length > 1 ? h('span', { class: 'gl-optimizer__kind', text: KIND_LABEL.combo }) : null, r.changes.length > 1 ? h('ul', { class: 'gl-optimizer__changes' }, r.changes.map((c) => h('li', { text: c }))) : h('span', { text: r.label })),
          h('div', { class: 'gl-optimizer__sentence', text: r.sentence }),
          r.stats.n > 0 ? h('div', { class: 'gl-optimizer__stats', text: statsLine(r.stats) }) : null,
          r.warning ? h('div', { class: 'gl-optimizer__flag', dataset: { gl: `optimizer-warning-${r.rank}` }, text: r.warning }) : null,
          h('div', { class: 'gl-optimizer__row-actions' }, applyBtn.el, wiBtn ? wiBtn.el : null)),
        h('td', { class: 'is-num gl-optimizer__num', dataset: { tone: tone(r.train) } }, deltaCell(r.train, obj.digits, false), h('small', { text: r.train.n > 0 ? `${r.train.n} seeds` : '' })),
        h('td', { class: 'is-num gl-optimizer__num', dataset: { tone: tone(r.heldOut) } }, deltaCell(r.heldOut, obj.digits, true), h('small', { text: r.heldOut ? `${r.heldOut.n} seeds` : '' })),
        h('td', { class: 'gl-optimizer__verdict' }, verdictPill(r.verdict))));
    }
  }

  function paintDefense(play) {
    paintRun(def, 'defense', play);
    const st = model.state.defense;
    const res = st.result;
    const stale = model.isStale('defense', play);
    const key = `${res ? `${res.plays}|${res.status}` : 'none'}|${showAllAnswers}|${stale}`;
    if (seen.defense === key) return;
    seen.defense = key;
    while (answers.firstChild) answers.removeChild(answers.firstChild);
    const has = !!res && res.ranked.some((r) => r.train.n > 0);
    def.headline.hidden = !res || res.status === 'running';
    moreAnswersBtn.el.hidden = !has || res.ranked.length <= TOP_ANSWERS;
    def.baseline.hidden = !res || !(res.baseline.train && res.baseline.train.n > 0);
    if (!res) return;
    const obj = res.objective;
    def.headline.textContent = res.headline;
    def.headline.dataset.tone = res.answers.length ? 'good' : 'neutral';
    if (res.baseline.train && res.baseline.train.n > 0) {
      const unit = obj.unit === '%' ? '%' : ` ${obj.unit}`;
      def.baseline.textContent = `Against the current call (${res.current.label}) the offense's ${obj.short} is ${res.baseline.train.value.toFixed(obj.digits)}${unit} on the ${res.baseline.train.n} training seeds`
        + `${res.baseline.heldOut ? `, ${res.baseline.heldOut.value.toFixed(obj.digits)}${unit} on the ${res.baseline.heldOut.n} held-out seeds` : ''}. Lower is better for the defense.`
        + `${res.overridesKept > 0 ? ` Your ${res.overridesKept} custom defender assignment${res.overridesKept === 1 ? '' : 's'} stayed in place under every call.` : ''}`;
    }
    if (!has) return;
    // Calls that held up come first (best held-out number first), then the rest in training order.
    const order = res.answers.map((id) => res.ranked.find((r) => r.id === id)).concat(res.ranked.filter((r) => res.answers.indexOf(r.id) < 0 && r.train.n > 0));
    moreAnswersBtn.setLabel(showAllAnswers ? `Show the top ${TOP_ANSWERS}` : `Show all ${order.length}`);
    const rows = showAllAnswers ? order : order.slice(0, TOP_ANSWERS);
    const final = res.status !== 'running';
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const applyBtn = w.button({ label: 'Apply this call', size: 'sm', dataset: { gl: `optimizer-def-apply-${i + 1}` }, title: 'Set the defense to this call (Undo brings the old call back)', onClick: () => applyCall(r) });
      applyBtn.setDisabled(stale || !final);
      answers.appendChild(h('article', { class: 'gl-optimizer__answer', dataset: { gl: `optimizer-def-answer-${i + 1}`, id: r.id, verdict: r.verdict } },
        h('header', { class: 'gl-optimizer__answer-head' }, h('span', { class: 'gl-optimizer__rank', text: String(i + 1) }), h('strong', { text: r.label }), verdictPill(r.verdict)),
        h('div', { class: 'gl-optimizer__sentence', text: r.sentence }),
        h('ul', { class: 'gl-optimizer__reasons' }, r.reasons.map((t) => h('li', { text: t }))),
        h('div', { class: 'gl-optimizer__row-actions' }, applyBtn.el)));
    }
  }

  function paint() {
    frame = 0;
    if (dead) return;
    const play = getState().play;
    paintSetup();
    paintPlan(play);
    paintOffense(play);
    paintDefense(play);
  }

  function schedule() {
    if (frame || dead) return;
    frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(paint) : setTimeout(paint, 16);
  }

  paint();
  const offModel = model.subscribe(schedule);
  ctx.subscribe((st) => st.play, schedule);

  return {
    update: schedule,
    destroy() {
      dead = true;
      offModel();
      if (estimateTimer) clearTimeout(estimateTimer);
      if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    },
  };
}

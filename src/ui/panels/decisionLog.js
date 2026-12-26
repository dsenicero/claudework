// GRIDIRON LAB - Decision Log panel: the reference example for panel authors (docs/UI_GUIDE.md section 3).
//
// Lists the simulation's events as plain-English lines ("1.68s: Underneath LB occupies throwing lane; ..."),
// highlights the event the replay cursor has reached and seeks the replay when a line is tapped.
//
// The pattern every panel follows:
//   1. export a register function that calls registerPanel({ id, title, icon, region, mobileTab, order, mount }).
//   2. mount(el, ctx) builds the DOM ONCE with ctx.h / ctx.w and returns { update(state), destroy() }.
//   3. update(state) is called (at most once per animation frame) while the panel is visible: compare what you
//      rendered last time with what the state says now and touch the DOM only when it differs.
//   4. user input -> ctx.dispatch(ctx.actions.something(...)). Never mutate state, the play or the recording.

import { registerPanel } from './registry.js';

const QB_TYPES = ['presnap_read', 'postsnap_confirm', 'read_start', 'read_reject', 'read_progress', 'lane_blocked', 'window_open',
  'window_closed', 'anticipation', 'throw_commit', 'throw_release', 'throwaway', 'scramble', 'step_up', 'pressure', 'sack', 'qb_hit'];

const TONE = {
  throw_release: 'accent', throw_commit: 'accent', catch: 'good', touchdown: 'good', interception: 'bad', sack: 'bad', qb_hit: 'bad',
  pressure: 'warn', lane_blocked: 'warn', read_reject: 'warn', pbu: 'warn', tip: 'warn', drop: 'warn', blown_assignment: 'warn', false_step: 'warn',
};

/** Index of the last event whose tick is <= the cursor (-1 before the first). Events are in tick order. */
export function currentEventIndex(events, tick) {
  let lo = 0;
  let hi = events.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].tick <= tick) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** Events shown for a filter: 'all' or 'qb' (the quarterback's decisions and what happened to him). */
export function filterEvents(events, filter) {
  if (filter !== 'qb') return events;
  return events.filter((e) => QB_TYPES.indexOf(e.type) >= 0 || e.actor === 'QB');
}

function mount(el, ctx) {
  const { h, w, fmt, actions, dispatch } = ctx;
  let filter = 'all';
  let renderedFor = null; // `${runId}|${filter}` the list was built for
  let shown = [];
  let rows = [];
  let current = -2;

  const seg = w.segmented({
    label: 'Event filter',
    options: [{ value: 'all', label: 'All events' }, { value: 'qb', label: 'QB decisions' }],
    value: filter,
    onChange: (v) => {
      filter = v;
      seg.set(v);
      update(ctx.getState());
    },
  });
  const count = h('span', { class: 'gl-log__count' });
  const list = h('ol', { class: 'gl-log', dataset: { gl: 'decision-log' }, attrs: { 'aria-label': 'Play events in time order' } });
  const empty = w.emptyState('No simulation yet', 'Press Run to simulate the play. Every decision the quarterback and the defense make is listed here with its timestamp.');
  el.appendChild(h('div', { class: 'gl-panel__bar' }, seg.el, count));
  el.appendChild(list);
  el.appendChild(empty);

  function seek(e) {
    dispatch(actions.setMode('replay'));
    dispatch(actions.togglePlay(false));
    dispatch(actions.setReplayTick(e.tick));
  }

  function build(state) {
    shown = filterEvents(state.sim.events, filter);
    w.clear(list);
    rows = shown.map((e, i) => {
      const btn = h('button', { class: 'gl-log__row', type: 'button', dataset: { tick: e.tick, type: e.type, tone: TONE[e.type] || '' } },
        h('span', { class: 'gl-log__t', text: fmt.time(e.t) }),
        h('span', { class: 'gl-log__text', text: e.text === undefined || e.text === null ? e.type : e.text }));
      btn.title = fmt.event(e);
      btn.addEventListener('click', () => seek(shown[i]));
      const li = h('li', null, btn);
      list.appendChild(li);
      return btn;
    });
    w.setText(count, `${shown.length} event${shown.length === 1 ? '' : 's'}`);
    current = -2;
  }

  function update(state) {
    const has = state.sim.events.length > 0;
    empty.hidden = has;
    list.hidden = !has;
    const key = `${state.sim.runId}|${filter}`;
    if (key !== renderedFor) {
      renderedFor = key;
      build(state);
    }
    const idx = state.mode === 'replay' ? currentEventIndex(shown, state.replay.tick) : -1;
    if (idx === current) return;
    if (current >= 0 && rows[current]) rows[current].classList.remove('is-current');
    for (let i = 0; i < rows.length; i++) rows[i].classList.toggle('is-past', i < idx);
    current = idx;
    if (idx >= 0 && rows[idx]) {
      rows[idx].classList.add('is-current');
      rows[idx].setAttribute('aria-current', 'true');
      // Keep the current line in view inside the scrolling panel (never scrolls the page).
      const box = el.closest('.gl-host__body, .gl-sheet__body');
      if (box) {
        const r = rows[idx].getBoundingClientRect();
        const b = box.getBoundingClientRect();
        if (r.top < b.top + 36) box.scrollTop += r.top - b.top - 36;
        else if (r.bottom > b.bottom - 4) box.scrollTop += r.bottom - b.bottom + 4;
      }
    }
  }

  return { update };
}

export function registerDecisionLogPanel() {
  registerPanel({ id: 'decision-log', title: 'Decision Log', icon: 'list', region: 'bottom', mobileTab: 'replay', order: 10, mount });
}

// GRIDIRON LAB - film study: the full Event Log.
//
// The core Decision Log panel is the quick reading list. This one is the research tool on the same events: filter by
// topic, by player and by text, show the numbers the engine logged with each event, export the filtered list, and
// every row jumps the replay and rings the players involved.

import { downloadFile, safeFileName } from '../../storage.js';
import { jumpTo } from './jump.js';
import {
  EVENT_CATEGORIES, filterLog, eventPlayers, eventTone, eventTypeLabel, eventDataPairs, logText, currentIndex,
} from './model.js';

const SELECTED = '@selected';

export function mountEventLog(el, ctx) {
  const { h, w, fmt } = ctx;
  let category = 'all';
  let player = '';
  let text = '';
  let numbers = false;
  let builtKey = null;
  let shown = [];
  let rows = [];
  let current = -2;
  let optionsFor = null;

  el.classList.add('gl-film');
  const catSel = w.select({
    title: 'Topic', compact: true, dataset: { gl: 'film-events-category' },
    options: EVENT_CATEGORIES.map((c) => ({ value: c.id, label: c.label })), value: category,
    onChange: (v) => {
      category = v;
      update(ctx.getState());
    },
  });
  const playerSel = w.select({
    title: 'Player', compact: true, dataset: { gl: 'film-events-player' },
    options: [{ value: '', label: 'All players' }], value: player,
    onChange: (v) => {
      player = v;
      update(ctx.getState());
    },
  });
  const search = w.textInput({
    title: 'Search the log', placeholder: 'Search text...', compact: true, dataset: { gl: 'film-events-search' },
    onChange: (v) => {
      text = v;
      update(ctx.getState());
    },
  });
  search.input.addEventListener('input', () => {
    text = search.input.value;
    update(ctx.getState());
  });
  const numChip = w.chip({
    label: 'Show numbers', pressed: numbers, dataset: { gl: 'film-events-numbers' }, title: 'Show the values the engine logged with each event',
    onChange: (v) => {
      numbers = v;
      numChip.set(v);
      update(ctx.getState());
    },
  });
  const exportBtn = w.button({
    label: 'Export', size: 'sm', dataset: { gl: 'film-events-export' }, title: 'Save the listed events as a text file',
    onClick: () => {
      const state = ctx.getState();
      const name = safeFileName(`${state.play.name || 'play'}-seed-${state.sim.seed}-events`, 'events');
      const ok = downloadFile(`${name}.txt`, logText(shown, `${state.play.name || 'Play'} - seed ${state.sim.seed} - ${shown.length} events`), 'text/plain');
      ctx.toast(ok ? `Saved ${shown.length} events` : 'This browser could not save the file', { kind: ok ? 'good' : 'bad' });
    },
  });
  const count = h('span', { class: 'gl-film__count' });
  const list = h('ol', { class: 'gl-film__events', dataset: { gl: 'film-events-list' }, attrs: { 'aria-label': 'Simulation events in time order' } });
  const none = h('p', { class: 'gl-film__note', text: 'No event matches these filters.' });
  const empty = w.emptyState('No simulation yet', 'Press Run. Every event of the play is listed here with its timestamp; filter by topic or player and tap a line to jump the replay there.');
  const stale = h('p', { class: 'gl-film__stale', hidden: true, text: 'The play has been edited since this run. Press Run to refresh the log.' });
  const bar = h('div', { class: 'gl-film__bar gl-film__bar--sticky' }, catSel.el, playerSel.el, search.el, numChip.el, exportBtn.el, count);
  const body = h('div', { class: 'gl-film__body' }, stale, bar, list, none);
  el.appendChild(body);
  el.appendChild(empty);

  function playerFilter(state) {
    return player === SELECTED ? state.selection.playerId || '' : player;
  }

  function build(state) {
    shown = filterLog(state.sim.events, { category, playerId: playerFilter(state), text });
    w.clear(list);
    rows = shown.map((e, i) => {
      const who = e.actor ? `${e.actor}${e.target ? ` > ${e.target}` : ''}` : e.target || '';
      const btn = h('button', { class: 'gl-film__event', type: 'button', dataset: { gl: `film-event-${i}`, tick: e.tick, type: e.type, tone: eventTone(e.type) } },
        h('span', { class: 'gl-film__t is-static', text: fmt.time(e.t) }),
        h('span', { class: 'gl-film__event-main' },
          h('span', { class: 'gl-film__event-head' }, h('span', { class: 'gl-film__tag', text: eventTypeLabel(e.type) }), who ? h('span', { class: 'gl-film__dim', text: who }) : null),
          h('span', { class: 'gl-film__item-text', text: e.text === undefined || e.text === null ? e.type : e.text }),
          numbers && e.data ? h('span', { class: 'gl-film__data' }, eventDataPairs(e).map((p) => h('span', null, h('i', { text: `${p[0]} ` }), p[1]))) : null));
      btn.addEventListener('click', () => jumpTo(ctx, e.tick, { players: [e.actor, e.target], label: eventTypeLabel(e.type) }));
      list.appendChild(h('li', null, btn));
      return btn;
    });
    none.hidden = shown.length > 0;
    w.setText(count, `${shown.length} of ${state.sim.events.length}`);
    exportBtn.setDisabled(shown.length === 0);
    current = -2;
  }

  function update(state) {
    const has = state.sim.events.length > 0;
    empty.hidden = has;
    body.hidden = !has;
    if (!has) return;
    stale.hidden = !state.sim.stale;
    if (optionsFor !== state.sim.events) {
      optionsFor = state.sim.events;
      const ids = eventPlayers(state.sim.events);
      if (player && player !== SELECTED && ids.indexOf(player) < 0) player = '';
      playerSel.setOptions([{ value: '', label: 'All players' }, { value: SELECTED, label: 'Player selected on the field' }].concat(ids.map((id) => ({ value: id, label: id }))), player);
    }
    const key = `${state.sim.runId}|${category}|${playerFilter(state)}|${player}|${text}|${numbers}`;
    if (key !== builtKey) {
      builtKey = key;
      build(state);
    }
    const idx = state.mode === 'replay' ? currentIndex(shown, state.replay.tick) : -1;
    if (idx === current) return;
    if (current >= 0 && rows[current]) rows[current].classList.remove('is-current');
    current = idx;
    if (idx >= 0 && rows[idx]) rows[idx].classList.add('is-current');
  }

  return { update };
}

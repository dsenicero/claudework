import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  filmModel, tickForTime, timeForTick, currentIndex, EVENT_CATEGORIES, eventCategory, eventTone, eventTypeLabel, eventInvolves,
  filterLog, eventPlayers, eventDataPairs, logText, focusReducer, focusOf,
} from '../../src/ui/features/film/model.js';
import { EVENT_TYPES } from '../../src/sim/events.js';
import { createStore } from '../../src/ui/store.js';
import { sim } from './helpers.js';

test('filmModel builds the three reports once per recording and is empty without a run', () => {
  assert.equal(filmModel({ recording: null, result: null, events: [] }, null).ok, false);
  const p = sim(12345, 'cover3');
  const s = { recording: p.recording, result: p.result, events: p.events, play: p.play };
  const a = filmModel(s, p.play);
  assert.equal(a.ok, true);
  assert.equal(a.telemetry.outcome, p.result.outcome);
  assert.equal(a.receivers.length, 5);
  assert.equal(a.receiverById[p.result.targetId].targeted, true);
  assert.ok(a.diagnostics.items.length > 0);
  assert.equal(filmModel(s, p.play), a, 'same recording -> cached object');
  const q = sim(2, 'cover1');
  const b = filmModel({ recording: q.recording, result: q.result, events: q.events, play: q.play }, q.play);
  assert.notEqual(b, a);
  assert.equal(b.telemetry.result, q.result);
});

test('tick <-> time and currentIndex', () => {
  const p = sim(12345, 'cover3');
  assert.equal(tickForTime(p.recording, 1), 60);
  assert.equal(tickForTime(p.recording, -5), 0);
  assert.equal(tickForTime(p.recording, 999), p.recording.frames.length - 1);
  assert.ok(Math.abs(timeForTick(p.recording, 90) - 1.5) < 1e-9);
  const items = [{ tick: 10 }, { tick: 20 }, { tick: 20 }, { tick: 35 }];
  assert.equal(currentIndex(items, 5), -1);
  assert.equal(currentIndex(items, 10), 0);
  assert.equal(currentIndex(items, 20.5), 2);
  assert.equal(currentIndex(items, 99), 3);
  assert.equal(currentIndex([], 3), -1);
});

test('every engine event type has a category, and the categories partition a real log', () => {
  const ids = EVENT_CATEGORIES.map((c) => c.id);
  for (const t of EVENT_TYPES) assert.ok(ids.includes(eventCategory(t)) && eventCategory(t) !== 'all', t);
  assert.equal(eventCategory('some_future_type'), 'play');
  const p = sim(12345, 'cover3');
  let sum = 0;
  for (const c of ids) if (c !== 'all') sum += filterLog(p.events, { category: c }).length;
  assert.equal(sum, p.events.length);
  assert.equal(filterLog(p.events, { category: 'all' }).length, p.events.length);
  assert.equal(filterLog(p.events, {}).length, p.events.length);
  assert.equal(eventTypeLabel('read_reject'), 'Read reject');
  assert.equal(eventTone('interception'), 'bad');
  assert.equal(eventTone('snap'), '');
});

test('filterLog by player and text keeps order and the original event objects', () => {
  const p = sim(12345, 'cover3');
  const forH = filterLog(p.events, { playerId: 'H' });
  assert.ok(forH.length > 0 && forH.length < p.events.length);
  for (const e of forH) assert.ok(eventInvolves(e, 'H'));
  for (const e of p.events) if (e.actor === 'H' || e.target === 'H') assert.ok(forH.includes(e));
  for (let i = 1; i < forH.length; i++) assert.ok(forH[i].tick >= forH[i - 1].tick);
  const lane = filterLog(p.events, { text: '  LANE ' });
  assert.ok(lane.length > 0);
  for (const e of lane) assert.ok(/lane/i.test(e.text) || /lane/.test(e.type.replace(/_/g, ' ')));
  assert.deepEqual(filterLog(p.events, { category: 'qb', playerId: 'H', text: 'zzzz-no-match' }), []);
  const players = eventPlayers(p.events);
  assert.ok(players.includes('QB') && players.includes('H'));
  assert.equal(new Set(players).size, players.length);
});

test('eventDataPairs and logText expose the engine numbers verbatim', () => {
  const p = sim(12345, 'cover3');
  const commit = p.events.find((e) => e.type === 'throw_commit');
  const pairs = Object.fromEntries(eventDataPairs(commit));
  assert.equal(pairs['comp prob'], String(commit.data.compProb));
  assert.equal(pairs['lane blocked'], commit.data.laneBlocked ? 'yes' : 'no');
  assert.deepEqual(eventDataPairs({ type: 'x' }), []);
  const txt = logText(p.events.slice(0, 3), 'Header');
  const lines = txt.trim().split('\n');
  assert.equal(lines[0], 'Header');
  assert.equal(lines.length, 5);
  assert.ok(lines[2].startsWith('0.00s\tsnap\t'));
});

test('film/focus is a pure state slice tied to the run it was set in', () => {
  const store = createStore();
  store.registerReducer('film/focus', focusReducer);
  assert.equal(focusOf(store.getState()), null);
  store.dispatch(store.actions.runSim({ autoplay: false }));
  const play = store.getState().play;
  const rec = store.getState().sim.recording;
  store.dispatch({ type: 'film/focus', ids: ['H', 'WILL', 'H', '', null], label: 'x' });
  const f = focusOf(store.getState());
  assert.deepEqual(f.ids, ['H', 'WILL']);
  assert.equal(f.label, 'x');
  assert.equal(store.getState().play, play, 'the play is untouched');
  assert.equal(store.getState().sim.recording, rec, 'the recording is untouched');
  store.dispatch(store.actions.runSim({ autoplay: false }));
  assert.equal(focusOf(store.getState()), null, 'a new run drops the old focus');
  store.dispatch({ type: 'film/focus', ids: ['Z'] });
  assert.deepEqual(focusOf(store.getState()).ids, ['Z']);
  store.dispatch({ type: 'film/focus', ids: [] });
  assert.equal(store.getState().film.focus, null);
});

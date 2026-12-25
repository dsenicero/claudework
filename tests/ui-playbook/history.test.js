// Undo / redo history: every store action that edits the play gets a plain-English label, and the list can jump.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../src/ui/store.js';
import { defaultPlay, clonePlay } from '../../src/offense/playbuilder.js';
import { movePlayer, moveRoutePoint, insertRoutePoint, deleteRoutePoint, setRoutePointCut, clearRoute } from '../../src/ui/editor/edits.js';
import { describeChange, historyTimeline, jumpSteps } from '../../src/ui/features/playbook/historyLabels.js';
import { buildStarterPlay } from '../../src/ui/features/playbook/starter.js';
import { harness, actions } from './helpers.js';

/** Dispatch one action and return the label of the change it made. */
function labelOf(store, action) {
  const before = store.getState().play;
  store.dispatch(action);
  const after = store.getState().play;
  assert.notEqual(after, before, 'the action changed the play');
  return describeChange(before, after);
}

test('every built-in play action gets a specific label', () => {
  const store = createStore();
  const cases = [
    [actions.setCoverage('tampa2'), /^Coverage: Tampa 2$/],
    [actions.setDefense({ personnel: 'dime' }), /^Defense package: Dime/],
    [actions.setDefense({ cushion: 4 }), /^Cushion: 7 \u2192 4$/],
    [actions.setDefense({ cornerLeverage: 'inside' }), /^Corner leverage: inside$/],
    [actions.setOffense({ conceptId: 'mesh' }), /^Concept: Mesh$/],
    [actions.setOffense({ formationId: 'gun_2x2' }), /^Formation: Shotgun 2x2/],
    [actions.setOffense({ personnel: '12' }), /^Personnel: 12/],
    [actions.setSituation({ down: 3, distance: 4 }), /^Situation: 3rd & 4$/],
    [actions.setSituation({ losX: 80 }), /^Situation: ball spot$/],
    [actions.setSeed(99), /^Seed: 12345 \u2192 99$/],
    [actions.updatePlay((d) => { d.name = 'Renamed'; }, { applyDefense: false }), /^Rename: Renamed$/],
    [actions.updatePlay((d) => { d.variance.performance = 0.9; }, { applyDefense: false }), /^Variance: performance$/],
    [actions.updatePlay((d) => { d.offense.protection.scheme = 'max'; }, { applyDefense: false }), /^Protection: max$/],
    [actions.updatePlay((d) => { d.offense.qb.progressionMode = 'high_low'; }, { applyDefense: false }), /^QB plan: read style$/],
    [actions.updatePlay((d) => { d.offense.qb.progression.reverse(); }, { applyDefense: false }), /^QB read order$/],
    [actions.updatePlay((d) => { d.offense.players.find((p) => p.pos === 'WR').attrs.spd = 55; }, { applyDefense: false }), /^Rating: \w+ SPD \d+ \u2192 55$/],
    [actions.updatePlay((d) => { const p = d.defense.players[0]; p.attrs.str = 50; p.attrs.pmv = 50; }, { applyDefense: false }), /^Ratings: \w+ \(2 changed\)$/],
  ];
  for (const [action, re] of cases) {
    const label = labelOf(store, action);
    assert.match(label, re, label);
  }
});

test('editor gestures are labelled by what they did to which player', () => {
  const store = createStore();
  const play = store.getState().play;
  const z = play.offense.players.find((p) => p.id === 'Z');
  const cases = [
    [(d) => { movePlayer(d, 'Z', z.align.dx, z.align.dy + 2, { snap: 0 }); }, /^Move Z$/],
    [(d) => { moveRoutePoint(d, 'Z', 0, 14, 1, { snap: 0 }); }, /^Reshape route: Z$/],
    [(d) => { insertRoutePoint(d, 'X', 1, { dx: 8, dy: 1 }, { snap: 0 }); }, /^Add route point: X$/],
    [(d) => { deleteRoutePoint(d, 'X', 1); }, /^Remove route point: X$/],
    [(d) => { setRoutePointCut(d, 'H', 0, d.offense.players.find((p) => p.id === 'H').route.points[0].cut === 'round' ? 'sharp' : 'round'); }, /^Route break style: H$/],
    [(d) => { d.offense.players.find((p) => p.id === 'Y').route.releaseDelay = 0.4; }, /^Release delay: Y 0.4s$/],
    [(d) => { clearRoute(d, 'H'); }, /H/],
  ];
  for (const [mutator, re] of cases) {
    const label = labelOf(store, actions.updatePlay(mutator));
    assert.match(label, re, label);
    assert.ok(!/^Edit play/.test(label), `specific: ${label}`);
  }
  // Two players in one step.
  const both = labelOf(store, actions.updatePlay((d) => {
    for (const id of ['X', 'Y']) {
      const p = d.offense.players.find((q) => q.id === id);
      movePlayer(d, id, p.align.dx, p.align.dy + 1, { snap: 0 });
    }
  }));
  assert.match(both, /^Move X, Y$/);
});

test('opening another play is labelled as such; unknown edits still get a label', () => {
  const a = defaultPlay();
  const b = buildStarterPlay('starter-mesh');
  assert.equal(describeChange(a, b), `Open play: ${b.name}`);
  const c = clonePlay(a);
  c.futureField = { x: 1 };
  assert.equal(describeChange(a, c), 'Edit play: futureField');
  assert.equal(describeChange(a, clonePlay(a)), 'No change');
  assert.equal(describeChange(null, a), 'Edit play');
  const d = clonePlay(a);
  d.params = { ...(d.params || {}), someKnob: 2 };
  assert.equal(describeChange(a, d), 'Lab setting: someKnob');
  // Never empty, never longer than a line.
  for (const [x, y] of [[a, b], [a, c], [a, d], [b, a]]) {
    const label = describeChange(x, y);
    assert.ok(label.length > 0 && label.length < 140, label);
  }
});

test('timeline: oldest first, the current state marked, redo states after it; jumping lands on the exact play', () => {
  const store = createStore();
  const states = [store.getState().play];
  const step = (action) => {
    store.dispatch(action);
    states.push(store.getState().play);
  };
  step(actions.setCoverage('tampa2'));
  step(actions.setSituation({ down: 2, distance: 5 }));
  step(actions.setSeed(5));
  step(actions.updatePlay((d) => { d.offense.players.find((p) => p.id === 'X').attrs.spd = 60; }, { applyDefense: false }));

  let rows = historyTimeline(store.getState().history, store.getState().play);
  assert.deepEqual(rows.map((r) => r.offset), [-4, -3, -2, -1, 0]);
  assert.deepEqual(rows.map((r) => r.current), [false, false, false, false, true]);
  assert.match(rows[0].label, /^Starting point: /);
  assert.deepEqual(rows.slice(1, 4).map((r) => r.label), ['Coverage: Tampa 2', 'Situation: 2nd & 5', 'Seed: 12345 \u2192 5']);
  assert.match(rows[4].label, /^Rating: X SPD \d+ \u2192 60$/);

  // Jump back two steps: the play is exactly the object the history holds for that row.
  assert.deepEqual(jumpSteps(-2), ['undo', 'undo']);
  for (const type of jumpSteps(rows[2].offset)) store.dispatch(actions[type]());
  assert.equal(store.getState().play, states[2]);
  rows = historyTimeline(store.getState().history, store.getState().play);
  assert.deepEqual(rows.map((r) => r.offset), [-2, -1, 0, 1, 2]);
  assert.equal(rows[2].current, true);
  assert.equal(rows[3].label, 'Seed: 12345 \u2192 5', 'redo rows keep the label of the edit they would re-apply');

  // Jump forward to the newest state, then all the way back.
  assert.deepEqual(jumpSteps(2), ['redo', 'redo']);
  for (const type of jumpSteps(rows[4].offset)) store.dispatch(actions[type]());
  assert.equal(store.getState().play, states[4]);
  rows = historyTimeline(store.getState().history, store.getState().play);
  for (const type of jumpSteps(rows[0].offset)) store.dispatch(actions[type]());
  assert.equal(store.getState().play, states[0]);
  assert.deepEqual(jumpSteps(0), []);
});

test('a drag (coalesced updates) is ONE history row; opening a saved play is one row too', () => {
  const t = harness();
  t.controller.init();
  const z = t.store.getState().play.offense.players.find((p) => p.id === 'Z');
  for (let i = 1; i <= 5; i++) {
    t.store.dispatch(actions.updatePlay((d) => { movePlayer(d, 'Z', z.align.dx, z.align.dy + i * 0.3, { snap: 0 }); }, { coalesce: 'drag:Z' }));
  }
  t.store.dispatch(actions.endGesture());
  let rows = historyTimeline(t.store.getState().history, t.store.getState().play);
  assert.deepEqual(rows.map((r) => r.label).slice(1), ['Move Z']);
  t.controller.loadStarter('starter-smash');
  rows = historyTimeline(t.store.getState().history, t.store.getState().play);
  assert.equal(rows.length, 3);
  assert.match(rows[2].label, /^Open play: .*Smash/);
  t.store.dispatch(actions.undo());
  assert.equal(t.store.getState().play.offense.conceptId, 'dagger', 'Undo brings the previous play back');
});
